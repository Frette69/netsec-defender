// One shared pool of additive glowing particles: meteor embers, shatter bursts,
// impact debris. Each particle fades with its remaining life and keeps its own size.
import * as THREE from 'three';

export class Particles {
  constructor(scene, max = 5000) {
    this.max = max;
    this.head = 0;
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.base = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.life = new Float32Array(max);
    this.life0 = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.pos.fill(0);
    for (let i = 0; i < max; i++) this.pos[i * 3 + 1] = -9999;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo = geo;
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uScale: { value: 1 } },
      vertexShader: /* glsl */`
        attribute vec3 aColor; attribute float aSize; varying vec3 vColor;
        uniform float uScale;
        void main() {
          vColor = aColor;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * uScale * (300.0 / max(1.0, -mv.z));
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        varying vec3 vColor;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float r = length(d) * 2.0;
          float a = smoothstep(1.0, 0.0, r);
          gl_FragColor = vec4(vColor * a * 1.5, 1.0);
        }`,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  setPixelScale(s) { this.mat.uniforms.uScale.value = s; }

  emit(at, vx, vy, vz, color, size, life, drag = 0.97) {
    const i = this.head = (this.head + 1) % this.max;
    const j = i * 3;
    this.pos[j] = at.x; this.pos[j + 1] = at.y; this.pos[j + 2] = at.z;
    this.vel[j] = vx; this.vel[j + 1] = vy; this.vel[j + 2] = vz;
    this.base[j] = color.r; this.base[j + 1] = color.g; this.base[j + 2] = color.b;
    this.size[i] = size;
    this.life[i] = this.life0[i] = life;
    this.drag[i] = drag;
  }

  // Spherical burst, e.g. a meteor breaking on the shield.
  burst(at, color, n = 40, speed = 8, size = 0.5, life = 1.0) {
    const c = color.isColor ? color : new THREE.Color(color);
    const d = new THREE.Vector3();
    for (let k = 0; k < n; k++) {
      d.randomDirection().multiplyScalar(speed * (0.25 + Math.random()));
      this.emit(at, d.x, d.y, d.z, c, size * (0.6 + Math.random() * 0.8), life * (0.6 + Math.random() * 0.7), 0.955);
    }
  }

  // Hemispherical spray along a normal, e.g. debris thrown up from Earth.
  spray(at, normal, color, n = 60, speed = 10, size = 0.6, life = 1.4) {
    const c = color.isColor ? color : new THREE.Color(color);
    const d = new THREE.Vector3();
    for (let k = 0; k < n; k++) {
      d.randomDirection();
      if (d.dot(normal) < 0) d.negate();
      d.addScaledVector(normal, 0.6).normalize().multiplyScalar(speed * (0.2 + Math.random()));
      this.emit(at, d.x, d.y, d.z, c, size * (0.6 + Math.random() * 0.9), life * (0.5 + Math.random() * 0.8), 0.95);
    }
  }

  update(dt) {
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      const j = i * 3;
      if (this.life[i] <= 0) {
        this.pos[j + 1] = -9999;
        this.col[j] = this.col[j + 1] = this.col[j + 2] = 0;
        continue;
      }
      const dr = Math.pow(this.drag[i], dt * 60);
      this.vel[j] *= dr; this.vel[j + 1] *= dr; this.vel[j + 2] *= dr;
      this.pos[j] += this.vel[j] * dt;
      this.pos[j + 1] += this.vel[j + 1] * dt;
      this.pos[j + 2] += this.vel[j + 2] * dt;
      const f = this.life[i] / this.life0[i];
      const a = Math.pow(f, 1.3);
      this.col[j] = this.base[j] * a; this.col[j + 1] = this.base[j + 1] * a; this.col[j + 2] = this.base[j + 2] * a;
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aColor.needsUpdate = true;
    this.geo.attributes.aSize.needsUpdate = true;
  }

  dispose(scene) { scene.remove(this.points); this.geo.dispose(); this.mat.dispose(); }
}
