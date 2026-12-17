// Where the Flow card's numbers come from, and how they are checked before use.
//
// The full picture is the day's flows, kept in a database on the server. The card asks one
// question at a time ("this device, towards that site, last hour") through a Home Assistant
// command, shell_command.netsec_veins, which runs netsec_veins.py and hands back its answer.
// That command only exists once Home Assistant has been restarted with it in the
// configuration. Until then, and whenever it fails, the card falls back to what the sensor
// sensor.network_flows already carries: the groups, their five busiest devices and the top
// lists. Shallow, but never empty.
import { text, numb, whole, objs, obj } from './lib.js';

// An id is only ever sent back to the server when it has the shape the server itself gave it.
// Inside the house: a network, a group on a network, a device. Outside: a country, an
// application, a site, a host, an address; up to five of them, each narrowing the one before.
const ONE = '(c:([A-Za-z]{2}|\\?)|p:\\d{1,9}|s:[A-Za-z0-9._:\\-]{1,120}|h:[A-Za-z0-9._:\\-]{1,160}|a:[0-9A-Fa-f.:]{2,45})';
export const ID_IN = /^(all|n\d{1,6}|g\d{1,6}\.\d{1,6}|d\d{1,9})$/;
export const ID_OUT_ONE = new RegExp(`^${ONE}$`);
export const ID_OUT = new RegExp(`^(all|${ONE}(,${ONE}){0,4})$`);
const OPTS = /^conns=\d{1,3}( dir=(in|out))?( more=\d{1,5})?( q=[A-Za-z0-9._\-]{1,40})?$/;
const MAX_ANSWER = 600000;       // characters; a real answer is 5 to 40 thousand

export class NoDetail extends Error {}

export function hasDetail(hass) {
  return !!(hass && hass.services && hass.services.shell_command && hass.services.shell_command.netsec_veins);
}

async function call(hass, span, inside, outside, opts) {
  const r = await hass.connection.sendMessagePromise({
    type: 'call_service', domain: 'shell_command', service: 'netsec_veins',
    service_data: { span: span === 1 ? '1' : '24', inside, outside, opts }, return_response: true,
  });
  const res = r && r.response;
  if (!res || typeof res.stdout !== 'string' || res.stdout.length > MAX_ANSWER) throw new Error('no usable answer from the server');
  let j;
  try { j = JSON.parse(res.stdout); } catch { throw new Error('the server\'s answer could not be read'); }
  if (!j || typeof j !== 'object' || j.error || res.returncode !== 0) throw new Error(text(j && j.error, 160) || 'the server could not answer');
  return j;
}

// o: { conns, dir, more, q }
export async function ask(hass, span, inside, outside, o = {}) {
  if (!hasDetail(hass)) throw new NoDetail('the detail command is not loaded');
  const opts = `conns=${Math.round(numb(o.conns, 0, 200, 60))}${o.dir === 'in' || o.dir === 'out' ? ' dir=' + o.dir : ''}${o.more > 0 ? ' more=' + Math.round(o.more) : ''}${o.q ? ' q=' + o.q : ''}`;
  if (!ID_IN.test(inside) || !ID_OUT.test(outside) || !OPTS.test(opts)) throw new Error('not a question the server answers');
  return cleanView(await call(hass, span, inside, outside, opts));
}

// Who owns an address. Runs only on a click: the server asks DNS and the public address registry.
export async function askWho(hass, ip) {
  if (!hasDetail(hass)) throw new NoDetail('the detail command is not loaded');
  if (!ID_OUT_ONE.test('a:' + ip)) throw new Error('not an address');
  const j = await call(hass, 24, 'who', 'a:' + ip, '');
  return cleanWho(j.who);
}

// ---- checking an answer ---------------------------------------------------------------------
const stat = r => ({ up: whole(r.up), down: whole(r.down), n: whole(r.n), blk: whole(r.blk) });

export function cleanWho(w) {
  w = obj(w);
  const o = { ptr: text(w.ptr, 200), name: text(w.name, 120), org: text(w.org, 120), range: text(w.range, 100), country: text(w.country, 4), source: text(w.source, 60), t: numb(w.t, 0, 4e10), kept: w.kept === true, error: text(w.error, 120) };
  return o.ptr || o.name || o.org || o.range || o.error || o.t ? o : null;
}

function inRow(r) {
  const id = text(r.id, 40);
  if (!ID_IN.test(id) || id === 'all') return null;
  const kind = id[0] === 'n' ? 'net' : id[0] === 'g' ? 'grp' : 'dev';
  const o = { ...stat(r), id, kind, dim: 'in', label: text(r.label, 80) || '?', sub: text(r.sub, 60), devs: whole(r.devs, 1e5), on: whole(r.on, 1e5), rin: whole(r.rin), rout: whole(r.rout) };
  if (kind === 'dev') { o.ip = text(r.ip, 64); o.cat = text(r.cat, 60); o.top = text(r.top, 160); o.on = r.on ? 1 : 0; }
  if (kind === 'grp') {
    o.busy = text(r.busy, 80);
    const only = obj(r.only), oid = text(only.id, 20);
    if (/^d\d{1,9}$/.test(oid)) o.only = { id: oid, label: text(only.label, 80) || '?', ip: text(only.ip, 64) };
    o.m = (Array.isArray(r.m) ? r.m : []).slice(0, 300).map(x => (Array.isArray(x) ? [text(x[0], 80), text(x[1], 64)] : null)).filter(Boolean);
  }
  if (kind === 'net') o.groups = objs(r.groups, 40).map(inRow).filter(g => g && g.kind === 'grp');
  return o;
}

const OUT_KINDS = ['site', 'host', 'addr', 'cc', 'app'];
function outRow(r) {
  const kind = OUT_KINDS.includes(r.kind) ? r.kind : null;
  if (!kind) return null;
  const id = text(r.id, 170);
  const o = { ...stat(r), kind, dim: 'out', label: text(r.label, 160) || '?', cc: text(r.cc, 4), hosts: whole(r.hosts, 1e6), devs: whole(r.devs, 1e5), top: text(r.top, 80),
    app: text(r.app, 80), who: text(r.who, 60), last: numb(r.last, 0, 4e10) };
  if (ID_OUT_ONE.test(id)) o.id = id;       // without an id the row is shown but cannot be opened
  return o;
}

const more = m => { m = obj(m); return m.count ? { count: whole(m.count, 1e7), up: whole(m.up), down: whole(m.down), n: whole(m.n) } : null; };

function conn(r) {
  const t = numb(r.t, 0, 4e10, NaN);
  if (!Number.isFinite(t)) return null;
  const did = text(r.did, 20), key = text(r.key, 170), rip = text(r.rip, 64);
  return {
    t, dev: text(r.dev, 80) || '?', did: /^d\d{1,9}$/.test(did) ? did : '', host: text(r.host, 200), hid: key && ID_OUT_ONE.test('h:' + key) ? 'h:' + key : '',
    rip, aid: rip && ID_OUT_ONE.test('a:' + rip) ? 'a:' + rip : '', cc: text(r.cc, 4), svc: text(r.svc, 40), proto: text(r.proto, 12), port: whole(r.port, 65535),
    up: whole(r.up), down: whole(r.down), dur: whole(r.dur, 1e8), act: r.act === 'blocked' ? 'blocked' : 'allowed',
    risk: ['medium', 'high'].includes(r.risk) ? r.risk : 'low', pol: text(r.pol, 80), dir: r.dir === 'in' ? 'in' : 'out', pk: whole(r.pk), app: text(r.app, 80),
  };
}

function ref(p, dim) {
  p = obj(p);
  const id = text(p.id, 170);
  return id && (dim === 'in' ? ID_IN.test(id) : ID_OUT_ONE.test(id)) ? { id, label: text(p.label, 160) } : null;
}

function meIn(m) {
  m = obj(m);
  const id = text(m.id, 40);
  const o = { kind: text(m.kind, 8) || 'all', id: ID_IN.test(id) ? id : 'all', label: text(m.label, 160), sub: text(m.sub, 60), ip: text(m.ip, 64), cat: text(m.cat, 60), on: m.on ? 1 : 0, rin: whole(m.rin), rout: whole(m.rout), gw: m.gw ? 1 : 0 };
  for (const k of ['grp', 'net']) { const r = ref(m[k], 'in'); if (r) o[k] = r; }
  return o;
}

function meOut(m) {
  m = obj(m);
  const id = text(m.id, 170);
  const o = { kind: text(m.kind, 8) || 'all', id: ID_OUT_ONE.test(id) ? id : 'all', label: text(m.label, 160), app: text(m.app, 80) };
  for (const k of ['site', 'host']) { const r = ref(m[k], 'out'); if (r) o[k] = r; }
  if (m.end && typeof m.end === 'object') {
    const e = m.end;
    o.end = { ip: text(e.ip, 64), cc: text(e.cc, 4), first: numb(e.first, 0, 4e10), last: numb(e.last, 0, 4e10), devices: whole(e.devices, 1e5), public: e.public === true,
      names: (Array.isArray(e.names) ? e.names : []).slice(0, 8).map(x => text(x, 200)).filter(Boolean),
      apps: (Array.isArray(e.apps) ? e.apps : []).slice(0, 6).map(x => text(x, 80)).filter(Boolean),
      ports: objs(e.ports, 6).map(p => ({ port: whole(p.port, 65535), proto: text(p.proto, 12), svc: text(p.svc, 40), n: whole(p.n) })),
      who: e.who ? cleanWho(e.who) : null };
  }
  return o;
}

export function cleanSummary(s) {
  s = obj(s);
  const gw = obj(s.gateway);
  return {
    updated: numb(s.updated, 0, 4e10), hours: numb(s.hours, 1, 48, 24), flows: whole(s.flows), blocked: whole(s.blocked), capped: s.capped === true,
    bytes_in: whole(s.bytes_in), bytes_out: whole(s.bytes_out), online: whole(s.online, 1e5), devices: whole(s.devices, 1e5), destinations: whole(s.destinations, 1e7),
    rate_in: s.rate_in == null ? null : whole(s.rate_in), rate_out: s.rate_out == null ? null : whole(s.rate_out),
    gateway: { name: text(gw.name, 60), model: text(gw.model, 40), rules: whole(gw.rules, 1e6), ips: text(gw.ips, 20), honeypot: text(gw.honeypot, 64) },
    wan: objs(s.wan, 4).map(w => ({ name: text(w.name, 60) || 'Internet', up: w.up !== false, isp: text(w.isp, 60), bytes_in: whole(w.bytes_in), bytes_out: whole(w.bytes_out), flows: whole(w.flows) })),
    networks: objs(s.networks, 12).map(n => ({ name: text(n.name, 60), kind: text(n.kind, 20), clients: whole(n.clients, 1e5), bytes_in: whole(n.bytes_in), bytes_out: whole(n.bytes_out) })),
    doors: objs(s.doors, 40).map(d => ({ name: text(d.name, 60), port: text(d.port, 12), proto: text(d.proto, 12), to: text(d.to, 80), hits: whole(d.hits) })),
  };
}

export function cleanView(j) {
  const fan = ['root', 'in', 'out', 'leaf'].includes(j.fan) ? j.fan : 'in';
  const v = {
    updated: numb(j.updated, 0, 4e10), now: numb(j.now, 0, 4e10), span: Number(j.span) === 1 ? 1 : 24, fan, more: whole(j.more, 1e5),
    in: meIn(j.in), out: meOut(j.out), tot: stat(obj(j.tot)),
    ins: objs(j.ins, 80).map(inRow).filter(Boolean), insMore: more(j.ins_more),
    outs: objs(j.outs, 80).map(outRow).filter(Boolean), outsMore: more(j.outs_more), outsKind: ['site', 'host', 'addr', 'end'].includes(j.outs_kind) ? j.outs_kind : 'site',
    ccs: objs(j.ccs, 20).map(outRow).filter(r => r && r.kind === 'cc'), ccsMore: more(j.ccs_more),
    apps: objs(j.apps, 20).map(outRow).filter(r => r && r.kind === 'app'), appsMore: more(j.apps_more),
    conns: objs(j.conns, 220).map(conn).filter(Boolean), skip: whole(j.skip, 1e6), shallow: false,
  };
  if (fan === 'root') {
    v.nets = objs(j.nets, 16).map(inRow).filter(n => n && n.kind === 'net');
    v.sum = cleanSummary(j.sum);
    v.inb = objs(j.inb, 60).map(r => ({ ip: text(r.ip, 64), cc: text(r.cc, 4), host: text(r.host, 200), port: whole(r.port, 65535), to: text(r.to, 80), n: whole(r.n), bytes: whole(r.bytes), blk: whole(r.blk), last: numb(r.last, 0, 4e10) }));
    const t = obj(j.turned);
    v.turned = { n: whole(t.n), ips: whole(t.ips) };
  }
  return v;
}

// ---- without the database: the sensor alone ---------------------------------------------------
// Ids made here start with "f" and never leave the card.
export function sensorView(attrs, inside) {
  const a = obj(attrs), s = cleanSummary(a.summary);
  const groups = objs(a.groups, 16).map((g, i) => ({
    id: 'fg' + i, kind: 'grp', dim: 'in', local: true, label: text(g.g, 80) || '?', sub: text(g.sub, 60), net: text(g.net, 60),
    devs: whole(g.clients, 1e5), on: whole(g.clients, 1e5), up: whole(g.bytes_out), down: whole(g.bytes_in), n: whole(g.flows), blk: 0, rin: whole(g.rin), rout: whole(g.rout), busy: '',
    m: objs(g.devs, 10).map(d => [text(d.n, 80), text(d.ip, 64)]),
    list: objs(g.devs, 10).map((d, k) => ({ id: 'fd' + i + '.' + k, kind: 'dev', dim: 'in', local: true, label: text(d.n, 80) || '?', ip: text(d.ip, 64), cat: text(d.cat, 60), top: text(d.top, 160),
      on: 1, up: whole(d.out), down: whole(d.in), n: whole(d.flows), blk: 0, rin: 0, rout: 0, devs: 0, sub: '' })),
  }));
  const outs = objs(a.destinations, 12).map(d => ({ kind: 'host', dim: 'out', label: text(d.h, 160) || text(d.ip, 64) || '?', cc: text(d.cc, 4), up: 0, down: whole(d.bytes), n: whole(d.flows), blk: whole(d.blocked), hosts: 1, devs: whole(d.devs, 1e5), top: '', app: '', who: '', total: true }));
  const ccs = objs(a.countries, 12).map(c => ({ kind: 'cc', dim: 'out', label: text(c.cc, 4) || '?', cc: text(c.cc, 4), up: 0, down: whole(c.bytes), n: whole(c.flows), blk: 0, hosts: 0, devs: 0, top: '', app: '', who: '', total: true }));
  const conns = objs(a.recent, 30).map(r => conn({ ...r, did: '', key: '', dev: r.dev, host: r.host })).filter(Boolean);
  const base = { updated: s.updated, now: Date.now() / 1000, span: 24, more: 0, shallow: true, out: { kind: 'all', id: 'all', label: '', app: '' }, outs, outsMore: null, outsKind: 'host', ccs, ccsMore: null, apps: [], appsMore: null, conns, skip: 0 };
  const m = /^fg(\d+)$/.exec(inside || '');
  const g = m && groups[Number(m[1])];
  if (g) {
    return { ...base, fan: 'in', in: { kind: 'grp', id: g.id, label: g.label, sub: '' }, tot: { up: g.up, down: g.down, n: g.n, blk: 0 }, ins: g.list, insMore: g.devs > g.list.length ? { count: g.devs - g.list.length, up: 0, down: 0, n: 0, unknown: true } : null, outs: [], ccs: [], conns: [] };
  }
  const lan = s.networks.reduce((best, n) => (!best || n.clients > best.clients ? n : best), null);
  const nets = s.networks.map((n, i) => {
    const mine = groups.filter(x => x.net === n.name || (n === lan && !s.networks.some(o => o.name === x.net)));
    return { id: 'fn' + i, kind: 'net', dim: 'in', local: true, label: n.name || '?', sub: n.kind, groups: mine, devs: n.clients, on: n.clients, up: n.bytes_out, down: n.bytes_in, n: 0, blk: 0, rin: 0, rout: 0 };
  }).sort((x, y) => (y.up + y.down) - (x.up + x.down) || y.devs - x.devs);
  return {
    ...base, fan: 'root', in: { kind: 'all', id: 'all', label: '' }, tot: { up: s.bytes_out, down: s.bytes_in, n: s.flows, blk: s.blocked }, nets, ins: [], insMore: null, sum: s,
    inb: objs(a.inbound, 20).map(r => ({ ip: text(r.ip, 64), cc: text(r.cc, 4), host: text(r.h, 200), port: whole(r.port, 65535), to: text(r.to, 80), n: whole(r.flows), bytes: whole(r.bytes), blk: /block|drop|den|reject/i.test(String(r.act || '')) ? whole(r.flows) : 0, last: 0 })),
    turned: { n: s.blocked, ips: 0 },
  };
}
