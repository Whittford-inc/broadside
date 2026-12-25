/* Broadside sky: single-scattering atmosphere (Rayleigh + Mie).
 * Rayleigh scattering by air molecules gives the blue overhead and, through the long
 * low-sun path, the red and orange at dusk; Mie scattering by haze gives the glow round the sun.
 * The model follows the analytic daylight formulation used by three.js's Sky example
 * (Preetham et al.), rewritten here with a matching JavaScript version so the fog and
 * the far sea can take the sky's own horizon colour. */
import * as THREE from 'three';

const P = { turbidity: 2.6, rayleigh: 3.1, mie: .0045, g: .82, exposure: .36 };
const RAY = [5.804542996261093e-6, 1.3562911419845635e-5, 3.0265902468824876e-5];
const MIEK = [1.8399918514433978e14, 2.7798023919660528e14, 4.0790479543861094e14];
const sunIntensity = y => 1000 * Math.max(0, 1 - Math.exp(-((1.6110731556870734 - Math.acos(Math.max(-1, Math.min(1, y)))) / 1.5)));

// the same colour the shader produces for a view direction (without the sun's disc), linear RGB
export function skyColor(dir, sun){
  const sunE = sunIntensity(sun.y), fade = 1 - Math.min(1, Math.max(0, 1 - Math.exp(sun.y)));
  const rc = P.rayleigh - (1 - fade), c = 0.434 * (0.2 * P.turbidity) * 10e-18;
  const zen = Math.acos(Math.max(0, dir.y)), inv = 1 / (Math.cos(zen) + 0.15 * Math.pow(93.885 - zen * 180 / Math.PI, -1.253));
  const cosT = dir.x * sun.x + dir.y * sun.y + dir.z * sun.z;
  const rPh = 0.0596831 * (1 + Math.pow(cosT * .5 + .5, 2)), mPh = 0.0795775 * (1 - P.g * P.g) / Math.pow(1 - 2 * P.g * cosT + P.g * P.g, 1.5);
  const out = [], low = Math.min(1, Math.max(0, Math.pow(1 - sun.y, 5)));
  for (let k = 0; k < 3; k++){
    const bR = RAY[k] * rc, bM = c * MIEK[k] * P.mie, fex = Math.exp(-(bR * 8400 * inv + bM * 1250 * inv));
    const s = (bR * rPh + bM * mPh) / (bR + bM);
    let lin = Math.pow(sunE * s * (1 - fex), 1.5);
    lin *= 1 + (Math.pow(sunE * s * fex, .5) - 1) * low;
    const col = (lin + 0.1 * fex) * 0.04 + [0, .0003, .00075][k];
    out.push(Math.pow(col, 1 / (1.2 + 1.2 * fade)) * P.exposure);
  }
  return new THREE.Color().setRGB(out[0], out[1], out[2]);
}

export function makeSky(sunDir, hazeColor){
  return new THREE.Mesh(new THREE.SphereGeometry(15000, 48, 24), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { sun: { value: sunDir }, haze: { value: hazeColor }, turbidity: { value: P.turbidity }, rayleigh: { value: P.rayleigh }, mieC: { value: P.mie }, g: { value: P.g }, exposure: { value: P.exposure } },
    vertexShader: 'varying vec3 vD;void main(){vD=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: `
      varying vec3 vD; uniform vec3 sun; uniform vec3 haze; uniform float turbidity, rayleigh, mieC, g, exposure;
      const vec3 RAY = vec3(5.804542996261093E-6, 1.3562911419845635E-5, 3.0265902468824876E-5);
      const vec3 MIEK = vec3(1.8399918514433978E14, 2.7798023919660528E14, 4.0790479543861094E14);
      float sunIntensity(float y){ return 1000.0 * max(0.0, 1.0 - exp(-((1.6110731556870734 - acos(clamp(y, -1.0, 1.0))) / 1.5))); }
      void main(){
        vec3 d = normalize(vD);
        float sunE = sunIntensity(sun.y), fade = 1.0 - clamp(1.0 - exp(sun.y), 0.0, 1.0);
        vec3 bR = RAY * (rayleigh - (1.0 - fade));                         // Rayleigh: strongest in blue
        vec3 bM = 0.434 * (0.2 * turbidity) * 10E-18 * MIEK * mieC;         // Mie: haze, nearly grey
        float zen = acos(max(0.0, d.y));
        float inv = 1.0 / (cos(zen) + 0.15 * pow(93.885 - degrees(zen), -1.253)); // air mass along the view ray
        vec3 fex = exp(-(bR * 8400.0 * inv + bM * 1250.0 * inv));           // what survives the path
        float cosT = dot(d, sun);
        float rPh = 0.0596831 * (1.0 + pow(cosT * 0.5 + 0.5, 2.0));
        float mPh = 0.0795775 * (1.0 - g * g) / pow(1.0 - 2.0 * g * cosT + g * g, 1.5);
        vec3 s = (bR * rPh + bM * mPh) / (bR + bM);
        vec3 lin = pow(sunE * s * (1.0 - fex), vec3(1.5));                 // light scattered into the ray
        lin *= mix(vec3(1.0), pow(sunE * s * fex, vec3(0.5)), clamp(pow(1.0 - sun.y, 5.0), 0.0, 1.0));
        float disc = smoothstep(0.99985, 0.99996, cosT);
        vec3 col = (lin + 0.1 * fex) * 0.04 + vec3(0.0, 0.0003, 0.00075) + fex * sunE * 19000.0 * disc * 0.04;
        col = pow(col, vec3(1.0 / (1.2 + 1.2 * fade))) * exposure;
        col = mix(col, haze, smoothstep(0.02, 0.0, d.y) * (1.0 - pow(max(cosT, 0.0), 8.0) * 0.8)); // sea haze at the horizon
        if (d.y < 0.0) col = haze;
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
}
