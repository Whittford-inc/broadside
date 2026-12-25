# Flipbooks for the web: colour (sun-lit, sky-lit, fire) on top, opacity underneath; stored as square roots to keep the darks
import numpy as np, cv2, os
from PIL import Image
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../assets/')
def win(n, e): x = (np.arange(n)+.5)/n; t = np.clip(np.minimum(x, 1-x)/e, 0, 1); return t*t*(3-2*t)
for k, (name, W, H, F, cols, w, h, foot) in enumerate((('boom', 256, 320, 64, 8, 192, 240, 1), ('puff', 256, 256, 64, 8, 192, 192, 0), ('fire', 128, 256, 64, 8, 128, 256, 1), ('gun', 192, 144, 32, 8, 192, 144, 0), ('plume', 128, 256, 64, 8, 128, 256, 1))):
    I = np.memmap(f'fx{k}.raw', np.float32, 'r', shape=(F, H, W, 4)); rows = F//cols; A = np.zeros((rows*h, cols*w, 4), np.float32); vx = win(W, .07); vy = win(H, .07); vy = np.where(np.arange(H) > H/2, 1, vy) if foot else vy; m = (vy[:, None]*vx[None])[..., None].astype(np.float32)
    if name == 'gun': m = np.maximum(m, (np.arange(W) < W/2)[None, :, None]*vy[:, None, None]).astype(np.float32)
    for f in range(F): r, c = divmod(f, cols); A[r*h:(r+1)*h, c*w:(c+1)*w] = cv2.resize(np.array(I[f])*m, (w, h), interpolation=cv2.INTER_AREA)
    A = np.sqrt(np.clip(A, 0, 1)); 
    for s, q in ((1, 80), (2, 78)):
        B = A if s == 1 else cv2.resize(A, (A.shape[1]//2, A.shape[0]//2), interpolation=cv2.INTER_AREA); img = (np.vstack([B[..., :3], np.repeat(B[..., 3:4], 3, -1)])*255).round().astype(np.uint8); n = f'fx-{name}{"" if s == 1 else "-s"}.webp'; Image.fromarray(img).save(out+n, 'WEBP', quality=q, method=6); print(n, img.shape[1], 'x', img.shape[0], os.path.getsize(out+n)//1024, 'KB')
