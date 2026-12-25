/* The interface's own drawings: one stroke weight, no fills, 24 units square. */
const P = {
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.4"/>',
  sound: '<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4zM15.5 9.2a4 4 0 0 1 0 5.6M18 6.8a7.4 7.4 0 0 1 0 10.4"/>',
  mute: '<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4zM16 9.5l5 5M21 9.5l-5 5"/>',
  down: '<path d="M6 9.5l6 6 6-6"/>', up: '<path d="M6 14.5l6-6 6 6"/>',
  gun: '<path d="M3 18h12v-4.5a3 3 0 0 0-3-3H8.5a5.5 5.5 0 0 0-5.5 5.5zM12 11.5l9-5M13.4 14l8-4.5"/>',
  plane: '<path d="M12 3c1 0 1.5 1.4 1.5 3v3l7.5 3.4v2.2l-7.500-1.800v4.200l2.700 1.900v1.600L12 19.600l-4.200.9v-1.600l2.700-1.900v-4.200L3 14.600v-2.200L10.500 9V6c0-1.600.5-3 1.500-3z"/>',
  move: '<path d="M12 3v18M3 12h18M12 3L9.500 5.500M12 3l2.500 2.500M12 21l-2.500-2.500M12 21l2.500-2.500M3 12l2.500-2.500M3 12l2.500 2.500M21 12l-2.500-2.500M21 12l-2.500 2.500"/>',
  turn: '<path d="M19 12a7 7 0 1 1-2.200-5.100M17.500 3v4.200h-4.200"/>',
  shuffle: '<path d="M4 7h3.500l8 10H20M4 17h3.500l2.300-2.900M13.200 9.900L15.500 7H20M17.500 4.500L20 7l-2.500 2.500M17.500 14.500L20 17l-2.500 2.500"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  share: '<path d="M12 15V4M8.500 7L12 3.500 15.500 7M7 11H5v9h14v-9h-2"/>',
  tick: '<path d="M5 12.500l4.500 4.500L19 7.500"/>',
};
export const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${P[name]}</svg>`;
export function setIcon(e, name){ if (e.dataset.drawn === name) return; e.dataset.drawn = name; const old = e.querySelector(':scope > svg'); if (old) old.remove(); e.insertAdjacentHTML('afterbegin', icon(name)); }
export function paintIcons(){ document.querySelectorAll('[data-icon]').forEach(e => setIcon(e, e.dataset.icon)); }
