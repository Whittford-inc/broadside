/* Broadside shading baker: how much of the sky each vertex of a ship can see. The ship is drawn as a depth map from many
   directions and every vertex is tested against each. gcc -O3 -march=native -ffast-math -fopenmp ao.c -o ao -lm
   ./ao in.raw out.u8   in: float32 position, normal per vertex, three vertices per triangle, metres                    */
#include "noise.h"
#include <stdio.h>
#include <omp.h>
#define DIRS 420
#define RES 1536
int main(int argc, char **argv){
  FILE *f = fopen(argv[1], "rb"); fseek(f, 0, SEEK_END); long sz = ftell(f); rewind(f); float *g = malloc(sz); if (fread(g, 1, sz, f) != (size_t)sz) return 1; fclose(f); int n = sz / 24; double *vis = calloc(n, 8), *tot = calloc(n, 8), t0 = omp_get_wtime();
  float lo[3] = {1e9,1e9,1e9}, hi[3] = {-1e9,-1e9,-1e9}; for (int i = 0; i < n; i++) for (int k = 0; k < 3; k++){ lo[k] = fminf(lo[k], g[i*6+k]); hi[k] = fmaxf(hi[k], g[i*6+k]); }
  float c[3], R = 0; for (int k = 0; k < 3; k++) c[k] = (lo[k]+hi[k])*.5f; for (int i = 0; i < n; i++){ float x = g[i*6]-c[0], y = g[i*6+1]-c[1], z = g[i*6+2]-c[2]; R = fmaxf(R, sqrtf(x*x+y*y+z*z)); }
  #pragma omp parallel
  {
    float *zb = malloc(RES*RES*sizeof(float)), *pt = malloc(sizeof(float)*3*n); double *v = calloc(n, 8), *t = calloc(n, 8);
    #pragma omp for schedule(dynamic)
    for (int d = 0; d < DIRS; d++){
      float y = 1 - (d+.5f)/DIRS*1.36f, r = sqrtf(fmaxf(0, 1-y*y)), a = d*2.39996323f, D[3] = { r*cosf(a), y, r*sinf(a) }, wt = y > 0 ? .55f+.45f*y : .30f; /* below the horizon: light off the sea */
      float U[3] = { -D[2], 0, D[0] }, l = sqrtf(U[0]*U[0]+U[2]*U[2]); if (l < 1e-4f){ U[0] = 1; U[2] = 0; l = 1; } U[0] /= l; U[2] /= l; float W[3] = { D[1]*U[2]-D[2]*U[1], D[2]*U[0]-D[0]*U[2], D[0]*U[1]-D[1]*U[0] };
      /* fit the ship's extent in this view, so long hulls keep their resolution */
      float a0=1e9,a1=-1e9,b0=1e9,b1=-1e9; for (int i = 0; i < n; i++){ float x = g[i*6]-c[0], yy = g[i*6+1]-c[1], z = g[i*6+2]-c[2]; float p = x*U[0]+yy*U[1]+z*U[2], q = x*W[0]+yy*W[1]+z*W[2], s = x*D[0]+yy*D[1]+z*D[2]; pt[i*3]=p; pt[i*3+1]=q; pt[i*3+2]=s; a0=fminf(a0,p); a1=fmaxf(a1,p); b0=fminf(b0,q); b1=fmaxf(b1,q); }
      float sx = (RES-4)/(a1-a0), sy = (RES-4)/(b1-b0); for (int i = 0; i < n; i++){ pt[i*3] = (pt[i*3]-a0)*sx+2; pt[i*3+1] = (pt[i*3+1]-b0)*sy+2; } for (int i = 0; i < RES*RES; i++) zb[i] = -1e9f;
      for (int i = 0; i + 2 < n; i += 3){ float *A = pt+i*3, *B = A+3, *C = A+6; float mnx = fminf(A[0],fminf(B[0],C[0])), mxx = fmaxf(A[0],fmaxf(B[0],C[0])), mny = fminf(A[1],fminf(B[1],C[1])), mxy = fmaxf(A[1],fmaxf(B[1],C[1])); int x0 = (int)ceilf(mnx-.5f), x1 = (int)floorf(mxx-.5f), y0 = (int)ceilf(mny-.5f), y1 = (int)floorf(mxy-.5f); if (x0 > x1 || y0 > y1) continue;
        float ar = (B[0]-A[0])*(C[1]-A[1])-(B[1]-A[1])*(C[0]-A[0]); if (fabsf(ar) < 1e-9f) continue; float ia = 1/ar; for (int yy = y0; yy <= y1; yy++) for (int xx = x0; xx <= x1; xx++){ float px = xx+.5f, py = yy+.5f, w1 = ((px-A[0])*(C[1]-A[1])-(py-A[1])*(C[0]-A[0]))*ia, w2 = ((B[0]-A[0])*(py-A[1])-(B[1]-A[1])*(px-A[0]))*ia; if (w1 < 0 || w2 < 0 || w1+w2 > 1) continue; float s = A[2]+(B[2]-A[2])*w1+(C[2]-A[2])*w2; float *q = zb+yy*RES+xx; if (s > *q) *q = s; } }
      for (int i = 0; i < n; i++){ float *q = g+i*6, nd = q[3]*D[0]+q[4]*D[1]+q[5]*D[2]; if (nd <= .02f) continue;
        /* step a little into the triangle and off its surface before testing */
        int tr = i/3*3; float e = .18f, X = pt[i*3]*(1-e)+(pt[tr*3]+pt[tr*3+3]+pt[tr*3+6])/3*e, Y = pt[i*3+1]*(1-e)+(pt[tr*3+1]+pt[tr*3+4]+pt[tr*3+7])/3*e, Z = pt[i*3+2]*(1-e)+(pt[tr*3+2]+pt[tr*3+5]+pt[tr*3+8])/3*e; float off = .10f; X += (q[3]*U[0]+q[4]*U[1]+q[5]*U[2])*off*sx; Y += (q[3]*W[0]+q[4]*W[1]+q[5]*W[2])*off*sy; Z += nd*off;
        int xx = (int)X, yy = (int)Y; float w = nd*wt; t[i] += w; if (xx < 0 || yy < 0 || xx >= RES || yy >= RES){ v[i] += w; continue; } float zz = zb[yy*RES+xx], bias = .16f + .5f*(1/sx+1/sy)*sqrtf(fmaxf(0,1-nd*nd))/fmaxf(nd,.12f); if (zz < Z + bias) v[i] += w; }
    }
    #pragma omp critical
    for (int i = 0; i < n; i++){ vis[i] += v[i]; tot[i] += t[i]; }
  }
  unsigned char *o = malloc(n); double m = 0; for (int i = 0; i < n; i++){ float a = tot[i] > 0 ? vis[i]/tot[i] : 1; a = powf(a, 1.12f); a = .05f+.95f*a; o[i] = (unsigned char)(clampf(a,0,1)*255+.5f); m += o[i]; }
  f = fopen(argv[2], "wb"); fwrite(o, 1, n, f); fclose(f); fprintf(stderr, "%s %d vertices, mean %.2f, %.0fs\n", argv[1], n, m/n/255, omp_get_wtime()-t0); return 0;
}
