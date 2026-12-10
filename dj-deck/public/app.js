'use strict';
/* DJ Deck: two decks, colored waveforms, a mixer, the yt-to-mp3 library, and Pioneer XDJ-AERO MIDI control. */

const $ = (s, r = document) => r.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const OFF_SR = 22050, HOP = 64, BIN_SEC = HOP / OFF_SR;    // waveform resolution: one slice = 2.9 ms
const XO_LOW = 200, XO_HIGH = 2500;                       // band split (Hz) for bass / mids / highs
const WAVE_KEYS = ['peak', 'rms', 'low', 'mid', 'high'];
const SEC_PER_REV = 1.8;          // one jog turn = 1.8 s of audio (like a 33 rpm record)
const JOG_COUNTS = 1215;          // XDJ-AERO jog counts per turn (from its MIDI list)
const RANGES = [0.06, 0.10, 0.16, 0.50];
const WAVE = { low: '#e0427a', mid: '#f5c542', high: '#9eeeff' };
const DECK_COLORS = ['#4cc2ff', '#ff8a3d'];

let ctx = null, master = null, masterMeter = null;
// headphones: cue bus + master tap -> level -> a second Windows output (via an <audio> element)
let phones = null, phonesCueBus = null, phonesMasterTap = null, phonesEl = null, phonesMeter = null;
const decks = [];
const controls = {};
let library = [], view = [], sel = -1, sortBy = 'title', sortDir = 1;
let midiOut = null;
let zoomSec = 8;

/* ============================== small helpers ============================== */
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2600);
}
function fmtTime(s) {
  if (!isFinite(s)) s = 0;
  const neg = s < 0; s = Math.abs(s);
  const m = Math.floor(s / 60), sec = Math.floor(s % 60), t = Math.floor((s * 10) % 10);
  return `${neg ? '-' : ''}${m}:${String(sec).padStart(2, '0')}.${t}`;
}
function keyColor(k) {
  const m = /^(\d{1,2})([AB])$/.exec(k || '');
  if (!m) return '#55607a';
  const hue = ((Number(m[1]) - 1) * 30 + 200) % 360;
  return `hsl(${hue} ${m[2] === 'B' ? 70 : 60}% ${m[2] === 'B' ? 66 : 58}%)`;
}
function shiftKey(k, semis) {                     // playing faster/slower moves the key (no key lock)
  const m = /^(\d{1,2})([AB])$/.exec(k || '');
  if (!m || !semis) return k;
  const n = ((Number(m[1]) - 1 + 7 * semis) % 12 + 12) % 12 + 1;
  return n + m[2];
}
function compatible(a, b) {
  const x = /^(\d{1,2})([AB])$/.exec(a || ''), y = /^(\d{1,2})([AB])$/.exec(b || '');
  if (!x || !y) return false;
  const na = Number(x[1]), nb = Number(y[1]);
  if (x[2] === y[2]) { const d = Math.abs(na - nb); return d === 0 || d === 1 || d === 11; }
  return na === nb;
}

/* ============================== on-screen controls ============================== */
// Every knob/fader is a control with a 0..1 value. MIDI and the mouse both go through setControl().
function setControl(id, v, fromMidi) {
  const c = controls[id]; if (!c) return;
  c.value = clamp(v, 0, 1);
  renderControl(c);
  if (ctx) c.apply(c.value);
  if (fromMidi) flash(c.el);
}
function renderControl(c) {
  if (c.kind === 'knob') c.el.querySelector('i').style.transform = `rotate(${-135 + 270 * c.value}deg)`;
  else {
    const b = c.el.querySelector('b');
    if (c.horizontal) b.style.left = `${c.value * 100}%`;
    else if (c.inverted) b.style.top = `${c.value * 100}%`;
    else b.style.bottom = `${c.value * 100}%`;
  }
  const val = c.el.querySelector('.val');
  if (val && c.label) val.textContent = c.label(c.value);
}
function flash(el) {
  el.classList.add('hot');
  clearTimeout(el._hot); el._hot = setTimeout(() => el.classList.remove('hot'), 350);
}
function makeKnob(parent, id, name, def, apply, label) {
  const el = document.createElement('div');
  el.className = 'knob';
  el.innerHTML = `<div class="dial"><i></i></div><span>${name}</span><div class="val"></div>`;
  parent.appendChild(el);
  const c = controls[id] = { id, el, kind: 'knob', value: def, def, apply, label };
  const dial = el.querySelector('.dial');
  dial.addEventListener('pointerdown', (e) => {
    e.preventDefault(); dial.setPointerCapture(e.pointerId);
    const y0 = e.clientY, v0 = c.value;
    const move = (ev) => setControl(id, v0 + (y0 - ev.clientY) / (ev.shiftKey ? 600 : 180));
    const up = () => { dial.removeEventListener('pointermove', move); dial.removeEventListener('pointerup', up); };
    dial.addEventListener('pointermove', move); dial.addEventListener('pointerup', up);
  });
  dial.addEventListener('dblclick', () => setControl(id, def));
  renderControl(c);
  return c;
}
function makeFader(parent, id, name, def, apply, opts = {}) {
  const el = document.createElement('div');
  el.className = `fader ${opts.horizontal ? 'h' : 'v'}${opts.inverted ? ' inv' : ''}${opts.cls ? ' ' + opts.cls : ''}`;
  el.innerHTML = `<div class="val"></div><div class="track"><b></b></div><span>${name}</span>`;
  parent.appendChild(el);
  const c = controls[id] = { id, el, kind: 'fader', value: def, def, apply, label: opts.label, horizontal: !!opts.horizontal, inverted: !!opts.inverted };
  const track = el.querySelector('.track');
  const at = (ev) => {
    const r = track.getBoundingClientRect();
    if (c.horizontal) return (ev.clientX - r.left) / r.width;
    const y = (ev.clientY - r.top) / r.height;
    return c.inverted ? y : 1 - y;
  };
  track.addEventListener('pointerdown', (e) => {
    e.preventDefault(); track.setPointerCapture(e.pointerId);
    setControl(id, at(e));
    const move = (ev) => setControl(id, at(ev));
    const up = () => { track.removeEventListener('pointermove', move); track.removeEventListener('pointerup', up); };
    track.addEventListener('pointermove', move); track.addEventListener('pointerup', up);
  });
  track.addEventListener('dblclick', () => setControl(id, def));
  renderControl(c);
  return c;
}

/* ============================== audio ============================== */
const ramp = (param, val) => { if (ctx) param.setTargetAtTime(val, ctx.currentTime, 0.012); };
const bipolarDb = (v, lo, hi) => (v < 0.5 ? lo * (1 - 2 * v) : hi * (2 * v - 1));
const fmtDb = (db) => (Math.abs(db) < 0.25 ? '0 dB' : `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`);

function newDeck(i) {
  return {
    i, letter: 'AB'[i], track: null, wave: null, dur: 0, bpm: null, grid: null,
    pos: 0, rateNow: 0, posAt: performance.now(),
    playing: false, holdCue: false, cue: 0, tempo: 0, rangeIdx: 1, synced: false,
    touch: false, jogAcc: 0, jogAt: 0, scratchRate: 0, bend: 0, lastJogMove: 0,
    loop: null, loopBeats: 4, phonesCue: false, loadToken: 0, ui: {},
  };
}
decks.push(newDeck(0), newDeck(1));

function buildAudio(d) {
  d.node = new AudioWorkletNode(ctx, 'deck-player', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
  d.node.port.onmessage = (e) => {
    d.pos = e.data.pos; d.rateNow = e.data.rate; d.posAt = performance.now(); d.posT = e.data.t;
    if (e.data.ended) { d.playing = false; d.holdCue = false; refreshDeck(d); }
  };
  d.trim = ctx.createGain();
  d.low = ctx.createBiquadFilter(); d.low.type = 'lowshelf'; d.low.frequency.value = 220;
  d.mid = ctx.createBiquadFilter(); d.mid.type = 'peaking'; d.mid.frequency.value = 1000; d.mid.Q.value = 0.8;
  d.high = ctx.createBiquadFilter(); d.high.type = 'highshelf'; d.high.frequency.value = 3800;
  d.lp = ctx.createBiquadFilter(); d.lp.type = 'lowpass'; d.lp.frequency.value = 22000; d.lp.Q.value = 1.2;
  d.hp = ctx.createBiquadFilter(); d.hp.type = 'highpass'; d.hp.frequency.value = 10; d.hp.Q.value = 1.2;
  d.fader = ctx.createGain(); d.xf = ctx.createGain();
  d.meter = ctx.createAnalyser(); d.meter.fftSize = 1024; d.meterBuf = new Float32Array(1024); d.peak = 0;
  d.node.connect(d.trim).connect(d.low).connect(d.mid).connect(d.high).connect(d.lp).connect(d.hp).connect(d.fader);
  d.cueSend = ctx.createGain(); d.cueSend.gain.value = d.phonesCue ? 1 : 0;   // pre-fader, like a real mixer
  d.hp.connect(d.cueSend).connect(phonesCueBus);
  d.fader.connect(d.meter);
  d.fader.connect(d.xf).connect(master);
}

async function startAudio() {
  if (ctx) { if (ctx.state !== 'running') await ctx.resume(); return; }
  ctx = new AudioContext({ latencyHint: 'interactive' });
  await ctx.audioWorklet.addModule('/player-worklet.js');
  master = ctx.createGain();
  masterMeter = ctx.createAnalyser(); masterMeter.fftSize = 1024; masterMeter.buf = new Float32Array(1024); masterMeter.peak = 0;
  master.connect(ctx.destination); master.connect(masterMeter);
  phones = ctx.createGain(); phonesCueBus = ctx.createGain(); phonesMasterTap = ctx.createGain();
  phonesMeter = ctx.createAnalyser(); phonesMeter.fftSize = 1024; phonesMeter.buf = new Float32Array(1024); phonesMeter.peak = 0;
  phonesCueBus.connect(phones); master.connect(phonesMasterTap).connect(phones);
  const phonesDest = ctx.createMediaStreamDestination();
  phones.connect(phonesDest); phones.connect(phonesMeter);
  phonesEl = new Audio(); phonesEl.srcObject = phonesDest.stream;
  decks.forEach(buildAudio);
  Object.values(controls).forEach((c) => c.apply(c.value));
  await restoreOutput();
  if (ctx.state !== 'running') await ctx.resume().catch(() => {});
}

function targetRate(d) {
  if (d.touch) return d.scratchRate;
  return d.playing ? (1 + d.tempo) * (1 + d.bend) : 0;
}
function pushRate(d, immediate) { if (d.node) d.node.port.postMessage({ type: 'rate', rate: targetRate(d), immediate: !!immediate }); }
function seek(d, t) {
  if (!d.track) return;
  t = clamp(t, 0, d.dur);
  d.pos = t; d.posAt = performance.now(); d.posT = null;
  d.node.port.postMessage({ type: 'seek', pos: t });
}
// The time on the audio clock of the sound reaching your ears right now (includes the sound card's delay),
// so the waveform under the playhead is exactly what you hear.
function audibleTime() {
  const ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
  if (ts && ts.contextTime > 0 && ts.performanceTime > 0) return ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
  return ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
}
function estPos(d) {
  if (!d.track) return 0;
  const p = (d.posT != null && ctx)
    ? d.pos + d.rateNow * (audibleTime() - d.posT)
    : d.pos + d.rateNow * (performance.now() - d.posAt) / 1000;
  return clamp(p, 0, d.dur);
}

/* ============================== loading & waveform analysis ============================== */
// Splits the song into bass / mids / highs with 24 dB/oct crossovers (like a DJ mixer's EQ bands),
// then measures every 2.9 ms slice: full-band peak, full-band loudness (RMS) and each band's loudness.
async function analyze(ab, bpm) {
  const len = Math.ceil(ab.duration * OFF_SR);
  const off = new OfflineAudioContext(3, len, OFF_SR);
  const src = off.createBufferSource(); src.buffer = ab;
  const bq = (type, f) => { const b = off.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = Math.SQRT1_2; return b; };
  const chain = (...nodes) => { for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]); return nodes[nodes.length - 1]; };
  const merge = off.createChannelMerger(3);
  chain(src, bq('lowpass', XO_LOW), bq('lowpass', XO_LOW)).connect(merge, 0, 0);
  chain(src, bq('highpass', XO_LOW), bq('highpass', XO_LOW), bq('lowpass', XO_HIGH), bq('lowpass', XO_HIGH)).connect(merge, 0, 1);
  chain(src, bq('highpass', XO_HIGH), bq('highpass', XO_HIGH)).connect(merge, 0, 2);
  merge.connect(off.destination); src.start();
  const r = await off.startRendering();
  const Lo = r.getChannelData(0), Mi = r.getChannelData(1), Hi = r.getChannelData(2);

  const n = Math.ceil(len / HOP);
  const peak = new Float32Array(n), eAll = new Float32Array(n), eLo = new Float32Array(n), eMi = new Float32Array(n), eHi = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s0 = i * HOP, s1 = Math.min(len, s0 + HOP);
    let p = 0, a = 0, l = 0, m = 0, h = 0;
    for (let j = s0; j < s1; j++) {
      const x = Lo[j], y = Mi[j], z = Hi[j], s = x + y + z, as = s < 0 ? -s : s;
      if (as > p) p = as;
      a += s * s; l += x * x; m += y * y; h += z * z;
    }
    const c = Math.max(1, s1 - s0);
    peak[i] = p; eAll[i] = a / c; eLo[i] = l / c; eMi[i] = m / c; eHi[i] = h / c;
  }
  // loudness over a short window: bass needs a longer one (its waves are long), highs a very short one
  const rmsOver = (e, rad) => {
    const pre = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + e[i];
    const o = new Float32Array(n);
    for (let i = 0; i < n; i++) { const a = Math.max(0, i - rad), b = Math.min(n, i + rad + 1); o[i] = Math.sqrt((pre[b] - pre[a]) / (b - a)); }
    return o;
  };
  const base = { peak, rms: rmsOver(eAll, 2), low: rmsOver(eLo, 4), mid: rmsOver(eMi, 1), high: rmsOver(eHi, 0) };
  // scale each series so its loud parts reach the top (ignoring the rare extreme spikes)
  for (const k of WAVE_KEYS) {
    const a = base[k], ref = percentile(a, k === 'peak' ? 0.998 : 0.99) || 1;
    for (let i = 0; i < n; i++) a[i] = Math.min(1, a[i] / ref);
  }
  return { levels: buildLevels(base), n, grid: findGrid(base.low, bpm) };
}
function percentile(a, q) {
  const step = Math.max(1, Math.floor(a.length / 20000)), s = [];
  for (let i = 0; i < a.length; i += step) s.push(a[i]);
  s.sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}
// Zoomed-out views use pre-shrunk copies (each level half the size, keeping the max) so they stay exact and fast.
function buildLevels(base) {
  const levels = [base];
  let cur = base;
  while (cur.peak.length > 1) {
    const n = Math.ceil(cur.peak.length / 2), next = {};
    for (const k of WAVE_KEYS) {
      const a = cur[k], o = new Float32Array(n);
      for (let i = 0; i < n; i++) { const x = a[2 * i], y = 2 * i + 1 < a.length ? a[2 * i + 1] : 0; o[i] = x > y ? x : y; }
      next[k] = o;
    }
    levels.push(next); cur = next;
  }
  return levels;
}
// Find where the beats fall: the phase whose beat positions line up with the most bass hits.
function findGrid(low, bpm) {
  if (!bpm) return null;
  const per = 60 / bpm / BIN_SEC, n = low.length, on = new Float32Array(n);
  for (let i = 1; i < n; i++) { const x = low[i] - low[i - 1]; on[i] = x > 0 ? x : 0; }
  let best = 0, bestScore = -1;
  for (let ph = 0; ph < per; ph += 1) {
    let s = 0;
    for (let t = ph; t < n; t += per) { const k = Math.round(t); s += (on[k] || 0) + 0.5 * ((on[k - 1] || 0) + (on[k + 1] || 0)); }
    if (s > bestScore) { bestScore = s; best = ph; }
  }
  return best * BIN_SEC;
}

async function loadTrack(d, song) {
  if (!ctx) { toast('Click Start first'); return; }
  if (d.playing && !d.holdCue) { toast(`Deck ${d.letter} is playing — pause it first`); return; }
  const token = ++d.loadToken;
  d.ui.title.textContent = `Loading… ${song.title}`;
  try {
    const res = await fetch('/audio/' + song.id);
    if (!res.ok) throw new Error(`file not found (${res.status})`);
    const ab = await ctx.decodeAudioData(await res.arrayBuffer());
    if (token !== d.loadToken) return;
    const wave = await analyze(ab, song.bpm);
    if (token !== d.loadToken) return;
    const L = ab.getChannelData(0).slice();
    const R = (ab.numberOfChannels > 1 ? ab.getChannelData(1) : ab.getChannelData(0)).slice();
    d.node.port.postMessage({ type: 'load', L, R, sampleRate: ab.sampleRate }, [L.buffer, R.buffer]);
    Object.assign(d, { track: song, wave, dur: ab.duration, bpm: song.bpm, grid: wave.grid, pos: 0, rateNow: 0, posAt: performance.now(), posT: null,
      cue: 0, ovImg: null, playing: false, holdCue: false, loop: null, synced: false, bend: 0 });
    d.tempo = tempoFromSlider(d);
    d.ovDirty = true;
    refreshDeck(d); renderLibrary();
    toast(`Deck ${d.letter}: ${song.title}`);
  } catch (err) {
    if (token === d.loadToken) { d.ui.title.textContent = d.track ? d.track.title : 'No track'; toast(`Couldn't load: ${err.message}`); }
  }
}

/* ============================== deck actions ============================== */
function tempoFromSlider(d) { return (controls['tempo' + d.i].value - 0.5) * 2 * RANGES[d.rangeIdx]; }
function togglePlay(d) {
  if (!d.track) return toast(`Load a song on deck ${d.letter} first`);
  if (d.holdCue) { d.holdCue = false; d.playing = true; }
  else d.playing = !d.playing;
  pushRate(d); refreshDeck(d);
}
function cueDown(d) {
  if (!d.track) return;
  if (d.playing) { d.playing = false; pushRate(d, true); seek(d, d.cue); }
  else {
    const p = estPos(d);
    if (Math.abs(p - d.cue) < 0.03) { d.holdCue = true; d.playing = true; pushRate(d); }
    else { d.cue = p; seek(d, p); }
  }
  refreshDeck(d);
}
function cueUp(d) {
  if (!d.holdCue) return;
  d.holdCue = false; d.playing = false; pushRate(d, true); seek(d, d.cue); refreshDeck(d);
}
function jumpToStart(d) { if (d.track) { seek(d, 0); d.cue = 0; refreshDeck(d); } }
function sync(d) {
  const o = decks[1 - d.i];
  if (!d.track || !o.track || !d.bpm || !o.bpm) return toast('Sync needs a song with a BPM on both decks');
  const other = o.bpm * (1 + o.tempo);
  const target = [other / 2, other, other * 2].reduce((a, b) => (Math.abs(b - d.bpm) < Math.abs(a - d.bpm) ? b : a));
  d.tempo = clamp(target / d.bpm - 1, -0.5, 0.5); d.synced = true;
  pushRate(d); refreshDeck(d);
}
function cycleRange(d) {
  d.rangeIdx = (d.rangeIdx + 1) % RANGES.length;
  if (!d.synced) { d.tempo = tempoFromSlider(d); pushRate(d); }
  renderControl(controls['tempo' + d.i]); refreshDeck(d);
}
function toggleLoop(d) {
  if (!d.track) return;
  if (d.loop) d.loop = null;
  else {
    const len = d.loopBeats * 60 / (d.bpm || 120);
    let a = estPos(d);
    if (d.bpm && d.grid != null) { const per = 60 / d.bpm; a = d.grid + Math.round((a - d.grid) / per) * per; }
    d.loop = { a, b: a + len };
  }
  d.node.port.postMessage({ type: 'loop', loop: d.loop }); refreshDeck(d);
}
function loopSize(d, dir) {
  d.loopBeats = clamp(dir > 0 ? d.loopBeats * 2 : d.loopBeats / 2, 1 / 8, 32);
  if (d.loop) { d.loop.b = d.loop.a + d.loopBeats * 60 / (d.bpm || 120); d.node.port.postMessage({ type: 'loop', loop: d.loop }); }
  refreshDeck(d);
}
// Jog wheel. top=true is the top plate (scratch while pressed), false is the outer ring (nudge).
function jog(d, delta, top, search) {
  if (!d.track) return;
  d.lastJogMove = performance.now();
  if (search) { seek(d, estPos(d) + delta * 0.15); return; }
  if (d.touch && top) { d.jogAcc += delta; return; }
  if (!d.playing) { seek(d, estPos(d) + delta / JOG_COUNTS * SEC_PER_REV * 0.5); return; }
  d.bend = clamp(d.bend + delta * 0.003, -0.25, 0.25); pushRate(d);
}
function setTouch(d, on) {
  if (!d.track) return;
  d.touch = on; d.jogAcc = 0; d.jogAt = performance.now(); d.scratchRate = 0;
  pushRate(d); refreshDeck(d);
}
setInterval(() => {                       // turns jog movement into scratch speed, and lets nudges fade out
  const now = performance.now();
  for (const d of decks) {
    if (!d.track || !d.node) continue;
    if (d.touch) {
      const dt = Math.max(0.004, (now - d.jogAt) / 1000); d.jogAt = now;
      d.scratchRate = clamp((d.jogAcc / JOG_COUNTS * SEC_PER_REV) / dt, -6, 6); d.jogAcc = 0;
      pushRate(d);
    } else if (d.bend !== 0) {
      d.bend *= 0.82; if (Math.abs(d.bend) < 0.001) d.bend = 0;
      pushRate(d);
    }
  }
}, 10);

/* ============================== building the screen ============================== */
function buildDeckUI(d) {
  const root = document.querySelector(`.deck[data-deck="${d.i}"]`);
  root.innerHTML = `
    <div class="deck-head"><span class="letter">${d.letter}</span><div class="title">No track</div></div>
    <div class="readouts">
      <div class="readout"><small>Key</small><span class="key">--</span><span class="shift"></span></div>
      <div class="readout"><small>BPM</small><span class="bpm">--</span></div>
      <div class="readout"><small>Tempo</small><span class="tempoRead">0.00%</span></div>
      <div class="readout"><small>Remaining</small><span class="time">-0:00.0</span></div>
    </div>
    <canvas class="overview"></canvas>
    <div class="deck-body">
      <div class="platter"><div class="disc"><i></i></div><div class="center"></div></div>
      <div class="tempo-col"><button class="small-btn range">±10%</button></div>
    </div>
    <div class="transport">
      <button class="cue">CUE</button><button class="play">PLAY</button>
      <button class="sync">SYNC</button><button class="loop">LOOP 4</button>
    </div>`;
  d.ui = {
    root, title: $('.title', root), key: $('.key', root), shift: $('.shift', root), bpm: $('.bpm', root),
    tempo: $('.tempoRead', root), time: $('.time', root), overview: $('.overview', root),
    platter: $('.platter', root), disc: $('.disc', root), center: $('.center', root),
    play: $('.play', root), cue: $('.cue', root), sync: $('.sync', root), loop: $('.loop', root), range: $('.range', root),
  };
  makeFader($('.tempo-col', root), 'tempo' + d.i, 'Tempo', 0.5, () => {
    d.synced = false; d.tempo = tempoFromSlider(d); pushRate(d);
  }, { inverted: true, cls: 'tempo', label: (v) => `${((v - 0.5) * 2 * RANGES[d.rangeIdx] * 100).toFixed(1)}%` });
  $('.tempo-col', root).appendChild(d.ui.range);
  d.ui.play.onclick = () => togglePlay(d);
  d.ui.cue.addEventListener('pointerdown', () => cueDown(d));
  d.ui.cue.addEventListener('pointerup', () => cueUp(d));
  d.ui.cue.addEventListener('pointerleave', () => cueUp(d));
  d.ui.sync.onclick = () => sync(d);
  d.ui.loop.onclick = () => toggleLoop(d);
  d.ui.loop.oncontextmenu = (e) => { e.preventDefault(); loopSize(d, e.shiftKey ? -1 : 1); };
  d.ui.range.onclick = () => cycleRange(d);
  d.ui.overview.addEventListener('pointerdown', (e) => {
    if (!d.track) return;
    const r = d.ui.overview.getBoundingClientRect();
    seek(d, (e.clientX - r.left) / r.width * d.dur);
  });
  // drag the platter with the mouse = scratch
  d.ui.platter.addEventListener('pointerdown', (e) => {
    if (!d.track) return;
    d.ui.platter.setPointerCapture(e.pointerId); setTouch(d, true);
    const r = d.ui.platter.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    let last = Math.atan2(e.clientY - cy, e.clientX - cx);
    const move = (ev) => {
      const a = Math.atan2(ev.clientY - cy, ev.clientX - cx);
      let da = a - last; if (da > Math.PI) da -= 2 * Math.PI; if (da < -Math.PI) da += 2 * Math.PI; last = a;
      jog(d, da / (2 * Math.PI) * JOG_COUNTS, true);
    };
    const up = () => { d.ui.platter.removeEventListener('pointermove', move); d.ui.platter.removeEventListener('pointerup', up); setTouch(d, false); };
    d.ui.platter.addEventListener('pointermove', move); d.ui.platter.addEventListener('pointerup', up);
  });
}

function buildMixer() {
  const m = $('#mixer');
  m.innerHTML = `<h3>Mixer</h3><div class="mix-cols"><div class="chan" data-ch="0"></div><div class="center-col"></div><div class="chan" data-ch="1"></div></div>
    <div class="xf"></div>`;
  for (const d of decks) {
    const col = m.querySelector(`.chan[data-ch="${d.i}"]`);
    col.innerHTML = `<div class="head">${d.letter}</div>`;
    const i = d.i;
    makeKnob(col, 'trim' + i, 'Trim', 0.5, (v) => ramp(decks[i].trim.gain, v < 0.01 ? 0 : Math.pow(10, bipolarDb(v, -24, 9) / 20)), (v) => fmtDb(bipolarDb(v, -24, 9)));
    makeKnob(col, 'hi' + i, 'Hi', 0.5, (v) => ramp(decks[i].high.gain, bipolarDb(v, -40, 6)), (v) => fmtDb(bipolarDb(v, -40, 6)));
    makeKnob(col, 'mid' + i, 'Mid', 0.5, (v) => ramp(decks[i].mid.gain, bipolarDb(v, -40, 6)), (v) => fmtDb(bipolarDb(v, -40, 6)));
    makeKnob(col, 'low' + i, 'Low', 0.5, (v) => ramp(decks[i].low.gain, bipolarDb(v, -40, 6)), (v) => fmtDb(bipolarDb(v, -40, 6)));
    makeKnob(col, 'filter' + i, 'Filter', 0.5, (v) => applyFilter(decks[i], v), (v) => (Math.abs(v - 0.5) < 0.02 ? 'off' : v < 0.5 ? 'low-pass' : 'high-pass'));
    const cue = document.createElement('button'); cue.className = 'cue-btn'; cue.textContent = 'CUE';
    cue.onclick = () => togglePhonesCue(d);
    col.appendChild(cue); d.ui.phones = cue;
    makeFader(col, 'fader' + i, 'Volume', 0.8, (v) => ramp(decks[i].fader.gain, v * v), { label: (v) => `${Math.round(v * 100)}%` });
  }
  const center = m.querySelector('.center-col');
  center.innerHTML = `<div class="meters"><div class="vu"><b id="vu0"></b></div><div class="vu"><b id="vu1"></b></div></div>`;
  makeKnob(center, 'master', 'Master', 0.8, (v) => ramp(master.gain, v * v * 1.25), (v) => `${Math.round(v * 100)}%`);
  makeKnob(center, 'pmix', 'Phones mix', 0, (v) => {
    ramp(phonesCueBus.gain, Math.cos(v * Math.PI / 2)); ramp(phonesMasterTap.gain, Math.sin(v * Math.PI / 2));
  }, (v) => (v < 0.03 ? 'cue' : v > 0.97 ? 'master' : `${Math.round((1 - v) * 100)}% cue`));
  makeKnob(center, 'plevel', 'Phones vol', 0.7, (v) => ramp(phones.gain, v * v * 1.25), (v) => `${Math.round(v * 100)}%`);
  center.insertAdjacentHTML('beforeend', '<div class="vu phones-vu" title="Headphone level"><b id="vuPhones"></b></div>');
  makeFader(m.querySelector('.xf'), 'xfader', 'Crossfader', 0.5, (v) => {
    ramp(decks[0].xf.gain, Math.cos(v * Math.PI / 2) * Math.SQRT2 > 1 ? 1 : Math.cos(v * Math.PI / 2) * Math.SQRT2);
    ramp(decks[1].xf.gain, Math.sin(v * Math.PI / 2) * Math.SQRT2 > 1 ? 1 : Math.sin(v * Math.PI / 2) * Math.SQRT2);
  }, { horizontal: true, label: (v) => (Math.abs(v - 0.5) < 0.02 ? 'center' : v < 0.5 ? `A ${Math.round((0.5 - v) * 200)}%` : `B ${Math.round((v - 0.5) * 200)}%`) });
}
function togglePhonesCue(d) {
  d.phonesCue = !d.phonesCue;
  if (d.phonesCue && !$('#phonesSelect').value) toast('Pick where your headphones are plugged in: "Headphones" at the top');
  refreshDeck(d);
}
function applyFilter(d, v) {
  const x = v - 0.5;
  if (Math.abs(x) < 0.02) { ramp(d.lp.frequency, 22000); ramp(d.hp.frequency, 10); }
  else if (x < 0) { ramp(d.lp.frequency, 22000 * Math.pow(70 / 22000, (-x - 0.02) / 0.48)); ramp(d.hp.frequency, 10); }
  else { ramp(d.hp.frequency, 10 * Math.pow(9000 / 10, (x - 0.02) / 0.48)); ramp(d.lp.frequency, 22000); }
}

function refreshDeck(d) {
  const u = d.ui;
  u.title.textContent = d.track ? d.track.title : 'No track';
  u.title.title = u.title.textContent;
  u.play.classList.toggle('on', d.playing && !d.holdCue);
  u.cue.classList.toggle('on', !!d.track && !d.playing);
  u.sync.classList.toggle('on', d.synced);
  u.loop.classList.toggle('on', !!d.loop);
  u.loop.textContent = `LOOP ${d.loopBeats >= 1 ? d.loopBeats : '1/' + Math.round(1 / d.loopBeats)}`;
  u.range.textContent = `±${Math.round(RANGES[d.rangeIdx] * 100)}%`;
  u.platter.classList.toggle('touched', d.touch);
  if (u.phones) u.phones.classList.toggle('on', d.phonesCue);
  if (d.cueSend) ramp(d.cueSend.gain, d.phonesCue ? 1 : 0);
  u.center.textContent = d.touch ? 'SCRATCH' : '';
  const ctl = controls['tempo' + d.i]; if (ctl) renderControl(ctl);
  sendLeds(d);
}

/* ============================== drawing ============================== */
function fitCanvas(cv) {
  const dpr = window.devicePixelRatio || 1, w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; return true; }
  return false;
}
let waveMode = (() => { try { return localStorage.getItem('djdeck.waveMode') || '3band'; } catch { return '3band'; } })();

// Value of every series for each screen column from tStart onward.
// Zoomed out: exact maximum of all slices under the column. Zoomed in: smooth interpolation between slices.
function columns(d, slot, tStart, perPx, W) {
  d.cols = d.cols || {};
  let c = d.cols[slot];
  if (!c || c.W !== W) { c = d.cols[slot] = { W }; for (const k of WAVE_KEYS) c[k] = new Float32Array(W); }
  const levels = d.wave.levels, bpp = perPx / BIN_SEC;
  if (bpp <= 1) {
    const lv = levels[0], n = lv.peak.length;
    for (let x = 0; x < W; x++) {
      const f = (tStart + (x + 0.5) * perPx) / BIN_SEC - 0.5, i = Math.floor(f), fr = f - i;
      const ok0 = i >= 0 && i < n, ok1 = i + 1 >= 0 && i + 1 < n;
      for (const k of WAVE_KEYS) { const a = lv[k], v0 = ok0 ? a[i] : 0, v1 = ok1 ? a[i + 1] : 0; c[k][x] = v0 + (v1 - v0) * fr; }
    }
  } else {
    const L = Math.min(levels.length - 1, Math.floor(Math.log2(bpp))), lv = levels[L], n = lv.peak.length, bs = BIN_SEC * Math.pow(2, L);
    for (let x = 0; x < W; x++) {
      const t0 = tStart + x * perPx;
      let i0 = Math.floor(t0 / bs), i1 = Math.floor((t0 + perPx) / bs);
      if (i1 < 0 || i0 >= n) { for (const k of WAVE_KEYS) c[k][x] = 0; continue; }
      i0 = Math.max(0, i0); i1 = Math.min(n - 1, Math.max(i0, i1));
      for (const k of WAVE_KEYS) { const a = lv[k]; let m = 0; for (let i = i0; i <= i1; i++) if (a[i] > m) m = a[i]; c[k][x] = m; }
    }
  }
  return c;
}
function envelope(g, ys, W, mid, amp, fill) {        // filled shape, mirrored around the center line
  g.beginPath(); g.moveTo(0, mid - ys[0] * amp);
  for (let x = 1; x < W; x++) g.lineTo(x, mid - ys[x] * amp);
  for (let x = W - 1; x >= 0; x--) g.lineTo(x, mid + ys[x] * amp);
  g.closePath(); g.fillStyle = fill; g.fill();
}
function outline(g, ys, W, mid, amp, stroke, lw) {
  g.beginPath(); g.moveTo(0, mid - ys[0] * amp);
  for (let x = 1; x < W; x++) g.lineTo(x, mid - ys[x] * amp);
  g.moveTo(0, mid + ys[0] * amp);
  for (let x = 1; x < W; x++) g.lineTo(x, mid + ys[x] * amp);
  g.strokeStyle = stroke; g.lineWidth = lw; g.stroke();
}
const BAND_FILL = { low: ['#ff4d88', '#9c1a4c'], mid: ['#ffd44f', '#c47f0c'], high: ['#f2fdff', '#78cfe9'] };
function bandFill(g, H, key) {
  const [edge, center] = BAND_FILL[key], gr = g.createLinearGradient(0, 0, 0, H);
  gr.addColorStop(0, edge); gr.addColorStop(0.5, center); gr.addColorStop(1, edge);
  return gr;
}
function paint3(g, c, W, mid, H, dpr) {             // 3-band: bass at the back, highs in front
  envelope(g, c.low, W, mid, mid * 0.96, bandFill(g, H, 'low'));
  envelope(g, c.mid, W, mid, mid * 0.72, bandFill(g, H, 'mid'));
  envelope(g, c.high, W, mid, mid * 0.46, bandFill(g, H, 'high'));
  outline(g, c.peak, W, mid, mid * 0.98, 'rgba(255,255,255,.18)', dpr);
}
function paintRGB(g, c, W, mid) {                   // RGB: color = sound (red bass, green mids, blue highs)
  for (let x = 0; x < W; x++) {
    const hp = c.peak[x] * mid * 0.97;
    if (hp < 0.5) continue;
    const lo = c.low[x], mi = c.mid[x], hi = c.high[x];
    const wl = lo * lo * lo * lo * 1.6, wm = mi * mi * mi * mi, wh = hi * hi * hi * hi * 1.2, s = wl + wm + wh || 1;   // strongest band wins the color
    const r = (255 * wl + 50 * wm + 70 * wh) / s | 0, gg = (40 * wl + 225 * wm + 140 * wh) / s | 0, b = (70 * wl + 80 * wm + 255 * wh) / s | 0;
    const hr = Math.min(hp, c.rms[x] * mid * 0.97);
    g.fillStyle = `rgba(${r},${gg},${b},.42)`; g.fillRect(x, mid - hp, 1, 2 * hp);
    g.fillStyle = `rgb(${r},${gg},${b})`; g.fillRect(x, mid - hr, 1, 2 * hr);
  }
}
function paintWave(g, c, W, mid, H, dpr) { if (waveMode === 'rgb') paintRGB(g, c, W, mid); else paint3(g, c, W, mid, H, dpr); }

function drawGrid(g, d, tStart, perPx, W, H, dpr, front) {
  if (!d.bpm || d.grid == null) return;
  const per = 60 / d.bpm, tEnd = tStart + W * perPx, pxBeat = per / perPx;
  if (pxBeat < 3 * dpr) return;
  g.font = `600 ${10 * dpr}px Segoe UI`;
  for (let k = Math.ceil((tStart - d.grid) / per); d.grid + k * per <= tEnd; k++) {
    const x = Math.round((d.grid + k * per - tStart) / perPx), bar = ((k % 4) + 4) % 4 === 0;
    if (!front) { if (bar) { g.fillStyle = 'rgba(255,255,255,.09)'; g.fillRect(x, 0, dpr, H); } continue; }
    const th = H * (bar ? 0.15 : 0.07), w = bar ? 2 * dpr : dpr;
    g.fillStyle = bar ? 'rgba(255,255,255,.9)' : 'rgba(255,255,255,.45)';
    g.fillRect(x - w / 2, 0, w, th); g.fillRect(x - w / 2, H - th, w, th);
    const barNo = Math.floor(k / 4) + 1;
    if (bar && barNo >= 1 && pxBeat * 4 > 34 * dpr) { g.fillStyle = 'rgba(255,255,255,.6)'; g.fillText(String(barNo), x + 4 * dpr, 12 * dpr); }
  }
}
function drawZoom(d, cv) {
  fitCanvas(cv);
  const g = cv.getContext('2d'), W = cv.width, H = cv.height, mid = H / 2, dpr = window.devicePixelRatio || 1;
  g.fillStyle = '#05060a'; g.fillRect(0, 0, W, H);
  if (!d.wave) {
    g.fillStyle = '#3a4152'; g.font = `${12 * dpr}px Segoe UI`; g.textAlign = 'center';
    g.fillText(`Deck ${d.letter}: load a song from the library below`, W / 2, mid + 4 * dpr); g.textAlign = 'start'; return;
  }
  const pos = estPos(d), perPx = zoomSec / W, tStart = pos - zoomSec / 2, tx = (t) => (t - tStart) / perPx;
  if (d.loop) {
    const xa = tx(d.loop.a), xb = tx(d.loop.b);
    g.fillStyle = 'rgba(61,220,132,.14)'; g.fillRect(xa, 0, xb - xa, H);
    g.fillStyle = 'rgba(61,220,132,.85)'; g.fillRect(xa, 0, dpr, H); g.fillRect(xb - dpr, 0, dpr, H);
  }
  drawGrid(g, d, tStart, perPx, W, H, dpr, false);
  g.fillStyle = 'rgba(255,255,255,.06)'; g.fillRect(0, mid - dpr / 2, W, dpr);
  paintWave(g, columns(d, 'zoom', tStart, perPx, W), W, mid, H, dpr);
  g.fillStyle = 'rgba(5,6,10,.4)'; g.fillRect(0, 0, W / 2, H);           // already played = darker
  drawGrid(g, d, tStart, perPx, W, H, dpr, true);
  const xc = tx(d.cue);
  if (xc >= -10 && xc <= W + 10) {
    g.fillStyle = 'rgba(255,197,61,.5)'; g.fillRect(xc - dpr / 2, 0, dpr, H);
    g.fillStyle = '#ffc53d'; g.beginPath(); g.moveTo(xc - 6 * dpr, 0); g.lineTo(xc + 6 * dpr, 0); g.lineTo(xc, 9 * dpr); g.fill();
  }
  g.save(); g.shadowColor = DECK_COLORS[d.i]; g.shadowBlur = 14 * dpr;
  g.fillStyle = '#ffffff'; g.fillRect(W / 2 - dpr, 0, 2 * dpr, H); g.restore();
  g.fillStyle = DECK_COLORS[d.i];
  g.beginPath(); g.moveTo(W / 2 - 6 * dpr, 0); g.lineTo(W / 2 + 6 * dpr, 0); g.lineTo(W / 2, 7 * dpr); g.fill();
  g.beginPath(); g.moveTo(W / 2 - 6 * dpr, H); g.lineTo(W / 2 + 6 * dpr, H); g.lineTo(W / 2, H - 7 * dpr); g.fill();
}
function drawOverview(d) {
  const cv = d.ui.overview;
  const resized = fitCanvas(cv);
  const g = cv.getContext('2d'), W = cv.width, H = cv.height, dpr = window.devicePixelRatio || 1;
  if (!d.wave) { g.fillStyle = '#07080b'; g.fillRect(0, 0, W, H); return; }
  if (resized || d.ovDirty || !d.ovImg || d.ovMode !== waveMode) {
    const off = d.ovImg || document.createElement('canvas'); off.width = W; off.height = H;
    const og = off.getContext('2d'); og.fillStyle = '#07080b'; og.fillRect(0, 0, W, H);
    paintWave(og, columns(d, 'overview', 0, d.dur / W, W), W, H / 2, H, dpr);
    og.fillStyle = 'rgba(255,255,255,.35)';                               // a tick every minute
    for (let m = 1; m * 60 < d.dur; m++) og.fillRect(Math.round(m * 60 / d.dur * W), H - 5 * dpr, dpr, 5 * dpr);
    d.ovImg = off; d.ovDirty = false; d.ovMode = waveMode;
  }
  g.drawImage(d.ovImg, 0, 0);
  const x = estPos(d) / d.dur * W;
  g.fillStyle = 'rgba(5,6,10,.55)'; g.fillRect(0, 0, x, H);
  if (d.loop) { g.fillStyle = 'rgba(61,220,132,.35)'; g.fillRect(d.loop.a / d.dur * W, 0, Math.max(dpr, (d.loop.b - d.loop.a) / d.dur * W), H); }
  g.fillStyle = '#ffc53d'; g.fillRect(d.cue / d.dur * W - dpr / 2, 0, dpr * 1.5, H);
  g.fillStyle = '#fff'; g.fillRect(x - dpr, 0, 2 * dpr, H);
}
function setWaveMode(m) {
  waveMode = m; try { localStorage.setItem('djdeck.waveMode', m); } catch {}
  $('#waveMode').textContent = `Colors: ${m === 'rgb' ? 'RGB' : '3-band'}`;
}
function peakOf(an, buf) {
  an.getFloatTimeDomainData(buf); let p = 0;
  for (let i = 0; i < buf.length; i++) { const a = Math.abs(buf[i]); if (a > p) p = a; }
  return p;
}
const zoomCanvases = [...document.querySelectorAll('#waves .wave canvas')];
function frame() {
  for (const d of decks) {
    drawZoom(d, zoomCanvases[d.i]);
    drawOverview(d);
    const u = d.ui, pos = estPos(d);
    u.disc.style.transform = `rotate(${(pos / SEC_PER_REV) * 360}deg)`;
    u.platter.classList.toggle('moving', performance.now() - d.lastJogMove < 120);
    const rate = 1 + d.tempo;
    const semis = d.track ? Math.round(12 * Math.log2(rate)) : 0;
    setText(u.key, d.track ? (d.track.key || '?') : '--');
    u.key.style.color = d.track && d.track.key ? keyColor(d.track.key) : '';
    setText(u.shift, semis ? `→ ${shiftKey(d.track.key, semis) || ''} (${semis > 0 ? '+' : ''}${semis})` : '');
    setText(u.bpm, d.bpm ? (d.bpm * rate).toFixed(1) : '--');
    setText(u.tempo, `${d.tempo >= 0 ? '+' : ''}${(d.tempo * 100).toFixed(2)}%`);
    setText(u.time, d.track ? fmtTime(-(d.dur - pos)) : '-0:00.0');
    if (d.meter) {
      d.peak = Math.max(peakOf(d.meter, d.meterBuf), d.peak * 0.9);
      $('#vu' + d.i).style.height = `${Math.min(100, d.peak * 100)}%`;
    }
  }
  if (masterMeter) {
    masterMeter.peak = Math.max(peakOf(masterMeter, masterMeter.buf), masterMeter.peak * 0.9);
    $('#masterMeter').style.width = `${Math.min(100, masterMeter.peak * 100)}%`;
  }
  if (phonesMeter) {
    phonesMeter.peak = Math.max(peakOf(phonesMeter, phonesMeter.buf), phonesMeter.peak * 0.9);
    $('#vuPhones').style.height = `${Math.min(100, phonesMeter.peak * 100)}%`;
  }
  requestAnimationFrame(frame);
}
function setText(el, s) { if (el.textContent !== s) el.textContent = s; }

/* ============================== library ============================== */
async function loadLibrary() {
  try {
    const r = await fetch('/api/library'); const j = await r.json();
    library = j.songs; $('#libInfo').textContent = `${library.length} songs in ${j.folder}`;
  } catch (e) { $('#libInfo').textContent = 'Could not read the library'; }
  renderLibrary();
}
function renderLibrary() {
  const q = $('#search').value.trim().toLowerCase();
  const playingKey = decks.filter((d) => d.track && d.playing).map((d) => d.track.key)[0] || decks.map((d) => d.track && d.track.key).find(Boolean);
  view = library.filter((s) => {
    if ($('#matchOnly').checked && playingKey && !compatible(s.key, playingKey)) return false;
    if (!q) return true;
    if (/^\d{1,2}[ab]$/i.test(q)) return (s.key || '').toLowerCase() === q;
    if (/^\d{2,3}$/.test(q) && s.bpm) return Math.abs(s.bpm - Number(q)) <= 3;
    return s.title.toLowerCase().includes(q) || (s.key || '').toLowerCase() === q;
  });
  view.sort((a, b) => {
    let x = a[sortBy], y = b[sortBy];
    if (sortBy === 'key') { x = keySortVal(x); y = keySortVal(y); }
    if (x == null) return 1; if (y == null) return -1;
    return (typeof x === 'string' ? x.localeCompare(y) : x - y) * sortDir;
  });
  sel = clamp(sel, -1, view.length - 1);
  const loaded = decks.map((d) => d.track && d.track.id);
  $('#libBody').innerHTML = view.map((s, i) => `
    <tr data-i="${i}" class="${i === sel ? 'sel' : ''} ${loaded[0] === s.id ? 'loaded-0' : ''} ${loaded[1] === s.id ? 'loaded-1' : ''}">
      <td class="k">${s.key ? `<span class="keychip" style="background:${keyColor(s.key)}">${s.key}</span>` : ''}</td>
      <td class="n">${s.bpm ?? ''}</td>
      <td class="t" title="${escapeHtml(s.title)}">${escapeHtml(s.title)}</td>
      <td class="act"><button class="load a" data-deck="0">A</button> <button class="load b" data-deck="1">B</button></td>
    </tr>`).join('');
}
function keySortVal(k) { const m = /^(\d{1,2})([AB])$/.exec(k || ''); return m ? Number(m[1]) * 2 + (m[2] === 'B' ? 1 : 0) : null; }
function escapeHtml(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function selectRow(i) {
  if (!view.length) return;
  sel = clamp(i, 0, view.length - 1);
  document.querySelectorAll('#libBody tr').forEach((tr) => tr.classList.toggle('sel', Number(tr.dataset.i) === sel));
  const row = document.querySelector(`#libBody tr[data-i="${sel}"]`); if (row) row.scrollIntoView({ block: 'nearest' });
}
function loadSelected(deckIdx) {
  if (sel < 0 || !view[sel]) return toast('Pick a song in the library first (turn the browse knob)');
  loadTrack(decks[deckIdx], view[sel]);
}
$('#libBody').addEventListener('click', (e) => {
  const tr = e.target.closest('tr'); if (!tr) return;
  selectRow(Number(tr.dataset.i));
  const b = e.target.closest('button.load'); if (b) loadTrack(decks[Number(b.dataset.deck)], view[Number(tr.dataset.i)]);
});
$('#libBody').addEventListener('dblclick', (e) => {
  const tr = e.target.closest('tr'); if (!tr || e.target.closest('button')) return;
  const d = decks.find((x) => !x.playing) || decks[0];
  loadTrack(d, view[Number(tr.dataset.i)]);
});
document.querySelectorAll('th[data-sort]').forEach((th) => th.addEventListener('click', () => {
  const k = th.dataset.sort; if (sortBy === k) sortDir = -sortDir; else { sortBy = k; sortDir = 1; }
  renderLibrary();
}));
$('#search').addEventListener('input', renderLibrary);
$('#matchOnly').addEventListener('change', renderLibrary);
$('#refresh').addEventListener('click', loadLibrary);
document.querySelectorAll('#waves canvas').forEach((cv) => cv.addEventListener('wheel', (e) => {
  e.preventDefault(); zoomSec = clamp(zoomSec * (e.deltaY > 0 ? 1.15 : 1 / 1.15), 1, 40);
}, { passive: false }));
$('#waveMode').addEventListener('click', () => setWaveMode(waveMode === 'rgb' ? '3band' : 'rgb'));
setWaveMode(waveMode);

/* ============================== XDJ-AERO MIDI ============================== */
// Message numbers come from the XDJ-AERO "List of MIDI Messages" and were checked against the real unit.
// Decks: MIDI channel 1 = A, 2 = B. Mixer: channel 7. 14-bit knobs send MSB (CC n) then LSB (CC n+32).
const MIXER_CC = { 3: 'trim0', 4: 'trim1', 7: 'hi0', 8: 'hi1', 11: 'mid0', 12: 'mid1', 15: 'low0', 16: 'low1',
  27: 'filter0', 28: 'filter1', 19: 'fader0', 21: 'fader1', 31: 'xfader', 0: 'master', 1: 'pmix', 2: 'plevel' };
const MIXER_NAMES = { 3: 'Trim A', 4: 'Trim B', 7: 'EQ Hi A', 8: 'EQ Hi B', 11: 'EQ Mid A', 12: 'EQ Mid B', 15: 'EQ Low A', 16: 'EQ Low B',
  27: 'Filter A', 28: 'Filter B', 19: 'Volume A', 21: 'Volume B', 31: 'Crossfader', 0: 'Master', 1: 'Phones mix', 2: 'Phones level', 20: 'Mic level', 22: 'Mic EQ' };
const msb = {};
function hiRes(ch, cc, val) {                 // returns 0..1 for a 14-bit control, or null for an LSB-less MSB we should wait on
  const k = ch * 128 + (cc % 32);
  if (cc < 32) { msb[k] = { m: val, l: (msb[k] && msb[k].l) || 0 }; return ((val << 7) | msb[k].l) / 16383; }
  const e = msb[k] || { m: 0 }; e.l = val; msb[k] = e;
  return ((e.m << 7) | val) / 16383;
}
const relDelta = (v) => (v >= 54 && v <= 74 ? v - 64 : v < 64 ? v : v - 128);

function onMidi(ev) {
  const [st, d1, d2 = 0] = ev.data;
  const type = st & 0xf0, ch = st & 0x0f;
  const on = type === 0x90 && d2 > 0, off = type === 0x80 || (type === 0x90 && d2 === 0);

  if (ch <= 1) {                                    // ---------- decks ----------
    const d = decks[ch];
    if (type === 0xb0) {
      if (d1 === 0 || d1 === 32 || d1 === 5 || d1 === 37) {
        const v = hiRes(ch, d1, d2); setControl('tempo' + ch, v, true); if (d1 < 32) log(d, 'Tempo slider', `${(d.tempo * 100).toFixed(2)}%`); return;
      }
      if (d1 === 2 || d1 === 7) { jog(d, d2 - 64, true, d1 === 7); log(d, d.touch ? 'Jog scratch' : d1 === 7 ? 'Jog search' : 'Jog (top)', signed(d2 - 64)); return; }
      if (d1 === 1 || d1 === 6) { jog(d, d2 - 64, false, d1 === 6); log(d, d1 === 6 ? 'Jog search' : 'Jog (edge)', signed(d2 - 64)); return; }
      if (d1 === 64 || d1 === 65) { const s = relDelta(d2); selectRow(sel + s); log(d, 'Browse', signed(s)); return; }
      if (d1 === 19 || d1 === 79) { const s = relDelta(d2); loopSize(d, s); log(d, 'Loop size', d.ui.loop.textContent); return; }
    }
    if (on || off) {
      switch (d1) {
        case 11: if (on) togglePlay(d); log(d, 'Play', on ? 'press' : 'release'); return;
        case 12: on ? cueDown(d) : cueUp(d); log(d, 'Cue', on ? 'press' : 'release'); return;
        case 72: if (on) jumpToStart(d); log(d, 'Cue + Shift', 'to start'); return;
        case 54: case 103: setTouch(d, on); log(d, 'Jog press', on ? 'touch' : 'release'); return;
        case 66: case 67: if (on) loadSelected(ch); log(d, 'Load', on ? 'press' : 'release'); return;
        case 88: if (on) sync(d); log(d, 'Sync', on ? 'press' : 'release'); return;
        case 27: if (on) cycleRange(d); log(d, 'Tempo range', d.ui.range.textContent); return;
        case 20: if (on) toggleLoop(d); log(d, 'Loop', on ? 'press' : 'release'); return;
        case 80: if (on && !d.loop) toggleLoop(d); log(d, 'Reloop', on ? 'press' : 'release'); return;
      }
    }
  } else if (ch === 6) {                            // ---------- mixer ----------
    if (type === 0xb0) {
      const base = d1 % 32, id = MIXER_CC[base];
      const v = hiRes(ch, d1, d2);
      if (id) setControl(id, v, true);
      if (d1 < 32) log(null, MIXER_NAMES[base] || `Mixer knob ${base}`, `${Math.round(v * 100)}%`);
      return;
    }
    if ((on || off) && (d1 === 84 || d1 === 85)) {
      const d = decks[d1 - 84]; if (on) { togglePhonesCue(d); flash(d.ui.phones); }
      log(d, 'Headphone cue', d.phonesCue ? 'on' : 'off'); return;
    }
    if (on && d1 >= 65 && d1 <= 67) { log(null, 'Crossfader curve', ['THRU', 'MID', 'SHARP'][d1 - 65]); return; }
  }
  if (type === 0x80 || type === 0x90 || type === 0xb0) {
    const kind = type === 0xb0 ? 'knob' : 'button';
    log(null, `${ch === 4 || ch === 5 ? 'FX' : 'Ch ' + (ch + 1)} ${kind} #${d1}`, String(d2));
  }
}
const signed = (n) => (n > 0 ? `+${n}` : String(n));

const activity = [];
function log(d, what, val) {
  const src = d ? `Deck ${d.letter}` : 'Mixer';
  const now = performance.now(), top = activity[0];
  if (top && top.src === src && top.what === what && now - top.t < 1500) { top.val = val; top.t = now; top.n++; }
  else { activity.unshift({ src, what, val, t: now, n: 1, cls: d ? `src-${d.letter.toLowerCase()}` : '' }); activity.length = Math.min(activity.length, 7); }
  clearTimeout(log.t); log.t = setTimeout(renderActivity, 30);
}
function renderActivity() {
  $('#activity').innerHTML = activity.map((a) => `<li><span><b class="${a.cls}">${a.src}</b> · ${a.what}</span><em>${escapeHtml(a.val)}</em></li>`).join('');
}

function setMidiStatus(text, cls) { const p = $('#midiStatus'); p.textContent = text; p.className = 'pill ' + (cls || ''); }
async function initMidi() {
  if (!navigator.requestMIDIAccess) return setMidiStatus('This window has no MIDI support', 'bad');
  let access;
  try { access = await navigator.requestMIDIAccess({ sysex: false }); }
  catch (e) { return setMidiStatus('MIDI access was blocked — allow it in the address bar settings', 'bad'); }
  const hook = () => {
    let found = null;
    for (const inp of access.inputs.values()) {
      inp.onmidimessage = onMidi;
      if (/XDJ|AERO|PIONEER/i.test(inp.name)) found = inp;
    }
    midiOut = [...access.outputs.values()].find((o) => /XDJ|AERO|PIONEER/i.test(o.name)) || null;
    if (midiOut) midiOut.open().catch(() => {});
    if (!found) {
      const any = [...access.inputs.values()][0];
      return setMidiStatus(any ? `Controller: ${any.name}` : 'No controller — turn on the XDJ-AERO and plug in USB', any ? 'ok' : 'warn');
    }
    setMidiStatus(`Controller: ${found.name} — checking…`, 'warn');
    setTimeout(() => {
      if (found.connection === 'open') { setMidiStatus(`Controller: ${found.name}`, 'ok'); decks.forEach(sendLeds); }
      else setMidiStatus(`${found.name} is busy — close rekordbox, then restart DJ Deck`, 'bad');
    }, 700);
  };
  hook();
  access.onstatechange = hook;
}
function sendLeds(d) {                              // light PLAY / CUE / SYNC / LOOP on the unit
  if (!midiOut || midiOut.connection === 'closed') return;
  const s = 0x90 | d.i, led = (n, v) => { try { midiOut.send([s, n, v ? 127 : 0]); } catch {} };
  led(11, d.playing && !d.holdCue); led(12, !!d.track && !d.playing); led(88, d.synced); led(20, !!d.loop);
}

/* ============================== sound output ============================== */
async function fillOutputs(ask) {
  let devs = await navigator.mediaDevices.enumerateDevices();
  if (ask && !devs.some((x) => x.kind === 'audiooutput' && x.label)) {
    try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach((t) => t.stop()); }
    catch { toast('Windows needs that permission once to show device names'); }
    devs = await navigator.mediaDevices.enumerateDevices();
  }
  const outs = devs.filter((x) => x.kind === 'audiooutput' && x.deviceId && x.deviceId !== 'default' && x.deviceId !== 'communications');
  const opts = outs.map((o, i) => `<option value="${o.deviceId}">${escapeHtml(o.label || 'Output ' + (i + 1))}</option>`).join('');
  const sel = $('#outSelect'), saved = localStorage.getItem('djdeck.out') || '';
  sel.innerHTML = '<option value="">Windows default</option>' + opts;
  sel.value = outs.some((o) => o.deviceId === saved) ? saved : '';
  const ph = $('#phonesSelect'), savedPh = localStorage.getItem('djdeck.phones') || '';
  ph.innerHTML = '<option value="">Off</option>' + opts;
  ph.value = outs.some((o) => o.deviceId === savedPh) ? savedPh : '';
  return outs;
}
async function usePhones(id, quiet) {
  if (!phonesEl) return;
  try {
    if (!id) { phonesEl.pause(); localStorage.setItem('djdeck.phones', ''); if (!quiet) toast('Headphones off'); return; }
    if (!phonesEl.setSinkId) return toast('Picking a headphone output isn’t supported here');
    await phonesEl.setSinkId(id); await phonesEl.play();
    localStorage.setItem('djdeck.phones', id);
    if (!quiet) toast(`Headphones: ${$('#phonesSelect').selectedOptions[0].textContent}`);
  } catch (e) { toast(`Couldn't use that headphone output: ${e.message}`); }
}
$('#phonesSelect').addEventListener('change', (e) => usePhones(e.target.value));
async function useOutput(id) {
  if (!ctx || !ctx.setSinkId) return toast('Picking an output isn’t supported here');
  try { await ctx.setSinkId(id || ''); localStorage.setItem('djdeck.out', id || ''); toast(`Sound out: ${$('#outSelect').selectedOptions[0].textContent}`); }
  catch (e) { toast(`Couldn't use that output: ${e.message}`); }
}
async function restoreOutput() {
  try {
    const outs = await fillOutputs(false), saved = localStorage.getItem('djdeck.out');
    if (saved && ctx.setSinkId && outs.some((o) => o.deviceId === saved)) await ctx.setSinkId(saved);
    const savedPh = localStorage.getItem('djdeck.phones');
    if (savedPh && outs.some((o) => o.deviceId === savedPh)) await usePhones(savedPh, true);
  } catch {}
}
$('#outSelect').addEventListener('change', (e) => useOutput(e.target.value));
$('#findOutputs').addEventListener('click', async () => {
  const outs = await fillOutputs(true);
  const aero = outs.find((o) => /XDJ|AERO|PIONEER/i.test(o.label));
  if (aero && !localStorage.getItem('djdeck.out')) { $('#outSelect').value = aero.deviceId; useOutput(aero.deviceId); }
  else toast(`${outs.length} outputs found`);
});

/* ============================== start ============================== */
decks.forEach(buildDeckUI);
buildMixer();
decks.forEach(refreshDeck);
loadLibrary();
requestAnimationFrame(frame);
setInterval(() => fetch('/api/ping').catch(() => {}), 5000);
fetch('/api/ping').catch(() => {});

async function boot() {
  try { await startAudio(); } catch (e) { console.error(e); }
  if (!ctx || ctx.state !== 'running') {
    $('#startOverlay').hidden = false;
    $('#startBtn').onclick = async () => { await startAudio(); if (ctx.state === 'running') $('#startOverlay').hidden = true; };
  }
  initMidi();
}
boot();

// For testing without the unit: djTest.midi(0xB6, 31, 64) moves the crossfader, etc.
window.djTest = { midi: (...bytes) => onMidi({ data: bytes }), decks, controls };
