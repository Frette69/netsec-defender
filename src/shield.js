// The firewall: a spherical energy shield with a hex-cell surface, fresnel rim and
// expanding impact ripples. Ported from Edge-Defender's shield.js (MIT); ripples
// take any colour here, so a breach can ripple in the colour of what broke through.
import * as THREE from 'three';

export const SHIELD_RADIUS = 13;
const MAX_IMPACTS = 24;

export function buildShield(scene) {
  const impacts = [];
  const uImpacts = new Float32Array(MAX_IMPACTS * 4);
  const uCols = new Float32Array(MAX_IMPACTS * 4);

  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uImpacts: { value: uImpacts },
      uCols: { value: uCols },
      uEnergy: { value: 0.5 },
      uAlarm: { value: 0 },
    },
    vertexShader: /* glsl */`
      varying vec3 vNormal; varying vec3 vPos; varying vec3 vWorld;
      void main() {
        vNormal = normalize(normalMatrix * normal);
        vPos = normalize(position);
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */`
      #define MAX_IMPACTS ${MAX_IMPACTS}
      varying vec3 vNormal; varying vec3 vPos; varying vec3 vWorld;
      uniform float uTime; uniform float uEnergy; uniform float uAlarm;
      uniform vec4 uImpacts[MAX_IMPACTS]; uniform vec4 uCols[MAX_IMPACTS];
      vec4 hexCell(vec2 uv) {
        vec2 s = vec2(1.0, 1.7320508);
        vec4 h = vec4(uv, uv - vec2(0.5, 1.0));
        vec4 i = floor(vec4(h.xy / s, h.zw / s) + 0.5);
        vec4 f = vec4(h.xy - i.xy * s, h.zw - i.zw * s);
        return dot(f.xy, f.xy) < dot(f.zw, f.zw) ? vec4(f.xy, i.xy) : vec4(f.zw, i.zw + 0.5);
      }
      float hexEdge(vec2 uv) {
        vec4 c = hexCell(uv);
        vec2 p = abs(c.xy);
        float d = max(dot(p, normalize(vec2(1.0, 1.7320508))), p.x);
        return smoothstep(0.42, 0.5, d);
      }
      void main() {
        vec3 view = normalize(cameraPosition - vWorld);
        float fres = pow(1.0 - abs(dot(view, normalize(vNormal))), 2.5);
        float lat = asin(clamp(vPos.y, -1.0, 1.0));
        float lon = atan(vPos.z, vPos.x);
        vec2 uv = vec2(lon * 6.0, lat * 6.0);
        float grid = hexEdge(uv) * 0.5;
        float shimmer = 0.5 + 0.5 * sin(uTime * 0.8 + lat * 8.0);
        vec3 teal = mix(vec3(0.12, 0.85, 0.8), vec3(1.0, 0.25, 0.3), uAlarm * (0.5 + 0.5 * sin(uTime * 9.0)));
        vec3 col = teal * (fres * (0.55 + 0.25 * shimmer) + grid * fres * 0.6);
        float alpha = fres * (0.16 + uEnergy * 0.14) + grid * fres * 0.22;
        for (int i = 0; i < MAX_IMPACTS; i++) {
          float t = uImpacts[i].w;
          if (t <= 0.0) continue;
          float age = uTime - t;
          float life = 1.4 * uCols[i].w;
          if (age > life || age < 0.0) continue;
          float ang = acos(clamp(dot(vPos, normalize(uImpacts[i].xyz)), -1.0, 1.0));
          float radius = age * 1.7;
          float ring = exp(-pow((ang - radius) * 9.0, 2.0));
          float sc = sqrt(uCols[i].w);
          float flash = exp(-ang * 7.0 / sc) * exp(-age * 5.0 / sc);
          float fade = 1.0 - age / life;
          col += uCols[i].rgb * (ring * 1.3 + flash * 1.6) * fade;
          alpha += (ring * 0.7 + flash * 0.7) * fade;
        }
        col = col / (1.0 + max(max(col.r, col.g), col.b) * 0.45);   // soft cap: overlapping hits must not blow out to white
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
      }`,
  });

  const geo = new THREE.SphereGeometry(SHIELD_RADIUS, 96, 96);
  const mesh = new THREE.Mesh(geo, mat);
  scene.add(mesh);
  const tmp = new THREE.Color();
  let alarm = 0;

  return {
    mesh,
    // dir: world-space direction of the impact; color: ripple colour; scale: 1 normal, >1 bigger and longer
    addImpact(dir, now, color = 0xff3b4e, scale = 1) {
      tmp.set(color);
      impacts.push({ dir: dir.clone().normalize(), t0: now, r: tmp.r, g: tmp.g, b: tmp.b, s: Math.max(0.6, scale) });
      if (impacts.length > MAX_IMPACTS) impacts.shift();
    },
    flashAlarm(seconds = 2) { alarm = Math.max(alarm, seconds); },
    setEnergy(e) { mat.uniforms.uEnergy.value = e; },
    // base: what the scene has wound the shader clock back by (scene.js). Impact times are
    // kept in scene time and handed over on the same wound-back clock.
    update(t, dt = 0, base = 0) {
      alarm = Math.max(0, alarm - dt);
      mat.uniforms.uAlarm.value = Math.min(1, alarm) * 0.6;
      mat.uniforms.uTime.value = t - base;
      uImpacts.fill(0);
      uCols.fill(0);
      for (let i = 0; i < impacts.length; i++) {
        const im = impacts[i];
        uImpacts.set([im.dir.x, im.dir.y, im.dir.z, im.t0 - base], i * 4);      // 0 or less reads as "no impact": only ones long faded get there
        uCols.set([im.r, im.g, im.b, im.s], i * 4);
      }
    },
  };
}
