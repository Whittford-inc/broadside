/* =====================================================================
   A room of 2 to 4 captains, free-for-all or in two teams, one turn at a time.

   Every fleet stays on its owner's device. Each completed turn is one numbered
   public record, written by the captain who was fired on (or by the one who moved
   or let the clock run out). Every device applies the records in order, so all of
   them agree on whose turn it is without a server deciding anything.

   A captain who reloads the page or loses the signal for a while picks up where the
   records left off. If the host goes, the next seat takes over.
   ===================================================================== */
import { createRelay, rid } from './net.js';
import { N, FLEET, onBoard, shotsFor, pickOne } from './rules.js';

const LOST = 10e3, GRACE = 45e3, LOBBY = 90e3; // quiet for this long: shown as lost; withdrawn from the battle; removed from the lobby
const shuffle = a => { for (let i = a.length - 1; i > 0; i--){ const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
export const cleanName = s => String(s || '').replace(/[^\p{L}\p{N} .'_-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 14);
const cells = (a, max) => Array.isArray(a) ? a.filter(onBoard).slice(0, max) : [];
const known = id => FLEET.some(d => d.id === id);

/* `game` is what the room needs from the game:
     changed()            something in the room looks different
     reset(first)         a new round: back to placing ships
     begin()              the battle starts
     show(rec, done)      play out one record on screen, then call done
     turn()               everything so far has been shown and someone's turn begins (or the battle is over)
     underFire(shots, n)  resolve an attack on my own board, n misses into a streak; returns { hits, lost }
     recalled()           my shot was called off because its target has gone
     fleet()              my surviving ships, to show everyone at the end
     closed(text)         there is no room any more */
export class Room {
  constructor(game, o){
    const id = o.id || rid();
    Object.assign(this, { game, id, role: o.role, code: o.code, name: cleanName(o.name), hostId: o.role === 'host' ? id : null, gen: 0, mode: o.mode || 'classic', teams: !!o.teams, clock: o.clock ?? 60, players: o.role === 'host' ? [{ id, seat: 1, name: cleanName(o.name) }] : [], seen: new Map(), gone: new Map(), born: Date.now() });
    this.fresh(); if (o.saved) this.load(o.saved);
    this.relay = createRelay(this.code, m => this.hear(m), () => { if (!this.inside) this.hello(); game.changed(); }, this.id);
    this.timer = setInterval(() => this.tick(), 1500);
  }
  fresh(){ Object.assign(this, { started: false, order: [], ready: false, readies: new Map(), n: 0, log: new Map(), early: new Map(), L: null, pending: null, queue: [], showing: false, turnFrom: 0, reveal: new Map(), own: new Map() }); }

  /* ---- who is who ---- */
  get inside(){ return this.players.some(p => p.id === this.id); }
  get host(){ return this.role === 'host'; }
  get online(){ return this.relay.connected(); }
  get actor(){ return this.order[this.L.idx]; }
  get mine(){ return !!this.L && !this.L.over && this.actor === this.id; }
  get alive(){ return this.order.filter(id => !this.L.out.has(id)); }
  player(id){ return this.players.find(p => p.id === id); }
  nameOf(id){ const p = this.player(id); return id === this.id ? 'You' : p ? p.name || 'Captain ' + p.seat : 'A captain'; }
  side(id){ const p = this.player(id); return this.teams && p ? 'side' + p.seat % 2 : id; }
  friend(id){ return id !== this.id && this.side(id) === this.side(this.id); }
  quiet(id){ return id === this.id ? 0 : Date.now() - (this.seen.get(id) || this.born); }
  lost(id){ return this.gone.has(id) || this.quiet(id) > LOST; }
  get settled(){ return new Set(this.alive.map(id => this.side(id))).size <= 1; }
  get canStart(){ return this.players.length >= 2 && this.players.every(p => p.id === this.id || this.readies.get(p.id)) && (!this.teams || new Set(this.players.map(p => p.seat % 2)).size === 2); }
  shots(){ return shotsFor(this.mode, FLEET.length - this.L.sunk.get(this.actor).size); }

  /* ---- talking ---- */
  send(o){ this.relay.send({ ...o, g: this.gen }); }
  hello(){ this.send({ t: 'hello', name: this.name }); }
  roster(){ this.send({ t: 'roster', players: this.players, started: this.started, order: this.order, mode: this.mode, teams: this.teams, clock: this.clock }); }
  setReady(on){ this.ready = on; this.tick(); }
  setRules(o){ if (!this.host || this.started) return; Object.assign(this, o); this.roster(); this.game.changed(); }
  rename(name){ this.name = cleanName(name); const p = this.player(this.id); if (p) p.name = this.name; this.host ? this.roster() : this.hello(); this.game.changed(); }
  leave(){ clearInterval(this.timer); this.send({ t: 'bye', quit: true }); const r = this.relay; setTimeout(() => r.close(), 200); }
  away(){ this.send({ t: 'bye' }); } // the page is going, perhaps only to reload

  /* ---- starting ---- */
  start(){
    if (!this.host || !this.canStart) return;
    if (this.teams){ // the two sides take turns about
      const s = shuffle([1, 0].map(k => shuffle(this.players.filter(p => p.seat % 2 === k).map(p => p.id)))); this.order = [];
      for (let k = 0; k < 2; k++) for (const side of s) if (side[k]) this.order.push(side[k]);
    } else this.order = shuffle(this.players.map(p => p.id));
    this.started = this.ready = true; this.roster(); this.begin();
  }
  begin(){
    this.started = true; this.L = { idx: 0, seq: 0, since: Date.now(), over: null, out: new Set(), sunk: new Map(this.order.map(id => [id, new Set()])), streak: new Map(), moved: new Map() };
    this.game.begin(); this.pump();
  }
  again(){ if (!this.host) return; this.gen++; this.players = this.players.filter(p => !this.gone.has(p.id)); this.fresh(); this.roster(); this.game.reset(false); }

  /* ---- my turn ---- */
  fire(to, shots){ this.pending = { n: this.n, to, shots, at: 0 }; this.push(); }
  push(){ const p = this.pending; if (p){ p.at = Date.now(); this.send({ t: 'act', n: p.n, to: p.to, shots: p.shots }); } }
  done(r){ const rec = { t: 'res', n: this.n, r, a: this.id }; this.accept(rec); this.send(rec); } // r: 'move' or 'idle'

  /* ---- the records ---- */
  next(){
    const L = this.L;
    if (this.settled){ const side = this.side(this.alive[0] || this.order[L.idx]); L.over = this.order.filter(id => this.side(id) === side); return; }
    do L.idx = (L.idx + 1) % this.order.length; while (L.out.has(this.order[L.idx]));
    L.seq++; L.since = Date.now();
  }
  apply(rec){ // the part every device must agree on
    const L = this.L;
    if (rec.r === 'drop'){ const was = this.actor; L.out.add(rec.d); this.gone.set(rec.d, 'withdrawn'); if (was === rec.d || this.settled) this.next(); return; }
    if (rec.r === 'move') L.moved.set(rec.a, (L.moved.get(rec.a) || 0) + 1);
    if (rec.r === 'fire'){
      let s = L.streak.get(rec.a) || 0; for (const h of rec.hits){ s = h.r === 'miss' && h.scan == null ? s + 1 : 0; if (h.r === 'sunk') L.sunk.get(rec.d).add(h.ship); } L.streak.set(rec.a, s);
      if (rec.lost) L.out.add(rec.d);
    }
    this.next();
  }
  accept(rec){
    if (!this.L || rec.n !== this.n) return;
    this.log.set(rec.n, rec); this.n++;
    if (this.pending && this.pending.n === rec.n){ this.pending = null; if (rec.r === 'drop') this.game.recalled(); }
    this.apply(rec); if (rec.r === 'drop' && rec.d === this.id && this.host){ this.role = 'guest'; this.gone.delete(this.id); } // others have carried on without me
    this.queue.push(rec); this.pump();
    const e = this.early.get(this.n); if (e){ this.early.delete(this.n); this.check(e.m, e.from); }
  }
  check(m, from){ // a record from someone else: is it one that could have happened?
    if (!this.L || this.L.over) return;
    const n = m.n | 0; if (n !== this.n){ if (n > this.n && n < this.n + 80) this.early.set(n, { m, from }); return; }
    const a = this.actor, rec = { t: 'res', n, r: m.r };
    if (m.r === 'drop'){ if (!this.order.includes(m.d) || this.L.out.has(m.d) || !(from === this.hostId || this.quiet(m.d) > GRACE / 2 || this.gone.has(m.d))) return; rec.d = m.d; }
    else if (m.r === 'move' || m.r === 'idle'){ if (m.a !== a) return; rec.a = a; }
    else if (m.r === 'fire'){
      if (m.a !== a || m.d === a || this.side(m.d) === this.side(a) || !this.order.includes(m.d) || this.L.out.has(m.d) || !Array.isArray(m.hits)) return;
      const hits = m.hits.slice(0, this.shots()).map(h => {
        if (!h || !onBoard(h.i) || !['miss', 'hit', 'sunk'].includes(h.r)) return null; const o = { i: h.i, k: h.k === 'bomb' ? 'bomb' : 'shell', r: h.r };
        if (h.r === 'miss'){ if (onBoard(h.scan)) o.scan = h.scan; } else o.cells = cells(h.cells, 2);
        if (h.r === 'sunk'){ if (!known(h.ship) || !h.wreck) return null; o.ship = h.ship; o.wreck = { cells: cells(h.wreck.cells, 5), horiz: !!h.wreck.horiz }; if (!o.wreck.cells.length) return null; } return o;
      });
      if (!hits.length || hits.includes(null)) return; Object.assign(rec, { a, d: m.d, hits, lost: !!m.lost });
    } else return;
    this.accept(rec);
  }
  // records are shown one at a time; the turn passes on screen when the last one has played out
  pump(){
    if (this.showing) return;
    if (!this.queue.length){ this.turnFrom = Date.now(); return this.game.turn(); }
    this.showing = true; this.turnFrom = 0; const gen = this.gen; let once = false;
    this.game.show(this.queue.shift(), () => { if (once || gen !== this.gen) return; once = true; this.showing = false; this.pump(); });
  }
  drop(id){ if (!this.L || this.L.over || this.L.out.has(id)) return; const rec = { t: 'res', n: this.n, r: 'drop', d: id }; this.accept(rec); this.send(rec); }

  /* ---- listening ---- */
  hear(m){
    const now = Date.now(), from = m._s;
    if (m.t === 'hello'){
      if (!this.host) return; const p = this.player(from), name = cleanName(m.name);
      if (p){ p.name = name; this.seen.set(from, now); }
      else if (!this.started && this.players.length < 4){ let seat = 1; while (this.players.some(q => q.seat === seat)) seat++; this.players.push({ id: from, seat, name }); this.players.sort((a, b) => a.seat - b.seat); this.gone.delete(from); this.seen.set(from, now); }
      this.game.changed(); return this.roster();
    }
    if (m.t === 'roster') return this.hearRoster(m, from, now);
    if (!this.player(from) || from === this.id) return;
    this.seen.set(from, now);
    if (m.t === 'bye'){
      if (!m.quit){ this.seen.set(from, now - LOST - 1); return this.game.changed(); }
      if (!this.started){
        if (from === this.hostId) return this.game.closed('The host closed the room.');
        this.players = this.players.filter(p => p.id !== from); this.readies.delete(from); if (this.host) this.roster();
      } else { this.gone.set(from, 'left'); this.succeed(); }
      return this.game.changed();
    }
    if ((m.g | 0) !== this.gen) return;
    if (this.gone.get(from) === 'quiet') this.gone.delete(from); // back in time
    if (m.t === 'ping'){
      const was = this.readies.get(from); this.readies.set(from, !!m.ready);
      if (Array.isArray(m.ships) && this.L && this.L.over && !this.reveal.has(from)){ this.reveal.set(from, m.ships.slice(0, 5).filter(s => s && known(s.id)).map(s => ({ id: s.id, cells: cells(s.cells, 5), horiz: !!s.horiz })).filter(s => s.cells.length)); this.game.changed(); }
      if (was !== !!m.ready) this.game.changed();
      for (let n = m.n | 0, k = 0; this.L && n < this.n && k < 6; n++, k++) if (this.log.has(n)) this.send(this.log.get(n)); // they missed something
    }
    else if (m.t === 'act'){
      if (!this.L) return; const n = m.n | 0;
      if (this.log.has(n)){ if (this.log.get(n).a === from) this.send(this.log.get(n)); return; } // they did not hear the answer
      if (this.L.over || n !== this.n || from !== this.actor || m.to !== this.id || this.side(from) === this.side(this.id) || this.L.out.has(this.id) || !Array.isArray(m.shots)) return;
      const shots = m.shots.slice(0, this.shots()).filter(s => s && onBoard(s.i)).map(s => ({ i: s.i, k: s.k === 'bomb' ? 'bomb' : 'shell' })); if (!shots.length) return;
      const o = this.game.underFire(shots, this.L.streak.get(from) || 0); this.own.set(n, o.hits);
      const rec = { t: 'res', n, r: 'fire', a: from, d: this.id, hits: o.hits.map(h => { const { ship, ...rest } = h; return h.r === 'sunk' ? h : rest; }), lost: o.lost }; // which ship was hit stays my secret until she sinks
      this.accept(rec); this.send(rec);
    }
    else if (m.t === 'res') this.check(m, from);
  }
  hearRoster(m, from, now){
    if (this.host || !Array.isArray(m.players)) return;
    const heir = this.hostId && from !== this.hostId && (this.gone.has(this.hostId) || this.quiet(this.hostId) > GRACE / 2); if (this.hostId && from !== this.hostId && !heir) return;
    const players = m.players.slice(0, 4).filter(p => p && typeof p.id === 'string').map(p => ({ id: p.id, seat: Math.min(4, Math.max(1, p.seat | 0)), name: cleanName(p.name) }));
    if (!players.some(p => p.id === from)) return;
    if (!players.some(p => p.id === this.id)){
      if (!this.hostId && (m.started || players.length >= 4)) return this.game.closed(m.started ? `Room ${this.code} has already started its battle.` : `Room ${this.code} is full.`);
      if (this.hostId && !this.started && (m.g | 0) >= this.gen) this.hello(); return; // dropped out of the list while the signal was gone: ask to come back
    }
    this.seen.set(from, now); const g = m.g | 0, first = !this.hostId; this.hostId = from; if (g < this.gen) return;
    if (first || g > this.gen){ this.gen = g; this.players = players; this.fresh(); this.game.reset(first); }
    if (!this.started){
      const was = JSON.stringify([this.players, this.mode, this.teams, this.clock]); this.players = players; this.mode = m.mode === 'salvo' ? 'salvo' : 'classic'; this.teams = !!m.teams; this.clock = [0, 30, 60, 90].includes(m.clock) ? m.clock : 60;
      if (JSON.stringify([this.players, this.mode, this.teams, this.clock]) !== was) this.game.changed();
      const order = Array.isArray(m.order) ? m.order.filter(id => players.some(p => p.id === id)) : [];
      if (m.started && order.length >= 2 && order.includes(this.id) && this.ready){ this.order = order; this.begin(); }
    }
  }
  succeed(){ // the first seat still here is in charge
    const here = this.players.find(p => !this.gone.has(p.id)); if (!here || here.id === this.hostId) return;
    this.hostId = here.id; this.role = here.id === this.id ? 'host' : 'guest'; this.game.changed();
  }

  /* ---- every second and a half ---- */
  tick(){
    const now = Date.now();
    if (!this.online){ for (const p of this.players) if (this.seen.has(p.id)) this.seen.set(p.id, Math.max(this.seen.get(p.id), now - LOST)); this.born = Math.max(this.born, now - 25e3); return this.game.changed(); } // it is my own signal that is gone, so nobody is held to account for it
    if (!this.inside){ if (now - this.born > 25e3 && !this.hostId) return this.game.closed(`No game found for room ${this.code}. Check the code, and that the host is still waiting.`); this.hello(); return this.game.changed(); }
    const over = this.L && this.L.over;
    this.send({ t: 'ping', ready: this.ready || (this.host && this.started), n: this.n, ...(over && over.includes(this.id) && !this.L.out.has(this.id) ? { ships: this.game.fleet() } : {}) });
    for (const p of this.players.slice()){
      if (p.id === this.id || this.gone.has(p.id)) continue; const q = this.quiet(p.id);
      if (!this.started){ if (this.host && q > LOBBY){ this.players = this.players.filter(x => x !== p); this.readies.delete(p.id); } } else if (q > GRACE) this.gone.set(p.id, 'quiet');
    }
    if (this.started) this.succeed();
    if (this.host){ if (this.L && !this.L.over) for (const id of this.gone.keys()) if (this.order.includes(id)) this.drop(id); this.roster(); }
    if (this.pending && now - this.pending.at > 2000) this.push();
    if (this.mine && this.clock && !this.pending && ((this.turnFrom && now - this.turnFrom > this.clock * 1000) || now - this.L.since > this.clock * 1000 + 40e3)) this.done('idle');
    this.game.changed();
  }
  left(){ return this.clock && this.turnFrom && this.L && !this.L.over ? Math.max(0, this.clock - (Date.now() - this.turnFrom) / 1000) : null; } // seconds left in this turn

  /* ---- surviving a reload ---- */
  save(){
    const L = this.L; return { v: 2, code: this.code, id: this.id, name: this.name, role: this.role, hostId: this.hostId, gen: this.gen, players: this.players, mode: this.mode, teams: this.teams, clock: this.clock, started: this.started, order: this.order, ready: this.ready, n: this.n, log: [...this.log.values()], gone: [...this.gone],
      L: L && { ...L, out: [...L.out], sunk: [...L.sunk].map(([id, s]) => [id, [...s]]), streak: [...L.streak], moved: [...L.moved] } };
  }
  load(s){
    for (const k of ['hostId', 'gen', 'players', 'mode', 'teams', 'clock', 'started', 'order', 'ready', 'n']) this[k] = s[k];
    this.log = new Map(s.log.map(r => [r.n, r])); this.gone = new Map(s.gone); const L = s.L; if (L) this.L = { ...L, since: Date.now(), out: new Set(L.out), sunk: new Map(L.sunk.map(([id, a]) => [id, new Set(a)])), streak: new Map(L.streak), moved: new Map(L.moved) };
  }
}
