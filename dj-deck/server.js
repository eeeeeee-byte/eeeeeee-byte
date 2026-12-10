// DJ Deck local server: serves the app and the songs in the yt-to-mp3 library.
// Only listens on 127.0.0.1. Exits on its own once the app window has been closed.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.DJDECK_PORT) || 7373;
const LIB = path.resolve(process.env.DJDECK_LIBRARY || path.join(os.homedir(), 'Music', 'yt-to-mp3'));
const PUB = path.join(__dirname, 'public');
const AUDIO_EXT = /\.(mp3|m4a|aac|wav|ogg|flac)$/i;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.flac': 'audio/flac',
};
const STATIC = new Set(['/index.html', '/app.js', '/style.css', '/player-worklet.js']);

function scan(dir, out) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) scan(p, out);
    else if (AUDIO_EXT.test(e.name)) out.push(p);
  }
  return out;
}

// "8A - 128 BPM - Title", "8A - Title", "Title [128 BPM]" (key from the folder name)
function describe(file) {
  const base = path.basename(file).replace(/\.[^.]+$/, '');
  let key = null, bpm = null, title = base, m;
  if ((m = base.match(/^(\d{1,2}[AB]) - (\d{2,3}(?:\.\d+)?) BPM - (.+)$/i))) { key = m[1]; bpm = Number(m[2]); title = m[3]; }
  else if ((m = base.match(/^(\d{1,2}[AB]) - (.+)$/i))) { key = m[1]; title = m[2]; }
  if ((m = title.match(/^(.*?)\s*\[(\d{2,3}(?:\.\d+)?) BPM\]$/i))) { title = m[1]; if (!bpm) bpm = Number(m[2]); }
  if (!key) { const folder = path.basename(path.dirname(file)); if (/^\d{1,2}[AB]$/i.test(folder)) key = folder; }
  return {
    id: Buffer.from(path.relative(LIB, file), 'utf8').toString('base64url'),
    title, key: key ? key.toUpperCase() : null, bpm,
    added: (() => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } })(),
  };
}

function resolveSong(id) {
  let rel;
  try { rel = Buffer.from(id, 'base64url').toString('utf8'); } catch { return null; }
  const full = path.resolve(LIB, rel);
  if (!full.startsWith(LIB + path.sep) || !AUDIO_EXT.test(full)) return null;
  return fs.existsSync(full) ? full : null;
}

let lastPing = Date.now(), everPinged = false;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = decodeURIComponent(url.pathname);
  const send = (code, body, type = 'text/plain; charset=utf-8') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };

  if (p === '/api/ping') { lastPing = Date.now(); everPinged = true; return send(200, 'ok'); }
  if (p === '/api/library') {
    const songs = scan(LIB, []).map(describe).sort((a, b) => a.title.localeCompare(b.title));
    return send(200, JSON.stringify({ folder: LIB, songs }), 'application/json; charset=utf-8');
  }
  if (p.startsWith('/audio/')) {
    const file = resolveSong(p.slice(7));
    if (!file) return send(404, 'not found');
    const size = fs.statSync(file).size;
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': size, 'Cache-Control': 'no-store' });
    return fs.createReadStream(file).pipe(res);
  }
  const rel = p === '/' ? '/index.html' : p;
  if (STATIC.has(rel)) {
    const file = path.join(PUB, rel);
    return fs.readFile(file, (err, data) => err ? send(500, String(err)) : send(200, data, TYPES[path.extname(file)]));
  }
  send(404, 'not found');
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { console.log(`DJ Deck is already running on port ${PORT}`); process.exit(0); }
  throw e;
});
server.listen(PORT, '127.0.0.1', () => console.log(`DJ Deck: http://127.0.0.1:${PORT}/  library: ${LIB}`));

// Quit when the app window is gone (no ping for 30 s), or if it never opened (3 min).
if (!process.env.DJDECK_STAY) {
  setInterval(() => {
    const idle = Date.now() - lastPing;
    if ((everPinged && idle > 30000) || (!everPinged && idle > 180000)) process.exit(0);
  }, 5000).unref();
}
