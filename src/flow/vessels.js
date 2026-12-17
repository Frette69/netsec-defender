// Draws the vessels on a flat canvas: tapered tubes with a soft glow, a pulse that runs out
// from the heart, and two streams of dots inside each tube (teal coming in, amber going
// out). Flat on purpose: text stays sharp, thin vessels stay clickable, and a computer
// without a graphics card can draw it. No shadows or blur filters are used, only plain
// fills and strokes, with "lighter" blending for the glow.
import { clamp, hash01, lerp } from './lib.js';

const SEG = 22;                                   // pieces a vessel's curve is cut into
const U = Array.from({ length: SEG + 1 }, (_, i) => i / SEG);
const TEAL = '53,224,210', AMBER = '255,171,46', RED = '255,59,78', VIOLET = '180,107,255', DIM = '109,138,144', GREEN = '98,214,123';
const MARK = { red: RED, violet: VIOLET, grey: DIM, green: GREEN, amber: AMBER };
const ease = t => (t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t));

export class Veins {
  constructor(canvas, hooks = {}) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.hooks = hooks;
    this.nodes = new Map();
    this.links = new Map();
    this.w = 0; this.h = 0; this.dpr = 1;
    this.t = 0; this.last = 0; this.lastDraw = 0;
    this.running = false; this.raf = 0;
    this.minFrame = 1000 / 30 - 1;
    this.period = 1.1;                             // seconds per heartbeat
    this.phase = 0;
    this.maxDepth = 1; this.maxVol = 1;
    this.hover = null; this.calm = false;
    this.backdrop = null;
    this._frame = now => this.frame(now);
    this._move = e => this.onMove(e);
    this._leave = () => this.setHover(null);
    this._click = e => this.onClick(e);
    canvas.addEventListener('pointermove', this._move);
    canvas.addEventListener('pointerleave', this._leave);
    canvas.addEventListener('click', this._click);
  }

  dispose() {
    this.stop();
    this.canvas.removeEventListener('pointermove', this._move);
    this.canvas.removeEventListener('pointerleave', this._leave);
    this.canvas.removeEventListener('click', this._click);
    this.nodes.clear(); this.links.clear();
  }

  setMaxFps(fps) { this.minFrame = 1000 / clamp(Number(fps) || 30, 5, 60) - 1; }
  // Megabits a second through the gateway set the heart rate: 46 a minute when idle, about 110 when busy.
  setRate(mbps) { const bpm = clamp(46 + 26 * Math.log10(1 + Math.max(0, Number(mbps) || 0)), 46, 112); this.period = 60 / bpm; }
  setCalm(on) { this.calm = !!on; }

  resize(w, h) {
    w = Math.max(50, Math.round(w)); h = Math.max(50, Math.round(h));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    this.w = w; this.h = h; this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
    this.backdrop = null;
    if (!this.running) this.draw();
  }

  start() {
    if (this.running) return;
    this.running = true; this.last = performance.now();
    this.raf = requestAnimationFrame(this._frame);
  }
  stop() { this.running = false; cancelAnimationFrame(this.raf); }

  // ---- taking a new picture -------------------------------------------------------------------
  // Nodes that exist in both pictures glide to their new place. New ones start where their
  // parent is now and grow out of it; ones that are gone fade away.
  setLayout(L, o = {}) {
    const now = this.t, instant = !!o.instant;
    const byId = new Map(L.nodes.map(n => [n.id, n]));
    const parent = new Map();
    for (const l of L.links) if (l.target && byId.has(l.target)) parent.set(l.target, l.target === l.a ? l.b : l.a);
    let k = 0;
    for (const n of L.nodes) {
      let cur = this.nodes.get(n.id);
      const fresh = !cur || cur.dead;
      if (!cur) {
        const p = this.nodes.get(parent.get(n.id));
        cur = { x: p && !p.dead ? p.x : n.x, y: p && !p.dead ? p.y : n.y, r: n.r, a: 0 };
        this.nodes.set(n.id, cur);
      }
      const keep = { x: cur.x, y: cur.y, r: cur.r, a: cur.a, mark: cur.mark };
      for (const key of Object.keys(cur)) delete cur[key];
      Object.assign(cur, n, keep, { tx: n.x, ty: n.y, tr: n.r, ta: 1, dead: false, lw: 0, wait: fresh && !instant ? now + 0.12 + 0.035 * k++ : 0 });
      if (instant) { cur.x = n.x; cur.y = n.y; cur.r = n.r; cur.a = 1; }
    }
    for (const [id, n] of this.nodes) if (!byId.has(id)) { n.ta = 0; n.dead = true; }
    const seen = new Set();
    k = 0;
    for (const l of L.links) {
      seen.add(l.id);
      let cur = this.links.get(l.id);
      const fresh = !cur || cur.dead;
      if (!cur) { cur = { cw: l.w, op: 0, grow: 0, pd: [], pu: [] }; this.links.set(l.id, cur); }
      const keep = { cw: cur.cw, op: cur.op, grow: fresh ? 0 : cur.grow, pd: cur.pd, pu: cur.pu };
      for (const key of Object.keys(cur)) delete cur[key];
      Object.assign(cur, l, keep, { dead: false, wait: fresh && !instant ? now + 0.1 + 0.035 * k++ : 0 });
      if (instant) { cur.cw = l.w; cur.op = 1; cur.grow = 1; }
      const end = this.nodes.get(l.target);
      if (end) end.lw = Math.max(end.lw || 0, l.w);
    }
    for (const [id, l] of this.links) if (!seen.has(id)) l.dead = true;
    // how far each vessel is from the heart, for the pulse
    const depth = new Map([['heart', 0]]);
    for (let pass = 0; pass < 6; pass++) {
      for (const l of L.links) {
        const da = depth.get(l.a), db = depth.get(l.b);
        if (da !== undefined && db === undefined) depth.set(l.b, da + 1);
        else if (db !== undefined && da === undefined) depth.set(l.a, db + 1);
      }
    }
    this.maxDepth = 1; this.maxVol = 1;
    for (const l of L.links) {
      const cur = this.links.get(l.id), da = depth.get(l.a) ?? 9, db = depth.get(l.b) ?? 9;
      cur.depth = Math.min(da, db); cur.heartEnd = da <= db ? 'a' : 'b';
      this.maxDepth = Math.max(this.maxDepth, cur.depth + 1);
      this.maxVol = Math.max(this.maxVol, (l.up || 0) + (l.down || 0));
    }
    for (const l of L.links) this.seed(this.links.get(l.id));
    if (!this.running) this.draw();
  }

  setMarks(marks) {
    for (const [id, n] of this.nodes) n.mark = marks.get(id) || null;
  }

  // The dots in a vessel: how many and how fast follows its share of the traffic.
  seed(l) {
    const total = (l.up || 0) + (l.down || 0);
    const share = Math.sqrt(Math.min(1, total / this.maxVol));
    let down = l.down || 0, up = l.up || 0;
    if (l.flat) { down = up = total / 2; }           // only a total is known: show both streams alike
    const want = (b) => (b > 0 && l.w > 0 ? clamp(Math.round(1 + 11 * share * Math.sqrt(b / Math.max(1, total))), 1, 12) : 0);
    const fill = (arr, n, lo) => {
      while (arr.length > n) arr.pop();
      while (arr.length < n) arr.push({ u: Math.random(), lane: lo + Math.random() * 0.26, sp: 0.8 + Math.random() * 0.5, ph: Math.random() * 6.28 });
    };
    fill(l.pd, this.calm ? Math.min(2, want(down)) : want(down), 0.07);
    fill(l.pu, this.calm ? Math.min(2, want(up)) : want(up), 0.07);
    l.speed = 44 + 74 * share;
  }

  // ---- geometry -------------------------------------------------------------------------------
  curve(l) {
    const A = this.nodes.get(l.a), B = this.nodes.get(l.b);
    if (!A || !B) return null;
    let ax = A.x, ay = A.y, bx = B.x, by = B.y;
    const dir = Math.sign(bx - ax) || 1;
    if (A.kind === 'heart') ax += dir * A.r * 0.9;
    if (B.kind === 'heart') bx -= dir * B.r * 0.9;
    const dx = bx - ax;
    const bend = (hash01(l.id) - 0.5) * Math.min(22, Math.abs(by - ay) * 0.2 + 5);
    const c1x = ax + dx * 0.5, c1y = ay + bend, c2x = bx - dx * 0.5, c2y = by - bend * 0.5;
    const px = l.px || (l.px = new Float32Array(SEG + 1)), py = l.py || (l.py = new Float32Array(SEG + 1));
    const nx = l.nx || (l.nx = new Float32Array(SEG + 1)), ny = l.ny || (l.ny = new Float32Array(SEG + 1));
    let len = 0;
    for (let i = 0; i <= SEG; i++) {
      const u = U[i], v = 1 - u;
      px[i] = v * v * v * ax + 3 * v * v * u * c1x + 3 * v * u * u * c2x + u * u * u * bx;
      py[i] = v * v * v * ay + 3 * v * v * u * c1y + 3 * v * u * u * c2y + u * u * u * by;
      let tx = 3 * v * v * (c1x - ax) + 6 * v * u * (c2x - c1x) + 3 * u * u * (bx - c2x);
      let ty = 3 * v * v * (c1y - ay) + 6 * v * u * (c2y - c1y) + 3 * u * u * (by - c2y);
      const m = Math.hypot(tx, ty) || 1;
      nx[i] = -ty / m; ny[i] = tx / m;
      if (i) len += Math.hypot(px[i] - px[i - 1], py[i] - py[i - 1]);
    }
    l.len = Math.max(1, len);
    return l;
  }

  // The pulse at point u (0..1 from end a) of a vessel: 0 to 1.
  pulseAt(l, u) {
    const d = l.depth + (l.heartEnd === 'a' ? u : 1 - u);
    const s = this.phase * (this.maxDepth + 1.4) - 0.5;
    const x = (d - s) / 0.34;
    return Math.exp(-x * x);
  }

  // ---- one frame ------------------------------------------------------------------------------
  frame(now) {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this._frame);
    if (now - this.lastDraw < this.minFrame) return;
    const real = Math.max(0, (now - this.last) / 1000);
    this.last = now; this.lastDraw = now;
    // Movement is eased in small steps, so a long gap between two frames is cut short. The pulse
    // is not: it keeps real time, or a slow screen would show (and sound) a slower heart than
    // the line has.
    this.step(Math.min(0.1, real), Math.min(2, real));
    this.draw();
  }

  // dt: seconds of movement. real: seconds that really passed, for the pulse.
  step(dt, real = dt) {
    this.t += dt;
    const turns = this.phase + real / this.period;
    this.phase = turns % 1;
    // A new heartbeat began, this.phase of a beat ago: the sound follows the picture.
    if (turns >= 1) this.hooks.onBeat?.(this.period, this.phase * this.period);
    const k = 1 - Math.exp(-dt * 7.5), kf = 1 - Math.exp(-dt * 11);
    for (const [id, n] of this.nodes) {
      if (this.t < n.wait) continue;
      n.x += (n.tx - n.x) * k; n.y += (n.ty - n.y) * k; n.r += (n.tr - n.r) * k;
      n.a += (n.ta - n.a) * (n.ta ? k : kf);
      if (n.dead && n.a < 0.02) this.nodes.delete(id);
    }
    for (const [id, l] of this.links) {
      if (l.dead) { l.op += (0 - l.op) * kf; if (l.op < 0.02) this.links.delete(id); continue; }
      if (this.t < l.wait) continue;
      l.op += (1 - l.op) * k;
      l.cw += (l.w - l.cw) * k;
      if (l.grow < 1) l.grow = Math.min(1, l.grow + dt / 0.5);
      if (l.grow > 0.9 && l.len) {
        const du = (l.speed * dt) / l.len;
        const sIn = l.inEnd === 'b' ? 1 : -1;
        for (const p of l.pd) { p.u += sIn * du * p.sp; if (p.u > 1) p.u -= 1; else if (p.u < 0) p.u += 1; }
        for (const p of l.pu) { p.u -= sIn * du * p.sp; if (p.u > 1) p.u -= 1; else if (p.u < 0) p.u += 1; }
      }
    }
  }

  draw() {
    const g = this.g, d = this.dpr;
    if (!this.w) return;
    g.setTransform(d, 0, 0, d, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    if (!this.backdrop) this.backdrop = this.makeBackdrop();
    g.drawImage(this.backdrop, 0, 0, this.w, this.h);
    const links = [...this.links.values()].filter(l => this.curve(l)).sort((a, b) => b.cw - a.cw);
    for (const l of links) this.drawVessel(l);
    g.globalCompositeOperation = 'lighter';
    for (const l of links) this.drawDots(l);
    g.globalCompositeOperation = 'source-over';
    for (const n of this.nodes.values()) this.drawNode(n);
    g.globalAlpha = 1;
    this.hooks.onFrame?.(this.nodes);
  }

  makeBackdrop() {
    const c = document.createElement('canvas');
    c.width = Math.round(this.w * this.dpr); c.height = Math.round(this.h * this.dpr);
    const g = c.getContext('2d');
    g.scale(this.dpr, this.dpr);
    g.fillStyle = '#030711';
    g.fillRect(0, 0, this.w, this.h);
    const blob = (x, y, r, rgb, a) => {
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, `rgba(${rgb},${a})`); gr.addColorStop(1, `rgba(${rgb},0)`);
      g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
    };
    blob(this.w * 0.5, this.h * 0.46, Math.max(this.w, this.h) * 0.55, '20,74,92', 0.3);
    blob(this.w * 0.18, this.h * 0.25, this.h * 0.6, '60,40,120', 0.1);
    blob(this.w * 0.86, this.h * 0.78, this.h * 0.6, '18,90,96', 0.12);
    g.fillStyle = 'rgba(120,200,210,0.05)';
    for (let y = 18; y < this.h; y += 30) for (let x = 18 + ((y / 30) % 2) * 15; x < this.w; x += 30) g.fillRect(x, y, 1, 1);
    return c;
  }

  ribbon(l, upto, widen) {
    const g = this.g, px = l.px, py = l.py, nx = l.nx, ny = l.ny;
    const last = Math.max(1, Math.round(upto * SEG));
    const half = i => {
      const u = U[i];
      const flare = 1 + 0.22 * Math.max(0, 1 - u * 5) + 0.12 * Math.max(0, 1 - (1 - u) * 6);
      return Math.max(0.6, (l.cw / 2) * flare * (1 + 0.07 * this.pulseAt(l, u))) + widen;
    };
    g.beginPath();
    for (let i = 0; i <= last; i++) { const h = half(i), x = px[i] + nx[i] * h, y = py[i] + ny[i] * h; if (i) g.lineTo(x, y); else g.moveTo(x, y); }
    for (let i = last; i >= 0; i--) { const h = half(i); g.lineTo(px[i] - nx[i] * h, py[i] - ny[i] * h); }
    g.closePath();
    return last;
  }

  line(l, from, to) {
    const g = this.g;
    g.beginPath();
    g.moveTo(l.px[from], l.py[from]);
    for (let i = from + 1; i <= to; i++) g.lineTo(l.px[i], l.py[i]);
  }

  drawVessel(l) {
    const g = this.g, a = l.op, hot = this.hover && l.target === this.hover;
    if (a < 0.02 || l.grow <= 0) return;
    const upto = ease(l.grow), last = Math.max(1, Math.round(upto * SEG));
    if (l.dashed || l.cw < 1) {
      g.globalAlpha = a * (hot ? 0.9 : 0.55);
      g.setLineDash([3, 6]); g.lineWidth = 1.3; g.strokeStyle = `rgba(${DIM},1)`;
      this.line(l, 0, last); g.stroke(); g.setLineDash([]);
      return;
    }
    // glow round the vessel
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = a;
    g.lineCap = 'round'; g.lineJoin = 'round';
    g.strokeStyle = `rgba(${TEAL},${hot ? 0.11 : 0.055})`;
    g.lineWidth = l.cw * 2.1 + 12; this.line(l, 0, last); g.stroke();
    g.lineWidth = l.cw * 1.35 + 5; this.line(l, 0, last); g.stroke();
    // the tube
    g.globalCompositeOperation = 'source-over';
    this.ribbon(l, upto, 0);
    g.fillStyle = 'rgba(7,34,43,0.94)'; g.fill();
    g.lineWidth = hot ? 1.8 : 1.15; g.strokeStyle = `rgba(${TEAL},${hot ? 0.95 : 0.6})`; g.stroke();
    g.globalCompositeOperation = 'lighter';
    if (l.cw > 5) { g.strokeStyle = `rgba(${TEAL},0.08)`; g.lineWidth = l.cw * 0.42; this.line(l, 0, last); g.stroke(); }
    // the pulse: a brighter stretch that travels outwards from the heart
    if (!this.calm) {
      for (let i = 0; i < last; i++) {
        const p = this.pulseAt(l, (U[i] + U[i + 1]) / 2);
        if (p < 0.08) continue;
        g.strokeStyle = `rgba(${TEAL},${0.3 * p})`; g.lineWidth = Math.max(1.5, l.cw * 0.8);
        g.beginPath(); g.moveTo(l.px[i], l.py[i]); g.lineTo(l.px[i + 1], l.py[i + 1]); g.stroke();
      }
    }
    g.globalCompositeOperation = 'source-over';
  }

  drawDots(l) {
    if (l.dashed || l.grow < 0.9 || l.op < 0.3 || l.cw < 1) return;
    const g = this.g;
    const size = clamp(l.cw * 0.13 + 0.9, 1.1, 2.6);
    const put = (p, side, rgb) => {
      const f = p.u * SEG, i = Math.min(SEG - 1, Math.floor(f)), k = f - i;
      const off = side * (p.lane + 0.04 * Math.sin(this.t * 2 + p.ph)) * l.cw;
      const x = lerp(l.px[i], l.px[i + 1], k) + lerp(l.nx[i], l.nx[i + 1], k) * off;
      const y = lerp(l.py[i], l.py[i + 1], k) + lerp(l.ny[i], l.ny[i + 1], k) * off;
      const edge = Math.min(1, p.u * 9, (1 - p.u) * 9);
      g.globalAlpha = l.op * edge;
      g.fillStyle = `rgba(${rgb},0.22)`; g.beginPath(); g.arc(x, y, size * 2.4, 0, 6.2832); g.fill();
      g.fillStyle = `rgba(${rgb},0.95)`; g.beginPath(); g.arc(x, y, size, 0, 6.2832); g.fill();
    };
    for (const p of l.pd) put(p, -1, '150,255,243');
    for (const p of l.pu) put(p, 1, '255,196,110');
  }

  drawNode(n) {
    const g = this.g;
    if (n.a < 0.02 || n.kind === 'note' || n.kind === 'hidden') return;
    const hot = this.hover === n.id && n.target;
    g.globalAlpha = n.a;
    const ring = (r, rgb, alpha, width) => { g.beginPath(); g.arc(n.x, n.y, r, 0, 6.2832); g.strokeStyle = `rgba(${rgb},${alpha})`; g.lineWidth = width; g.stroke(); };
    if (n.kind === 'heart' || n.kind === 'back') {
      // lub-dub: two quick swells per beat
      const p = this.calm ? 0 : Math.max(Math.exp(-((this.phase - 0.06) ** 2) / 0.0026), 0.7 * Math.exp(-((this.phase - 0.27) ** 2) / 0.004));
      const r = n.r * (1 + 0.07 * p);
      g.globalCompositeOperation = 'lighter';
      const gl = g.createRadialGradient(n.x, n.y, r * 0.4, n.x, n.y, r * 2.5);
      gl.addColorStop(0, `rgba(${TEAL},${0.26 + 0.2 * p})`); gl.addColorStop(1, `rgba(${TEAL},0)`);
      g.fillStyle = gl; g.beginPath(); g.arc(n.x, n.y, r * 2.5, 0, 6.2832); g.fill();
      g.globalCompositeOperation = 'source-over';
      const body = g.createRadialGradient(n.x - r * 0.3, n.y - r * 0.35, r * 0.1, n.x, n.y, r);
      body.addColorStop(0, '#14505a'); body.addColorStop(1, '#06202a');
      g.fillStyle = body; g.beginPath(); g.arc(n.x, n.y, r, 0, 6.2832); g.fill();
      ring(r, TEAL, hot ? 1 : 0.85, hot ? 2.4 : 1.7);
      g.setLineDash([2, 7]); g.lineDashOffset = -this.t * 9; ring(r + 6, TEAL, 0.5, 1.2); g.setLineDash([]); g.lineDashOffset = 0;
      g.strokeStyle = 'rgba(207,232,234,0.92)'; g.lineWidth = 1.5; g.lineCap = 'round'; g.lineJoin = 'round';
      if (n.kind === 'heart') {
        // the gateway: two stacked boxes, each with a status light
        const w = r * 0.72, h = r * 0.27;
        for (const dy of [-h * 0.75, h * 0.75]) {
          g.strokeRect(n.x - w / 2, n.y + dy - h / 2, w, h);
          g.beginPath(); g.moveTo(n.x - w / 2 + 4, n.y + dy); g.lineTo(n.x - w / 2 + 6.5, n.y + dy); g.stroke();
        }
      } else {
        g.beginPath(); g.moveTo(n.x + 2.5, n.y - 5); g.lineTo(n.x - 3, n.y); g.lineTo(n.x + 2.5, n.y + 5); g.stroke();   // "back"
      }
    } else {
      const base = n.kind === 'leaf' ? clamp((n.lw || 0) / 2 + 2, 5, 12) : n.r;
      const r = base * (n.kind === 'trunk' ? 1 + 0.05 * Math.sin(this.phase * 6.2832) : 1);
      const rgb = n.off || n.kind === 'idle' || n.kind === 'more' ? DIM : TEAL;
      if (n.kind !== 'idle') {
        g.globalCompositeOperation = 'lighter';
        const gl = g.createRadialGradient(n.x, n.y, r * 0.3, n.x, n.y, r * 2.6);
        gl.addColorStop(0, `rgba(${rgb},${hot ? 0.34 : 0.17})`); gl.addColorStop(1, `rgba(${rgb},0)`);
        g.fillStyle = gl; g.beginPath(); g.arc(n.x, n.y, r * 2.6, 0, 6.2832); g.fill();
        g.globalCompositeOperation = 'source-over';
      }
      g.fillStyle = n.kind === 'trunk' ? '#0c3540' : '#06202a';
      g.beginPath(); g.arc(n.x, n.y, r, 0, 6.2832); g.fill();
      ring(r, rgb, hot ? 1 : 0.85, n.kind === 'trunk' ? 2 : hot ? 2 : 1.5);
      if (n.kind === 'trunk') ring(r + 5, TEAL, 0.3, 1);
      if (n.kind === 'more') { g.strokeStyle = `rgba(${DIM},0.95)`; g.lineWidth = 1.3; g.beginPath(); g.moveTo(n.x - 2.5, n.y); g.lineTo(n.x + 2.5, n.y); g.moveTo(n.x, n.y - 2.5); g.lineTo(n.x, n.y + 2.5); g.stroke(); }
    }
    if (n.mark) {
      const rgb = MARK[n.mark.col] || RED, r = (n.kind === 'heart' ? n.r : clamp((n.lw || 0) / 2 + 2, 5, 12)) + 5;
      const beat = this.calm ? 0.5 : 0.5 + 0.5 * Math.sin(this.t * 3.2);
      g.globalCompositeOperation = 'lighter';
      ring(r + 3 * beat, rgb, 0.28 + 0.25 * (1 - beat), 4);
      g.globalCompositeOperation = 'source-over';
      ring(r, rgb, 0.95, 1.6);
    }
  }

  // ---- pointer --------------------------------------------------------------------------------
  at(x, y) {
    let best = null, bd = 1e9;
    for (const n of this.nodes.values()) {
      if (!n.target || n.dead || n.a < 0.4) continue;
      const r = (n.kind === 'leaf' ? clamp((n.lw || 0) / 2 + 2, 5, 12) : n.r) + 11;
      const d = Math.hypot(n.x - x, n.y - y);
      if (d < r && d < bd) { best = n; bd = d; }
    }
    if (best) return best;
    for (const l of this.links.values()) {
      if (l.dead || !l.px || l.grow < 0.9) continue;
      const n = this.nodes.get(l.target);
      if (!n || !n.target) continue;
      const reach = l.cw / 2 + 7;
      for (let i = 0; i < SEG; i++) {
        const ax = l.px[i], ay = l.py[i], bx = l.px[i + 1], by = l.py[i + 1];
        const vx = bx - ax, vy = by - ay, t = clamp(((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy || 1), 0, 1);
        const d = Math.hypot(ax + vx * t - x, ay + vy * t - y);
        if (d < reach && d < bd) { best = n; bd = d; }
      }
    }
    return best;
  }

  local(e) { const b = this.canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; }

  setHover(n, x = 0, y = 0) {
    const id = n ? n.id : null;
    if (id !== this.hover) {
      this.hover = id;
      this.canvas.style.cursor = n ? 'pointer' : '';
      if (!this.running) this.draw();
    }
    this.hooks.onHover?.(n, x, y);
  }

  onMove(e) {
    if (e.pointerType === 'touch') return;
    const p = this.local(e);
    this.setHover(this.at(p.x, p.y), p.x, p.y);
  }

  onClick(e) {
    const p = this.local(e), n = this.at(p.x, p.y);
    if (n) this.hooks.onPick?.(n);
  }
}
