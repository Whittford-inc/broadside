/* Broadside warships: built in code from lofted hulls and many small parts, with painted textures.
 * Everything here is original geometry; no external model files. */
import * as THREE from 'three';
import { mergeGeometries } from './vendor/BufferGeometryUtils.js';

const rnd = (a, b) => a + Math.random() * (b - a);
const ss = x => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };

/* ---------- painted textures ---------- */
function canvasTex(draw){
  const c = document.createElement('canvas'); c.width = c.height = 512;
  const g = c.getContext('2d'); draw(g, 512);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
function grain(g, S, n, a){
  for (let i = 0; i < n; i++){ g.fillStyle = `rgba(${Math.random() < .5 ? '0,0,0' : '255,255,255'},${Math.random() * a})`; g.fillRect(Math.random() * S, Math.random() * S, rnd(1, 3), rnd(1, 3)); }
}
function plates(g, S, base, rust){
  g.fillStyle = base; g.fillRect(0, 0, S, S); grain(g, S, 9000, .07);
  for (let i = 0; i < 26; i++){ g.fillStyle = `rgba(${Math.random() < .5 ? '0,0,0' : '255,255,255'},${rnd(.02, .06)})`; g.fillRect(rnd(0, S), Math.floor(rnd(0, 4)) * 128, rnd(40, 170), 128); }
  for (let y = 0; y < S; y += 128){
    g.fillStyle = 'rgba(0,0,0,.34)'; g.fillRect(0, y, S, 2); g.fillStyle = 'rgba(255,255,255,.10)'; g.fillRect(0, y + 2, S, 1);
    const off = (y / 128 % 2) * 85;
    for (let x = off; x < S; x += 170){ g.fillStyle = 'rgba(0,0,0,.28)'; g.fillRect(x, y, 2, 128); g.fillStyle = 'rgba(255,255,255,.08)'; g.fillRect(x + 2, y, 1, 128); }
    g.fillStyle = 'rgba(0,0,0,.22)'; for (let x = 4; x < S; x += 14) g.fillRect(x, y + 6, 2, 2);
  }
  for (let i = 0; i < rust; i++){
    const x = rnd(0, S), y = Math.floor(rnd(0, 4)) * 128 + rnd(0, 20), len = rnd(30, 200), w = rnd(2, 9);
    const gr = g.createLinearGradient(0, y, 0, y + len), col = Math.random() < .65 ? '96,52,28' : '18,18,20';
    gr.addColorStop(0, `rgba(${col},${rnd(.18, .42)})`); gr.addColorStop(1, `rgba(${col},0)`);
    g.fillStyle = gr; g.fillRect(x, y, w, len);
  }
}
const T = {
  hull: canvasTex((g, S) => plates(g, S, '#c3cad3', 34)),
  steel: canvasTex((g, S) => plates(g, S, '#b9c2cc', 22)),
  deck: canvasTex((g, S) => {
    g.fillStyle = '#a58c68'; g.fillRect(0, 0, S, S);
    for (let y = 0; y < S; y += 13){
      g.fillStyle = `rgba(${Math.random() < .5 ? '60,40,20' : '255,235,200'},${rnd(.03, .16)})`; g.fillRect(0, y, S, 13);
      g.fillStyle = 'rgba(38,24,10,.5)'; g.fillRect(0, y, S, 1.5);
      for (let k = 0; k < 4; k++){ g.fillStyle = 'rgba(38,24,10,.45)'; g.fillRect(rnd(0, S), y, 1.5, 13); }
    }
    grain(g, S, 7000, .08);
  }),
  flight: canvasTex((g, S) => {
    g.fillStyle = '#4a5056'; g.fillRect(0, 0, S, S); grain(g, S, 14000, .09);
    for (let i = 0; i < 40; i++){ g.fillStyle = `rgba(0,0,0,${rnd(.04, .14)})`; g.fillRect(rnd(0, S), rnd(0, S), rnd(60, 260), rnd(2, 6)); }
    for (let y = 0; y < S; y += 64){ g.fillStyle = 'rgba(0,0,0,.18)'; g.fillRect(0, y, S, 1.5); }
  }),
};
const std = (o) => new THREE.MeshStandardMaterial(o);
export const MATS = {
  hull: std({ map: T.hull, bumpMap: T.hull, bumpScale: 1.4, vertexColors: true, roughness: .58, metalness: .4, side: THREE.DoubleSide }),
  steel: std({ map: T.steel, bumpMap: T.steel, bumpScale: 1.2, color: 0x8494a8, roughness: .55, metalness: .45, side: THREE.DoubleSide }),
  deck: std({ map: T.deck, bumpMap: T.deck, bumpScale: .8, roughness: .9, metalness: 0, side: THREE.DoubleSide }),
  flight: std({ map: T.flight, roughness: .9, metalness: .05, side: THREE.DoubleSide }),
  dark: std({ color: 0x23282e, roughness: .6, metalness: .5 }),
  sub: std({ map: T.steel, bumpMap: T.steel, bumpScale: 1, color: 0x30363d, roughness: .42, metalness: .55, side: THREE.DoubleSide }),
  white: std({ color: 0xd9d9d2, roughness: .8, metalness: 0 }),
  plane: std({ color: 0x4d5a66, roughness: .6, metalness: .3 }),
  glow: new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(3.2, 2.0, .9) }),
};

/* ---------- builder: many small parts, merged into one mesh per material ---------- */
function boxUV(geo, s){
  const p = geo.attributes.position, n = geo.attributes.normal, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++){
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
    if (ay >= ax && ay >= az){ uv[i * 2] = p.getZ(i) * s; uv[i * 2 + 1] = p.getX(i) * s; }
    else if (az >= ax){ uv[i * 2] = p.getX(i) * s; uv[i * 2 + 1] = p.getY(i) * s; }
    else { uv[i * 2] = p.getZ(i) * s; uv[i * 2 + 1] = p.getY(i) * s; }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}
const GREY = [1, 1, 1];
class Builder {
  constructor(){ this.parts = {}; }
  raw(mat, geo){
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (!g.attributes.normal) g.computeVertexNormals();
    boxUV(g, mat === 'deck' ? .55 : mat === 'flight' ? .3 : .42);
    if (mat === 'hull' && !g.attributes.color){
      const c = new Float32Array(g.attributes.position.count * 3); for (let i = 0; i < c.length; i += 3) c.set(this.tint || GREY, i);
      g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    }
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(k) || (k === 'color' && mat !== 'hull')) g.deleteAttribute(k);
    (this.parts[mat] = this.parts[mat] || []).push(g);
  }
  add(mat, geo, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1){
    geo.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz)));
    this.raw(mat, geo);
  }
  box(mat, l, h, w, x, y, z = 0, ry = 0){ this.add(mat, new THREE.BoxGeometry(l, h, w), x, y + h / 2, z, 0, ry, 0); }
  cyl(mat, rt, rb, h, x, y, z = 0, rx = 0, rz = 0, seg = 12, sx = 1, sz = 1){ this.add(mat, new THREE.CylinderGeometry(rt, rb, h, seg), x, y + h / 2, z, rx, 0, rz, sx, 1, sz); }
  // a rod between two points
  rod(mat, r, x0, y0, z0, x1, y1, z1, seg = 6){
    const a = new THREE.Vector3(x0, y0, z0), b = new THREE.Vector3(x1, y1, z1), d = b.clone().sub(a), len = d.length();
    const g = new THREE.CylinderGeometry(r, r, len, seg);
    g.applyMatrix4(new THREE.Matrix4().compose(a.add(b).multiplyScalar(.5), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()), new THREE.Vector3(1, 1, 1)));
    this.raw(mat, g);
  }
  rail(x0, z0, x1, z1, y, h = .19){
    this.rod('dark', .011, x0, y + h, z0, x1, y + h, z1, 4); this.rod('dark', .008, x0, y + h * .5, z0, x1, y + h * .5, z1, 4);
    this.rod('dark', .011, x0, y, z0, x0, y + h, z0, 4);
  }
  railBox(cx, cz, l, w, y, h = .19){
    const a = [[-l / 2, -w / 2], [l / 2, -w / 2], [l / 2, w / 2], [-l / 2, w / 2]];
    for (let k = 0; k < 4; k++){ const p = a[k], q = a[(k + 1) % 4]; this.rail(cx + p[0], cz + p[1], cx + q[0], cz + q[1], y, h); }
  }
  windows(x, y, z, span, n, alongX, size = .09){
    for (let k = 0; k < n; k++){
      const o = (k - (n - 1) / 2) * span / n;
      if (Math.random() < .2) continue;
      alongX ? this.box('glow', size * 1.3, size, .03, x + o, y, z) : this.box('glow', .03, size, size * 1.3, x, y, z + o);
    }
  }
  radar(x, y, z, w, h){
    for (let k = 0; k <= 4; k++) this.box('dark', .02, h, .02, x, y, z + (k - 2) * w / 4);
    for (let k = 0; k <= 3; k++) this.box('dark', .02, .02, w, x, y + k * h / 3, z);
  }
  build(){
    const grp = new THREE.Group();
    for (const k in this.parts){
      const m = new THREE.Mesh(mergeGeometries(this.parts[k]), MATS[k]); m.castShadow = m.receiveShadow = k !== 'glow'; m.userData.mat = k; grp.add(m);
    }
    return grp;
  }
}

/* ---------- lofted hull with sheer, flare, a raked stem and a painted waterline ---------- */
function hullLoft(L, B, D, F, o){
  const NS = 56, RED = o.red || [.40, .11, .09], BOOT = [.05, .05, .06], PAINT = o.paint || [.34, .40, .48], W0 = .1, W1 = .3; // boot topping about 0.6 to 1.7 m above the water
  const deckY = t => F + o.sheerBow * Math.pow(Math.max(0, t / .5), 2.2) + o.sheerStern * Math.pow(Math.max(0, (-t - .3) / .2), 2);
  const plan = t => {
    let P;
    if (t < -.28) P = o.transom + (1 - o.transom) * ss((t + .5) / .22);
    else if (t < o.par) P = 1;
    else P = Math.pow(Math.max(0, 1 - Math.pow((t - o.par) / (.5 - o.par), o.bowPow)), .78);
    return Math.max(P, .012) * B / 2;
  };
  const pos = [], col = [], idx = [], R = 11, dpos = [], didx = [];
  for (let i = 0; i <= NS; i++){
    const t = -.5 + i / NS, dy = deckY(t), bd = plan(t), bow = ss((t - .1) / .4), stern = ss((-t - .26) / .24);
    const keel = -D * (t > .36 ? 1 - Math.pow((t - .36) / .14, 2) * .96 : t < -.38 ? 1 - Math.pow((-t - .38) / .12, 2) * .86 : 1);
    const sw = (W0 - keel) / (dy - keel), sb = (W1 - keel) / (dy - keel), sl = [];
    for (let k = 0; k < 5; k++) sl.push(sw * k / 4);
    sl.push(sw + .0005, sb, sb + .0005, sb + (1 - sb) / 3, sb + (1 - sb) * 2 / 3, 1);
    for (let side = 0; side < 2; side++) for (let j = 0; j < R; j++){
      const s = sl[j], y = keel + (dy - keel) * s;
      const U = Math.min(1, Math.pow(s * 2.3, .5)), V = Math.pow(s, 1.05) * (1 + o.flare * s * s) / (1 + o.flare);
      let w = bd * (U + (V - U) * bow); w *= 1 + (.3 + .7 * s - 1) * stern * (1 - s);
      const x = t * L + ss((t - .3) / .2) * o.rake * (s - .35);
      pos.push(x, y, side ? -w : w); col.push(...(j < 5 ? RED : j < 7 ? BOOT : PAINT));
    }
    dpos.push(t * L + ss((t - .3) / .2) * o.rake * .65, dy, bd * .985, t * L + ss((t - .3) / .2) * o.rake * .65, dy, -bd * .985);
  }
  const v = (i, j, side) => i * R * 2 + side * R + j;
  for (let i = 0; i < NS; i++){
    for (let j = 0; j < R - 1; j++){
      idx.push(v(i, j, 0), v(i + 1, j, 0), v(i + 1, j + 1, 0), v(i, j, 0), v(i + 1, j + 1, 0), v(i, j + 1, 0));
      idx.push(v(i, j, 1), v(i + 1, j + 1, 1), v(i + 1, j, 1), v(i, j, 1), v(i, j + 1, 1), v(i + 1, j + 1, 1));
    }
    didx.push(i * 2, i * 2 + 2, i * 2 + 1, i * 2 + 1, i * 2 + 2, i * 2 + 3);
  }
  for (let j = 0; j < R - 1; j++) idx.push(v(0, j, 0), v(0, j + 1, 0), v(0, j + 1, 1), v(0, j, 0), v(0, j + 1, 1), v(0, j, 1));
  const hull = new THREE.BufferGeometry();
  hull.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); hull.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  hull.setIndex(idx); hull.computeVertexNormals();
  const deck = new THREE.BufferGeometry();
  deck.setAttribute('position', new THREE.Float32BufferAttribute(dpos, 3)); deck.setIndex(didx); deck.computeVertexNormals();
  return { hull, deck, deckAt: x => deckY(x / L), beamAt: x => plan(x / L) };
}
function deckRails(b, h, L, from, to){
  const n = 30;
  for (let k = 0; k < n; k++){
    const x0 = L * (from + (to - from) * k / n), x1 = L * (from + (to - from) * (k + 1) / n);
    for (const s of [-1, 1]) b.rail(x0, s * h.beamAt(x0) * .97, x1, s * h.beamAt(x1) * .97, h.deckAt((x0 + x1) / 2));
  }
}

/* ---------- guns ---------- */
function gun(b, x, y, z, len, r, yaw, elev){
  const dx = Math.cos(yaw) * Math.cos(elev), dy = Math.sin(elev), dz = -Math.sin(yaw) * Math.cos(elev);
  b.rod('dark', r, x, y, z, x + dx * len, y + dy * len, z + dz * len, 8);
  b.rod('dark', r * 1.7, x, y, z, x + dx * len * .22, y + dy * len * .22, z + dz * len * .22, 8);
  b.rod('dark', r * 1.25, x + dx * len * .96, y + dy * len * .96, z + dz * len * .96, x + dx * len, y + dy * len, z + dz * len, 8);
}
function turret(b, x, y, size, n, dir){
  b.cyl('steel', size * .52, size * .58, size * .22, x, y, 0, 0, 0, 16);
  // armoured house: a box whose face slopes down and narrows toward the guns
  const g = new THREE.BoxGeometry(size * 1.25, size * .46, size, 2, 1, 1), p = g.attributes.position;
  for (let i = 0; i < p.count; i++){
    const fx = p.getX(i) * dir;
    if (fx > .01){ if (p.getY(i) > 0) p.setY(i, p.getY(i) * .35); p.setZ(i, p.getZ(i) * .78); }
    else if (fx < -.01) p.setZ(i, p.getZ(i) * .9);
  }
  g.computeVertexNormals();
  b.add('steel', g, x - dir * size * .08, y + size * .22 + size * .23, 0);
  b.box('steel', size * .16, size * .12, size * 1.22, x - dir * size * .42, y + size * .5);
  b.box('dark', size * .3, size * .05, size * .3, x - dir * size * .2, y + size * .68);
  for (let k = 0; k < n; k++) gun(b, x + dir * size * .42, y + size * .4, (k - (n - 1) / 2) * size * .3, size * 1.7, size * .05, dir > 0 ? 0 : Math.PI, .09);
}
function smallTurret(b, x, y, z, size, yaw){
  b.cyl('steel', size * .45, size * .5, size * .2, x, y, z, 0, 0, 10);
  b.box('steel', size * .9, size * .42, size * .8, x, y + size * .2, z, yaw);
  for (const o of [-.18, .18]) gun(b, x - Math.sin(yaw) * o * size, y + size * .42, z - Math.cos(yaw) * o * size, size * 1.1, size * .045, yaw, .25);
}
function aa(b, x, y, z, s, yaw){
  b.cyl('dark', s * .3, s * .34, s * .22, x, y, z, 0, 0, 8);
  b.box('steel', s * .3, s * .3, s * .42, x, y + s * .2, z);
  for (const o of [-.1, .1]) gun(b, x, y + s * .42, z + o * s, s * .9, s * .028, yaw, .9);
}

/* ---------- real-class proportions ----------
   Every ship is modelled from a real class, all on one scale, so they are also
   the right size next to each other. One board square is 57.4 m: a Fletcher-class
   destroyer (114.8 m) fills exactly two. Principal dimensions are the class's
   published length overall, beam and draft; deck and mast heights are approximate.
     Carrier      Essex class        265.8 x 28.3 m (45.0 m over the flight deck), draft 8.4 m
     Dreadnought  Nagato class 1944  224.9 x 34.6 m, draft 9.5 m
     Cruiser      Atlanta class      165.0 x 16.1 m, draft 6.3 m
     Submarine    I-400 class        122.0 x 12.0 m, draft 7.0 m
     Destroyer    Fletcher class     114.8 x 12.0 m, draft 5.3 m                    */
export const METRES_PER_UNIT = 114.8 / 20;
const m = x => x / METRES_PER_UNIT;
export const CLASSES = {
  carrier:     { name: 'Essex class',       L: 265.8,  B: 28.3, D: 8.4 },
  dreadnought: { name: 'Nagato class',      L: 224.94, B: 34.6, D: 9.49 },
  cruiser:     { name: 'Atlanta class',     L: 165.05, B: 16.1, D: 6.25 },
  submarine:   { name: 'I-400 class',       L: 122,    B: 12,   D: 7 },
  destroyer:   { name: 'Fletcher class',    L: 114.8,  B: 12,   D: 5.3 },
};
export const DIMS = Object.fromEntries(Object.entries(CLASSES).map(([k, c]) => [k, [m(c.L), m(c.B)]]));

/* ---------- gun ships: battleship, cruiser, destroyer (all sizes below in metres) ---------- */
function gunShip(c, o){
  const L = m(c.L), B = m(c.B), b = new Builder(), funnels = [];
  const h = hullLoft(L, B, m(c.D), m(o.free), { sheerBow: m(o.sheerBow), sheerStern: m(o.sheerStern || 0), transom: o.transom, par: o.par, bowPow: o.bowPow, flare: o.flare, rake: m(o.rake), paint: o.paint });
  b.tint = o.paint; b.raw('hull', h.hull); b.raw(o.deck, h.deck);
  const dk = x => h.deckAt(x), X = f => f * L;
  deckRails(b, h, L, -.49, .47);
  // foredeck: breakwater, capstans, anchor chains, jackstaff
  for (const s of [-1, 1]){
    b.box('steel', B * .42, m(1.1), m(.25), X(.395), dk(X(.395)), s * B * .12, s * .62);
    b.rod('dark', m(.18), X(.41), dk(X(.41)) + .03, s * B * .05, X(.478), dk(X(.478)) + .03, s * B * .025, 4);
    b.cyl('dark', m(.7), m(.8), m(.8), X(.435), dk(X(.435)), s * B * .07);
  }
  b.rod('dark', m(.12), X(.487), dk(X(.487)), 0, X(.487), dk(X(.487)) + m(4), 0, 4);
  // main battery
  const ts = m(o.turret);
  for (const t of o.turrets){
    const x = X(t.x), lift = m(t.lift || 0);
    if (lift) b.cyl('steel', ts * .5, ts * .53, lift, x, dk(x), 0, 0, 0, 16);
    turret(b, x, dk(x) + lift, ts, o.barrels, t.x > 0 ? 1 : -1);
  }
  // superstructure decks with lit scuttles
  const d0 = dk(0), l1 = m(o.deck1.h), l2 = m(o.deck2.h), x1 = X(o.deck1.x), x2 = X(o.deck2.x);
  b.box('steel', X(o.deck1.l), l1, B * o.deck1.w, x1, d0); b.railBox(x1, 0, X(o.deck1.l), B * o.deck1.w, d0 + l1);
  b.box('steel', X(o.deck2.l), l2, B * o.deck2.w, x2, d0 + l1); b.railBox(x2, 0, X(o.deck2.l), B * o.deck2.w, d0 + l1 + l2);
  for (const s of [-1, 1]){
    b.windows(x1, d0 + l1 * .5, s * (B * o.deck1.w / 2 + .012), X(o.deck1.l) * .94, Math.round(c.L * o.deck1.l / 5), true, m(.45));
    b.windows(x2, d0 + l1 + l2 * .5, s * (B * o.deck2.w / 2 + .012), X(o.deck2.l) * .92, Math.round(c.L * o.deck2.l / 5), true, m(.45));
  }
  // bridge tower: stacked platforms and cabins up to the director
  const tx = X(o.bridge.x), top01 = d0 + l1 + l2;
  let y = top01;
  const tiers = o.bridge.tiers, th = (m(o.bridge.top) - y - m(3.2)) / tiers;
  b.cyl('steel', m(o.bridge.w * .34), m(o.bridge.w * .38), th * 1.1, tx + m(o.bridge.w * .5), y, 0, 0, 0, 12);
  for (let j = 0; j < tiers; j++){
    const w = m(o.bridge.w * (1 - j * o.bridge.taper)), plat = m(.35), ch = th - plat;
    b.box('steel', w * 1.22, plat, w * 1.36, tx, y); b.railBox(tx, 0, w * 1.22, w * 1.36, y + plat, m(1.05));
    b.box('steel', w * .82, ch, w * .86, tx - w * .07, y + plat);
    if (j % 2 === 0 || j === tiers - 1){ b.windows(tx - w * .07 + w * .412, y + plat + ch * .62, 0, w * .8, 6, false, m(.42)); for (const s of [-1, 1]) b.windows(tx - w * .07, y + plat + ch * .62, s * (w * .43 + .01), w * .7, 4, true, m(.42)); }
    if (o.bridge.aaTiers && o.bridge.aaTiers.includes(j)) for (const s of [-1, 1]) aa(b, tx - w * .4, y + plat, s * w * .56, m(2.2), s > 0 ? -1.2 : 1.2);
    y += th;
  }
  for (const s of [-1, 1]) b.rod('steel', m(.45), tx - m(o.bridge.w * .9), top01, s * m(o.bridge.w * .34), tx - m(o.bridge.w * .12), y, s * m(.6), 6);
  b.cyl('steel', m(1.8), m(2.1), m(2), tx, y, 0, 0, 0, 12);                      // main director
  b.box('steel', m(1.2), m(1.1), m(o.bridge.finder), tx, y + m(2));                // rangefinder arms
  for (const s of [-1, 1]) b.box('dark', m(1.5), m(1.4), m(.9), tx, y + m(1.85), s * m(o.bridge.finder / 2));
  b.radar(tx - m(1.4), y + m(3.6), 0, m(o.bridge.radar), m(o.bridge.radar * .55));
  const mt = m(o.foremast);
  b.rod('dark', m(.3), tx - m(1), y + m(2), 0, tx - m(1), mt, 0, 5);
  b.rod('dark', m(.16), tx - m(1), mt - m(4), -m(o.yard), tx - m(1), mt - m(4), m(o.yard), 4);
  b.box('glow', .05, .05, .05, tx - m(1), mt);
  // funnels with caps and steam pipes
  for (const f of o.funnels){
    const x = X(f.x), fy = top01, fh = m(f.top) - fy, r = m(f.w / 2);
    b.cyl('steel', r * .88, r, fh, x, fy, 0, 0, f.rake, 16, f.l / f.w, 1);
    b.cyl('dark', r * .92, r * .9, m(1.2), x - fh * Math.sin(f.rake) * .5, fy + fh * .95, 0, 0, f.rake, 16, f.l / f.w, 1);
    b.cyl('steel', r * 1.04, r * 1.04, m(.3), x - fh * Math.sin(f.rake) * .28, fy + fh * .55, 0, 0, f.rake, 16, f.l / f.w, 1);
    for (const s of [-1, 1]) b.rod('dark', m(.2), x - r * f.l / f.w - m(.3), fy, s * m(.8), x - r * f.l / f.w - m(.3) - fh * Math.sin(f.rake), fy + fh * .92, s * m(.8), 5);
    funnels.push([x - fh * Math.sin(f.rake), fy + fh + m(1), 0]);
  }
  // boats on chocks, with davits
  for (const s of [-1, 1]) for (const bx of o.boats){
    const x = X(bx);
    b.add('white', new THREE.CapsuleGeometry(m(1.1), m(7), 3, 8), x, d0 + l1 + m(1.5), s * B * o.deck1.w * .42, 0, 0, Math.PI / 2, 1, 1, 1.2);
    for (const e of [-1, 1]) b.rod('dark', m(.14), x + e * m(3.4), d0 + l1, s * B * o.deck1.w * .49, x + e * m(3.4), d0 + l1 + m(3.4), s * B * o.deck1.w * .42, 4);
  }
  // after control position and mainmast
  const ax = X(o.aft.x), ay = d0 + l1;
  b.box('steel', m(o.aft.l), m(o.aft.h), m(o.aft.w), ax, ay); b.box('steel', m(o.aft.l * 1.2), m(.35), m(o.aft.w * 1.25), ax, ay + m(o.aft.h)); b.railBox(ax, 0, m(o.aft.l * 1.2), m(o.aft.w * 1.25), ay + m(o.aft.h + .35), m(1.05));
  b.cyl('steel', m(1.5), m(1.8), m(1.8), ax, ay + m(o.aft.h + .35), 0, 0, 0, 10); b.box('steel', m(1), m(1), m(o.bridge.finder * .7), ax, ay + m(o.aft.h + 2.1));
  b.windows(ax - m(o.aft.l / 2) - .012, ay + m(o.aft.h * .6), 0, m(o.aft.w * .8), 4, false, m(.42));
  const mx = X(o.mainmast.x), mm = m(o.mainmast.top);
  b.rod('dark', m(.4), mx, ay, 0, mx - m(1.2), mm, 0, 6);
  for (const s of [-1, 1]) b.rod('dark', m(.26), mx - m(5), ay, s * m(3), mx - m(1), mm * .72, 0, 5);
  b.rod('dark', m(.15), mx - m(1.1), mm - m(5), -m(o.yard * .9), mx - m(1.1), mm - m(5), m(o.yard * .9), 4);
  b.radar(mx - m(1.6), mm - m(3.4), 0, m(o.bridge.radar * .6), m(o.bridge.radar * .35));
  // secondary battery and anti-aircraft mounts
  for (const g of o.secondaries || []) for (const s of [-1, 1]) smallTurret(b, X(g.x), (g.up ? d0 + l1 : dk(X(g.x))), s * B * g.z, m(g.size || 4.6), s > 0 ? -g.yaw : g.yaw);
  for (const g of o.casemates || []) for (const s of [-1, 1]) gun(b, X(g), d0 + l1 * .5, s * B * o.deck1.w * .5, m(5.5), m(.16), s > 0 ? -1.1 : 1.1, .05);
  for (const s of [-1, 1]){
    for (const fx of o.aaUp) aa(b, X(fx), top01, s * B * o.deck2.w * .4, m(2.2), s > 0 ? -1.4 : 1.4);
    for (const fx of o.aaDeck) aa(b, X(fx), dk(X(fx)), s * Math.min(B * .36, h.beamAt(X(fx)) * .72), m(2.2), s > 0 ? -1.3 : 1.3);
  }
  for (const tx2 of o.tubes || []){ // torpedo tubes on a training mount
    b.cyl('dark', m(2.4), m(2.4), m(.5), X(tx2), top01 - l2, 0, 0, 0, 10);
    for (let k = 0; k < o.tubeCount; k++) b.cyl('steel', m(.32), m(.32), m(7.2), X(tx2), top01 - l2 + m(.9) - m(3.6), (k - (o.tubeCount - 1) / 2) * m(.72), 0, Math.PI / 2, 8);
  }
  // stern: aircraft crane and catapult, or depth-charge racks; ensign staff
  if (o.crane){
    const cx = X(o.crane);
    b.rod('steel', m(.45), cx, dk(cx), 0, cx, dk(cx) + m(9), 0, 6); b.rod('steel', m(.3), cx, dk(cx) + m(9), 0, cx + m(9), dk(cx) + m(12), 0, 5);
    b.box('dark', m(18), m(.6), m(1.6), cx + m(13), dk(cx) + m(1.2));
  } else for (const s of [-1, 1]) for (let k = 0; k < 5; k++) b.cyl('dark', m(.35), m(.35), m(1), X(-.455) - k * m(.75), dk(X(-.455)) + m(.2), s * B * .2, Math.PI / 2, 0, 8);
  b.rod('dark', m(.12), X(-.493), dk(X(-.49)), 0, X(-.5), dk(X(-.49)) + m(5), 0, 4);
  const g = b.build(); g.userData = { funnels, L, B, deck: d0 + m(1) }; return g;
}

/* ---------- aircraft carrier: Essex class ---------- */
function aircraft(b, x, y, z, s, yaw){
  const c = Math.cos(yaw), sn = Math.sin(yaw), P = (lx, lz) => [x + lx * c + lz * sn, z - lx * sn + lz * c];
  let p = P(0, 0); b.add('plane', new THREE.CapsuleGeometry(s * .07, s * .62, 3, 8), p[0], y + s * .13, p[1], 0, yaw, Math.PI / 2);
  p = P(s * .08, 0); b.box('plane', s * .2, s * .025, s * 1.05, p[0], y + s * .1, p[1], yaw);
  p = P(-s * .36, 0); b.box('plane', s * .11, s * .02, s * .36, p[0], y + s * .15, p[1], yaw); b.box('plane', s * .12, s * .16, s * .02, p[0], y + s * .15, p[1], yaw);
  p = P(s * .38, 0); b.cyl('dark', s * .12, s * .12, s * .01, p[0], y + s * .125, p[1], 0, Math.PI / 2, 10);
  p = P(s * .14, 0); b.box('glow', s * .08, s * .03, s * .06, p[0], y + s * .2, p[1], yaw);
}
function carrier(c){
  const L = m(c.L), B = m(c.B), b = new Builder(), funnels = [];
  const main = m(7.9), top = m(16.2), dkW = m(33), dkL = m(262);          // hangar deck and flight deck above the waterline
  const h = hullLoft(L, B, m(c.D), main, { sheerBow: m(1.2), sheerStern: 0, transom: .62, par: .1, bowPow: 1.7, flare: .9, rake: m(5) });
  b.raw('hull', h.hull); b.raw('flight', h.deck);
  const hang = top - main - m(.5);
  b.box('hull', L * .86, hang, B * .96, -L * .015, main);
  for (const s of [-1, 1]){
    for (let k = 0; k < 10; k++) b.box('dark', m(11), hang * .62, .05, -L * .39 + k * L * .082, main + hang * .12, s * B * .482); // hangar roller doors
    b.windows(-L * .015, main + hang * .9, s * (B * .48 + .014), L * .82, 44, true, m(.42));
    for (const fx of [.34, .22, -.1, -.24, -.37]){ // gallery sponsons with anti-aircraft mounts
      b.box('steel', m(9), m(.4), m(4), L * fx, top - m(2.6), s * (dkW / 2 + m(1.4))); b.railBox(L * fx, s * (dkW / 2 + m(1.4)), m(9), m(4), top - m(2.2), m(1.05));
      aa(b, L * fx - m(2), top - m(2.2), s * (dkW / 2 + m(1.6)), m(2.4), s > 0 ? -1.3 : 1.3); aa(b, L * fx + m(2), top - m(2.2), s * (dkW / 2 + m(1.6)), m(2.4), s > 0 ? -1.3 : 1.3);
    }
  }
  // flight deck: 262 x 33 m, rounded ends, painted markings, arrestor wires, lifts
  b.box('flight', dkL - dkW * .5, m(.5), dkW, -m(.8), top - m(.5));
  b.cyl('flight', dkW / 2, dkW / 2, m(.5), dkL / 2 - dkW * .28 - m(.8), top - m(.5), 0, 0, 0, 24, .55, 1); b.cyl('flight', dkW / 2, dkW / 2, m(.5), -dkL / 2 + dkW * .28 - m(.8), top - m(.5), 0, 0, 0, 24, .55, 1);
  b.box('flight', m(18), m(.5), m(11), -m(6), top - m(.5), -(dkW / 2 + m(5.5)));  // deck-edge lift, port side
  for (let k = 0; k < 19; k++) b.box('white', m(7), .02, m(.6), (k - 9) * m(13), top);
  for (const s of [-1, 1]) b.box('white', dkL * .9, .02, m(.45), 0, top, s * (dkW / 2 - m(1.5)));
  for (const ex of [.2, -.22]){ for (const s of [-1, 1]){ b.box('dark', m(14), .025, m(.3), L * ex, top, s * m(6.5)); b.box('dark', m(.3), .025, m(13), L * ex + s * m(7), top); } }
  for (let k = 0; k < 9; k++) b.box('dark', m(.25), .03, dkW * .86, -L * (.2 + k * .024), top);
  // island, starboard: stacked bridges, the stack, tripod mast and radar; twin 5-inch mounts fore and aft of it
  const ix = L * .07, iz = dkW / 2 - m(1.2);
  b.box('steel', m(34), m(4.6), m(5.4), ix, top, iz); b.box('steel', m(22), m(3.4), m(5), ix + m(3), top + m(4.6), iz); b.box('steel', m(13), m(3), m(4.6), ix + m(6.5), top + m(8), iz);
  b.railBox(ix, iz, m(34), m(5.4), top + m(4.6), m(1.05)); b.railBox(ix + m(3), iz, m(22), m(5), top + m(8), m(1.05));
  b.windows(ix + m(6.5), top + m(9.6), iz - m(2.32), m(12), 9, true, m(.42)); b.windows(ix + m(13.02), top + m(9.6), iz, m(4), 4, false, m(.42)); b.windows(ix + m(3), top + m(6.4), iz - m(2.52), m(20), 12, true, m(.42));
  b.cyl('steel', m(2.6), m(3.1), m(11), ix - m(7), top + m(4.6), iz, 0, .12, 14, 1.9, 1); b.cyl('dark', m(2.7), m(2.6), m(1.2), ix - m(7.7), top + m(15), iz, 0, .12, 14, 1.9, 1);
  funnels.push([ix - m(8.6), top + m(17), iz]);
  const mastTop = m(46);
  b.rod('dark', m(.4), ix + m(6.5), top + m(11), iz, ix + m(6.5), mastTop, iz, 6);
  for (const s of [-1, 1]) b.rod('dark', m(.24), ix + m(6.5) + s * m(3.4), top + m(11), iz, ix + m(6.5), mastTop * .86, iz, 4);
  b.radar(ix + m(6.5), mastTop * .8, iz, m(7), m(4)); b.rod('dark', m(.14), ix + m(6.5), mastTop * .9, iz - m(5), ix + m(6.5), mastTop * .9, iz + m(5), 4); b.box('glow', .05, .05, .05, ix + m(6.5), mastTop, iz);
  for (const t of [[.2, 0], [.168, 2.6], [-.035, 2.6], [-.068, 0]]){
    if (t[1]) b.cyl('steel', m(2.3), m(2.5), m(t[1]), L * t[0], top, iz - m(.4), 0, 0, 0, 12);
    smallTurret(b, L * t[0], top + m(t[1]), iz - m(.4), m(4.8), t[0] > 0 ? 0 : Math.PI);
  }
  // air group spotted aft, wings overlapping
  const ws = m(13) / 1.05;
  for (let k = 0; k < 14; k++) aircraft(b, -L * (.13 + .026 * k), top, (k % 2 ? 1 : -1) * m(7.5), ws, k % 2 ? -.3 : .3);
  aircraft(b, L * .25, top, -m(3), ws, 0);
  deckRails(b, h, L, .4, .47);
  const g = b.build(); g.userData = { funnels, L, B, deck: top }; return g;
}

/* ---------- submarine: I-400 class, with its aircraft hangar and offset conning tower ---------- */
function submarine(c){
  const L = m(c.L), B = m(c.B), b = new Builder(), deck = m(3.4);
  const h = hullLoft(L, B, m(c.D), deck, { sheerBow: m(1.6), sheerStern: 0, transom: .12, par: 0, bowPow: 1.9, flare: .15, rake: m(2), paint: [.16, .18, .2], red: [.07, .075, .08] });
  b.tint = [.2, .22, .25]; b.raw('hull', h.hull); b.raw('dark', h.deck);
  for (const s of [-1, 1]) for (let k = 0; k < 34; k++) b.box('dark', m(1.6), m(.45), .03, -L * .4 + k * L * .024, deck - m(.9), s * (h.beamAt(-L * .4 + k * L * .024) + .006)); // limber holes
  // hangar tube: 31 m long, with its door facing the catapult
  const hx = -L * .03, hr = m(2.1), hl = m(31), hz = m(.6);
  b.cyl('sub', hr, hr, hl, hx, deck + hr * .9 - hl / 2, hz, 0, Math.PI / 2, 18);
  b.add('sub', new THREE.SphereGeometry(hr, 16, 10), hx + hl / 2, deck + hr * .9, hz, 0, 0, 0, .55, 1, 1);
  b.box('sub', hl * .96, hr * .9, hr * 2.2, hx, deck, hz);
  b.box('dark', m(26), m(.35), m(1.6), hx + hl / 2 + m(14.5), deck, hz);                    // catapult track
  // conning tower, offset to port over the hangar
  const sx = hx + m(1), sz = hz - m(2.2), st = deck + hr * 1.9;
  b.cyl('sub', m(1.9), m(2.2), m(6.2), sx, st - m(1.2), sz, 0, 0, 16, 3.3, 1); b.box('sub', m(9), m(.9), m(3.2), sx + m(.6), st + m(5), sz);
  b.windows(sx + m(6.3), st + m(3.6), sz, m(2.6), 3, false, m(.4));
  for (const s of [-1, 1]) b.box('sub', m(4.5), m(.3), m(3.4), sx + m(2), st + m(1.4), sz + s * m(3));
  b.rod('dark', m(.22), sx, st + m(5), sz, sx, st + m(11), sz, 6); b.rod('dark', m(.18), sx - m(2.2), st + m(5), sz, sx - m(2.2), st + m(9.5), sz, 6); b.rod('dark', m(.35), sx + m(3), st + m(5), sz, sx + m(3), st + m(8), sz, 6);
  b.railBox(sx + m(.6), sz, m(8.6), m(3), st + m(5.9), m(1));
  // triple 25 mm mounts along the hangar top, 14 cm deck gun aft, crane forward
  for (const fx of [-.14, -.05, .06]) aa(b, L * fx, deck + hr * 1.9, hz + m(.8), m(2.2), .4);
  const gx = -L * .29;
  b.cyl('dark', m(1.3), m(1.5), m(.9), gx, deck, 0, 0, 0, 10); b.box('steel', m(2.4), m(1.7), m(1.9), gx, deck + m(.9)); gun(b, gx - m(1), deck + m(1.9), 0, m(5.6), m(.17), Math.PI, .1);
  b.rod('steel', m(.3), L * .2, deck, -m(3.4), L * .2, deck + m(1.2), -m(3.4), 5); b.rod('steel', m(.22), L * .2, deck + m(1.2), -m(3.4), L * .2 + m(11), deck + m(1.6), -m(3.4), 5);
  for (const s of [-1, 1]){ b.box('sub', m(5), m(.3), m(4.6), L * .41, m(.3), s * m(4.4)); b.box('sub', m(5.5), m(.3), m(4.6), -L * .45, -m(.4), s * m(3.6)); }
  b.box('sub', m(5.5), m(5), m(.3), -L * .463, -m(.8));
  b.rod('dark', .012, L * .47, deck + m(.4), 0, sx + m(3), st + m(8), sz, 3); b.rod('dark', .012, sx - m(2.2), st + m(9.5), sz, -L * .44, deck + m(.4), 0, 3); // jumping wire
  for (let k = 0; k < 20; k++){ const x0 = -L * .42 + k * L * .044; for (const s of [-1, 1]) b.rail(x0, s * h.beamAt(x0) * .94, x0 + L * .044, s * h.beamAt(x0 + L * .044) * .94, deck, m(1)); }
  const g = b.build(); g.userData = { funnels: [], L, B, deck: deck + m(1) }; return g;
}

export function shipModel(id){
  const c = CLASSES[id];
  if (id === 'carrier') return carrier(c);
  if (id === 'submarine') return submarine(c);
  if (id === 'dreadnought') return gunShip(c, { // Nagato: four twin 41 cm turrets, pagoda foremast about 40 m above the water, one stack
    free: 6.6, sheerBow: 2.6, sheerStern: .4, transom: .5, par: .06, bowPow: 1.55, flare: .6, rake: 7, paint: [.36, .42, .50], deck: 'deck',
    turret: 10.6, barrels: 2, turrets: [{ x: .295 }, { x: .21, lift: 3.4 }, { x: -.2, lift: 3.4 }, { x: -.29 }],
    deck1: { x: -.005, l: .36, w: .74, h: 2.8 }, deck2: { x: .005, l: .24, w: .52, h: 2.6 },
    bridge: { x: .095, w: 11.5, tiers: 7, taper: .075, top: 37.5, finder: 10, radar: 6.4, aaTiers: [1, 3] }, foremast: 46, yard: 6,
    funnels: [{ x: -.005, top: 24, w: 7, l: 10.5, rake: .1 }], boats: [-.06, -.1],
    aft: { x: -.105, l: 7, h: 6.5, w: 7.5 }, mainmast: { x: -.075, top: 40 },
    secondaries: [{ x: .03, z: .4, yaw: .5, up: true }, { x: -.065, z: .4, yaw: 2.6, up: true }], casemates: [.15, .12, .09, -.03, -.06, -.09, -.12],
    aaUp: [.05, -.03, -.1], aaDeck: [.24, .36, -.25, -.4], crane: -.375 });
  if (id === 'cruiser') return gunShip(c, { // Atlanta: three superfiring twin 5-inch mounts at each end, two raked stacks
    free: 4.6, sheerBow: 3.6, sheerStern: .3, transom: .42, par: .04, bowPow: 1.5, flare: .7, rake: 6, paint: [.34, .40, .48], deck: 'flight',
    turret: 5, barrels: 2, turrets: [{ x: .345 }, { x: .295, lift: 2.4 }, { x: .245, lift: 4.8 }, { x: -.225, lift: 4.8 }, { x: -.275, lift: 2.4 }, { x: -.325 }],
    deck1: { x: .005, l: .42, w: .72, h: 2.4 }, deck2: { x: .04, l: .26, w: .5, h: 2.4 },
    bridge: { x: .165, w: 7, tiers: 3, taper: .1, top: 17, finder: 5.5, radar: 4, aaTiers: [] }, foremast: 31, yard: 4,
    funnels: [{ x: .075, top: 17.5, w: 4, l: 6, rake: .14 }, { x: -.02, top: 17, w: 4, l: 6, rake: .14 }], boats: [-.09],
    aft: { x: -.16, l: 6, h: 4, w: 5 }, mainmast: { x: -.115, top: 27 },
    secondaries: [{ x: -.105, z: .34, yaw: 1.57, up: false, size: 5 }],
    aaUp: [.11, -.06], aaDeck: [.2, -.19, -.4], tubes: [.02], tubeCount: 4 });
  return gunShip(c, { // Fletcher: five single 5-inch mounts, two stacks, two banks of torpedo tubes, flush deck
    free: 3.3, sheerBow: 3.4, sheerStern: 0, transom: .4, par: .02, bowPow: 1.45, flare: .7, rake: 5, paint: [.33, .38, .46], deck: 'flight',
    turret: 3.8, barrels: 1, turrets: [{ x: .34 }, { x: .265, lift: 2.4 }, { x: -.17, lift: 2.4 }, { x: -.285, lift: 2.4 }, { x: -.375 }],
    deck1: { x: .02, l: .44, w: .62, h: 2.4 }, deck2: { x: .125, l: .14, w: .5, h: 2.3 },
    bridge: { x: .18, w: 6, tiers: 2, taper: .1, top: 14, finder: 4.5, radar: 3.2, aaTiers: [] }, foremast: 27, yard: 3.4,
    funnels: [{ x: .075, top: 13.6, w: 3, l: 4.6, rake: .1 }, { x: -.04, top: 13.3, w: 3, l: 4.6, rake: .1 }], boats: [.01],
    aft: { x: -.225, l: 5, h: 2.4, w: 4.4 }, mainmast: { x: -.12, top: 15 },
    aaUp: [.14], aaDeck: [.21, -.1, -.33], tubes: [.02, -.095], tubeCount: 5 });
}
export function planeModel(){ const b = new Builder(); aircraft(b, 0, 0, 0, 3.4, 0); return b.build(); }
