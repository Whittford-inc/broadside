/* Broadside shipyard: the tools the ships are built with.
 * Everything here works in metres, x toward the bow, y up from the waterline, z to starboard. Parts are written straight
 * into one vertex list per material, so a ship of many thousand parts is still only a handful of draw calls.          */
import * as THREE from './vendor/three.module.min.js';

export const METRES_PER_UNIT = 114.8 / 20;
const U = 1 / METRES_PER_UNIT, V3 = THREE.Vector3;
export function seeded(s){ return () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

class Soup {
  constructor(){ this.n = 0; this.cap = 6144; this.a = new Float32Array(this.cap * 12); } // position, normal, colour, uv, gloss
  put(x, y, z, nx, ny, nz, c, u, v, k){
    if (this.n === this.cap){ const b = new Float32Array((this.cap *= 2) * 12); b.set(this.a); this.a = b; }
    const o = this.n++ * 12, a = this.a; a[o] = x; a[o + 1] = y; a[o + 2] = z; a[o + 3] = nx; a[o + 4] = ny; a[o + 5] = nz; a[o + 6] = c[0]; a[o + 7] = c[1]; a[o + 8] = c[2]; a[o + 9] = u; a[o + 10] = v; a[o + 11] = k;
  }
}
const TILE = { steel: 14, teak: 7, flight: 14, glass: 14, glow: 14, disc: 14 };
const _a = new V3(), _b = new V3(), _c = new V3(), _n = new V3();

export class Yard {
  constructor(pal, detail = 2, seed = 7){
    this.s = {}; this.pal = pal; this.detail = detail; this.m = new THREE.Matrix4(); this.r = new THREE.Matrix3(); this.rand = seeded(seed); this.col = pal.side; this.k = 1; this.funnels = []; this.guns = [];
  }
  rnd(a, b){ return a + this.rand() * (b - a); }
  /* build something in its own frame: moved, turned (yaw, + is to port as seen from above) and tilted */
  at(x, y, z, yaw, fn, pitch = 0){
    const m = this.m, r = this.r; this.m = m.clone().multiply(new THREE.Matrix4().makeTranslation(x, y, z)).multiply(new THREE.Matrix4().makeRotationY(yaw)); if (pitch) this.m.multiply(new THREE.Matrix4().makeRotationZ(pitch));
    this.r = new THREE.Matrix3().setFromMatrix4(this.m); fn(); this.m = m; this.r = r;
  }
  world(x, y, z){ return new V3(x, y, z).applyMatrix4(this.m); }
  v(mat, x, y, z, nx, ny, nz, c, uv){
    const p = _a.set(x, y, z).applyMatrix4(this.m), n = _n.set(nx, ny, nz).applyMatrix3(this.r).normalize(), t = 1 / TILE[mat], s = this.s[mat] || (this.s[mat] = new Soup()); let u, w;
    if (uv){ u = uv[0]; w = uv[1]; } else { const q = this.axis || n, ax = Math.abs(q.x), ay = Math.abs(q.y), az = Math.abs(q.z); if (ay > ax && ay > az){ u = p.x * t; w = p.z * t; } else if (az >= ax){ u = p.x * t; w = p.y * t; } else { u = p.z * t; w = p.y * t; } }
    s.put(p.x, p.y, p.z, n.x, n.y, n.z, c || this.col, u, w, this.k);
  }
  tri(mat, a, b, c, col){ _b.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]); _c.set(c[0] - a[0], c[1] - a[1], c[2] - a[2]); const n = _b.cross(_c).normalize(), x = n.x, y = n.y, z = n.z; for (const p of [a, b, c]) this.v(mat, p[0], p[1], p[2], x, y, z, col); }
  quad(mat, a, b, c, d, col){ this.tri(mat, a, b, c, col); this.tri(mat, a, c, d, col); }
  /* four corners with their own normals, split into a grid so shading baked per vertex has somewhere to live */
  patch(mat, a, b, c, d, na, nb, nc, nd, nu, nv, col){
    this.axis = new V3(na[0] + nb[0] + nc[0] + nd[0], na[1] + nb[1] + nc[1] + nd[1], na[2] + nb[2] + nc[2] + nd[2]).applyMatrix3(this.r); // one texture direction per patch
    const P = (s, t, A, B, C, D, k) => (A[k] * (1 - s) + B[k] * s) * (1 - t) + (D[k] * (1 - s) + C[k] * s) * t, put = (s, t) => this.v(mat, P(s, t, a, b, c, d, 0), P(s, t, a, b, c, d, 1), P(s, t, a, b, c, d, 2), P(s, t, na, nb, nc, nd, 0), P(s, t, na, nb, nc, nd, 1), P(s, t, na, nb, nc, nd, 2), col);
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++){ const s0 = i / nu, s1 = (i + 1) / nu, t0 = j / nv, t1 = (j + 1) / nv; put(s0, t0); put(s1, t0); put(s1, t1); put(s0, t0); put(s1, t1); put(s0, t1); }
    this.axis = null;
  }
  /* ---- outlines (lists of [x, z]) ---- */
  rect(l, w, c = 0){ const a = l / 2, b = w / 2; c = Math.min(c, a * .9, b * .9); return c ? [[a, -b + c], [a, b - c], [a - c, b], [-a + c, b], [-a, b - c], [-a, -b + c], [-a + c, -b], [a - c, -b]] : [[a, -b], [a, b], [-a, b], [-a, -b]]; }
  round(l, w, r, n = 4, back = r){ // rounded rectangle; back = corner radius at the after end
    const p = [], q = (cx, cz, R, a0) => { for (let i = 0; i <= n; i++){ const a = a0 + i / n * Math.PI / 2; p.push([cx + Math.cos(a) * R, cz + Math.sin(a) * R]); } }; const a = l / 2, b = w / 2; r = Math.min(r, b, l); back = Math.max(.01, Math.min(back, b, l));
    q(a - r, b - r, r, 0); q(-a + back, b - back, back, Math.PI / 2); q(-a + back, -b + back, back, Math.PI); q(a - r, -b + r, r, Math.PI * 1.5); return p.filter((v, i) => { const w2 = p[(i + p.length - 1) % p.length]; return Math.hypot(v[0] - w2[0], v[1] - w2[1]) > .02; });
  }
  shift(p, x, z = 0, s = 1, sz = s){ return p.map(q => [q[0] * s + x, q[1] * sz + z]); }
  normals(p){ // outward edge normals and, where the outline is curved, smooth corner normals
    const n = p.length, cx = p.reduce((s, q) => s + q[0], 0) / n, cz = p.reduce((s, q) => s + q[1], 0) / n;
    const e = p.map((q, i) => { const r = p[(i + 1) % n]; let x = r[1] - q[1], z = -(r[0] - q[0]); const l = Math.hypot(x, z) || 1; x /= l; z /= l; if (x * ((q[0] + r[0]) / 2 - cx) + z * ((q[1] + r[1]) / 2 - cz) < 0){ x = -x; z = -z; } return [x, z]; });
    const corner = (i, k) => { const a = e[i], b = e[(i + k + n) % n], d = a[0] * b[0] + a[1] * b[1]; if (d < .78) return a; const x = a[0] + b[0], z = a[1] + b[1], l = Math.hypot(x, z); return [x / l, z / l]; };
    return { e, a: e.map((_, i) => corner(i, -1)), b: e.map((_, i) => corner(i, 1)) };
  }
  inset(p, d){ const { e } = this.normals(p), n = p.length; return p.map((q, i) => { const a = e[i], b = e[(i + n - 1) % n], x = a[0] + b[0], z = a[1] + b[1], k = d * 2 / Math.max(.6, x * x + z * z); return [q[0] - x * k, q[1] - z * k]; }); }
  flat(mat, p, y, up, col, fine = 3.2){ // a level face, fanned from its middle through rings
    const n = p.length, cx = p.reduce((s, q) => s + q[0], 0) / n, cz = p.reduce((s, q) => s + q[1], 0) / n, R = Math.max(...p.map(q => Math.hypot(q[0] - cx, q[1] - cz))), rings = Math.min(6, Math.max(1, Math.round(R / fine * (this.detail > 1 ? 1 : .5))));
    let area = 0; p.forEach((q, i) => { const r = p[(i + 1) % n]; area += q[0] * r[1] - r[0] * q[1]; }); const flip = (area > 0) === (up > 0);
    p.forEach((q, i) => { const r = p[(i + 1) % n], cut = Math.max(1, Math.round(Math.hypot(r[0] - q[0], r[1] - q[1]) / fine * (this.detail > 1 ? 1 : .5)));
      for (let k = 0; k < cut; k++){ const A = [q[0] + (r[0] - q[0]) * k / cut, q[1] + (r[1] - q[1]) * k / cut], B = [q[0] + (r[0] - q[0]) * (k + 1) / cut, q[1] + (r[1] - q[1]) * (k + 1) / cut];
        for (let j = 0; j < rings; j++){ const s0 = j / rings, s1 = (j + 1) / rings, L = (T, s) => [cx + (T[0] - cx) * s, cz + (T[1] - cz) * s], a = L(A, s1), b = L(B, s1), c = L(B, s0), d = L(A, s0), put = t => this.v(mat, t[0], y, t[1], 0, up, 0, col); const T1 = [a, b, c], T2 = j ? [a, c, d] : null; if (flip){ T1.reverse(); T2 && T2.reverse(); } T1.forEach(put); T2 && T2.forEach(put); } } });
  }
  /* ---- solids ---- */
  // straight-sided block on any convex outline, with a small bevel round the top that catches the light
  prism(p, y, h, o = {}){
    const { col = this.col, top = this.pal.top, topMat = 'steel', bevel = .12, bottom = false, mat = 'steel', over = null } = o, n = p.length, N = this.normals(p), b = Math.min(bevel, h * .4), f = this.detail > 1 ? 3 : 6, q = over || (b ? this.inset(p, b) : p), y1 = y + h - (over ? 0 : b);
    const P = over ? over : p;
    for (let i = 0; i < n; i++){ const a = p[i], c = p[(i + 1) % n], A = P[i], C = P[(i + 1) % n], l = Math.hypot(c[0] - a[0], c[1] - a[1]), na = N.a[i], nb = N.b[i]; let sl = 0; if (over){ const run = Math.hypot((a[0] + c[0] - A[0] - C[0]) / 2, (a[1] + c[1] - A[1] - C[1]) / 2); const s = (N.e[i][0] * ((a[0] + c[0]) - (A[0] + C[0])) + N.e[i][1] * ((a[1] + c[1]) - (A[1] + C[1]))) > 0 ? 1 : -1; sl = s * run / h; }
      this.ring(mat, a, c, A, C, y, y1, na, nb, sl, Math.max(1, Math.round(l / f)), Math.max(1, Math.round((y1 - y) / f)), col);
      if (b && !over) this.ring(mat, a, c, q[i], q[(i + 1) % n], y1, y + h, na, nb, 1, Math.max(1, Math.round(l / f)), 1, col); }
    if (topMat) this.flat(topMat, q, y + h, 1, topMat === 'steel' ? top : [1, 1, 1]); if (bottom) this.flat(mat, p, y, -1, col, 6);
  }
  ring(mat, a, c, A, C, y0, y1, na, nb, slope, nu, nv, col){ // one wall between a lower and an upper edge, facing outward
    const p = [a[0], y0, a[1]], q = [c[0], y0, c[1]], r = [C[0], y1, C[1]], s = [A[0], y1, A[1]], k = 1 / Math.hypot(1, slope), m = na, t = nb, Na = [m[0] * k, slope * k, m[1] * k], Nb = [t[0] * k, slope * k, t[1] * k];
    const x = (q[0] - p[0]), z = (q[2] - p[2]), facing = (-z * (na[0] + nb[0]) + x * (na[1] + nb[1])) * 1; // which way round gives an outward face
    facing > 0 ? this.patch(mat, p, q, r, s, Na, Nb, Nb, Na, nu, nv, col) : this.patch(mat, q, p, s, r, Nb, Na, Na, Nb, nu, nv, col);
  }
  box(l, h, w, x, y, z = 0, o = {}){ const f = () => this.prism(this.rect(l, w, o.c ?? Math.min(.08, l * .1, w * .1)), 0, h, { bevel: o.c ?? Math.min(.08, h * .2), ...o }); this.at(x, y, z, o.yaw || 0, f, o.pitch || 0); }
  slab(l, h, w, x, y, z, col, yaw = 0, mat = 'steel', pitch = 0){ // plain small box, 12 triangles
    this.at(x, y, z, yaw, () => { const a = l / 2, b = w / 2, Q = (p, q, r, s) => this.quad(mat, p, q, r, s, col); Q([a, 0, b], [a, 0, -b], [a, h, -b], [a, h, b]); Q([-a, 0, -b], [-a, 0, b], [-a, h, b], [-a, h, -b]); Q([-a, 0, b], [a, 0, b], [a, h, b], [-a, h, b]); Q([a, 0, -b], [-a, 0, -b], [-a, h, -b], [a, h, -b]); Q([-a, h, b], [a, h, b], [a, h, -b], [-a, h, -b]); Q([-a, 0, -b], [a, 0, -b], [a, 0, b], [-a, 0, b]); }, pitch);
  }
  seg(r){ return this.detail > 1 ? Math.max(6, Math.min(28, Math.round(7 + r * 5))) : Math.max(5, Math.min(14, Math.round(5 + r * 2.4))); }
  // upright drum; sx/sz make it oval, rake leans it aft per metre of height
  drum(r0, r1, h, x, y, z = 0, o = {}){
    const { col = this.col, top = this.pal.top, cap = true, seg = this.seg(Math.max(r0, r1)), sx = 1, rake = 0, mat = 'steel', under = false } = o, sl = (r0 - r1) / h, nv = Math.max(1, Math.round(h / 4));
    for (let i = 0; i < seg; i++){ const a = i / seg * 6.28319, b = (i + 1) / seg * 6.28319, P = (t, r, k) => [x + Math.cos(t) * r * sx - rake * h * k, y + h * k, z + Math.sin(t) * r], N = t => { const nx = Math.cos(t) / sx, nz = Math.sin(t), l = Math.hypot(nx, nz, sl); return [nx / l, sl / l, nz / l]; }, na = N(a), nb = N(b); this.patch(mat, P(b, r0, 0), P(a, r0, 0), P(a, r1, 1), P(b, r1, 1), nb, na, na, nb, 1, nv, col); }
    if (cap || under){ const p = Array.from({ length: seg }, (_, i) => [x - rake * h + Math.cos(i / seg * 6.28319) * r1 * sx, z + Math.sin(i / seg * 6.28319) * r1]); if (cap) this.flat(mat, p, y + h, 1, top); if (under) this.flat(mat, this.shift(p, rake * h), y, -1, col); }
  }
  // a straight bar between two points, tapering if asked
  bar(r, a, b, o = {}){
    const { r1 = r, seg = r > .35 ? this.seg(r) : r > .12 ? 6 : this.detail > 1 ? 4 : 3, col = this.col, caps = r > .1, mat = 'steel' } = o, d = new V3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), L = d.length(); if (L < 1e-4) return; d.divideScalar(L);
    const u = Math.abs(d.y) < .9 ? new V3(0, 1, 0).cross(d).normalize() : new V3(1, 0, 0).cross(d).normalize(), w = d.clone().cross(u), R = (t, q, p) => [p[0] + (u.x * Math.cos(t) + w.x * Math.sin(t)) * q, p[1] + (u.y * Math.cos(t) + w.y * Math.sin(t)) * q, p[2] + (u.z * Math.cos(t) + w.z * Math.sin(t)) * q], N = t => R(t, 1, [0, 0, 0]);
    for (let i = 0; i < seg; i++){ const s = i / seg * 6.28319, t = (i + 1) / seg * 6.28319, ns = N(s), nt = N(t); this.patch(mat, R(s, r, a), R(t, r, a), R(t, r1, b), R(s, r1, b), ns, nt, nt, ns, 1, 1, col); if (caps && r1 > .02){ this.tri(mat, b, R(s, r1, b), R(t, r1, b), col); } }
  }
  tub(r, h, x, y, z, col = this.col, t = .12){ // open gun tub with a splinter shield
    const seg = this.seg(r); this.drum(r, r, h, x, y, z, { col, cap: false, seg }); this.flat('steel', Array.from({ length: seg }, (_, i) => [x + Math.cos(i / seg * 6.28319) * r, z + Math.sin(i / seg * 6.28319) * r]), y + .06, 1, this.pal.top);
    for (let i = 0; i < seg; i++){ const a = i / seg * 6.28319, b = (i + 1) / seg * 6.28319, q = r - t, P = (g, k, yy) => [x + Math.cos(g) * k, yy, z + Math.sin(g) * k]; this.patch('steel', P(a, q, y), P(b, q, y), P(b, q, y + h), P(a, q, y + h), [-Math.cos(a), 0, -Math.sin(a)], [-Math.cos(b), 0, -Math.sin(b)], [-Math.cos(b), 0, -Math.sin(b)], [-Math.cos(a), 0, -Math.sin(a)], 1, 1, col); this.quad('steel', P(b, r, y + h), P(a, r, y + h), P(a, q, y + h), P(b, q, y + h), col); }
  }
  ball(r, x, y, z, o = {}){ // squashed sphere or dome
    const { sx = 1, sy = 1, sz = 1, from = -1, col = this.col, mat = 'steel' } = o, A = Math.max(6, this.seg(r)), B = Math.max(3, Math.round(A / 2)), P = (i, j) => { const a = i / A * 6.28319, e = Math.asin(from) + (Math.PI / 2 - Math.asin(from)) * j / B, c = Math.cos(e); return [c * Math.cos(a), Math.sin(e), c * Math.sin(a)]; };
    const pt = p => [x + p[0] * r * sx, y + p[1] * r * sy, z + p[2] * r * sz], nm = p => { const n = [p[0] / sx, p[1] / sy, p[2] / sz], l = Math.hypot(...n); return n.map(q => q / l); };
    for (let i = 0; i < A; i++) for (let j = 0; j < B; j++){ const a = P(i, j), b = P(i + 1, j), c = P(i + 1, j + 1), d = P(i, j + 1); this.patch(mat, pt(b), pt(a), pt(d), pt(c), nm(b), nm(a), nm(d), nm(c), 1, 1, col); }
  }
  /* ---- fittings ---- */
  rail(pts, y, o = {}){ // guard rail along a run of points; y may be a function of x
    const { h = 1.05, closed = false, gap = 2.3 } = o, Y = typeof y === 'function' ? y : () => y, n = pts.length, col = this.pal.rail, wires = this.detail > 1 ? [1, .68, .36] : [1, .5];
    for (let i = 0; i < n - (closed ? 0 : 1); i++){ const a = pts[i], b = pts[(i + 1) % n], ya = Y(a[0]), yb = Y(b[0]), l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l < .05) continue; for (const k of wires) this.bar(k === 1 ? .030 : .020, [a[0], ya + h * k, a[1]], [b[0], yb + h * k, b[1]], { col, seg: 3, caps: false });
      const c = Math.max(1, Math.round(l / (this.detail > 1 ? gap : gap * 2.2))); for (let j = 0; j < c; j++){ const s = j / c, x = a[0] + (b[0] - a[0]) * s, z = a[1] + (b[1] - a[1]) * s, yy = ya + (yb - ya) * s; this.bar(.032, [x, yy, z], [x, yy + h, z], { col, seg: 3, caps: false }); } }
  }
  deck(p, y, o = {}){ // a platform: thin slab, toe edge, rail round it
    const t = o.t ?? .28; this.prism(p, y - t, t, { bevel: .04, bottom: true, col: o.col, top: o.top }); if (o.rail !== false) this.rail(this.inset(p, .12), y, { closed: true, h: o.h }); if (o.brace){ const c = o.brace; for (const q of p.filter((_, i) => i % Math.max(1, Math.round(p.length / 8)) === 0)) this.bar(.07, [q[0] * .96 + c[0] * .04, y - t, q[1] * .96 + c[1] * .04], [c[0] + (q[0] - c[0]) * .45, y - t - c[2], c[1] + (q[1] - c[1]) * .45], { seg: 3, caps: false }); }
  }
  glassBand(p, y, h, o = {}){ // bridge windows: dark panes with mullions round the forward part of an outline
    const N = this.normals(p), n = p.length, min = o.from ?? .15; for (let i = 0; i < n; i++){ const e = N.e[i]; if (e[0] < min) continue; const a = p[i], b = p[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]), c = Math.max(1, Math.round(l / 1.15)), f = .035;
      for (let j = 0; j < c; j++){ const g = .09 / l, s = j / c + g, t = (j + 1) / c - g, P = (k, yy, d) => [a[0] + (b[0] - a[0]) * k + e[0] * d, yy, a[1] + (b[1] - a[1]) * k + e[1] * d], q = [P(s, y, f), P(t, y, f), P(t, y + h, f), P(s, y + h, f)], lit = this.rand() < (o.lit ?? .22), x = (b[0] - a[0]), z = (b[1] - a[1]); if (-z * e[0] + x * e[1] < 0) q.reverse(); this.quad(lit ? 'glow' : 'glass', ...q, lit ? [.55, .34, .15] : [1, 1, 1]); } }
  }
  port(x, y, z, nx, nz, lit = .16, r = .19){ // a scuttle with its brass rim and rain gutter
    const ux = -nz, uz = nx, n = this.detail > 1 ? 8 : 6, on = this.rand() < lit, P = (a, q, d) => [x + ux * Math.cos(a) * q + nx * d, y + Math.sin(a) * q, z + uz * Math.cos(a) * q + nz * d], c = [x + nx * .03, y, z + nz * .03];
    for (let i = 0; i < n; i++){ const a = i / n * 6.28319, b = (i + 1) / n * 6.28319; this.tri(on ? 'glow' : 'glass', c, P(b, r, .03), P(a, r, .03), on ? [.8, .5, .22] : [1, 1, 1]); if (this.detail > 1) this.quad('steel', P(a, r, .05), P(b, r, .05), P(b, r * 1.32, .0), P(a, r * 1.32, .0), this.pal.dark); }
  }
  door(x, y, z, nx, nz){ const yaw = Math.atan2(-nz, nx); this.at(x, y, z, yaw, () => { this.slab(.07, 1.75, .75, .03, .18, 0, this.col); if (this.detail > 1){ for (const k of [.45, 1.0, 1.55]) this.slab(.05, .06, .22, .09, .18 + k - .2, -.36, this.pal.dark); this.slab(.03, .5, .04, .1, .8, .22, this.pal.dark); } }); }
  ladder(x, y, z, h, yaw){ if (this.detail < 2) return; this.at(x, y, z, yaw, () => { for (const s of [-.21, .21]) this.bar(.025, [0, 0, s], [0, h, s], { seg: 3, caps: false, col: this.pal.rail }); for (let k = .25; k < h; k += .33) this.bar(.016, [0, k, -.21], [0, k, .21], { seg: 3, caps: false, col: this.pal.rail }); }); }
  stair(x, y, z, h, yaw){ const n = Math.round(h / .28); this.at(x, y, z, yaw, () => { for (const s of [-.42, .42]){ this.bar(.05, [0, 0, s], [h * .62, h, s], { seg: 3, caps: false }); this.bar(.025, [0, .9, s], [h * .62, h + .9, s], { seg: 3, caps: false, col: this.pal.rail }); } for (let i = 1; i < n; i += this.detail > 1 ? 1 : 2) this.slab(.2, .03, .8, h * .62 * i / n, h * i / n, 0, this.pal.dark); }); }
  vent(x, y, z, h = 1.1, r = .28){ this.drum(r * .62, r * .62, h, x, y, z, { cap: false }); this.ball(r, x, y + h, z, { sy: .55, from: 0 }); this.drum(r, r, .12, x, y + h - .1, z, { cap: false, under: true }); }
  cowl(x, y, z, h = 1.6, r = .34, yaw = 0){ this.drum(r * .7, r * .7, h, x, y, z, { cap: false }); this.at(x, y + h, z, yaw, () => { this.ball(r, 0, .1, 0, { sy: 1.05 }); this.drum(r * .92, r * 1.05, .16, 0, 0, 0, { cap: false, seg: 8 }); this.bar(r * .95, [0, .1, 0], [r * 1.05, .22, 0], { r1: r * 1.12, col: this.col }); this.bar(r * .9, [r * 1.0, .215, 0], [r * 1.07, .22, 0], { col: [.01, .01, .012] }); }); }
  bitts(x, y, z, r = .22){ for (const s of [-1, 1]){ this.drum(r, r, .75, x + s * r * 2.4, y, z, { col: this.pal.dark }); this.drum(r * 1.3, r * 1.3, .1, x + s * r * 2.4, y + .7, z, { col: this.pal.dark, seg: 8 }); } this.slab(r * 8, .09, r * 3, x, y, z, this.pal.dark); }
  locker(x, y, z, l = 1.3, h = .8, w = .6, yaw = 0){ this.at(x, y, z, yaw, () => { this.prism(this.rect(l, w, .04), 0, h, { bevel: .05, top: this.col }); if (this.detail > 1) this.slab(l * 1.04, .05, w * 1.08, 0, h - .14, 0, this.col); }); }
  raft(x, y, z, nx, nz, tilt = .12){ // life float hung on a bulkhead
    const yaw = Math.atan2(-nz, nx); this.at(x, y, z, yaw, () => { const n = this.detail > 1 ? 14 : 8, m = this.detail > 1 ? 6 : 4, R = (a, b) => { const c = Math.cos(a), s = Math.sin(a), k = 1 + Math.cos(b) * .24; return [Math.sin(b) * .22 + .24, s * .62 * k, c * 1.05 * k]; }; for (let i = 0; i < n; i++) for (let j = 0; j < m; j++){ const a = i / n * 6.28319, a1 = (i + 1) / n * 6.28319, b = j / m * 6.28319, b1 = (j + 1) / m * 6.28319, N = (s, t) => { const c = Math.cos(t); return [Math.sin(t), Math.sin(s) * c, Math.cos(s) * c]; }; this.patch('steel', R(a, b), R(a, b1), R(a1, b1), R(a1, b), N(a, b), N(a, b1), N(a1, b1), N(a1, b), 1, 1, this.pal.raft); } this.slab(.05, .8, 1.5, .2, -.4, 0, this.pal.dark); }, tilt);
  }
  boat(x, y, z, L = 8, yaw = 0, cover = true){ // a ship's boat in its cradle, under a canvas cover
    this.at(x, y, z, yaw, () => { const n = 10, m = 6, W = L * .27, H = L * .15, S = (i, j) => { const t = i / n * 2 - 1, w = Math.pow(1 - Math.abs(t) ** 2.4, .6) * (t < -.92 ? .8 : 1), a = j / m * Math.PI, s = Math.sin(a), sheer = .16 * H * t * t; return [t * L / 2, H - s * H * (.35 + .65 * w) + sheer, -Math.cos(a) * W / 2 * w * (.55 + .45 * (1 - s * .4))]; };
      for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) this.quad('steel', S(i, j), S(i + 1, j), S(i + 1, j + 1), S(i, j + 1), this.pal.boat);
      for (let i = 0; i < n; i++){ const a = S(i, 0), b = S(i + 1, 0), c = S(i + 1, m), d = S(i, m), ri = .34 * Math.pow(1 - ((i / n * 2 - 1) ** 2), .4), rj = .34 * Math.pow(Math.max(0, 1 - (((i + 1) / n * 2 - 1) ** 2)), .4), e = [a[0], a[1] + (cover ? ri : -.35), 0], f = [b[0], b[1] + (cover ? rj : -.35), 0], cv = cover ? this.pal.canvas : [.16, .10, .06]; this.quad('steel', b, a, e, f, cv); this.quad('steel', f, e, d, c, cv); }
      for (const s of [-.28, .28]) this.slab(.18, H * .45, W * .7, L * s, -.05, 0, this.pal.dark); });
  }
  davit(x, y, z, side, h = 4.2, out = 2.2){ const n = 5; let p = [x, y, z]; for (let i = 1; i <= n; i++){ const a = i / n * 1.35, q = [x, y + h * .55 + Math.sin(a) * h * .45, z + side * out * (1 - Math.cos(a))]; this.bar(.12, p, q, { seg: 5 }); p = q; } this.bar(.02, p, [p[0], p[1] - 1.6, p[2]], { seg: 3, col: this.pal.rail }); }
  search(x, y, z, r = .55, yaw = 0, el = .25){ this.drum(r * .5, r * .6, r * 1.1, x, y, z, { seg: 8 }); this.at(x, y + r * 1.9, z, yaw, () => { this.bar(r, [-r * .8, 0, 0], [r * .55, 0, 0], { seg: this.detail > 1 ? 12 : 8 }); this.bar(r * .88, [r * .5, 0, 0], [r * .58, 0, 0], { mat: 'glass', col: [1, 1, 1], seg: 10 }); }, el); }
  lattice(x, y, z, w, h, n = 5, m = 4, yaw = 0){ const s = this.detail > 1 ? 1 : 2; this.at(x, y, z, yaw, () => { for (let i = 0; i <= n; i += s) this.bar(.035, [0, 0, (i / n - .5) * w], [0, h, (i / n - .5) * w], { seg: 3, caps: false, col: this.pal.dark }); for (let j = 0; j <= m; j += s) this.bar(.035, [0, h * j / m, -w / 2], [0, h * j / m, w / 2], { seg: 3, caps: false, col: this.pal.dark }); for (const q of [-.3, .3]) this.bar(.06, [-.5, h * .5, q * w * .4], [0, h * .5 + h * q, q * w], { seg: 3, caps: false, col: this.pal.dark }); }); }
  truss(a, b, w, col = this.pal.dark){ // three-chord lattice girder
    const d = new V3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), L = d.length(); d.normalize(); const u = new V3(0, 1, 0).cross(d).normalize(), v = d.clone().cross(u), C = [0, 1, 2].map(k => { const t = k * 2.0944 + .52; return u.clone().multiplyScalar(Math.cos(t) * w).add(v.clone().multiplyScalar(Math.sin(t) * w)); }), P = (k, s) => [a[0] + d.x * L * s + C[k].x, a[1] + d.y * L * s + C[k].y, a[2] + d.z * L * s + C[k].z], n = Math.max(2, Math.round(L / (w * (this.detail > 1 ? 2.4 : 5))));
    for (let k = 0; k < 3; k++){ this.bar(w * .13, P(k, 0), P(k, 1), { seg: 4, caps: false, col }); for (let i = 0; i < n; i++) this.bar(w * .07, P(k, i / n), P((k + 1) % 3, (i + 1) / n), { seg: 3, caps: false, col }); }
  }
  wire(a, b, sag = 0, r = .022){ if (!sag) return this.bar(r, a, b, { seg: 3, caps: false, col: this.pal.wire }); const n = 4; let p = a; for (let i = 1; i <= n; i++){ const s = i / n, q = [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s - sag * 4 * s * (1 - s), a[2] + (b[2] - a[2]) * s]; this.bar(r, p, q, { seg: 3, caps: false, col: this.pal.wire }); p = q; } }
  hoist(a, b, n = 4){ // a string of signal flags on its halyard
    this.wire(a, b); if (this.detail < 2) return; const C = [[.55, .04, .03], [.70, .52, .05], [.03, .09, .34], [.72, .72, .70]]; for (let i = 0; i < n; i++){ const s = .22 + i * .15, x = a[0] + (b[0] - a[0]) * s, y = a[1] + (b[1] - a[1]) * s, z = a[2] + (b[2] - a[2]) * s, w = 1.25, h = .95, c = C[Math.floor(this.rand() * 4)], e = C[Math.floor(this.rand() * 4)], k = .16; const q = (u0, u1, col) => { const A = [x - u0 * w, y + Math.sin(u0 * 4) * k * .3, z + Math.sin(u0 * 5) * k], B = [x - u1 * w, y + Math.sin(u1 * 4) * k * .3, z + Math.sin(u1 * 5) * k], D = [A[0], A[1] - h, A[2]], E = [B[0], B[1] - h, B[2]]; this.quad('steel', A, D, E, B, col); this.quad('steel', B, E, D, A, col); }; q(0, .33, c); q(.33, .66, e); q(.66, 1, c); } }

  /* ---- guns ---- */
  barrel(x, y, z, L, r0, r1, el, bag = null){ // stepped tube with a muzzle swell; bag = colour of a canvas blast bag
    this.at(x, y, z, 0, () => { this.bar(r0, [0, 0, 0], [L * .30, 0, 0], { r1: r0 * .94, col: this.pal.gun }); this.bar(r0 * .84, [L * .30, 0, 0], [L * .62, 0, 0], { r1: r0 * .70, col: this.pal.gun }); this.bar(r0 * .66, [L * .62, 0, 0], [L * .965, 0, 0], { r1, col: this.pal.gun }); this.bar(r1 * 1.18, [L * .955, 0, 0], [L, 0, 0], { col: this.pal.gun }); this.bar(r1 * .62, [L - .01, 0, 0], [L + .012, 0, 0], { col: [.004, .004, .005] }); if (bag) this.ball(r0 * 2.0, r0 * .2, 0, 0, { sx: 1.0, sy: 1.15, sz: .95, col: bag }); }, el);
    this.guns.push(null);
  }
  aa40(x, y, z, yaw, n = 4){ // 40 mm mount in its tub
    this.tub(n > 2 ? 2.7 : 2.0, 1.15, x, y, z); this.at(x, y + .1, z, yaw, () => { this.drum(.75, .85, .7, 0, 0, 0); this.slab(1.5, .7, n > 2 ? 2.0 : 1.2, -.2, .7, 0, this.pal.dark); this.at(.2, 1.35, 0, 0, () => { for (let i = 0; i < n; i++){ const s = (i - (n - 1) / 2) * (n > 2 ? .46 : .5); this.bar(.075, [-.6, 0, s], [.8, 0, s], { col: this.pal.gun }); this.bar(.042, [.8, 0, s], [2.25, 0, s], { col: this.pal.gun, seg: 5 }); this.bar(.075, [2.15, 0, s], [2.5, 0, s], { r1: .11, col: this.pal.gun, seg: 6 }); } }, .62); if (this.detail > 1) this.slab(.05, .7, n > 2 ? 2.2 : 1.3, .55, 1.0, 0, this.col, 0, 'steel', -.2); });
  }
  aa25(x, y, z, yaw, n = 3){ this.at(x, y, z, yaw, () => { this.drum(.5, .62, .5, 0, 0, 0, { seg: 8 }); this.slab(.9, .45, .9, -.1, .5, 0, this.pal.dark); this.at(.1, 1.05, 0, 0, () => { for (let i = 0; i < n; i++){ const s = (i - (n - 1) / 2) * .27; this.bar(.05, [-.4, 0, s], [.5, 0, s], { col: this.pal.gun, seg: 5 }); this.bar(.028, [.5, 0, s], [1.7, 0, s], { col: this.pal.gun, seg: 4 }); } }, .7); }); }
  aa20(x, y, z, yaw){ this.at(x, y, z, yaw, () => { this.drum(.16, .3, .95, 0, 0, 0, { seg: 6, col: this.pal.dark }); for (const s of [-1, 1]) this.slab(.03, .85, .5, .2, .85, s * .34, this.col, 0, 'steel', -.12); this.bar(.05, [-.5, .9, 0], [.45, 1.35, 0], { col: this.pal.gun, seg: 4 }); this.bar(.026, [.45, 1.35, 0], [1.5, 1.85, 0], { col: this.pal.gun, seg: 4 }); }); }

  /* ---- turn it into meshes ---- */
  build(mats, ao){
    const g = new THREE.Group(); let at = 0; const total = Object.keys(this.s).sort().reduce((t, k) => t + this.s[k].n, 0), use = ao && ao.length === total ? ao : null;
    for (const k of Object.keys(this.s).sort()){
      const s = this.s[k], n = s.n, a = s.a, P = new Float32Array(n * 3), N = new Int8Array(n * 4), C = new Uint8Array(n * 4), T = new Float32Array(n * 2), F = new Uint8Array(n * 4);
      for (let i = 0; i < n; i++){ const o = i * 12; P[i * 3] = a[o] * U; P[i * 3 + 1] = a[o + 1] * U; P[i * 3 + 2] = a[o + 2] * U; for (let j = 0; j < 3; j++){ N[i * 4 + j] = Math.round(a[o + 3 + j] * 127); C[i * 4 + j] = Math.round(Math.sqrt(Math.min(1, Math.max(0, a[o + 6 + j]))) * 255); } T[i * 2] = a[o + 9]; T[i * 2 + 1] = a[o + 10]; F[i * 4] = use ? use[at + i] : 255; F[i * 4 + 1] = Math.round(Math.min(1, a[o + 11] * .5) * 255); }
      at += n; const e = new THREE.BufferGeometry(); e.setAttribute('position', new THREE.BufferAttribute(P, 3)); e.setAttribute('normal', new THREE.BufferAttribute(N, 4, true)); e.setAttribute('tone', new THREE.BufferAttribute(C, 4, true)); e.setAttribute('uv', new THREE.BufferAttribute(T, 2)); e.setAttribute('fx', new THREE.BufferAttribute(F, 4, true));
      const m = new THREE.Mesh(e, mats[k]); m.castShadow = m.receiveShadow = k !== 'glow'; m.userData.mat = k; g.add(m);
    }
    g.userData.verts = total; return g;
  }
  /* raw positions and normals in material order, for the shading baker */
  dump(){ const ks = Object.keys(this.s).sort(), n = ks.reduce((t, k) => t + this.s[k].n, 0), f = new Float32Array(n * 6); let q = 0; for (const k of ks){ const s = this.s[k]; for (let i = 0; i < s.n; i++){ for (let j = 0; j < 6; j++) f[q++] = s.a[i * 12 + j]; } } return f; }
}
