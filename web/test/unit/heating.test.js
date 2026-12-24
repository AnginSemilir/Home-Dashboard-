// SPDX-License-Identifier: AGPL-3.0-only
// The Heating screen's working-out: schedules, words, edits and cost estimates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planToday, traceToday, usualScope, scopesFor, planAt, targetOf, stateOf, boostTo, moveStart, setTemp, splitPeriod, removePeriod, tidyDay, changedDays, costs, gasByDay, datesFor, whenWords, leftText, roomName, heatPct, money, hours, DAYS, NO_VALVE, dateWords } from '../../js/heating.js';
import { cleanList, cleanUsage, atLeast } from '../../js/radiators.js';
import { loadSettings } from '../../js/config.js';

const day = (...x) => x.map(([at, c]) => ({ at, c }));
const WORK = day([0, 16], [390, 21], [1260, 16]); // 06:30 to 21:00
const week = (over = {}) => ({ ...Object.fromEntries(DAYS.map((d) => [d, WORK])), ...over });
const at = (s) => Date.parse(s);
const WED = at('2026-12-23T17:00:00Z');
const room = (over = {}) => ({ id: 'k', name: 'Kitchen radiator', online: true, tempC: 18.4, targetC: 21, manualC: 20, mode: 'schedule', heating: false, battery: 90, week: week(), boost: null, ...over });

test('what the schedule says now and when it changes, over midnight, days off and the clock change', () => {
  assert.deepEqual(planAt(week(), WED), { c: 21, next: { at: at('2026-12-23T21:00:00Z'), c: 16 } });
  assert.deepEqual(planAt(week(), at('2026-12-23T22:00:00Z')), { c: 16, next: { at: at('2026-12-24T06:30:00Z'), c: 21 } }, 'midnight itself is no change');
  const flat = day([0, 16]);
  assert.deepEqual(planAt(week({ sat: flat, sun: flat }), at('2026-12-25T22:00:00Z')).next, { at: at('2026-12-28T06:30:00Z'), c: 21 }, 'Friday night to Monday morning');
  assert.deepEqual(planAt(Object.fromEntries(DAYS.map((d) => [d, flat])), WED), { c: 16, next: null });
  assert.equal(planAt(week({ wed: null }), WED), null);
  // Sunday 28 March 2027: clocks go forward at 01:00, so 06:30 is 05:30 UTC.
  assert.equal(planAt(week(), at('2027-03-28T00:30:00Z')).next.at, at('2027-03-28T05:30:00Z'));
  assert.equal(whenWords(at('2026-12-24T06:30:00Z'), WED), '06:30 tomorrow');
  assert.equal(whenWords(at('2026-12-28T06:30:00Z'), WED), '06:30 on Mon');
  assert.deepEqual([30e3, 42 * 60e3, 60 * 60e3, 80 * 60e3, 3 * 864e5].map(leftText), ['1 min', '42 min', '1 h', '1 h 20', '3 days']);
});

test('a room\'s state in words, and the target it is really after', () => {
  assert.deepEqual(stateOf(room(), WED), { key: 'idle', text: '16° from 21:00' });
  assert.deepEqual(stateOf(room({ heating: true, targetC: 16 }), WED), { key: 'heating', text: 'Warming to 21°' }, 'the schedule\'s target, not eWeLink\'s old one');
  assert.equal(targetOf(room({ targetC: 16 }), WED), 21);
  assert.equal(targetOf(room({ week: null, targetC: 16 }), WED), 16);
  assert.deepEqual(stateOf(room({ mode: 'manual', targetC: 19.5 }), WED), { key: 'held', text: 'Held at 19.5°' });
  assert.deepEqual(stateOf(room({ mode: 'off' }), WED), { key: 'off', text: 'Off' });
  assert.equal(stateOf(room({ online: false }), WED).key, 'offline');
  const boosted = room({ mode: 'manual', heating: true, boost: { c: 22, until: WED + 42 * 60e3, back: 'schedule', away: false, then: null } });
  assert.deepEqual(stateOf(boosted, WED), { key: 'boost', text: 'Boost to 22°, 42 min left' });
  assert.deepEqual(stateOf(room({ boost: { c: 14, until: WED + 3 * 864e5, back: 'schedule', away: false, then: null } }), WED), { key: 'boost', text: 'At 14° for 3 days' });
  assert.equal(stateOf(room({ heating: true, boost: { c: 14, until: WED + 3600e3, back: 'schedule', away: false, then: null } }), WED).text, 'At 14° for 1 h', 'a valve that hasn\'t shut yet isn\'t boosting');
  assert.equal(roomName('Kitchen radiator '), 'Kitchen');
  assert.equal(roomName('Radiator'), 'Radiator');
  assert.deepEqual([10, 12, 17, 22, 30].map(heatPct), [0, 0, 50, 100, 100]);
});

test('a one-tap boost: 2° above the room or its target, never above 23°, or 20° in a nursery', () => {
  assert.equal(boostTo(room(), WED), 23);
  assert.equal(boostTo(room({ week: null, targetC: 16, tempC: 18.4 }), WED), 20.5);
  assert.equal(boostTo(room({ tempC: 25 }), WED), 23);
  assert.equal(boostTo(room({ name: 'Nursery radiator', tempC: 19.3 }), WED), 20);
  assert.equal(boostTo(room({ mode: 'off', targetC: 7, tempC: null }), WED), 21);
});

test('editing a day: periods keep their order and length, up to six, and only changed days are sent', () => {
  assert.deepEqual(moveStart(WORK, 1, 427).map((p) => p.at), [0, 420, 1260]);
  assert.deepEqual(moveStart(WORK, 1, 5000).map((p) => p.at), [0, 1245, 1260], 'not past the next');
  assert.deepEqual(moveStart(WORK, 1, -50).map((p) => p.at), [0, 15, 1260]);
  assert.deepEqual(moveStart(WORK, 2, 1440).map((p) => p.at), [0, 390, 1425]);
  assert.equal(moveStart(WORK, 0, 60), WORK, 'midnight stays');
  assert.equal(setTemp(WORK, 1, 19.3)[1].c, 19.5);
  assert.equal(setTemp(WORK, 1, 99)[1].c, 35);
  assert.deepEqual(splitPeriod(WORK, 1), day([0, 16], [390, 21], [840, 19], [1260, 16]));
  const six = day([0, 16], [60, 17], [120, 16], [180, 17], [240, 16], [300, 17]);
  assert.equal(splitPeriod(six, 5), null);
  assert.equal(splitPeriod(day([0, 16], [15, 20]), 0), null);
  assert.deepEqual(removePeriod(WORK, 1), day([0, 16], [1260, 16]));
  assert.deepEqual(tidyDay(removePeriod(WORK, 1)), day([0, 16]));
  assert.deepEqual(removePeriod(WORK, 0), day([0, 21], [1260, 16]));
  assert.deepEqual(removePeriod(day([0, 16]), 0), day([0, 16]));
  const draft = week({ sat: day([0, 16], [480, 21], [1260, 16]), sun: day([0, 16], [390, 21], [600, 21], [1260, 16]) });
  assert.deepEqual(changedDays(week(), draft), { sat: day([0, 16], [480, 21], [1260, 16]) }, 'Sunday only looks different');
});

test('costs: rooms share the metered gas by time and size; newer days follow how the metered ones compared', () => {
  const days = {
    '2026-12-20': { boiler: 60, rooms: { a: 60 } }, // the day recording began: part of a day
    '2026-12-21': { boiler: 300, rooms: { a: 300, b: 150 } },
    '2026-12-22': { boiler: 300, rooms: { a: 150, b: 300 } },
  };
  const base = { days, ids: ['a', 'b'], sizes: { a: 'm', b: 'l' }, baseKwh: 6, priceP: 10 };
  // Metered: 21 Dec's rooms add up to its gas, less hot water and cooking.
  const gas = { '2026-12-20': { kwh: 40, unitP: 8 }, '2026-12-21': { kwh: 26, unitP: 8 } };
  let c = costs({ ...base, gas, want: ['2026-12-21'] });
  assert.ok(Math.abs(c.kwh - 20) < 1e-9);
  assert.ok(Math.abs(c.pence - 160) < 1e-9);
  const share = (5 * 0.8) / (5 * 0.8 + 2.5 * 1.3);
  assert.ok(Math.abs(c.rooms.a.pence - 160 * share) < 1e-9);
  assert.deepEqual([c.metered, c.days, c.rooms.b.min], [1, 1, 150]);
  // Not metered yet: the same radiators, scaled as 21 Dec was, at the last known price.
  c = costs({ ...base, gas, want: ['2026-12-22'] });
  const raw21 = (5 * 0.8 + 2.5 * 1.3) / 0.9, raw22 = (2.5 * 0.8 + 5 * 1.3) / 0.9;
  assert.ok(Math.abs(c.kwh - raw22 * (20 / raw21)) < 1e-9);
  assert.deepEqual([c.metered, c.calibrated, c.priceP], [0, true, 8]);
  // No meter at all: from the radiators' size, at the price typed in.
  c = costs({ ...base, want: ['2026-12-22', '2026-12-23'] });
  assert.ok(Math.abs(c.kwh - raw22) < 1e-9);
  assert.deepEqual([c.calibrated, c.days, c.byDay[1].pence], [false, 1, null]);
  // The part day isn't compared with a whole day's gas; a radiator with no valve is on with the boiler.
  c = costs({ ...base, gas: { '2026-12-20': { kwh: 40, unitP: 8 } }, noValve: 's', want: ['2026-12-20'] });
  assert.equal(c.metered, 0);
  assert.equal(c.rooms[NO_VALVE].min, 60);
  assert.ok(Math.abs(c.rooms[NO_VALVE].kwh - 0.4 / 0.9) < 1e-9);
  assert.equal(costs({ ...base, days: {}, want: ['2026-12-22'] }).pence, 0);
});

test('gas by day from Fuse\'s bars, date ranges, and money', () => {
  const bars = [{ start: at('2026-12-21T00:00:00Z'), kwh: 30, pence: 267.6, standingP: 12 }, { start: at('2026-12-22T00:00:00Z'), kwh: 0, pence: 12, standingP: 12 }, { start: at('2026-12-23T00:00:00Z'), kwh: 5, pence: 50, inProgress: true }];
  assert.deepEqual(Object.keys(gasByDay(bars)), ['2026-12-21']);
  assert.ok(Math.abs(gasByDay(bars)['2026-12-21'].unitP - 8.52) < 1e-9);
  assert.deepEqual(datesFor('today', WED), ['2026-12-23']);
  assert.deepEqual(datesFor('week', WED).slice(0, 1), ['2026-12-17']);
  assert.equal(datesFor('month', WED).length, 23);
  assert.deepEqual([12.4, 99.4, 99.6, 184].map(money), ['12p', '99p', '£1.00', '£1.84']);
  assert.deepEqual([12, 90, 700].map(hours), ['12 min', '1.5 h', '12 h']);
});

test('the relay\'s answers are checked: a week that isn\'t whole is null, boosts run on the tablet\'s clock, and old relays are told apart', () => {
  const now = WED;
  const [a, b] = cleanList([{ id: 'a', name: 'A', mode: 'manual', week: week(), boost: { c: 22, leftMs: 60e3, back: 'schedule', away: false, then: null } }, { id: 'b', name: 'B', week: week({ fri: null }), boost: { c: 22 } }], now);
  assert.deepEqual(a.boost, { c: 22, until: now + 60e3, back: 'schedule', away: false, then: null });
  assert.deepEqual(a.week.mon, WORK);
  assert.deepEqual([b.week, b.boost], [null, null]);
  const u = cleanUsage({ recording: true, days: { '2026-12-23': { boiler: 12, rooms: { a: 12, b: 'x' } }, junk: {} }, trace: { agoMs: 600e3, temps: { a: [null, 184] }, heat: { a: [0, 10] } } }, now);
  assert.deepEqual(u.days, { '2026-12-23': { boiler: 12, rooms: { a: 12 } } });
  assert.deepEqual([u.trace.start, u.trace.temps.a, u.trace.heat.a], [now - 600e3 - 1800e3, [null, 18.4], [0, 10]]);
  assert.equal(cleanUsage({}).trace, null);
  assert.deepEqual(['1.4.0', '1.10.0', '2.0.0', '1.3.9', '', undefined].map((v) => atLeast(v, '1.4.0')), [true, true, true, false, false, false]);
});

test('radiator sizes are kept in the settings', () => {
  const store = { getItem: () => JSON.stringify({ heating: { sizes: { 'trv-1': 'l' }, noValve: '' } }) };
  const s = loadSettings(store);
  assert.deepEqual(s.heating.sizes, { 'trv-1': 'l' });
  assert.deepEqual([s.heating.noValve, s.heating.baseKwh], ['', 6]);
});

test('today as drawn: the past as planned, then whatever overrules it from now on', () => {
  const kinds = (r) => planToday(r, WED).map((x) => [x.from, x.to, x.c, x.kind + (x.past ? ' past' : '')]);
  assert.deepEqual(kinds(room()), [[0, 390, 16, 'plan past'], [390, 1020, 21, 'plan past'], [1020, 1260, 21, 'plan'], [1260, 1440, 16, 'plan']]);
  assert.deepEqual(kinds(room({ mode: 'manual', boost: { c: 23, until: WED + 60 * 60e3, back: 'schedule', away: false, then: null } })).slice(2), [[1020, 1080, 23, 'boost'], [1080, 1260, 21, 'plan'], [1260, 1440, 16, 'plan']]);
  assert.deepEqual(kinds(room({ mode: 'manual', boost: { c: 14, until: WED + 9 * 864e5, back: 'schedule', away: false, then: null } })).slice(2), [[1020, 1440, 14, 'boost']]);
  assert.deepEqual(kinds(room({ mode: 'manual', targetC: 19 })).at(-1), [1020, 1440, 19, 'hold']);
  assert.deepEqual(kinds(room({ mode: 'off', week: null })), [[1020, 1440, null, 'off']]);
  assert.deepEqual(kinds(room({ week: null })), []);
});

test('the day\'s measured half hours: only today\'s, each at the end of its half hour, with gaps kept', () => {
  const trace = { start: at('2026-12-22T23:30:00Z'), step: 1800e3, temps: { k: [170, 171, null, 180].map((x) => x && x / 10) }, heat: { k: [30, 0, 0, 12] } };
  assert.deepEqual(traceToday(trace, 'k', at('2026-12-23T01:10:00Z')), { temps: [{ min: 30, c: 17.1 }, null, { min: 70, c: 18 }], heat: [{ min: 60, on: 12 }] });
  assert.deepEqual(traceToday(null, 'k', WED), { temps: [], heat: [] });
  assert.deepEqual(traceToday(trace, 'other', WED), { temps: [], heat: [] });
});

test('which days an edit is for: the widest set that already had the same day', () => {
  const flat = day([0, 16]);
  assert.equal(usualScope(week(), 'wed'), 'all');
  assert.equal(usualScope(week({ sat: flat, sun: flat }), 'wed'), 'half');
  assert.equal(usualScope(week({ sat: flat, sun: flat }), 'sun'), 'half');
  assert.equal(usualScope(week({ wed: flat }), 'wed'), 'day');
  assert.deepEqual(scopesFor('sun').map((s) => s.label), ['Just Sun', 'Sat and Sun', 'Every day']);
});

test('a room not in use says until when, isn\'t drawn as heating, and can be boosted to its usual warmth', () => {
  const now = Date.parse('2026-12-24T09:41:00Z'), until = Date.parse('2027-01-07T00:00:00Z');
  assert.equal(dateWords(until), 'Thu 7 Jan');
  assert.equal(dateWords(until - 40e3), 'Thu 7 Jan', 'a clock a little out');
  assert.equal(dateWords(until + 14 * 3600e3), '14:00 on Thu 7 Jan');
  const week = Object.fromEntries(DAYS.map((d) => [d, [{ at: 0, c: 12 }, { at: 450, c: 20.5 }, { at: 1020, c: 12 }]]));
  const r = { id: 'x', name: 'Living room', online: true, tempC: 13, targetC: 12, mode: 'manual', heating: false, week, boost: { c: 12, until, back: 'schedule', away: true, then: null } };
  assert.deepEqual(stateOf(r, now), { key: 'away', text: 'Not in use until Thu 7 Jan' });
  assert.equal(boostTo(r, now), 20.5);
  assert.equal(boostTo({ ...r, name: 'Nursery' }, now), 20);
  assert.equal(planToday(r, now).at(-1).kind, 'away');
});

test('the relay\'s word on rooms not in use; before it had one, a long boost counts', () => {
  const now = 1e12, r = (boost) => cleanList([{ id: 'a', boost }], now)[0].boost;
  assert.deepEqual(r({ c: 21, leftMs: 3600e3, back: 'schedule', away: false, then: { c: 12, leftMs: 9e8 } }), { c: 21, until: now + 3600e3, back: 'schedule', away: false, then: { c: 12, until: now + 9e8 } });
  assert.deepEqual([r({ c: 14, leftMs: 2 * 864e5, away: false }).away, r({ c: 12, leftMs: 2 * 864e5 }).away, r({ c: 12, leftMs: 3600e3 }).away], [false, true, false]);
  assert.equal(r({ c: 21, leftMs: 3600e3, then: { c: 12, leftMs: 60e3 } }).then, null);
});
