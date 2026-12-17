// Outbound wisps: strings of light leaving Earth for the internet. The steady
// stream follows the real upload rate and heads for your real top destinations;
// an alert about one of your own devices reaching out leaves as a thick streak in
// the alert's colour. Adapted from Edge-Defender's swarm.js (MIT).
import * as THREE from 'three';
import { EARTH_RADIUS } from './earth.js';
import { ipBearing, bearingToVec, glowTexture, Trail } from './util.js';

const MAX_WISPS = 70;
const ESCAPE_RADIUS = 80;

export function buildSwarm(scene, { particles, earth, clock } = {}) {
  const active = [];
  let energy = 0.5;
  const q = new THREE.Quaternion();

  function spawn(target, { color = 0x53b8ff, size = 0.75, speed = 12, curl = 0.6, trailLen = 26, alert = false } = {}) {
    if (!alert && active.length >= MAX_WISPS) return;
    const { azimuth, elevation } = ipBearing(target || '0.0.0.0');
    const dir = bearingToVec(azimuth + (Math.random() - 0.5) * 0.25, elevation * 0.55 + (Math.random() - 0.5) * 0.2, 1);
    const pos = dir.clone().multiplyScalar(EARTH_RADIUS * 1.08);
    const vel = dir.clone().multiplyScalar(speed)
      .addScaledVector(new THREE.Vector3(-dir.z, (Math.random() - 0.5) * 0.8, dir.x), (Math.random() - 0.5) * 3);
    const head = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    head.scale.setScalar(size);
    head.position.copy(pos);
    scene.add(head);
    active.push({ pos, vel, head, color, alert, curlAxis: new THREE.Vector3().randomDirection(), curlRate: curl * (0.6 + Math.random() * 0.8), trail: new Trail(scene, color, trailLen) });
    if (alert && earth && clock) earth.addImpact(dir, clock(), color, 0.3);
  }

  function kill(i) {
    const w = active[i];
    w.trail.dispose(scene);
    scene.remove(w.head);
    w.head.material.dispose();
    active.splice(i, 1);
  }

  const tmpC = new THREE.Color();
  return {
    // A normal outbound connection toward a destination address or name.
    spawnOut(target, { dns = false } = {}) {
      spawn(target, { color: dns ? 0xbfe8ff : 0x53b8ff, size: dns ? 0.9 : 0.7 });
      energy = Math.min(1, energy + 0.01);
    },
    // An alert: one of your devices opened a connection to something flagged.
    spawnAlert(target, sev) {
      spawn(target, { color: sev.color, size: 1.2 + sev.size * 0.6, speed: 9, curl: 0.2, trailLen: 44, alert: true });
    },
    energy: () => energy,
    update(t, dt) {
      energy = Math.max(0.35, energy - dt * 0.008);
      for (let i = active.length - 1; i >= 0; i--) {
        const w = active[i];
        q.setFromAxisAngle(w.curlAxis, w.curlRate * dt);
        w.vel.applyQuaternion(q);
        w.vel.addScaledVector(w.pos.clone().normalize(), 2.2 * dt);
        w.pos.addScaledVector(w.vel, dt);
        w.head.position.copy(w.pos);
        const r = w.pos.length();
        w.head.material.opacity = 0.9 * Math.max(0, 1 - (r - EARTH_RADIUS) / (ESCAPE_RADIUS - EARTH_RADIUS));
        w.trail.push(w.pos);
        if (w.alert && particles && Math.random() < dt * 30) {
          tmpC.set(w.color);
          particles.emit(w.pos, (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, tmpC, 0.6, 0.6, 0.94);
        }
        if (r > ESCAPE_RADIUS) kill(i);
      }
    },
    dispose() { while (active.length) kill(active.length - 1); },
  };
}
