/* =====================================================================
   The stage: everything you see in 3D. Renderer, light, ships on the swell,
   shells, fire and smoke, the camera, and photo mode. It knows nothing of the
   rules: main.js tells it what happens and it plays the scene.
   ===================================================================== */
import * as THREE from './vendor/three.module.min.js';
import { EffectComposer } from './vendor/postprocessing/EffectComposer.js';
import { RenderPass } from './vendor/postprocessing/RenderPass.js';
import { UnrealBloomPass } from './vendor/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from './vendor/postprocessing/ShaderPass.js';
import { Pass, FullScreenQuad } from './vendor/postprocessing/Pass.js';
import { Sea, Wakes, waveHeight, seaUniforms, SEA_GLSL } from './ocean.js';
import { shipModel, planeModel, halfMaterials, insides, setDetail, preload, surfacesReady, loadShading, DIMS } from './ships.js';
import { createSky, bearing, sunDir, SUN_COLOR } from './sky.js';
import { createFX } from './fx.js';
import { N, rc } from './rules.js';
import { sfx } from './sound.js';
import { prefs } from './prefs.js';

export { THREE, waveHeight };
export const rnd = (a, b) => a + Math.random() * (b - a);
const ss = x => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
// what the game may change from outside
export const stage = { speed: 1, paused: false, photo: false, shake: true, base: () => 'battle', onFrame: null, get frames(){ return frames; }, get time(){ return time; }, get quality(){ return Q; }, get scale(){ return scalePR; } };

export const CELL = 10; const PZ = 0, EZ = -1150; // the enemy fleet lies far beyond the haze
const gridZ = who => who === 'player' ? PZ : EZ;
export function cellPos(who, i, y = 0){ const [r, c] = rc(i); return new THREE.Vector3((c - 4.5) * CELL, y, gridZ(who) + (r - 4.5) * CELL); }

export const canvas = document.getElementById('scene');
let renderer;
try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }); }
catch (e) {
  document.getElementById('loading').innerHTML = '<p>This device could not start 3D graphics.</p><p><a href="classic.html">Play the classic 2D version</a></p>';
  throw e;
}
const coarse = matchMedia('(pointer:coarse)').matches, params = new URLSearchParams(location.search);
// how much this device is asked to draw: 2 = computer, 1 = phone or tablet, 0 = weak or old (many TV sets); ?q= overrides
const forced = params.get('q') ?? prefs.graphics;
const Q = forced !== '' && forced != null ? Math.min(2, Math.max(0, +forced | 0)) : /SMART-TV|SmartTV|Tizen|Web0S|webOS|CrKey|AFT|BRAVIA|Android TV/i.test(navigator.userAgent) || (navigator.deviceMemory || 8) <= 2 || renderer.capabilities.maxTextureSize < 4096 ? 0 : coarse ? 1 : 2;
// sharp enough for the screen, but never more pixels than this class of device can shade
const budget = () => Math.min(devicePixelRatio || 1, [1, 2, 2][Q], Math.sqrt([.95e6, 1.35e6, 3.4e6][Q] / Math.max(1, innerWidth * innerHeight)));
let basePR = budget(), scalePR = 1; // lowered on the fly if the device cannot keep up
renderer.setPixelRatio(basePR);
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false; // refreshed every second or third frame, see frame()
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(46, 1, .5, 30000);
camera.layers.enable(1); // layer 1: sky, coast and overlays, which the sea does not mirror as objects
scene.fog = new THREE.FogExp2(0x8a8a90, .00105);
const sky = createSky(renderer, { big: Q === 2 && renderer.capabilities.maxTextureSize >= 8192 });
scene.add(sky.dome, sky.coast, sky.bolt);
// The light that shapes the ships comes from the whole sunset, not just the sun's disc, so the key light stands a little
// to the side of it. A second light from the sun itself draws the bright rims.
const keyDir = bearing(THREE.MathUtils.degToRad(70), THREE.MathUtils.degToRad(17)), KEY = new THREE.Color().setRGB(1, .645, .41);
const sunLight = new THREE.DirectionalLight(KEY, 3.6); scene.add(sunLight, sunLight.target);
sunLight.castShadow = true; sunLight.shadow.mapSize.setScalar([1024, 1536, 3072][Q]);
Object.assign(sunLight.shadow.camera, { left: -95, right: 95, top: 95, bottom: -95, near: 50, far: 900 });
sunLight.shadow.bias = -.0006; sunLight.shadow.normalBias = .12;
const rim = new THREE.DirectionalLight(new THREE.Color().setRGB(1, .52, .22), 2.2); rim.position.copy(sunDir); scene.add(rim);
const foamTex = new THREE.TextureLoader().load('assets/foam.webp'); foamTex.wrapS = foamTex.wrapT = THREE.RepeatWrapping; foamTex.colorSpace = THREE.NoColorSpace; foamTex.anisotropy = 4;
const wakes = new Wakes(renderer, [512, 768, 1536][Q], foamTex);
const sea = new Sea(renderer, { quality: Q, foamTex, envMap: sky.env, sunDir, sunColor: SUN_COLOR, keyDir, keyColor: new THREE.Vector3(KEY.r, KEY.g, KEY.b).multiplyScalar(3.2), ambient: sky.ambient });
scene.add(sea);
const fx = createFX(renderer, scene, { small: Q < 2, keyDir, keyCol: new THREE.Vector3(KEY.r, KEY.g, KEY.b).multiplyScalar(3.6), ambient: sky.ambient });
setDetail(Q); preload();
// two moving lights: one for the latest blast, one for the fire that matters most
const blast = new THREE.PointLight(0xffffff, 0, 150, 2), blaze = new THREE.PointLight(new THREE.Color().setRGB(1, .38, .10), 0, 90, 2); scene.add(blast, blaze); let blastT = 0, blastP = 0;
function blink(p, power, life, r = 1, g = .62, b = .30){ if (power < blast.intensity * .6) return; blast.position.copy(p); blast.color.setRGB(r, g, b); blastP = power; blastT = blast.life = life; }

/* ---------- things that float on the swell: grid lines and square highlights ---------- */
const seaMat = (color, line, fill = line) => new THREE.ShaderMaterial({ // fill inside, line along the edge
  // painted straight onto the water before the ships are drawn: no wave can cut through a line, and a ship always stands on top of it
  blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, depthWrite: false, depthTest: false,
  uniforms: { ...seaUniforms, color: { value: new THREE.Color(color) }, ink: { value: new THREE.Vector2(fill, line) } },
  vertexShader: `${SEA_GLSL} varying vec2 vUv;
    void main(){vUv=uv;vec4 wp=modelMatrix*vec4(position,1.);wp.xyz+=seaMove(wp.xz,0.5);gl_Position=projectionMatrix*viewMatrix*wp;}`,
  fragmentShader: `uniform vec3 color;uniform vec2 ink;varying vec2 vUv;
    void main(){vec2 d=abs(vUv-.5)*2.;float e=max(d.x,d.y),w=fwidth(e);gl_FragColor=vec4(color,mix(ink.x,ink.y,smoothstep(.94-w,.94+w,e)));}`,
});
const gridGroup = new THREE.Group(); gridGroup.visible = false; scene.add(gridGroup);
export const showGrid = on => { gridGroup.visible = on; sea.renderOrder = on ? -2 : 0; };
{
  const pts = [], SUB = 80;
  for (let k = 0; k <= N; k++){
    const a = (k - 5) * CELL;
    for (let j = 0; j < SUB; j++){
      const u0 = -50 + j * 100 / SUB, u1 = -50 + (j + 1) * 100 / SUB;
      pts.push(a, 0, PZ + u0, a, 0, PZ + u1, u0, 0, PZ + a, u1, 0, PZ + a);
    }
  }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const lines = new THREE.LineSegments(geo, seaMat(0xdff4ff, .34)); lines.renderOrder = -1; lines.frustumCulled = false; lines.layers.set(1); gridGroup.add(lines);
  const label = text => {
    const c = document.createElement('canvas'), g = c.getContext('2d'), map = new THREE.CanvasTexture(c); c.width = c.height = 96;
    const write = () => { g.clearRect(0, 0, 96, 96); g.font = '600 58px "National Park",system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.shadowColor = 'rgba(3,14,24,.9)'; g.shadowBlur = 12; g.fillStyle = '#fff'; g.fillText(text, 48, 51); g.fillText(text, 48, 51); map.needsUpdate = true; };
    write(); if (document.fonts && document.fonts.load) document.fonts.load('600 58px "National Park"').then(write, () => {});
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false, fog: false, opacity: .8 }));
    s.scale.set(5.8, 5.8, 1); s.layers.set(1); return s;
  };
  for (let k = 0; k < N; k++){
    const a = label('ABCDEFGHIJ'[k]); a.position.set((k - 4.5) * CELL, 2.4, PZ + 57); gridGroup.add(a);
    const b = label(String(k + 1)); b.position.set(-57, 2.4, PZ + (k - 4.5) * CELL); gridGroup.add(b);
  }
}
const quadGeo = new THREE.PlaneGeometry(CELL - .8, CELL - .8, 16, 16).rotateX(-Math.PI / 2);
const HL = { ok: seaMat(0x38d6c4, .8, .42), bad: seaMat(0xff4d6a, .8, .42), cur: seaMat(0xffffff, .5, .06), hull: seaMat(0xbfe0ea, .30, .045) };
const hl = Array.from({ length: 28 }, () => { const m = new THREE.Mesh(quadGeo, HL.ok); m.visible = false; m.renderOrder = -1; m.frustumCulled = false; m.layers.set(1); scene.add(m); return m; });
export function setHighlight(groups){
  let k = 0;
  for (const [cells, kind] of groups || []) for (const c of cells || []) if (k < hl.length){ const m = hl[k++]; m.visible = true; m.material = HL[kind]; m.position.copy(cellPos('player', c, 0)); }
  for (; k < hl.length; k++) hl[k].visible = false;
}
const dyn = new THREE.Group(); scene.add(dyn);

/* ---------- ships ---------- */
let shipObjs = { player: {}, enemy: {} };
export function shipObj(who, id, key = id){
  let o = shipObjs[who][key];
  if (!o){
    const outer = new THREE.Group(), rig = new THREE.Group(), inner = shipModel(id);
    rig.add(inner); outer.add(rig); outer.visible = false; dyn.add(outer);
    o = shipObjs[who][key] = { who, outer, rig, inner, id, L: DIMS[id][0], B: DIMS[id][1], ud: inner.userData, halves: null, brokeAt: 0, breakX: 0, dir: Math.random() < .5 ? -1 : 1, fires: new Map(), sail: null };
  }
  return o;
}
// puts a ship where the board says she is. With `sail` seconds she steams there; otherwise she is simply there.
export function showShip(who, ship, key, sail = 0){
  const o = shipObj(who, ship.id, key), at = cellPos(who, ship.cells[0]).add(cellPos(who, ship.cells[ship.len - 1])).multiplyScalar(.5), ry = ship.horiz ? 0 : Math.PI / 2; // vertical ships point their bows at the enemy
  const to = o.sail || { x1: o.outer.position.x, z1: o.outer.position.z, r1: o.outer.rotation.y };
  if (o.outer.visible && sail > 0){ if (Math.abs(to.x1 - at.x) + Math.abs(to.z1 - at.z) + Math.abs(to.r1 - ry) > .01) o.sail = { u: 0, dur: sail, x0: o.outer.position.x, z0: o.outer.position.z, r0: o.outer.rotation.y, x1: at.x, z1: at.z, r1: ry }; }
  else if (!o.sail || !o.outer.visible){ o.sail = null; o.outer.position.copy(at); o.outer.rotation.y = ry; }
  o.outer.visible = true; return o;
}
export const hideShip = (who, id) => { const o = shipObjs[who][id]; if (o) o.outer.visible = false; };
// local point on a ship -> world
export function shipPoint(o, lx, ly = 0, lz = 0){
  const c = Math.cos(o.outer.rotation.y), s = Math.sin(o.outer.rotation.y);
  return new THREE.Vector3(o.outer.position.x + lx * c + lz * s, o.rig.position.y + ly, o.outer.position.z - lx * s + lz * c);
}
// the killing blow: the hull parts at the hit, each half clipped at the break, and both go down
export function breakShip(o, lx){
  if (o.halves) return;
  lx = THREE.MathUtils.clamp(lx, -o.L * .25, o.L * .25);
  o.inner.visible = false; o.halves = []; o.brokeAt = time; o.breakX = lx;
  for (const sign of [1, -1]){ // each half is the whole ship, torn off along a ragged edge, with her inner decks showing
    const g = new THREE.Group(), body = new THREE.Group(), M = halfMaterials(o.inner, sign, lx), cutU = { value: M.rip };
    const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
    depth.onBeforeCompile = s => { s.uniforms.rip = cutU; s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying float vX;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvX = position.x;'); s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vX; uniform vec4 rip;').replace('void main() {', 'void main() { if ((vX - rip.x) * rip.y < 0.0) discard;'); };
    g.position.x = lx; body.position.x = -lx;
    const part = (geo, mat, cast) => { const m = new THREE.Mesh(geo, mat); m.castShadow = cast; m.receiveShadow = true; m.customDepthMaterial = depth; body.add(m); };
    for (const m of o.inner.children) part(m.geometry, M.mats[m.userData.mat], m.castShadow); part(insides(o.id), M.mats.steel, false);
    g.add(body); o.rig.add(g); o.halves.push({ g, sign, rip: M.rip });
  }
}
const SOOT = [.030, .029, .031], WHITE = [.78, .82, .85]; let dtNow = 0;
function animateShips(){
  for (const who of ['player', 'enemy']) for (const id in shipObjs[who]){
    const o = shipObjs[who][id]; if (!o.outer.visible) continue;
    if (o.sail){ const v = o.sail; v.u = Math.min(1, v.u + dtNow / v.dur); const e = ss(v.u); o.outer.position.set(v.x0 + (v.x1 - v.x0) * e, 0, v.z0 + (v.z1 - v.z0) * e); o.outer.rotation.y = v.r0 + (v.r1 - v.r0) * ss(v.u * 1.3); if (v.u >= 1) o.sail = null; }
    const ry = o.outer.rotation.y, cx = o.outer.position.x, cz = o.outer.position.z, dx = Math.cos(ry), dz = -Math.sin(ry);
    const hb = waveHeight(cx + dx * o.L * .38, cz + dz * o.L * .38), hs = waveHeight(cx - dx * o.L * .38, cz - dz * o.L * .38);
    const hp = waveHeight(cx - dz * o.B, cz + dx * o.B), hq = waveHeight(cx + dz * o.B, cz - dx * o.B), h0 = waveHeight(cx, cz);
    const calm = o.halves ? Math.max(.25, 1 - (time - o.brokeAt) / 6) : 1;
    o.rig.position.y = (h0 * .4 + (hb + hs) * .3) * .9;
    o.rig.rotation.z = Math.atan2(hb - hs, o.L * .76) * .85 * calm;
    o.rig.rotation.x = Math.atan2(hp - hq, o.B * 2) * .55 * calm;
    if (o.halves){
      const u = time - o.brokeAt, e = ss(u / 11), snap = ss(u / .7);
      for (const hf of o.halves){
        const bow = hf.sign > 0;
        hf.g.rotation.z = (bow ? 1 : -1) * (snap * .07 + e * (bow ? .62 : .42));
        hf.g.rotation.x = o.dir * e * (bow ? .22 : .5);
        hf.g.position.y = -snap * .25 - e * o.B * (bow ? 1.5 : 1.25) - Math.max(0, u - 7) * (bow ? .55 : .75);
        hf.g.position.x = o.breakX + hf.sign * e * o.L * .05;
        hf.rip.z = Math.max(0, 1.15 - u / 11) * (.8 + .2 * Math.sin(time * 13 + hf.sign)); // white-hot edges cool
      }
      if (u > 24) o.outer.visible = false;
      continue;
    }
    // funnel smoke streaming aft, and spray bursting off the stem
    const hx = Math.cos(ry), hz = -Math.sin(ry), way = o.way ?? 1;
    for (const f of o.ud.funnels){
      const fume = (age = 0) => { const p = shipPoint(o, f[0], f[1], f[2]), c = rnd(.075, .14), vx = WIND[0] * .55 - hx * 2.6 * way, vz = WIND[2] * .55 - hz * 2.6 * way; fx.puff.add({ x: p.x + vx * age, y: p.y + (1 - Math.exp(-age * .5)) * 3, z: p.z + vz * age, vx: vx + rnd(-.25, .25), vy: rnd(1.1, 1.7) * Math.exp(-age * .5), vz: vz + rnd(-.25, .25), drag: .0, size: o.B * .34, size1: rnd(5, 8.5), life: rnd(6.5, 9), t: age, rot: rnd(0, 6.28), spin: rnd(-.12, .12), tint: [c, c * .98, c], alpha: .50, fire: 0, from: rnd(2, 14), to: 60, fade: .75, rise: .05 }); };
      if (!o.lit){ for (let k = 1; k < 9; k++) fume(k * .8); } if (Math.random() < dtNow * (Q < 2 ? 1.0 : 1.5)) fume();
    }
    o.lit = true;
    if (way > .3 && Math.random() < dtNow * 2.2){ const s = Math.random() < .5 ? -1 : 1, p = shipPoint(o, o.L * .475, 0, s * o.B * .10), k = rnd(.6, 1.3) * Math.sqrt(o.B / 3); fx.puff.add({ x: p.x, y: waveHeight(p.x, p.z) + .25, z: p.z, vx: -hx * 2.2 + hz * s * 1.5, vy: rnd(1.2, 2.6), vz: -hz * 2.2 - hx * s * 1.5, grav: -2.4, drag: .8, size: .9 * k, size1: 3.4 * k, life: rnd(.9, 1.6), rot: rnd(0, 6.28), tint: WHITE, alpha: .42, fire: 0, from: 8, to: 50, fade: .7, rise: .12 }); }
  }
}
// a fire burns at each wrecked section and goes out when the section is repaired. Sections are counted from the stern,
// so they stay put on the hull when she turns. `holes` are the wrecked squares, counted along the ship's cells.
export const sternward = (ship, k) => ship.horiz ? k : ship.len - 1 - k;
export function syncDamage(o, ship, holes){
  const want = new Set(ship.sunk ? [] : holes.map(k => sternward(ship, k)));
  for (const b of want) if (!o.fires.has(b)){ const e = addEmitter(new THREE.Vector3(), rnd(.8, 1)); e.follow = { o, lx: THREE.MathUtils.clamp((b - (ship.len - 1) / 2) * CELL, -o.L * .42, o.L * .42) + rnd(-1, 1), ly: o.ud.deck + .6, lz: rnd(-.18, .18) * o.B }; o.fires.set(b, e); }
  for (const [b, e] of o.fires) if (!want.has(b)){ e.ttl = 0; o.fires.delete(b); }
}
export function scorch(o, p, size){ const dx = p.x - o.outer.position.x, dz = p.z - o.outer.position.z, c = Math.cos(o.outer.rotation.y), s = Math.sin(o.outer.rotation.y), h = o.ud.shared.hits.value; o.nh = ((o.nh ?? -1) + 1) % 6; h[o.nh].set(dx * c - dz * s, o.ud.deck * .7, dx * s + dz * c, rnd(1.0, 1.5) * size); }

/* ---------- particles ---------- */
class Particles {
  constructor(max, additive){
    this.max = max; this.cur = 0;
    this.p = new Float32Array(max * 3); this.v = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3); this.sa = new Float32Array(max * 2);
    this.life = new Float32Array(max); this.maxLife = new Float32Array(max).fill(1);
    this.s0 = new Float32Array(max); this.s1 = new Float32Array(max); this.a = new Float32Array(max);
    this.g = new Float32Array(max); this.drag = new Float32Array(max);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.p, 3));
    geo.setAttribute('aCol', new THREE.BufferAttribute(this.col, 3));
    geo.setAttribute('aSA', new THREE.BufferAttribute(this.sa, 2));
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 800 } }, transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      vertexShader: 'attribute vec3 aCol;attribute vec2 aSA;varying vec3 vC;varying float vA;uniform float uScale;void main(){vec4 mv=modelViewMatrix*vec4(position,1.);gl_Position=projectionMatrix*mv;gl_PointSize=aSA.x*' + (additive ? '1.45*' : '') + 'uScale/max(1.,-mv.z);vC=aCol;vA=aSA.y;}',
      fragmentShader: 'varying vec3 vC;varying float vA;void main(){float d=length(gl_PointCoord-.5);' + (additive ? 'float a=pow(max(0.,1.-2.*d),1.9)*vA;' : 'float a=smoothstep(.5,.1,d)*vA;') + 'if(a<.004)discard;gl_FragColor=vec4(vC,a);}',
    });
    this.points = new THREE.Points(geo, this.mat); this.points.frustumCulled = false; this.points.renderOrder = 5; scene.add(this.points);
  }
  spawn(x, y, z, vx, vy, vz, life, s0, s1, r, g, b, a, grav = 0, drag = 0){
    const i = this.cur; this.cur = (i + 1) % this.max;
    this.p.set([x, y, z], i * 3); this.v.set([vx, vy, vz], i * 3); this.col.set([r, g, b], i * 3);
    this.life[i] = this.maxLife[i] = life; this.s0[i] = s0; this.s1[i] = s1; this.a[i] = a; this.g[i] = grav; this.drag[i] = drag;
  }
  clear(){ this.life.fill(0); }
  update(dt){
    for (let i = 0; i < this.max; i++){
      if (this.life[i] <= 0){ this.sa[i * 2] = 0; this.sa[i * 2 + 1] = 0; continue; }
      this.life[i] -= dt;
      const j = i * 3, k = Math.max(0, 1 - this.drag[i] * dt);
      this.v[j] *= k; this.v[j + 1] = this.v[j + 1] * k + this.g[i] * dt; this.v[j + 2] *= k;
      this.p[j] += this.v[j] * dt; this.p[j + 1] += this.v[j + 1] * dt; this.p[j + 2] += this.v[j + 2] * dt;
      if (this.p[j + 1] < -2.5) this.life[i] = 0;
      const u = 1 - Math.max(0, this.life[i]) / this.maxLife[i];
      this.sa[i * 2] = this.s0[i] + (this.s1[i] - this.s0[i]) * u;
      this.sa[i * 2 + 1] = this.a[i] * Math.min(1, u * 9) * (1 - u);
    }
    const at = this.points.geometry.attributes; at.position.needsUpdate = at.aSA.needsUpdate = at.aCol.needsUpdate = true;
  }
}
const smoke = new Particles(1600, false), flame = new Particles(1800, true);
const WIND = [3.2, 0, 1.4];
// a shell or bomb in the water: column, crown, drifting spray, and a ring that runs out over the swell
export function splash(p, big = 1){
  const y = waveHeight(p.x, p.z);
  fx.plume.add({ x: p.x, y: y - .3, z: p.z, size: 6.6 * big, size1: 7.2 * big, life: 4.8, to: 62, tint: WHITE, fire: 0, fade: .28, rise: .012, vx: WIND[0] * .12, vz: WIND[2] * .12 });
  for (let k = 0; k < 5; k++) fx.puff.add({ x: p.x + rnd(-1, 1) * big, y: y + rnd(.6, 3) * big, z: p.z + rnd(-1, 1) * big, vx: WIND[0] * .4 + rnd(-.8, .8), vy: rnd(.6, 2), vz: WIND[2] * .4 + rnd(-.8, .8), drag: .3, size: 2.2 * big, size1: rnd(6, 9) * big, life: rnd(3, 5), rot: rnd(0, 6.28), tint: WHITE, alpha: .34, fire: 0, from: 10, to: 58, fade: .7, rise: .22 });
  for (let k = 0; k < 40 * big; k++){ const a = Math.random() * 6.283, s = rnd(1, 5) * big; smoke.spawn(p.x, y + .4, p.z, Math.cos(a) * s, rnd(5, 15) * Math.sqrt(big), Math.sin(a) * s, rnd(1, 2.2), .22, .10, .80, .82, .84, .75, -9.5, .1); }
  wakes.splat(p.x, p.z, 7.5 * big, 11, 1.15, 0); wakes.splat(p.x, p.z, 17 * big, 5.5, .22, .42 * big);
}
export function explode(p, scale = 1){
  fx.boom.add({ x: p.x, y: p.y - 1.4 * scale, z: p.z, size: 9.5 * scale, size1: 13.5 * scale, life: 4.6, to: 60, tint: SOOT, fire: 1.2, warp: .86, vx: WIND[0] * .35, vz: WIND[2] * .35, fade: .4, rise: .004 });
  for (let k = 0; k < 4; k++) fx.puff.add({ x: p.x + rnd(-1, 1) * scale, y: p.y + rnd(1, 3) * scale, z: p.z + rnd(-1, 1) * scale, vx: WIND[0] * .7 + rnd(-.7, .7), vy: rnd(2, 4), vz: WIND[2] * .7 + rnd(-.7, .7), drag: .12, size: 3 * scale, size1: rnd(10, 15) * scale, life: rnd(6, 9), t: 0, rot: rnd(0, 6.28), spin: rnd(-.1, .1), tint: SOOT, alpha: .72, fire: 0, from: 6, to: 60, fade: .7, rise: .22 });
  for (let k = 0; k < 46; k++){ const a = Math.random() * 6.283, e = rnd(.15, 1.45), s = rnd(7, 24) * Math.sqrt(scale); flame.spawn(p.x, p.y, p.z, Math.cos(a) * Math.cos(e) * s, Math.sin(e) * s, Math.sin(a) * Math.cos(e) * s, rnd(.7, 2.1), .21, .05, 9, 3.8, 1.0, 1, -9.8, .35); }
  for (let k = 0; k < 16; k++){ const a = Math.random() * 6.283, s = rnd(3, 10) * Math.sqrt(scale); smoke.spawn(p.x, p.y, p.z, Math.cos(a) * s, rnd(6, 15), Math.sin(a) * s, rnd(1.4, 2.8), rnd(.18, .42), .15, .02, .02, .022, 1, -9.8, .05); }
  blink(p.clone().add(new THREE.Vector3(0, 2.5, 3)), 5200 * scale, .9);
}
// gun flash and powder smoke, turned to follow the barrel on screen
export function muzzle(p, dir, s = 1){
  const r = _r.setFromMatrixColumn(camera.matrixWorld, 0), x = dir.dot(r), y = dir.dot(_u.setFromMatrixColumn(camera.matrixWorld, 1)), len = Math.max(.35, Math.hypot(x, y)), w = 7.5 * s, off = w * .39 * Math.min(1, len);
  fx.gun.add({ x: p.x + dir.x * off, y: p.y + dir.y * off, z: p.z + dir.z * off, vx: dir.x * 2.2, vz: dir.z * 2.2, vy: .35, drag: 1.2, size: w * .8, size1: w * 1.35, life: 2.9, to: 31, warp: .72, rot: Math.atan2(y, x), tint: [.46, .43, .39], fire: 1.5, fade: .5, rise: .004, flip: r.dot(keyDir) < 0 ? -1 : 1 });
  for (let k = 0; k < 10; k++) flame.spawn(p.x, p.y, p.z, dir.x * rnd(10, 30) + rnd(-2, 2), rnd(-1, 4), dir.z * rnd(10, 30) + rnd(-2, 2), rnd(.2, .6), .28, .06, 7, 3.4, 1, 1, -4, 1.5);
  blink(p.clone().addScaledVector(dir, 2.5), 2600 * s, .22, 1, .7, .4); if (p.y < 6) wakes.splat(p.x + dir.x * 5, p.z + dir.z * 5, 6 * s, 2.6, .30, .10);
}
export const glow = (p, size, life, r = 1.8, g = .9, b = .35) => flame.spawn(p.x, p.y, p.z, 0, 0, 0, life, size, size * 1.8, r, g, b, 1);
let emitters = [];
export function addEmitter(pos, scale = 1, fire = true, ttl = Infinity){ const e = { pos, scale, fire, ttl, af: 0, as: 0 }; emitters.push(e); return e; }
function runEmitters(dt){
  for (const e of emitters){
    e.ttl -= dt; if (e.ttl <= 0) continue;
    if (e.follow){ const f = e.follow; if (!f.o.outer.visible || (f.o.halves && !e.wreck)){ e.ttl = 0; continue; } e.pos.copy(shipPoint(f.o, f.lx, f.ly, f.lz)); }
    const p = e.pos, s = e.scale;
    if (e.fire && !e.book) e.book = [0, 1].map(k => fx.fire.add({ x: p.x, y: p.y, z: p.z, size: (k ? 2.7 : 3.9) * s, life: 1e6, rise: 6e-7, fade: 1e-6, from: rnd(0, 64), rate: rnd(21, 27), tint: SOOT, fire: 1.1, hold: b => { b.x = e.pos.x + (k ? 1.1 * s : 0); b.y = e.pos.y - .35; b.z = e.pos.z + (k ? .5 * s : 0); if (e.ttl <= 0) b.life = 0; } }));
    e.as += dt * (Q < 2 ? 2.0 : 3.1);
    while (e.as > 1){ e.as--; const c = e.fire ? rnd(.022, .036) : rnd(.05, .10); fx.puff.add({ x: p.x + rnd(-.6, .6) * s, y: p.y + (e.fire ? 2.2 : .8) * s, z: p.z + rnd(-.6, .6) * s, vx: WIND[0] * .75 + rnd(-.4, .4), vy: rnd(2.6, 3.8), vz: WIND[2] * .75 + rnd(-.4, .4), drag: .05, size: 3.5 * s, size1: rnd(11, 15) * s, life: rnd(7, 10), rot: rnd(0, 6.28), spin: rnd(-.1, .1), tint: [c, c, c * 1.03], alpha: .95, fire: e.fire ? .5 : 0, from: rnd(0, 8), to: 60, fade: .7, rise: .06 }); }
    if (e.fire && Math.random() < dt * 9 * s) flame.spawn(p.x + rnd(-1, 1) * s, p.y + 1, p.z + rnd(-1, 1) * s, WIND[0] * .5 + rnd(-1, 1), rnd(3, 7), WIND[2] * .5 + rnd(-1, 1), rnd(.8, 2), .16, .05, 6, 2.4, .5, 1, 0, .3);
  }
  for (const e of emitters) if (e.ttl <= 0 && e.book) e.book.forEach(b => b.life = 0);
  emitters = emitters.filter(e => e.ttl > 0);
}

/* ---------- shells, torpedoes, aircraft, timers ---------- */
const shellGeo = new THREE.SphereGeometry(.34, 8, 6), shellMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(3, 2.2, 1.2), fog: false });
const bombMat = new THREE.MeshStandardMaterial({ color: 0x20242a, roughness: .5, metalness: .6 });
let shells = [], torps = [], flights = [], tasks = [];
export const after = (sec, fn) => { tasks.push({ t: sec, fn }); };
export function launch(a, b, dur, H, cb, bomb = false){
  const mesh = new THREE.Mesh(shellGeo, bomb ? bombMat : shellMat); mesh.position.copy(a); if (bomb) mesh.scale.set(.8, 1.8, .8); dyn.add(mesh);
  shells.push({ mesh, a: a.clone(), b: b.clone(), u: 0, dur, H, cb, bomb });
}
export const torpedo = (a, b, dur, cb) => torps.push({ a: a.clone(), b: b.clone(), u: 0, dur, cb });
export function flyover(a, b, dur, drop){
  for (let k = 0; k < 3; k++){
    const g = planeModel(); g.scale.setScalar(1.5); dyn.add(g);
    const off = new THREE.Vector3((k - 1) * 13, k === 1 ? 0 : 3, k === 1 ? 0 : (b.z < a.z ? 14 : -14));
    flights.push({ g, a: a.clone().add(off), b: b.clone().add(off), u: 0, dur, drop: k === 1 ? drop : null, ph: Math.random() * 6 });
  }
  sfx.planes();
}
export const jolt = k => { if (stage.shake) cam.shake = Math.max(cam.shake, k); };
export function clearStage(){ // strike the set
  tasks = []; shells = []; torps = []; flights = []; emitters = []; smoke.clear(); flame.clear(); fx.clear(); dyn.clear(); shipObjs = { player: {}, enemy: {} }; setHighlight(null); skip = null; document.body.classList.remove('cine');
}

/* ---------- camera ---------- */
const VIEWS = {
  intro:  { p: [34, 1.5, 62], t: [2, 8.5, -6], fit: .9 },   // title: low off the bow, looking up at the fleet
  fleet:  {},                                               // placing and moving ships: over your own waters (worked out below)
  battle: { p: [22, 4.6, 82], t: [-10, 4.6, -120], fit: 1.05 },   // in play: camera dead level, horizon at mid-frame
};
const cam = { p: new THREE.Vector3(), t: new THREE.Vector3(), p0: new THREE.Vector3(), t0: new THREE.Vector3(), p1: new THREE.Vector3(), t1: new THREE.Vector3(), u: 1, dur: 1, view: 'intro', shake: 0 };
// The picture is composed for the part of the window the controls leave free, so the horizon stays in the middle of what you can see
const whole = () => ({ x: 0, y: 0, w: innerWidth, h: innerHeight });
let area = whole(), wanted = whole(), asked = null;
export function frameTo(r, snap = false){
  const was = wanted.w / wanted.h; asked = r && r.w > 60 && r.h > 60 ? { ...r } : null; wanted = asked || whole(); if (snap) area = { ...wanted };
  if (VIEWS[cam.view] && Math.abs(wanted.w / wanted.h - was) > .02) setView(cam.view, snap ? 0 : .6);
}
const aspect = () => wanted.w / wanted.h;
function viewPose(name){
  if (name === 'intro'){ // title screen: down at the waterline off the flagship's bow
    const k = Math.max(1, .82 / aspect()), t = new THREE.Vector3(-4.6, 5.4, -12), p = new THREE.Vector3(12.2, 1.35, 13.5);
    return [new THREE.Vector3(t.x + (p.x - t.x) * k, p.y + (k - 1) * 1.6, t.z + (p.z - t.z) * k), t];
  }
  if (name === 'fleet'){ // the whole grid with its letters, as large as the free part of the window allows; steeper where that part is narrow
    const { degToRad, smoothstep } = THREE.MathUtils, el = degToRad(34 + 20 * (1 - smoothstep(aspect(), .8, 1.4))), sin = Math.sin(el), cos = Math.cos(el), h = Math.tan(degToRad(23)) * .95, w = h * aspect(), t = new THREE.Vector3(0, 0, PZ); let d = 170;
    for (let i = 0; i < 16; i++){
      let x0 = 9, x1 = -9, y0 = 9, y1 = -9;
      for (const x of [-61, 53]) for (const z of [-54, 61]){ const dz = PZ + z - t.z, far = d - dz * cos, X = (x - t.x) / far, Y = -dz * sin / far; x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y); }
      t.x += (x0 + x1) / 2 * d; t.z -= (y0 + y1) / 2 * d / sin; d *= Math.max((x1 - x0) / (2 * w), (y1 - y0) / (2 * h));
    }
    return [new THREE.Vector3(t.x, d * sin, t.z + d * cos), t];
  }
  const v = VIEWS[name], k = Math.min(name === 'battle' ? 1.55 : 9, Math.max(1, v.fit / aspect())), t = new THREE.Vector3(...v.t);
  return [new THREE.Vector3(...v.p).sub(t).multiplyScalar(k).add(t), t];
}
// In play the camera stands where the fleet looks best: rays are cast across the picture from a few places along the rail,
// and the place that shows the most of the most ships, with open horizon between them, wins.
export function bestStand(ships){
  const wide = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(23)) * Math.min(1.7, aspect())), hulls = ships.filter(s => !s.sunk).map(s => { const a = cellPos('player', s.cells[0]), z = cellPos('player', s.cells[s.len - 1]), h = DIMS[s.id][1] * .6, p = (DIMS[s.id][0] - Math.hypot(z.x - a.x, z.z - a.z)) / 2; return s.horiz ? [a.x - p, z.x + p, a.z - h, a.z + h] : [a.x - h, a.x + h, a.z - p, z.z + p]; }); if (!hulls.length) return;
  let best = null, most = -1;
  for (const x of [22, -22, 8, -8, 38, -38]) for (const z of [82, 94, 108]) for (const tx of [-10, 10, -45, 45]){
    const az = Math.atan2(tx - x, -120 - z), seen = hulls.map(() => 0); let open = 0, near = 0; const R = 72;
    for (let k = 0; k < R; k++){
      const a = az + ((k + .5) / R - .5) * wide, dx = Math.sin(a), dz = Math.cos(a); let hit = -1, d = 1e9;
      hulls.forEach(([x0, x1, z0, z1], j) => { const t0 = Math.max(Math.min((x0 - x) / dx, (x1 - x) / dx), Math.min((z0 - z) / dz, (z1 - z) / dz)), t1 = Math.min(Math.max((x0 - x) / dx, (x1 - x) / dx), Math.max((z0 - z) / dz, (z1 - z) / dz)); if (t1 > Math.max(t0, 0) && t0 < d){ d = t0; hit = j; } });
      if (hit < 0) open++; else { seen[hit]++; if (d < 34) near++; }
    }
    const score = seen.reduce((s, n) => s + Math.min(n, 13) + (n > 3 ? 5 : 0), 0) + Math.min(open, 26) * .7 - near * 1.1 - Math.max(0, Math.max(...seen) - 34) * .8 - (z - 82) * .06; if (score > most){ most = score; best = { p: [x, 4.6, z], t: [tx, 4.6, -120] }; }
  }
  Object.assign(VIEWS.battle, best);
}
function glide(p, t, dur, snap){
  if (snap || dur <= 0){ cam.p.copy(p); cam.t.copy(t); cam.u = 1; return; }
  cam.p0.copy(cam.p); cam.t0.copy(cam.t); cam.p1.copy(p); cam.t1.copy(t); cam.u = 0; cam.dur = dur;
}
export function setView(name, dur = 1.6, snap = false){ cam.view = name; const [p, t] = viewPose(name); glide(p, t, dur, snap); }
export const viewName = () => cam.view;
// a narrow picture cannot take in the whole fleet, so the level camera swings round to whatever is happening
export function lookTo(x, z){ if (aspect() > .95 || stage.photo || look.busy() || (cam.view !== 'battle' && cam.view !== 'pan')) return; const p = cam.view === 'battle' ? cam.p.clone() : viewPose('battle')[0], d = new THREE.Vector3(x - p.x, 0, z - p.z).normalize(); cam.view = 'pan'; glide(p, p.clone().addScaledVector(d, 200), .9); }

/* Looking around: drag the picture and it follows the finger; wheel or pinch raises the binoculars. It eases back to
   the composed view when a new scene begins. Over the placing grid the same gestures circle and close in on the fleet. */
export const look = {
  yaw: 0, pitch: 0, zoom: 1, ty: 0, tp: 0, tz: 1, held: false, at: -99,
  drag(dx, dy){ this.at = time; const over = cam.view === 'fleet', s = .0034 / this.tz * (over ? 1.4 : 1), C = THREE.MathUtils.clamp; this.ty = C(this.ty + dx * s * (over ? -1 : 1), over ? -.8 : -1.35, over ? .8 : 1.35); this.tp = C(this.tp + dy * s, over ? -.42 : -.12, over ? .5 : .62); },
  scale(k){ this.at = time; const over = cam.view === 'fleet'; this.tz = THREE.MathUtils.clamp(this.tz * k, over ? .75 : 1, over ? 1.9 : 6); },
  home(){ if (this.held) return; this.ty = this.tp = 0; this.tz = 1; },
  busy(){ return this.held || time - this.at < 4; }, get away(){ return Math.abs(this.ty) + Math.abs(this.tp) > .02 || this.tz > 1.02; },
};
const orbit = { az: 0, el: .2, dist: 120, t: new THREE.Vector3() };
const TITLE = { dreadnought: [-6, -15, -1.10], cruiser: [50, -74, -1.32], carrier: [-74, -112, -.86], destroyer: [-47, -34, -1.02], submarine: [92, -150, -1.2] };
export function titleFleet(){ for (const id in TITLE){ const o = shipObj('player', id), [x, z, ry] = TITLE[id]; o.outer.position.set(x, 0, z); o.outer.rotation.y = ry; o.outer.visible = true; } }
// cut to a ship going down, then hand the battle back
export function sinkShip(o, lx, done){
  sfx.sunk(); breakShip(o, lx);
  const at = (x, y = 3) => shipPoint(o, x, y);
  explode(at(o.breakX, 4), 2.2); glow(at(o.breakX, 5), 40, .5);
  for (let k = 0; k < 5; k++) after(.35 + k * .55, () => { explode(at(o.breakX + rnd(-.3, .3) * o.L, rnd(2, 5)), rnd(1.1, 1.9)); if (k % 2) sfx.rumble(); });
  for (const s of [-1, 1]){ const e = addEmitter(new THREE.Vector3(), 1.5, true, 9); e.follow = { o, lx: o.breakX + s * 2.5, ly: 2.5, lz: 0 }; e.wreck = true; }
  const slick = addEmitter(at(o.breakX, .8), 1.1, true, 26); slick.pos.y = .8; // burning oil where she went down
  addEmitter(at(0, 1.5), 1.7, false, 40);
  splash(at(o.breakX, 0), 1.6);
  if (stage.photo){ after(1, done); return; }
  look.held = false; look.home(); look.yaw = look.pitch = 0; look.zoom = 1;
  const c = o.outer.position, side = o.who === 'player' ? 1 : -1, k = Math.max(1, .8 / (innerWidth / innerHeight));
  const ry = o.outer.rotation.y, ax = Math.cos(ry), az = -Math.sin(ry);
  const p = new THREE.Vector3(c.x + (ax * o.L * .7 - az * side * o.L * 1.0) * k, 5.5, c.z + (az * o.L * .7 + ax * side * o.L * 1.0) * k);
  if (o.who === 'player' && p.z < c.z) p.z = c.z + (c.z - p.z);
  document.body.classList.add('cine'); cam.view = null; area = whole();
  glide(p, new THREE.Vector3(c.x, 5, c.z), 0, true);
  glide(new THREE.Vector3(p.x + ax * 9, 8, p.z + az * 9), new THREE.Vector3(c.x, 4, c.z), 6);
  let over = false; const end = () => { if (over) return; over = true; skip = null; document.body.classList.remove('cine'); area = { ...wanted }; setView(stage.base(), 0, true); after(.35, done); };
  skip = end; after(5.6, end);
}
let skip = null; // set while a cut scene can be passed over
export const canSkip = () => !!skip;
export function skipScene(){ if (skip) skip(); }

/* ---------- pointing at the sea and the ships ---------- */
const ray = new THREE.Raycaster(), sealevel = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hitPt = new THREE.Vector3(), box = new THREE.Box3();
const aim = (x, y) => { const r = canvas.getBoundingClientRect(); ray.setFromCamera(new THREE.Vector2((x - r.left) / r.width * 2 - 1, -(y - r.top) / r.height * 2 + 1), camera); return ray.ray; };
// the square under the pointer as [row, column], which may lie off the board; null above the horizon
export function pickSquare(x, y){ return aim(x, y).intersectPlane(sealevel, hitPt) ? [Math.floor((hitPt.z - PZ) / CELL + 5), Math.floor(hitPt.x / CELL + 5)] : null; }
// the ship under the pointer, hull and masts included, and how far along her cells it is
export function pickShip(x, y, ships){
  const r = aim(x, y); let best = null, near = 1e9;
  for (const s of ships){ const a = cellPos('player', s.cells[0]), z = cellPos('player', s.cells[s.len - 1]); box.min.set(a.x - 5, -1, a.z - 5); box.max.set(z.x + 5, 7, z.z + 5); if (r.intersectBox(box, hitPt) && hitPt.distanceTo(r.origin) < near){ near = hitPt.distanceTo(r.origin); const u = s.horiz ? (hitPt.x - a.x) / CELL : (hitPt.z - a.z) / CELL; best = { ship: s, k: Math.max(0, Math.min(s.len - 1, Math.round(u))) }; } }
  return best;
}

function resize(){
  const w = innerWidth, h = innerHeight; basePR = budget(); renderer.setPixelRatio(basePR * scalePR);
  renderer.setSize(w, h, false);
  if (composer){ composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); }
  sea.resize(w * renderer.getPixelRatio(), h * renderer.getPixelRatio());
}
export function relayout(){ resize(); frameTo(asked, true); if (VIEWS[cam.view]){ const [p, t] = viewPose(cam.view); glide(p, t, 0, true); } }
class Shafts extends Pass { // smears the bright part of the sky outward from the sun, at a quarter of the picture's size
  constructor(steps){
    super(); this.needsSwap = false; this.rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false });
    this.uniforms = { tDiffuse: { value: null }, sunPos: { value: new THREE.Vector2(.5, .5) }, strength: { value: 0 } };
    this.quad = new FullScreenQuad(new THREE.ShaderMaterial({ uniforms: this.uniforms, defines: { RAY_STEPS: steps }, depthTest: false, depthWrite: false,
      vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader: `uniform sampler2D tDiffuse;uniform vec2 sunPos;varying vec2 vUv;
        void main(){
          vec2 stp=(vUv-sunPos)*(.92/float(RAY_STEPS));vec2 uv=vUv-stp*fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));vec3 acc=vec3(0.);float w=1.;
          for(int i=0;i<RAY_STEPS;i++){uv-=stp;vec3 s=textureLod(tDiffuse,clamp(uv,0.,1.),0.).rgb;float lum=max(s.r,max(s.g,s.b));acc+=min(s,vec3(6.))*smoothstep(1.2,2.8,lum)*smoothstep(.5,.05,distance(uv,sunPos))*w;w*=.97;}
          gl_FragColor=vec4(acc/float(RAY_STEPS),1.);
        }` }));
  }
  setSize(w, h){ this.rt.setSize(Math.max(2, w >> 2), Math.max(2, h >> 2)); }
  render(r, write, read){ if (this.uniforms.strength.value < .001) return; this.uniforms.tDiffuse.value = read.texture; const was = r.getRenderTarget(); r.setRenderTarget(this.rt); this.quad.render(r); r.setRenderTarget(was); }
}
let composer = null, rays = null, bloom = null, finish = null;
if (!params.has('nofx')){
  try {
    composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: [0, 2, 4][Q] }));
    composer.addPass(new RenderPass(scene, camera));
    // crepuscular rays: light from the sun's part of the sky is smeared outward from the sun's place on screen;
    // wherever a cloud, an island or a mast is in the way the smear is dark, which leaves shafts between them
    rays = new Shafts([30, 36, 44][Q]);
    composer.addPass(rays);
    composer.addPass(bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), .15, .6, 1.4));
    composer.addPass(finish = new ShaderPass({
      uniforms: { tDiffuse: { value: null }, tRays: { value: null }, rays: { value: 0 }, px: { value: new THREE.Vector2() }, seed: { value: 0 }, gain: { value: 1.0 } },
      vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader: `uniform sampler2D tDiffuse,tRays;uniform vec2 px;uniform float seed,gain,rays;varying vec2 vUv;
        vec3 film(vec3 c){ // ACES response (Hill's fit), then display gamma
          const mat3 A=mat3(.59719,.07600,.02840,.35458,.90834,.13383,.04823,.01566,.83777),B=mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602);
          c=A*(c*gain/.6);c=(c*(c+.0245786)-.000090537)/(c*(.983729*c+.4329510)+.238081);return clamp(B*c,0.,1.);
        }
        float h(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
        void main(){
          vec3 c=texture2D(tDiffuse,vUv).rgb;
          #ifdef CRISP
            vec3 n=texture2D(tDiffuse,vUv+vec2(px.x,0.)).rgb+texture2D(tDiffuse,vUv-vec2(px.x,0.)).rgb+texture2D(tDiffuse,vUv+vec2(0.,px.y)).rgb+texture2D(tDiffuse,vUv-vec2(0.,px.y)).rgb;
            vec3 a=c/(1.+c),b=n*.25;b=b/(1.+b);a=clamp(a+clamp((a-b)*.40,-.04,.04),0.,.995);c=a/(1.-a);
          #endif
          if(rays>.001){vec2 r=px*3.;c+=(texture2D(tRays,vUv+r).rgb+texture2D(tRays,vUv-r).rgb+texture2D(tRays,vUv+vec2(r.x,-r.y)).rgb+texture2D(tRays,vUv+vec2(-r.x,r.y)).rgb)*.25*rays;}
          c=film(max(c,0.));float l=dot(c,vec3(.2126,.7152,.0722));
          c=mix(vec3(l),c,1.10);                                             // a little richer
          c+=mix(vec3(-.010,.002,.020),vec3(.014,.004,-.014),smoothstep(.05,.75,l))*(1.-l);   // cool shadows, warm lights
          c=mix(c,c*c*(3.-2.*c),.16);vec2 q=vUv-.5;c*=1.-dot(q,q)*.42;
          c=mix(c*12.92,1.055*pow(max(c,vec3(.0031308)),vec3(1./2.4))-.055,step(.0031308,c));
          c+=(h(vUv*911.+seed)-.5)*(.018+.010*(1.-l));gl_FragColor=vec4(c,1.);
        }`, defines: Q === 2 ? { CRISP: 1 } : {},
    }));
    finish.uniforms.tRays.value = rays.rt.texture; finish.uniforms.rays = rays.uniforms.strength; // shared, so set after the pass has made its own copies
  } catch (e) { console.warn(e); composer = null; }
}
addEventListener('resize', relayout);
const par = { x: 0, y: 0, tx: 0, ty: 0 };
addEventListener('pointermove', e => { if (e.pointerType === 'touch') return; par.tx = e.clientX / innerWidth * 2 - 1; par.ty = e.clientY / innerHeight * 2 - 1; });
addEventListener('deviceorientation', e => { if (e.gamma == null) return; par.tx = THREE.MathUtils.clamp(e.gamma / 30, -1, 1); par.ty = THREE.MathUtils.clamp((e.beta - 45) / 30, -1, 1); });

const _f = new THREE.Vector3(), _r = new THREE.Vector3(), _u = new THREE.Vector3(), _p = new THREE.Vector3(), _t = new THREE.Vector3();
const clock = new THREE.Clock();
let time = 0, frames = 0;
const NORENDER = params.has('norender'); // logic-only runs for automated tests
function render(){ if (NORENDER) return; if (composer) composer.render(); else renderer.render(scene, camera); }
function frame(){
  const raw = Math.min(clock.getDelta(), .1), dt = raw * (window.__bsRate || 1), gdt = stage.photo || stage.paused ? 0 : dt * stage.speed;
  if (stage.onFrame) stage.onFrame(raw);
  time += dt;
  for (const t of tasks) t.t -= gdt;
  const due = tasks.filter(t => t.t <= 0); tasks = tasks.filter(t => t.t > 0);
  due.forEach(t => t.fn());
  for (const s of shells){
    s.u = Math.min(1, s.u + gdt / s.dur);
    s.mesh.position.lerpVectors(s.a, s.b, s.u); s.mesh.position.y += s.H * 4 * s.u * (1 - s.u);
    const p = s.mesh.position;
    if (!s.bomb) flame.spawn(p.x, p.y, p.z, 0, 0, 0, .22, 1.5, .2, 3.4, 1.9, .7, .9);
  }
  let done = shells.filter(s => s.u >= 1); shells = shells.filter(s => s.u < 1);
  done.forEach(s => { dyn.remove(s.mesh); s.cb(); });
  for (const t of torps){ // a torpedo shows only as its wake
    t.u = Math.min(1, t.u + gdt / t.dur);
    const x = t.a.x + (t.b.x - t.a.x) * t.u, z = t.a.z + (t.b.z - t.a.z) * t.u, y = waveHeight(x, z) + .2;
    t.lay = (t.lay || 0) - gdt; if (gdt > 0 && t.lay <= 0){ t.lay = .075; wakes.splat(x, z, 1.5, 5.5, 1.0); if (Math.random() < .5) fx.puff.add({ x, y, z, vy: .8, size: .5, size1: 1.8, life: .9, tint: WHITE, alpha: .4, fire: 0, from: 10, to: 50, fade: .6 }); }
  }
  done = torps.filter(t => t.u >= 1); torps = torps.filter(t => t.u < 1); done.forEach(t => t.cb());
  for (const f of flights){
    const u0 = f.u; f.u = Math.min(1, f.u + gdt / f.dur);
    f.g.position.lerpVectors(f.a, f.b, f.u); f.g.position.y += Math.sin(time * 1.3 + f.ph) * .6;
    f.g.rotation.set(Math.sin(time * 1.1 + f.ph) * .08, Math.atan2(-(f.b.z - f.a.z), f.b.x - f.a.x), 0);
    if (f.drop && u0 < f.drop.at && f.u >= f.drop.at) f.drop.fn(f.g.position.clone());
  }
  flights.filter(f => f.u >= 1).forEach(f => dyn.remove(f.g)); flights = flights.filter(f => f.u < 1);
  dtNow = dt; animateShips(); runEmitters(dt); fx.update(dt, camera, camera.getWorldDirection(_f)); lights(dt); smoke.update(dt); flame.update(dt); sky.update(dt, time, () => { if (!stage.photo) setTimeout(() => sfx.thunder(), rnd(900, 2600)); });
  if (cam.u < 1){
    cam.u = Math.min(1, cam.u + gdt / cam.dur);
    const e = cam.u * cam.u * (3 - 2 * cam.u);
    cam.p.lerpVectors(cam.p0, cam.p1, e); cam.t.lerpVectors(cam.t0, cam.t1, e);
  }
  { // compose the picture for the free part of the window, and ease the view round to where the player is looking
    const k = frames < 3 ? 1 : 1 - Math.exp(-raw * 6), W = innerWidth, H = innerHeight, F = stage.photo ? whole() : wanted; for (const a of ['x', 'y', 'w', 'h']) area[a] += (F[a] - area[a]) * k;
    const q = 1 - Math.exp(-raw * (look.held ? 22 : 7)); look.yaw += (look.ty - look.yaw) * q; look.pitch += (look.tp - look.pitch) * q; look.zoom += (look.tz - look.zoom) * q;
    const tall = Math.tan(THREE.MathUtils.degToRad(23)) * H / area.h / (stage.photo || cam.view === 'fleet' ? 1 : look.zoom);
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(tall)); camera.aspect = W / H; camera.setViewOffset(W, H, W / 2 - (area.x + area.w / 2), H / 2 - (area.y + area.h / 2), W, H);
    smoke.mat.uniforms.uScale.value = flame.mat.uniforms.uScale.value = canvas.height / (2 * tall);
  }
  if (stage.photo){
    camera.position.set(orbit.t.x + Math.sin(orbit.az) * Math.cos(orbit.el) * orbit.dist, orbit.t.y + Math.sin(orbit.el) * orbit.dist, orbit.t.z + Math.cos(orbit.az) * Math.cos(orbit.el) * orbit.dist);
    const floor = waveHeight(camera.position.x, camera.position.z) + 1.2; if (camera.position.y < floor) camera.position.y = floor;
    camera.lookAt(orbit.t);
  } else {
    cam.shake = Math.max(0, cam.shake - dt * 1.8);
    const sh = cam.shake * cam.shake * 1.6, over = cam.view === 'fleet';
    par.x += (par.tx - par.x) * Math.min(1, dt * 3); par.y += (par.ty - par.y) * Math.min(1, dt * 3);
    _p.copy(cam.p); _t.copy(cam.t);
    if (over){ // circle the fleet
      _f.subVectors(_p, _t); const d = _f.length() / look.zoom, el = THREE.MathUtils.clamp(Math.asin(_f.y / _f.length()) + look.pitch, .1, 1.45), az = Math.atan2(_f.x, _f.z) + look.yaw;
      _p.set(_t.x + Math.sin(az) * Math.cos(el) * d, _t.y + Math.sin(el) * d, _t.z + Math.cos(az) * Math.cos(el) * d);
    } else { // turn on the spot
      _f.subVectors(_t, _p); const d = _f.length(), el = THREE.MathUtils.clamp(Math.asin(_f.y / d) + look.pitch, -.5, 1.2), az = Math.atan2(_f.x, _f.z) + look.yaw;
      _t.set(_p.x + Math.sin(az) * Math.cos(el) * d, _p.y + Math.sin(el) * d, _p.z + Math.cos(az) * Math.cos(el) * d);
    }
    const dist = Math.min(260, _p.distanceTo(_t)), fwd = _f.subVectors(_t, _p).normalize(), sway = over ? .35 : 1 / look.zoom;
    const right = _r.crossVectors(fwd, _u.set(0, 1, 0)).normalize(), up = _u.crossVectors(right, fwd);
    camera.position.copy(_p).addScaledVector(right, (par.x * dist * .07 + Math.sin(time * .31) * .8) * sway + rnd(-sh, sh)).addScaledVector(up, (-par.y * dist * .03 + Math.sin(time * .47) * .45) * sway + rnd(-sh, sh));
    const floor = waveHeight(camera.position.x, camera.position.z) + 2.2; if (camera.position.y < floor) camera.position.y = floor;
    camera.lookAt(_t.x, _t.y + Math.sin(time * .4) * .3 * sway, _t.z);
  }
  // the swell and the shadow map follow wherever the camera is looking
  const gx = stage.photo ? orbit.t.x : THREE.MathUtils.clamp(cam.t.x, cam.p.x - 160, cam.p.x + 160), gz = stage.photo ? orbit.t.z : THREE.MathUtils.clamp(cam.t.z, cam.p.z - 160, cam.p.z + 160);
  sunLight.target.position.set(gx, 0, gz); sunLight.position.copy(sunLight.target.position).addScaledVector(keyDir, 420);
  scene.fog.color.copy(sky.fogToward(camera.getWorldDirection(_f))); fx.light.fogCol.value.copy(scene.fog.color); fx.light.flash.value.copy(sky.flash).multiplyScalar(6);
  if (finish){ renderer.getDrawingBufferSize(finish.uniforms.px.value); finish.uniforms.px.value.set(1 / finish.uniforms.px.value.x, 1 / finish.uniforms.px.value.y); finish.uniforms.seed.value = (frames % 97) * .13;
    // the eye adapts: looking away from the sunset, the picture opens up
    const away = 1 - THREE.MathUtils.smoothstep(camera.getWorldDirection(_f).dot(sunDir), -.35, .62), g = finish.uniforms.gain; g.value += (.98 + .40 * away + (cam.view === 'fleet' ? .55 : 0) - g.value) * (frames < 3 ? 1 : Math.min(1, dt * 1.4)); }
  if (rays && rays.enabled){ // where the sun sits on screen, and whether it is in front of the camera at all
    _f.copy(camera.position).addScaledVector(sunDir, 10000).project(camera);
    const ahead = _r.set(0, 0, -1).applyQuaternion(camera.quaternion).dot(sunDir);
    rays.uniforms.sunPos.value.set(_f.x * .5 + .5, _f.y * .5 + .5);
    rays.uniforms.strength.value = .24 * THREE.MathUtils.smoothstep(ahead, .25, .6) * (1 - THREE.MathUtils.smoothstep(Math.max(Math.abs(_f.x), Math.abs(_f.y)), 1.1, 1.9));
  }
  pace(raw); askTime(); // pace may change the canvas size, which wipes it, so this comes before drawing
  if (!NORENDER){ // the sea is simulated, the wakes laid into it, and the ships mirrored, before the picture itself is drawn
    sea.simulate(time, dt); sea.material.uniforms.flash.value.copy(sky.flash); { const off = Math.abs(gz) > 260; wakes.update(dt, time, underWay(), off ? gx : 0, off ? gz : 0); }
    renderer.shadowMap.needsUpdate = frames % (lean ? 6 : Q < 2 ? 3 : 2) === 0; sea.reflect(scene, camera);
  }
  render(); endTime(); frames++;
  requestAnimationFrame(frame);
}
function lights(dt){
  blastT = Math.max(0, blastT - dt); const k = blastT / (blast.life || 1); blast.intensity = blastP * k * k; let best = null; for (const e of emitters) if (e.fire && (!best || e.scale > best.scale)) best = e;
  if (best){ blaze.position.copy(best.pos).add(_f.set(0, 1.6, 0)); blaze.intensity += (240 * best.scale * (.75 + .18 * Math.sin(time * 17) + .12 * Math.sin(time * 29.3)) - blaze.intensity) * Math.min(1, dt * 8); } else blaze.intensity *= Math.exp(-dt * 4);
  const u = sea.material.uniforms; [blast, blaze].forEach((l, i) => { u.flareP.value[i].copy(l.position); u.flareC.value[i].set(l.color.r, l.color.g, l.color.b).multiplyScalar(l.intensity); });
}
// every ship that is afloat makes way: bow wave, wash along the side, wake astern
function underWay(){
  const list = [];
  for (const who of ['player', 'enemy']) for (const id in shipObjs[who]){ const o = shipObjs[who][id]; if (!o.outer.visible) continue; o.way = o.halves ? Math.max(0, 1 - (time - o.brokeAt) / 5) : Math.min(1, (o.way ?? 1)); if (o.way > .01) list.push({ x: o.outer.position.x, z: o.outer.position.z, ry: o.outer.rotation.y, L: o.L, B: o.B, speed: o.way }); }
  return list;
}
let lean = false; // last resort: no bloom, no light shafts, reflections and shadows refreshed less often
/* Keeping up. A frame can be late for two reasons: the graphics chip needs longer, or the browser holds frames back
   (battery saver, a background window). Only in the first case does drawing fewer pixels help; in the second it just blurs
   the picture. Where the chip reports how long it worked, late frames count against it only if it was busy nearly all that
   time. Chips slow their own clock when they have time to spare, so the raw figure alone would mislead. And everywhere, a
   cut that does not make frames come faster is taken back. */
const gl = renderer.getContext(), timer = gl.getExtension('EXT_disjoint_timer_query_webgl2'), queries = []; let asking = null;
const lag = { t: 0, n: 0, skip: 0, work: [], good: 0, wait: 8, rose: 0, bar: 21.5, tried: null }; // late means under about 47 frames a second
const setScale = k => { lag.skip = 6; scalePR = Math.max(.5, Math.min(1, k)); renderer.setPixelRatio(basePR * scalePR); resize(); };
const goLean = () => { lean = true; sea.every = 3; if (bloom) bloom.enabled = false; if (rays){ rays.enabled = false; rays.uniforms.strength.value = 0; } };
function askTime(){ if (timer && !NORENDER && queries.length < 6){ asking = gl.createQuery(); gl.beginQuery(timer.TIME_ELAPSED_EXT, asking); } }
function endTime(){ if (asking){ gl.endQuery(timer.TIME_ELAPSED_EXT); queries.push(asking); asking = null; } }
function pace(dt){
  while (queries.length && gl.getQueryParameter(queries[0], gl.QUERY_RESULT_AVAILABLE)){ const q = queries.shift(); if (!gl.getParameter(timer.GPU_DISJOINT_EXT)) lag.work.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6); gl.deleteQuery(q); }
  if (document.hidden || stage.photo || NORENDER || window.__bsRate || frames < 40 || lag.skip > 0){ lag.skip--; lag.t = lag.n = 0; lag.work.length = 0; return; } // the frames right after a change of size are slow on their own account
  lag.t += dt; if (++lag.n < 45) return; const ms = lag.t / lag.n * 1000; lag.t = lag.n = 0;
  let busy = 1; if (timer && lag.work.length > 12){ const w = lag.work.sort((a, b) => a - b); lag.g = w[w.length >> 1]; busy = lag.g / ms; } lag.work.length = 0; lag.ms = ms; lag.busy = busy;
  if (lag.tried){ const w = lag.tried; lag.tried = null; if (ms > w.ms * .94){ lag.bar = Math.max(lag.bar, ms * 1.12); return setScale(w.from); } }
  const late = ms > lag.bar && busy > .7;
  if (late && scalePR > .55){ if (lag.rose){ lag.rose = 0; lag.wait *= 3; } lag.tried = { ms, from: scalePR }; lag.good = 0; setScale(scalePR * THREE.MathUtils.clamp(Math.sqrt(19 / ms), .7, .92)); } // it could not hold what it was just given back: wait longer next time
  else if (late && ms > 34 && !lean) goLean();
  else { if (lag.rose) lag.rose--; if (scalePR < 1 && (ms < 17.8 || busy < .6) && ++lag.good > lag.wait){ lag.good = 0; lag.rose = 4; setScale(scalePR * 1.12); } }
}

/* ---------- photo mode ---------- */
export function setPhoto(on){
  if (on === stage.photo) return; stage.photo = on;
  if (on){
    const live = Object.values(shipObjs.player).filter(o => o.outer.visible);
    orbit.t.copy(cam.view ? (live.length ? live[Math.floor(Math.random() * live.length)].outer.position : new THREE.Vector3()) : cam.t).setY(5);
    const d = new THREE.Vector3().subVectors(camera.position, orbit.t);
    orbit.dist = THREE.MathUtils.clamp(d.length(), 20, 120); orbit.az = Math.atan2(d.x, d.z); orbit.el = THREE.MathUtils.clamp(Math.asin(d.y / d.length()), .04, 1.2);
  }
}
export function orbitBy(dx, dy){ orbit.az -= dx * .005; orbit.el = THREE.MathUtils.clamp(orbit.el + dy * .004, .01, 1.45); }
export function orbitZoom(k){ orbit.dist = THREE.MathUtils.clamp(orbit.dist / k, 14, 600); }
let subject = 0;
export function nextSubject(){
  const live = Object.values(shipObjs.player).filter(o => o.outer.visible).map(o => [o.outer.position.clone().setY(3), o.L * 1.5]);
  if (!live.length) return;
  subject = (subject + 1) % live.length; orbit.t.copy(live[subject][0]); orbit.dist = live[subject][1]; orbit.el = .12;
}
export function savePhoto(){ // drawn again at up to 4K wide for a print-quality grab
  const k = Math.min(3, 3840 / Math.max(innerWidth, innerHeight));
  renderer.setPixelRatio(k); if (composer){ composer.setPixelRatio(k); composer.setSize(innerWidth, innerHeight); } else renderer.setSize(innerWidth, innerHeight, false);
  sea.resize(innerWidth * k, innerHeight * k); renderer.shadowMap.needsUpdate = true; sea.reflect(scene, camera, true);
  if (finish) finish.uniforms.px.value.set(1 / (innerWidth * k), 1 / (innerHeight * k));
  smoke.mat.uniforms.uScale.value = flame.mat.uniforms.uScale.value = canvas.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  render();
  const a = document.createElement('a'); a.download = 'broadside-' + Date.now() + '.png'; a.href = canvas.toDataURL('image/png'); a.click();
  resize();
}

/* ---------- curtain up ---------- */
canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); dispatchEvent(new Event('stagelost')); });
const settle = (p, ms) => Promise.race([p, new Promise(r => setTimeout(r, ms))]);
// `onReady` runs once the ships can be built; the promise resolves when the first frame is on screen
export async function openStage(onReady, onProgress = () => {}){
  resize(); setView('intro', 0, true);
  if (NORENDER){ onReady(); requestAnimationFrame(frame); return; }
  const parts = [loadShading(`assets/shade-${Q > 1 ? 2 : 1}.bin`), sky.ready, fx.ready, surfacesReady()]; let done = 0; parts.forEach(p => p.then(() => onProgress(++done / (parts.length + 1))));
  await settle(parts[0], 12000); onReady(); await settle(Promise.all(parts), 20000);
  scene.environment = sky.environment; for (let k = 0; k < 24; k++) sea.simulate(k * .25 - 6, .1); // let some foam gather before the curtain rises
  await new Promise(ok => requestAnimationFrame(() => { clock.getDelta(); frame(); ok(); }));
}
export const debug = { sea, sky, wakes, look, lag, renderer, composer, rays, bloom, finish, sunLight, setScale, goLean, get area(){ return area; }, eye(a){ cam.view = null; glide(new THREE.Vector3(a[0], a[1], a[2]), new THREE.Vector3(a[3], a[4], a[5]), 0, true); }, get cam(){ return cam; } };
