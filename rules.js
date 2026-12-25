/* =====================================================================
   The rules of Broadside. No screen, no sound: this file only knows boards,
   ships and shots, so the game, the computer captain and the tests share it.

   - One action per turn: fire, or move one ship.
   - Classic: one shot a turn. Salvo: one shot for every ship you have afloat, all fired together.
   - A shell wrecks the section of the ship it lands on. A section that is already wrecked cannot be wrecked again.
   - Aircraft wreck two sections: the one they strike and the nearest sound one. AIR_STRIKES a game.
   - A ship's health is the number of sound sections. At 0 she sinks and leaves the board.
   - Every REGEN_WAIT of her owner's turns without a hit, a damaged ship repairs one section (the oldest damage first).
   - MOVES times a game, a captain may move one ship instead of firing: up to MOVE_RANGE squares, never more than
     her health (a crippled ship is slow). Moving restarts that clock. The limit matters: without it, running
     from every hit wins 85% of games, and two captains who both run never finish.
   - SCAN_AT misses in a row and the radar finds one occupied square.
   ===================================================================== */
export const N = 10, REGEN_WAIT = 3, MOVE_RANGE = 3, MOVES = 3, AIR_STRIKES = 2, SCAN_AT = 5;
export const FLEET = [
  { id: 'carrier',     name: 'Carrier',     len: 5 },
  { id: 'dreadnought', name: 'Dreadnought', len: 4 },
  { id: 'cruiser',     name: 'Cruiser',     len: 3 },
  { id: 'submarine',   name: 'Submarine',   len: 3 },
  { id: 'destroyer',   name: 'Destroyer',   len: 2 },
];
export const defOf = id => FLEET.find(d => d.id === id);
const COLS = 'ABCDEFGHIJ';
export const rc = i => [Math.floor(i / N), i % N];
export const coord = i => COLS[i % N] + (Math.floor(i / N) + 1);
export const onBoard = i => Number.isInteger(i) && i >= 0 && i < N * N;
export const rand = n => Math.floor(Math.random() * n);
export const pickOne = a => a[rand(a.length)];

export const newBoard = () => ({ ships: [], grid: new Array(N * N).fill(-1) });
export function cellsFor(len, r, c, horiz){
  const out = [];
  for (let k = 0; k < len; k++){
    const rr = r + (horiz ? 0 : k), cc = c + (horiz ? k : 0);
    if (rr < 0 || cc < 0 || rr >= N || cc >= N) return null;
    out.push(rr * N + cc);
  }
  return out;
}
// the same, but slid back onto the board when part of the ship would hang over the edge
export function cellsNear(len, r, c, horiz){
  const clamp = (v, hi) => Math.max(0, Math.min(hi, v));
  return cellsFor(len, clamp(r, horiz ? N - 1 : N - len), clamp(c, horiz ? N - len : N - 1), horiz);
}
export const shipAt = (b, i) => b.grid[i] < 0 ? null : b.ships[b.grid[i]];
export const shipById = (b, id) => b.ships.find(s => s.id === id);
export const health = s => s.sunk ? 0 : s.len - s.holes.length;
export const afloat = b => b.ships.filter(s => !s.sunk);
export const canPlace = (b, cells, ship = null) => !!cells && cells.every(i => b.grid[i] === -1 || b.ships[b.grid[i]] === ship);
export function regrid(b){ b.grid.fill(-1); b.ships.forEach((s, k) => { if (!s.sunk) s.cells.forEach(i => b.grid[i] = k); }); }
export function placeShip(b, def, cells, horiz){
  const s = { id: def.id, name: def.name, len: def.len, cells, horiz, holes: [], sunk: false, lastHit: -99, calm: 0 };
  b.ships.push(s); regrid(b); return s;
}
// the bow is at the right of a ship lying east-west and at the top of one lying north-south, so damage changes ends when she turns
export function setShip(b, ship, cells, horiz){ if (horiz !== ship.horiz) ship.holes = ship.holes.map(k => ship.len - 1 - k); ship.cells = cells; ship.horiz = horiz; regrid(b); }
export function randomFleet(b){
  b.ships = []; b.grid.fill(-1);
  for (const def of FLEET) for (;;){
    const horiz = Math.random() < .5, cells = cellsFor(def.len, rand(N), rand(N), horiz);
    if (canPlace(b, cells)){ placeShip(b, def, cells, horiz); break; }
  }
  return b;
}
export function strike(b, i, kind, stamp){
  const ship = shipAt(b, i); if (!ship) return { r: 'miss' };
  const at = ship.cells.indexOf(i), sound = k => !ship.holes.includes(k), fresh = [];
  if (kind === 'bomb') fresh.push(...ship.cells.map((_, k) => k).filter(sound).sort((p, q) => Math.abs(p - at) - Math.abs(q - at)).slice(0, 2));
  else if (sound(at)) fresh.push(at);
  ship.holes.push(...fresh); ship.lastHit = ship.calm = stamp;
  const out = { r: 'hit', ship, cells: fresh.map(k => ship.cells[k]) };
  if (ship.holes.length < ship.len) return out;
  ship.sunk = true; regrid(b); out.r = 'sunk'; return out;
}
export function repair(b, stamp){
  const fixed = [];
  for (const s of b.ships) if (!s.sunk && s.holes.length && stamp - s.calm >= REGEN_WAIT){ s.holes.shift(); s.calm = stamp; fixed.push(s); }
  return fixed;
}
export const reach = s => Math.min(MOVE_RANGE, health(s));
export function canMove(b, ship, cells){
  if (!canPlace(b, cells, ship)) return false;
  const k = reach(ship), [r0, c0] = middle(ship.cells), [r1, c1] = middle(cells);
  return Math.abs(r1 - r0) <= k && Math.abs(c1 - c0) <= k && cells.join() !== ship.cells.join();
}
const middle = cells => rc(cells[Math.floor((cells.length - 1) / 2)]); // a turn on the spot is a move of 0
export function movesFor(b, ship){
  const out = [];
  for (const horiz of [true, false]) for (let r = 0; r < N; r++) for (let c = 0; c < N; c++){
    const cells = cellsFor(ship.len, r, c, horiz); if (cells && canMove(b, ship, cells)) out.push({ cells, horiz });
  }
  return out;
}
export function moveShip(b, ship, cells, horiz, stamp){ setShip(b, ship, cells, horiz); ship.calm = stamp; }

/* A whole attack: one shell, one flight of aircraft, or a full salvo, resolved together on the defender's board.
   `streak` is how many times in a row the attacker had already missed. */
export function defend(b, shots, streak, stamp){
  const hits = shots.map(({ i, k }) => {
    const o = strike(b, i, k, stamp), h = { i, k, r: o.r };
    if (o.r === 'miss'){ if (++streak >= SCAN_AT){ streak = 0; const seen = b.grid.map((s, c) => s < 0 ? -1 : c).filter(c => c >= 0); if (seen.length) h.scan = pickOne(seen); } }
    else { streak = 0; h.cells = o.cells; h.ship = o.ship.id; if (o.r === 'sunk') h.wreck = { cells: o.ship.cells.slice(), horiz: o.ship.horiz }; }
    return h;
  });
  return { hits, streak, lost: b.ships.every(s => s.sunk) };
}
export const shotsFor = (mode, ships) => mode === 'salvo' ? Math.max(1, ships) : 1;

/* What a captain can work out from radar reports alone. Hits that touch are taken for one ship, and because repairs keep
   to a timetable, the attacker can tell which of those sections must be sound again (if she has not moved).
   `hits` is [{ i, t }] with t the attacker's turn. Returns groups: { cells, last, mended: [cells that should be whole again] } */
export function contacts(hits, now){
  const left = new Map(hits.map(h => [h.i, h.t])), out = [];
  while (left.size){
    const first = left.keys().next().value, blob = [{ i: first, t: left.get(first) }]; left.delete(first);
    for (const p of blob){ const [r, c] = rc(p.i); for (const q of [r > 0 && p.i - N, r < N - 1 && p.i + N, c > 0 && p.i - 1, c < N - 1 && p.i + 1]) if (left.has(q)){ blob.push({ i: q, t: left.get(q) }); left.delete(q); } }
    blob.sort((a, b) => a.t - b.t);
    const wrecked = [], last = blob[blob.length - 1].t; let calm = blob[0].t, k = 0;
    for (let t = blob[0].t; t <= now; t++){
      if (wrecked.length && t - calm >= REGEN_WAIT){ wrecked.shift(); calm = t; }
      while (k < blob.length && blob[k].t === t){ wrecked.push(blob[k++].i); calm = t; }
    }
    const cells = blob.map(b => b.i); out.push({ cells, last, mended: cells.filter(i => !wrecked.includes(i)) });
  }
  return out;
}
