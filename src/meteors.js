// Meteors: one per real event. Size and colour come from the severity (severity.js).
// Blocked ones break up on the shield; alerted ones punch through and hit Earth.
import * as THREE from 'three';
import { SHIELD_RADIUS } from './shield.js';
import { EARTH_RADIUS } from './earth.js';
import { IMPACT, stopsAtShield } from './severity.js';
import { ipBearing, bearingToVec, glowTexture, labelSprite, fmt, Trail } from './util.js';

const MAX_ACTIVE = 120;

// Lumpy rock geometry: an icosphere pushed in and out by value noise.
function rockGeometry(seed) {
  const g = new THREE.IcosahedronGeometry(1, 3);
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  const h = (x, y, z) => { const s = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719 + seed * 4.7) * 43758.5453; return s - Math.floor(s); };
  const n3 = (x, y, z) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const xf = x - xi, yf = y - yi, zf = z - zi;
    const u = xf * xf * (3 - 2 * xf), w = yf * yf * (3 - 2 * yf), q = zf * zf * (3 - 2 * zf);
    const l = (a, b, t) => a + (b - a) * t;
    return l(l(l(h(xi, yi, zi), h(xi + 1, yi, zi), u), l(h(xi, yi + 1, zi), h(xi + 1, yi + 1, zi), u), w),
      l(l(h(xi, yi, zi + 1), h(xi + 1, yi, zi + 1), u), l(h(xi, yi + 1, zi + 1), h(xi + 1, yi + 1, zi + 1), u), w), q);
  };
  const stretch = new THREE.Vector3(1 + (seed % 3) * 0.12, 0.85 + (seed % 2) * 0.1, 1);
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const d = 0.72 + 0.42 * n3(v.x * 1.6 + 3, v.y * 1.6, v.z * 1.6) + 0.12 * n3(v.x * 5, v.y * 5 + 7, v.z * 5);
    v.multiplyScalar(d).multiply(stretch);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

export class Meteors {
  constructor(scene, { shield, earth, particles, gatePos, vpnPos, onStopped, onHit, onDropped }) {
    this.scene = scene;
    this.shield = shield;
    this.earth = earth;
    this.particles = particles;
    this.gatePos = gatePos;
    this.vpnPos = vpnPos || gatePos;
    this.onStopped = onStopped;
    this.onHit = onHit;
    this.onDropped = onDropped;
    this.active = [];
    this.geos = [0, 1, 2, 3, 4, 5].map(rockGeometry);
    this.mats = new Map();
    // A fixed pair of lights rides the two biggest meteors, so the light count
    // never changes and no material has to recompile mid-flight.
    this.lights = [0, 1].map(() => { const l = new THREE.PointLight(0xff3344, 0, 16, 1.8); scene.add(l); return l; });
    this.rings = [];
    this.shake = 0;
    this._v = new THREE.Vector3();
    this._c = new THREE.Color();
    this._white = new THREE.Color(1, 0.95, 0.85);
    this._hot = new THREE.Color();
  }

  material(sev) {
    if (!this.mats.has(sev.key)) {
      this.mats.set(sev.key, new THREE.MeshStandardMaterial({
        color: 0x6e5d52, roughness: 0.9, metalness: 0.05, flatShading: true,
        emissive: sev.color, emissiveIntensity: 0.03 + sev.glow * 0.05,
      }));
    }
    return this.mats.get(sev.key);
  }

  // ev: the source event; c: { sev, path, ip, k } from severity.js.
  // Returns the meteor, or null when the sky is full: the caller still counts the event.
  spawn(ev, c) {
    const { sev, path } = c;
    if (this.active.length >= MAX_ACTIVE) {
      const small = this.active.findIndex(m => m.sev.size < 1 && m.k === 1);
      if (small < 0 || (sev.size < 1 && !(c.k > 1))) return null;
      const gone = this.active[small];
      this.remove(small);
      this.onDropped?.(gone.ev, gone);      // made room for something bigger: its event is still counted
    }
    const ip = c.ip || '?';
    let { azimuth, elevation } = ipBearing(ip);
    let start;
    if (path === 'inside') {
      start = bearingToVec(azimuth, elevation * 0.8, SHIELD_RADIUS - 1.6);
      this.particles.burst(start, sev.color, 70, 6, 0.9, 1.1);
    } else if (path === 'gate' || path === 'vpn') {
      const g = (path === 'vpn' ? this.vpnPos : this.gatePos).clone().normalize();
      start = g.multiplyScalar(88).add(new THREE.Vector3((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8));
    } else {
      start = bearingToVec(azimuth + (Math.random() - 0.5) * 0.12, elevation * 0.6 + (Math.random() - 0.5) * 0.1, 84 + Math.random() * 14 + sev.size * 2);
    }
    const geo = this.geos[(Math.random() * this.geos.length) | 0];
    const rock = new THREE.Mesh(geo, this.material(sev));
    const s = sev.size * (0.85 + Math.random() * 0.3);
    rock.scale.setScalar(s);
    rock.position.copy(start);
    this.scene.add(rock);

    const head = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: sev.color, transparent: true, opacity: 0.45,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    head.scale.setScalar(s * (1.3 + sev.glow * 0.5));
    this.scene.add(head);

    // Aim: blocked, gate and VPN meteors at the shield, the rest at Earth, slightly off-centre.
    const aim = new THREE.Vector3().randomDirection().multiplyScalar(path === 'vpn' ? 0.5 : stopsAtShield(path) ? 2.5 : EARTH_RADIUS * 0.55);
    if (path === 'gate') aim.add(this.gatePos.clone().multiplyScalar(0.7));
    if (path === 'vpn') aim.add(this.vpnPos.clone().multiplyScalar(0.7));
    const vel = aim.sub(start).normalize().multiplyScalar(sev.speed);
    const axis = new THREE.Vector3().randomDirection();
    const m = {
      ev, ip, sev, path, rock, head, vel, axis, s,
      k: c.k > 1 ? c.k : 1,
      spin: (0.6 + Math.random() * 1.4) / Math.sqrt(sev.size),
      breached: path === 'inside',
      trail: new Trail(this.scene, sev.color, Math.round(18 + sev.size * 6)),
      emitAcc: 0,
      age: 0,
      held: false,                             // the pointer is on it (scene.js): it waits where it is
      go: 1,                                   // 0 while held, easing back to 1 once let go
    };
    if (m.k > 1) {                             // a burst: one rock for many packets, labelled with how many
      m.label = labelSprite(`×${fmt(m.k)}`, sev.color);
      m.label.position.copy(start);
      this.scene.add(m.label);
    }
    this.active.push(m);
    if (sev.key === 'veryhigh') this.shield.flashAlarm(2.5);
    return m;
  }

  remove(i) {
    const m = this.active[i];
    m.gone = true;
    this.scene.remove(m.rock);
    this.scene.remove(m.head);
    m.head.material.dispose();
    if (m.label) { this.scene.remove(m.label); m.label.material.map.dispose(); m.label.material.dispose(); }
    m.trail.dispose(this.scene);
    this.active.splice(i, 1);
  }

  ring(at, normal, color, size) {
    let r = this.rings.find(x => !x.alive);
    if (!r) {
      const mesh = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 64), new THREE.MeshBasicMaterial({
        transparent: true, opacity: 0, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false,
      }));
      this.scene.add(mesh);
      r = { mesh };
      this.rings.push(r);
    }
    r.alive = true; r.t = 0; r.size = size;
    r.mesh.material.color.set(color);
    r.mesh.position.copy(at);
    r.mesh.lookAt(this._v.copy(at).add(normal));
  }

  update(t, dt, now) {
    const p = this._v;
    for (let i = this.active.length - 1; i >= 0; i--) {
      const m = this.active[i];
      // Held under the pointer it stops dead, still turning; let go, it picks up speed again.
      // Time spent held is not flight time, so holding one never makes it count as lost.
      const go = m.go = m.held ? 0 : Math.min(1, m.go + dt * 2.5);
      m.age += dt * go;
      const pos = m.rock.position;
      // A slight pull toward the centre bends long approaches into an arc.
      const dist = pos.length();
      const pull = pos.clone().multiplyScalar(-1 / Math.max(dist, 1)).multiplyScalar(dt * 1.5 * go);
      m.vel.add(pull).setLength(m.sev.speed * (m.path === 'inside' ? 0.8 : 1) * (0.75 + 0.25 * Math.min(1, dist / 40)));
      pos.addScaledVector(m.vel, dt * go);
      m.rock.rotateOnAxis(m.axis, m.spin * dt * (0.35 + 0.65 * go));
      m.head.position.copy(pos).addScaledVector(m.vel, -m.s * 0.9 / m.sev.speed);   // glow sits behind the rock
      m.head.material.opacity = 0.38 + 0.14 * Math.sin(t * 13 + i);
      if (m.label) m.label.position.set(pos.x, pos.y + m.s + 1.3, pos.z);
      if (go > 0.05) m.trail.push(pos);

      // Embers shed behind the rock: more and hotter for bigger meteors.
      m.emitAcc += dt * (18 + m.sev.size * 40) * go;
      const back = m.vel.clone().normalize().multiplyScalar(-m.sev.speed * 0.25);
      this._c.set(m.sev.color);
      while (m.emitAcc >= 1) {
        m.emitAcc -= 1;
        const j = m.s * 0.55;
        p.set(pos.x + (Math.random() - 0.5) * j, pos.y + (Math.random() - 0.5) * j, pos.z + (Math.random() - 0.5) * j);
        const hot = Math.random() < 0.35;            // some embers burn white-hot near the rock
        const col = hot ? this._hot.copy(this._c).lerp(this._white, 0.55) : this._c;
        this.particles.emit(p, back.x + (Math.random() - 0.5) * 3, back.y + (Math.random() - 0.5) * 3, back.z + (Math.random() - 0.5) * 3,
          col, (hot ? 0.5 : 0.8) + m.sev.size * (hot ? 0.35 : 0.55), (hot ? 0.3 : 0.55) + m.sev.size * 0.22, 0.93);
      }

      const r = pos.length();
      const dir = pos.clone().normalize();
      if (stopsAtShield(m.path) && r <= SHIELD_RADIUS + m.s * 0.4) {
        const many = m.k > 1 ? Math.min(3, 1 + Math.log10(m.k) * 0.6) : 1;     // a burst shatters into more pieces
        this.shield.addImpact(dir, now, m.sev.color, (0.8 + m.sev.size * 0.25) * Math.min(1.6, many));
        this.particles.burst(pos, 0x6b5a50, Math.round((20 + m.sev.size * 25) * many), 6 + m.sev.size * 2, 0.55, 1.1);
        this.particles.burst(pos, m.sev.color, Math.round((30 + m.sev.size * 35) * many), 8 + m.sev.size * 2, 0.7, 0.9);
        this.remove(i);
        this.onStopped?.(m.ev, m);
        continue;
      }
      if (!m.breached && r <= SHIELD_RADIUS) {
        m.breached = true;
        this.shield.addImpact(dir, now, m.sev.color, 1.3 + m.sev.size * 0.3);
        this.particles.burst(pos, m.sev.color, 40 + m.sev.size * 12, 5, 0.6, 0.8);
      }
      if (!stopsAtShield(m.path) && r <= EARTH_RADIUS + m.s * 0.35) {
        const strength = IMPACT[m.sev.key] ?? 0.4;
        this.earth.addImpact(dir, now, m.sev.color, strength);
        const at = dir.clone().multiplyScalar(EARTH_RADIUS * 1.01);
        this.particles.spray(at, dir, m.sev.color, Math.round(60 + strength * 160), 6 + strength * 10, 0.7 + strength * 0.6, 1.2 + strength);
        this.particles.spray(at, dir, 0xfff0d0, Math.round(20 + strength * 50), 4 + strength * 6, 0.5, 0.7);
        this.ring(at, dir, m.sev.color, 2 + strength * 7);
        this.shake = Math.max(this.shake, strength * 0.9);
        this.remove(i);
        this.onHit?.(m.ev, m);
        continue;
      }
      if (m.age > 40) { this.remove(i); this.onDropped?.(m.ev, m); }   // never arrived (should not happen): still counted
    }

    // The two lights follow the biggest meteors in flight.
    const big = this.active.filter(m => m.sev.size >= 1.4).sort((a, b) => b.sev.size - a.sev.size);
    this.lights.forEach((l, k) => {
      const m = big[k];
      if (m) { l.position.copy(m.rock.position).addScaledVector(m.vel, -m.s * 1.6 / m.sev.speed); l.color.set(m.sev.color); l.intensity = 6 * m.sev.glow; }
      else l.intensity = 0;
    });

    for (const ring of this.rings) {
      if (!ring.alive) continue;
      ring.t += dt;
      const f = ring.t / 1.6;
      if (f >= 1) { ring.alive = false; ring.mesh.material.opacity = 0; continue; }
      ring.mesh.scale.setScalar(0.3 + f * ring.size);
      ring.mesh.material.opacity = 0.9 * (1 - f);
    }
    this.shake = Math.max(0, this.shake - dt * 0.9);
  }

  dispose() {
    while (this.active.length) this.remove(this.active.length - 1);
    for (const g of this.geos) g.dispose();
    for (const m of this.mats.values()) m.dispose();
    for (const r of this.rings) { this.scene.remove(r.mesh); r.mesh.geometry.dispose(); r.mesh.material.dispose(); }
    for (const l of this.lights) this.scene.remove(l);
  }
}
