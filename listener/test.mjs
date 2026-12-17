// End-to-end test of the bundled listener, with made-up syslog lines (documentation addresses).
//   node listener/test.mjs listener-dist/listener.cjs
// Starts the listener on test ports (UDP 5599, TCP 5598) with a temporary data folder, sends
// single events, a 102-packet burst, a let-in connection and lines that must be skipped, and
// checks the live batches, the 24-hour record, the diagnostics, and that the record survives
// a restart. Then the hostile cases: a request that cannot be read, a made-up "address", an
// impossible port, an oversized line, a tab that talks, a flood of made-up senders, and a
// crash. Needs Node 22+ (built-in WebSocket and fetch).
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const bundle = path.resolve(process.argv[2] || 'listener-dist/listener.cjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netsec-edge-test-'));
const env = { ...process.env, SYSLOG_PORT: '5599', WS_PORT: '5598', SYSLOG_ALLOW: '127.0.0.1', DATA_DIR: dir, SAVE_SECONDS: '2', TOTALS_SECONDS: '1' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const start = (extra = {}) => {
  const p = spawn(process.execPath, [bundle], { env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', d => process.stdout.write(`  [listener] ${d}`));
  p.stderr.on('data', d => process.stdout.write(`  [listener!] ${d}`));
  return p;
};
const get = async p => (await fetch(`http://127.0.0.1:5598${p}`)).json();
// One raw HTTP request, so the request line and headers can be anything. Returns the status line.
const raw = (requestLine, host = '127.0.0.1:5598') => new Promise(res => {
  const s = net.connect(5598, '127.0.0.1', () => s.write(`${requestLine}\r\nHost: ${host}\r\nConnection: close\r\n\r\n`));
  let d = '';
  s.on('data', x => { d += x; });
  s.on('close', () => res(d.split('\r\n')[0] || '(no reply)'));
  s.on('error', e => res('error ' + e.code));
});
const udp = dgram.createSocket('udp4');
const send = line => new Promise(r => udp.send(line, 5599, '127.0.0.1', r));
const fw = (src, dpt, proto = 'TCP', tag = 'WAN_LOCAL-D-2147483647') =>
  `<13>Dec 16 10:00:00 gw gw [${tag}] DESCR="[WAN_LOCAL]Block All Traffic" IN=eth4 OUT= SRC=${src} DST=198.51.100.1 PROTO=${proto} SPT=40000 DPT=${dpt}`;

let p = start();
try {
  await sleep(900);
  const msgs = [];
  const ws = new WebSocket('ws://127.0.0.1:5598/live');
  ws.onmessage = m => msgs.push(JSON.parse(m.data));
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('websocket failed')); });
  await sleep(200);
  assert.equal(msgs[0]?.type, 'hello', 'first message is hello');
  assert.equal(msgs[0].cb, 0);

  for (let i = 1; i <= 5; i++) await send(fw(`203.0.113.${i}`, [22, 23, 445, 3389, 8080][i - 1]));
  for (let i = 0; i < 102; i++) await send(fw('203.0.113.200', 1000 + (i % 98), 'UDP'));
  await send('<13>Dec 16 10:00:01 gw gw [PREROUTING-DNAT-2] DESCR="PortForward DNAT [Web Server]" IN=eth4 OUT= SRC=198.51.100.50 DST=198.51.100.1 PROTO=TCP SPT=1 DPT=8443');
  await send('<13>Dec 16 10:00:01 gw gw [PREROUTING-DNAT-2] DESCR="PortForward DNAT [Web Server]" IN=br0 OUT= SRC=192.168.1.20 DST=198.51.100.1 PROTO=TCP SPT=1 DPT=8443');
  await send('<30>Dec 16 10:00:01 gw gw dnsmasq-dhcp[1]: DHCPREQUEST(br0) 192.168.1.21');
  await send(fw('203.0.113.9', 80, 'TCP', 'WAN_LOCAL-X-1'));
  await sleep(2600);

  const batches = msgs.filter(m => m.type === 'batch');
  const entries = batches.flatMap(b => b.ev);
  const units = a => entries.filter(e => e.a === a).reduce((s, e) => s + (e.k || 1), 0);
  assert.equal(units('b'), 107, 'every blocked packet is in a batch');
  assert.equal(units('a'), 1);
  const last = batches.at(-1);
  assert.equal(last.cb, 107); assert.equal(last.ca, 1);
  const burst = entries.filter(e => e.ip === '203.0.113.200');
  assert.equal(burst.reduce((s, e) => s + (e.k || 1), 0), 102, 'the burst is complete');
  assert.ok(burst.some(e => e.k > 3 && e.np > 1), 'the burst is grouped into one entry with a packet and port count');
  assert.ok(burst.length <= 6, `the burst is not sent packet by packet (${burst.length} entries)`);
  assert.equal(entries.find(e => e.a === 'a').to, 'Web Server');

  const s = await get('/summary?recent=45&top=12');
  assert.equal(s.cb, 107); assert.equal(s.ca, 1);
  assert.equal(s.blocked24, 107); assert.equal(s.admitted24, 1); assert.equal(s.ips24, 6);
  assert.deepEqual({ ip: s.wanted[0].ip, n: s.wanted[0].n }, { ip: '203.0.113.200', n: 102 });
  assert.ok(s.ports.length >= 5 && s.ports.every(x => Number.isInteger(x.port)));
  assert.ok(s.recent.some(e => e.ip === '203.0.113.200' && e.k > 3), 'the hour sample keeps the burst');
  assert.equal(s.blocked1h, 107);
  const st = await get('/status');
  assert.equal(st.diag.lines, 111); assert.equal(st.diag.events, 108); assert.equal(st.diag.other_lines, 1);
  assert.deepEqual(st.diag.skipped, { private: 1, 'verdict:X': 1 });
  assert.ok(st.last_rx > 0 && st.cb === 107);
  console.log('  live batches, record and diagnostics: ok');

  await sleep(2600);                                    // let the periodic save run
  assert.ok(fs.existsSync(path.join(dir, 'state', 'meta.json')), 'totals saved');
  assert.ok(fs.readdirSync(path.join(dir, 'state')).some(f => /^h\d+\.json$/.test(f)), 'hour file saved');
  ws.close();
  p.kill();
  await sleep(700);
  // Pretend the listener was last heard from 100 seconds ago, as after a slow restart.
  const metaFile = path.join(dir, 'state', 'meta.json');
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  const stoppedAt = Math.floor(Date.now() / 1000) - 100;
  fs.writeFileSync(metaFile, JSON.stringify({ ...meta, saved: stoppedAt, last_rx: stoppedAt }));
  const totalsFile = path.join(dir, 'state', 'totals.json');
  fs.writeFileSync(totalsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(totalsFile, 'utf8')), saved: stoppedAt, last_rx: stoppedAt }));
  p = start({ MAX_TABS: '4', MAX_IPS_TOTAL: '40' });
  await sleep(900);
  const s2 = await get('/summary');
  assert.ok(s2.blind24 >= 100 && s2.blind24 <= 106, `the open gap is reported while nothing has arrived yet (${s2.blind24} s)`);
  assert.equal(s2.cb, 107, 'running total survives a restart'); assert.equal(s2.ca, 1);
  assert.equal(s2.blocked24, 107); assert.equal(s2.since, s.since, 'the record keeps its start time');
  assert.equal(s2.wanted[0].n, 102);
  assert.ok(s2.recent.length > 0, 'the hour sample survives a restart');
  await send(fw('203.0.113.77', 22));
  await sleep(1500);
  assert.equal((await get('/status')).cb, 108, 'counting continues from the saved total');
  const s3 = await get('/summary');
  assert.equal(s3.gaps.length, 1, 'the restart is recorded as a gap');
  assert.equal(s3.gaps[0].why, 'restart');
  assert.ok(s3.blind24 >= 100 && s3.blind24 <= 106, `the gap is closed by the first line after the restart (${s3.blind24} s)`);
  console.log('  restart keeps the record and notes the gap: ok');

  // ---- requests that cannot be read, or should not be answered
  assert.match(await raw('GET // HTTP/1.1'), / 400 /, 'an unreadable address gets an error');
  assert.match(await raw('POST /status HTTP/1.1'), / 405 /, 'only reading is allowed');
  assert.match(await raw('GET /status HTTP/1.1', 'evil.example.com'), / 403 /, 'a public name pointed at this server is refused');
  assert.match(await raw('GET /status HTTP/1.1', 'homeserver.local:5598'), / 200 /, 'a home name is served');
  assert.match(await raw('GET /nope HTTP/1.1'), / 404 /);
  assert.equal((await get('/status')).cb, 108, 'still running and still counting after those');
  console.log('  odd requests are answered, not fatal: ok');

  // ---- a tab from another web site is refused; a tab that talks is hung up on
  const refused = await new Promise(res => { const s = net.connect(5598, '127.0.0.1', () => s.write('GET /live HTTP/1.1\r\nHost: 127.0.0.1:5598\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nOrigin: http://evil.example\r\n\r\n')); let d = ''; s.on('data', x => { d += x; s.destroy(); }); s.on('close', () => res(d.split('\r\n')[0])); });
  assert.match(refused, / 401 /, 'another web site may not connect');
  for (const [what, payload] of [['a short message', 'hello'], ['a 5 MB message', new Uint8Array(5 * 1048576)]]) {
    const code = await new Promise(res => { const w = new WebSocket('ws://127.0.0.1:5598/live'); w.onopen = () => w.send(payload); w.onclose = e => res(e.code); w.onerror = () => {}; setTimeout(() => res('still open'), 4000); });
    assert.ok(code === 1008 || code === 1009 || code === 1006, `${what} from a tab closes that connection (${code})`);
  }
  const tabs = [];
  for (let i = 0; i < 6; i++) tabs.push(await new Promise(res => { const w = new WebSocket('ws://127.0.0.1:5598/live'); w.onopen = () => res(w); w.onerror = () => res(null); }));
  assert.equal(tabs.filter(Boolean).length, 4, 'no more tabs than the limit are served (MAX_TABS=4 in this test)');
  for (const w of tabs) w?.close();
  await sleep(300);
  console.log('  other web sites, talking tabs and too many tabs: ok');

  // ---- lines that are not what they claim to be
  const head = '<13>Dec 16 10:00:00 gw gw [WAN_LOCAL-D-2147483647] DESCR="[WAN_LOCAL]Block All Traffic" IN=eth4 OUT= ';
  const before = await get('/status');
  await send(head + 'SRC="192.0.2.10   \n echo not-an-address" DST=198.51.100.1 PROTO=TCP SPT=1 DPT=22');
  await send(head + 'SRC=<img/src=x> DST=198.51.100.1 PROTO=TCP SPT=1 DPT=22');
  await send(head + 'SRC=not-an-address DST=198.51.100.1 PROTO=TCP SPT=1 DPT=22');
  await send(head + 'SRC=203.0.113.90 DST=198.51.100.1 PROTO=<b> SPT=1 DPT=Infinity');
  await send(head + 'SRC=203.0.113.91 DST=198.51.100.1 PROTO=TCP SPT=1 DPT=99999999');
  await send(head + 'SRC=203.0.113.92 DST=198.51.100.1 PROTO=TCP SPT=1 DPT=1.5');
  await send(head + 'SRC=2001:db8::77 DST=198.51.100.1 PROTO=TCP SPT=1 DPT=443');
  await send(head + 'SRC=203.0.113.93' + 'x'.repeat(60000) + ' DST=198.51.100.1 PROTO=TCP SPT=1 DPT=22');
  await send('SRC= ' + '[a-b-'.repeat(13000));
  for (let i = 0; i < 60; i++) await send(`<13>x [WAN_LOCAL-${'V' + String.fromCharCode(65 + (i % 26)) + String.fromCharCode(65 + Math.floor(i / 26))}-1] DESCR="x" SRC=203.0.113.5 DST=198.51.100.1 PROTO=TCP DPT=22`);
  await sleep(1600);
  const after = await get('/status');
  assert.equal(after.cb - before.cb, 4, 'the four lines with a real address are counted, the rest are not');
  assert.equal(after.diag.skipped['bad-source'], 3, 'a source that is not an address is refused and counted as such');
  assert.equal(after.diag.skipped.oversize, 2, 'oversized lines are counted, not read');
  assert.ok(Object.keys(after.diag.skipped).length <= 25, `the list of reasons stays short (${Object.keys(after.diag.skipped).length})`);
  assert.ok(JSON.stringify(after).length < 3000, 'and so does the status message');
  const sx = await get('/summary?recent=300&top=50');
  const texts = JSON.stringify([sx.wanted, sx.recent, sx.ports]);
  assert.ok(!/img|not-an-address|echo|<b>/.test(texts), 'none of the made-up text is in the record');
  assert.ok(sx.ports.every(x => Number.isInteger(x.port) && x.port > 0 && x.port <= 65535), 'every port in the record is a real port number');
  assert.ok(sx.recent.some(e => e.ip === '2001:db8::77' && e.p === 443), 'an IPv6 source is accepted');
  assert.ok(sx.recent.filter(e => ['203.0.113.90', '203.0.113.91', '203.0.113.92'].includes(e.ip)).every(e => e.p === 0 && (e.pr === '' || e.pr === 'TCP')), 'an impossible port or protocol is blanked');
  console.log('  made-up addresses, ports, protocols, long lines and verdicts: ok');

  // ---- more senders than the record may remember: still every one counted
  const c0 = (await get('/status')).cb;
  for (let i = 0; i < 300; i++) await send(fw(`198.18.${Math.floor(i / 250)}.${i % 250 + 1}`, 23));
  await sleep(1600);
  const sf = await get('/summary');
  const stf = await get('/status');
  assert.equal(stf.cb - c0, 300, 'every event of the flood is counted');
  assert.ok(stf.addresses <= 40, `no more addresses are remembered than the limit (MAX_IPS_TOTAL=40 in this test, ${stf.addresses})`);
  assert.ok(sf.other24 >= 250, `and what was not remembered is reported (${sf.other24})`);
  console.log('  a flood of senders is counted without being remembered: ok');

  // ---- a crash: the totals survive it
  await sleep(1300);                                    // one totals write (TOTALS_SECONDS=1)
  p.kill('SIGKILL');
  await sleep(600);
  p = start({ MAX_TABS: '4', MAX_IPS_TOTAL: '40' });
  await sleep(900);
  assert.equal((await get('/status')).cb, stf.cb, 'the running total survives a kill with no warning');
  console.log('  a sudden kill keeps the count: ok');
  console.log('ALL PASSED');
} finally {
  p.kill();
  udp.close();
  await sleep(300);
  fs.rmSync(dir, { recursive: true, force: true });
}
