// Syslog line -> firewall event. Adapted from Edge-Defender's server/src/parse.mjs (MIT,
// https://github.com/cchamp-msft/Edge-Defender): every pattern searches anywhere in the
// line, so the syslog framing never matters.
//
// Rule-tag shapes:
//   [WAN_LOCAL-D-2147483647]      UniFi gateways, also on zone-based-firewall firmware
//   [PREROUTING-DNAT-2]           a port forward letting a connection in
//   [UNIFI-WAN_LOCAL-D-INVALID]   custom LOG-rule setups
//   [wan-local-default-D]         EdgeOS / EdgeRouter
//
// The line arrives by UDP, and any device on the home network can forge the sender's
// address, so nothing in it is trusted: the source must be a real IP address, the port a
// whole number from 0 to 65535, the protocol a short plain word. Anything else is refused
// or blanked here, before it can reach the record, Home Assistant or a browser.
import net from 'node:net';

const CHAIN_RE = /\[(?:UNIFI-)?([A-Za-z][A-Za-z0-9_]*)-([A-Z]+)-(\w+)\]/;
const EDGE_CHAIN_RE = /\[([a-z][a-z0-9]*)-([a-z][a-z0-9]*)-([^\]]{1,64}?)-([ADR])\]/;
const FIELD_RE = /\b(SRC|DST|PROTO|SPT|DPT|TYPE|DESCR)=("[^"]*"|\S*)/g;
const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.|0\.|22[4-9]\.|23\d\.|255\.|fe80:|f[cd][0-9a-f]{2}:|::1$|ff0)/i;
const PROTO_OK = /^[A-Za-z0-9.+-]{1,12}$/;
const PORT_OK = /^\d{1,5}$/;

export const isPrivate = ip => PRIVATE.test(String(ip || ''));

// A fresh copy of a short string. Without it the JavaScript engine may keep the whole
// received line in memory for as long as the address taken from it is remembered.
const copy = s => Buffer.from(s, 'utf16le').toString('utf16le');

// Returns
//   null                                  not a firewall line (gateway housekeeping)
//   { skip: reason }                      a firewall line that is deliberately not an event:
//                                         'private' (did not come from the internet), 'no-rule-tag',
//                                         'no-source', 'bad-source' (the source is not an IP address),
//                                         'verdict:X' (a verdict we do not know)
//   { ip, p, pr, a: 'b'|'a', ch, rule }   traffic from the internet, blocked ('b') or let in ('a')
export function parseLine(line) {
  if (!line.includes('SRC=')) return null;
  let chain, verdict;
  const m = CHAIN_RE.exec(line);
  if (m) { chain = m[1]; verdict = m[2]; }
  else {
    const e = EDGE_CHAIN_RE.exec(line);
    if (!e) return { skip: 'no-rule-tag' };
    chain = `${e[1]}_${e[2]}`.toUpperCase();
    verdict = e[4];
  }
  const f = {};
  for (const fm of line.matchAll(FIELD_RE)) f[fm[1]] = fm[2].replaceAll('"', '');
  if (!f.SRC) return { skip: 'no-source' };
  if (!net.isIP(f.SRC)) return { skip: 'bad-source' };
  if (isPrivate(f.SRC)) return { skip: 'private' };
  const blocked = verdict === 'D' || verdict === 'R' || verdict === 'DROP' || verdict === 'REJECT';
  const accepted = verdict === 'A' || verdict === 'DNAT' || verdict === 'ACCEPT';
  if (!blocked && !accepted) return { skip: verdict.length <= 10 ? `verdict:${verdict}` : 'verdict:other' };
  const port = PORT_OK.test(f.DPT || '') ? Number(f.DPT) : 0;
  return {
    ip: copy(f.SRC),
    p: port <= 65535 ? port : 0,
    pr: f.PROTO ? (PROTO_OK.test(f.PROTO) ? copy(f.PROTO) : '') : (f.TYPE !== undefined ? 'ICMP' : ''),
    a: blocked ? 'b' : 'a',
    ch: copy(chain.slice(0, 40)),
    rule: f.DESCR ? copy(f.DESCR.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 60)) : '',
  };
}
