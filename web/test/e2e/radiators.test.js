// SPDX-License-Identifier: AGPL-3.0-only
// The radiators: the Indoor tile's summary and the pop-up it opens. Behind the page is the real relay
// (relay/radiators-relay.js) in front of a fake eWeLink with five TRVZBs (mocks.js trvThings), so these also
// check that the panel and the relay understand each other.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startBrowser, openPanel, NOW } from '../support/browser.js';
import { fullSettings, RAD_KEY, RAD_RELAY } from '../support/mocks.js';

let env;
before(async () => { env = await startBrowser(); });
after(async () => { await env?.close(); });

const rows = (page) => page.$$eval('#radiators .rd-row', (els) => els.map((el) => ({
  id: el.dataset.id,
  name: el.querySelector('.rd-name').textContent,
  now: el.querySelector('.rd-now').textContent,
  target: el.querySelector('.rd-target').textContent,
  mode: el.querySelector('.rd-modes .fz-seg.on')?.textContent || '',
  disabled: el.querySelector('.rd-step').disabled,
})));
const row = async (page, name) => (await rows(page)).find((r) => r.name === name);
const sets = (calls) => calls.filter((c) => c.service === 'ewelink' && c.method === 'POST').map((c) => c.body);
const toRelay = (calls) => calls.filter((c) => c.service === 'radiators' && c.method !== 'OPTIONS');

test('the Indoor tile counts the radiators heating, and a tap opens them all', async () => {
  const { ctx, page, calls, problems } = await openPanel(env, { radiators: true });
  await page.locator('#tiles .indoor .t-value', { hasText: '20.5°' }).waitFor();
  await page.locator('#tiles .indoor .extra', { hasText: '2/5 rads on' }).waitFor();
  assert.equal(await page.locator('#tiles .indoor .t-label').textContent(), 'Indoor', 'Nest is still the headline');
  assert.equal(await page.locator('#tiles .indoor .extra').textContent(), 'Heating · 2/5 rads on');

  assert.ok(await page.locator('#radiators').isHidden());
  await page.locator('#tiles .indoor').click();
  await page.locator('#radiators:not(.hidden) .rd-row').first().waitFor();
  assert.deepEqual((await rows(page)).map((r) => r.name), ['Cloakroom', 'Dining room', 'Hallway', 'Kitchen', 'Living room']);
  assert.deepEqual(await row(page, 'Living room'), { id: 'trv-living', name: 'Living room', now: '19.2° now · Heating', target: '20.5°', mode: 'Schedule', disabled: false });
  assert.deepEqual(await row(page, 'Kitchen'), { id: 'trv-kitchen', name: 'Kitchen', now: '19.6° now', target: '19.0°', mode: 'Manual', disabled: false });
  assert.equal((await row(page, 'Hallway')).mode, 'Off');
  assert.equal((await row(page, 'Dining room')).now, '17.8° now · Heating · battery 12%');
  const cloak = await row(page, 'Cloakroom');
  assert.equal(cloak.now, '16.9° now · offline');
  assert.equal(cloak.disabled, true, 'an offline radiator can\'t be changed');
  assert.match(await page.locator('#radiators .st-sub').textContent(), /From eWeLink · updated just now/);

  // Only the relay is asked, always with the key; opening asks for a fresh look.
  const asked = toRelay(calls);
  assert.ok(asked.length >= 2);
  assert.ok(asked.every((c) => c.url.startsWith(`${RAD_RELAY}/radiators`) && c.headers['x-access-key'] === RAD_KEY));
  assert.ok(asked.some((c) => c.url.endsWith('/radiators?fresh')));

  // A tap outside the card closes it.
  await page.mouse.click(5, 5);
  await page.locator('#radiators').waitFor({ state: 'hidden' });
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('+ and − change a radiator: several taps make one change, which puts it on Manual; Schedule puts it back', async () => {
  const { ctx, page, calls, problems } = await openPanel(env, { radiators: true });
  await page.locator('#tiles .indoor .extra', { hasText: 'rads on' }).waitFor();
  await page.locator('#tiles .indoor').click();
  await page.locator('#radiators .rd-row[data-id="trv-living"]').waitFor();
  const living = page.locator('#radiators .rd-row[data-id="trv-living"]');

  await living.getByRole('button', { name: 'Living room warmer' }).click();
  await living.getByRole('button', { name: 'Living room warmer' }).click();
  await living.getByRole('button', { name: 'Living room warmer' }).click();
  await living.getByRole('button', { name: 'Living room cooler' }).click();
  assert.equal(await living.locator('.rd-target.pending').textContent(), '21.5°', 'shown at once, before it is sent');
  assert.equal(sets(calls).length, 0, 'nothing sent while still tapping');

  await page.locator('.toast', { hasText: 'Living room: 21.5° (Manual)' }).waitFor();
  assert.deepEqual(sets(calls), [{ type: 1, id: 'trv-living', params: { workMode: '0', manTargetTemp: 215 } }]);
  assert.deepEqual(toRelay(calls).filter((c) => c.method === 'POST').map((c) => c.body), [{ radiator: 'trv-living', temperature: 21.5 }]);
  let r = await row(page, 'Living room');
  assert.deepEqual([r.target, r.mode], ['21.5°', 'Manual']);
  assert.equal(await living.locator('.rd-target.pending').count(), 0);

  await living.getByRole('button', { name: 'Schedule' }).click();
  await page.locator('.toast', { hasText: 'Living room: Schedule' }).waitFor();
  assert.deepEqual(sets(calls)[1], { type: 1, id: 'trv-living', params: { workMode: '2' } });
  r = await row(page, 'Living room');
  assert.deepEqual([r.target, r.mode], ['20.5°', 'Schedule']);

  // From Off, + starts from its manual temperature (20°), not from the frost temperature.
  const hall = page.locator('#radiators .rd-row[data-id="trv-hall"]');
  assert.equal(await hall.locator('.rd-target').textContent(), '7.0°');
  await hall.getByRole('button', { name: 'Hallway warmer' }).click();
  assert.equal(await hall.locator('.rd-target.pending').textContent(), '20.0°');
  await page.locator('.toast', { hasText: 'Hallway: 20.0° (Manual)' }).waitFor();
  await hall.getByRole('button', { name: 'Off' }).click();
  await page.locator('.toast', { hasText: 'Hallway: Off' }).waitFor();
  await page.locator('#radiators .rd-row[data-id="trv-kitchen"]').getByRole('button', { name: 'Schedule' }).click();
  await page.locator('.toast', { hasText: 'Kitchen: Schedule' }).waitFor();
  assert.deepEqual(sets(calls).slice(2).map((s) => [s.id, s.params.workMode, s.params.manTargetTemp]), [['trv-hall', '0', 200], ['trv-hall', '1', undefined], ['trv-kitchen', '2', undefined]]);

  // Tapped and closed before it was sent: it still goes.
  const kitchen = page.locator('#radiators .rd-row[data-id="trv-kitchen"]');
  await kitchen.getByRole('button', { name: 'Kitchen warmer' }).click();
  await page.locator('#radiators .st-close').click();
  await page.locator('.toast', { hasText: 'Kitchen: 19.5° (Manual)' }).waitFor();
  assert.deepEqual(sets(calls).at(-1), { type: 1, id: 'trv-kitchen', params: { workMode: '0', manTargetTemp: 195 } });
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('without Nest, the tile is the radiators: the coolest to the warmest room', async () => {
  const s = fullSettings(NOW);
  s.google.thermostatId = '';
  const { ctx, page, problems } = await openPanel(env, { settings: s, radiators: true });
  await page.locator('#tiles .indoor .t-label', { hasText: 'Radiators' }).waitFor();
  await page.locator('#tiles .indoor .t-value', { hasText: '17–20°' }).waitFor();
  assert.equal(await page.locator('#tiles .indoor .extra').textContent(), '2 of 5 on');
  assert.equal(await page.locator('#tiles .indoor .extra .heat').count(), 1, 'with the flame, as heating');
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('when eWeLink fails: the dot and the pop-up say so, and a change that didn\'t go through says why', async () => {
  let { ctx, page } = await openPanel(env, { radiators: true, fail: new Set(['radiator-offline']) });
  await page.locator('#tiles .indoor').click();
  const kitchen = page.locator('#radiators .rd-row[data-id="trv-kitchen"]');
  await kitchen.waitFor();
  await kitchen.getByRole('button', { name: 'Off' }).click();
  await page.locator('.toast', { hasText: /Kitchen wasn't changed: .*didn't take the change.*online in the eWeLink app/ }).waitFor();
  assert.equal((await row(page, 'Kitchen')).mode, 'Manual', 'still as it was');
  await ctx.close();

  ({ ctx, page } = await openPanel(env, { radiators: true, fail: new Set(['radiators']) }));
  await page.locator('#tiles .indoor .dot.error').waitFor();
  await page.locator('#tiles .indoor').click();
  await page.locator('#radiators .st-msg .bad', { hasText: 'eWeLink error 500: internal error' }).waitFor();
  await ctx.close();
});

test('Settings: the checklist line, and Test lists the radiators; not set up, nothing changes and the relay is never asked', async () => {
  let { ctx, page } = await openPanel(env, { radiators: true });
  await page.locator('#tiles .indoor .extra', { hasText: 'rads on' }).waitFor();
  await page.locator('#clock .gear').click();
  const settings = page.locator('#settings');
  await settings.locator('.checklist li', { hasText: 'Radiators (Sonoff TRVZB, optional) · 5 radiators' }).waitFor();
  const section = settings.locator('section', { has: page.locator('h2', { hasText: 'Radiators (optional)' }) });
  assert.equal(await section.locator('input').first().inputValue(), RAD_RELAY);
  assert.equal(await section.locator('input[type="password"]').inputValue(), RAD_KEY);
  await section.getByRole('button', { name: 'Test' }).click();
  await section.locator('.btn-status', { hasText: 'Found 5: Cloakroom 16.9°, Dining room 17.8°, Hallway 17.1°, Kitchen 19.6°, Living room 19.2°.' }).waitFor();
  await section.locator('input[type="password"]').fill('wrong-key');
  await section.getByRole('button', { name: 'Test' }).click();
  await section.locator('.btn-status.bad', { hasText: '401 The relay refused the access key' }).waitFor();
  await ctx.close();

  let calls;
  ({ ctx, page, calls } = await openPanel(env));
  await page.locator('#tiles .indoor .extra', { hasText: 'Heating · Hallway' }).waitFor();
  await page.locator('#tiles .indoor').click();
  await page.waitForTimeout(300);
  assert.ok(await page.locator('#radiators').isHidden());
  assert.equal(calls.filter((c) => c.service === 'radiators' || c.service === 'ewelink').length, 0);
  await page.locator('#clock .gear').click();
  await page.locator('#settings .checklist li', { hasText: 'Radiators (Sonoff TRVZB, optional) · optional: docs/radiators.md' }).waitFor();
  await ctx.close();
});

test('when the radiators run the boiler through the Nest: the pop-up says what it is doing, and the tile drops the Nest\'s target', async () => {
  const boiler = { enabled: true, calling: true, since: Date.now() - 60e3, demand: ['Dining room', 'Living room'], fallback: false };
  const { ctx, page, problems } = await openPanel(env, { radiators: true, boiler });
  await page.locator('#tiles .indoor .extra', { hasText: 'rads on' }).waitFor();
  assert.equal(await page.locator('#tiles .indoor .t-value').textContent(), '20.5°', 'no "→ 25°": the Nest is only the boiler\'s switch now');
  await page.locator('#tiles .indoor').click();
  const line = page.locator('#radiators .rd-boiler.on');
  await line.waitFor();
  assert.equal(await line.textContent(), 'Boiler on: Dining room and Living room are heating.');
  assert.equal(await line.locator('svg').count(), 1, 'with the flame');
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('without the boiler rule, the pop-up has no boiler line and the tile keeps the Nest\'s target', async () => {
  const { ctx, page } = await openPanel(env, { radiators: true });
  await page.locator('#tiles .indoor .extra', { hasText: 'rads on' }).waitFor();
  assert.match(await page.locator('#tiles .indoor .t-value').textContent(), /→/);
  await page.locator('#tiles .indoor').click();
  await page.locator('#radiators .rd-row').first().waitFor();
  assert.ok(await page.locator('#radiators .rd-boiler').isHidden());
  await ctx.close();
});
