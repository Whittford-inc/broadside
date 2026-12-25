/* Broadside ocean: three.js Water (MIT) extended with rolling swell, crest foam and light through the wave tops. */
import {
	Color,
	FrontSide,
	LinearMipmapLinearFilter,
	Matrix4,
	Mesh,
	PerspectiveCamera,
	Plane,
	ShaderMaterial,
	UniformsLib,
	UniformsUtils,
	Vector2,
	Vector3,
	Vector4,
	WebGLRenderTarget
} from 'three';

// [dirX, dirZ, wavelength, amplitude]. Shared by the GPU surface and by waveHeight() so ships ride the same water.
// One unit is 5.74 m (see ships.js), so this is a long 400 m swell of about 1.5 m with shorter wind waves on top.
// The last three are wind chop: short, steep and crossing the swell, which is what stops the surface reading as glass.
export const WAVES = [[1, .28, 46, .42], [.55, 1, 28, .30], [-.45, 1, 16, .17], [1, -.6, 9.5, .09], [.15, 1, 72, .34], [.8, .55, 6.2, .05], [-.25, 1, 4.1, .03], [1, .05, 2.9, .018]];
const G = 13;
export const waveClock = { value: 0 };
export function waveHeight(x, z, t = waveClock.value){
  let h = 0;
  for (const w of WAVES){ const l = Math.hypot(w[0], w[1]), k = 6.28318 / w[2]; h += w[3] * Math.sin(k * (w[0] * x + w[1] * z) / l - Math.sqrt(G * k) * t); }
  return h;
}
const f = n => n.toFixed(5);
export const WAVE_GLSL = `
  // cs is the spacing of the mesh at this point: a wave shorter than a few cells cannot be drawn by that mesh, so it is faded out there
  float waveSum(vec2 p, float t, float cs, out vec2 slope, out vec2 push){
    float h = 0.; slope = vec2(0.); push = vec2(0.); cs = max(cs, 0.001);
    ${WAVES.map(w => { const l = Math.hypot(w[0], w[1]), k = 6.28318 / w[2]; return `{ vec2 d = vec2(${f(w[0] / l)}, ${f(w[1] / l)}); float ph = ${f(k)} * dot(d, p) - ${f(Math.sqrt(G * k))} * t; float a = smoothstep(cs * 2.5, cs * 6.0, ${f(w[2])}); float s = sin(ph), c = cos(ph); h += a * ${f(w[3])} * s; slope += d * (a * ${f(w[3] * k)} * c); push -= d * (a * ${f(w[3] * .7)} * c); }`; }).join('\n    ')}
    return h;
  }`;
const AMP = WAVES.reduce((a, w) => a + w[3], 0);


/**
 * Work based on :
 * https://github.com/Slayvin: Flat mirror for three.js
 * https://home.adelphi.edu/~stemkoski/ : An implementation of water shader based on the flat mirror
 * http://29a.ch/ && http://29a.ch/slides/2012/webglwater/ : Water shader explanations in WebGL
 */

class Water extends Mesh {

	constructor( geometry, options = {} ) {

		super( geometry );

		this.isWater = true;

		const scope = this;

		const textureWidth = options.textureWidth !== undefined ? options.textureWidth : 512;
		const textureHeight = options.textureHeight !== undefined ? options.textureHeight : 512;

		const clipBias = options.clipBias !== undefined ? options.clipBias : 0.0;
		const alpha = options.alpha !== undefined ? options.alpha : 1.0;
		const time = options.time !== undefined ? options.time : 0.0;
		const normalSampler = options.waterNormals !== undefined ? options.waterNormals : null;
		const sunDirection = options.sunDirection !== undefined ? options.sunDirection : new Vector3( 0.70707, 0.70707, 0.0 );
		const sunColor = new Color( options.sunColor !== undefined ? options.sunColor : 0xffffff );
		const waterColor = new Color( options.waterColor !== undefined ? options.waterColor : 0x7F7F7F );
		const eye = options.eye !== undefined ? options.eye : new Vector3( 0, 0, 0 );
		const distortionScale = options.distortionScale !== undefined ? options.distortionScale : 20.0;
		const side = options.side !== undefined ? options.side : FrontSide;
		const fog = options.fog !== undefined ? options.fog : false;

		//

		const mirrorPlane = new Plane();
		const normal = new Vector3();
		const mirrorWorldPosition = new Vector3();
		const cameraWorldPosition = new Vector3();
		const rotationMatrix = new Matrix4();
		const lookAtPosition = new Vector3( 0, 0, - 1 );
		const clipPlane = new Vector4();

		const view = new Vector3();
		const target = new Vector3();
		const q = new Vector4();

		const textureMatrix = new Matrix4();

		const mirrorCamera = new PerspectiveCamera();

		const renderTarget = new WebGLRenderTarget( textureWidth, textureHeight, { generateMipmaps: true, minFilter: LinearMipmapLinearFilter } ); // mips let rough water read a blurred sky

		const mirrorShader = {

			name: 'MirrorShader',

			uniforms: UniformsUtils.merge( [
				UniformsLib[ 'fog' ],
				UniformsLib[ 'lights' ],
				{
					'normalSampler': { value: null },
					'mirrorSampler': { value: null },
					'alpha': { value: 1.0 },
					'time': { value: 0.0 },
					'waveTime': { value: 0.0 },
					'waveFocus': { value: new Vector2() },
					'size': { value: 1.0 },
					'distortionScale': { value: 20.0 },
					'textureMatrix': { value: new Matrix4() },
					'sunColor': { value: new Color( 0x7F7F7F ) },
					'sunDirection': { value: new Vector3( 0.70707, 0.70707, 0 ) },
					'eye': { value: new Vector3() },
					'waterColor': { value: new Color( 0x555555 ) }
				}
			] ),

			vertexShader: /* glsl */`
				uniform mat4 textureMatrix;
				uniform float time;
				uniform float waveTime;
				uniform vec2 waveFocus;
				attribute float aCell;

				varying vec4 mirrorCoord;
				varying vec4 worldPosition;
				varying vec3 vWave;

				#include <common>
				${ WAVE_GLSL }
				#include <fog_pars_vertex>
				#include <shadowmap_pars_vertex>
				#include <logdepthbuf_pars_vertex>

				void main() {
					// geometry clipmap: every ring of the mesh snaps to its own grid under the camera, so the
					// vertices never slide across the waves while the fine rings stay centred on the view
					vec4 wp = modelMatrix * vec4( position, 1.0 );
					wp.xz += floor( waveFocus / ( 2.0 * aCell ) + 0.5 ) * ( 2.0 * aCell );
					mirrorCoord = textureMatrix * wp;
					vec2 slope; vec2 push;
					float h = waveSum( wp.xz, waveTime, aCell, slope, push );
					wp.y += h - log2( aCell ) * 0.015; wp.xz += push;
					vWave = vec3( slope, h / ${ f( AMP ) } );
					worldPosition = wp;
					vec4 mvPosition = viewMatrix * wp;
					gl_Position = projectionMatrix * mvPosition;

				#include <beginnormal_vertex>
				#include <defaultnormal_vertex>
				#include <logdepthbuf_vertex>
				#include <fog_vertex>
				#include <shadowmap_vertex>
			}`,

			fragmentShader: /* glsl */`
				uniform sampler2D mirrorSampler;
				uniform float alpha;
				uniform float time;
				uniform float size;
				uniform float distortionScale;
				uniform sampler2D normalSampler;
				uniform vec3 sunColor;
				uniform vec3 sunDirection;
				uniform vec3 eye;
				uniform vec3 waterColor;

				varying vec4 mirrorCoord;
				varying vec4 worldPosition;
				varying vec3 vWave;

				vec4 getNoise( vec2 uv ) {
					vec2 uv0 = ( uv / 103.0 ) + vec2(time / 17.0, time / 29.0);
					vec2 uv1 = uv / 107.0-vec2( time / -19.0, time / 31.0 );
					vec2 uv2 = uv / vec2( 8907.0, 9803.0 ) + vec2( time / 101.0, time / 97.0 );
					vec2 uv3 = uv / vec2( 1091.0, 1027.0 ) - vec2( time / 109.0, time / -113.0 );
					vec4 noise = texture2D( normalSampler, uv0 ) +
						texture2D( normalSampler, uv1 ) +
						texture2D( normalSampler, uv2 ) +
						texture2D( normalSampler, uv3 );
					return noise * 0.5 - 1.0;
				}

				void sunLight( const vec3 surfaceNormal, const vec3 eyeDirection, float shiny, float spec, float diffuse, inout vec3 diffuseColor, inout vec3 specularColor ) {
					vec3 reflection = normalize( reflect( -sunDirection, surfaceNormal ) );
					float direction = max( 0.0, dot( eyeDirection, reflection ) );
					specularColor += pow( direction, shiny ) * sunColor * spec;
					diffuseColor += max( dot( sunDirection, surfaceNormal ), 0.0 ) * sunColor * diffuse;
				}

				#include <common>
				#include <packing>
				#include <bsdfs>
				#include <fog_pars_fragment>
				#include <logdepthbuf_pars_fragment>
				#include <lights_pars_begin>
				#include <shadowmap_pars_fragment>
				#include <shadowmask_pars_fragment>

				void main() {

					#include <logdepthbuf_fragment>
					vec3 worldToEye = eye-worldPosition.xyz;
					vec3 eyeDirection = normalize( worldToEye );
					float distance = length(worldToEye);

					// wind ripples in four sizes. Each fades out where it would be smaller than a pixel, and what
					// fades is handed to "rough": far water is not smoother, its detail is just too small to see,
					// so it reflects a blurred, darker sky instead of a mirror image
					vec2 q = worldPosition.xz;
					float f1 = 1.0 - smoothstep( 500.0, 1500.0, distance ), f2 = 1.0 - smoothstep( 170.0, 520.0, distance );
					float f3 = 1.0 - smoothstep( 55.0, 190.0, distance ), f4 = 1.0 - smoothstep( 18.0, 70.0, distance );
					vec2 rip = ( texture2D( normalSampler, q / 37.0 + vec2( time / 23.0, time / 37.0 ) ).rg - 0.5 ) * 0.55 * f1
						+ ( texture2D( normalSampler, q / 14.3 - vec2( time / 19.0, -time / 27.0 ) ).rg - 0.5 ) * 0.50 * f2
						+ ( texture2D( normalSampler, q.yx / 5.1 + vec2( -time / 13.0, time / 17.0 ) ).rg - 0.5 ) * 0.42 * f3
						+ ( texture2D( normalSampler, q / 1.9 + vec2( time / 9.0, time / 7.0 ) ).rg - 0.5 ) * 0.34 * f4;
					float rough = 0.10 + 0.22 * ( 1.0 - f1 ) + 0.24 * ( 1.0 - f2 ) + 0.22 * ( 1.0 - f3 ) + 0.16 * ( 1.0 - f4 );
					vec3 surfaceNormal = normalize( vec3( -vWave.x * 1.5 - rip.x * 2.0, 1.0, -vWave.y * 1.5 - rip.y * 2.0 ) );

					vec3 diffuseLight = vec3(0.0);
					vec3 specularLight = vec3(0.0);
					sunLight( surfaceNormal, eyeDirection, mix( 260.0, 36.0, rough ), mix( 3.2, 0.9, rough ), 0.5, diffuseLight, specularLight );

					// reflections on a sea smear downwards far more than sideways
					vec2 distortion = surfaceNormal.xz * ( 0.004 + 1.0 / distance ) * distortionScale * vec2( 1.0, 2.6 );
					vec3 reflectionSample = vec3( texture2D( mirrorSampler, mirrorCoord.xy / mirrorCoord.w + distortion, 0.6 + rough * 5.0 ) );

					float theta = max( dot( eyeDirection, surfaceNormal ), 0.0 );
					float rf0 = 0.02;
					// a ruffled sea never reaches a full mirror at the horizon: the facets tilted toward you reflect less
					float reflectance = min( rf0 + ( 1.0 - rf0 ) * pow( 1.0 - theta, 5.0 ), 0.80 - 0.36 * rough );
					float crest = smoothstep( 0.05, 0.85, vWave.z );
					float shade = getShadowMask();
					// the water itself: near-black navy seen along the surface, clearer blue-green where you look down into a wave face
					vec3 deep = vec3( 0.006, 0.030, 0.062 );
					vec3 body = mix( deep, waterColor * 0.42, theta * theta ) + waterColor * 0.20 * crest;
					body *= 0.55 + 0.45 * shade; body += sunColor * diffuseLight * 0.045 * shade;
					vec3 outgoingLight = mix( body, reflectionSample * ( 0.94 + 0.3 * specularLight ), reflectance ) + sunColor * specularLight * 0.9 * shade;
					// light coming through thin wave tops, strongest when you look toward the sun
					float toSun = pow( max( dot( -eyeDirection.xz, normalize( sunDirection.xz ) ), 0.0 ), 2.0 );
					outgoingLight += vec3( 0.02, 0.36, 0.33 ) * crest * crest * ( 1.0 - reflectance ) * ( 0.35 + 0.9 * toSun );
					// light glowing through the wave tops, then foam breaking on the crests and streaking down their backs
					float fn = texture2D( normalSampler, worldPosition.xz * 0.021 + vec2( time * 0.011, time * 0.007 ) ).r
						* texture2D( normalSampler, worldPosition.xz * 0.063 - vec2( time * 0.013, -time * 0.009 ) ).g * 4.0;
					float steep = length( vWave.xy );
					float lace = texture2D( normalSampler, worldPosition.xz * 0.31 + vec2( time * 0.02, -time * 0.016 ) ).r * texture2D( normalSampler, worldPosition.zx * 0.83 ).g * 4.0; // breaks the foam into lace
					float foam = smoothstep( 0.36, 0.82, vWave.z + steep * 0.3 + ( fn - 1.0 ) * 0.5 ) * smoothstep( 0.6, 1.15, fn + crest * 0.5 ) * smoothstep( 0.45, 1.25, lace + crest * 0.55 );
					foam += smoothstep( 1.8, 2.6, fn + crest * 0.5 ) * 0.16 * smoothstep( 0.7, 1.4, lace ); // old foam lying in streaks between the crests
					vec3 foamColor = ( vec3( 0.62, 0.66, 0.74 ) + sunColor * diffuseLight * 0.25 + sunColor * 0.12 ) * ( 0.55 + 0.45 * shade );
					outgoingLight = mix( outgoingLight, foamColor, clamp( foam, 0.0, 0.9 ) );
					gl_FragColor = vec4( outgoingLight, alpha );

					#include <tonemapping_fragment>
					#include <colorspace_fragment>
					#include <fog_fragment>	
				}`

		};

		const material = new ShaderMaterial( {
			name: mirrorShader.name,
			uniforms: UniformsUtils.clone( mirrorShader.uniforms ),
			vertexShader: mirrorShader.vertexShader,
			fragmentShader: mirrorShader.fragmentShader,
			lights: true,
			side: side,
			fog: fog
		} );

		material.uniforms[ 'mirrorSampler' ].value = renderTarget.texture;
		material.uniforms[ 'textureMatrix' ].value = textureMatrix;
		material.uniforms[ 'alpha' ].value = alpha;
		material.uniforms[ 'time' ].value = time;
		material.uniforms[ 'normalSampler' ].value = normalSampler;
		material.uniforms[ 'sunColor' ].value = sunColor;
		material.uniforms[ 'waterColor' ].value = waterColor;
		material.uniforms[ 'sunDirection' ].value = sunDirection;
		material.uniforms[ 'distortionScale' ].value = distortionScale;

		material.uniforms[ 'eye' ].value = eye;

		scope.material = material;

		scope.onBeforeRender = function ( renderer, scene, camera ) {

			mirrorWorldPosition.setFromMatrixPosition( scope.matrixWorld );
			cameraWorldPosition.setFromMatrixPosition( camera.matrixWorld );

			rotationMatrix.extractRotation( scope.matrixWorld );

			normal.set( 0, 0, 1 );
			normal.applyMatrix4( rotationMatrix );

			view.subVectors( mirrorWorldPosition, cameraWorldPosition );

			// Avoid rendering when mirror is facing away

			if ( view.dot( normal ) > 0 ) return;

			view.reflect( normal ).negate();
			view.add( mirrorWorldPosition );

			rotationMatrix.extractRotation( camera.matrixWorld );

			lookAtPosition.set( 0, 0, - 1 );
			lookAtPosition.applyMatrix4( rotationMatrix );
			lookAtPosition.add( cameraWorldPosition );

			target.subVectors( mirrorWorldPosition, lookAtPosition );
			target.reflect( normal ).negate();
			target.add( mirrorWorldPosition );

			mirrorCamera.position.copy( view );
			mirrorCamera.up.set( 0, 1, 0 );
			mirrorCamera.up.applyMatrix4( rotationMatrix );
			mirrorCamera.up.reflect( normal );
			mirrorCamera.lookAt( target );

			mirrorCamera.far = camera.far; // Used in WebGLBackground

			mirrorCamera.updateMatrixWorld();
			mirrorCamera.projectionMatrix.copy( camera.projectionMatrix );

			// Update the texture matrix
			textureMatrix.set(
				0.5, 0.0, 0.0, 0.5,
				0.0, 0.5, 0.0, 0.5,
				0.0, 0.0, 0.5, 0.5,
				0.0, 0.0, 0.0, 1.0
			);
			textureMatrix.multiply( mirrorCamera.projectionMatrix );
			textureMatrix.multiply( mirrorCamera.matrixWorldInverse );

			// Now update projection matrix with new clip plane, implementing code from: http://www.terathon.com/code/oblique.html
			// Paper explaining this technique: http://www.terathon.com/lengyel/Lengyel-Oblique.pdf
			mirrorPlane.setFromNormalAndCoplanarPoint( normal, mirrorWorldPosition );
			mirrorPlane.applyMatrix4( mirrorCamera.matrixWorldInverse );

			clipPlane.set( mirrorPlane.normal.x, mirrorPlane.normal.y, mirrorPlane.normal.z, mirrorPlane.constant );

			const projectionMatrix = mirrorCamera.projectionMatrix;

			q.x = ( Math.sign( clipPlane.x ) + projectionMatrix.elements[ 8 ] ) / projectionMatrix.elements[ 0 ];
			q.y = ( Math.sign( clipPlane.y ) + projectionMatrix.elements[ 9 ] ) / projectionMatrix.elements[ 5 ];
			q.z = - 1.0;
			q.w = ( 1.0 + projectionMatrix.elements[ 10 ] ) / projectionMatrix.elements[ 14 ];

			// Calculate the scaled plane vector
			clipPlane.multiplyScalar( 2.0 / clipPlane.dot( q ) );

			// Replacing the third row of the projection matrix
			projectionMatrix.elements[ 2 ] = clipPlane.x;
			projectionMatrix.elements[ 6 ] = clipPlane.y;
			projectionMatrix.elements[ 10 ] = clipPlane.z + 1.0 - clipBias;
			projectionMatrix.elements[ 14 ] = clipPlane.w;

			eye.setFromMatrixPosition( camera.matrixWorld );

			// Render

			const currentRenderTarget = renderer.getRenderTarget();

			const currentXrEnabled = renderer.xr.enabled;
			const currentShadowAutoUpdate = renderer.shadowMap.autoUpdate;

			scope.visible = false;

			renderer.xr.enabled = false; // Avoid camera modification and recursion
			renderer.shadowMap.autoUpdate = false; // Avoid re-computing shadows

			renderer.setRenderTarget( renderTarget );

			renderer.state.buffers.depth.setMask( true ); // make sure the depth buffer is writable so it can be properly cleared, see #18897

			if ( renderer.autoClear === false ) renderer.clear();
			renderer.render( scene, mirrorCamera );

			scope.visible = true;

			renderer.xr.enabled = currentXrEnabled;
			renderer.shadowMap.autoUpdate = currentShadowAutoUpdate;

			renderer.setRenderTarget( currentRenderTarget );

			// Restore viewport

			const viewport = camera.viewport;

			if ( viewport !== undefined ) {

				renderer.state.viewport( viewport );

			}

		};

	}

}

export { Water };
