/* Broadside sea.
 *
 * The surface is simulated, not painted: a wind-sea spectrum (JONSWAP, with directional spreading and a crossing
 * swell) is evolved in time and turned into a moving height field by an FFT on the graphics chip, in three nested
 * patches from 1 km swell down to hand-sized ripples. Everything is in real metres at the ships' own scale, so a
 * 225 m battleship sits in waves of the right size.
 *
 *   - Where the surface folds over itself a crest breaks: foam is laid down there and left behind to dissolve.
 *   - Detail too small for a pixel is kept as slope variance, so distant water turns rough instead of mirror smooth.
 *   - Bow waves come from Kelvin's ship-wave integral; wakes, shell rings and torpedo tracks share one map.
 *   - The mesh is a geometry clipmap: nested rings around the camera, each blending into the next without seams.
 *   - Ships are reflected by a mirrored render of the scene; the sky by the baked sky itself.                    */
import * as THREE from './vendor/three.module.min.js';

export const METRES = 114.8 / 20;              // one world unit, see ships.js
const G = 9.81, TAU = Math.PI * 2, LOOP = 1200; // the sea repeats after 20 minutes
const PATCH = [1009, 139, 19.3];                // patch sizes in metres; unrelated lengths, so repeats never line up
const CUT = [0, .46, 3.4, 34];                  // which wavenumbers each patch carries
const WIND = { speed: 13.4, fetch: 165e3, dir: Math.atan2(.80, .60) }; // m/s, m, heading in the x-z plane (to the right and toward the viewer)
const SWELL = { height: 1.5, period: 11.5, dir: WIND.dir - .75 };
export const CHOP = 1.18;

/* ---------- spectrum ---------- */
function rng(seed){ return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const wrap = a => { a = (a + Math.PI) % TAU; return (a < 0 ? a + TAU : a) - Math.PI; };
function windSea(w, th){
  const wp = 22 * Math.cbrt(G * G / (WIND.speed * WIND.fetch)), al = .076 * Math.pow(WIND.speed * WIND.speed / (WIND.fetch * G), .22);
  const s = w <= wp ? .07 : .09, r = Math.exp(-((w - wp) ** 2) / (2 * s * s * wp * wp));
  const S = al * G * G / w ** 5 * Math.exp(-1.25 * (wp / w) ** 4) * Math.pow(3.3, r), q = w / wp;
  const b = q < .95 ? 2.61 * Math.pow(Math.max(q, .56), 1.3) : q < 1.6 ? 2.28 * Math.pow(q, -1.3) : Math.pow(10, -.4 + .8393 * Math.exp(-.567 * Math.log(q * q)));
  const d = wrap(th - WIND.dir), c = Math.cosh(b * d); return S * b / (2 * Math.tanh(b * Math.PI) * c * c);
}
function swellSea(w, th){
  const wp = TAU / SWELL.period, s = .07 * wp, d = wrap(th - SWELL.dir), sp = .16;
  return (SWELL.height / 4) ** 2 * Math.exp(-((w - wp) ** 2) / (2 * s * s)) / (s * Math.sqrt(TAU)) * Math.exp(-d * d / (2 * sp * sp)) / (sp * Math.sqrt(TAU));
}
function spectrum(N){
  const W = N * 3, out = new Float32Array(W * N * 4), rand = rng(1941), modes = [];
  const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-9)) * Math.cos(TAU * rand());
  for (let c = 0; c < 3; c++){
    const dk = TAU / PATCH[c], re = new Float32Array(N * N), im = new Float32Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++){
      const n = x < N / 2 ? x : x - N, m = y < N / 2 ? y : y - N, kx = n * dk, kz = m * dk, k = Math.hypot(kx, kz), a = gauss(), b = gauss();
      if (k < 1e-6 || k < CUT[c] || k >= CUT[c + 1] || n === -N / 2 || m === -N / 2) continue;
      const w = Math.sqrt(G * k), th = Math.atan2(kz, kx), S = (windSea(w, th) + swellSea(w, th)) * (G / (2 * w)) / k * Math.exp(-((k / 40) ** 2));
      const h = Math.sqrt(S * dk * dk / 2); re[y * N + x] = a * h; im[y * N + x] = b * h;
    }
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++){
      const i = y * N + x, j = ((N - y) % N) * N + ((N - x) % N), o = (y * W + c * N + x) * 4;
      out[o] = re[i]; out[o + 1] = im[i]; out[o + 2] = re[j]; out[o + 3] = -im[j];
      if (c === 0){ // the strongest long waves are also summed on the CPU, for the ships to ride
        const n = x < N / 2 ? x : x - N, m = y < N / 2 ? y : y - N; if (m < 0 || (m === 0 && n <= 0)) continue;
        const e = re[i] ** 2 + im[i] ** 2 + re[j] ** 2 + im[j] ** 2; if (e > 0) modes.push({ e, kx: n * dk, kz: m * dk, w: Math.floor(Math.sqrt(G * Math.hypot(n, m) * dk) / (TAU / LOOP)) * (TAU / LOOP), a: re[i], b: im[i], c: re[j], d: -im[j], r: 0, i: 0 });
      }
    }
  }
  modes.sort((p, q) => q.e - p.e); return { data: out, modes: modes.slice(0, 56) };
}
let MODES = [];
export const waveClock = { value: 0 };
function modesAt(t){ for (const m of MODES){ const c = Math.cos(m.w * t), s = -Math.sin(m.w * t); m.r = 2 * (m.a * c - m.b * s + m.c * c + m.d * s); m.i = 2 * (m.a * s + m.b * c + m.d * c - m.c * s); } }
/* height of the long waves at a point, in world units */
export function waveHeight(x, z){
  x *= METRES; z *= METRES; let h = 0;
  for (const m of MODES){ const p = m.kx * x + m.kz * z; h += m.r * Math.cos(p) - m.i * Math.sin(p); }
  return h / METRES;
}

/* ---------- the simulation, in plain WebGL2 ---------- */
const VS = `#version 300 es
void main(){ vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
layout(location = 0) out vec4 o0; layout(location = 1) out vec4 o1;`;
const EVOLVE = `${HEAD}
uniform sampler2D h0; uniform float t; uniform int N; uniform vec3 L;
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy); int c = p.x / N; ivec2 q = ivec2(p.x - c * N, p.y);
  vec2 n = vec2(q.x < N / 2 ? q.x : q.x - N, q.y < N / 2 ? q.y : q.y - N), k = n * 6.28318531 / (c == 0 ? L.x : c == 1 ? L.y : L.z);
  float kl = max(length(k), 1e-5), w = floor(sqrt(${G} * kl) / ${(TAU / LOOP).toFixed(8)}) * ${(TAU / LOOP).toFixed(8)};
  vec4 a = texelFetch(h0, p, 0); float s = -sin(w * t), e = cos(w * t);
  vec2 h = vec2(a.x * e - a.y * s, a.x * s + a.y * e) + vec2(a.z * e + a.w * s, a.w * e - a.z * s), ih = vec2(-h.y, h.x);
  o0 = vec4(ih * (k.x / kl + 1.0), ih * (k.y / kl) * (1.0 - k.x));            // sideways push x + i height, push z + i d(push x)/dz
  o1 = vec4(ih * k.x - h * k.y, -(h * k.x * k.x + ih * k.y * k.y) / kl);        // slopes, and how much the push squeezes the surface
}`;
const FFT = `${HEAD}
uniform sampler2D a, b; uniform int N, Ns, R, horiz;
vec4 cm(vec4 v, vec2 w){ return vec4(v.x * w.x - v.y * w.y, v.x * w.y + v.y * w.x, v.z * w.x - v.w * w.y, v.z * w.y + v.w * w.x); }
vec4 turn(vec4 v, int n){ n = n & 3; return n == 0 ? v : n == 1 ? vec4(-v.y, v.x, -v.w, v.z) : n == 2 ? -v : vec4(v.y, -v.x, v.w, -v.z); }
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy); int c = p.x / N, x = horiz == 1 ? p.x - c * N : p.y;
  int r = (x / Ns) % R, m = x % Ns, j = (x / (Ns * R)) * Ns + m, q = N / R; float an = 6.28318531 * float(m) / float(Ns * R);
  o0 = vec4(0.0); o1 = vec4(0.0);
  for (int s = 0; s < R; s++){
    int i = j + s * q; ivec2 at = horiz == 1 ? ivec2(c * N + i, p.y) : ivec2(p.x, i); vec2 w = vec2(cos(an * float(s)), sin(an * float(s))); int n = R == 4 ? r * s : 2 * r * s;
    o0 += turn(cm(texelFetch(a, at, 0), w), n); o1 += turn(cm(texelFetch(b, at, 0), w), n);
  }
}`;
const RESOLVE = `${HEAD}
uniform sampler2D a, b, was; uniform int N, c; uniform float dt; uniform vec3 brk;
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy), q = ivec2(p.x + c * N, p.y); vec4 A = texelFetch(a, q, 0), B = texelFetch(b, q, 0);
  float X = 1.0 + ${CHOP.toFixed(3)} * B.z, Z = 1.0 + ${CHOP.toFixed(3)} * B.w, C = ${CHOP.toFixed(3)} * A.w, J = X * Z - C * C;
  o0 = vec4(A.x * ${CHOP.toFixed(3)}, A.y, A.z * ${CHOP.toFixed(3)}, 0.0) / ${METRES.toFixed(4)}; o0.w = J;
  vec2 s = B.xy / max(vec2(X, Z), 0.38); s *= min(1.0, 1.25 / max(length(s), 1e-4));
  int M = N - 1; float f = texelFetch(was, p, 0).w, n = texelFetch(was, (p + ivec2(1, 0)) & M, 0).w + texelFetch(was, (p - ivec2(1, 0) + N) & M, 0).w + texelFetch(was, (p + ivec2(0, 1)) & M, 0).w + texelFetch(was, (p - ivec2(0, 1) + N) & M, 0).w;
  f = mix(f, n * 0.25, min(0.5, dt * 1.6)) * exp(-dt / brk.z);
  o1 = vec4(s, dot(s, s), max(f, clamp((brk.x - J) * brk.y, 0.0, 1.0)));
}`;
class Sim {
  constructor(renderer, N){
    const gl = this.gl = renderer.getContext(); this.renderer = renderer; this.N = N; this.ok = false; this.flip = 0;
    const spec = spectrum(N); MODES = spec.modes;
    const full = gl.getExtension('EXT_color_buffer_float'); if (!full && !gl.getExtension('EXT_color_buffer_half_float')) return;
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    const tex = (w, h, ifmt, type, data, mip) => {
      const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      if (mip) gl.texStorage2D(gl.TEXTURE_2D, Math.log2(w) + 1, ifmt, w, h); else gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, gl.RGBA, type, data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mip ? gl.LINEAR : gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, mip ? gl.REPEAT : gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, mip ? gl.REPEAT : gl.CLAMP_TO_EDGE); return t;
    };
    const fbo = (...ts) => {
      const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); ts.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
      gl.drawBuffers(ts.map((_, i) => gl.COLOR_ATTACHMENT0 + i)); return f;
    };
    const good = f => { gl.bindFramebuffer(gl.FRAMEBUFFER, f); return gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE; };
    const pair = (ifmt, type) => { const t = [tex(N * 3, N, ifmt, type, null), tex(N * 3, N, ifmt, type, null)]; return { t, f: fbo(...t) }; };
    let mk = () => pair(gl.RGBA32F, gl.FLOAT); this.ping = full ? mk() : null;
    if (!this.ping || !good(this.ping.f)){ mk = () => pair(gl.RGBA16F, gl.HALF_FLOAT); this.ping = mk(); if (!good(this.ping.f)) return; }
    this.pong = mk(); this.h0 = tex(N * 3, N, gl.RGBA32F, gl.FLOAT, spec.data);
    this.maps = [0, 1, 2].map(() => { const d = tex(N, N, gl.RGBA16F, 0, null, true), s = [tex(N, N, gl.RGBA16F, 0, null, true), tex(N, N, gl.RGBA16F, 0, null, true)]; return { d, s, f: [fbo(d, s[0]), fbo(d, s[1])] }; });
    if (!good(this.maps[0].f[0])) return;
    for (const m of this.maps) for (const f of m.f){ gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
    if (this.aniso) for (const m of this.maps) for (const s of m.s){ gl.bindTexture(gl.TEXTURE_2D, s); gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(this.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT))); }
    const prog = fs => {
      const p = gl.createProgram(); for (const [ty, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]]){ const s = gl.createShader(ty); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('sea shader: ' + gl.getShaderInfoLog(s)); gl.attachShader(p, s); }
      gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('sea program: ' + gl.getProgramInfoLog(p));
      const u = {}; for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++){ const n = gl.getActiveUniform(p, i).name; u[n] = gl.getUniformLocation(p, n); } return { p, u };
    };
    this.pE = prog(EVOLVE); this.pF = prog(FFT); this.pR = prog(RESOLVE); this.vao = gl.createVertexArray();
    // wrappers through which three.js materials read the results
    const wrapTex = () => { const t = new THREE.Texture(); t.generateMipmaps = false; return t; };
    this.disp = [0, 1, 2].map(wrapTex); this.slope = [0, 1, 2].map(wrapTex);
    this.disp.forEach((t, i) => { const q = renderer.properties.get(t); q.__webglTexture = this.maps[i].d; q.__webglInit = true; });
    renderer.resetState(); this.ok = true;
  }
  step(t, dt){
    if (!this.ok) return; const { gl, N } = this; let src = this.ping, dst = this.pong;
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST); gl.disable(gl.STENCIL_TEST); gl.colorMask(true, true, true, true); gl.bindVertexArray(this.vao);
    const bind = (i, x) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, x); };
    let P = this.pE; gl.useProgram(P.p); gl.viewport(0, 0, N * 3, N); gl.bindFramebuffer(gl.FRAMEBUFFER, src.f); bind(0, this.h0); gl.uniform1i(P.u.h0, 0); gl.uniform1f(P.u.t, t % LOOP); gl.uniform1i(P.u.N, N); gl.uniform3f(P.u.L, ...PATCH); gl.drawArrays(gl.TRIANGLES, 0, 3);
    P = this.pF; gl.useProgram(P.p); gl.uniform1i(P.u.a, 0); gl.uniform1i(P.u.b, 1); gl.uniform1i(P.u.N, N);
    for (const h of [1, 0]){ gl.uniform1i(P.u.horiz, h); for (let Ns = 1; Ns < N;){ const R = N / Ns >= 4 ? 4 : 2; gl.bindFramebuffer(gl.FRAMEBUFFER, dst.f); bind(0, src.t[0]); bind(1, src.t[1]); gl.uniform1i(P.u.Ns, Ns); gl.uniform1i(P.u.R, R); gl.drawArrays(gl.TRIANGLES, 0, 3); [src, dst] = [dst, src]; Ns *= R; } }
    P = this.pR; gl.useProgram(P.p); gl.viewport(0, 0, N, N); bind(0, src.t[0]); bind(1, src.t[1]); gl.uniform1i(P.u.a, 0); gl.uniform1i(P.u.b, 1); gl.uniform1i(P.u.was, 2); gl.uniform1i(P.u.N, N); gl.uniform1f(P.u.dt, dt);
    const now = this.flip ^= 1;
    this.maps.forEach((m, c) => {
      bind(2, m.s[now ^ 1]); gl.bindFramebuffer(gl.FRAMEBUFFER, m.f[now]); gl.uniform1i(P.u.c, c); gl.uniform3f(P.u.brk, ...BREAK[c]); gl.drawArrays(gl.TRIANGLES, 0, 3);
      this.renderer.properties.get(this.slope[c]).__webglTexture = m.s[now]; this.renderer.properties.get(this.slope[c]).__webglInit = true;
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.activeTexture(gl.TEXTURE0); for (const m of this.maps) for (const x of [m.d, m.s[now]]){ gl.bindTexture(gl.TEXTURE_2D, x); gl.generateMipmap(gl.TEXTURE_2D); }
    gl.bindVertexArray(null); this.renderer.resetState();
  }
}
const BREAK = [[.775, 6.4, 7.5], [.715, 4.2, 2.4], [.62, 1.2, .8]]; // crest breaks when squeezed below x; how fast foam appears; how long it lasts (s)

/* ---------- shader text shared by everything that touches the surface ---------- */
export const seaUniforms = { disp0: { value: null }, disp1: { value: null }, disp2: { value: null }, wakeMap: { value: null }, wakeRect: { value: new THREE.Vector4(0, 0, 1, 0) }, seaRes: { value: 256 } };
const PU = PATCH.map(L => L / METRES);
export const SEA_GLSL = `
  uniform sampler2D disp0, disp1, disp2, wakeMap; uniform vec4 wakeRect; uniform float seaRes;
  float seaLod(float cell, float L){ return max(0.0, log2(cell * seaRes / L)); }
  // displacement of the surface point that rests at p; cell is the spacing of the mesh that will draw it
  vec3 seaMove(vec2 p, float cell){
    vec3 d = textureLod(disp0, p / ${PU[0].toFixed(4)}, seaLod(cell, ${PU[0].toFixed(4)})).xyz + textureLod(disp1, p / ${PU[1].toFixed(4)}, seaLod(cell, ${PU[1].toFixed(4)})).xyz;
    if (cell < 0.3) d += textureLod(disp2, p / ${PU[2].toFixed(4)}, seaLod(cell, ${PU[2].toFixed(4)})).xyz;
    vec2 w = (p - wakeRect.xy) * wakeRect.z + 0.5;
    if (w.x > 0.0 && w.x < 1.0 && w.y > 0.0 && w.y < 1.0) d.y += textureLod(wakeMap, w, 0.0).r;
    return d;
  }`;

/* ---------- geometry clipmap ---------- */
function clipmap(N, levels, base){
  const pos = [], cell = [], idx = [], half = N / 2;
  for (let l = 0; l < levels; l++){
    const cs = base * 2 ** l, start = pos.length / 3, hole = l ? N / 4 - 1 : 0; // the hole is one cell small, so neighbouring rings always overlap
    for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++){ pos.push(i - half, 0, j - half); cell.push(cs, l === levels - 1 ? 0 : 1); }
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++){
      if (Math.abs(i + .5 - half) < hole && Math.abs(j + .5 - half) < hole) continue;
      const a = start + j * (N + 1) + i, b = a + N + 1; (i + j) & 1 ? idx.push(a, b, a + 1, a + 1, b, b + 1) : idx.push(a, b, b + 1, a, b + 1, a + 1);
    }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('aCell', new THREE.Float32BufferAttribute(cell, 2));
  const n = new Float32Array(pos.length); for (let i = 1; i < n.length; i += 3) n[i] = 1; g.setAttribute('normal', new THREE.BufferAttribute(n, 3)); g.setIndex(idx); return g;
}

/* ---------- bow waves, wakes, rings from shells, torpedo tracks ---------- */
const KELVIN = `// Kelvin's ship-wave integral for a bow and a stern disturbance; lengths in ship lengths, x aft of the stem, z to the side
  varying vec2 vUv; void main(){
    float x = vUv.x * 3.6 - 0.2, z = vUv.y * 1.4, K = 13.2, h = 0.0;
    for (int i = 0; i < 360; i++){
      float t = (float(i) + 0.5) / 360.0 * 2.9 - 1.45, c = cos(t), s2 = 1.0 / (c * c), w = s2 / c * exp(-0.030 * K * s2);
      float b = x - 0.02, e = x - 0.93;
      h += w * (sin(K * s2 * (b * c + z * sin(t))) * smoothstep(-0.02, 0.10, b) - 0.55 * sin(K * s2 * (e * c + z * sin(t))) * smoothstep(-0.02, 0.10, e));
    }
    gl_FragColor = vec4(h / 360.0 * 2.9, 0.0, 0.0, 1.0);
  }`;
const PASS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
export class Wakes {
  constructor(renderer, size, foamTex, extent = 300){
    this.renderer = renderer; this.extent = extent; this.splats = []; this.tick = 0;
    const half = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    this.rt = new THREE.WebGLRenderTarget(size, size, half); this.kelvin = new THREE.WebGLRenderTarget(720, 280, half);
    this.cam = new THREE.OrthographicCamera(-extent / 2, extent / 2, extent / 2, -extent / 2, -10, 10); this.scene = new THREE.Scene();
    { const q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ vertexShader: PASS, fragmentShader: KELVIN, depthTest: false })), s = new THREE.Scene(); q.frustumCulled = false; s.add(q); renderer.setRenderTarget(this.kelvin); renderer.render(s, this.cam); renderer.setRenderTarget(null); q.geometry.dispose(); q.material.dispose(); }
    seaUniforms.wakeMap.value = this.rt.texture; seaUniforms.wakeRect.value.set(0, 0, 1 / extent, 1 / size); this.foamTex = foamTex;
    const add = { depthTest: false, depthWrite: false, transparent: true, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, side: THREE.DoubleSide };
    this.shipMat = () => new THREE.ShaderMaterial({ ...add,
      uniforms: { kelvin: { value: this.kelvin.texture }, foamTex: { value: foamTex }, ship: { value: new THREE.Vector4() }, pose: { value: new THREE.Vector4() }, flow: { value: 0 } },
      // the patch runs from just ahead of the stem to 3.3 lengths astern and widens like the wake itself
      vertexShader: `uniform vec4 ship, pose; varying vec2 vP; void main(){ vP = vec2(uv.x * 3.55 - 0.15, (uv.y * 2.0 - 1.0) * mix(0.34, 1.35, uv.x)); vec2 l = vec2((0.5 - vP.x) * ship.x, vP.y * ship.x);
        vec2 w = pose.xy + vec2(l.x * pose.z + l.y * pose.w, -l.x * pose.w + l.y * pose.z); gl_Position = projectionMatrix * viewMatrix * vec4(w.x, w.y, 0.0, 1.0); }`,
      fragmentShader: `uniform sampler2D kelvin, foamTex; uniform vec4 ship; uniform float flow; varying vec2 vP;
        float n(vec2 p){ return texture2D(foamTex, p).b; } float sq(float x){ return x * x; }
        void main(){
          float a = vP.x, b = abs(vP.y), sp = ship.z, bm = ship.y / ship.x * 0.5, side = vP.y > 0.0 ? 0.37 : 0.0;
          float hull = bm * (a < 0.0 ? 0.0 : a < 0.34 ? pow(max(sin(a / 0.34 * 1.5708), 0.0), 0.85) : a > 0.86 ? mix(1.0, 0.62, smoothstep(0.86, 1.0, a)) : 1.0), e = b - hull;
          float edge = smoothstep(3.35, 2.4, a) * smoothstep(1.33, 1.05, b) * smoothstep(-0.12, 0.0, a) * smoothstep(1.0, 0.84, b / mix(0.34, 1.35, (a + 0.15) / 3.55));
          float k = texture2D(kelvin, vec2((a + 0.2) / 3.6, b / 1.4)).r;
          vec2 q = vec2(a * 1.6 - flow * 1.6, b * 2.2 + side); float g1 = n(q), g2 = n(q * vec2(2.7, 3.1) + 0.31), g = g1 * 0.6 + g2 * 0.4;
          // the sheet thrown up at the stem, curling away from the bow
          float p = max(a, 0.0), line = 0.010 + 0.235 * p + 0.05 * sqrt(p), wd = 0.007 + 0.050 * p;
          float bow = exp(-sq((e - line * 0.55) / wd)) * exp(-p / 0.30) * smoothstep(-0.015, 0.02, a);
          float sheet = smoothstep(0.0, 0.012, e + 0.012) * exp(-max(e, 0.0) / (0.014 + 0.11 * p)) * exp(-p / 0.20) * smoothstep(-0.02, 0.015, a);
          // broken water along the side, the Kelvin crests nearest the ship, and the wash astern
          float band = exp(-max(e, 0.0) / (0.006 + 0.022 * p)) * smoothstep(0.02, 0.2, a) * smoothstep(1.04, 0.98, a) * smoothstep(-0.02, 0.0, e);
          float crest = smoothstep(0.35, 1.05, k) * exp(-p / 0.75) * smoothstep(0.0, 0.03, e);
          float s = max(a - 0.97, 0.0), sw = bm * (0.86 + 0.75 * sqrt(s)), wash = smoothstep(0.95, 1.0, a) * smoothstep(sw * 1.25, sw * 0.7, b) * (exp(-s / 0.55) + 0.36 * exp(-s / 1.7));
          wash *= 0.72 + 0.6 * smoothstep(0.45, 0.95, b / sw);
          float foam = bow * (0.42 + 1.15 * g) + sheet * (0.30 + 1.25 * g) + band * (0.30 + 0.95 * g) * 0.85 + crest * (0.25 + 1.2 * g) * 0.75 + wash * (0.28 + 1.05 * g);
          float up = 0.0088 * ship.x * (k * 0.80 + bow * 1.15 + sheet * 0.8) + wash * (g - 0.5) * 0.05 * ship.y * 0.4;
          gl_FragColor = vec4(up * edge * sp, foam * edge * sp, wash * edge * sp, 0.0);
        }` });
    this.ships = [];
    const geo = new THREE.InstancedBufferGeometry(); geo.setIndex([0, 1, 2, 2, 1, 3]); geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
    this.iA = new THREE.InstancedBufferAttribute(new Float32Array(96 * 4), 4); this.iB = new THREE.InstancedBufferAttribute(new Float32Array(96 * 4), 4); geo.setAttribute('iA', this.iA); geo.setAttribute('iB', this.iB); geo.instanceCount = 0; this.sg = geo;
    const sm = new THREE.Mesh(geo, new THREE.ShaderMaterial({ ...add, uniforms: { foamTex: { value: foamTex } },
      vertexShader: 'attribute vec4 iA, iB; varying vec2 vP; varying vec4 vB; varying vec2 vW; void main(){ vP = position.xy; vB = iB; vec2 w = iA.xy + position.xy * iA.z; vW = w; gl_Position = projectionMatrix * viewMatrix * vec4(w.x, w.y, 0.0, 1.0); }',
      // iB: age 0..1, foam strength, ring height, ring radius 0..1
      fragmentShader: `uniform sampler2D foamTex; varying vec2 vP; varying vec4 vB; varying vec2 vW; float sq(float x){ return x * x; } void main(){ float r = length(vP); if (r > 1.0) discard; float g = texture2D(foamTex, vW * 0.06).b * 0.6 + texture2D(foamTex, vW * 0.19 + 0.4).b * 0.4;
        float core = smoothstep(1.0, 0.25, r + (0.5 - g) * 0.7) * vB.y, ring = exp(-sq((r - vB.w) * 9.0)) * (1.0 - vB.x);
        gl_FragColor = vec4((ring - exp(-sq((r - vB.w + 0.16) * 9.0)) * (1.0 - vB.x) * 0.7) * vB.z, core * (0.45 + g) + ring * vB.y * 0.6, core, 0.0); }` }));
    sm.frustumCulled = false; this.scene.add(sm);
  }
  /* a patch of broken water: radius in world units, life in seconds, ring = height of the wave it sends out */
  splat(x, z, radius, life, foam = 1, ring = 0){ if (this.splats.length > 94) this.splats.shift(); this.splats.push({ x, z, radius, life, foam, ring, t: 0 }); }
  update(dt, time, ships, cx = 0, cz = 0){
    this.gap = (this.gap || 0) + dt; if (this.tick++ % 2 && cx === this.cam.position.x && cz === this.cam.position.y) return; dt = this.gap; this.gap = 0; // every second frame is often enough for foam
    this.cam.position.set(cx, cz, 0); seaUniforms.wakeRect.value.x = cx; seaUniforms.wakeRect.value.y = cz;
    ships.forEach((s, i) => {
      let o = this.ships[i]; if (!o){ const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 1, 1), this.shipMat()); mesh.frustumCulled = false; this.scene.add(mesh); o = this.ships[i] = mesh; }
      const u = o.material.uniforms; o.visible = s.speed > .01; u.ship.value.set(s.L, s.B, s.speed, 0); u.pose.value.set(s.x, s.z, Math.cos(s.ry), Math.sin(s.ry)); u.flow.value = (time * .28 * Math.sqrt(20 / s.L) * .55) % 64;
    });
    for (let i = ships.length; i < this.ships.length; i++) this.ships[i].visible = false;
    for (const s of this.splats) s.t += dt; this.splats = this.splats.filter(s => s.t < s.life);
    this.splats.forEach((s, i) => { const u = s.t / s.life, grow = 1 - Math.pow(1 - u, 3); this.iA.setXYZW(i, s.x, s.z, s.radius * (s.ring ? 1 : .55 + .45 * grow), 0); this.iB.setXYZW(i, u, s.foam * Math.min(1, s.t * 3) * Math.pow(1 - u, 1.4), s.ring, s.ring ? .08 + .85 * grow : 2); });
    this.sg.instanceCount = this.splats.length; this.iA.needsUpdate = this.iB.needsUpdate = true;
    const r = this.renderer, was = r.getRenderTarget(), c = r.getClearColor(new THREE.Color()), ca = r.getClearAlpha(), au = r.shadowMap.autoUpdate; r.shadowMap.autoUpdate = false;
    r.setRenderTarget(this.rt); r.setClearColor(0, 0); r.clear(); r.render(this.scene, this.cam); r.setRenderTarget(was); r.setClearColor(c, ca); r.shadowMap.autoUpdate = au;
  }
}

/* ---------- the water surface ---------- */
export class Sea extends THREE.Mesh {
  constructor(renderer, { quality = 2, foamTex, envMap, sunDir, sunColor, keyDir, keyColor, ambient }){
    super(clipmap([48, 64, 96][quality], [10, 10, 11][quality], [.25, .2, .125][quality]));
    this.renderer = renderer; this.quality = quality; this.frustumCulled = false; this.receiveShadow = true;
    try { this.sim = new Sim(renderer, quality > 1 ? 256 : 128); } catch (e) { console.warn(e); this.sim = { ok: false, step(){}, N: 64 }; }
    if (!this.sim.ok) this.still(); // no float targets on this device: one frozen frame of the same sea, drifting with the wind
    seaUniforms.seaRes.value = this.sim.N; seaUniforms.disp0.value = this.sim.disp[0]; seaUniforms.disp1.value = this.sim.disp[1]; seaUniforms.disp2.value = this.sim.disp[2];
    this.mirror = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, samples: 0 });
    this.mCam = new THREE.PerspectiveCamera(); this.mMat = new THREE.Matrix4(); this.tick = 0;
    const own = {
      ...THREE.UniformsUtils.merge([THREE.UniformsLib.lights]), ...seaUniforms,
      slope0: { value: this.sim.slope[0] }, slope1: { value: this.sim.slope[1] }, slope2: { value: this.sim.slope[2] }, foamTex: { value: foamTex }, envMap: { value: envMap }, mirrorTex: { value: this.mirror.texture }, mirrorMat: { value: this.mMat },
      waveFocus: { value: new THREE.Vector2() }, sunDir: { value: sunDir }, sunColor: { value: sunColor }, keyDir: { value: keyDir }, keyColor: { value: keyColor }, ambient: { value: ambient }, flash: { value: new THREE.Vector3() }, time: { value: 0 }, haze: { value: .00042 }, clear: { value: .34 }, flareP: { value: [new THREE.Vector3(), new THREE.Vector3()] }, flareC: { value: [new THREE.Vector3(), new THREE.Vector3()] },
    };
    this.material = new THREE.ShaderMaterial({ uniforms: own, lights: true, vertexShader: this.vs([48, 64, 96][quality]), fragmentShader: this.fs() });
  }
  vs(N){ return `
    ${SEA_GLSL}
    uniform vec2 waveFocus; uniform mat4 mirrorMat; attribute vec2 aCell; varying vec2 vGrid; varying vec4 worldPosition; varying vec4 vMirror; varying float vUp;
    #include <common>
    #include <shadowmap_pars_vertex>
    void main(){
      // each ring is snapped to its own grid; toward its rim every second vertex slides onto the coarser grid outside
      float c = aCell.x; vec2 at = floor(waveFocus / (2.0 * c) + 0.5) * 2.0 * c, i = position.xz;
      float m = smoothstep(0.62, 0.86, max(abs(i.x), abs(i.y)) / ${(N / 2).toFixed(1)}) * aCell.y;
      vec2 p = at + (i - sign(i) * mod(abs(i), 2.0) * m) * c; vGrid = p;
      vec3 d = seaMove(p, c * (1.0 + m)); vUp = d.y; vec4 w = vec4(p.x + d.x, d.y, p.y + d.z, 1.0);
      vec2 far = w.xz - cameraPosition.xz; w.y -= dot(far, far) / ${(2 * 6371000 / METRES).toFixed(1)};       // the Earth is round: that is what makes a horizon
      worldPosition = w; vMirror = mirrorMat * vec4(w.x, w.y * 0.25, w.z, 1.0); vec3 objectNormal = vec3(0.0, 1.0, 0.0), transformedNormal = normalize((viewMatrix * vec4(objectNormal, 0.0)).xyz);
      gl_Position = projectionMatrix * viewMatrix * w;
      #include <shadowmap_vertex>
    }`; }
  fs(){ return `
    uniform sampler2D slope0, slope1, slope2, foamTex, envMap, mirrorTex, wakeMap; uniform vec4 wakeRect;
    uniform vec3 sunDir, sunColor, keyDir, keyColor, ambient, flash, flareP[2], flareC[2]; uniform float time, haze, clear; varying vec2 vGrid; varying vec4 worldPosition; varying vec4 vMirror; varying float vUp;
    #include <common>
    #include <packing>
    #include <bsdfs>
    #include <lights_pars_begin>
    #include <shadowmap_pars_fragment>
    #include <shadowmask_pars_fragment>
    vec3 sky(vec3 d, float lod){ return textureLod(envMap, vec2(atan(d.x, d.z) * 0.15915494, asin(clamp(d.y, 0.0, 1.0)) * 0.63661977), lod).rgb; }
    void main(){
      vec3 toEye = cameraPosition - worldPosition.xyz; float dist = length(toEye); vec3 V = toEye / dist; vec2 Vh = normalize(V.xz + 1e-5);
      vec4 a = texture2D(slope0, vGrid / ${PU[0].toFixed(4)}), b = texture2D(slope1, vGrid / ${PU[1].toFixed(4)}), c = texture2D(slope2, vGrid / ${PU[2].toFixed(4)});
      vec2 s = a.xy + b.xy + c.xy;
      // whatever the filtering averaged away is still there as roughness
      float rough = max(a.z - dot(a.xy, a.xy), 0.0) + max(b.z - dot(b.xy, b.xy), 0.0) + max(c.z - dot(c.xy, c.xy), 0.0) + 0.006 + 0.010 * smoothstep(40.0, 900.0, dist);
      // bow waves, wakes and shell rings
      vec2 wuv = (vGrid - wakeRect.xy) * wakeRect.z + 0.5; vec4 wk = vec4(0.0);
      if (wuv.x > 0.004 && wuv.x < 0.996 && wuv.y > 0.004 && wuv.y < 0.996){
        float e = wakeRect.w; wk = texture2D(wakeMap, wuv); float ds = wakeRect.z / (2.0 * e);
        s += vec2(texture2D(wakeMap, wuv + vec2(e, 0.0)).r - texture2D(wakeMap, wuv - vec2(e, 0.0)).r, texture2D(wakeMap, wuv + vec2(0.0, e)).r - texture2D(wakeMap, wuv - vec2(0.0, e)).r) * ds;
      }
      // seen at a grazing angle, the facets that tilt toward you hide the ones that tilt away
      float sd = sqrt(rough * 0.5), mu = max(V.y, 0.001); vec2 sv = s - Vh * sd * 1.15 / (1.0 + 1.6 * mu / sd);
      vec3 N = normalize(vec3(-s.x, 1.0, -s.y)), Nv = normalize(vec3(-sv.x, 1.0, -sv.y)); float nv = clamp(dot(Nv, V), 0.02, 1.0);
      float F = 0.02 + 0.98 * pow(1.0 - nv, 5.0 * exp(-2.69 * sd)) / (1.0 + 22.7 * pow(sd, 1.5));

      // reflected sky, blurred by the roughness, with the ships over it
      vec3 R = reflect(-V, Nv); R.y = abs(R.y) + 0.02 * sd; R = normalize(R); vec3 refl = sky(R, clamp(2.2 + log2(sd * 11.0), 0.0, 5.5));
      vec2 muv = vMirror.xy / vMirror.w + (Nv.xz - vec2(0.0)) * vec2(0.10, 0.16) * clamp(26.0 / dist, 0.12, 1.0) + vec2(0.0, 0.0);
      vec4 ship = textureLod(mirrorTex, clamp(muv, 0.002, 0.998), clamp(sd * 16.0, 0.6, 4.0)); refl = refl * (1.0 - ship.a) + ship.rgb;

      float shade = getShadowMask();
      // light that enters the water and comes back out: near black looking along the surface, glowing green-blue where
      // a crest is thin and the sun is behind it, milky where a breaker has just passed
      vec2 sunH = normalize(sunDir.xz); float up = max(vUp + 0.12, 0.0), into = pow(max(dot(-Vh, sunH), 0.0), 3.0);
      float thin = up * (0.35 + 1.35 * into) * pow(clamp(0.5 - 0.5 * dot(N, normalize(vec3(sunDir.x, 0.25, sunDir.z))), 0.0, 1.0), 1.4) * 3.2, look = pow(max(dot(N, V), 0.0), 1.6);
      float froth = clamp(a.w * 0.8 + b.w * 0.35 + wk.g * 0.7, 0.0, 1.0);
      vec3 body = vec3(0.0050, 0.0225, 0.0400) * (0.55 + 1.0 * look) + vec3(0.006, 0.105, 0.105) * thin * (0.4 + 0.6 * shade) + vec3(0.012, 0.075, 0.082) * froth * froth * (0.35 + 0.65 * shade);
      body *= ambient * 3.1 + keyColor * (0.10 + 0.26 * max(dot(N, keyDir), 0.0)) * shade;

      // sun glitter
      vec3 H = normalize(sunDir + V); float nh = clamp(dot(N, H), 0.001, 1.0), al = 2.0 * (rough + 0.0016), t2 = (1.0 - nh * nh) / (nh * nh), D = exp(-t2 / al) / (3.14159 * al * nh * nh * nh * nh);
      vec3 glint = sunColor * min(D * (0.02 + 0.98 * pow(1.0 - clamp(dot(V, H), 0.0, 1.0), 5.0)) / (4.0 * max(nv, 0.10)), 60.0) * smoothstep(0.0, 0.04, sunDir.y);
      vec3 col = mix(body, refl, F) + glint * clear * (1.0 - 0.6 * froth) + flash * (0.02 + 0.30 * F);

      vec3 lit = vec3(0.0); for (int i = 0; i < 2; i++) if (flareC[i].x > 0.5){ vec3 L = flareP[i] - worldPosition.xyz; float d2 = dot(L, L) + 28.0; L = normalize(L); vec3 h2 = normalize(L + V); float q = max(dot(N, h2), 0.0); lit += flareC[i] / d2 * max(dot(N, L), 0.0); col += flareC[i] / d2 * (0.004 + 0.9 * pow(q, 90.0) * (0.03 + 0.5 * F)); }
      // foam: how much there is comes from the simulation, its lace and bubbles from the texture
      float gust = texture2D(foamTex, vGrid * 0.0031 + 0.2).b, cov = a.w * (0.42 + 0.90 * gust) * 1.12 + b.w * smoothstep(-0.05, 0.35, vUp + (gust - 0.5) * 0.4) * 0.70 + c.w * 0.10;
      cov = 1.0 - (1.0 - min(cov, 1.0)) * (1.0 - min(wk.g * 0.92, 0.95));
      vec2 wf = vec2(vGrid.x * 0.6 + vGrid.y * 0.8, vGrid.y * 0.6 - vGrid.x * 0.8); // along and across the wind, which draws foam out into streaks
      vec3 f1 = texture2D(foamTex, wf * vec2(0.078, 0.142) + a.xy * 0.03).rgb, f2 = texture2D(foamTex, wf * vec2(0.36, 0.46) + 0.37).rgb;
      float close = smoothstep(46.0, 9.0, dist); vec3 f3 = texture2D(foamTex, vec2(wf.y, wf.x) * vec2(1.24, 1.02) + 0.11).rgb;
      float lace = mix(f1.r * 0.60 + f2.r * 0.40, f1.r * 0.48 + f2.r * 0.32 + f3.r * 0.20, close), away = smoothstep(120.0, 700.0, dist), deep = lace - 1.0 + cov, near = smoothstep(0.02, 0.26, deep) * 0.94 + smoothstep(0.12, 1.0, cov) * 0.15, foam = mix(near, smoothstep(0.10, 0.95, cov) * 0.75, away);
      foam = clamp(foam * (0.72 + 0.5 * f2.g), 0.0, 1.0) * 0.96;
      vec3 white = vec3(0.70, 0.735, 0.75) * mix(0.62, 1.0, smoothstep(0.0, 0.55, deep)) * (ambient * 2.35 + keyColor * (0.13 + 0.34 * max(dot(N, keyDir) * 0.75 + 0.25, 0.0)) * (0.25 + 0.75 * shade) + sunColor * 0.030 * into) * (0.74 + 0.36 * mix(f2.g, f2.g * 0.45 + f3.g * 0.55, close)) + flash * 0.25 + lit * 0.16;
      col = mix(col, white, foam);

      // haze: far water takes the colour of the sky above it, in that direction
      float air = 1.0 - exp(-pow(dist * haze, 1.25)); vec3 hz = sky(normalize(vec3(-V.x, 0.035, -V.z)), 2.0); col = mix(col, hz, air * 0.94);
      if (!(dot(col, vec3(1.0)) < 9000.0)) col = vec3(0.02, 0.05, 0.07);
      gl_FragColor = vec4(col, 1.0);
    }`; }
  resize(w, h){ const k = [.35, .5, .6][this.quality]; this.mirror.setSize(Math.max(64, Math.round(w * k)), Math.max(64, Math.round(h * k))); }
  still(){
    // single frame made on the CPU, 64 x 64 per patch
    const n = 64, S = spectrum(128), N = 128, mk = d => { const t = new THREE.DataTexture(d, n, n, THREE.RGBAFormat, THREE.HalfFloatType); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.needsUpdate = true; return t; };
    this.sim.disp = []; this.sim.slope = []; this.sim.N = n; const hf = THREE.DataUtils.toHalfFloat, cl = v => Math.max(-9, Math.min(9, v));
    for (let c = 0; c < 3; c++){
      const F = Array.from({ length: 5 }, () => new Float32Array(n * n)), dk = TAU / PATCH[c], list = [];
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++){ const o = (y * N * 3 + c * N + x) * 4, a = S.data[o], b = S.data[o + 1]; if (a || b) list.push([(x < N / 2 ? x : x - N), (y < N / 2 ? y : y - N), a, b, a * a + b * b]); }
      list.sort((p, q) => q[4] - p[4]);
      for (const [i, j, a, b] of list.slice(0, 260)){ const kl = Math.hypot(i, j) * dk; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++){ const p = TAU * (i * x + j * y) / n, co = Math.cos(p), si = Math.sin(p), h = 2 * (a * co - b * si), q = -2 * (a * si + b * co), k = y * n + x; F[0][k] += h; F[1][k] += q * i * dk; F[2][k] += q * j * dk; F[3][k] += q * i * dk / kl; F[4][k] += q * j * dk / kl; } }
      const d = new Uint16Array(n * n * 4), s = new Uint16Array(n * n * 4);
      for (let k = 0; k < n * n; k++){ d[k * 4] = hf(cl(F[3][k] * CHOP / METRES)); d[k * 4 + 1] = hf(cl(F[0][k] / METRES)); d[k * 4 + 2] = hf(cl(F[4][k] * CHOP / METRES)); s[k * 4] = hf(cl(F[1][k])); s[k * 4 + 1] = hf(cl(F[2][k])); s[k * 4 + 2] = hf(cl(F[1][k] ** 2 + F[2][k] ** 2)); s[k * 4 + 3] = hf(Math.max(0, Math.min(1, (F[0][k] - 1.6) * .5)) * (c ? 0 : 1)); }
      this.sim.disp.push(mk(d)); this.sim.slope.push(mk(s));
    }
  }
  simulate(time, dt){ modesAt(time % LOOP); this.sim.step(time, Math.min(dt, .1)); this.material.uniforms.time.value = time; }
  /* mirrored view of the scene (ships, fire, smoke; not the sky) in the plane of the sea */
  reflect(scene, camera, now = false){
    const u = this.material.uniforms; u.waveFocus.value.set(camera.position.x, camera.position.z);
    if (!now && this.tick++ % (this.every || 2)) return; const m = this.mCam, r = this.renderer;
    camera.updateMatrixWorld(); m.position.set(camera.position.x, -camera.position.y, camera.position.z);
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion), up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion); m.up.set(up.x, -up.y, up.z);
    m.lookAt(m.position.x + f.x, m.position.y - f.y, m.position.z + f.z); m.far = camera.far; m.updateMatrixWorld(); m.projectionMatrix.copy(camera.projectionMatrix);
    this.mMat.set(.5, 0, 0, .5, 0, .5, 0, .5, 0, 0, .5, .5, 0, 0, 0, 1).multiply(m.projectionMatrix).multiply(m.matrixWorldInverse);
    // clip away everything below the waterline
    const pl = new THREE.Plane(new THREE.Vector3(0, 1, 0), .25).applyMatrix4(m.matrixWorldInverse), c = new THREE.Vector4(pl.normal.x, pl.normal.y, pl.normal.z, pl.constant), P = m.projectionMatrix.elements;
    const q = new THREE.Vector4((Math.sign(c.x) + P[8]) / P[0], (Math.sign(c.y) + P[9]) / P[5], -1, (1 + P[10]) / P[14]); c.multiplyScalar(2 / c.dot(q)); P[2] = c.x; P[6] = c.y; P[10] = c.z + 1; P[14] = c.w; m.projectionMatrixInverse.copy(m.projectionMatrix).invert();
    const was = r.getRenderTarget(), au = r.shadowMap.autoUpdate, cc = r.getClearColor(new THREE.Color()), ca = r.getClearAlpha(); this.visible = false; r.shadowMap.autoUpdate = false;
    r.setRenderTarget(this.mirror); r.setClearColor(0, 0); r.clear(); r.render(scene, m); r.setRenderTarget(was); r.setClearColor(cc, ca); r.shadowMap.autoUpdate = au; this.visible = true;
  }
}
