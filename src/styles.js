// HUD styles, after Edge-Defender's index.html (MIT), scoped to the card's shadow root.
export const STYLES = /* css */`
:host {
  display: block;
  --teal: #35e0d2; --teal-dim: #1d8f88; --red: #ff3b4e; --amber: #ffab2e; --violet: #b46bff; --vpn: #4dff8a;
  --panel: rgba(6, 16, 24, 0.62); --line: rgba(53, 224, 210, 0.25);
  --text: #cfe8ea; --dim: #6d8a90;
}
* { margin: 0; padding: 0; box-sizing: border-box; }
#wrap {
  position: relative; overflow: hidden; background: #030711;
  height: calc(100vh - var(--header-height, 56px) - env(safe-area-inset-top, 0px));
  height: calc(100dvh - var(--header-height, 56px) - env(safe-area-inset-top, 0px));
  min-height: 420px;
  font-family: 'Rajdhani', system-ui, sans-serif; color: var(--text);
}
:host([data-fixed-height]) #wrap { height: var(--defender-height); }
#stage { position: absolute; inset: 0; }
#vignette { position: absolute; inset: 0; pointer-events: none; opacity: 0; transition: opacity .25s;
  box-shadow: inset 0 0 160px 40px rgba(255, 23, 68, .55); }
#vignette.on { opacity: 1; transition: opacity .05s; }
#vignette.violet { box-shadow: inset 0 0 160px 40px rgba(180, 107, 255, .5); }
#hud { position: absolute; inset: 0; pointer-events: none; }
.panel { position: absolute; background: var(--panel); border: 1px solid var(--line); border-radius: 4px; padding: 10px 14px; backdrop-filter: blur(4px); -webkit-backdrop-filter: blur(4px); }
h1 { font-family: 'Orbitron', monospace; font-size: 18px; font-weight: 700; letter-spacing: 4px; color: var(--teal); text-shadow: 0 0 12px rgba(53,224,210,.6); }
.sub { font-size: 11px; letter-spacing: 2px; color: var(--dim); text-transform: uppercase; }
#status-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--amber); margin-right: 6px; transition: background .3s; }
#status-dot.live { background: var(--teal); box-shadow: 0 0 8px var(--teal); }
#status-dot.warn { background: var(--amber); box-shadow: 0 0 8px var(--amber); }
#status-dot.stale { background: var(--red); box-shadow: 0 0 8px var(--red); }
#leftcol { position: absolute; top: 16px; left: 16px; bottom: 176px; width: 290px; display: flex; flex-direction: column; gap: 12px; }
#rightcol { position: absolute; top: 16px; right: 16px; bottom: 84px; width: 270px; display: flex; flex-direction: column; gap: 12px; }
#leftcol > .panel, #rightcol > .panel { position: relative; flex: 0 0 auto; }
#accepted, #legend { flex: 0 1 auto !important; min-height: 0; overflow-y: auto; scrollbar-width: thin; scrollbar-color: var(--line) transparent; pointer-events: auto; }
#legend { margin-top: auto; }
.stats { display: grid; grid-template-columns: auto auto; gap: 2px 18px; margin-top: 8px; }
.stat-label { font-size: 11px; letter-spacing: 1.5px; color: var(--dim); text-transform: uppercase; align-self: end; }
.stat-value { font-family: 'Orbitron', monospace; font-size: 17px; text-align: right; color: var(--text); }
.stat-value.red { color: var(--red); } .stat-value.teal { color: var(--teal); } .stat-value.amber { color: var(--amber); }
.vpnline { margin-top: 8px; font-size: 12px; letter-spacing: 1px; color: var(--dim); pointer-events: auto; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.vpnline b { font-family: 'Orbitron', monospace; font-weight: 500; font-size: 12px; letter-spacing: 0; }
.vpnline.up, .vpnline.door { color: var(--vpn); } .vpnline.door { opacity: .75; }
.vpnline.down { color: var(--amber); }
.vpnline.leak { color: var(--red); animation: vpnleak 1s steps(2) infinite; }
.vpnline:hover { text-shadow: 0 0 8px currentColor; }
@keyframes vpnleak { 50% { opacity: .55; } }
.range { margin-top: 6px; font-size: 10px; }
.range.warn { color: var(--amber); }
#kills { top: 16px; left: 50%; transform: translateX(-50%); text-align: center; border-color: rgba(255,59,78,.35);
  display: grid; grid-template-columns: auto auto; gap: 0 26px; }
#kills .stat-value { font-size: 28px; text-align: center; }
#kills .tiny { grid-column: 1 / -1; font-size: 9px; margin-top: 2px; }
#accepted .bar i { background: var(--teal); box-shadow: 0 0 6px var(--teal); }
#ports .bar i { background: var(--amber); box-shadow: 0 0 6px var(--amber); }
.bar-row { display: grid; grid-template-columns: 128px 1fr 40px; gap: 8px; align-items: center; font-size: 12px; margin-top: 4px; }
.bar-row .key { font-family: 'Orbitron', monospace; font-size: 10px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; pointer-events: auto; cursor: pointer; user-select: text; }
.bar-row .key .cc { color: var(--dim); font-family: 'Rajdhani', system-ui, sans-serif; font-size: 11px; margin-left: 4px; }
.bar-row .key.flagged { color: var(--red); }
.bar-row.vpn .key, .bar-row .key .tagvpn { color: var(--vpn); }
.bar-row.vpn .bar i { background: var(--vpn) !important; box-shadow: 0 0 6px var(--vpn) !important; }
.bar-row .key:hover { text-shadow: 0 0 8px currentColor; }
.bar { height: 6px; background: rgba(255,255,255,.06); border-radius: 3px; overflow: hidden; }
.bar i { display: block; height: 100%; background: var(--red); box-shadow: 0 0 6px var(--red); border-radius: 3px; }
.bar-row .n { text-align: right; color: var(--dim); font-size: 11px; }
.empty { color: var(--dim); font-size: 12px; margin-top: 6px; }
.flag-note { font-size: 10px; color: var(--red); letter-spacing: 1px; margin-top: 6px; }
#legend { pointer-events: auto; }
#legend .sub { cursor: pointer; user-select: none; }
#legend .sub::after { content: ' ▾'; }
#legend.closed .sub::after { content: ' ▸'; }
#legend.closed .rows { display: none; }
#legend .row { display: grid; grid-template-columns: 26px 1fr; align-items: center; gap: 8px; font-size: 12px; margin-top: 3px; }
#legend .dot { justify-self: center; border-radius: 50%; }
#legend .note { font-size: 11px; color: var(--dim); margin-top: 8px; line-height: 1.3; }
#ticker { left: 16px; bottom: 16px; width: 560px; max-width: 48vw; font-size: 12px; }
#ticker:empty { display: none; }
#ticker .row { display: flex; gap: 10px; padding: 1px 0; opacity: .92; }
#ticker .t { color: var(--dim); flex: none; font-size: 11px; font-variant-numeric: tabular-nums; }
#ticker .msg { pointer-events: auto; user-select: text; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#ticker .replay { color: var(--dim); font-size: 10px; letter-spacing: 1px; flex: none; }
#hint { position: absolute; right: 16px; bottom: 16px; font-size: 11px; }
#tip { position: absolute; left: 0; top: 0; display: none; pointer-events: none; z-index: 5; max-width: 380px;
  background: rgba(6, 16, 24, 0.9); border: 1px solid var(--line); border-radius: 4px; padding: 6px 10px; font-size: 12px; line-height: 1.25; }
#tip.on { display: block; }
#tip-head { font-family: 'Orbitron', monospace; font-size: 10px; letter-spacing: 1.5px; text-transform: uppercase; }
#tip-body div { margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#tip-more { margin-top: 3px; font-size: 9px; letter-spacing: 1.5px; text-transform: uppercase; color: var(--dim); }
#sound { pointer-events: auto; right: 16px; bottom: 38px; cursor: pointer; color: var(--dim); background: var(--panel); font: inherit; font-size: 11px; letter-spacing: 2px; text-transform: uppercase; padding: 6px 12px; }
#sound.on { color: var(--teal); border-color: rgba(53,224,210,.6); }
#sound b { font-weight: inherit; }
#recon { display: none; right: 304px; top: 16px; width: 400px; max-height: calc(100% - 40px); overflow-y: auto; pointer-events: auto; z-index: 10; background: rgba(6, 16, 24, 0.9); }
#recon.open { display: block; }
#recon h2 { font-family: 'Orbitron', monospace; font-size: 16px; color: var(--teal); letter-spacing: 2px; user-select: text; padding-right: 24px; word-break: break-all; }
#recon-close { position: absolute; top: 8px; right: 10px; cursor: pointer; color: var(--dim); font-size: 16px; background: none; border: none; }
#recon-close:hover { color: var(--red); }
.r-section { margin-top: 12px; border-top: 1px solid rgba(53,224,210,.12); padding-top: 8px; }
.r-badges { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.r-badge { font-size: 10px; letter-spacing: 1px; border: 1px solid var(--line); border-radius: 3px; padding: 1px 7px; color: var(--text); }
.r-badge.warn { border-color: rgba(255,171,46,.5); color: var(--amber); }
.r-badge.bad { border-color: rgba(255,59,78,.6); color: var(--red); }
.r-badge.ok { border-color: rgba(77,255,138,.55); color: var(--vpn); }
#recon b.bad { color: var(--red); font-weight: 600; }
#recon .calm .bar i { background: var(--teal); box-shadow: 0 0 6px var(--teal); }
#recon .r-hit .lab { display: inline-block; min-width: 108px; color: var(--dim); font-size: 11px; }
.r-hit { font-size: 12px; padding: 3px 0; border-bottom: 1px dotted rgba(255,255,255,.06); user-select: text; }
.r-hit .when { color: var(--dim); font-size: 11px; margin-right: 6px; font-variant-numeric: tabular-nums; }
.r-links { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 8px; font-size: 11px; }
.r-links a { color: var(--amber); text-decoration: none; letter-spacing: 1px; text-transform: uppercase; }
.r-links a:hover { text-decoration: underline; }
.r-dim { color: var(--dim); font-size: 11px; margin-top: 6px; }
.flash { animation: flash .4s ease-out; }
@keyframes flash { 0% { background: rgba(255,59,78,.35); } 100% { background: var(--panel); } }
#tabs { display: none; }

/* Phones: one header strip, the lists become bottom sheets opened from a tab bar. */
@media (max-width: 860px), (max-height: 520px) {
  #wrap { --g: 8px; --tabs-h: 44px; }
  #leftcol, #rightcol { display: contents; }
  #top-left, #most-wanted, #ports, #accepted, #legend { position: absolute !important; }
  #legend { margin-top: 0; }
  #hint { display: none; }
  #top-left { top: var(--g); left: var(--g); right: var(--g); max-width: none; min-width: 0; padding: 8px 10px; }
  h1 { font-size: 15px; letter-spacing: 3px; }
  .sub { font-size: 10px; letter-spacing: 1.5px; }
  .stats { grid-template-columns: repeat(4, 1fr); grid-auto-flow: column; grid-template-rows: auto auto; gap: 0 8px; margin-top: 6px; }
  .stat-label { font-size: 9px; letter-spacing: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .stat-value { font-size: 15px; text-align: left; }
  .range { display: none; }
  .vpnline { margin-top: 4px; font-size: 11px; }
  #kills { top: auto; bottom: calc(var(--tabs-h) + var(--g) * 2 + 74px); left: var(--g); right: auto; transform: none; padding: 6px 10px; gap: 0 16px; }
  #kills .stat-value { font-size: 18px; }
  #kills .sub { font-size: 9px; }
  #most-wanted, #ports, #accepted, #legend { display: none; top: auto; left: var(--g); right: var(--g); width: auto;
    bottom: calc(var(--tabs-h) + var(--g) * 2); max-height: min(52%, 360px); overflow-y: auto; pointer-events: auto; background: rgba(6, 16, 24, 0.88); }
  #most-wanted.open, #ports.open, #accepted.open, #legend.open { display: block; }
  #legend.closed .rows { display: block; }
  #legend .sub::after { content: ''; }
  .bar-row { grid-template-columns: minmax(130px, 46%) 1fr 36px; font-size: 13px; margin-top: 7px; }
  .bar-row .key { font-size: 11px; }
  #ticker { left: var(--g); right: var(--g); width: auto; max-width: none; bottom: calc(var(--tabs-h) + var(--g) * 2); padding: 6px 10px; font-size: 11px; background: rgba(6, 16, 24, 0.55); }
  #ticker .row:nth-last-child(n+4) { display: none; }
  #wrap.sheet-open #ticker, #wrap.sheet-open #kills { display: none; }
  #tabs { display: flex; gap: 6px; position: absolute; left: var(--g); right: calc(var(--g) * 2 + 48px); bottom: var(--g); height: var(--tabs-h); pointer-events: auto; }
  #tabs button { flex: 1; min-width: 0; font: 600 12px 'Rajdhani', system-ui, sans-serif; letter-spacing: 1.5px; text-transform: uppercase;
    color: var(--dim); background: var(--panel); border: 1px solid var(--line); border-radius: 4px; }
  #tabs button.active { color: var(--teal); border-color: rgba(53,224,210,.6); }
  #tabs button.active.red { color: var(--red); border-color: rgba(255,59,78,.6); }
  #tabs button.active.amber { color: var(--amber); border-color: rgba(255,171,46,.6); }
  #sound { right: var(--g); bottom: var(--g); width: 48px; height: var(--tabs-h); padding: 0; font-size: 18px; text-align: center; }
  #sound .lbl { display: none; }
  #recon { left: var(--g); right: var(--g); width: auto; top: var(--g); max-height: calc(100% - var(--tabs-h) - var(--g) * 4); z-index: 20; background: rgba(6, 16, 24, 0.94); }
}
`;
