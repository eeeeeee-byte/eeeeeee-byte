#!/usr/bin/env node
/**
 * yt-to-mp3.js
 *
 * Finds the YouTube video you're watching in your already-open Firefox and saves
 * its audio as an MP3 using yt-dlp + ffmpeg.
 *
 * How it finds the video (no special browser launch needed):
 *   1. If a browser happens to be running with a debugging port, Puppeteer asks it
 *      directly which YouTube tab is playing.
 *   2. Otherwise it reads Firefox's live session file (recovery.jsonlz4), which
 *      Firefox rewrites every ~15 s with your open tabs, and picks the YouTube tab
 *      that's selected in your active window (or the one you used most recently).
 *
 * Usage:
 *   node yt-to-mp3.js                 # download every YouTube video tab open in Firefox
 *   node yt-to-mp3.js <youtube-url>   # skip detection, download this URL
 *   node yt-to-mp3.js --dry-run       # just show which videos would be downloaded
 *   node yt-to-mp3.js --force         # re-download songs already downloaded before
 *
 * After downloading, it detects the song's musical key and BPM (essentia.js), adds
 * the key and BPM to the start of the file name and moves the MP3 into the matching
 * Camelot folder, e.g. "A minor, 144 BPM" -> OUT_DIR\8A\8A - 144 BPM - Song.mp3.
 *
 * Options (environment variables):
 *   OUT_DIR      default <your home>\Music\yt-to-mp3
 *   KEY_PROFILE  key-detection profile, default "edma" (tuned for electronic/dance);
 *                "bgate" or "krumhansl" can suit other genres better
 *   DEBUG_PORT   default 9222 (only used for step 1)
 */

const puppeteer = require('puppeteer-core');
const { spawn, spawnSync } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs');

const DEBUG_PORT = process.env.DEBUG_PORT || '9222';
const OUT_DIR = process.env.OUT_DIR || path.join(os.homedir(), 'Music', 'yt-to-mp3');
const KEY_PROFILE = process.env.KEY_PROFILE || 'edma';

const isYouTubeVideo = (url) =>
  /^https?:\/\/(www\.|m\.|music\.)?youtube\.com\/(watch\?|shorts\/)/.test(url) ||
  /^https?:\/\/youtu\.be\//.test(url);

/** Keep only the video id so playlist / timestamp params don't get in the way. */
function cleanUrl(raw) {
  const u = new URL(raw);
  if (u.hostname === 'youtu.be') return `https://www.youtube.com/watch?v=${u.pathname.slice(1)}`;
  const shorts = u.pathname.match(/^\/shorts\/([^/?#]+)/);
  if (shorts) return `https://www.youtube.com/watch?v=${shorts[1]}`;
  const v = u.searchParams.get('v');
  return v ? `https://www.youtube.com/watch?v=${v}` : raw;
}

function requireTool(cmd, hint) {
  const r = spawnSync(cmd, ['--version'], { stdio: 'ignore', shell: false });
  if (r.error) {
    console.error(`✖ "${cmd}" was not found on PATH. ${hint}`);
    process.exit(1);
  }
}

/* ------------------------------------------------------------------------- */
/* 1. Puppeteer: only if a browser is already listening on a debugging port   */
/* ------------------------------------------------------------------------- */

async function connectToDebugBrowser() {
  try {
    return await puppeteer.connect({ browserURL: `http://127.0.0.1:${DEBUG_PORT}`, defaultViewport: null });
  } catch {}
  try {
    return await puppeteer.connect({
      browserWSEndpoint: `ws://127.0.0.1:${DEBUG_PORT}/session`,
      protocol: 'webDriverBiDi',
      defaultViewport: null,
    });
  } catch {}
  return null;
}

async function findViaPuppeteer() {
  const browser = await connectToDebugBrowser();
  if (!browser) return null;
  try {
    const pages = (await browser.pages()).filter((p) => isYouTubeVideo(p.url()));
    const candidates = [];
    for (const page of pages) {
      const info = await page
        .evaluate(() => {
          const v = document.querySelector('video');
          const title =
            document.querySelector('h1.ytd-watch-metadata yt-formatted-string')?.textContent?.trim() ||
            document.title.replace(/ - YouTube$/, '');
          return {
            title,
            playing: !!v && !v.paused && !v.ended,
            currentTime: v ? v.currentTime : 0,
            visible: document.visibilityState === 'visible',
          };
        })
        .catch(() => null);
      if (info) candidates.push({ url: page.url(), source: 'debug-port browser', ...info });
    }
    candidates.sort(
      (a, b) =>
        Number(b.playing) - Number(a.playing) ||
        Number(b.visible) - Number(a.visible) ||
        b.currentTime - a.currentTime
    );
    return candidates[0] || null;
  } finally {
    // disconnect, NOT close — never kill the user's browser.
    await browser.disconnect();
  }
}

/* ------------------------------------------------------------------------- */
/* 2. Firefox session file: works with a normally opened Firefox             */
/* ------------------------------------------------------------------------- */

/** Minimal LZ4 block decoder (Firefox's .jsonlz4 = "mozLz40\0" + size + LZ4 block). */
function lz4BlockDecode(src, outLen) {
  const dst = Buffer.alloc(outLen);
  let si = 0;
  let di = 0;
  while (si < src.length) {
    const token = src[si++];
    let lit = token >> 4;
    if (lit === 15) {
      let b;
      do { b = src[si++]; lit += b; } while (b === 255);
    }
    src.copy(dst, di, si, si + lit);
    si += lit;
    di += lit;
    if (si >= src.length) break; // last sequence has literals only
    const offset = src[si] | (src[si + 1] << 8);
    si += 2;
    let len = token & 15;
    if (len === 15) {
      let b;
      do { b = src[si++]; len += b; } while (b === 255);
    }
    len += 4;
    let m = di - offset;
    for (let i = 0; i < len; i++) dst[di++] = dst[m++]; // byte-by-byte: matches may overlap
  }
  return dst.subarray(0, di);
}

function readMozLz4Json(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('latin1', 0, 8) !== 'mozLz40\0') throw new Error(`Not a mozLz4 file: ${file}`);
  const size = buf.readUInt32LE(8);
  return JSON.parse(lz4BlockDecode(buf.subarray(12), size).toString('utf8'));
}

/** Every Firefox profile folder on this PC (regular install and Microsoft Store install). */
function firefoxProfileDirs() {
  const roots = [path.join(process.env.APPDATA || '', 'Mozilla', 'Firefox', 'Profiles')];
  const pkgs = path.join(process.env.LOCALAPPDATA || '', 'Packages');
  if (fs.existsSync(pkgs)) {
    for (const d of fs.readdirSync(pkgs)) {
      if (d.startsWith('Mozilla.Firefox')) {
        roots.push(path.join(pkgs, d, 'LocalCache', 'Roaming', 'Mozilla', 'Firefox', 'Profiles'));
      }
    }
  }
  return roots
    .filter((r) => fs.existsSync(r))
    .flatMap((r) => fs.readdirSync(r).map((d) => path.join(r, d)));
}

/** Compare page titles loosely: drop "(3) " notification counts, " - YouTube", case, quotes. */
function normTitle(t) {
  return String(t || '')
    .replace(/\s+[—–-]\s+Mozilla Firefox$/i, '')
    .replace(/^\(\d+\)\s*/, '')
    .replace(/\s+-\s+YouTube$/i, '')
    .replace(/["'’]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Find the tab whose title matches the Firefox window title (passed by the Ctrl+K
 * shortcut). Firefox saves its tab list every ~15 s, so if the video was opened just
 * now, keep re-reading until it shows up.
 */
async function findViaWindowTitle(windowTitle, timeoutMs = 25000) {
  const wanted = normTitle(windowTitle);
  if (!wanted || wanted === 'youtube') return null;
  const deadline = Date.now() + timeoutMs;
  let told = false;
  for (;;) {
    const match = findViaFirefoxSession(wanted);
    if (match) return match;
    if (Date.now() > deadline) return null;
    if (!told) {
      console.log('… waiting for Firefox to save its open tabs (up to ~15 s)');
      told = true;
    }
    await sleep(2000);
  }
}

function findViaFirefoxSession(wantedTitle, { all = false } = {}) {
  // The running profile is the one whose live session file was written most recently.
  const sessions = firefoxProfileDirs()
    .map((dir) => path.join(dir, 'sessionstore-backups', 'recovery.jsonlz4'))
    .filter((f) => fs.existsSync(f))
    .map((f) => ({ file: f, mtime: fs.statSync(f).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);

  if (sessions.length === 0) return null;

  const session = readMozLz4Json(sessions[0].file);
  const activeWin = (session.selectedWindow || 1) - 1;

  const candidates = [];
  (session.windows || []).forEach((win, wi) => {
    (win.tabs || []).forEach((tab, ti) => {
      const entry = tab.entries?.[(tab.index || tab.entries.length) - 1];
      if (!entry || !isYouTubeVideo(entry.url || '')) return;
      const selectedInWindow = (win.selected || 1) - 1 === ti;
      candidates.push({
        url: entry.url,
        source: 'open Firefox tabs',
        title: (entry.title || '').replace(/ - YouTube$/, ''),
        selectedInActiveWindow: selectedInWindow && wi === activeWin,
        selectedInWindow,
        lastAccessed: tab.lastAccessed || 0,
      });
    });
  });

  if (wantedTitle) {
    // Only an exact title match counts (prefer the selected tab if two tabs match).
    const hits = candidates.filter((c) => normTitle(c.title) === wantedTitle);
    hits.sort((a, b) => Number(b.selectedInWindow) - Number(a.selectedInWindow) || b.lastAccessed - a.lastAccessed);
    return hits[0] || null;
  }

  // Prefer: the tab you're looking at > a selected tab in another window > most recently used.
  candidates.sort(
    (a, b) =>
      Number(b.selectedInActiveWindow) - Number(a.selectedInActiveWindow) ||
      Number(b.selectedInWindow) - Number(a.selectedInWindow) ||
      b.lastAccessed - a.lastAccessed
  );
  return all ? candidates : candidates[0] || null;
}

/** Every YouTube video tab open in Firefox (all windows), most relevant first. */
function listYouTubeTabs() {
  return findViaFirefoxSession(null, { all: true }) || [];
}

/* ------------------------------------------------------------------------- */
/* Key detection -> Camelot folder                                           */
/* ------------------------------------------------------------------------- */

const PITCH_CLASS = {
  C: 0, 'B#': 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, Fb: 4, F: 5, 'E#': 5,
  'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11, Cb: 11,
};
// Camelot number for each pitch class (index = pitch class C..B).
const CAMELOT_MAJOR = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1]; // "B" side
const CAMELOT_MINOR = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10]; // "A" side

function toCamelot(key, scale) {
  const pc = PITCH_CLASS[key];
  if (pc === undefined) return null;
  return scale === 'minor' ? `${CAMELOT_MINOR[pc]}A` : `${CAMELOT_MAJOR[pc]}B`;
}

let essentia; // loaded on first use (the WASM module takes a moment to start)
function getEssentia() {
  if (!essentia) {
    const { Essentia, EssentiaWASM } = require('essentia.js');
    essentia = new Essentia(EssentiaWASM);
  }
  return essentia;
}

/**
 * Beat trackers often land on half or double the "real" tempo (e.g. 72 vs 144 for drill).
 * Fold the result into 80-175 BPM, which covers hip-hop, house, drill, dubstep and DnB.
 */
function normalizeBpm(bpm) {
  if (!(bpm > 0)) return null;
  while (bpm < 80) bpm *= 2;
  while (bpm > 175) bpm /= 2;
  return Math.round(bpm);
}

/** Free the WASM memory behind any vectors essentia.js returned. */
function freeVectors(obj) {
  for (const v of Object.values(obj || {})) if (v && typeof v.delete === 'function') v.delete();
}

/** Decode an audio file to mono 44.1 kHz float samples with ffmpeg, then estimate key and BPM. */
function analyzeAudio(file) {
  const SAMPLE_RATE = 44100;
  const r = spawnSync(
    'ffmpeg',
    ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 'f32le', 'pipe:1'],
    { maxBuffer: 1024 * 1024 * 1024 }
  );
  if (r.error || r.status !== 0) throw new Error(`ffmpeg could not decode the audio: ${r.stderr || r.error}`);
  const pcm = new Float32Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.byteLength / 4);

  const es = getEssentia();
  const vec = es.arrayToVector(pcm);
  try {
    const { key, scale, strength } = es.KeyExtractor(
      vec, true, 4096, 4096, 12, 3500, 60, 25, 0.2, KEY_PROFILE, SAMPLE_RATE
    );
    // 'multifeature' beat tracking: slower than the alternatives but the most reliable
    // in testing (exact on 90/128/140 BPM click tracks, ~1% off on 174).
    const rhythm = es.RhythmExtractor2013(vec, 208, 'multifeature', 40);
    const bpm = normalizeBpm(rhythm.bpm);
    freeVectors(rhythm);
    return { key, scale, strength, camelot: toCamelot(key, scale), bpm };
  } finally {
    vec.delete();
  }
}

/**
 * Move the MP3 into OUT_DIR\<Camelot code>\, putting the key and BPM at the start
 * of the file name ("12B - 144 BPM - Song.mp3"), and return the result.
 */
function sortByKey(file) {
  const a = analyzeAudio(file);
  if (!a.camelot) throw new Error(`Unrecognised key "${a.key} ${a.scale}"`);
  const dir = path.join(OUT_DIR, a.camelot);
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(file);
  const base = path.basename(file, ext);
  const prefix = a.bpm ? `${a.camelot} - ${a.bpm} BPM` : a.camelot;
  const name = `${prefix} - ${base}${ext}`;
  const dest = path.join(dir, name);
  fs.renameSync(file, dest); // replaces an older copy of the same song
  return { ...a, dest };
}

/* ------------------------------------------------------------------------- */

// yt-dlp records every downloaded video id here and skips them next time, so pressing
// Ctrl+K again doesn't re-download songs you already have. Delete a line (or the whole
// file) to allow a song to be downloaded again, or run with --force.
const ARCHIVE = path.join(OUT_DIR, '_already-downloaded.txt');

/**
 * Download as MP3 into OUT_DIR and return the final file path,
 * or null if it was skipped because it's already in the archive.
 */
function downloadMp3(url, { force = false } = {}) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  // yt-dlp writes the final file path here once conversion is done.
  const pathFile = path.join(os.tmpdir(), `yt-to-mp3-${process.pid}-${Date.now()}.txt`);
  const args = [
    ...(force ? [] : ['--download-archive', ARCHIVE]),
    '--print-to-file', 'after_move:filepath', pathFile,
    '--no-playlist',
    // YouTube needs a JS runtime to unlock all formats; reuse the Node running this script.
    '--js-runtimes', `node:${process.execPath}`,
    '-x',
    '--audio-format', 'mp3',
    '--audio-quality', '0', // best VBR
    '--embed-metadata',
    '--embed-thumbnail',
    '-o', path.join(OUT_DIR, '%(title)s.%(ext)s'),
    url,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn('yt-dlp', args, { stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code !== 0) return reject(new Error(`yt-dlp exited with code ${code}`));
      if (!fs.existsSync(pathFile)) return resolve(null); // already in the archive: skipped
      try {
        const lines = fs.readFileSync(pathFile, 'utf8').split(/\r?\n/).filter(Boolean);
        fs.rmSync(pathFile, { force: true });
        resolve(lines[lines.length - 1]);
      } catch {
        reject(new Error('yt-dlp finished but did not report where it saved the MP3'));
      }
    });
  });
}

/** Download one video, analyse it and file it. Returns 'saved' | 'skipped' | 'failed'. */
async function processOne(url, opts) {
  console.log(`⬇ Downloading audio from ${url}\n  → ${OUT_DIR}\n`);
  let file;
  try {
    file = await downloadMp3(url, opts);
  } catch (err) {
    console.error(`\n✖ ${err.message}`);
    return 'failed';
  }
  if (!file) {
    console.log('⏭ Already downloaded before, skipped. (Run with --force to download it again.)');
    return 'skipped';
  }

  console.log('\n🎹 Detecting key and BPM...');
  try {
    const k = sortByKey(file);
    console.log(`✔ ${k.key} ${k.scale} → ${k.camelot}   (confidence ${Math.round(k.strength * 100)}%)`);
    console.log(`✔ ${k.bpm ? `${k.bpm} BPM` : 'BPM not detected'}`);
    console.log(`  Saved: ${k.dest}`);
  } catch (err) {
    console.error(`⚠ Couldn't analyse the song (${err.message}).`);
    console.log(`✔ MP3 saved, unsorted: ${file}`);
  }
  return 'saved';
}

/** Which videos to download: the URL given, or every YouTube video tab open in Firefox. */
async function collectVideos() {
  const url = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (url) {
    if (!isYouTubeVideo(url)) {
      console.error('✖ That does not look like a YouTube video URL.');
      process.exit(1);
    }
    return [{ url, title: url }];
  }

  const found = [];
  // A browser with a debugging port can tell us exactly which tab is playing.
  const viaPuppeteer = await findViaPuppeteer();
  if (viaPuppeteer) found.push(viaPuppeteer);

  // The Ctrl+K shortcut passes the Firefox window title (= the video on screen). Waiting
  // for it to appear in Firefox's saved tab list also makes sure that list is fresh.
  const windowTitle = process.env.YT_TO_MP3_TITLE || '';
  if (windowTitle) {
    const front = await findViaWindowTitle(windowTitle);
    if (front) found.push(front);
    else if (/-\s*YouTube/i.test(windowTitle)) {
      console.error(`⚠ Couldn't find "${normTitle(windowTitle)}" in Firefox's open tabs; downloading the others.`);
    }
  }

  found.push(...listYouTubeTabs());

  // One entry per video, even if it's open in several tabs.
  const seen = new Set();
  return found.filter((v) => {
    const id = cleanUrl(v.url);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

async function main() {
  requireTool('yt-dlp', 'Install it with:  winget install yt-dlp.yt-dlp');
  requireTool('ffmpeg', 'Install it with:  winget install Gyan.FFmpeg');

  const dryRun = process.argv.includes('--dry-run');
  const force = process.argv.includes('--force');

  const videos = await collectVideos();
  if (videos.length === 0) {
    console.error(
      '✖ No YouTube video found in Firefox.\n' +
        '  Open the video in Firefox first. If you just opened it, wait ~15 s\n' +
        '  (Firefox saves its open tabs every 15 seconds) and try again.'
    );
    process.exit(1);
  }

  console.log(`▶ ${videos.length} YouTube video${videos.length > 1 ? 's' : ''} to download:`);
  for (const v of videos) {
    // Firefox sometimes saves a tab before YouTube sets the real title; yt-dlp names the file properly anyway.
    const title = v.title && v.title !== 'YouTube' ? v.title : v.url;
    console.log(`   • ${title}`);
  }

  if (dryRun) {
    for (const v of videos) console.log(`(dry run) Would download: ${cleanUrl(v.url)}`);
    return;
  }

  const results = { saved: 0, skipped: 0, failed: 0 };
  for (const [i, v] of videos.entries()) {
    console.log(`\n━━━ ${i + 1}/${videos.length} ━━━`);
    results[await processOne(cleanUrl(v.url), { force })]++;
  }

  if (videos.length > 1) {
    console.log(`\n━━━ Done: ${results.saved} saved, ${results.skipped} already had, ${results.failed} failed ━━━`);
  }
  if (results.failed) process.exit(1);
}

if (require.main === module) {
  main();
}

module.exports = { analyzeAudio, toCamelot, normalizeBpm, normTitle, findViaFirefoxSession, listYouTubeTabs };
