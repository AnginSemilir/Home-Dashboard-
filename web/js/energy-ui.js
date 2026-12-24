// SPDX-License-Identifier: AGPL-3.0-only
// The phone app's Gas and Electricity screens: what a day, week, month or year cost, a chart of it, and how it compares.
// The figures are the panel's own, left with your relay (energy.js).

import { h, svg } from './util.js';
import { UI } from './icons.js';
import { hhmm, partsInTz, startOfDay, dayKey } from './time.js';
import { renderFuseChart } from './chart.js';
import { money } from './heating.js';
import { energyView, energyFacts, hourly, FURTHEST } from './energy.js';

export const FUEL = { elec: { name: 'Electricity', icon: 'bolt' }, gas: { name: 'Gas', icon: 'flame' } };
const SEGS = { D: 'Day', W: 'Week', M: 'Month', Y: 'Year' };
const LEAST = { hour: { elec: 0.5, gas: 1, pounds: 0.1 }, day: { elec: 5, gas: 15, pounds: 1 }, month: { elec: 100, gas: 300, pounds: 25 } }; // the smallest scale, so a quiet bar isn't tall

const kwh = (k) => `${k >= 100 ? Math.round(k).toLocaleString('en-GB') : k.toFixed(1)} kWh`;
const on = (ms, tz, opts) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, ...opts }).format(new Date(ms));
const shortDay = (ms, tz) => on(ms, tz, { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '');
/** When, in words: "08:00", "midnight yesterday", "21:14 on Tue 22 Dec". */
function pointWords(ms, now, tz) {
  const day = dayKey(ms - 1, tz), t = hhmm(ms, tz) === '00:00' ? 'midnight' : hhmm(ms, tz);
  return day === dayKey(now, tz) ? t : day === dayKey(startOfDay(now, tz, -1), tz) ? `${t} yesterday` : `${t} on ${shortDay(ms - 1, tz)}`;
}
const penceRate = (p) => `${p.toFixed(1)}p`;

/** What a period is called: "Today so far", "Yesterday", "Last 7 days", "8 Dec to 14 Dec", "December so far", "November". */
function periodName(v, now, tz) {
  if (v.view === 'D') return v.back ? 'Yesterday' : 'Today so far';
  if (v.view === 'Y') return `${partsInTz(now, tz).y} so far`;
  if (v.view === 'M') return `${on(v.start + 12 * 3600e3, tz, { month: 'long' })}${v.back ? '' : ' so far'}`;
  const day = (ms) => on(ms, tz, { day: 'numeric', month: 'short' });
  return v.back ? `${day(v.start)} to ${day(v.end - 12 * 3600e3)}` : 'Last 7 days';
}

/** One bar in words: "Tue 15 Dec: £4.12, 62.0 kWh". */
function barSays(b, level, tz) {
  const when = level === 'hour' ? `${hhmm(b.start, tz)} to ${hhmm(b.end, tz)}` : level === 'day' ? shortDay(b.start + 12 * 3600e3, tz) : on(b.start + 864e5, tz, { month: 'long' });
  if (b.estPence && level === 'day') return ['About ', h('b', {}, money(b.pence)), ` ${when}, until gas is read`];
  return [h('b', {}, money(b.pence)), ` for ${kwh(b.kwh)}, ${when}${b.inProgress ? ' so far' : ''}`];
}

/**
 * @param {object} o
 * @param {object|null} o.energy  readEnergy's answer
 * @param {'gas'|'elec'} o.fuel
 * @param {{ view: string, back: number, unit: 'cost'|'kwh', pick: number|null }} o.at  what's on show
 * @param {(change: object) => void} o.set
 * @param {number} o.width  pixels for the chart
 * @param {number} o.fs     the page's text size in pixels
 */
export function drawEnergy({ energy, fuel, at, set, width, fs, now, tz }) {
  const by = hourly(energy, fuel, now, tz), views = Object.keys(SEGS).filter((v) => v !== 'D' || by);
  const view = views.includes(at.view) ? at.view : 'W';
  const v = energyView(energy, { fuel, view, back: Math.min(at.back, FURTHEST[view]), now, tz }), f = energyFacts(energy, { fuel, now, tz });
  const cost = at.unit === 'cost', name = FUEL[fuel].name, T = v.total;

  const seg = (on_, label, change) => h('button', { class: `hs-seg${on_ ? ' on' : ''}`, type: 'button', 'aria-pressed': String(on_), onclick: () => set(change) }, label);
  const step = (by_, label, can) => h('button', { class: 'en-step', type: 'button', 'aria-label': label, disabled: !can, onclick: () => set({ view, back: v.back - by_, pick: null }) }, svg(UI.back));
  const what = { D: 'day', W: 'week', M: 'month', Y: 'year' }[view];
  const when = h('div', { class: 'en-when' }, step(-1, `The ${what} before`, v.back < FURTHEST[view]), h('h2', {}, periodName(v, now, tz)), step(1, `The ${what} after`, v.back > 0));

  const reach = f.newest && !v.back ? `Readings to ${pointWords(f.newest, now, tz)}.` : '';
  const says = !T ? (view === 'D' && !v.back ? 'No readings for today yet.' : `No readings for ${view === 'D' ? 'yesterday' : `this ${what}`}.`)
    : T.estPence > 0 ? `About ${kwh(T.kwh)}. ${money(T.estPence)} of it is estimated, because gas is read about once a day.`
      : `${kwh(T.kwh)}. ${reach}`;
  const sum = h('div', { class: 'en-sum' }, h('b', { class: 'en-big' }, T ? money(T.pence) : '–'),
    h('div', { class: 'hs-segs', role: 'group', 'aria-label': 'Chart shows' }, seg(cost, '£', { unit: 'cost', view }), seg(!cost, 'kWh', { unit: 'kwh', view })), h('p', {}, says));

  const min = LEAST[v.level], box = h('div', { class: 'en-chart' });
  box.append(svg(renderFuseChart({ rows: [{ fuel, label: name, min: min[fuel], hours: v.bars }], stacked: cost, minPounds: min.pounds, level: v.level, now, start: v.start, end: v.end, width, height: Math.round(fs * 15), fs: Math.max(11, fs * 0.78), tz, day: { D: v.back ? 'yesterday' : 'today' }[view] || `this ${what}` })));
  const picked = v.bars.find((b) => b.start === at.pick);
  box.classList.toggle('has-sel', !!picked);
  const marks = box.querySelectorAll('.ch-bar'); // in the same order as what's tapped
  box.querySelectorAll('.ch-hit').forEach((hit, i) => {
    const t = Number(hit.dataset.start);
    marks[i]?.classList.toggle('on', t === at.pick);
    hit.addEventListener('click', () => set({ view, pick: t === at.pick ? null : t }));
  });
  const read = h('p', { class: 'en-read', role: 'status' }, ...(picked ? barSays(picked, v.level, tz) : v.bars.length ? ['Tap a bar for its figures.'] : ['']));

  const row = (label, t, none = '') => (t || none ? h('div', { class: 'en-row' }, h('dt', {}, label), h('dd', {}, t ? [h('span', {}, `${t.estPence > 0 ? 'about ' : ''}${kwh(t.kwh)}`), h('b', {}, money(t.pence))] : h('span', {}, none))) : '');
  const facts = h('dl', { class: 'en-facts' },
    row('Yesterday', f.yesterday, 'Not read yet'),
    f.usual ? row(`Average day, last ${f.usual.days} days`, f.usual) : '',
    row(`${on(now, tz, { month: 'long' })} so far`, f.month),
    row(on(startOfDay(now, tz) - (partsInTz(now, tz).d + 1) * 864e5, tz, { month: 'long' }), f.lastMonth),
    row(`${partsInTz(now, tz).y} so far`, f.year),
    f.unitP ? h('div', { class: 'en-row' }, h('dt', {}, 'What you pay'), h('dd', {}, h('span', {}, f.standingP ? `plus ${Math.round(f.standingP)}p a day` : ''), h('b', {}, `${penceRate(f.unitP)} a kWh`))) : '');
  const old = now - energy.at > 2 * 3600e3;
  return [
    h('div', { class: 'hs-segs en-segs', role: 'group', 'aria-label': 'Period' }, ...views.map((x) => seg(x === view, SEGS[x], { view: x, back: 0, pick: null }))),
    when, sum, box, read, facts,
    h('p', { class: `en-from${old ? ' old' : ''}` }, old ? `The wall panel last sent readings at ${pointWords(energy.at, now, tz)}. It sends them while it's on and signed in to Fuse.`
      : `Costs include the standing charge. The wall panel sent these at ${hhmm(energy.at, tz)}.`),
  ];
}
