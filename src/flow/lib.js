// Helpers for the Flow card. Nothing here needs the 3D library, so the card stays small.

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---- data from outside --------------------------------------------------------------------
// Device names, host names and policy names are whatever the network gave them: nothing the
// house controls. These keep only what the card expects, in the type and length it expects.
export const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : (typeof v === 'number' && Number.isFinite(v)) ? String(v) : '');
export const numb = (v, lo, hi, fallback = 0) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback; };
export const whole = (v, hi = 1e15) => Math.round(numb(v, 0, hi));
export const objs = (v, max = 200) => (Array.isArray(v) ? v.filter(x => x && typeof x === 'object' && !Array.isArray(x)).slice(0, max) : []);
export const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

export const isIp = v => typeof v === 'string' && (/^(\d{1,3}\.){3}\d{1,3}$/.test(v) || (/^[0-9a-f:.]{3,45}$/i.test(v) && v.includes(':')));
export const isPrivate = ip => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.|fe80:|f[cd][0-9a-f]{2}:|::1$)/i.test(String(ip));

// ---- numbers as people read them ----------------------------------------------------------
export function bytes(n) {
  n = Number(n) || 0;
  const u = ['B', 'kB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1000 && i < u.length - 1) { n /= 1000; i += 1; }
  return (i === 0 ? String(Math.round(n)) : n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)) + ' ' + u[i];
}
// bytes a second -> the unit internet speeds are sold in
export function speed(bytesPerSec) {
  const m = (Number(bytesPerSec) || 0) * 8 / 1e6;
  return m >= 10 ? Math.round(m) + ' Mbps' : m >= 1 ? m.toFixed(1) + ' Mbps' : m >= 0.01 ? Math.round(m * 1000) + ' kbps' : '0';
}
export function count(n) {
  n = Number(n) || 0;
  return n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e4 ? Math.round(n / 1e3) + 'k' : n.toLocaleString();
}
export const plural = (n, one, many) => `${count(n)} ${n === 1 ? one : (many || one + 's')}`;
export function clock(ms) { return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
export function clockSec(ms) { return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }); }
export function when(ms, now = Date.now()) {
  const d = new Date(ms), n = new Date(now);
  if (d.toDateString() === n.toDateString()) return clock(ms);
  return d.toLocaleDateString([], { weekday: 'short' }) + ' ' + clock(ms);
}
export function lasted(sec) {
  sec = Number(sec) || 0;
  return sec < 1 ? 'under a second' : sec < 90 ? Math.round(sec) + ' s' : sec < 5400 ? Math.round(sec / 60) + ' min' : (sec / 3600).toFixed(1) + ' h';
}
export function age(sec) {
  return sec < 90 ? 'a moment' : sec < 5400 ? Math.round(sec / 60) + ' min' : (sec / 3600).toFixed(1) + ' h';
}

let regions = null;
export function country(cc) {
  if (!cc || cc === '?') return 'Unknown country';
  try { regions ??= new Intl.DisplayNames([navigator.language || 'en'], { type: 'region' }); return regions.of(cc) || cc; } catch { return cc; }
}

// A site is the part of a host name that names its owner (googleapis.com). For well-known
// ones a plainer name is shown beside it. Only for display: nothing is decided by it.
const SITES = {
  'googleapis.com': 'Google services', 'google.com': 'Google', 'gstatic.com': 'Google', 'googlevideo.com': 'YouTube video', 'youtube.com': 'YouTube',
  'ytimg.com': 'YouTube', 'ggpht.com': 'Google', 'googleusercontent.com': 'Google', 'gvt1.com': 'Google updates', 'gvt2.com': 'Google', '1e100.net': 'Google',
  'nest.com': 'Google Nest', 'doubleclick.net': 'Google ads', 'google-analytics.com': 'Google Analytics', 'googlesyndication.com': 'Google ads',
  'netflix.com': 'Netflix', 'nflxvideo.net': 'Netflix video', 'nflxso.net': 'Netflix', 'nflximg.net': 'Netflix',
  'disneyplus.com': 'Disney+', 'dssott.com': 'Disney+ video', 'bamgrid.com': 'Disney+',
  'amazon.com': 'Amazon', 'amazonaws.com': 'Amazon cloud', 'cloudfront.net': 'Amazon delivery network', 'amazonvideo.com': 'Prime Video', 'aiv-cdn.net': 'Prime Video', 'media-amazon.com': 'Amazon',
  'apple.com': 'Apple', 'icloud.com': 'iCloud', 'mzstatic.com': 'Apple', 'aaplimg.com': 'Apple', 'cdn-apple.com': 'Apple',
  'microsoft.com': 'Microsoft', 'windowsupdate.com': 'Windows Update', 'live.com': 'Microsoft', 'office.com': 'Microsoft 365', 'office365.com': 'Microsoft 365',
  'msedge.net': 'Microsoft', 'azureedge.net': 'Microsoft cloud', 'windows.net': 'Microsoft cloud', 'azure.com': 'Microsoft cloud', 'skype.com': 'Skype', 'xboxlive.com': 'Xbox',
  'facebook.com': 'Facebook', 'fbcdn.net': 'Facebook', 'instagram.com': 'Instagram', 'cdninstagram.com': 'Instagram', 'whatsapp.net': 'WhatsApp', 'whatsapp.com': 'WhatsApp',
  'tiktok.com': 'TikTok', 'tiktokcdn.com': 'TikTok', 'tiktokv.com': 'TikTok', 'byteoversea.com': 'TikTok', 'snapchat.com': 'Snapchat', 'sc-cdn.net': 'Snapchat',
  'twitter.com': 'X', 'x.com': 'X', 'twimg.com': 'X', 'reddit.com': 'Reddit', 'redd.it': 'Reddit', 'discord.com': 'Discord', 'discord.gg': 'Discord', 'discordapp.com': 'Discord',
  'spotify.com': 'Spotify', 'scdn.co': 'Spotify', 'spotifycdn.com': 'Spotify',
  'akamaized.net': 'Akamai delivery network', 'akamai.net': 'Akamai delivery network', 'akamaihd.net': 'Akamai delivery network', 'akamaiedge.net': 'Akamai delivery network', 'edgekey.net': 'Akamai delivery network', 'edgesuite.net': 'Akamai delivery network',
  'fastly.net': 'Fastly delivery network', 'cloudflare.com': 'Cloudflare', 'cloudflare.net': 'Cloudflare', 'cloudflare-dns.com': 'Cloudflare DNS', 'cdn77.org': 'CDN77',
  'ui.com': 'Ubiquiti', 'ubnt.com': 'Ubiquiti', 'unifi.ui.com': 'Ubiquiti', 'svc.ui.com': 'Ubiquiti', 'nabu.casa': 'Home Assistant Cloud', 'home-assistant.io': 'Home Assistant',
  'github.com': 'GitHub', 'githubusercontent.com': 'GitHub', 'docker.io': 'Docker', 'docker.com': 'Docker', 'ghcr.io': 'GitHub containers',
  'steampowered.com': 'Steam', 'steamcontent.com': 'Steam downloads', 'steamstatic.com': 'Steam', 'epicgames.com': 'Epic Games', 'playstation.net': 'PlayStation', 'nintendo.net': 'Nintendo',
  'roku.com': 'Roku', 'samsungcloud.com': 'Samsung', 'samsung.com': 'Samsung',
  'ntp.org': 'Time servers', 'speedtest.net': 'Speedtest', 'ooklaserver.net': 'Speedtest', 'fast.com': 'Netflix speed test',
};
export const siteName = site => (Object.prototype.hasOwnProperty.call(SITES, site) ? SITES[site] : '');

// ---- small maths ---------------------------------------------------------------------------
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const lerp = (a, b, t) => a + (b - a) * t;
// A steady pseudo-random number in 0..1 from a string: the same vessel always bends the same way.
export function hash01(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return ((h >>> 0) % 100000) / 100000;
}
