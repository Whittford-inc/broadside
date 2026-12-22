import * as THREE from 'three';
import { Water } from './vendor/Water.js';
import { mergeGeometries } from './vendor/BufferGeometryUtils.js';
import { EffectComposer } from './vendor/postprocessing/EffectComposer.js';
import { RenderPass } from './vendor/postprocessing/RenderPass.js';
import { UnrealBloomPass } from './vendor/postprocessing/UnrealBloomPass.js';
import { OutputPass } from './vendor/postprocessing/OutputPass.js';
import { createRelay, makeCode, cleanCode } from './net.js';

/* =====================================================================
   Rules and board model
   ===================================================================== */
const N = 10;
const FLEET = [
  { id: 'carrier',     name: 'Carrier',     len: 5 },
  { id: 'dreadnought', name: 'Dreadnought', len: 4 },
  { id: 'cruiser',     name: 'Cruiser',     len: 3 },
  { id: 'submarine',   name: 'Submarine',   len: 3 },
  { id: 'destroyer',   name: 'Destroyer',   len: 2 },
];
const COLS = 'ABCDEFGHIJ';
const $ = id => document.getElementById(id);
const rc = i => [Math.floor(i / N), i % N];
const coord = i => COLS[i % N] + (Math.floor(i / N) + 1);
const rand = n => Math.floor(Math.random() * n);
const rnd = (a, b) => a + Math.random() * (b - a);

function newBoard(){ return { ships: [], grid: new Array(N * N).fill(-1), shots: new Array(N * N).fill(0) }; } // shots: 0 none, 1 miss, 2 hit, 3 sunk
function cellsFor(len, r, c, horiz){
  const out = [];
  for (let k = 0; k < len; k++){
    const rr = r + (horiz ? 0 : k), cc = c + (horiz ? k : 0);
    if (rr < 0 || cc < 0 || rr >= N || cc >= N) return null;
    out.push(rr * N + cc);
  }
  return out;
}
const canPlace = (b, cells) => !!cells && cells.every(i => b.grid[i] === -1);
function placeShip(b, def, cells, horiz, sunk = false){
  const idx = b.ships.length;
  b.ships.push({ id: def.id, name: def.name, len: def.len, cells, horiz, hits: sunk ? def.len : 0, sunk });
  cells.forEach(i => b.grid[i] = idx);
  return b.ships[idx];
}
function removeShip(b, id){
  const keep = b.ships.filter(s => s.id !== id);
  b.ships = []; b.grid.fill(-1);
  keep.forEach(s => placeShip(b, s, s.cells, s.horiz));
}
function randomFleet(b){
  b.ships = []; b.grid.fill(-1);
  for (const def of FLEET) for (;;){
    const horiz = Math.random() < .5, cells = cellsFor(def.len, rand(N), rand(N), horiz);
    if (canPlace(b, cells)){ placeShip(b, def, cells, horiz); break; }
  }
}
function fire(b, i){
  const s = b.grid[i];
  if (s === -1){ b.shots[i] = 1; return { result: 'miss' }; }
  const ship = b.ships[s];
  ship.hits++; b.shots[i] = 2;
  if (ship.hits === ship.len){
    ship.sunk = true; ship.cells.forEach(k => b.shots[k] = 3);
    return { result: 'sunk', ship, win: b.ships.every(x => x.sunk) };
  }
  return { result: 'hit', ship };
}
// Online: the enemy board is a shadow copy that only learns what the opponent reports.
function applyRemote(b, i, m){
  if (m.r === 'sunk' && m.ship){
    const def = FLEET.find(d => d.id === m.ship.id), cells = m.ship.cells;
    if (def && Array.isArray(cells) && cells.length === def.len && cells.every(k => Number.isInteger(k) && k >= 0 && k < N * N) && !b.ships.some(s => s.id === def.id)){
      const ship = placeShip(b, def, cells, !!m.ship.horiz, true);
      cells.forEach(k => b.shots[k] = 3);
      return { result: 'sunk', ship, win: !!m.win };
    }
  }
  b.shots[i] = m.r === 'miss' ? 1 : 2;
  return { result: m.r === 'miss' ? 'miss' : 'hit' };
}
const afloat = b => FLEET.length - b.ships.filter(s => s.sunk).length;

/* =====================================================================
   State
   ===================================================================== */
let player = newBoard(), enemy = newBoard();
let phase = 'menu', turn = null, shotsLeft = 1, locked = true, selected = null, horiz = true;
let aiQueue = [], shotsFired = 0, shotsHit = 0, hover = -1, touchArmed = -1, lastLog = '';
let speed = 1, soundOn = true, stats = { w: 0, l: 0 };
try { stats = JSON.parse(localStorage.getItem('broadside-stats')) || stats; } catch (e) {}
try { soundOn = localStorage.getItem('broadside-sound') !== 'off'; } catch (e) {}
const net = { on: false, role: null, code: '', relay: null, id: '', peerId: null, gen: 0, first: 'host',
  meReady: false, peerReady: false, lastSeen: 0, peerLost: false, myN: 0, peerN: 0, pending: null, results: new Map(), joinT0: 0 };

/* =====================================================================
   Sound: synthesized, no audio files
   ===================================================================== */
let actx, master, noiseBuf;
function audio(){
  if (actx) return actx;
  try {
    actx = new (window.AudioContext || window.webkitAudioContext)();
    master = actx.createGain(); master.gain.value = soundOn ? 1 : 0; master.connect(actx.destination);
    noiseBuf = actx.createBuffer(1, actx.sampleRate * 2, actx.sampleRate);
    const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    // rolling sea ambience
    const src = actx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
    const lp = actx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 480;
    const g = actx.createGain(); g.gain.value = .07;
    const lfo = actx.createOscillator(); lfo.frequency.value = .13;
    const lg = actx.createGain(); lg.gain.value = .035; lfo.connect(lg).connect(g.gain);
    src.connect(lp).connect(g).connect(master); src.start(); lfo.start();
  } catch (e) { actx = null; }
  return actx;
}
function boom(vol, f0, dur, delay = 0){
  if (!actx) return;
  const t = actx.currentTime + delay;
  const src = actx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
  const lp = actx.createBiquadFilter(); lp.type = 'lowpass';
  lp.frequency.setValueAtTime(f0, t); lp.frequency.exponentialRampToValueAtTime(Math.max(40, f0 * .12), t + dur);
  const g = actx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0008, t + dur);
  src.connect(lp).connect(g).connect(master); src.start(t); src.stop(t + dur + .05);
  const o = actx.createOscillator(), og = actx.createGain();
  o.frequency.setValueAtTime(95, t); o.frequency.exponentialRampToValueAtTime(32, t + dur * .7);
  og.gain.setValueAtTime(vol * .9, t); og.gain.exponentialRampToValueAtTime(.0008, t + dur * .8);
  o.connect(og).connect(master); o.start(t); o.stop(t + dur);
}
function hiss(vol, freq, dur){
  if (!actx) return;
  const t = actx.currentTime;
  const src = actx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
  const bp = actx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = freq; bp.Q.value = .6;
  const g = actx.createGain(); g.gain.setValueAtTime(.0008, t); g.gain.exponentialRampToValueAtTime(vol, t + .06); g.gain.exponentialRampToValueAtTime(.0008, t + dur);
  src.connect(bp).connect(g).connect(master); src.start(t); src.stop(t + dur + .05);
}
function blip(f, dur, delay = 0, type = 'triangle', vol = .06){
  if (!actx) return;
  const t = actx.currentTime + delay, o = actx.createOscillator(), g = actx.createGain();
  o.type = type; o.frequency.value = f; g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0008, t + dur);
  o.connect(g).connect(master); o.start(t); o.stop(t + dur);
}
const sfx = {
  place(){ blip(420, .09); },
  gun(){ boom(.55, 1100, .9); },
  gunFar(){ boom(.16, 300, 1.3); },
  miss(){ hiss(.3, 1000, 1.1); boom(.12, 400, .5); },
  hit(){ boom(.7, 1600, 1.2); },
  sunk(){ boom(.8, 1800, 1.4); boom(.6, 900, 1.5, .45); boom(.5, 600, 1.8, .95); },
  win(){ [392, 523, 659, 784].forEach((f, k) => blip(f, .4, k * .16)); },
  lose(){ [330, 262, 196, 131].forEach((f, k) => blip(f, .5, k * .22, 'sine')); },
};

/* =====================================================================
   3D scene
   ===================================================================== */
const CELL = 10, PZ = 0, EZ = -260;
const gridZ = who => who === 'player' ? PZ : EZ;
function cellPos(who, i, y = 0){ const [r, c] = rc(i); return new THREE.Vector3((c - 4.5) * CELL, y, gridZ(who) + (r - 4.5) * CELL); }

const canvas = $('scene');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
} catch (e) {
  $('loading').innerHTML = '<div style="text-align:center;letter-spacing:0;text-transform:none">This device could not start 3D graphics.<br><a style="color:#38d6c4" href="classic.html">Play the classic 2D version</a></div>';
  throw e;
}
const coarse = matchMedia('(pointer:coarse)').matches;
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, coarse ? 1.5 : 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
const FOG = 0xa9c4dc;
scene.fog = new THREE.FogExp2(FOG, .00135);
const camera = new THREE.PerspectiveCamera(50, 1, 1, 30000);

// sun, sky, sea
const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - 10), THREE.MathUtils.degToRad(236));
const HORIZON = new THREE.Color().setRGB(.40, .36, .47);
scene.fog.color.copy(HORIZON);
const sky = new THREE.Mesh(new THREE.SphereGeometry(15000, 32, 16), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false, uniforms: { sun: { value: sunDir }, hz: { value: HORIZON } },
  vertexShader: 'varying vec3 vD;void main(){vD=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragmentShader: `varying vec3 vD;uniform vec3 sun;uniform vec3 hz;
    void main(){vec3 d=normalize(vD);float h=max(d.y,0.);
      vec3 c=mix(hz,vec3(.035,.075,.24),pow(h,.42));
      float s=max(dot(d,sun),0.);
      float low=pow(1.-h,6.);
      c+=vec3(1.25,.50,.16)*pow(s,3.)*.75*low;
      c+=vec3(1.3,.72,.34)*pow(s,24.)*.8;
      c+=vec3(1.6,1.25,.9)*pow(s,1500.)*10.;
      c=mix(c,hz,smoothstep(.035,0.,d.y)*(1.-pow(s,6.)*.7));
      if(d.y<0.)c=hz;
      gl_FragColor=vec4(c,1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
}));
{
  const pm = new THREE.PMREMGenerator(renderer), s = new THREE.Scene(); s.add(sky);
  scene.environment = pm.fromScene(s).texture; scene.add(sky);
}
const sunLight = new THREE.DirectionalLight(0xffb27a, 4.4); sunLight.position.copy(sunDir).multiplyScalar(500); scene.add(sunLight, sunLight.target);
sunLight.castShadow = true; sunLight.shadow.mapSize.set(coarse ? 1024 : 2048, coarse ? 1024 : 2048);
Object.assign(sunLight.shadow.camera, { left: -95, right: 95, top: 95, bottom: -95, near: 50, far: 900 });
sunLight.shadow.bias = -.0006; sunLight.shadow.normalBias = .25;
scene.add(new THREE.HemisphereLight(0x8ea6e6, 0x1a2c48, 1.0));
{ const fill = new THREE.DirectionalLight(0x7f9cff, .7); fill.position.set(-sunDir.x, .5, -sunDir.z); scene.add(fill); }

function waveNormals(S = 256){
  const h = new Float32Array(S * S), waves = [];
  for (let k = 0; k < 34; k++){
    let kx, ky; do { kx = rand(25) - 12; ky = rand(25) - 12; } while (!kx && !ky);
    const len = Math.hypot(kx, ky);
    waves.push([kx, ky, 1 / Math.pow(len, 1.15), Math.random() * 6.283]);
  }
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++){
    let v = 0;
    for (const w of waves) v += w[2] * Math.sin(6.2832 * (w[0] * x + w[1] * y) / S + w[3]);
    h[y * S + x] = v;
  }
  const data = new Uint8Array(S * S * 4), at = (x, y) => h[((y + S) % S) * S + ((x + S) % S)];
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++){
    const dx = (at(x + 1, y) - at(x - 1, y)) * 2.2, dy = (at(x, y + 1) - at(x, y - 1)) * 2.2;
    const l = Math.hypot(dx, dy, 1), o = (y * S + x) * 4;
    data[o] = (-dx / l * .5 + .5) * 255; data[o + 1] = (-dy / l * .5 + .5) * 255; data[o + 2] = (1 / l * .5 + .5) * 255; data[o + 3] = 255;
  }
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}
const water = new Water(new THREE.PlaneGeometry(30000, 30000), {
  textureWidth: coarse ? 384 : 768, textureHeight: coarse ? 384 : 768, waterNormals: waveNormals(),
  sunDirection: sunDir.clone(), sunColor: 0xffa868, waterColor: 0x0a5a78, distortionScale: 2.6, fog: true,
});
water.rotation.x = -Math.PI / 2; water.receiveShadow = true; water.material.uniforms.size.value = 3.2; scene.add(water);

// clouds: painted once onto canvases, shown as distant billboards
function cloudTexture(dark){
  const c = document.createElement('canvas'); c.width = 512; c.height = 256;
  const g = c.getContext('2d');
  for (let k = 0; k < 34; k++){
    const x = 256 + (Math.random() + Math.random() + Math.random() - 1.5) * 190, y = 168 - Math.abs(Math.random() + Math.random() - 1) * 95, r = rnd(28, 66);
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(255,255,255,.7)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  g.globalCompositeOperation = 'source-atop';
  g.fillStyle = dark ? 'rgba(34,40,66,.86)' : 'rgba(96,98,132,.55)'; g.fillRect(0, 0, 512, 256);
  let sh = g.createLinearGradient(0, 40, 0, 215); sh.addColorStop(0, 'rgba(20,24,44,0)'); sh.addColorStop(1, 'rgba(14,18,36,.7)');
  g.fillStyle = sh; g.fillRect(0, 0, 512, 256);
  sh = g.createLinearGradient(0, 70, 420, 150); sh.addColorStop(0, 'rgba(255,150,86,.95)'); sh.addColorStop(.45, 'rgba(255,128,90,.38)'); sh.addColorStop(1, 'rgba(255,120,90,0)');
  g.fillStyle = sh; g.fillRect(0, 0, 512, 256);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const clouds = [];
{
  // two depth layers: slow far clouds and nearer, lower, faster ones, so they slide against each other as the camera moves
  const tex = [cloudTexture(false), cloudTexture(true), cloudTexture(true), cloudTexture(false)];
  const layer = (count, R, elMin, elMax, wMin, wMax, drift, opacity) => {
    for (let k = 0; k < count; k++){
      const m = new THREE.SpriteMaterial({ map: tex[(k + count) % 4], transparent: true, depthWrite: false, fog: false, toneMapped: false, opacity: opacity * rnd(.8, 1) });
      const s = new THREE.Sprite(m), w = rnd(wMin, wMax);
      s.scale.set(w, w * rnd(.36, .5), 1); scene.add(s);
      clouds.push({ s, R, az: k / count * 6.283 + rnd(-.15, .15), el: rnd(elMin, elMax), drift });
    }
  };
  layer(22, 9000, .05, .55, 3400, 7200, .0012, .95);
  layer(11, 3400, .15, .45, 1700, 3000, .0045, .85);
}
function driftClouds(dt){
  for (const c of clouds){
    c.az += c.drift * dt;
    c.s.position.set(Math.sin(c.az) * Math.cos(c.el) * c.R, Math.sin(c.el) * c.R, Math.cos(c.az) * Math.cos(c.el) * c.R);
  }
}

// hazy islands on the horizon, in two depth layers
{
  const ridge = (w, hgt) => {
    const s = new THREE.Shape(); s.moveTo(-w / 2, -20);
    const n = 26; let y = 0;
    for (let k = 0; k <= n; k++){
      const u = k / n, env = Math.pow(Math.sin(u * Math.PI), .7);
      y = y * .55 + rnd(.35, 1) * .45; s.lineTo(-w / 2 + u * w, env * hgt * (.35 + y * .65));
    }
    s.lineTo(w / 2, -20); return new THREE.ShapeGeometry(s);
  };
  const place = (R, az, w, hgt, color) => {
    const m = new THREE.Mesh(ridge(w, hgt), new THREE.MeshBasicMaterial({ color, fog: false, side: THREE.DoubleSide }));
    m.position.set(Math.sin(az) * R, 0, Math.cos(az) * R); m.lookAt(0, 0, 0); scene.add(m);
  };
  const far = new THREE.Color().setRGB(.34, .31, .43), near = new THREE.Color().setRGB(.20, .21, .33);
  [[2.5, 3600, 300], [3.6, 2600, 210], [4.5, 4200, 340], [5.6, 3000, 240], [.6, 3400, 260], [1.5, 2400, 190]].forEach(a => place(7200, a[0], a[1], a[2], far));
  [[2.95, 1500, 190], [4.05, 1900, 240], [5.2, 1300, 170], [1.05, 1700, 200]].forEach(a => place(3600, a[0], a[1], a[2], near));
}

/* ---------- grids on the water ---------- */
function labelSprite(text){
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'); g.font = '600 40px system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = 'rgba(255,255,255,.92)'; g.fillText(text, 32, 34);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, fog: false, toneMapped: false, opacity: .8 }));
  s.scale.set(5.5, 5.5, 1); return s;
}
function makeGrid(who){
  const g = new THREE.Group(), z0 = gridZ(who), pts = [];
  for (let k = 0; k <= N; k++){
    const a = (k - 5) * CELL;
    pts.push(a, 0, z0 - 50, a, 0, z0 + 50, -50, 0, z0 + a, 50, 0, z0 + a);
  }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const lines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xdff4ff, transparent: true, opacity: .42, depthWrite: false, fog: false }));
  lines.position.y = .3; g.add(lines);
  for (let k = 0; k < N; k++){
    const a = labelSprite(COLS[k]); a.position.set((k - 4.5) * CELL, 1, z0 + 56); g.add(a);
    const b = labelSprite(String(k + 1)); b.position.set(-56, 1, z0 + (k - 4.5) * CELL); g.add(b);
  }
  scene.add(g); return g;
}
const grids = { player: makeGrid('player'), enemy: makeGrid('enemy') };

const quadGeo = new THREE.PlaneGeometry(CELL - .8, CELL - .8).rotateX(-Math.PI / 2);
const ringGeo = new THREE.RingGeometry(1.3, 1.9, 24).rotateX(-Math.PI / 2);
const flat = (color, opacity) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, fog: false, toneMapped: false });
const HL = { ok: flat(0x38d6c4, .5), bad: flat(0xff4d6a, .5), aim: flat(0xffffff, .42) };
const MK = { miss: flat(0xffffff, .5), hit: flat(0xff3355, .36), sunk: flat(0x9a1030, .55) };
const hl = Array.from({ length: 5 }, () => { const m = new THREE.Mesh(quadGeo, HL.aim); m.visible = false; m.renderOrder = 2; scene.add(m); return m; });
function setHighlight(who, cells, kind){
  hl.forEach((m, k) => {
    m.visible = !!cells && k < cells.length;
    if (m.visible){ m.material = HL[kind]; m.position.copy(cellPos(who, cells[k], .36)); }
  });
}
const dyn = new THREE.Group(); scene.add(dyn); // everything that belongs to one round
let markers = { player: {}, enemy: {} };
function setMarker(who, i, kind){
  if (who === 'player' && kind !== 'miss') return; // your own ships show their damage directly
  const old = markers[who][i]; if (old) dyn.remove(old);
  const m = new THREE.Mesh(kind === 'miss' ? ringGeo : quadGeo, MK[kind]);
  m.position.copy(cellPos(who, i, .33)); m.renderOrder = 1; dyn.add(m); markers[who][i] = m;
}

/* ---------- warships, built from primitives and merged per material ---------- */
const std = (color, roughness, metalness) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
const MATS = {
  hull: std(0x7d8891, .62, .35), red: std(0x5a1c1c, .85, .1), deck: std(0x9c8768, .9, 0), steel: std(0x8f9aa3, .55, .4),
  dark: std(0x33393f, .7, .3), sub: std(0x2b3136, .45, .45), flight: std(0x474e55, .88, .1), white: std(0xe6e6de, .8, 0),
};
class Builder {
  constructor(){ this.parts = {}; }
  add(mat, geo, x = 0, y = 0, z = 0, rz = 0){
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, rz)), new THREE.Vector3(1, 1, 1)));
    (this.parts[mat] = this.parts[mat] || []).push(g);
  }
  box(mat, l, h, w, x, y, z = 0){ this.add(mat, new THREE.BoxGeometry(l, h, w), x, y + h / 2, z); }
  cyl(mat, rTop, rBot, h, x, y, z = 0, rz = 0, seg = 12){ this.add(mat, new THREE.CylinderGeometry(rTop, rBot, h, seg), x, y + h / 2, z, rz); }
  build(){
    const grp = new THREE.Group();
    for (const k in this.parts){ const m = new THREE.Mesh(mergeGeometries(this.parts[k]), MATS[k]); m.castShadow = m.receiveShadow = true; grp.add(m); }
    return grp;
  }
}
function hullShape(L, B){
  const pts = [[-.5, .3], [-.47, .42], [-.36, .5], [.08, .5], [.28, .38], [.42, .17], [.5, 0]];
  const s = new THREE.Shape();
  s.moveTo(pts[0][0] * L, pts[0][1] * B);
  s.splineThru(pts.slice(1).map(p => new THREE.Vector2(p[0] * L, p[1] * B)));
  s.splineThru(pts.slice(0, -1).reverse().map(p => new THREE.Vector2(p[0] * L, -p[1] * B)));
  s.closePath(); return s;
}
function hullGeo(L, B, y0, y1, taper){
  const g = new THREE.ExtrudeGeometry(hullShape(L, B), { depth: y1 - y0, bevelEnabled: false, curveSegments: 10 });
  g.rotateX(-Math.PI / 2); g.translate(0, y0, 0);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) if (p.getY(i) < y0 + .01){
    p.setZ(i, p.getZ(i) * taper);
    if (p.getX(i) > 0) p.setX(i, p.getX(i) - (1 - taper) * L * .12);
  }
  g.computeVertexNormals(); return g;
}
function deckGeo(L, B, y){ const g = new THREE.ShapeGeometry(hullShape(L * .975, B * .93), 10); g.rotateX(-Math.PI / 2); g.translate(0, y, 0); return g; }
function turret(b, x, y, size, n, dir){
  b.cyl('steel', size * .5, size * .56, size * .26, x, y);
  b.box('steel', size * 1.15, size * .42, size * .95, x - dir * size * .06, y + size * .24);
  const len = size * 1.55;
  for (let k = 0; k < n; k++){
    const z = (k - (n - 1) / 2) * size * .3;
    b.cyl('dark', size * .065, size * .085, len, x + dir * (size * .5 + len / 2), y + size * .5 - len / 2 + len * .06, z, dir > 0 ? -Math.PI / 2 + .1 : Math.PI / 2 - .1, 8);
  }
}
function gunShip(L, B, o){
  const b = new Builder(), fb = B * .44;
  b.add('red', hullGeo(L * .985, B * .97, -B * .55, .35, .62));
  b.add('hull', hullGeo(L, B, .3, fb, .93));
  b.add(o.deck, deckGeo(L, B, fb + .03));
  const t = B * o.ts;
  for (let k = 0; k < o.fwd; k++){
    const x = L * (.34 - k * o.gap), lift = k * t * .46;
    if (lift) b.cyl('steel', t * .47, t * .5, lift, x, fb);
    turret(b, x, fb + lift, t, o.n, 1);
  }
  for (let k = 0; k < o.aft; k++){
    const x = -L * (.32 - k * o.gap), lift = k * t * .46;
    if (lift) b.cyl('steel', t * .47, t * .5, lift, x, fb);
    turret(b, x, fb + lift, t, o.n, -1);
  }
  b.box('steel', L * .3, B * .2, B * .66, -L * .02, fb);
  b.box('steel', L * .2, B * .18, B * .5, 0, fb + B * .2);
  let y = fb + B * .38;
  for (let j = 0; j < o.tiers; j++){
    const w = B * (.44 - j * .05);
    b.box('steel', w * .95, B * .2, w, L * .07, y); y += B * .2;
    if (j % 2 === 1) b.box('dark', w * 1.25, B * .03, w * 1.3, L * .07, y - B * .03);
  }
  b.box('steel', B * .09, B * .09, B * 1.0, L * .07, y);
  b.box('dark', B * .05, B * .22, B * .5, L * .07, y + B * .1);
  b.cyl('dark', B * .02, B * .03, B * .55, L * .07, y + B * .3, 0, 0, 6);
  for (let f = 0; f < o.funnels; f++){
    const x = -L * (.045 + f * .085), h = B * .72;
    b.cyl('steel', B * .125, B * .165, h, x, fb + B * .34, 0, .13);
    b.cyl('dark', B * .13, B * .13, B * .07, x - h * .065, fb + B * .34 + h * .96, 0, .13);
  }
  b.box('steel', B * .32, B * .46, B * .34, -L * .17, fb + B * .2);
  b.cyl('dark', B * .025, B * .05, B * 1.15, -L * .14, fb + B * .5, 0, 0, 6);
  b.box('dark', B * .03, B * .03, B * .6, -L * .14, fb + B * 1.35);
  if (o.sec) for (const s of [-1, 1]) for (const fx of [.14, -.09, -.22]){
    b.box('steel', B * .3, B * .15, B * .2, L * fx, fb, s * B * .36);
    b.cyl('dark', B * .02, B * .02, B * .34, L * fx + B * .1, fb + B * .08, s * B * .36, -Math.PI / 2, 6);
  }
  for (let k = 0; k < 8; k++) b.box('dark', B * .07, B * .07, B * .07, L * rnd(-.26, .22), fb, (k % 2 ? 1 : -1) * B * rnd(.3, .4));
  return b.build();
}
function carrier(L, B){
  const b = new Builder(), fb = B * .44, top = fb + B * .59;
  b.add('red', hullGeo(L * .985, B * .97, -B * .55, .35, .62));
  b.add('hull', hullGeo(L, B, .3, fb, .93));
  b.box('hull', L * .84, B * .52, B * .9, -L * .02, fb);
  b.box('flight', L * .99, B * .07, B * 1.32, 0, fb + B * .52);
  for (let k = 0; k < 11; k++) b.box('white', L * .045, .04, B * .045, (k - 5) * L * .085, top);
  b.box('white', L * .008, .04, B * 1.1, L * .44, top);
  const z = B * .52;
  b.box('steel', L * .13, B * .32, B * .2, L * .06, top, z);
  b.box('steel', L * .08, B * .22, B * .17, L * .07, top + B * .32, z);
  b.cyl('dark', B * .1, B * .12, B * .4, L * .02, top + B * .3, z, .1);
  b.cyl('dark', B * .02, B * .03, B * .7, L * .08, top + B * .54, z, 0, 6);
  for (let k = 0; k < 6; k++){
    const x = -L * (.16 + .055 * k), zz = (k % 2 ? 1 : -1) * B * .3;
    b.box('steel', B * .5, B * .06, B * .07, x, top + B * .05, zz);
    b.box('steel', B * .11, B * .025, B * .52, x + B * .06, top + B * .08, zz);
    b.box('steel', B * .06, B * .02, B * .2, x - B * .2, top + B * .09, zz);
  }
  return b.build();
}
function submarine(L, B){
  const b = new Builder();
  b.add('sub', new THREE.CapsuleGeometry(B / 2, L - B, 6, 14), 0, -B * .14, 0, Math.PI / 2);
  b.box('sub', L * .78, B * .1, B * .5, 0, B * .3);
  b.box('sub', L * .14, B * .62, B * .28, L * .06, B * .38);
  b.box('sub', L * .05, B * .04, B * .7, L * .06, B * .7);
  b.cyl('dark', B * .02, B * .02, B * .5, L * .07, B, 0, 0, 6);
  b.cyl('dark', B * .02, B * .02, B * .34, L * .04, B, 0, 0, 6);
  b.box('dark', B * .22, B * .12, B * .16, L * .2, B * .4);
  b.cyl('dark', B * .025, B * .025, B * .4, L * .2 + B * .28, B * .42, 0, -Math.PI / 2, 6);
  return b.build();
}
const DIMS = { carrier: [46, 7.6], dreadnought: [37, 6.6], cruiser: [27.5, 4.7], submarine: [26, 3.5], destroyer: [18, 3.2] };
function shipModel(id){
  const [L, B] = DIMS[id];
  if (id === 'carrier') return carrier(L, B);
  if (id === 'submarine') return submarine(L, B);
  if (id === 'dreadnought') return gunShip(L, B, { fwd: 2, aft: 1, n: 3, ts: .6, gap: .11, tiers: 5, funnels: 1, deck: 'deck', sec: true });
  if (id === 'cruiser') return gunShip(L, B, { fwd: 2, aft: 1, n: 2, ts: .55, gap: .12, tiers: 3, funnels: 2, deck: 'deck', sec: false });
  return gunShip(L, B, { fwd: 1, aft: 1, n: 1, ts: .5, gap: .1, tiers: 2, funnels: 2, deck: 'flight', sec: false });
}
let shipObjs = { player: {}, enemy: {} };
function shipObj(who, id){
  let o = shipObjs[who][id];
  if (!o){
    const outer = new THREE.Group(), inner = shipModel(id);
    outer.add(inner); outer.visible = false; dyn.add(outer);
    o = shipObjs[who][id] = { outer, inner, id, B: DIMS[id][1], phase: Math.random() * 6.28, sink: 0, sinking: false, dir: Math.random() < .5 ? -1 : 1 };
  }
  return o;
}
function showShip(who, ship){
  const o = shipObj(who, ship.id), a = cellPos(who, ship.cells[0]), z = cellPos(who, ship.cells[ship.len - 1]);
  o.outer.position.copy(a.add(z).multiplyScalar(.5));
  o.outer.rotation.y = ship.horiz ? 0 : Math.PI / 2; // vertical ships point their bows at the enemy
  o.outer.visible = true; return o;
}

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
      vertexShader: 'attribute vec3 aCol;attribute vec2 aSA;varying vec3 vC;varying float vA;uniform float uScale;void main(){vec4 mv=modelViewMatrix*vec4(position,1.);gl_Position=projectionMatrix*mv;gl_PointSize=aSA.x*uScale/max(1.,-mv.z);vC=aCol;vA=aSA.y;}',
      fragmentShader: 'varying vec3 vC;varying float vA;void main(){float d=length(gl_PointCoord-.5);float a=smoothstep(.5,.1,d)*vA;if(a<.004)discard;gl_FragColor=vec4(vC,a);}',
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
      if (this.p[j + 1] < -1) this.life[i] = 0;
      const u = 1 - Math.max(0, this.life[i]) / this.maxLife[i];
      this.sa[i * 2] = this.s0[i] + (this.s1[i] - this.s0[i]) * u;
      this.sa[i * 2 + 1] = this.a[i] * Math.min(1, u * 9) * (1 - u);
    }
    const at = this.points.geometry.attributes; at.position.needsUpdate = at.aSA.needsUpdate = at.aCol.needsUpdate = true;
  }
}
const smoke = new Particles(5200, false), flame = new Particles(2600, true);
const WIND = [3.2, 0, 1.4];
function splash(p){
  for (let k = 0; k < 90; k++){
    const a = Math.random() * 6.283, r = Math.random() * 1.6;
    smoke.spawn(p.x + Math.cos(a) * r, .4, p.z + Math.sin(a) * r, Math.cos(a) * rnd(0, 4.5), rnd(20, 50), Math.sin(a) * rnd(0, 4.5), rnd(1.3, 2.2), 2, rnd(5, 9), .93, .97, 1, .85, -40, .25);
  }
  for (let k = 0; k < 40; k++){
    const a = Math.random() * 6.283, s = rnd(6, 15);
    smoke.spawn(p.x, .5, p.z, Math.cos(a) * s, rnd(2, 7), Math.sin(a) * s, rnd(1, 1.8), 2.5, 8, .9, .96, 1, .6, -9, 1.4);
  }
}
function explode(p, scale = 1){
  for (let k = 0; k < 46; k++){
    const a = Math.random() * 6.283, e = Math.random() * 1.4, s = rnd(4, 16) * scale;
    flame.spawn(p.x, p.y, p.z, Math.cos(a) * Math.cos(e) * s, Math.sin(e) * s + 6, Math.sin(a) * Math.cos(e) * s, rnd(.5, 1.2), 6 * scale, 15 * scale, 1.6, rnd(.55, .85), .16, 1, 0, 2.2);
  }
  for (let k = 0; k < 36; k++){
    const a = Math.random() * 6.283, e = Math.random() * 1.5, s = rnd(14, 42);
    flame.spawn(p.x, p.y, p.z, Math.cos(a) * Math.cos(e) * s, Math.sin(e) * s, Math.sin(a) * Math.cos(e) * s, rnd(.7, 1.5), 1, .3, 1, .82, .45, 1, -30, .4);
  }
  for (let k = 0; k < 19; k++){
    const c = rnd(.05, .14);
    smoke.spawn(p.x + rnd(-2, 2), p.y + rnd(0, 2), p.z + rnd(-2, 2), rnd(-5, 5) + WIND[0], rnd(7, 18), rnd(-5, 5) + WIND[2], rnd(2.4, 4.4), 5 * scale, 19 * scale, c, c, c, .75, 1.5, .7);
  }
}
function muzzle(p, dir){
  for (let k = 0; k < 22; k++) flame.spawn(p.x, p.y, p.z, dir.x * rnd(10, 40) + rnd(-5, 5), rnd(0, 9), dir.z * rnd(10, 40) + rnd(-5, 5), rnd(.15, .4), 4, 9, 1, .75, .35, .95, 0, 3);
  for (let k = 0; k < 18; k++){ const c = rnd(.35, .6); smoke.spawn(p.x, p.y, p.z, dir.x * rnd(4, 16) + rnd(-3, 3), rnd(1, 6), dir.z * rnd(4, 16) + rnd(-3, 3), rnd(1.2, 2.4), 3, 12, c, c, c, .5, .5, 1.2); }
}
let emitters = [];
function addEmitter(pos, scale = 1, fire = true, ttl = Infinity){ const e = { pos, scale, fire, ttl, af: 0, as: 0 }; emitters.push(e); return e; }
function runEmitters(dt){
  for (const e of emitters){
    e.ttl -= dt; if (e.ttl <= 0) continue;
    const p = e.pos, s = e.scale;
    if (e.fire){
      e.af += dt * 26;
      while (e.af > 1){ e.af--; flame.spawn(p.x + rnd(-1.6, 1.6) * s, p.y + rnd(0, 1), p.z + rnd(-1.6, 1.6) * s, rnd(-1, 1), rnd(5, 11) * s, rnd(-1, 1), rnd(.5, 1.1), 4.6 * s, 1.2 * s, 1.5, rnd(.5, .75), .12, .9, 0, .4); }
    }
    e.as += dt * 8;
    while (e.as > 1){ e.as--; const c = rnd(.07, .2); smoke.spawn(p.x + rnd(-1.5, 1.5), p.y + 2, p.z + rnd(-1.5, 1.5), WIND[0] + rnd(-1, 1), rnd(7, 12), WIND[2] + rnd(-1, 1), rnd(3.6, 6.4), 3.4 * s, 16 * s, c, c, c * 1.05, .55, .2, .16); }
  }
  emitters = emitters.filter(e => e.ttl > 0);
}

/* ---------- shells, timers, camera ---------- */
const shellGeo = new THREE.SphereGeometry(.75, 8, 6), shellMat = new THREE.MeshBasicMaterial({ color: 0xffe6b0, toneMapped: false, fog: false });
let shells = [], tasks = [];
const after = (sec, fn) => tasks.push({ t: sec, fn });
function launch(a, b, dur, cb){
  const mesh = new THREE.Mesh(shellGeo, shellMat); mesh.position.copy(a); dyn.add(mesh);
  shells.push({ mesh, a: a.clone(), b: b.clone(), u: 0, dur, H: a.distanceTo(b) * .2, cb });
}
const VIEWS = {
  intro:  { p: [150, 9, 120], t: [0, 7, -10], fit: 1 },
  fleet:  { p: [0, 104, 150], t: [0, 0, 24], fit: .9 },
  watch:  { p: [84, 24, 98], t: [-8, 3, -24], fit: .9 },
  target: { p: [0, 98, EZ + 146], t: [0, 0, EZ + 8], fit: .9 },
};
const cam = { p: new THREE.Vector3(), t: new THREE.Vector3(), p0: new THREE.Vector3(), t0: new THREE.Vector3(), p1: new THREE.Vector3(), t1: new THREE.Vector3(), u: 1, dur: 1, view: 'intro', shake: 0 };
function viewPose(name){
  const v = VIEWS[name], k = Math.max(1, v.fit / camera.aspect), t = new THREE.Vector3(...v.t);
  return [new THREE.Vector3(...v.p).sub(t).multiplyScalar(k).add(t), t];
}
function setView(name, dur = 1.5, snap = false){
  cam.view = name; const [p, t] = viewPose(name);
  if (snap){ cam.p.copy(p); cam.t.copy(t); cam.u = 1; return; }
  cam.p0.copy(cam.p); cam.t0.copy(cam.t); cam.p1.copy(p); cam.t1.copy(t); cam.u = 0; cam.dur = dur;
}
function resize(){
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  if (composer){ composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); }
  const s = renderer.getDrawingBufferSize(new THREE.Vector2()).y / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  smoke.mat.uniforms.uScale.value = flame.mat.uniforms.uScale.value = s;
  if (cam.u >= 1){ const [p, t] = viewPose(cam.view); cam.p.copy(p); cam.t.copy(t); } else { const [p, t] = viewPose(cam.view); cam.p1.copy(p); cam.t1.copy(t); }
}
addEventListener('resize', resize);
let composer = null, bloom = null;
if (!coarse && !new URLSearchParams(location.search).has('nofx')){
  try {
    const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 });
    composer = new EffectComposer(renderer, rt);
    composer.addPass(new RenderPass(scene, camera));
    bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), .3, .6, 1.0); composer.addPass(bloom);
    composer.addPass(new OutputPass());
  } catch (e) { composer = null; }
}
// pointer parallax: the camera leans a little with the pointer, so near and far layers shift against each other
const par = { x: 0, y: 0, tx: 0, ty: 0 };
addEventListener('pointermove', e => { if (e.pointerType === 'touch') return; par.tx = e.clientX / innerWidth * 2 - 1; par.ty = e.clientY / innerHeight * 2 - 1; });
addEventListener('deviceorientation', e => { if (e.gamma == null) return; par.tx = THREE.MathUtils.clamp(e.gamma / 30, -1, 1); par.ty = THREE.MathUtils.clamp((e.beta - 45) / 30, -1, 1); });

const _f = new THREE.Vector3(), _r = new THREE.Vector3(), _u = new THREE.Vector3();
const clock = new THREE.Clock();
let time = 0;
function frame(){
  const raw = Math.min(clock.getDelta(), .1), dt = raw * (window.__bsRate || 1), gdt = dt * speed;
  time += dt;
  for (const t of tasks) t.t -= gdt;
  const due = tasks.filter(t => t.t <= 0); tasks = tasks.filter(t => t.t > 0);
  due.forEach(t => t.fn());
  for (const s of shells){
    s.u = Math.min(1, s.u + gdt / s.dur);
    s.mesh.position.lerpVectors(s.a, s.b, s.u); s.mesh.position.y += s.H * 4 * s.u * (1 - s.u);
    const p = s.mesh.position;
    flame.spawn(p.x, p.y, p.z, 0, 0, 0, .25, 3.2, .5, 1, .8, .45, .8);
    if (Math.random() < .6) smoke.spawn(p.x, p.y, p.z, 0, 0, 0, .9, 1, 3, .8, .8, .8, .25);
  }
  const landed = shells.filter(s => s.u >= 1); shells = shells.filter(s => s.u < 1);
  landed.forEach(s => { dyn.remove(s.mesh); s.cb(); });
  // ships ride the swell; sunk ships settle and list
  for (const who of ['player', 'enemy']) for (const id in shipObjs[who]){
    const o = shipObjs[who][id];
    if (o.sinking) o.sink = Math.min(1, o.sink + dt / 9);
    const e = o.sink * o.sink * (3 - 2 * o.sink), live = 1 - e * .7;
    o.inner.position.y = Math.sin(time * .8 + o.phase) * .22 * live - e * (o.B * .95);
    o.inner.rotation.x = Math.sin(time * .6 + o.phase * 2) * .022 * live + e * .5 * o.dir;
    o.inner.rotation.z = Math.sin(time * .5 + o.phase) * .008 * live + e * .13;
    if (o.outer.visible && o.sink < .6 && Math.random() < .8){
      // white water working along the hull
      const L = DIMS[id][0], u = rnd(-.5, .5), side = Math.random() < .5 ? -1 : 1, hw = o.B * .5 * (u > .1 ? Math.max(.1, 1 - (u - .1) / .4) : 1);
      const cy = Math.cos(o.outer.rotation.y), sy = Math.sin(o.outer.rotation.y), lx = u * L, lz = side * hw;
      smoke.spawn(o.outer.position.x + lx * cy + lz * sy, .35, o.outer.position.z - lx * sy + lz * cy, rnd(-1, 1), rnd(.2, 1.2), rnd(-1, 1), rnd(.9, 1.7), 1.2, rnd(3, 4.6), .92, .97, 1, .4, -.6, .5);
    }
  }
  runEmitters(dt); smoke.update(dt); flame.update(dt);
  water.material.uniforms.time.value += dt * .55;
  if (cam.u < 1){
    cam.u = Math.min(1, cam.u + gdt / cam.dur);
    const e = cam.u * cam.u * (3 - 2 * cam.u);
    cam.p.lerpVectors(cam.p0, cam.p1, e); cam.t.lerpVectors(cam.t0, cam.t1, e);
  }
  cam.shake = Math.max(0, cam.shake - dt * 1.8);
  const sh = cam.shake * cam.shake * 2.4;
  // camera: gentle swell, impact shake, and pointer parallax along the camera's own right and up axes
  par.x += (par.tx - par.x) * Math.min(1, dt * 3); par.y += (par.ty - par.y) * Math.min(1, dt * 3);
  const dist = cam.p.distanceTo(cam.t), fwd = _f.subVectors(cam.t, cam.p).normalize();
  const right = _r.crossVectors(fwd, _u.set(0, 1, 0)).normalize(), up = _u.crossVectors(right, fwd);
  const px = par.x * dist * .075, py = -par.y * dist * .04;
  camera.position.copy(cam.p).addScaledVector(right, px + Math.sin(time * .31) * 1.1 + rnd(-sh, sh)).addScaledVector(up, py + Math.sin(time * .47) * .7 + rnd(-sh, sh));
  if (camera.position.y < 4) camera.position.y = 4;
  camera.lookAt(cam.t.x, cam.t.y + Math.sin(time * .4) * .35, cam.t.z);
  driftClouds(dt);
  sunLight.target.position.set(cam.t.x, 0, cam.t.z); sunLight.position.copy(sunLight.target.position).addScaledVector(sunDir, 420);
  if (composer) composer.render(); else renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

/* =====================================================================
   HUD
   ===================================================================== */
const miniEls = { player: [], enemy: [] };
function buildMini(who){
  const el = $(who + 'Mini');
  for (let i = 0; i < N * N; i++){
    const b = document.createElement('button'); b.type = 'button'; b.dataset.i = i; b.tabIndex = i ? -1 : 0;
    el.appendChild(b); miniEls[who][i] = b;
  }
  el.addEventListener('click', e => { const t = e.target.closest('button'); if (t) (who === 'player' ? placeAt : playerFire)(+t.dataset.i); });
  el.addEventListener('mouseover', e => { const t = e.target.closest('button'); if (t && activeGrid() === who) setHover(+t.dataset.i); });
  el.addEventListener('focusin', e => { const t = e.target.closest('button'); if (t && activeGrid() === who) setHover(+t.dataset.i); });
  el.addEventListener('mouseleave', () => setHover(-1));
  el.addEventListener('keydown', e => {
    const t = e.target.closest('button'), d = { ArrowUp: -N, ArrowDown: N, ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!t || !d) return;
    e.preventDefault();
    const i = +t.dataset.i, [r, c] = rc(i);
    if ((d === -1 && c === 0) || (d === 1 && c === N - 1) || (d === -N && r === 0) || (d === N && r === N - 1)) return;
    t.tabIndex = -1; miniEls[who][i + d].tabIndex = 0; miniEls[who][i + d].focus();
  });
}
function chips(who){
  const el = $(who + 'Chips'), b = who === 'player' ? player : enemy; el.innerHTML = '';
  for (const def of FLEET){
    const ship = b.ships.find(s => s.id === def.id), d = document.createElement('div');
    d.className = 'chip' + (ship && ship.sunk ? ' sunk' : '');
    d.innerHTML = '<span></span><span class="pips">' + '<i></i>'.repeat(def.len) + '</span>'; d.firstChild.textContent = def.name;
    el.appendChild(d);
  }
}
function dock(){
  const el = $('dock'); el.innerHTML = '';
  for (const def of FLEET){
    const placed = player.ships.some(s => s.id === def.id), b = document.createElement('button');
    b.type = 'button'; b.className = 'btn' + (placed ? ' placed' : '') + (selected === def.id ? ' selected' : '');
    b.setAttribute('aria-pressed', selected === def.id);
    b.innerHTML = '<span></span><span class="pips">' + '<i></i>'.repeat(def.len) + '</span>'; b.firstChild.textContent = def.name;
    b.disabled = net.meReady;
    b.addEventListener('click', () => { if (placed) removeShip(player, def.id); selected = def.id; refresh(); });
    el.appendChild(b);
  }
}
const activeGrid = () => phase === 'place' && !net.meReady ? 'player' : (phase === 'battle' && turn === 'player' && !locked ? 'enemy' : null);
function refresh(){
  for (const who of ['player', 'enemy']){
    const b = who === 'player' ? player : enemy, mine = who === 'player';
    for (let i = 0; i < N * N; i++){
      const s = b.grid[i], shot = b.shots[i];
      let cls = shot === 1 ? 'miss' : shot === 2 ? 'hit' : shot === 3 ? 'sunk' : 'open';
      if (s !== -1 && !shot) cls += mine ? ' ship' : (phase === 'over' ? ' reveal' : '');
      const el = miniEls[who][i]; el.className = cls;
      el.setAttribute('aria-label', coord(i) + ', ' + (shot === 1 ? 'miss' : shot === 2 ? 'hit' : shot === 3 ? 'sunk ship' : mine && s !== -1 ? b.ships[s].name : 'open water'));
    }
    $(who + 'Mini').classList.toggle('live', activeGrid() === who);
    $(who + 'Count').textContent = phase === 'battle' || phase === 'over' ? afloat(b) + ' afloat' : '';
    chips(who);
  }
  for (const def of FLEET){
    const ship = player.ships.find(s => s.id === def.id);
    if (ship) showShip('player', ship); else if (shipObjs.player[def.id]) shipObjs.player[def.id].outer.visible = false;
  }
  $('place').style.display = phase === 'place' ? '' : 'none';
  dock();
  $('startBtn').disabled = player.ships.length !== FLEET.length || net.meReady;
  $('startBtn').textContent = net.on ? (net.meReady ? 'Ready' : 'Ready for battle') : 'Start battle';
  ['rotateBtn', 'randomBtn', 'clearBtn'].forEach(id => $(id).disabled = net.meReady);
  $('difficulty').style.display = net.on ? 'none' : '';
  $('mode').disabled = net.on && (net.role !== 'host' || phase !== 'place');
  $('roomChip').style.display = net.on ? 'flex' : 'none';
  $('roomCode').textContent = net.code;
  $('copyBtn').style.display = net.on && !net.peerId ? '' : 'none';
  $('againBtn').textContent = net.on ? 'Rematch' : 'Play again';
  grids.enemy.visible = phase !== 'menu';
  status(); drawHover();
}
function status(){
  let text = '';
  const foe = net.on ? 'Opponent' : 'Enemy';
  if (phase === 'menu') text = 'Welcome aboard.';
  else if (phase === 'place'){
    const def = FLEET.find(d => d.id === selected);
    if (net.on && !net.relay.connected()) text = 'Connecting to the relay…';
    else if (net.on && !net.peerId) text = `Room ${net.code}: waiting for a friend to join. You can place your fleet meanwhile.`;
    else if (net.meReady) text = net.peerReady ? 'Starting…' : 'Fleet ready. Waiting for your opponent to finish placing.';
    else if (def) text = `Place your ${def.name} (${def.len} cells, ${horiz ? 'horizontal' : 'vertical'})`;
    else text = net.on ? 'Fleet placed. Press Ready for battle.' : 'Fleet placed. Start the battle when you are ready.';
    if (net.on && net.peerId && net.peerReady && !net.meReady) text += ' Your opponent is ready.';
  } else if (phase === 'battle'){
    const extra = $('mode').value === 'salvo' ? ` (${shotsLeft} shot${shotsLeft === 1 ? '' : 's'} left)` : '';
    if (turn === 'player') text = locked ? 'Shell away…' : (hover >= 0 && !enemy.shots[hover] ? `Target ${coord(hover)}` + (touchArmed === hover ? ': tap again to fire' : '') + extra : 'Your turn: choose a target' + extra);
    else text = `${foe} is firing…`;
  } else if (phase === 'over') text = $('endTitle').textContent === 'Victory' ? 'Victory. The enemy fleet is on the seabed.' : 'Defeat. Your fleet has been sunk.';
  if (net.on && net.peerLost && phase !== 'menu') text = 'Opponent disconnected. Waiting for them to return…';
  $('statusText').textContent = text;
  $('logText').textContent = lastLog;
  $('status').classList.toggle('enemy', phase === 'battle' && turn === 'enemy');
}
function log(t){ lastLog = t; }

/* ---------- hover and pointer input ---------- */
function anchorCells(i){
  const def = FLEET.find(d => d.id === selected); if (!def) return null;
  let [r, c] = rc(i);
  if (horiz) c = Math.min(c, N - def.len); else r = Math.min(r, N - def.len);
  return { def, cells: cellsFor(def.len, r, c, horiz) };
}
function drawHover(){
  const g = activeGrid();
  if (hover < 0 || !g) return setHighlight(null);
  if (g === 'player'){
    const a = anchorCells(hover);
    if (a) setHighlight('player', a.cells, canPlace(player, a.cells) ? 'ok' : 'bad'); else setHighlight(null);
  } else if (!enemy.shots[hover]) setHighlight('enemy', [hover], 'aim'); else setHighlight(null);
}
function setHover(i){ if (i === hover) return; hover = i; if (i !== touchArmed) touchArmed = -1; drawHover(); status(); }
const ray = new THREE.Raycaster(), sea = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hitPt = new THREE.Vector3();
function pick(ev){
  const who = activeGrid(); if (!who) return -1;
  const r = canvas.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2((ev.clientX - r.left) / r.width * 2 - 1, -(ev.clientY - r.top) / r.height * 2 + 1), camera);
  if (!ray.ray.intersectPlane(sea, hitPt)) return -1;
  const c = Math.floor(hitPt.x / CELL + 5), row = Math.floor((hitPt.z - gridZ(who)) / CELL + 5);
  return c < 0 || c >= N || row < 0 || row >= N ? -1 : row * N + c;
}
let downAt = null;
canvas.addEventListener('pointermove', e => { if (e.pointerType !== 'touch') setHover(pick(e)); });
canvas.addEventListener('pointerleave', () => { if (!coarse) setHover(-1); });
canvas.addEventListener('pointerdown', e => { audio(); downAt = [e.clientX, e.clientY]; });
canvas.addEventListener('pointerup', e => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 10) return;
  const i = pick(e); if (i < 0) return;
  if (e.pointerType === 'touch' && activeGrid() === 'enemy'){
    if (enemy.shots[i]) return;
    if (touchArmed !== i){ hover = i; touchArmed = i; drawHover(); status(); return; } // first tap aims, second fires
  } else hover = i;
  activeGrid() === 'player' ? placeAt(i) : playerFire(i);
});

/* =====================================================================
   Game flow
   ===================================================================== */
function resetRound(){
  tasks = []; shells = []; emitters = []; smoke.clear(); flame.clear();
  dyn.clear(); shipObjs = { player: {}, enemy: {} }; markers = { player: {}, enemy: {} };
  player = newBoard(); enemy = newBoard(); if (!net.on) randomFleet(enemy);
  phase = 'place'; turn = null; locked = true; selected = FLEET[0].id; horiz = true; aiQueue = [];
  shotsFired = 0; shotsHit = 0; shotsLeft = 1; hover = -1; touchArmed = -1; lastLog = '';
  Object.assign(net, { meReady: false, peerReady: false, myN: 0, peerN: 0, pending: null, results: new Map() });
  $('overlay').classList.remove('show'); $('endTitle').textContent = '';
  setView('fleet', 2.2); refresh();
}
function placeAt(i){
  if (phase !== 'place' || net.meReady) return;
  const occupied = player.grid[i], a = anchorCells(i);
  if (a && canPlace(player, a.cells)){
    placeShip(player, a.def, a.cells, horiz); sfx.place();
    const next = FLEET.find(d => !player.ships.some(s => s.id === d.id)); selected = next ? next.id : null;
  } else if (occupied !== -1){
    const ship = player.ships[occupied]; selected = ship.id; horiz = ship.horiz; removeShip(player, ship.id);
  }
  refresh();
}
function rotate(){ if (phase !== 'place' || net.meReady) return; horiz = !horiz; refresh(); }
const shotsFor = who => $('mode').value === 'salvo' ? afloat(who === 'player' ? player : enemy) : 1;
function beginBattle(first){
  phase = 'battle'; turn = first; shotsLeft = shotsFor(first); selected = null; hover = -1;
  log('Battle stations.');
  if (first === 'player'){ locked = false; setView('target', 2); }
  else { locked = true; setView('watch', 2); if (!net.on) after(2, enemyShot); }
  refresh();
}
function onStart(){
  if (phase !== 'place' || player.ships.length !== FLEET.length) return;
  audio();
  if (!net.on) return beginBattle('player');
  net.meReady = true; selected = null; ping(); refresh(); maybeStart();
}
function describe(who, i, res){
  const subj = who === 'player' ? 'You' : (net.on ? 'Opponent' : 'Enemy');
  if (res.result === 'miss') return `${subj} fired at ${coord(i)}: miss.`;
  if (res.result === 'hit') return `${subj} fired at ${coord(i)}: hit!`;
  return who === 'player' ? `You sank the enemy ${res.ship.name}!` : `Your ${res.ship.name} has been sunk.`;
}
function impact(who, i, res){
  const p = cellPos(who, i, who === 'player' ? 2.6 : 1.2);
  if (res.result === 'miss'){ splash(p); sfx.miss(); setMarker(who, i, 'miss'); return; }
  explode(p, 1); setMarker(who, i, 'hit'); addEmitter(p, .8).cell = who + i;
  if (who === 'player'){ cam.shake = Math.max(cam.shake, .8); const v = $('vignette'); v.classList.add('on'); setTimeout(() => v.classList.remove('on'), 140); }
  if (res.result !== 'sunk') return sfx.hit();
  sfx.sunk(); cam.shake = Math.max(cam.shake, who === 'player' ? 1.2 : .5);
  const ship = res.ship, o = showShip(who, ship); o.sinking = true;
  ship.cells.forEach((k, n) => {
    setMarker(who, k, 'sunk');
    after(.25 + n * .28, () => explode(cellPos(who, k, 3), 1.5));
  });
  for (const e of emitters) if (ship.cells.some(k => e.cell === who + k)) e.ttl = Math.min(e.ttl, 7);
  addEmitter(o.outer.position.clone().setY(1.5), 1.5, false, 45);
}
function playerFire(i){
  if (phase !== 'battle' || turn !== 'player' || locked || enemy.shots[i]) return;
  audio(); locked = true; touchArmed = -1; hover = -1; setHighlight(null);
  const mine = player.ships.filter(s => !s.sunk), from = mine.length ? shipObj('player', mine[rand(mine.length)].id).outer.position.clone().setY(6) : new THREE.Vector3(0, 6, PZ);
  const to = cellPos('enemy', i, 1);
  muzzle(from, to.clone().sub(from).normalize()); sfx.gun();
  if (net.on){
    net.pending = { i, n: ++net.myN, arrived: false, res: null, sentAt: Date.now() };
    send({ t: 'shot', n: net.pending.n, i });
  }
  launch(from, to, 1.15, () => {
    if (net.on){ net.pending.arrived = true; tryResolve(); }
    else resolvePlayerShot(i, fire(enemy, i));
  });
  refresh();
}
function tryResolve(){
  const p = net.pending; if (!p || !p.arrived || !p.res) return;
  net.pending = null; resolvePlayerShot(p.i, applyRemote(enemy, p.i, p.res));
}
function resolvePlayerShot(i, res){
  shotsFired++; if (res.result !== 'miss') shotsHit++;
  impact('enemy', i, res); log(describe('player', i, res));
  if (res.win) return endGame(true);
  if (--shotsLeft <= 0){
    turn = 'enemy'; shotsLeft = shotsFor('enemy');
    after(.9, () => { setView('watch', 1.3); if (!net.on) after(.9, enemyShot); });
  } else locked = false;
  refresh();
}
function incoming(i, cb){
  const from = new THREE.Vector3(rnd(-70, 70), 10, EZ + rnd(-40, 30)), to = cellPos('player', i, 2);
  muzzle(from, to.clone().sub(from).normalize()); sfx.gunFar();
  launch(from, to, 1.7, cb);
}
function enemyShot(){
  if (phase !== 'battle' || turn !== 'enemy') return;
  const i = aiPick();
  incoming(i, () => { const res = fire(player, i); aiLearn(i, res); resolveEnemyShot(i, res); });
}
function resolveEnemyShot(i, res){
  if (phase !== 'battle') return;
  impact('player', i, res); log(describe('enemy', i, res));
  if (res.win) return endGame(false);
  if (--shotsLeft <= 0){
    turn = 'player'; shotsLeft = shotsFor('player');
    after(1.2, () => { setView('target', 1.3); locked = false; refresh(); });
  } else if (!net.on) after(.5, enemyShot);
  refresh();
}
function revealEnemy(){ for (const s of enemy.ships) if (!s.sunk) showShip('enemy', s); }
function endGame(won){
  phase = 'over'; turn = null; locked = true;
  if (won) stats.w++; else stats.l++;
  try { localStorage.setItem('broadside-stats', JSON.stringify(stats)); } catch (e) {}
  $('endTitle').textContent = won ? 'Victory' : 'Defeat';
  $('endText').textContent = won ? 'You sank the entire enemy fleet.' : 'Your last ship has gone down. The surviving enemy ships are now in view.';
  $('stAcc').textContent = (shotsFired ? Math.round(100 * shotsHit / shotsFired) : 0) + '%';
  $('stShots').textContent = shotsFired; $('stRecord').textContent = stats.w + '–' + stats.l;
  if (net.on) send({ t: 'reveal', ships: player.ships.map(s => ({ id: s.id, cells: s.cells, horiz: s.horiz })) }); else revealEnemy();
  after(1.2, () => (won ? sfx.win : sfx.lose)());
  after(2.2, () => setView(won ? 'target' : 'watch', 2.5));
  after(4.2, () => { $('overlay').classList.add('show'); $('againBtn').focus(); });
  refresh();
}

/* ---------- computer opponent ---------- */
function neighbors(i){
  const [r, c] = rc(i), out = [];
  if (r > 0) out.push(i - N); if (r < N - 1) out.push(i + N);
  if (c > 0) out.push(i - 1); if (c < N - 1) out.push(i + 1);
  return out;
}
function aiPick(){
  const diff = $('difficulty').value;
  if (diff === 'hard') return aiDensity();
  const open = player.shots.map((v, i) => v ? -1 : i).filter(i => i >= 0);
  if (diff === 'easy'){
    const near = open.filter(i => neighbors(i).some(k => player.shots[k] === 2));
    return near.length && Math.random() < .5 ? near[rand(near.length)] : open[rand(open.length)];
  }
  aiQueue = aiQueue.filter(i => !player.shots[i]);
  if (aiQueue.length){
    const h = k => k >= 0 && k < N * N && player.shots[k] === 2;
    const inLine = aiQueue.filter(i => {
      const [r, c] = rc(i);
      return (c > 1 && h(i - 1) && h(i - 2)) || (c < N - 2 && h(i + 1) && h(i + 2)) || (r > 1 && h(i - N) && h(i - 2 * N)) || (r < N - 2 && h(i + N) && h(i + 2 * N));
    });
    const pool = inLine.length ? inLine : aiQueue; return pool[rand(pool.length)];
  }
  const parity = open.filter(i => { const [r, c] = rc(i); return (r + c) % 2 === 0; }), pool = parity.length ? parity : open;
  return pool[rand(pool.length)];
}
function aiLearn(i, res){
  const push = k => neighbors(k).forEach(n => { if (!player.shots[n] && !aiQueue.includes(n)) aiQueue.push(n); });
  if (res.result === 'hit') push(i);
  if (res.result === 'sunk'){ aiQueue = []; player.shots.forEach((v, k) => { if (v === 2) push(k); }); }
}
function aiDensity(){
  const w = new Float64Array(N * N), anyHit = player.shots.includes(2);
  for (const ship of player.ships){
    if (ship.sunk) continue;
    for (let h = 0; h < 2; h++) for (let r = 0; r < N; r++) for (let c = 0; c < N; c++){
      const cells = cellsFor(ship.len, r, c, !!h);
      if (!cells || cells.some(k => player.shots[k] === 1 || player.shots[k] === 3)) continue;
      const hits = cells.filter(k => player.shots[k] === 2).length;
      if (anyHit && !hits) continue;
      const weight = hits ? Math.pow(40, hits) : 1;
      cells.forEach(k => { if (!player.shots[k]) w[k] += weight; });
    }
  }
  let best = -1, pool = [];
  for (let i = 0; i < N * N; i++){
    if (player.shots[i]) continue;
    if (w[i] > best){ best = w[i]; pool = [i]; } else if (w[i] === best) pool.push(i);
  }
  return pool[rand(pool.length)];
}

/* =====================================================================
   Online play: two players, one room code
   Each side keeps its own fleet private and reports the result of every shot.
   ===================================================================== */
const send = obj => net.relay && net.relay.send({ ...obj, g: net.gen, first: net.first, mode: $('mode').value });
const ping = () => send({ t: 'ping', ready: net.meReady });
function leaveRoom(){
  if (net.relay){ send({ t: 'bye' }); const r = net.relay; setTimeout(() => r.close(), 150); }
  Object.assign(net, { on: false, role: null, code: '', relay: null, peerId: null, peerLost: false, gen: 0 });
  try { const u = new URL(location.href); u.searchParams.delete('room'); history.replaceState(null, '', u); } catch (e) {}
}
function openRoom(role, code){
  leaveRoom();
  Object.assign(net, { on: true, role, code, peerId: null, gen: 0, first: Math.random() < .5 ? 'host' : 'guest', lastSeen: 0, peerLost: false, joinT0: Date.now() });
  net.relay = createRelay(code, onNet, () => { if (net.role === 'guest' && !net.peerId) send({ t: 'hello' }); status(); });
  net.id = net.relay.id;
}
function maybeStart(){
  if (net.on && phase === 'place' && net.meReady && net.peerReady && net.peerId) beginBattle(net.first === net.role ? 'player' : 'enemy');
}
function onNet(m){
  const now = Date.now();
  if (m.t === 'hello'){
    if (net.role !== 'host') return;
    if (net.peerId && net.peerId !== m._s && now - net.lastSeen < 12000) return; // room is full
    if (net.peerId !== m._s){
      if (net.peerId && phase !== 'place'){ net.gen++; resetRound(); }
      net.peerId = m._s; net.peerReady = false;
    }
    net.lastSeen = now; net.peerLost = false;
    send({ t: 'welcome', to: m._s }); refresh(); return;
  }
  if (m.t === 'welcome'){
    if (net.role !== 'guest' || m.to !== net.id || net.peerId) return;
    net.peerId = m._s; net.gen = m.g | 0; net.first = m.first === 'guest' ? 'guest' : 'host'; net.lastSeen = now;
    if (m.mode === 'salvo' || m.mode === 'classic') $('mode').value = m.mode;
    $('menu').classList.remove('show'); resetRound(); return;
  }
  if (!net.peerId || m._s !== net.peerId) return;
  net.lastSeen = now; if (net.peerLost){ net.peerLost = false; status(); }
  if (m.t === 'bye'){ net.peerLost = true; status(); return; }
  const g = m.g | 0;
  if (g < net.gen) return;
  if (g > net.gen){ net.gen = g; net.first = m.first === 'guest' ? 'guest' : 'host'; resetRound(); log('Rematch: new battle.'); }
  if (net.role === 'guest' && phase === 'place' && (m.mode === 'salvo' || m.mode === 'classic')) $('mode').value = m.mode;
  if (m.t === 'ping'){ const was = net.peerReady; net.peerReady = !!m.ready; if (was !== net.peerReady) status(); maybeStart(); }
  else if (m.t === 'shot'){
    const n = m.n | 0, i = m.i | 0;
    if (net.results.has(n)) return send(net.results.get(n));
    if (phase !== 'battle' || turn !== 'enemy' || n !== net.peerN + 1 || i < 0 || i >= N * N || player.shots[i]) return;
    net.peerN = n;
    const res = fire(player, i);
    const out = { t: 'result', n, i, r: res.result, win: !!res.win };
    if (res.result === 'sunk') out.ship = { id: res.ship.id, cells: res.ship.cells, horiz: res.ship.horiz };
    net.results.set(n, out); send(out);
    incoming(i, () => resolveEnemyShot(i, res));
  }
  else if (m.t === 'result'){
    const p = net.pending;
    if (p && !p.res && (m.n | 0) === p.n && ['miss', 'hit', 'sunk'].includes(m.r)){ p.res = m; tryResolve(); }
  }
  else if (m.t === 'reveal' && phase === 'over' && Array.isArray(m.ships)){
    for (const s of m.ships){
      const def = FLEET.find(d => d.id === (s && s.id));
      if (!def || enemy.ships.some(x => x.id === def.id) || !Array.isArray(s.cells) || s.cells.length !== def.len) continue;
      if (!s.cells.every(k => Number.isInteger(k) && k >= 0 && k < N * N && enemy.grid[k] === -1)) continue;
      placeShip(enemy, def, s.cells, !!s.horiz);
    }
    revealEnemy(); refresh();
  }
}
setInterval(() => {
  if (!net.on) return;
  const now = Date.now();
  if (!net.peerId){
    if (net.role === 'guest'){
      if (now - net.joinT0 > 14000){ const code = net.code; leaveRoom(); showMenu(`No game found for room ${code}. Check the code and that the host is still waiting.`); return; }
      send({ t: 'hello' });
    }
    status(); return;
  }
  ping();
  const p = net.pending; if (p && !p.res && now - p.sentAt > 2000){ p.sentAt = now; send({ t: 'shot', n: p.n, i: p.i }); }
  if (!net.peerLost && now - net.lastSeen > 13000){ net.peerLost = true; status(); }
}, 1500);
addEventListener('pagehide', () => { if (net.relay) send({ t: 'bye' }); });

/* =====================================================================
   Menu and controls
   ===================================================================== */
function showMenu(err = ''){
  phase = 'menu'; $('menuErr').textContent = err; $('overlay').classList.remove('show'); $('menu').classList.add('show');
  tasks = []; refresh();
}
function inviteLink(){ const u = new URL(location.href); u.searchParams.set('room', net.code); return u.toString(); }
function host(){
  audio(); openRoom('host', makeCode()); $('menu').classList.remove('show'); resetRound();
}
function join(raw){
  const code = cleanCode(raw);
  if (code.length !== 4){ $('menuErr').textContent = 'Enter the 4-letter room code.'; return; }
  audio(); openRoom('guest', code); $('menuErr').textContent = `Joining room ${code}…`;
}
$('soloBtn').addEventListener('click', () => { audio(); leaveRoom(); $('menu').classList.remove('show'); resetRound(); });
$('hostBtn').addEventListener('click', host);
$('joinBtn').addEventListener('click', () => join($('joinCode').value));
$('joinCode').addEventListener('keydown', e => { if (e.key === 'Enter') join($('joinCode').value); });
$('menuBtn').addEventListener('click', () => { leaveRoom(); showMenu(); });
$('copyBtn').addEventListener('click', async () => {
  const link = inviteLink();
  try { await navigator.clipboard.writeText(link); $('copyBtn').textContent = 'Link copied'; }
  catch (e) { log(link); status(); }
  setTimeout(() => $('copyBtn').textContent = 'Copy invite link', 1800);
});
$('rotateBtn').addEventListener('click', rotate);
$('randomBtn').addEventListener('click', () => { if (phase !== 'place' || net.meReady) return; randomFleet(player); selected = null; sfx.place(); refresh(); });
$('clearBtn').addEventListener('click', () => { if (phase !== 'place' || net.meReady) return; player = newBoard(); selected = FLEET[0].id; refresh(); });
$('startBtn').addEventListener('click', onStart);
$('againBtn').addEventListener('click', () => { if (net.on){ net.gen++; net.first = net.first === 'host' ? 'guest' : 'host'; resetRound(); ping(); } else resetRound(); });
$('viewBtn').addEventListener('click', () => $('overlay').classList.remove('show'));
$('mode').addEventListener('change', () => { if (net.on) ping(); else if (phase === 'battle') resetRound(); refresh(); });
function paintToggles(){
  $('soundBtn').setAttribute('aria-pressed', soundOn); $('soundBtn').textContent = soundOn ? 'Sound on' : 'Sound off';
  $('speedBtn').setAttribute('aria-pressed', speed > 1);
}
$('soundBtn').addEventListener('click', () => {
  soundOn = !soundOn; audio(); if (master) master.gain.value = soundOn ? 1 : 0;
  try { localStorage.setItem('broadside-sound', soundOn ? 'on' : 'off'); } catch (e) {}
  paintToggles();
});
$('speedBtn').addEventListener('click', () => { speed = speed > 1 ? 1 : 2; paintToggles(); });
document.addEventListener('keydown', e => {
  if (['SELECT', 'INPUT'].includes(e.target.tagName)) return;
  if (e.key === 'r' || e.key === 'R') rotate();
  if (e.key === 'Escape') $('overlay').classList.remove('show');
});

/* ---------- boot ---------- */
buildMini('player'); buildMini('enemy'); paintToggles();
resize(); setView('intro', 0, true);
{
  // a few ships at anchor behind the menu
  randomFleet(player); refresh();
  const room = cleanCode(new URLSearchParams(location.search).get('room'));
  showMenu();
  if (room.length === 4){ $('joinCode').value = room; join(room); }
}
window.__bs = { get state(){ return { phase, turn, locked, shotsLeft, net: { on: net.on, role: net.role, code: net.code, peer: !!net.peerId }, afloat: [afloat(player), afloat(enemy)] }; }, setView };
requestAnimationFrame(() => { frame(); $('loading').classList.add('gone'); });
