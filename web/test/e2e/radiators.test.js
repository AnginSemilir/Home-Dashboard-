// SPDX-License-Identifier: AGPL-3.0-only
// The radiators on the panel itself: the Indoor tile, the dock button and Settings. The Heating screen they open is in
// heating.test.js. Behind the page is the real relay (relay/radiators-relay.js) in front of a fake eWeLink.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startBrowser, openPanel, NOW } from '../support/browser.js';
import { fullSettings, RAD_KEY, RAD_RELAY } from '../support/mocks.js';

let env;
before(async () => { env = await startBrowser(); });
after(async () => { await env?.close(); });

test('the Indoor tile counts the radiators heating, and a tap opens the Heating screen', async () => {
  const { ctx, page, calls, problems } = await openPanel(env, { radiators: true });
  await page.locator('#tiles .indoor .t-value', { hasText: '20.5°' }).waitFor();
  await page.locator('#tiles .indoor .extra', { hasText: '2/5 rads on' }).waitFor();
  assert.equal(await page.locator('#tiles .indoor .t-label').textContent(), 'Indoor', 'Nest is still the headline');
  assert.equal(await page.locator('#tiles .indoor .extra').textContent(), 'Heating · 2/5 rads on');
  assert.ok(await page.locator('#heating').isHidden());
  await page.locator('#tiles .indoor').click();
  await page.locator('#heating .hr-row').first().waitFor();
  // Only the relay is asked, always with the key; opening asks for a fresh look.
  const asked = calls.filter((c) => c.service === 'radiators' && c.method !== 'OPTIONS');
  assert.ok(asked.every((c) => c.url.startsWith(`${RAD_RELAY}/radiators`) && c.headers['x-access-key'] === RAD_KEY));
  assert.ok(asked.some((c) => c.url.endsWith('/radiators?fresh')));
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
  assert.ok(await page.locator('#heating').isHidden());
  assert.deepEqual(await page.locator('.dock > *').allInnerTexts(), ['Front door', 'Spotify', 'Claude', 'Assistant', 'Home'], 'and no Heating button');
  assert.equal(calls.filter((c) => c.service === 'radiators' || c.service === 'ewelink').length, 0);
  await page.locator('#clock .gear').click();
  await page.locator('#settings .checklist li', { hasText: 'Radiators (Sonoff TRVZB, optional) · optional: docs/radiators.md' }).waitFor();
  await ctx.close();
});

test('when the radiators run the boiler through the Nest, the tile drops the Nest\'s target', async () => {
  const boiler = { enabled: true, calling: true, since: Date.now() - 60e3, demand: ['Dining room', 'Living room'], fallback: false };
  let { ctx, page } = await openPanel(env, { radiators: true, boiler });
  await page.locator('#tiles .indoor .extra', { hasText: 'rads on' }).waitFor();
  assert.equal(await page.locator('#tiles .indoor .t-value').textContent(), '20.5°', 'no "→ 25°": the Nest is only the boiler\'s switch now');
  await ctx.close();
  ({ ctx, page } = await openPanel(env, { radiators: true }));
  await page.locator('#tiles .indoor .extra', { hasText: 'rads on' }).waitFor();
  assert.match(await page.locator('#tiles .indoor .t-value').textContent(), /→/);
  await ctx.close();
});
