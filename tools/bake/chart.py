"""The nautical chart under the player's own fleet: depth tints, contour lines, soundings, a faint compass rose. Writes assets/chart.webp."""
from pathlib import Path
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont

S, K = 900, 2                      # finished size, and how much larger it is drawn
rng = np.random.default_rng(41); n = S * K
h = np.zeros((n, n), np.float32)
for cells, a in ((3, 1.0), (6, .42), (13, .17), (29, .055)):
    g = rng.standard_normal((cells + 3, cells + 3)).astype(np.float32); big = cv2.resize(g, None, fx=n / cells, fy=n / cells, interpolation=cv2.INTER_CUBIC); o = int(n / cells)
    h += big[o:o + n, o:o + n] * a
h = (h - h.min()) / (h.max() - h.min())
paper, deep = np.array([190, 199, 189], np.float32), np.array([150, 176, 184], np.float32)
steps = np.array([.30, .42, .54, .66]); t = sum((1 / len(steps)) * (h < s) for s in steps)[..., None]
img = paper * (1 - t) + deep * t
grain = cv2.GaussianBlur(rng.standard_normal((n, n)).astype(np.float32), (0, 0), 1.6) * 3.2 + cv2.resize(rng.standard_normal((40, 40)).astype(np.float32), (n, n), interpolation=cv2.INTER_CUBIC) * 1.8
img += grain[..., None]
ink = np.array([86, 118, 130], np.float32)
gx, gy = np.gradient(h); slope = np.sqrt(gx * gx + gy * gy) + 1e-7
for k, s in enumerate(np.arange(.12, .95, .06)):
    main = np.min(np.abs(steps - s)) < .02; w = 1.9 if main else 1.1
    line = np.clip(w - np.abs(h - s) / slope, 0, 1)[..., None] * (.55 if main else .28); img = img * (1 - line) + ink * line
im = Image.fromarray(np.clip(img, 0, 255).astype('uint8')); d = ImageDraw.Draw(im, 'RGBA')
def font(px):
    for f in ('/usr/share/fonts/truetype/liberation/LiberationSerif-Italic.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Italic.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Oblique.ttf'):
        if Path(f).exists(): return ImageFont.truetype(f, px)
    return ImageFont.load_default()
f, used = font(27), []
for _ in range(900):                                          # soundings, in fathoms, never crowding one another
    x, y = rng.integers(40, n - 40, 2)
    if any((x - a) ** 2 + (y - b) ** 2 < 116 ** 2 for a, b in used): continue
    used.append((x, y)); d.text((x, y), str(int(6 + (1 - h[y, x]) ** 1.6 * 58)), font=f, fill=(70, 98, 110, 120), anchor='mm')
cx, cy, r = int(n * .80), int(n * .79), int(n * .135)         # compass rose
for q, w in ((r, 2), (int(r * .86), 1)): d.ellipse((cx - q, cy - q, cx + q, cy + q), outline=(120, 74, 104, 90), width=w * 2)
for a in range(0, 360, 5):
    b = np.radians(a - 90); i = r * (.86 if a % 10 else .80 if a % 30 else .72); d.line((cx + np.cos(b) * i, cy + np.sin(b) * i, cx + np.cos(b) * r, cy + np.sin(b) * r), fill=(120, 74, 104, 90), width=2)
b = np.radians(-97); d.line((cx - np.cos(b) * r * .7, cy - np.sin(b) * r * .7, cx + np.cos(b) * r * .7, cy + np.sin(b) * r * .7), fill=(120, 74, 104, 100), width=3)
im = im.resize((S, S), Image.LANCZOS); v = np.asarray(im).astype(np.float32)
yy, xx = np.mgrid[0:S, 0:S] / S - .5; v *= (1.03 - .22 * (xx * xx + yy * yy) * 2)[..., None]   # lamplight falls off towards the edges
Image.fromarray(np.clip(v, 0, 255).astype('uint8')).save(Path(__file__).resolve().parents[2] / 'assets/chart.webp', quality=80, method=6)
