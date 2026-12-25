/* Broadside sky.
 *
 * Three layers, each lit by the same low sun:
 *   - the air: Rayleigh, Mie and ozone with multiple scattering, solved ahead of time into a small radiance table;
 *   - the weather: a ray-marched cloudscape (storm to port, broken cumulus toward the sunset), baked to a texture
 *     with its opacity and with two extra layers holding how the storm glows when lightning goes off inside it;
 *   - the far coast: eroded cliffs on their own cylinders, so they slide against the sky as the camera moves.
 * The same sky is resampled into a small panorama that the sea reflects and the ships are lit by.
 * The bakers are in tools/bake.                                                                                  */
import * as THREE from './vendor/three.module.min.js';

const RAD = Math.PI / 180;
export const HEADING = 189 * RAD;                    // the middle of the baked sky: where the battle camera looks
const SUN_AZ = 31 * RAD, SUN_EL = 4.4 * RAD, EXPOSURE = 8;
const TINT = [1.06, .90, .97];
export const bearing = (right, up = 0) => new THREE.Vector3(Math.sin(HEADING - right) * Math.cos(up), Math.sin(up), Math.cos(HEADING - right) * Math.cos(up));
export const sunDir = bearing(SUN_AZ, SUN_EL);
export const SUN_COLOR = new THREE.Vector3(.60 * TINT[0], .285 * TINT[1], .088 * TINT[2]).multiplyScalar(EXPOSURE); // direct sunlight after its long way through the air

const COASTS = [
  { file: 'coast-cliffs', az0: 24, az1: 100, el: 7.5, dist: 1600 },
  { file: 'coast-mountains', az0: -84, az1: -24, el: 5.0, dist: 2500 },
  { file: 'coast-islands', az0: 128, az1: 236, el: 3.4, dist: 2000 },
];
const DECODE = 'vec3 dec(vec3 c){ c = pow(c, vec3(2.2)); return c / (1.004 - c); }';
const SKY = `
  uniform sampler2D atmo, weather; uniform vec3 sunDir, sunColor, bolts; uniform float turn; varying vec3 vDir;
  ${DECODE}
  // inverse of the baked map's stretch, which keeps most pixels near the horizon and in front
  float cub(float q, float a){ float p = a / (1.0 - a), r = q / (1.0 - a); return 2.0 * sqrt(p / 3.0) * sinh(asinh(1.5 * r / p * sqrt(3.0 / p)) / 3.0); }
  float around(float a){ return mod(a + 3.14159265, 6.2831853) - 3.14159265; }
  vec3 skyAt(vec3 d, float disc){
    float az = around(${HEADING.toFixed(6)} - atan(d.x, d.z)), el = degrees(asin(clamp(d.y, -1.0, 1.0))), da = abs(around(az - ${SUN_AZ.toFixed(6)}));
    vec3 air = texture2D(atmo, vec2((sqrt(da / 3.14159265) * 127.0 + 0.5) / 128.0, (sqrt(max(el, 0.0) / 90.0) * 95.0 + 0.5) / 96.0)).rgb * vec3(${TINT.join(', ')});
    float cold = smoothstep(-0.10, -0.65, az) * (1.0 - smoothstep(-2.3, -2.9, az)); air *= mix(vec3(1.0), vec3(0.36, 0.50, 0.76), cold * (0.55 + 0.45 * exp(-max(el, 0.0) / 8.0)));
    vec2 uv = vec2(cub(around(az + turn) / 3.14159265, 0.5) * 0.5 + 0.5, clamp(cub(clamp((el + 0.6) / 90.6, 0.0, 1.0), 0.3), 0.001, 0.999) * 0.5);
    vec3 c = dec(texture2D(weather, uv + vec2(0.0, 0.5)).rgb), m = texture2D(weather, uv).rgb;
    float s = dot(d, sunDir), seen = 1.0 - m.r; air += (sunColor * smoothstep(0.999950, 0.999974, s) * 3.4 + sunColor * pow(max(s, 0.0), 2600.0) * 0.55) * disc;
    return (air * seen + c) * ${EXPOSURE.toFixed(1)} + (m.g * bolts.x + m.b * bolts.y) * vec3(0.62, 0.78, 1.15);
  }`;
const noise = 'float grain(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))) - 0.5; }';

export function createSky(renderer, { base = 'assets/', big = true, onProgress = () => {} } = {}){
  const U = {
    atmo: { value: new THREE.DataTexture(new Uint16Array(4), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType) }, weather: { value: null },
    sunDir: { value: sunDir }, sunColor: { value: SUN_COLOR.clone().divideScalar(EXPOSURE) }, bolts: { value: new THREE.Vector3() }, turn: { value: 0 },
  };
  const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1); blank.needsUpdate = true; U.weather.value = blank; U.atmo.value.needsUpdate = true;

  /* the dome: at the far end of the depth range and drawn after the sea and the ships, so only the sky that shows is worked out */
  const dome = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.ShaderMaterial({
    uniforms: U, side: THREE.BackSide, depthWrite: false,
    vertexShader: 'varying vec3 vDir; void main(){ vDir = position; mat4 v = viewMatrix; v[3] = vec4(0.0, 0.0, 0.0, 1.0); vec4 p = projectionMatrix * v * vec4(position * 500.0, 1.0); gl_Position = p.xyww; }',
    fragmentShader: `${SKY} ${noise} void main(){ vec3 c = skyAt(normalize(vDir), 1.0); gl_FragColor = vec4(c * (1.0 + grain(gl_FragCoord.xy) * 0.02), 1.0); }`,
  }));
  dome.frustumCulled = false; dome.renderOrder = 5; dome.layers.set(1);

  /* the far coast */
  const coast = new THREE.Group(), coastTex = COASTS.map(() => ({ value: blank }));
  COASTS.forEach((c, i) => {
    const n = 48, pos = [], uv = [], idx = [], h = Math.tan(c.el * RAD) * c.dist;
    for (let k = 0; k <= n; k++){ const d = bearing((c.az0 + (c.az1 - c.az0) * k / n) * RAD); pos.push(d.x * c.dist, 0, d.z * c.dist, d.x * c.dist, h, d.z * c.dist); uv.push(k / n, 0, k / n, 1); if (k < n){ const a = k * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: { map: coastTex[i], bolts: U.bolts }, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position, 1.0); vec2 f = w.xz - cameraPosition.xz; w.y -= dot(f, f) / 2219800.0; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: `uniform sampler2D map; uniform vec3 bolts; varying vec2 vUv; ${DECODE} void main(){ vec2 v = vec2(vUv.x, clamp(vUv.y, 0.004, 0.99) * 0.5); vec3 c = dec(texture2D(map, v + vec2(0.0, 0.5)).rgb); float a = texture2D(map, v).r; gl_FragColor = vec4(c * ${EXPOSURE.toFixed(1)}, a); }`,
    }));
    m.renderOrder = -8; m.layers.set(1); m.frustumCulled = false; coast.add(m);
  });

  /* the panorama reflected by the sea: azimuth across, elevation up */
  const env = new THREE.WebGLRenderTarget(1024, 256, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, depthBuffer: false });
  const flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), eq = new THREE.Scene();
  {
    const q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: { ...U, k0: coastTex[0], k1: coastTex[1], k2: coastTex[2] }, depthTest: false, depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `varying vec2 vUv; uniform sampler2D k0, k1, k2; ${SKY}
        vec3 land(vec3 c, sampler2D t, float az, float el, vec3 r){ if (az < 0.0 && r.x > 100.0) az += 360.0; vec2 q = vec2((az - r.x) / (r.y - r.x), el / r.z); if (q.x <= 0.0 || q.x >= 1.0 || q.y >= 1.0) return c; q.y = clamp(q.y, 0.004, 0.99) * 0.5; return c * (1.0 - texture2D(t, q).r) + dec(texture2D(t, q + vec2(0.0, 0.5)).rgb) * ${EXPOSURE.toFixed(1)}; }
        void main(){ float a = vUv.x * 6.2831853, e = vUv.y * 1.5707963; vec3 d = vec3(sin(a) * cos(e), sin(e), cos(a) * cos(e)), c = min(skyAt(d, 0.0), vec3(24.0));
          float az = degrees(around(${HEADING.toFixed(6)} - a)), el = degrees(e); ${COASTS.map((k, i) => `c = land(c, k${i}, az, el, vec3(${k.az0.toFixed(1)}, ${k.az1.toFixed(1)}, ${k.el.toFixed(1)}));`).join(' ')}
          gl_FragColor = vec4(c, 1.0); }` })); q.frustumCulled = false; eq.add(q);
  }
  /* light for the ships: the same panorama above, dark sea below */
  const lit = new THREE.Scene(); { const s = new THREE.Mesh(new THREE.SphereGeometry(50, 64, 32), new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, uniforms: { env: { value: env.texture } }, vertexShader: 'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform sampler2D env; varying vec3 vDir; void main(){ vec3 d = normalize(vDir); float a = atan(d.x, d.z) * 0.15915494, e = asin(clamp(abs(d.y), 0.0, 1.0)) * 0.63661977; vec3 c = textureLod(env, vec2(a, e), 1.0).rgb; if (d.y < 0.0){ float f = pow(1.0 - abs(d.y), 5.0) * 0.55 + 0.03; c = c * f + vec3(0.010, 0.030, 0.044); } gl_FragColor = vec4(min(c, vec3(14.0)), 1.0); }` })); lit.add(s); }
  let pmrem = null, ring = null; const out = { dome, coast, env: env.texture, sunDir, ambient: new THREE.Vector3(.35, .42, .6), fog: new THREE.Color(.5, .5, .55), environment: null };
  function bake(full){
    const was = renderer.getRenderTarget(); renderer.setRenderTarget(env); renderer.render(eq, flat); renderer.setRenderTarget(was);
    if (!full) return;
    if (!pmrem) pmrem = new THREE.PMREMGenerator(renderer); const old = out.environment; out.environment = pmrem.fromScene(lit, 0, .1, 100).texture; if (old) old.dispose();
    try { // average light from above, and the colour of the haze around the horizon
      const buf = new Float32Array(1024 * 256 * 4); const gl = renderer.getContext(); renderer.setRenderTarget(env); gl.readPixels(0, 0, 1024, 256, gl.RGBA, gl.FLOAT, buf); renderer.setRenderTarget(was);
      if (gl.getError()) throw 0; const sum = [0, 0, 0]; let w = 0; ring = [];
      for (let y = 0; y < 256; y += 3){ const e = (y + .5) / 256 * Math.PI / 2, k = Math.cos(e) * (.25 + Math.sin(e)); for (let x = 0; x < 1024; x += 5){ const o = (y * 1024 + x) * 4; for (let c = 0; c < 3; c++) sum[c] += Math.min(buf[o + c], 6) * k; w += k; } }
      out.ambient.set(...sum.map(v => v / w));
      for (let i = 0; i < 64; i++){ const s = [0, 0, 0]; for (let y = 2; y < 12; y++) for (let x = -12; x <= 12; x++){ const o = (y * 1024 + ((i * 16 + x + 1024) % 1024)) * 4; for (let c = 0; c < 3; c++) s[c] += Math.min(buf[o + c], 5) / 250; } ring.push(s); }
    } catch { ring = null; }
  }
  out.fogToward = dir => { if (!ring) return out.fog; const a = ((Math.atan2(dir.x, dir.z) / (2 * Math.PI) + 1) % 1) * 64, i = Math.floor(a) % 64, f = a - Math.floor(a), p = ring[i], q = ring[(i + 1) % 64]; return out.fog.setRGB(p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f, p[2] + (q[2] - p[2]) * f); };

  /* lightning: the storm lights up from inside, now and then with a bolt under it */
  const boltMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide });
  const bolt = new THREE.Mesh(new THREE.BufferGeometry(), boltMat); bolt.visible = false; bolt.frustumCulled = false; bolt.renderOrder = -7; bolt.layers.set(1); let flash = 0, cell = 0, next = 5; out.bolt = bolt; out.flash = new THREE.Vector3();
  const rnd = (a, b) => a + Math.random() * (b - a);
  function strike(){
    cell = Math.random() < .55 ? 0 : 1; flash = 1; const pos = [], R = 2350, az = (cell ? rnd(-33, -25) : rnd(-58, -43)) * RAD, top = (cell ? rnd(3.6, 5) : rnd(5.5, 8)) * RAD;
    const at = (a, e) => { const d = bearing(a); return [d.x * R, Math.tan(e) * R - 2, d.z * R]; };
    const seg = (a0, e0, a1, e1, w) => { const p = at(a0 - w, e0), q = at(a0 + w, e0), r = at(a1 - w, e1), s = at(a1 + w, e1); pos.push(...p, ...q, ...r, ...q, ...s, ...r); };
    const walk = (a, e, drift, w, end, depth) => { while (e > end){ const de = rnd(.10, .34) * RAD, na = a + (drift + rnd(-1, 1) * 1.15) * de, ne = Math.max(end, e - de); seg(a, e, na, ne, w); a = na; e = ne; if (depth < 3 && Math.random() < .13) walk(a, e, drift + rnd(-1.6, 1.6), w * .45, Math.max(0, e - rnd(.6, 2.4) * RAD), depth + 1); } };
    walk(az, top, rnd(-.25, .25), .00042, 0, 0); if (Math.random() < .3) pos.length = 0; // sometimes only the cloud lights up
    bolt.geometry.dispose(); bolt.geometry = new THREE.BufferGeometry(); bolt.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); return cell;
  }
  let tick = 0;
  out.update = (dt, time, onStrike) => {
    U.turn.value = Math.sin(time / 600) * .045;
    next -= dt; if (next <= 0){ next = rnd(8, 21); onStrike && onStrike(strike()); if (!onStrike) strike(); }
    if (flash > 0){ flash = Math.max(0, flash - dt * 1.9); const f = flash * flash * (.62 + .38 * Math.sin(flash * 34)); U.bolts.value.set(cell ? 0 : f * 5.5, cell ? f * 5.5 : 0, 0); boltMat.color.setRGB(9 * f, 11 * f, 17 * f); bolt.visible = flash > .22; out.flash.set(.20, .26, .40).multiplyScalar(f * (cell ? .5 : 1)); }
    else if (bolt.visible || out.flash.x){ bolt.visible = false; out.flash.set(0, 0, 0); U.bolts.value.set(0, 0, 0); }
    if ((tick += dt) > 20){ tick = 0; bake(false); }
  };

  const tex = (file, set) => new Promise(ok => new THREE.TextureLoader().load(base + file, t => { t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = false; t.minFilter = t.magFilter = THREE.LinearFilter; t.wrapS = set === U.weather ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping; set.value = t; renderer.initTexture(t); onProgress(); ok(); }, undefined, () => ok()));
  const table = fetch(base + 'atmosphere.bin').then(r => r.arrayBuffer()).then(b => { const t = new THREE.DataTexture(new Uint16Array(b), 128, 96, THREE.RGBAFormat, THREE.HalfFloatType); t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; U.atmo.value = t; onProgress(); }).catch(() => {});
  out.ready = Promise.all([table, tex(big ? 'sky-6k.webp' : 'sky-4k.webp', U.weather), ...COASTS.map((c, i) => tex(c.file + '.webp', coastTex[i]))]).then(() => bake(true));
  out.rebake = () => bake(true); return out;
}
