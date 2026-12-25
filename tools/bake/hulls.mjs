// Writes every ship's vertices (metres) for the shading baker, and prints her size as built.
//   node hulls.mjs outdir
import { writeFileSync } from 'node:fs';
const S = await import('../../ships.js'), out = process.argv[2] || '.';
for (const detail of [2, 1]) for (const id of Object.keys(S.CLASSES)){
  const f = S.makeYard(id, detail).dump(), lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; for (let i = 0; i < f.length; i++) if (!Number.isFinite(f[i])) throw new Error(`${id}: bad number in the model`);
  for (let i = 0; i < f.length; i += 6) for (let j = 0; j < 3; j++){ lo[j] = Math.min(lo[j], f[i + j]); hi[j] = Math.max(hi[j], f[i + j]); }
  writeFileSync(`${out}/hull_${detail}_${id}.raw`, Buffer.from(f.buffer)); console.log(`${id} (detail ${detail}): ${(hi[0] - lo[0]).toFixed(1)} m long, ${(hi[2] - lo[2]).toFixed(1)} m across, ${f.length / 18} triangles`);
}
