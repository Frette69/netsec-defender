// The Flow tab's sound, made in the browser as it goes: no audio files.
//
//   a heartbeat   two soft thumps in time with the pulsing gateway, so it speeds up when the line is busy
//   the flow      a low rushing sound under it, a little louder with more traffic
//   following     a short rising whoosh when you follow a vessel, a falling one when you step back
//   an alert      two quiet bell notes when a new alert badge appears
//
// Browsers refuse to play anything before the page has been clicked, so the sound starts
// switched off and enable() has to be called from a click.
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export class Sound {
  constructor() {
    this.ctx = null; this.on = false; this.level = 0.55;
    this.master = null; this.rush = null; this.noise = null;
  }

  get ready() { return !!this.ctx && this.on && this.ctx.state === 'running'; }

  build() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new Error('this browser has no sound');
    const c = this.ctx = new Ctx();
    this.master = c.createGain();
    this.master.gain.value = 0;
    const limit = c.createDynamicsCompressor();          // keeps a busy moment from getting loud
    limit.threshold.value = -18; limit.ratio.value = 6;
    this.master.connect(limit); limit.connect(c.destination);
    // two seconds of soft (brown) noise, used for the rush and for the whooshes
    const len = c.sampleRate * 2, buf = c.createBuffer(1, len, c.sampleRate), d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; }
    this.noise = buf;
    // the flow: that noise through a low filter whose pitch drifts slowly, like a current
    const src = c.createBufferSource(); src.buffer = buf; src.loop = true;
    const low = c.createBiquadFilter(); low.type = 'lowpass'; low.frequency.value = 300; low.Q.value = 0.5;
    const drift = c.createOscillator(); drift.frequency.value = 0.06;
    const depth = c.createGain(); depth.gain.value = 110;
    drift.connect(depth); depth.connect(low.frequency);
    this.rush = c.createGain(); this.rush.gain.value = 0.1;
    src.connect(low); low.connect(this.rush); this.rush.connect(this.master);
    // ... and a little of the same noise higher up, a faint hiss of movement. A phone's speaker
    // plays almost nothing of the low part (measured: 10 dB less of it above 400 Hz).
    const src2 = c.createBufferSource(); src2.buffer = buf; src2.loop = true;
    const air = c.createBiquadFilter(); air.type = 'bandpass'; air.frequency.value = 700; air.Q.value = 0.6;
    src2.connect(air); air.connect(this.rush);
    src.start(); src2.start(0, 0.7); drift.start();
  }

  // Call from a click.
  async enable() {
    if (!this.ctx) this.build();
    this.on = true;
    try { await this.ctx.resume(); } catch { /* the browser will let it run on the next click */ }
    this.master.gain.setTargetAtTime(this.level, this.ctx.currentTime, 0.5);
    return this.ctx.state === 'running';
  }

  disable() {
    this.on = false;
    if (!this.ctx) return;
    this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.12);
    setTimeout(() => { if (!this.on && this.ctx) this.ctx.suspend().catch(() => {}); }, 800);
  }

  // The tab went out of sight, or came back.
  pause() { if (this.ctx && this.ctx.state === 'running') this.ctx.suspend().catch(() => {}); }
  resume() { if (this.ctx && this.on && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); }

  // More traffic, a slightly louder current.
  setRate(mbps) {
    if (!this.ctx) return;
    const k = clamp(Math.log10(1 + Math.max(0, Number(mbps) || 0)) / 2.2, 0, 1);
    this.rush.gain.setTargetAtTime(0.07 + 0.09 * k, this.ctx.currentTime, 1.5);
  }

  env(gain, t, peak, attack, decay) {
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  // A short burst of the noise around one pitch.
  burst(t, hz, q, peak, decay, life) {
    const c = this.ctx, n = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    n.buffer = this.noise; f.type = 'bandpass'; f.frequency.value = hz; f.Q.value = q;
    this.env(g, t, peak, 0.004, decay);
    n.connect(f); f.connect(g); g.connect(this.master);
    n.start(t, Math.random()); n.stop(t + life);
  }

  // One thump. A heartbeat is very low, lower than a laptop's speakers can play, so each thump
  // also carries the note an octave up and a short dull knock: those are what a laptop gives
  // back. A phone's speaker plays hardly any of that either, so a tap higher still goes with
  // it, about 12 dB under the thump: unnoticed on real speakers, the whole beat on a phone.
  thump(t, from, to, peak, decay) {
    const c = this.ctx;
    for (const [mult, share] of [[1, 1], [2, 0.42], [3, 0.14]]) {
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(from * mult, t);
      o.frequency.exponentialRampToValueAtTime(to * mult, t + decay);
      this.env(g, t, peak * share, 0.008, decay);
      o.connect(g); g.connect(this.master);
      o.start(t); o.stop(t + decay + 0.05);
    }
    this.burst(t, 170, 0.9, peak * 0.55, decay * 0.5, decay + 0.05);
    this.burst(t, 560 * from / 66, 1.2, peak, decay * 0.45, decay + 0.05);
  }

  // period: seconds per beat, as the picture pulses. late: how long ago this beat began there
  // (up to one frame). The two thumps land where the orb swells, 0.06 and 0.27 of the way
  // through a beat; on a screen so slow that the first is already due, they stay two.
  beat(period = 1, late = 0) {
    if (!this.ready) return;
    const now = this.ctx.currentTime + 0.01;
    const first = now + Math.max(0, 0.06 * period - late);
    const second = Math.max(first + 0.14 * period, now + 0.27 * period - late);
    this.thump(first, 66, 40, 0.5, 0.17);
    this.thump(second, 84, 50, 0.32, 0.13);
  }

  // peak: the falling whoosh needs more, because the noise is weaker where it starts.
  whoosh(from, to, noteFrom, noteTo, peak) {
    if (!this.ready) return;
    const c = this.ctx, t = c.currentTime + 0.01;
    const n = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    n.buffer = this.noise; f.type = 'bandpass'; f.Q.value = 1.4;
    f.frequency.setValueAtTime(from, t); f.frequency.exponentialRampToValueAtTime(to, t + 0.32);
    this.env(g, t, peak, 0.06, 0.3);
    n.connect(f); f.connect(g); g.connect(this.master);
    n.start(t, Math.random()); n.stop(t + 0.45);
    const o = c.createOscillator(), og = c.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(noteFrom, t); o.frequency.exponentialRampToValueAtTime(noteTo, t + 0.16);
    this.env(og, t, 0.09, 0.01, 0.2);
    o.connect(og); og.connect(this.master);
    o.start(t); o.stop(t + 0.3);
  }
  follow() { this.whoosh(320, 1700, 330, 660, 0.85); }
  back() { this.whoosh(1500, 300, 520, 260, 1); }

  // Two bell notes. Red badges ring higher than the quiet kinds.
  alert(urgent = true) {
    if (!this.ready) return;
    const c = this.ctx, t0 = c.currentTime + 0.02;
    (urgent ? [[880, 0], [1320, 0.16]] : [[660, 0], [880, 0.16]]).forEach(([hz, at]) => {
      for (const [mult, share] of [[1, 1], [2.01, 0.25]]) {
        const o = c.createOscillator(), g = c.createGain();
        o.type = 'sine'; o.frequency.value = hz * mult;
        this.env(g, t0 + at, 0.16 * share, 0.006, 0.7);
        o.connect(g); g.connect(this.master);
        o.start(t0 + at); o.stop(t0 + at + 0.8);
      }
    });
  }

  dispose() { if (this.ctx) { this.ctx.close().catch(() => {}); this.ctx = null; } this.on = false; }
}
