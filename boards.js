/* =====================================================================
   The two boards: the radar scope you aim on, and the chart of your own waters.
   Each is a labelled 10 by 10 grid that turns touches, mouse and keys into
   squares. They draw what they are told and decide nothing.
   ===================================================================== */
import { N, FLEET, rc, coord, contacts, defOf } from './rules.js';

export const make = (tag, cls, parent, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; if (parent) parent.appendChild(e); return e; };
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const place = (e, r, c, w = 1, h = 1) => { e.style.left = c * 10 + '%'; e.style.top = r * 10 + '%'; e.style.width = w * 10 + '%'; e.style.height = h * 10 + '%'; };

class Board {
  constructor(root, id, name){
    this.root = root; root.classList.add('board');
    const cols = make('div', 'cols', root), rows = make('div', 'rows', root); cols.ariaHidden = rows.ariaHidden = 'true';
    this.cols = []; this.rows = []; for (let k = 0; k < N; k++){ this.cols.push(make('span', '', cols, coord(k)[0])); this.rows.push(make('span', '', rows, k + 1)); }
    const f = this.field = make('div', 'field', root); f.id = id; f.tabIndex = 0; f.setAttribute('role', 'grid'); f.setAttribute('aria-label', name);
    this.under = make('div', 'under', f); const cells = make('div', 'cells', f); this.cells = []; this.seen = new Array(N * N).fill('');
    for (let r = 0; r < N; r++){ const row = make('div', 'row', cells); row.setAttribute('role', 'row'); for (let c = 0; c < N; c++){ const e = make('i', '', row); e.id = `${id}-${r * N + c}`; e.setAttribute('role', 'gridcell'); this.cells.push(e); } }
    this.over = make('div', 'over', f);
  }
  // the square under a pointer, or -1. A finger may slide up to `slack` squares past the edge and still count.
  index(e, slack = 0){
    const b = this.field.getBoundingClientRect(), u = (e.clientX - b.left) / b.width * N, v = (e.clientY - b.top) / b.height * N;
    if (u < -slack || v < -slack || u >= N + slack || v >= N + slack) return -1;
    const k = x => Math.max(0, Math.min(N - 1, Math.floor(x))); return k(v) * N + k(u);
  }
  // h: { can(), down(i, e), move(i, e), up(i, e), hover(i) }. A press is followed until it is let go, wherever it goes.
  listen(h){
    let id = null; const f = this.field;
    f.addEventListener('pointerdown', e => { if (e.button || id != null) return; const i = this.index(e); if (i < 0 || !h.can()) return; id = e.pointerId; try { f.setPointerCapture(id); } catch (x) {} h.down(i, e); });
    f.addEventListener('pointermove', e => { if (e.pointerId === id) h.move(this.index(e, 1.6), e); else if (e.pointerType === 'mouse' && id == null) h.hover(h.can() ? this.index(e) : -1); });
    const end = (e, i) => { if (e.pointerId !== id) return; id = null; h.up(i, e); };
    f.addEventListener('pointerup', e => end(e, this.index(e, 1.6))); f.addEventListener('pointercancel', e => end(e, -1)); f.addEventListener('pointerleave', () => { if (id == null) h.hover(-1); });
  }
  mark(i, key, cls, label, fill){ // redraw a square only when it changes, so its animation is not restarted
    const e = this.cells[i]; if (this.seen[i] === key) return; this.seen[i] = key; e.className = cls; e.textContent = ''; e.setAttribute('aria-label', label); if (fill) fill(e);
  }
  light(i){ const [r, c] = i >= 0 ? rc(i) : [-1, -1]; this.cols.forEach((e, k) => e.classList.toggle('on', k === c)); this.rows.forEach((e, k) => e.classList.toggle('on', k === r)); }
  point(i){ this.field.setAttribute('aria-activedescendant', i >= 0 ? this.cells[i].id : ''); }
}

/* ---------- radar ---------- */
const SWEEP = 4000, SAY = { miss: 'missed', hit: 'hit', mended: 'hit, may be repaired', scan: 'ship found by radar', sunk: 'ship sunk here', there: 'surviving enemy ship' };
export class Radar extends Board {
  constructor(root){
    super(root, 'scope', 'Radar. Choose a square to fire at.');
    const s = this.sweep = make('div', 'sweep', this.under); this.spokes = make('div', 'rings', this.under);
    if (!still && s.animate){ const a = s.animate([{ transform: 'rotate(0turn)' }, { transform: 'rotate(1turn)' }], { duration: SWEEP, iterations: Infinity }); a.startTime = 0; }
    this.hairs = ['x', 'y'].map(d => make('div', 'hair ' + d, this.over)); this.ghost = make('div', 'aim hover', this.over); this.tag = make('div', 'tag', this.over); this.points = []; this.wrecks = new Map();
  }
  // a blip flares as the beam passes over it and fades until the next pass
  flare(e, i){
    if (still || !e.animate) return; const [r, c] = rc(i), a = (Math.atan2(c - 4.5, 4.5 - r) / (2 * Math.PI) + 1) % 1;
    const k = e.animate([{ opacity: 1, transform: 'scale(1.18)' }, { opacity: .62, transform: 'scale(1)' }], { duration: SWEEP, iterations: Infinity, easing: 'cubic-bezier(.1,.7,.3,1)' }); k.startTime = a * SWEEP - SWEEP;
  }
  draw(foe, now){
    const hits = []; foe.marks.forEach((m, i) => { if (m.k === 'hit') hits.push({ i, t: m.t }); });
    const mended = new Set(contacts(hits, now).flatMap(g => g.mended));
    for (let i = 0; i < N * N; i++){
      const m = foe.marks.get(i), old = m ? Math.min(3, foe.moved - m.m) : 0, k = m && (m.k === 'hit' && mended.has(i) ? 'mended' : m.k);
      this.mark(i, m ? `${k}${old}${k === 'miss' ? '' : m.t}` : '', m ? `${k} old${old}` : '', coord(i) + (m ? ', ' + SAY[k] : ''), m && (e => { const b = make('b', '', e); if (k !== 'miss' && k !== 'sunk' && k !== 'there') this.flare(b, i); }));
    }
    const want = new Map(); for (const w of foe.wrecks || []) want.set(foe.id + w.id + w.cells[0], w);
    for (const [key, e] of this.wrecks) if (!want.has(key)){ e.remove(); this.wrecks.delete(key); }
    for (const [key, w] of want) if (!this.wrecks.has(key)){ const e = vessel(w.id, this.over); e.classList.add(w.alive ? 'there' : 'wreck'); lay(e, w); this.wrecks.set(key, e); }
  }
  ping(i){ const e = make('div', 'ping', this.over); const [r, c] = rc(i); place(e, r, c); setTimeout(() => e.remove(), 2600); }
  // aim points [{i, k}], the square the pointer is over, and the one being dragged (it gets a label above the finger)
  aim(points, hover, held, touch){
    while (this.points.length < points.length) this.points.push(make('div', 'aim', this.over)); while (this.points.length > points.length) this.points.pop().remove();
    points.forEach((p, j) => { const e = this.points[j], [r, c] = rc(p.i); place(e, r, c); e.className = 'aim set' + (p.k === 'bomb' ? ' bomb' : '') + (j === held ? ' held' : ''); });
    const at = held >= 0 && points[held] ? points[held].i : points.length === 1 && hover < 0 ? points[0].i : hover, on = at >= 0;
    this.ghost.hidden = !(hover >= 0 && !points.some(p => p.i === hover)); if (hover >= 0){ const [r, c] = rc(hover); place(this.ghost, r, c); }
    this.hairs.forEach(h => { h.hidden = !on; }); if (on){ const [r, c] = rc(at); this.hairs[0].style.top = r * 10 + 5 + '%'; this.hairs[1].style.left = c * 10 + 5 + '%'; }
    this.tag.hidden = !(touch && held >= 0); if (!this.tag.hidden){ const [r, c] = rc(at); this.tag.textContent = coord(at); this.tag.style.left = Math.max(9, Math.min(91, c * 10 + 5)) + '%'; this.tag.style.top = r * 10 + '%'; this.tag.classList.toggle('below', r < 2); }
    this.light(at); this.point(at);
  }
}

/* ---------- the chart ---------- */
function vessel(id, parent){ const e = make('div', 'vessel', parent); e.style.setProperty('--row', FLEET.findIndex(d => d.id === id)); e.style.setProperty('--len', defOf(id).len); return e; }
// ships are drawn bow to the right; one lying north-south is turned to point up the board, at the enemy
function lay(e, s){ const [r, c] = rc(s.cells[0]), n = s.cells.length; place(e, s.horiz ? r : r + n / 2 - .5, s.horiz ? c : c + .5 - n / 2, n, 1); e.style.setProperty('--turn', s.horiz ? '0turn' : '-.25turn'); }
export class Chart extends Board {
  constructor(root){ super(root, 'waters', 'Your waters. Drag a ship to move her.'); this.ships = new Map(); this.ghost = null; }
  // ships: { id, cells, horiz, holes: [squares], sunk }; plan: { id, cells, horiz, ok }; reach: squares she could cover
  draw({ ships, incoming, now, chosen, plan, reach, lifted }){
    const holes = new Set(ships.flatMap(s => s.sunk ? [] : s.holes)), held = new Map(ships.filter(s => !s.sunk).flatMap(s => s.cells.map(i => [i, s]))), to = plan ? new Set(plan.cells) : null;
    for (let i = 0; i < N * N; i++){
      const inc = incoming.get(i), age = inc ? now - inc.t : 9, s = held.get(i), cls = [s && 'ship', s && s.id === chosen && 'chosen', to && to.has(i) && (plan.ok ? 'ok' : 'bad'), reach && reach.has(i) && 'reach'].filter(Boolean).join(' ');
      const key = holes.has(i) ? 'hole' : inc && inc.k === 'miss' && age <= 3 ? 'fell' + age : '';
      this.mark(i, cls + key, cls + ' ' + key, coord(i) + (s ? `, ${s.name}${holes.has(i) ? ', damaged here' : ''}` : ''), key && (e => make('b', '', e)));
    }
    for (const s of ships){ let e = this.ships.get(s.id); if (!e) this.ships.set(s.id, e = vessel(s.id, this.over)); lay(e, s); e.classList.toggle('sunk', !!s.sunk); e.classList.toggle('chosen', s.id === chosen); e.classList.toggle('away', !!plan && plan.id === s.id); }
    for (const [id, e] of this.ships) if (!ships.some(s => s.id === id)){ e.remove(); this.ships.delete(id); }
    if (plan){ if (!this.ghost || this.ghost.dataset.id !== plan.id){ if (this.ghost) this.ghost.remove(); this.ghost = vessel(plan.id, this.over); this.ghost.dataset.id = plan.id; } this.ghost.className = 'vessel ghost' + (plan.ok ? '' : ' bad') + (lifted ? ' lifted' : ''); lay(this.ghost, plan); }
    else if (this.ghost){ this.ghost.remove(); this.ghost = null; }
  }
  shake(id){ const e = this.ships.get(id); if (!e) return; e.classList.remove('no'); void e.offsetWidth; e.classList.add('no'); setTimeout(() => e.classList.remove('no'), 400); }
  tapped(i){ const e = make('div', 'ping', this.over), [r, c] = rc(i); place(e, r, c); setTimeout(() => e.remove(), 1300); }
}
