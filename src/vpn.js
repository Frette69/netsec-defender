// The VPN tunnel: a second, sealed way through the shield, apart from the firewall's portal.
//
// It stands for qBittorrent's WireGuard tunnel to its VPN provider. Everything qBittorrent
// sends and receives travels inside it, so the light running along the tube is that traffic
// at its real speeds: inward for what is coming down, outward for what is going up. Where
// the tube passes the shield there is a hatch. It is also the home's own VPN door (the
// gateway's VPN server): a stranger who knocks there without a key breaks up on it.
//
//   up     tube lit, hatch open, light running
//   down   tube dark, hatch shut, a slow amber blink
//   leak   everything red: qBittorrent is being seen under the home address
//   off    tube dark, hatch shut and grey: nothing is known
//   door   no tunnel to show, only the shut hatch of the home VPN door
import * as THREE from 'three';
import { SHIELD_RADIUS } from './shield.js';
import { EARTH_RADIUS } from './earth.js';
import { bearingToVec, glowTexture, tagSprite } from './util.js';
import { GATE_AZ } from './actors.js';

export const VPN_AZ = GATE_AZ + 2.15;       // well round the shield from the portal, and higher
export const VPN_EL = 0.34;
export const VPN_POS = bearingToVec(VPN_AZ, VPN_EL, SHIELD_RADIUS + 0.1);
export const VPN_COLOR = 0x4dff8a;

const FAR = 78;                 // how far out the tunnel is drawn
const END = FAR * 0.92;         // where its lights appear and vanish
const RADIUS = 0.4;
const LANE = 6;                 // lights each way, at the busiest
const LOOK = {
  up:   { color: VPN_COLOR, lit: 1,    open: 1, blink: 0,   tag: 'VPN' },
  leak: { color: 0xff3b4e,  lit: 1,    open: 1, blink: 5,   tag: 'VPN LEAK' },
  down: { color: 0xffab2e,  lit: 0.1,  open: 0, blink: 1.2, tag: 'VPN DOWN' },
  off:  { color: 0x5a6b70,  lit: 0.06, open: 0, blink: 0,   tag: 'VPN ?' },
  door: { color: 0x2f9f6a,  lit: 0,    open: 0, blink: 0,   tag: 'VPN' },
};

// How busy a line is, from 0 to 1: 2 kB/s is a trickle, 5 MB/s and more is full.
const level = bps => Math.min(1, Math.log10(1 + Math.max(0, Number(bps) || 0) / 2000) / 3.4);

const VERT = /* glsl */`
  varying vec2 vUv; varying vec3 vNormal; varying vec3 vWorld;
  void main() {
    vUv = uv;
    vNormal = normalize(normalMatrix * normal);
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;
// uPhaseIn and uPhaseOut say where each train of lights is along the tube. They are wound on
// outside the shader and always stay between 0 and 1, so nothing here grows with time.
const FRAG = /* glsl */`
  varying vec2 vUv; varying vec3 vNormal; varying vec3 vWorld;
  uniform vec3 uColor; uniform float uLit; uniform float uZ0; uniform float uZ1; uniform float uShield;
  uniform float uIn; uniform float uOut; uniform float uPhaseIn; uniform float uPhaseOut;
  void main() {
    vec3 view = normalize(cameraPosition - vWorld);
    float rim = pow(1.0 - abs(dot(view, normalize(vNormal))), 1.4);
    float z = mix(uZ0, uZ1, vUv.y);
    float din = pow(1.0 - fract(z / 5.0 + uPhaseIn), 4.0) * uIn;          // head towards Earth, tail behind it
    float dout = pow(fract(z / 6.0 - uPhaseOut), 4.0) * uOut;             // head away from Earth
    float fade = 1.0 - 0.92 * smoothstep(uShield, uShield + 46.0, z);     // thinner the further out it is, gone well before its end
    vec3 cin = mix(uColor, vec3(1.0), 0.6);
    vec3 cout = mix(uColor, vec3(1.0, 1.0, 0.3), 0.4);
    // Kept dim on purpose: the scene's glow adds to every bright thing, and a tube seen from
    // near its own line is many layers of itself.
    vec3 col = uColor * (0.22 + rim * 0.6) + cin * din * 0.75 + cout * dout * 0.75;
    float a = (0.03 + rim * 0.24 + (din + dout) * 0.34) * uLit * fade;
    gl_FragColor = vec4(col, a);
  }`;

export function buildVpn(scene) {
  const group = new THREE.Group();
  group.lookAt(VPN_POS);                  // local +Z now runs from Earth's centre out through the hatch
  group.visible = false;
  scene.add(group);

  // The tube, in two pieces that meet at the hatch: Earth to shield, shield to far out.
  const mats = [];
  const piece = (z0, z1, r0, r1) => {
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: {
        uColor: { value: new THREE.Color(VPN_COLOR) }, uLit: { value: 0 }, uZ0: { value: z0 }, uZ1: { value: z1 }, uShield: { value: SHIELD_RADIUS },
        uIn: { value: 0 }, uOut: { value: 0 }, uPhaseIn: { value: 0 }, uPhaseOut: { value: 0 },
      },
      vertexShader: VERT, fragmentShader: FRAG,
    });
    mats.push(mat);
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r1, r0, z1 - z0, 20, 1, true), mat);
    mesh.rotation.x = Math.PI / 2;        // the cylinder's own axis (Y) laid along Z, its top outward
    mesh.position.z = (z0 + z1) / 2;
    mesh.frustumCulled = false;
    group.add(mesh);
  };
  piece(EARTH_RADIUS * 0.98, SHIELD_RADIUS, RADIUS, RADIUS);
  piece(SHIELD_RADIUS, FAR, RADIUS, RADIUS * 0.45);

  // The hatch: a ring in the shield, a six-sided shutter inside it, a thin ring that turns.
  const hatchZ = SHIELD_RADIUS + 0.1;
  const ringMat = new THREE.MeshStandardMaterial({ color: 0x16221d, roughness: 0.35, metalness: 0.85, emissive: VPN_COLOR, emissiveIntensity: 0.4 });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.12, 10, 36), ringMat);
  ring.position.z = hatchZ;
  const lid = new THREE.Mesh(new THREE.CircleGeometry(0.86, 6), new THREE.MeshBasicMaterial({ color: 0x07110d, transparent: true, opacity: 0.95, side: THREE.DoubleSide }));
  lid.position.z = hatchZ;
  const outerMat = new THREE.MeshBasicMaterial({ color: VPN_COLOR, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false });
  const outer = new THREE.Mesh(new THREE.TorusGeometry(1.3, 0.025, 6, 6), outerMat);
  outer.position.z = hatchZ + 0.25;
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: VPN_COLOR, transparent: true, opacity: 0.2, blending: THREE.AdditiveBlending, depthWrite: false }));
  glow.position.z = hatchZ;
  glow.scale.setScalar(3.4);
  group.add(ring, lid, outer, glow);

  // Lights that travel the tube, half of them each way.
  const pulses = [];
  for (let i = 0; i < LANE * 2; i++) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
    s.visible = false;
    group.add(s);
    pulses.push({ s, inward: i % 2 === 0, rank: i >> 1, z: 0, on: false });
  }

  // The name tag above the hatch. It is drawn again when the state changes its words. It hangs
  // in the scene itself, not in the tilted group, so that "above" is the same as for the portal's.
  const tagAt = VPN_POS.clone().add(new THREE.Vector3(0, 2.7, 0));
  let tag = null, tagText = '', tagShown = true;
  const setTag = (text, color) => {
    if (text === tagText) return;
    tagText = text;
    if (tag) { scene.remove(tag); tag.material.map.dispose(); tag.material.dispose(); }
    tag = tagSprite(text, color);
    tag.position.copy(tagAt);
    tag.visible = tagShown && group.visible;
    scene.add(tag);
  };

  const color = new THREE.Color(LOOK.off.color), aim = new THREE.Color(), white = new THREE.Color(0xffffff), lime = new THREE.Color(1, 1, 0.3), tint = new THREE.Color();
  let key = 'off', want = LOOK.off, lit = 0, open = 0, dl = 0, ul = 0, phaseIn = 0, phaseOut = 0, clock = 0;

  return {
    group,
    // v: { state, dl, ul } with dl and ul in bytes a second, or null when there is nothing to show.
    set(v) {
      group.visible = !!v;
      if (tag) tag.visible = tagShown && group.visible;
      if (!v) return;
      key = Object.prototype.hasOwnProperty.call(LOOK, v.state) ? v.state : 'off';
      want = LOOK[key];
      const flowing = key === 'up' || key === 'leak';
      dl = flowing ? Math.max(0, Number(v.dl) || 0) : 0;
      ul = flowing ? Math.max(0, Number(v.ul) || 0) : 0;
      setTag(want.tag, want.color);
    },
    // Fonts arrive after the scene is built: draw the tag again in the right one.
    retag() { const t = tagText; tagText = ''; if (t) setTag(t, want.color); },
    showTag(on) { tagShown = on; if (tag) tag.visible = on && group.visible; },
    update(dt) {
      if (!group.visible) return;
      clock = (clock + dt) % 1000;
      const k = 1 - Math.exp(-dt * 3);
      lit += (want.lit - lit) * k;
      open += (want.open - open) * k;
      color.lerp(aim.set(want.color), k);
      const blink = want.blink ? 0.62 + 0.38 * Math.sin(clock * want.blink * 2) : 1;
      const lin = level(dl), lout = level(ul);
      phaseIn = (phaseIn + dt * (0.22 + lin * 1.05)) % 1;
      phaseOut = (phaseOut + dt * (0.22 + lout * 1.05)) % 1;
      for (const m of mats) {
        const u = m.uniforms;
        u.uColor.value.copy(color);
        u.uLit.value = lit * (key === 'leak' ? blink : 1);
        u.uIn.value = dl > 0 ? 0.35 + 0.65 * lin : 0;
        u.uOut.value = ul > 0 ? 0.35 + 0.65 * lout : 0;
        u.uPhaseIn.value = phaseIn;
        u.uPhaseOut.value = phaseOut;
      }
      ringMat.emissive.copy(color);
      ringMat.emissiveIntensity = (0.3 + 0.8 * open) * blink;
      glow.material.color.copy(color);
      glow.material.opacity = (0.14 + 0.4 * open) * blink;
      outerMat.color.copy(color);
      outerMat.opacity = (0.25 + 0.35 * open) * blink;
      outer.rotation.z = (outer.rotation.z + dt * (0.15 + 0.7 * open)) % (Math.PI * 2);
      lid.visible = open < 0.97;
      lid.scale.setScalar(Math.max(0.02, 1 - open));

      const nIn = dl > 0 ? 1 + Math.round(lin * (LANE - 1)) : 0, nOut = ul > 0 ? 1 + Math.round(lout * (LANE - 1)) : 0;
      for (const p of pulses) {
        const wanted = lit > 0.5 && p.rank < (p.inward ? nIn : nOut);
        const lv = p.inward ? lin : lout;
        if (!p.on) {
          if (!wanted) continue;
          p.on = true;
          p.z = EARTH_RADIUS + Math.random() * (END - EARTH_RADIUS);        // anywhere along it, so they do not travel in a bunch
          p.s.visible = true;
        }
        p.z += (p.inward ? -1 : 1) * (12 + lv * 30) * dt;
        if (p.inward ? p.z <= EARTH_RADIUS : p.z >= END) {
          if (!wanted) { p.on = false; p.s.visible = false; continue; }
          p.z = p.inward ? END : EARTH_RADIUS;
        }
        const near = 1 - Math.min(1, Math.max(0, (p.z - SHIELD_RADIUS) / (END - SHIELD_RADIUS)));     // 1 inside the shield, 0 at the far end
        p.s.position.set(0, 0, p.z);
        p.s.scale.setScalar((0.6 + lv * 0.5) * (0.5 + 0.5 * near));
        p.s.material.opacity = 0.08 + 0.42 * near;
        p.s.material.color.copy(tint.copy(color).lerp(p.inward ? white : lime, p.inward ? 0.72 : 0.4));
      }
    },
  };
}
