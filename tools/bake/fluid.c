/* Broadside fire and smoke: a small 3D gas solver (staggered grid, MacCormack advection, vorticity confinement) whose
   frames are ray-marched into flipbooks. gcc -O3 -march=native -ffast-math -fopenmp fluid.c -o fluid -lm
   ./fluid kind out.raw [frames size]   kind 0 explosion, 1 smoke puff, 2 burning fire (loops), 3 gun flash and powder smoke
   Output per pixel: light from the right, light from the sky, fire, opacity (all premultiplied).                */
#include "noise.h"
#include <stdio.h>
#include <omp.h>
static int X, Y, Z; static size_t N;
#define I(i,j,k) ((size_t)(k)*Y*X + (size_t)(j)*X + (i))
typedef float *F;
static F u, v, w, u0, v0, w0, T, D, S, tmp, tmp2, p, dv, cx, cy, cz, cm;
static F nf(void){ return calloc(N, sizeof(float)); }
static inline float smp(const float *f, float x, float y, float z){
  x = clampf(x, 0, X-1.001f); y = clampf(y, 0, Y-1.001f); z = clampf(z, 0, Z-1.001f); int i = (int)x, j = (int)y, k = (int)z; x -= i; y -= j; z -= k; const float *a = f + I(i,j,k), *b = a + X, *c = a + (size_t)X*Y, *d = c + X;
  return mixf(mixf(mixf(a[0],a[1],x),mixf(b[0],b[1],x),y), mixf(mixf(c[0],c[1],x),mixf(d[0],d[1],x),y), z);
}
/* velocities live on cell faces: u at i-1/2, v at j-1/2, w at k-1/2 */
static inline void vel(float x, float y, float z, float *a, float *b, float *c){ *a = smp(u, x+.5f, y, z); *b = smp(v, x, y+.5f, z); *c = smp(w, x, y, z+.5f); }
#define EACH _Pragma("omp parallel for schedule(static)") for (int k = 0; k < Z; k++) for (int j = 0; j < Y; j++) for (int i = 0; i < X; i++)
static void advV(float dt){
  EACH { float a,b,c,d,e,f; size_t q = I(i,j,k);
    vel(i-.5f,j,k,&a,&b,&c); vel(i-.5f-.5f*dt*a,j-.5f*dt*b,k-.5f*dt*c,&d,&e,&f); u0[q] = smp(u, i-dt*d, j-dt*e, k-dt*f);
    vel(i,j-.5f,k,&a,&b,&c); vel(i-.5f*dt*a,j-.5f-.5f*dt*b,k-.5f*dt*c,&d,&e,&f); v0[q] = smp(v, i-dt*d, j-dt*e, k-dt*f);
    vel(i,j,k-.5f,&a,&b,&c); vel(i-.5f*dt*a,j-.5f*dt*b,k-.5f-.5f*dt*c,&d,&e,&f); w0[q] = smp(w, i-dt*d, j-dt*e, k-dt*f); }
  F t; t=u;u=u0;u0=t; t=v;v=v0;v0=t; t=w;w=w0;w0=t;
}
static void advS(F *f, float dt){ /* MacCormack, clamped */
  F s = *f;
  EACH { float a,b,c,d,e,g; vel(i,j,k,&a,&b,&c); vel(i-.5f*dt*a,j-.5f*dt*b,k-.5f*dt*c,&d,&e,&g); tmp[I(i,j,k)] = smp(s, i-dt*d, j-dt*e, k-dt*g); }
  EACH { float a,b,c,d,e,g; size_t q = I(i,j,k); vel(i,j,k,&a,&b,&c); vel(i-.5f*dt*a,j-.5f*dt*b,k-.5f*dt*c,&d,&e,&g); float bk = smp(tmp, i+dt*d, j+dt*e, k+dt*g), r = tmp[q] + .5f*(s[q]-bk);
    float px = clampf(i-dt*d,0,X-1.001f), py = clampf(j-dt*e,0,Y-1.001f), pz = clampf(k-dt*g,0,Z-1.001f); const float *m = s + I((int)px,(int)py,(int)pz); size_t A = X, B = (size_t)X*Y; float lo = 1e9f, hi = -1e9f; size_t of[8] = {0,1,A,A+1,B,B+1,B+A,B+A+1}; for (int o = 0; o < 8; o++){ float vv = m[of[o]]; lo = fminf(lo,vv); hi = fmaxf(hi,vv); }
    tmp2[q] = clampf(r, lo, hi); }
  *f = tmp2; tmp2 = s;
}
static int walls = 0; /* fire burns in still air: no draught through the sides */
static void project(int it){
  EACH { size_t q = I(i,j,k); float r = (i+1<X ? u[q+1] : u[q]), t = (j+1<Y ? v[q+X] : v[q]), b = (k+1<Z ? w[q+(size_t)X*Y] : w[q]); dv[q] = r-u[q] + t-(j ? v[q] : 0) + b-w[q] - S[q]; }
  size_t P = (size_t)X*Y; const float om = walls ? 1.72f : 1.86f;
  for (int n = 0; n < it; n++) for (int col = 0; col < 2; col++){
    #pragma omp parallel for schedule(static)
    for (int k = 0; k < Z; k++) for (int j = 0; j < Y; j++) for (int i = (j+k+col)&1; i < X; i += 2){ size_t q = I(i,j,k); float s = (i ? p[q-1] : 0) + (i+1<X ? p[q+1] : 0) + (j+1<Y ? p[q+X] : 0) + (k ? p[q-P] : 0) + (k+1<Z ? p[q+P] : 0), d = 6; if (j) s += p[q-X]; else d -= 1; if (i+1 == X) d -= 1; if (j+1 == Y) d -= 1; if (k+1 == Z) d -= 1; if (walls){ if (!i) d -= 1; if (!k) d -= 1; } /* far faces simply carry the flow out */ p[q] += om*((s - dv[q])/d - p[q]); }
  }
  EACH { size_t q = I(i,j,k); if (i) u[q] -= p[q] - p[q-1]; else if (walls) u[q] = 0; else u[q] -= p[q]; if (j) v[q] -= p[q] - p[q-X]; else v[q] = 0; if (k) w[q] -= p[q] - p[q-P]; else if (walls) w[q] = 0; else w[q] -= p[q]; }
}
static void confine(float eps, float dt){
  size_t P = (size_t)X*Y;
  #pragma omp parallel for
  for (int k = 1; k < Z-1; k++) for (int j = 1; j < Y-1; j++) for (int i = 1; i < X-1; i++){ size_t q = I(i,j,k);
    #define CU(o) (.5f*(u[q+(o)]+u[q+(o)+1]))
    #define CV(o) (.5f*(v[q+(o)]+v[q+(o)+X]))
    #define CW(o) (.5f*(w[q+(o)]+w[(q+(o)+P)<N?(q+(o)+P):q]))
    cx[q] = .5f*((CW((long)X)-CW(-(long)X))-(CV((long)P)-CV(-(long)P))); cy[q] = .5f*((CU((long)P)-CU(-(long)P))-(CW(1)-CW(-1))); cz[q] = .5f*((CV(1)-CV(-1))-(CU((long)X)-CU(-(long)X))); cm[q] = sqrtf(cx[q]*cx[q]+cy[q]*cy[q]+cz[q]*cz[q]); }
  #pragma omp parallel for
  for (int k = 2; k < Z-2; k++) for (int j = 2; j < Y-2; j++) for (int i = 2; i < X-2; i++){ size_t q = I(i,j,k); float a = cm[q+1]-cm[q-1], b = cm[q+X]-cm[q-X], c = cm[q+P]-cm[q-P], l = eps*dt/(sqrtf(a*a+b*b+c*c)+1e-3f)*fminf(1, .7f/(cm[q]+1e-4f)); a*=l; b*=l; c*=l; u[q] += b*cz[q]-c*cy[q]; v[q] += c*cx[q]-a*cz[q]; w[q] += a*cy[q]-b*cx[q]; }
}
static Vol NU, NV, NW;
static void buildTurb(void){ /* divergence-free noise that keeps the smoke churning at small scales */
  int n = 64; Vol a = volNew(n), b = volNew(n), c = volNew(n); NU = volNew(n); NV = volNew(n); NW = volNew(n);
  _Pragma("omp parallel for") for (int k = 0; k < n; k++) for (int j = 0; j < n; j++) for (int i = 0; i < n; i++){ size_t q = ((size_t)k*n+j)*n+i; float x = i/64.f, y = j/64.f, z = k/64.f; a.d[q] = perlinFbm(x,y,z,7,3,41); b.d[q] = perlinFbm(x,y,z,7,3,52); c.d[q] = perlinFbm(x,y,z,7,3,63); }
  #define AT(v,i,j,k) v.d[((size_t)imod(k,n)*n+imod(j,n))*n+imod(i,n)]
  for (int k = 0; k < n; k++) for (int j = 0; j < n; j++) for (int i = 0; i < n; i++){ size_t q = ((size_t)k*n+j)*n+i; NU.d[q] = 6*((AT(c,i,j+1,k)-AT(c,i,j-1,k))-(AT(b,i,j,k+1)-AT(b,i,j,k-1))); NV.d[q] = 6*((AT(a,i,j,k+1)-AT(a,i,j,k-1))-(AT(c,i+1,j,k)-AT(c,i-1,j,k))); NW.d[q] = 6*((AT(b,i+1,j,k)-AT(b,i-1,j,k))-(AT(a,i,j+1,k)-AT(a,i,j-1,k))); }
}
static void turb(float amp, float dt, float tm){
  EACH { size_t q = I(i,j,k); float m = clampf(D[q]*1.4f + T[q]*1.2f, 0, 1); if (m < .02f) continue; float x = i/64.f + tm*.011f, y = j/64.f - tm*.017f, z = k/64.f; m *= amp*dt;
    u[q] += m*(volAt(&NU,x,y,z) + .6f*volAt(&NU,x*2.3f,y*2.3f,z*2.3f)); v[q] += m*(volAt(&NV,x,y,z) + .6f*volAt(&NV,x*2.3f,y*2.3f,z*2.3f)); w[q] += m*(volAt(&NW,x,y,z) + .6f*volAt(&NW,x*2.3f,y*2.3f,z*2.3f)); }
}
static F Lk, La; static int hx, hy, hz;
static inline float hs(const float *f, float x, float y, float z){ x = clampf(x*.5f-.25f,0,hx-1.001f); y = clampf(y*.5f-.25f,0,hy-1.001f); z = clampf(z*.5f-.25f,0,hz-1.001f); int i=(int)x,j=(int)y,k=(int)z; x-=i;y-=j;z-=k; const float *a=f+((size_t)k*hy+j)*hx+i,*b=a+hx,*c=a+(size_t)hx*hy,*d=c+hx; return mixf(mixf(mixf(a[0],a[1],x),mixf(b[0],b[1],x),y),mixf(mixf(c[0],c[1],x),mixf(d[0],d[1],x),y),z); }
static void render(float *out, int W, int H, float sig, float emi, float hot){
  float lx = .88f, ly = .34f, lz = .33f;
  #pragma omp parallel for
  for (int k = 0; k < hz; k++) for (int j = 0; j < hy; j++) for (int i = 0; i < hx; i++){ float x = i*2+.5f, y = j*2+.5f, z = k*2+.5f, t = 0, up = 0, st = 1.5f, d = 1; for (int s = 0; s < 22; s++){ t += smp(D, x+lx*d, y+ly*d, z+lz*d)*st; d += st; st *= 1.13f; if (x+lx*d >= X || y+ly*d >= Y) break; }
    static const float dr[5][3] = { {0,1,0}, {.7f,.6f,.3f}, {-.7f,.6f,-.3f}, {.2f,.6f,-.75f}, {-.2f,.55f,.8f} }; for (int q = 0; q < 5; q++){ float a = 0; for (float e = 2; e < 34; e *= 1.6f) a += smp(D, x+dr[q][0]*e, y+dr[q][1]*e, z+dr[q][2]*e)*e*.5f; up += expf(-a*sig*.42f); }
    size_t q = ((size_t)k*hy+j)*hx+i; t *= sig; Lk[q] = .62f*expf(-t) + .26f*expf(-t*.32f) + .12f*expf(-t*.1f); La[q] = up/5*.86f + .14f; }
  float sc = X/(float)W*1.0f;
  #pragma omp parallel for schedule(dynamic, 4)
  for (int py = 0; py < H; py++) for (int px = 0; px < W; px++){
    float x = (px+.5f)*sc-.5f, y = (H-1-py+.5f)*sc-.5f, tr = 1, r = 0, g = 0, b = 0;
    for (float z = Z-1; z > 0 && tr > .004f; z -= .75f){
      float d = smp(D, x, y, z), te = smp(T, x, y, z); if (d < .002f && te < hot) continue; float a = 1-expf(-d*sig*.75f), e = clampf((te-hot)/(1-hot),0,1.6f);
      r += tr*a*hs(Lk,x,y,z); g += tr*a*hs(La,x,y,z); b += tr*e*e*emi*.75f; tr *= 1-a; tr *= expf(-e*e*emi*.10f);
    }
    float *o = out + ((size_t)py*W+px)*4; o[0] = r; o[1] = g; o[2] = b; o[3] = 1-tr;
  }
}
/* a shell's splash: a million droplets thrown up in a ragged column with a crown round its foot, falling back as spray */
typedef struct { float x, y, z, u, v, w, k, t, m; } Drop;
static void splash(float *img, int W, int H, int FR){
  int n = 1500000; Drop *d = malloc(sizeof(Drop)*(size_t)n); float cell = 25.f/X, c = X*cell*.5f;
  for (int i = 0; i < n; i++){ 
    #define RN(k) rnd01(hash3(i, k, 17*k+3, 900+k))
    float a = RN(1)*6.2832f, r = powf(RN(2), .7f), q = RN(3), e = RN(4), g = RN(5); float ca = cosf(a), sa = sinf(a), f1 = perlinFbm(ca*.35f+.5f, sa*.35f+.5f, r*.4f, 6, 4, 3), f2 = perlinFbm(ca*.45f+.5f, q*.35f, sa*.45f+.5f, 9, 4, 8);
    Drop *p = d+i; p->t = powf(RN(6), 1.6f)*.60f; p->x = c+ca*r*1.9f; p->z = c+sa*r*1.9f; p->y = 0; p->m = .55f+.9f*e;
    if (g < .74f){ float f3 = perlinFbm(ca*.45f+.5f, sa*.45f+.5f, q*.6f+p->t*.4f, 13, 4, 21), v = (24.5f*(1-.55f*r*r)*(1+1.6f*f1+1.0f*f3)*(.26f+.74f*powf(q,.62f)))*(1-p->t*.65f); p->v = v; float l = (.35f+2.5f*r*r+1.6f*fabsf(f2))*(.4f+e); p->u = ca*l+f2*3.0f+(RN(8)-.5f)*1.5f; p->w = sa*l-f3*3.0f+(RN(9)-.5f)*1.5f; p->k = .06f+.85f*powf(RN(7), 3.f); }
    else if (g < .92f){ float s = 5.f+9.f*q; p->u = ca*s*(1+f1); p->w = sa*s*(1+f1); p->v = (5.f+9.f*e)*(1+1.2f*f2); p->t *= .5f; p->k = .15f+1.1f*e; }
    else { float s = 2.f+7.f*q; p->u = ca*s; p->w = sa*s; p->v = 3.f+16.f*e*(1-r); p->k = 1.8f+2.f*q; p->m *= 1.5f; } }
  float dtf = 5.4f/FR;
  for (int f = 0; f < FR; f++){
    memset(D, 0, N*sizeof(float)); memset(T, 0, N*sizeof(float)); float tm = f*dtf;
    for (int s = 0; s < 4; s++){ float dt = dtf/4; _Pragma("omp parallel for") for (int i = 0; i < n; i++){ Drop *p = d+i; if (p->t > tm+s*dt || p->y < -.5f) continue; float k = p->k*dt; p->u += (1.1f-p->u)*k; p->v += (-.6f*p->k*1.2f-p->v)*k*.6f - (p->k > 1.5f ? 1.2f : 9.81f)*dt; p->w += (.3f-p->w)*k; p->x += p->u*dt; p->y += p->v*dt; p->z += p->w*dt; } }
    float life = tm < 3.6f ? 1 : 1-(tm-3.6f)/1.9f;
    for (int i = 0; i < n; i++){ Drop *p = d+i; if (p->t > tm || p->y < 0) continue; float x = p->x/cell-.5f, y = p->y/cell-.5f, z = p->z/cell-.5f; int a = (int)floorf(x), b = (int)floorf(y), e = (int)floorf(z); if (a < 0 || b < 0 || e < 0 || a >= X-1 || b >= Y-1 || e >= Z-1) continue; x -= a; y -= b; z -= e; float m = p->m*.095f*life/(1+.10f*tm*p->k); float *q = D+I(a,b,e); size_t A = X, B = (size_t)X*Y; q[0]+=m*(1-x)*(1-y)*(1-z); q[1]+=m*x*(1-y)*(1-z); q[A]+=m*(1-x)*y*(1-z); q[A+1]+=m*x*y*(1-z); q[B]+=m*(1-x)*(1-y)*z; q[B+1]+=m*x*(1-y)*z; q[B+A]+=m*(1-x)*y*z; q[B+A+1]+=m*x*y*z; }
    render(img+(size_t)W*H*4*f, W, H, .20f, 0, 9);
  }
}
/* standing flames: hot gas shaped by swirling noise that streams upward; everything repeats exactly after FR frames */
static void flames(float *img, int W, int H, int FR){
  Vol A = volNew(96), B = volNew(96);
  _Pragma("omp parallel for") for (int k = 0; k < 96; k++) for (int j = 0; j < 96; j++) for (int i = 0; i < 96; i++){ size_t q = ((size_t)k*96+j)*96+i; float x = i/96.f, y = j/96.f, z = k/96.f; A.d[q] = perlinFbm(x,y,z,4,5,71); float w = 0, a = .6f; int n = 5; for (int o = 0; o < 3; o++){ w += a*fabsf(perlin3(x*n,y*n,z*n,n,80+o)); a *= .5f; n *= 2; } B.d[q] = w; }
  stretch(&A, .01f, .99f); stretch(&B, .01f, .98f);
  for (int f = 0; f < FR; f++){ float t = f/(float)FR;
    EACH { size_t q = I(i,j,k); float px = (i+.5f)/X*2-1, py = (j+.5f)/X*2, pz = (k+.5f)/Z*2-1, h = py/3.3f, am = .05f+.34f*sstep(0,.9f,h);
      float ux = volAt(&NU, px*.30f+.5f, py*.26f-t, pz*.30f+.5f)*.16f + volAt(&NU, px*.75f, py*.6f-2*t, pz*.75f)*.055f, uz = volAt(&NW, px*.30f+.5f, py*.26f-t, pz*.30f+.5f)*.16f + volAt(&NW, px*.75f, py*.6f-2*t, pz*.75f)*.055f, uy = volAt(&NV, px*.4f, py*.3f-t, pz*.4f)*.10f;
      float x = px+ux*am*3, z = pz+uz*am*3, y = py+uy*am*2, r = sqrtf(x*x+z*z), hot = volAt(&A, x*.34f+.5f, y*.23f-t, z*.34f+.5f), str = volAt(&B, x*.42f+.2f, y*.24f-2*t, z*.42f+.7f), lob = volAt(&A, x*.55f+.1f, y*.36f-2*t, z*.55f+.3f);
      float tall = .30f+1.05f*volAt(&A, px*.22f+.5f, .3f-t, pz*.22f+.5f), R = .60f*powf(clampf(1-h/fmaxf(tall,.05f)*.92f,0,1), .72f)*(1-.25f*sstep(.0f,.10f,.10f-h)), core = 1-r/fmaxf(R,.02f);
      float e = core*1.15f + (hot-.5f)*1.5f*(.35f+h*1.6f) + (lob-.5f)*.9f - (1-str)*.62f*(.35f+h) ; e = R < .03f ? 0 : clampf(e,0,1.1f); e *= sstep(0,.05f,h+.03f);
      T[q] = .20f+e*.95f*(1-.35f*h); if (e <= 0) T[q] = 0; D[q] = clampf(core*.8f+(lob-.35f)*.8f,0,1)*.10f*sstep(.05f,.5f,h)*(1-sstep(.55f,.98f,h))*(h < tall*1.35f ? 1 : 0); }
    render(img+(size_t)W*H*4*f, W, H, .10f, .026f, .20f);
  }
}
static inline float bump(float a, float b, float c, int k){ return perlinFbm(a, b, c, 5, 4, k); }
int main(int argc, char **argv){
  int kind = atoi(argv[1]), FR = argc > 3 ? atoi(argv[3]) : 64, W = argc > 4 ? atoi(argv[4]) : 256;
  X = Z = kind == 2 ? 96 : 128; Y = kind == 2 ? 192 : kind == 0 ? 160 : 128; if (kind == 3) Y = 96; if (kind == 4) Y = 256; int H = W*Y/X; N = (size_t)X*Y*Z;
  F *all[] = { &u,&v,&w,&u0,&v0,&w0,&T,&D,&S,&tmp,&tmp2,&p,&dv,&cx,&cy,&cz,&cm }; for (int i = 0; i < 17; i++) *all[i] = nf(); hx = X/2; hy = Y/2; hz = Z/2; Lk = malloc(sizeof(float)*hx*hy*hz); La = malloc(sizeof(float)*hx*hy*hz);
  buildTurb(); float *img = malloc(sizeof(float)*(size_t)W*H*4*FR); int f = 0; double t0 = omp_get_wtime(); float c = X/2.f;
  if (kind == 4){ splash(img, W, H, FR); FILE *o = fopen(argv[2], "wb"); fwrite(img, sizeof(float), (size_t)W*H*4*FR, o); fclose(o); fprintf(stderr, "splash %d x %d %.0fs\n", W, H, omp_get_wtime()-t0); return 0; }
  if (kind == 2){ flames(img, W, H, FR); FILE *o = fopen(argv[2], "wb"); fwrite(img, sizeof(float), (size_t)W*H*4*FR, o); fclose(o); fprintf(stderr, "flames %d x %d %.0fs\n", W, H, omp_get_wtime()-t0); return 0; }
  walls = 0; int warm = kind == 2 ? 70 : 0, total = FR + warm; float jets[9][4]; for (int q = 0; q < 9; q++){ uint32_t h = hash3(q,3,7,5+kind); float a = rnd01(h)*6.283f, e = .25f+rnd01(h*31u+1)*1.05f; jets[q][0] = cosf(a)*cosf(e); jets[q][1] = sinf(e); jets[q][2] = sinf(a)*cosf(e); jets[q][3] = .7f+rnd01(h*77u+5)*.7f; }
  for (int n = 0; n < total; n++){
    int sub = kind == 0 ? (n < 14 ? 4 : 2) : 2; float dt = kind == 0 ? (n < 14 ? .30f : .85f) : kind == 1 ? .9f : kind == 3 ? .55f : .55f;
    for (int s = 0; s < sub; s++){
      float tm = n + s/(float)sub; memset(S, 0, N*sizeof(float));
      if (kind == 0 && tm < 7){ /* the burst: hot gas pushed out of a ragged core, with a few faster jets */
        float gr = 9 + tm*2.6f;
        EACH { float dx = i-c, dy = j-13.f, dz = k-c, r = sqrtf(dx*dx+dy*dy+dz*dz); if (r > gr*2.4f) continue; float nn = bump(i/64.f, j/64.f, k/64.f + tm*.03f, 3), q = r/(gr*(1+nn*1.3f)); size_t id = I(i,j,k); if (q < 1){ float m = 1-q*q; T[id] = fmaxf(T[id], .95f+.5f*m); D[id] = fmaxf(D[id], .75f*m+.25f); S[id] = (tm < 4 ? .95f : .28f)*m*(1+nn); }
          for (int a = 0; a < 9 && tm < 3.5f; a++){ float l = (dx*jets[a][0]+dy*jets[a][1]+dz*jets[a][2]); if (l < 2 || l > 15) continue; float ox = dx-l*jets[a][0], oy = dy-l*jets[a][1], oz = dz-l*jets[a][2]; if (ox*ox+oy*oy+oz*oz < 5+l*.35f){ float vv = 14.f*jets[a][3]; u[id] = jets[a][0]*vv; v[id] = jets[a][1]*vv; w[id] = jets[a][2]*vv; T[id] = fmaxf(T[id], 1.15f); D[id] = fmaxf(D[id], .8f); } } }
      } else if (kind == 1 && n == 0 && s == 0){
        EACH { float dx = i-c, dy = j-44.f, dz = k-c, r = sqrtf(dx*dx+dy*dy*1.1f+dz*dz), nn = bump(i/70.f, j/70.f, k/70.f, 3), q = r/(20.f*(1+nn*1.6f)); size_t id = I(i,j,k); if (q < 1.15f){ float m = sstep(1.15f, .35f, q); D[id] = m*(1.05f+nn*.9f); T[id] = .52f*m; v[id] = 1.5f*m; u[id] = nn*2.4f*m; w[id] = bump(k/60.f, i/60.f, j/60.f, 9)*2.4f*m; } }
      } else if (kind == 2){
        EACH { if (j > 16) continue; float dx = i-c, dz = k-c, r = sqrtf(dx*dx+dz*dz+j*j*1.9f), nn = bump(i/40.f, tm*.035f, k/40.f, 3)+.5f*bump(i/19.f, tm*.07f, k/19.f, 5), q = r/(17.f*(1+nn*1.7f)); size_t id = I(i,j,k); if (q < 1){ float m = 1-q*q; T[id] = fmaxf(T[id], (1.05f+nn*.6f)*sstep(0,.4f,m)); D[id] = fmaxf(D[id], .16f*m); v[id] += .10f*m; u[id] *= .97f; w[id] *= .97f; } }
      } else if (kind == 3 && tm < 5){ /* a muzzle blast travelling to the right */
        float gr = 9.5f; EACH { float dx = i-14.f-tm*3.f, dy = j-Y*.42f, dz = k-c, r = sqrtf(dx*dx*.35f+dy*dy+dz*dz), nn = bump(i/50.f, j/50.f, k/50.f+tm*.05f, 3), q = r/(gr*(1+nn*1.4f)); size_t id = I(i,j,k); if (q < 1){ float m = 1-q*q; T[id] = fmaxf(T[id], tm < 3 ? 1.25f*m+.4f : .5f*m); D[id] = fmaxf(D[id], .95f*m); u[id] = (24.f-tm*3.2f)*m*(1+nn*.8f); S[id] = .42f*m; v[id] += nn*7; w[id] += bump(k/40.f, i/40.f, tm*.2f, 8)*5; } }
      }
      float bu = kind == 0 ? .150f : kind == 1 ? .020f : kind == 2 ? .120f : .035f;
      #pragma omp parallel for
      for (int k = 0; k < Z; k++) for (int j = 1; j < Y; j++) for (int i = 0; i < X; i++){ size_t q = I(i,j,k); v[q] += dt*bu*(.5f*(T[q]+T[q-X]) - .05f*(D[q]+D[q-X])); }
      turb(kind == 0 ? (n < 24 ? .34f : .16f) : kind == 1 ? .016f : kind == 2 ? .014f : .22f, dt, tm); confine(kind == 2 ? .11f : kind == 0 ? .40f : .34f, dt); advV(dt); if (!(kind == 0 && n < 4)) for (size_t q = 0; q < N; q += X*Y) ; project(kind == 0 && n < 8 ? 60 : kind == 2 ? 70 : 34); advS(&T, dt); advS(&D, dt);
      float cool = kind == 0 ? (n < 6 ? .012f : .040f) : kind == 2 ? .0f : kind == 3 ? .13f : .004f, burn = kind == 0 ? .055f : kind == 2 ? .010f : 0, fade = kind == 0 ? .0035f : kind == 1 ? .0075f : kind == 2 ? .030f : .016f;
      EACH { size_t q = I(i,j,k); float t = T[q]; D[q] += dt*burn*clampf(t-.25f,0,1); t -= dt*cool*(.35f+2.2f*t*t); if (kind == 2) t -= dt*.0150f*(1+.8f*(1-clampf(D[q]*8,0,1))); T[q] = t < 0 ? 0 : t; D[q] *= 1-dt*fade; float dm = kind == 1 ? .992f : kind == 3 ? .9985f : kind == 0 ? (n < 12 ? .9995f : .975f) : .9995f; u[q] *= dm; v[q] *= dm; w[q] *= dm;
        int m = i < j ? i : j; int e = i < X-1-i ? i : X-1-i, e2 = k < Z-1-k ? k : Z-1-k, e3 = Y-1-j; (void)m; e = e < e2 ? e : e2; e = e < e3 ? e : e3; u[q] = clampf(u[q], -14, 14); v[q] = clampf(v[q], -14, 14); w[q] = clampf(w[q], -14, 14); if (e < 5){ float g = 1-(5-e)*.03f; u[q] *= g; v[q] *= g; w[q] *= g; } if (e < 7){ float g = 1-(7-e)/7.f*.16f; D[q] *= g; T[q] *= g; } }
    }
    if (n >= warm){ render(img + (size_t)W*H*4*f, W, H, kind == 0 ? .17f : kind == 1 ? .135f : kind == 2 ? .12f : .13f, kind == 2 ? .050f : kind == 3 ? .16f : .085f, kind == 2 ? .20f : .26f); f++; }
    if (n % 16 == 15) fprintf(stderr, "frame %d %.0fs\n", n+1, omp_get_wtime()-t0);
  }
  FILE *o = fopen(argv[2], "wb"); fwrite(img, sizeof(float), (size_t)W*H*4*FR, o); fclose(o); fprintf(stderr, "%d frames %d x %d\n", FR, W, H); return 0;
}
