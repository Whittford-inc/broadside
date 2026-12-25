// How the rules and the three opponents were balanced: thousands of games between the computer captain and an ordinary player.
// Run: node tools/sim/balance.mjs [games]
import * as R from '../../rules.js';
import * as C from '../../captain.js';

const GAMES = +(process.argv[2] || 500);
const beside = i => { const [r, c] = R.rc(i); return [[r - 1, c], [r + 1, c], [r, c - 1], [r, c + 1]].filter(([a, b]) => a >= 0 && b >= 0 && a < R.N && b < R.N).map(([a, b]) => a * R.N + b); };

/* The ordinary player: spreads shots about, follows up a hit along its line, half trusts old misses once an enemy ship has
   moved, hits hollow marks again, sends planes at fresh contacts, and now and then moves a ship that is in trouble. */
class Player {
  constructor(){ Object.assign(this, { board: R.randomFleet(R.newBoard()), t: 0, streak: 0, air: R.AIR_STRIKES, moves: R.MOVES, clear: new Set(), hits: new Map(), found: [], sunk: [] }); }
  aim(n){
    const out = [], taken = i => out.some(o => o.i === i), planes = () => this.air - out.filter(o => o.k === 'bomb').length, open = i => !this.clear.has(i) && !this.hits.has(i) && !taken(i);
    while (out.length < n){
      const seen = this.found.find(i => !taken(i)); if (seen != null){ out.push({ i: seen, k: planes() > 0 && Math.random() < .35 ? 'bomb' : 'shell' }); continue; }
      const latest = [...this.hits].sort((a, b) => b[1] - a[1])[0]; let choice = [];
      if (latest){
        const [last, t] = latest; if (planes() > 0 && !taken(last) && this.t - t <= 2 && Math.random() < .35){ out.push({ i: last, k: 'bomb' }); continue; }
        const group = R.contacts([...this.hits].map(([i, at]) => ({ i, t: at })), this.t).find(g => g.cells.includes(last)), longest = Math.max(...R.FLEET.filter(d => !this.sunk.includes(d.id)).map(d => d.len)), hollow = group.mended.filter(i => !taken(i));
        if (hollow.length && (group.cells.length >= longest || Math.random() < .5)) choice = hollow;
        const mate = beside(last).find(i => group.cells.includes(i));
        if (!choice.length && mate != null && Math.random() < .85){ const step = Math.abs(mate - last); let a = last, b = last; while (this.hits.has(a)) a -= step; while (this.hits.has(b)) b += step; choice = [a, b].filter(i => R.onBoard(i) && (step === R.N || R.rc(i)[0] === R.rc(last)[0]) && open(i)); }
        if (!choice.length) choice = group.cells.flatMap(beside).filter(open);
        if (!choice.length) choice = hollow;
        if (!choice.length){ group.cells.forEach(i => this.hits.delete(i)); continue; }
      } else { choice = [...Array(R.N * R.N).keys()].filter(open); const even = choice.filter(i => (R.rc(i)[0] + R.rc(i)[1]) % 2 === 0); if (Math.random() < .6 && even.length) choice = even; if (!choice.length) choice = [R.rand(R.N * R.N)]; }
      out.push({ i: R.pickOne(choice), k: 'shell' });
    }
    return out;
  }
  turn(foe, mode){
    this.t++; R.repair(this.board, this.t); const n = R.shotsFor(mode, R.afloat(this.board).length), hurt = this.moves > 0 && R.afloat(this.board).find(s => s.lastHit === this.t - 1 && s.holes.length >= 2);
    if (hurt && Math.random() < .3 / Math.sqrt(n)){ const ways = R.movesFor(this.board, hurt); if (ways.length){ const w = R.pickOne(ways); R.moveShip(this.board, hurt, w.cells, w.horiz, this.t); this.moves--; C.suspect(foe.mind); return false; } }
    const shots = this.aim(n), o = R.defend(foe.board, shots, this.streak, foe.mind.t); this.streak = o.streak; this.air -= shots.filter(s => s.k === 'bomb').length;
    for (const h of o.hits){
      this.found = this.found.filter(i => i !== h.i);
      if (h.r === 'miss'){ this.clear.add(h.i); if (this.hits.has(h.i)) for (const i of [...this.hits.keys()]) if (Math.abs(R.rc(i)[0] - R.rc(h.i)[0]) <= 4 && Math.abs(R.rc(i)[1] - R.rc(h.i)[1]) <= 4) this.hits.delete(i); if (h.scan != null) this.found.push(h.scan); }
      else if (h.r === 'hit') for (const i of new Set([h.i, ...h.cells])) this.hits.set(i, this.t);
      else { this.sunk.push(h.ship); h.wreck.cells.forEach(i => this.hits.delete(i)); }
    }
    return o.lost;
  }
  enemyMoved(){ for (const i of [...this.clear]) if (Math.random() < .25) this.clear.delete(i); }
}
class Computer {
  constructor(skill){ Object.assign(this, { skill, board: R.randomFleet(R.newBoard()), mind: C.newMind(), streak: 0, air: R.AIR_STRIKES, moves: R.MOVES }); }
  turn(foe, mode){
    this.mind.t++; R.repair(this.board, this.mind.t); const d = C.decide(this.mind, this.board, R.shotsFor(mode, R.afloat(this.board).length), this.air, this.moves, this.skill);
    if (d.move){ R.moveShip(this.board, d.move.ship, d.move.cells, d.move.horiz, this.mind.t); this.moves--; foe.enemyMoved(); return false; }
    const o = R.defend(foe.board, d.shots, this.streak, foe.t); this.streak = o.streak; this.air -= d.shots.filter(s => s.k === 'bomb').length; C.learn(this.mind, o.hits); return o.lost;
  }
}

console.log(`${GAMES} games each\n\nRules    Opponent  Player wins  Turns each (middle 80%)`);
for (const mode of ['classic', 'salvo']) for (const skill of [0, 1, 2]){
  let won = 0; const turns = [];
  for (let g = 0; g < GAMES; g++){ const p = new Player(), c = new Computer(skill); let t = 0; for (;;){ t++; if (p.turn(c, mode)){ won++; break; } if (c.turn(p, mode) || t > 400) break; } turns.push(t); }
  turns.sort((a, b) => a - b); const at = q => turns[Math.floor(GAMES * q)];
  console.log(`${mode.padEnd(8)} ${['Ensign', 'Captain', 'Admiral'][skill].padEnd(9)} ${String(Math.round(100 * won / GAMES)).padStart(3)}%         ${at(.5)} (${at(.1)} to ${at(.9)})`);
}
