// Home: a procedural Earth inside the shield, with oceans, continents, ice caps,
// night-side city lights, a drifting cloud layer and an atmosphere glow. The surface
// and clouds are generated once into textures at start-up (bake.js); per frame only
// lighting and impact scars are computed. Meteors that get through leave glowing
// scars that rotate with the planet and fade.
import * as THREE from 'three';
import { SUN_DIR } from './world.js';
import { bakeEquirect, EQUIRECT_UV } from './bake.js';

export const EARTH_RADIUS = 4.6;
const MAX_HITS = 12;

export function buildEarth(scene, { renderer, lite = false } = {}) {
  const group = new THREE.Group();
  group.rotation.z = 0.41;                       // axial tilt
  scene.add(group);

  const W = lite ? 512 : 1024, H = W / 2;
  // rgb: sqrt(albedo). Alpha stays 1: a channel left at 0 here came back black on some drivers.
  const surfaceRT = bakeEquirect(renderer, /* glsl */`
    vec3 n = dir;
    float h = fbm(n * 1.6 + vec3(1.7, 0.3, 4.1));
    float h2 = fbm(n * 4.8 + vec3(7.1, 2.2, 0.4));
    float e = h * 0.78 + h2 * 0.22;
    float land = smoothstep(0.505, 0.525, e);
    float alat = abs(n.y);                       // 'lat' is already taken by the bake wrapper
    float ice = smoothstep(0.80, 0.88, alat + (h2 - 0.5) * 0.25);
    vec3 ocean = mix(vec3(0.004, 0.025, 0.09), vec3(0.02, 0.13, 0.26), smoothstep(0.38, 0.505, e));
    float dry = smoothstep(0.42, 0.62, fbm(n * 2.7 + vec3(3.0, 9.0, 1.0)));
    vec3 ground = mix(vec3(0.07, 0.20, 0.07), vec3(0.42, 0.34, 0.19), dry * (1.0 - alat * 0.8));
    ground = mix(ground, vec3(0.30, 0.28, 0.25), smoothstep(0.60, 0.70, e));
    vec3 albedo = mix(ocean, ground, land);
    albedo = mix(albedo, vec3(0.82, 0.88, 0.94), ice);
    gl_FragColor = vec4(sqrt(albedo), 1.0);`, W, H);
  // r: cloud cover, g: city lights (land only, no ice)
  const cloudRT = bakeEquirect(renderer, /* glsl */`
    float c = fbm(dir * 2.4 + vec3(11.0, 4.0, 2.0));
    float a = smoothstep(0.52, 0.76, c) * 0.75;
    vec3 n = dir;
    float h = fbm(n * 1.6 + vec3(1.7, 0.3, 4.1));
    float h2 = fbm(n * 4.8 + vec3(7.1, 2.2, 0.4));
    float land = smoothstep(0.505, 0.525, h * 0.78 + h2 * 0.22);
    float ice = smoothstep(0.80, 0.88, abs(n.y) + (h2 - 0.5) * 0.25);
    float city = smoothstep(0.62, 0.84, noise(n * 42.0)) * smoothstep(0.45, 0.72, noise(n * 13.0)) * land * (1.0 - ice);
    gl_FragColor = vec4(a, city, 0.0, 1.0);`, W, H);

  const hits = [];
  const uHits = new Float32Array(MAX_HITS * 4);
  const uHitCol = new Float32Array(MAX_HITS * 4);

  const earthMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uSun: { value: SUN_DIR.clone() }, uHits: { value: uHits }, uHitCol: { value: uHitCol }, uSurf: { value: surfaceRT.texture }, uExtra: { value: cloudRT.texture } },
    vertexShader: /* glsl */`
      varying vec3 vObj; varying vec3 vWN; varying vec3 vWorld;
      void main() {
        vObj = position;
        vWN = normalize(mat3(modelMatrix) * normal);
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */`
      #define MAX_HITS ${MAX_HITS}
      varying vec3 vObj; varying vec3 vWN; varying vec3 vWorld;
      uniform float uTime; uniform vec3 uSun; uniform sampler2D uSurf; uniform sampler2D uExtra;
      uniform vec4 uHits[MAX_HITS]; uniform vec4 uHitCol[MAX_HITS];
      ${EQUIRECT_UV}
      void main() {
        vec3 n = normalize(vObj);
        vec2 uv = equirectUv(n);
        vec3 sf = texture2D(uSurf, uv).rgb;
        vec3 albedo = sf * sf;
        float city = texture2D(uExtra, uv).g;
        float water = smoothstep(0.03, 0.07, albedo.b - max(albedo.r, albedo.g)) * (1.0 - smoothstep(0.5, 0.7, albedo.g));

        vec3 N = normalize(vWN);
        float ndl = dot(N, uSun);
        float diff = max(ndl, 0.0);
        float day = smoothstep(-0.18, 0.22, ndl);
        vec3 V = normalize(cameraPosition - vWorld);
        vec3 H = normalize(uSun + V);
        float spec = pow(max(dot(N, H), 0.0), 70.0) * water;
        vec3 col = albedo * (0.05 + diff * 1.3) + vec3(1.0, 0.9, 0.75) * spec * diff * 0.9;
        col += vec3(1.0, 0.70, 0.32) * city * (1.0 - day) * 1.6;
        float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
        col += vec3(0.22, 0.52, 1.0) * fres * (0.2 + 0.8 * day) * 0.7;

        for (int i = 0; i < MAX_HITS; i++) {
          float t0 = uHits[i].w;
          if (t0 <= 0.0) continue;
          float age = uTime - t0;
          float s = uHitCol[i].w;
          if (age < 0.0 || age > 4.0 + s * 26.0) continue;
          float ang = acos(clamp(dot(n, normalize(uHits[i].xyz)), -1.0, 1.0));
          float ring = exp(-pow((ang - age * (0.5 + s * 0.6)) * 8.0, 2.0)) * exp(-age * 1.1);
          float flash = exp(-ang * 4.0 / (0.4 + s)) * exp(-age * 2.2);
          float scar = exp(-ang * 16.0 / (0.4 + s)) * exp(-age * 0.12 / (0.25 + s));
          float flicker = 0.75 + 0.25 * sin(uTime * 7.0 + float(i) * 1.7);
          col += uHitCol[i].rgb * (ring * 1.1 + flash * 1.8 + scar * 0.9 * flicker);
        }
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const earth = new THREE.Mesh(new THREE.SphereGeometry(EARTH_RADIUS, lite ? 64 : 96, lite ? 64 : 96), earthMat);
  group.add(earth);

  const cloudMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { uSun: { value: SUN_DIR.clone() }, uMap: { value: cloudRT.texture } },
    vertexShader: /* glsl */`
      varying vec3 vObj; varying vec3 vWN;
      void main() { vObj = position; vWN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      varying vec3 vObj; varying vec3 vWN; uniform vec3 uSun; uniform sampler2D uMap;
      ${EQUIRECT_UV}
      void main() {
        float a = texture2D(uMap, equirectUv(normalize(vObj))).r;
        float diff = max(dot(normalize(vWN), uSun), 0.0);
        gl_FragColor = vec4(vec3(0.03 + diff * 1.05), a * (0.25 + 0.75 * smoothstep(-0.1, 0.3, diff)));
      }`,
  });
  const clouds = new THREE.Mesh(new THREE.SphereGeometry(EARTH_RADIUS * 1.018, 64, 64), cloudMat);
  group.add(clouds);

  const atmoMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.BackSide, blending: THREE.AdditiveBlending,
    uniforms: { uSun: { value: SUN_DIR.clone() }, uDanger: { value: 0 } },
    vertexShader: /* glsl */`
      varying vec3 vWN; varying vec3 vWorld;
      void main() {
        vWN = normalize(mat3(modelMatrix) * normal);
        vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */`
      varying vec3 vWN; varying vec3 vWorld; uniform vec3 uSun; uniform float uDanger;
      void main() {
        vec3 V = normalize(cameraPosition - vWorld);
        float k = clamp(-dot(normalize(vWN), V) / 0.52, 0.0, 1.0);
        float glow = pow(k, 3.0);
        float lit = 0.35 + 0.65 * smoothstep(-0.4, 0.6, dot(normalize(vWorld), uSun));
        vec3 col = mix(vec3(0.25, 0.58, 1.0), vec3(1.0, 0.22, 0.25), uDanger);
        gl_FragColor = vec4(col * glow * lit * 1.3, glow);
      }`,
  });
  const atmo = new THREE.Mesh(new THREE.SphereGeometry(EARTH_RADIUS * 1.17, 64, 64), atmoMat);
  scene.add(atmo);

  const q = new THREE.Quaternion();
  const tmp = new THREE.Color();
  let danger = 0;

  return {
    group, earth,
    // dir: world-space direction from the centre to the impact point; strength 0..1
    addImpact(dir, now, color, strength = 0.5) {
      earth.getWorldQuaternion(q).invert();
      const local = dir.clone().normalize().applyQuaternion(q);
      tmp.set(color);
      hits.push({ local, t0: now, r: tmp.r, g: tmp.g, b: tmp.b, s: strength });
      if (hits.length > MAX_HITS) hits.shift();
      danger = Math.max(danger, 0.6 + strength * 0.4);
    },
    update(t, dt, base = 0) {
      earth.rotation.y += dt * 0.025;
      clouds.rotation.y += dt * 0.032;
      danger = Math.max(0, danger - dt * 0.35);
      atmoMat.uniforms.uDanger.value = Math.min(1, danger) * 0.8;
      earthMat.uniforms.uTime.value = t - base;
      uHits.fill(0);
      uHitCol.fill(0);
      for (let i = 0; i < hits.length; i++) {
        const h = hits[i];
        uHits.set([h.local.x, h.local.y, h.local.z, h.t0 - base], i * 4);
        uHitCol.set([h.r, h.g, h.b, h.s], i * 4);
      }
    },
    dispose() { surfaceRT.dispose(); cloudRT.dispose(); },
  };
}
