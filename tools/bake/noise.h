/* Tileable noise volumes shared by the texture bakers. */
#ifndef NOISE_H
#define NOISE_H
#include <math.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>

static inline float clampf(float x, float a, float b){ return x < a ? a : x > b ? b : x; }
static inline float mixf(float a, float b, float t){ return a + (b - a) * t; }
static inline float sstep(float a, float b, float x){ float t = clampf((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
static inline float remapf(float x, float a, float b, float c, float d){ return c + (x - a) / (b - a) * (d - c); }

static inline uint32_t hash3(int x, int y, int z, uint32_t s){
  uint32_t h = (uint32_t)x * 374761393u + (uint32_t)y * 668265263u + (uint32_t)z * 2147483647u + s * 1274126177u;
  h = (h ^ (h >> 13)) * 1274126177u; h ^= h >> 16; h *= 2246822519u; h ^= h >> 13; return h;
}
static inline float rnd01(uint32_t h){ return (h & 0xffffff) / 16777216.0f; }
static inline int imod(int a, int n){ a %= n; return a < 0 ? a + n : a; }

/* gradient noise, period per axis = n cells */
static inline float grad3(uint32_t h, float x, float y, float z){
  h &= 15; float u = h < 8 ? x : y, v = h < 4 ? y : (h == 12 || h == 14) ? x : z;
  return ((h & 1) ? -u : u) + ((h & 2) ? -v : v);
}
static float perlin3(float x, float y, float z, int n, uint32_t s){
  int X = (int)floorf(x), Y = (int)floorf(y), Z = (int)floorf(z); x -= X; y -= Y; z -= Z;
  float u = x*x*x*(x*(x*6-15)+10), v = y*y*y*(y*(y*6-15)+10), w = z*z*z*(z*(z*6-15)+10);
  int x0 = imod(X,n), x1 = imod(X+1,n), y0 = imod(Y,n), y1 = imod(Y+1,n), z0 = imod(Z,n), z1 = imod(Z+1,n);
  #define G(a,b,c,dx,dy,dz) grad3(hash3(a,b,c,s), x-dx, y-dy, z-dz)
  float r = mixf(mixf(mixf(G(x0,y0,z0,0,0,0),G(x1,y0,z0,1,0,0),u), mixf(G(x0,y1,z0,0,1,0),G(x1,y1,z0,1,1,0),u), v),
                 mixf(mixf(G(x0,y0,z1,0,0,1),G(x1,y0,z1,1,0,1),u), mixf(G(x0,y1,z1,0,1,1),G(x1,y1,z1,1,1,1),u), v), w);
  #undef G
  return r; /* about -1..1 */
}
static float perlinFbm(float x, float y, float z, int n, int oct, uint32_t s){
  float a = 1, r = 0, t = 0; for (int o = 0; o < oct; o++){ r += a * perlin3(x*n, y*n, z*n, n, s + o); t += a; a *= .5f; n *= 2; } return r / t;
}
/* inverted cellular noise: 1 at a feature point, falling to 0 */
static float worley3(float x, float y, float z, int n, uint32_t s){
  x *= n; y *= n; z *= n; int X = (int)floorf(x), Y = (int)floorf(y), Z = (int)floorf(z); float best = 9;
  for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++){
    int a = X+i, b = Y+j, c = Z+k; uint32_t h = hash3(imod(a,n), imod(b,n), imod(c,n), s);
    float dx = a + rnd01(h) - x, dy = b + rnd01(h * 16807u + 7) - y, dz = c + rnd01(h * 48271u + 11) - z, d = dx*dx+dy*dy+dz*dz; if (d < best) best = d;
  }
  return 1 - clampf(sqrtf(best), 0, 1);
}

typedef struct { int n; float *d; } Vol;
static inline float volAt(const Vol *v, float x, float y, float z){ /* repeats every 1 unit */
  int n = v->n; x = (x - floorf(x)) * n; y = (y - floorf(y)) * n; z = (z - floorf(z)) * n;
  int i = (int)x, j = (int)y, k = (int)z; float fx = x - i, fy = y - j, fz = z - k;
  if (i >= n) i = 0; if (j >= n) j = 0; if (k >= n) k = 0;
  int i1 = i + 1 == n ? 0 : i + 1, j1 = j + 1 == n ? 0 : j + 1, k1 = k + 1 == n ? 0 : k + 1;
  const float *a = v->d + (size_t)k*n*n, *b = v->d + (size_t)k1*n*n;
  float c0 = mixf(mixf(a[j*n+i], a[j*n+i1], fx), mixf(a[j1*n+i], a[j1*n+i1], fx), fy);
  float c1 = mixf(mixf(b[j*n+i], b[j*n+i1], fx), mixf(b[j1*n+i], b[j1*n+i1], fx), fy);
  return mixf(c0, c1, fz);
}
static int cmpf(const void *a, const void *b){ float x = *(const float*)a, y = *(const float*)b; return x < y ? -1 : x > y; }
static void stretch(Vol *v, float lo, float hi){ /* percentiles lo..hi become 0..1 */
  size_t N = (size_t)v->n * v->n * v->n, M = N / 17; float *t = malloc(M * sizeof(float));
  for (size_t i = 0; i < M; i++) t[i] = v->d[i * 17]; qsort(t, M, sizeof(float), cmpf);
  float a = t[(size_t)(lo * (M - 1))], b = t[(size_t)(hi * (M - 1))]; free(t);
  for (size_t i = 0; i < N; i++) v->d[i] = clampf((v->d[i] - a) / (b - a), 0, 1);
}
static Vol volNew(int n){ Vol v = { n, malloc((size_t)n*n*n*sizeof(float)) }; return v; }
#endif
