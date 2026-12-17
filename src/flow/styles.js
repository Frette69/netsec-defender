// The Flow card's looks: the Defender tab's panels and colours, plus the labels on the vessels.
export const STYLES = /* css */`
:host {
  display: block;
  --teal: #35e0d2; --teal-dim: #1d8f88; --red: #ff3b4e; --amber: #ffab2e; --violet: #b46bff; --green: #62d67b;
  --panel: rgba(6, 16, 24, 0.66); --line: rgba(53, 224, 210, 0.25);
  --text: #cfe8ea; --dim: #6d8a90;
}
* { margin: 0; padding: 0; box-sizing: border-box; }
#wrap {
  position: relative; overflow: hidden; background: #030711;
  height: calc(100vh - var(--header-height, 56px) - env(safe-area-inset-top, 0px));
  height: calc(100dvh - var(--header-height, 56px) - env(safe-area-inset-top, 0px));
  min-height: 440px;
  font-family: 'Rajdhani', system-ui, sans-serif; color: var(--text);
}
:host([data-fixed-height]) #wrap { height: var(--flow-height); }
canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
#labels, #hud { position: absolute; inset: 0; pointer-events: none; }
.panel { position: absolute; background: var(--panel); border: 1px solid var(--line); border-radius: 4px; padding: 10px 14px; backdrop-filter: blur(4px); -webkit-backdrop-filter: blur(4px); pointer-events: auto; }
h1 { font-family: 'Orbitron', monospace; font-size: 18px; font-weight: 700; letter-spacing: 4px; color: var(--teal); text-shadow: 0 0 12px rgba(53,224,210,.6); }
.sub { font-size: 11px; letter-spacing: 2px; color: var(--dim); text-transform: uppercase; }
button { font: inherit; color: inherit; }

/* labels on the vessels */
.lab { position: absolute; left: 0; top: 0; pointer-events: auto; cursor: pointer; white-space: nowrap; max-width: 230px; line-height: 1.15; will-change: transform, opacity; outline: none; }
.lab[data-none] { cursor: default; }
.lab .t { font-weight: 600; font-size: 14px; color: var(--text); overflow: hidden; text-overflow: ellipsis; }
.lab .s { font-size: 11px; color: var(--dim); overflow: hidden; text-overflow: ellipsis; }
.lab .mix { display: flex; width: 70px; height: 3px; border-radius: 2px; overflow: hidden; margin-top: 3px; background: rgba(255,255,255,.07); }
.lab .mix i { display: block; height: 100%; }
.lab .mix .d { background: var(--teal); } .lab .mix .u { background: var(--amber); }
.lab.l { text-align: right; } .lab.l .mix { margin-left: auto; }
/* A long host name is cut at its start, not its end: "…upload.googleapis.com". */
.lab.dom .t, .row.dom .k { direction: rtl; }
.lab.r.dom .t, .row.dom .k { text-align: left; }
.lab.t.dom .t { text-align: center; }
.lab.t, .lab.b { text-align: center; } .lab.t .mix, .lab.b .mix { margin-left: auto; margin-right: auto; }
.lab.big .t { font-family: 'Orbitron', monospace; font-size: 13px; letter-spacing: 2px; text-transform: uppercase; color: var(--teal); text-shadow: 0 0 10px rgba(53,224,210,.45); }
.lab.trunk .t { font-family: 'Orbitron', monospace; font-size: 15px; letter-spacing: 1.5px; color: var(--teal); text-shadow: 0 0 10px rgba(53,224,210,.45); max-width: 420px; }
.lab.trunk { max-width: 420px; }
.lab.small .t { font-size: 12px; font-weight: 500; color: var(--dim); }
.lab.off .t, .lab.more .t { color: var(--dim); }
.lab:hover .t, .lab.hot .t, .lab:focus-visible .t { text-shadow: 0 0 9px currentColor; color: #fff; }
.chip { position: absolute; left: 0; top: 0; pointer-events: auto; cursor: pointer; white-space: nowrap; font-size: 11px; font-weight: 600; letter-spacing: .5px; line-height: 1.2;
  border: 1px solid currentColor; border-radius: 10px; padding: 1px 9px; background: rgba(6, 16, 24, 0.82); will-change: transform, opacity; }
.chip:hover { background: rgba(20, 40, 52, 0.95); box-shadow: 0 0 10px -2px currentColor; }
.chip.red { color: var(--red); } .chip.violet { color: var(--violet); } .chip.grey { color: var(--dim); } .chip.green { color: var(--green); } .chip.amber { color: var(--amber); }

/* panels */
#leftcol { position: absolute; top: 16px; left: 16px; bottom: 202px; width: 300px; display: flex; flex-direction: column; gap: 12px; pointer-events: none; }
#rightcol { position: absolute; top: 16px; right: 16px; bottom: 202px; width: 290px; display: flex; flex-direction: column; gap: 12px; pointer-events: none; }
#leftcol > .panel, #rightcol > .panel { position: relative; flex: 0 0 auto; }
#outside, #inside { flex: 1 1 auto !important; min-height: 0; display: flex; flex-direction: column; }
#wrap.closed #leftcol, #wrap.closed #rightcol { bottom: 66px; }
.scroll { overflow-y: auto; min-height: 0; scrollbar-width: thin; scrollbar-color: var(--line) transparent; margin-right: -8px; padding-right: 8px; }
#status-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--amber); margin-right: 6px; transition: background .3s; }
#status-dot.live { background: var(--teal); box-shadow: 0 0 8px var(--teal); }
#status-dot.warn { background: var(--amber); box-shadow: 0 0 8px var(--amber); }
#status-dot.stale { background: var(--red); box-shadow: 0 0 8px var(--red); }
.stats { display: grid; grid-template-columns: auto auto; gap: 2px 18px; margin-top: 8px; }
.stat-label { font-size: 11px; letter-spacing: 1.5px; color: var(--dim); text-transform: uppercase; align-self: end; }
.stat-value { font-family: 'Orbitron', monospace; font-size: 16px; text-align: right; color: var(--text); white-space: nowrap; }
.stat-value.red { color: var(--red); } .stat-value.teal { color: var(--teal); } .stat-value.amber { color: var(--amber); }
.stat-value small { font-family: 'Rajdhani', system-ui, sans-serif; font-size: 11px; color: var(--dim); margin-left: 4px; }
.seg { display: inline-flex; border: 1px solid var(--line); border-radius: 4px; overflow: hidden; }
.seg button { background: none; border: 0; padding: 2px 10px; font-size: 11px; letter-spacing: 1.5px; text-transform: uppercase; color: var(--dim); cursor: pointer; }
.seg button + button { border-left: 1px solid var(--line); }
.seg button.on { color: #03141a; background: var(--teal); font-weight: 600; }
.seg button:disabled { opacity: .4; cursor: not-allowed; }
.headrow { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.headtools { display: flex; align-items: center; gap: 6px; }
#sound { background: none; border: 1px solid var(--line); border-radius: 4px; padding: 2px 8px; font-size: 11px; letter-spacing: 1px; text-transform: uppercase; color: var(--dim); cursor: pointer; white-space: nowrap; }
#sound b { font-weight: inherit; }
#sound.on { color: var(--teal); border-color: rgba(53,224,210,.6); box-shadow: 0 0 8px -3px var(--teal); }
#sound:hover { color: #fff; }
.ptools { display: flex; margin-bottom: 6px; flex: none; }
.ptools .seg { flex: 1; } .ptools .seg button { flex: 1; padding: 2px 4px; letter-spacing: 1px; }
.seg button[hidden] { display: none; }
#find { flex: none; width: 100%; margin-bottom: 6px; background: rgba(255,255,255,.04); border: 1px solid var(--line); border-radius: 4px; padding: 4px 8px; font: 500 13px 'Rajdhani', system-ui, sans-serif; color: var(--text); outline: none; }
#find::placeholder { color: var(--dim); }
#find:focus { border-color: rgba(53,224,210,.7); box-shadow: 0 0 8px -3px var(--teal); }
#find[hidden] { display: none; }
.whobtn { margin-top: 10px; width: 100%; background: rgba(53,224,210,.1); border: 1px solid rgba(53,224,210,.6); border-radius: 4px; padding: 6px 10px; color: var(--teal); font-size: 12px; letter-spacing: 1.5px; text-transform: uppercase; cursor: pointer; }
.whobtn:hover { background: rgba(53,224,210,.22); color: #fff; }
.dim { color: var(--dim); }
.note { font-size: 11px; color: var(--amber); margin-top: 6px; line-height: 1.3; }
.note:empty { display: none; }
.phead { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; flex: none; }
.row { display: grid; grid-template-columns: 1fr auto; gap: 0 8px; padding: 5px 0 4px; border-bottom: 1px dotted rgba(255,255,255,.07); cursor: pointer; outline: none; }
.row[data-none] { cursor: default; }
.row .k { font-weight: 600; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row .k .tag { font-weight: 500; font-size: 10px; letter-spacing: 1px; color: var(--dim); margin-left: 6px; text-transform: uppercase; }
.row .k .tag.bad { color: var(--red); }
.row .v { font-family: 'Orbitron', monospace; font-size: 11px; text-align: right; white-space: nowrap; align-self: center; }
.row .s { grid-column: 1 / -1; font-size: 11px; color: var(--dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row .bar { grid-column: 1 / -1; display: flex; height: 3px; margin-top: 3px; background: rgba(255,255,255,.06); border-radius: 2px; overflow: hidden; }
.row .bar i { display: block; height: 100%; } .row .bar .d { background: var(--teal); } .row .bar .u { background: var(--amber); } .row .bar .x { background: var(--red); }
.row:hover .k, .row:focus-visible .k, .row.hot .k { color: #fff; text-shadow: 0 0 8px rgba(53,224,210,.7); }
.row.flash { animation: flash .9s ease-out; }
@keyframes flash { 0% { background: rgba(53,224,210,.28); } 100% { background: transparent; } }
.empty { color: var(--dim); font-size: 12px; padding: 6px 0; line-height: 1.35; }
.key { display: flex; gap: 12px; flex-wrap: wrap; font-size: 11px; color: var(--dim); margin-top: 6px; }
.key i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 5px; vertical-align: baseline; }

/* trail */
#trail { position: absolute; top: 14px; left: 334px; right: 324px; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; pointer-events: none; font-size: 13px; }
#trail button { pointer-events: auto; cursor: pointer; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 2px 11px; color: var(--text); max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#trail button:hover { border-color: var(--teal); color: #fff; }
#trail button.here { color: var(--teal); border-color: rgba(53,224,210,.6); cursor: default; }
#trail button.back { color: var(--amber); border-color: rgba(255,171,46,.5); }
#trail .sep { color: var(--dim); }
#trail .to { color: var(--dim); font-size: 11px; letter-spacing: 1.5px; text-transform: uppercase; }

/* connections strip */
#conns { left: 16px; right: 16px; bottom: 16px; height: 172px; display: flex; flex-direction: column; padding-bottom: 6px; }
#wrap.closed #conns { height: 36px; overflow: hidden; }
#conns .phead { cursor: pointer; user-select: none; }
#conns .phead .sub::after { content: ' ▾'; } #wrap.closed #conns .phead .sub::after { content: ' ▸'; }
.crow { display: grid; grid-template-columns: 74px minmax(0, 1.25fr) minmax(0, 1.5fr) 96px 74px 74px minmax(0, 0.8fr); gap: 0 12px; align-items: baseline; font-size: 12.5px; padding: 2px 0; border-bottom: 1px dotted rgba(255,255,255,.06); cursor: pointer; outline: none; }
.crow > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.crow .tm { color: var(--dim); font-size: 11px; font-variant-numeric: tabular-nums; }
.crow .dn { color: var(--teal); text-align: right; font-variant-numeric: tabular-nums; } .crow .up { color: var(--amber); text-align: right; font-variant-numeric: tabular-nums; }
.crow .pol, .crow .svc { color: var(--dim); font-size: 11.5px; }
.crow.blocked .who, .crow.blocked .where { color: var(--red); }
.crow:hover, .crow:focus-visible { background: rgba(53,224,210,.07); }
.crow.h { cursor: default; font-size: 10px; letter-spacing: 1.5px; text-transform: uppercase; color: var(--dim); border-bottom-color: var(--line); }
.crow.h:hover { background: none; } .crow.h .dn, .crow.h .up { color: var(--dim); }
.linkbtn { background: none; border: 0; color: var(--amber); font-size: 11px; letter-spacing: 1px; text-transform: uppercase; cursor: pointer; padding: 4px 0; }
.linkbtn:hover { text-decoration: underline; }

/* tooltip and detail */
#tip { position: absolute; left: 0; top: 0; display: none; pointer-events: none; z-index: 5; max-width: 360px;
  background: rgba(6, 16, 24, 0.94); border: 1px solid var(--line); border-radius: 4px; padding: 6px 10px; font-size: 12px; line-height: 1.3; }
#tip.on { display: block; }
#tip-head { font-family: 'Orbitron', monospace; font-size: 10px; letter-spacing: 1.5px; text-transform: uppercase; color: var(--teal); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#tip-body div { margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#tip-more { margin-top: 3px; font-size: 9px; letter-spacing: 1.5px; text-transform: uppercase; color: var(--dim); }
#tip-more:empty { display: none; }
#detail { display: none; left: 50%; top: 58px; transform: translateX(-50%); width: min(460px, calc(100% - 32px)); max-height: calc(100% - 90px); overflow-y: auto; z-index: 10; background: rgba(6, 16, 24, 0.95); scrollbar-width: thin; scrollbar-color: var(--line) transparent; }
#detail.open { display: block; }
#detail h2 { font-family: 'Orbitron', monospace; font-size: 15px; color: var(--teal); letter-spacing: 1.5px; user-select: text; padding-right: 26px; word-break: break-word; }
#detail-close { position: absolute; top: 8px; right: 10px; cursor: pointer; color: var(--dim); font-size: 16px; background: none; border: none; }
#detail-close:hover { color: var(--red); }
.r-section { margin-top: 12px; border-top: 1px solid rgba(53,224,210,.12); padding-top: 8px; }
.r-badges { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.r-badge { font-size: 10px; letter-spacing: 1px; border: 1px solid var(--line); border-radius: 3px; padding: 1px 7px; color: var(--text); }
.r-badge.warn { border-color: rgba(255,171,46,.5); color: var(--amber); } .r-badge.bad { border-color: rgba(255,59,78,.6); color: var(--red); }
dl { display: grid; grid-template-columns: auto 1fr; gap: 3px 14px; margin-top: 8px; font-size: 13px; }
dt { color: var(--dim); font-size: 11px; letter-spacing: 1px; text-transform: uppercase; align-self: baseline; }
dd { user-select: text; word-break: break-word; }
.r-hit { font-size: 12.5px; padding: 3px 0; border-bottom: 1px dotted rgba(255,255,255,.06); user-select: text; }
.r-hit .when { color: var(--dim); font-size: 11px; margin-right: 6px; font-variant-numeric: tabular-nums; }
.r-links { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 8px; font-size: 11px; }
.r-links a, .r-links button { color: var(--amber); text-decoration: none; letter-spacing: 1px; text-transform: uppercase; background: none; border: 0; cursor: pointer; font-size: 11px; padding: 0; }
.r-links a:hover, .r-links button:hover { text-decoration: underline; }
.r-dim { color: var(--dim); font-size: 11px; margin-top: 6px; line-height: 1.35; }
#toast { position: absolute; left: 50%; bottom: 204px; transform: translateX(-50%); display: none; max-width: min(560px, calc(100% - 40px)); background: rgba(6,16,24,.95); border: 1px solid rgba(255,171,46,.5); color: var(--amber); border-radius: 4px; padding: 6px 12px; font-size: 12.5px; z-index: 12; pointer-events: none; text-align: center; }
#toast.on { display: block; }
#tabs { display: none; }
/* A computer without a graphics card works out every frame on its processor. Blurring what
   lies behind each panel is the dearest part of that, so there the panels are simply darker. */
#wrap.soft .panel { backdrop-filter: none; -webkit-backdrop-filter: none; background: rgba(5, 14, 21, 0.9); }

/* Narrow screens: one strip on top, the lists become sheets opened from a bar at the bottom. */
@media (max-width: 1160px), (max-height: 560px) {
  #wrap { --g: 8px; --tabs-h: 44px; }
  #leftcol, #rightcol { display: contents; }
  #head { position: absolute !important; top: var(--g); left: var(--g); right: var(--g); padding: 8px 10px; }
  h1 { font-size: 15px; letter-spacing: 3px; }
  .stats { grid-template-columns: repeat(3, 1fr); grid-auto-flow: column; grid-template-rows: auto auto; gap: 0 8px; margin-top: 6px; }
  .stat-label { font-size: 9px; letter-spacing: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .stat-value { font-size: 14px; text-align: left; }
  #s-extra, #s-extra-l, .key { display: none; }
  #sound { padding: 2px 6px; }
  #trail { top: 116px; left: var(--g); right: var(--g); font-size: 12px; }
  #outside, #inside, #conns { display: none; position: absolute !important; top: auto; left: var(--g); right: var(--g); width: auto; height: auto;
    bottom: calc(var(--tabs-h) + var(--g) * 2); max-height: min(56%, 380px); background: rgba(6, 16, 24, 0.94); z-index: 8; }
  #outside.open, #inside.open, #conns.open { display: flex; }
  #wrap.closed #conns { height: auto; }
  #conns .phead .sub::after { content: '' !important; }
  .crow { grid-template-columns: 62px minmax(0, 1fr) minmax(0, 1.2fr) 64px 64px; }
  .crow .svc, .crow .pol { display: none; }
  #tabs { display: flex; gap: 6px; position: absolute; left: var(--g); right: var(--g); bottom: var(--g); height: var(--tabs-h); pointer-events: auto; }
  #tabs button { flex: 1; min-width: 0; font: 600 12px 'Rajdhani', system-ui, sans-serif; letter-spacing: 1.5px; text-transform: uppercase; color: var(--dim); background: var(--panel); border: 1px solid var(--line); border-radius: 4px; cursor: pointer; }
  #tabs button.active { color: var(--teal); border-color: rgba(53,224,210,.6); }
  #toast { bottom: calc(var(--tabs-h) + var(--g) * 3); }
  #detail { top: var(--g); max-height: calc(100% - var(--tabs-h) - var(--g) * 4); z-index: 20; }
  .lab { max-width: 150px; } .lab .t { font-size: 12.5px; } .lab .s { font-size: 10px; }
}
`;
