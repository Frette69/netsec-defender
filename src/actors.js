// Couriers (inbound traffic the gateway let in, through the gate), the gate itself,
// and satellites (your busiest devices) circling Earth. Ported from Edge-Defender's
// actors.js (MIT); the gate and courier models are Edge-Defender's Meshy models,
// shrunk for the web.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { SHIELD_RADIUS } from './shield.js';
import { EARTH_RADIUS } from './earth.js';
import { bearingToVec, glowTexture, ipColor, Trail } from './util.js';

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);
const modelCache = new Map();

// yawFix turns the model's nose onto local +Z, where lookAt points it.
export function loadModel(base, name, targetSize, yawFix = 0) {
  const key = `${base}|${name}|${targetSize}`;
  if (modelCache.has(key)) return modelCache.get(key);
  const promise = loader.loadAsync(new URL(`models/${name}.glb`, base).href).then(g => {
    const obj = g.scene;
    const box = new THREE.Box3().setFromObject(obj);
    const size = box.getSize(new THREE.Vector3()).length() || 1;
    obj.scale.setScalar(targetSize / size);
    const center = box.getCenter(new THREE.Vector3()).multiplyScalar(obj.scale.x);
    obj.position.sub(center);
    const yawed = new THREE.Group();
    yawed.rotation.y = yawFix;
    yawed.add(obj);
    const wrapper = new THREE.Group();
    wrapper.add(yawed);
    return wrapper;
  }).catch(err => { console.warn('netsec-defender: model', name, err); return null; });
  modelCache.set(key, promise);
  return promise;
}

// The stand-in courier (while, or if, the model cannot be loaded). Its shape and material are
// made once and shared: made afresh for every courier they were never freed.
let standInGeo = null, standInMat = null;
function placeholderCourier() {
  const g = new THREE.Group();
  standInGeo ??= new THREE.ConeGeometry(0.5, 1.8, 6);
  standInMat ??= new THREE.MeshStandardMaterial({ color: 0xd8e8ee, roughness: 0.3, metalness: 0.7, emissive: 0x1de0d0, emissiveIntensity: 0.5 });
  const body = new THREE.Mesh(standInGeo, standInMat);
  body.rotation.x = Math.PI / 2;
  g.add(body);
  return g;
}

export const GATE_AZ = Math.PI * 0.22;
export const GATE_POS = bearingToVec(GATE_AZ, 0.06, SHIELD_RADIUS + 5.5);

export class Couriers {
  constructor(scene, { base, shield, particles, gateGroup, onArrive }) {
    this.scene = scene; this.shield = shield; this.particles = particles; this.onArrive = onArrive;
    this.active = [];
    this.gatePos = GATE_POS.clone();
    this.model = null;
    loadModel(base, 'courier', 1.8, 1.05).then(m => { this.model = m; });
    if (gateGroup) { gateGroup.position.copy(this.gatePos); gateGroup.lookAt(0, 0, 0); }
  }

  // Returns false when the lane is full: the caller still logs the event.
  // via: where it passes the shield, when that is not the gate (the VPN hatch); color: its light.
  spawn(ev, { risky = false, via = null, color = null } = {}) {
    if (this.active.length > 40) return false;
    const start = via
      ? via.clone().setLength(95).add(new THREE.Vector3((Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6))
      : bearingToVec(GATE_AZ + (Math.random() - 0.5) * 0.2, 0.06 + (Math.random() - 0.5) * 0.1, 95);
    const light = color ?? (risky ? 0xffab2e : 0x2de0d0);
    const mesh = this.model ? this.model.clone(true) : placeholderCourier();
    mesh.position.copy(start);
    this.scene.add(mesh);
    const head = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: light, transparent: true, opacity: 0.7,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    head.scale.setScalar(2.6);
    this.scene.add(head);
    // held and go: as for meteors, a courier under the pointer waits where it is (scene.js).
    this.active.push({ mesh, head, ev, ip: ev.ip, phase: 0, held: false, go: 1, via: via || this.gatePos, trail: new Trail(this.scene, color ?? (risky ? 0xffab2e : 0x1fd8c8)) });
    return true;
  }

  remove(i) {
    const c = this.active[i];
    c.gone = true;
    this.scene.remove(c.mesh);
    this.scene.remove(c.head);
    c.head.material.dispose();
    c.trail.dispose(this.scene);
    this.active.splice(i, 1);
  }

  update(t, dt, now) {
    const target = new THREE.Vector3();
    for (let i = this.active.length - 1; i >= 0; i--) {
      const c = this.active[i];
      const p = c.mesh.position;
      if (c.phase === 0) target.copy(c.via);
      else target.copy(c.via).setLength(EARTH_RADIUS);
      const go = c.go = c.held ? 0 : Math.min(1, c.go + dt * 2.5);
      const speed = (c.phase === 0 ? 26 : 12) * go;
      const d = target.clone().sub(p);
      const dist = d.length();
      p.addScaledVector(d.normalize(), Math.min(dist, speed * dt));
      c.mesh.lookAt(target);
      c.head.position.copy(p);
      if (go > 0.05) c.trail.push(p);
      if (c.phase === 0 && dist < 1.2) {
        c.phase = 1;
        this.shield.addImpact(p.clone().normalize(), now, 0xffc24a, 1);   // golden admission ripple
      }
      if (c.phase === 1 && p.length() < EARTH_RADIUS + 0.6) {
        this.particles.burst(p, 0x2de0d0, 30, 4, 0.5, 0.8);
        this.remove(i);
        this.onArrive?.(c.ev);
      }
    }
  }

  dispose() { while (this.active.length) this.remove(this.active.length - 1); }
}

export async function buildGate(scene, base) {
  const group = new THREE.Group();
  scene.add(group);
  const model = await loadModel(base, 'gate', 7);
  let membrane = null;
  let swirl = null;
  if (model) {
    model.rotation.set(0.084, 0.016, 0);
    group.add(model);
    const swirlMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { uTime: { value: 0 } },
      vertexShader: /* glsl */`
        varying vec2 vUv;
        void main() { vUv = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */`
        varying vec2 vUv; uniform float uTime;
        void main() {
          float r = length(vUv);
          float a = atan(vUv.y, vUv.x);
          float spiral = 0.5 + 0.5 * sin(a * 4.0 + r * 11.0 - uTime * 2.2);
          float swirl2 = 0.5 + 0.5 * sin(a * -3.0 + r * 7.0 - uTime * 1.4);
          float fade = smoothstep(1.0, 0.55, r);
          float core = smoothstep(0.55, 0.0, r) * 0.5;
          vec3 col = vec3(0.15, 0.55, 0.9) * (spiral * 0.5 + swirl2 * 0.35 + core);
          gl_FragColor = vec4(col, (spiral * 0.35 + swirl2 * 0.25 + core) * fade);
        }`,
    });
    swirl = new THREE.Mesh(new THREE.CircleGeometry(1.85, 48), swirlMat);
    swirl.position.z = -0.4;
    const swirlBack = swirl.clone();
    swirlBack.position.z = 0.4;
    group.add(swirl, swirlBack);
  } else {
    const mat = new THREE.MeshStandardMaterial({ color: 0x1c232c, roughness: 0.4, metalness: 0.9, emissive: 0x2266aa, emissiveIntensity: 0.8 });
    group.add(new THREE.Mesh(new THREE.TorusGeometry(2.6, 0.3, 8, 6), mat));
    membrane = new THREE.Mesh(
      new THREE.CircleGeometry(2.2, 6),
      new THREE.MeshBasicMaterial({ color: 0x2288cc, transparent: true, opacity: 0.35, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }),
    );
    group.add(membrane);
  }
  const beamMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */`
      varying vec2 vUv; varying vec3 vNormal; varying vec3 vWorld;
      void main() {
        vUv = uv;
        vNormal = normalize(normalMatrix * normal);
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */`
      varying vec2 vUv; varying vec3 vNormal; varying vec3 vWorld;
      uniform float uTime;
      void main() {
        vec3 view = normalize(cameraPosition - vWorld);
        float grazing = 1.0 - abs(dot(view, normalize(vNormal)));
        float rim = pow(grazing, 1.6);
        float flow = 0.5 + 0.5 * sin(vUv.y * 26.0 + vUv.x * 6.2831 - uTime * 5.0);
        float ends = smoothstep(0.0, 0.12, vUv.y) * smoothstep(1.0, 0.8, vUv.y);
        vec3 col = mix(vec3(0.1, 0.65, 0.85), vec3(0.35, 0.9, 0.9), vUv.y);
        float a = (0.10 + rim * 0.5 + flow * 0.16) * ends;
        gl_FragColor = vec4(col * (0.5 + rim + flow * 0.4), a);
      }`,
  });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 1.5, 5.5, 24, 16, true), beamMat);
  beam.rotation.x = Math.PI / 2;
  beam.position.z = 2.75;
  group.add(beam);
  group.add(new THREE.PointLight(0x2288cc, 6, 18));
  return {
    group,
    update(t) {
      beamMat.uniforms.uTime.value = t;
      if (swirl) swirl.material.uniforms.uTime.value = t;
      if (membrane) { membrane.material.opacity = 0.25 + Math.sin(t * 2.2) * 0.12; membrane.rotation.z = t * 0.3; }
    },
  };
}

// Satellites: one per busiest device (sensor.network_flows devices), coloured by
// address, sized by traffic, circling Earth.
export class Satellites {
  constructor(scene) {
    this.scene = scene;
    this.geo = new THREE.SphereGeometry(0.3, 16, 16);
    this.mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.mesh = new THREE.InstancedMesh(this.geo, this.mat, 10);
    this.mesh.count = 0;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.mesh);
    this.halos = [];
    this.slots = [];
    this.m4 = new THREE.Matrix4();
    this.key = '';
  }
  setDevices(list) {
    const rows = (list || []).slice(0, 10);
    const key = rows.map(r => r.n).join('|');
    const maxB = Math.max(1, ...rows.map(r => (r.in || 0) + (r.out || 0)));
    this.slots = rows.map((row, i) => ({
      name: row.n,
      r: EARTH_RADIUS + 1.8 + i * 0.55,
      sp: 0.35 + (i % 3) * 0.15,
      ph: (i / Math.max(1, rows.length)) * Math.PI * 2,
      inc: (i % 2 ? 1 : -1) * (0.25 + (i % 4) * 0.12),
      scale: 0.7 + 1.1 * Math.sqrt(((row.in || 0) + (row.out || 0)) / maxB),
      color: ipColor(row.ip || row.n),
    }));
    this.mesh.count = this.slots.length;
    while (this.halos.length < this.slots.length) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }));
      this.scene.add(s);
      this.halos.push(s);
    }
    for (let i = 0; i < this.halos.length; i++) {
      const alive = i < this.slots.length;
      this.halos[i].visible = alive;
      if (alive) { this.mesh.setColorAt(i, this.slots[i].color); this.halos[i].material.color.copy(this.slots[i].color); }
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.key = key;
  }
  update(t) {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      const a = s.ph + t * s.sp;
      const x = Math.cos(a) * s.r, z = Math.sin(a) * s.r;
      const y = Math.sin(a) * s.r * s.inc;
      this.m4.makeScale(s.scale, s.scale, s.scale);
      this.m4.setPosition(x, y, z * Math.cos(s.inc));
      this.mesh.setMatrixAt(i, this.m4);
      const halo = this.halos[i];
      halo.position.set(x, y, z * Math.cos(s.inc));
      halo.scale.setScalar(s.scale * 2.2);
      halo.material.opacity = 0.4 + 0.2 * Math.sin(t * 1.6 + s.ph);
    }
    if (this.slots.length) this.mesh.instanceMatrix.needsUpdate = true;
  }
}
