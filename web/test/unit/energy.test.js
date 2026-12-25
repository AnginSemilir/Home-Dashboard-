// SPDX-License-Identifier: AGPL-3.0-only
// Gas and electricity for the phone app: what the panel leaves with the relay, and what the phone makes of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monthOf, yearOf, packEnergy, readEnergy, energyView, energyFacts, hourly, gasBars } from '../../js/energy.js';
import { periodTotals, dayTotals } from '../../js/fuse.js';
import { startOfDay, dayKey } from '../../js/time.js';
import { houseEnergy } from '../support/mocks.js';

const NOW = Date.parse('2026-12-24T09:41:00Z');
const read = (data, agoMs = 60e3, now = NOW) => readEnergy({ agoMs, data }, now);
const near = (a, b, why) => assert.ok(Math.abs(a - b) < 0.02, `${why}: ${a} is not ${b}`);

test('what the panel leaves: only its own property\'s figures and the radiator sizes, and it reads back the same', () => {
  const bar = { start: NOW - 3600e3, end: NOW, kwh: 1.23456, pence: 30.98765, standingP: 2.2, inProgress: true };
  const sent = packEnergy({
    pid: 'mine', days: { '2026-12-24': { pid: 'mine', at: 5, elec: [bar], gas: [], has: { elec: true, gas: false } }, '2026-12-23': { pid: 'theirs', elec: [bar], gas: [] } },
    ranges: { 'M:2026-12': { pid: 'mine', elec: [], gas: [bar], has: { elec: true, gas: true }, skipped: 2 } },
    heating: { sizes: { a: 'l' }, noValve: 's', baseKwh: 6, gasP: 8.5, boostMin: '60' },
    weather: { lat: 53.4812, lon: -2.2437, place: 'Home Street' },
  });
  assert.deepEqual(sent.place, { lat: 53.5, lon: -2.2 }, 'near enough for the weather, not the address');
  assert.doesNotMatch(JSON.stringify(sent), /Home Street|53\.48/);
  assert.doesNotMatch(JSON.stringify(sent), /mine|theirs|boostMin/);
  assert.deepEqual(Object.keys(sent.periods), ['2026-12-24', 'M:2026-12']);
  const got = read(JSON.parse(JSON.stringify(sent)));
  assert.deepEqual(got, { at: NOW - 60e3, has: { elec: true, gas: true }, heating: { sizes: { a: 'l' }, noValve: 's', baseKwh: 6, gasP: 8.5 },
    periods: { '2026-12-24': { elec: [{ ...bar, kwh: 1.235, pence: 30.988 }], gas: [] }, 'M:2026-12': { elec: [], gas: [{ ...bar, kwh: 1.235, pence: 30.988 }] } } });
  assert.equal(gasBars(got).length, 1);
});

test('the relay\'s answer is checked: nothing there, an unknown version, and figures that aren\'t', () => {
  for (const x of [null, {}, { agoMs: null, data: null }, { agoMs: 5, data: { v: 2, periods: {} } }, { agoMs: 'x', data: { v: 1 } }]) assert.equal(readEnergy(x, NOW), null);
  const got = read({ v: 1, periods: { 'M:2026-12': { gas: [[1, 2, 'x', 1, 1, 0], [2, 1, 1, 1, 1, 0], 'no', [1, 2, 3, 4, 5, 0]], elec: 7 }, __proto__x: { gas: [] }, 'M:2026-12-99': {} }, heating: { sizes: { a: 3, b: 'm' }, noValve: 4, gasP: null, baseKwh: 'lots' } });
  assert.deepEqual(got.periods, { 'M:2026-12': { elec: [], gas: [{ start: 1, end: 2, kwh: 3, pence: 4, standingP: 5, inProgress: false }] } });
  assert.deepEqual([got.has, got.heating], [{ elec: false, gas: false }, { sizes: { b: 'm' } }]);
  // With nothing in it, every screen says so rather than failing.
  const empty = read({ v: 1, periods: {} });
  for (const fuel of ['gas', 'elec']) for (const view of ['D', 'W', 'M', 'Y']) assert.equal(energyView(empty, { fuel, view, now: NOW }).total, null);
  assert.equal(energyFacts(empty, { fuel: 'gas', now: NOW }).yesterday, null);
});

test('the phone\'s totals are the panel\'s, for each period', () => {
  const e = read(houseEnergy(NOW)), at = (n) => e.periods[monthOf(NOW, n).key];
  const today = { elec: dayTotals(e.periods['2026-12-24'].elec), gas: dayTotals([]) };
  // The year from Fuse's own months, with the last two as their days add up.
  const y = e.periods[yearOf(NOW).key], sum = (bars) => bars.reduce((t, b) => ({ kwh: t.kwh + b.kwh, pence: t.pence + b.pence }), { kwh: 0, pence: 0 });
  const year = { elec: y.elec.map((b) => (b.start === monthOf(NOW, -1).start ? { ...b, ...sum(at(-1).elec) } : b)), gas: y.gas.map((b, i) => (i >= 10 ? { ...b, ...sum(at(i - 11).gas) } : b)) };
  for (const view of ['D', 'M', 'Y']) {
    const t = periodTotals({ view, fuels: { elec: true, gas: true }, now: NOW, today, gasHourly: false, month: at(0), prevMonth: at(-1), year });
    const elec = energyView(e, { fuel: 'elec', view, now: NOW }).total;
    near(elec.pence, t.elec.pence, `electricity ${view}`); near(elec.kwh, t.elec.kwh, `electricity ${view}`);
    if (view === 'D') continue;
    const gas = energyView(e, { fuel: 'gas', view, now: NOW }).total;
    near(gas.pence, t.gas.pence, `gas ${view}`); near(gas.kwh, t.gas.kwh, `gas ${view}`); near(gas.estPence, t.gas.estPence, `estimate ${view}`);
  }
});

test('a week, and the ones before it; gas\'s newest days are marked as estimates', () => {
  const e = read(houseEnergy(NOW));
  assert.equal(hourly(e, 'gas', NOW), false);
  const week = energyView(e, { fuel: 'gas', view: 'W', now: NOW });
  assert.deepEqual(week.bars.map((b) => [dayKey(b.start), !!b.estPence]), [18, 19, 20, 21, 22, 23, 24].map((d) => [`2026-12-${d}`, d > 22]));
  assert.ok(week.bars[6].kwh < week.bars[5].kwh * 0.5, 'today only as far as it has gone');
  const before = energyView(e, { fuel: 'gas', view: 'W', back: 3, now: NOW });
  assert.deepEqual([dayKey(before.start), dayKey(before.end - 1), before.bars.length, before.total.estPence], ['2026-11-27', '2026-12-03', 7, 0]);
  const f = energyFacts(e, { fuel: 'gas', now: NOW });
  assert.equal(f.yesterday, null, 'an estimate isn\'t a reading');
  assert.equal(f.newest, startOfDay(NOW, undefined, -1), 'read to the end of the 22nd');
  near(f.unitP, 6.2, 'gas price'); near(f.standingP, 28, 'standing charge');
  const g = energyFacts(e, { fuel: 'elec', now: NOW });
  near(g.unitP, 24.6, 'electricity price');
  assert.deepEqual([g.usual.days, g.newest], [7, NOW - 11 * 60e3]);
});

test('across the turn of the year: January\'s first days still have December', () => {
  const now = Date.parse('2027-01-02T10:10:00Z'), e = read(houseEnergy(now), 60e3, now);
  assert.equal(energyView(e, { fuel: 'elec', view: 'W', now }).bars.length, 7);
  assert.equal(dayKey(energyView(e, { fuel: 'gas', view: 'M', back: 1, now }).start), '2026-12-01');
  const y = energyView(e, { fuel: 'elec', view: 'Y', now });
  assert.deepEqual([y.bars.length, dayKey(y.start)], [1, '2027-01-01']);
});
