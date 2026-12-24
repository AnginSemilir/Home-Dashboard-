// SPDX-License-Identifier: AGPL-3.0-only
// The phone app's Settings: its colours and text size (kept in this browser, apart from the panel's own settings), how
// long a one-tap boost lasts, and this phone's connection.

import { h, svg } from './util.js';
import { UI } from './icons.js';

const KEPT = 'heating.app.look.v1';
const COLOURS = { auto: 'Auto', day: 'Day', sepia: 'Sepia', night: 'Night' };
const SIZES = { normal: 'Normal', large: 'Large' };
const BOOSTS = [['30', '30 min'], ['60', '1 hour'], ['120', '2 hours']];
const BAR = { day: '#f4f5f7', sepia: '#f3e9d2', night: '#0a0b0d' }; // the phone's own bar, the same as the page (--bg)

/** What was chosen, or as the phone is: { colours, size }. */
export function loadLook() {
  let kept = null;
  try { kept = JSON.parse(localStorage.getItem(KEPT)); } catch { /* as if new */ }
  return { colours: Object.hasOwn(COLOURS, kept?.colours) ? kept.colours : 'auto', size: Object.hasOwn(SIZES, kept?.size) ? kept.size : 'normal' };
}
export function saveLook(look) { try { localStorage.setItem(KEPT, JSON.stringify(look)); } catch { /* it lasts until the app closes */ } }

/** Put it on the page. Sepia is the light theme with its own paper and inks. */
export function applyLook(look, phoneIsLight) {
  const tone = look.colours === 'auto' ? (phoneIsLight ? 'day' : 'night') : look.colours, root = document.documentElement;
  const theme = tone === 'night' ? 'dark' : 'light';
  Object.assign(root.dataset, { theme, tone, size: look.size });
  root.style.colorScheme = theme;
  document.querySelector('meta[name="theme-color"]').content = BAR[tone];
}

/**
 * @param {object} o
 * @param {{ colours: string, size: string }} o.look
 * @param {(change: object) => void} o.setLook
 * @param {string} o.boostMin  minutes
 * @param {(min: string) => void} o.setBoost
 * @param {string} o.connection  how the connection is, in a word or two
 * @param {string} o.about  the line at the end
 */
export function drawSettings({ look, setLook, boostMin, setBoost, connection, about, share, connect }) {
  const group = (name, ...rows) => h('section', { class: 'st-group' }, h('h2', {}, name), ...rows);
  const choice = (label, options, now, set) => h('div', { class: 'st-row' }, h('span', {}, label),
    h('div', { class: 'hs-segs', role: 'group', 'aria-label': label }, ...options.map(([v, words]) => h('button', { class: `hs-seg${v === now ? ' on' : ''}`, type: 'button', 'aria-pressed': String(v === now), onclick: () => set(v) }, words))));
  const link = (ico, label, value, onclick) => h('button', { class: 'st-row st-link', type: 'button', onclick }, svg(UI[ico]), h('span', {}, label), value ? h('small', {}, value) : '', svg(UI.back));
  return [h('div', { class: 'st' },
    group('Appearance',
      h('div', { class: 'st-colours', role: 'group', 'aria-label': 'Colours' }, ...Object.entries(COLOURS).map(([v, name]) => h('button', { class: `st-colour${v === look.colours ? ' on' : ''}`, type: 'button', 'aria-pressed': String(v === look.colours), onclick: () => setLook({ colours: v }) },
        h('i', { class: `sw-${v}`, 'aria-hidden': 'true' }, h('b', {}, 'A'), h('b', {}, 'a')), name))),
      look.colours === 'auto' ? h('p', {}, 'Auto follows this phone\'s own setting.') : '',
      choice('Text size', Object.entries(SIZES), look.size, (size) => setLook({ size }))),
    group('Heating', choice('One-tap boost', BOOSTS, String(boostMin), setBoost)),
    group('Phones', link('phone', 'Add another phone', '', share), link('gear', 'Connection', connection, connect)),
    h('p', { class: 'st-about' }, about))];
}
