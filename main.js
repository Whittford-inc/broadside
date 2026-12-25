import * as THREE from 'three';
import { Sea, Wakes, waveHeight, seaUniforms, SEA_GLSL } from './ocean.js';
import { shipModel, planeModel, halfMaterials, insides, setDetail, loadShading, surfacesReady, preload, DIMS } from './ships.js';
import { createFX } from './fx.js';
import { createSky, bearing, sunDir, SUN_COLOR } from './sky.js';
import { ShaderPass } from './vendor/postprocessing/ShaderPass.js';
import { Pass, FullScreenQuad } from './vendor/postprocessing/Pass.js';
import { EffectComposer } from './vendor/postprocessing/EffectComposer.js';
import { RenderPass } from './vendor/postprocessing/RenderPass.js';
import { UnrealBloomPass } from './vendor/postprocessing/UnrealBloomPass.js';
import { createRelay, makeCode, cleanCode } from './net.js';

/* =====================================================================
   Rules
   - Fire at any square, as often as you like. A hit costs the ship 1 health (a bomb costs 2).
   - A ship's health equals its length. At 0 it sinks and leaves the board.
   - A ship that has not been hit for REGEN_WAIT of its owner's turns repairs 1 health per turn.
   - Instead of firing you may move one ship up to MOVE_RANGE squares. That ends your turn.
   - Each side has AIR_STRIKES bombing runs per game.
   - SCAN_AT misses in a row and the defender's position gives itself away: one occupied square is revealed.
   ===================================================================== */
const N = 10, REGEN_WAIT = 3, MOVE_RANGE = 3, AIR_STRIKES = 2, SCAN_AT = 5;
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
const ss = x => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };

const newBoard = () => ({ ships: [], grid: new Array(N * N).fill(-1) });
function cellsFor(len, r, c, horiz){
  const out = [];
  for (let k = 0; k < len; k++){
    const rr = r + (horiz ? 0 : k), cc = c + (horiz ? k : 0);
    if (rr < 0 || cc < 0 || rr >= N || cc >= N) return null;
    out.push(rr * N + cc);
  }
  return out;
}
const canPlace = (b, cells, ignore = -1) => !!cells && cells.every(i => b.grid[i] === -1 || b.grid[i] === ignore);
function placeShip(b, def, cells, horiz){
  const idx = b.ships.length;
  b.ships.push({ id: def.id, name: def.name, len: def.len, cells, horiz, hp: def.len, sunk: false, lastHit: -99 });
  cells.forEach(i => b.grid[i] = idx); return b.ships[idx];
}
function regrid(b){ b.grid.fill(-1); b.ships.forEach((s, k) => { if (!s.sunk) s.cells.forEach(i => b.grid[i] = k); }); }
function removeShip(b, id){ b.ships = b.ships.filter(s => s.id !== id); regrid(b); }
function randomFleet(b){
  b.ships = []; b.grid.fill(-1);
  for (const def of FLEET) for (;;){
    const horiz = Math.random() < .5, cells = cellsFor(def.len, rand(N), rand(N), horiz);
    if (canPlace(b, cells)){ placeShip(b, def, cells, horiz); break; }
  }
}
function strike(b, i, dmg, stamp){
  const s = b.grid[i];
  if (s === -1) return { result: 'miss' };
  const ship = b.ships[s];
  ship.hp = Math.max(0, ship.hp - dmg); ship.lastHit = stamp;
  if (ship.hp > 0) return { result: 'hit', ship };
  ship.sunk = true; regrid(b);
  return { result: 'sunk', ship, win: b.ships.every(x => x.sunk) };
}
function repair(b, stamp){
  const fixed = [];
  for (const s of b.ships) if (!s.sunk && s.hp < s.len && stamp - s.lastHit >= REGEN_WAIT){ s.hp++; fixed.push(s); }
  return fixed;
}
const afloat = b => FLEET.length - b.ships.filter(s => s.sunk).length;
const moveOK = (b, ship, cells) => {
  if (!cells || !canPlace(b, cells, b.ships.indexOf(ship))) return false;
  const [r0, c0] = rc(ship.cells[0]), [r1, c1] = rc(cells[0]);
  return Math.abs(r1 - r0) <= MOVE_RANGE && Math.abs(c1 - c0) <= MOVE_RANGE;
};

/* =====================================================================
   State
   ===================================================================== */
let player = newBoard(), enemy = newBoard();
let phase = 'menu', turn = null, shotsLeft = 1, locked = true, act = 'fire', selected = null, horiz = true;
let turnNo = 0, foeTurnNo = 0, air = AIR_STRIKES, foeAir = AIR_STRIKES, streak = { me: 0, foe: 0 };
let marks = new Map(), inc = new Map(), foeSunk = new Set();
let ai = { contacts: [], search: [], missAt: new Array(N * N).fill(-99) };
let shotsFired = 0, shotsHit = 0, hover = -1, lastLog = '', photo = false;
let speed = 1, soundOn = true, stats = { w: 0, l: 0 };
try { stats = JSON.parse(localStorage.getItem('broadside-stats')) || stats; } catch (e) {}
try { soundOn = localStorage.getItem('broadside-sound') !== 'off'; } catch (e) {}
let foes = [], tgt = 0, foeName = 'Enemy';
const mkFoe = (id, name) => ({ id, name, marks: new Map(), sunk: new Set(), out: false });
function selectFoe(k){ tgt = k; marks = foes[k].marks; foeSunk = foes[k].sunk; }
const foeById = id => foes.find(f => f.id === id);
const net = { on: false, role: null, code: '', relay: null, id: '', hostId: null, gen: 0, players: [], started: false, order: [], meReady: false,
  ready: new Map(), seen: new Map(), acc: 0, hist: new Map(), future: new Map(), mine: new Map(), pending: null, queue: [], busy: false, joinT0: 0, L: null, spectator: false, myTurnSeq: -1 };

/* =====================================================================
   Sound: synthesized, with a generated reverb so the guns carry across water
   ===================================================================== */
let actx, master, noiseBuf, wet;
function audio(){
  if (actx) return actx;
  try {
    actx = new (window.AudioContext || window.webkitAudioContext)();
    master = actx.createGain(); master.gain.value = soundOn ? 1 : 0; master.connect(actx.destination);
    noiseBuf = actx.createBuffer(1, actx.sampleRate * 2, actx.sampleRate);
    const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const ir = actx.createBuffer(2, actx.sampleRate * 3, actx.sampleRate);
    for (let c = 0; c < 2; c++){ const b = ir.getChannelData(c); for (let i = 0; i < b.length; i++) b[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / b.length, 3.2); }
    const conv = actx.createConvolver(); conv.buffer = ir; wet = actx.createGain(); wet.gain.value = .5; wet.connect(conv).connect(master);
    const src = actx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
    const lp = actx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 520;
    const g = actx.createGain(); g.gain.value = .085;
    const lfo = actx.createOscillator(); lfo.frequency.value = .11;
    const lg = actx.createGain(); lg.gain.value = .045; lfo.connect(lg).connect(g.gain);
    src.connect(lp).connect(g).connect(master); src.start(); lfo.start();
  } catch (e) { actx = null; }
  return actx;
}
const out = g => { g.connect(master); if (wet) g.connect(wet); };
function boom(vol, f0, dur, delay = 0){
  if (!actx) return;
  const t = actx.currentTime + delay;
  const src = actx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
  const lp = actx.createBiquadFilter(); lp.type = 'lowpass';
  lp.frequency.setValueAtTime(f0, t); lp.frequency.exponentialRampToValueAtTime(Math.max(40, f0 * .1), t + dur);
  const g = actx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0008, t + dur);
  src.connect(lp).connect(g); out(g); src.start(t); src.stop(t + dur + .05);
  const o = actx.createOscillator(), og = actx.createGain();
  o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(28, t + dur * .7);
  og.gain.setValueAtTime(vol * .9, t); og.gain.exponentialRampToValueAtTime(.0008, t + dur * .8);
  o.connect(og); out(og); o.start(t); o.stop(t + dur);
}
function hiss(vol, freq, dur, delay = 0){
  if (!actx) return;
  const t = actx.currentTime + delay;
  const src = actx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
  const bp = actx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = freq; bp.Q.value = .6;
  const g = actx.createGain(); g.gain.setValueAtTime(.0008, t); g.gain.exponentialRampToValueAtTime(vol, t + .08); g.gain.exponentialRampToValueAtTime(.0008, t + dur);
  src.connect(bp).connect(g); out(g); src.start(t); src.stop(t + dur + .05);
}
function tone(f0, f1, dur, delay = 0, type = 'sine', vol = .07){
  if (!actx) return;
  const t = actx.currentTime + delay, o = actx.createOscillator(), g = actx.createGain();
  o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0008, t + dur);
  o.connect(g); out(g); o.start(t); o.stop(t + dur);
}
const sfx = {
  place(){ tone(420, 420, .09, 0, 'triangle', .05); },
  gun(){ boom(.6, 1200, 1.1); },
  gunFar(){ boom(.14, 260, 1.6); },
  torpedo(){ hiss(.22, 500, 1.4); tone(160, 60, .9, 0, 'sine', .08); },
  planes(){ tone(92, 118, 3.4, 0, 'sawtooth', .06); tone(138, 176, 3.4, 0, 'sawtooth', .035); },
  splash(){ hiss(.32, 950, 1.3); boom(.14, 380, .6); },
  hit(){ boom(.75, 1700, 1.4); },
  sunk(){ boom(.9, 1900, 1.6); boom(.7, 900, 1.8, .5); boom(.55, 600, 2.2, 1.1); tone(70, 38, 3.2, .6, 'sawtooth', .09); },
  ping(){ tone(1480, 1460, .9, 0, 'sine', .09); tone(1480, 1460, .7, .32, 'sine', .035); },
  blank(){ tone(240, 200, .25, 0, 'sine', .05); },
  scan(){ [0, .22, .44].forEach(d => tone(980, 1320, .18, d, 'sine', .06)); },
  thunder(){ boom(.22, 180, 3.2); },
  repair(){ tone(520, 780, .16, 0, 'triangle', .04); },
  win(){ [392, 523, 659, 784].forEach((f, k) => tone(f, f, .5, k * .16, 'triangle', .06)); },
  lose(){ [330, 262, 196, 131].forEach((f, k) => tone(f, f, .6, k * .22, 'sine', .06)); },
};

/* =====================================================================
   3D scene
   ===================================================================== */
const CELL = 10, PZ = 0, EZ = -1150; // the enemy fleet lies far beyond the haze
const gridZ = who => who === 'player' ? PZ : EZ;
function cellPos(who, i, y = 0){ const [r, c] = rc(i); return new THREE.Vector3((c - 4.5) * CELL, y, gridZ(who) + (r - 4.5) * CELL); }

const canvas = $('scene');
let renderer;
try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }); }
catch (e) {
  $('loading').innerHTML = '<div style="text-align:center;letter-spacing:0;text-transform:none">This device could not start 3D graphics.<br><a style="color:#38d6c4" href="classic.html">Play the classic 2D version</a></div>';
  throw e;
}
const coarse = matchMedia('(pointer:coarse)').matches, params = new URLSearchParams(location.search);
// how much this device is asked to draw: 2 = computer, 1 = phone or tablet, 0 = weak or old (many TV sets); ?q= overrides
const Q = params.has('q') ? Math.min(2, Math.max(0, +params.get('q') | 0)) : /SMART-TV|SmartTV|Tizen|Web0S|webOS|CrKey|AFT|BRAVIA|Android TV/i.test(navigator.userAgent) || (navigator.deviceMemory || 8) <= 2 || renderer.capabilities.maxTextureSize < 4096 ? 0 : coarse ? 1 : 2;
// sharp enough for the screen, but never more pixels than this class of device can shade
const budget = () => Math.min(devicePixelRatio || 1, [1, 2, 2][Q], Math.sqrt([.95e6, 1.35e6, 3.4e6][Q] / Math.max(1, innerWidth * innerHeight)));
let basePR = budget();
let scalePR = 1; // lowered on the fly if the device cannot keep up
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
const seaMat = (color, opacity) => new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, uniforms: { ...seaUniforms, color: { value: new THREE.Color(color) }, opacity: { value: opacity } },
  vertexShader: `${SEA_GLSL}
    void main(){vec4 wp=modelMatrix*vec4(position,1.);wp.xyz+=seaMove(wp.xz,0.5);gl_Position=projectionMatrix*viewMatrix*wp;}`,
  fragmentShader: 'uniform vec3 color;uniform float opacity;void main(){gl_FragColor=vec4(color,opacity);}',
});
const gridGroup = new THREE.Group(); scene.add(gridGroup);
{
  const pts = [], SUB = 24;
  for (let k = 0; k <= N; k++){
    const a = (k - 5) * CELL;
    for (let j = 0; j < SUB; j++){
      const u0 = -50 + j * 100 / SUB, u1 = -50 + (j + 1) * 100 / SUB;
      pts.push(a, 0, PZ + u0, a, 0, PZ + u1, u0, 0, PZ + a, u1, 0, PZ + a);
    }
  }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const lines = new THREE.LineSegments(geo, seaMat(0xdff4ff, .5)); lines.position.y = .16; lines.frustumCulled = false; lines.layers.set(1); gridGroup.add(lines);
  const label = text => {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d'); g.font = '600 40px system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = 'rgba(255,255,255,.95)'; g.fillText(text, 32, 34);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, fog: false, opacity: .85 }));
    s.scale.set(5.5, 5.5, 1); s.layers.set(1); return s;
  };
  for (let k = 0; k < N; k++){
    const a = label(COLS[k]); a.position.set((k - 4.5) * CELL, 2.4, PZ + 57); gridGroup.add(a);
    const b = label(String(k + 1)); b.position.set(-57, 2.4, PZ + (k - 4.5) * CELL); gridGroup.add(b);
  }
}
const quadGeo = new THREE.PlaneGeometry(CELL - .8, CELL - .8, 16, 16).rotateX(-Math.PI / 2);
const HL = { ok: seaMat(0x38d6c4, .55), bad: seaMat(0xff4d6a, .55), cur: seaMat(0xffffff, .22) };
const hl = Array.from({ length: 10 }, () => { const m = new THREE.Mesh(quadGeo, HL.ok); m.visible = false; m.renderOrder = 2; m.frustumCulled = false; m.layers.set(1); scene.add(m); return m; });
function setHighlight(groups){
  let k = 0;
  for (const [cells, kind] of groups || []) for (const c of cells || []) if (k < hl.length){ const m = hl[k++]; m.visible = true; m.material = HL[kind]; m.position.copy(cellPos('player', c, .14)); }
  for (; k < hl.length; k++) hl[k].visible = false;
}
const dyn = new THREE.Group(); scene.add(dyn);

/* ---------- ships ---------- */
let shipObjs = { player: {}, enemy: {} };
function shipObj(who, id, key = id){
  let o = shipObjs[who][key];
  if (!o){
    const outer = new THREE.Group(), rig = new THREE.Group(), inner = shipModel(id);
    rig.add(inner); outer.add(rig); outer.visible = false; dyn.add(outer);
    o = shipObjs[who][key] = { who, outer, rig, inner, id, L: DIMS[id][0], B: DIMS[id][1], ud: inner.userData, halves: null, brokeAt: 0, breakX: 0, dir: Math.random() < .5 ? -1 : 1, fires: [] };
  }
  return o;
}
function showShip(who, ship, key){
  const o = shipObj(who, ship.id, key), a = cellPos(who, ship.cells[0]), z = cellPos(who, ship.cells[ship.len - 1]);
  o.outer.position.copy(a.add(z).multiplyScalar(.5));
  o.outer.rotation.y = ship.horiz ? 0 : Math.PI / 2; // vertical ships point their bows at the enemy
  o.outer.visible = true; return o;
}
// local point on a ship -> world
function shipPoint(o, lx, ly = 0, lz = 0){
  const c = Math.cos(o.outer.rotation.y), s = Math.sin(o.outer.rotation.y);
  return new THREE.Vector3(o.outer.position.x + lx * c + lz * s, o.rig.position.y + ly, o.outer.position.z - lx * s + lz * c);
}
// the killing blow: the hull parts at the hit, each half clipped at the break, and both go down
function breakShip(o, lx){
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
// fires burning on a damaged ship follow it; one goes out for each point repaired
function syncDamage(o, ship){
  const want = ship.sunk ? 0 : ship.len - ship.hp;
  while (o.fires.length < want){ const e = addEmitter(new THREE.Vector3(), .8); e.follow = { o, lx: rnd(-.36, .36) * o.L, ly: o.ud.deck + .6, lz: rnd(-.2, .2) * o.B }; o.fires.push(e); }
  while (o.fires.length > want) o.fires.pop().ttl = 0;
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
function splash(p, big = 1){
  const y = waveHeight(p.x, p.z);
  fx.plume.add({ x: p.x, y: y - .3, z: p.z, size: 6.6 * big, size1: 7.2 * big, life: 4.8, to: 62, tint: WHITE, fire: 0, fade: .28, rise: .012, vx: WIND[0] * .12, vz: WIND[2] * .12 });
  for (let k = 0; k < 5; k++) fx.puff.add({ x: p.x + rnd(-1, 1) * big, y: y + rnd(.6, 3) * big, z: p.z + rnd(-1, 1) * big, vx: WIND[0] * .4 + rnd(-.8, .8), vy: rnd(.6, 2), vz: WIND[2] * .4 + rnd(-.8, .8), drag: .3, size: 2.2 * big, size1: rnd(6, 9) * big, life: rnd(3, 5), rot: rnd(0, 6.28), tint: WHITE, alpha: .34, fire: 0, from: 10, to: 58, fade: .7, rise: .22 });
  for (let k = 0; k < 40 * big; k++){ const a = Math.random() * 6.283, s = rnd(1, 5) * big; smoke.spawn(p.x, y + .4, p.z, Math.cos(a) * s, rnd(5, 15) * Math.sqrt(big), Math.sin(a) * s, rnd(1, 2.2), .22, .10, .80, .82, .84, .75, -9.5, .1); }
  wakes.splat(p.x, p.z, 7.5 * big, 11, 1.15, 0); wakes.splat(p.x, p.z, 17 * big, 5.5, .22, .42 * big);
}
function explode(p, scale = 1){
  fx.boom.add({ x: p.x, y: p.y - 1.4 * scale, z: p.z, size: 9.5 * scale, size1: 13.5 * scale, life: 4.6, to: 60, tint: SOOT, fire: 1.2, warp: .86, vx: WIND[0] * .35, vz: WIND[2] * .35, fade: .4, rise: .004 });
  for (let k = 0; k < 4; k++) fx.puff.add({ x: p.x + rnd(-1, 1) * scale, y: p.y + rnd(1, 3) * scale, z: p.z + rnd(-1, 1) * scale, vx: WIND[0] * .7 + rnd(-.7, .7), vy: rnd(2, 4), vz: WIND[2] * .7 + rnd(-.7, .7), drag: .12, size: 3 * scale, size1: rnd(10, 15) * scale, life: rnd(6, 9), t: 0, rot: rnd(0, 6.28), spin: rnd(-.1, .1), tint: SOOT, alpha: .72, fire: 0, from: 6, to: 60, fade: .7, rise: .22 });
  for (let k = 0; k < 46; k++){ const a = Math.random() * 6.283, e = rnd(.15, 1.45), s = rnd(7, 24) * Math.sqrt(scale); flame.spawn(p.x, p.y, p.z, Math.cos(a) * Math.cos(e) * s, Math.sin(e) * s, Math.sin(a) * Math.cos(e) * s, rnd(.7, 2.1), .34, .07, 7, 3.0, .8, 1, -9.8, .35); }
  for (let k = 0; k < 16; k++){ const a = Math.random() * 6.283, s = rnd(3, 10) * Math.sqrt(scale); smoke.spawn(p.x, p.y, p.z, Math.cos(a) * s, rnd(6, 15), Math.sin(a) * s, rnd(1.4, 2.8), rnd(.18, .42), .15, .02, .02, .022, 1, -9.8, .05); }
  blink(p.clone().add(new THREE.Vector3(0, 2.5, 3)), 5200 * scale, .9);
}
// gun flash and powder smoke, turned to follow the barrel on screen
function muzzle(p, dir, s = 1){
  const r = _r.setFromMatrixColumn(camera.matrixWorld, 0), x = dir.dot(r), y = dir.dot(_u.setFromMatrixColumn(camera.matrixWorld, 1)), len = Math.max(.35, Math.hypot(x, y)), w = 7.5 * s, off = w * .39 * Math.min(1, len);
  fx.gun.add({ x: p.x + dir.x * off, y: p.y + dir.y * off, z: p.z + dir.z * off, vx: dir.x * 2.2, vz: dir.z * 2.2, vy: .35, drag: 1.2, size: w * .8, size1: w * 1.35, life: 2.9, to: 31, warp: .72, rot: Math.atan2(y, x), tint: [.46, .43, .39], fire: 1.5, fade: .5, rise: .004, flip: r.dot(keyDir) < 0 ? -1 : 1 });
  for (let k = 0; k < 10; k++) flame.spawn(p.x, p.y, p.z, dir.x * rnd(10, 30) + rnd(-2, 2), rnd(-1, 4), dir.z * rnd(10, 30) + rnd(-2, 2), rnd(.2, .6), .28, .06, 7, 3.4, 1, 1, -4, 1.5);
  blink(p.clone().addScaledVector(dir, 2.5), 2600 * s, .22, 1, .7, .4); if (p.y < 6) wakes.splat(p.x + dir.x * 5, p.z + dir.z * 5, 6 * s, 2.6, .30, .10);
}
const glow = (p, size, life, r = 1.8, g = .9, b = .35) => flame.spawn(p.x, p.y, p.z, 0, 0, 0, life, size, size * 1.8, r, g, b, 1);
let emitters = [];
function addEmitter(pos, scale = 1, fire = true, ttl = Infinity){ const e = { pos, scale, fire, ttl, af: 0, as: 0 }; emitters.push(e); return e; }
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
const after = (sec, fn) => tasks.push({ t: sec, fn });
function launch(a, b, dur, H, cb, bomb = false){
  const mesh = new THREE.Mesh(shellGeo, bomb ? bombMat : shellMat); mesh.position.copy(a); if (bomb) mesh.scale.set(.8, 1.8, .8); dyn.add(mesh);
  shells.push({ mesh, a: a.clone(), b: b.clone(), u: 0, dur, H, cb, bomb });
}
const torpedo = (a, b, dur, cb) => torps.push({ a: a.clone(), b: b.clone(), u: 0, dur, cb });
function flyover(a, b, dur, drop){
  for (let k = 0; k < 3; k++){
    const g = planeModel(); g.scale.setScalar(1.5); dyn.add(g);
    const off = new THREE.Vector3((k - 1) * 13, k === 1 ? 0 : 3, k === 1 ? 0 : (b.z < a.z ? 14 : -14));
    flights.push({ g, a: a.clone().add(off), b: b.clone().add(off), u: 0, dur, drop: k === 1 ? drop : null, ph: Math.random() * 6 });
  }
  sfx.planes();
}
const VIEWS = {
  intro:  { p: [34, 1.5, 62], t: [2, 8.5, -6], fit: .9 },   // title: low off the bow, looking up at the fleet
  fleet:  { p: [0, 104, 150], t: [0, 0, 24], fit: .9 },
  battle: { p: [22, 4.6, 82], t: [-10, 4.6, -120], fit: 1.05 },   // in play: camera dead level, horizon at mid-frame
};
const cam = { p: new THREE.Vector3(), t: new THREE.Vector3(), p0: new THREE.Vector3(), t0: new THREE.Vector3(), p1: new THREE.Vector3(), t1: new THREE.Vector3(), u: 1, dur: 1, view: 'intro', shake: 0 };
const orbit = { az: 0, el: .2, dist: 120, t: new THREE.Vector3() };
function viewPose(name){
  if (name === 'intro'){ // title screen: down at the waterline off the flagship's bow
    const k = Math.max(1, .74 / camera.aspect), t = new THREE.Vector3(-4.6, 4.9, -12), p = new THREE.Vector3(12.2, 1.35, 13.5);
    if (camera.aspect > 1.25){ t.x -= 3.6; t.z += 2.4; } else t.y -= 2.2; // leave room for the menu: beside her on a wide screen, below her on a phone
    return [new THREE.Vector3(t.x + (p.x - t.x) * k, p.y + (k - 1) * 1.6, t.z + (p.z - t.z) * k), t];
  }
  const v = VIEWS[name], k = Math.min(name === 'battle' ? 1.55 : 9, Math.max(1, v.fit / camera.aspect)), t = new THREE.Vector3(...v.t);
  return [new THREE.Vector3(...v.p).sub(t).multiplyScalar(k).add(t), t];
}
function glide(p, t, dur, snap){
  if (snap || dur <= 0){ cam.p.copy(p); cam.t.copy(t); cam.u = 1; return; }
  cam.p0.copy(cam.p); cam.t0.copy(cam.t); cam.p1.copy(p); cam.t1.copy(t); cam.u = 0; cam.dur = dur;
}
// a phone held upright cannot take in the whole fleet, so the level camera swings round to whatever is happening
function lookTo(x, z){ if (camera.aspect > .95 || photo || cam.view !== 'battle') return; const p = cam.p.clone(), d = new THREE.Vector3(x - p.x, 0, z - p.z).normalize(); cam.view = null; glide(p, p.clone().addScaledVector(d, 200), .9); }
function setView(name, dur = 1.6, snap = false){ cam.view = name; const [p, t] = viewPose(name); glide(p, t, dur, snap); }
const TITLE = { dreadnought: [-6, -15, -1.10], cruiser: [50, -74, -1.32], carrier: [-74, -112, -.86], destroyer: [-47, -34, -1.02], submarine: [92, -150, -1.2] };
function titleFleet(){ for (const s of player.ships){ const o = shipObj('player', s.id), [x, z, ry] = TITLE[s.id]; o.outer.position.set(x, 0, z); o.outer.rotation.y = ry; o.outer.visible = true; } }
const baseView = () => (phase === 'battle' && act !== 'move') || phase === 'over' ? 'battle' : phase === 'menu' ? 'intro' : 'fleet';
// cut to a ship going down, then hand the battle back
function sinkCam(o, done){
  if (photo){ after(1, done); return; }
  const c = o.outer.position, side = o.who === 'player' ? 1 : -1, k = Math.max(1, .8 / camera.aspect);
  const ry = o.outer.rotation.y, ax = Math.cos(ry), az = -Math.sin(ry);
  const p = new THREE.Vector3(c.x + (ax * o.L * .7 - az * side * o.L * 1.0) * k, 5.5, c.z + (az * o.L * .7 + ax * side * o.L * 1.0) * k);
  if (o.who === 'player' && p.z < c.z) p.z = c.z + (c.z - p.z);
  document.body.classList.add('cine'); cam.view = null;
  glide(p, new THREE.Vector3(c.x, 5, c.z), 0, true);
  glide(new THREE.Vector3(p.x + ax * 9, 8, p.z + az * 9), new THREE.Vector3(c.x, 4, c.z), 6);
  after(5.6, () => { document.body.classList.remove('cine'); setView(baseView(), 0, true); after(.5, done); });
}
function resize(){
  const w = innerWidth, h = innerHeight; basePR = budget(); renderer.setPixelRatio(basePR * scalePR);
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  if (composer){ composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); }
  sea.resize(w * renderer.getPixelRatio(), h * renderer.getPixelRatio());
  const s = renderer.getDrawingBufferSize(new THREE.Vector2()).y / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  smoke.mat.uniforms.uScale.value = flame.mat.uniforms.uScale.value = s;
  if (cam.view){ const [p, t] = viewPose(cam.view); if (cam.u >= 1){ cam.p.copy(p); cam.t.copy(t); } else { cam.p1.copy(p); cam.t1.copy(t); } }
}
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
addEventListener('resize', resize);
const par = { x: 0, y: 0, tx: 0, ty: 0 };
addEventListener('pointermove', e => { if (e.pointerType === 'touch') return; par.tx = e.clientX / innerWidth * 2 - 1; par.ty = e.clientY / innerHeight * 2 - 1; });
addEventListener('deviceorientation', e => { if (e.gamma == null) return; par.tx = THREE.MathUtils.clamp(e.gamma / 30, -1, 1); par.ty = THREE.MathUtils.clamp((e.beta - 45) / 30, -1, 1); });

const _f = new THREE.Vector3(), _r = new THREE.Vector3(), _u = new THREE.Vector3();
const clock = new THREE.Clock();
let time = 0, frames = 0, slideUp = 0;
const NORENDER = params.has('norender'); // logic-only runs for automated tests
function render(){ if (NORENDER) return; if (composer) composer.render(); else renderer.render(scene, camera); }
function frame(){
  const raw = Math.min(clock.getDelta(), .1), dt = raw * (window.__bsRate || 1), gdt = photo ? 0 : dt * speed;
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
  dtNow = dt; animateShips(); runEmitters(dt); fx.update(dt, camera, camera.getWorldDirection(_f)); lights(dt); smoke.update(dt); flame.update(dt); sky.update(dt, time, () => { if (!photo) setTimeout(() => sfx.thunder(), rnd(900, 2600)); });
  if (cam.u < 1){
    cam.u = Math.min(1, cam.u + gdt / cam.dur);
    const e = cam.u * cam.u * (3 - 2 * cam.u);
    cam.p.lerpVectors(cam.p0, cam.p1, e); cam.t.lerpVectors(cam.t0, cam.t1, e);
  }
  { // on a phone's title screen the picture slides up, clear of the menu
    const want = cam.view === 'intro' && !photo && camera.aspect < 1.25 ? .175 : 0; slideUp += (want - slideUp) * (frames < 3 ? 1 : Math.min(1, dt * 3));
    if (slideUp > .002) camera.setViewOffset(innerWidth, innerHeight, 0, innerHeight * slideUp, innerWidth, innerHeight); else if (camera.view && camera.view.enabled) camera.clearViewOffset();
  }
  if (photo){
    camera.position.set(orbit.t.x + Math.sin(orbit.az) * Math.cos(orbit.el) * orbit.dist, orbit.t.y + Math.sin(orbit.el) * orbit.dist, orbit.t.z + Math.cos(orbit.az) * Math.cos(orbit.el) * orbit.dist);
    const floor = waveHeight(camera.position.x, camera.position.z) + 1.2; if (camera.position.y < floor) camera.position.y = floor;
    camera.lookAt(orbit.t);
  } else {
    cam.shake = Math.max(0, cam.shake - dt * 1.8);
    const sh = cam.shake * cam.shake * 1.6;
    par.x += (par.tx - par.x) * Math.min(1, dt * 3); par.y += (par.ty - par.y) * Math.min(1, dt * 3);
    const dist = Math.min(260, cam.p.distanceTo(cam.t)), fwd = _f.subVectors(cam.t, cam.p).normalize();
    const right = _r.crossVectors(fwd, _u.set(0, 1, 0)).normalize(), up = _u.crossVectors(right, fwd);
    camera.position.copy(cam.p).addScaledVector(right, par.x * dist * .07 + Math.sin(time * .31) * .8 + rnd(-sh, sh)).addScaledVector(up, -par.y * dist * .03 + Math.sin(time * .47) * .45 + rnd(-sh, sh));
    const floor = waveHeight(camera.position.x, camera.position.z) + 2.2; if (camera.position.y < floor) camera.position.y = floor;
    camera.lookAt(cam.t.x, cam.t.y + Math.sin(time * .4) * .3, cam.t.z);
  }
  // the swell and the shadow map follow wherever the camera is looking
  const gx = photo ? orbit.t.x : THREE.MathUtils.clamp(cam.t.x, cam.p.x - 160, cam.p.x + 160), gz = photo ? orbit.t.z : THREE.MathUtils.clamp(cam.t.z, cam.p.z - 160, cam.p.z + 160);
  sunLight.target.position.set(gx, 0, gz); sunLight.position.copy(sunLight.target.position).addScaledVector(keyDir, 420);
  scene.fog.color.copy(sky.fogToward(camera.getWorldDirection(_f))); fx.light.fogCol.value.copy(scene.fog.color); fx.light.flash.value.copy(sky.flash).multiplyScalar(6);
  if (finish){ renderer.getDrawingBufferSize(finish.uniforms.px.value); finish.uniforms.px.value.set(1 / finish.uniforms.px.value.x, 1 / finish.uniforms.px.value.y); finish.uniforms.seed.value = (frames % 97) * .13;
    // the eye adapts: looking away from the sunset, the picture opens up
    const away = 1 - THREE.MathUtils.smoothstep(camera.getWorldDirection(_f).dot(sunDir), -.35, .62), g = finish.uniforms.gain; g.value += (.98 + .40 * away - g.value) * (frames < 3 ? 1 : Math.min(1, dt * 1.4)); }
  if (rays && rays.enabled){ // where the sun sits on screen, and whether it is in front of the camera at all
    _f.copy(camera.position).addScaledVector(sunDir, 10000).project(camera);
    const ahead = _r.set(0, 0, -1).applyQuaternion(camera.quaternion).dot(sunDir);
    rays.uniforms.sunPos.value.set(_f.x * .5 + .5, _f.y * .5 + .5);
    rays.uniforms.strength.value = .24 * THREE.MathUtils.smoothstep(ahead, .25, .6) * (1 - THREE.MathUtils.smoothstep(Math.max(Math.abs(_f.x), Math.abs(_f.y)), 1.1, 1.9));
  }
  pace(raw); // may change the canvas size, which wipes it, so this comes before drawing
  if (!NORENDER){ // the sea is simulated, the wakes laid into it, and the ships mirrored, before the picture itself is drawn
    sea.simulate(time, dt); sea.material.uniforms.flash.value.copy(sky.flash); { const off = Math.abs(gz) > 260; wakes.update(dt, time, underWay(), off ? gx : 0, off ? gz : 0); }
    renderer.shadowMap.needsUpdate = frames % (lean ? 6 : Q < 2 ? 3 : 2) === 0; sea.reflect(scene, camera);
  }
  render(); frames++;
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
// if frames keep coming late, draw fewer pixels; if there is plenty of time, go back up
const lag = { t: 0, n: 0, good: 0 };
function pace(dt){
  if (document.hidden || photo || NORENDER || window.__bsRate) return; lag.t += dt; if (++lag.n < 45) return; const ms = lag.t / lag.n * 1000; lag.t = lag.n = 0;
  if (ms > 30 && scalePR > .5){ scalePR = Math.max(.5, scalePR * (ms > 48 ? .72 : .85)); lag.good = 0; renderer.setPixelRatio(basePR * scalePR); resize(); }
  else if (ms > 40 && !lean){ lean = true; sea.every = 3; if (bloom) bloom.enabled = false; if (rays){ rays.enabled = false; rays.uniforms.strength.value = 0; } }
  else if (ms < 17.5 && scalePR < 1 && ++lag.good > 14){ lag.good = 0; scalePR = Math.min(1, scalePR * 1.12); renderer.setPixelRatio(basePR * scalePR); resize(); }
}

/* =====================================================================
   HUD
   ===================================================================== */
const miniEls = [], radarEls = [];
function buildGrid(el, list, onClick, onHover){
  for (let i = 0; i < N * N; i++){
    const b = document.createElement('button'); b.type = 'button'; b.dataset.i = i; b.tabIndex = i ? -1 : 0;
    el.appendChild(b); list[i] = b;
  }
  el.addEventListener('click', e => { const t = e.target.closest('button'); if (t) onClick(+t.dataset.i); });
  if (onHover){
    el.addEventListener('mouseover', e => { const t = e.target.closest('button'); if (t) onHover(+t.dataset.i); });
    el.addEventListener('focusin', e => { const t = e.target.closest('button'); if (t) onHover(+t.dataset.i); });
    el.addEventListener('mouseleave', () => onHover(-1));
  }
  el.addEventListener('keydown', e => {
    const t = e.target.closest('button'), d = { ArrowUp: -N, ArrowDown: N, ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!t || !d) return;
    e.preventDefault();
    const i = +t.dataset.i, [r, c] = rc(i);
    if ((d === -1 && c === 0) || (d === 1 && c === N - 1) || (d === -N && r === 0) || (d === N && r === N - 1)) return;
    t.tabIndex = -1; list[i + d].tabIndex = 0; list[i + d].focus();
  });
}
const placing = () => phase === 'place' && !net.meReady;
const moving = () => phase === 'battle' && turn === 'player' && !locked && act === 'move';
const canAim = () => phase === 'battle' && turn === 'player' && !locked && act !== 'move' && !foes[tgt].out && !foes[tgt].ally;
function refresh(){
  // your fleet: health bars and the chart of your own waters
  const hpEl = $('health'); hpEl.innerHTML = '';
  for (const def of FLEET){
    const s = player.ships.find(x => x.id === def.id), hp = s ? s.hp : def.len, d = document.createElement('div');
    const fixing = s && !s.sunk && s.hp < s.len && phase === 'battle' && turnNo - s.lastHit >= REGEN_WAIT - 1;
    d.className = 'hp' + (s && s.sunk ? ' sunk' : hp <= def.len / 3 ? ' crit' : hp < def.len ? ' hurt' : '') + (fixing ? ' fix' : '');
    d.innerHTML = `<span></span><small>${s && s.sunk ? 'sunk' : fixing ? 'repairing' : hp + '/' + def.len}</small><span class="segs">${Array.from({ length: def.len }, (_, k) => `<i class="${k < hp && !(s && s.sunk) ? 'on' : ''}"></i>`).join('')}</span>`;
    d.firstChild.textContent = def.name; hpEl.appendChild(d);
  }
  for (let i = 0; i < N * N; i++){
    const s = player.grid[i], m = inc.get(i); let cls = '';
    if (s !== -1) cls = player.ships[s].hp < player.ships[s].len ? 'ship dmg' : 'ship';
    if (m && turnNo - m.t <= 2) cls += ' inc-' + m.k;
    miniEls[i].className = cls;
    miniEls[i].setAttribute('aria-label', coord(i) + ', ' + (s !== -1 ? player.ships[s].name : 'open water'));
  }
  $('playerMini').classList.toggle('live', placing() || moving());
  $('playerCount').textContent = phase === 'battle' || phase === 'over' ? afloat(player) + ' afloat' : '';
  // radar: what you know about the enemy, fading with age
  for (let i = 0; i < N * N; i++){
    const m = marks.get(i), el = radarEls[i]; let cls = '', o = 1;
    if (m){
      const age = turnNo - m.t;
      if (m.k === 'miss'){ if (age > 4) marks.delete(i); else { cls = 'miss'; o = 1 - age * .2; } }
      else if (m.k === 'sunk'){ if (age > 8) marks.delete(i); else { cls = 'sunk'; o = 1 - age * .1; } }
      else if (age > 12) marks.delete(i); else { cls = m.k; o = Math.max(.3, 1 - age * .08); }
    }
    if (el.classList.contains('ping')) cls += ' ping';
    el.className = cls; el.style.setProperty('--o', o);
    el.setAttribute('aria-label', coord(i) + (m ? ', ' + ({ hit: 'contact', scan: 'radar contact', miss: 'no contact', sunk: 'ship sunk here' })[m.k] : ''));
  }
  const tabs = $('foeTabs'); tabs.innerHTML = ''; tabs.style.display = foes.length > 1 ? 'flex' : 'none';
  foes.forEach((f, k) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.textContent = f.name + (f.out ? ' (out)' : f.ally ? ' (ally)' : '');
    b.setAttribute('aria-pressed', k === tgt); b.disabled = f.out; b.addEventListener('click', () => { selectFoe(k); refresh(); }); tabs.appendChild(b);
  });
  $('radarName').textContent = foes.length > 1 ? 'Radar: ' + foes[tgt].name : 'Radar';
  $('radar').classList.toggle('live', canAim());
  $('enemyCount').textContent = phase === 'battle' || phase === 'over' ? (FLEET.length - foeSunk.size) + ' afloat' : '';
  $('foe').innerHTML = FLEET.map(d => `<span class="${foeSunk.has(d.id) ? 'sunk' : ''}">${d.name}</span>`).join('');
  const myTurn = phase === 'battle' && turn === 'player' && !locked;
  $('fireBtn').disabled = !myTurn; $('airBtn').disabled = !myTurn || air <= 0; $('moveBtn').disabled = !myTurn || afloat(player) === 0;
  $('fireBtn').setAttribute('aria-pressed', act === 'fire'); $('airBtn').setAttribute('aria-pressed', act === 'air'); $('moveBtn').setAttribute('aria-pressed', act === 'move');
  $('airBtn').textContent = 'Air ×' + air; $('airBtn').setAttribute('aria-label', 'Air strike, ' + air + ' left'); $('moveBtn').setAttribute('aria-label', 'Move a ship');
  // placement / manoeuvre panel
  const showPlace = phase === 'place' || moving();
  $('place').style.display = showPlace ? '' : 'none'; document.body.classList.toggle('placing', showPlace);
  const dockEl = $('dock'); dockEl.innerHTML = '';
  if (showPlace) for (const def of FLEET){
    const s = player.ships.find(x => x.id === def.id), b = document.createElement('button');
    b.type = 'button'; b.className = 'btn' + (phase === 'place' && s ? ' placed' : '') + (selected === def.id ? ' selected' : '');
    b.setAttribute('aria-pressed', selected === def.id);
    b.innerHTML = '<span></span><span class="pips">' + '<i></i>'.repeat(def.len) + '</span>'; b.firstChild.textContent = def.name;
    b.disabled = phase === 'place' ? net.meReady : !s || s.sunk;
    b.addEventListener('click', () => { if (phase === 'place'){ if (s) removeShip(player, def.id); } else horiz = s.horiz; selected = def.id; refresh(); });
    dockEl.appendChild(b);
  }
  const p = phase === 'place';
  $('randomBtn').style.display = $('clearBtn').style.display = $('startBtn').style.display = p ? '' : 'none';
  $('cancelBtn').style.display = p ? 'none' : '';
  const hosting = net.on && net.role === 'host';
  $('startBtn').disabled = player.ships.length !== FLEET.length || (hosting ? !canHostStart() : net.meReady);
  $('startBtn').textContent = !net.on ? 'Start battle' : hosting ? `Start battle (${net.players.length} captain${net.players.length === 1 ? '' : 's'})` : net.meReady ? 'Ready' : 'Ready for battle';
  ['rotateBtn', 'randomBtn', 'clearBtn'].forEach(id => $(id).disabled = net.meReady);
  $('placeHint').textContent = p ? 'Pick a ship, then click the sea grid to place it. Click a placed ship to move it.' : `Choose a ship, then a new position within ${MOVE_RANGE} squares. Moving uses your turn.`;
  for (const def of FLEET){
    const s = player.ships.find(x => x.id === def.id);
    if (s){ if (!s.sunk){ const o = showShip('player', s); syncDamage(o, s); } } else if (shipObjs.player[def.id]) shipObjs.player[def.id].outer.visible = false;
  }
  document.body.classList.toggle('menu', phase === 'menu'); if (phase === 'menu') titleFleet();
  gridGroup.visible = showPlace;
  $('difficulty').style.display = net.on ? 'none' : '';
  $('teamMode').style.display = net.on ? '' : 'none'; $('teamMode').disabled = net.role !== 'host' || phase !== 'place';
  $('mode').disabled = net.on && (net.role !== 'host' || phase !== 'place');
  $('roomChip').style.display = net.on ? 'flex' : 'none'; $('roomCode').textContent = net.code;
  $('copyBtn').style.display = net.on && !net.started ? '' : 'none';
  $('againBtn').textContent = !net.on ? 'Play again' : net.role === 'host' ? 'Rematch' : 'The host starts the rematch'; $('againBtn').disabled = net.on && net.role !== 'host';
  status(); drawHover();
}
function status(){
  let text = '';
  const foe = net.on ? 'Opponent' : 'Enemy';
  if (phase === 'menu') text = 'Welcome aboard.';
  else if (phase === 'place'){
    const def = FLEET.find(d => d.id === selected);
    const n = net.players.length, here = `Room ${net.code}: ${n} of 4 captains aboard. `;
    if (net.on && !net.relay.connected()) text = 'Connecting to the relay…';
    else if (net.on && net.role === 'host' && n < 2) text = here + 'Share the code. You need at least 2 to start, and can place your fleet meanwhile.';
    else if (net.on && net.role === 'host' && !def) text = here + (canHostStart() ? 'Everyone is ready. Start when you like.' : 'Waiting for the others to place their fleets.');
    else if (net.meReady) text = here + 'Fleet ready. Waiting for the host to start.';
    else if (def) text = `Place your ${def.name} (${def.len} squares, ${horiz ? 'east-west' : 'north-south'})`;
    else text = net.on ? 'Fleet placed. Press Ready for battle.' : 'Fleet placed. Start the battle when you are ready.';
  } else if (phase === 'battle'){
    const extra = $('mode').value === 'salvo' && act !== 'move' ? ` (${shotsLeft} shot${shotsLeft === 1 ? '' : 's'} left)` : '';
    if (turn === 'player'){
      if (locked) text = 'Awaiting report…';
      else if (act === 'move'){ const def = FLEET.find(d => d.id === selected); text = def ? `Move your ${def.name}: choose its new position` : 'Choose a ship to move'; }
      else text = (act === 'air' ? 'Air strike: choose the square to bomb' : 'Your turn: choose a square on the radar') + extra;
    } else text = net.on && net.L ? (net.spectator ? 'Your fleet is gone. ' : '') + `${nameOf(actor())} has the initiative…` : `${foe} has the initiative…`;
  } else if (phase === 'over' && net.on && net.L && net.L.over && !net.L.over.includes(net.id)) text = `${winNames()} the battle.`;
  else if (phase === 'over') text = $('endTitle').textContent === 'Victory' ? 'Victory. The enemy fleet is on the seabed.' : 'Defeat. Your fleet has been sunk.';
  if (net.on && net.role === 'guest' && net.hostId && Date.now() - (net.seen.get(net.hostId) || Date.now()) > 13000 && phase !== 'menu') text = 'Lost contact with the host. Waiting for them to return…';
  $('statusText').textContent = text; $('logText').textContent = lastLog;
  $('status').classList.toggle('enemy', phase === 'battle' && turn === 'enemy');
}
const log = t => { lastLog = t; };

/* ---------- placing and moving on your own waters ---------- */
function anchorCells(i){
  const def = FLEET.find(d => d.id === selected); if (!def) return null;
  let [r, c] = rc(i);
  if (horiz) c = Math.min(c, N - def.len); else r = Math.min(r, N - def.len);
  return { def, cells: cellsFor(def.len, r, c, horiz) };
}
function drawHover(){
  if (!(placing() || moving())) return setHighlight(null);
  const groups = [], cur = moving() && player.ships.find(s => s.id === selected);
  if (cur) groups.push([cur.cells, 'cur']);
  if (hover >= 0){
    const a = anchorCells(hover);
    if (a) groups.push([a.cells, (cur ? moveOK(player, cur, a.cells) : canPlace(player, a.cells)) ? 'ok' : 'bad']);
  }
  setHighlight(groups);
}
function setHover(i){ if (i === hover) return; hover = i; drawHover(); }
function onOwnCell(i){
  if (placing()){
    const occupied = player.grid[i], a = anchorCells(i);
    if (a && canPlace(player, a.cells)){
      placeShip(player, a.def, a.cells, horiz); sfx.place();
      const next = FLEET.find(d => !player.ships.some(s => s.id === d.id)); selected = next ? next.id : null;
    } else if (occupied !== -1){ const ship = player.ships[occupied]; selected = ship.id; horiz = ship.horiz; removeShip(player, ship.id); }
    return refresh();
  }
  if (!moving()) return;
  const cur = player.ships.find(s => s.id === selected), a = anchorCells(i), occ = player.grid[i];
  if (cur && a && moveOK(player, cur, a.cells) && a.cells.join() !== cur.cells.join()) return doMove(cur, a.cells);
  if (occ !== -1){ selected = player.ships[occ].id; horiz = player.ships[occ].horiz; }
  refresh();
}
function rotate(){ if (!(placing() || moving())) return; horiz = !horiz; refresh(); }
const ray = new THREE.Raycaster(), sealevel = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hitPt = new THREE.Vector3();
function pick(ev){
  if (!(placing() || moving())) return -1;
  const r = canvas.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2((ev.clientX - r.left) / r.width * 2 - 1, -(ev.clientY - r.top) / r.height * 2 + 1), camera);
  if (!ray.ray.intersectPlane(sealevel, hitPt)) return -1;
  const c = Math.floor(hitPt.x / CELL + 5), row = Math.floor((hitPt.z - PZ) / CELL + 5);
  return c < 0 || c >= N || row < 0 || row >= N ? -1 : row * N + c;
}
const ptrs = new Map(); let downAt = null, pinch = 0;
canvas.addEventListener('pointerdown', e => { audio(); downAt = [e.clientX, e.clientY]; ptrs.set(e.pointerId, [e.clientX, e.clientY]); try { canvas.setPointerCapture(e.pointerId); } catch (x) {} if (photo) document.body.classList.remove('clean'); });
canvas.addEventListener('pointermove', e => {
  if (photo){
    const prev = ptrs.get(e.pointerId); if (!prev) return;
    if (ptrs.size === 1){ orbit.az -= (e.clientX - prev[0]) * .005; orbit.el = THREE.MathUtils.clamp(orbit.el + (e.clientY - prev[1]) * .004, .01, 1.45); }
    ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    if (ptrs.size === 2){ const [a, b] = [...ptrs.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) orbit.dist = THREE.MathUtils.clamp(orbit.dist * pinch / d, 14, 600); pinch = d; }
    return;
  }
  if (e.pointerType !== 'touch') setHover(pick(e));
});
const lift = e => { ptrs.delete(e.pointerId); pinch = 0; };
canvas.addEventListener('pointercancel', lift);
canvas.addEventListener('pointerup', e => {
  lift(e);
  if (photo || !downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 10) return;
  const i = pick(e); if (i >= 0){ hover = i; onOwnCell(i); }
});
canvas.addEventListener('wheel', e => { if (photo){ e.preventDefault(); orbit.dist = THREE.MathUtils.clamp(orbit.dist * Math.exp(e.deltaY * .001), 14, 600); } }, { passive: false });

/* ---------- photo mode ---------- */
function setPhoto(on){
  if (on === photo) return;
  photo = on; document.body.classList.toggle('photo', on); document.body.classList.remove('clean', 'cine');
  if (on){
    const live = Object.values(shipObjs.player).filter(o => o.outer.visible);
    orbit.t.copy(cam.view ? (live.length ? live[rand(live.length)].outer.position : new THREE.Vector3()) : cam.t).setY(5);
    const d = new THREE.Vector3().subVectors(camera.position, orbit.t);
    orbit.dist = THREE.MathUtils.clamp(d.length(), 20, 120); orbit.az = Math.atan2(d.x, d.z); orbit.el = THREE.MathUtils.clamp(Math.asin(d.y / d.length()), .04, 1.2);
  }
}
let subject = 0;
function nextSubject(){
  const live = Object.values(shipObjs.player).filter(o => o.outer.visible).map(o => [o.outer.position.clone().setY(3), o.L * 1.5]);
  if (!live.length) return;
  subject = (subject + 1) % live.length; orbit.t.copy(live[subject][0]); orbit.dist = live[subject][1]; orbit.el = .12;
}
function savePhoto(){
  // re-render at up to 4K wide for a print-quality grab
  const k = Math.min(3, 3840 / Math.max(innerWidth, innerHeight));
  renderer.setPixelRatio(k); if (composer){ composer.setPixelRatio(k); composer.setSize(innerWidth, innerHeight); } else renderer.setSize(innerWidth, innerHeight, false);
  sea.resize(innerWidth * k, innerHeight * k); renderer.shadowMap.needsUpdate = true; sea.reflect(scene, camera, true);
  if (finish) finish.uniforms.px.value.set(1 / (innerWidth * k), 1 / (innerHeight * k));
  smoke.mat.uniforms.uScale.value = flame.mat.uniforms.uScale.value = renderer.getDrawingBufferSize(new THREE.Vector2()).y / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  render();
  const a = document.createElement('a'); a.download = 'broadside-' + Date.now() + '.png'; a.href = canvas.toDataURL('image/png'); a.click();
  renderer.setPixelRatio(basePR * scalePR); resize();
}

/* =====================================================================
   Battle flow
   ===================================================================== */
function resetRound(){
  tasks = []; shells = []; torps = []; flights = []; emitters = []; smoke.clear(); flame.clear(); fx.clear();
  dyn.clear(); shipObjs = { player: {}, enemy: {} };
  player = newBoard(); enemy = newBoard(); if (!net.on) randomFleet(enemy);
  foeName = 'Enemy';
  phase = 'place'; turn = null; locked = true; act = 'fire'; selected = FLEET[0].id; horiz = true;
  turnNo = 0; foeTurnNo = 0; air = AIR_STRIKES; foeAir = AIR_STRIKES; streak = { me: 0, foe: 0 };
  inc = new Map(); netRound(); syncFoes();
  ai = { contacts: [], search: [], missAt: new Array(N * N).fill(-99) };
  shotsFired = 0; shotsHit = 0; shotsLeft = 1; hover = -1; lastLog = '';
  $('overlay').classList.remove('show'); $('endTitle').textContent = ''; document.body.classList.remove('cine');
  setView('fleet', 2.4); refresh();
}
const shotsFor = who => $('mode').value === 'salvo' ? (who === 'player' ? afloat(player) : FLEET.length - foeSunk.size) : 1;
function beginBattle(first){
  phase = 'battle'; selected = null; hover = -1; log('Battle stations. The enemy is beyond the horizon.');
  setView('battle', 3);
  startTurn(first);
}
function startTurn(who){
  if (phase !== 'battle') return;
  turn = who; act = 'fire'; selected = null;
  if (who === 'player'){
    turnNo++; shotsLeft = shotsFor('player');
    const fixed = repair(player, turnNo);
    if (fixed.length){ sfx.repair(); log(`Damage control: ${fixed.map(s => s.name).join(', ')} repaired.`); }
    locked = false; if (cam.view !== 'battle') setView('battle', 1.4);
  } else {
    locked = true; shotsLeft = shotsFor('enemy');
    if (!net.on){ foeTurnNo++; repair(enemy, foeTurnNo); after(1.1, aiAct); }
  }
  refresh();
}
function onStart(){
  if (phase !== 'place' || player.ships.length !== FLEET.length) return;
  audio();
  if (!net.on) return beginBattle('player');
  if (net.role === 'host') return hostStart();
  net.meReady = true; selected = null; tick(); refresh();
}
// the defending side resolves an attack on its own board
function defend(b, i, kind, who, stamp){
  const res = strike(b, i, kind === 'bomb' ? 2 : 1, stamp), o = { r: res.result, win: !!res.win, ref: res };
  if (res.result === 'sunk') o.ship = { id: res.ship.id, cells: res.ship.cells, horiz: res.ship.horiz };
  if (res.result === 'miss'){
    if (++streak[who] >= SCAN_AT){
      streak[who] = 0;
      const occ = []; b.grid.forEach((s, k) => { if (s !== -1) occ.push(k); });
      if (occ.length) o.scan = occ[rand(occ.length)];
    }
  } else streak[who] = 0;
  return o;
}

/* ---------- your attacks: out past the horizon, reported by radar ---------- */
function onRadar(i){
  if (!canAim()) return;
  audio(); attack(i, act === 'air' ? 'bomb' : 'shell');
}
function attack(i, kind){
  locked = true; if (kind === 'bomb') air--;
  const live = player.ships.filter(s => !s.sunk && s.id !== 'carrier'), ship = live.length ? live[rand(live.length)] : player.ships.find(s => !s.sunk);
  let wait = 2.1; if (ship){ const o = shipObj('player', ship.id); lookTo(o.outer.position.x, o.outer.position.z); }
  if (kind === 'bomb'){
    flyover(new THREE.Vector3(rnd(-30, 30), 34, 330), new THREE.Vector3(rnd(-60, 60), 60, -900), 4.2, null); wait = 3.6;
    log(`Strike aircraft away for ${coord(i)}.`);
  } else if (ship && ship.id === 'submarine'){
    const o = shipObj('player', ship.id), from = shipPoint(o, o.L * .5);
    torpedo(from, new THREE.Vector3(from.x + rnd(-30, 30), 0, from.z - 380), 3.2, () => {}); sfx.torpedo(); wait = 3;
    log(`Torpedoes running for ${coord(i)}.`);
  } else {
    const o = ship ? shipObj('player', ship.id) : null, from = o ? shipPoint(o, 0, o.ud.deck + 2) : new THREE.Vector3(0, 6, 0);
    const to = new THREE.Vector3(from.x + (i % N - 4.5) * 14, 30, from.z - 620);
    const aim = to.clone().sub(from).normalize(), guns = o ? (o.ud.mounts || [[0, 2]]).map(m => shipPoint(o, m[0], m[1]).addScaledVector(aim, o.B * .55)) : [from]; // every main turret fires, a heartbeat apart
    guns.forEach((g, k) => after(k * .11, () => { muzzle(g, aim, o ? Math.min(1.35, .55 + o.B * .13) : 1); if (k % 2 === 0) launch(g, to.clone().add(new THREE.Vector3((k - 1.5) * 9, 0, 0)), 2.3, 60, () => {}); }));
    sfx.gun(); cam.shake = Math.max(cam.shake, .35);
    log(`Salvo fired at ${coord(i)}.`);
  }
  if (net.on){
    net.pending = { n: net.acc, k: kind, to: foes[tgt].id, i, arrived: false, run: null, sentAt: Date.now() }; sendAct();
  }
  after(wait, () => {
    if (net.on){ const p = net.pending; if (p){ p.arrived = true; if (p.run) p.run(); } }
    else report(i, kind, defend(enemy, i, kind, 'me', foeTurnNo));
  });
  refresh();
}
function blip(i){ const el = radarEls[i]; el.classList.remove('ping'); void el.offsetWidth; el.classList.add('ping'); setTimeout(() => el.classList.remove('ping'), 2700); }
function report(i, kind, o, f = foes[tgt], then = null){
  shotsFired++;
  const what = kind === 'bomb' ? 'Bombs' : 'Shells';
  if (o.r === 'miss'){ f.marks.set(i, { k: 'miss', t: turnNo }); sfx.blank(); log(`${what} at ${coord(i)}: no contact.`); }
  else {
    shotsHit++; sfx.ping(); blip(i);
    const far = cellPos('enemy', i, 14); glow(far, 90, .9); glow(far, 150, 1.6, 1.2, .5, .2); // a glow on the horizon
    after(1.6, () => boom(.1, 220, 2));
    if (o.r === 'hit'){ f.marks.set(i, { k: 'hit', t: turnNo }); log(`${what} at ${coord(i)}: radar shows a hit${kind === 'bomb' ? ', double damage' : ''}.`); }
  }
  if (Number.isInteger(o.scan) && o.scan >= 0 && o.scan < N * N){
    f.marks.set(o.scan, { k: 'scan', t: turnNo }); blip(o.scan); after(.5, () => sfx.scan());
    lastLog += ` Radar sweep found a contact at ${coord(o.scan)}.`;
  }
  const next = then || (() => {
    if (o.win) return endGame(true);
    if (kind === 'bomb' || --shotsLeft <= 0) startTurn('enemy'); else { locked = false; refresh(); }
  });
  if (o.r === 'sunk' && o.ship){
    const def = FLEET.find(d => d.id === o.ship.id) || FLEET[0];
    let cells = Array.isArray(o.ship.cells) ? o.ship.cells.filter(k => Number.isInteger(k) && k >= 0 && k < N * N) : []; if (!cells.length) cells = [i];
    f.sunk.add(def.id); cells.forEach(k => f.marks.set(k, { k: 'sunk', t: turnNo }));
    log(`${f.id === 'ai' ? 'Enemy' : f.name + "'s"} ${def.name} destroyed.`); refresh();
    const obj = showShip('enemy', { id: def.id, len: cells.length, cells, horiz: !!o.ship.horiz }, f.id + ':' + def.id);
    return sinkShip(obj, cells.indexOf(i) < 0 ? 0 : (cells.indexOf(i) - (cells.length - 1) / 2) * CELL * (o.ship.horiz ? 1 : -1), next);
  }
  refresh(); after(.9, next);
}
function sinkShip(o, lx, done){
  sfx.sunk(); breakShip(o, lx);
  const at = (x, y = 3) => shipPoint(o, x, y);
  explode(at(o.breakX, 4), 2.2); glow(at(o.breakX, 5), 40, .5);
  for (let k = 0; k < 5; k++) after(.35 + k * .55, () => { explode(at(o.breakX + rnd(-.3, .3) * o.L, rnd(2, 5)), rnd(1.1, 1.9)); if (k % 2) boom(.4, 900, 1.2); });
  for (const s of [-1, 1]){ const e = addEmitter(new THREE.Vector3(), 1.5, true, 9); e.follow = { o, lx: o.breakX + s * 2.5, ly: 2.5, lz: 0 }; e.wreck = true; }
  const slick = addEmitter(at(o.breakX, .8), 1.1, true, 26); slick.pos.y = .8; // burning oil where she went down
  addEmitter(at(0, 1.5), 1.7, false, 40);
  splash(at(o.breakX, 0), 1.6);
  sinkCam(o, done);
}

/* ---------- incoming fire: this is the part of the battle you can see ---------- */
function incoming(i, kind, o, done){
  const to = cellPos('player', i, 0); to.y = waveHeight(to.x, to.z) + 1.5; lookTo(to.x, to.z);
  if (kind === 'bomb'){
    const a = new THREE.Vector3(to.x + rnd(-40, 40), 46, -760), b = new THREE.Vector3(to.x * 2 - a.x, 40, 420);
    const tHit = (to.z - a.z) / (b.z - a.z);
    flyover(a, b, 5.2, { at: tHit - .11, fn: p => { for (const s of [-1.5, 1.5]) launch(p.clone().add(new THREE.Vector3(s, -1, 0)), to.clone().add(new THREE.Vector3(s, 0, 0)), .62, 0, s > 0 ? () => impact(i, kind, o, done) : () => {}, true); } });
    log('Enemy aircraft inbound!');
  } else if (kind === 'torp'){
    const a = new THREE.Vector3(to.x + rnd(-60, 60), 0, to.z - 330);
    torpedo(a, to, 3.4, () => impact(i, kind, o, done)); sfx.torpedo(); log('Torpedo wake sighted!');
  } else {
    const from = new THREE.Vector3(rnd(-160, 160), 12, -700);
    glow(from, 70, .35); glow(from, 130, .7, 1.3, .6, .25); sfx.gunFar();
    launch(from, to, 2.5, 70, () => impact(i, kind, o, done));
  }
  refresh();
}
function impact(i, kind, o, done){
  if (phase !== 'battle') return;
  const big = kind === 'shell' ? 1 : 1.7, p = cellPos('player', i, 0), res = o.ref;
  inc.set(i, { k: o.r === 'miss' ? 'miss' : 'hit', t: turnNo });
  if (o.r === 'miss'){
    splash(p, big); sfx.splash(); log(`${foeName} ${kind === 'bomb' ? 'bombs' : kind === 'torp' ? 'torpedo' : 'shells'} fell at ${coord(i)}: miss.`);
    if (Number.isInteger(o.scan)) lastLog += ' Their radar has a fix on one of your ships.';
    refresh(); return after(.8, done);
  }
  const obj = shipObj('player', res.ship.id), hit = p.clone().setY(obj.rig.position.y + obj.ud.deck + .4);
  { const dx = hit.x - obj.outer.position.x, dz = hit.z - obj.outer.position.z, c = Math.cos(obj.outer.rotation.y), s = Math.sin(obj.outer.rotation.y), h = obj.ud.shared.hits.value; obj.nh = ((obj.nh ?? -1) + 1) % 6; h[obj.nh].set(dx * c - dz * s, obj.ud.deck * .7, dx * s + dz * c, rnd(1.0, 1.5) * (kind === 'shell' ? 1 : 1.35)); }
  explode(hit, 1.1 * big); if (kind === 'torp') splash(p, 1.5);
  cam.shake = Math.max(cam.shake, kind === 'shell' ? .7 : 1); const v = $('vignette'); v.classList.add('on'); setTimeout(() => v.classList.remove('on'), 140);
  if (o.r === 'hit'){ sfx.hit(); log(`${net.on ? foeName + ' hit your ' + res.ship.name : 'Your ' + res.ship.name + ' is hit'} at ${coord(i)}${kind === 'bomb' ? ' with bombs, double damage' : ''}. Move her or she will be hit again.`); refresh(); return after(1, done); }
  log(`Your ${res.ship.name} has been sunk.`);
  const cells = res.ship.cells, lx = (cells.indexOf(i) - (cells.length - 1) / 2) * CELL * (res.ship.horiz ? 1 : -1);
  for (const e of obj.fires) e.ttl = 0; obj.fires = [];
  refresh(); sinkShip(obj, lx, done);
}
function afterIncoming(o, wholeTurn){
  if (phase !== 'battle') return;
  if (o && o.win) return endGame(false);
  if (wholeTurn || --shotsLeft <= 0) startTurn('player'); else { refresh(); if (!net.on) after(.6, aiAct); }
}

/* ---------- moving a ship costs the turn ---------- */
function setAct(a){
  if (phase !== 'battle' || turn !== 'player' || locked) return;
  act = a; selected = null; hover = -1;
  if (a === 'move'){ const s = player.ships.find(x => !x.sunk && x.hp < x.len) || player.ships.find(x => !x.sunk); if (s){ selected = s.id; horiz = s.horiz; } setView('fleet', 1.2); }
  else if (cam.view !== 'battle') setView('battle', 1.2);
  refresh();
}
function doMove(ship, cells){
  ship.cells = cells; ship.horiz = horiz; regrid(player); sfx.place();
  locked = true; act = 'fire'; selected = null; hover = -1; log(`${ship.name} under way to ${coord(cells[0])}.`);
  refresh(); setView('battle', 1.6);
  if (net.on){
    const rec = { t: 'res', n: net.acc, a: net.id, d: null, k: 'pass', i: 0, r: 'pass' }; accept(rec); send(rec);
  } else after(1.4, () => startTurn('enemy'));
}

function endGame(won){
  phase = 'over'; turn = null; locked = true;
  if (won) stats.w++; else stats.l++;
  try { localStorage.setItem('broadside-stats', JSON.stringify(stats)); } catch (e) {}
  $('endTitle').textContent = won ? 'Victory' : 'Defeat';
  $('endText').textContent = won ? 'Radar is clear. The enemy fleet is gone.' : 'Your last ship has gone down.';
  $('stAcc').textContent = (shotsFired ? Math.round(100 * shotsHit / shotsFired) : 0) + '%';
  $('stShots').textContent = shotsFired; $('stRecord').textContent = stats.w + '–' + stats.l;
  after(1, () => (won ? sfx.win : sfx.lose)());
  after(3, () => { $('overlay').classList.add('show'); $('againBtn').focus(); });
  refresh();
}

/* ---------- computer opponent: hunts by contact, pursues ships that slip away, manoeuvres under fire ---------- */
function aiAct(){
  if (phase !== 'battle' || turn !== 'enemy') return;
  const skill = { easy: 0, medium: 1, hard: 2 }[$('difficulty').value];
  // manoeuvre a ship that has just been hit
  const hurt = enemy.ships.find(s => !s.sunk && s.lastHit === foeTurnNo - 1 && s.hp < s.len);
  if (hurt && skill > 0 && Math.random() < (skill === 2 ? .6 : .3) && shotsLeft === shotsFor('enemy')){
    const opts = [];
    for (let h = 0; h < 2; h++) for (let r = 0; r < N; r++) for (let c = 0; c < N; c++){ const cells = cellsFor(hurt.len, r, c, !!h); if (moveOK(enemy, hurt, cells) && cells.join() !== hurt.cells.join()) opts.push([cells, !!h]); }
    if (opts.length){
      const [cells, h] = opts[rand(opts.length)]; hurt.cells = cells; hurt.horiz = h; regrid(enemy);
      log('Enemy guns are silent. They may be manoeuvring.'); refresh();
      return after(1.6, () => afterIncoming(null, true));
    }
  }
  let i, kind = 'shell';
  if (ai.contacts.length) i = skill === 0 && Math.random() < .35 ? rand(N * N) : ai.contacts[ai.contacts.length - 1];
  else if (ai.search.length && skill > 0) i = ai.search.pop();
  else {
    let pool = []; for (let k = 0; k < N * N; k++) if (foeTurnNo - ai.missAt[k] > 7) pool.push(k);
    if (skill > 0){ const par = pool.filter(k => { const [r, c] = rc(k); return (r + c) % 2 === 0; }); if (par.length) pool = par; }
    i = pool.length ? pool[rand(pool.length)] : rand(N * N);
  }
  if (foeAir > 0 && ai.contacts.includes(i) && Math.random() < (skill === 2 ? .7 : skill === 1 ? .4 : .15)){ kind = 'bomb'; foeAir--; }
  const o = defend(player, i, kind, 'foe', turnNo);
  if (o.r === 'miss'){
    ai.missAt[i] = foeTurnNo;
    if (ai.contacts.includes(i)){ // she has moved: search the squares she could have reached
      ai.contacts = ai.contacts.filter(c => c !== i);
      const [r, c] = rc(i), near = [];
      for (let dr = -MOVE_RANGE; dr <= MOVE_RANGE; dr++) for (let dc = -MOVE_RANGE; dc <= MOVE_RANGE; dc++){ const rr = r + dr, cc = c + dc; if ((dr || dc) && rr >= 0 && cc >= 0 && rr < N && cc < N) near.push(rr * N + cc); }
      near.sort(() => Math.random() - .5); ai.search = near.slice(0, skill === 2 ? 14 : 7);
    }
  } else if (o.r === 'hit'){ if (!ai.contacts.includes(i)) ai.contacts.push(i); ai.search = []; }
  else if (o.r === 'sunk') ai.contacts = ai.contacts.filter(c => !o.ship.cells.includes(c));
  if (Number.isInteger(o.scan) && !ai.contacts.includes(o.scan)) ai.contacts.push(o.scan);
  const vis = kind === 'shell' && !foeSunk.has('submarine') && Math.random() < .28 ? 'torp' : kind;
  incoming(i, vis, o, () => afterIncoming(o, kind === 'bomb'));
}

/* =====================================================================
   Online play: 2 to 4 captains in one room, free-for-all, one turn at a time.
   Every fleet stays on its owner's device. Each completed action is one numbered
   public record, written by the defender (or by the mover for a manoeuvre), and
   every device applies the records in order, so all of them agree whose turn it is.
   ===================================================================== */
const send = obj => net.relay && net.relay.send({ ...obj, g: net.gen });
const nameOf = id => id === net.id ? 'You' : (foeById(id) || { name: 'A captain' }).name;
const inRoom = () => net.players.some(p => p.id === net.id);
const actor = () => net.order[net.L.idx];
// teams: odd seats against even seats. In a free-for-all every captain is their own side.
const teamsOn = () => net.on && $('teamMode').value === 'teams';
const teamOf = id => { const p = net.players.find(q => q.id === id); return teamsOn() && p ? 'side' + (p.seat % 2) : id; };
const winNames = () => { const w = net.L.over.map(nameOf); return w.length > 1 ? w.slice(0, -1).join(', ') + ' and ' + w[w.length - 1] + ' win' : (w[0] || 'Nobody') + (w[0] === 'You' ? ' win' : ' wins'); };
const settled = () => new Set(aliveIds().map(teamOf)).size <= 1;
const canHostStart = () => net.players.length >= 2 && net.players.every(p => p.id === net.id || net.ready.get(p.id));
function netRound(){ Object.assign(net, { started: false, order: [], meReady: false, ready: new Map(), acc: 0, hist: new Map(), future: new Map(), mine: new Map(), pending: null, queue: [], busy: false, L: null, spectator: false, softOut: false, myTurnSeq: -1 }); }
function syncFoes(){
  foes = net.on ? net.players.filter(p => p.id !== net.id).map(p => mkFoe(p.id, 'Captain ' + p.seat)) : [mkFoe('ai', 'Enemy')];
  if (!foes.length) foes = [mkFoe('none', 'Opponent')];
  foes.forEach(f => { f.ally = net.on && teamOf(f.id) === teamOf(net.id); });
  selectFoe(Math.max(0, foes.findIndex(f => !f.ally)));
}
function leaveRoom(){
  if (net.relay){ send({ t: 'bye' }); const r = net.relay; setTimeout(() => r.close(), 150); }
  Object.assign(net, { on: false, role: null, code: '', relay: null, hostId: null, gen: 0, players: [] }); netRound();
  try { const u = new URL(location.href); u.searchParams.delete('room'); history.replaceState(null, '', u); } catch (e) {}
}
function openRoom(role, code){
  leaveRoom();
  Object.assign(net, { on: true, role, code, gen: 0, joinT0: Date.now(), seen: new Map() });
  net.relay = createRelay(code, onNet, () => { if (net.role === 'guest' && !inRoom()) send({ t: 'hello' }); status(); });
  net.id = net.relay.id;
  if (role === 'host'){ net.hostId = net.id; net.players = [{ id: net.id, seat: 1 }]; }
}
const roster = () => send({ t: 'roster', players: net.players, started: net.started, order: net.order, mode: $('mode').value, teams: $('teamMode').value === 'teams' });
function hostStart(){
  if (!canHostStart() || player.ships.length !== FLEET.length) return;
  const mix = a => a.sort(() => Math.random() - .5);
  if (teamsOn()){ // the two sides alternate turns
    const s = [mix(net.players.filter(p => p.seat % 2 === 1).map(p => p.id)), mix(net.players.filter(p => p.seat % 2 === 0).map(p => p.id))];
    if (Math.random() < .5) s.reverse();
    net.order = []; for (let k = 0; k < 2; k++) for (const side of s) if (side[k]) net.order.push(side[k]);
  } else net.order = mix(net.players.map(p => p.id));
  net.started = true; net.meReady = true;
  roster(); beginNet();
}
function beginNet(){
  phase = 'battle'; selected = null; hover = -1; syncFoes();
  net.L = { idx: 0, shots: 1, seq: 0, over: null, out: new Set(), sunk: new Map(net.order.map(id => [id, new Set()])), streak: new Map() };
  net.L.shots = shotsL();
  log(`Battle stations. ${net.order.length} fleets, ${teamsOn() ? 'odd seats against even' : 'every captain for themselves'}.`);
  setView('battle', 3); turnUI();
}
const shotsL = () => $('mode').value === 'salvo' ? Math.max(1, FLEET.length - net.L.sunk.get(actor()).size) : 1;
const aliveIds = () => net.order.filter(id => !net.L.out.has(id));
function nextTurn(){
  const L = net.L, alive = aliveIds();
  if (settled()){ const side = teamOf(alive[0] || net.order[L.idx]); L.over = net.order.filter(id => teamOf(id) === side); return; }
  do { L.idx = (L.idx + 1) % net.order.length; } while (L.out.has(net.order[L.idx]));
  L.shots = shotsL(); L.seq++;
}
// the part of a record that every device must agree on
function logic(rec){
  const L = net.L;
  if (rec.r === 'drop'){ const was = actor(); L.out.add(rec.d); if (was === rec.d || settled()) nextTurn(); return; }
  if (rec.r === 'pass') return nextTurn();
  L.streak.set(rec.a, rec.r === 'miss' && !Number.isInteger(rec.scan) ? (L.streak.get(rec.a) || 0) + 1 : 0);
  if (rec.r === 'sunk' && rec.ship && L.sunk.has(rec.d)) L.sunk.get(rec.d).add(rec.ship.id);
  if (rec.elim) L.out.add(rec.d);
  if (settled() || rec.k === 'bomb' || --L.shots <= 0) nextTurn();
}
function accept(rec){
  if (!net.L || rec.n !== net.acc) return;
  net.hist.set(rec.n, rec); net.acc++;
  if (rec.r === 'drop' && net.pending && net.pending.n === rec.n){ if (net.pending.k === 'bomb') air++; net.pending = null; }
  logic(rec); net.queue.push(rec); pump();
  const f = net.future.get(net.acc); if (f){ net.future.delete(net.acc); tryAccept(f.rec, f.from); }
}
function tryAccept(m, from){
  if (!net.L || net.L.over) return;
  const n = m.n | 0;
  if (n !== net.acc){ if (n > net.acc && n < net.acc + 60) net.future.set(n, { rec: m, from }); return; }
  const a = actor(), i = m.i | 0, rec = { t: 'res', n, r: m.r };
  if (m.r === 'drop'){ if (from !== net.hostId || !net.order.includes(m.d) || net.L.out.has(m.d)) return; rec.d = m.d; }
  else if (m.r === 'pass'){ if (from !== a) return; Object.assign(rec, { a, d: null, k: 'pass', i: 0 }); }
  else {
    if (!['miss', 'hit', 'sunk'].includes(m.r) || !['shell', 'bomb'].includes(m.k) || from !== m.d || m.a !== a || m.d === a || teamOf(m.d) === teamOf(a) || !net.order.includes(m.d) || net.L.out.has(m.d) || i < 0 || i >= N * N) return;
    Object.assign(rec, { a, d: m.d, k: m.k, i, elim: !!m.elim });
    if (m.r === 'sunk' && m.ship && FLEET.some(d => d.id === m.ship.id)) rec.ship = { id: m.ship.id, cells: Array.isArray(m.ship.cells) ? m.ship.cells.slice(0, 5) : [], horiz: !!m.ship.horiz };
    if (Number.isInteger(m.scan) && m.scan >= 0 && m.scan < N * N) rec.scan = m.scan;
  }
  accept(rec);
}
// show the records one at a time; the turn passes on screen when the last one has played out
function pump(){
  if (net.busy) return;
  if (!net.queue.length) return turnUI();
  net.busy = true; const gen = net.gen;
  present(net.queue.shift(), () => { if (gen !== net.gen) return; net.busy = false; pump(); });
}
function present(rec, cb){
  const f = foeById(rec.d);
  if (rec.r === 'drop'){ if (f) f.out = true; log(`${nameOf(rec.d)} has left the battle.`); refresh(); return after(.6, cb); }
  if (rec.r === 'pass'){
    if (rec.a === net.id) return after(1.3, cb);
    log(`${nameOf(rec.a)} holds fire. They may be manoeuvring.`); refresh(); return after(1, cb);
  }
  const o = { r: rec.r, win: false, ship: rec.ship, scan: rec.scan };
  if (rec.a === net.id){ // my shot: wait for the shells to land, then read the radar
    const run = () => { net.pending = null; if (rec.elim && f) f.out = true; report(rec.i, rec.k, o, f || foes[tgt], () => { if (rec.elim && f) log(`${f.name}'s fleet is finished.`); cb(); }); };
    const p = net.pending; if (p && p.n === rec.n && !p.arrived) p.run = run; else run();
    return;
  }
  if (rec.d === net.id){ // I am the target
    o.ref = net.mine.get(rec.n); foeName = nameOf(rec.a);
    const a = foeById(rec.a), vis = rec.k === 'shell' && !(a && a.sunk.has('submarine')) && Math.random() < .28 ? 'torp' : rec.k;
    return incoming(rec.i, vis, o, cb);
  }
  // someone else's fight: the result is public, so it goes on that captain's scope
  if (f){
    if (rec.r === 'sunk' && rec.ship){ f.sunk.add(rec.ship.id); rec.ship.cells.forEach(k => { if (Number.isInteger(k) && k >= 0 && k < N * N) f.marks.set(k, { k: 'sunk', t: turnNo }); }); }
    else f.marks.set(rec.i, { k: rec.r === 'miss' ? 'miss' : 'hit', t: turnNo });
    if (rec.elim) f.out = true;
  }
  log(`${nameOf(rec.a)} fired on ${nameOf(rec.d)} at ${coord(rec.i)}: ${rec.r === 'miss' ? 'miss' : rec.r === 'hit' ? 'hit' : 'ship sunk'}.` + (rec.elim ? ` ${nameOf(rec.d)} is out.` : ''));
  if (rec.r !== 'miss'){ const far = cellPos('enemy', rec.i, 14); glow(far, 90, .9); after(1.2, () => boom(.08, 200, 1.6)); }
  refresh(); after(1, cb);
}
function turnUI(){
  const L = net.L; if (!L) return;
  foes.forEach(f => { if (L.out.has(f.id)) f.out = true; });
  if (foes[tgt].out || foes[tgt].ally){ const k = foes.findIndex(f => !f.out && !f.ally); if (k >= 0) selectFoe(k); }
  if (L.over){
    if (phase !== 'over'){
      $('overlay').classList.remove('show');
      if (L.over.includes(net.id)) endGame(true);
      else if (!net.spectator || net.softOut) endGame(false);
      else { phase = 'over'; turn = null; locked = true; }
      log(`${winNames()} the battle.`);
    }
    return refresh();
  }
  if (L.out.has(net.id)){
    if (!net.spectator){
      net.spectator = true; net.softOut = aliveIds().some(id => teamOf(id) === teamOf(net.id)); // an ally is still fighting for you
      if (!net.softOut){ stats.l++; try { localStorage.setItem('broadside-stats', JSON.stringify(stats)); } catch (e) {} }
      $('endTitle').textContent = net.softOut ? 'Fleet lost' : 'Defeat'; $('endText').textContent = net.softOut ? 'Your last ship has gone down, but your ally fights on. Close this to keep watching the radar.' : 'Your last ship has gone down. The battle goes on without you; close this to keep watching the radar.';
      $('stAcc').textContent = (shotsFired ? Math.round(100 * shotsHit / shotsFired) : 0) + '%'; $('stShots').textContent = shotsFired; $('stRecord').textContent = stats.w + '–' + stats.l;
      after(2.5, () => $('overlay').classList.add('show'));
    }
    turn = 'enemy'; locked = true; return refresh();
  }
  if (actor() === net.id){
    turn = 'player';
    if (net.myTurnSeq !== L.seq){
      net.myTurnSeq = L.seq; turnNo++; act = 'fire'; selected = null;
      const fixed = repair(player, turnNo); if (fixed.length){ sfx.repair(); log(`Damage control: ${fixed.map(s => s.name).join(', ')} repaired.`); }
      tone(660, 880, .25, 0, 'triangle', .05);
    }
    shotsLeft = L.shots; locked = !!net.pending;
    if (cam.view !== 'battle' && act !== 'move') setView('battle', 1.4);
  } else { turn = 'enemy'; locked = true; }
  refresh();
}
const sendAct = () => { const p = net.pending; if (p){ p.sentAt = Date.now(); send({ t: 'act', n: p.n, k: p.k, to: p.to, i: p.i }); } };
function onNet(m){
  const now = Date.now(), from = m._s;
  if (m.t === 'hello'){
    if (net.role !== 'host') return;
    if (!net.started && net.players.length < 4 && !net.players.some(p => p.id === from)){
      let seat = 1; while (net.players.some(p => p.seat === seat)) seat++;
      net.players.push({ id: from, seat }); net.seen.set(from, now); syncFoes(); refresh();
    }
    return roster();
  }
  if (m.t === 'roster'){
    if (net.role !== 'guest' || (net.hostId && from !== net.hostId) || !Array.isArray(m.players)) return;
    const players = m.players.slice(0, 4).filter(p => p && typeof p.id === 'string').map(p => ({ id: p.id, seat: Math.min(4, Math.max(1, p.seat | 0)) }));
    if (!players.length || players[0].id !== from) return;
    if (!players.some(p => p.id === net.id)){
      if (!net.hostId && (m.started || players.length >= 4)){ const code = net.code; leaveRoom(); showMenu(m.started ? `Room ${code} has already started its battle.` : `Room ${code} is full.`); }
      else if (net.hostId && !net.started){ const code = net.code; leaveRoom(); showMenu(`You were removed from room ${code} after losing contact.`); }
      return;
    }
    net.seen.set(from, now);
    const g = m.g | 0, mode = m.mode === 'salvo' ? 'salvo' : 'classic', tm = m.teams ? 'teams' : 'ffa';
    if (!net.hostId || g > net.gen){
      const first = !net.hostId; net.hostId = from; net.gen = g; net.players = players; $('mode').value = mode; $('teamMode').value = tm;
      $('menu').classList.remove('show'); resetRound(); if (!first) log('The host called a rematch.');
    }
    if (g < net.gen) return;
    if (!net.started && phase === 'place'){
      $('mode').value = mode;
      if (JSON.stringify(players) !== JSON.stringify(net.players) || $('teamMode').value !== tm){ $('teamMode').value = tm; net.players = players; syncFoes(); refresh(); }
      const order = Array.isArray(m.order) ? m.order.filter(id => players.some(p => p.id === id)) : [];
      if (m.started && order.length === players.length && player.ships.length === FLEET.length){ net.started = true; net.order = order; beginNet(); }
    }
    return;
  }
  if (!net.players.some(p => p.id === from) || from === net.id) return;
  net.seen.set(from, now);
  if (m.t === 'bye'){
    if (net.role === 'host'){
      if (!net.started){ net.players = net.players.filter(p => p.id !== from); net.ready.delete(from); syncFoes(); refresh(); roster(); }
      else dropPlayer(from);
    }
    return;
  }
  if ((m.g | 0) !== net.gen) return;
  if (m.t === 'ping'){
    const was = net.ready.get(from); net.ready.set(from, !!m.ready); if (was !== !!m.ready) refresh();
    const n = m.n | 0; if (net.L && n < net.acc && net.hist.has(n)) send(net.hist.get(n)); // help a device that missed a record
  }
  else if (m.t === 'act'){
    if (!net.L || net.L.over) return;
    const n = m.n | 0, i = m.i | 0, k = m.k === 'bomb' ? 'bomb' : 'shell';
    if (net.hist.has(n)){ const h = net.hist.get(n); if (h.a === from) send(h); return; }
    if (n !== net.acc || from !== actor() || m.to !== net.id || teamOf(from) === teamOf(net.id) || net.L.out.has(net.id) || i < 0 || i >= N * N) return;
    const res = strike(player, i, k === 'bomb' ? 2 : 1, turnNo), rec = { t: 'res', n, a: from, d: net.id, k, i, r: res.result, elim: player.ships.every(s => s.sunk) };
    if (res.result === 'sunk') rec.ship = { id: res.ship.id, cells: res.ship.cells, horiz: res.ship.horiz };
    if (res.result === 'miss' && (net.L.streak.get(from) || 0) + 1 >= SCAN_AT){
      const occ = []; player.grid.forEach((s, c) => { if (s !== -1) occ.push(c); }); if (occ.length) rec.scan = occ[rand(occ.length)];
    }
    net.mine.set(n, res); accept(rec); send(rec);
  }
  else if (m.t === 'res') tryAccept(m, from);
}
function dropPlayer(id){
  if (!net.L || net.L.over || net.L.out.has(id)) return;
  const rec = { t: 'res', n: net.acc, r: 'drop', d: id }; accept(rec); send(rec);
}
function tick(){
  if (!net.on) return;
  const now = Date.now();
  if (!inRoom()){
    if (now - net.joinT0 > 25000){ const code = net.code; leaveRoom(); showMenu(`No game found for room ${code}. Check the code and that the host is still waiting.`); return; }
    send({ t: 'hello' }); return status();
  }
  send({ t: 'ping', ready: net.meReady || (net.role === 'host' && net.started), n: net.acc });
  if (net.role === 'host'){
    for (const p of net.players.slice()){
      if (p.id === net.id) continue;
      const quiet = now - (net.seen.get(p.id) || now);
      if (!net.started && quiet > 16000){ net.players = net.players.filter(q => q.id !== p.id); net.ready.delete(p.id); syncFoes(); refresh(); }
      else if (net.started && quiet > 30000) dropPlayer(p.id);
    }
    roster();
  }
  const p = net.pending; if (p && p.n === net.acc && now - p.sentAt > 2000) sendAct();
  status();
}
setInterval(tick, 1500);
addEventListener('pagehide', () => { if (net.relay) send({ t: 'bye' }); });

/* =====================================================================
   Menu and controls
   ===================================================================== */
function showMenu(err = ''){
  phase = 'menu'; turn = null; locked = true; $('menuErr').textContent = err; $('overlay').classList.remove('show'); $('menu').classList.add('show');
  tasks = []; shells = []; torps = []; flights = []; emitters = []; smoke.clear(); flame.clear(); fx.clear(); dyn.clear(); shipObjs = { player: {}, enemy: {} }; player = newBoard(); randomFleet(player);
  document.body.classList.remove('cine'); setView('intro', 2); refresh();
}
function inviteLink(){ const u = new URL(location.href); u.searchParams.set('room', net.code); return u.toString(); }
function host(){ audio(); openRoom('host', makeCode()); $('menu').classList.remove('show'); resetRound(); }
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
  try { await navigator.clipboard.writeText(link); $('copyBtn').textContent = 'Link copied'; } catch (e) { log(link); status(); }
  setTimeout(() => $('copyBtn').textContent = 'Copy invite link', 1800);
});
$('rotateBtn').addEventListener('click', rotate);
$('randomBtn').addEventListener('click', () => { if (!placing()) return; randomFleet(player); selected = null; sfx.place(); refresh(); });
$('clearBtn').addEventListener('click', () => { if (!placing()) return; player = newBoard(); selected = FLEET[0].id; refresh(); });
$('cancelBtn').addEventListener('click', () => setAct('fire'));
$('startBtn').addEventListener('click', onStart);
$('fireBtn').addEventListener('click', () => setAct('fire'));
$('airBtn').addEventListener('click', () => setAct(act === 'air' ? 'fire' : 'air'));
$('moveBtn').addEventListener('click', () => setAct(act === 'move' ? 'fire' : 'move'));
$('againBtn').addEventListener('click', () => { if (!net.on) return resetRound(); if (net.role !== 'host') return; net.gen++; resetRound(); roster(); });
$('viewBtn').addEventListener('click', () => { $('overlay').classList.remove('show'); setPhoto(true); });
$('teamMode').addEventListener('change', () => { if (net.on && net.role === 'host' && phase === 'place'){ syncFoes(); roster(); refresh(); } });
$('mode').addEventListener('change', () => { if (net.on){ if (net.role === 'host') roster(); } else if (phase === 'battle') resetRound(); refresh(); });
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
$('photoBtn').addEventListener('click', () => setPhoto(true));
$('photoExit').addEventListener('click', () => setPhoto(false));
$('shotBtn').addEventListener('click', savePhoto);
$('cleanBtn').addEventListener('click', () => document.body.classList.add('clean'));
$('subjectBtn').addEventListener('click', nextSubject);
document.addEventListener('keydown', e => {
  if (['SELECT', 'INPUT'].includes(e.target.tagName)) return;
  if (e.key === 'r' || e.key === 'R') rotate();
  if ((e.key === 'p' || e.key === 'P') && phase !== 'menu') setPhoto(!photo);
  if (e.key === 'Escape'){ if (photo) setPhoto(false); else if (moving()) setAct('fire'); else $('overlay').classList.remove('show'); }
});

/* ---------- boot ---------- */
buildGrid($('playerMini'), miniEls, onOwnCell, setHover);
buildGrid($('radarGrid'), radarEls, onRadar);
paintToggles(); resize();
function boot(){
  const room = cleanCode(params.get('room'));
  showMenu(); setView('intro', 0, true);
  if (room.length === 4){ $('joinCode').value = room; join(room); }
}
window.__bs = {
  get state(){ return { phase, turn, locked, act, shotsLeft, air, turnNo, net: { on: net.on, role: net.role, code: net.code, peer: net.players.length > 1, players: net.players.length, acc: net.acc, out: !!(net.L && net.L.out.has(net.id)), over: net.L ? net.L.over : null, me: net.id, started: net.started, foes: foes.map(f => [f.id, f.name, f.out, !!f.ally]) }, tgt, afloat: [afloat(player), FLEET.length - foeSunk.size], hp: player.ships.map(s => s.hp), marks: [...marks].map(([i, m]) => [i, m.k]) }; },
  sink(id){ const s = player.ships.find(x => x.id === id); s.hp = 0; s.sunk = true; regrid(player); refresh(); sinkShip(shipObj('player', id), 5, () => {}); },
  get frames(){ return frames; }, ship(id, who = 'player'){ return shipObj(who, id).outer.position; },
  hurt(id, k = 1){ const s = player.ships.find(x => x.id === id); s.hp--; impact(s.cells[k], 'shell', { r: 'hit', ref: { ship: s } }, () => {}); }, raid(){ flyover(new THREE.Vector3(-60, 30, 60), new THREE.Vector3(60, 34, -260), 9, null); },
  sinkEnemy(id){ const d = FLEET.find(f => f.id === id), cells = cellsFor(d.len, 4, 3, true), o = showShip('enemy', { id, len: d.len, cells, horiz: true }); sinkShip(o, 4, () => {}); },
  demo(kind, x, y, z, s = 1){ const p = new THREE.Vector3(x, y, z); kind === 'splash' ? splash(p, s) : kind === 'boom' ? explode(p, s) : kind === 'gun' ? muzzle(p, new THREE.Vector3(1, .1, .2).normalize(), s) : addEmitter(p, s); },
  sea, sky, wakes, setView, glide, setPhoto, look(a){ cam.view = null; glide(new THREE.Vector3(a[0], a[1], a[2]), new THREE.Vector3(a[3], a[4], a[5]), 0, true); }, get enemy(){ return enemy; }, get player(){ return player; },
};
const wait = (p, ms) => Promise.race([p, new Promise(r => setTimeout(r, ms))]);
const started = wait(loadShading(`assets/shade-${Q > 1 ? 2 : 1}.bin`), 12000).then(() => { boot(); return wait(Promise.all([sky.ready, fx.ready, surfacesReady()]), 20000); });
if (NORENDER) boot(), requestAnimationFrame(frame); else started.then(() => {
  scene.environment = sky.environment; for (let k = 0; k < 24; k++) sea.simulate(k * .25 - 6, .1); // let some foam gather before the curtain rises
  requestAnimationFrame(() => { clock.getDelta(); frame(); $('loading').classList.add('gone'); });
});
if (NORENDER) $('loading').classList.add('gone');
