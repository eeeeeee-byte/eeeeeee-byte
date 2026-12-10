// One deck's playback: variable speed (also backwards, for scratching), seek and loop.
class DeckPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.L = null; this.R = null; this.len = 0; this.srcRate = sampleRate;
    this.pos = 0;          // in source samples
    this.rate = 0;         // current speed (1 = normal, 0 = stopped, <0 = backwards)
    this.target = 0;       // speed we glide towards
    this.loop = null;      // {a, b} in source samples
    this.counter = 0; this.ended = false;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d.type === 'load') {
        this.L = d.L; this.R = d.R; this.len = d.L.length; this.srcRate = d.sampleRate;
        this.pos = 0; this.rate = 0; this.target = 0; this.loop = null; this.ended = false;
      } else if (d.type === 'rate') {
        this.target = d.rate; if (d.immediate) this.rate = d.rate;
        if (d.rate !== 0) this.ended = false;
      } else if (d.type === 'seek') {
        this.pos = Math.max(0, Math.min(this.len - 1, d.pos * this.srcRate)); this.ended = false;
      } else if (d.type === 'loop') {
        this.loop = d.loop ? { a: d.loop.a * this.srcRate, b: d.loop.b * this.srcRate } : null;
      }
    };
  }

  process(inputs, outputs) {
    const out = outputs[0], oL = out[0], oR = out[1] || out[0], n = oL.length;
    if (!this.L) { oL.fill(0); if (oR !== oL) oR.fill(0); return true; }
    const step = this.srcRate / sampleRate, L = this.L, R = this.R, last = this.len - 1;
    for (let i = 0; i < n; i++) {
      this.rate += (this.target - this.rate) * 0.004; // ~5 ms glide: no clicks on start/stop/scratch
      const p = this.pos, s = p | 0;
      if (s >= 0 && s < last) {
        const f = p - s;
        oL[i] = L[s] + (L[s + 1] - L[s]) * f;
        oR[i] = R[s] + (R[s + 1] - R[s]) * f;
      } else { oL[i] = 0; oR[i] = 0; }
      this.pos += this.rate * step;
      if (this.loop && this.rate > 0 && this.pos >= this.loop.b) this.pos -= (this.loop.b - this.loop.a);
      if (this.pos < 0) this.pos = 0;
      if (this.pos > last) { this.pos = last; this.rate = 0; this.target = 0; if (!this.ended) { this.ended = true; this.port.postMessage({ ended: true, pos: last / this.srcRate, rate: 0, t: currentTime }); } }
    }
    if ((this.counter += n) >= 512) {
      this.counter = 0;
      // t = the audio-clock time at which this position will be heard (end of this block)
      this.port.postMessage({ pos: this.pos / this.srcRate, rate: this.rate, t: currentTime + n / sampleRate });
    }
    return true;
  }
}
registerProcessor('deck-player', DeckPlayer);
