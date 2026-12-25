/* =====================================================================
   What this device remembers: settings, the service record, a solo battle
   in progress, and the online battle this tab is in (so a reload can rejoin).
   ===================================================================== */
const read = (store, key) => { try { return JSON.parse(store().getItem(key)); } catch (e) { return null; } };
const write = (store, key, value) => { try { value == null ? store().removeItem(key) : store().setItem(key, JSON.stringify(value)); } catch (e) {} };
const local = () => localStorage, tab = () => sessionStorage;
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

const DEFAULTS = { effects: .8, sea: .6, vibrate: true, confirm: true, fast: false, shake: !still, size: 1, graphics: '', name: '', mode: 'classic', skill: 0, teams: false, clock: 60, seen: {} };
const old = read(local, 'broadside-prefs') || {};
try { if (!('effects' in old) && localStorage.getItem('broadside-sound') === 'off') old.effects = old.sea = 0; } catch (e) {} // the setting from before there were volumes
export const prefs = { ...DEFAULTS, ...old, seen: { ...old.seen } };
export function set(key, value){ prefs[key] = value; write(local, 'broadside-prefs', prefs); }

const kept = read(local, 'broadside-stats') || {};
export const record = { w: kept.w | 0, l: kept.l | 0 };
export function keepScore(won){ record[won ? 'w' : 'l']++; write(local, 'broadside-stats', record); }

export const battle = { load: () => read(local, 'broadside-battle'), save: b => write(local, 'broadside-battle', b) };
export const session = { load: () => read(tab, 'broadside-room'), save: s => write(tab, 'broadside-room', s) };
