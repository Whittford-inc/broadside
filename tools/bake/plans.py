"""Draws the ships for the interface from the 3D models themselves: plan views for the chart, profiles for the fleet display.
Needs a web server at the repository root (python3 -m http.server 8765) and playwright. Writes assets/plans.webp and assets/profiles.webp."""
import asyncio, base64, io, sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parents[2]
IDS = ['carrier', 'dreadnought', 'cruiser', 'submarine', 'destroyer']
CELL = 112          # pixels to a board square in the plan views
PW, PH = 384, 128   # a profile's box

PAGE = """async ([CELL, PW, PH]) => {
  const THREE = await import('/vendor/three.module.min.js'), S = await import('/ships.js');
  const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }); r.setClearColor(0, 0); r.toneMapping = THREE.NoToneMapping;
  S.setDetail(2); S.preload(); await S.loadShading('/assets/shade-2.bin'); await S.surfacesReady();
  const out = {};
  for (const id of ['carrier', 'dreadnought', 'cruiser', 'submarine', 'destroyer']){
    const scene = new THREE.Scene(), g = S.shipModel(id); scene.add(g);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x99a0a8, 2.2)); const d = new THREE.DirectionalLight(0xffffff, 3.2); d.position.set(-30, 60, -40); scene.add(d);
    const len = { carrier: 5, dreadnought: 4, cruiser: 3, submarine: 3, destroyer: 2 }[id];
    const shot = (w, h, cam) => { r.setPixelRatio(2); r.setSize(w, h); r.render(scene, cam); r.render(scene, cam); return r.domElement.toDataURL('image/png'); };
    const top = new THREE.OrthographicCamera(-len * 5, len * 5, 5, -5, .1, 400); top.position.set(0, 200, 0); top.up.set(0, 0, -1); top.lookAt(0, 0, 0);
    const plan = shot(len * CELL, CELL, top);
    const L = g.userData.L * 1.04, k = L / PW, side = new THREE.OrthographicCamera(-L / 2, L / 2, PH * k, 0, .1, 400); side.position.set(0, 0, 200); side.lookAt(0, 0, 0); side.position.y = 0; side.updateMatrixWorld();
    out[id] = { plan, profile: shot(PW, PH, side), L: g.userData.L };
  }
  return out;
}"""

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
        pg = await b.new_page(); await pg.goto('http://localhost:8765/README.md')
        got = await pg.evaluate(PAGE, [CELL, PW, PH]); await b.close()
    img = lambda s: Image.open(io.BytesIO(base64.b64decode(s.split(',')[1]))).convert('RGBA')
    half = lambda im: im.resize((im.width // 2, im.height // 2), Image.LANCZOS)
    plans = Image.new('RGBA', (5 * CELL, 5 * CELL)); profiles = Image.new('RGBA', (PW, PH * 5))
    for k, i in enumerate(IDS):
        im = np.asarray(half(img(got[i]['plan']))).astype(float) / 255
        lum = im[..., :3] @ [.3, .55, .15]; a = im[..., 3]
        lo, hi = np.percentile(lum[a > .9], [3, 97]); t = np.clip((lum - lo) / (hi - lo), 0, 1) ** .9
        ink, light = np.array([.10, .15, .20]), np.array([.62, .69, .71])          # drawn in the chart's own ink, not photographed
        rgb = ink + (light - ink) * t[..., None]
        plans.paste(Image.fromarray((np.dstack([rgb, a]) * 255).astype('uint8'), 'RGBA'), (0, k * CELL))
        pr = np.asarray(half(img(got[i]['profile'])))[..., 3]
        profiles.paste(Image.fromarray(np.dstack([np.full(pr.shape + (3,), 255, 'uint8'), pr]), 'RGBA'), (0, k * PH))
    plans.save(ROOT / 'assets/plans.webp', quality=88, method=6); profiles.save(ROOT / 'assets/profiles.webp', quality=80, method=6)
    print({i: round(got[i]['L'], 2) for i in IDS})
asyncio.run(main())
