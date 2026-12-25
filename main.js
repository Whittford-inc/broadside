/* =====================================================================
   Broadside. This file runs the battle: whose turn it is, what the controls do
   and what the interface says. The rules are in rules.js, the computer captain in
   captain.js, online rooms in online.js, and everything 3D in stage.js.
   ===================================================================== */
import { N, MOVES, AIR_STRIKES, REGEN_WAIT, FLEET, defOf, rc, coord, newBoard, cellsFor, cellsNear, shipAt, shipById, afloat, canPlace, randomFleet, setShip, repair, reach, canMove, movesFor, moveShip, contacts, defend, shotsFor } from './rules.js';
import { newMind, decide, learn, suspect } from './captain.js';
import * as S from './stage.js';
import { Radar, Chart, make } from './boards.js';
import { Room } from './online.js';
import { makeCode, cleanCode } from './net.js';
import { prefs, set, record, keepScore, battle, session } from './prefs.js';
import { wake, volumes, sfx, buzz, buzzable } from './sound.js';
import { startInput } from './input.js';
import { setIcon, paintIcons } from './icons.js';

const $ = id => document.getElementById(id), { THREE, stage, rnd } = S, body = document.body;
const LEVEL = ['Ensign', 'Captain', 'Admiral'];
const single = matchMedia('(max-width:699px) and (orientation:portrait),(max-height:540px) and (orientation:landscape)'), coarse = matchMedia('(pointer:coarse)').matches, tv = stage.quality === 0 && !coarse;
const count = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`, low = id => defOf(id).name.toLowerCase(), clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const listed = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];

/* =====================================================================
   State
   ===================================================================== */
const mkFoe = (id, name, ally = false) => ({ id, name, ally, marks: new Map(), sunk: new Set(), wrecks: [], moved: 0, out: false });
const fresh = (phase, mode = 'classic', skill = 0) => ({
  phase, mode, skill, turn: null, busy: false,          // phase: menu, place, battle, over. turn: me, foe. busy: shells in the air
  me: randomFleet(newBoard()), t: 0, air: AIR_STRIKES, moves: MOVES, streak: 0, incoming: new Map(),
  foes: [mkFoe('ai', 'The enemy')], tgt: 0, ai: null,
  aim: [], weapon: 'shell', hover: -1, held: -1, touch: false, cursor: 44,          // aiming
  chosen: null, plan: null, grab: null,                 // moving ships
  unseen: new Map(), doomed: new Set(),                 // damage already dealt whose shells have not landed yet
  log: [], note: '', tally: { shots: 0, hits: 0, against: 0, took: 0 }, seq: -1, shown: 0, won: null, watching: false,
});
let G = fresh('menu'), room = null, show = 'radar', sheet = true, last = 'pointer', ready = false;
const foe = () => G.foes[G.tgt], foeById = id => G.foes.find(f => f.id === id);
const limit = () => shotsFor(G.mode, afloat(G.me).length), planned = () => G.aim.filter(p => p.k === 'bomb').length;
const myTurnNow = () => G.phase === 'battle' && G.turn === 'me' && !G.busy;
const canAim = () => myTurnNow() && !foe().out && !foe().ally;
const canGrip = () => (G.phase === 'place' && !(room && room.ready)) || (myTurnNow() && G.moves > 0);
const possessive = f => f.id === 'ai' ? 'the enemy' : f.name + '\u2019s';
const okKey = () => last === 'pad' ? 'A' : tv ? 'OK' : 'Enter'; // what the button in the player's hand is called

/* =====================================================================
   The interface
   ===================================================================== */
const radar = new Radar($('radar')), chart = new Chart($('chart'));
const lines = ['ours', 'theirs'].map(id => FLEET.map((d, k) => { const h = make('div', 'hull', $(id)); h.setAttribute('role', 'listitem'); make('i', 'sil', h).style.setProperty('--at', k * 25 + '%'); if (id === 'ours'){ const g = make('span', 'segs', h); for (let j = 0; j < d.len; j++) make('i', '', g); } return h; }));
const pips = [...$('meter').querySelectorAll('i')];

// your ships as they should look now: damage counts only once the shell that did it has landed
const visible = () => G.me.ships.map(s => { const hid = G.unseen.get(s.id); return { id: s.id, name: s.name, len: s.len, cells: s.cells, horiz: s.horiz, holes: s.holes.map(k => s.cells[k]).filter(i => !hid || !hid.has(i)), sunk: s.sunk && !G.doomed.has(s.id) }; });
let reachOf = { key: '', set: null };
function reachable(){
  const s = G.phase === 'battle' && G.chosen && canGrip() && shipById(G.me, G.chosen); if (!s) return null;
  const key = s.id + G.t + s.cells[0]; if (reachOf.key !== key) reachOf = { key, set: new Set(movesFor(G.me, s).flatMap(m => m.cells)) }; return reachOf.set;
}
function say(text, tone = ''){ G.log.push({ t: G.t, text, tone }); if (G.log.length > 200) G.log.shift(); G.note = ''; news(); }
function news(){
  const l = G.log[G.log.length - 1], wait = waiting(), text = (G.plan && 'Moving her uses your turn.') || wait || G.note || (l ? l.text : ''), e = $('newsText'); $('news').className = G.plan || wait || G.note || !l ? '' : l.tone; $('news').hidden = !text;
  if (e.textContent !== text){ e.textContent = text; e.classList.remove('fresh'); void e.offsetWidth; e.classList.add('fresh'); }
}
// online: say who everyone is waiting for when a signal is gone
function waiting(){
  if (!room || G.phase !== 'battle' || !room.L || room.L.over) return ''; if (!room.online) return 'Your signal is gone. Trying to reconnect\u2026';
  const who = room.mine ? room.pending && room.pending.to : room.actor; return who && room.lost(who) ? `${room.nameOf(who)} has lost signal. Waiting for them, 45 seconds at most.` : '';
}
function shout(text, tone = ''){ const e = $('shout'); e.textContent = text; e.className = tone; void e.offsetWidth; e.classList.add('on'); }

function heading(){
  if (G.phase === 'place') return 'Place your fleet';
  if (G.phase === 'over') return G.won ? 'Victory' : 'Defeat';
  if (G.watching) return 'Watching';
  if (G.turn === 'me') return G.busy ? (G.sailing ? 'Under way' : 'Shells away') : 'Your turn';
  return room && room.L ? `${room.nameOf(room.actor)}\u2019s turn` : 'Enemy\u2019s turn';
}
function fireLabel(){
  if (G.phase === 'over') return !room ? 'Play again' : room.host ? 'Rematch' : 'Waiting for the host'; if (G.watching) return 'Your fleet is gone';
  if (G.turn !== 'me') return 'Wait for your turn'; if (G.busy) return G.sailing ? 'Moving' : 'Firing';
  const n = G.aim.length, max = limit(); if (!n) return max === 1 ? 'Pick a square' : `Pick ${max} squares`;
  if (max === 1) return G.aim[0].k === 'bomb' ? `Send planes to ${coord(G.aim[0].i)}` : `Fire at ${coord(G.aim[0].i)}`;
  return n < max ? `Fire ${n} of ${max}` : `Fire all ${max}`;
}
// what is already known about the square being aimed at, so nobody wastes a shot by accident
function aimNote(i, k){
  const f = foe(), m = f.marks.get(i); if (!m) return ''; const gone = f.moved - m.m, ago = count(G.t - m.t, 'turn');
  if (m.k === 'miss') return gone ? `You missed at ${coord(i)} before an enemy ship moved.` : `You already missed at ${coord(i)}, and nothing has moved since.`;
  if (m.k === 'sunk') return gone ? '' : 'A ship went down there. The water is empty now.';
  if (m.k === 'scan') return `The radar found a ship at ${coord(i)}.`;
  const hits = [...f.marks].filter(([, x]) => x.k === 'hit').map(([i, x]) => ({ i, t: x.t })), mended = contacts(hits, G.t).some(g => g.mended.includes(i));
  if (mended) return `Hit ${ago} ago. She has had time to repair that part.`; if (gone) return `Hit ${ago} ago. An enemy ship has moved since.`;
  return k === 'bomb' ? 'You hit her there. Planes will wreck the parts next to it.' : `That part of her is already wrecked. Try a square next to it.`;
}
function drawAim(){
  radar.aim(canAim() ? G.aim : G.busy && G.turn === 'me' ? G.aim : [], canAim() ? G.hover : -1, G.held, G.touch);
  $('fireBtn').textContent = fireLabel(); $('fireBtn').disabled = G.phase === 'over' ? !!room && !room.host : !canAim() || !G.aim.length;
  if (canAim()){ const p = G.aim[G.held >= 0 ? G.held : G.aim.length - 1]; const text = p ? aimNote(p.i, p.k) : ''; if (text !== G.note){ G.note = text; news(); } }
}
function drawLines(ships){
  FLEET.forEach((d, k) => {
    const s = ships.find(x => x.id === d.id), real = shipById(G.me, d.id), h = lines[0][k], sunk = s.sunk, hp = sunk ? 0 : d.len - s.holes.length, due = G.phase === 'battle' && !real.sunk && real.holes.length ? REGEN_WAIT - (G.t - real.calm) : 9, stern = s.holes.map(i => S.sternward(s, s.cells.indexOf(i)));
    const next = due <= 1 && real.holes.length ? S.sternward(real, real.holes[0]) : -1;
    h.className = 'hull' + (sunk ? ' sunk' : hp === d.len ? '' : hp === 1 ? ' crit' : ' hurt') + (next >= 0 ? ' fix' : '');
    [...h.lastChild.children].forEach((e, j) => { e.className = stern.includes(j) ? 'gone' + (j === next ? ' next' : '') : ''; });
    h.title = sunk ? `${d.name}: sunk` : `${d.name}: ${hp} of ${d.len} parts sound` + (next >= 0 ? ', repairing' : hp < d.len && due < 9 ? `, repairs in ${count(due, 'turn')} if she is not hit` : ''); h.setAttribute('aria-label', h.title);
    const e = lines[1][k], gone = foe().sunk.has(d.id); e.className = 'hull' + (gone ? ' sunk' : ''); e.title = `Enemy ${low(d.id)}: ${gone ? 'sunk' : 'afloat'}`; e.setAttribute('aria-label', e.title);
  });
  $('theirs').style.visibility = G.phase === 'battle' || G.phase === 'over' ? '' : 'hidden';
}
function hint(){
  const keys = last !== 'pointer', s = G.chosen && shipById(G.me, G.chosen);
  if (G.phase === 'place'){
    if (room && room.ready) return room.host ? '' : 'Ready. The host starts the battle.';
    if (keys) return s ? `Arrows move her, ${okKey()} turns her, ${last === 'pad' ? 'B' : tv ? 'Back' : 'Esc'} lets go.` : `Press ${okKey()} here to pick up a ship.`;
    return `Drag a ship to move her. ${coarse ? 'Tap' : 'Click'} her to turn her.`;
  }
  if (G.phase !== 'battle' || G.watching) return '';
  if (G.turn !== 'me' || G.busy) return ''; if (!G.moves) return `You have used all ${MOVES} moves.`;
  if (s) return `${s.name}: she can go ${count(reach(s), 'square')}${reach(s) < 3 ? ', slowed by damage' : ''}.`;
  return keys ? `Press ${okKey()} here to move a ship instead of firing.` : 'Drag a ship to move her instead of firing.';
}
function render(){
  const place = G.phase === 'place', fight = G.phase === 'battle' || G.phase === 'over', mine = myTurnNow(), g = G.grab, plan = g && g.moved ? { id: g.s.id, cells: g.cells, horiz: g.horiz, ok: g.ok } : G.plan;
  for (const [c, on] of Object.entries({ menu: G.phase === 'menu', place, mine, planning: G.phase === 'battle' && !!plan, down: fight && !sheet })) body.classList.toggle(c, on);
  body.dataset.show = place ? 'chart' : show; if (!ready) return;
  if (G.phase === 'menu'){ S.titleFleet(); compose(); return; }
  const ships = visible();
  chart.draw({ ships, incoming: G.incoming, now: G.t, chosen: G.chosen, plan, reach: reachable(), lifted: !!g }); chart.field.classList.toggle('live', canGrip()); if (chart.field.contains(document.activeElement) || document.activeElement === chart.field) chart.point(G.chosen ? shipById(G.me, G.chosen).cells[0] : 0);
  if (fight){ radar.draw(foe(), G.t); drawAim(); }
  drawLines(ships); $('turn').textContent = heading(); $('radarPanel').classList.toggle('idle', !mine);
  // the radar's controls
  $('gunsBtn').setAttribute('aria-pressed', G.weapon === 'shell'); $('planesBtn').setAttribute('aria-pressed', G.weapon === 'bomb'); $('gunsBtn').disabled = !mine; $('planesBtn').disabled = !mine || !G.air;
  $('planesLeft').textContent = G.air - (mine || G.busy ? planned() : 0); $('planesBtn').setAttribute('aria-label', `Planes, ${count(G.air, 'flight')} left`);
  pips.forEach((e, k) => e.classList.toggle('on', k < G.streak)); $('meter').title = `${count(G.streak, 'miss', 'misses')} in a row. At five, the radar finds a ship for you.`; $('meter').setAttribute('aria-label', $('meter').title);
  // the chart's controls
  $('chartHint').textContent = hint(); $('movesLeft').textContent = G.phase === 'battle' && !G.watching ? count(G.moves, 'move') + ' left' : '';
  const vis = { shuffleBtn: place && !(room && room.ready), turnBtn: (place || G.phase === 'battle') && !!G.chosen && canGrip(), cancelBtn: !!G.plan, sailBtn: G.phase === 'battle' && !!G.plan, startBtn: place }; for (const id in vis) $(id).hidden = !vis[id];
  if (G.plan){ $('sailBtn').textContent = 'Move her'; $('sailBtn').disabled = !G.plan.ok; }
  if (place){ const h = room && room.host; $('startBtn').textContent = !room || h ? 'Start battle' : room.ready ? 'Change my ships' : 'Ready'; $('startBtn').disabled = !!h && !room.canStart; $('startBtn').classList.toggle('go', !(room && !h && room.ready)); }
  // boards on a small screen, and the tabs for several enemies
  $('radarTab').setAttribute('aria-selected', show === 'radar'); $('chartTab').setAttribute('aria-selected', show === 'chart'); $('sheetBtn').setAttribute('aria-label', sheet ? 'Hide the board' : 'Show the board');
  const many = room && G.foes.length > 1 && fight, tabs = $('foes'); tabs.style.display = many ? 'flex' : 'none';
  if (many){ while (tabs.children.length < G.foes.length) make('button', '', tabs); while (tabs.children.length > G.foes.length) tabs.lastChild.remove(); G.foes.forEach((f, k) => { const b = tabs.children[k]; b.textContent = f.name + (f.out ? ' (gone)' : f.ally ? ' (ally)' : ''); b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', k === G.tgt); b.onclick = () => { G.tgt = k; G.aim = []; render(); }; }); }
  $('radarPanel').setAttribute('aria-label', many || room ? `Radar: ${foe().name}` : 'Radar');
  news(); drawRoom(); compose(); syncStage();
}

/* ---------- the 3D fleet follows the board ---------- */
const overhead = () => G.phase === 'place' || (myTurnNow() && !!(G.plan || (G.grab && G.grab.moved) || (single.matches && show === 'chart' && sheet))); // looking down on your own waters
function syncStage(){
  const g = G.grab, held = G.phase === 'place' && g && g.moved ? g : null;
  for (const s of G.me.ships){
    if (s.sunk && !G.doomed.has(s.id)) continue; // she is going down, or gone: the stage sees to that
    const at = held && held.s === s ? { ...s, cells: held.cells, horiz: held.horiz } : s, o = S.showShip('player', at, s.id, G.phase === 'place' ? .24 : 0), hid = G.unseen.get(s.id);
    if (!o.halves) S.syncDamage(o, { ...s, sunk: false }, s.holes.filter(k => !hid || !hid.has(s.cells[k])));
  }
  const p = g && g.moved ? { id: g.s.id, cells: g.cells, ok: g.ok } : G.plan;
  const v = overhead() ? 'fleet' : 'battle', at = S.viewName(); S.showGrid(v === 'fleet');
  S.setHighlight([p && [p.cells, p.ok ? 'ok' : 'bad'], p && G.phase === 'battle' && [shipById(G.me, p.id).cells, 'cur'], v === 'fleet' && [afloat(G.me).filter(s => !p || s.id !== p.id).flatMap(s => s.cells), 'hull']].filter(Boolean));
  if (at && at !== v && !(v === 'battle' && at === 'pan') && !body.classList.contains('cine')) S.setView(v, G.phase === 'place' ? 2 : 1.1);
}
stage.base = () => 'battle';

/* ---------- compose the picture for the part of the window the controls leave free ---------- */
let composed = '';
function compose(){
  const W = innerWidth, H = innerHeight, over = overhead(), key = [G.phase, show, sheet, over, W, H, single.matches, !!room, $('home').hidden, $('foes').style.display, prefs.size].join(); if (key === composed) return; composed = key;
  const p = $('panels'), top = single.matches && W < H ? $('top').offsetHeight : 0, head = $(G.phase === 'battle' ? 'news' : 'turn').getBoundingClientRect().bottom; let r = null;
  if (G.phase === 'menu'){ const t = $('title'), first = $('title').firstElementChild.getBoundingClientRect(); r = W > H ? { x: Math.min(t.offsetWidth * .86, W * .5), y: 0, w: W - Math.min(t.offsetWidth * .86, W * .5), h: H } : { x: 0, y: 0, w: W, h: Math.max(H * .3, first.top + 8) }; }
  else if (single.matches){ if (sheet || G.phase === 'place') { const y = over ? head : W < H ? top * .6 : 0; r = W < H ? { x: 0, y, w: W, h: p.offsetTop - y } : { x: 0, y, w: p.offsetLeft, h: H - y }; } }
  else if (G.phase === 'place'){ const c = $('chartPanel').getBoundingClientRect(), side = room && !$('room').hidden ? $('room').offsetWidth : 0; r = W > H ? { x: c.right, y: head, w: W - c.right - side, h: H - head } : { x: 0, y: head, w: W, h: c.top - head }; }
  else if (W < H) r = { x: 0, y: over ? head : 0, w: W, h: $('radarPanel').getBoundingClientRect().top - (over ? head : 0) };
  else if (over){ const a = $('chartPanel').getBoundingClientRect().right, b = $('radarPanel').getBoundingClientRect().left; r = { x: a, y: head, w: b - a, h: H - head }; }
  S.frameTo(r, !stage.frames);
}
addEventListener('resize', () => { composed = ''; render(); });
document.fonts?.ready.then(() => { composed = ''; if (ready) render(); });

/* =====================================================================
   Aiming
   ===================================================================== */
const spot = i => G.aim.findIndex(p => p.i === i);
function setPoint(i){ // aim one more shot, or move the last one when there are none to spare
  const k = G.weapon === 'bomb' && planned() < G.air + (G.aim.length >= limit() && G.aim[G.aim.length - 1].k === 'bomb' ? 1 : 0) ? 'bomb' : 'shell';
  if (G.aim.length < limit()) G.aim.push({ i, k }); else G.aim[G.aim.length - 1] = { i, k }; if (limit() > 1) G.weapon = 'shell'; return G.aim.length - 1; // in a salvo, planes are chosen one flight at a time
}
let press = null, lastUp = 0;
radar.listen({
  can: canAim,
  hover(i){ if (i !== G.hover && last === 'pointer'){ G.hover = i; drawAim(); } },
  down(i, e){
    untip(); if (G.plan || G.chosen){ G.plan = null; G.chosen = null; render(); }
    G.touch = e.pointerType !== 'mouse'; G.hover = -1; const had = spot(i); press = { again: had >= 0, moved: false }; G.held = had >= 0 ? had : setPoint(i); G.cursor = i; sfx.tick(); drawAim();
  },
  move(i){ if (!press || i < 0 || G.held < 0 || G.aim[G.held].i === i || spot(i) >= 0) return; G.aim[G.held].i = i; G.cursor = i; press.moved = true; sfx.tick(); drawAim(); },
  up(i, e){
    const p = press, k = G.held, at = G.aim[k], now = performance.now(), quick = now - lastUp < 280; lastUp = now; press = null; G.held = -1; if (!p || !at) return;
    if (i < 0){ G.aim.splice(k, 1); return render(); } // slid off the board: never mind
    if (p.again && !p.moved){
      if (at.k !== G.weapon && !(G.weapon === 'bomb' && planned() >= G.air)) at.k = G.weapon; // same square, other weapon
      else if (limit() === 1){ if (e.pointerType === 'mouse' || !quick) return openFire(); } // same square again: fire
      else G.aim.splice(k, 1);
    } else { sfx.lock(); if (!prefs.confirm && limit() === 1) return openFire(); }
    render();
  },
});
function weapon(k){
  if (!myTurnNow() || (k === 'bomb' && !G.air)) return sfx.deny(); G.weapon = k; sfx.press();
  const p = limit() === 1 && G.aim[0]; if (p && (k === 'shell' || planned() < G.air || p.k === 'bomb')) p.k = k; if (show !== 'radar') show = 'radar'; render();
}
const STEPS = { up: [-1, 0], down: [1, 0], left: [0, -1], right: [0, 1] };
const radarKeys = {
  key(dir){ if (!canAim()) return false; const [r, c] = rc(G.cursor), r1 = r + STEPS[dir][0], c1 = c + STEPS[dir][1]; if (r1 < 0 || c1 < 0 || r1 >= N || c1 >= N){ G.hover = -1; drawAim(); return false; } G.cursor = r1 * N + c1; if (limit() === 1){ G.aim = []; setPoint(G.cursor); G.hover = -1; } else G.hover = G.cursor; sfx.tick(); untip(); render(); return true; },
  ok(){
    if (S.canSkip()) return S.skipScene(); if (!canAim()) return; const had = spot(G.cursor);
    if (limit() === 1) return had >= 0 ? openFire() : (setPoint(G.cursor), sfx.lock(), render());
    if (had >= 0) G.aim.splice(had, 1); else if (G.aim.length < limit()) setPoint(G.cursor); sfx.lock(); render(); if (G.aim.length === limit()) $('fireBtn').focus();
  },
};

/* =====================================================================
   Placing and moving ships: drag her, or tap her to turn her. The chart and the 3D sea share this.
   ===================================================================== */
const legal = (s, cells) => G.phase === 'place' ? canPlace(G.me, cells, s) : canMove(G.me, s, cells);
function lift(s, k){ const p = G.plan && G.plan.id === s.id ? G.plan : s; untip(); G.grab = { s, k, cells: p.cells, horiz: p.horiz, was: G.chosen === s.id, moved: false, ok: true }; if (G.plan && G.plan.id !== s.id) G.plan = null; G.chosen = s.id; sfx.lift(); render(); }
function carry(r, c){
  const g = G.grab; if (!g) return; const cells = cellsNear(g.s.len, g.horiz ? r : r - g.k, g.horiz ? c - g.k : c, g.horiz); if (cells.join() === g.cells.join()) return;
  g.cells = cells; g.moved = true; g.ok = legal(g.s, cells) || (G.phase === 'battle' && cells.join() === g.s.cells.join()); sfx.tick(); render();
}
function drop(){
  const g = G.grab; if (!g) return; G.grab = null;
  if (!g.moved) return G.phase === 'place' || g.was ? turnShip(g.s, g.k) : render();
  if (!g.ok){ sfx.deny(); buzz(40); chart.shake(g.s.id); return render(); }
  settle(g.s, g.cells, g.horiz);
}
function settle(s, cells, horiz){
  if (G.phase === 'place'){ setShip(G.me, s, cells, horiz); keepRoom(); } else G.plan = cells.join() === s.cells.join() ? null : { id: s.id, cells, horiz, ok: true };
  sfx.place(); buzz(12); render();
}
function turnShip(s, k = Math.floor((s.len - 1) / 2)){ // about the part that was tapped, sliding as little as it takes to fit
  const p = G.plan && G.plan.id === s.id ? G.plan : s, horiz = !p.horiz, [r, c] = rc(p.cells[k]), j = s.len - 1 - k, r1 = horiz ? r : r - j, c1 = horiz ? c - j : c; let best = null, least = 99;
  for (let a = 0; a < N; a++) for (let b = 0; b < N; b++){ const cells = cellsFor(s.len, a, b, horiz), d = Math.abs(a - r1) + Math.abs(b - c1); if (cells && d < least && legal(s, cells)){ least = d; best = cells; } }
  if (!best){ sfx.deny(); chart.shake(s.id); return render(); } sfx.turn(); settle(s, best, horiz);
}
const grip = i => { const p = G.plan && G.plan.cells.includes(i) ? G.plan : null, s = p ? shipById(G.me, p.id) : shipAt(G.me, i); return s && { s, k: (p || s).cells.indexOf(i) }; };
chart.listen({
  can: () => G.phase === 'place' || G.phase === 'battle', hover(){},
  down(i){
    const h = grip(i); if (h && canGrip()) return lift(h.s, h.k);
    if (h && myTurnNow()){ sfx.deny(); G.note = `You have used all ${MOVES} moves.`; return news(); }
    if (!G.plan){ G.chosen = null; render(); }
  },
  move(i){ if (i >= 0) carry(...rc(i)); }, up(i){ if (i < 0) G.grab = null; drop(); render(); },
});
function choose(step){ if (!canGrip()) return; const list = afloat(G.me), k = list.findIndex(s => s.id === G.chosen); G.plan = null; G.chosen = list[(k + step + list.length) % list.length].id; sfx.lift(); render(); }
function nudge(dir){
  const s = shipById(G.me, G.chosen), p = G.plan || s, [r, c] = rc(p.cells[0]), [dr, dc] = STEPS[dir];
  for (let n = 1; n < N; n++){ const cells = cellsFor(s.len, r + dr * n, c + dc * n, p.horiz); if (!cells) break; if (legal(s, cells) || (G.phase === 'battle' && cells.join() === s.cells.join())){ settle(s, cells, p.horiz); return; } } sfx.deny();
}
const chartKeys = { key(dir){ if (!canGrip() || !G.chosen) return false; nudge(dir); return true; }, ok(){ if (S.canSkip()) return S.skipScene(); if (!canGrip()) return; G.chosen ? turnShip(shipById(G.me, G.chosen)) : choose(1); } };
function shuffleFleet(){ if (!canGrip()) return; G.me = randomFleet(newBoard()); G.chosen = null; sfx.place(); keepRoom(); render(); }
function commitMove(){
  const p = G.plan; if (!p || !p.ok || !myTurnNow()) return; const s = shipById(G.me, p.id); moveShip(G.me, s, p.cells, p.horiz, G.t);
  G.moves--; G.busy = G.sailing = true; G.plan = null; G.chosen = null; G.aim = []; S.showShip('player', s, s.id, 4.2); sfx.press(); say(`Your ${low(s.id)} is on the move.`); show = 'radar'; sheet = !single.matches; render();
  if (room) room.done('move'); else { suspect(G.ai.mind); keep('foe'); S.after(2.4, theirTurn); }
}

/* =====================================================================
   The battle
   ===================================================================== */
function newRound(){
  const mode = room ? room.mode : prefs.mode, skill = prefs.skill; S.clearStage(); G = fresh('place', mode, skill); if (!room) G.foes = [mkFoe('ai', 'The enemy')];
  show = 'chart'; sheet = true; closeAll(); S.look.home(); render(); if (last !== 'pointer') ($('startBtn').disabled ? chart.field : $('startBtn')).focus(); S.after(1.2, () => tip('place', `This is your fleet. Drag a ship to move her, ${coarse ? 'tap' : 'click'} her to turn her. Or just start the battle.`, $('startBtn')));
}
function startBattle(){
  if (G.phase !== 'place') return; wake(); sfx.press(); untip(); G.chosen = null;
  if (room){ if (room.host) room.start(); else room.setReady(!room.ready); keepRoom(); return render(); }
  G.ai = { board: randomFleet(newBoard()), mind: newMind(), air: AIR_STRIKES, moves: MOVES, streak: 0 }; G.phase = 'battle'; say('Battle stations. The enemy is over the horizon.'); S.bestStand(G.me.ships); S.setView('battle', 3); myTurn();
}
function myTurn(resumed = false){
  G.turn = 'me'; G.busy = G.sailing = false; G.aim = []; G.weapon = 'shell'; G.hover = last === 'pointer' ? -1 : G.cursor; G.plan = null; G.chosen = null; G.note = ''; show = 'radar'; sheet = true;
  if (!resumed){ G.t++; const fixed = repair(G.me, G.t); if (fixed.length){ sfx.repair(); say(`Your ${listed(fixed.map(s => low(s.id)))} repaired one part${fixed.length > 1 ? ' each' : ''}.`, 'good'); } sfx.yours(); buzz([18, 70, 18]); keep('aim'); if (document.hidden) document.title = 'Your turn! Broadside'; }
  S.bestStand(G.me.ships); if (!S.look.busy()) S.look.home(); S.setView('battle', 1.6);
  render(); if (last !== 'pointer' && !document.querySelector('dialog[open]')) radar.field.focus({ preventScroll: true }); S.after(.7, advise);
}
const marking = (f, k) => ({ k, t: G.t, m: f.moved });
// put one reported shot on a captain's scope
function chalk(f, h){
  if (h.r === 'miss') f.marks.set(h.i, marking(f, 'miss')); else for (const c of new Set([h.i, ...(h.cells || [])])) f.marks.set(c, marking(f, 'hit'));
  if (h.r === 'sunk'){ f.sunk.add(h.ship); h.wreck.cells.forEach(c => f.marks.set(c, marking(f, 'sunk'))); f.wrecks.push({ id: h.ship, cells: h.wreck.cells, horiz: h.wreck.horiz }); }
}
function openFire(){
  if (!canAim() || !G.aim.length) return; const shots = G.aim.map(p => ({ i: p.i, k: p.k })), f = foe(); untip(); sfx.press(); buzz(25);
  G.busy = true; G.hover = -1; G.note = ''; G.plan = null; G.chosen = null; const wait = salute(shots), planes = shots.filter(p => p.k === 'bomb').length;
  say(shots.length === 1 ? (planes ? `Planes away for ${coord(shots[0].i)}.` : `Firing at ${coord(shots[0].i)}.`) : `Salvo away: ${count(shots.length - planes, 'shell')}${planes ? ` and ${count(planes, 'flight')} of planes` : ''}.`);
  let landed = false, tell = null; G.whenLanded = fn => landed ? fn() : tell = fn; S.after(wait, () => { landed = true; if (tell) tell(); }); // the report cannot come before the shells do
  if (room) room.fire(f.id, shots);
  else { const o = defend(G.ai.board, shots, G.streak, G.ai.mind.t); keep('foe', { hits: o.hits, lost: o.lost, streak: o.streak }); G.whenLanded(() => report(o.hits, f, () => { G.streak = o.streak; o.lost ? finish(true) : theirTurn(); })); }
  render();
}
/* your side opens fire: every ship that can shoot takes one of the shots */
function salute(shots){
  const guns = afloat(G.me).filter(s => s.id !== 'carrier'), from = guns.length ? guns : afloat(G.me), first = Math.floor(Math.random() * from.length); let wait = 0, planes = 0;
  shots.forEach((p, k) => {
    if (p.k === 'bomb'){ const at = planes++ * .9; S.after(at, () => S.flyover(new THREE.Vector3(rnd(-30, 30), 34, 330), new THREE.Vector3(rnd(-60, 60), 60, -900), 4.2, null)); wait = Math.max(wait, at + 3.6); return; }
    const s = from[(first + k) % from.length], o = S.shipObj('player', s.id), at = k * .34; if (!k) S.lookTo(o.outer.position.x, o.outer.position.z);
    if (s.id === 'submarine'){ S.after(at, () => { const a = S.shipPoint(o, o.L * .5); S.torpedo(a, new THREE.Vector3(a.x + rnd(-30, 30), 0, a.z - 380), 3.2, () => {}); sfx.torpedo(); }); wait = Math.max(wait, at + 2.8); return; }
    S.after(at, () => { // all her main turrets, a heartbeat apart
      const c = S.shipPoint(o, 0, o.ud.deck + 2), to = new THREE.Vector3(c.x + (p.i % N - 4.5) * 14, 30, c.z - 620), dir = to.clone().sub(c).normalize();
      (o.ud.mounts || [[0, 2]]).map(m => S.shipPoint(o, m[0], m[1]).addScaledVector(dir, o.B * .55)).forEach((g, j) => S.after(j * .11, () => { S.muzzle(g, dir, Math.min(1.35, .55 + o.B * .13)); if (j % 2 === 0) S.launch(g, to.clone().add(new THREE.Vector3((j - 1.5) * 9, 0, 0)), 2.3, 60, () => {}); }));
      sfx.gun(); S.jolt(.35);
    }); wait = Math.max(wait, at + 2.1);
  });
  return wait;
}
/* what the radar makes of your fire, one shot after another */
function report(hits, f, done){
  const sinks = hits.filter(h => h.r === 'sunk'), n = hits.length, struck = hits.filter(h => h.r !== 'miss'); G.air -= hits.filter(h => h.k === 'bomb').length; let scan = -1;
  hits.forEach((h, k) => S.after(k * .4, () => {
    G.tally.shots++; chalk(f, h.r === 'sunk' ? { ...h, r: 'hit' } : h);
    if (h.r === 'miss') sfx.blank(); else { G.tally.hits++; sfx.ping(); buzz(30); for (const c of h.cells.length ? h.cells : [h.i]) radar.ping(c); const far = S.cellPos('enemy', h.i, 14); S.glow(far, 90, .9); S.glow(far, 150, 1.6, 1.2, .5, .2); S.after(1.5, sfx.thud); } // a glow on the horizon, and the sound of it later
    if (h.scan != null){ scan = h.scan; f.marks.set(scan, marking(f, 'scan')); radar.ping(scan); S.after(.4, sfx.scan); }
    G.aim = G.aim.filter(p => p.i !== h.i); render();
  }));
  S.after((n - 1) * .4 + .05, () => {
    const h = hits[0], at = coord(h.i); let text, tone = struck.length ? 'good' : '';
    if (n > 1) text = struck.length ? `${count(struck.length, 'hit')}, ${count(n - struck.length, 'miss', 'misses')}.` : `All ${n} missed.`;
    else if (h.r === 'miss') text = h.k === 'bomb' ? `The planes found nothing at ${at}.` : `Miss at ${at}.`;
    else if (!h.cells.length) text = `She is still at ${at}, but that part was already wrecked.`;
    else text = h.cells.length > 1 ? `Planes wrecked two parts, at ${listed(h.cells.map(coord))}.` : `Hit at ${h.k === 'bomb' ? coord(h.cells[0]) : at}.`;
    if (scan >= 0) text += ` Five misses in a row, so the radar has found a ship at ${coord(scan)}.`;
    if (!sinks.length) shout(struck.length ? (n > 1 ? count(struck.length, 'hit') : 'Hit') : 'Miss', tone); say(text, tone); render();
  });
  S.after((n - 1) * .4 + (sinks.length ? .7 : 1.15), () => { const next = () => { const h = sinks.shift(); if (!h) return done(); goingDown(h, f, next); }; next(); });
}
function goingDown(h, f, next){
  chalk(f, h); say(`You sank ${possessive(f)} ${low(h.ship)}.`, 'good'); shout(`${defOf(h.ship).name} sunk`, 'good'); buzz([40, 60, 40, 60, 120]); render();
  const w = h.wreck, o = S.showShip('enemy', { id: h.ship, len: w.cells.length, cells: w.cells, horiz: w.horiz }, f.id + h.ship), k = Math.max(0, w.cells.indexOf(h.i)); S.sinkShip(o, (S.sternward({ horiz: w.horiz, len: w.cells.length }, k) - (w.cells.length - 1) / 2) * S.CELL, next);
}

/* ---------- the enemy's turn ---------- */
const ahead = () => { if (single.matches) S.bestStand(G.me.ships); if (single.matches || S.viewName() !== 'battle') S.setView('battle', 1.2); }; // a phone's picture opens up now, so the camera finds its place again
function theirTurn(){
  G.turn = 'foe'; G.busy = true; G.sailing = false; G.aim = []; if (single.matches) sheet = false; const A = G.ai; A.mind.t++; ahead(); repair(A.board, A.mind.t); render();
  S.after(1, () => {
    const d = decide(A.mind, A.board, shotsFor(G.mode, afloat(A.board).length), A.air, A.moves, G.skill);
    if (d.move){ moveShip(A.board, d.move.ship, d.move.cells, d.move.horiz, A.mind.t); A.moves--; G.foes[0].moved++; say('The enemy held fire. One of their ships has moved.'); keep('me'); render(); return S.after(1.7, () => myTurn()); }
    A.air -= d.shots.filter(s => s.k === 'bomb').length; const o = defend(G.me, d.shots, A.streak, G.t); A.streak = o.streak; learn(A.mind, o.hits); hide(o.hits); keep('me', { lost: o.lost });
    takeFire(o.hits, G.foes[0], () => o.lost ? finish(false) : myTurn());
  });
}
const hide = hits => { for (const h of hits) if (h.r !== 'miss'){ const s = G.unseen.get(h.ship) || new Set(); h.cells.forEach(c => s.add(c)); G.unseen.set(h.ship, s); if (h.r === 'sunk') G.doomed.add(h.ship); } };
function takeFire(hits, f, done){
  const n = hits.length, shells = hits.filter(h => h.k === 'shell'), torp = f.sunk.has('submarine') || Math.random() > (n > 1 ? .5 : .28) ? null : shells[Math.floor(Math.random() * shells.length)]; let left = n, planes = 0;
  const land = h => { impact(h, f, n, h === torp); if (--left) return; S.after(n > 1 ? .5 : .9, () => { if (n > 1){ const hit = hits.filter(x => x.r !== 'miss').length; say(hit ? `${f.id === 'ai' ? 'The enemy' : f.name} scored ${count(hit, 'hit')} with ${n} shots.` : `All ${n} of ${f.id === 'ai' ? 'the enemy\u2019s' : possessive(f)} shots missed.`, hit ? 'bad' : ''); render(); } const sinks = hits.filter(x => x.r === 'sunk'), next = () => { const s = sinks.shift(); if (!s) return done(); loseShip(s, next); }; next(); }); };
  hits.forEach((h, k) => {
    const to = S.cellPos('player', h.i, 0); to.y = S.waveHeight(to.x, to.z) + 1.5; if (!k) S.lookTo(to.x, to.z);
    if (h.k === 'bomb'){
      const at = planes++ * 1; S.after(at, () => { const a = new THREE.Vector3(to.x + rnd(-40, 40), 46, -760), b = new THREE.Vector3(to.x * 2 - a.x, 40, 420), u = (to.z - a.z) / (b.z - a.z); S.flyover(a, b, 5.2, { at: u - .11, fn: p => { for (const s of [-1.5, 1.5]) S.launch(p.clone().add(new THREE.Vector3(s, -1, 0)), to.clone().add(new THREE.Vector3(s, 0, 0)), .62, 0, s > 0 ? () => land(h) : () => {}, true); } }); if (n === 1) say('Enemy planes coming in.', 'bad'); });
    } else if (h === torp){ S.after(k * .34, () => { S.torpedo(new THREE.Vector3(to.x + rnd(-60, 60), 0, to.z - 330), to, 3.4, () => land(h)); sfx.torpedo(); if (n === 1) say('Torpedo in the water.', 'bad'); }); }
    else S.after(k * .34, () => { const from = new THREE.Vector3(rnd(-160, 160), 12, -700); S.glow(from, 70, .35); S.glow(from, 130, .7, 1.3, .6, .25); sfx.gunFar(); S.launch(from, to, 2.5, 70, () => land(h)); });
  });
  render();
}
function impact(h, f, n, torp){
  if (G.phase !== 'battle') return; const big = h.k === 'bomb' || torp ? 1.7 : 1, p = S.cellPos('player', h.i, 0), at = coord(h.i), ai = f.id === 'ai'; G.incoming.set(h.i, { k: h.r === 'miss' ? 'miss' : 'hit', t: G.t }); G.tally.against++;
  if (h.r === 'miss'){ S.splash(p, big); sfx.splash(); if (n === 1) say((ai ? `Enemy ${h.k === 'bomb' ? 'planes' : torp ? 'torpedo' : 'shells'} missed at ${at}.` : `${f.name} missed at ${at}.`) + (h.scan != null ? ' Their radar has found one of your ships.' : '')); return render(); }
  G.tally.took++; const s = shipById(G.me, h.ship), o = S.shipObj('player', s.id), hid = G.unseen.get(s.id); if (hid) h.cells.forEach(c => hid.delete(c)); const spots = h.cells.length ? h.cells : [h.i];
  spots.forEach((c, k) => S.after(k * .16, () => { const q = S.cellPos('player', c, 0).setY(o.rig.position.y + o.ud.deck + .4); S.scorch(o, q, big > 1 ? 1.35 : 1); S.explode(q, 1.1 * big / (k ? 1.3 : 1)); })); if (torp) S.splash(p, 1.5);
  S.jolt(big > 1 ? 1 : .7); sfx.hit(); buzz(90); chart.tapped(h.i); const v = $('hurt'); v.classList.add('on'); setTimeout(() => v.classList.remove('on'), 140);
  if (n === 1 && h.r === 'hit'){
    const by = ai ? 'The enemy' : f.name, where = h.cells.length > 1 ? 'in two places' : `at ${coord(h.cells[0] ?? h.i)}`;
    say(!h.cells.length ? `${by} hit your ${low(s.id)} where she was already wrecked.` : ai ? `Your ${low(s.id)} is hit ${where}.` : `${by} hit your ${low(s.id)} ${where}.`, 'bad'); shout(`${s.name} hit`, 'bad'); }
  render();
}
function loseShip(h, next){
  const s = shipById(G.me, h.ship), o = S.shipObj('player', s.id), k = Math.max(0, s.cells.indexOf(h.i)); G.doomed.delete(s.id); G.unseen.delete(s.id); for (const e of o.fires.values()) e.ttl = 0; o.fires.clear();
  say(`Your ${low(s.id)} has been sunk.`, 'bad'); shout(`${s.name} lost`, 'bad'); buzz([60, 40, 60, 40, 200]); render(); S.sinkShip(o, (S.sternward(s, k) - (s.len - 1) / 2) * S.CELL, next);
}

/* ---------- the end ---------- */
function finish(won){
  G.phase = 'over'; G.turn = null; G.busy = true; G.won = won; G.aim = []; show = 'radar'; sheet = true; untip(); keepScore(won); if (!room) battle.save(null); else session.save(null);
  if (!room && !won) for (const s of afloat(G.ai.board)) G.foes[0].wrecks.push({ id: s.id, cells: s.cells, horiz: s.horiz, alive: true }); // where they were hiding
  const names = room ? room.L.over.map(id => room.nameOf(id)) : []; say(won ? 'Victory. Nothing left on the radar.' : room ? `${listed(names)} won the battle.` : 'Your last ship has gone down.', won ? 'good' : 'bad'); render(); S.after(.6, won ? sfx.win : sfx.lose);
  S.after(2.6, () => endCard(won ? 'Victory' : 'Defeat', won ? (room && names.length > 1 ? `You and ${listed(names.filter(x => x !== 'You'))} hold the sea after ${count(G.t, 'turn')}.` : `You sank every enemy ship in ${count(G.t, 'turn')}.`) : room ? `${listed(names)} hold${names.length === 1 ? 's' : ''} the sea.` : `The enemy had ${count(FLEET.length - G.foes[0].sunk.size, 'ship')} left, now marked on the radar.`));
}
function endCard(title, text, watching = false){
  $('endHead').textContent = title; $('endText').textContent = text; const T = G.tally, pct = (a, b) => b ? Math.round(100 * a / b) + '%' : '–', lost = G.me.ships.filter(s => s.sunk).length, sunk = G.foes.reduce((n, f) => n + f.sunk.size, 0), solo = !room || G.foes.length === 1;
  $('report').innerHTML = `<thead><tr><td></td><th>You</th><th>${solo ? 'Them' : 'Others at you'}</th></tr></thead><tbody>${[['Shots', T.shots, T.against], ['Hits', T.hits, T.took], ['Accuracy', pct(T.hits, T.shots), pct(T.took, T.against)], ['Ships sunk', sunk, lost]].map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td></tr>`).join('')}</tbody>`;
  const b = $('againBtn'); b.hidden = watching; b.textContent = room ? (room.host ? 'Rematch' : 'Waiting for the host') : 'Play again'; b.disabled = !!room && !room.host; $('endLook').textContent = watching ? 'Keep watching' : 'Look around'; $('endMenu').textContent = room ? 'Leave' : 'Main menu'; open('endDlg');
}

/* =====================================================================
   First-battle tips: one at a time, when they matter, never twice
   ===================================================================== */
function tip(id, text, anchor){
  const t = $('tip'); if (prefs.seen[id] || !t.hidden || stage.photo || document.querySelector('dialog[open]') || !anchor.getClientRects().length) return false; prefs.seen[id] = 1; set('seen', prefs.seen);
  t.firstElementChild.textContent = text; t.hidden = false; anchor.classList.add('glow'); const W = innerWidth, H = innerHeight, a = anchor.getBoundingClientRect(), p = (single.matches ? $('panels') : anchor.closest('section') || anchor).getBoundingClientRect(), free = Math.max(p.left, W - p.right), beside = !(single.matches && W < H) && free > 190; t.style.maxWidth = beside ? `min(19rem, ${free - 24}px)` : ''; const w = t.offsetWidth, h = t.offsetHeight, mx = a.left + a.width / 2, my = a.top + a.height / 2; let x, y, side; // never on top of a board: beside the panel, or above it
  if (beside){ y = clamp(my - h / 2, 8, H - h - 8); if (p.left > W - p.right){ x = p.left - w - 14; side = 'right'; } else { x = p.right + 14; side = 'left'; } }
  else { x = clamp(mx - w / 2, 8, W - w - 8); y = Math.max(8, p.top - h - 13); side = 'below'; }
  t.style.left = x + 'px'; t.style.top = y + 'px'; t.className = side; t.style.setProperty('--x', clamp((mx - x) / w * 100, 6, 94) + '%'); t.style.setProperty('--y', clamp((my - y) / h * 100, 12, 88) + '%'); return true;
}
const untip = () => { if ($('tip').hidden) return; $('tip').hidden = true; document.querySelectorAll('.glow').forEach(e => e.classList.remove('glow')); };
function advise(){
  if (!myTurnNow()) return; if (($('panels').getAnimations?.() || []).length) return S.after(.2, advise); // let the panel come to rest first, or the tip lands on top of it
  const marks = [...foe().marks], hits = marks.filter(([, m]) => m.k === 'hit').map(([i, m]) => ({ i, t: m.t })), hurt = afloat(G.me).find(s => s.holes.length && s.lastHit === G.t - 1), keys = last !== 'pointer';
  tip('aim', keys ? `Move the sight with the arrows. Press ${okKey()} to fire.` : coarse ? 'Tap a square to aim, or slide your finger to it. Then press Fire.' : 'Click a square to aim, then press Fire. Or click the same square again.', $('radar'))
    || (hits.length && tip('hit', 'That bright mark is a hit. Ships are 2 to 5 squares long, so try a square next to it.', $('radar')))
    || (hurt && G.moves && tip('move', `Your ${low(hurt.id)} is hit. You can drag her somewhere else instead of firing, up to ${MOVES} times a battle.`, single.matches ? $('chartTab') : $('chart')))
    || (hits.some(h => G.t - h.t <= 1) && G.air && tip('planes', 'Planes wreck two parts at once. Choose them, then pick a square you have already hit.', $('planesBtn')))
    || (foe().moved && marks.length > 3 && tip('fade', 'An enemy ship has moved, so your older marks have faded. They may be wrong now.', $('radar')))
    || (contacts(hits, G.t).some(g => g.mended.length) && tip('mended', 'A hollow mark is a part she has had time to repair. Hit it again.', $('radar')))
    || (G.streak >= 3 && tip('scan', 'Miss five times in a row and the radar finds a ship for you.', $('meter')));
}
$('tip').querySelector('button').addEventListener('click', untip);

/* =====================================================================
   Playing online: what the room asks of the game
   ===================================================================== */
const link = {
  changed(){ if (!room) return; if (G.phase !== 'menu') render(); clock(); keepRoom(); },
  reset(first){ if (first) say(''); newRound(); G.log = []; if (!first) say('The host called a rematch.'); render(); },
  begin(){
    G.phase = 'battle'; G.mode = room.mode; G.chosen = null; G.foes = room.order.filter(id => id !== room.id).map(id => mkFoe(id, room.nameOf(id), room.friend(id))).sort((a, b) => room.player(a.id).seat - room.player(b.id).seat);
    G.tgt = Math.max(0, G.foes.findIndex(f => !f.ally)); G.turn = 'foe'; G.busy = true; closeAll(); say(`Battle stations. ${room.teams ? 'Two sides' : count(room.order.length, 'fleet')}, and ${room.actor === room.id ? 'you fire' : room.nameOf(room.actor) + ' fires'} first.`); S.bestStand(G.me.ships); S.setView('battle', 3); render();
  },
  underFire(shots, streak){ const o = defend(G.me, shots, streak, G.t); hide(o.hits); return o; },
  recalled(){ G.whenLanded = null; G.busy = false; G.aim = []; say('Your target has left the battle. Choose another.'); render(); },
  fleet: () => afloat(G.me).map(({ id, cells, horiz }) => ({ id, cells, horiz })),
  show(rec, done){
    const f = foeById(rec.d), a = foeById(rec.a), end = () => { G.shown = rec.n + 1; keepRoom(); done(); }, me = rec.a === room.id;
    if (rec.r === 'drop'){ if (f) f.out = true; say(rec.d === room.id ? 'You were out of contact too long, so your fleet was withdrawn.' : `${room.nameOf(rec.d)} has left the battle.`, 'bad'); render(); return S.after(1, end); }
    if (rec.r === 'move'){ if (a){ a.moved++; say(`${a.name} held fire. One of their ships has moved.`); render(); } return S.after(me ? 2 : 1.3, end); }
    if (rec.r === 'idle'){ say(me ? 'Out of time, so you held fire.' : `${a.name} ran out of time.`, me ? 'bad' : ''); G.aim = []; render(); return S.after(1, end); }
    if (me){ const go = () => report(rec.hits, f, () => { G.streak = room.L.streak.get(room.id) || 0; if (rec.lost){ f.out = true; say(`${f.name} has no ships left.`, 'good'); } end(); }); return G.whenLanded ? G.whenLanded(go) : go(); }
    if (rec.d === room.id) return takeFire(room.own.get(rec.n) || rec.hits, a, end);
    const hit = rec.hits.filter(h => h.r !== 'miss').length, sunk = rec.hits.filter(h => h.r === 'sunk'); rec.hits.forEach(h => { chalk(f, h); if (h.scan != null && a.ally) f.marks.set(h.scan, marking(f, 'scan')); }); if (rec.lost) f.out = true;
    say(`${a.name} fired on ${f.name}: ${sunk.length ? `sank the ${listed(sunk.map(h => low(h.ship)))}` : hit ? count(hit, 'hit') : rec.hits.length > 1 ? 'all missed' : 'missed'}.${rec.lost ? ` ${f.name} is out.` : ''}`); if (hit){ const far = S.cellPos('enemy', rec.hits[0].i, 14); S.glow(far, 90, .9); S.after(1.2, sfx.thud); } render(); S.after(1.2, end);
  },
  turn(){
    const L = room.L; if (!L) return; G.foes.forEach(f => { if (L.out.has(f.id)) f.out = true; }); if (foe().out || foe().ally){ const k = G.foes.findIndex(f => !f.out && !f.ally); if (k >= 0) G.tgt = k; }
    if (L.over){ if (G.phase !== 'over') finish(L.over.includes(room.id)); return; }
    if (L.out.has(room.id)){ if (!G.watching){ G.watching = true; const side = room.alive.some(id => room.friend(id)); S.after(1, () => endCard('Your fleet is gone', side ? 'Your ally fights on. You can keep watching.' : 'The battle goes on without you. You can keep watching.', true)); } G.turn = 'foe'; G.busy = true; return render(); }
    if (room.mine){ if (G.seq !== L.seq){ G.seq = L.seq; myTurn(); } else if (!room.pending && G.busy) myTurn(true); }
    else { G.turn = 'foe'; G.busy = true; G.aim = []; if (G.seq !== L.seq){ if (single.matches) sheet = false; render(); ahead(); } G.seq = L.seq; render(); }
  },
  closed(text){ quitRoom(false); openTitle(text); },
};
// bring the scopes up to date with a record that was never shown, after a reload
function catchUp(rec){
  const f = foeById(rec.d), a = foeById(rec.a);
  if (rec.r === 'drop' && f) f.out = true; if (rec.r === 'move' && a) a.moved++;
  if (rec.r === 'fire'){ if (f){ rec.hits.forEach(h => { chalk(f, h); if (h.scan != null && rec.a === room.id) f.marks.set(h.scan, marking(f, 'scan')); }); if (rec.lost) f.out = true; } if (rec.a === room.id){ G.air -= rec.hits.filter(h => h.k === 'bomb').length; G.tally.shots += rec.hits.length; G.tally.hits += rec.hits.filter(h => h.r !== 'miss').length; } if (rec.d === room.id){ G.tally.against += rec.hits.length; G.tally.took += rec.hits.filter(h => h.r !== 'miss').length; } }
}
function drawRoom(){
  const box = $('room'); box.hidden = !(room && G.phase === 'place'); if (box.hidden) return; box.classList.toggle('host', room.host); $('roomCode').textContent = room.code;
  const rows = []; for (let k = 1; k <= 4; k++){ const p = room.players.find(q => q.seat === k), me = p && p.id === room.id, ok = p && (me ? room.ready || room.host : p.id === room.hostId || room.readies.get(p.id)); rows.push(p ? [k, (p.name || 'Captain ' + k) + (me ? ' (you)' : ''), !room.online && me ? 'connecting' : !me && room.lost(p.id) ? 'no signal' : p.id === room.hostId ? 'host' : ok ? 'ready' : 'placing ships', (room.teams ? 'side' + k % 2 : '') + (ok ? ' ok' : '')] : [k, 'Open seat', '', 'empty']); }
  const key = JSON.stringify(rows); if (box.dataset.key !== key){ box.dataset.key = key; $('crew').textContent = ''; for (const [k, name, state, cls] of rows){ const li = make('li', cls, $('crew')); make('span', 'seat', li, k); make('span', '', li, name); make('small', '', li, state); } }
  for (const [id, v] of [['teamPick', room.teams ? '1' : ''], ['roomMode', room.mode], ['clockPick', String(room.clock)]]){ if (document.activeElement !== $(id)) $(id).value = v; $(id).disabled = !room.host; }
  if (room.host && !room.canStart) $('chartHint').textContent = room.players.length < 2 ? 'Invite someone, and place your ships while you wait.' : room.teams && new Set(room.players.map(p => p.seat % 2)).size < 2 ? 'Teams need a captain on each side.' : 'Waiting for everyone to be ready.';
}
let hurried = 0;
function clock(){ // the turn clock, online only
  const left = room && G.phase === 'battle' ? room.left() : null, e = $('clock'); e.hidden = left == null; if (left == null) return; e.firstElementChild.style.transform = `scaleX(${(left / room.clock).toFixed(3)})`; e.classList.toggle('short', left < 10);
  if (myTurnNow() && left < 10 && Math.ceil(left) !== hurried){ hurried = Math.ceil(left); sfx.hurry(); if (hurried === 9){ G.note = 'Ten seconds left.'; news(); } }
}
setInterval(clock, 1000);
function joinRoom(role, code, saved){
  if (room) quitRoom(); room = new Room(link, { role, code, name: prefs.name, mode: prefs.mode, teams: prefs.teams, clock: prefs.clock, ...(saved ? { ...saved, saved } : {}) });
  try { const u = new URL(location.href); u.searchParams.set('room', code); history.replaceState(null, '', u); } catch (e) {}
}
function quitRoom(tell = true){ if (room){ const r = room; room = null; tell ? r.leave() : (clearInterval(r.timer), setTimeout(() => r.relay.close(), 200)); } session.save(null); try { const u = new URL(location.href); u.searchParams.delete('room'); history.replaceState(null, '', u); } catch (e) {} }
async function invite(){
  const u = new URL(location.href); u.search = ''; u.searchParams.set('room', room.code); const text = `Join my battle in Broadside. Room ${room.code}`;
  if (coarse && navigator.share) try { return void await navigator.share({ title: 'Broadside', text, url: u.toString() }); } catch (e) { if (e.name === 'AbortError') return; }
  const b = $('inviteBtn'); try { await navigator.clipboard.writeText(u.toString()); b.lastChild.textContent = 'Link copied'; } catch (e) { b.lastChild.textContent = u.toString().replace(/^https?:\/\//, ''); } setTimeout(() => { b.lastChild.textContent = 'Invite'; }, 2500);
}

/* =====================================================================
   Keeping a battle: solo on this device, online in this tab
   ===================================================================== */
const pack = () => ({ phase: G.phase, mode: G.mode, skill: G.skill, me: G.me, t: G.t, air: G.air, moves: G.moves, streak: G.streak, tgt: G.tgt, ai: G.ai, seq: G.seq, shown: G.shown, tally: G.tally, watching: G.watching, log: G.log.slice(-60), incoming: [...G.incoming], foes: G.foes.map(f => ({ ...f, marks: [...f.marks], sunk: [...f.sunk] })) });
const unpack = p => Object.assign(fresh(p.phase), p, { incoming: new Map(p.incoming), foes: p.foes.map(f => ({ ...f, marks: new Map(f.marks), sunk: new Set(f.sunk) })) });
// next: 'aim' my turn has begun, 'foe' the enemy is to act, 'me' my turn is about to begin. `due` is a report not yet read.
function keep(next, due = null){ if (!room) battle.save({ v: 1, next, due, game: pack() }); }
function keepRoom(){ if (room && room.inside && G.phase !== 'over' && G.phase !== 'menu') session.save({ v: 1, at: Date.now(), room: room.save(), game: pack() }); }
function resumeSolo(){
  const b = battle.load(); if (!b || b.v !== 1) return openTitle(); wake(); S.clearStage(); G = unpack(b.game); closeAll(); S.bestStand(G.me.ships); S.setView('battle', 2.5); render();
  if (b.next === 'aim') return myTurn(true);
  if (b.next === 'foe'){ if (b.due){ const f = G.foes[0]; G.air -= b.due.hits.filter(h => h.k === 'bomb').length; G.streak = b.due.streak; G.tally.shots += b.due.hits.length; b.due.hits.forEach(h => { chalk(f, h); if (h.r !== 'miss') G.tally.hits++; if (h.scan != null) f.marks.set(h.scan, marking(f, 'scan')); }); if (b.due.lost) return finish(true); } return theirTurn(); }
  b.due && b.due.lost ? finish(false) : myTurn();
}
function resumeRoom(){
  const s = session.load(); if (!s || s.v !== 1 || Date.now() - s.at > 10 * 60e3) return session.save(null), false; G = unpack(s.game); joinRoom(s.room.role, s.room.code, s.room);
  if (G.phase === 'battle'){ G.turn = 'foe'; G.busy = true; for (let n = G.shown; n < room.n; n++) if (room.log.has(n)) catchUp(room.log.get(n)); G.shown = room.n; G.seq = -2; S.bestStand(G.me.ships); S.setView('battle', 0, true); say('Back in the battle.'); render(); room.pump(); } else render();
  return true;
}
addEventListener('pagehide', () => { if (room){ keepRoom(); room.away(); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden){ document.title = 'Broadside'; if (room) room.tick(); } lockScreen(); });
let awake = null; async function lockScreen(){ try { if (!document.hidden && G.phase === 'battle' && !awake && navigator.wakeLock){ awake = await navigator.wakeLock.request('screen'); awake.addEventListener('release', () => { awake = null; }); } else if (G.phase !== 'battle' && awake) awake.release(); } catch (e) {} } // a phone should not go dark while you think
setInterval(lockScreen, 5000);

/* =====================================================================
   Title, menus and settings
   ===================================================================== */
function pane(id){ for (const k of ['home', 'solo', 'friends']) $(k).hidden = k !== id; body.classList.toggle('setup', id !== 'home'); $('tagline').hidden = id !== 'home' && single.matches; composed = ''; if (last !== 'pointer') $(id).querySelector('input:checked,button:not([hidden]),input')?.focus(); if (ready && G.phase === 'menu') compose(); }
function openTitle(notice = ''){
  S.clearStage(); G = fresh('menu'); untip(); closeAll(); $('notice').textContent = notice; $('notice').hidden = !notice; const b = battle.load(), ok = b && b.v === 1; $('resumeBtn').hidden = !ok;
  if (ok) $('resumeNote').textContent = `Turn ${b.game.t}, against the ${LEVEL[b.game.skill]}`; $('score').textContent = record.w + record.l ? `${count(record.w, 'victory', 'victories')}, ${count(record.l, 'defeat')}` : ''; pane('home'); S.look.home(); S.setView('intro', stage.frames ? 2 : 0, !stage.frames); render();
}
const open = id => { const d = $(id); if (d.open) return; untip(); G.grab = null; d.showModal(); stage.paused = !room; if (last === 'pointer') document.activeElement?.blur(); else (d.querySelector('.go:not(:disabled):not([hidden])') || d.querySelector('button')).focus(); };
const close = d => { d.close(); };
const closeAll = () => document.querySelectorAll('dialog[open]').forEach(close);
document.querySelectorAll('dialog').forEach(d => { d.addEventListener('close', () => { if (!document.querySelector('dialog[open]')) stage.paused = false; if (last !== 'pointer' && myTurnNow()) radar.field.focus(); }); d.addEventListener('pointerdown', e => { if (e.target === d && d.id !== 'askDlg'){ const r = d.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close(d); } }); d.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => close(d))); });
function ask(head, text, yes, no){ $('askHead').textContent = head; $('askText').textContent = text; $('askYes').textContent = yes; $('askNo').textContent = no; open('askDlg'); return new Promise(ok => { const done = v => { $('askYes').onclick = $('askNo').onclick = null; $('askDlg').removeEventListener('close', shut); close($('askDlg')); ok(v); }, shut = () => done(false); $('askYes').onclick = () => done(true); $('askNo').onclick = () => done(false); $('askDlg').addEventListener('close', shut); }); }
function pauseMenu(){
  if (G.phase === 'menu') return; const solo = !room, p = $('pauseDlg'); $('pauseHead').textContent = solo ? 'Paused' : 'Menu'; p.querySelector('[data-do=restart]').hidden = !solo || G.phase !== 'battle'; p.querySelector('[data-do=full]').hidden = !canFull; p.querySelector('[data-do=resume] b').textContent = G.phase === 'place' ? 'Back to placing ships' : 'Back to the battle';
  $('quitText').textContent = solo ? 'Main menu' : G.phase === 'battle' ? 'Leave the battle' : 'Leave the room'; $('quitNote').textContent = solo && G.phase === 'battle' ? 'Your battle is kept, so you can carry on later.' : ''; open('pauseDlg');
}
$('pauseDlg').addEventListener('click', async e => {
  const b = e.target.closest('[data-do]'); if (!b) return; const d = b.dataset.do; sfx.press(); close($('pauseDlg'));
  if (d === 'photo') photo(true); if (d === 'how') openHow(); if (d === 'settings') openSettings(); if (d === 'log') openLog(); if (d === 'full') fullScreen();
  if (d === 'restart' && await ask('Start again?', 'This battle will be lost.', 'Start again', 'Keep playing')){ battle.save(null); newRound(); }
  if (d === 'quit'){ if (!room) return openTitle(); if (G.phase !== 'battle' || G.watching || await ask('Leave the battle?', 'Your fleet will be withdrawn, and you cannot come back.', 'Leave', 'Stay')){ quitRoom(); openTitle(); } }
});
function openHow(){
  const pad = navigator.getGamepads && [...navigator.getGamepads()].some(p => p), rows = pad ? [['Aim', 'Stick or pad'], ['Fire', 'A'], ['Planes', 'X'], ['Your waters', 'Y, then A picks up and turns a ship'], ['Next ship or enemy', 'Shoulder buttons'], ['Look around', 'Right stick, triggers to zoom'], ['Menu', 'Start']] : coarse ? [['Aim', 'Tap the radar, or slide a finger over it'], ['Fire', 'The brass button, or tap the same square again'], ['Move a ship', 'Open Your waters and drag her. Tap her again to turn her.'], ['Look around', 'Drag the picture. Pinch for binoculars, tap twice to look ahead again.']] : [['Aim', 'Click the radar, or the arrow keys'], ['Fire', 'Click the same square again, or Space'], ['Guns, planes', '1 and 2'], ['Move a ship', 'Drag her on your chart, R turns her'], ['Look around', 'Drag the picture or W A S D, scroll for binoculars'], ['Others', 'P photo, M sound, F full screen, L log, Esc menu']];
  $('controls').innerHTML = rows.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join(''); open('howDlg');
}
function openLog(){ const l = $('log'); l.textContent = ''; for (const e of G.log.slice().reverse()){ if (!e.text) continue; const li = make('li', e.tone, l); make('time', '', li, e.t ? 'Turn ' + e.t : ''); make('span', '', li, e.text); } open('logDlg'); }
const applySize = () => { document.documentElement.style.setProperty('--size', prefs.size * (tv ? 1.18 : 1)); composed = ''; };
const ROWS = [
  ['effects', 'Guns and effects', 'range'], ['sea', 'Sea and wind', 'range'],
  ['fast', 'Faster battles', 'switch', 'Shorter shell flights and pauses'], ['confirm', 'Aim first, then fire', 'switch', 'When off, one tap on the radar fires'],
  buzzable && ['vibrate', 'Vibration', 'switch'], ['shake', 'Camera shake', 'switch'],
  ['size', 'Size of text and boards', [['0.9', 'Small'], ['1', 'Normal'], ['1.15', 'Large'], ['1.3', 'Largest']]],
  ['graphics', 'Graphics', [['', 'Automatic'], ['2', 'High'], ['1', 'Medium'], ['0', 'Low']], 'Changing this reloads the page. Your battle is kept.'],
].filter(Boolean);
function openSettings(){
  const box = $('settings'); if (!box.children.length){
    for (const [key, name, kind, small] of ROWS){
      const l = make('label', '', box); make('span', '', l, name); let c;
      if (Array.isArray(kind)){ c = make('select', '', l); for (const [v, t] of kind) make('option', '', c, t).value = v; } else { c = make('input', kind === 'switch' ? 'switch' : '', l); c.type = kind === 'switch' ? 'checkbox' : 'range'; if (kind === 'range') Object.assign(c, { min: 0, max: 1, step: .05 }); }
      if (small) make('small', '', l, small); c.id = 'set-' + key;
      c.addEventListener(kind === 'range' ? 'input' : 'change', () => { set(key, kind === 'range' ? +c.value : kind === 'switch' ? c.checked : key === 'size' ? +c.value : c.value); applyPrefs(); if (kind === 'range') key === 'effects' && sfx.ping(); else sfx.press(); if (key === 'graphics') location.reload(); });
    }
    const b = make('button', 'key', box, 'Show the first-battle tips again'); b.style.marginTop = '1rem'; b.addEventListener('click', () => { set('seen', {}); b.textContent = 'They will show in your next battle'; });
  }
  for (const [key, , kind] of ROWS){ const c = $('set-' + key); if (kind === 'switch') c.checked = prefs[key]; else c.value = String(prefs[key]); } open('setDlg');
}
function applyPrefs(){ volumes(); applySize(); stage.speed = prefs.fast ? 1.9 : 1; stage.shake = prefs.shake; const quiet = !prefs.effects && !prefs.sea; setIcon($('muteBtn'), quiet ? 'mute' : 'sound'); $('muteBtn').setAttribute('aria-pressed', !quiet); $('muteBtn').setAttribute('aria-label', quiet ? 'Sound is off' : 'Sound is on'); if (ready) render(); }
let loud = null; function mute(){ if (prefs.effects || prefs.sea){ loud = [prefs.effects, prefs.sea]; set('effects', 0); set('sea', 0); } else { const v = loud || [.8, .6]; set('effects', v[0]); set('sea', v[1]); } wake(); applyPrefs(); }
const canFull = !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen); function fullScreen(){ if (!canFull) return; const d = document, e = d.documentElement; if (d.fullscreenElement || d.webkitFullscreenElement) (d.exitFullscreen || d.webkitExitFullscreen).call(d); else { const p = (e.requestFullscreen || e.webkitRequestFullscreen).call(e); if (p && p.catch) p.catch(() => {}); } }
function photo(on){ if (G.phase === 'menu' && on) return; untip(); S.setPhoto(on); body.classList.toggle('photo', on); body.classList.remove('clean'); if (on && last !== 'pointer') $('shotBtn').focus(); }

const again = () => { close($('endDlg')); room ? room.again() : newRound(); };
const on = (id, fn) => $(id).addEventListener('click', e => { wake(); fn(e); });
on('soloBtn', () => { for (const r of document.querySelectorAll('#solo input')) r.checked = r.value === String(prefs[r.name]); sfx.press(); pane('solo'); }); on('friendsBtn', () => { $('nameBox').value = prefs.name; sfx.press(); pane('friends'); });
on('howBtn', openHow); on('setBtn', openSettings); on('resumeBtn', resumeSolo); on('fullBtn', fullScreen); document.querySelectorAll('.pane .back').forEach(b => b.addEventListener('click', () => { if (room && !room.inside) quitRoom(); pane('home'); }));
$('solo').addEventListener('submit', e => { e.preventDefault(); wake(); const f = new FormData(e.target); set('skill', +f.get('skill')); set('mode', f.get('mode')); quitRoom(); sfx.press(); newRound(); });
$('nameBox').addEventListener('change', () => { set('name', $('nameBox').value.trim().slice(0, 14)); if (room) room.rename(prefs.name); });
on('hostBtn', () => { set('name', $('nameBox').value.trim().slice(0, 14)); joinRoom('host', makeCode()); sfx.press(); newRound(); });
$('joinForm').addEventListener('submit', e => { e.preventDefault(); wake(); enter($('codeBox').value); });
function enter(raw){ const code = cleanCode(raw); set('name', $('nameBox').value.trim().slice(0, 14)); $('notice').hidden = false; if (code.length !== 4){ $('notice').textContent = 'A room code is four letters.'; return; } $('notice').textContent = `Looking for room ${code}\u2026`; joinRoom('guest', code); }
on('gunsBtn', () => weapon('shell')); on('planesBtn', () => weapon('bomb')); on('fireBtn', () => G.phase === 'over' ? again() : openFire()); on('startBtn', startBattle); on('shuffleBtn', shuffleFleet); on('sailBtn', commitMove); on('cancelBtn', () => { G.plan = null; G.chosen = null; sfx.lift(); render(); });
on('turnBtn', () => { if (G.chosen && canGrip()) turnShip(shipById(G.me, G.chosen)); }); on('radarTab', () => { show = 'radar'; sheet = true; G.plan = null; G.chosen = null; sfx.press(); render(); }); on('chartTab', () => { show = 'chart'; sheet = true; sfx.press(); untip(); render(); }); on('sheetBtn', () => { sheet = !sheet; render(); });
$('hud').addEventListener('click', e => { const h = e.target.closest('.hull,#meter'); if (h){ G.note = h.title + (/[.]$/.test(h.title) ? '' : '.'); news(); } }); // there is no hovering on a phone, so a tap explains
on('news', openLog); on('menuBtn', pauseMenu); on('muteBtn', mute); on('photoBtn', () => photo(true)); on('photoExit', () => photo(false)); on('shotBtn', S.savePhoto); on('subjectBtn', S.nextSubject); on('cleanBtn', () => body.classList.add('clean')); on('inviteBtn', invite);
on('againBtn', again); on('endMenu', () => { close($('endDlg')); quitRoom(); openTitle(); }); on('endLook', () => close($('endDlg')));
for (const [id, key, f] of [['teamPick', 'teams', v => !!v], ['roomMode', 'mode', v => v], ['clockPick', 'clock', v => +v]]) $(id).addEventListener('change', e => { const v = f(e.target.value); set(key, v); if (room) room.setRules({ [key]: v }); if (key === 'mode') G.mode = v; render(); });
addEventListener('stagelost', async () => { if (await ask('The picture stopped', 'This device reset its graphics. Your battle is kept.', 'Reload', 'Not now')) location.reload(); });

/* =====================================================================
   The picture under the finger: drag to look round, pinch or scroll for binoculars,
   tap to pass over a cut scene. While placing or moving, ships can be dragged here too.
   ===================================================================== */
const fingers = new Map(), canvas = S.canvas; let hand = null, gap = 0, lastTap = 0;
canvas.addEventListener('pointerdown', e => {
  wake(); used('pointer'); fingers.set(e.pointerId, [e.clientX, e.clientY]); try { canvas.setPointerCapture(e.pointerId); } catch (x) {} body.classList.remove('clean');
  if (fingers.size > 1){ if (hand && hand.ship){ G.grab = null; render(); } hand = null; const [a, b] = [...fingers.values()]; gap = Math.hypot(a[0] - b[0], a[1] - b[1]); return; }
  const h = !stage.photo && canGrip() && S.viewName() === 'fleet' ? S.pickShip(e.clientX, e.clientY, afloat(G.me)) : null; hand = { ship: !!h, far: 0 }; if (h) lift(h.ship, h.k); else { S.look.held = true; canvas.classList.add('held'); }
});
canvas.addEventListener('pointermove', e => {
  const p = fingers.get(e.pointerId); if (!p) return; const dx = e.clientX - p[0], dy = e.clientY - p[1]; fingers.set(e.pointerId, [e.clientX, e.clientY]);
  if (fingers.size > 1){ const [a, b] = [...fingers.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (gap) stage.photo ? S.orbitZoom(d / gap) : S.look.scale(d / gap); gap = d; return; }
  if (!hand) return; hand.far += Math.abs(dx) + Math.abs(dy); if (hand.ship){ if (hand.far > 6){ const q = S.pickSquare(e.clientX, e.clientY); if (q) carry(...q); } } else if (stage.photo) S.orbitBy(dx, dy); else if (G.phase !== 'menu') S.look.drag(dx, dy);
});
const letGo = e => {
  if (!fingers.delete(e.pointerId)) return; const h = hand; if (fingers.size) return; hand = null; gap = 0; S.look.held = false; canvas.classList.remove('held'); if (!h) return; if (h.ship) return drop();
  if (h.far < 9 && e.type === 'pointerup' && !stage.photo){ if (S.canSkip()) return S.skipScene(); const now = performance.now(); if (now - lastTap < 350) S.look.home(); lastTap = now; if (myTurnNow() && G.chosen && !G.plan){ G.chosen = null; render(); } }
};
canvas.addEventListener('pointerup', letGo); canvas.addEventListener('pointercancel', letGo);
canvas.addEventListener('wheel', e => { e.preventDefault(); const k = Math.exp(-e.deltaY * (e.deltaMode ? .03 : .0014)); if (stage.photo) S.orbitZoom(k); else if (G.phase !== 'menu') S.look.scale(k); }, { passive: false });
document.addEventListener('contextmenu', e => { if (coarse || e.target === canvas) e.preventDefault(); }); document.addEventListener('gesturestart', e => e.preventDefault()); document.addEventListener('dblclick', e => e.preventDefault());
addEventListener('pointerdown', e => { used('pointer'); wake(); }, true);

/* =====================================================================
   Keys, remote and controller
   ===================================================================== */
const skipNote = () => { $('skipNote').textContent = last === 'pointer' ? (coarse ? 'Tap to skip' : 'Click to skip') : `${okKey()} to skip`; }; skipNote();
function used(kind){ if (last === kind) return; last = kind; skipNote(); body.classList.toggle('keys', kind !== 'pointer'); if (ready && G.phase !== 'menu') $('chartHint').textContent = hint(); }
stage.onFrame = startInput({
  root: () => [...document.querySelectorAll('dialog[open]')].pop() || (stage.photo ? $('photoBar') : G.phase === 'menu' ? $('title') : $('hud')),
  first: () => { const d = [...document.querySelectorAll('dialog[open]')].pop(); if (d) return d.querySelector('.go:not(:disabled):not([hidden]),button'); if (stage.photo) return $('shotBtn'); if (G.phase === 'menu') return null; if (G.phase === 'place') return $('startBtn').disabled ? chart.field : $('startBtn'); return show === 'radar' || !single.matches ? radar.field : chart.field; },
  board: e => e === radar.field ? radarKeys : e === chart.field ? chartKeys : null, used, look: (x, y) => { if (stage.photo) S.orbitBy(x, y); else if (G.phase !== 'menu') S.look.drag(x, y); }, zoom: k => stage.photo ? S.orbitZoom(k) : S.look.scale(k),
  back(){
    if (S.canSkip()) return S.skipScene(); if (!$('tip').hidden) return untip(); if (stage.photo) return photo(false); const d = [...document.querySelectorAll('dialog[open]')].pop(); if (d) return close(d);
    if (G.phase === 'menu'){ if ($('home').hidden) pane('home'); return; } if (G.plan || G.chosen){ G.plan = null; G.chosen = null; return render(); } if (myTurnNow() && G.aim.length && last === 'pointer'){ G.aim = []; return render(); } pauseMenu();
  },
  key(k){
    if (S.canSkip() && k === 'fire') return S.skipScene(); if (document.querySelector('dialog[open]')) return; if (stage.photo){ if (k === 'photo') photo(false); if (k === 'next') S.nextSubject(); return; } if (k === 'mute') return mute(); if (k === 'full') return fullScreen(); if (k === 'how') return openHow(); if (G.phase === 'menu') return;
    if (k === 'fire') return G.plan ? commitMove() : openFire(); if (k === 'guns') weapon('shell'); if (k === 'planes') weapon(G.weapon === 'bomb' ? 'shell' : 'bomb'); if (k === 'turn' && G.chosen && canGrip()) turnShip(shipById(G.me, G.chosen)); if (k === 'photo') photo(true); if (k === 'log') openLog(); if (k === 'menu') pauseMenu(); if (k === 'home') S.look.home();
    if (k === 'boards' && G.phase === 'battle'){ const to = single.matches ? (show === 'radar' ? 'chart' : 'radar') : document.activeElement === chart.field ? 'radar' : 'chart'; show = to; sheet = true; if (to === 'radar'){ G.plan = null; G.chosen = null; } else if (canGrip() && !G.chosen) choose(1); render(); (to === 'radar' ? radar : chart).field.focus(); }
    if (k === 'next' || k === 'prev'){ const step = k === 'next' ? 1 : -1; if (document.activeElement === chart.field || G.phase === 'place') choose(step); else if (G.foes.length > 1){ for (let n = 0; n < G.foes.length; n++){ G.tgt = (G.tgt + step + G.foes.length) % G.foes.length; if (!foe().out) break; } G.aim = []; render(); } }
  },
});

/* =====================================================================
   Curtain up
   ===================================================================== */
paintIcons(); $('fullBtn').hidden = !canFull; applyPrefs();
S.openStage(() => {
  ready = window.__afloat = true; const code = cleanCode(new URLSearchParams(location.search).get('room'));
  if (resumeRoom()) return; openTitle(); if (code.length === 4){ $('nameBox').value = prefs.name; $('codeBox').value = code; pane('friends'); enter(code); }
}, p => { $('loadBar').firstElementChild.style.transform = `scaleX(${p})`; }).then(() => { $('loading').classList.add('gone'); if (last !== 'pointer') $('home').querySelector('button:not([hidden])').focus(); });

window.__bs = { S, debug: S.debug, get G(){ return G; }, get room(){ return room; }, get frames(){ return stage.frames; }, get last(){ return last; }, render, myTurn, theirTurn, openFire, finish,
  get state(){ return { phase: G.phase, turn: G.turn, busy: G.busy, t: G.t, air: G.air, moves: G.moves, mode: G.mode, streak: G.streak, left: [afloat(G.me).length, FLEET.length - foe().sunk.size], net: room && { code: room.code, players: room.players.length, n: room.n, over: room.L && room.L.over, id: room.id, host: room.host } }; } };
