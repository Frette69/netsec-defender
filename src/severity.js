// How serious each event is, and so how big and what colour its meteor is.
//
// path: 'stop'    breaks up on the shield (the gateway blocked it)
//       'gate'    stopped at the gate (a failed Home Assistant login)
//       'vpn'     stopped at the VPN hatch (a knock on the home VPN's port without a key)
//       'through' passes the shield and strikes Earth (the alert was not blocked: where intrusion
//                 detection only watches, an alerted packet reaches its target)
//       'inside'  appears inside the shield and strikes Earth (honeypot: the
//                 danger is already on the home network)
//       'out'     leaves Earth for the outside (one of your devices reached out)
export const SEV = {
  scan:     { key: 'scan',     color: 0xff8a3d, size: 0.55, speed: 22, glow: 0.45, label: 'Scan, blocked' },
  repeat:   { key: 'repeat',   color: 0xffa51c, size: 0.85, speed: 18, glow: 0.65, label: 'Repeat offender, blocked' },
  burst:    { key: 'burst',    color: 0xff6a1a, size: 1.0,  speed: 15, glow: 0.9,  label: 'Burst from one address, blocked' },
  login:    { key: 'login',    color: 0xffe066, size: 0.8,  speed: 17, glow: 0.6,  label: 'Failed Home Assistant login' },
  low:      { key: 'low',      color: 0xffd23f, size: 1.05, speed: 16, glow: 0.8,  label: 'Threat alert, low' },
  medium:   { key: 'medium',   color: 0xff9a1f, size: 1.4,  speed: 14, glow: 1.0,  label: 'Threat alert, medium' },
  high:     { key: 'high',     color: 0xff4a2a, size: 1.9,  speed: 11, glow: 1.3,  label: 'Threat alert, high' },
  veryhigh: { key: 'veryhigh', color: 0xff1744, size: 2.6,  speed: 8.5, glow: 1.8, label: 'Threat alert, very high' },
  unknown:  { key: 'unknown',  color: 0xd7dde5, size: 1.4,  speed: 13, glow: 1.0,  label: 'Alert, details missing' },
  honeypot: { key: 'honeypot', color: 0xb46bff, size: 1.6,  speed: 7,  glow: 1.4,  label: 'Honeypot hit, inside the network' },
  tester:   { key: 'tester',   color: 0x3ddc84, size: 0.7,  speed: 15, glow: 0.6,  label: 'Your own test device' },
  knock:    { key: 'knock',    color: 0xb9ffcf, size: 0.5,  speed: 21, glow: 0.5,  label: 'Knock on the home VPN port' },
  stray:    { key: 'stray',    color: 0x7fd6a0, size: 0.45, speed: 20, glow: 0.35, label: 'Stray packet from your VPN server' },
};

// Does a meteor on this path end at the shield? (Everything else ends on Earth, or leaves it.)
export const stopsAtShield = path => path === 'stop' || path === 'gate' || path === 'vpn';

// Earth-impact strength per severity (drives scar size, flash, shake).
export const IMPACT = { low: 0.25, medium: 0.45, high: 0.7, veryhigh: 1.0, unknown: 0.45, honeypot: 0.75, tester: 0.15, login: 0.2, scan: 0.1, repeat: 0.15, burst: 0.2 };

// Blocked traffic from either feed.
//   { t, ip, cc, p, pr, a: 'b' blocked | 'a' let in, n: times this address came in over the day,
//     k: packets this entry stands for (a burst inside one second), np: distinct ports in it,
//     ns: distinct addresses when ip is '' (an overflow line), r: UniFi's risk, to,
//     v: 'k' a knock on the home VPN's port that got no answer | 'c' a real VPN connection }
export function classifyFlow(e) {
  // The firewall lets a packet for the VPN through on purpose; without a key the VPN ignores it.
  if (e.v === 'k') return { sev: SEV.knock, path: 'vpn', ip: e.ip, k: 1 };
  if (e.a !== 'b') return null;                 // let-in traffic is a courier, not a meteor
  const k = Number(e.k) || 1;
  if (k > 1) {
    // One meteor for the whole burst: 4 packets is a pebble, a few hundred a boulder.
    const size = Math.min(2.4, 0.8 + 0.42 * Math.log10(k));
    return { sev: { ...SEV.burst, size, glow: 0.7 + 0.25 * Math.log10(k) }, path: 'stop', ip: e.ip || 'many', k };
  }
  const sev = (e.n >= 8 || e.r === 'high') ? SEV.repeat : SEV.scan;
  return { sev, path: 'stop', ip: e.ip, k: 1 };
}

// UniFi marks an alert "outgoing" by the direction of the packet that matched. When one of
// your servers answers a stranger's request (a media server replying 403 Forbidden through its port
// forward), the matching packet leaves home, but your server did not reach out to anyone.
export function isServerReply(a, servicePorts) {
  if (!a.dir || a.dir === 'incoming') return false;
  const sp = Number(a.sp) || 0, dp = Number(a.dp) || 0;
  if (sp && servicePorts && servicePorts.has(sp)) return true;
  if (sp && dp && sp < 1024 && dp >= 1024) return true;
  return /^GPL WEB_SERVER\b/i.test(a.sig || '') || a.pol === 'Web Infrastructure Servers';
}

// An entry from sensor.netsec_events (the UniFi security webhook and HA logins).
//   { t, k: threat|blocked|honeypot|login, lvl, sig, dev, lip, rip, cc, dir, act, sc, sp, dp, pol, tester }
export function classifyAlert(a, servicePorts) {
  if (a.tester) {
    const out = a.k === 'threat' && a.dir && a.dir !== 'incoming';
    return { sev: SEV.tester, path: a.k === 'honeypot' ? 'inside' : out ? 'out' : 'stop', ip: a.rip || a.lip };
  }
  if (a.k === 'honeypot') return { sev: SEV.honeypot, path: 'inside', ip: a.lip || a.dev };
  if (a.k === 'login') return { sev: SEV.login, path: 'gate', ip: a.rip };
  const lvl = String(a.lvl || '').toLowerCase();
  const sev = lvl === 'very high' ? SEV.veryhigh : lvl === 'high' ? SEV.high : lvl === 'medium' ? SEV.medium : lvl === 'low' ? SEV.low : SEV.unknown;
  const blocked = a.k === 'blocked' || /block|drop|reject|deny/i.test(String(a.act || ''));
  if (isServerReply(a, servicePorts)) return { sev, path: blocked ? 'stop' : 'through', ip: a.rip, reply: true };
  if (a.dir && a.dir !== 'incoming') return { sev, path: 'out', ip: a.rip };
  return { sev, path: blocked ? 'stop' : 'through', ip: a.rip };
}
