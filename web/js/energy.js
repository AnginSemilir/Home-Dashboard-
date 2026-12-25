// SPDX-License-Identifier: AGPL-3.0-only
// Gas and electricity for the phone app. Fuse allows one sign-in, and the panel has it, so the panel leaves its
// readings with your relay (packEnergy) and the phone reads them from there (readEnergy). Then what a screen shows:
// a day by the hour, a week or month by the day, or a year by the month, and how it compares (energyView).

import { partsInTz, dayKey, localToMs, startOfDay, DEFAULT_TZ } from './time.js';
import { dayTotals, isEvenSpread, gasEstimate } from './fuse.js';

const pad2 = (n) => String(n).padStart(2, '0');
const firstOfMonth = (y, m, tz) => startOfDay(localToMs(`${y}-${pad2(m)}-01T12:00`, tz), tz);
/** A month (`back`: 0 this one, −1 the one before): { key, level: 'day', year, month, start, end }. */
export function monthOf(now, back = 0, tz = DEFAULT_TZ) {
  const p = partsInTz(now, tz);
  let y = p.y, m = p.m + back;
  while (m < 1) { m += 12; y--; }
  return { key: `M:${y}-${pad2(m)}`, level: 'day', year: y, month: m, start: firstOfMonth(y, m, tz), end: m === 12 ? firstOfMonth(y + 1, 1, tz) : firstOfMonth(y, m + 1, tz) };
}
/** This year: { key, level: 'month', year, start, end }. */
export function yearOf(now, tz = DEFAULT_TZ) {
  const y = partsInTz(now, tz).y;
  return { key: `Y:${y}`, level: 'month', year: y, start: firstOfMonth(y, 1, tz), end: firstOfMonth(y + 1, 1, tz) };
}

// ---------- To and from the relay ----------
const FUELS = ['elec', 'gas'];
const KEY = /^(\d{4}-\d{2}-\d{2}|M:\d{4}-\d{2}|Y:\d{4})$/;
const SHARED_HEATING = ['sizes', 'noValve', 'baseKwh', 'gasP']; // what the costs need, so the phone's match the panel's
const round = (x) => Math.round(x * 1000) / 1000;

/**
 * What the panel leaves with the relay: today's and yesterday's hours, two months' days and this year's months, for each
 * fuel, the radiator sizes, and where the panel is to the nearest 0.1° (about 10 km), for the outdoor temperature in
 * the relay's heating history. No name, address or account.
 */
export function packEnergy({ days = {}, ranges = {}, pid, heating = {}, weather = {} }) {
  const bars = (list) => (list || []).map((b) => [b.start, b.end, round(b.kwh), round(b.pence), round(b.standingP || 0), b.inProgress ? 1 : 0]);
  const periods = {}, has = { elec: false, gas: false };
  for (const [key, d] of Object.entries({ ...days, ...ranges })) {
    if (d?.pid !== pid || !KEY.test(key)) continue;
    periods[key] = { elec: bars(d.elec), gas: bars(d.gas) };
    for (const f of FUELS) if (d.has?.[f]) has[f] = true;
  }
  const near = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : null);
  const place = near(weather.lat) != null && near(weather.lon) != null ? { lat: near(weather.lat), lon: near(weather.lon) } : null;
  return { v: 1, has, periods, heating: Object.fromEntries(SHARED_HEATING.map((k) => [k, heating[k]])), ...(place ? { place } : {}) };
}

/** The relay's answer, checked: { at, has, periods, heating }, or null if nothing has been left there. */
export function readEnergy(got, now = Date.now()) {
  const d = got?.data;
  if (!d || d.v !== 1 || !Number.isFinite(got.agoMs)) return null;
  const bars = (list) => (Array.isArray(list) ? list : []).filter((b) => Array.isArray(b) && b.length >= 6 && b.every(Number.isFinite) && b[1] > b[0])
    .map(([start, end, kwh, pence, standingP, sofar]) => ({ start, end, kwh, pence, standingP, inProgress: !!sofar }));
  const periods = {};
  for (const [key, p] of Object.entries(d.periods || {})) if (KEY.test(key)) periods[key] = { elec: bars(p?.elec), gas: bars(p?.gas) };
  const hs = d.heating || {}, heating = {};
  if (hs.sizes && typeof hs.sizes === 'object') heating.sizes = Object.fromEntries(Object.entries(hs.sizes).filter(([, v]) => typeof v === 'string'));
  if (typeof hs.noValve === 'string') heating.noValve = hs.noValve;
  for (const k of ['baseKwh', 'gasP']) if (Number.isFinite(Number(hs[k])) && hs[k] !== null) heating[k] = Number(hs[k]);
  return { at: now - got.agoMs, has: { elec: d.has?.elec === true, gas: d.has?.gas === true }, periods, heating };
}

/** Two months of daily gas, for matching the rooms' costs to the meter. */
export const gasBars = (energy) => Object.entries(energy?.periods || {}).filter(([k]) => k.startsWith('M:')).sort().flatMap(([, p]) => p.gas);

// ---------- What a screen shows ----------
const add = (bars) => bars.reduce((t, b) => ({ kwh: t.kwh + b.kwh, pence: t.pence + b.pence, standingP: t.standingP + (b.standingP || 0), estPence: t.estPence + (b.estPence || 0) }), { kwh: 0, pence: 0, standingP: 0, estPence: 0 });
/** How far back each view goes: the panel shares two days of hours and two months of days. */
export const FURTHEST = { D: 1, W: 3, M: 1, Y: 0 };

/** Does this fuel's meter report through the day? Gas usually reports once a day, which Fuse may share out over the hours. */
export function hourly(energy, fuel, now, tz = DEFAULT_TZ) {
  if (fuel === 'elec') return true;
  const hours = [0, -1].map((n) => energy.periods[dayKey(startOfDay(now, tz, n), tz)]?.gas || []);
  return hours.some((x) => dayTotals(x).kwh > 0) && !hours.some((x) => isEvenSpread(x));
}

/**
 * This month's and last month's days for a fuel. Today is as its hours add up (the month's own can be behind). Gas's
 * newest days, which haven't been read yet, are the average of the week before, as on the panel (`estPence`).
 */
function dailyBars(energy, fuel, now, tz) {
  const today = startOfDay(now, tz), hours = energy.periods[dayKey(now, tz)]?.[fuel] || [];
  let bars = [-1, 0].flatMap((n) => energy.periods[monthOf(now, n, tz).key]?.[fuel] || []);
  if (fuel === 'gas') {
    const { avg, trailing } = gasEstimate(bars, { now, tz });
    if (!avg) return bars;
    const late = new Set(trailing.map((t) => t.start));
    bars = [...bars.filter((b) => !late.has(b.start)), ...trailing.map((t) => ({ start: t.start, end: t.end, kwh: avg.kwh * t.weight, pence: avg.pence * t.weight, estPence: avg.pence * t.weight, standingP: 0, inProgress: true }))];
  }
  const t = hourly(energy, fuel, now, tz) ? add(hours) : null;
  return t?.kwh > 0 ? [...bars.filter((b) => b.start !== today), { ...t, start: today, end: startOfDay(now, tz, 1), inProgress: true }] : bars;
}

/**
 * One fuel over a period. `view`: D (a day by the hour), W (7 days), M (a month by the day) or Y (this year by the
 * month); `back`: how many of those ago.
 * @returns {{ view, back, level: 'hour'|'day'|'month', start: number, end: number, bars: object[],
 *   total: { kwh: number, pence: number, estPence: number } | null }}  total null: nothing for it
 */
export function energyView(energy, { fuel, view, back = 0, now = Date.now(), tz = DEFAULT_TZ }) {
  const daily = dailyBars(energy, fuel, now, tz);
  const within = (bars, a, b) => bars.filter((x) => x.start >= a && x.start < b);
  let start, end, level = 'day', bars;
  if (view === 'D') {
    start = startOfDay(now, tz, -back); end = startOfDay(now, tz, 1 - back); level = 'hour';
    bars = energy.periods[dayKey(start, tz)]?.[fuel] || [];
  } else if (view === 'W') {
    start = startOfDay(now, tz, -6 - 7 * back); end = startOfDay(now, tz, 1 - 7 * back);
    bars = within(daily, start, end);
  } else if (view === 'M') {
    ({ start, end } = monthOf(now, -back, tz));
    bars = within(daily, start, end);
  } else {
    ({ start, end } = yearOf(now, tz)); level = 'month';
    // This month and last as their days add up, so they agree with the months' own pages.
    bars = (energy.periods[yearOf(now, tz).key]?.[fuel] || []).filter((b) => b.start < now);
    for (const m of [monthOf(now, -1, tz), monthOf(now, 0, tz)]) {
      const mine = within(daily, m.start, m.end);
      if (mine.length && m.start >= start) bars = [...bars.filter((b) => b.start !== m.start), { start: m.start, end: m.end, ...add(mine), inProgress: m.end > now }];
    }
  }
  const total = add(bars);
  return { view, back, level, start, end, bars, total: total.kwh > 0 ? total : null };
}

/** The figures under the chart: yesterday, a usual day, this month and last, this year, and the price paid. Null: not known. */
export function energyFacts(energy, { fuel, now = Date.now(), tz = DEFAULT_TZ }) {
  const daily = dailyBars(energy, fuel, now, tz), today = startOfDay(now, tz), yesterday = startOfDay(now, tz, -1);
  const done = daily.filter((b) => b.start < today && b.kwh > 0 && !b.estPence);
  const recent = done.filter((b) => b.start >= startOfDay(now, tz, -8)).slice(-7), week = add(recent);
  const of = (view, back = 0) => energyView(energy, { fuel, view, back, now, tz }).total;
  const unitP = week.kwh > 0 ? (week.pence - week.standingP) / week.kwh : null;
  return {
    yesterday: done.find((b) => b.start === yesterday) || null,
    usual: recent.length >= 3 ? { kwh: week.kwh / recent.length, pence: week.pence / recent.length, days: recent.length } : null,
    month: of('M'), lastMonth: of('M', 1), year: of('Y'),
    unitP: unitP > 0 ? unitP : null, standingP: recent.at(-1)?.standingP || null,
    newest: newest(energy, fuel, now, tz),
  };
}

/** When a fuel's newest reading ends. */
function newest(energy, fuel, now, tz) {
  if (hourly(energy, fuel, now, tz)) {
    const t = [0, -1].map((n) => dayTotals(energy.periods[dayKey(startOfDay(now, tz, n), tz)]?.[fuel]).last || 0);
    if (Math.max(...t)) return Math.max(...t);
  }
  return dailyBars(energy, fuel, now, tz).filter((b) => b.kwh > 0 && !b.inProgress).at(-1)?.end || null;
}
