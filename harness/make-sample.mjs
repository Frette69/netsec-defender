// Writes the sample data the two test pages run on.
//
// Everything in it is invented here: a made-up house, made-up traffic and made-up visitors.
// Addresses outside the house come from the ranges reserved for documentation (192.0.2.x,
// 198.51.100.x, 203.0.113.x) and site names from the reserved .example domain. Nothing is
// copied from a real network. The same seed always writes the same files.
//
//   node harness/make-sample.mjs
//
// flows.json has the shape of sensor.network_flows (published by homeassistant/netsec_flows.py),
// edge.json the shape of sensor.network_edge (published by homeassistant/netsec_edge.py).
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// ---- a small seeded random source, so the files do not change from run to run ---------------
let seed = 20260101;
const rnd = () => {
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (a, b) => Math.floor(a + rnd() * (b - a + 1));
const log = (a, b) => Math.round(Math.exp(Math.log(a) + rnd() * (Math.log(b) - Math.log(a))));
const pick = list => list[int(0, list.length - 1)];
const sum = (list, f) => list.reduce((s, x) => s + f(x), 0);
const MB = 1e6, GB = 1e9;

// A fixed, made-up moment. The test pages move every time in the files so that it ends "now".
const NOW = Date.UTC(2026, 0, 1, 12, 0, 0) / 1000;

// ---- the house ------------------------------------------------------------------------------
const GATEWAY = { name: 'Cloud Gateway', model: 'Cloud Gateway Max', wan: '198.51.100.1' };
const NETS = [
  { name: 'Home', kind: 'lan', prefix: '192.168.1.' },
  { name: 'IoT', kind: 'lan', prefix: '192.168.30.' },
  { name: 'Guest', kind: 'guest', prefix: '192.168.40.' },
];
// What a kind of device does in a day: download, upload (bytes) and connections, each from..to.
const KIND = {
  server:    [[3 * GB, 18 * GB], [0.8 * GB, 6 * GB], [3000, 9000]],
  pc:        [[0.8 * GB, 9 * GB], [40 * MB, 600 * MB], [2500, 9000]],
  phone:     [[150 * MB, 2 * GB], [15 * MB, 200 * MB], [900, 4000]],
  tv:        [[2 * GB, 14 * GB], [15 * MB, 150 * MB], [600, 2500]],
  console:   [[1 * GB, 8 * GB], [40 * MB, 400 * MB], [400, 1500]],
  speaker:   [[40 * MB, 400 * MB], [4 * MB, 30 * MB], [800, 3000]],
  camera:    [[40 * MB, 220 * MB], [1.2 * GB, 6 * GB], [100, 420]],
  appliance: [[150e3, 2.2 * MB], [150e3, 2.5 * MB], [30, 260]],
  hub:       [[80e3, 900e3], [60e3, 700e3], [50, 240]],
};
// The places the house talks to: address, country, service.
const HOSTS = {
  'backups.example': ['192.0.2.20', 'DE', 'HTTPS'],
  'images.example': ['192.0.2.21', 'US', 'HTTPS'],
  'games.example': ['192.0.2.22', 'US', 'HTTPS'],
  'gamecdn.example': ['192.0.2.23', 'NL', 'HTTPS'],
  'mail.example': ['192.0.2.24', 'IE', 'HTTPS'],
  'meet.example': ['192.0.2.25', 'IE', 'HTTPS'],
  'photos.example': ['192.0.2.26', 'US', 'HTTPS'],
  'chat.example': ['192.0.2.27', 'NL', 'HTTPS'],
  'stream.example': ['192.0.2.28', 'NL', 'HTTPS'],
  'music.example': ['192.0.2.29', 'SE', 'HTTPS'],
  'cams.example': ['192.0.2.30', 'US', 'HTTPS'],
  'homeapp.example': ['192.0.2.31', 'US', 'HTTPS'],
  'hub.example': ['192.0.2.32', 'DE', 'HTTPS'],
  'lights.example': ['192.0.2.33', 'NL', 'HTTPS'],
  'print.example': ['192.0.2.34', 'US', 'HTTPS'],
  'updates.example': ['192.0.2.36', 'US', 'HTTPS'],
  'time.example': ['192.0.2.37', 'GB', 'NTP'],
  'dns.example': ['192.0.2.53', 'US', 'DNS'],
};
// group (as the traffic script sorts devices), network, then: name, last part of its address,
// kind, the place it talks to most.
const HOUSE = [
  ['Servers & NAS', 'Home', [['nas', 10, 'server', 'backups.example'], ['mini-pc', 11, 'server', 'images.example']]],
  ['Phones & PCs', 'Home', [['desktop-1', 20, 'pc', 'gamecdn.example'], ['laptop-1', 21, 'pc', 'mail.example'],
    ['laptop-2', 22, 'pc', 'meet.example'], ['phone-1', 30, 'phone', 'photos.example'],
    ['phone-2', 31, 'phone', 'chat.example'], ['tablet-1', 32, 'phone', 'stream.example']]],
  ['TVs, speakers & consoles', 'Home', [['TV - Living room', 40, 'tv', 'stream.example'], ['Game console', 41, 'console', 'games.example'],
    ['Speaker - Kitchen', 42, 'speaker', 'music.example']]],
  ['Cameras & doorbell', 'IoT', [['Camera - Front', 10, 'camera', 'cams.example'], ['Camera - Back', 11, 'camera', 'cams.example'],
    ['Doorbell', 12, 'camera', 'cams.example']]],
  ['Appliances & alarms', 'IoT', [['Dishwasher', 20, 'appliance', 'homeapp.example'], ['Fridge', 21, 'appliance', 'homeapp.example'],
    ['Smoke alarm', 22, 'appliance', 'hub.example'], ['Water heater', 23, 'appliance', 'homeapp.example'],
    ['Printer', 50, 'appliance', 'print.example', 'Home']]],
  ['Hubs & bridges', 'IoT', [['Smart hub', 30, 'hub', 'hub.example'], ['Lighting bridge', 31, 'hub', 'lights.example']]],
];
const KNOWN_DEVICES = 29;          // devices the gateway has seen, online or not
// Port forwards ("doors").
const DOORS = [
  { name: 'Game server', port: 25565, proto: 'tcp', dev: 'mini-pc', inner: 25565 },
  { name: 'Web server', port: 8443, proto: 'tcp', dev: 'nas', inner: 443 },
];

// ---- a day of traffic -----------------------------------------------------------------------
const dests = new Map();           // host -> { bytes, flows, devs:Set }
const toHost = (host, bytes, flows, dev) => {
  const d = dests.get(host) || { bytes: 0, flows: 0, devs: new Set() };
  d.bytes += Math.round(bytes); d.flows += Math.round(flows); d.devs.add(dev);
  dests.set(host, d);
};
const devices = [];
for (const [group, net, list] of HOUSE) {
  for (const [n, last, kind, fav, otherNet] of list) {
    const netName = otherNet || net;
    const [dn, up, fl] = KIND[kind];
    const d = { n, ip: NETS.find(x => x.name === netName).prefix + last, kind, group, net: netName, top: fav,
      in: log(dn[0], dn[1]), out: log(up[0], up[1]), flows: int(fl[0], fl[1]), rin: 0, rout: 0 };
    // What it is doing right now, in bytes a second.
    if (kind === 'tv' || kind === 'console') { d.rin = log(300e3, 2.4e6); d.rout = log(4e3, 30e3); }
    else if (kind === 'camera') { d.rin = log(500, 4e3); d.rout = log(40e3, 380e3); }
    else if (kind === 'server' || kind === 'pc') { d.rin = log(2e3, 400e3); d.rout = log(1e3, 90e3); }
    else if (kind === 'phone' || kind === 'speaker') { d.rin = log(200, 60e3); d.rout = log(100, 8e3); }
    else { d.rin = int(0, 40); d.rout = int(0, 30); }
    const total = d.in + d.out;
    toHost(fav, total * (0.5 + rnd() * 0.3), d.flows * (0.1 + rnd() * 0.2), n);
    if (['server', 'pc', 'phone', 'tv', 'console'].includes(kind)) toHost('updates.example', total * (0.03 + rnd() * 0.07), d.flows * 0.02, n);
    toHost('dns.example', d.flows * 0.25 * 310, d.flows * 0.25, n);
    toHost('time.example', d.flows * 0.01 * 180, d.flows * 0.01, n);
    devices.push(d);
  }
}
const gw = { n: `${GATEWAY.name} (gateway)`, ip: GATEWAY.wan, in: log(0.3 * GB, 1.2 * GB), out: log(0.2 * GB, 0.9 * GB), flows: int(3000, 6000), top: 'updates.example' };
toHost(gw.top, (gw.in + gw.out) * 0.6, gw.flows * 0.2, gw.n);
const byBytes = (a, b) => (b.in + b.out) - (a.in + a.out);

// ---- visitors and unwanted callers (shared by both files) -----------------------------------
const CC = ['US', 'DE', 'NL', 'GB', 'FR', 'BR', 'IN', 'SG', 'JP', 'CA', 'AU', 'PL', 'SE', 'ZA', 'MX', 'KR'];
const used = new Set();
const fresh = (prefix, lo, hi) => { let ip; do { ip = prefix + int(lo, hi); } while (used.has(ip)); used.add(ip); return ip; };
// Let in through a door.
const visitors = Array.from({ length: 8 }, () => ({ ip: fresh('198.51.100.', 20, 250), cc: pick(['US', 'CA', 'GB', 'DE', 'NL', 'AU']), n: log(3, 70), door: pick(DOORS), denied: 0 }))
  .sort((a, b) => b.n - a.n);
visitors[3].denied = 3;            // one that was also turned away at another port
// Turned away because of where they come from (the gateway's region blocking; seen in the traffic log).
const region = Array.from({ length: 14 }, () => ({ ip: fresh('203.0.113.', 1, 120), cc: pick(CC), n: log(2, 120) }));
// Turned away by the firewall's last rule (seen in the firewall log, which carries no country).
const PROBED = [23, 22, 445, 3389, 80, 8080, 5900, 443, 1433, 6379, 5060, 8443];
const protoOf = port => (port === 5060 ? 'UDP' : 'TCP');
const fw = Array.from({ length: 34 }, () => ({ ip: fresh('203.0.113.', 121, 254), cc: '', n: log(1, 40) }));
for (const r of region.slice(0, 4)) fw.push({ ip: r.ip, cc: r.cc, n: log(2, 30), both: true });      // four known to both logs

const ago = (lo, hi) => NOW - int(lo, hi);
const wanted = new Map();
for (const r of region) wanted.set(r.ip, { ip: r.ip, cc: r.cc, n: r.n, last: ago(120, 80000), by: 'region' });
for (const r of fw) {
  const w = wanted.get(r.ip);
  if (w) { w.n += r.n; w.by = 'both'; } else wanted.set(r.ip, { ip: r.ip, cc: r.cc, n: r.n, last: ago(5, 80000), by: 'fw' });
}
const nToday = ip => wanted.get(ip)?.n || 0;
const ports = PROBED.map(port => ({ port, n: log(6, 240) })).sort((a, b) => b.n - a.n).slice(0, 8);

// The traffic log's last hour, newest first: who was let in and who was turned away by region.
const events = [];
for (let i = 0; i < 9; i++) {
  const v = pick(visitors);
  const e = { t: ago(90, 3500), ip: v.ip, cc: v.cc, p: v.door.port, pr: 'TCP', a: 'a', to: v.door.name, n: v.n };
  if (i === 2 || i === 6) e.r = 'medium';
  events.push(e);
}
for (let i = 0; i < 13; i++) {
  const r = pick(region);
  const p = pick(PROBED);
  events.push({ t: ago(90, 3500), ip: r.ip, cc: r.cc, p, pr: protoOf(p), a: 'b', to: gw.n, n: nToday(r.ip) });
}
events.sort((a, b) => b.t - a.t);

// The firewall log's last hour, sampled, newest first. "k" packets counted as one entry, to "np" ports.
const recent = [];
for (let i = 0; i < 37; i++) {
  const r = pick(fw);
  const p = pick(PROBED);
  const e = { t: ago(4, 3550), ip: r.ip, p, pr: protoOf(p), a: 'b', n: nToday(r.ip) };
  if (r.cc) e.cc = r.cc;
  recent.push(e);
}
const burst = { ip: fresh('203.0.113.', 121, 254), k: 64, np: 57 };
wanted.set(burst.ip, { ip: burst.ip, cc: '', n: burst.k + 3, last: NOW - 700, by: 'fw' });
recent.push({ t: NOW - 700, ip: burst.ip, p: 40000 + int(0, 900), pr: 'UDP', a: 'b', n: burst.k + 3, k: burst.k, np: burst.np });
recent.push({ t: ago(100, 3000), ip: fw[0].ip, p: 22, pr: 'TCP', a: 'b', n: nToday(fw[0].ip) + 9, k: 9, np: 1 });
recent.push({ t: ago(100, 3000), ip: fw[1].ip, p: 23, pr: 'TCP', a: 'b', n: nToday(fw[1].ip) + 6, k: 6, np: 3 });
recent.sort((a, b) => b.t - a.t);

const blockedRegion = sum(region, r => r.n) + int(40, 160);         // plus callers outside the top lists
const blockedFw = sum(fw, r => r.n) + burst.k + int(300, 900);
const allowed = sum(visitors, v => v.n) + int(10, 60);
const edge = {
  schema: 3, updated: NOW, flow_updated: NOW - 60, minutes: 60, hours: 24,
  since: NOW - 12 * 86400, blind: 0,
  live: { ok: true, down: false, rx_age: 2, v: '2.2.0', drops: 0 },
  cum: { b: int(30000, 60000), a: int(1200, 2600) },
  stats: {
    blocked: blockedFw + blockedRegion, blocked_fw: blockedFw, blocked_region: blockedRegion,
    blocked_1h: sum(recent, e => e.k || 1) + events.filter(e => e.a === 'b').length,
    ips: wanted.size + int(90, 220), allowed, unlisted: 0, flow_age: 60, flow_stale: false, flow_capped: false,
  },
  wanted: [...wanted.values()].sort((a, b) => b.n - a.n).slice(0, 8),
  ports,
  admitted: visitors.map(v => ({ ip: v.ip, cc: v.cc, n: v.n, denied: v.denied, to: v.door.name })),
  events,
  recent,
};

// ---- the traffic picture --------------------------------------------------------------------
const groups = HOUSE.map(([g]) => {
  const mine = devices.filter(d => d.group === g).sort(byBytes);
  const nets = {};
  for (const d of mine) nets[d.net] = (nets[d.net] || 0) + 1;
  return {
    g, clients: mine.length, bytes_in: sum(mine, d => d.in), bytes_out: sum(mine, d => d.out), flows: sum(mine, d => d.flows),
    rin: sum(mine, d => d.rin), rout: sum(mine, d => d.rout),
    devs: mine.slice(0, 5).map(d => ({ n: d.n, ip: d.ip, out: d.out, in: d.in, flows: d.flows, cat: '', net: d.net, top: d.top })),
    net: Object.entries(nets).sort((a, b) => b[1] - a[1])[0][0],
    sub: mine.length > 1 ? 'busiest: ' + mine[0].n : '',
  };
}).sort((a, b) => (b.bytes_in + b.bytes_out) - (a.bytes_in + a.bytes_out));

const bytesIn = sum(devices, d => d.in) + gw.in, bytesOut = sum(devices, d => d.out) + gw.out;
const flowCount = sum(devices, d => d.flows) + gw.flows;
const destinations = [...dests.entries()].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 8).map(([h, d]) => ({
  h, ip: HOSTS[h][0], cc: HOSTS[h][1], bytes: d.bytes, flows: d.flows, devs: d.devs.size, svc: HOSTS[h][2], risk: '', blocked: 0,
}));
// By country: what went to the named places, and the long tail of everything else shared out.
const byCc = new Map();
const toCc = (cc, bytes, flows) => { const c = byCc.get(cc) || { cc, bytes: 0, flows: 0, in: 0, out: 0 }; c.bytes += Math.round(bytes); c.flows += Math.round(flows); byCc.set(cc, c); };
let named = 0, namedFlows = 0;
for (const [h, d] of dests) { toCc(HOSTS[h][1], d.bytes, d.flows); named += d.bytes; namedFlows += d.flows; }
const tail = Math.max(0, bytesIn + bytesOut - named), tailFlows = Math.max(0, flowCount - namedFlows);
for (const [cc, share] of [['US', 0.58], ['IE', 0.14], ['NL', 0.1], ['DE', 0.07], ['GB', 0.05], ['FR', 0.03], ['SG', 0.02], ['?', 0.01]]) toCc(cc, tail * share, tailFlows * share);
for (const c of byCc.values()) { c.out = Math.round(c.flows * 0.93); c.in = 0; }
for (const v of [...visitors, ...region]) { const c = byCc.get(v.cc); if (c) c.in += v.n; }

const inbound = [
  ...region.map(r => ({ ip: r.ip, cc: r.cc, h: '', port: pick(PROBED), to: gw.n, flows: r.n, bytes: 0, act: 'blocked' })),
  ...visitors.map(v => ({ ip: v.ip, cc: v.cc, h: '', port: v.door.port, to: gw.n, flows: v.n, bytes: v.n * int(4000, 9000), act: 'allowed' })),
].sort((a, b) => b.flows - a.flows).slice(0, 6);

// The newest connections, newest first.
const talkers = devices.filter(d => ['server', 'pc', 'phone', 'tv', 'console', 'speaker'].includes(d.kind));
const latest = [];
for (let i = 0; i < 11; i++) {
  const d = pick(talkers);
  const dns = i === 3 || i === 8;
  const host = dns ? 'dns.example' : (rnd() < 0.7 ? d.top : 'updates.example');
  const [rip, cc, svc] = HOSTS[host];
  latest.push({
    t: NOW - 61 - i * int(1, 3), dir: 'out', dev: d.n, dip: d.ip, rip, host: dns ? '' : host, cc, svc, proto: dns ? 'UDP' : 'TCP', port: dns ? 53 : 443,
    up: dns ? int(60, 110) : log(900, 12000), down: dns ? int(120, 700) : log(1400, 110000), pk: dns ? int(2, 4) : int(9, 150), dur: int(1, 180),
    act: 'allowed', risk: 'low', pol: 'Allow All Traffic',
  });
}
const guest = visitors[0], door = guest.door, target = devices.find(d => d.n === door.dev);
latest.push({ t: NOW - 64, dir: 'in', dev: target.n, dip: target.ip, rip: guest.ip, host: '', cc: guest.cc, svc: '', proto: 'TCP', port: door.port,
  up: log(2000, 30000), down: log(900, 9000), pk: int(12, 90), dur: int(5, 240), act: 'allowed', risk: 'low', pol: door.name });
latest.sort((a, b) => b.t - a.t);

const rateIn = sum(devices, d => d.rin), rateOut = sum(devices, d => d.rout);
const summary = {
  updated: NOW - 60, hours: 24, flows: flowCount, local: int(8000, 20000), blocked: blockedRegion,
  bytes_in: bytesIn, bytes_out: bytesOut, devices: KNOWN_DEVICES, online: devices.length, destinations: int(1400, 2200), capped: false,
  gateway: { name: GATEWAY.name, model: GATEWAY.model, rules: 18, ips: 'on' },
  wan: [{ name: 'Internet', up: true, bytes_in: bytesIn, bytes_out: bytesOut, flows: flowCount, isp: 'Example Broadband', rate_in: rateIn, rate_out: rateOut }],
  networks: NETS.map(n => { const mine = devices.filter(d => d.net === n.name); return { name: n.name, kind: n.kind, clients: mine.length, bytes_in: sum(mine, d => d.in), bytes_out: sum(mine, d => d.out) }; }),
  doors: DOORS.map(d => ({ name: d.name, port: String(d.port), proto: d.proto, to: `${d.dev}:${d.inner}`, hits: sum(visitors.filter(v => v.door === d), v => v.n) })),
  rate_in: rateIn, rate_out: rateOut,
};
const flows = {
  state: bytesIn + bytesOut, summary, groups,
  devices: [...devices, gw].sort(byBytes).slice(0, 8).map(d => ({ n: d.n, ip: d.ip, out: d.out, in: d.in, flows: d.flows, top: d.top })),
  destinations,
  countries: [...byCc.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 8),
  inbound,
  recent: latest,
};

const here = fileURLToPath(new URL('.', import.meta.url));
writeFileSync(here + 'flows.json', JSON.stringify(flows) + '\n');
writeFileSync(here + 'edge.json', JSON.stringify(edge) + '\n');
console.log(`sample data written: ${devices.length} devices, ${dests.size} places, ${events.length} traffic-log entries, ${recent.length} firewall-log entries`);
