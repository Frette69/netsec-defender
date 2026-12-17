// netsec-edge listener: the gateway's firewall log, live and remembered, for the Defender tab.
//
// The UniFi gateway sends its log by syslog (UDP 5514) to this listener. Lines that
// record traffic from the internet being blocked or let in are counted into a rolling
// 24-hour record (per address and per port, in hourly buckets, saved to disk), and pushed
// once a second over a WebSocket (TCP 5515, path /live) to any open Defender tab.
//
//   WS  /live     hello {…summary, recent}, then batch {ev, cb, ca} each second there is
//                 traffic, and status {…} every 30 s
//   GET /status   small health record
//   GET /summary  the 24-hour record: totals, top addresses, top ports, a sample of the
//                 last hour (?recent=45&top=12). Home Assistant reads this once a minute.
//
// Nothing is ever thrown away silently:
//   * cb / ca are running totals of blocked / let-in events since the record began; every
//     batch carries them, so a tab can tell exactly how many events it did not see.
//   * A burst from one address inside one second is sent as one entry with k = packets and
//     np = distinct ports, not cut off.
//   * /status reports how many lines were received, turned into events, or skipped and why.
//   * Time when nothing could be recorded (this listener restarting, or the gateway sending
//     nothing for over 90 seconds) is kept as a list of gaps and reported as blind24, so a
//     hole in the record is visible instead of looking like a quiet spell. The gateway stops
//     sending for up to a minute after it finds the port closed, so every restart costs that.
//
// No login and no secrets: the events are addresses and ports of internet traffic hitting
// the gateway. Browsers are only served when the page comes from a home-network address.
//
// Nothing that arrives is trusted. The log comes by UDP and the sender's address can be
// forged by any device on the home network, so the allow list only keeps out accidents:
//   * a line longer than MAX_LINE_BYTES is counted as skipped, not read;
//   * parse.mjs refuses a source that is not an IP address and blanks an odd port or protocol;
//   * the number of addresses remembered is capped per hour and in total, so a flood of
//     made-up senders cannot use up the memory. What does not fit is still counted, in "other";
//   * a tab may not send anything, at most MAX_TABS are served, and a request this program
//     cannot read gets an error instead of stopping it.
// If something unexpected does go wrong, the record is saved before the program stops, and
// the running totals are written every few seconds, so a crash costs seconds, not minutes.
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { parseLine } from './parse.mjs';

const env = process.env;
const CFG = {
  port: Number(env.SYSLOG_PORT) || 5514,
  allow: (env.SYSLOG_ALLOW || '192.168.1.1').split(',').map(s => s.trim()).filter(Boolean),
  wsPort: Number(env.WS_PORT) || 5515,
  dataDir: env.DATA_DIR || '/app/data',
  samples: Number(env.SAMPLE_LINES) || 200,
  saveEvery: Number(env.SAVE_SECONDS) || 300,
  totalsEvery: Number(env.TOTALS_SECONDS) || 15,              // how often the small running totals are written
  maxIpsPerHour: Number(env.MAX_IPS_PER_HOUR) || 20000,
  maxIpsTotal: Number(env.MAX_IPS_TOTAL) || 120000,           // across the whole 24-hour record: about 25 MB at most
  maxPortsPerHour: 4096,
  maxLine: Number(env.MAX_LINE_BYTES) || 2048,                // a real firewall line is 250 to 400 bytes
  maxTabs: Number(env.MAX_TABS) || 24,
  maxPerSecond: 4000,       // events of one second kept one by one for the tabs; beyond that they are counted in a lump
  maxRecent: 6000,          // entries kept for the last hour
  maxBatchEntries: 150,     // distinct sources sent individually per second; the rest are folded into one line
};
const VERSION = '2.2.0';
const HOURS = 24;
const log = (...a) => console.log(new Date().toISOString(), ...a);
const nowS = () => Math.floor(Date.now() / 1000);
const hourOf = s => Math.floor(s / 3600);

// ------------------------------------------------------------ the record
const startedAt = nowS();
let recordSince = startedAt;     // when the 24-hour record began (kept across restarts)
let cb = 0, ca = 0;              // running totals: blocked, let in
let lastEvent = 0, lastRx = 0;
let gaps = [];                   // [{ from, to, why }] stretches of the last 24 hours with nothing recorded
let gapFrom = 0;                 // set at start: when the previous run last heard from the gateway
const hours = new Map();         // hour -> { b, a, other: [b, a], ips: Map(ip -> [b, a, last]), ports: Map(port -> n), po, dirty }
let ipCount = 0;                 // addresses remembered across all hours
let recent = [];                 // last hour of entries, oldest first: { t, ip, p, pr, a, n, k?, np?, ns?, to? }
let pendingSec = [];             // raw events of the second in progress
let pendingMore = [0, 0];        // events of this second beyond what is kept one by one: [blocked, let in]
let rxMinute = 0, evMinute = 0, rx1m = 0, ev1m = 0;
const diag = { lines: 0, events: 0, skipped: {}, other_lines: 0, ignored_senders: 0 };
const ignoredSenders = new Map();
let ignoredMore = 0;
let udpDrops = null;             // lines the server's network layer threw away before this program could read them
let lastSaved = 0, saveErrors = 0;

// A reason a line was skipped. The list of reasons is kept short whatever the lines say.
function skipped(reason) {
  const key = (reason in diag.skipped || Object.keys(diag.skipped).length < 24) ? reason : 'other';
  diag.skipped[key] = (diag.skipped[key] || 0) + 1;
}

function bucket(h) {
  let b = hours.get(h);
  if (!b) { b = { b: 0, a: 0, other: [0, 0], ips: new Map(), ports: new Map(), po: 0, dirty: true }; hours.set(h, b); }
  return b;
}

function record(ev, t) {
  const bk = bucket(hourOf(t));
  const i = ev.a === 'b' ? 0 : 1;
  bk.dirty = true;
  if (i === 0) {
    bk.b += 1; cb += 1;
    if (ev.p) {
      const n = bk.ports.get(ev.p);
      if (n !== undefined || bk.ports.size < CFG.maxPortsPerHour) bk.ports.set(ev.p, (n || 0) + 1);
      else bk.po += 1;                                                       // a full port sweep: counted, not listed
    }
  } else { bk.a += 1; ca += 1; }
  let rec = bk.ips.get(ev.ip);
  if (!rec) {
    // A flood of made-up sources must not eat the memory: past the limits the event is
    // still counted (b, a, cb, ca above), only its address is not remembered.
    if (bk.ips.size >= CFG.maxIpsPerHour || ipCount >= CFG.maxIpsTotal) { bk.other[i] += 1; return; }
    rec = [0, 0, 0];
    bk.ips.set(ev.ip, rec);
    ipCount += 1;
  }
  rec[i] += 1;
  rec[2] = t;
}

function ipTotal(ip, now) {
  const h = hourOf(now);
  let n = 0;
  for (let k = h - HOURS; k <= h; k++) { const r = hours.get(k)?.ips.get(ip); if (r) n += r[0] + r[1]; }
  return n;
}

// Totals for the last hour: the hour in progress plus the still-relevant share of the one before.
function lastHour(now) {
  const h = hourOf(now), frac = 1 - (now % 3600) / 3600;
  const cur = hours.get(h), prev = hours.get(h - 1);
  const ips = new Set();
  if (cur) for (const [ip, r] of cur.ips) if (r[0]) ips.add(ip);
  if (prev) for (const [ip, r] of prev.ips) if (r[0] && r[2] >= now - 3600) ips.add(ip);
  return {
    blocked: Math.round((cur?.b || 0) + (prev?.b || 0) * frac),
    admitted: Math.round((cur?.a || 0) + (prev?.a || 0) * frac),
    ips: ips.size,
  };
}

// Newest first. Always the newest third, every big burst that fits, and an even spread of the rest.
function sampleRecent(n, now) {
  const list = recent.filter(e => e.t >= now - 3600);
  if (list.length <= n) return list.slice().reverse();
  const keepNew = Math.max(1, Math.floor(n / 3));
  const newest = list.slice(-keepNew);
  const older = list.slice(0, -keepNew);
  const picked = new Set(older.filter(e => (e.k || 1) >= 10).slice(-Math.floor(n / 5)));
  const fill = n - newest.length - picked.size;
  for (let i = 0; i < fill; i++) picked.add(older[Math.floor((i + 0.5) * older.length / fill)]);
  return [...picked, ...newest].sort((x, y) => y.t - x.t).slice(0, n);
}

// Seconds of the last 24 hours in which nothing could be recorded, including a gap still open.
function blind(now) {
  const from = now - HOURS * 3600;
  let s = 0;
  for (const g of gaps) s += Math.max(0, Math.min(g.to, now) - Math.max(g.from, from));
  if (gapFrom) s += Math.max(0, now - Math.max(gapFrom, from));
  else if (lastRx && now - lastRx > 90) s += now - lastRx;
  return s;
}

// The 24-hour totals and top lists. Walking every remembered address is the one costly
// step here, so it is done at most once a second however often it is asked for, and not
// at all while nothing has changed.
const TOP_MAX = 50;
let agg = null;
function aggregate(now) {
  if (agg && (now === agg.at || (now - agg.at < 10 && agg.cb === cb && agg.ca === ca))) return agg;   // at most one walk a second
  const h = hourOf(now), frac = 1 - (now % 3600) / 3600;
  let b24 = 0, a24 = 0, o24 = 0;
  const ips = new Map(), ports = new Map();
  for (let k = h - HOURS; k <= h; k++) {
    const bk = hours.get(k);
    if (!bk) continue;
    const w = k === h - HOURS ? frac : 1;
    b24 += bk.b * w; a24 += bk.a * w; o24 += (bk.other[0] || 0) * w;
    for (const [ip, r] of bk.ips) {
      let s = ips.get(ip);
      if (!s) ips.set(ip, s = [0, 0, 0]);
      s[0] += r[0] * w; s[1] += r[1] * w;
      if (r[2] > s[2]) s[2] = r[2];
    }
    for (const [p, n] of bk.ports) ports.set(p, (ports.get(p) || 0) + n * w);
  }
  const blockedIps = [...ips.entries()].filter(([, s]) => s[0] >= 0.5);
  agg = {
    at: now, cb, ca, b24: Math.round(b24), a24: Math.round(a24), o24: Math.round(o24), ips24: blockedIps.length,
    wanted: blockedIps.sort((x, y) => y[1][0] - x[1][0]).slice(0, TOP_MAX).map(([ip, s]) => ({ ip, n: Math.round(s[0]), last: s[2] })),
    ports: [...ports.entries()].sort((x, y) => y[1] - x[1]).slice(0, TOP_MAX).map(([port, n]) => ({ port: Number(port), n: Math.round(n) })),
  };
  return agg;
}

function summary(recentN = 45, top = 12) {
  const now = nowS(), g = aggregate(now), lh = lastHour(now);
  return {
    v: VERSION, now, since: recordSince, cb, ca, rx1m, last_rx: lastRx, last: lastEvent,
    blocked24: g.b24, admitted24: g.a24, ips24: g.ips24,
    other24: g.o24,                    // blocked events whose address was not remembered (the limits above): counted, not listed
    blocked1h: lh.blocked, admitted1h: lh.admitted, ips1h: lh.ips,
    blind24: blind(now), gaps: gaps.slice(-3), drops: udpDrops,
    wanted: g.wanted.slice(0, top),
    ports: g.ports.slice(0, top),
    recent: sampleRecent(recentN, now),
  };
}

function status() {
  const now = nowS(), lh = lastHour(now);
  return {
    type: 'status', v: VERSION, up: now, since: startedAt, record_since: recordSince, rx1m, ev1m, last_rx: lastRx, last: lastEvent,
    cb, ca, blocked1h: lh.blocked, admitted1h: lh.admitted, ips1h: lh.ips, blind24: blind(now), clients: wss.clients.size,
    addresses: ipCount, other24: aggregate(now).o24, drops: udpDrops, saved: lastSaved, save_errors: saveErrors, diag,
  };
}

// ------------------------------------------------------------ saved to disk
// One small file per hour (only the hour in progress is rewritten) plus the running totals,
// so a restart or a reboot does not lose the record.
const stateDir = path.join(CFG.dataDir, 'state');
function writeJson(file, obj) {
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, JSON.stringify(obj)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);            // the old file stays whole until the new one is safely on the disk
}
// The running totals alone, every few seconds: a crash or a power cut then loses seconds of
// the count, not the minutes since the last full save.
let totalsKey = '';
function saveTotals() {
  const key = `${cb}|${ca}|${lastRx}`;
  if (key === totalsKey) return;
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    writeJson(path.join(stateDir, 'totals.json'), { v: 1, saved: nowS(), since: recordSince, cb, ca, last: lastEvent, last_rx: lastRx || gapFrom });
    totalsKey = key;
  } catch (e) { saveErrors += 1; log('could not save the totals:', e.message); }
}
function save() {
  const now = nowS(), h = hourOf(now);
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    for (const [k, bk] of hours) {
      const file = path.join(stateDir, `h${k}.json`);
      if (k < h - HOURS - 1) { ipCount -= bk.ips.size; hours.delete(k); fs.rmSync(file, { force: true }); continue; }
      if (!bk.dirty) continue;
      writeJson(file, { h: k, b: bk.b, a: bk.a, other: bk.other, po: bk.po, ips: Object.fromEntries(bk.ips), ports: Object.fromEntries(bk.ports) });
      bk.dirty = false;
    }
    gaps = gaps.filter(g => g.to >= now - HOURS * 3600);
    writeJson(path.join(stateDir, 'meta.json'), { v: 2, saved: now, since: recordSince, cb, ca, last: lastEvent, last_rx: lastRx || gapFrom, gaps, recent: sampleRecent(300, now) });
    lastSaved = now;
  } catch (e) { saveErrors += 1; log('could not save the record:', e.message); }
  saveTotals();
}
function load() {
  const now = nowS(), h = hourOf(now);
  let files = [];
  try { files = fs.readdirSync(stateDir); } catch { return; }
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(stateDir, 'meta.json'), 'utf8'));
    cb = Number(meta.cb) || 0; ca = Number(meta.ca) || 0;
    recordSince = Number(meta.since) || startedAt;
    lastEvent = Number(meta.last) || 0;
    recent = (Array.isArray(meta.recent) ? meta.recent : []).filter(e => e && e.t >= now - 3600).sort((x, y) => x.t - y.t);
    gaps = (Array.isArray(meta.gaps) ? meta.gaps : []).filter(g => g && g.to >= now - HOURS * 3600);
    gapFrom = Number(meta.last_rx) || Number(meta.saved) || 0;
    lastSaved = Number(meta.saved) || 0;
  } catch (e) { log('no saved record summary, starting from the hour files:', e.message); }
  try {
    // The totals file is written more often than the rest: when it is newer, it wins.
    const t = JSON.parse(fs.readFileSync(path.join(stateDir, 'totals.json'), 'utf8'));
    if ((Number(t.saved) || 0) >= lastSaved && Number.isFinite(Number(t.cb)) && Number.isFinite(Number(t.ca))) {
      cb = Math.max(cb, Number(t.cb)); ca = Math.max(ca, Number(t.ca));
      if (Number(t.since)) recordSince = Math.min(recordSince, Number(t.since));
      lastEvent = Math.max(lastEvent, Number(t.last) || 0);
      gapFrom = Math.max(gapFrom, Number(t.last_rx) || Number(t.saved) || 0);
    }
  } catch { /* no totals file yet */ }
  let loaded = 0;
  for (const f of files) {
    const m = /^h(\d+)\.json$/.exec(f);
    if (!m) continue;
    const k = Number(m[1]), file = path.join(stateDir, f);
    if (k < h - HOURS - 1) { fs.rmSync(file, { force: true }); continue; }
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      const bk = {
        b: Number(j.b) || 0, a: Number(j.a) || 0, other: Array.isArray(j.other) ? [Number(j.other[0]) || 0, Number(j.other[1]) || 0] : [0, 0],
        ips: new Map(), ports: new Map(), po: Number(j.po) || 0, dirty: false,
      };
      // The limits apply to what is read back too, so an oversized file cannot stop the start.
      for (const [ip, r] of Object.entries(j.ips || {})) {
        if (!Array.isArray(r)) continue;
        if (bk.ips.size >= CFG.maxIpsPerHour || ipCount >= CFG.maxIpsTotal) { bk.other[0] += Number(r[0]) || 0; bk.other[1] += Number(r[1]) || 0; bk.dirty = true; continue; }
        bk.ips.set(ip, [Number(r[0]) || 0, Number(r[1]) || 0, Number(r[2]) || 0]);
        ipCount += 1;
      }
      for (const [p, n] of Object.entries(j.ports || {})) {
        const port = Number(p);
        if (Number.isInteger(port) && port > 0 && port <= 65535 && bk.ports.size < CFG.maxPortsPerHour) bk.ports.set(port, Number(n) || 0);
      }
      hours.set(k, bk);
      loaded += 1;
    } catch (e) { log(`skipping unreadable ${f}:`, e.message); }
  }
  if (!gapFrom && !lastSaved && loaded) {
    // Hour files but no totals (a damaged summary): at least note when the record was last written.
    try { gapFrom = Math.floor(Math.max(...files.filter(f => /^h\d+\.json$/.test(f)).map(f => fs.statSync(path.join(stateDir, f)).mtimeMs)) / 1000); } catch { /* leave it */ }
  }
  log(`record loaded: ${loaded} hour files, ${cb} blocked and ${ca} let in since ${new Date(recordSince * 1000).toISOString()}`);
}

// ------------------------------------------------------------ samples for tuning the parser
fs.mkdirSync(CFG.dataDir, { recursive: true });
const sampleFiles = { unparsed: path.join(CFG.dataDir, 'sample-unparsed.log'), parsed: path.join(CFG.dataDir, 'sample-parsed.log') };
const sampleCount = { unparsed: 0, parsed: 0 };
for (const f of Object.values(sampleFiles)) fs.rmSync(f, { force: true });
function sample(kind, line) {
  if (sampleCount[kind] >= CFG.samples) return;
  sampleCount[kind] += 1;
  fs.appendFile(sampleFiles[kind], line.trimEnd().slice(0, 600) + '\n', () => {});
}

// ------------------------------------------------------------ WebSocket and HTTP out
const HOME_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[a-z0-9-]+(\.local|\.lan|\.home\.arpa)?)(:\d+)?$/i;
// The name a request was addressed to must be a home-network one (an address, a plain
// name, .local and the like). A public web page that points its own name at this server
// (DNS rebinding) is refused.
const HOME_HOST = /^(\[[0-9a-f:.]+\]|\d{1,3}(\.\d{1,3}){3}|localhost|[a-z0-9-]+(\.(local|lan|home\.arpa|internal))?)(:\d+)?$/i;
const server = http.createServer((req, res) => {
  // Whatever arrives, answer it: an unreadable request must never stop the program.
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { allow: 'GET, HEAD' }); return res.end(); }
    if (!HOME_HOST.test(req.headers.host || '')) { res.writeHead(403); return res.end(); }
    const url = new URL(req.url, 'http://x');
    const json = obj => { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(JSON.stringify(obj)); };
    if (url.pathname === '/status') return json(status());
    if (url.pathname === '/summary') {
      const n = Math.min(300, Math.max(0, Number(url.searchParams.get('recent')) || 45));
      const top = Math.min(TOP_MAX, Math.max(1, Number(url.searchParams.get('top')) || 12));
      return json(summary(n, top));
    }
    res.writeHead(404); res.end();
  } catch {
    try { res.writeHead(400); res.end(); } catch { /* the connection is already gone */ }
  }
});
server.maxConnections = 96;            // tabs, Home Assistant's once-a-minute reads, and room to spare
const wss = new WebSocketServer({
  server, path: '/live',
  maxPayload: 1024,                    // a tab has nothing to say: anything bigger closes the connection
  verifyClient: ({ origin }, done) => {
    if (origin && !HOME_ORIGIN.test(origin)) return done(false, 401, 'Unauthorized');
    if (wss.clients.size >= CFG.maxTabs) return done(false, 503, 'Too many tabs');
    done(true);
  },
});
wss.on('connection', (ws, req) => {
  log('tab connected from', req.socket.remoteAddress, req.headers.origin || '');
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', () => ws.close(1008, 'this connection only sends'));
  ws.on('close', () => log('tab disconnected'));
  ws.on('error', () => {});
  ws.send(JSON.stringify({ type: 'hello', ...summary(150, 12) }));
});
function broadcast(msg) {
  const s = JSON.stringify(msg);
  for (const c of wss.clients) {
    if (c.readyState !== 1) continue;
    if (c.bufferedAmount > 1048576) { c.terminate(); continue; }     // a tab that stopped reading: let it go
    c.send(s);
  }
}
// A tab that vanished without saying goodbye (a laptop lid, a dropped Wi-Fi) would otherwise
// keep its place for ever: ask each one for a sign of life every 30 seconds.
function heartbeat() {
  for (const c of wss.clients) {
    if (c.alive === false) { c.terminate(); continue; }
    c.alive = false;
    try { c.ping(); } catch { /* closing */ }
  }
}

// ------------------------------------------------------------ syslog in
const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
sock.on('message', (buf, rinfo) => {
  if (CFG.allow.length && !CFG.allow.includes(rinfo.address)) {
    diag.ignored_senders += 1;
    if (ignoredSenders.has(rinfo.address) || ignoredSenders.size < 50) ignoredSenders.set(rinfo.address, (ignoredSenders.get(rinfo.address) || 0) + 1);
    else ignoredMore += 1;
    return;
  }
  const t = nowS();
  if (gapFrom) { if (t - gapFrom > 20) gaps.push({ from: gapFrom, to: t, why: 'restart' }); gapFrom = 0; }
  else if (lastRx && t - lastRx > 90) gaps.push({ from: lastRx, to: t, why: 'silence' });
  lastRx = t;
  rxMinute += 1;
  diag.lines += 1;
  if (buf.length > CFG.maxLine) { skipped('oversize'); return; }     // far longer than any real line: counted, not read
  const line = buf.toString('utf8');
  const ev = parseLine(line);
  if (!ev) { diag.other_lines += 1; return; }
  if (ev.skip) {
    skipped(ev.skip);
    if (ev.skip !== 'private') sample('unparsed', line);     // private = home devices talking to their own port forward
    return;
  }
  sample('parsed', line);
  ev.t = t;
  record(ev, t);
  lastEvent = t;
  evMinute += 1;
  diag.events += 1;
  if (pendingSec.length < CFG.maxPerSecond) pendingSec.push(ev);
  else pendingMore[ev.a === 'b' ? 0 : 1] += 1;               // already counted by record(); only the detail is dropped
});
sock.on('error', e => stopAfter('syslog socket error, saving the record and stopping:', e));

// ------------------------------------------------------------ once a second: group and send
function flush() {
  if (!pendingSec.length) return;
  const now = nowS();
  const more = pendingMore;
  pendingMore = [0, 0];
  const groups = new Map();
  for (const ev of pendingSec) {
    const key = `${ev.ip}|${ev.a}`;
    let g = groups.get(key);
    if (!g) groups.set(key, g = { ip: ev.ip, a: ev.a, list: [] });
    g.list.push(ev);
  }
  pendingSec = [];
  let entries = [];
  for (const g of groups.values()) {
    const n = ipTotal(g.ip, now);
    const to = g.a === 'a' ? (/\[([^\]]+)\]?\s*$/.exec(g.list[0].rule || '')?.[1] || '') : '';
    if (g.list.length <= 3) {
      for (const ev of g.list) entries.push({ t: ev.t, ip: ev.ip, p: ev.p, pr: ev.pr, a: ev.a, n, ...(to ? { to } : {}) });
    } else {
      entries.push({ t: g.list[0].t, ip: g.ip, p: g.list[0].p, pr: g.list[0].pr, a: g.a, n, k: g.list.length, np: new Set(g.list.map(e => e.p)).size, ...(to ? { to } : {}) });
    }
  }
  if (entries.length > CFG.maxBatchEntries || more[0] || more[1]) {
    const rest = entries.length > CFG.maxBatchEntries ? entries.splice(CFG.maxBatchEntries) : [];
    ['b', 'a'].forEach((a, i) => {
      const r = rest.filter(e => e.a === a);
      if (r.length || more[i]) entries.push({ t: now, ip: '', p: 0, pr: '', a, n: 0, k: r.reduce((s, e) => s + (e.k || 1), 0) + more[i], ns: new Set(r.map(e => e.ip)).size });
    });
  }
  recent.push(...entries);
  const cut = now - 3600;
  let drop = 0;
  while (drop < recent.length && (recent[drop].t < cut || recent.length - drop > CFG.maxRecent)) drop += 1;
  if (drop) recent.splice(0, drop);
  if (wss.clients.size) broadcast({ type: 'batch', ev: entries, cb, ca });
}

// ------------------------------------------------------------ what the network layer dropped
// If lines arrive faster than this program reads them, the server's network layer throws the
// overflow away without telling anyone. Linux counts those per socket: read the count so the
// loss shows in /status and /summary instead of staying invisible.
function readDrops() {
  fs.readFile('/proc/net/udp', 'utf8', (err, text) => {
    if (err) return;                                          // not Linux (a test on another system)
    const want = ':' + CFG.port.toString(16).toUpperCase().padStart(4, '0');
    for (const row of text.split('\n').slice(1)) {
      const c = row.trim().split(/\s+/);
      if (c.length > 4 && c[1].toUpperCase().endsWith(want)) { const n = Number(c[c.length - 1]); if (Number.isFinite(n)) udpDrops = n; return; }
    }
  });
}

// ------------------------------------------------------------ start
let stopping = false;
// Something this program did not expect: save what it has, then stop so Docker starts a
// clean copy. Without this the events since the last save would vanish without a trace.
function stopAfter(what, e) {
  if (stopping) return;
  stopping = true;
  try { log(what, (e && e.stack) || e); } catch { /* keep going */ }
  try { flush(); } catch { /* keep going */ }
  try { save(); } catch { /* keep going */ }
  process.exit(1);
}
process.on('uncaughtException', e => stopAfter('unexpected error, saving the record and restarting:', e));
process.on('unhandledRejection', e => stopAfter('unexpected error, saving the record and restarting:', e));

load();
server.listen(CFG.wsPort, () => log(`serving live events on port ${CFG.wsPort} (/live), record on /summary`));
sock.bind(CFG.port, () => {
  try { sock.setRecvBufferSize(4 * 1024 * 1024); } catch { /* the system's default stays */ }
  log(`listening for syslog on udp ${CFG.port}, from ${CFG.allow.join(', ') || 'anyone'}`);
});

setInterval(flush, 1000);
setInterval(() => {
  rx1m = rxMinute; ev1m = evMinute; rxMinute = 0; evMinute = 0;
  if (ignoredSenders.size) {
    log('ignored syslog from', [...ignoredSenders.entries()].map(([a, n]) => `${a} (${n})`).join(', ') + (ignoredMore ? ` and ${ignoredMore} lines from other senders` : ''));
    ignoredSenders.clear(); ignoredMore = 0;
  }
}, 60000);
setInterval(() => { readDrops(); heartbeat(); if (wss.clients.size) broadcast(status()); }, 30000);
setInterval(save, CFG.saveEvery * 1000);
setInterval(saveTotals, CFG.totalsEvery * 1000);
readDrops();

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    log('stopping, saving the record');
    flush();
    save();
    process.exit(0);
  });
}
