/* =====================================================================
   The finishing chain: from light to picture.

   The scene is drawn once, antialiased, into a buffer that holds the full
   range of light. Glow and light shafts are worked out on copies a quarter
   its size, and one last pass puts everything on the screen. The big buffer
   is written once and read once, which is what keeps this affordable on
   laptops and phones, where memory traffic is the bottleneck.
   ===================================================================== */
import * as THREE from './vendor/three.module.min.js';

const tri = new THREE.BufferGeometry(), eye = new THREE.Camera(); // one triangle that covers the whole picture
tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)); tri.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
const pass = (fragmentShader, uniforms, defines = {}) => { const m = new THREE.Mesh(tri, new THREE.ShaderMaterial({ vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}', fragmentShader, uniforms, defines, depthTest: false, depthWrite: false })); m.frustumCulled = false; return m; };
const small = () => new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false });

// a Gaussian of the given reach in one direction; neighbouring samples are fetched in pairs, halfway between texels
function blur(reach){
  const g = Array.from({ length: reach }, (_, i) => Math.exp(-.5 * i * i / (reach * reach))), sum = 2 * g.reduce((a, b) => a + b) - 1; let code = `vec3 s=texture2D(tex,vUv).rgb*${(g[0] / sum).toFixed(6)};`;
  for (let i = 1; i < reach; i += 2){ const a = g[i], b = g[i + 1] || 0, at = ((i * a + (i + 1) * b) / (a + b)).toFixed(4); code += `s+=(texture2D(tex,vUv+dir*${at}).rgb+texture2D(tex,vUv-dir*${at}).rgb)*${((a + b) / sum).toFixed(6)};`; }
  return pass(`uniform sampler2D tex;uniform vec2 dir;varying vec2 vUv;void main(){${code}gl_FragColor=vec4(s,1.);}`, { tex: { value: null }, dir: { value: new THREE.Vector2() } });
}

export class Finish {
  constructor(renderer, scene, camera, { samples, steps, crisp }){
    Object.assign(this, { renderer, scene, camera, glow: true, shafts: true });
    this.main = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples });
    this.bright = small(); this.source = small(); this.rays = small(); this.sum = small(); this.levels = [5, 7, 9, 11].map(reach => ({ a: small(), b: small(), blur: blur(reach) }));
    const tex = t => ({ value: t.texture }), vec = () => ({ value: new THREE.Vector2(.5, .5) });
    // what glows and what throws shafts: only the brightest light, averaged over 4 x 4 pixels
    const bright = f => pass(`uniform sampler2D tex;uniform vec2 px;varying vec2 vUv;vec3 f(vec2 o){vec3 c=texture2D(tex,vUv+o*px).rgb;return ${f};}
      void main(){gl_FragColor=vec4((f(vec2(-1.,-1.))+f(vec2(1.,-1.))+f(vec2(-1.,1.))+f(vec2(1.,1.)))*.25,1.);}`, { tex: tex(this.main), px: vec() });
    this.pick = bright('c*smoothstep(1.4,1.41,dot(c,vec3(.299,.587,.114)))'); this.pickRays = bright('min(c,vec3(6.))*smoothstep(1.2,2.8,max(c.r,max(c.g,c.b)))');
    // Crepuscular rays: light from the sun's part of the sky is smeared outward from the sun's place on screen. Wherever a
    // cloud or a mast is in the way the smear is dark, which leaves shafts between them.
    this.ray = pass(`uniform sampler2D tex;uniform vec2 sun;varying vec2 vUv;
      void main(){
        vec2 stp=(vUv-sun)*(.92/float(STEPS));vec2 uv=vUv-stp*fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));vec3 acc=vec3(0.);float w=1.;
        for(int i=0;i<STEPS;i++){uv-=stp;acc+=texture2D(tex,clamp(uv,0.,1.)).rgb*(smoothstep(.5,.05,distance(uv,sun))*w);w*=.97;}
        gl_FragColor=vec4(acc/float(STEPS),1.);
      }`, { tex: tex(this.source), sun: vec() }, { STEPS: steps });
    this.add = pass(`uniform sampler2D b,l0,l1,l2,l3,r;uniform vec2 px;uniform float glow,rays;varying vec2 vUv;
      void main(){
        vec3 c=vec3(0.);if(glow>0.)c=(texture2D(b,vUv).rgb*.52+texture2D(l0,vUv).rgb*.56+texture2D(l1,vUv).rgb*.60+texture2D(l2,vUv).rgb*.64+texture2D(l3,vUv).rgb*.68)*glow;
        if(rays>.001){vec2 o=px*.75;c+=(texture2D(r,vUv+o).rgb+texture2D(r,vUv-o).rgb+texture2D(r,vUv+vec2(o.x,-o.y)).rgb+texture2D(r,vUv+vec2(-o.x,o.y)).rgb)*.25*rays;}
        gl_FragColor=vec4(c,1.);
      }`, { b: tex(this.bright), l0: tex(this.levels[0].b), l1: tex(this.levels[1].b), l2: tex(this.levels[2].b), l3: tex(this.levels[3].b), r: tex(this.rays), px: vec(), glow: { value: .0675 }, rays: { value: 0 } });
    this.last = pass(`uniform sampler2D tex,sum;uniform vec2 px;uniform float seed,gain;varying vec2 vUv;
      vec3 film(vec3 c){ // ACES response (Hill's fit)
        const mat3 A=mat3(.59719,.07600,.02840,.35458,.90834,.13383,.04823,.01566,.83777),B=mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602);
        c=A*(c*gain/.6);c=(c*(c+.0245786)-.000090537)/(c*(.983729*c+.4329510)+.238081);return clamp(B*c,0.,1.);
      }
      float h(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
      void main(){
        vec3 c=texture2D(tex,vUv).rgb;
        #ifdef CRISP
          vec3 n=texture2D(tex,vUv+vec2(px.x,0.)).rgb+texture2D(tex,vUv-vec2(px.x,0.)).rgb+texture2D(tex,vUv+vec2(0.,px.y)).rgb+texture2D(tex,vUv-vec2(0.,px.y)).rgb;
          vec3 a=c/(1.+c),b=n*.25;b=b/(1.+b);a=clamp(a+clamp((a-b)*.40,-.04,.04),0.,.995);c=a/(1.-a);
        #endif
        vec2 o=px*1.5;c+=(texture2D(sum,vUv+o).rgb+texture2D(sum,vUv-o).rgb+texture2D(sum,vUv+vec2(o.x,-o.y)).rgb+texture2D(sum,vUv+vec2(-o.x,o.y)).rgb)*.25;
        c=film(max(c,0.));float l=dot(c,vec3(.2126,.7152,.0722));
        c=mix(vec3(l),c,1.10);                                             // a little richer
        c+=mix(vec3(-.010,.002,.020),vec3(.014,.004,-.014),smoothstep(.05,.75,l))*(1.-l);   // cool shadows, warm lights
        c=mix(c,c*c*(3.-2.*c),.16);vec2 q=vUv-.5;c*=1.-dot(q,q)*.42;
        c=mix(c*12.92,1.055*pow(max(c,vec3(.0031308)),vec3(1./2.4))-.055,step(.0031308,c));   // display gamma
        c+=(h(vUv*911.+seed)-.5)*(.018+.010*(1.-l));gl_FragColor=vec4(c,1.);
      }`, { tex: tex(this.main), sum: tex(this.sum), px: vec(), seed: { value: 0 }, gain: { value: 1 } }, crisp ? { CRISP: 1 } : {});
    this.sun = this.ray.material.uniforms.sun.value; this.gain = this.last.material.uniforms.gain; this.seed = this.last.material.uniforms.seed; this.strength = 0; // of the shafts
  }
  setSize(w, h){ // in real pixels
    const W = Math.max(2, w >> 2), H = Math.max(2, h >> 2), of = (m, k) => m.material.uniforms[k].value; this.main.setSize(w, h); for (const t of [this.bright, this.source, this.rays, this.sum]) t.setSize(W, H);
    this.levels.forEach((l, i) => { const a = Math.max(2, Math.round(W / 2 ** i)), b = Math.max(2, Math.round(H / 2 ** i)); l.a.setSize(a, b); l.b.setSize(a, b); }); for (const m of [this.pick, this.pickRays]) of(m, 'px').set(1 / w, 1 / h); of(this.last, 'px').set(1 / w, 1 / h); of(this.add, 'px').set(1 / W, 1 / H);
  }
  render(){
    const r = this.renderer, go = (m, to) => { r.setRenderTarget(to); r.render(m, eye); }, u = this.add.material.uniforms, rays = this.shafts ? this.strength : 0;
    r.setRenderTarget(this.main); r.render(this.scene, this.camera);
    u.glow.value = this.glow ? .0675 : 0; u.rays.value = rays;
    if (rays > .001){ go(this.pickRays, this.source); go(this.ray, this.rays); }
    if (this.glow){ go(this.pick, this.bright); let from = this.bright; for (const l of this.levels){ const v = l.blur.material.uniforms; v.tex.value = from.texture; v.dir.value.set(1 / l.a.width, 0); go(l.blur, l.a); v.tex.value = l.a.texture; v.dir.value.set(0, 1 / l.a.height); go(l.blur, l.b); from = l.b; } }
    go(this.add, this.sum); go(this.last, null);
  }
}
