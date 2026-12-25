// The rules, tested without a browser. Run: node --test tools/test/rules.test.mjs
import test from 'node:test'; import assert from 'node:assert/strict';
import * as R from '../../rules.js'; import * as C from '../../captain.js';

const lay = (...ships) => { const b = R.newBoard(); for (const [id, r, c, horiz] of ships) R.placeShip(b, R.defOf(id), R.cellsFor(R.defOf(id).len, r, c, horiz), horiz); return b; };

test('a random fleet has all five ships and none of them overlap', () => {
  for (let k = 0; k < 200; k++){ const b = R.randomFleet(R.newBoard()), cells = b.ships.flatMap(s => s.cells); assert.equal(b.ships.length, 5); assert.equal(new Set(cells).size, 17); }
});
test('a shell wrecks the part it lands on, and only once', () => {
  const b = lay(['cruiser', 4, 2, true]), s = b.ships[0];
  assert.deepEqual(R.strike(b, 43, 'shell', 1).cells, [43]); assert.equal(R.health(s), 2);
  const again = R.strike(b, 43, 'shell', 2); assert.equal(again.r, 'hit'); assert.deepEqual(again.cells, []); assert.equal(R.health(s), 2);
  assert.equal(R.strike(b, 53, 'shell', 2).r, 'miss');
});
test('planes wreck two parts: the one struck and the nearest sound one', () => {
  const b = lay(['carrier', 0, 0, true]); R.strike(b, 2, 'shell', 1);
  assert.equal(R.strike(b, 2, 'bomb', 2).cells.length, 2); assert.equal(R.health(b.ships[0]), 2);
});
test('a ship with no sound part left sinks and leaves the water to others', () => {
  const b = lay(['destroyer', 5, 5, false], ['cruiser', 0, 0, true]); R.strike(b, 55, 'shell', 1); assert.equal(R.strike(b, 65, 'shell', 2).r, 'sunk');
  assert.equal(b.grid[55], -1); assert.equal(R.strike(b, 55, 'shell', 3).r, 'miss'); assert.ok(R.canPlace(b, [55, 56, 57], b.ships[1]));
});
test('repairs: one part for every three quiet turns, oldest first, and a hit starts the wait again', () => {
  const b = lay(['dreadnought', 0, 0, true]), s = b.ships[0]; R.strike(b, 0, 'shell', 1); R.strike(b, 1, 'shell', 2);
  assert.equal(R.repair(b, 4).length, 0); assert.equal(R.repair(b, 5).length, 1); assert.deepEqual(s.holes, [1]);
  assert.equal(R.repair(b, 7).length, 0); R.strike(b, 1, 'shell', 7); assert.equal(R.repair(b, 9).length, 0); assert.equal(R.repair(b, 10).length, 1);
});
test('a move goes no further than three squares, or than her health, and never onto another ship', () => {
  const b = lay(['cruiser', 0, 0, true], ['destroyer', 0, 4, false]), s = b.ships[0];
  assert.ok(R.canMove(b, s, [30, 31, 32])); assert.ok(!R.canMove(b, s, [40, 41, 42])); assert.ok(!R.canMove(b, s, [2, 3, 4])); assert.ok(!R.canMove(b, s, s.cells));
  R.strike(b, 0, 'shell', 1); R.strike(b, 1, 'shell', 1); assert.ok(!R.canMove(b, s, [20, 21, 22])); assert.ok(R.canMove(b, s, [10, 11, 12]));
});
test('damage stays at the same end of the hull when she turns', () => {
  const b = lay(['carrier', 5, 0, true]), s = b.ships[0]; R.strike(b, 54, 'shell', 1); // her bow, at the right
  R.moveShip(b, s, R.cellsFor(5, 3, 2, false), false, 2); assert.equal(s.cells[s.holes[0]], 32); // still her bow, now at the top
});
test('five misses in a row find a ship, and the count starts again', () => {
  const b = lay(['destroyer', 9, 8, true]), o = R.defend(b, [0, 1, 2, 3, 4].map(i => ({ i, k: 'shell' })), 0, 1);
  assert.ok([98, 99].includes(o.hits[4].scan)); assert.equal(o.streak, 0); assert.equal(R.defend(b, [{ i: 98, k: 'shell' }], 4, 1).streak, 0);
});
test('what the radar deduces about repairs is what really happened', () => {
  for (let g = 0; g < 400; g++){
    const b = lay(['carrier', 4, 2, true]), s = b.ships[0], seen = new Map();
    for (let t = 1; t < 40 && !s.sunk; t++){ // attacker's turn t; the defender has taken t - 1 turns when it is fired on
      if (seen.size){ const [group] = R.contacts([...seen].map(([i, at]) => ({ i, t: at })), t); if (group && R.contacts([...seen].map(([i, at]) => ({ i, t: at })), t).length === 1) assert.deepEqual(new Set(group.mended), new Set([...seen.keys()].filter(i => !s.holes.includes(s.cells.indexOf(i))))); }
      const next = s.cells.filter(i => !seen.has(i) && (!seen.size || seen.has(i - 1) || seen.has(i + 1))), i = Math.random() < .45 && next.length ? R.pickOne(next) : 0; const o = R.strike(b, i, 'shell', t - 1); if (o.r === 'hit') seen.set(i, t); R.repair(b, t);
    }
  }
});
test('the computer captain never fires twice at one square in a salvo, nor off the board, and only moves legally', () => {
  for (let g = 0; g < 60; g++) for (const skill of [0, 1, 2]){
    const m = C.newMind(), mine = R.randomFleet(R.newBoard()), theirs = R.randomFleet(R.newBoard()); let streak = 0, air = 2, moves = 3;
    for (let t = 1; t < 60; t++){
      m.t = t; const d = C.decide(m, mine, 1 + g % 5, air, moves, skill);
      if (d.move){ assert.ok(R.canMove(mine, d.move.ship, d.move.cells)); R.moveShip(mine, d.move.ship, d.move.cells, d.move.horiz, t); moves--; continue; }
      assert.equal(d.shots.length, 1 + g % 5); assert.equal(new Set(d.shots.map(s => s.i)).size, d.shots.length); assert.ok(d.shots.every(s => R.onBoard(s.i))); air -= d.shots.filter(s => s.k === 'bomb').length; assert.ok(air >= 0);
      const o = R.defend(theirs, d.shots, streak, t); streak = o.streak; C.learn(m, o.hits); if (o.lost) break; R.defend(mine, [{ i: R.rand(100), k: 'shell' }], 0, t);
    }
    assert.ok(moves >= 0);
  }
});
