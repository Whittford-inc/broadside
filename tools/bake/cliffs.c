/* Broadside distant coast: an eroded, splatted heightfield, lit by the same low sun and seen through sea haze.
   gcc -O3 -march=native -ffast-math -fopenmp cliffs.c -o cliffs -lm
   ./cliffs kind out.raw   kind 0 = table cliffs under the sunset, 1 = mountains below the storm, 2 = islands astern
   Output: float32 W x H x 4, premultiplied radiance and opacity (haze lets the sky behind show through). */
#include "noise.h"
#include <stdio.h>
#include <omp.h>
#define PI 3.14159265f
#define RAD (PI / 180)
typedef struct { float az0, az1, d0, d1, top, elMax, haze; int W, H; uint32_t seed; int kind; } Spec;
static const Spec SP[3] = {
  { 24, 100,  8.2f, 13.5f, 1.02f, 7.5f, .034f, 3072, 288, 11, 0 },
  { -84, -24, 13.0f, 21.f, 1.05f, 5.0f, .040f, 2432, 208, 23, 1 },
  { 128, 236, 10.5f, 15.5f, .42f, 3.4f, .060f, 2304, 112, 31, 2 } };
static float *Hm; static int NX, NZ; static float X0, Z0, DX;
static inline float hAt(float x, float z){ x = (x - X0)/DX; z = (z - Z0)/DX; int i = (int)floorf(x), j = (int)floorf(z); if (i < 0 || j < 0 || i >= NX-1 || j >= NZ-1) return -.05f; float fx = x-i, fz = z-j; const float *p = Hm + (size_t)j*NX+i; return mixf(mixf(p[0],p[1],fx), mixf(p[NX],p[NX+1],fx), fz); }
static float ridge(float x, float z, int oct, uint32_t s){ float a = .5f, r = 0, w = 1; for (int o = 0; o < oct; o++){ float n = 1 - fabsf(perlin3(x, .37f+o, z, 1<<20, s+o))*1.7f; n = clampf(n,0,1); n *= n*w; w = clampf(n*2,0,1); r += n*a; a *= .5f; x *= 2.03f; z *= 2.03f; } return r; }
static float fbm(float x, float z, int oct, uint32_t s){ float a = .5f, r = 0, t = 0; for (int o = 0; o < oct; o++){ r += a*perlin3(x, .71f+o, z, 1<<20, s+o); t += a; a *= .5f; x *= 2.01f; z *= 2.01f; } return r/t; }
static void erode(int drops, uint32_t seed){ /* water droplets that cut gullies and drop their load on the flats */
  for (int n = 0; n < drops; n++){
    uint32_t h = hash3(n, 5, 9, seed); float x = rnd01(h)*(NX-3)+1, z = rnd01(h*16807u+3)*(NZ-3)+1, vx = 0, vz = 0, sp = 1, wa = 1, load = 0;
    if (Hm[(size_t)(int)z*NX+(int)x] < .01f) continue;
    for (int s = 0; s < 60; s++){
      int i = (int)x, j = (int)z; float fx = x-i, fz = z-j; float *p = Hm + (size_t)j*NX+i, a = p[0], b = p[1], c = p[NX], d = p[NX+1], gx = (b-a)*(1-fz)+(d-c)*fz, gz = (c-a)*(1-fx)+(d-b)*fx, hh = mixf(mixf(a,b,fx),mixf(c,d,fx),fz);
      vx = vx*.12f - gx*.88f; vz = vz*.12f - gz*.88f; float l = sqrtf(vx*vx+vz*vz); if (l < 1e-9f) break; vx /= l; vz /= l; float nx = x+vx, nz = z+vz; if (nx < 1 || nz < 1 || nx >= NX-2 || nz >= NZ-2) break;
      int i2 = (int)nx, j2 = (int)nz; float f2 = nx-i2, g2 = nz-j2; float *q = Hm+(size_t)j2*NX+i2, dh = mixf(mixf(q[0],q[1],f2),mixf(q[NX],q[NX+1],f2),g2) - hh, cap = fmaxf(-dh, .00012f)*sp*wa*5.f;
      if (load > cap || dh > 0){ float dep = dh > 0 ? fminf(dh, load) : (load-cap)*.25f; load -= dep; p[0]+=dep*(1-fx)*(1-fz); p[1]+=dep*fx*(1-fz); p[NX]+=dep*(1-fx)*fz; p[NX+1]+=dep*fx*fz; }
      else { float er = fminf((cap-load)*.30f, -dh); load += er; p[0]-=er*(1-fx)*(1-fz); p[1]-=er*fx*(1-fz); p[NX]-=er*(1-fx)*fz; p[NX+1]-=er*fx*fz; }
      sp = sqrtf(fmaxf(0, sp*sp - dh*60)); sp = fminf(sp, 4); wa *= .985f; x = nx; z = nz; if (hh < .001f) break;
    }
  }
}
int main(int argc, char **argv){
  Spec S = SP[atoi(argv[1])]; float mnx = 1e9f, mxx = -1e9f, mnz = 1e9f, mxz = -1e9f;
  for (int i = 0; i <= 64; i++) for (int k = 0; k < 2; k++){ float a = (S.az0 + (S.az1-S.az0)*i/64)*RAD, d = k ? S.d1+.3f : S.d0-.6f, x = sinf(a)*d, z = cosf(a)*d; mnx = fminf(mnx,x); mxx = fmaxf(mxx,x); mnz = fminf(mnz,z); mxz = fmaxf(mxz,z); }
  DX = S.kind == 1 ? .0092f : .0062f; X0 = mnx; Z0 = mnz; NX = (int)((mxx-mnx)/DX)+2; NZ = (int)((mxz-mnz)/DX)+2; Hm = malloc((size_t)NX*NZ*sizeof(float)); fprintf(stderr, "grid %d x %d\n", NX, NZ);
  #pragma omp parallel for schedule(dynamic, 8)
  for (int j = 0; j < NZ; j++) for (int i = 0; i < NX; i++){
    float x = X0+i*DX, z = Z0+j*DX, d = sqrtf(x*x+z*z), az = atan2f(x, z)/RAD; if (S.kind == 2 && az < 0) az += 360;
    float u = (az-S.az0)/(S.az1-S.az0), wob = fbm(x*.55f, z*.55f, 5, S.seed+40), env, shore = d - S.d0 - 1.1f*wob, h;
    if (S.kind == 0){
      env = sstep(.02f,.34f,u)*(1-sstep(.86f,1.f,u))*(.72f + .5f*fbm(x*.33f,z*.33f,3,S.seed+70)) + .05f*sstep(.0f,.05f,u)*(1-sstep(.9f,1.f,u));
      float b = .52f + .75f*fbm(x*.42f+wob*.4f, z*.42f, 6, S.seed) + .10f*sstep(0,2.f,shore), r = ridge(x*.9f, z*.9f, 6, S.seed+9);
      float mesa = .34f*sstep(.40f,.47f,b) + .30f*sstep(.56f,.615f,b) + .22f*sstep(.72f,.76f,b) + .14f*b; h = (mesa*.82f + r*.16f)*S.top*env*sstep(-.05f,.55f,shore);
      h += .012f*fbm(x*6,z*6,4,S.seed+3)*sstep(0,.1f,h);
    } else if (S.kind == 1){
      env = sstep(0,.16f,u)*(1-sstep(.62f,1.f,u)*.92f)*(.55f+.75f*clampf(.5f+fbm(x*.18f,z*.18f,3,S.seed+70)*1.3f,0,1)); float r = ridge(x*.23f+wob*.3f, z*.23f, 9, S.seed), b = .5f+.5f*fbm(x*.3f,z*.3f,6,S.seed+5);
      h = (r*1.05f + b*.18f)*S.top*env*sstep(-.1f,2.6f,shore);
    } else {
      float isl = clampf(fbm(x*.16f,z*.16f,4,S.seed+70)*2.2f+.12f,0,1); env = isl*sstep(0,.1f,u)*(1-sstep(.9f,1,u)); float r = ridge(x*.5f+wob*.3f,z*.5f,8,S.seed); h = (r*.8f+.25f)*S.top*env*sstep(0,.9f,shore)*(1-sstep(3.2f,4.6f,shore));
    }
    Hm[(size_t)j*NX+i] = h > .002f ? h : -.02f;
  }
  double t0 = omp_get_wtime(); erode((int)(NX*(size_t)NZ*.20f), S.seed); fprintf(stderr, "eroded %.1fs\n", omp_get_wtime()-t0);
  float sa = 31*RAD, se = 7.5f*RAD, sx = sinf(sa)*cosf(se), sy = sinf(se), sz = cosf(sa)*cosf(se); /* a little above the true sun, so the slopes catch light */
  int SS = 3; float *img = calloc((size_t)S.W*S.H*4, sizeof(float));
  #pragma omp parallel for schedule(dynamic, 16)
  for (int px = 0; px < S.W; px++) for (int sub = 0; sub < SS; sub++){
    float az = (S.az0 + (S.az1-S.az0)*(px+(sub+.5f)/SS)/S.W)*RAD, ca = cosf(az), sn = sinf(az); int hs = S.H*SS, last = 0;
    for (float d = S.d0-.5f; d < S.d1; d += .0035f){
      float x = sn*d, z = ca*d, h = hAt(x, z); if (h < 0) continue; float el = atanf((h - .026f - d*d/(2*6371.f))/d)/RAD; int row = (int)(el/S.elMax*hs); if (row > hs) row = hs; if (row <= last) continue;
      float e = DX*1.3f, hx = (hAt(x+e,z)-hAt(x-e,z))/(2*e), hz = (hAt(x,z+e)-hAt(x,z-e))/(2*e), il = 1/sqrtf(1+hx*hx+hz*hz), nx = -hx*il, ny = il, nz = -hz*il;
      float steep = 1-ny, n1 = fbm(x*9,z*9,4,S.seed+100)*.5f+.5f, n2 = fbm(x*31,z*31,3,S.seed+101)*.5f+.5f;
      /* splatting: rock on the steeps with level strata, scree below, dry grass on the flats */
      float str = .5f+.5f*sinf(h*210+n1*3.f) , str2 = .5f+.5f*sinf(h*540+n2*4.f), rk = sstep(.10f,.34f,steep+(n1-.5f)*.12f);
      float rock[3] = { .30f+.10f*str-.05f*str2, .245f+.075f*str-.04f*str2, .20f+.055f*str-.03f*str2 }, scree[3] = { .26f,.22f,.175f }, grass[3] = { .115f+.05f*n2, .125f+.045f*n2, .062f+.02f*n2 }, alb[3];
      float sc = sstep(.05f,.12f,steep)*(1-rk); for (int c = 0; c < 3; c++){ alb[c] = mixf(mixf(grass[c], scree[c], sc), rock[c], rk)*(.72f+.5f*n2); if (S.kind == 1) alb[c] = mixf(alb[c], (alb[0]+alb[1]+alb[2])/3*(c==2?1.15f:.95f), .45f); }
      float nl = nx*sx+ny*sy+nz*sz, sh = 1; if (nl > 0){ for (float t = .012f; t < 2.6f; t *= 1.22f){ float q = hAt(x+sx*t, z+sz*t) - (h + sy/sqrtf(1-sy*sy)*t); if (q > 0){ sh = clampf(1-q/(.012f+t*.05f),0,1)*sh; if (sh < .02f) break; } } } else nl = 0;
      float ao = 0; for (int k = 0; k < 6; k++){ float a = k*PI/3, r = .05f, up = 0; for (int q = 1; q < 4; q++) up = fmaxf(up, (hAt(x+cosf(a)*r*q, z+sinf(a)*r*q)-h)/(r*q)); ao += 1/(1+up*up*2.2f); } ao /= 6;
      float gl = S.kind == 1 ? .25f : 1, sun[3] = { .56f*gl*1.25f, .225f*gl*1.25f, .085f*gl*1.25f }, sky[3] = { .034f, .037f, .052f }; if (S.kind == 1){ sky[0] *= .55f; sky[1] *= .68f; sky[2] *= .95f; }
      float T = expf(-d*S.haze*expf(-h/1.4f)) * expf(-d*(S.kind==0?.040f:.060f)*expf(-h/.060f)); float o[4]; for (int c = 0; c < 3; c++) o[c] = alb[c]*(sun[c]*nl*sh/PI*2.1f + sky[c]*ao*(.45f+.55f*ny)*1.35f)*T; o[3] = T;
      for (int r = last; r < row; r++){ int y = S.H-1-r/SS; if (y < 0) break; float *q = img+((size_t)y*S.W+px)*4; for (int c = 0; c < 4; c++) q[c] += o[c]/(SS*SS); } last = row; if (last >= hs) break;
    }
  }
  FILE *f = fopen(argv[2], "wb"); fwrite(img, sizeof(float), (size_t)S.W*S.H*4, f); fclose(f); fprintf(stderr, "%d x %d done %.1fs\n", S.W, S.H, omp_get_wtime()-t0); return 0;
}
