// The 3D scene: renderer, camera, bloom, and every actor. The card feeds it events;
// it never reads Home Assistant itself.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { buildWorld } from './world.js';
import { buildShield } from './shield.js';
import { buildEarth, EARTH_RADIUS } from './earth.js';
import { Particles } from './particles.js';
import { Meteors } from './meteors.js';
import { Couriers, buildGate, Satellites, GATE_POS } from './actors.js';
import { buildSwarm } from './swarm.js';
import { buildVpn, VPN_POS, VPN_COLOR } from './vpn.js';
import { reticleTexture, tagSprite } from './util.js';

const ORBIT_SPEED = 0.35;
const ORBIT_RESUME_MS = 8000;
// Pointing at a meteor holds it still, so it can be read and clicked.
const HIT_MOUSE = 26;            // how near the pointer must come, in pixels: a small rock is under 10 pixels across
const HIT_TOUCH = 36;            // a fingertip is less exact
const HOLD_GRACE_MS = 1000;      // it waits this long after the pointer leaves it
const HOLD_MAX_MS = 8000;        // and flies on after this long under a pointer that has stopped moving
const CATCH_IDLE_MS = 4000;      // a pointer left resting over the scene catches nothing
const WHITE = new THREE.Color(0xffffff);
// Every repeating term in the shaders (0.8, 1.4, 2.2, 5, 7 and 9 times the clock) comes round
// again after 10 pi seconds, so their clock can be wound back by whole multiples of that.
const SHADER_PERIOD = 10 * Math.PI;

// Is this browser drawing on the processor instead of a graphics card? (A virtual machine, a
// remote desktop, a browser with hardware acceleration switched off.) Every frame then costs
// real processor time, so the scene starts slow and plain there.
function softwareRenderer(gl) {
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String((ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || '');
    return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
  } catch { return false; }
}

export class DefenderScene {
  constructor(container, { base, lite = false, maxFps = 60, labels = true, onPick, onHover, isCovered, onStopped, onHit, onDropped, onArrive, onContextRestored } = {}) {
    this.container = container;
    this.lite = lite;
    this.minFrameMs = 1000 / Math.max(10, maxFps) - 1;
    this.t = 1;
    this.tBase = 0;             // how far the shaders' clock is wound back from this.t
    this.last = 0;
    this.lastRender = 0;
    this.running = false;
    this.disposed = false;

    const { w, h } = this.size();
    // No antialiasing on the canvas itself: the scene is drawn into the composer's own buffers
    // and only copied here, so it would smooth nothing and cost memory and a pass every frame.
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.software = softwareRenderer(r.getContext());
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, lite ? 1.25 : 1.75));
    r.setSize(w, h, false);
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.1;
    Object.assign(r.domElement.style, { width: '100%', height: '100%', display: 'block', touchAction: 'none' });
    container.appendChild(r.domElement);

    const scene = this.scene = new THREE.Scene();
    const camera = this.camera = new THREE.PerspectiveCamera(48, w / h, 0.1, 2000);
    camera.position.set(34, 38, 48);
    this.baseDist = camera.position.length();
    this.fittedPortrait = null;
    this.fitCamera();

    const controls = this.controls = new OrbitControls(camera, r.domElement);
    controls.target.set(0, 0, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.minDistance = 14;
    controls.maxDistance = 220;
    controls.autoRotate = true;
    controls.autoRotateSpeed = ORBIT_SPEED;
    this.orbitTimer = 0;
    controls.addEventListener('start', () => { controls.autoRotate = false; clearTimeout(this.orbitTimer); });
    controls.addEventListener('end', () => {
      clearTimeout(this.orbitTimer);
      this.orbitTimer = setTimeout(() => { controls.autoRotateSpeed = 0; controls.autoRotate = true; }, ORBIT_RESUME_MS);
    });

    this.composer = new EffectComposer(r);
    this.composer.addPass(new RenderPass(scene, camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.5, 0.55, 0.55);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.composer.setSize(w, h);

    const clock = () => this.t;
    this.world = buildWorld(scene, { lite, renderer: r });
    this.shield = buildShield(scene);
    this.earth = buildEarth(scene, { renderer: r, lite });
    this.particles = new Particles(scene, lite ? 2500 : 5000);
    this.particles.setPixelScale(h / 900);
    this.swarm = buildSwarm(scene, { particles: this.particles, earth: this.earth, clock });
    this.satellites = new Satellites(scene);
    this.couriers = new Couriers(scene, { base, shield: this.shield, particles: this.particles, onArrive });
    this.meteors = new Meteors(scene, { shield: this.shield, earth: this.earth, particles: this.particles, gatePos: GATE_POS, vpnPos: VPN_POS, onStopped, onHit, onDropped });
    this.gate = null;
    buildGate(scene, base).then(g => {
      if (this.disposed) return;
      g.group.position.copy(GATE_POS);
      g.group.lookAt(0, 0, 0);
      this.gate = g;
    });
    // The second way through the shield: the VPN tunnel (vpn.js). Hidden until the card has
    // something to show in it.
    this.vpn = buildVpn(scene);
    // A name tag on each of the two entrances, and the entrances themselves as things to point at.
    this.labels = labels !== false;
    this.gateTagAt = GATE_POS.clone().add(new THREE.Vector3(0, 3.3, 0));
    this.gateTag = null;
    this.drawTags();
    this.tagTimer = setTimeout(() => { if (!this.disposed) this.drawTags(); }, 2500);
    this.statics = [
      { ev: { kind: 'static', what: 'gate' }, ip: '', pos: GATE_POS, rad: 2.3, color: 0x35e0d2, held: false, gone: false, on: () => true },
      { ev: { kind: 'static', what: 'vpn' }, ip: '', pos: VPN_POS, rad: 1.5, color: VPN_COLOR, held: false, gone: false, on: () => this.vpn.group.visible },
    ];

    // Pointing at a meteor or courier holds it still, with a ring round it, so it can be read
    // and clicked; a click (not a drag) opens its details. Targets are found by where they
    // appear on screen, with a margin: a rock is a few pixels across and never stops moving.
    this.onHover = onHover;
    this.isCovered = isCovered;
    this.ptr = { x: 0, y: 0, cx: 0, cy: 0, in: false, touch: false, down: null, movedAt: -1e9 };
    this.vw = w;
    this.vh = h;
    this.hover = null;
    this._v = new THREE.Vector3();
    this._s = { x: 0, y: 0, ppu: 1 };
    this.reticle = new THREE.Sprite(new THREE.SpriteMaterial({
      map: reticleTexture(), transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.reticle.renderOrder = 9;
    this.reticle.visible = false;
    scene.add(this.reticle);
    const el = r.domElement;
    const track = e => {
      const b = el.getBoundingClientRect(), p = this.ptr;
      p.cx = e.clientX; p.cy = e.clientY;
      p.x = e.clientX - b.left; p.y = e.clientY - b.top;
      if (b.width && b.height) { this.vw = b.width; this.vh = b.height; }
      p.in = true;
      p.touch = e.pointerType === 'touch';
      p.movedAt = performance.now();
    };
    this._on = {
      pointermove: e => {
        track(e);
        const d = this.ptr.down;
        if (d && !d.drag && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6) { d.drag = true; this.release(); }   // a drag turns the view: let go
        this.seek(performance.now());
      },
      pointerdown: e => {
        track(e);
        this.ptr.down = { x: e.clientX, y: e.clientY, drag: false };
        // A finger cannot hover: hold what it lands on at once, so the tap cannot miss.
        if (this.ptr.touch) { const hit = this.pick(HIT_TOUCH); if (hit) this.hold(hit, performance.now()); }
      },
      pointerup: e => {
        const p = this.ptr, d = p.down;
        p.down = null;
        const click = d && !d.drag && Math.hypot(e.clientX - d.x, e.clientY - d.y) <= 6;
        if (click) track(e);
        const hit = !click ? null : this.hover && this.onTarget(this.hover) ? this.hover : this.pick(p.touch ? HIT_TOUCH : HIT_MOUSE);
        if (e.pointerType === 'touch') p.in = false;     // a lifted finger is no longer pointing at anything
        if (hit) onPick?.(hit.ev, hit.ip);
      },
      pointerleave: () => { this.ptr.in = false; },
      pointercancel: () => { this.ptr.in = false; this.ptr.down = null; },
    };
    for (const [type, fn] of Object.entries(this._on)) el.addEventListener(type, fn);

    // The browser can take the graphics context away (a driver reset, a phone short of memory)
    // and hand back an empty one. Earth's surface and the sky were painted once at the start
    // and are gone then, so the card is told to build the scene again.
    this._ctx = {
      webglcontextlost: e => { e.preventDefault(); this.contextLost = true; },
      webglcontextrestored: () => { this.contextLost = false; setTimeout(() => { if (!this.disposed) onContextRestored?.(); }, 0); },
    };
    for (const [type, fn] of Object.entries(this._ctx)) el.addEventListener(type, fn);

    this._frame = this.frame.bind(this);
  }

  size() {
    return { w: Math.max(50, this.container.clientWidth || 800), h: Math.max(50, this.container.clientHeight || 600) };
  }

  // The tags are pictures of text. The page's own font arrives after the scene is built, so
  // they are drawn once at the start and once more a little later, in the right letters.
  drawTags() {
    if (this.gateTag) { this.scene.remove(this.gateTag); this.gateTag.material.map.dispose(); this.gateTag.material.dispose(); }
    this.gateTag = tagSprite('FIREWALL', 0x35e0d2);
    this.gateTag.position.copy(this.gateTagAt);
    this.gateTag.visible = false;
    this.scene.add(this.gateTag);
    this.vpn.retag();
  }

  fitCamera() {
    const portrait = this.camera.aspect < 1;
    if (portrait === this.fittedPortrait) return;
    this.fittedPortrait = portrait;
    this.camera.position.setLength(this.baseDist * Math.min(1.8, Math.max(1, 1.1 / this.camera.aspect)));
  }

  resize() {
    if (this.disposed) return;
    const { w, h } = this.size();
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.fitCamera();
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.particles.setPixelScale(h / 900);
    this.vw = w;
    this.vh = h;
  }

  // Where a point of the scene appears on the canvas, in CSS pixels; ppu is pixels per scene
  // unit at that depth. Null when it is behind the camera or hidden behind Earth. The result
  // is one shared object: read it before the next call.
  toScreen(pos) {
    const cam = this.camera, c = cam.position, v = this._v;
    const dx = pos.x - c.x, dy = pos.y - c.y, dz = pos.z - c.z;
    const t = -(c.x * dx + c.y * dy + c.z * dz) / (dx * dx + dy * dy + dz * dz || 1);   // nearest the sight line comes to Earth's centre
    if (t > 0 && t < 1 && (c.x + dx * t) ** 2 + (c.y + dy * t) ** 2 + (c.z + dz * t) ** 2 < (EARTH_RADIUS * 0.96) ** 2) return null;
    v.copy(pos).applyMatrix4(cam.matrixWorldInverse);
    const depth = -v.z;
    if (depth < 1) return null;
    v.applyMatrix4(cam.projectionMatrix);
    const s = this._s;
    s.x = (v.x + 1) / 2 * this.vw;
    s.y = (1 - v.y) / 2 * this.vh;
    s.ppu = (this.vh / 2) * cam.projectionMatrix.elements[5] / depth;
    return s;
  }

  // The meteor or courier nearest the pointer on screen, if the pointer is within reach of it.
  // When there is none, the portal or the VPN hatch, which never move.
  pick(minPx) {
    const p = this.ptr;
    let best = null, bestD = Infinity;
    const test = (m, pos, rad, color) => {
      const s = this.toScreen(pos);
      if (!s) return;
      const d = Math.hypot(p.x - s.x, p.y - s.y);
      if (d < bestD && d <= Math.max(minPx, rad * s.ppu * 1.25 + 8)) { bestD = d; best = { m, pos, rad, color, minPx, ev: m.ev, ip: m.ip }; }
    };
    for (const m of this.meteors.active) test(m, m.rock.position, m.s, m.sev.color);
    for (const c of this.couriers.active) test(c, c.mesh.position, 1.1, 0x35e0d2);
    if (!best) for (const s of this.statics) if (s.on()) test(s, s.pos, s.rad, s.color);
    if (best && this.isCovered?.(p.cx, p.cy)) return null;      // a HUD panel is drawn over that spot
    return best;
  }

  // Is the pointer still on, or close beside, what it holds?
  onTarget(h) {
    const p = this.ptr;
    const s = p.in && !h.m.gone && this.toScreen(h.pos);
    return !!s && Math.hypot(p.x - s.x, p.y - s.y) <= Math.max(h.minPx, h.rad * s.ppu * 1.25 + 8) * 1.6;
  }

  hold(hit, now) {
    if (this.hover) {
      if (this.hover.m === hit.m) return;
      this.release();
    }
    hit.m.held = true;
    hit.since = hit.seenAt = now;
    this.hover = hit;
    this.renderer.domElement.style.cursor = 'pointer';
    this.reticle.material.color.set(hit.color).lerp(WHITE, 0.3);
    this.showHover();
  }

  release() {
    const h = this.hover;
    if (!h) return;
    h.m.held = false;
    this.hover = null;
    this.reticle.visible = false;
    this.renderer.domElement.style.cursor = '';
    this.onHover?.(null);
  }

  // Catch what the pointer is on, unless it is still on the one it already holds.
  seek(now) {
    const p = this.ptr, h = this.hover;
    if (h && this.onTarget(h)) { h.seenAt = now; return; }
    if (!p.in || p.touch || p.down || now - p.movedAt > CATCH_IDLE_MS) return;
    const hit = this.pick(HIT_MOUSE);
    if (hit) this.hold(hit, now);
  }

  // Once a frame: let go when the pointer has left, and keep the ring and the tag on the meteor.
  updateHover(now) {
    this.seek(now);
    const h = this.hover;
    if (!h) return;
    if (h.m.gone || now - h.seenAt > HOLD_GRACE_MS || now - Math.max(h.since, this.ptr.movedAt) > HOLD_MAX_MS) { this.release(); return; }
    this.showHover();
  }

  showHover() {
    const h = this.hover, s = this.toScreen(h.pos);
    this.reticle.visible = !!s;
    if (!s) { this.onHover?.(null); return; }
    const px = Math.max(46, h.rad * s.ppu * 3.4 + 18);          // the ring's width on screen
    this.reticle.position.copy(h.pos);
    this.reticle.scale.setScalar(px / s.ppu);
    this.reticle.material.rotation = this.t * 0.9;
    if (!this.ptr.touch) this.onHover?.({ ev: h.ev, ip: h.ip, x: s.x, y: s.y, r: px / 2 });
  }

  start() {
    if (this.running || this.disposed) return;
    this.running = true;
    this.last = performance.now();
    // Measure afresh after every pause; the first window (shader warm-up) does not count.
    this.perf = { frames: 0, since: this.last, level: this.perf?.level ?? 0, warm: true, lastFrame: this.last, gap: 0 };
    this.renderer.setAnimationLoop(this._frame);
  }

  stop() {
    this.running = false;
    this.renderer?.setAnimationLoop(null);
    this.release();
  }

  frame(now) {
    if (now - this.lastRender < this.minFrameMs) return;
    this.lastRender = now;
    const dt = Math.min(0.2, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.t += dt;
    const t = this.t;

    // The shaders keep time as 32-bit numbers. Left to grow for days, the clock itself would
    // move in visible steps (30 ms after three days) and every ripple and shimmer with it. So
    // it is wound back by whole periods now and then: nothing jumps, and it never gets large.
    if (t - this.tBase > 240) this.tBase += Math.floor((t - this.tBase - 120) / SHADER_PERIOD) * SHADER_PERIOD;
    const base = this.tBase;

    this.world.update(t, dt);
    this.shield.update(t, dt, base);
    this.shield.setEnergy(this.swarm.energy());
    this.earth.update(t, dt, base);
    this.swarm.update(t, dt);
    this.satellites.update(t);
    this.meteors.update(t, dt, t);
    this.couriers.update(t, dt, t);
    this.gate?.update(t - base);
    this.vpn.update(dt);
    this.particles.update(dt);

    const c = this.controls;
    if (this.hover) c.autoRotateSpeed = 0;        // the view stops turning too, or a held meteor would drift out from under the pointer
    else if (c.autoRotate && c.autoRotateSpeed < ORBIT_SPEED) c.autoRotateSpeed = Math.min(ORBIT_SPEED, c.autoRotateSpeed + dt * 0.15);
    c.update();
    this.camera.updateMatrixWorld();
    this.updateHover(now);
    // A tag is drawn over everything, so it is hidden while its entrance is behind Earth.
    if (this.gateTag) this.gateTag.visible = this.labels && !!this.toScreen(GATE_POS);
    this.vpn.showTag(this.labels && !!this.toScreen(VPN_POS));

    const shake = this.meteors.shake;
    let off = null;
    if (shake > 0.01) {
      off = new THREE.Vector3((Math.random() - 0.5), (Math.random() - 0.5), (Math.random() - 0.5)).multiplyScalar(shake * 1.2);
      this.camera.position.add(off);
    }
    this.composer.render();
    if (off) this.camera.position.sub(off);
    this.measure(now);
  }

  // Slow device? Every 3 seconds the frame rate is compared with what it should be (24 a
  // second, or four fifths of the cap when the cap is lower). A low rate has two possible
  // causes, and only one of them is a reason to lower the quality:
  //   * the browser is holding the tab back (it is behind another window, or its desktop is
  //     not on anyone's screen). Frames then come in fits and starts, so a stretch with a gap
  //     of more than 0.7 seconds between two frames is not judged at all;
  //   * drawing itself is slow. On a graphics card one frame is timed directly to make sure.
  //     Without one that timing means nothing (it reads 0 to 1 ms), so a steady low rate is
  //     taken at its word.
  // It never steps back up in a session.
  measure(now) {
    const p = this.perf ??= { frames: 0, since: now, level: 0, lastFrame: now, gap: 0 };
    p.gap = Math.max(p.gap || 0, now - (p.lastFrame ?? now));
    p.lastFrame = now;
    p.frames += 1;
    if (now - p.since < 3000) return;
    const fps = (p.frames * 1000) / (now - p.since), gap = p.gap;
    p.frames = 0; p.since = now; p.gap = 0; p.fps = Math.round(fps);
    if (p.warm) { p.warm = false; return; }
    if (gap > 700) return;                       // held back by the browser: says nothing about drawing
    const expected = Math.min(24, (1000 / (this.minFrameMs + 1)) * 0.8);
    if (fps >= expected || p.level >= 4) return;
    if (this.software) { this.applyLevel(p.level + 1); return; }
    const gl = this.renderer.getContext();
    gl.finish();
    const t0 = performance.now();
    this.composer.render();
    gl.finish();
    p.probeMs = Math.round(performance.now() - t0);
    p.since = performance.now();
    if (p.probeMs < 30) return;                  // drawing is quick: the tab is just being throttled
    this.applyLevel(p.level + 1);
  }

  // Quality levels: 0 full; 1 one screen pixel per pixel; 2 three quarters and no glow; 3 and 4
  // smaller still. Only ever lowered.
  applyLevel(level) {
    const p = this.perf ??= { frames: 0, since: performance.now(), level: 0 };
    p.level = Math.max(p.level, Math.min(4, level));
    const ratio = [null, 1, 0.75, 0.6, 0.45][p.level];
    if (ratio) {
      this.renderer.setPixelRatio(Math.min(this.renderer.getPixelRatio(), ratio));
      // The scene and the glow are drawn into the composer's own buffers, which keep the size
      // they were made with unless told: without this line a lower ratio only blurred the
      // picture and saved nothing.
      this.composer.setPixelRatio(this.renderer.getPixelRatio());
    }
    if (p.level >= 2) this.bloom.enabled = false;
    this.resize();
  }

  setMaxFps(fps) { this.minFrameMs = 1000 / Math.max(5, Number(fps) || 60) - 1; }

  // c: { sev, path, ip, k } from severity.js. Returns false when nothing could be drawn
  // (the sky is full); 'out' when the event is a streak leaving Earth, which never "lands".
  meteor(ev, c) {
    if (c.path === 'out') { this.swarm.spawnAlert(c.ip || ev.rip || '?', c.sev); return 'out'; }
    return this.meteors.spawn(ev, c) ? true : false;
  }
  courier(ev, opts) { return this.couriers.spawn(ev, opts); }
  outbound(target, opts) { this.swarm.spawnOut(target, opts); }
  setDevices(list) { this.satellites.setDevices(list); }
  // v: { state, dl, ul } for the VPN tunnel, or null for none (vpn.js).
  setVpn(v) { this.vpn.set(v); }
  // A real connection to the home VPN: a ship that goes in through the VPN hatch, not the portal.
  vpnLink(ev) { return this.couriers.spawn(ev, { via: VPN_POS, color: VPN_COLOR }); }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    clearTimeout(this.orbitTimer);
    clearTimeout(this.tagTimer);
    const el = this.renderer.domElement;
    for (const [type, fn] of Object.entries(this._on)) el.removeEventListener(type, fn);
    for (const [type, fn] of Object.entries(this._ctx)) el.removeEventListener(type, fn);
    this.release();
    this.controls.dispose();
    this.meteors.dispose();
    this.couriers.dispose();
    this.swarm.dispose();
    this.earth.dispose?.();
    this.world.dispose?.();
    this.scene.traverse(o => {
      o.geometry?.dispose?.();
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of mats) {
        for (const v of Object.values(m)) if (v && v.isTexture) v.dispose();
        m.dispose();
      }
    });
    this.composer.dispose?.();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    el.remove();
  }
}
