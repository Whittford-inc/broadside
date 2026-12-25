/* Broadside sky baker: atmosphere tables and a ray-marched dusk cloudscape.
   Local frame: x right, y up, z forward (the battle camera's heading). Kilometres.
   gcc -O3 -march=native -ffast-math -fopenmp clouds.c -o clouds -lm
   ./clouds W H SS out.raw   -> float32 rows (top = zenith) x 6: premultiplied RGB, opacity, two lightning layers
   Also writes atmo.raw (sky radiance table) and sun.txt (sun colour, ambient light).                      */
#include "noise.h"
#include <stdio.h>
#include <omp.h>
#define PI 3.14159265f
typedef struct { float x, y, z; } V3;
static inline V3 v3(float x, float y, float z){ V3 r = { x, y, z }; return r; }
static inline V3 add(V3 a, V3 b){ return v3(a.x+b.x, a.y+b.y, a.z+b.z); }
static inline V3 mul(V3 a, float s){ return v3(a.x*s, a.y*s, a.z*s); }
static inline V3 mulv(V3 a, V3 b){ return v3(a.x*b.x, a.y*b.y, a.z*b.z); }
static inline float dot(V3 a, V3 b){ return a.x*b.x+a.y*b.y+a.z*b.z; }
static inline V3 expv(V3 a){ return v3(expf(a.x), expf(a.y), expf(a.z)); }

#define RE 6371.0f
#define ATM 80.0f
static const V3 bR = { 5.802e-3f, 13.558e-3f, 33.1e-3f }, bO = { .650e-3f, 1.881e-3f, .085e-3f };
static float MIE_S = 3.996e-3f * 1.9f, MIE_A = .444e-3f * 1.9f;
#define SUNAZ (31.f * PI / 180)
#define SUNEL (4.4f * PI / 180)
static V3 SUN;

static inline void dens(float h, float *r, float *mi, float *o){ *r = expf(-h / 8.f); *mi = expf(-h / 1.25f); *o = fmaxf(0, 1 - fabsf(h - 25) / 15); }
static inline V3 ext(float h){ float r, mi, o; dens(h, &r, &mi, &o); return v3(bR.x*r + (MIE_S+MIE_A)*mi + bO.x*o, bR.y*r + (MIE_S+MIE_A)*mi + bO.y*o, bR.z*r + (MIE_S+MIE_A)*mi + bO.z*o); }

/* transmittance toward the top of the atmosphere */
#define TH 64
#define TM 512
static V3 TL[TH][TM];
static V3 transRay(float h, float mu){
  float r = RE + h, b = r * mu, c = r*r - (RE+ATM)*(RE+ATM), d = b*b - (r*r - RE*RE);
  if (mu < 0 && d > 0) return v3(0,0,0);
  float t = -b + sqrtf(b*b - c), ds = t / 80; V3 od = v3(0,0,0);
  for (int i = 0; i < 80; i++){ float s = (i + .5f) * ds, hh = sqrtf(r*r + s*s + 2*r*s*mu) - RE; od = add(od, mul(ext(fmaxf(hh, 0)), ds)); }
  return expv(mul(od, -1));
}
static inline float muOf(int j){ float u = j / (TM - 1.f) * 2 - 1; return u * fabsf(u); }           /* dense around the horizon */
static inline V3 trans(float h, float mu){
  float a = sqrtf(clampf(h / ATM, 0, 1)) * (TH - 1), u = (mu < 0 ? -sqrtf(-mu) : sqrtf(mu)) * .5f + .5f, b = clampf(u, 0, 1) * (TM - 1);
  int i = (int)a, j = (int)b; if (i > TH-2) i = TH-2; if (j > TM-2) j = TM-2; float fa = a - i, fb = b - j;
  V3 p = add(mul(TL[i][j], 1-fb), mul(TL[i][j+1], fb)), q = add(mul(TL[i+1][j], 1-fb), mul(TL[i+1][j+1], fb)); return add(mul(p, 1-fa), mul(q, fa));
}
static inline float hg(float c, float g){ return (1 - g*g) / (4*PI * powf(1 + g*g - 2*g*c, 1.5f)); }
/* second and higher order scattering, after Hillaire 2020 */
#define MS 32
static V3 ML[MS][MS];
static void buildMS(void){
  #pragma omp parallel for
  for (int i = 0; i < MS; i++) for (int j = 0; j < MS; j++){
    float h = powf((i + .5f) / MS, 2) * 60, ms = ((j + .5f) / MS) * 1.3f - .3f, r = RE + h; V3 L = v3(0,0,0), F = v3(0,0,0);
    V3 sun = v3(sqrtf(fmaxf(0, 1-ms*ms)), ms, 0);
    for (int a = 0; a < 8; a++) for (int b = 0; b < 8; b++){
      float th = 2*PI*(a+.5f)/8, cz = 1 - 2*(b+.5f)/8, sz = sqrtf(1-cz*cz); V3 d = v3(sz*cosf(th), cz, sz*sinf(th));
      float B = r*cz, D = B*B - (r*r-RE*RE), tm = -B + sqrtf(B*B - (r*r-(RE+ATM)*(RE+ATM))); int hit = 0; if (cz < 0 && D > 0){ tm = -B - sqrtf(D); hit = 1; }
      float ds = tm / 24; V3 T = v3(1,1,1);
      for (int s = 0; s < 24; s++){
        float t = (s+.5f)*ds; V3 p = v3(d.x*t, r + d.y*t, d.z*t); float rr = sqrtf(dot(p,p)), hh = fmaxf(rr-RE,0), R, M, O; dens(hh,&R,&M,&O);
        V3 sc = add(mul(bR, R), v3(MIE_S*M, MIE_S*M, MIE_S*M)), e = ext(hh), dT = expv(mul(e,-ds)), S = trans(hh, dot(p,sun)/rr);
        V3 w = v3((1-dT.x)/fmaxf(e.x,1e-9f), (1-dT.y)/fmaxf(e.y,1e-9f), (1-dT.z)/fmaxf(e.z,1e-9f));
        L = add(L, mulv(mulv(T, w), mul(mulv(sc, S), 1/(4*PI)))); F = add(F, mulv(mulv(T, w), sc)); T = mulv(T, dT);
      }
      if (hit){ V3 p = v3(d.x*tm, r+d.y*tm, d.z*tm); float rr = sqrtf(dot(p,p)), nl = fmaxf(0, dot(p,sun)/rr); L = add(L, mul(mulv(T, trans(0, dot(p,sun)/rr)), nl*.06f/PI)); }
    }
    L = mul(L, 1/64.f); F = mul(F, 1/64.f); ML[i][j] = v3(L.x/(1-F.x), L.y/(1-F.y), L.z/(1-F.z));
  }
}
static inline V3 msAt(float h, float ms){
  float a = clampf(sqrtf(clampf(h/60,0,1))*MS-.5f, 0, MS-1.001f), b = clampf((ms+.3f)/1.3f*MS-.5f, 0, MS-1.001f); int i = (int)a, j = (int)b; float fa=a-i, fb=b-j;
  return add(mul(add(mul(ML[i][j],1-fb),mul(ML[i][j+1],fb)),1-fa), mul(add(mul(ML[i+1][j],1-fb),mul(ML[i+1][j+1],fb)),fa));
}
static V3 skyL(V3 d, int N){
  float r = RE + .02f, B = r*d.y, D = B*B - (r*r-RE*RE), tm = -B + sqrtf(B*B - (r*r-(RE+ATM)*(RE+ATM))); if (d.y < 0 && D > 0) tm = -B - sqrtf(D);
  float c = dot(d, SUN), pr = 3/(16*PI)*(1+c*c), pm = .85f*hg(c, .80f) + .15f*hg(c, .2f); V3 T = v3(1,1,1), L = v3(0,0,0); float prev = 0;
  for (int s = 0; s < N; s++){
    float t1 = tm * powf((s+1.f)/N, 2.2f), t = prev + (t1-prev)*.5f, ds = t1-prev; prev = t1;
    V3 p = v3(d.x*t, r+d.y*t, d.z*t); float rr = sqrtf(dot(p,p)), hh = fmaxf(rr-RE,0), R, M, O; dens(hh,&R,&M,&O); float ms = dot(p,SUN)/rr;
    V3 e = ext(hh), dT = expv(mul(e,-ds)), S = trans(hh, ms), m2 = msAt(hh, ms), src;
    src.x = bR.x*R*(pr*S.x + m2.x) + MIE_S*M*(pm*S.x + m2.x); src.y = bR.y*R*(pr*S.y + m2.y) + MIE_S*M*(pm*S.y + m2.y); src.z = bR.z*R*(pr*S.z + m2.z) + MIE_S*M*(pm*S.z + m2.z);
    L.x += T.x*src.x*(1-dT.x)/fmaxf(e.x,1e-9f); L.y += T.y*src.y*(1-dT.y)/fmaxf(e.y,1e-9f); L.z += T.z*src.z*(1-dT.z)/fmaxf(e.z,1e-9f); T = mulv(T, dT);
  }
  return L;
}

/* ---------- clouds ---------- */
static Vol BASE, DET;
typedef struct { float az, d, R, top, k; } Cell;
static const Cell STORM[] = { { -56, 27, 12.f, 10.5f, 1 }, { -96, 30, 15, 11, 1 }, { -30, 58, 15, 11.5f, 1 }, { -140, 34, 13, 9, .9f }, { -40, 36, 8, 7.5f, .9f } };
static const Cell HEAP[]  = { { 50, 30, 7.0f, 5.8f, 1 }, { 25.5f, 43, 4.6f, 5.0f, 1 }, { 13, 58, 7, 4.6f, .9f }, { 82, 22, 5, 4.4f, 1 }, { 112, 30, 7, 5.4f, 1 }, { 38, 66, 6, 4.8f, .8f }, { -8, 44, 5, 3.4f, .8f }, { 168, 26, 7, 4.6f, 1 }, { 140, 40, 8, 5, .9f } };
static float SX[12], SZ[12], HX[12], HZ[12];
static const int NS_ = sizeof(STORM)/sizeof(Cell), NH_ = sizeof(HEAP)/sizeof(Cell);
static float BOLT[2][3];

typedef struct { float cov, base, top, storm, deck; } Wx;
static inline Wx weather(float x, float z, float alt){
  Wx w; float s = 0, st = 0;
  for (int i = 0; i < NS_; i++){ float R = STORM[i].R * (.8f + .85f * sstep(.62f, .95f, alt / STORM[i].top)), dx = (x-SX[i])/R, dz = (z-SZ[i])/R, g = STORM[i].k * expf(-(dx*dx+dz*dz)*1.1f); if (g > s){ s = g; } st = fmaxf(st, STORM[i].top * sstep(.04f, .6f, g)); }
  float c = 0, ct = 0; for (int i = 0; i < NH_; i++){ float dx = (x-HX[i])/HEAP[i].R, dz = (z-HZ[i])/HEAP[i].R, g = HEAP[i].k * expf(-(dx*dx+dz*dz)*1.2f); if (g > c) c = g; ct = fmaxf(ct, HEAP[i].top * sstep(.0f, .7f, g)); }
  float d2 = x*x + z*z, near = sstep(3.5f, 11.f, sqrtf(d2));
  float f = volAt(&BASE, x/46+.13f, .37f, z/46+.71f), f2 = volAt(&BASE, x/19+.53f, .81f, z/19+.27f), field = clampf(f*.6f + f2*.4f, 0, 1);
  w.storm = s; w.base = mixf(1.0f, .62f, sstep(.1f, .6f, s));
  float lane = z > 0 ? expf(-powf((atan2f(x, z) - SUNAZ - .05f) / .10f, 2)) : 0;                      /* a gap toward the sun so its light reaches the sea */
  float left = sstep(1.5f, -9.f, x + .16f*z + (field-.5f)*9) * sstep(-46.f, -18.f, -sqrtf(d2)) * (1 - .5f*sstep(-4.f, -26.f, z)); w.deck = left;
  w.cov = clampf((.08f + .60f*sstep(.32f, .85f, field))*near*(1 - .75f*lane)*(1-left) + c*.74f*(1-.35f*lane) + s*1.35f + left*(.50f + .42f*sstep(.2f,.7f,field)), 0, 1.22f);
  w.base = mixf(w.base, 1.55f - .35f*f2, left*(1 - sstep(.2f,.5f,s)));
  w.top = fmaxf(fmaxf(w.base + mixf(.8f + 1.7f*sstep(.35f, .95f, field), .75f, left), ct), st);
  return w;
}
static inline float altOf(V3 p){ return p.y + (p.x*p.x + p.z*p.z) / (2*RE); }
/* extinction per km. lod 0 = full detail, 1 = no fine erosion */
static float cloud(V3 p, int lod, float *storm, float *hh){
  float alt = altOf(p); *storm = 0; if (alt < .5f || alt > 12) return 0;
  Wx w = weather(p.x, p.z, alt); *storm = w.storm; float h = (alt - w.base) / (w.top - w.base); *hh = h; if (h <= 0 || h >= 1 || w.cov < .02f) return 0;
  float st = sstep(.15f, .5f, w.storm);
  float n = volAt(&BASE, p.x/13.3f, alt/10.5f, p.z/13.3f)*.60f + volAt(&BASE, p.x/4.6f+.31f, alt/4.2f+.17f, p.z/4.6f+.67f)*mixf(.40f,.30f,st) + st*.05f;
  float prof = sstep(0, .06f, h) * (1 - powf(h, mixf(1.5f, 5.f, st)) * mixf(.92f, .75f, st)) * (1 - .22f*sstep(.05f, .5f, h)*(1-st));
  float cv = w.cov * prof, d = (n - (1 - cv)) / fmaxf(cv, .05f); if (d <= 0) return 0;
  float e;
  if (lod == 0){
    float a = volAt(&DET, p.x/1.9f, alt/1.9f, p.z/1.9f), b = volAt(&DET, p.x/.55f+.4f, alt/.55f, p.z/.55f+.2f), c = volAt(&DET, p.x/.13f, alt/.13f+.6f, p.z/.13f);
    e = a*.62f + b*.25f + c*.13f;
  } else { e = volAt(&DET, p.x/1.9f, alt/1.9f, p.z/1.9f)*.62f + .19f; }
  e = mixf(1 - e, e, sstep(.02f, .22f, h));                                                        /* wisps at the base, cauliflower above */
  float er = mixf(mixf(.78f, .55f, st), .22f, clampf(d*1.5f, 0, 1)) * mixf(1, .72f, st); d = (d - (1 - e)*er) / (1 - (1 - e)*er*.6f); if (d <= 0) return 0;
  return clampf(d*2.1f, 0, 1) * mixf(24.f, 30.f, st) * mixf(.55f, 1, sstep(0, .25f, h));
}
static float rain(V3 p){
  float alt = altOf(p); if (alt > 1.1f || alt < 0) return 0; float sl = (1.1f - alt)*.35f; Wx w = weather(p.x + sl, p.z, 1.0f);
  if (w.storm < .2f) return 0; float k = volAt(&BASE, (p.x+sl)/5.f, alt/60.f, p.z/5.f), k2 = volAt(&BASE, (p.x+sl)/1.1f, alt/25.f, p.z/1.1f);
  return .34f * sstep(.22f, .8f, w.storm) * sstep(.35f, .85f, k*.7f + k2*.3f);
}

static V3 AMB_T, AMB_B, AMB_S;
static float E0 = 1;
static inline float jitter(int x, int y, int k){ return rnd01(hash3(x, y, k, 77)); }
static const float LS[] = { 0, .035f, .085f, .17f, .32f, .6f, 1.05f, 1.8f, 3.f, 5.f, 8.5f, 14.f, 24.f };

static void shade(V3 d, int px, int py, float *out){
  float r0 = RE + .02f, B = r0*d.y; for (int i = 0; i < 6; i++) out[i] = 0; if (d.y < -.004f) return;
  #define HITALT(H) (-B + sqrtf(B*B + (RE+(H))*(RE+(H)) - r0*r0))
  float t = 1.5f, tEnd = fminf(HITALT(12.f), 170.f), tBase = HITALT(.55f); float T = 1, La = 0, Ta = 0; V3 L = v3(0,0,0); float l1 = 0, l2 = 0;
  int storms = d.x < .25f || d.z < 0; if (!storms) t = fmaxf(t, tBase); t += jitter(px, py, 0) * .12f;
  float c = dot(d, SUN); int miss = 0, i = 0;
  while (t < tEnd && T > .004f && i < 1600){
    i++; V3 p = mul(d, t); float st, h = 0, coarseStep = fmaxf(.10f, .0045f*t), sig = cloud(p, 0, &st, &h), rn = 0;
    if (sig <= 0){ if (st > .1f) rn = rain(p); }
    if (sig <= 0 && rn <= 0){ miss++; t += miss > 3 ? coarseStep*1.6f : coarseStep*.6f; continue; }
    if (sig > 0 && miss > 3){ t -= coarseStep*1.2f*jitter(px, py, i); miss = 0; continue; }
    miss = 0; float ds = sig > 0 ? clampf(.45f/sig, .010f + .0007f*t, fmaxf(.09f, .003f*t)) : .35f; ds *= .8f + .4f*jitter(px, py, i);
    float sg = sig + rn, tr = expf(-sg*ds);
    /* light toward the sun, then a short look upward for shading under overhangs */
    float tau = 0; V3 S = v3(0,0,0); float alt = altOf(p), up = 0;
    if (sig > 0) for (int k = 0; k < 12; k++){ float a = LS[k], b = LS[k+1], q = a + (b-a)*(.25f + .5f*jitter(px+k, py, i)), s2, h2; tau += cloud(add(p, mul(SUN, q)), k > 3, &s2, &h2) * (b-a); if (tau > 60) break; }
    else tau = 6;
    static const float US[] = { 0, .06f, .2f, .5f, 1.1f, 2.2f }; for (int k = 0; k < 5; k++){ float s2, h2; up += cloud(add(p, v3(0, (US[k]+US[k+1])*.5f, 0)), k > 1, &s2, &h2) * (US[k+1]-US[k]); }
    float rr = RE + alt, mu = (SUN.y*rr*1.0f + (-(p.x*SUN.x + p.z*SUN.z)/RE*0.0f)*rr) / rr; mu = SUN.y + (p.x*SUN.x + p.z*SUN.z)/RE;   /* the sun stands higher over clouds beneath it */
    float azp = atan2f(p.x, p.z), gobo = mixf(1.f, .20f, sstep(-.12f, -.75f, azp)) ; gobo = mixf(gobo, .75f, sstep(-2.2f, -2.9f, azp)); V3 sc = mulv(trans(alt, mu), v3(1.02f*gobo, .84f*gobo, .98f*gobo)); float a = 1, bb = 1, g = 1, ph = 0;
    for (int o = 0; o < 7; o++){ ph += a * expf(-bb*tau) * (.68f*hg(c, .82f*g) + .32f*hg(c, -.18f*g)); a *= .60f; bb *= .42f; g *= .5f; }
    S = mul(sc, ph * 1.05f);
    float au = .22f + .78f*expf(-up*.20f), ab = expf(-fmaxf(0, h)*3.f)*.8f + .1f; V3 amb = add(mul(AMB_T, au/(4*PI)), mul(AMB_B, ab/(4*PI))); amb = add(amb, mul(AMB_S, (.35f + .65f*expf(-tau*.12f))/(4*PI)*(.35f + .65f*sstep(-.6f, 1, c))));
    float cold = sstep(-.05f, -.6f, azp) * (1 - sstep(-2.3f, -2.9f, azp)); amb = mulv(amb, v3(mixf(1, .74f, cold), mixf(1, .96f, cold), mixf(1, 1.30f, cold))); V3 col = add(S, amb); if (rn > 0 && sig <= 0) col = mulv(add(mul(AMB_T, .5f/(4*PI)), mul(AMB_S, .22f/(4*PI))), v3(.80f, 1, 1.22f));
    float dark = 1 - .50f*sstep(.15f, .7f, st)*(1 - sstep(.25f, .85f, h)); col = mul(col, dark);       /* light starved storm bases */
    float w = T*(1-tr), ta = expf(-t*(.0105f)*expf(-alt*.32f)); V3 at = expv(mul(v3(.0045f,.0075f,.0125f), -t*expf(-alt*.16f)));
    L.x += col.x*w*at.x*ta; L.y += col.y*w*at.y*ta; L.z += col.z*w*at.z*ta; La += w*ta*at.y; Ta += w;
    if (st > .05f && sig > 0) for (int b = 0; b < 2; b++){ float dx = p.x-BOLT[b][0], dy = alt-BOLT[b][1], dz = p.z-BOLT[b][2], q = sqrtf(dx*dx+dy*dy+dz*dz), I = 3.2f/(q*q+.35f)*expf(-q*.42f); if (b) l2 += I*w*ta; else l1 += I*w*ta; }
    T *= tr; t += ds;
  }
  /* high cirrus, thin and streaked, lit from below the horizon's edge */
  if (d.y > .015f && T > .01f){
    float tc = HITALT(8.6f); V3 p = mul(d, tc); float wx = sinf(p.x/31 + p.z/47 + 1.3f) + .5f*sinf(p.z/19 - p.x/29), wz = sinf(p.x/37 - p.z/27 + .4f) + .5f*sinf(p.x/17 + p.z/33 + 2);
    float qx = p.x*.88f + p.z*.47f + wx*3, qz = -p.x*.47f + p.z*.88f + wz*2.4f;
    float a = volAt(&BASE, qx/150, .3f, qz/38), b = volAt(&BASE, qx/75, .6f, qz/9.f), e = volAt(&BASE, qx/34, .2f, qz/2.4f), e2 = volAt(&BASE, qx/16, .8f, qz/.8f), big = volAt(&BASE, p.x/170+.4f, .9f, p.z/170+.3f);
    float od = sstep(.34f, 1.05f, a*.50f + b*.27f + e*.15f + e2*.08f) * sstep(.30f, .95f, big) * .40f * sstep(.03f, .12f, d.y);
    float al = 1 - expf(-od); float mu = SUN.y + (p.x*SUN.x+p.z*SUN.z)/RE; V3 sc = mulv(trans(8.6f, mu), v3(1.02f, .82f, .95f)); float ph = .75f*hg(c, .72f) + .25f*hg(c, -.1f) + .055f; V3 col = add(mul(sc, ph*1.0f), mul(AMB_T, .30f/(4*PI)));
    float ta = expf(-tc*.0042f); L = add(L, mul(col, T*al*ta)); La += T*al*ta;
  }
  out[0] = L.x; out[1] = L.y; out[2] = L.z; out[3] = clampf(La, 0, 1); out[4] = l1; out[5] = l2;
}

int main(int argc, char **argv){
  int W = argc > 1 ? atoi(argv[1]) : 1024, H = argc > 2 ? atoi(argv[2]) : 192, SS = argc > 3 ? atoi(argv[3]) : 1; const char *fn = argc > 4 ? argv[4] : "clouds.raw";
  SUN = v3(sinf(SUNAZ)*cosf(SUNEL), sinf(SUNEL), cosf(SUNAZ)*cosf(SUNEL));
  #pragma omp parallel for
  for (int i = 0; i < TH; i++) for (int j = 0; j < TM; j++){ float a = i/(TH-1.f); TL[i][j] = transRay(a*a*ATM, muOf(j)); }
  buildMS();
  /* sky table: u = sqrt(azimuth from the sun / pi), v = sqrt(elevation / 90 deg) */
  enum { AU = 128, AV = 96 }; static float A[AV][AU][3];
  #pragma omp parallel for
  for (int j = 0; j < AV; j++) for (int i = 0; i < AU; i++){ float u = i/(AU-1.f), v = j/(AV-1.f), az = SUNAZ - u*u*PI, el = fmaxf(v*v*PI/2, .0006f); V3 s = skyL(v3(sinf(az)*cosf(el), sinf(el), cosf(az)*cosf(el)), 96); A[j][i][0] = s.x; A[j][i][1] = s.y; A[j][i][2] = s.z; }
  FILE *f = fopen("atmo.raw", "wb"); fwrite(A, sizeof A, 1, f); fclose(f);
  V3 up = v3(0,0,0), side = v3(0,0,0); float wu = 0, ws = 0; /* cosine weighted sky light, and the glow around the horizon under the sun */
  for (int j = 0; j < AV; j++) for (int i = 0; i < AU; i++){ float u = i/(AU-1.f), v = j/(AV-1.f), el = v*v*PI/2, da = 2*u*cosf(el)*2*v; V3 s = v3(A[j][i][0], A[j][i][1], A[j][i][2]); up = add(up, mul(s, da*sinf(el))); wu += da*sinf(el); if (u < .6f && v < .55f){ side = add(side, mul(s, da)); ws += da; } }
  up = mul(up, PI/wu); side = mul(side, 1/ws); V3 sun = trans(.02f, SUN.y);
  AMB_T = mulv(up, v3(2.0f, 2.25f, 2.7f)); AMB_B = mul(up, .30f); AMB_S = mulv(side, v3(2.7f, 2.0f, 1.9f));
  f = fopen("sun.txt", "w"); fprintf(f, "sun %g %g %g\nup %g %g %g\nside %g %g %g\n", sun.x, sun.y, sun.z, up.x, up.y, up.z, side.x, side.y, side.z); fclose(f);
  /* noise */
  BASE = volNew(128); DET = volNew(96);
  #pragma omp parallel for
  for (int k = 0; k < 128; k++) for (int j = 0; j < 128; j++) for (int i = 0; i < 128; i++){ float x = i/128.f, y = j/128.f, z = k/128.f, p = perlinFbm(x,y,z,4,6,1)*.5f+.5f, w = worley3(x,y,z,5,9)*.55f + worley3(x,y,z,11,10)*.30f + worley3(x,y,z,23,11)*.15f; BASE.d[((size_t)k*128+j)*128+i] = p*.52f + w*.62f; }
  #pragma omp parallel for
  for (int k = 0; k < 96; k++) for (int j = 0; j < 96; j++) for (int i = 0; i < 96; i++){ float x = i/96.f, y = j/96.f, z = k/96.f; DET.d[((size_t)k*96+j)*96+i] = worley3(x,y,z,4,21)*.55f + worley3(x,y,z,9,22)*.30f + worley3(x,y,z,19,23)*.15f; }
  stretch(&BASE, .01f, .99f); stretch(&DET, .01f, .99f);
  for (int i = 0; i < NS_; i++){ SX[i] = sinf(STORM[i].az*PI/180)*STORM[i].d; SZ[i] = cosf(STORM[i].az*PI/180)*STORM[i].d; }
  for (int i = 0; i < NH_; i++){ HX[i] = sinf(HEAP[i].az*PI/180)*HEAP[i].d; HZ[i] = cosf(HEAP[i].az*PI/180)*HEAP[i].d; }
  float bz[2][3] = { { -52, 23, 3.4f }, { -30, 56, 4.4f } }; for (int b = 0; b < 2; b++){ BOLT[b][0] = sinf(bz[b][0]*PI/180)*bz[b][1]; BOLT[b][1] = bz[b][2]; BOLT[b][2] = cosf(bz[b][0]*PI/180)*bz[b][1]; }
  float *img = malloc((size_t)W*H*6*sizeof(float)); int donerows = 0; double t0 = omp_get_wtime();
  #pragma omp parallel for schedule(dynamic, 2)
  for (int y = 0; y < H; y++){
    for (int x = 0; x < W; x++){
      float acc[6] = {0}, o[6];
      for (int s = 0; s < SS*SS; s++){
        float fx = (x + (s%SS + .5f)/SS)/W, fy = 1 - (y + (s/SS + .5f)/SS)/H, q = fx*2-1, az = PI*(.5f*q + .5f*q*q*q), el = (-.6f + 90.6f*(.3f*fy + .7f*fy*fy*fy))*PI/180;
        shade(v3(sinf(az)*cosf(el), sinf(el), cosf(az)*cosf(el)), x*SS + s%SS, y*SS + s/SS, o); for (int k = 0; k < 6; k++) acc[k] += o[k];
      }
      for (int k = 0; k < 6; k++) img[((size_t)y*W+x)*6+k] = acc[k]/(SS*SS);
    }
    #pragma omp atomic
    donerows++;
    if (donerows % (H/8) == 0) fprintf(stderr, "%d/%d rows %.0fs\n", donerows, H, omp_get_wtime()-t0);
  }
  f = fopen(fn, "wb"); fwrite(img, sizeof(float), (size_t)W*H*6, f); fclose(f); return 0;
}
