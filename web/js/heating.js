// SPDX-License-Identifier: AGPL-3.0-only
// The Heating screen's working-out, with nothing drawn: what each room's schedule says now, changes to a day's
// schedule, what to call a room's state, and what each room's heating is likely to have cost.
// A day's schedule is [{ at: minutes since midnight, c: °C }, …], starting at 0; each period lasts until the next.

import { partsInTz, dayKey, localToMs, startOfDay, weekdayShort, hhmm, DEFAULT_TZ } from './time.js';
import { clamp } from './util.js';
import { MIN_C, MAX_C, toStep } from './radiators.js';

export const DAYS = ['mon', 'tues', 'wed', 'thur', 'fri', 'sat', 'sun'];
export const DAY_NAME = { mon: 'Monday', tues: 'Tuesday', wed: 'Wednesday', thur: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
export const DAY_SHORT = { mon: 'Mon', tues: 'Tue', wed: 'Wed', thur: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const FROM_SHORT = { Mon: 'mon', Tue: 'tues', Wed: 'wed', Thu: 'thur', Fri: 'fri', Sat: 'sat', Sun: 'sun' };
export const MAX_PERIODS = 6; // what the valve holds for a day
export const SNAP = 15; // minutes: the editor's steps
export const NURSERY_MAX = 20; // the Lullaby Trust's advice for a room a baby sleeps in is 16–20°C
export const BOOST_MAX_C = 23;

/** "Kitchen radiator" is the kitchen, on a screen that is all radiators. */
export const roomName = (name) => String(name || '').replace(/\s*(radiator|trv)\s*$/i, '').trim() || String(name || '');
export const isNursery = (name) => /nursery|baby/i.test(name || '');

/** 0–100: how warm a temperature looks (the colour runs from cold at 12° to hot at 22°). */
export const heatPct = (c) => Math.round(clamp((c - 12) / 10, 0, 1) * 100);

export const deg = (c) => (c == null ? '–' : `${Number.isInteger(c) ? c : c.toFixed(1)}°`);
export const clock = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** Which of the schedule's days an instant is in. */
export const dayOf = (ms, tz = DEFAULT_TZ) => FROM_SHORT[weekdayShort(ms, tz)] || DAYS[0];
export const minuteOf = (ms, tz = DEFAULT_TZ) => { const p = partsInTz(ms, tz); return p.h * 60 + p.min; };

const known = (week) => !!week && DAYS.every((d) => Array.isArray(week[d]) && week[d].length);

/**
 * What the schedule says at `now`, and when that next changes: { c, next: { at: ms, c } | null }.
 * Null if the schedule isn't known; `next` is null when it is the same temperature all week.
 */
export function planAt(week, now, tz = DEFAULT_TZ) {
  if (!known(week)) return null;
  const min = minuteOf(now, tz);
  const c = week[dayOf(now, tz)].filter((p) => p.at <= min).at(-1).c;
  for (let i = 0; i < 8; i++) {
    const day = startOfDay(now, tz, i);
    for (const p of week[dayOf(day + 12 * 3600e3, tz)]) {
      if ((i === 0 && p.at <= min) || p.c === c) continue;
      return { c, next: { at: localToMs(`${dayKey(day + 12 * 3600e3, tz)}T${clock(p.at)}`, tz), c: p.c } };
    }
  }
  return { c, next: null };
}

/** The target to show: the schedule's own (eWeLink's can lag behind a change), or what the room is held at. */
export function targetOf(r, now, tz = DEFAULT_TZ) {
  if (r.boost) return r.boost.c;
  if (r.mode === 'schedule') return planAt(r.week, now, tz)?.c ?? r.targetC;
  return r.targetC;
}

/** "21:00", or with the day when it isn't today or tonight's small hours. */
export function whenWords(ms, now, tz = DEFAULT_TZ) {
  const t = hhmm(ms, tz);
  if (dayKey(ms, tz) === dayKey(now, tz)) return t;
  if (dayKey(ms, tz) === dayKey(startOfDay(now, tz, 1) + 12 * 3600e3, tz)) return `${t} tomorrow`;
  return `${t} on ${DAY_SHORT[dayOf(ms, tz)]}`;
}

/** "Thu 7 Jan": the day a room is back in use; with the time if that isn't the start of the day. */
export function dateWords(ms, tz = DEFAULT_TZ) {
  if (minuteOf(ms, tz) >= 1435) ms += 5 * 60e3; // a clock a little out: that's midnight
  const d = `${DAY_SHORT[dayOf(ms, tz)]} ${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: tz }).format(new Date(ms))}`;
  return minuteOf(ms, tz) < 5 ? d : `${hhmm(ms, tz)} on ${d}`;
}

/** "42 min", "1 h 20", "3 days": time left on a boost. */
export function leftText(ms) {
  const m = Math.max(1, Math.ceil(ms / 60e3 - 0.05));
  if (m < 60) return `${m} min`;
  if (m < 24 * 60) return m % 60 ? `${Math.floor(m / 60)} h ${m % 60}` : `${m / 60} h`;
  const d = Math.round(m / 1440);
  return `${d} day${d === 1 ? '' : 's'}`;
}

/** A room's state in a few words: { key, text }. `key` drives how it looks. */
export function stateOf(r, now, tz = DEFAULT_TZ) {
  if (!r.online) return { key: 'offline', text: 'Offline: check its batteries' };
  if (r.boost?.away) return { key: 'away', text: `Not in use until ${dateWords(r.boost.until, tz)}` };
  if (r.boost) {
    const left = leftText(r.boost.until - now);
    return r.boost.c <= (r.tempC ?? r.boost.c) ? { key: 'boost', text: `At ${deg(r.boost.c)} for ${left}` } : { key: 'boost', text: `Boost to ${deg(r.boost.c)}, ${left} left` };
  }
  if (r.mode === 'off') return { key: 'off', text: 'Off' };
  if (r.mode === 'manual') return { key: r.heating ? 'heating' : 'held', text: `${r.heating ? 'Warming to' : 'Held at'} ${deg(r.targetC)}` };
  const plan = planAt(r.week, now, tz);
  const target = plan?.c ?? r.targetC;
  const then = plan?.next ? `${deg(plan.next.c)} from ${whenWords(plan.next.at, now, tz)}` : '';
  if (r.heating) return { key: 'heating', text: `Warming to ${deg(target)}` };
  if (r.temp?.until > now) return { key: 'idle', text: `Temporary until ${dateWords(r.temp.until, tz)}` };
  return { key: 'idle', text: then || `${deg(target)} all week` };
}

/** What a one-tap boost aims for: 2° above the room or its target, whichever is higher; not above 23°, or 20° in a nursery. A room that isn't in use: as warm as it is on a usual day. */
export function boostTo(r, now, tz = DEFAULT_TZ) {
  const usual = r.boost?.away ? Math.max(...(r.week?.[dayOf(now, tz)] || []).map((p) => p.c), 19) : null;
  if (usual) return Math.min(usual, isNursery(r.name) ? NURSERY_MAX : BOOST_MAX_C);
  const base = Math.max(r.tempC ?? 0, r.mode === 'off' ? 0 : targetOf(r, now, tz) ?? 0) || 19;
  return toStep(Math.min(base + 2, isNursery(r.name) ? NURSERY_MAX : BOOST_MAX_C));
}

// ---------- Editing a day ----------
export const sameDay = (a, b) => !!a && !!b && a.length === b.length && a.every((p, i) => p.at === b[i].at && p.c === b[i].c);
export const copyDay = (day) => day.map((p) => ({ ...p }));

/** Move where period `i` starts, keeping every period at least one step long. */
export function moveStart(day, i, at) {
  if (i < 1 || i >= day.length) return day;
  const lo = day[i - 1].at + SNAP, hi = (day[i + 1]?.at ?? 1440) - SNAP;
  const to = clamp(Math.round(at / SNAP) * SNAP, Math.ceil(lo / SNAP) * SNAP, Math.floor(hi / SNAP) * SNAP);
  return hi < lo ? day : day.map((p, j) => (j === i ? { ...p, at: to } : p));
}

export const setTemp = (day, i, c) => day.map((p, j) => (j === i ? { ...p, c: clamp(toStep(c), MIN_C, MAX_C) } : p));

/** Split period `i` in two; the new half starts in the middle (on a half hour) at a temperature you then change. */
export function splitPeriod(day, i) {
  const end = day[i + 1]?.at ?? 1440;
  if (day.length >= MAX_PERIODS || end - day[i].at < 2 * SNAP) return null;
  const step = end - day[i].at >= 120 ? 30 : SNAP;
  const mid = Math.round((day[i].at + end) / 2 / step) * step;
  const c = day[i].c >= 18 ? day[i].c - 2 : day[i].c + 3;
  return [...day.slice(0, i + 1), { at: mid, c: toStep(c) }, ...day.slice(i + 1)];
}

/** Take period `i` out: the one before it carries on (the first gives way to the second). */
export function removePeriod(day, i) {
  if (day.length < 2) return day;
  if (i === 0) return day.slice(1).map((p, j) => (j ? p : { ...p, at: 0 }));
  return day.filter((_, j) => j !== i);
}

/** Neighbours at the same temperature are one period (saved like this, so nothing is wasted on the valve). */
export const tidyDay = (day) => day.filter((p, i) => !i || p.c !== day[i - 1].c);

/** The days of `draft` that differ from `week`, tidied: what to send. */
export function changedDays(week, draft) {
  return Object.fromEntries(DAYS.filter((d) => !sameDay(tidyDay(week[d]), tidyDay(draft[d]))).map((d) => [d, tidyDay(draft[d])]));
}

// ---------- What it costs (estimates) ----------
// Gas is metered for the whole house, so a room's share is worked out: how long its radiator was on while the boiler
// ran, times how much heat a radiator that size gives. Where the day's real gas is known (Fuse), the rooms add up to
// it, less the gas that isn't heating (hot water, cooking). Newer days use how the last known days compared.

/** Rough heat from a radiator with water at about 50–55°C, in kW. (Makers' figures are for much hotter water.) */
export const SIZES = { s: { label: 'Small', kw: 0.4 }, m: { label: 'Medium', kw: 0.8 }, l: { label: 'Large', kw: 1.3 }, xl: { label: 'Extra large', kw: 2 } };
export const SIZE_ORDER = ['s', 'm', 'l', 'xl'];
export const BOILER_EFFICIENCY = 0.9; // a condensing boiler at that temperature
export const NO_VALVE = 'novalve'; // a radiator with no valve: on whenever the boiler is

const median = (xs) => { const a = [...xs].sort((x, y) => x - y), m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };

/**
 * @param {object} o
 * @param {Record<string,{boiler:number,rooms:Record<string,number>}>} o.days  minutes of heating, by date (the relay's log)
 * @param {string[]} o.want  the dates to add up
 * @param {string[]} o.ids   the radiators
 * @param {Record<string,string>} o.sizes  id → s, m, l or xl
 * @param {string} o.noValve size of the radiator(s) without a valve, or ''
 * @param {Record<string,{kwh:number,unitP:number|null}>} o.gas  the house's metered gas, by date (finished days only)
 * @param {number} o.baseKwh gas a day that isn't heating
 * @param {number} o.priceP  p/kWh when the day's own price isn't known
 * @returns {{ rooms: Record<string,{min:number,kwh:number,pence:number}>, kwh:number, pence:number, boilerMin:number,
 *   byDay: {day:string,pence:number,metered:boolean}[], metered:number, days:number, calibrated:boolean }}
 */
export function costs({ days, want, ids, sizes = {}, noValve = '', gas = {}, baseKwh = 0, priceP = 0 }) {
  const all = Object.keys(days || {}).sort();
  const kwOf = (id) => SIZES[id === NO_VALVE ? noValve : sizes[id]]?.kw ?? SIZES.m.kw;
  const raw = (d) => {
    const out = {};
    for (const id of ids) out[id] = ((days[d].rooms?.[id] || 0) / 60) * kwOf(id) / BOILER_EFFICIENCY;
    if (noValve) out[NO_VALVE] = ((days[d].boiler || 0) / 60) * kwOf(NO_VALVE) / BOILER_EFFICIENCY;
    return out;
  };
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  // The first day was only recorded from part way through, so it can't be compared with the meter.
  const ratio = {};
  for (const d of all.slice(1)) {
    const total = sum(raw(d));
    if (gas[d]?.kwh > 0 && days[d].boiler >= 20 && total > 0) ratio[d] = clamp(Math.max(0, gas[d].kwh - baseKwh) / total, 0.2, 5);
  }
  const recent = Object.keys(ratio).sort().slice(-7).map((d) => ratio[d]);
  const usual = recent.length ? median(recent) : 1;
  const price = [...all].reverse().map((d) => gas[d]?.unitP).find((p) => p > 0) || Object.values(gas).map((g) => g.unitP).find((p) => p > 0) || priceP;

  const rooms = Object.fromEntries([...ids, ...(noValve ? [NO_VALVE] : [])].map((id) => [id, { min: 0, kwh: 0, pence: 0 }]));
  const byDay = [];
  let boilerMin = 0;
  for (const d of want) {
    if (!days?.[d]) { byDay.push({ day: d, pence: null, metered: false }); continue; }
    const k = ratio[d] ?? usual, p = gas[d]?.unitP > 0 ? gas[d].unitP : price;
    let dayP = 0;
    for (const [id, kwh] of Object.entries(raw(d))) {
      const x = rooms[id];
      x.min += id === NO_VALVE ? days[d].boiler || 0 : days[d].rooms?.[id] || 0;
      x.kwh += kwh * k;
      x.pence += kwh * k * p;
      dayP += kwh * k * p;
    }
    boilerMin += days[d].boiler || 0;
    byDay.push({ day: d, pence: dayP, metered: d in ratio });
  }
  return {
    rooms, byDay, boilerMin, priceP: price,
    kwh: Object.values(rooms).reduce((t, x) => t + x.kwh, 0), pence: Object.values(rooms).reduce((t, x) => t + x.pence, 0),
    metered: want.filter((d) => d in ratio).length, days: want.filter((d) => days?.[d]).length, calibrated: recent.length > 0,
  };
}

/** Fuse's daily gas bars → { date: { kwh, unitP } } for finished days (the standing charge isn't a room's doing). */
export function gasByDay(bars, tz = DEFAULT_TZ) {
  const out = {};
  for (const b of bars || []) {
    if (!(b?.kwh > 0) || b.inProgress) continue;
    const p = (b.pence - (b.standingP || 0)) / b.kwh;
    out[dayKey(b.start + 12 * 3600e3, tz)] = { kwh: b.kwh, unitP: p > 0 && p < 60 ? p : null };
  }
  return out;
}

/** Dates for a range ending today: 'today', 'week' (7 days) or 'month' (this month so far). */
export function datesFor(range, now, tz = DEFAULT_TZ) {
  const n = range === 'today' ? 1 : range === 'week' ? 7 : partsInTz(now, tz).d;
  return Array.from({ length: n }, (_, i) => dayKey(startOfDay(now, tz, i - n + 1) + 12 * 3600e3, tz));
}

/** "34p", "£1.84". */
export const money = (p) => (p == null ? '–' : p < 99.5 ? `${Math.round(p)}p` : `£${(p / 100).toFixed(2)}`);
export const hours = (min) => (min < 60 ? `${Math.round(min)} min` : `${(min / 60).toFixed(min < 600 ? 1 : 0)} h`);

// ---------- Today, as drawn ----------
/** A day as stretches: [{ from, to, c }] in minutes since midnight. */
export const stretches = (day) => (day || []).map((p, i) => ({ from: p.at, to: day[i + 1]?.at ?? 1440, c: p.c }));

/**
 * What a room does today: its schedule (`kind` 'plan', with `past` on what's behind us), with anything that
 * overrules it from now on: a 'boost' (or 'away': not in use) until it ends, or 'hold' and 'off' for the rest of the day.
 */
export function planToday(r, now, tz = DEFAULT_TZ) {
  const min = minuteOf(now, tz);
  const over = r.boost ? { from: min, to: Math.min(1440, min + Math.max(5, Math.round((r.boost.until - now) / 60e3))), c: r.boost.c, kind: r.boost.away ? 'away' : 'boost' }
    : r.mode === 'manual' ? { from: min, to: 1440, c: r.targetC, kind: 'hold' }
      : r.mode === 'off' ? { from: min, to: 1440, c: null, kind: 'off' } : null;
  const out = [];
  for (const s of stretches(r.week?.[dayOf(now, tz)])) {
    if (s.from < min) out.push({ ...s, to: Math.min(s.to, min), kind: 'plan', past: true });
    const from = Math.max(s.from, over ? over.to : min);
    if (s.to > from) out.push({ ...s, from, kind: 'plan' });
  }
  if (over && over.to > over.from) out.push(over);
  return out.sort((a, b) => a.from - b.from);
}

/** Today's half hours from the relay's log, for one room: { temps: [{ min, c }|null], heat: [{ min, on }] } (minutes since midnight). */
export function traceToday(trace, id, now, tz = DEFAULT_TZ) {
  const temps = [], heat = [];
  if (!trace) return { temps, heat };
  const today = dayKey(now, tz), slot = trace.step / 60e3;
  (trace.temps[id] || []).forEach((c, i) => {
    const from = trace.start + i * trace.step;
    if (dayKey(from, tz) !== today || from > now) return;
    // The reading is the last one in its half hour, so it belongs at the end of it (or now).
    const at = Math.min(minuteOf(from, tz) + slot, minuteOf(now, tz));
    temps.push(c == null ? null : { min: at, c });
    const on = trace.heat[id]?.[i] || 0;
    if (on > 0) heat.push({ min: minuteOf(from, tz), on: Math.min(on, slot) });
  });
  return { temps, heat };
}

// ---------- Which days an edit is for ----------
const WEEKDAYS = DAYS.slice(0, 5), WEEKEND = DAYS.slice(5);

/** The choices for a day: just it, its half of the week, or every day. */
export const scopesFor = (d) => [
  { key: 'day', label: `Just ${DAY_SHORT[d]}`, days: [d] },
  WEEKEND.includes(d) ? { key: 'half', label: 'Sat and Sun', days: WEEKEND } : { key: 'half', label: 'Mon to Fri', days: WEEKDAYS },
  { key: 'all', label: 'Every day', days: DAYS },
];

/** The widest choice whose days already have this day's schedule: changing Tuesday usually means Monday to Friday. */
export function usualScope(week, d) {
  return [...scopesFor(d)].reverse().find((s) => s.days.every((x) => sameDay(tidyDay(week[x]), tidyDay(week[d])))).key;
}
