/* Broadside fire, smoke and water thrown up by shells.
 *
 * Every effect is a flipbook of a real 3D simulation (gas solver or a million droplets, see tools/bake/fluid.c), stored
 * unlit: how much sunlight, how much skylight and how much fire each pixel holds. The colours are put together here from
 * the scene's own light, so the same smoke is orange on its sunset side and blue in its shade.                        */
import * as THREE from './vendor/three.module.min.js';

const VS = `
  attribute vec4 iPos, iLook, iTint; uniform vec3 keyDir; uniform float foot, aspect; varying vec2 vUv; varying vec4 vLook, vTint; varying float vKey, vRim, vY;
  void main(){
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]), back = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
    if (foot > 0.5){ float s = up.y < 0.0 ? -1.0 : 1.0; right = normalize(vec3(right.x, 0.0, right.z)); up = normalize(mix(vec3(0.0, s, 0.0), up, 0.12)); if (s < 0.0) up = vec3(0.0, 1.0, 0.0); }
    vec2 q = position.xy; float c = cos(iLook.w), n = sin(iLook.w); vec2 r = foot > 0.5 ? q : vec2(q.x * c - q.y * n, q.x * n + q.y * c);
    vec3 w = iPos.xyz + (right * r.x + up * r.y * aspect) * iPos.w; float k = dot(right, keyDir); vUv = uv; if (k < 0.0 != iTint.w < 0.0) vUv.x = 1.0 - vUv.x;
    float front = dot(back, keyDir); vKey = 0.62 + 0.42 * front + 0.25 * abs(k); vRim = max(-front, 0.0); vLook = iLook; vTint = iTint; vY = w.y; gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
  }`;
const FS = `
  uniform sampler2D map; uniform vec3 keyCol, ambient, fogCol, flash; uniform vec2 grid, hem; uniform float frames, loops, soft; varying vec2 vUv; varying vec4 vLook, vTint; varying float vKey, vRim, vY;
  vec4 cell(float f){ f = loops > 0.5 ? mod(f, frames) : min(f, frames - 1.0); vec2 g = vec2(mod(f, grid.x), floor(f / grid.x)), p = (g + clamp(vec2(vUv.x, 1.0 - vUv.y), 0.006, 0.994)) / grid; vec2 v = vec2(p.x, (1.0 - p.y) * 0.5); vec3 c = texture2D(map, v + vec2(0.0, 0.5)).rgb; float a = texture2D(map, v).r; return vec4(c * c, a * a); }
  void main(){
    float f = vLook.x, i = floor(f); vec4 s = mix(cell(i), cell(i + 1.0), f - i); if (s.a + s.b < 0.004) discard;
    float b = s.b * vLook.z; vec3 fire = vec3(1.0, 0.21, 0.035) * pow(b, 0.85) * 3.2 + vec3(1.0, 0.56, 0.17) * pow(b, 1.5) * 9.0 + vec3(1.0, 0.86, 0.62) * pow(b, 2.8) * 12.0;
    vec3 c = vTint.rgb * (keyCol * s.r * vKey * 0.62 + ambient * s.g * 2.2 + flash * s.g) + vTint.rgb * keyCol * vRim * (s.a - s.a * s.a) * 0.9 + fire;
    float o = vLook.y * smoothstep(-0.25, soft, vY), e = vUv.x * 2.0 - 1.0; if (hem.x > 0.0) o *= smoothstep(0.0, hem.x, vUv.y - hem.y * e * e); gl_FragColor = vec4(mix(c, fogCol * s.a, 0.06) * o, s.a * o);
  }`;

class Book {
  constructor(o){
    this.o = o; this.max = o.max; this.list = []; const g = this.geo = new THREE.InstancedBufferGeometry(), y0 = o.foot ? 0 : -.5; g.setIndex([0, 1, 2, 2, 1, 3]);
    g.setAttribute('position', new THREE.Float32BufferAttribute([-.5, y0, 0, .5, y0, 0, -.5, y0 + 1, 0, .5, y0 + 1, 0], 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
    for (const k of ['iPos', 'iLook', 'iTint']){ const a = this[k] = new THREE.InstancedBufferAttribute(new Float32Array(this.max * 4), 4); a.setUsage(THREE.DynamicDrawUsage); g.setAttribute(k, a); } g.instanceCount = 0;
    this.mat = new THREE.ShaderMaterial({ uniforms: { ...o.light, map: { value: null }, grid: { value: new THREE.Vector2(o.cols, o.frames / o.cols) }, frames: { value: o.frames }, loops: { value: o.loop ? 1 : 0 }, foot: { value: o.foot ? 1 : 0 }, aspect: { value: o.h / o.w }, soft: { value: o.soft || .5 }, hem: { value: new THREE.Vector2(...(o.hem || [0, 0])) } }, vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor });
    this.mesh = new THREE.Mesh(g, this.mat); this.mesh.frustumCulled = false; this.mesh.renderOrder = o.order; o.scene.add(this.mesh);
    this.ready = new Promise(ok => new THREE.TextureLoader().load(o.base + 'fx-' + o.name + (o.small ? '-s' : '') + '.webp', t => { t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = false; t.minFilter = t.magFilter = THREE.LinearFilter; this.mat.uniforms.map.value = t; o.renderer.initTexture(t); ok(); }, undefined, () => ok()));
  }
  /* p: x y z vx vy vz | size size1 | life | rot | tint | alpha | fire | drag grav | from to (frames) | hold(p, dt) called every frame */
  add(p){ p = { vx: 0, vy: 0, vz: 0, size1: p.size, life: 2, rot: 0, spin: 0, tint: [.5, .5, .5], alpha: 1, fire: 1, drag: 0, grav: 0, from: 0, to: this.o.frames - 1, fade: .3, rise: .06, t: 0, flip: Math.random() < .5 ? -1 : 1, ...p }; if (this.list.length >= this.max) this.list.shift(); this.list.push(p); return p; }
  update(dt, eye, fwd){
    const L = this.list; for (const p of L){ p.t += dt; const k = Math.max(0, 1 - p.drag * dt); p.vx *= k; p.vy = p.vy * k + p.grav * dt; p.vz *= k; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.rot += p.spin * dt; if (p.hold) p.hold(p, dt); p.d = (p.x - eye.x) * fwd.x + (p.y - eye.y) * fwd.y + (p.z - eye.z) * fwd.z; }
    this.list = L.filter(p => p.t < p.life).sort((a, b) => b.d - a.d);
    this.list.forEach((p, i) => { const u = p.t / p.life, e = 1 - Math.pow(1 - u, p.ease || 1.7), s = p.size + (p.size1 - p.size) * e, f = this.o.loop ? (p.from + p.t * (p.rate || 24)) : p.from + (p.to - p.from) * (p.warp ? Math.pow(u, p.warp) : u), a = p.alpha * Math.min(1, u / p.rise) * Math.min(1, (1 - u) / p.fade);
      this.iPos.setXYZW(i, p.x, p.y, p.z, s); this.iLook.setXYZW(i, f, a, p.fire, p.rot); this.iTint.setXYZW(i, p.tint[0], p.tint[1], p.tint[2], p.flip); });
    this.geo.instanceCount = this.list.length; this.iPos.needsUpdate = this.iLook.needsUpdate = this.iTint.needsUpdate = true; this.mesh.visible = this.list.length > 0;
  }
  clear(){ this.list = []; }
}

export function createFX(renderer, scene, { base = 'assets/', small = false, keyDir, keyCol, ambient }){
  const light = { keyDir: { value: keyDir }, keyCol: { value: keyCol }, ambient: { value: ambient }, fogCol: { value: new THREE.Color(.5, .5, .5) }, flash: { value: new THREE.Vector3() } }, mk = o => new Book({ renderer, scene, base, small, light, ...o });
  const books = {
    plume: mk({ name: 'plume', w: 128, h: 256, frames: 64, cols: 8, max: 24, foot: true, order: 5, soft: .35 }),
    puff: mk({ name: 'puff', w: 192, h: 192, frames: 64, cols: 8, max: small ? 170 : 340, order: 6, soft: .9 }),
    boom: mk({ name: 'boom', w: 192, h: 240, frames: 64, cols: 8, max: 26, foot: true, order: 7, soft: .2, hem: [.15, .32] }),
    fire: mk({ name: 'fire', w: 128, h: 256, frames: 64, cols: 8, max: 40, foot: true, loop: true, order: 8, soft: .1, hem: [.09, .12] }),
    gun: mk({ name: 'gun', w: 192, h: 144, frames: 32, cols: 8, max: 24, order: 9, soft: .3 }),
  };
  const all = Object.values(books); return { ...books, light, ready: Promise.all(all.map(b => b.ready)), update(dt, camera, fwd){ for (const b of all) b.update(dt, camera.position, fwd); }, clear(){ for (const b of all) b.clear(); } };
}
