// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPlan, warmth, around } from '../../js/floor-plan.js';
import { housePlan } from '../support/mocks.js';

test('a floor plan is read with only what can be drawn; an opening counts from both sides', () => {
  const p = readPlan(housePlan());
  assert.equal(p.floors.length, 2);
  const by = Object.fromEntries(p.floors[0].rooms.map((r) => [r.id || r.name, r]));
  assert.deepEqual(by['h-kitchen'].box, [6, 6, 180, 160], 'the whole room, unless it says');
  assert.deepEqual(by['h-hallway'].box, [186, 258, 108, 80]);
  assert.deepEqual(by['h-tv'].open, { id: 'h-kitchen', line: [6, 166, 186, 166] });
  assert.deepEqual([by.WC.id, by.WC.heater], [null, null]);
  assert.deepEqual(readPlan(p), p, 'as this browser keeps it');

  for (const bad of [null, {}, { floors: 'x' }, { floors: [] }, { floors: [{ name: 'A', outline: [[0, 0]], rooms: [] }] }, { floors: [{ outline: [[0, 0], [1, 0], [1, 1]], rooms: [{ name: 'WC', shape: [[0, 0], [1, 0], [1, 1]] }] }] }]) assert.equal(readPlan(bad), null);
  const odd = readPlan({ floors: [{ outline: [[0, 0], [9, 0], [9, 9]], windows: [[1, 2], [1, 2, 3, 4], 'x'], rooms: [{ id: 'a', shape: [[0, 0], [5, 0], [5, 5]], heater: [1, 2], open: { id: 'b' } }, { id: 'b', shape: [[0, NaN], [1, 1], [2, 2]] }] }] }).floors[0];
  assert.deepEqual([odd.windows, odd.rooms.length, odd.rooms[0].heater, odd.rooms[0].open], [[[1, 2, 3, 4]], 1, null, null]);
});

test('warmer rooms are more orange, cooler ones more blue, and 17° is grey', () => {
  assert.equal(warmth(17), 'color-mix(in oklab, var(--h-hot) 0%, var(--h-mild))');
  assert.equal(warmth(19), 'color-mix(in oklab, var(--h-hot) 50%, var(--h-mild))');
  assert.equal(warmth(23), warmth(21));
  assert.equal(warmth(12), 'color-mix(in oklab, var(--h-cold) 100%, var(--h-mild))');
  assert.equal(warmth(5), warmth(12));
  assert.deepEqual(around([[3, 4], [10, 4], [10, 9]]), [3, 4, 7, 5]);
});
