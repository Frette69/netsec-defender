// netsec-defender-card: Edge-Defender for Home Assistant.
//
// Earth sits inside the firewall's shield. Every meteor is a real event:
//   sensor.network_edge          the merged picture of traffic arriving from the internet, built by
//                                netsec_edge.py from two sources that complete each other:
//                                  recent  the gateway's firewall log (everything the default block
//                                          rule stops), kept by the netsec-edge listener
//                                  events  the gateway's traffic log (region blocks and everything
//                                          let in, with countries), about 5 minutes behind
//   sensor.network_edge_blocked  the listener's running total of blocked connections, every minute
//   sensor.netsec_events         UniFi threat and honeypot alerts and failed Home Assistant logins
//   sensor.network_flows         busiest devices (satellites), upload rate and destinations (wisps)
//   sensor.network_vpn           qBittorrent's VPN tunnel: its speeds in and out, and whether the
//                                world sees it under the VPN's address or the home's (netsec_vpn.py)
//   live connection              ws://<this host>:5515/live, the firewall log as it happens, when the
//                                page is opened on the home network
//
// Counting never depends on drawing. "Stopped" follows the listener's running total, so events
// that arrive while the tab is hidden, in a burst too big to draw, or during a dropped
// connection are still counted. Meteors only decide WHEN the number moves on screen.
//
// Based on Edge-Defender by cchamp-msft (MIT): https://github.com/cchamp-msft/Edge-Defender
import { DefenderScene } from './scene.js';
import { SEV, classifyFlow, classifyAlert, stopsAtShield } from './severity.js';
import { STYLES } from './styles.js';
import { fmt, esc, clockTime, service, text, numb, objs, cleanFlow, cleanAlert, cleanVpn, cleanHomeVpn, rate, bytes, isIp } from './util.js';

const BASE = new URL('./', import.meta.url).href;
const VERSION = '1.6.1';
const DEFAULTS = {
  edge: 'sensor.network_edge',
  counter: 'sensor.network_edge_blocked',
  events: 'sensor.netsec_events',
  flows: 'sensor.network_flows',
  vpn: 'sensor.network_vpn',
  replay_minutes: 60,
  live: 'auto',                 // 'auto', false, or a ws:// URL of the netsec-edge listener
  stale_minutes: 15,
  lite: 'auto',
  labels: true,                 // the name tags on the portal and the VPN hatch
  max_fps: 'auto',
  height: null,
};
const DISPOSE_AFTER_MS = 120000;
const DRAW_PER_BATCH = 25;        // meteors launched from one second of live traffic; the rest are counted, not drawn
const SEV_HEX = Object.fromEntries(Object.entries(SEV).map(([k, v]) => [k, '#' + v.color.toString(16).padStart(6, '0')]));
const VPN_HEX = { up: '#4dff8a', leak: '#ff3b4e', down: '#ffab2e', off: '#6d8a90' };
const portText = e => e.p ? `${e.pr ? e.pr + ':' : ':'}${e.p}${service(e.p) ? ' ' + service(e.p) : ''}` : (e.pr || '');
const QUEUE_MAX = 3000;           // launches waiting to be drawn; past this an event is counted at once instead

let fontsLoaded = false;
function loadFonts() {
  if (fontsLoaded || !document.fonts) return;
  fontsLoaded = true;
  const faces = [
    ['Orbitron', 'orbitron-latin-500-normal.woff2', '500'], ['Orbitron', 'orbitron-latin-700-normal.woff2', '700'],
    ['Rajdhani', 'rajdhani-latin-400-normal.woff2', '400'], ['Rajdhani', 'rajdhani-latin-500-normal.woff2', '500'],
    ['Rajdhani', 'rajdhani-latin-600-normal.woff2', '600'],
  ];
  for (const [family, file, weight] of faces) {
    const f = new FontFace(family, `url(${BASE}fonts/${file})`, { weight, display: 'swap' });
    f.load().then(ff => document.fonts.add(ff)).catch(() => {});
  }
}

const HTML = /* html */`
<div id="wrap">
  <div id="stage"></div>
  <div id="vignette"></div>
  <div id="hud">
    <div id="leftcol">
      <div class="panel" id="top-left">
        <h1>EDGE DEFENDER</h1>
        <div class="sub"><span id="status-dot"></span><span id="status">starting</span></div>
        <div class="stats">
          <div class="stat-label">Blocked</div><div class="stat-value red" id="s-blocked">—</div>
          <div class="stat-label">Attacker IPs</div><div class="stat-value red" id="s-ips">—</div>
          <div class="stat-label">Let in</div><div class="stat-value teal" id="s-in">—</div>
          <div class="stat-label">Threat alerts</div><div class="stat-value amber" id="s-alerts">—</div>
        </div>
        <div class="vpnline" id="vpn-line" role="button" tabindex="0" hidden></div>
        <div class="sub range" id="range">Last 24 hours</div>
      </div>
      <div class="panel sheet" id="accepted"><div class="sub">Let in · accepted IPs, 24 h</div><div id="accepted-rows"></div>
        <div class="flag-note" id="accepted-note" hidden>⚠ = also blocked earlier today</div></div>
    </div>
    <div class="panel" id="kills">
      <div><div class="sub">Stopped</div><div class="stat-value teal" id="s-stopped">0</div></div>
      <div><div class="sub">Reached Earth</div><div class="stat-value red" id="s-hit">0</div></div>
      <div class="sub tiny">since this tab opened</div>
    </div>
    <div id="rightcol">
      <div class="panel sheet" id="most-wanted"><div class="sub">Most wanted · blocked IPs, 24 h</div><div id="wanted-rows"></div></div>
      <div class="panel sheet" id="ports"><div class="sub">Targeted ports · blocked, 24 h</div><div id="port-rows"></div></div>
      <div class="panel sheet" id="legend"><div class="sub" id="legend-head">Key · meteor size and colour = severity</div><div class="rows" id="legend-rows"></div></div>
    </div>
    <div class="panel" id="recon"><button id="recon-close" aria-label="Close">✕</button><div id="recon-body"></div></div>
    <div class="panel" id="ticker"></div>
    <div id="tip"><div id="tip-head"></div><div id="tip-body"></div><div id="tip-more">click for details</div></div>
    <div id="hint" class="sub">drag to orbit · scroll to zoom · point at a meteor, the portal or the tunnel</div>
    <button id="sound" class="panel"><span class="ico">♪</span><span class="lbl"> sound: <b id="sound-state">off</b></span></button>
    <nav id="tabs">
      <button data-sheet="most-wanted" class="red">Wanted</button>
      <button data-sheet="ports" class="amber">Ports</button>
      <button data-sheet="accepted">Let in</button>
      <button data-sheet="legend">Key</button>
    </nav>
  </div>
</div>`;

class NetsecDefenderCard extends HTMLElement {
  constructor() {
    super();
    this.cfg = { ...DEFAULTS };
    this._hass = null;
    this.scene = null;
    this.resetSession();
    this.outRate = 0; this.outAcc = 0; this.dests = [];
    this.ipsMode = '';
    this.servicePorts = new Set();
    this.doors = [];                // the firewall's port forwards, for the portal's own tag and details
    this.vpnRaw = null; this.vpn = null;            // qBittorrent's tunnel: the sensor as it came, and read
    this.homeVpn = null; this.vpnPorts = new Set(); // the gateway's own VPN door and its ports
    this.ws = null; this.liveRetry = 5000; this.liveTimer = 0;
    this.soundOn = false; this.audio = null; this.actx = null;
    this.ticks = 0;
    this.troubleAt = 0;
  }

  // Everything that belongs to one "since this tab opened".
  resetSession() {
    this.seen = new Map();          // event key -> event time (s), for the traffic log and the alert log
    this.queue = [];                // scheduled launches { at, item }
    this.ticker = [];
    this.count = { stop: { all: 0, pending: 0 }, hit: { all: 0, pending: 0 } };
    this.cb = null;                 // the listener's running total of blocked events, newest value seen
    this.cbFromSensor = null;       // { value, at } while the total has only come from the 1-minute sensor
    this.wsSeen = false;
    this.openAt = Date.now();
    this.lastEdge = null; this.lastEvents = null; this.lastFlows = null; this.lastCounter = null;
    this.lastVpn = undefined;       // undefined: not looked at yet (null means "there is no such sensor")
    this.vpnKey = undefined; this.vpnLineKey = ''; this.legendKey = ''; this.vpnExit = '';
    this.lastLt = 0;                // newest firewall-log sample already handled from the sensor
    this.started = false;
    this.replayUntil = 0;
    this.hello = null;
    this.liveOpen = false; this.liveStatus = null; this.liveStatusAt = 0; this.lastBatchAt = 0;
    this.lastWsAt = 0; this.wsOpenedAt = 0;
    this.bad = 0;                   // entries in the sensors' lists that could not be read: shown, never just dropped
    this.liveAccepts = new Map();   // "ip|port" -> ms, connections seen let in on the live connection
    this.liveByIp = new Map(); this.ccByIp = new Map(); this.nByIp = new Map();
    this.alertsByIp = new Map(); this.flowsByIp = new Map();
  }

  static getStubConfig() { return {}; }
  setConfig(config) {
    this.cfg = { ...DEFAULTS, ...(config || {}) };
    if (this.cfg.height) { this.setAttribute('data-fixed-height', ''); this.style.setProperty('--defender-height', this.cfg.height); }
  }
  getCardSize() { return 12; }
  getGridOptions() { return { columns: 'full', rows: 10, min_rows: 6 }; }

  set hass(h) {
    this._hass = h;
    if (this.scene) this.safely('the sensors', () => this.ingest());
  }

  // Run something that reads data from outside. If it fails, the card says so and carries
  // on, instead of failing again on every update and taking the whole tab down with it.
  safely(what, fn) {
    try { return fn(); } catch (err) {
      const now = Date.now();
      if (now - this.troubleAt > 10000) console.error(`netsec-defender: could not handle data from ${what}`, err);
      this.troubleAt = now;
    }
  }

  connectedCallback() {
    clearTimeout(this.disposeTimer);
    this.build();
    if (!this.scene) this.createScene();
    this.ro ??= new ResizeObserver(() => this.scene?.resize());
    this.ro.observe(this.$('stage'));
    this.io ??= new IntersectionObserver(entries => { this.visible = entries.some(e => e.isIntersecting); this.updateRunning(); });
    this.io.observe(this);
    this._vis ??= () => this.updateRunning();
    document.addEventListener('visibilitychange', this._vis);
    this._key ??= e => { if (e.key === 'Escape') this.$('recon').classList.remove('open'); };
    window.addEventListener('keydown', this._key);
    this.visible = true;
    this.updateRunning();
    this.connectLive();
    if (this._hass) this.safely('the sensors', () => this.ingest());
  }

  disconnectedCallback() {
    this.ro?.disconnect();
    this.io?.disconnect();
    document.removeEventListener('visibilitychange', this._vis);
    window.removeEventListener('keydown', this._key);
    this.visible = false;
    this.updateRunning();
    this.audio?.pause();
    this.disconnectLive();
    clearTimeout(this.startTimer);
    this.disposeTimer = setTimeout(() => this.teardown(), DISPOSE_AFTER_MS);
  }

  teardown() {
    this.scene?.dispose();
    this.scene = null;
    this.resetSession();
    if (this.shadowRoot) { this.renderCounts(); this.$('ticker').innerHTML = ''; }
  }

  $(id) { return this.shadowRoot.getElementById(id); }

  build() {
    if (this.shadowRoot) return;
    loadFonts();
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${STYLES}</style>${HTML}`;
    this.$('sound').addEventListener('click', () => this.toggleSound());
    this.$('recon-close').addEventListener('click', () => this.$('recon').classList.remove('open'));
    this.$('vpn-line').addEventListener('click', () => this.openStatic('vpn'));
    this.$('vpn-line').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.openStatic('vpn'); } });
    this.$('legend-head').addEventListener('click', () => this.$('legend').classList.toggle('closed'));
    if (window.innerHeight < 900) this.$('legend').classList.add('closed');   // the column scrolls if it is still too tall
    this.$('tabs').addEventListener('click', e => {
      const btn = e.target.closest('[data-sheet]');
      if (!btn) return;
      const opening = !btn.classList.contains('active');
      for (const b of this.$('tabs').querySelectorAll('[data-sheet]')) {
        b.classList.toggle('active', opening && b === btn);
        this.$(b.dataset.sheet).classList.toggle('open', opening && b === btn);
      }
      this.$('wrap').classList.toggle('sheet-open', opening);
      this.$('recon').classList.remove('open');
    });
    this.$('hud').addEventListener('click', e => {
      const el = e.target.closest('[data-ip],[data-port]');
      if (!el || getSelection()?.toString()) return;
      if (el.dataset.ip) this.openRecon(el.dataset.ip);
      else if (el.dataset.port) this.openPort(el.dataset.port);
    });
    this.renderLegend();
  }

  isLite() {
    if (this.cfg.lite === true || this.cfg.lite === false) return this.cfg.lite;
    return window.innerWidth < 720 || matchMedia('(pointer: coarse)').matches;
  }

  createScene() {
    const lite = this.isLite();
    const maxFps = this.cfg.max_fps === 'auto' ? (lite ? 30 : 60) : Number(this.cfg.max_fps) || 60;
    try {
      this.scene = new DefenderScene(this.$('stage'), {
        base: BASE, lite, maxFps, labels: this.cfg.labels !== false,
        onPick: (ev, ip) => (ev?.kind === 'static' ? this.openStatic(ev.what) : this.canOpen(ip) && this.openRecon(ip, ev)),
        onHover: h => this.showTip(h),
        isCovered: (x, y) => this.covered(x, y),
        onStopped: ev => this.landed(ev, false),
        onHit: ev => this.landed(ev, true),
        onDropped: ev => this.settle(ev.item),
        onArrive: ev => this.tick(ev, 'accept'),
        onContextRestored: () => this.rebuildScene(),
      });
      // No graphics card: every frame is worked out on the processor, and at full speed that
      // takes several of them. So 12 frames a second and no glow there, unless the card's
      // settings ask for something else (max_fps, lite).
      if (this.scene.software) {
        if (this.cfg.max_fps === 'auto') this.scene.setMaxFps(12);
        if (this.cfg.lite === 'auto') this.scene.applyLevel(2);
      }
    } catch (err) {
      console.error('netsec-defender: could not start the 3D scene', err);
      this.$('status').textContent = '3D is not available in this browser';
      return;
    }
    this.tickTimer = setInterval(() => this.pump(0.25), 250);
  }

  // The browser took the graphics context away and gave back an empty one. What was painted
  // once at the start is gone, so the scene is built again. The counts stay: a meteor that
  // was in flight is counted as landed, and what was still waiting is drawn in the new scene.
  rebuildScene() {
    if (!this.scene) return;
    for (const m of this.scene.meteors.active) this.settle(m.ev?.item);
    this.scene.dispose();
    this.scene = null;
    this.showTip(null);
    clearInterval(this.tickTimer); this.tickTimer = null;
    this.createScene();
    this.lastFlows = null;          // the new scene needs the devices again
    this.lastVpn = undefined;       // and the tunnel
    this.updateRunning();
    if (this._hass) this.safely('the sensors', () => this.ingest());
  }

  updateRunning() {
    if (!this.scene) return;
    const run = this.visible && document.visibilityState === 'visible' && this.isConnected;
    if (run) this.scene.start(); else this.scene.stop();
    if (!this.isConnected) { clearInterval(this.tickTimer); this.tickTimer = null; }
    else if (!this.tickTimer) this.tickTimer = setInterval(() => this.pump(0.25), 250);
  }

  // ---------------------------------------------------------------- counting
  // all      everything counted since the tab opened
  // pending  the part of it riding on a meteor that has not landed yet
  // The screen shows all - pending, so the number moves as meteors break up, yet nothing is
  // ever missing from it: an event that cannot be drawn is added with nothing pending.
  add(kind, w) {
    if (!(w > 0)) return;
    this.count[kind].all += w;
    this.renderCounts();
  }
  track(item) {
    const c = item.cnt;
    if (!c || !(c.w > 0)) return;
    this.count[c.kind].all += c.w;
    this.count[c.kind].pending += c.w;
  }
  settle(item) {
    const c = item?.cnt;
    if (!c || c.done || !(c.w > 0)) return false;
    c.done = true;
    this.count[c.kind].pending -= c.w;
    this.renderCounts();
    return true;
  }
  renderCounts() {
    if (!this.shadowRoot) return;
    this.$('s-stopped').textContent = fmt(Math.max(0, this.count.stop.all - this.count.stop.pending));
    this.$('s-hit').textContent = fmt(Math.max(0, this.count.hit.all - this.count.hit.pending));
    this.renderBlocked();
  }

  // The listener's running total says how many blocked events exist. Whatever it has grown
  // by, beyond what is in hand, was not seen here (hidden tab, dropped connection): count it.
  syncTotal(total, inHand = 0) {
    total = Number(total);
    if (!Number.isFinite(total) || total < 0) return 0;
    if (this.cb === null || total < this.cb) { this.cb = total; return inHand; }   // first sight, or the record was reset
    const gap = total - this.cb;
    this.cb = total;
    if (gap > 5e6) return inHand;          // millions at once is not traffic, it is a bad number: start again from it, count nothing
    this.add('stop', Math.max(0, gap - inHand));
    return Math.min(inHand, gap);          // how much of what is in hand is still uncounted
  }

  // ---------------------------------------------------------------- live connection
  // The netsec-edge listener pushes the gateway's firewall log as it happens.
  // Browsers refuse an unencrypted connection from an https page, so when Home Assistant is
  // opened over https from outside (Home Assistant Cloud, for one) the tab runs from the sensors alone: same numbers,
  // about a minute behind, with a sample of the traffic drawn.
  liveUrl() {
    const c = this.cfg.live;
    if (c === false || c === 'off') return null;
    if (typeof c === 'string' && /^wss?:\/\//.test(c)) return c;
    if (location.protocol === 'https:') return null;
    return `ws://${location.hostname}:5515/live`;
  }

  connectLive() {
    const url = this.liveUrl();
    this.connectAt = Date.now();
    if (!url || this.ws || !this.isConnected) return;
    clearTimeout(this.liveTimer);
    let ws;
    try { ws = new WebSocket(url); } catch { return this.retryLive(); }
    this.ws = ws;
    this.wsOpenedAt = Date.now(); this.lastWsAt = 0;
    ws.onopen = () => { this.liveOpen = true; this.liveRetry = 5000; };
    ws.onmessage = m => {
      if (this.ws !== ws) return;
      if (typeof m.data !== 'string' || m.data.length > 400000) return;       // many times any real message
      let msg;
      try { msg = JSON.parse(m.data); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      this.lastWsAt = Date.now();
      this.safely('the live connection', () => {
        if (msg.type === 'hello') this.onHello(msg);
        else if (msg.type === 'status') this.onLiveStatus(msg);
        else if (msg.type === 'batch') this.onLiveBatch(msg);
      });
    };
    ws.onclose = () => {
      if (this.ws === ws) { this.ws = null; this.liveOpen = false; this.renderStatus(); this.retryLive(); }
    };
    ws.onerror = () => ws.close();
  }

  retryLive() {
    if (!this.isConnected) return;
    clearTimeout(this.liveTimer);
    this.liveTimer = setTimeout(() => this.connectLive(), this.liveRetry);
    this.liveRetry = Math.min(60000, this.liveRetry * 2);
  }

  disconnectLive() {
    clearTimeout(this.liveTimer);
    const ws = this.ws;
    this.ws = null; this.liveOpen = false;
    ws?.close();
  }

  // 'live'    connected, and the gateway is sending its log
  // 'silent'  connected, but the gateway has sent nothing for over two minutes
  // 'off'     no live connection (away from home, or it dropped)
  liveState() {
    if (!this.liveOpen || !this.liveStatus) return 'off';
    const now = Date.now();
    if (now - Math.max(this.liveStatusAt, this.lastBatchAt) > 75000) return 'off';     // a status arrives every 30 s
    const rxAge = this.lastBatchAt > this.liveStatusAt
      ? (now - this.lastBatchAt) / 1000
      : (this.liveStatus.up - (this.liveStatus.last_rx || 0)) + (now - this.liveStatusAt) / 1000;   // both from the listener's clock
    return rxAge > 150 ? 'silent' : 'live';
  }
  isLive() { return this.liveState() === 'live'; }

  onLiveStatus(msg) {
    this.liveStatus = { up: numb(msg.up ?? msg.now, 0, 1e11), last_rx: numb(msg.last_rx, 0, 1e11), blocked1h: numb(msg.blocked1h, 0, 1e9), ips1h: numb(msg.ips1h, 0, 1e9),
      since: numb(msg.record_since ?? msg.since, 0, 1e11), v: text(msg.v, 12) };
    this.liveStatusAt = Date.now();
    if (typeof msg.cb === 'number') this.adoptTotal(msg.cb);
    this.renderStatus();
  }

  // A total straight from the listener. The first one after the tab opens only sets the
  // starting point; later ones (a reconnect) add what happened in between.
  adoptTotal(total) {
    total = Number(total);
    if (!Number.isFinite(total) || total < 0) return;
    const first = !this.wsSeen;
    this.wsSeen = true;
    if (this.cb === null) { this.cb = total; return; }
    if (first && this.cbFromSensor) return this.straddle(total, Date.now());
    this.syncTotal(total);
  }

  // The only total known so far was sampled by the 1-minute sensor before the tab opened,
  // and this one after: count just the share of the difference that falls after opening.
  straddle(total, at) {
    const from = this.cbFromSensor.at;
    this.cbFromSensor = null;
    if (total < this.cb) { this.cb = total; return; }
    const gap = total - this.cb, span = at - from;
    this.cb = total;
    this.add('stop', span > 0 ? Math.round(gap * Math.min(1, Math.max(0, (at - this.openAt) / span))) : 0);
  }

  onHello(msg) {
    // Only the sample of the last hour is kept, and only until the replay has used it.
    const nowS = Date.now() / 1000;
    this.hello = this.started ? {} : { recent: (Array.isArray(msg.recent) ? msg.recent.slice(0, 400) : []).map(e => cleanFlow(e, nowS)).filter(Boolean) };
    this.onLiveStatus(msg);
    if (!this.started) this.ingest();
  }

  onLiveBatch(msg) {
    const now = Date.now(), nowS = Math.floor(now / 1000);
    const evs = (Array.isArray(msg.ev) ? msg.ev.slice(0, 400) : []).map(e => cleanFlow(e, nowS, nowS)).filter(Boolean);
    this.lastBatchAt = now;
    let inHand = 0;
    for (const e of evs) {
      if (e.ip && !e.cc) e.cc = this.ccByIp.get(e.ip) || '';
      e.n = Math.max(Number(e.n) || 0, this.nByIp.get(e.ip) || 0);      // the day's count from the traffic log, if bigger
      if (e.a === 'b') inHand += Number(e.k) || 1;
      else {
        this.liveAccepts.set(`${e.ip}|${e.p}`, now);
        if (this.vpnPorts.has(e.p)) e.v = 'k';      // at the home VPN's port: a knock, until the traffic log says it was answered
      }
      if (e.ip) {
        const list = this.liveByIp.get(e.ip) || [];
        list.unshift(e);
        this.liveByIp.set(e.ip, list.slice(0, 20));
      }
    }
    if (this.liveByIp.size > 4000) this.liveByIp.clear();
    if (this.liveAccepts.size > 2000) this.liveAccepts.clear();
    const total = typeof msg.cb === 'number' ? msg.cb : NaN;       // anything but a plain number is not a total
    if (!this.wsSeen) this.adoptTotal(total - inHand);
    let credit = this.syncTotal(total, inHand);        // the part of this batch nobody has counted yet

    const blocked = evs.filter(e => e.a === 'b').sort((x, y) => (y.k || 1) - (x.k || 1));
    const drawn = blocked.slice(0, DRAW_PER_BATCH), rest = blocked.slice(DRAW_PER_BATCH);
    drawn.forEach((e, i) => {
      const w = Math.min(Number(e.k) || 1, credit);
      credit -= w;
      this.enqueue(now + (i * 900) / Math.max(1, drawn.length), { kind: 'flow', t: e.t, e, live: true, cnt: w > 0 ? { kind: 'stop', w } : null });
    });
    if (rest.length) {
      const packets = rest.reduce((s, e) => s + (Number(e.k) || 1), 0);
      this.add('stop', Math.min(packets, credit));
      if (this.scene?.running) this.note(now, SEV_HEX.scan, `⦿ blocked ${fmt(packets)} more from ${fmt(rest.length)} other addresses this second (counted, not drawn)`);
    }
    evs.filter(e => e.a !== 'b' && e.ip).slice(0, 8).forEach((e, i) => this.enqueue(now + i * 250, { kind: 'flow', t: e.t, e, live: true, cnt: null }));
  }

  // ---------------------------------------------------------------- data in
  state(id) { return id ? this._hass?.states?.[id] : undefined; }

  ingest() {
    if (!this.scene || !this._hass) return;
    const edge = this.state(this.cfg.edge);
    const counter = this.state(this.cfg.counter);
    const events = this.state(this.cfg.events);
    const flows = this.state(this.cfg.flows);
    const now = Date.now(), nowS = now / 1000;

    if (flows && flows.last_updated !== this.lastFlows) {
      this.lastFlows = flows.last_updated;
      const a = (flows.attributes && typeof flows.attributes === 'object') ? flows.attributes : {};
      this.scene.setDevices(objs(a.devices, 10).map(d => ({ n: text(d.n, 60), ip: text(d.ip, 64), in: numb(d.in, 0, 1e15), out: numb(d.out, 0, 1e15) })));
      const s = (a.summary && typeof a.summary === 'object') ? a.summary : {};
      const rate = numb(s.rate_out, 0, 1e12);
      this.outRate = rate > 0 ? Math.min(3.5, Math.max(0.2, Math.log10(1 + rate / 1024) * 0.7)) : 0;
      this.dests = objs(a.destinations, 50).map(d => ({ target: text(d.h || d.ip, 80), w: Math.sqrt(numb(d.bytes, 1, 1e15, 1)) })).filter(d => d.target);
      this.ipsMode = text(s.gateway?.ips, 30);
      this.servicePorts = new Set();
      for (const d of objs(s.doors, 50)) {
        for (const p of [d.port, String(d.to || '').split(':')[1]]) { const n = Number(p); if (Number.isInteger(n) && n > 0 && n <= 65535) this.servicePorts.add(n); }
      }
      this.doors = objs(s.doors, 20).map(d => ({ name: text(d.name, 40) || 'Port forward', port: text(d.port, 12), proto: text(d.proto, 16), to: text(d.to, 70), hits: Math.round(numb(d.hits, 0, 1e12)) })).filter(d => d.port);
      this.renderLegend();
    }

    // qBittorrent's VPN tunnel: a reading every 30 seconds.
    const vpnSt = this.state(this.cfg.vpn);
    const vpnStamp = vpnSt ? String(vpnSt.last_updated) : null;
    if (vpnStamp !== this.lastVpn) { this.lastVpn = vpnStamp; this.vpnRaw = vpnSt || null; this.syncVpn(); }

    // The running total from the 1-minute sensor: what keeps the count exact with no live connection.
    if (counter && counter.last_updated !== this.lastCounter) {
      this.lastCounter = counter.last_updated;
      this.totalFromSensor(Number(counter.state), Date.parse(counter.last_updated));
    }

    // Give the live connection a moment to say hello, so the replay can use its fuller sample.
    if (!this.started && this.liveUrl() && !this.hello && now - this.connectAt < 1500) {
      clearTimeout(this.startTimer);
      this.startTimer = setTimeout(() => this.ingest(), 300);
      return;
    }

    const edgeChanged = edge && edge.last_updated !== this.lastEdge;
    const eventsChanged = events && events.last_updated !== this.lastEvents;
    if (!edgeChanged && !eventsChanged && this.started) { this.renderStatus(); return; }
    if (edge) this.lastEdge = edge.last_updated;
    if (events) this.lastEvents = events.last_updated;

    const A = (edge?.attributes && typeof edge.attributes === 'object') ? edge.attributes : {};
    // The gateway's own VPN door: which ports are its, and how often it was knocked on.
    const homeVpn = cleanHomeVpn(A.vpn);
    if (JSON.stringify(homeVpn) !== JSON.stringify(this.homeVpn)) {
      this.homeVpn = homeVpn;
      this.vpnPorts = new Set((homeVpn?.servers || []).map(v => v.port));
      this.syncVpn();
    }
    const rawFlows = Array.isArray(A.events) ? A.events : [], rawFw = Array.isArray(A.recent) ? A.recent : [];
    const rawAlerts = Array.isArray(events?.attributes?.events) ? events.attributes.events : [];
    const flowList = rawFlows.map(e => cleanFlow(e, nowS)).filter(Boolean);          // traffic log: region blocks, everything let in
    const fwAll = rawFw.map(e => cleanFlow(e, nowS)).filter(Boolean);
    const fwList = fwAll.filter(e => e.a === 'b');                                   // firewall log, sampled
    const alertList = rawAlerts.map(cleanAlert).filter(Boolean);
    this.bad = (rawFlows.length - flowList.length) + (rawFw.length - fwAll.length) + (rawAlerts.length - alertList.length);
    const wantedRows = objs(A.wanted, 100), admittedRows = objs(A.admitted, 100);
    this.indexByIp([...flowList, ...fwList], alertList);
    for (const r of [...flowList, ...wantedRows, ...admittedRows]) if (typeof r.ip === 'string' && r.ip && typeof r.cc === 'string' && r.cc) this.ccByIp.set(r.ip, r.cc.slice(0, 8));
    if (this.ccByIp.size > 5000) {           // a tab left open for weeks: forget the oldest thousand
      let drop = this.ccByIp.size - 4000;
      for (const k of this.ccByIp.keys()) { if (drop-- <= 0) break; this.ccByIp.delete(k); }
    }
    this.nByIp = new Map();
    for (const r of [...wantedRows, ...admittedRows, ...flowList]) if (typeof r.ip === 'string' && r.ip) this.nByIp.set(r.ip, Math.max(this.nByIp.get(r.ip) || 0, numb(r.n, 0, 1e9)));

    // Remember what was already shown. An entry is forgotten only once it has left its
    // sensor's list, and only while that sensor is reporting, so nothing plays twice.
    const fresh = [];
    const current = new Set();
    for (const e of flowList) {
      const k = `f|${e.t}|${e.ip}|${e.p}|${e.a}`;
      current.add(k);
      if (!this.seen.has(k)) { this.seen.set(k, e.t); fresh.push({ kind: 'flow', t: e.t, e }); }
    }
    for (const a of alertList) {
      const t = Date.parse(a.t) / 1000;
      const k = `a|${a.t}|${a.sig}|${a.rip}|${a.k}`;
      current.add(k);
      if (!this.seen.has(k)) { this.seen.set(k, t); fresh.push({ kind: 'alert', t, a }); }
    }
    const edgeOk = Array.isArray(A.events), eventsOk = Array.isArray(events?.attributes?.events);
    for (const k of this.seen.keys()) {
      if (current.has(k)) continue;
      if ((k.startsWith('f|') && edgeOk) || (k.startsWith('a|') && eventsOk)) this.seen.delete(k);
    }
    fresh.sort((x, y) => x.t - y.t);
    const newestFw = fwList.reduce((m, e) => Math.max(m, e.t), 0);

    if (!this.started) {
      this.started = true;
      // The replay: the firewall log's sample (the live connection's fuller one when there is
      // one), the traffic log, and the alerts. None of it counts toward "since this tab opened".
      const from = nowS - this.cfg.replay_minutes * 60;
      const sample = (this.hello?.recent || fwList).filter(e => e && e.t && e.a === 'b');
      const backlog = [...sample.map(e => ({ kind: 'flow', t: e.t, e })), ...fresh].filter(x => x.t >= from).sort((x, y) => x.t - y.t);
      this.replay(backlog);
      this.lastLt = Math.max(newestFw, sample.reduce((m, e) => Math.max(m, e.t), 0));
      if (this.hello) this.hello = {};         // its sample has been used
    } else {
      // Never play something old as if it just happened (a restart can republish a list),
      // but still count a block that is new to us and happened since the tab opened.
      const liveFrom = { flow: nowS - 20 * 60, alert: nowS - 15 * 60 };
      const flowsNew = [];
      for (const x of fresh) {
        if (x.kind !== 'flow') continue;
        if (x.t < liveFrom.flow) { if (x.e.a === 'b' && x.t * 1000 >= this.openAt) this.add('stop', 1); continue; }
        // A connection let in through a port forward shows up twice: at once on the live
        // connection, and minutes later in the traffic log. Draw it once.
        if (x.e.a !== 'b' && x.e.v !== 'c' && this.liveAccepts.has(`${x.e.ip}|${x.e.p}`)) continue;
        x.cnt = x.e.a === 'b' ? { kind: 'stop', w: 1 } : null;
        flowsNew.push(x);
      }
      // The traffic log arrives in 5-minute batches: play each back with its real spacing.
      if (flowsNew.length) {
        const t0 = flowsNew[0].t, span = flowsNew[flowsNew.length - 1].t - t0;
        const win = Math.min(span, 270) * 1000;
        flowsNew.forEach((x, i) => this.enqueue(now + 400 + (span > 0 ? ((x.t - t0) / span) * win : i * 700), x));
      }
      // Alerts are live: launch them now, a moment apart.
      fresh.filter(x => x.kind === 'alert' && x.t >= liveFrom.alert).forEach((x, i) => {
        const c = classifyAlert(x.a, this.servicePorts);
        x.cnt = x.a.tester ? null : { kind: stopsAtShield(c.path) ? 'stop' : 'hit', w: 1 };
        this.enqueue(now + 200 + i * 900, x);
      });
      // With no live connection, draw the firewall log's sample instead. It is only a
      // picture: the count comes from the running total.
      if (!this.isLive()) {
        const add = fwList.filter(e => e.t > this.lastLt).sort((x, y) => x.t - y.t).slice(-20);
        add.forEach((e, i) => this.enqueue(now + 600 + (i * 50000) / Math.max(1, add.length), { kind: 'flow', t: e.t, e, cnt: null }));
      }
      this.lastLt = Math.max(this.lastLt, newestFw);
    }
    this.renderEdge(edge);
    this.renderAlertsCount(alertList);
    this.renderStatus();
  }

  // The running total as the 1-minute sensor reports it. With a live connection the
  // connection keeps the total; without one this is what makes the count exact.
  totalFromSensor(value, at) {
    if (!Number.isFinite(value) || (this.wsSeen && this.liveState() !== 'off')) return;
    if (this.cb === null) { this.cb = value; this.cbFromSensor = { at }; return; }
    if (this.cbFromSensor) return this.straddle(value, at);
    this.syncTotal(value);
  }

  indexByIp(flowList, alertList) {
    this.flowsByIp = new Map();
    for (const e of flowList) {
      if (!e.ip) continue;
      if (!this.flowsByIp.has(e.ip)) this.flowsByIp.set(e.ip, []);
      this.flowsByIp.get(e.ip).push(e);
    }
    this.alertsByIp = new Map();
    for (const a of alertList) {
      for (const ip of [a.rip, a.lip]) {
        if (!ip) continue;
        if (!this.alertsByIp.has(ip)) this.alertsByIp.set(ip, []);
        this.alertsByIp.get(ip).push(a);
      }
    }
  }

  // The last hour, squeezed into about half a minute when the tab opens.
  replay(items) {
    if (!items.length) return;
    const t0 = items[0].t, span = Math.max(1, items[items.length - 1].t - t0);
    const dur = Math.min(30000, Math.max(6000, items.length * 700));
    const base = Date.now() + 1500;
    let prev = 0;
    items.forEach(x => {
      let at = base + ((x.t - t0) / span) * dur;
      if (at - prev < 170) at = prev + 170;
      prev = at;
      x.replay = true;
      x.cnt = null;
      this.schedule(at, x);
    });
    this.replayUntil = prev + 6000;
  }

  // Put a launch in the queue, in time order. Two things must never happen here: a time that
  // is not a number blocking everything behind it, and the queue growing without end.
  schedule(at, item) {
    if (!Number.isFinite(at)) at = Date.now();
    if (this.queue.length >= QUEUE_MAX) { this.settle(item); return; }        // far more than can be drawn: counted now, not drawn
    let lo = 0, hi = this.queue.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.queue[mid].at <= at) lo = mid + 1; else hi = mid; }
    this.queue.splice(lo, 0, { at, item });
  }

  // Queue an event for drawing. With the tab hidden nothing can be drawn, so it is counted
  // straight away instead.
  enqueue(at, item) {
    if (!this.scene?.running) {
      if (item.cnt) this.add(item.cnt.kind, item.cnt.w);
      return;
    }
    this.track(item);
    this.schedule(at, item);
  }

  // Runs four times a second: launch what is due, and keep the outbound stream flowing.
  pump(dt) {
    this.ticks += 1;
    if (this.ticks % 20 === 0 && this.shadowRoot && this.started) this.renderStatus();
    if (this.ticks % 20 === 0 && this.vpnRaw) this.syncVpn();          // a reading that stops coming must turn into "no answer" by itself
    const now = Date.now();
    // A live connection that has said nothing for 75 seconds is dead, whatever the browser
    // believes (a laptop that slept, a changed Wi-Fi, a server that lost power). The listener
    // sends a status every 30 seconds, so open a new connection instead of waiting for ever.
    if (this.ws && now - Math.max(this.lastWsAt, this.wsOpenedAt) > 75000) { this.disconnectLive(); this.connectLive(); }
    if (!this.scene || !this.scene.running) return;
    while (this.queue.length && !(this.queue[0].at > now)) {
      const { at, item } = this.queue.shift();
      if (!(now - at <= 20000)) { this.settle(item); continue; }  // too late to draw (the tab was hidden); it is already counted
      try { this.launch(item); } catch (err) { this.settle(item); this.safely('an event', () => { throw err; }); }
    }
    if (this.outRate && this.dests.length) {
      this.outAcc += this.outRate * dt;
      while (this.outAcc >= 1) {
        this.outAcc -= 1;
        this.scene.outbound(this.pickDest());
      }
    }
    if (this.replayUntil && now > this.replayUntil) { this.replayUntil = 0; this.renderStatus(); }
  }

  pickDest() {
    const total = this.dests.reduce((s, d) => s + d.w, 0);
    let r = Math.random() * total;
    for (const d of this.dests) { r -= d.w; if (r <= 0) return d.target; }
    return this.dests[0]?.target;
  }

  launch(item) {
    if (item.kind === 'flow') {
      const e = item.e;
      const ev = { kind: 'flow', e, ip: e.ip, t: e.t * 1000, replay: item.replay, item };
      const c = this.classify(e);
      if (c) {
        ev.c = c;
        if (!this.scene.meteor(ev, c)) { this.settle(item); this.tick(ev, 'stop'); }     // the sky is full: counted and logged, not drawn
      } else if (!(e.v === 'c' ? this.scene.vpnLink(ev) : this.scene.courier(ev, { risky: e.r === 'high' }))) this.tick(ev, 'accept');
      return;
    }
    const a = item.a;
    const c = classifyAlert(a, this.servicePorts);
    const ev = { kind: 'alert', a, ip: c.ip, t: Date.parse(a.t), c, replay: item.replay, item };
    const res = this.scene.meteor(ev, c);
    if (res === 'out') this.landed(ev, true);              // a device reaching out: count and log it now
    else if (!res) { this.settle(item); this.tick(ev, stopsAtShield(c.path) ? 'stop' : 'hit'); }
  }

  // A meteor finished: stopped at the shield, or reached Earth.
  landed(ev, reached) {
    const counted = this.settle(ev.item);
    const tester = ev.kind === 'alert' && ev.a.tester;
    if (counted) {
      const panel = this.$('kills');
      panel.classList.remove('flash'); void panel.offsetWidth; panel.classList.add('flash');
    }
    if (reached && !tester && ev.kind === 'alert') {
      const k = ev.c.sev.key;
      if (k === 'veryhigh' || k === 'high' || k === 'honeypot') {
        const v = this.$('vignette');
        v.classList.toggle('violet', k === 'honeypot');
        v.classList.add('on');
        setTimeout(() => v.classList.remove('on'), k === 'veryhigh' ? 700 : 400);
      }
      this.boom(ev.c.sev.size);
    } else {
      this.zap();
    }
    this.tick(ev, reached ? 'hit' : 'stop');
  }

  // ---------------------------------------------------------------- HUD
  line(ev, how) {
    if (ev.kind === 'flow') {
      const e = ev.e;
      const port = portText(e);
      const where = e.cc ? ` (${esc(e.cc)})` : '';
      if (e.v === 'k') return { color: SEV_HEX.knock, text: `⛒ knock on the home VPN port from ${esc(e.ip)}${where} · no key, no answer` };
      if (e.v === 'c') return { color: VPN_HEX.up, text: `▸ home VPN: ${esc(e.ip)}${where} connected${e.to ? ' to ' + esc(e.to) : ''}` };
      if (e.a !== 'b') return { color: '#35e0d2', text: `▸ let in ${esc(e.ip)}${where} → ${esc(e.to || 'gateway')} ${esc(port)}${e.r === 'high' ? ' · risky source' : ''}` };
      const c = this.classify(e);
      const color = SEV_HEX[c.sev.key];
      const k = Number(e.k) || 1;
      if (c.sev.key === 'stray') return { color, text: `⦿ dropped ${esc(e.ip)}${where} → ${esc(port)} · your VPN server, calling a tunnel that was restarted${k > 1 ? ` · ${fmt(k)} packets` : ''}` };
      if (k > 1 && !e.ip) return { color, text: `⦿ blocked ${fmt(k)} packets from ${fmt(e.ns || 0)} more addresses in one second` };
      if (k > 1) return { color, text: `⦿ blocked ${esc(e.ip)}${where} · burst of ${fmt(k)} packets at ${e.np > 1 ? fmt(e.np) + ' ports' : esc(port)} in one second` };
      return { color, text: `⦿ blocked ${esc(e.ip)}${where} → ${esc(port)}${e.pol ? ' · ' + esc(e.pol) : ''}${e.n >= 8 ? ` · repeat offender, ${fmt(e.n)}× today` : ''}` };
    }
    const a = ev.a, c = ev.c, color = SEV_HEX[c.sev.key];
    const sig = esc(String(a.sig || '').slice(0, 80));
    const lvl = a.lvl === 'unknown' ? 'details missing' : esc(a.lvl || '');
    const rip = `${esc(a.rip || '?')}${a.cc ? ' (' + esc(a.cc) + ')' : ''}`;
    if (a.tester) return { color, text: `✓ Your test · ${sig}` };
    if (a.k === 'honeypot') return { color, text: `◆ HONEYPOT · ${esc(a.dev || a.lip || 'a device')} touched the decoy` };
    if (a.k === 'login') return { color, text: `⚿ failed Home Assistant login${a.rip ? ' from ' + esc(a.rip) : ''}` };
    if (c.reply) return { color, text: `↩ ${esc(a.dev || a.lip || 'your server')} answered a request from ${rip} · ${lvl} · ${sig}` };
    if (c.path === 'out') return { color, text: `⇧ ${esc(a.dev || a.lip || 'a device')} reached out to ${rip} · ${lvl} · ${sig}` };
    if (how === 'hit') return { color, text: `‼ REACHED ${esc(a.dev || 'home')} · ${lvl.toUpperCase()} · ${rip} · ${sig}` };
    return { color, text: `⦿ blocked alert · ${lvl} · ${rip} · ${sig}` };
  }

  // ---------------------------------------------------------------- pointing at a meteor
  // '?' and 'many' stand for "no single address": there is nothing to look up.
  canOpen(ip) { return !!ip && ip !== '?' && ip !== 'many'; }

  // Is a HUD panel drawn over this point of the scene? What is behind a panel is not caught.
  covered(x, y) {
    for (const el of this.shadowRoot.querySelectorAll('#hud .panel')) {
      const r = el.getBoundingClientRect();
      if (r.width && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return true;
    }
    return false;
  }

  // What a meteor or courier is, in a few words, for the tag beside it while the pointer holds it.
  describe(ev) {
    if (ev.kind === 'static') return this.describeStatic(ev.what);
    if (ev.kind === 'flow') {
      const e = ev.e, c = ev.c, k = Number(e.k) || 1;
      const who = `${e.ip || ''}${e.cc ? ` (${e.cc})` : ''}`;
      const port = portText(e);
      if (e.v === 'k') return { color: SEV_HEX.knock, head: 'Knock on the home VPN port', lines: [who, `${port} · no key, so no answer`] };
      if (e.v === 'c') return { color: VPN_HEX.up, head: 'Home VPN connection', lines: [`${who} → ${e.to || 'home VPN'}`, port] };
      if (!c) return { color: '#35e0d2', head: 'Let in through a port forward', lines: [`${who} → ${e.to || 'gateway'} ${port}`.trim(), e.r === 'high' ? 'risky source' : ''] };
      const color = SEV_HEX[c.sev.key];
      if (c.sev.key === 'stray') return { color, head: 'Your VPN server', lines: [`${who} → ${port}`, 'For a tunnel that was restarted. Dropped by the firewall.'] };
      if (k > 1 && !e.ip) return { color, head: 'Burst, blocked', lines: [`${fmt(k)} packets from ${fmt(e.ns || 0)} more addresses in one second`] };
      if (k > 1) return { color, head: c.sev.label, lines: [who, `${fmt(k)} packets at ${e.np > 1 ? fmt(e.np) + ' ports' : port} in one second`] };
      return { color, head: c.sev.label, lines: [`${who} → ${port}`, e.n >= 8 ? `${fmt(e.n)} times today` : (e.pol || '')] };
    }
    const a = ev.a, c = ev.c, color = SEV_HEX[c.sev.key];
    const stopped = c.path === 'stop' && !a.tester && a.k !== 'login';
    const head = c.sev.label + (stopped ? ' · blocked' : '');
    if (a.k === 'honeypot') return { color, head, lines: [`${a.dev || a.lip || 'A device'} touched the decoy`] };
    if (a.k === 'login') return { color, head, lines: [a.rip ? `from ${a.rip}` : ''] };
    const rip = a.rip ? `${a.rip}${a.cc ? ` (${a.cc})` : ''}` : '';
    const home = a.dev || a.lip || 'home';
    return { color, head, lines: [rip ? (c.reply ? `${home} answering ${rip}` : `${rip} → ${home}`) : '', String(a.sig || '').slice(0, 80)] };
  }

  // The tag beside the meteor the pointer is holding. h: { ev, ip, x, y, r } in scene pixels, or null.
  showTip(h) {
    const tip = this.$('tip');
    if (!h) { tip.classList.remove('on'); this.tipEv = null; return; }
    if (this.tipEv !== h.ev) {
      this.tipEv = h.ev;
      const d = this.describe(h.ev);
      const head = this.$('tip-head');
      head.textContent = d.head;
      head.style.color = d.color;
      this.$('tip-body').replaceChildren(...d.lines.filter(Boolean).map(text => Object.assign(document.createElement('div'), { textContent: text })));
      this.$('tip-more').hidden = !(h.ev?.kind === 'static' || this.canOpen(h.ip));
      tip.classList.add('on');
      const wrap = this.$('wrap');
      this.tipBox = { w: tip.offsetWidth, h: tip.offsetHeight, W: wrap.clientWidth, H: wrap.clientHeight };
    }
    const b = this.tipBox;
    let x = h.x + h.r + 10;
    if (x + b.w > b.W - 8) x = h.x - h.r - 10 - b.w;            // no room on the right: sit on the left
    const y = Math.min(Math.max(8, h.y - b.h / 2), b.H - b.h - 8);
    const at = `translate(${Math.round(Math.max(8, x))}px, ${Math.round(y)}px)`;
    if (at !== this.tipAt) { this.tipAt = at; tip.style.transform = at; }
  }

  tick(ev, how) {
    const { color, text } = this.line(ev, how);
    this.note(ev.t, color, text, ev.replay);
  }

  note(t, color, text, replay = false) {
    this.ticker.push({ t, color, text, replay });
    if (this.ticker.length > 7) this.ticker.shift();
    this.$('ticker').innerHTML = this.ticker.map(r =>
      `<div class="row"><span class="t">${clockTime(r.t)}</span>${r.replay ? '<span class="replay">REPLAY</span>' : ''}<span class="msg" style="color:${r.color}">${r.text}</span></div>`).join('');
  }

  renderStatus() {
    const edge = this.state(this.cfg.edge);
    const A = edge?.attributes || {};
    const C = this.state(this.cfg.counter)?.attributes || {};
    const dot = this.$('status-dot'), st = this.$('status');
    const warn = this.feedWarnings()[0];
    // Written only when it changes: this runs on every Home Assistant update.
    const set = (cls, line) => {
      if (warn) { line += ` · ${warn}`; if (cls === 'live' || cls === '') cls = 'warn'; }
      const key = `${cls}|${line}`;
      if (key === this.statusKey) return;
      this.statusKey = key;
      dot.classList.remove('live', 'warn', 'stale'); if (cls) dot.classList.add(cls); st.textContent = line;
    };
    if (!edge || edge.state === 'unavailable' || edge.state === 'unknown') return set('warn', 'waiting for the traffic feed');
    const ageMin = (Date.now() - Date.parse(edge.state)) / 60000;
    if (Number.isFinite(ageMin) && ageMin > this.cfg.stale_minutes) return set('stale', `feed stale · ${Math.round(ageMin)} min old`);
    if (this.replayUntil) return set('', 'replaying the last hour');
    const live = this.liveState();
    const regionHour = objs(A.events).filter(e => e.a === 'b').length;
    if (live === 'live') return set('live', `live · real time · ${fmt((this.liveStatus.blocked1h || 0) + regionHour)} blocked in the last hour`);
    const listenerDown = C.down === true || (C.down === undefined && A.live?.down);
    const gatewaySilent = live === 'silent' || C.ok === false || (C.ok === undefined && A.live && A.live.ok === false);
    if (listenerDown) return set('stale', 'firewall log feed is down · region blocks and let-in traffic only');
    if (gatewaySilent) return set('stale', 'gateway log has stopped · region blocks and let-in traffic only');
    const hour = A.stats?.blocked_1h;
    const tail = Number.isFinite(hour) ? ` · ${fmt(hour)} blocked in the last hour` : '';
    if (this.liveUrl()) return set('warn', `a minute behind · reconnecting${tail}`);
    set('live', `a minute behind, away from home${tail}`);
  }

  // What is wrong with the data behind the picture, most important first, in a few words each.
  // The first one is added to the status line (which a phone shows too); all of them go on the
  // small line under the totals. An empty list means nothing is known to be missing.
  // Puts text on the clipboard and answers whether it really got there. The browser's modern
  // clipboard only exists on https and localhost. Home Assistant at home is plain http, so
  // there (and when the modern way refuses) the older way is used: an unseen text box is
  // selected and the browser's own copy command runs. That only works right after a click.
  copyText(text) {
    if (navigator.clipboard?.writeText) {
      try { return navigator.clipboard.writeText(text).then(() => true, () => this.copyOldWay(text)); } catch { /* fall through */ }
    }
    return Promise.resolve(this.copyOldWay(text));
  }

  copyOldWay(text) {
    let box = null;
    try {
      box = document.createElement('textarea');
      box.value = text;
      box.setAttribute('readonly', '');            // no on-screen keyboard on a phone
      box.setAttribute('aria-hidden', 'true');
      box.tabIndex = -1;
      box.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;margin:0;padding:0;border:0;opacity:0;pointer-events:none;font-size:16px;';
      document.body.appendChild(box);
      box.focus({ preventScroll: true });
      box.select();
      box.setSelectionRange(0, text.length);
      return document.execCommand('copy') === true;
    } catch { return false; } finally { box?.remove(); }
  }

  feedWarnings() {
    const A = this.state(this.cfg.edge)?.attributes;
    if (!A || typeof A !== 'object') return [];
    const s = (A.stats && typeof A.stats === 'object') ? A.stats : {};
    const out = [];
    const upd = Number(A.flow_updated);
    const age = Number.isFinite(upd) && upd > 0 ? Date.now() / 1000 - upd : null;
    const span = sec => (sec < 5400 ? `${Math.round(sec / 60)} min` : `${(sec / 3600).toFixed(1)} h`);
    // The traffic log (region blocks, everything let in) comes from a script that runs every
    // 5 minutes. When it stops, its last file stays: say how old that half of the picture is.
    if (age !== null && age > 900) out.push(`traffic log ${span(age)} old`);
    else if (age === null && s.flow_stale === true) out.push('no traffic log');
    if (s.flow_capped === true) out.push('traffic log incomplete');
    const drops = Number(A.live?.drops);
    if (drops > 0) out.push(`${fmt(drops)} log lines lost by the server`);
    if (this.bad > 0) out.push(`${fmt(this.bad)} unreadable ${this.bad === 1 ? 'entry' : 'entries'} left out`);
    if (Date.now() - this.troubleAt < 120000) out.push('some data could not be read');
    return out;
  }

  // The 24-hour figure keeps moving between sensor refreshes: add what the running total has gained since.
  renderBlocked() {
    const A = this.state(this.cfg.edge)?.attributes;
    if (!A?.stats || typeof A.stats !== 'object' || !this.shadowRoot) return;
    const gained = (this.cb !== null && A.cum && Number.isFinite(A.cum.b)) ? Math.max(0, this.cb - A.cum.b) : 0;
    this.$('s-blocked').textContent = fmt(numb(A.stats.blocked, 0, 1e15) + gained);
  }

  renderEdge(edge) {
    const a = (edge?.attributes && typeof edge.attributes === 'object') ? edge.attributes : {};
    const s = (a.stats && typeof a.stats === 'object') ? a.stats : {};
    this.$('s-blocked').textContent = edge ? fmt(s.blocked) : '—';
    this.renderBlocked();
    // A "+" when the listener could not keep every address (a flood past its limits). The
    // number of blocked connections is exact either way.
    const unlisted = numb(s.unlisted, 0, 1e15);
    this.$('s-ips').textContent = edge ? fmt(s.ips) + (unlisted > 0 ? '+' : '') : '—';
    this.$('s-ips').title = unlisted > 0 ? `${fmt(unlisted)} blocked connections came from more addresses than the record keeps. They are counted under Blocked.` : '';
    this.$('s-in').textContent = edge ? fmt(s.allowed) : '—';
    // The firewall record began when the listener was set up; say so until it covers a full day.
    const since = Number(a.since) || 0;
    const young = since && Date.now() / 1000 - since < 23.5 * 3600;
    const day = new Date(since * 1000).toDateString() === new Date().toDateString() ? 'today' : 'yesterday';
    const blind = Number(a.blind) || 0;
    const missed = blind >= 45 ? ` · ${blind < 5400 ? Math.round(blind / 60) + ' min' : (blind / 3600).toFixed(1) + ' h'} not recorded` : '';
    const range = this.$('range');
    const warns = this.feedWarnings();
    range.textContent = (young
      ? `Since ${new Date(since * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} ${day}, when the record began`
      : 'Last 24 hours') + missed + warns.map(w => ` · ${w}`).join('');
    range.classList.toggle('warn', warns.length > 0);
    range.title = [missed ? 'Time when the firewall log could not be recorded: the listener was restarting, or the gateway sent nothing.' : '',
      warns.length ? 'Something behind this picture is missing or old, so it is said here instead of being left out quietly.' : ''].filter(Boolean).join(' ');
    const how = new Map([['region', 'stopped by the region block'], ['fw', 'stopped by the firewall'], ['both', 'stopped by the firewall and the region block']]);
    this.bars('wanted-rows', objs(a.wanted, 50).map(r => {
      const key = text(r.ip, 64), mine = this.isVpnServer(key);
      return { key, cc: text(r.cc, 8), n: numb(r.n, 0, 1e12), vpn: mine, title: mine ? 'Your VPN server. These packets were for a tunnel that has been restarted since, so the firewall dropped them. Not an attack.' : (how.get(r.by) || '') };
    }).filter(r => r.key), 'ip', 'No blocked addresses yet.');
    this.bars('port-rows', objs(a.ports, 50).map(r => ({ key: String(Math.round(numb(r.port, 0, 65535))), n: numb(r.n, 0, 1e12) })).filter(r => r.key !== '0'), 'port', 'No blocked ports yet.');
    const acc = objs(a.admitted, 50).map(r => ({ key: text(r.ip, 64), cc: text(r.cc, 8), n: numb(r.n, 0, 1e12), flagged: Number(r.denied) > 0, title: r.to ? `to ${text(r.to, 60)}` : '' })).filter(r => r.key);
    this.bars('accepted-rows', acc, 'ip', 'Nothing let in today.');
    this.$('accepted-note').hidden = !acc.some(r => r.flagged);
  }

  renderAlertsCount(alertList) {
    const from = Date.now() - 86400000;
    const n = alertList.filter(a => !a.tester && (a.k === 'threat' || a.k === 'blocked' || a.k === 'honeypot') && Date.parse(a.t) >= from).length;
    this.$('s-alerts').textContent = this.state(this.cfg.events) ? fmt(n) : '—';
  }

  bars(id, rows, kind, empty) {
    const el = this.$(id);
    if (!rows.length) { el.innerHTML = `<div class="empty">${esc(empty)}</div>`; return; }
    const max = rows[0].n || 1;
    el.innerHTML = rows.map(r => {
      const label = kind === 'port' ? `:${esc(r.key)}${service(r.key) ? ` <span class="cc">${esc(service(r.key))}</span>` : ''}`
        : `${r.flagged ? '⚠ ' : ''}${esc(r.key)}${r.vpn ? '<span class="cc tagvpn">your VPN</span>' : r.cc ? `<span class="cc">${esc(r.cc)}</span>` : ''}`;
      return `<div class="bar-row${r.vpn ? ' vpn' : ''}"><span class="key${r.flagged ? ' flagged' : ''}" data-${kind}="${esc(r.key)}"${r.title ? ` title="${esc(r.title)}"` : ''}>${label}</span>
        <span class="bar"><i style="width:${Math.max(3, (r.n / max) * 100)}%"></i></span><span class="n">${fmt(r.n)}</span></div>`;
    }).join('');
  }

  renderLegend() {
    if (!this.shadowRoot) return;
    const row = (k, text) => {
      const s = SEV[k];
      const px = Math.round(6 + s.size * 4);
      return `<div class="row"><span class="dot" style="width:${px}px;height:${px}px;background:${SEV_HEX[k]};box-shadow:0 0 ${px}px ${SEV_HEX[k]}"></span><span>${esc(text)}</span></div>`;
    };
    const detect = /detect/i.test(this.ipsMode);
    this.$('legend-rows').innerHTML = [
      row('scan', 'Scan, blocked at the shield'),
      row('repeat', 'Repeat offender (8+ today), blocked'),
      row('burst', 'Burst from one address, labelled ×packets'),
      row('login', 'Failed Home Assistant login'),
      row('low', 'Threat alert, low'),
      row('medium', 'Threat alert, medium'),
      row('high', 'Threat alert, high'),
      row('veryhigh', 'Threat alert, very high'),
      row('unknown', 'Alert that arrived without details'),
      row('honeypot', 'Honeypot hit: already inside'),
      row('tester', 'Your own test device'),
      `<div class="row"><span class="dot" style="width:14px;height:14px;background:none;border:2px solid #3aa0e8;box-shadow:0 0 8px #3aa0e8"></span><span>Portal: the firewall's open doors (port forwards)</span></div>`,
      `<div class="row"><span class="dot" style="width:10px;height:10px;background:#35e0d2;box-shadow:0 0 8px #35e0d2"></span><span>Ship: a connection let in through the portal</span></div>`,
      ...(this.vpn ? [`<div class="row"><span class="dot" style="width:22px;height:5px;border-radius:3px;background:#4dff8a;box-shadow:0 0 8px #4dff8a"></span><span>Tunnel: ${esc(this.vpn.name)}'s VPN, lit by its real traffic in and out</span></div>`] : []),
      ...(this.homeVpn ? [row('knock', 'Knock on the home VPN port: no key, no answer')] : []),
      ...(this.vpn ? [row('stray', 'Stray packet from your VPN server, dropped')] : []),
      `<div class="row"><span class="dot" style="width:7px;height:7px;background:#53b8ff;box-shadow:0 0 8px #53b8ff"></span><span>Blue wisps: uploads leaving home, at the real rate</span></div>`,
      `<div class="note">Blocked traffic breaks on the shield. Threat alerts ${detect ? 'get through, because intrusion detection is set to detect only, and' : 'that were not blocked'} strike Earth. Satellites are your busiest devices. The counts include what is not drawn.</div>`,
    ].join('');
  }

  // ---------------------------------------------------------------- the VPN
  // Bring everything about the VPN up to date: qBittorrent's reading (the tunnel) and the
  // gateway's own VPN door. Also run every few seconds, because a reading that stops coming
  // has to turn into "no answer" by itself.
  syncVpn() {
    const v = this.vpn = cleanVpn(this.vpnRaw, Date.now() / 1000);
    const h = this.homeVpn;
    // With no reading at all but a VPN door on the gateway, only the shut hatch is drawn.
    this.scene?.setVpn(v ? { state: v.state, dl: v.dl, ul: v.ul } : h ? { state: 'door' } : null);
    const key = v ? v.state : null;
    if (this.vpnKey !== undefined && key !== this.vpnKey && v) this.vpnChanged(key, v);     // never announced on first sight
    this.vpnKey = key;
    if (!this.shadowRoot) return;
    this.renderVpn();
    if ((v?.exit || '') !== this.vpnExit) {          // the lists mark the VPN server's address
      this.vpnExit = v?.exit || '';
      if (this.started) this.renderEdge(this.state(this.cfg.edge));
    }
    const lk = `${v ? v.name : ''}|${!!h}`;
    if (lk !== this.legendKey) { this.legendKey = lk; this.renderLegend(); }
  }

  // Is this the address of the server qBittorrent's tunnel goes to? Its packets can also turn
  // up outside the tunnel: after a restart the server goes on calling the old one for a while,
  // and the firewall drops those. Blocked traffic, counted as such, but not an attacker.
  isVpnServer(ip) { return !!ip && !!this.vpn?.exit && ip === this.vpn.exit; }

  // classifyFlow, plus what only the card knows: which address is the VPN server's.
  classify(e) {
    const c = classifyFlow(e);
    return c && c.path === 'stop' && this.isVpnServer(e.ip) ? { ...c, sev: SEV.stray, path: 'vpn' } : c;
  }

  vpnChanged(to, v) {
    const now = Date.now(), name = esc(v.name);
    if (to === 'leak') {
      this.note(now, VPN_HEX.leak, `‼ VPN LEAK · ${name} is being seen under your home address`);
      this.blip(880, 440, 0.45, 'square', 0.08); this.blip(660, 330, 0.7, 'square', 0.06);
    } else if (to === 'up') {
      this.note(now, VPN_HEX.up, `⛨ VPN tunnel up · ${name}${v.cc ? ' · exit ' + esc(v.cc) : ''}`);
      this.blip(330, 660, 0.35, 'sine', 0.08);
    } else if (to === 'down') {
      this.note(now, VPN_HEX.down, `⚠ VPN tunnel down · ${name} has no connection`);
      this.blip(520, 180, 0.5, 'sine', 0.09);
    } else this.note(now, VPN_HEX.off, `⚠ VPN · ${v.why ? esc(v.why) : name + ' does not answer'}`);
  }

  // The one line about the VPN under the totals. Written only when it changes.
  renderVpn() {
    const el = this.$('vpn-line'), v = this.vpn, h = this.homeVpn;
    el.hidden = !v && !h;
    if (el.hidden) { this.vpnLineKey = ''; return; }
    let cls = 'door', html;
    if (!v) html = `VPN · home door shut${h.knocks ? ` · ${fmt(h.knocks)} ${h.knocks === 1 ? 'knock' : 'knocks'} today` : ''}`;
    else if (v.state === 'up') { cls = 'up'; html = `VPN · <b>↓ ${esc(rate(v.dl))}</b> · <b>↑ ${esc(rate(v.ul))}</b>${v.cc ? ' · ' + esc(v.cc) : ''}`; }
    else if (v.state === 'leak') { cls = 'leak'; html = 'VPN · <b>LEAK</b> · seen under your home address'; }
    else if (v.state === 'down') { cls = 'down'; html = `VPN · <b>DOWN</b> · ${esc(v.name)} has no connection`; }
    else { cls = 'off'; html = `VPN · ${esc(v.why || v.name + ' does not answer')}`; }
    const key = `${cls}|${html}`;
    if (key === this.vpnLineKey) return;
    this.vpnLineKey = key;
    el.className = `vpnline ${cls}`;
    el.innerHTML = html;
    el.title = v ? `${v.name}'s VPN tunnel: coming in and going out, right now. Click for details.` : 'The VPN door on your gateway. Click for details.';
  }

  // The words beside the portal or the VPN hatch while the pointer is on it.
  describeStatic(what) {
    if (what === 'gate') {
      const A = this.state(this.cfg.edge)?.attributes;
      const doors = this.doors.slice(0, 3).map(d => `${d.name} :${d.port} → ${d.to}`);
      return { color: '#35e0d2', head: 'Firewall portal', lines: ["Your firewall's open doors (port forwards)", ...(doors.length ? doors : ['No port forward is set up']),
        A?.stats ? `${fmt(numb(A.stats.allowed, 0, 1e15))} connections let in, last 24 h` : ''] };
    }
    const v = this.vpn, h = this.homeVpn, lines = [];
    if (v && v.state === 'off') lines.push(v.why || `${v.name} does not answer`);
    else if (v) {
      const word = { up: 'up', leak: 'LEAK: seen under your home address', down: 'down, no connection' }[v.state];
      lines.push(`${v.name} · ${word}${v.cc && v.state === 'up' ? ' · exit ' + v.cc : ''}`);
      if (v.state !== 'down') lines.push(`in ${rate(v.dl)} · out ${rate(v.ul)}`);
    }
    if (h) lines.push(`Home VPN door: ${fmt(h.knocks)} ${h.knocks === 1 ? 'knock' : 'knocks'} today, ${h.active ?? '?'} connected`);
    return { color: v ? VPN_HEX[v.state] : VPN_HEX.up, head: 'VPN tunnel', lines };
  }

  // Details of the portal ('gate') or of the VPN ('vpn'), in the panel that also shows an address.
  openStatic(what) {
    const A = this.state(this.cfg.edge)?.attributes || {};
    const body = this.$('recon-body');
    const line = (label, value) => `<div class="r-hit"><span class="lab">${esc(label)}</span>${value}</div>`;
    this.reconFor = null;
    if (what === 'gate') {
      const doors = this.doors.map(d => `<div class="r-hit">${esc(d.name)} · ${esc(d.proto)} :${esc(d.port)} → ${esc(d.to)}${d.hits ? ` · ${fmt(d.hits)}× in 24 h` : ''}</div>`).join('');
      body.innerHTML = `<h2>Firewall portal</h2>
        <div class="r-dim">The open doors in your firewall: port forwards. Each ship is one connection the gateway let in through one of them.</div>
        <div class="r-badges"><span class="r-badge">let in ${fmt(numb(A.stats?.allowed, 0, 1e15))}× in 24 h</span></div>
        <div class="r-section"><div class="sub">Open doors</div>${doors || '<div class="r-dim">No port forward is set up.</div>'}</div>
        <div class="r-section"><div class="sub">Who came through, 24 h</div><div class="calm" id="static-rows"></div></div>`;
      const acc = objs(A.admitted, 50).map(r => ({ key: text(r.ip, 64), cc: text(r.cc, 8), n: numb(r.n, 0, 1e12), flagged: Number(r.denied) > 0, title: r.to ? `to ${text(r.to, 60)}` : '' })).filter(r => r.key);
      this.bars('static-rows', acc, 'ip', 'Nothing let in today.');
    } else {
      const v = this.vpn, h = this.homeVpn;
      const badge = !v ? '' : v.state === 'up' ? '<span class="r-badge ok">tunnel up</span>' : v.state === 'leak' ? '<span class="r-badge bad">LEAK</span>'
        : `<span class="r-badge warn">${v.state === 'down' ? 'tunnel down' : 'no answer'}</span>`;
      let tunnel = '', door = '';
      if (v) {
        const seen = v.exit ? `${esc(v.exit)}${v.cc ? ` (${esc(v.cc)})` : ''}` : 'not known yet';
        const check = v.leak === true ? '<b class="bad">this is your home address: the tunnel is not being used</b>'
          : v.leak === false ? 'not your home address' : `could not be checked${v.why ? ': ' + esc(v.why) : ''}`;
        const way = { firewalled: 'shut: nobody outside can open a connection in through the VPN', connected: 'open: others can connect in through the VPN', disconnected: 'no connection at all' }[v.status] || 'unknown';
        tunnel = `<div class="r-section"><div class="sub">${esc(v.name)}</div>
          ${line('now', `in ${esc(rate(v.dl))} · out ${esc(rate(v.ul))}`)}
          ${line('since it started', `in ${esc(bytes(v.dlTotal))} · out ${esc(bytes(v.ulTotal))}`)}
          ${line('the world sees', seen)}
          ${line('that address is', check)}
          ${line('way in', way)}
          <div class="r-dim">${v.state === 'off' && v.why ? esc(v.why) + '. ' : ''}Asked of ${esc(v.name)} itself every 30 seconds${v.checked ? ', last at ' + clockTime(v.checked * 1000) : ''}. Everything it sends and receives goes through the tunnel.</div></div>`;
      }
      if (h) {
        const servers = h.servers.map(s => `<div class="r-hit">${esc(s.name)} · ${esc(s.type)} :${esc(s.port)}${s.users != null ? ` · ${fmt(s.users)} ${s.users === 1 ? 'user' : 'users'} set up` : ''}</div>`).join('');
        door = `<div class="r-section"><div class="sub">Home VPN door, on the gateway</div>${servers}
          ${line('connected now', h.active == null ? 'unknown' : fmt(h.active))}
          ${line('last 24 h', `${fmt(h.knocks)} ${h.knocks === 1 ? 'knock' : 'knocks'} without a key · ${fmt(h.links)} answered`)}
          <div class="calm" id="static-rows"></div>
          <div class="r-dim">For reaching home from outside. The firewall lets packets through to this port on purpose; without one of your keys the VPN does not answer them.</div></div>`;
      }
      body.innerHTML = `<h2>VPN tunnel</h2><div class="r-badges">${badge}${v?.cc ? `<span class="r-badge">exit ${esc(v.cc)}</span>` : ''}</div>${tunnel}${door}`;
      if (h) this.bars('static-rows', h.top.map(r => ({ key: r.ip, cc: r.cc, n: r.n })), 'ip', 'No knocks today.');
    }
    this.$('recon').classList.add('open');
  }

  openPort(port) {
    const edge = this.state(this.cfg.edge)?.attributes || {};
    const live = [...this.liveByIp.values()].flat();
    const nowS = Date.now() / 1000;
    const listed = [...objs(edge.recent), ...objs(edge.events)].map(e => cleanFlow(e, nowS)).filter(Boolean);
    const hits = [...live, ...listed].filter(e => e.a === 'b' && e.ip && String(e.p) === String(port));
    const ips = new Map(), seen = new Set();
    for (const e of hits) {
      const key = `${e.t}|${e.ip}`;
      if (seen.has(key)) continue;
      seen.add(key);
      ips.set(e.ip, (ips.get(e.ip) || 0) + (Number(e.k) || 1));
    }
    const rows = [...ips.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([ip, n]) => ({ key: ip, n }));
    const n24 = numb(objs(edge.ports).find(p => String(p.port) === String(port))?.n, 0, 1e12);
    const body = this.$('recon-body');
    body.innerHTML = `<h2>:${esc(port)}${service(port) ? ' · ' + esc(service(port)) : ''}</h2>
      <div class="r-badges">${n24 ? `<span class="r-badge bad">blocked ${fmt(n24)}× in 24 h</span>` : ''}</div>
      <div class="r-section"><div class="sub">Sources seen here in the last hour</div><div id="port-src"></div>
      <div class="r-dim">From what this tab has seen and the hour's sample, so not every source.</div></div>`;
    this.bars('port-src', rows, 'ip', 'None among the events this tab has seen.');
    this.$('recon').classList.add('open');
  }

  openRecon(ip, ev) {
    const edge = this.state(this.cfg.edge)?.attributes || {};
    const wanted = objs(edge.wanted).find(r => r.ip === ip);
    const admitted = objs(edge.admitted).find(r => r.ip === ip);
    const seenF = new Set();
    const flows = [...(this.liveByIp.get(ip) || []), ...(this.flowsByIp.get(ip) || [])]
      .filter(e => { const k = `${e.t}|${e.p}|${e.a}`; if (seenF.has(k)) return false; seenF.add(k); return true; })
      .sort((x, y) => y.t - x.t);
    const alerts = this.alertsByIp.get(ip) || [];
    const cc = wanted?.cc || admitted?.cc || flows.find(e => e.cc)?.cc || alerts[0]?.cc || '';
    const priv = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.|fe80:|f[cd][0-9a-f]{2}:|::1$)/i.test(ip);
    // Copied and offered for lookup only when it really is an address. A device name, or text
    // that only looks like an address in a narrow column, is neither copied nor sent anywhere.
    const address = isIp(ip);
    this.reconFor = ip;
    if (address) {
      this.copyText(ip).then(ok => {
        const note = this.$('recon-copied');
        if (ok && note && this.reconFor === ip) note.textContent = 'address copied to the clipboard';
      });
    }
    const badges = [];
    if (cc) badges.push(`<span class="r-badge">${esc(cc)}</span>`);
    if (priv) badges.push('<span class="r-badge warn">inside your network</span>');
    if (wanted) badges.push(`<span class="r-badge bad">blocked ${fmt(wanted.n)}× in 24 h</span>`);
    if (admitted) badges.push(`<span class="r-badge">let in ${fmt(admitted.n)}× today${admitted.to ? ' → ' + esc(admitted.to) : ''}</span>`);
    const c = ev?.c || (ev?.kind === 'flow' ? this.classify(ev.e) : null);
    const mine = this.isVpnServer(ip);
    if (mine) badges.unshift('<span class="r-badge ok">your VPN server</span>');
    const sevBadge = c ? `<span class="r-badge" style="color:${SEV_HEX[c.sev.key]};border-color:${SEV_HEX[c.sev.key]}">${esc(c.sev.label)}</span>` : '';
    const alertRows = alerts.slice(0, 8).map(a => `<div class="r-hit"><span class="when">${clockTime(Date.parse(a.t))}</span>${esc(a.lvl === 'unknown' ? 'details missing' : (a.lvl || a.k))} · ${esc(String(a.sig || '').slice(0, 90))}${a.dev ? ' · ' + esc(a.dev) : ''}</div>`).join('');
    const flowRows = flows.slice(0, 10).map(e => {
      const k = Number(e.k) || 1;
      const what = e.a !== 'b' ? 'let in' : k > 1 ? `blocked, burst of ${fmt(k)} packets` : 'blocked';
      const port = k > 1 && e.np > 1 ? `${fmt(e.np)} ports` : `${esc(e.pr || '')}:${esc(e.p)}${service(e.p) ? ' ' + esc(service(e.p)) : ''}`;
      return `<div class="r-hit"><span class="when">${clockTime(e.t * 1000)}</span>${what} → ${port}${e.to ? ' · ' + esc(e.to) : ''}${e.pol ? ' · ' + esc(e.pol) : ''}</div>`;
    }).join('');
    const q = encodeURIComponent(ip);
    this.$('recon-body').innerHTML = `
      <h2>${esc(ip)}</h2>
      <div class="r-dim" id="recon-copied"></div>
      <div class="r-badges">${sevBadge}${badges.join('')}</div>
      ${mine ? '<div class="r-dim">This is the server your VPN tunnel goes to. What the firewall blocked from it were packets for a tunnel that has been restarted since: stray, not an attack.</div>' : ''}
      <div class="r-section"><div class="sub">Security alerts</div>${alertRows || '<div class="r-dim">None on record.</div>'}</div>
      <div class="r-section"><div class="sub">Traffic in the last hour</div>${flowRows || '<div class="r-dim">None among the events this tab has seen.</div>'}</div>
      ${(priv || !address) ? '' : `<div class="r-section"><div class="sub">Look it up</div><div class="r-links">
        <a href="https://www.abuseipdb.com/check/${q}" target="_blank" rel="noopener noreferrer">AbuseIPDB</a>
        <a href="https://viz.greynoise.io/ip/${q}" target="_blank" rel="noopener noreferrer">GreyNoise</a>
        <a href="https://www.shodan.io/host/${q}" target="_blank" rel="noopener noreferrer">Shodan</a>
        <a href="https://www.google.com/search?q=${encodeURIComponent('"' + ip + '"')}" target="_blank" rel="noopener noreferrer">Google</a>
      </div><div class="r-dim">These open in a new tab. Nothing is looked up until you click.</div></div>`}`;
    this.$('recon').classList.add('open');
  }

  // ---------------------------------------------------------------- sound
  toggleSound() {
    this.soundOn = !this.soundOn;
    this.$('sound-state').textContent = this.soundOn ? 'on' : 'off';
    this.$('sound').classList.toggle('on', this.soundOn);
    if (this.soundOn) {
      if (!this.audio) { this.audio = new Audio(`${BASE}audio/ambient.mp3`); this.audio.loop = true; this.audio.volume = 0.45; }
      this.actx ??= new AudioContext();
      this.actx.resume?.();
      this.audio.play().catch(() => {});
    } else this.audio?.pause();
  }
  blip(f0, f1, dur, type = 'sawtooth', vol = 0.1) {
    if (!this.soundOn || !this.actx) return;
    const t = this.actx.currentTime;
    const osc = this.actx.createOscillator(), gain = this.actx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(f1, t + dur);
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(gain).connect(this.actx.destination);
    osc.start(t); osc.stop(t + dur);
  }
  zap() { this.blip(420 + Math.random() * 200, 40, 0.22, 'sawtooth', 0.07); }
  boom(size) { this.blip(160 - size * 15, 28, 0.5 + size * 0.2, 'sine', 0.12 + size * 0.04); this.blip(900, 60, 0.25, 'square', 0.03); }
}

if (!customElements.get('netsec-defender-card')) {
  customElements.define('netsec-defender-card', NetsecDefenderCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: 'netsec-defender-card',
    name: 'Edge Defender',
    description: 'Earth inside the firewall shield: every meteor is a real blocked connection or security alert, sized and coloured by severity.',
  });
  console.info(`%c NETSEC-DEFENDER-CARD %c ${VERSION} `, 'color:#35e0d2;background:#030711', 'color:#030711;background:#35e0d2');
}
