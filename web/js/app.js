// Shared application state + tiny router.
import * as Native from './bridge.js';
import { settings } from './store.js';

export const S = {
  doc: null,          // current document session (see viewer.js)
  screen: 'home',
  editing: false,
};
export const actions = {};      // late-bound cross-module actions (filled in main.js)
const handlers = new Set();
export const onScreen = (fn) => handlers.add(fn);

export function applyTheme() {
  const r = document.documentElement;
  if (settings.theme === 'system') r.removeAttribute('data-theme'); else r.setAttribute('data-theme', settings.theme);
  syncBars();
}

export function syncBars() {
  const cs = getComputedStyle(document.documentElement);
  const surface = cs.getPropertyValue('--surface').trim() || '#ffffff';
  const hex = surface.startsWith('#') ? surface : '#ffffff';
  const n = parseInt(hex.slice(1), 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  Native.setBars(hex, lum > 0.55, hex, lum > 0.55);
}

export function show(name) {
  S.screen = name;
  document.querySelectorAll('.screen').forEach((el) => { el.hidden = el.id !== 'screen-' + name; });
  handlers.forEach((fn) => fn(name));
}
