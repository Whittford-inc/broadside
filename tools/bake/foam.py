# Tileable sea foam: R = order in which the lace fills in (0 first .. 1 last, evenly spread), G = fine bubbles, B = soft blotches
import numpy as np, cv2
from scipy.spatial import cKDTree
S = 1024; rng = np.random.default_rng(7); yy, xx = np.mgrid[0:S, 0:S].astype(np.float64)/S
def rank(a): o = np.empty(a.size); o[np.argsort(a, axis=None, kind='stable')] = np.linspace(0, 1, a.size); return o.reshape(a.shape)
def fnoise(beta, lo=1, hi=S//2, seed=1):
    r = np.random.default_rng(seed); f = np.fft.fftfreq(S)*S; k = np.hypot(*np.meshgrid(f, f)); k[0,0] = 1; a = np.where((k >= lo) & (k <= hi), k**-beta, 0)
    n = np.real(np.fft.ifft2(np.fft.fft2(r.standard_normal((S, S)))*a)); return (n-n.mean())/n.std()
def cells(n, seed, warp, wseed, jitter=1.0):
    r = np.random.default_rng(seed); g = int(np.sqrt(n)); gy, gx = np.mgrid[0:g, 0:g]; p = np.stack([(gx+.5+(r.random((g, g))-.5)*jitter)/g, (gy+.5+(r.random((g, g))-.5)*jitter)/g], -1).reshape(-1, 2)
    P = np.concatenate([p+[i, j] for i in (-1, 0, 1) for j in (-1, 0, 1)]); x = xx+warp*(fnoise(1.9, 1, 40, wseed)+.42*fnoise(1.1, 8, 70, wseed+5)); y = yy+warp*(fnoise(1.9, 1, 40, wseed+1)+.42*fnoise(1.1, 8, 70, wseed+6))
    d, _ = cKDTree(P).query(np.stack([x % 1, y % 1], -1).reshape(-1, 2), k=2, workers=2); d = d*g; return d[:, 0].reshape(S, S), d[:, 1].reshape(S, S)
blot = rank(fnoise(1.55, 2, 90, 3)); T = np.zeros((S, S)); 
for n, wgt, w, sd in [(10**2, .96, .24, 1), (21**2, .94, .30, 2), (44**2, .80, .42, 3), (90**2, .58, .60, 4)]:
    f1, f2 = cells(n, sd, .026 if n < 400 else .010, sd*10); e = np.clip(1-(f2-f1)/w, 0, 1)**1.25; var = rank(fnoise(1.4, 2, 30, sd+50)); T = np.maximum(T, e*wgt*(.45+.75*var))
f1, f2 = cells(130**2, 9, .003, 91); bub = np.clip(1-f1*1.25, 0, 1); f1b, _ = cells(210**2, 12, .002, 95); bub = .6*bub+.4*np.clip(1-f1b*1.3, 0, 1)
T = .5*T+.5*cv2.GaussianBlur(np.tile(T, (3, 3)), (0, 0), 3.2)[S:2*S, S:2*S]*1.12; T = T*.72+.30*blot+.10*bub+.05*fnoise(.6, 20, 400, 77)*.3; T = cv2.GaussianBlur(np.tile(T, (3, 3)), (0, 0), .7)[S:2*S, S:2*S]
out = np.stack([rank(T), rank(bub+.12*fnoise(.8, 8, 400, 8)), rank(fnoise(1.35, 2, 200, 5)*.75+.25*fnoise(1.0, 10, 300, 6))], -1)
cv2.imwrite('foam.png', (out[..., ::-1]*255).round().astype(np.uint8)); 
