# Pack the baked float images for the web: colour on top, opacity (and lightning) underneath, as WebP
import sys, os, numpy as np, cv2
from PIL import Image
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../assets/')
enc = lambda L: np.power(np.clip(L, 0, None)*1.004/(1+np.clip(L, 0, None)), 1/2.2)
def dither(a): r = np.random.default_rng(3); return np.clip(a*255+r.random(a.shape)-.5+.5-.5, 0, 255).round().astype(np.uint8)
def save(img, name, q): Image.fromarray(img).save(out+name, 'WEBP', quality=q, method=6); print(name, img.shape, os.path.getsize(out+name)//1024, 'KB')
if 'sky' in sys.argv:
    W, H = 6144, 1152; I = np.fromfile('sky_full.raw', np.float32).reshape(H, W, 6)
    # the ray marcher's fine grain: average it away where there is no edge
    rgb = cv2.bilateralFilter(np.clip(enc(I[..., :3]), 0, 1).astype(np.float32), 5, .035, 1.3); a = cv2.bilateralFilter(I[..., 3].astype(np.float32).copy(), 5, .05, 1.2)
    li = cv2.GaussianBlur(I[..., 4:6].copy(), (0, 0), 1.2); k = max(np.percentile(li, 99.97), 1e-6); print('lightning scale', k); li = np.clip(li/k, 0, 1)**.8
    lo = np.stack([a, li[..., 0], li[..., 1]], -1)
    for w, name, q in ((6144, 'sky-6k.webp', 95), (4096, 'sky-4k.webp', 93)):
        h = H*w//W; A = cv2.resize(rgb, (w, h), interpolation=cv2.INTER_AREA) if w != W else rgb; B = cv2.resize(lo, (w, h), interpolation=cv2.INTER_AREA) if w != W else lo
        save(np.vstack([dither(A), dither(B)]), name, q)
    t = np.fromfile('atmo.raw', np.float32).reshape(96, 128, 3); np.concatenate([t, np.ones((96, 128, 1), np.float32)], -1).astype(np.float16).tofile(out+'atmosphere.bin')
for k, (name, W, H) in enumerate((('coast-cliffs', 3072, 288), ('coast-mountains', 2432, 208), ('coast-islands', 2304, 112))):
    if name in sys.argv or 'coast' in sys.argv:
        I = np.fromfile(f'coast{k}.raw', np.float32).reshape(H, W, 4); save(np.vstack([dither(np.clip(enc(I[..., :3]), 0, 1)), dither(np.repeat(I[..., 3:4], 3, -1))]), name+'.webp', 88)
if 'foam' in sys.argv: save(cv2.imread('foam.png')[..., ::-1], 'foam.webp', 82)
