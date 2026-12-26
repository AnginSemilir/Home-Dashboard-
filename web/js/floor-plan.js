// SPDX-License-Identifier: AGPL-3.0-only
// The rooms as a heat map on the home's own floor plan. The plan isn't in this code, which is public: Claude leaves it
// with the relay (set_floor_plan in relay/radiators-relay.js), and it's read from there with the access key.
//
// { floors: [{ name, outline, rooms: [{ id?, name?, shape, box?, heater?, open? }], walls, windows, doors, stairs }] }
// Shapes are lists of [x, y] corners, in one unit for every floor. A room's shape is its floor, so the outline (filled
// with the wall colour) shows between rooms. `id` is its radiator; a room without one is left empty.

import { h, clamp } from './util.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const draw = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  el.append(...kids.filter(Boolean));
  return el;
};
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const four = (v) => (Array.isArray(v) && v.length === 4 && v.every(num) ? v : null);
const corners = (v) => (Array.isArray(v) && v.length > 2 && v.every((p) => Array.isArray(p) && p.length === 2 && p.every(num)) ? v : null);
const text = (v) => (typeof v === 'string' ? v.slice(0, 30) : '');

/** Around some corners: [x, y, width, height]. */
export function around(points) {
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return [x, y, Math.max(...xs) - x, Math.max(...ys) - y];
}

/** A plan with only what can be drawn, or null. */
export function readPlan(plan) {
  const floors = (Array.isArray(plan?.floors) ? plan.floors : []).map((f) => ({
    name: text(f?.name), outline: corners(f?.outline),
    rooms: (Array.isArray(f?.rooms) ? f.rooms : []).filter((r) => corners(r?.shape)).map((r) => ({
      id: typeof r.id === 'string' ? r.id : null, name: text(r.name), shape: r.shape, box: four(r.box) || around(r.shape), heater: four(r.heater),
      open: typeof r.open?.id === 'string' && four(r.open.line) ? { id: r.open.id, line: r.open.line } : null,
    })),
    ...Object.fromEntries(['walls', 'windows', 'doors', 'stairs'].map((k) => [k, (Array.isArray(f?.[k]) ? f[k] : []).filter(four)])),
  })).filter((f) => f.outline && f.rooms.length);
  // An opening counts from both sides.
  for (const f of floors) for (const a of f.rooms) { const b = a.open && f.rooms.find((r) => r.id === a.open.id); if (b && !b.open) b.open = { id: a.id, line: a.open.line }; }
  return floors.some((f) => f.rooms.some((r) => r.id)) ? { floors } : null;
}

/** A temperature's colour: blue, through a plain grey at 17°, to orange at 21° and over (the same as heating.css's steps, only smooth). */
export function warmth(c) {
  const p = (clamp(c, 12, 22) - 12) / 10, mix = (hue, x) => `color-mix(in oklab, ${hue} ${Math.round(x * 100)}%, var(--h-mild))`;
  return p < 0.5 ? mix('var(--h-cold)', (0.5 - p) / 0.5) : mix('var(--h-hot)', Math.min(1, (p - 0.5) / 0.4));
}

const path = (shape) => `M${shape.map((p) => p.join(' ')).join('L')}Z`;
let drawn = 0; // gradients need names of their own on the page

/** One floor. `rooms`: id → { c (°C or null), hot (its radiator is on), on (chosen), name, says, note }. */
function drawFloor(f, rooms, tap) {
  const [x, y, w, ht] = around([...f.outline, ...f.rooms.flatMap((r) => r.shape)]), n = ++drawn;
  const defs = draw('defs'), under = draw('g'), over = draw('g', { class: 'fp-over' });
  const el = draw('svg', { viewBox: `${x} ${y} ${w} ${ht}`, 'aria-hidden': 'true' }, defs, draw('path', { class: 'fp-walls', d: path(f.outline) }), under, over);
  const stop = (offset, colour, opacity) => { const s = draw('stop', { offset, 'stop-opacity': opacity }); s.style.stopColor = colour; return s; };
  f.rooms.forEach((r, i) => {
    const s = r.id ? rooms[r.id] : null, d = path(r.shape);
    const p = draw('path', { class: `fp-room${s ? '' : ' none'}${s?.on ? ' on' : ''}`, d, 'data-id': s ? r.id : null });
    under.append(p);
    if (!s) return;
    p.addEventListener('click', () => tap(r.id));
    if (s.c == null) { p.classList.add('unknown'); return; }
    p.style.setProperty('--tc', warmth(s.c));
    // Open to another room: the two colours run into each other.
    const c2 = r.open && rooms[r.open.id]?.c;
    if (c2 != null) {
      const [x1, y1, x2, y2] = r.open.line, mx = (x1 + x2) / 2, my = (y1 + y2) / 2, [bx, by, bw, bh] = around(r.shape);
      const flat = Math.abs(x2 - x1) > Math.abs(y2 - y1), into = flat ? Math.sign(by + bh / 2 - my) * bh * 0.75 : Math.sign(bx + bw / 2 - mx) * bw * 0.75;
      const g = draw('linearGradient', { id: `fp-open-${n}-${i}`, gradientUnits: 'userSpaceOnUse', x1: mx, y1: my, x2: flat ? mx : mx + into, y2: flat ? my + into : my },
        stop(0, `color-mix(in srgb, ${warmth((s.c + c2) / 2)} var(--fp-fill), var(--bg))`), stop(1, `color-mix(in srgb, ${warmth(s.c)} var(--fp-fill), var(--bg))`));
      defs.append(g);
      p.style.fill = `url(#${g.id})`;
    }
    if (!r.heater) return;
    const [x1, y1, x2, y2] = r.heater;
    if (s.hot) {
      const g = draw('radialGradient', { id: `fp-hot-${n}-${i}`, gradientUnits: 'userSpaceOnUse', cx: (x1 + x2) / 2, cy: (y1 + y2) / 2, r: Math.max(r.box[2], r.box[3]) * 0.62 }, stop(0, 'var(--fp-glow)', 0.95), stop(0.45, 'var(--fp-glow)', 0.35), stop(1, 'var(--fp-glow)', 0));
      defs.append(g);
      const glow = draw('path', { class: 'fp-glow', d });
      glow.style.fill = `url(#${g.id})`;
      under.append(glow);
    }
    over.append(draw('g', { class: `fp-rad${s.hot ? ' hot' : ''}` }, draw('line', { x1, y1, x2, y2 }), draw('line', { class: 'fins', x1, y1, x2, y2 })));
  });
  const rects = (list, cls) => list.map(([a, b, c, e]) => draw('rect', { class: cls, x: a, y: b, width: c, height: e }));
  const lines = (list, cls) => list.map(([x1, y1, x2, y2]) => draw('line', { class: cls, x1, y1, x2, y2 }));
  // A flight of stairs: a tread every so often along its longer side.
  const treads = f.stairs.flatMap(([a, b, c, e]) => { const long = c > e ? c : e, k = Math.max(3, Math.round(long / 11)); return Array.from({ length: k + 1 }, (_, i) => (c > e ? [a + (c * i) / k, b, a + (c * i) / k, b + e] : [a, b + (e * i) / k, a + c, b + (e * i) / k])); });
  over.prepend(...lines(treads, 'fp-tread'), ...rects(f.walls, 'fp-walls'), ...lines(f.doors, 'fp-door'), ...lines(f.windows, 'fp-window'));
  // Labels are ordinary buttons over the drawing, so their words keep their size and the keyboard and screen readers get at them.
  const at = ([a, b, c, e]) => ({ left: `${((a - x) / w) * 100}%`, top: `${((b - y) / ht) * 100}%`, width: `${(c / w) * 100}%`, height: `${(e / ht) * 100}%` });
  const labels = f.rooms.map((r) => {
    const s = r.id && rooms[r.id];
    if (!s) return r.name ? h('span', { class: 'fp-label none', style: at(r.box) }, h('span', { class: 'fp-name' }, r.name)) : null;
    return h('button', { class: `fp-label${s.on ? ' on' : ''}${s.busy ? ' busy' : ''}${s.c == null ? ' unknown' : ''}`, type: 'button', style: at(r.box), 'data-id': r.id, 'aria-label': s.says, 'aria-pressed': s.on == null ? null : String(s.on), onclick: () => tap(r.id) },
      h('span', { class: 'fp-name' }, r.name || s.name), h('span', { class: 'fp-temp' }, s.c == null ? '–' : `${s.c.toFixed(1)}°`), s.note ? h('span', { class: 'fp-note' }, s.note) : null);
  });
  const size = h('div', { class: 'fp-floor' }, el, ...labels);
  size.style.aspectRatio = `${w} / ${ht}`;
  return { w, ht, el: h('figure', { class: 'fp-level', 'aria-label': f.name }, h('figcaption', {}, f.name), size) };
}

/**
 * The whole plan: the floors side by side at one scale, standing on the same line (the front of the house), with the key
 * in the space above the shorter ones. `key`: more to say in it.
 */
export function drawPlan(plan, rooms, tap, key = []) {
  const floors = plan.floors.map((f) => drawFloor(f, rooms, tap)), tall = Math.max(...floors.map((f) => f.ht));
  const scale = h('div', { class: 'fp-key' }, h('div', { class: 'fp-scale', 'aria-hidden': 'true' }), h('div', { class: 'fp-ticks', 'aria-hidden': 'true' }, h('span', {}, '12°'), h('span', {}, '17°'), h('span', {}, '22°')), ...key);
  const spare = floors.findIndex((f) => f.ht < tall * 0.8);
  const el = h('div', { class: 'fp' }, ...floors.map((f, i) => {
    const col = h('div', { class: 'fp-col' }, i === spare ? scale : null, f.el);
    col.style.flex = `${f.w} ${f.w} 0`;
    return col;
  }));
  // How wide it may get before it's too tall for the screen (heating.css).
  el.style.setProperty('--fp-ratio', String(floors.reduce((t, f) => t + f.w, 0) / tall));
  return spare < 0 ? [el, scale] : [el];
}
