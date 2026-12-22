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
  hull: canvasTex((g, S) => plates(g, S, '#c3cad3', 90)),
  steel: canvasTex((g, S) => plates(g, S, '#b9c2cc', 50)),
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
    boxUV(g, mat === 'deck' ? .1 : .125);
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
  rail(x0, z0, x1, z1, y, h = .34){
    this.rod('dark', .022, x0, y + h, z0, x1, y + h, z1, 4); this.rod('dark', .016, x0, y + h * .5, z0, x1, y + h * .5, z1, 4);
    this.rod('dark', .022, x0, y, z0, x0, y + h, z0, 4);
  }
  railBox(cx, cz, l, w, y, h = .34){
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
    for (let k = 0; k <= 4; k++) this.box('dark', .035, h, .035, x, y, z + (k - 2) * w / 4);
    for (let k = 0; k <= 3; k++) this.box('dark', .035, .035, w, x, y + k * h / 3, z);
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
  const NS = 56, RED = [.40, .11, .09], BOOT = [.05, .05, .06], PAINT = o.paint || [.42, .47, .54];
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
    const sw = (.3 - keel) / (dy - keel), sb = (.62 - keel) / (dy - keel), sl = [];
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

/* ---------- battleships, cruisers, destroyers ---------- */
function gunShip(L, B, o){
  const b = new Builder(), h = hullLoft(L, B, B * .5, B * .42, { sheerBow: B * .26, sheerStern: B * .05, transom: .5, par: .06, bowPow: 1.55, flare: .7, rake: B * .55, paint: o.paint });
  b.tint = o.paint;
  b.raw('hull', h.hull); b.raw(o.deck, h.deck);
  const dk = h.deckAt, t = B * o.ts, funnels = [];
  deckRails(b, h, L, -.49, .47);
  // foredeck: breakwater, capstans, anchor chains, jackstaff
  for (const s of [-1, 1]){
    b.box('steel', B * .5, B * .09, .05, L * .385, dk(L * .385), s * B * .14, s * .62);
    b.rod('dark', .035, L * .40, dk(L * .4) + .04, s * B * .06, L * .475, dk(L * .475) + .04, s * B * .03, 4);
    b.cyl('dark', B * .035, B * .04, B * .06, L * .43, dk(L * .43), s * B * .08);
    b.box('dark', B * .1, B * .1, B * .03, L * .462, dk(L * .46) - B * .16, s * h.beamAt(L * .455) * 1.06);
  }
  b.rod('dark', .025, L * .485, dk(L * .485), 0, L * .485, dk(L * .485) + B * .32, 0, 4);
  // main battery
  for (let k = 0; k < o.fwd; k++){
    const x = L * (.33 - k * o.gap), lift = k * t * .5;
    if (lift) b.cyl('steel', t * .5, t * .53, lift, x, dk(x), 0, 0, 0, 16);
    turret(b, x, dk(x) + lift, t, o.n, 1);
  }
  for (let k = 0; k < o.aft; k++){
    const x = -L * (.33 - k * o.gap), lift = k * t * .5;
    if (lift) b.cyl('steel', t * .5, t * .53, lift, x, dk(x), 0, 0, 0, 16);
    turret(b, x, dk(x) + lift, t, o.n, -1);
  }
  // superstructure decks
  const d0 = dk(0), l1 = B * .2, l2 = B * .19;
  b.box('steel', L * .36, l1, B * .72, -L * .025, d0); b.railBox(-L * .025, 0, L * .36, B * .72, d0 + l1);
  b.box('steel', L * .25, l2, B * .54, -L * .005, d0 + l1); b.railBox(-L * .005, 0, L * .25, B * .54, d0 + l1 + l2);
  for (const s of [-1, 1]){ b.windows(-L * .025, d0 + l1 * .5, s * B * .362, L * .34, 16, true, .08); b.windows(-L * .005, d0 + l1 + l2 * .5, s * B * .272, L * .23, 11, true, .08); }
  // conning tower and bridge with lit windows
  const tx = L * .075, ty0 = d0 + l1 + l2;
  b.cyl('steel', B * .17, B * .19, B * .24, tx + B * .2, ty0, 0, 0, 0, 12);
  b.box('steel', B * .42, B * .22, B * .56, tx, ty0); b.windows(tx + B * .212, ty0 + B * .13, 0, B * .5, 8, false, .1);
  for (const s of [-1, 1]) b.windows(tx, ty0 + B * .13, s * B * .282, B * .36, 5, true, .1);
  // pagoda foremast: alternating platforms and cabins, each with rails
  let y = ty0 + B * .22;
  for (let j = 0; j < o.tiers; j++){
    const w = B * (.46 - j * .042), ch = B * (j === o.tiers - 1 ? .16 : .2);
    b.box('steel', w * 1.25, B * .035, w * 1.4, tx, y); b.railBox(tx, 0, w * 1.25, w * 1.4, y + B * .035, .26);
    b.box('steel', w * .82, ch, w * .86, tx - w * .08, y + B * .035);
    if (j % 2 === 0) b.windows(tx - w * .08 + w * .412, y + B * .035 + ch * .6, 0, w * .8, 6, false, .07);
    if (j === 1 || j === 3) for (const s of [-1, 1]){ b.cyl('dark', B * .05, B * .05, B * .07, tx, y + B * .035, s * w * .6, 0, 0, 8); aa(b, tx - w * .45, y + B * .035, s * w * .55, B * .16, s > 0 ? -1.2 : 1.2); }
    y += B * .035 + ch;
  }
  // tripod legs, director, rangefinder arms, mattress radar, topmast
  for (const s of [-1, 1]) b.rod('steel', B * .035, tx - B * .55, d0 + l1, s * B * .22, tx - B * .1, y, s * B * .05, 6);
  b.cyl('steel', B * .13, B * .15, B * .14, tx, y, 0, 0, 0, 12);
  b.box('steel', B * .1, B * .09, B * 1.12, tx, y + B * .14);
  for (const s of [-1, 1]) b.box('dark', B * .13, B * .12, B * .08, tx, y + B * .125, s * B * .56);
  b.radar(tx - B * .12, y + B * .3, 0, B * .62, B * .36);
  b.rod('dark', B * .022, tx - B * .06, y + B * .2, 0, tx - B * .06, y + B * 1.0, 0, 5);
  b.rod('dark', B * .014, tx - B * .06, y + B * .78, -B * .34, tx - B * .06, y + B * .78, B * .34, 4);
  b.box('glow', .06, .06, .06, tx - B * .06, y + B * 1.0);
  // funnels with caps, steam pipes and searchlight platforms
  for (let f = 0; f < o.funnels; f++){
    const x = -L * (.05 + f * .09), fh = B * .78, fy = d0 + l1 + l2;
    b.cyl('steel', B * .13, B * .175, fh, x, fy, 0, 0, .13, 16, 1.3, .82);
    b.cyl('dark', B * .14, B * .135, B * .09, x - fh * .062, fy + fh * .95, 0, 0, .13, 16, 1.3, .82);
    b.cyl('steel', B * .15, B * .15, B * .025, x - fh * .03, fy + fh * .55, 0, 0, .13, 16, 1.3, .82);
    for (const s of [-1, 1]){ b.rod('dark', B * .018, x - B * .2, fy, s * B * .06, x - B * .2 - fh * .11, fy + fh * .92, s * B * .06, 5); b.box('steel', B * .2, B * .03, B * .2, x, fy + B * .3, s * B * .24); b.cyl('dark', B * .05, B * .05, B * .08, x, fy + B * .33, s * B * .24, 0, 0, 8); }
    funnels.push([x - fh * .13, fy + fh, 0]);
  }
  // boats on chocks, with davits
  for (const s of [-1, 1]) for (let k = 0; k < o.boats; k++){
    const x = -L * (.1 + k * .055);
    b.add('white', new THREE.CapsuleGeometry(B * .055, B * .32, 3, 8), x, d0 + l1 + B * .09, s * B * .31, 0, 0, Math.PI / 2, 1, 1, 1.25);
    b.rod('dark', .03, x - B * .2, d0 + l1, s * B * .36, x - B * .2, d0 + l1 + B * .24, s * B * .31, 4);
    b.rod('dark', .03, x + B * .2, d0 + l1, s * B * .36, x + B * .2, d0 + l1 + B * .24, s * B * .31, 4);
  }
  // aft control tower and mainmast
  const ax = -L * .17;
  b.box('steel', B * .34, B * .32, B * .38, ax, d0 + l1); b.box('steel', B * .42, B * .03, B * .5, ax, d0 + l1 + B * .32); b.railBox(ax, 0, B * .42, B * .5, d0 + l1 + B * .35, .26);
  b.cyl('steel', B * .1, B * .12, B * .16, ax, d0 + l1 + B * .35, 0, 0, 0, 10); b.box('steel', B * .07, B * .07, B * .7, ax, d0 + l1 + B * .5);
  b.windows(ax - B * .172, d0 + l1 + B * .2, 0, B * .3, 4, false, .08);
  const mx = -L * .135;
  b.rod('dark', B * .03, mx, d0 + l1, 0, mx - B * .08, d0 + B * 1.75, 0, 6);
  for (const s of [-1, 1]) b.rod('dark', B * .02, mx - B * .3, d0 + l1, s * B * .16, mx - B * .06, d0 + B * 1.2, 0, 5);
  b.rod('dark', B * .014, mx - B * .07, d0 + B * 1.45, -B * .4, mx - B * .07, d0 + B * 1.45, B * .4, 4);
  b.radar(mx - B * .1, d0 + B * 1.52, 0, B * .34, B * .2);
  // secondary battery and anti-aircraft mounts
  if (o.sec) for (const s of [-1, 1]) for (const fx of [.16, .1, -.12, -.2]) smallTurret(b, L * fx, dk(L * fx), s * B * .37, B * .25, s > 0 ? -.5 * Math.sign(fx) - (fx < 0 ? Math.PI : 0) + 0 : .5 * Math.sign(fx) + (fx < 0 ? Math.PI : 0));
  for (const s of [-1, 1]){
    for (const fx of [-.02, .03, -.08]) aa(b, L * fx, d0 + l1 + l2, s * B * .22, B * .15, s > 0 ? -1.4 : 1.4);
    for (const fx of [.24, -.25, -.4, .41]) aa(b, L * fx, dk(L * fx), s * Math.min(B * .34, h.beamAt(L * fx) * .7), B * .14, s > 0 ? -1.3 : 1.3);
  }
  // stern: aircraft crane or depth-charge racks, ensign staff
  if (o.crane){
    b.rod('steel', B * .03, -L * .455, dk(-L * .455), 0, -L * .455, dk(-L * .455) + B * .5, 0, 6);
    b.rod('steel', B * .022, -L * .455, dk(-L * .455) + B * .5, 0, -L * .40, dk(-L * .4) + B * .72, 0, 5);
    b.box('dark', L * .07, B * .04, B * .08, -L * .42, dk(-L * .42));
  } else for (const s of [-1, 1]) for (let k = 0; k < 4; k++) b.cyl('dark', B * .05, B * .05, B * .12, -L * (.44 + k * .008), dk(-L * .44) + B * .02, s * B * .16, Math.PI / 2, 0, 8);
  b.rod('dark', .025, -L * .492, dk(-L * .49), 0, -L * .5, dk(-L * .49) + B * .4, 0, 4);
  if (o.tubes) for (const fx of [-.03, -.26]){ b.cyl('dark', B * .2, B * .2, B * .05, L * fx, dk(L * fx), 0, 0, 0, 10); for (const z of [-.12, 0, .12]) b.cyl('steel', B * .045, B * .045, B * .8, L * fx - 0, dk(L * fx) + B * .1 - B * .4, B * z, 0, Math.PI / 2, 8); }
  const g = b.build(); g.userData = { funnels, L, B, deck: d0 }; return g;
}

/* ---------- aircraft carrier ---------- */
function aircraft(b, x, y, z, s, yaw){
  const c = Math.cos(yaw), sn = Math.sin(yaw), P = (lx, lz) => [x + lx * c + lz * sn, z - lx * sn + lz * c];
  let p = P(0, 0); b.add('plane', new THREE.CapsuleGeometry(s * .07, s * .62, 3, 8), p[0], y + s * .13, p[1], 0, yaw, Math.PI / 2);
  p = P(s * .08, 0); b.box('plane', s * .2, s * .025, s * 1.05, p[0], y + s * .1, p[1], yaw);
  p = P(-s * .36, 0); b.box('plane', s * .11, s * .02, s * .36, p[0], y + s * .15, p[1], yaw); b.box('plane', s * .12, s * .16, s * .02, p[0], y + s * .15, p[1], yaw);
  p = P(s * .38, 0); b.cyl('dark', s * .12, s * .12, s * .01, p[0], y + s * .125, p[1], 0, Math.PI / 2, 10);
  p = P(s * .14, 0); b.box('glow', s * .08, s * .03, s * .06, p[0], y + s * .2, p[1], yaw);
}
function carrier(L, B){
  const b = new Builder(), h = hullLoft(L, B, B * .5, B * .46, { sheerBow: B * .1, sheerStern: 0, transom: .7, par: .12, bowPow: 1.7, flare: .9, rake: B * .5 });
  b.raw('hull', h.hull); b.raw('flight', h.deck);
  const fb = B * .46, hang = B * .56, top = fb + hang + B * .06, funnels = [];
  b.box('hull', L * .86, hang, B * .9, -L * .02, fb);
  for (const s of [-1, 1]){
    for (let k = 0; k < 9; k++) b.box('dark', L * .045, hang * .42, .08, -L * .38 + k * L * .088, fb + hang * .3, s * B * .452);
    b.windows(-L * .02, fb + hang * .86, s * B * .453, L * .8, 30, true, .07);
    // gallery sponsons with anti-aircraft mounts
    for (const fx of [.3, .16, -.06, -.22, -.36]){ b.box('steel', L * .06, B * .04, B * .2, L * fx, top - B * .2, s * B * .7); b.railBox(L * fx, s * B * .7, L * .06, B * .2, top - B * .16, .22); aa(b, L * fx, top - B * .16, s * B * .72, B * .14, s > 0 ? -1.3 : 1.3); }
  }
  // flight deck with rounded ends and painted markings
  b.box('flight', L * .92, B * .06, B * 1.3, -L * .005, fb + hang);
  b.cyl('flight', B * .65, B * .65, B * .06, L * .455, fb + hang, 0, 0, 0, 20, .7, 1); b.cyl('flight', B * .65, B * .65, B * .06, -L * .465, fb + hang, 0, 0, 0, 20, .5, 1);
  for (let k = 0; k < 15; k++) b.box('white', L * .034, .035, B * .04, (k - 7) * L * .06, top);
  for (const s of [-1, 1]) b.box('white', L * .9, .035, B * .022, 0, top, s * B * .6);
  b.box('white', L * .008, .035, B * 1.16, L * .43, top); b.box('white', L * .008, .035, B * 1.16, -L * .44, top);
  for (const ex of [.22, -.2]){ for (const s of [-1, 1]){ b.box('dark', L * .1, .04, .05, L * ex, top, s * B * .3); b.box('dark', .05, .04, B * .6, L * ex + s * L * .05, top); } }
  for (let k = 0; k < 6; k++) b.box('dark', .04, .05, B * 1.1, -L * (.27 + k * .022), top);
  // island: stacked bridges, raked funnel, lattice mast and radar
  const ix = L * .07, iz = B * .5;
  b.box('steel', L * .15, B * .34, B * .22, ix, top, iz); b.box('steel', L * .11, B * .22, B * .2, ix + L * .01, top + B * .34, iz); b.box('steel', L * .07, B * .18, B * .18, ix + L * .02, top + B * .56, iz);
  b.railBox(ix, iz, L * .15, B * .22, top + B * .34, .22); b.railBox(ix + L * .01, iz, L * .11, B * .2, top + B * .56, .22);
  b.windows(ix + L * .02, top + B * .66, iz - B * .092, L * .06, 6, true, .08); b.windows(ix + L * .02 + L * .036, top + B * .66, iz, B * .16, 3, false, .08);
  b.windows(ix + L * .01, top + B * .45, iz - B * .102, L * .1, 8, true, .08);
  b.cyl('steel', B * .1, B * .13, B * .55, ix - L * .05, top + B * .3, iz, 0, .16, 14, 1.4, .8); b.cyl('dark', B * .105, B * .1, B * .07, ix - L * .05 - B * .09, top + B * .82, iz, 0, .16, 14, 1.4, .8);
  funnels.push([ix - L * .05 - B * .12, top + B * .9, iz]);
  b.rod('dark', B * .028, ix + L * .02, top + B * .74, iz, ix + L * .02, top + B * 1.5, iz, 6);
  for (const s of [-1, 1]) b.rod('dark', B * .016, ix + L * .02 + s * B * .14, top + B * .74, iz, ix + L * .02, top + B * 1.25, iz, 4);
  b.radar(ix + L * .02, top + B * 1.18, iz, B * .5, B * .28); b.box('glow', .06, .06, .06, ix + L * .02, top + B * 1.5, iz);
  // air group spotted aft, wings overlapping
  for (let k = 0; k < 10; k++) aircraft(b, -L * (.14 + .034 * k), top, (k % 2 ? 1 : -1) * B * .27, B * .62, (k % 2 ? -.35 : .35));
  aircraft(b, L * .2, top, -B * .08, B * .62, 0);
  deckRails(b, h, L, .38, .47);
  const g = b.build(); g.userData = { funnels, L, B, deck: top }; return g;
}

/* ---------- submarine ---------- */
function submarine(L, B){
  const b = new Builder(), r = B / 2, pts = [];
  for (let k = 0; k <= 24; k++){ const u = k / 24, x = (u - .5) * L; pts.push(new THREE.Vector2(r * Math.pow(Math.sin(Math.PI * Math.pow(u, .8)), .55) * (u < .12 ? .55 + u * 3.75 : 1) + .01, x)); }
  b.add('sub', new THREE.LatheGeometry(pts, 20), 0, -B * .16, 0, 0, 0, -Math.PI / 2, 1, 1, 1);
  b.box('sub', L * .74, B * .12, B * .46, L * .02, B * .28); b.box('dark', L * .74, .03, B * .4, L * .02, B * .4);
  for (const s of [-1, 1]) for (let k = 0; k < 22; k++) b.box('dark', L * .016, B * .035, .03, -L * .32 + k * L * .031, B * .31, s * B * .232);
  // sail with lit bridge, planes, periscopes and snorkel
  const sx = L * .07;
  b.cyl('sub', B * .16, B * .19, B * .62, sx, B * .4, 0, 0, 0, 16, 3.2, 1); b.box('sub', L * .1, B * .1, B * .2, sx + L * .01, B * 1.0);
  b.windows(sx + L * .065, B * .82, 0, B * .22, 3, false, .07);
  for (const s of [-1, 1]) b.box('sub', L * .045, B * .03, B * .34, sx + L * .02, B * .72, s * B * .3);
  b.rod('dark', B * .022, sx, B * 1.0, 0, sx, B * 1.55, 0, 6); b.rod('dark', B * .018, sx - L * .02, B * 1.0, 0, sx - L * .02, B * 1.38, 0, 6); b.rod('dark', B * .035, sx + L * .03, B * 1.0, 0, sx + L * .03, B * 1.28, 0, 6);
  b.railBox(sx + L * .01, 0, L * .09, B * .2, B * 1.1, .2);
  // deck gun, bow planes, stern fins and rudder, jumping wire
  b.cyl('dark', B * .1, B * .12, B * .1, L * .22, B * .4, 0, 0, 0, 10); b.box('steel', B * .22, B * .16, B * .16, L * .22, B * .5); gun(b, L * .22 + B * .1, B * .6, 0, B * .7, B * .03, 0, .12);
  for (const s of [-1, 1]){ b.box('sub', L * .04, B * .03, B * .4, L * .4, B * .0, s * B * .42); b.box('sub', L * .05, B * .03, B * .44, -L * .44, -B * .05, s * B * .3); }
  b.box('sub', L * .05, B * .5, B * .03, -L * .455, -B * .05);
  b.rod('dark', .015, L * .47, B * .3, 0, sx + L * .03, B * 1.28, 0, 3); b.rod('dark', .015, sx - L * .02, B * 1.38, 0, -L * .44, B * .35, 0, 3);
  for (let k = 0; k < 16; k++){ const x0 = -L * .33 + k * L * .044; if (Math.abs(x0 - sx) < L * .09) continue; for (const s of [-1, 1]) b.rail(x0, s * B * .2, x0 + L * .044, s * B * .2, B * .4, .26); }
  const g = b.build(); g.userData = { funnels: [], L, B, deck: B * .4 }; return g;
}

export const DIMS = { carrier: [46, 7.6], dreadnought: [37, 6.6], cruiser: [27.5, 4.7], submarine: [26, 3.5], destroyer: [18, 3.2] };
export function shipModel(id){
  const [L, B] = DIMS[id];
  if (id === 'carrier') return carrier(L, B);
  if (id === 'submarine') return submarine(L, B);
  if (id === 'dreadnought') return gunShip(L, B, { fwd: 2, aft: 2, n: 3, ts: .58, gap: .1, tiers: 6, funnels: 1, deck: 'deck', sec: true, boats: 2, crane: true, paint: [.43, .48, .55] });
  if (id === 'cruiser') return gunShip(L, B, { fwd: 2, aft: 1, n: 2, ts: .52, gap: .115, tiers: 4, funnels: 2, deck: 'deck', sec: false, boats: 1, crane: true, paint: [.40, .45, .53] });
  return gunShip(L, B, { fwd: 1, aft: 1, n: 2, ts: .46, gap: .1, tiers: 2, funnels: 2, deck: 'flight', sec: false, boats: 1, crane: false, tubes: true, paint: [.38, .43, .50] });
}

export function planeModel(){ const b = new Builder(); aircraft(b, 0, 0, 0, 3.4, 0); return b.build(); }
