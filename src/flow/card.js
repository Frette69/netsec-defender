// netsec-flow-card: the Flow tab.
//
// The network drawn as a bloodstream. The gateway is the heart; the vessel coming in from the
// internet branches on the left into the places your devices talk to, and on the right into
// your networks, groups and devices. Width is traffic, the dots inside are traffic moving
// (teal coming in, amber going out), and the pulse runs at the speed of the line right now.
//
// Click a vessel and the view follows it, in the direction you clicked. Inwards: a network,
// a group, a device. Outwards: a site, a host, an address. An address is the end of a vessel:
// there the card says what is known about it and lists every single connection. The trail at
// the top leads back.
import { STYLES } from './styles.js';
import { Veins } from './vessels.js';
import { layout, describe, targetOf } from './layout.js';
import { ask, askWho, hasDetail, sensorView, NoDetail } from './data.js';
import { Sound } from './sound.js';
import { esc, text, objs, isIp, isPrivate, bytes, speed, count, plural, clock, clockSec, when, lasted, age, country, siteName, clamp } from './lib.js';

const BASE = new URL('./', import.meta.url).href;
const VERSION = '1.1.3';
const DEFAULTS = { entity: 'sensor.network_flows', events: 'sensor.netsec_events', ha_device: '', max_fps: 'auto', span: 24, stale_minutes: 12 };
const SOUND_KEY = 'netsec-flow-sound';

// True when the browser draws without a graphics card (a virtual machine, remote desktop).
function softwareRenderer() {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String((ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
  } catch { return false; }
}
const NEED_DB = 'That level of detail comes from the flow database, which is not answering right now.';

if (!window.__netsecFlowFonts) {
  window.__netsecFlowFonts = true;
  for (const [family, file, weight] of [['Orbitron', 'orbitron-latin-500-normal.woff2', '500'], ['Orbitron', 'orbitron-latin-700-normal.woff2', '700'],
    ['Rajdhani', 'rajdhani-latin-400-normal.woff2', '400'], ['Rajdhani', 'rajdhani-latin-500-normal.woff2', '500'], ['Rajdhani', 'rajdhani-latin-600-normal.woff2', '600']]) {
    try { const f = new FontFace(family, `url(${BASE}fonts/${file})`, { weight, display: 'swap' }); document.fonts.add(f); f.load().catch(() => {}); } catch { /* the system font is used */ }
  }
}

const HTML = /* html */`
<div id="wrap">
  <canvas id="stage"></canvas>
  <div id="labels"></div>
  <div id="hud">
    <div id="leftcol">
      <div class="panel" id="head">
        <div class="headrow"><h1>FLOW</h1><div class="headtools"><button id="sound" title="Sound: a heartbeat in time with the gateway, over the rush of the flow">♪ <b id="sound-state">off</b></button>
          <div class="seg" id="span"><button data-span="1">1 h</button><button data-span="24">24 h</button></div></div></div>
        <div class="sub"><span id="status-dot"></span><span id="status">starting</span></div>
        <div class="stats">
          <div class="stat-label" id="s-rin-l">In now</div><div class="stat-value teal" id="s-rin">—</div>
          <div class="stat-label" id="s-rout-l">Out now</div><div class="stat-value amber" id="s-rout">—</div>
          <div class="stat-label" id="s-down-l">Came in</div><div class="stat-value" id="s-down">—</div>
          <div class="stat-label" id="s-up-l">Went out</div><div class="stat-value" id="s-up">—</div>
          <div class="stat-label" id="s-extra-l">Connections</div><div class="stat-value" id="s-extra">—</div>
          <div class="stat-label">Blocked</div><div class="stat-value red" id="s-blk">—</div>
        </div>
        <div class="key"><span><i style="background:var(--teal)"></i>coming in</span><span><i style="background:var(--amber)"></i>going out</span><span><i style="background:var(--red)"></i>blocked or alert</span></div>
        <div class="note" id="note"></div>
      </div>
      <div class="panel sheet" id="outside">
        <div class="phead"><div class="sub" id="out-title">Out there</div></div>
        <div class="ptools"><div class="seg" id="by"><button data-by="site">Places</button><button data-by="app">Apps</button><button data-by="cc">Countries</button><button data-by="inb">Came in</button></div></div>
        <input id="find" type="search" placeholder="find a place: type part of its name" autocomplete="off" spellcheck="false" maxlength="40" aria-label="Find a place by name">
        <div class="scroll" id="out-rows"></div>
      </div>
    </div>
    <div id="rightcol">
      <div class="panel sheet" id="inside">
        <div class="phead"><div class="sub" id="in-title">In here</div></div>
        <div class="scroll" id="in-rows"></div>
      </div>
    </div>
    <div id="trail"></div>
    <div class="panel sheet" id="conns">
      <div class="phead" id="conns-head"><div class="sub" id="conns-title">Latest connections</div><div class="sub" id="conns-note"></div></div>
      <div class="crow h"><span>Time</span><span>Device</span><span>Place</span><span class="svc">Service</span><span class="dn">In</span><span class="up">Out</span><span class="pol">Rule</span></div>
      <div class="scroll" id="conn-rows"></div>
    </div>
    <div class="panel" id="detail"><button id="detail-close" aria-label="Close">✕</button><div id="detail-body"></div></div>
    <div id="tip"><div id="tip-head"></div><div id="tip-body"></div><div id="tip-more"></div></div>
    <div id="toast"></div>
    <nav id="tabs"><button data-sheet="outside">Out there</button><button data-sheet="inside">In here</button><button data-sheet="conns">Connections</button></nav>
  </div>
</div>`;

const vol = r => (r ? (r.up || 0) + (r.down || 0) : 0);
const cap = s => (s ? s[0].toUpperCase() + s.slice(1) : '');
const ALERT_KINDS = new Set(['threat', 'blocked', 'honeypot', 'login']);
function cleanAlert(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  const ms = Date.parse(typeof a.t === 'string' ? a.t.slice(0, 40) : '');
  if (!Number.isFinite(ms)) return null;
  return { ms, k: ALERT_KINDS.has(a.k) ? a.k : 'threat', lvl: text(a.lvl, 20), sig: text(a.sig, 200), dev: text(a.dev, 80), lip: text(a.lip, 64), rip: text(a.rip, 64),
    cc: text(a.cc, 8), dir: text(a.dir, 12), act: text(a.act, 20), tester: text(a.tester, 30) };
}
const NOUN = { site: 'places', host: 'hosts', addr: 'addresses', end: 'places' };

class NetsecFlowCard extends HTMLElement {
  constructor() {
    super();
    this.cfg = { ...DEFAULTS };
    this._hass = null;
    this.path = [];                 // the steps followed: { dim: 'in' | 'out', id, label, kind } or { dim, kind: 'more', skip, label, nid }
    this.span = 24;
    this.by = 'site';               // what the outside is grouped by in the whole-network picture: 'site', 'app' or 'cc'
    this.listBy = 'site';           // what the "Out there" panel lists: those three, or 'inb' (came in)
    this.view = null; this.picture = null;
    this.seq = 0; this.loading = false; this.seenUpdate = 0; this.seenEvents = ''; this.hadDetail = false;
    this.labels = new Map(); this.chips = []; this.badges = [];
    this.troubleAt = 0; this.detailError = '';
    this.sound = new Sound();
    this.found = null; this.findSeq = 0;            // the search box: its results, and which question is the newest
    this.newestAlert = null;                        // time of the newest alert seen, so a new one can be told apart
  }

  static getStubConfig() { return {}; }
  setConfig(config) {
    this.cfg = { ...DEFAULTS, ...(config || {}) };
    this.span = Number(this.cfg.span) === 1 ? 1 : 24;
    if (this.cfg.height) { this.setAttribute('data-fixed-height', ''); this.style.setProperty('--flow-height', this.cfg.height); }
  }
  getCardSize() { return 12; }
  getGridOptions() { return { columns: 'full', rows: 10, min_rows: 6 }; }

  $(id) { return this.shadowRoot.getElementById(id); }
  state(entity) { return this._hass && this._hass.states ? this._hass.states[entity] : undefined; }

  // Run something that reads data from outside. If it fails, the card says so and carries on.
  safely(what, fn) {
    try { return fn(); } catch (err) {
      const now = Date.now();
      if (now - this.troubleAt > 10000) console.error(`netsec-flow: could not handle ${what}`, err);
      this.troubleAt = now;
    }
  }

  set hass(h) {
    this._hass = h;
    if (this.built && this.isConnected) this.safely('the sensors', () => this.onHass());
  }

  onHass() {
    const st = this.state(this.cfg.entity);
    const upd = Number(st && st.attributes && st.attributes.summary && st.attributes.summary.updated) || 0;
    const detail = hasDetail(this._hass);
    if (!this.view && !this.loading) { this.seenUpdate = upd; this.hadDetail = detail; this.load({ instant: true }); return; }
    if (!this.loading && ((upd && upd !== this.seenUpdate) || detail !== this.hadDetail)) {
      this.seenUpdate = upd; this.hadDetail = detail;
      this.load({ quiet: true });           // new figures every five minutes: same picture, new widths
    }
    const ev = this.state(this.cfg.events);
    const stamp = ev ? String(ev.last_updated || ev.state) : '';
    if (stamp !== this.seenEvents) { this.seenEvents = stamp; if (this.view) this.refreshBadges(); }
    this.renderHead();
  }

  // ---------------------------------------------------------------- set-up
  build() {
    if (this.built) return;
    this.built = true;
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${STYLES}</style>${HTML}`;
    this.veins = new Veins(this.$('stage'), {
      onFrame: nodes => this.place(nodes),
      onPick: n => this.go(n.target),
      onHover: (n, x, y) => this.showTip(n, x, y),
      onBeat: (period, late) => this.sound.beat(period, late),
    });
    // Flat drawing is cheap, but without a graphics card every frame is still worked out on the
    // processor: 20 frames a second there instead of 30, and no blur behind the panels.
    this.software = softwareRenderer();
    this.$('wrap').classList.toggle('soft', this.software);
    this.veins.setMaxFps(this.cfg.max_fps === 'auto' ? (this.software ? 20 : 30) : this.cfg.max_fps);
    this.veins.setCalm(matchMedia('(prefers-reduced-motion: reduce)').matches);
    this.$('span').addEventListener('click', e => { const b = e.target.closest('[data-span]'); if (b && !b.disabled) this.setSpan(Number(b.dataset.span)); });
    this.$('by').addEventListener('click', e => { const b = e.target.closest('[data-by]'); if (b && !b.disabled) this.setBy(b.dataset.by); });
    this.$('detail-close').addEventListener('click', () => this.closeDetail());
    this.$('conns-head').addEventListener('click', () => { if (!this.narrow()) { this.$('wrap').classList.toggle('closed'); this.relayout(); } });
    this.$('trail').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.back) this.back(); else if (b.dataset.step !== undefined) this.jump(Number(b.dataset.step));
    });
    // sound: off until its button is clicked. If it was on last time, the first click anywhere brings it back.
    this.$('sound').addEventListener('click', e => { e.stopPropagation(); this.setSound(!this.sound.on); });
    let remembered = false;
    try { remembered = localStorage.getItem(SOUND_KEY) === '1'; } catch { /* private window */ }
    if (remembered) {
      this.$('sound-state').textContent = 'on, after a click';
      this.$('wrap').addEventListener('pointerdown', () => { if (!this.sound.on) this.setSound(true); }, { once: true });
    }
    const rowClick = e => {
      const who = e.target.closest('[data-who]'); if (who) { this.askOwner(who.dataset.who); return; }
      const el = e.target.closest('[data-i]'); if (!el || getSelection()?.toString()) return;
      const list = el.closest('#in-rows') ? this.inList : el.closest('#out-rows') ? this.outList : null;
      const r = list && list[Number(el.dataset.i)];
      if (r && r.inb) this.openInbound(r.inb); else if (r) this.go(targetOf(r) || (this.view && this.view.shallow ? { need: true } : null));
    };
    const rowKey = e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.id !== 'find') { e.preventDefault(); e.target.click(); } };
    for (const id of ['in-rows', 'out-rows', 'conn-rows', 'labels']) this.$(id).addEventListener('keydown', rowKey);
    this.$('in-rows').addEventListener('click', rowClick);
    this.$('out-rows').addEventListener('click', rowClick);
    const rowHover = e => { const el = e.target.closest('[data-i]'); const list = el && (el.closest('#in-rows') ? this.inList : this.outList); const r = el && list && list[Number(el.dataset.i)]; this.veins.hover = r && r.id ? r.id : null; };
    this.$('in-rows').addEventListener('pointerover', rowHover);
    this.$('out-rows').addEventListener('pointerover', rowHover);
    this.$('find').addEventListener('input', () => this.onFind());
    this.$('find').addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); this.clearFind(); this.renderPanels(); } });
    this.$('conn-rows').addEventListener('click', e => {
      const more = e.target.closest('[data-more]'); if (more) { this.moreConns(); return; }
      const el = e.target.closest('[data-c]'); if (el && !getSelection()?.toString() && this.view) this.openConn(this.view.conns[Number(el.dataset.c)]);
    });
    this.$('labels').addEventListener('click', e => {
      const chip = e.target.closest('.chip'); if (chip) { this.openBadge(this.badges[Number(chip.dataset.b)]); return; }
      const el = e.target.closest('.lab'); const n = el && this.veins.nodes.get(el.dataset.id);
      if (n) this.go(n.target);
    });
    this.$('labels').addEventListener('pointerover', e => {
      const el = e.target.closest('.lab'); const n = el && this.veins.nodes.get(el.dataset.id);
      if (n && n.target) { this.veins.hover = n.id; const b = el.getBoundingClientRect(), w = this.$('wrap').getBoundingClientRect(); this.showTip(n, b.left - w.left + b.width / 2, b.top - w.top + b.height / 2); }
    });
    this.$('labels').addEventListener('pointerout', e => { if (!e.relatedTarget || !e.relatedTarget.closest || !e.relatedTarget.closest('.lab')) { this.veins.hover = null; this.showTip(null); } });
    this.$('detail-body').addEventListener('click', e => {
      const b = e.target.closest('[data-go],[data-copy],[data-nav],[data-who]'); if (!b) return;
      if (b.dataset.copy) this.copyText(b.dataset.copy).then(ok => { if (ok) b.textContent = 'copied'; });
      else if (b.dataset.nav) this.navigate(b.dataset.nav);
      else if (b.dataset.who) this.askOwner(b.dataset.who);
      else { const t = this.detailTargets && this.detailTargets[Number(b.dataset.go)]; this.closeDetail(); this.go(t); }
    });
    this.$('tabs').addEventListener('click', e => {
      const btn = e.target.closest('[data-sheet]'); if (!btn) return;
      const opening = !btn.classList.contains('active');
      for (const b of this.$('tabs').querySelectorAll('[data-sheet]')) { b.classList.toggle('active', opening && b === btn); this.$(b.dataset.sheet).classList.toggle('open', opening && b === btn); }
      this.closeDetail();
    });
  }

  connectedCallback() {
    this.build();
    this.ro ??= new ResizeObserver(() => this.relayout());
    this.ro.observe(this.$('wrap'));
    this.io ??= new IntersectionObserver(entries => { this.visible = entries.some(e => e.isIntersecting); this.updateRunning(); });
    this.io.observe(this);
    this._vis ??= () => this.updateRunning();
    document.addEventListener('visibilitychange', this._vis);
    this._key ??= e => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (this.$('detail').classList.contains('open')) this.closeDetail(); else if (this.path.length && this.visible) this.back();
    };
    window.addEventListener('keydown', this._key);
    this.visible = true;
    this.updateRunning();
    if (this._hass) this.safely('the sensors', () => this.onHass());
  }

  disconnectedCallback() {
    this.ro?.disconnect(); this.io?.disconnect();
    document.removeEventListener('visibilitychange', this._vis);
    window.removeEventListener('keydown', this._key);
    this.visible = false;
    this.updateRunning();
  }

  // The picture and the sound both stop while the tab is out of sight.
  updateRunning() {
    if (!this.veins) return;
    const run = this.visible && this.isConnected && document.visibilityState === 'visible';
    if (run) { this.veins.start(); this.sound.resume(); } else { this.veins.stop(); this.sound.pause(); }
  }

  async setSound(on) {
    const label = this.$('sound-state');
    if (!on) { this.sound.disable(); label.textContent = 'off'; this.$('sound').classList.remove('on'); }
    else {
      let ok = false;
      try { ok = await this.sound.enable(); } catch { ok = false; }
      label.textContent = ok ? 'on' : 'not available';
      this.$('sound').classList.toggle('on', ok);
      if (ok) { const r = this.rates(); this.sound.setRate(((r.in || 0) + (r.out || 0)) * 8 / 1e6); }
    }
    try { localStorage.setItem(SOUND_KEY, on ? '1' : '0'); } catch { /* private window: not remembered */ }
  }

  narrow() { const w = this.$('wrap'); return w.clientWidth <= 1160 || w.clientHeight <= 560; }

  // The part of the card the panels leave free, where the vessels are drawn.
  box() {
    const w = this.$('wrap'), W = w.clientWidth, H = w.clientHeight;
    if (this.narrow()) { const top = W < 720 ? 232 : 150, bottom = 64; return { x: 10, y: top, w: Math.max(200, W - 20), h: Math.max(160, H - top - bottom) }; }
    const left = 16 + 300 + 22, right = 16 + 290 + 22, top = 74, bottom = w.classList.contains('closed') ? 70 : 206;
    return { x: left, y: top, w: Math.max(260, W - left - right), h: Math.max(180, H - top - bottom) };
  }

  relayout() {
    if (!this.veins) return;
    const w = this.$('wrap');
    this.veins.resize(w.clientWidth, w.clientHeight);
    if (this.view) this.draw({ instant: true });
  }

  // ---------------------------------------------------------------- where we are
  // The deepest thing chosen inside the house, and every choice made outside it (each narrows the one before).
  inside() { for (let i = this.path.length - 1; i >= 0; i--) if (this.path[i].dim === 'in' && this.path[i].id) return this.path[i].id; return 'all'; }
  outside() { const ids = this.path.filter(s => s.dim === 'out' && s.id).map(s => s.id); return ids.length ? [...new Set(ids)].slice(-5).join(',') : 'all'; }
  // Which way the last step went, and how far down a "more" vessel we are.
  walk() { const last = this.path[this.path.length - 1]; return last ? { dir: last.dim, more: last.kind === 'more' ? last.skip : 0 } : {}; }

  go(t) {
    if (!t) return;
    if (t.back) return this.back();
    if (t.list) return this.showMore(t.list);
    if (t.popup) return this.popup(t.popup);
    if (t.who) return this.askOwner(t.who);
    if (t.need || (t.local && /^fd/.test(t.id || '')) || (this.view && this.view.shallow && !t.local)) return this.toast(NEED_DB);
    if (this.loading) return;
    if (t.more) this.path.push({ dim: t.more, kind: 'more', skip: t.skip, label: t.label, nid: t.nid });
    else {
      if (!t.id || this.path.some(s => s.id === t.id)) return;
      this.path.push({ dim: t.dim, id: t.id, label: t.label, kind: t.kind, local: !!t.local });
    }
    this.clearFind();
    this.closeDetail();
    this.showTip(null);
    this.load({ sound: 'follow' });
  }
  back() { if (this.$('detail').classList.contains('open')) return this.closeDetail(); if (!this.path.length || this.loading) return; this.path.pop(); this.load({ sound: 'back' }); }
  jump(i) { if (this.loading || i + 1 >= this.path.length) return; this.path.length = i + 1; this.load({ sound: 'back' }); }
  setSpan(s) { if (s === this.span || this.loading) return; this.span = s; this.load({ quiet: true }); }
  setBy(by) {
    this.listBy = by;
    if (by !== 'inb' && by !== this.by) { this.by = by; if (this.view && this.view.fan === 'root') this.draw({}); }
    this.renderPanels();
  }

  // ---------------------------------------------------------------- asking and drawing
  async load(o = {}) {
    const my = ++this.seq;
    const inside = this.inside(), outside = this.outside(), walk = this.walk();
    const local = this.path.some(s => s.local);
    const hass = this._hass;
    this.loading = true;
    const slow = setTimeout(() => { if (my === this.seq && this.loading) this.renderStatus(); }, 350);
    let view = null, err = null;
    if (!local && hasDetail(hass)) {
      try { view = await ask(hass, this.span, inside, outside, { conns: 60, ...walk }); } catch (e) { err = e; }
    }
    clearTimeout(slow);
    if (my !== this.seq) return;
    this.loading = false;
    if (!view) {
      this.detailError = err && !(err instanceof NoDetail) ? String(err.message || err).slice(0, 160) : '';
      if (this.path.length && !local) {
        // A step only the database can answer, and it did not: stay where we were and say so.
        this.path.pop();
        this.toast(this.detailError ? 'The server could not answer: ' + this.detailError : NEED_DB);
        this.renderStatus();
        return;
      }
      const st = this.state(this.cfg.entity);
      view = st && st.attributes ? this.safely('the sensor', () => sensorView(st.attributes, inside)) : null;
      if (view) this.span = 24;
    } else this.detailError = '';
    if (!view) { this.renderStatus(); return; }
    this.view = view;
    if (o.sound === 'follow') this.sound.follow(); else if (o.sound === 'back') this.sound.back();
    this.safely('the answer', () => this.draw(o));
  }

  draw(o = {}) {
    const v = this.view;
    this.picture = layout(v, this.box(), { by: this.by, last: this.path[this.path.length - 1], compact: this.narrow() && this.$('wrap').clientWidth < 720 });
    const rate = this.rates(), mbps = ((rate.in || 0) + (rate.out || 0)) * 8 / 1e6;
    this.veins.setRate(mbps);
    this.sound.setRate(mbps);
    this.veins.setLayout(this.picture, { instant: !!o.instant });
    if (!o.quiet) this.showTip(null);               // the thing the tooltip was about may be gone
    this.syncLabels();
    this.refreshBadges();
    this.renderHead(); this.renderPanels(); this.renderTrail(); this.renderConns(); this.renderStatus();
  }

  // Speed right now: the gateway's own reading for the whole network, a device's own for one device.
  rates() {
    const v = this.view;
    if (v && v.in.kind === 'dev' && !v.shallow) return { in: v.in.rin, out: v.in.rout, of: 'dev' };
    const st = this.state(this.cfg.entity), s = st && st.attributes && st.attributes.summary;
    if (s && s.rate_in != null) return { in: Number(s.rate_in) || 0, out: Number(s.rate_out) || 0, of: 'all' };
    if (v && v.sum && v.sum.rate_in != null) return { in: v.sum.rate_in, out: v.sum.rate_out || 0, of: 'all' };
    return { in: null, out: null, of: 'all' };
  }

  // ---------------------------------------------------------------- labels on the vessels
  syncLabels() {
    const box = this.$('labels'), want = new Set();
    for (const n of this.picture.nodes) {
      if (!n.label && !n.sub) continue;
      want.add(n.id);
      let el = this.labels.get(n.id);
      if (!el) {
        el = document.createElement('div');
        el.dataset.id = n.id;
        el.style.opacity = '0';
        box.appendChild(el);
        this.labels.set(n.id, el);
      }
      const big = n.kind === 'heart' || n.kind === 'hub';
      const dom = n.dom || (n.row && (n.row.kind === 'site' || n.row.kind === 'host'));      // a host name: when it is too long, its end is the part worth keeping
      el.className = `lab ${n.side}${big ? ' big' : ''}${n.kind === 'trunk' ? ' trunk' : ''}${n.small ? ' small' : ''}${n.off ? ' off' : ''}${n.kind === 'more' ? ' more' : ''}${dom ? ' dom' : ''}`;
      el.style.maxWidth = n.mw ? Math.max(60, Math.round(n.mw)) + 'px' : '';
      if (n.target) { el.tabIndex = 0; el.setAttribute('role', 'button'); el.removeAttribute('data-none'); } else { el.removeAttribute('tabindex'); el.setAttribute('data-none', ''); }
      const total = (n.up || 0) + (n.down || 0);
      const mix = total > 0 && n.kind !== 'heart' && !(n.row && n.row.total) ? `<div class="mix" title="in ${esc(bytes(n.down))}, out ${esc(bytes(n.up))}"><i class="d" style="width:${(100 * n.down / total).toFixed(1)}%"></i><i class="u" style="width:${(100 * n.up / total).toFixed(1)}%"></i></div>` : '';
      // A long host name is cut at its start (see the styles). The name itself still reads left to right.
      const html = `<div class="t">${dom ? `<bdi dir="ltr">${esc(n.label)}</bdi>` : esc(n.label)}</div>${n.sub ? `<div class="s">${esc(n.sub)}</div>` : ''}${mix}`;
      if (el._html !== html) { el.innerHTML = html; el._html = html; }
      el._tf = '';
    }
    for (const [id, el] of this.labels) if (!want.has(id)) el._gone = true; else el._gone = false;
  }

  // Called by the scene after every frame: put each label and badge beside its node.
  place(nodes) {
    for (const [id, el] of this.labels) {
      const n = nodes.get(id);
      if (!n || (el._gone && n.a < 0.05)) { el.remove(); this.labels.delete(id); continue; }
      const r = (n.kind === 'leaf' ? clamp((n.lw || 0) / 2 + 2, 5, 12) : n.r) + (n.kind === 'heart' ? 14 : 9);
      let tf;
      if (n.side === 'l') tf = `translate(${(n.x - r).toFixed(1)}px,${n.y.toFixed(1)}px) translate(-100%,-50%)`;
      else if (n.side === 't') tf = `translate(${n.x.toFixed(1)}px,${(n.y - r - 2).toFixed(1)}px) translate(-50%,-100%)`;
      else if (n.side === 'b') tf = `translate(${n.x.toFixed(1)}px,${(n.y + r).toFixed(1)}px) translate(-50%,0)`;
      else tf = `translate(${(n.x + r).toFixed(1)}px,${n.y.toFixed(1)}px) translate(0,-50%)`;
      if (tf !== el._tf) { el.style.transform = tf; el._tf = tf; }
      const op = (el._gone ? 0 : n.a).toFixed(2);
      if (op !== el._op) { el.style.opacity = op; el._op = op; el.style.pointerEvents = n.a > 0.5 && !el._gone ? '' : 'none'; }
      el.classList.toggle('hot', this.veins.hover === id);
    }
    // A badge sits on the vessel, just before its end: there is always room above a vessel,
    // while the space under a label belongs to the next label.
    const small = this.picture && this.$('wrap').clientWidth < 720, top = small ? this.box() : null;
    for (const [i, c] of this.chips.entries()) {
      const n = nodes.get(c.at);
      if (!n) { c.el.style.opacity = '0'; continue; }
      const r = n.kind === 'leaf' ? clamp((n.lw || 0) / 2 + 2, 5, 12) : n.r;
      let tf;
      if (small) {      // a phone: the badges are listed at the top of the picture instead of sitting on the vessels
        tf = `translate(${(top.x + top.w / 2).toFixed(1)}px,${(top.y - 22 + i * 21).toFixed(1)}px) translate(-50%,0)`;
        if (tf !== c.tf) { c.el.style.transform = tf; c.tf = tf; }
        c.el.style.opacity = n.a.toFixed(2);
        continue;
      }
      if (n.kind === 'heart') tf = `translate(${n.x.toFixed(1)}px,${(n.y - n.r - 20 - c.k * 21).toFixed(1)}px) translate(-50%,-100%)`;
      else if (n.side === 't') tf = `translate(${n.x.toFixed(1)}px,${(n.y + r + 9 + c.k * 21).toFixed(1)}px) translate(-50%,0)`;
      else if (n.side === 'l') tf = `translate(${(n.x + r + 8).toFixed(1)}px,${(n.y - r - 3 - c.k * 21).toFixed(1)}px) translate(0,-100%)`;
      else tf = `translate(${(n.x - r - 8).toFixed(1)}px,${(n.y - r - 3 - c.k * 21).toFixed(1)}px) translate(-100%,-100%)`;
      if (tf !== c.tf) { c.el.style.transform = tf; c.tf = tf; }
      c.el.style.opacity = n.a.toFixed(2);
    }
  }

  // ---------------------------------------------------------------- badges: where something happened
  events() {
    const st = this.state(this.cfg.events);
    const cutoff = Date.now() - this.span * 3600e3;
    return objs(st && st.attributes && st.attributes.events, 400).map(cleanAlert).filter(e => e && e.ms > cutoff);
  }

  refreshBadges() {
    this.safely('the alerts', () => {
      const v = this.view, P = this.picture;
      const badges = [];
      let evs = [];
      if (v && P) {
        evs = this.events();
        const now = Date.now();
        const add = (at, textOf, col, more) => badges.push({ at, text: textOf, col, ...more });
        const blockedAct = e => /block|drop|den|reject/i.test(e.act);
        const tail = list => `, ${when(list[0].ms, now)}${list.length > 1 ? ' +' + (list.length - 1) : ''}`;
        const same = (e, name, ip) => (e.dev && name && name.toLowerCase() === e.dev.toLowerCase()) || (e.lip && ip === e.lip);
        const group = (list, where) => { const m = new Map(); for (const e of list) { const k = where(e); if (!m.has(k)) m.set(k, []); m.get(k).push(e); } return m; };
        if (v.fan === 'root') {
          const where = e => { for (const n of P.nodes) { const g = n.row; if (g && g.kind === 'grp' && (g.m || []).some(([name, ip]) => same(e, name, ip))) return n.id; } return 'heart'; };
          const turned = (v.inb || []).filter(r => r.blk > 0);
          const blocked = evs.filter(e => e.k !== 'login' && e.k !== 'honeypot' && !e.tester && blockedAct(e));
          if (turned.length) { const n = (v.turned && v.turned.ips) || turned.length; add('internet', `${count(n)} ${n === 1 ? 'address' : 'addresses'} turned away`, 'red', { inbound: turned, title: 'Turned away at the gateway' }); }
          else if (blocked.length) add('internet', `${plural(blocked.length, 'blocked alert')}`, 'red', { events: blocked, title: 'Blocked at the gateway' });
          const hp = evs.filter(e => e.k === 'honeypot' && !e.tester);
          if (hp.length) add('heart', `Honeypot hit${hp[0].dev ? ' by ' + hp[0].dev : ''}${tail(hp)}`, 'violet', { events: hp, title: 'Honeypot hits' });
          for (const [at, list] of group(evs.filter(e => e.k === 'threat' && !blockedAct(e) && !e.tester), where)) {
            const e = list[0];
            add(at, `${e.dir === 'outgoing' ? 'Out to ' : 'In from '}${e.cc || e.rip || '?'}${e.lvl ? ', ' + cap(e.lvl) : ''}${tail(list)}`, 'red', { events: list, title: 'Threat alerts' });
          }
          for (const [at, list] of group(evs.filter(e => e.tester && e.k !== 'login'), where)) add(at, `${list[0].tester} test${tail(list)}`, 'green', { events: list, title: 'Tests by your own tester' });
          const logins = evs.filter(e => e.k === 'login');
          if (logins.length) add(where({ dev: this.cfg.ha_device, lip: '' }), `HA login failed${tail(logins)}`, 'grey', { events: logins, title: 'Failed Home Assistant sign-ins' });
          const doors = (v.sum && v.sum.doors) || [];
          if (doors.length) add('heart', 'Open doors: ' + doors.slice(0, 2).map(d => `${d.name || 'port'} ${d.port}${d.hits ? ' in use' : ' idle'}`).join(', ') + (doors.length > 2 ? ` +${doors.length - 2}` : ''), 'amber', { doors: true });
        } else {
          const mine = evs.filter(e => e.k !== 'login');
          for (const n of P.nodes) {
            const r = n.row;
            const list = r && r.kind === 'dev' ? mine.filter(e => same(e, r.label, r.ip)) : (n.kind === 'trunk' && v.in.kind === 'dev' && n.id === v.in.id ? mine.filter(e => same(e, v.in.label, v.in.ip)) : []);
            if (list.length) add(n.id, `${plural(list.length, 'alert')}${tail(list)}`, list.some(e => !e.tester && e.k !== 'honeypot') ? 'red' : list.some(e => e.k === 'honeypot') ? 'violet' : 'green', { events: list, title: 'Alerts for ' + n.label });
          }
        }
      }
      // An alert newer than any seen so far, while the tab is open: two bell notes.
      const st = this.state(this.cfg.events);
      const all = objs(st && st.attributes && st.attributes.events, 400).map(cleanAlert).filter(Boolean);
      const newest = all.reduce((m, e) => Math.max(m, e.ms), 0);
      if (this.newestAlert !== null && newest > this.newestAlert) { const e = all.find(x => x.ms === newest); this.sound.alert(!(e && (e.tester || e.k === 'login'))); }
      if (st) this.newestAlert = Math.max(this.newestAlert || 0, newest);
      this.badges = badges;
      const box = this.$('labels');
      for (const c of this.chips) c.el.remove();
      const stack = new Map(), marks = new Map();
      this.chips = badges.map((b, i) => {
        const el = document.createElement('div');
        el.className = `chip ${b.col}`; el.dataset.b = i; el.textContent = b.text; el.tabIndex = 0; el.setAttribute('role', 'button'); el.style.opacity = '0';
        box.appendChild(el);
        const k = stack.get(b.at) || 0; stack.set(b.at, k + 1);
        if (b.col !== 'amber' && !marks.has(b.at)) marks.set(b.at, { col: b.col });
        return { el, at: b.at, k };
      });
      this.veins.setMarks(marks);
    });
  }

  // ---------------------------------------------------------------- panels
  renderStatus() {
    const v = this.view, dot = this.$('status-dot'), st = this.$('status'), note = this.$('note');
    const span = this.span === 1 ? 'last hour' : 'last 24 hours';
    let cls = 'live', line = '', notes = [];
    if (!v) { cls = this.loading ? 'warn' : 'stale'; line = this.loading ? 'reading' : (this.state(this.cfg.entity) ? 'no traffic data yet' : `${this.cfg.entity} not found`); }
    else {
      const ageS = Date.now() / 1000 - v.updated;
      line = `as of ${clock(v.updated * 1000)} · ${span}`;
      if (v.updated && ageS > this.cfg.stale_minutes * 60) { cls = 'stale'; line = `traffic data ${age(ageS)} old · ${span}`; }
      if (this.loading) { cls = 'warn'; line = 'reading'; }
      if (v.shallow) {
        if (cls === 'live') cls = 'warn';
        notes.push(this.detailError ? `Summary only. The flow database did not answer: ${this.detailError}` : 'Summary only. Following a vessel down to single connections needs the flow database, which loads when Home Assistant starts.');
      }
      if (v.sum && v.sum.capped) notes.push('Busy stretch: the gateway had more connections than one reading fetches, so some are missing.');
    }
    dot.className = cls; st.textContent = line; note.textContent = notes.join(' ');
    for (const b of this.$('span').querySelectorAll('button')) { b.classList.toggle('on', Number(b.dataset.span) === this.span); b.disabled = !!(v && v.shallow && b.dataset.span === '1'); }
  }

  renderHead() {
    if (!this.built) return;
    const v = this.view, r = this.rates();
    this.$('s-rin').textContent = r.in == null ? '—' : speed(r.in);
    this.$('s-rout').textContent = r.out == null ? '—' : speed(r.out);
    this.$('s-rin-l').textContent = r.of === 'dev' ? 'In now, device' : 'In now';
    this.$('s-rout-l').textContent = r.of === 'dev' ? 'Out now, device' : 'Out now';
    if (!v) return;
    const span = this.span === 1 ? '1 h' : '24 h';
    this.$('s-down-l').textContent = `Came in, ${span}`; this.$('s-up-l').textContent = `Went out, ${span}`;
    this.$('s-down').textContent = bytes(v.tot.down); this.$('s-up').textContent = bytes(v.tot.up);
    this.$('s-extra').textContent = count(v.tot.n);
    this.$('s-blk').textContent = count(v.tot.blk);
  }

  rowHtml(r, i, max) {
    const d = describe(r), total = vol(r), w = max > 0 ? 100 * total / max : 0;
    const t = targetOf(r) || r.inb;
    const tags = (r.kind === 'dev' && !r.on ? '<span class="tag">offline</span>' : '') + (r.blk > 0 ? `<span class="tag bad">${count(r.blk)} blocked</span>` : '');
    const bar = r.total || !total ? `<i class="d" style="width:${w.toFixed(1)}%"></i>`
      : `<i class="d" style="width:${(w * r.down / total).toFixed(1)}%"></i><i class="u" style="width:${(w * r.up / total).toFixed(1)}%"></i>`;
    const dom = r.kind === 'site' || r.kind === 'host';
    return `<div class="row${dom ? ' dom' : ''}" data-i="${i}" ${t ? 'tabindex="0" role="button"' : 'data-none'} title="${esc(d.label)}"><div class="k">${dom ? `<bdi dir="ltr">${esc(d.label)}</bdi>` : esc(d.label)}${tags}</div><div class="v">${esc(r.value || bytes(total))}</div>
      <div class="s">${esc(r.note || d.sub.replace(/ · [\d.,]+ [kMGT]?B(?= ·|$)/, '') || '')}</div><div class="bar">${r.red ? `<i class="x" style="width:${w.toFixed(1)}%"></i>` : bar}</div></div>`;
  }

  listHtml(rows, more, noun, empty) {
    if (!rows.length) return `<div class="empty">${esc(empty)}</div>`;
    const max = Math.max(1, ...rows.map(vol));
    return rows.map((r, i) => this.rowHtml(r, i, max)).join('') + (more ? `<div class="empty">${more.unknown ? `and ${count(more.count)} more ${noun}, not listed without the flow database` : `and ${count(more.count)} more ${noun} · ${bytes(more.up + more.down)}`}</div>` : '');
  }

  // Everything known about the address at the end of a vessel, and the button that asks who owns it.
  endHtml(o, v) {
    const e = o.end, w = e.who;
    const lines = [`<dt>Address</dt><dd>${esc(e.ip)}</dd>`];
    if (w && (w.org || w.name)) lines.push(`<dt>Owner</dt><dd>${esc(w.org || w.name)}${w.org && w.name ? ` <span class="dim">(${esc(w.name)})</span>` : ''}</dd>`);
    if (w && w.range) lines.push(`<dt>Its block</dt><dd>${esc(w.range)}</dd>`);
    if (w && w.ptr) lines.push(`<dt>Its own name</dt><dd>${esc(w.ptr)}</dd>`);
    if (e.names.length) lines.push(`<dt>Reached as</dt><dd>${e.names.map(esc).join('<br>')}</dd>`);
    if (e.cc) lines.push(`<dt>Country</dt><dd>${esc(country(e.cc))}</dd>`);
    if (e.apps.length) lines.push(`<dt>App</dt><dd>${e.apps.map(esc).join(', ')}</dd>`);
    if (e.ports.length) lines.push(`<dt>Ports</dt><dd>${e.ports.map(p => esc([p.svc && p.svc !== 'OTHER' ? p.svc : p.proto, p.port || ''].filter(Boolean).join(' ')) + ` <span class="dim">×${count(p.n)}</span>`).join(', ')}</dd>`);
    lines.push(`<dt>Used by</dt><dd>${esc(plural(e.devices, 'device'))}</dd>`);
    if (e.first) lines.push(`<dt>Seen</dt><dd>${esc(when(e.first * 1000))} to ${esc(when(e.last * 1000))}</dd>`);
    lines.push(`<dt>${this.span === 1 ? 'Last hour' : 'Last 24 h'}</dt><dd>in ${esc(bytes(v.tot.down))} · out ${esc(bytes(v.tot.up))} · ${esc(plural(v.tot.n, 'connection'))}</dd>`);
    let ask = '';
    if (w && (w.org || w.name || w.ptr)) ask = `<div class="r-dim">Owner looked up ${esc(when(w.t * 1000))}${w.source ? ' at ' + esc(w.source) : ''}, kept for 30 days.</div>`;
    else if (w) ask = `<div class="r-dim">Looked up ${esc(when(w.t * 1000))}: neither your DNS nor the address registry had anything on it.</div>`;
    else if (!e.public) ask = '<div class="r-dim">Not a public address, so no registry lists an owner.</div>';
    else if (this.asking === e.ip) ask = '<div class="r-dim">asking your DNS and the address registry…</div>';
    else ask = `<button class="whobtn" data-who="${esc(e.ip)}">Who owns this address?</button><div class="r-dim">Asks your DNS for its name and the public address registry for its owner. Only this address is sent, only now.</div>`;
    return `<dl>${lines.join('')}</dl>${ask}`;
  }

  renderPanels() {
    const v = this.view; if (!v) return;
    // ---- in here
    let title = 'In here', rows = [], more = null, noun = 'devices', html = null;
    if (v.fan === 'root') { rows = (v.nets || []).flatMap(n => n.groups.map(g => ({ ...g, note: (v.nets.length > 1 && v.nets.filter(x => x.groups.length).length > 1 ? n.label + ' · ' : '') + (g.only ? g.label : plural(g.devs, 'device') + (g.busy ? ' · busiest: ' + g.busy : '')) }))); title = 'In here · groups'; noun = 'groups'; }
    else if (v.in.kind === 'dev') {
      title = 'In here · this device';
      const i = v.in;
      html = `<dl><dt>Name</dt><dd>${esc(i.label)}</dd>${i.ip ? `<dt>Address</dt><dd>${esc(i.ip)}</dd>` : ''}${i.grp ? `<dt>Group</dt><dd>${esc(i.grp.label)}</dd>` : ''}${i.net ? `<dt>Network</dt><dd>${esc(i.net.label)}</dd>` : ''}
        ${i.cat ? `<dt>Kind</dt><dd>${esc(i.cat)}</dd>` : ''}<dt>Now</dt><dd>${i.on ? `online · in ${esc(speed(i.rin))} · out ${esc(speed(i.rout))}` : 'not on the network'}</dd>
        <dt>${this.span === 1 ? 'Last hour' : 'Last 24 h'}</dt><dd>in ${esc(bytes(v.tot.down))} · out ${esc(bytes(v.tot.up))} · ${esc(plural(v.tot.n, 'connection'))}${v.tot.blk ? ` · ${count(v.tot.blk)} blocked` : ''}</dd></dl>`;
    } else {
      rows = v.ins; more = v.insMore; const grp = rows[0] && rows[0].kind === 'grp'; noun = grp ? 'groups' : 'devices';
      const about = v.out.id !== 'all' ? (v.out.kind === 'cc' ? ' talking to ' + country(v.out.label) : v.out.kind === 'app' ? ' using ' + v.out.label : ' talking to ' + v.out.label) : v.in.label ? ' in ' + v.in.label : '';
      title = `In here · ${noun}${about}`;
    }
    this.inList = rows;
    this.$('in-title').textContent = title;
    this.$('in-rows').innerHTML = html || this.listHtml(rows, more, noun, v.shallow ? 'Not known without the flow database.' : 'No device had traffic here in this time span.');

    // ---- out there
    const rootView = v.fan === 'root', find = this.$('find');
    let by = this.listBy;
    if (by === 'inb' && !rootView) by = 'site';
    for (const b of this.$('by').querySelectorAll('button')) {
      b.hidden = (b.dataset.by === 'inb' && !rootView) || (b.dataset.by === 'app' && v.shallow);
      b.classList.toggle('on', b.dataset.by === by);
    }
    find.hidden = !!v.shallow;
    title = 'Out there'; rows = []; more = null; noun = 'places'; html = null;
    const within = v.out.id !== 'all' ? (v.out.kind === 'cc' ? ' in ' + country(v.out.label) : v.out.kind === 'app' ? ' of ' + v.out.label : ' of ' + v.out.label) : '';
    if (this.found) {
      rows = this.found.rows; more = this.found.more;
      title = `Out there · places with “${this.found.q}” in their name`;
    } else if (by === 'inb') {
      title = 'Out there · came in from outside';
      rows = (v.inb || []).map(r => ({ kind: 'inb', label: (r.host || r.ip) + (r.cc ? ` (${r.cc})` : ''), up: 0, down: r.n, n: r.n, blk: 0, total: true, red: r.blk > 0, value: `${count(r.n)}×`,
        note: `to ${r.to || 'the gateway'}${r.port ? ' port ' + r.port : ''} · ${r.blk >= r.n ? 'turned away' : r.blk ? `${count(r.blk)} turned away` : 'let in'}`, inb: r }));
    } else if (by === 'cc') { rows = v.ccs; more = v.ccsMore; noun = 'countries'; title = `Out there · countries${within}`; }
    else if (by === 'app') { rows = v.apps; more = v.appsMore; noun = 'apps'; title = `Out there · apps${within}`; }
    else if (v.out.end) { title = 'Out there · the end of this vessel'; html = this.endHtml(v.out, v); }
    else {
      rows = v.outs; more = v.outsMore; noun = NOUN[v.outsKind] || 'places';
      title = `Out there · ${v.shallow ? 'busiest ' : ''}${noun}${within}`;
    }
    this.outList = rows;
    this.$('out-title').textContent = title;
    this.$('out-rows').innerHTML = html || this.listHtml(rows, more, noun, this.found ? 'No place has that in its name.' : by === 'inb' ? 'Nothing came in from outside in this time span.' : 'Nothing went out from here in this time span.');
  }

  // ---------------------------------------------------------------- the search box
  onFind() {
    const q = this.$('find').value.trim().replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40);
    clearTimeout(this.findTimer);
    if (q.length < 2) { if (this.found) { this.found = null; this.renderPanels(); } return; }
    this.findTimer = setTimeout(async () => {
      const my = ++this.findSeq, v = this.view;
      if (!v || v.shallow) return;
      try {
        const r = await ask(this._hass, this.span, this.inside(), this.outside(), { conns: 0, dir: 'out', q });
        if (my !== this.findSeq || this.view !== v) return;
        this.found = { q, rows: r.outsKind === 'end' ? [] : r.outs, more: r.outsMore };
      } catch (e) { if (my !== this.findSeq) return; this.found = { q, rows: [], more: null }; this.toast('The search did not get an answer: ' + String(e.message || e).slice(0, 100)); }
      this.renderPanels();
    }, 320);
  }
  clearFind() { clearTimeout(this.findTimer); this.findSeq++; this.found = null; if (this.built) this.$('find').value = ''; }

  // ---------------------------------------------------------------- who owns an address
  // Runs only on a click. The server asks your DNS and the public address registry, and keeps the answer.
  async askOwner(ip) {
    if (this.asking || !isIp(ip) || isPrivate(ip)) return;
    const v = this.view;
    this.asking = ip;
    this.renderPanels();
    this.toast('Asking who owns ' + ip + '…');
    try {
      const w = await askWho(this._hass, ip);
      if (this.view === v && v.out.end && v.out.end.ip === ip) {
        v.out.end.who = w || { ptr: '', name: '', org: '', range: '', country: '', source: '', t: Date.now() / 1000 };
        this.asking = null;
        this.draw({});                                   // the owner's name goes onto the vessel as well
      }
      const name = w && (w.org || w.name || w.ptr);
      this.toast(name ? `${ip} belongs to ${name}` : w && w.error ? `${ip}: ${w.error}` : `${ip}: neither DNS nor the registry had anything on it`);
    } catch (e) { this.toast('Could not ask: ' + String(e.message || e).slice(0, 120)); }
    this.asking = null;
    this.renderPanels();
  }

  renderTrail() {
    const el = this.$('trail');
    if (!this.path.length) { el.innerHTML = ''; return; }
    let seenIn = false, seenOut = false;
    const steps = this.path.map((s, i) => {
      const next = this.path[i + 1];
      if (s.kind === 'more' && next && next.kind === 'more' && next.dim === s.dim) return '';      // paging on: only the page you are on is shown
      // one word before the first step outwards, to say what kind of thing it is; the steps after it speak for themselves
      const lead = s.dim === 'out' && s.kind !== 'more' && !seenOut ? `<span class="to">${seenIn ? 'to' : s.kind === 'app' ? 'app' : s.kind === 'cc' ? 'country' : 'place'}</span>` : '';
      if (s.dim === 'in') seenIn = true; else if (s.kind !== 'more') seenOut = true;
      return `<span class="sep">›</span>${lead}<button data-step="${i}" class="${i === this.path.length - 1 ? 'here' : ''}" title="${esc(s.label)}">${esc(s.label)}</button>`;
    }).join('');
    el.innerHTML = `<button class="back" data-back="1" title="Back one step (Esc)">‹ Back</button><button data-step="-1">Whole network</button>${steps}`;
  }

  connHtml(c, i) {
    const place = c.host || c.rip || '?';
    return `<div class="crow${c.act === 'blocked' ? ' blocked' : ''}" data-c="${i}" tabindex="0" role="button"><span class="tm">${esc(when(c.t * 1000))}</span><span class="who">${esc(c.dev)}</span>
      <span class="where">${c.dir === 'in' ? '← ' : ''}${esc(place)}${c.cc ? ` <span class="pol">${esc(c.cc)}</span>` : ''}</span><span class="svc">${esc(c.app && !/^(SSL\/TLS|QUIC|HTTP|DNS)$/i.test(c.app) ? c.app : [c.svc && c.svc !== 'OTHER' ? c.svc : c.proto, c.port || ''].filter(Boolean).join(' '))}</span>
      <span class="dn">${esc(bytes(c.down))}</span><span class="up">${esc(bytes(c.up))}</span><span class="pol">${esc(c.act === 'blocked' ? 'blocked · ' + c.pol : c.pol)}</span></div>`;
  }

  renderConns() {
    const v = this.view; if (!v) return;
    const of = v.in.id !== 'all' || v.out.id !== 'all';
    this.$('conns-title').textContent = of ? 'Connections here, newest first' : 'Latest connections';
    this.$('conns-note').textContent = v.shallow ? `${v.conns.length} newest` : `${count(Math.min(v.conns.length, v.tot.n))} of ${count(v.tot.n)}`;
    const more = !v.shallow && v.conns.length < Math.min(v.tot.n, 200) ? '<button class="linkbtn" data-more="1">show more</button>' : (!v.shallow && v.tot.n > v.conns.length ? `<div class="empty">The newest ${v.conns.length} are listed. Follow a vessel to narrow it down.</div>` : '');
    this.$('conn-rows').innerHTML = v.conns.length ? v.conns.map((c, i) => this.connHtml(c, i)).join('') + more : `<div class="empty">${v.shallow && this.path.length ? 'Single connections of one group are not known without the flow database.' : 'No connections in this time span.'}</div>`;
  }

  async moreConns() {
    const v = this.view; if (!v || v.shallow || this.loading) return;
    try {
      const big = await ask(this._hass, this.span, this.inside(), this.outside(), { conns: 200, ...this.walk() });
      if (this.view !== v) return;
      v.conns = big.conns;
      this.renderConns();
    } catch (e) { this.toast('The server could not answer: ' + String(e.message || e).slice(0, 120)); }
  }

  // A "more" vessel the server cannot page through (apps, countries, groups): point at the list that has them all.
  showMore(dim) {
    const id = dim === 'out' ? 'outside' : 'inside';
    if (dim === 'out' && this.listBy === 'inb') this.setBy(this.by);
    const el = this.$(id);
    if (this.narrow()) { const b = this.$('tabs').querySelector(`[data-sheet="${id}"]`); if (b && !b.classList.contains('active')) b.click(); }
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
    this.toast(dim === 'out' ? 'The rest is in the “Out there” list. Click a row to follow it.' : 'The rest is in the “In here” list. Click a row to follow it.');
  }

  // ---------------------------------------------------------------- tooltip, toast, detail
  showTip(n, x = 0, y = 0) {
    const tip = this.$('tip');
    if (!n || !n.target || (!n.label && n.kind !== 'back')) { tip.classList.remove('on'); return; }
    const rows = [];
    if (n.kind === 'back') { this.$('tip-head').textContent = 'Back'; rows.push('One step back towards the whole network'); }
    else {
      this.$('tip-head').textContent = n.label;
      const total = (n.up || 0) + (n.down || 0);
      if (total && n.row && n.row.total) rows.push(`${bytes(total)} in ${this.span === 1 ? 'the last hour' : '24 h'}`);
      else if (total) rows.push(`in ${bytes(n.down)} · out ${bytes(n.up)}`);
      const r = n.row;
      if (r && r.n) rows.push(plural(r.n, 'connection') + (r.blk ? ` · ${count(r.blk)} blocked` : ''));
      if (r && r.kind === 'dev') { if (r.rin || r.rout) rows.push(`now: in ${speed(r.rin)} · out ${speed(r.rout)}`); if (r.top) rows.push(`mostly ${r.top}`); }
      if (r && r.kind === 'grp' && r.busy && !r.only) rows.push(`busiest: ${r.busy}`);
      if (r && r.dim === 'out') {
        if (r.who) rows.push(`belongs to ${r.who}`);
        if (r.kind === 'site' && siteName(r.label)) rows.push(siteName(r.label));
        if (r.app) rows.push(`app: ${r.app}`);
        if (r.kind === 'site' && r.devs) rows.push(`${plural(r.devs, 'device')} talk to it${r.top ? ', most of all ' + r.top : ''}`);
        if ((r.kind === 'host' || r.kind === 'addr') && r.cc) rows.push(country(r.cc));
      }
    }
    this.$('tip-body').innerHTML = rows.map(t => `<div>${esc(t)}</div>`).join('');
    const t = n.target;
    this.$('tip-more').textContent = t.who ? 'click to ask who owns it' : t.popup ? 'click for details' : t.list ? 'click to see the list' : t.more ? 'click to keep following' : t.back ? '' : 'click to follow';
    tip.classList.add('on');
    const w = this.$('wrap'), tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = x + 18, top = y + 16;
    if (left + tw > w.clientWidth - 8) left = x - tw - 18;
    if (top + th > w.clientHeight - 8) top = y - th - 12;
    tip.style.transform = `translate(${Math.max(8, left)}px,${Math.max(8, top)}px)`;
  }

  toast(msg) {
    const el = this.$('toast');
    el.textContent = msg; el.classList.add('on');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.remove('on'), 5200);
  }

  openDetail(html, targets) { this.detailTargets = targets || []; this.$('detail-body').innerHTML = html; this.$('detail').classList.add('open'); this.showTip(null); }
  closeDetail() { this.$('detail').classList.remove('open'); }

  lookups(ip) {
    if (!isIp(ip) || isPrivate(ip)) return '';
    const q = encodeURIComponent(ip);
    return `<div class="r-section"><div class="sub">Look it up yourself</div><div class="r-links">
      <a href="https://www.abuseipdb.com/check/${q}" target="_blank" rel="noopener noreferrer">AbuseIPDB</a><a href="https://viz.greynoise.io/ip/${q}" target="_blank" rel="noopener noreferrer">GreyNoise</a>
      <a href="https://www.shodan.io/host/${q}" target="_blank" rel="noopener noreferrer">Shodan</a><a href="https://www.google.com/search?q=${encodeURIComponent('"' + ip + '"')}" target="_blank" rel="noopener noreferrer">Google</a>
      <button data-copy="${esc(ip)}">copy address</button></div><div class="r-dim">These open in a new tab. Nothing is looked up until you click.</div></div>`;
  }

  openConn(c) {
    if (!c) return;
    const targets = [], path = this.path;
    const link = (t, label) => { if (!t || this.view.shallow || path.some(s => s.id === t.id)) return ''; targets.push(t); return `<button data-go="${targets.length - 1}">${esc(label)}</button>`; };
    const follow = [c.did ? link({ dim: 'in', id: c.did, label: c.dev, kind: 'dev' }, 'follow this device') : '', c.hid ? link({ dim: 'out', id: c.hid, label: c.host || c.rip, kind: 'host' }, 'follow this place') : '',
      c.aid ? link({ dim: 'out', id: c.aid, label: c.rip, kind: 'addr' }, 'follow this address to its end') : ''].filter(Boolean).join('');
    this.openDetail(`<h2>${esc(c.dev)} ${c.dir === 'in' ? '←' : '→'} ${esc(c.host || c.rip || '?')}</h2>
      <div class="r-badges">${c.act === 'blocked' ? '<span class="r-badge bad">blocked</span>' : '<span class="r-badge">allowed</span>'}${c.dir === 'in' ? '<span class="r-badge warn">started from outside</span>' : ''}${c.risk !== 'low' ? `<span class="r-badge bad">risk ${esc(c.risk)}</span>` : ''}</div>
      <dl><dt>When</dt><dd>${esc(new Date(c.t * 1000).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }))}, ${esc(clockSec(c.t * 1000))}</dd>
      <dt>Device</dt><dd>${esc(c.dev)}</dd><dt>Place</dt><dd>${esc(c.host || '(no name)')}</dd><dt>Address</dt><dd>${esc(c.rip || '?')}${c.cc ? ' · ' + esc(country(c.cc)) : ''}</dd>
      ${c.app ? `<dt>App</dt><dd>${esc(c.app)}</dd>` : ''}<dt>Service</dt><dd>${esc([c.svc, c.proto, c.port ? 'port ' + c.port : ''].filter(Boolean).join(' · '))}</dd>
      <dt>Came in</dt><dd>${esc(bytes(c.down))}</dd><dt>Went out</dt><dd>${esc(bytes(c.up))}</dd><dt>Lasted</dt><dd>${esc(lasted(c.dur))}${c.pk ? ' · ' + esc(count(c.pk)) + ' packets' : ''}</dd>
      <dt>Rule</dt><dd>${esc(c.pol || 'none named')}</dd></dl>
      ${follow ? `<div class="r-section"><div class="r-links">${follow}</div></div>` : ''}${this.lookups(c.rip)}`, targets);
  }

  openInbound(r) {
    const targets = !this.view.shallow && r.ip && /^[0-9A-Fa-f.:]{2,45}$/.test(r.ip) ? [{ dim: 'out', id: 'a:' + r.ip, label: r.ip, kind: 'addr' }] : [];
    this.openDetail(`<h2>${esc(r.host || r.ip)}</h2><div class="r-badges">${r.blk >= r.n ? '<span class="r-badge bad">turned away</span>' : r.blk ? '<span class="r-badge warn">partly turned away</span>' : '<span class="r-badge">let in</span>'}${r.cc ? `<span class="r-badge">${esc(country(r.cc))}</span>` : ''}</div>
      <dl><dt>Address</dt><dd>${esc(r.ip)}</dd><dt>Tried</dt><dd>${esc(r.to || 'the gateway')}${r.port ? ' · port ' + esc(r.port) : ''}</dd><dt>How often</dt><dd>${esc(count(r.n))}× in ${this.span === 1 ? 'the last hour' : 'the last 24 hours'}${r.blk ? `, ${esc(count(r.blk))} turned away` : ''}</dd>
      ${r.last ? `<dt>Last</dt><dd>${esc(when(r.last * 1000))}</dd>` : ''}${r.bytes ? `<dt>Traffic</dt><dd>${esc(bytes(r.bytes))}</dd>` : ''}</dl>
      ${targets.length ? '<div class="r-section"><div class="r-links"><button data-go="0">follow this address to its end</button></div></div>' : ''}${this.lookups(r.ip)}`, targets);
  }

  openBadge(b) {
    if (!b) return;
    if (b.doors) return this.popup('doors');
    if (b.inbound) {
      const rows = b.inbound.slice(0, 40).map(r => `<div class="r-hit"><span class="when">${r.last ? esc(when(r.last * 1000)) : ''}</span>${esc(r.host || r.ip)}${r.cc ? ' (' + esc(r.cc) + ')' : ''} · tried ${esc(r.to || 'the gateway')}${r.port ? ' port ' + esc(r.port) : ''} · ${esc(count(r.n))}×</div>`).join('');
      return this.openDetail(`<h2>${esc(b.title)}</h2><div class="r-dim">Outside addresses that tried to start a connection into the house. The gateway refused them, so nothing got through.</div><div class="r-section">${rows}</div>
        <div class="r-section"><div class="r-links"><button data-nav="defender">open the Defender tab</button></div></div>`);
    }
    const rows = (b.events || []).slice(0, 40).map(e => `<div class="r-hit"><span class="when">${esc(when(e.ms))}</span>${esc(e.k === 'login' ? 'sign-in failed' : e.lvl === 'unknown' ? 'details missing' : (e.lvl || e.k))}${e.sig ? ' · ' + esc(e.sig) : ''}
      ${e.dev || e.lip ? ' · ' + esc(e.dev || e.lip) : ''}${e.rip ? ` ${e.dir === 'outgoing' ? '→' : '←'} ${esc(e.rip)}${e.cc ? ' (' + esc(e.cc) + ')' : ''}` : ''}${e.act ? ' · ' + esc(e.act) : ''}</div>`).join('');
    this.openDetail(`<h2>${esc(b.title || 'Alerts')}</h2><div class="r-section">${rows}</div><div class="r-section"><div class="r-links"><button data-nav="defender">open the Defender tab</button></div></div>`);
  }

  popup(what) {
    const v = this.view; if (!v) return;
    const span = this.span === 1 ? 'Last hour' : 'Last 24 h';
    if (what === 'gateway' && v.sum) {
      const s = v.sum, g = s.gateway;
      return this.openDetail(`<h2>${esc(g.name || 'Gateway')}</h2><dl>${g.model ? `<dt>Model</dt><dd>${esc(g.model)}</dd>` : ''}${s.online ? `<dt>Devices online</dt><dd>${esc(count(s.online))}</dd>` : ''}
        ${g.rules ? `<dt>Firewall rules</dt><dd>${esc(count(g.rules))} enabled</dd>` : ''}${g.ips ? `<dt>Intrusion check</dt><dd>${esc(g.ips)}</dd>` : ''}${g.honeypot ? `<dt>Honeypot</dt><dd>listening on ${esc(g.honeypot)}</dd>` : ''}
        <dt>${span}</dt><dd>in ${esc(bytes(v.tot.down))} · out ${esc(bytes(v.tot.up))} · ${esc(plural(v.tot.n, 'connection'))}${v.tot.blk ? ` · ${esc(count(v.tot.blk))} blocked` : ''}</dd>
        <dt>Open doors</dt><dd>${s.doors.length ? s.doors.map(d => `${esc(d.name)} ${esc(d.port)} ${d.hits ? '(in use)' : '(idle)'}`).join(', ') : 'none'}</dd></dl>`);
    }
    if (what === 'doors' && v.sum) {
      const rows = v.sum.doors.map(d => `<div class="r-hit">${esc(d.name || 'Port ' + d.port)} · port ${esc(d.port)}${d.proto ? ' ' + esc(d.proto.toUpperCase()) : ''}${d.to ? ' · to ' + esc(d.to) : ''} · ${d.hits ? esc(plural(d.hits, 'connection')) + ' today' : 'idle today'}</div>`).join('');
      return this.openDetail(`<h2>Doors open to the internet</h2><div class="r-dim">Port forwards let outside addresses reach a device inside. Each one is a door you opened on purpose; keep the app behind it up to date.</div><div class="r-section">${rows || '<div class="empty">None.</div>'}</div>`);
    }
    if (what === 'internet' && v.sum) {
      const wan = v.sum.wan.map(w => `<div class="r-hit">${esc(w.name)}${w.isp ? ' · ' + esc(w.isp) : ''} · ${w.up ? 'up' : 'down'}${w.bytes_in || w.bytes_out ? ` · in ${esc(bytes(w.bytes_in))} · out ${esc(bytes(w.bytes_out))}` : ' · standby'}</div>`).join('');
      const inb = (v.inb || []).slice(0, 12).map(r => `<div class="r-hit">${esc(r.host || r.ip)}${r.cc ? ' (' + esc(r.cc) + ')' : ''} · to ${esc(r.to || 'the gateway')}${r.port ? ' port ' + esc(r.port) : ''} · ${esc(count(r.n))}× · ${r.blk >= r.n ? 'turned away' : 'let in'}</div>`).join('');
      return this.openDetail(`<h2>Internet</h2><div class="r-section"><div class="sub">Lines</div>${wan}</div><div class="r-section"><div class="sub">Came in from outside</div>${inb || '<div class="empty">Nothing in this time span.</div>'}</div>
        <div class="r-section"><div class="r-links"><button data-nav="defender">open the Defender tab</button></div></div>`);
    }
    if (what === 'place' && v.out.end) return this.openDetail(`<h2>${esc(v.out.label)}</h2>${this.endHtml(v.out, v)}${this.lookups(v.out.end.ip)}`);
    if (what === 'trunk' || what === 'place') {
      const o = v.out, i = v.in;
      const ip = what === 'place' ? (isIp(o.label) ? o.label : '') : '';
      return this.openDetail(`<h2>${esc(what === 'place' ? o.label : (i.id !== 'all' ? i.label : o.label))}</h2><dl>
        ${what !== 'place' && i.ip ? `<dt>Address</dt><dd>${esc(i.ip)}</dd>` : ''}${what !== 'place' && i.grp ? `<dt>Group</dt><dd>${esc(i.grp.label)}</dd>` : ''}${what === 'place' && o.site ? `<dt>Site</dt><dd>${esc(o.site.label)}</dd>` : ''}
        ${what === 'place' && o.app ? `<dt>App</dt><dd>${esc(o.app)}</dd>` : ''}<dt>${span}</dt><dd>in ${esc(bytes(v.tot.down))} · out ${esc(bytes(v.tot.up))} · ${esc(plural(v.tot.n, 'connection'))}${v.tot.blk ? ` · ${esc(count(v.tot.blk))} blocked` : ''}</dd></dl>${this.lookups(ip)}`);
    }
  }

  // Home Assistant's own way of going to another tab of the same dashboard, without a reload.
  navigate(tab) {
    const parts = location.pathname.split('/').filter(Boolean);
    if (!parts.length || !/^[a-z-]+$/.test(tab)) return;
    history.pushState(null, '', `/${parts[0]}/${tab}`);
    window.dispatchEvent(new CustomEvent('location-changed', { detail: { replace: false } }));
  }

  // The modern clipboard only exists on https and localhost; at the home http address the
  // older way is used: an unseen text box is selected and the browser's own copy command runs.
  copyText(t) {
    const old = () => {
      let box = null;
      try {
        box = document.createElement('textarea'); box.value = t; box.setAttribute('readonly', ''); box.setAttribute('aria-hidden', 'true'); box.tabIndex = -1;
        box.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;margin:0;padding:0;border:0;opacity:0;pointer-events:none;font-size:16px;';
        document.body.appendChild(box); box.focus({ preventScroll: true }); box.select(); box.setSelectionRange(0, t.length);
        return document.execCommand('copy') === true;
      } catch { return false; } finally { box?.remove(); }
    };
    if (navigator.clipboard?.writeText) { try { return navigator.clipboard.writeText(t).then(() => true, old); } catch { /* fall through */ } }
    return Promise.resolve(old());
  }
}

if (!customElements.get('netsec-flow-card')) {
  customElements.define('netsec-flow-card', NetsecFlowCard);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: 'netsec-flow-card', name: 'Network flow', description: 'The network as a bloodstream: follow any vessel from the gateway down to single connections.' });
  console.info(`%c NETSEC-FLOW-CARD %c ${VERSION} `, 'color:#35e0d2;background:#030711', 'color:#030711;background:#35e0d2');
}
