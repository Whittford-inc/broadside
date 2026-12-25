/* =====================================================================
   The computer captain. It plays by the same rules and from the same knowledge
   as a person: what its own radar has reported, and nothing else.

   For every enemy ship still afloat it weighs all the places she could be against
   what it has seen, adds that up into a chart of likelihoods, and fires where the
   chart is brightest. When the enemy holds fire to move a ship, everything it knew
   counts for less, just as the marks on a player's radar fade.
   ===================================================================== */
import { N, FLEET, MOVE_RANGE, contacts, rc, cellsFor, movesFor, afloat, rand, pickOne } from './rules.js';

// How the three captains differ: Ensign, Captain, Admiral. `forget` is how many turns a miss stays in mind.
// Tuned in thousands of simulated games against an ordinary player, who nearly always beats the Ensign, beats the Captain
// half the time and the Admiral about one time in five.
const SKILL = { forget: [8, 12, 60], noise: [.7, .75, .22], guess: [.35, .27, .05], bomb: [.2, .4, .85], dodge: [0, .22, .55] };
// t: own turns taken. moved: times the enemy has held fire. miss[i]: [turn, moved] of the last miss there.
export const newMind = () => ({ t: 0, moved: 0, miss: new Array(N * N).fill(null), hits: [], ghosts: [], sunk: [] });

const PLACES = FLEET.map(def => { const out = []; for (const h of [true, false]) for (let r = 0; r < N; r++) for (let c = 0; c < N; c++){ const cells = cellsFor(def.len, r, c, h); if (cells) out.push(cells); } return { def, out }; });
const near = (a, b) => { const [r0, c0] = rc(a), [r1, c1] = rc(b); return Math.max(Math.abs(r0 - r1), Math.abs(c0 - c1)); };
const clearAt = (m, i, skill) => { const x = m.miss[i]; return x ? .985 * .86 ** (m.moved - x[1]) * Math.exp(-(m.t - x[0]) / SKILL.forget[skill]) : 0; }; // how sure it is that a square is empty

export function chart(m, skill){
  const heat = new Array(N * N).fill(0), clear = heat.map((_, i) => clearAt(m, i, skill)), hot = new Map(m.hits.map(h => [h.i, h.sure]));
  for (const { def, out } of PLACES){
    if (m.sunk.includes(def.id)) continue;
    let sum = 0; const w = out.map(cells => {
      let p = 1, k = 0; for (const c of cells){ p *= 1 - clear[c]; const s = hot.get(c); if (s){ p *= 1 + 26 * s; k++; } }
      for (const g of m.ghosts) if (cells.some(c => near(c, g.i) <= MOVE_RANGE)) p *= 1 + 2.2 * Math.exp(-(m.t - g.t) / 5); // she slipped away from here not long ago
      if (k === cells.length) p *= .02; // she would have sunk
      sum += p; return p;
    });
    if (sum > 0) out.forEach((cells, k) => { for (const c of cells) heat[c] += w[k] / sum; });
  }
  // squares already hit are wrecked: nothing to gain there until she has had time to repair them
  const mended = new Set(contacts(m.hits, m.t).flatMap(g => g.mended)); for (const h of m.hits) heat[h.i] *= mended.has(h.i) || h.found ? .8 : .02;
  return heat;
}

/* what to do this turn: { move: {ship, cells, horiz} } or { shots: [{i, k}] } */
export function decide(m, board, shots, air, moves, skill){
  // slip away: worth a turn when the enemy has just found a ship that is still worth saving
  if (moves > 0 && skill > 0){
    const found = afloat(board).filter(s => s.lastHit === m.t - 1 && s.holes.length && (s.holes.length >= 2 || s.len <= 3)).sort((a, b) => b.len - a.len)[0];
    if (found && Math.random() < SKILL.dodge[skill] / Math.sqrt(shots)){
      const best = movesFor(board, found).filter(o => !o.cells.some(c => found.cells.includes(c)));
      if (best.length) return { move: { ship: found, ...pickOne(best) } };
    }
  }
  const score = chart(m, skill).map(h => h * (1 + SKILL.noise[skill] * (Math.random() * 2 - 1))), out = [];
  // aircraft go where a ship is certain to be: the freshest contact that still has something left to wreck
  let bombs = 0; const sure = m.hits.filter(h => m.t - h.t <= 2 && h.sure > .8);
  while (out.length < shots){
    if (Math.random() < SKILL.guess[skill]){ const g = rand(N * N); if (score[g] >= 0 && clearAt(m, g, skill) < .5){ out.push({ i: g, k: 'shell' }); score[g] = -1; } continue; } // the less able often just guess
    if (air > bombs && sure.length && Math.random() < SKILL.bomb[skill]){ const h = pickOne(sure); if (!out.some(o => o.i === h.i)){ out.push({ i: h.i, k: 'bomb' }); score[h.i] = -1; bombs++; continue; } }
    let best = -1; for (let i = 0; i < N * N; i++) if (score[i] >= 0 && (best < 0 || score[i] > score[best])) best = i;
    if (best < 0) break;
    out.push({ i: best, k: 'shell' }); score[best] = -1;
    for (let i = 0; i < N * N; i++) if (near(i, best) === 1) score[i] *= .8; // spread a salvo out
  }
  return { shots: out };
}

/* learn from the radar report on one's own attack */
export function learn(m, hits){
  const miss = i => { m.miss[i] = [m.t, m.moved]; };
  for (const h of hits){
    if (h.r === 'miss'){
      miss(h.i);
      if (m.hits.some(x => x.i === h.i)){ const gone = blob(m, h.i); m.ghosts.push({ i: h.i, t: m.t }); m.hits = m.hits.filter(x => !gone.includes(x.i)); } // she was here and is gone
      if (Number.isInteger(h.scan)){ mark(m, h.scan, .97); m.hits[m.hits.length - 1].found = true; } // found, not hit: a sound section
    } else if (h.r === 'hit') for (const i of new Set([h.i, ...h.cells])) mark(m, i, 1);
    else { m.sunk.push(h.ship); m.hits = m.hits.filter(x => !h.wreck.cells.includes(x.i)); h.wreck.cells.forEach(miss); }
  }
  // a contact with nothing but open water round it has moved
  m.hits = m.hits.filter(h => { const [r, c] = rc(h.i), open = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => r + a >= 0 && r + a < N && c + b >= 0 && c + b < N && clearAt(m, (r + a) * N + c + b, 2) < .5); if (!open) m.ghosts.push({ i: h.i, t: m.t }); return open; });
  m.ghosts = m.ghosts.filter(g => m.t - g.t < 12).slice(-6);
}
/* the enemy held fire this turn, so one of their ships has moved: most likely one just hit */
export function suspect(m){ m.moved++; for (const h of m.hits) h.sure *= m.t - h.t <= 2 ? .25 : .7; m.hits = m.hits.filter(h => { if (h.sure < .08) m.ghosts.push({ i: h.i, t: m.t }); return h.sure >= .08; }); }
function mark(m, i, sure){ m.hits = m.hits.filter(h => h.i !== i); m.hits.push({ i, sure, t: m.t }); m.miss[i] = null; }
function blob(m, i){ const all = m.hits.map(h => h.i), out = [i]; for (const p of out) for (const q of all) if (!out.includes(q) && near(p, q) === 1) out.push(q); return out; }
