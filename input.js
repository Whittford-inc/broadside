/* =====================================================================
   Keyboard, TV remote and game controller, turned into the same few actions.
   Arrow keys, a remote's ring and a controller's pad all move the focus from
   control to control, and each board takes them over while it has the focus.
   ===================================================================== */
const DIRS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }, STEP = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
const BACK = new Set(['Escape', 'GoBack', 'BrowserBack', 'XF86Back']), BACK_CODES = new Set([10009, 461]); // Samsung and LG remotes

/* api: root() the part of the page in play; first() what to focus when nothing is; board(el) the board object an element belongs to, if any
   (with key(dir) returning false at the edge, and ok()); back(), key(name), look(x, y), zoom(k), used(kind) */
export function startInput(api){
  const usable = () => [...api.root().querySelectorAll('button,a[href],input,select,[tabindex="0"]')].filter(e => !e.disabled && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
  const land = e => { if (e.type === 'radio' && document.activeElement?.name !== e.name) e = [...api.root().querySelectorAll(`input[name="${e.name}"]`)].find(r => r.checked) || e; e.focus(); e.scrollIntoView?.({ block: 'nearest' }); };
  function go(dir){
    const cur = document.activeElement, list = usable(), b = api.board(cur); if (b && b.key(dir)) return true;
    if (!list.includes(cur)){ const f = api.first() || list[0]; if (f) land(f); return true; }
    if (cur.type === 'range' && (dir === 'left' || dir === 'right')){ dir === 'left' ? cur.stepDown() : cur.stepUp(); cur.dispatchEvent(new Event('input', { bubbles: true })); return true; }
    const a = cur.getBoundingClientRect(), [dx, dy] = STEP[dir]; let best = null, least = 1e9;
    for (const e of list){
      if (e === cur) continue; const r = e.getBoundingClientRect();
      const ahead = dx ? (dx > 0 ? r.left - a.right : a.left - r.right) : (dy > 0 ? r.top - a.bottom : a.top - r.bottom), mid = dx ? (r.left + r.right - a.left - a.right) / 2 * dx : (r.top + r.bottom - a.top - a.bottom) / 2 * dy; if (mid < 4 || ahead < -Math.min(dx ? r.width : r.height, dx ? a.width : a.height) * .6) continue;
      const side = dx ? Math.max(0, r.top - a.bottom, a.top - r.bottom) + Math.abs(r.top + r.bottom - a.top - a.bottom) * .15 : Math.max(0, r.left - a.right, a.left - r.right) + Math.abs(r.left + r.right - a.left - a.right) * .15, cost = Math.max(0, ahead) + side * 2.4; if (cost < least){ least = cost; best = e; }
    }
    if (!best) return false;
    if (best.type === 'radio' && cur.type === 'radio' && best.name === cur.name){ best.checked = true; best.dispatchEvent(new Event('change', { bubbles: true })); }
    land(best); return true;
  }
  function press(){ // OK on a remote, A on a controller
    const e = document.activeElement, b = api.board(e); if (b) return b.ok();
    if (!usable().includes(e)){ const f = api.first(); if (f) land(f); return; }
    if (e.tagName === 'SELECT'){ e.selectedIndex = (e.selectedIndex + 1) % e.length; e.dispatchEvent(new Event('change', { bubbles: true })); } else e.click();
  }

  addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return; const at = e.target, typing = at.tagName === 'INPUT' && !['radio', 'checkbox', 'range'].includes(at.type);
    api.used('keys');
    if (BACK.has(e.key) || BACK_CODES.has(e.keyCode)){ e.preventDefault(); return api.back(); }
    if (typing) return;
    const dir = DIRS[e.key]; if (dir){ if (at.tagName === 'SELECT' && (dir === 'up' || dir === 'down')) return; e.preventDefault(); return void go(dir); }
    const b = api.board(at); if (b && e.key === 'Enter'){ e.preventDefault(); if (!e.repeat) b.ok(); return; }
    if (e.key === ' ' && (b || at === document.body)){ e.preventDefault(); if (!e.repeat) api.key('fire'); return; }
    const name = { 1: 'guns', 2: 'planes', 3: 'boards', r: 'turn', q: 'prev', e: 'next', '[': 'prev', ']': 'next', p: 'photo', m: 'mute', f: 'full', h: 'how', l: 'log' }[e.key.toLowerCase()];
    if (name && !e.repeat){ e.preventDefault(); return api.key(name); }
    if ('wasd'.includes(e.key.toLowerCase()) && e.key.length === 1) held.add(e.key.toLowerCase());
  });
  const held = new Set(); addEventListener('keyup', e => held.delete(e.key.toLowerCase())); addEventListener('blur', () => held.clear());

  /* a controller has no events of its own, so it is read once a frame */
  const was = [], rep = { dir: null, t: 0 }; const NAMES = { 2: 'planes', 3: 'boards', 4: 'prev', 5: 'next', 8: 'log', 9: 'menu', 10: 'turn', 11: 'home' };
  return dt => {
    if (held.size) api.look(((held.has('a') ? 1 : 0) - (held.has('d') ? 1 : 0)) * 420 * dt, ((held.has('w') ? 1 : 0) - (held.has('s') ? 1 : 0)) * 300 * dt);
    const pad = navigator.getGamepads && [...navigator.getGamepads()].find(p => p && p.connected && p.buttons.length > 9); if (!pad) return;
    const on = k => pad.buttons[k] && pad.buttons[k].pressed, ax = k => { const v = pad.axes[k] || 0; return Math.abs(v) < .18 ? 0 : v; };
    pad.buttons.forEach((_, k) => { const now = on(k), then = was[k]; was[k] = now; if (!now || then) return; api.used('pad'); if (k === 0) press(); else if (k === 1) api.back(); else if (NAMES[k]) api.key(NAMES[k]); });
    const dir = on(12) || ax(1) < -.55 ? 'up' : on(13) || ax(1) > .55 ? 'down' : on(14) || ax(0) < -.55 ? 'left' : on(15) || ax(0) > .55 ? 'right' : null;
    if (dir !== rep.dir){ rep.dir = dir; rep.t = .34; if (dir){ api.used('pad'); go(dir); } } else if (dir && (rep.t -= dt) <= 0){ rep.t = .11; go(dir); }
    if (ax(2) || ax(3)) api.look(-ax(2) * 620 * dt, -ax(3) * 420 * dt);
    const z = (pad.buttons[7]?.value || 0) - (pad.buttons[6]?.value || 0); if (Math.abs(z) > .1) api.zoom(Math.exp(z * dt * 1.6));
  };
}
