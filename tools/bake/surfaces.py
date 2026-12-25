# Tileable ship surfaces (14 m per tile unless noted): painted plate, teak deck, flight deck. Colour maps are multiplied by the paint colour.
import numpy as np, cv2, os
from PIL import Image
S = 1024; out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../assets/'); rng = np.random.default_rng(11); Y, X = np.mgrid[0:S, 0:S].astype(np.float32)
def noise(beta, lo=1, hi=S//2, seed=1, ax=1.0, ay=1.0):
    r = np.random.default_rng(seed); f = np.fft.fftfreq(S)*S; kx, ky = np.meshgrid(f*ax, f*ay); k = np.hypot(kx, ky); k[0, 0] = 1; a = np.where((k >= lo) & (k <= hi), k**-beta, 0); a[0, 0] = 0
    n = np.real(np.fft.ifft2(np.fft.fft2(r.standard_normal((S, S)))*a)); return ((n-n.mean())/n.std()).astype(np.float32)
sm = lambda a, b, x: (lambda t: t*t*(3-2*t))(np.clip((x-a)/(b-a), 0, 1)); blur = lambda a, s: cv2.GaussianBlur(np.tile(a, (3, 3)), (0, 0), s)[S:2*S, S:2*S]
def normal(h, px):  # h in metres, px metres per pixel
    dx = (np.roll(h, -1, 1)-np.roll(h, 1, 1))/(2*px); dy = (np.roll(h, -1, 0)-np.roll(h, 1, 0))/(2*px); n = np.stack([-dx, dy, np.ones_like(h)], -1); n /= np.linalg.norm(n, axis=-1, keepdims=True); return n*.5+.5
def save(a, name, q): p = out+name; Image.fromarray((np.clip(a, 0, 1)*255).round().astype(np.uint8)).save(p, 'WEBP', quality=q, method=6); print(name, os.path.getsize(p)//1024, 'KB')

# ---- painted steel: strakes 2.33 m high, plates 7 m long, frames every 0.875 m
px = 14/S; R = 6; rh = S/R; row = np.floor(Y/rh).astype(int); fy = Y-row*rh; off = np.array([0, 300, 120, 430, 210, 380])[row]; fx = (X+off) % 512; plate = row*2+((X+off) % S >= 512)
pr = rng.random((R*2, 6)).astype(np.float32); P = lambda c: pr[plate, c]
frame = np.cos((X+off)*2*np.pi/64); fr = (1-np.abs(frame))  # plating dished between the frames
dish = (0.5-0.5*np.cos((X+off)*2*np.pi/64))*np.sin(np.pi*fy/rh)**.7
h = -.0075*dish*(.5+.9*P(0))*(1+.5*noise(1.4, 2, 24, 4)) + .006*noise(2.0, 1, 10, 3)*.5
h += .012*sm(2, 0, np.minimum(fy, rh-fy)*(fy < rh/2)+(fy >= rh/2)*99)                                  # lap of one strake over the next
h += .004*np.exp(-(np.minimum(fx, 512-fx)/1.6)**2) + .003*np.exp(-(np.minimum(fy, rh-fy)/1.4)**2)      # weld beads
riv = lambda u, v, p: np.exp(-(((u % p)-p/2)**2+v**2)/1.5); h += .0035*(riv(X, fy-6, 9)+riv(X+4, fy-12, 9)+riv(fy, np.minimum(fx, 512-fx)-7, 9)); h += .0006*noise(.7, 40, 500, 6)
N = normal(h, px); save(N, 'steel-n.webp', 88)
streak = noise(1.0, 2, 300, 21, 1.0, 14.0); streak2 = noise(.8, 6, 400, 22, 1.0, 26.0); blotch = noise(1.7, 1, 60, 23); fine = noise(.5, 60, 500, 24)
c = np.ones((S, S, 3), np.float32)*.86; c *= (1+.055*(P(1)-.5)*2+.030*blotch+.040*streak+.022*streak2+.018*fine)[..., None]
chalk = sm(.6, 2.2, streak+.5*blotch); c = c*(1-.16*chalk[..., None])+np.array([.95, .95, .93])*.16*chalk[..., None]
seam = np.maximum(np.exp(-(np.minimum(fy, rh-fy)/2.2)**2), np.exp(-(np.minimum(fx, 512-fx)/2.0)**2)*.7); c *= (1-.20*seam)[..., None]
# rust weeps from seams, rivets and fittings and runs down
src = np.zeros((S, S), np.float32)
for i in range(150):
    x = rng.integers(0, S); r = rng.integers(0, R); y = int(r*rh+rng.integers(0, 14)) if rng.random() < .75 else rng.integers(0, S); l = int(rng.gamma(2, 42)+14); w = rng.uniform(.7, 3.6); a = rng.uniform(.25, 1)
    yy = (y+np.arange(l)) % S; t = np.arange(l)/l; wob = np.cumsum(rng.standard_normal(l))*.05; 
    for d in range(-7, 8): xs = np.round(x+d+wob).astype(int) % S; src[yy, xs] = np.maximum(src[yy, xs], a*(1-t)**1.5*np.exp(-(d/(w*(1+.5*t)))**2))
rust = np.clip(src*(.55+.45*sm(-1, 1, noise(.9, 10, 400, 31)))+.75*sm(1.75, 2.9, noise(1.15, 6, 400, 32)+.7*seam), 0, 1); rust = blur(rust, .7)
rc = np.stack([.52+.10*noise(.8, 8, 400, 33), .30+.07*noise(.8, 8, 400, 34), .18+.04*noise(.8, 8, 400, 35)], -1); c = c*(1-.62*rust[..., None])+rc*.62*rust[..., None]
grime = sm(.9, 2.4, noise(1.3, 3, 200, 41, 1, 5)); c *= (1-.22*grime)[..., None]; save(np.clip(c, 0, 1), 'steel-c.webp', 84)

# ---- teak: planks 15 cm x 7 m, 7 m per tile, laid along the ship (v runs across)
n = 48; ph = S/n; k = np.floor(Y/ph).astype(int); py = Y-k*ph; o = rng.integers(0, S, n)[k]; bx = (X+o) % S; seg = (bx//512).astype(int); q = rng.random((n, 2, 4)).astype(np.float32)[k, seg]
gap = np.maximum(np.exp(-(np.minimum(py, ph-py)/1.15)**2), np.exp(-(np.minimum(bx % 512, 512-bx % 512)/1.2)**2)); grain = noise(.75, 6, 500, 51, 16.0, 1.0); wear = noise(1.6, 1, 50, 52); wet = sm(.4, 1.9, noise(1.8, 1, 30, 53))
w = np.array([.60, .52, .42])*(.80+.34*q[..., 0:1])*(1+.075*grain[..., None])*(1+.055*wear[..., None]); w = w*(1-.30*q[..., 1:2]*.6)+np.array([.55, .54, .52])*.30*q[..., 1:2]*.6; w *= (1-.24*wet)[..., None]; w = w*(1-.86*gap[..., None])+np.array([.055, .05, .045])*.86*gap[..., None]
bolts = np.zeros((S, S), np.float32)
for i in range(n):
    for b in range(16): cv2.circle(bolts, ((b*64+32*(i % 2)) % S, int((i+.5)*ph)), 1, .5, -1)
w *= (1-.35*blur(bolts, .6))[..., None]; save(w, 'teak-c.webp', 82); save(normal(-.006*gap+.0016*(q[..., 2]-.5)+.00035*grain+.0010*np.cos((py/ph-.5)*np.pi), 7/S), 'teak-n.webp', 84)

# ---- flight deck: stained planks athwart, steel drain strips, tyre and oil marks; 14 m per tile (u along the ship)
n = 96; ph = S/n; k = np.floor(X/ph).astype(int); py = X-k*ph; o = rng.integers(0, S, n)[k]; bx = (Y+o) % S; q = rng.random((n, 2, 3)).astype(np.float32)[k, (bx//512).astype(int)]; gap = np.maximum(np.exp(-(np.minimum(py, ph-py)/.9)**2), .8*np.exp(-(np.minimum(bx % 512, 512-bx % 512)/1.1)**2))
f = np.array([.235, .265, .300])*(.84+.30*q[..., 0:1])*(1+.06*noise(.7, 6, 500, 61, 1.0, 14.0)[..., None]); f = f*(1-.30*sm(.2, 2., noise(1.5, 1, 60, 62))[..., None])+np.array([.36, .33, .29])*.30*sm(.2, 2., noise(1.5, 1, 60, 62))[..., None]
strip = np.exp(-((X % 512-256)/9)**8); f = f*(1-strip[..., None])+np.array([.16, .17, .18])*strip[..., None]*(1+.08*noise(.8, 5, 400, 63)[..., None]); skid = sm(1.0, 2.6, noise(1.1, 2, 300, 64, 14.0, 1.0)); f *= (1-.45*skid)[..., None]; f *= (1-.7*gap*(1-strip))[..., None]; f *= (1-.4*sm(1.3, 2.6, noise(1.5, 3, 80, 65)))[..., None]
save(f, 'flight-c.webp', 82); save(normal(-.004*gap*(1-strip)-.006*np.exp(-((X % 512-256)/3)**2)+.0012*(q[..., 1]-.5)+.0004*noise(.6, 30, 500, 66), 14/S), 'flight-n.webp', 82)
