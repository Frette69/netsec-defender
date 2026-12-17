// Small shared helpers: stable bearings per address, formatting, escaping.
import * as THREE from 'three';

// Stable bearing per source IP so repeat offenders always come from the same
// direction: FNV-1a hash of the address (from Edge-Defender's net.js, MIT).
export function ipBearing(ip = '0.0.0.0') {
  let h = 0x811c9dc5;
  for (let i = 0; i < ip.length; i++) {
    h ^= ip.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  const u = (h >>> 0) / 0xffffffff;
  const v = ((Math.imul(h, 0x9e3779b1) >>> 0) / 0xffffffff);
  return { azimuth: u * Math.PI * 2, elevation: (v - 0.5) * 0.9 };
}

export function bearingToVec(azimuth, elevation, radius) {
  return new THREE.Vector3(
    Math.cos(elevation) * Math.cos(azimuth) * radius,
    Math.sin(elevation) * radius,
    Math.cos(elevation) * Math.sin(azimuth) * radius,
  );
}

export function ipColor(ip) {
  let h = 0;
  for (const c of String(ip)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return new THREE.Color().setHSL((h % 360) / 360, 0.75, 0.62);
}

export const fmt = n => {
  n = Number(n) || 0;
  return n >= 1e9 ? (n / 1e9).toFixed(1) + 'G' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(Math.round(n));
};

// ---- data from outside ------------------------------------------------------------------
// What the sensors and the live connection hand over began as firewall log lines, alert
// texts and device names: nothing the house controls. These helpers keep only what the card
// expects, in the type and length it expects. An entry that cannot be made sense of is left
// out (and counted by the caller), so one odd entry can neither stop the card nor grow it.
export const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : (typeof v === 'number' && Number.isFinite(v)) ? String(v) : '');
export const numb = (v, lo, hi, fallback = 0) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback; };
export const objs = (v, max = 200) => (Array.isArray(v) ? v.filter(x => x && typeof x === 'object' && !Array.isArray(x)).slice(0, max) : []);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// One firewall or traffic-log entry. nowS: the current time in seconds. With liveT set, an
// entry whose time is missing or absurd is given that time (it just happened); without it
// such an entry is refused, because nothing says when it was.
export function cleanFlow(e, nowS, liveT) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  const a = e.a === 'b' ? 'b' : e.a === 'a' ? 'a' : null;
  if (!a) return null;
  let t = Number(e.t);
  if (!Number.isFinite(t) || t < nowS - 2 * 86400 || t > nowS + 3600) {
    if (liveT === undefined) return null;
    t = liveT;
  }
  const out = { t, ip: text(e.ip, 64), p: Math.round(numb(e.p, 0, 65535)), pr: text(e.pr, 12), a, n: Math.round(numb(e.n, 0, 1e9)) };
  if (e.cc) out.cc = text(e.cc, 8);
  const k = Math.round(numb(e.k, 1, 1e6, 1));
  if (k > 1) out.k = k;
  if (e.np) out.np = Math.round(numb(e.np, 0, 65536));
  if (e.ns) out.ns = Math.round(numb(e.ns, 0, 1e7));
  if (e.to) out.to = text(e.to, 60);
  if (e.pol) out.pol = text(e.pol, 60);
  if (e.r) out.r = text(e.r, 10);
  if (e.v === 'k' || e.v === 'c') out.v = e.v;        // at the home VPN's port: a knock without a key, or a real connection
  return out;
}

// The reading of the VPN sensor (netsec_vpn.py asks qBittorrent every 30 seconds). nowS: the
// current time in seconds. Returns null when there is no such sensor. A reading that has
// stopped coming says nothing about now, so after three minutes it counts as "no answer".
const VPN_STATES = new Set(['up', 'down', 'leak', 'off']);
export function cleanVpn(st, nowS) {
  if (!st || typeof st !== 'object') return null;
  const a = (st.attributes && typeof st.attributes === 'object' && !Array.isArray(st.attributes)) ? st.attributes : {};
  const checked = numb(a.checked, 0, 4e10);
  const age = checked ? Math.max(0, nowS - checked) : null;
  const out = {
    state: VPN_STATES.has(st.state) ? st.state : 'off', name: text(a.name, 30) || 'VPN', status: text(a.status, 20),
    dl: numb(a.dl, 0, 1e11), ul: numb(a.ul, 0, 1e11), dlTotal: numb(a.dl_total, 0, 1e15), ulTotal: numb(a.ul_total, 0, 1e15),
    exit: isIp(a.exit) ? a.exit : '', cc: (typeof a.cc === 'string' && /^[A-Za-z]{2}$/.test(a.cc)) ? a.cc.toUpperCase() : '',
    leak: a.leak === true ? true : a.leak === false ? false : null, checked, age, why: text(a.why, 120), stale: false,
  };
  if (!VPN_STATES.has(st.state)) out.why = 'the sensor has no reading';
  if (age === null || age > 180) {
    out.stale = true;
    out.dl = out.ul = 0;
    if (out.state !== 'off') { out.state = 'off'; out.why = age === null ? 'the sensor has no reading' : `no reading for ${Math.round(age / 60)} min`; }
  }
  return out;
}

// The gateway's own VPN servers (for reaching home from outside) and the knocks on their
// ports, from the traffic log. Returns null when there is none.
export function cleanHomeVpn(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const whole = (x, hi) => Math.round(numb(x, 0, hi));
  const known = (x, hi) => (typeof x === 'number' && Number.isFinite(x) ? whole(x, hi) : null);     // a count, or "not known": never a made-up 0
  const servers = objs(v.servers, 4).map(s => ({ name: text(s.name, 40) || 'VPN', type: text(s.type, 20), port: whole(s.port, 65535), users: known(s.users, 1e5) })).filter(s => s.port > 0);
  if (!servers.length) return null;
  return {
    servers, active: known(v.active, 1e5), knocks: whole(v.knocks, 1e9), links: whole(v.links, 1e9), sources: whole(v.sources, 1e9),
    top: objs(v.top, 5).map(r => ({ ip: text(r.ip, 64), cc: text(r.cc, 8), n: whole(r.n, 1e9), c: whole(r.c, 1e9) })).filter(r => isIp(r.ip)),
  };
}

// Bytes a second and bytes, in words.
export const rate = bps => { bps = Number(bps) || 0; return bps >= 1e6 ? (bps / 1e6).toFixed(bps >= 1e7 ? 0 : 1) + ' MB/s' : bps >= 1e3 ? Math.round(bps / 1e3) + ' kB/s' : Math.round(bps) + ' B/s'; };
export const bytes = n => { n = Number(n) || 0; return n >= 1e12 ? (n / 1e12).toFixed(2) + ' TB' : n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n >= 1e3 ? Math.round(n / 1e3) + ' kB' : Math.round(n) + ' B'; };

// One entry of the alert log (sensor.netsec_events). An entry without a readable time is refused.
const ALERT_KINDS = new Set(['threat', 'blocked', 'honeypot', 'login']);
export function cleanAlert(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  const t = typeof a.t === 'string' ? a.t.slice(0, 40) : '';
  if (!Number.isFinite(Date.parse(t))) return null;
  return {
    t, k: ALERT_KINDS.has(a.k) ? a.k : 'threat', lvl: text(a.lvl, 20), sig: text(a.sig, 200), dev: text(a.dev, 80),
    lip: text(a.lip, 64), rip: text(a.rip, 64), cc: text(a.cc, 8), dir: text(a.dir, 12), act: text(a.act, 20),
    sc: numb(a.sc, 0, 10), sp: text(a.sp, 6), dp: text(a.dp, 6), pol: text(a.pol, 80), tester: text(a.tester, 30),
  };
}

// An IP address written out, version 4 or 6: the only thing worth copying or looking up.
export const isIp = v => typeof v === 'string' && (/^(\d{1,3}\.){3}\d{1,3}$/.test(v) || (/^[0-9a-f:.]{3,45}$/i.test(v) && v.includes(':')));

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const clockTime = ms => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

// Well-known targets scanners hammer, to label ports (from Edge-Defender's hud.js, MIT).
// Read it through service(): a port that arrives as text such as "constructor" must not find
// something that every JavaScript object happens to carry.
export const service = p => (own(SERVICES, p) ? SERVICES[p] : '');
export const SERVICES = {
  21: 'FTP', 22: 'SSH', 23: 'Telnet', 25: 'SMTP', 53: 'DNS', 80: 'HTTP', 88: 'Kerberos', 110: 'POP3',
  123: 'NTP', 135: 'MS RPC', 139: 'NetBIOS', 143: 'IMAP', 161: 'SNMP', 389: 'LDAP',
  443: 'HTTPS', 445: 'SMB', 465: 'SMTPS', 500: 'IKE/VPN', 587: 'SMTP submission',
  1433: 'MSSQL', 1723: 'PPTP', 1900: 'SSDP', 2323: 'Telnet alt', 3306: 'MySQL',
  3389: 'RDP', 5060: 'SIP', 5432: 'Postgres', 5555: 'Android debug', 5900: 'VNC', 6379: 'Redis',
  7547: 'TR-069 (router mgmt)', 8080: 'HTTP alt', 8443: 'HTTPS alt', 8728: 'MikroTik API',
  9200: 'Elasticsearch', 11211: 'memcached', 27017: 'MongoDB', 32400: 'Plex', 51820: 'WireGuard',
};

// Shared soft radial glow (meteor heads, wisp heads, satellite halos).
let glowTex = null;
export function glowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.5)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  glowTex = new THREE.CanvasTexture(c);
  return glowTex;
}

// The ring drawn round a meteor while the pointer holds it: four arcs, like a gunsight.
let reticleTex = null;
export function reticleTexture() {
  if (reticleTex) return reticleTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.strokeStyle = '#fff';
  g.lineWidth = 5;
  g.lineCap = 'round';
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2 + 0.3;
    g.beginPath();
    g.arc(64, 64, 54, a, a + Math.PI / 2 - 0.6);
    g.stroke();
  }
  reticleTex = new THREE.CanvasTexture(c);
  return reticleTex;
}

// A small floating text label that always faces the camera (the "×102" on a burst meteor).
export function labelSprite(text, color = 0xffffff) {
  const c = document.createElement('canvas');
  c.width = 192; c.height = 64;
  const g = c.getContext('2d');
  g.font = '700 40px Orbitron, Rajdhani, system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 6;
  g.strokeStyle = 'rgba(3, 7, 17, 0.9)';
  g.strokeText(text, 96, 34);
  g.fillStyle = '#' + new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.45).getHexString();
  g.fillText(text, 96, 34);
  const tex = new THREE.CanvasTexture(c);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false }));
  sprite.scale.set(5.4, 1.8, 1);
  sprite.renderOrder = 10;
  return sprite;
}

// A small name tag that always faces the camera ("FIREWALL" at the portal, "VPN" at the
// tunnel). As wide as its words need; height is its size in the scene.
export function tagSprite(text, color = 0xffffff, height = 1.35) {
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  const font = '700 34px Orbitron, Rajdhani, system-ui, sans-serif';
  g.font = font;
  const w = Math.min(1024, Math.ceil(g.measureText(text).width) + 28);
  c.width = w; c.height = 56;
  g.font = font;                       // sizing the canvas wiped it
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 6;
  g.strokeStyle = 'rgba(3, 7, 17, 0.9)';
  g.strokeText(text, w / 2, 30);
  g.fillStyle = '#' + new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.35).getHexString();
  g.fillText(text, w / 2, 30);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true, opacity: 0.85, depthWrite: false, depthTest: false }));
  sprite.scale.set(height * w / 56, height, 1);
  sprite.renderOrder = 10;
  return sprite;
}

// Fading ribbon trail, additive so fade-to-black reads as fade-out (Edge-Defender, MIT).
export class Trail {
  constructor(scene, color, n = 22) {
    this.n = n;
    this.started = false;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const c = new THREE.Color(color);
    for (let i = 0; i < n; i++) {
      const f = (1 - i / n) ** 1.6;
      col.set([c.r * f, c.g * f, c.b * f], i * 3);
    }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.line = new THREE.Line(this.geo, new THREE.LineBasicMaterial({
      vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.line.frustumCulled = false;
    scene.add(this.line);
  }
  push(p) {
    const arr = this.geo.attributes.position.array;
    if (!this.started) { for (let i = 0; i < this.n; i++) arr.set([p.x, p.y, p.z], i * 3); this.started = true; }
    else { arr.copyWithin(3, 0, (this.n - 1) * 3); arr.set([p.x, p.y, p.z], 0); }
    this.geo.attributes.position.needsUpdate = true;
  }
  dispose(scene) { scene.remove(this.line); this.geo.dispose(); this.line.material.dispose(); }
}
