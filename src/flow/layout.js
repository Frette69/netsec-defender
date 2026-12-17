// Turns one answer from the server into things to draw: nodes (the heart, junctions, ends of
// vessels) and the vessels between them. Positions are in CSS pixels inside `box`, the part
// of the card that the panels leave free.
//
// Three pictures exist. The whole network ("root"): the outside world on the left, the gateway
// as the heart in the middle, the networks and their groups on the right. A followed vessel
// ("focus"): the thing you clicked becomes the trunk on the left and what is inside it
// branches out to the right. And the end of a vessel ("pair"): one device and one address,
// with nothing left to open but the single connections. A node keeps its id from one picture
// to the next, so the scene can glide from one to the other instead of jumping.
import { bytes, clamp, count, country, lerp, plural, siteName } from './lib.js';

const vol = r => (r ? r.up + r.down : 0);
const sumOf = (rows, k) => rows.reduce((a, r) => a + (r[k] || 0), 0);

// The vessels that fit, and one "more" vessel for the rest.
function fit(rows, extra, room) {
  if (rows.length <= room && !extra) return { show: rows, rest: null };
  const show = rows.slice(0, Math.max(1, room - 1)), tail = rows.slice(show.length);
  const rest = { count: tail.length + (extra ? extra.count : 0), up: sumOf(tail, 'up') + (extra ? extra.up : 0), down: sumOf(tail, 'down') + (extra ? extra.down : 0), n: sumOf(tail, 'n') + (extra ? extra.n : 0), unknown: !!(extra && extra.unknown) };
  return { show, rest: rest.count > 0 ? rest : null };
}

const spread = (i, n, y0, h) => y0 + (i + 0.5) * h / Math.max(1, n);

export function describe(r) {
  if (r.kind === 'net') return { label: r.label, sub: [plural(r.devs, 'device'), vol(r) ? bytes(vol(r)) : 'idle'].join(' · ') };
  if (r.kind === 'grp') {
    if (r.only) return { label: r.only.label, sub: [r.label, bytes(vol(r))].join(' · ') };
    return { label: r.label, sub: [plural(r.devs, 'device'), bytes(vol(r))].join(' · ') };
  }
  if (r.kind === 'dev') return { label: r.label, sub: [r.on ? '' : 'offline', r.ip, bytes(vol(r))].filter(Boolean).join(' · ') };
  // a place: what it is (its owner if looked up, else the app the gateway recognised, else a known name), then how much
  if (r.kind === 'site') return { label: r.label, sub: [r.who || siteName(r.label) || r.app, bytes(vol(r)), r.hosts > 1 ? r.hosts + ' hosts' : ''].filter(Boolean).join(' · ') };
  if (r.kind === 'host') return { label: r.label, sub: [r.who || r.app, r.cc, bytes(vol(r)), plural(r.n, 'connection')].filter(Boolean).join(' · ') };
  if (r.kind === 'addr') return { label: r.label, sub: [r.who || r.app, r.cc, bytes(vol(r)), plural(r.n, 'connection')].filter(Boolean).join(' · ') };
  if (r.kind === 'app') return { label: r.label, sub: [bytes(vol(r)), plural(r.n, 'connection')].join(' · ') };
  if (r.kind === 'cc') return { label: country(r.label), sub: [r.label === '?' ? '' : r.label, bytes(vol(r))].filter(Boolean).join(' · ') };
  return { label: r.label || '?', sub: '' };
}

// What a click on a row does: follow it on its own side (inside or outside).
export function targetOf(r) {
  if (r.kind === 'grp' && r.only && !r.local) return { dim: 'in', id: r.only.id, label: r.only.label, kind: 'dev' };
  if (!r.id) return null;
  return { dim: r.dim, id: r.id, label: r.kind === 'cc' ? country(r.label) : r.label, kind: r.kind, local: !!r.local };
}

const NOUN = { site: 'places', host: 'hosts', addr: 'addresses', app: 'apps', cc: 'countries', grp: 'groups', dev: 'devices' };

function leaf(r, x, y, side, mw) {
  const d = describe(r);
  return { id: r.id || (r.kind + ':' + r.label), kind: 'leaf', x, y, r: 6, side, mw, label: d.label, sub: d.sub, up: r.up, down: r.down, blk: r.blk, off: r.kind === 'dev' && !r.on, target: targetOf(r), row: r };
}

// The vessel that stands for everything that did not fit. Where the server can page through
// the rest, a click follows it: it becomes the trunk and the next biggest branch out of it.
function moreLeaf(dim, rest, x, y, side, noun, mw, skip) {
  const label = rest.unknown ? `${count(rest.count)} more` : `${count(rest.count)} more ${noun}`;
  const id = `more:${dim}:${skip == null ? 'list' : skip}`;
  return { id, kind: 'more', x, y, r: 5, side, mw, label, sub: rest.unknown ? 'not listed without the flow database' : bytes(rest.up + rest.down), up: rest.up, down: rest.down, blk: 0,
    target: skip == null ? { list: dim } : { more: dim, skip, label, nid: id } };
}

export function layout(view, box, opt = {}) {
  return view.fan === 'root' ? root(view, box, opt) : view.fan === 'leaf' ? pair(view, box, opt) : focus(view, box, opt);
}

// ---- the whole network ----------------------------------------------------------------------
function root(view, box, opt) {
  const nodes = [], links = [];
  const cy = box.y + box.h / 2;
  const labL = clamp(box.w * 0.18, 92, 180), labR = clamp(box.w * 0.21, 104, 210);
  const xL = box.x + labL, xR = box.x + box.w - labR;
  // On a phone there is no room for the two junctions: the vessels run straight into the heart.
  const compact = !!opt.compact;
  const R = compact ? 20 : clamp(box.h * 0.085, 24, 42);
  const xHeart = lerp(xL, xR, compact ? 0.5 : 0.47), xHubL = compact ? xHeart - R * 0.8 : lerp(xL, xHeart, 0.5), xHubR = compact ? xHeart + R * 0.8 : lerp(xHeart, xR, 0.4);
  const room = clamp(Math.floor(box.h / 46), 3, 9);
  const total = Math.max(1, vol(view.tot));
  const wMax = clamp(box.h * 0.06, 14, 28);
  const W = b => (b > 0 ? 2.5 + (wMax - 2.5) * Math.sqrt(Math.min(1, b / total)) : 0);
  const s = view.sum || { gateway: {}, wan: [] };

  // outside: sites, apps or countries on the left, joined into the line that comes in from the internet
  const by = opt.by === 'cc' || opt.by === 'app' ? opt.by : 'site';
  const outs = fit(by === 'cc' ? view.ccs : by === 'app' ? view.apps : view.outs, by === 'cc' ? view.ccsMore : by === 'app' ? view.appsMore : view.outsMore, room);
  const nL = outs.show.length + (outs.rest ? 1 : 0);
  outs.show.forEach((r, i) => {
    const n = leaf(r, xL, spread(i, nL, box.y, box.h), 'l', labL - 20);
    nodes.push(n);
    links.push({ id: 'L' + n.id, a: n.id, b: 'internet', w: W(vol(r)), up: r.up, down: r.down, inEnd: 'b', target: n.id, flat: !!r.total });
  });
  if (outs.rest) {
    // only the list of places can be paged through on the server; apps and countries are short lists, shown whole in the panel
    const n = moreLeaf('out', outs.rest, xL, spread(nL - 1, nL, box.y, box.h), 'l', NOUN[by], labL - 20, by === 'site' && !view.shallow ? outs.show.length : null);
    nodes.push(n);
    links.push({ id: 'L' + n.id, a: n.id, b: 'internet', w: W(vol(outs.rest)), up: outs.rest.up, down: outs.rest.down, inEnd: 'b', target: n.id });
  }
  const wans = s.wan.length ? s.wan : [{ name: 'Internet', up: true }];
  const live = wans.filter(w => w.up && (w.bytes_in || w.bytes_out)), spare = wans.filter(w => !live.includes(w));
  if (compact) nodes.push({ id: 'internet', kind: 'hidden', x: xHubL, y: cy, r: 0, side: 't', label: '', sub: '', target: null });
  else {
    nodes.push({ id: 'internet', kind: 'hub', x: xHubL, y: cy, r: 9, side: 't', label: 'Internet',
      sub: [(live.length ? live : wans.slice(0, 1)).map(w => w.name).join(' + '), ...spare.map(w => w.name + (w.up ? ', standby' : ', down'))].filter(Boolean).join(' · '), target: { popup: 'internet' } });
    links.push({ id: 'Lwan', a: 'internet', b: 'heart', w: W(total), up: view.tot.up, down: view.tot.down, inEnd: 'b', target: 'internet' });
  }
  const gw = s.gateway || {};
  nodes.push({ id: 'heart', kind: 'heart', x: xHeart, y: cy, r: R, side: 'b', label: gw.name || 'Gateway', mw: compact ? xR - xL - 20 : 0,
    sub: compact ? '' : [gw.rules ? gw.rules + ' rules' : '', gw.ips ? 'IPS ' + gw.ips : ''].filter(Boolean).join(' · ') || gw.model || '', target: { popup: 'gateway' } });

  // inside: every network; the groups of each one after it
  const nets = view.nets || [];
  const busy = nets.filter(n => n.groups.length), idle = nets.filter(n => !n.groups.length);
  const allGroups = busy.flatMap(n => n.groups.map(g => ({ g, n })));
  const ins = fit(allGroups.map(x => x.g), null, room);
  const shown = new Set(ins.show);
  const nR = ins.show.length + (ins.rest ? 1 : 0);
  const idleH = Math.min(idle.length * 24, box.h * 0.3);
  const bandH = busy.length ? box.h : 0;
  let slot = 0;
  busy.forEach(n => {
    const mine = n.groups.filter(g => shown.has(g));
    if (!mine.length) return;
    const ys = mine.map(() => spread(slot++, nR, box.y, bandH));
    const hubY = clamp(ys.reduce((a, b) => a + b, 0) / ys.length, box.y + 30, box.y + box.h - 30 - idleH);
    const d = describe(n);
    if (compact) nodes.push({ id: n.id, kind: 'hidden', x: xHubR, y: cy, r: 0, side: 't', label: '', sub: '', target: null });
    else {
      nodes.push({ id: n.id, kind: 'hub', x: xHubR, y: hubY, r: 8, side: 't', label: d.label, sub: d.sub, up: n.up, down: n.down, blk: n.blk, target: targetOf(n) });
      links.push({ id: 'L' + n.id, a: 'heart', b: n.id, w: W(vol(n)), up: n.up, down: n.down, inEnd: 'b', target: n.id });
    }
    mine.forEach((g, i) => {
      const lf = leaf(g, xR, ys[i], 'r', labR - 22);
      lf.gid = g.id;
      nodes.push(lf);
      links.push({ id: 'L' + lf.id, a: n.id, b: lf.id, w: W(vol(g)), up: g.up, down: g.down, inEnd: 'b', target: lf.id, dashed: !vol(g) });
    });
  });
  if (ins.rest) {
    const hub = busy.length ? busy[busy.length - 1].id : 'heart';
    const n = moreLeaf('in', ins.rest, xR, spread(nR - 1, nR, box.y, bandH), 'r', 'groups', labR - 22, null);
    nodes.push(n);
    links.push({ id: 'L' + n.id, a: nodes.some(x => x.id === hub) ? hub : 'heart', b: n.id, w: W(vol(ins.rest)), up: ins.rest.up, down: ins.rest.down, inEnd: 'b', target: n.id });
  }
  // networks with nothing on them: short dashed stubs under the heart, so you can see they exist
  (compact ? [] : idle.slice(0, 5)).forEach((n, j) => {
    const y = Math.min(box.y + box.h - 10, cy + R + 50 + j * 21);
    nodes.push({ id: n.id, kind: 'idle', x: xHubR + 4, y, r: 4, side: 'r', label: `${n.label} · ${n.devs ? plural(n.devs, 'device') + ', idle' : 'no devices'}`, sub: '', small: true, target: n.devs ? targetOf(n) : null });
    links.push({ id: 'L' + n.id, a: 'heart', b: n.id, w: 0, up: 0, down: 0, inEnd: 'b', dashed: true, target: n.id });
  });
  return { mode: 'root', nodes, links, trunk: null };
}

// ---- one vessel, followed ---------------------------------------------------------------------
// What a click on the address at the end of a vessel does: ask who owns it, once, if it is a
// public address nobody has looked up yet. After that it shows what is known.
function endTarget(out) {
  const e = out.end;
  return e && e.public && !e.who ? { who: e.ip } : { popup: 'place' };
}

const outName = o => (o.kind === 'cc' ? country(o.label) : o.label);

function trunkOf(view, opt) {
  // The trunk is the thing clicked last. With both an inside and an outside choice, it is named after both.
  const i = view.in, o = view.out, last = opt.last || {};
  if (last.kind === 'more') return { id: last.nid, label: last.label, ctx: [i.id !== 'all' ? i.label : '', o.id !== 'all' ? outName(o) : ''].filter(Boolean).join(' · '), target: null };
  const out = last.dim === 'out' || i.id === 'all';
  const inName = i.id !== 'all' ? i.label : '', oName = o.id !== 'all' ? outName(o) : '';
  return { id: last.id || (out ? o.id : i.id), label: out ? oName || inName : inName || oName, ctx: inName && oName ? (out ? 'from ' + inName : 'to ' + oName) : '',
    sub: out ? (o.end ? (o.end.who && (o.end.who.org || o.end.who.name)) || '' : o.app || siteName(o.label)) : '', target: out && o.end ? endTarget(o) : { popup: out ? 'place' : 'trunk' } };
}

function focus(view, box, opt) {
  const nodes = [], links = [];
  const cy = box.y + box.h / 2;
  const kidsAre = view.fan;                       // 'in': devices or groups; 'out': sites, hosts, addresses
  const rows = kidsAre === 'in' ? view.ins : view.outs, extra = kidsAre === 'in' ? view.insMore : view.outsMore;
  const room = clamp(Math.floor(box.h / 42), 3, 11);
  const f = fit(rows, extra, room);
  const n = f.show.length + (f.rest ? 1 : 0);
  const xBack = box.x + 22, xTrunk = box.x + clamp(box.w * 0.27, 110, 320), xLeaf = box.x + box.w - clamp(box.w * 0.3, 128, 270);
  const total = Math.max(1, vol(view.tot));
  const wMax = clamp(box.h * 0.055, 12, 26);
  const W = b => (b > 0 ? 2.5 + (wMax - 2.5) * Math.sqrt(Math.min(1, b / total)) : 0);
  const t = trunkOf(view, opt);
  nodes.push({ id: 'heart', kind: 'back', x: xBack, y: cy, r: 13, side: 'b', label: '', sub: '', target: { back: true } });
  nodes.push({ id: t.id, kind: 'trunk', x: xTrunk, y: cy, r: 10, side: 't', label: t.label, mw: Math.min(420, 2 * (xTrunk - box.x) - 12), dom: (opt.last || {}).dim === 'out' && (opt.last || {}).kind !== 'more',
    sub: [t.ctx, t.sub, bytes(vol(view.tot)), plural(view.tot.n, 'connection')].filter(Boolean).join(' · '), up: view.tot.up, down: view.tot.down, blk: view.tot.blk, target: t.target });
  // Towards the house is to the right when the branches are devices, to the left when they are places.
  const inEnd = kidsAre === 'in' ? 'b' : 'a';
  links.push({ id: 'Ltrunk', a: 'heart', b: t.id, w: W(total), up: view.tot.up, down: view.tot.down, inEnd, target: 'heart' });
  const mw = box.x + box.w - xLeaf - 24;
  f.show.forEach((r, i) => {
    const lf = leaf(r, xLeaf, spread(i, n, box.y, box.h), 'r', mw);
    nodes.push(lf);
    links.push({ id: 'L' + lf.id, a: t.id, b: lf.id, w: W(vol(r)), up: r.up, down: r.down, inEnd, target: lf.id, dashed: !vol(r), flat: !!r.total });
  });
  if (f.rest) {
    const noun = NOUN[rows[0] ? rows[0].kind : kidsAre === 'in' ? 'dev' : 'site'] || 'more';
    const m = moreLeaf(kidsAre, f.rest, xLeaf, spread(n - 1, n, box.y, box.h), 'r', noun, mw, view.shallow ? null : (view.more || 0) + f.show.length);
    nodes.push(m);
    links.push({ id: 'L' + m.id, a: t.id, b: m.id, w: W(vol(f.rest)), up: f.rest.up, down: f.rest.down, inEnd, target: m.id, dashed: !vol(f.rest) });
  }
  if (!n) nodes.push({ id: 'none', kind: 'note', x: xLeaf, y: cy, r: 0, side: 'r', label: view.shallow ? 'No more detail yet' : 'Nothing here in this time span', sub: view.shallow ? 'it comes with the flow database' : '', target: null });
  return { mode: 'focus', nodes, links, trunk: t.id };
}

// ---- the end of a vessel: one device and one place ---------------------------------------------
function pair(view, box, opt) {
  const cy = box.y + box.h * 0.44;
  const xBack = box.x + 22, xA = box.x + box.w * 0.3, xB = box.x + box.w * 0.72;
  const i = view.in, o = view.out, e = o.end, last = opt.last || {};
  const wMax = clamp(box.h * 0.055, 12, 26);
  // the node that was clicked keeps its id, so it glides into place; the other one grows in
  const idA = last.dim === 'in' && last.id ? last.id : i.id, idB = last.dim === 'out' && last.id ? last.id : (o.id === idA ? o.id + ':end' : o.id);
  const who = e && e.who ? e.who.org || e.who.name || e.who.ptr : '';
  const nodes = [
    { id: 'heart', kind: 'back', x: xBack, y: cy, r: 13, side: 'b', label: '', sub: '', target: { back: true } },
    { id: idA, kind: 'trunk', x: xA, y: cy, r: 10, side: 't', label: i.label || '?', sub: [i.ip, i.grp ? i.grp.label : ''].filter(Boolean).join(' · '), up: view.tot.up, down: view.tot.down, target: { popup: 'trunk' } },
    { id: idB, kind: 'trunk', x: xB, y: cy, r: 10, side: 't', label: o.label || '?', mw: Math.min(380, 2 * (box.x + box.w - xB) - 20),
      sub: [who || o.app || siteName(o.site ? o.site.label : o.label), e && e.cc ? country(e.cc) : '', e && e.public && !e.who ? 'click to ask who owns it' : ''].filter(Boolean).join(' · '),
      up: view.tot.up, down: view.tot.down, blk: view.tot.blk, target: e ? endTarget(o) : { popup: 'place' } },
    { id: 'pairnote', kind: 'note', x: (xA + xB) / 2, y: cy + wMax, r: 8, side: 'b', label: `in ${bytes(view.tot.down)} · out ${bytes(view.tot.up)}`,
      sub: view.tot.n ? `the end of this vessel: ${plural(view.tot.n, 'connection')}${view.tot.blk ? `, ${count(view.tot.blk)} blocked` : ''}, listed below` : 'no connections in this time span', target: null },
  ];
  const links = [
    { id: 'Ltrunk', a: 'heart', b: idA, w: wMax * 0.8, up: view.tot.up, down: view.tot.down, inEnd: 'b', target: 'heart' },
    { id: 'Lpair', a: idA, b: idB, w: wMax, up: view.tot.up, down: view.tot.down, inEnd: 'a', target: idB },
  ];
  return { mode: 'pair', nodes, links, trunk: idA };
}
