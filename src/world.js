// Static space scenery: nebula-tinted starfield, distant planets, asteroid belt,
// faint orbital guide rings. Ported from Edge-Defender's world.js (MIT).
import * as THREE from 'three';
import { bakeEquirect, EQUIRECT_UV } from './bake.js';

export const SUN_DIR = new THREE.Vector3(60, 90, 40).normalize();

export function buildWorld(scene, { lite = false, renderer } = {}) {
  const disposables = [];
  const track = o => { disposables.push(o); return o; };

  for (const [count, size, spread] of [[lite ? 1800 : 3500, 0.9, 900], [lite ? 500 : 900, 1.8, 700]]) {
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const c = new THREE.Color();
    const v = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      v.randomDirection().multiplyScalar(spread * (0.7 + Math.random() * 0.3));
      pos.set([v.x, v.y, v.z], i * 3);
      c.setHSL(0.5 + Math.random() * 0.15, Math.random() * 0.5, 0.55 + Math.random() * 0.4);
      col.set([c.r, c.g, c.b], i * 3);
    }
    const g = track(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    scene.add(new THREE.Points(g, track(new THREE.PointsMaterial({ size, vertexColors: true, sizeAttenuation: true, transparent: true, opacity: 0.85, depthWrite: false }))));
  }

  // Nebula: baked once into a texture (see bake.js), then just looked up per pixel.
  const nebulaRT = bakeEquirect(renderer, /* glsl */`
    float n = fbm(dir * 3.0);
    float m = fbm(dir * 6.0 + vec3(5.0, 1.0, 3.0));
    vec3 deep = vec3(0.006, 0.02, 0.05);
    vec3 teal = vec3(0.03, 0.22, 0.26) * smoothstep(0.45, 0.85, n);
    vec3 violet = vec3(0.13, 0.05, 0.22) * smoothstep(0.5, 0.9, m);
    gl_FragColor = vec4(sqrt(deep + teal * 0.8 + violet * 0.6), 1.0);`, lite ? 512 : 1024, lite ? 256 : 512);
  disposables.push(nebulaRT);
  const nebulaMat = track(new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    uniforms: { uMap: { value: nebulaRT.texture } },
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      varying vec3 vDir; uniform sampler2D uMap;
      ${EQUIRECT_UV}
      void main() { vec3 c = texture2D(uMap, equirectUv(normalize(vDir))).rgb; gl_FragColor = vec4(c * c, 1.0); }`,
  }));
  scene.add(new THREE.Mesh(track(new THREE.SphereGeometry(950, 32, 32)), nebulaMat));

  const planet = (r, pos, colA, colB, emissive = 0) => {
    const m = new THREE.Mesh(
      track(new THREE.SphereGeometry(r, 48, 48)),
      track(new THREE.MeshStandardMaterial({ color: colA, emissive: colB, emissiveIntensity: emissive, roughness: 0.9, metalness: 0.1 })),
    );
    m.position.copy(pos);
    scene.add(m);
    return m;
  };
  planet(38, new THREE.Vector3(-260, 60, -340), 0x3a4a58, 0x0a2a33, 0.25);
  planet(16, new THREE.Vector3(230, -40, -290), 0x27515c, 0x0e3d46, 0.35);
  const moon = planet(7, new THREE.Vector3(180, 90, -220), 0x6a6f78, 0x101318, 0.1);

  // Asteroid belt far out: scenery only, it carries no data.
  const rockGeo = track(new THREE.IcosahedronGeometry(1, 0));
  const rockMat = track(new THREE.MeshStandardMaterial({ color: 0x4b4f58, roughness: 1, metalness: 0.2, emissive: 0x0a1418, emissiveIntensity: 0.4 }));
  const N_ROCKS = lite ? 140 : 260;
  const rocks = new THREE.InstancedMesh(rockGeo, rockMat, N_ROCKS);
  const rockData = [];
  for (let i = 0; i < N_ROCKS; i++) {
    rockData.push({ a: Math.random() * Math.PI * 2, r: 130 + Math.random() * 60, y: (Math.random() - 0.5) * 24, sp: 0.008 + Math.random() * 0.015, rot: new THREE.Euler(Math.random() * 3, Math.random() * 3, 0), scale: 0.5 + Math.random() * 2.2 });
  }
  rocks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  rocks.frustumCulled = false;
  scene.add(rocks);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();

  const ringMat = track(new THREE.LineBasicMaterial({ color: 0x35e0d2, transparent: true, opacity: 0.10 }));
  for (const r of [24, 42, 66, 95]) {
    const pts = [];
    for (let i = 0; i <= 128; i++) {
      const a = (i / 128) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r));
    }
    scene.add(new THREE.Line(track(new THREE.BufferGeometry().setFromPoints(pts)), ringMat));
  }

  scene.add(new THREE.AmbientLight(0x223540, 1.4));
  const key = new THREE.DirectionalLight(0x9fd8e8, 1.6);
  key.position.copy(SUN_DIR).multiplyScalar(120);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x3b2a66, 1.0);
  rim.position.set(-80, -30, -60);
  scene.add(rim);

  return {
    update(t, dt) {
      moon.position.x = 180 + Math.sin(t * 0.02) * 14;
      for (let i = 0; i < N_ROCKS; i++) {
        const d = rockData[i];
        d.a += d.sp * dt;
        d.rot.x += dt * 0.1; d.rot.y += dt * 0.07;
        q.setFromEuler(d.rot);
        s.setScalar(d.scale);
        p.set(Math.cos(d.a) * d.r, d.y, Math.sin(d.a) * d.r);
        m4.compose(p, q, s);
        rocks.setMatrixAt(i, m4);
      }
      rocks.instanceMatrix.needsUpdate = true;
    },
    dispose() { for (const d of disposables) d.dispose?.(); },
  };
}
