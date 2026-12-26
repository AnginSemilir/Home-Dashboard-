// SPDX-License-Identifier: AGPL-3.0-only
// The Heating screen on its own, on a phone (heating/), in front of the real relay and a fake eWeLink.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startBrowser, openPanel, NOW, dayStartOf } from '../support/browser.js';
import { qrSvg } from '../../js/qr.js';
import { phoneLink } from '../../js/radiators.js';
import { installMocks, houseEnergy, housePlan, fuseSettings, RAD_RELAY, RAD_KEY } from '../support/mocks.js';

let env;
before(async () => { env = await startBrowser(); });
after(async () => { await env?.close(); });

const LINK = `#relay=${RAD_RELAY.slice(8)}&key=${RAD_KEY}`;
const PHONE = { width: 412, height: 891 };
/** Open the app on a phone. `at`: what follows heating/ in the address; `saved`: already connected. */
async function openPhone({ at = '', saved = false, look = null, viewport = PHONE, dark = true, clock = 'fixed', ...mocks } = {}) {
  const ctx = await env.browser.newContext({ viewport, hasTouch: true, isMobile: true, colorScheme: dark ? 'dark' : 'light', timezoneId: 'Europe/London', locale: 'en-GB', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  if (clock === 'install') await page.clock.install({ time: NOW }); else await page.clock.setFixedTime(NOW);
  const calls = await installMocks(page, { now: NOW, dayStart: dayStartOf(NOW), house: true, ...mocks });
  if (saved) await page.addInitScript((r) => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('wallpanel.settings.v1', JSON.stringify({ radiators: r })); sessionStorage.setItem('seeded', '1'); } }, { relay: RAD_RELAY, key: RAD_KEY });
  if (look) await page.addInitScript((l) => localStorage.setItem('heating.app.look.v1', JSON.stringify(l)), look);
  await page.goto(`${env.url}heating/${at}`);
  return { ctx, page, calls, problems };
}
const asked = (calls) => calls.filter((c) => c.service === 'radiators' && c.method === 'POST').map((c) => c.body);
const toast = (page, text) => page.locator('.toast:not(.hidden)', { hasText: text }).waitFor();
const tab = (page, name) => page.locator('.ha-nav').getByRole('button', { name });
const boiler = () => ({ enabled: true, calling: true, since: Date.now() - 60e3, demand: ['Kitchen radiator'], fallback: false, ran: Date.now() });

test('the panel shows a code for the phone, and the link in it opens the app connected, with the key out of the address', async () => {
  const panel = await openPanel(env, { radiators: true });
  await panel.page.evaluate(() => { location.hash = '#settings'; });
  await panel.page.locator('[aria-label="Settings"]').first().click().catch(() => {});
  await panel.page.getByRole('button', { name: 'Use on a phone' }).click();
  await panel.page.locator('.phone-code svg').waitFor();
  await panel.page.getByRole('button', { name: 'Use on a phone' }).click();
  assert.equal(await panel.page.locator('.phone-code svg').count(), 0);
  assert.deepEqual(panel.problems, []);
  await panel.ctx.close();

  const { ctx, page, problems, calls } = await openPhone({ at: LINK, boiler: boiler() });
  await page.locator('.hr-row').first().waitFor();
  assert.equal(await page.locator('.hr-row').count(), 8);
  assert.equal(new URL(page.url()).hash, '');
  await page.locator('.hs-boiler.on', { hasText: 'Boiler on for Kitchen' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Back to the panel' }).count(), 0);
  assert.ok(calls.every((c) => ['radiators', 'ewelink', 'nest', 'google'].includes(c.service)), 'only the relay is contacted');
  // It opens straight there next time, showing the last answer at once.
  await page.reload();
  await page.locator('.hr-row').first().waitFor();
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('Boost all and Away stay on the heading\'s line, on narrow phones and with large text', async () => {
  for (const [width, look] of [[412, {}], [384, {}], [360, {}], [360, { size: 'large' }], [320, {}]]) {
    const { ctx, page } = await openPhone({ saved: true, look, viewport: { width, height: 740 } });
    await page.locator('.hs-acts').waitFor();
    const [h, boost, away] = await page.evaluate(() => ['.hs-head h1', '.hs-acts .hs-btn:first-child', '.hs-acts .hs-btn:last-child'].map((q) => {
      const b = document.querySelector(q).getBoundingClientRect();
      return { mid: b.y + b.height / 2, left: b.x, right: b.right };
    }));
    assert.ok(Math.abs(h.mid - boost.mid) < 6 && Math.abs(boost.mid - away.mid) < 1, `${width} ${look.size || ''}: ${JSON.stringify([h, boost, away])}`);
    assert.ok(boost.right < away.left && away.right <= width, `${width}: side by side`);
    await ctx.close();
  }
});

test('the rooms on the floor plan: warm ones orange, a radiator that\'s on glows, and a tap opens the room', async () => {
  const { ctx, page, problems } = await openPhone({ saved: true, plan: housePlan() });
  const as = (name) => page.getByRole('group', { name: 'Show the rooms as' }).getByRole('button', { name });
  await as('Floor plan').tap();
  await page.locator('.fp-label[data-id="h-kitchen"]', { hasText: 'To 21°' }).waitFor();
  assert.equal(await page.locator('button.fp-label').count(), 8);
  assert.equal(await page.locator('.fp-rad.hot').count(), 3, 'the kitchen, the nursery and the spare bedroom');
  assert.equal(await page.getByRole('button', { name: /^Kitchen: 20\.2° now\. Warming to 21°/ }).count(), 1);
  assert.equal(await page.locator('.hr-row').count(), 0);
  // Labels fit in their rooms, and nothing runs off the side.
  assert.deepEqual(await page.locator('button.fp-label').evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1).map((el) => el.dataset.id)), []);
  assert.equal(await page.evaluate(() => document.querySelector('.hs-body').scrollWidth <= document.querySelector('.hs-body').clientWidth), true);

  await page.locator('.fp-label[data-id="h-nursery"]').tap();
  await page.locator('h1', { hasText: 'Nursery' }).waitFor();
  await page.getByRole('button', { name: 'Turn off' }).tap();
  await toast(page, 'Nursery: off');
  await page.goBack();
  await page.locator('.fp-label[data-id="h-nursery"]', { hasText: 'Off' }).waitFor();
  assert.equal(await page.locator('.fp-rad.hot').count(), 2);
  // A room is wherever its floor is, not only its label.
  const hall = await page.locator('.fp-room[data-id="h-hallway"]').boundingBox();
  await page.touchscreen.tap(hall.x + hall.width / 2, hall.y + hall.height - 8);
  await page.locator('h1', { hasText: 'Hallway' }).waitFor();

  // It opens like that next time.
  await page.reload();
  await page.locator('.fp-label').first().waitFor();
  await as('List').tap();
  await page.locator('.hr-row').first().waitFor();
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('without a floor plan there is only the list, and a valve that isn\'t on the plan is under it', async () => {
  const none = await openPhone({ saved: true });
  await none.page.locator('.hr-row').first().waitFor();
  assert.equal(await none.page.getByRole('button', { name: 'Floor plan' }).count(), 0);
  await none.ctx.close();

  const plan = housePlan();
  plan.floors.pop();
  const { ctx, page, problems } = await openPhone({ saved: true, plan });
  await page.getByRole('button', { name: 'Floor plan' }).tap();
  await page.locator('.fp-rest').getByRole('button', { name: 'Nursery 18.3°' }).tap();
  await page.locator('h1', { hasText: 'Nursery' }).waitFor();
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('boost, turn the dial and change a schedule; the phone\'s Back button goes to the rooms, not out of the app', async () => {
  const { ctx, page, calls, problems } = await openPhone({ saved: true });
  await page.getByRole('button', { name: /^Boost Kitchen to 23° for 1 hour/ }).tap();
  await toast(page, 'Kitchen: 23° for 1 hour');
  assert.deepEqual(asked(calls), [{ radiator: 'h-kitchen', boost: { temperature: 23, minutes: 60 } }]);

  await page.locator('.hr-row[data-id="h-hallway"] .hr-id').tap();
  await page.locator('h1', { hasText: 'Hallway' }).waitFor();
  await page.getByRole('button', { name: 'Hallway warmer' }).tap();
  await page.goBack(); // Android's Back: the change made is still sent
  await page.locator('h1', { hasText: 'Heating' }).waitFor();
  await toast(page, 'Hallway: 19.5°');
  assert.equal(asked(calls).at(-1).boost.temperature, 19.5);

  await page.locator('.hr-row[data-id="h-spare"] .hr-id').tap();
  await page.getByRole('button', { name: 'Temperature down' }).tap();
  await page.getByRole('button', { name: 'Save schedule' }).tap();
  await toast(page, 'Spare bedroom: new schedule saved for Monday to Friday');
  // A schedule for a while; the phone's Back closes its sheet, and the room stays.
  await page.getByRole('button', { name: 'Temporary schedule' }).tap();
  await page.locator('.sh-card').waitFor();
  await page.goBack();
  await page.locator('.hs-sheet').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Temperature down' }).tap();
  await page.getByRole('button', { name: 'Save until…' }).tap();
  await page.getByRole('button', { name: '3 days' }).tap();
  await page.getByRole('button', { name: 'Save until Mon 28 Sept' }).tap();
  await toast(page, 'Spare bedroom: temporary schedule until Mon 28 Sept');
  assert.equal(asked(calls).at(-1).minutes, 2 * 1440 + 14 * 60 + 19);
  await page.getByRole('button', { name: 'Back to all rooms' }).tap(); // the app's own Back uses up the same step
  await page.locator('h1', { hasText: 'Heating' }).waitFor();
  await page.waitForFunction(() => !history.state?.depth);

  await page.getByRole('button', { name: 'Away' }).tap();
  await page.locator('.sh-card').waitFor();
  await page.goBack();
  await page.locator('.hs-sheet').waitFor({ state: 'hidden' });
  assert.ok(await page.locator('.hr-row').first().isVisible(), 'still in the app');
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('connecting by hand: a wrong key says so, the relay\'s setup link fills in both boxes, and it can be disconnected', async () => {
  const { ctx, page } = await openPhone();
  await page.locator('h1', { hasText: 'Control the heating from this phone' }).waitFor();
  await page.getByLabel('Relay address').fill(RAD_RELAY);
  await page.getByLabel('Access key').fill('wrong');
  await page.getByRole('button', { name: 'Connect' }).tap();
  await page.locator('.ha-says', { hasText: 'that isn\'t its access key' }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('wallpanel.settings.v1')), null, 'a relay that doesn\'t answer isn\'t kept');
  await page.getByLabel('Relay address').fill(`${RAD_RELAY}/setup?key=${RAD_KEY}`);
  assert.equal(await page.getByLabel('Access key').inputValue(), RAD_KEY);
  await page.getByRole('button', { name: 'Connect' }).tap();
  await page.locator('.hr-row').first().waitFor();

  // A link to another relay asks before replacing this one.
  await page.evaluate(() => { location.hash = '#relay=other.example.workers.dev&key=zzz'; });
  await page.locator('h1', { hasText: 'Use this relay instead?' }).waitFor();
  await page.getByRole('button', { name: 'Cancel' }).tap();
  await page.locator('.hr-row').first().waitFor();

  // From Settings: Cancel and Back both return there, and Disconnect starts again.
  const connection = page.getByRole('button', { name: /^Connection/ }), form = page.locator('.ha-connect:not(.hidden) h1', { hasText: 'Connection' });
  await tab(page, 'Settings').tap();
  for (const leave of [() => page.getByRole('button', { name: 'Cancel' }).tap(), () => page.goBack()]) {
    await connection.tap();
    await form.waitFor();
    await leave();
    await page.locator('.hs-head h1', { hasText: 'Settings' }).waitFor();
  }
  await connection.tap();
  await page.getByRole('button', { name: 'Disconnect this phone' }).tap();
  await page.locator('h1', { hasText: 'Control the heating from this phone' }).waitFor();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('wallpanel.settings.v1')).radiators.key), '');
  await page.getByLabel('Relay address').fill(`${RAD_RELAY}/setup?key=${RAD_KEY}`);
  await page.getByRole('button', { name: 'Connect' }).tap();
  await page.locator('.hr-row').first().waitFor();
  await page.waitForFunction(() => !history.state?.depth);
  await ctx.close();
});

test('a phone that has the app can show the code for another one; Back, or leaving the app, puts it away', async () => {
  const { ctx, page, problems } = await openPhone({ saved: true });
  const share = page.getByRole('button', { name: 'Add another phone' }), code = page.locator('.ha-code svg');
  await page.locator('.hr-row').first().waitFor();
  assert.equal(await share.count(), 0, 'it\'s in Settings, not under the rooms');
  await tab(page, 'Settings').tap();
  await share.tap();
  await code.waitFor();
  // The same code the panel shows, for the same page.
  const link = phoneLink(env.url, { relay: RAD_RELAY, key: RAD_KEY }), dots = (s) => s.match(/fill="#000" d="([^"]+)"/)[1];
  assert.equal(await code.locator('path').last().getAttribute('d'), dots(qrSvg(link)));
  assert.doesNotMatch(await page.locator('body').innerText(), new RegExp(RAD_KEY), 'the key itself is never written out');
  assert.equal(new URL(page.url()).hash, '');
  await page.goBack();
  assert.equal(await code.count(), 0);
  assert.ok(await share.isVisible(), 'back in Settings');
  await share.tap();
  await code.waitFor();
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  assert.equal(await code.count(), 0);
  assert.deepEqual(problems, []);
  await ctx.close();
  // And that link opens the app connected on the other phone.
  const other = await openPhone({ at: new URL(link).hash });
  await other.page.locator('.hr-row').first().waitFor();
  await other.ctx.close();
});

test('settings: day, sepia and night, text size and how long a boost lasts, kept for next time and apart from the panel\'s', async () => {
  const { ctx, page, calls, problems } = await openPhone({ saved: true });
  const root = (what) => page.evaluate((w) => { const s = getComputedStyle(document.querySelector('.heat-screen')); return { theme: document.documentElement.dataset.theme, paper: s.backgroundColor, bar: document.querySelector('meta[name="theme-color"]').content, fs: s.fontSize }[w]; }, what);
  const colour = (name) => page.getByRole('group', { name: 'Colours' }).getByRole('button', { name });
  const NIGHT = 'rgb(10, 11, 13)', SEPIA = 'rgb(243, 233, 210)', DAY = 'rgb(244, 245, 247)';
  await tab(page, 'Settings').tap();
  assert.equal(await colour('Auto').getAttribute('aria-pressed'), 'true');
  assert.deepEqual([await root('paper'), await root('bar')], [NIGHT, '#0a0b0d']);
  await colour('Sepia').tap();
  assert.deepEqual([await root('theme'), await root('paper'), await root('bar')], ['light', SEPIA, '#f3e9d2']);
  // A choice stays when the phone goes light; Auto follows it.
  await page.emulateMedia({ colorScheme: 'light' });
  assert.equal(await root('paper'), SEPIA);
  await colour('Night').tap();
  assert.equal(await root('paper'), NIGHT);
  await colour('Auto').tap();
  assert.equal(await root('paper'), DAY);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await colour('Day').tap();
  assert.equal(await root('paper'), DAY);

  await colour('Sepia').tap();
  await page.getByRole('button', { name: 'Large' }).tap();
  await page.getByRole('button', { name: '30 min' }).tap();
  await page.locator('.st-about', { hasText: /^Your relay is version \d+\.\d+\.\d+\.$/ }).waitFor();
  await page.reload();
  await page.locator('.hr-row').first().waitFor();
  assert.deepEqual([await root('paper'), await root('fs')], [SEPIA, '18px']);
  await page.locator('.hr-row[data-id="h-kitchen"] .hr-boost').tap();
  await toast(page, /^Kitchen: .* for 30 min/);
  assert.equal(asked(calls).at(-1).boost.minutes, 30);
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('wallpanel.settings.v1')));
  assert.doesNotMatch(JSON.stringify(kept), /sepia/, 'the panel\'s own settings don\'t change');
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('it looks again each minute while it\'s on screen, says when it can\'t, and fits a phone in light and dark', async () => {
  const live = await openPhone({ saved: true, clock: 'install' });
  await live.page.locator('.hr-row').first().waitFor();
  const looks = () => live.calls.filter((c) => c.service === 'radiators' && c.url.endsWith('?fresh') && c.method === 'GET').length;
  const n = looks();
  await live.page.clock.runFor(61e3);
  await live.page.waitForTimeout(300);
  assert.equal(looks(), n + 1);
  await live.page.clock.runFor(10 * 60e3);
  assert.ok(await live.page.locator('.hr-row').first().isVisible(), 'it doesn\'t close itself like the panel\'s');
  await live.ctx.close();

  const down = await openPhone({ saved: true, fail: new Set(['radiators']) });
  await down.page.locator('.hs-note .bad', { hasText: 'eWeLink error 500' }).waitFor();
  await down.ctx.close();

  for (const [dark, size] of [[true, 'normal'], [false, 'normal'], [true, 'large']]) for (const viewport of [PHONE, { width: 360, height: 740 }]) {
    const { ctx, page, problems } = await openPhone({ saved: true, dark, look: { colours: 'auto', size }, viewport, boiler: boiler(), energy: houseEnergy(NOW) });
    const fits = async (what) => assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.heat-screen button, .heat-screen h1, .heat-screen h2, .heat-screen .hr-state')].filter((el) => { const b = el.getBoundingClientRect(); return b.width && !el.closest('.day') && (b.right > innerWidth + 1 || b.left < -1); }).map((el) => `${el.className} ${el.textContent.slice(0, 30)}`)), [], `${what} at ${viewport.width}, ${size} text`);
    await page.locator('.hr-row').first().waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), dark ? 'dark' : 'light');
    await fits('rooms');
    await tab(page, 'Settings').tap();
    await fits('settings');
    await page.getByRole('button', { name: 'Add another phone' }).tap();
    await fits('the code');
    assert.ok(await page.locator('.ha-code').evaluate((el) => { const b = el.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight && b.width > 200; }), 'the whole code is on screen');
    await page.goBack();
    await page.goBack();
    await page.locator('.hr-row[data-id="h-nursery"] .hr-id').tap();
    await page.getByRole('button', { name: 'Temperature up' }).tap();
    await fits('a room');
    await page.getByRole('button', { name: 'Discard' }).tap();
    await page.getByRole('button', { name: 'Temporary schedule' }).tap();
    await fits('a temporary schedule');
    await page.getByRole('button', { name: 'Next: choose its times' }).tap();
    await page.locator('.rm-temp', { hasText: 'Temporary until Fri 2 Oct' }).waitFor();
    await fits('choosing its times');
    await page.getByRole('button', { name: 'Cancel' }).tap();
    await page.getByRole('button', { name: 'Not in use' }).tap();
    await fits('not in use');
    await page.goBack();
    await page.goBack();
    await page.getByRole('button', { name: 'Boost all' }).tap();
    await fits('boost all');
    await page.goBack();
    for (const t of ['Costs', 'Gas', 'Electricity']) { await tab(page, t).tap(); await page.locator('h1', { hasText: t === 'Costs' ? 'Heating costs' : t }).waitFor(); await fits(t); }
    assert.deepEqual(problems, []);
    await ctx.close();
  }
});

test('gas, electricity and costs: the panel leaves its Fuse readings with the relay, and the phone shows the same figures', async () => {
  const panel = await openPanel(env, { settings: fuseSettings(NOW), fuse: true, fuseView: 'M', fuseFuel: 'elec', radiators: true, house: true });
  await panel.page.locator('.price .big .num').waitFor();
  const until = Date.now() + 8000;
  const left = () => panel.calls.find((c) => c.service === 'radiators' && c.method === 'POST' && c.url.endsWith('/radiators/energy'));
  while (!left() && Date.now() < until) await panel.page.waitForTimeout(50);
  const month = await panel.page.locator('.price .big .num').textContent();
  assert.deepEqual(panel.problems, []);
  await panel.ctx.close();
  const energy = left().body;
  assert.doesNotMatch(JSON.stringify(energy), /prem-1|Test Street|07700|fuse-/, 'no account, address, number or sign-in');

  const { ctx, page, calls, problems } = await openPhone({ saved: true, energy });
  await page.locator('.hr-row').first().waitFor();
  await tab(page, 'Electricity').tap();
  await page.locator('.en-when h2', { hasText: 'Today so far' }).waitFor();
  await page.getByRole('button', { name: 'Month', exact: true }).tap();
  await page.locator('.en-when h2', { hasText: 'September so far' }).waitFor();
  assert.equal(await page.locator('.en-big').textContent(), month);
  // A bar's own figures, in pounds or kWh; then the month before.
  await page.locator('.ch-hit').nth(9).tap();
  assert.match(await page.locator('.en-read').textContent(), /^£\d\.\d\d for [\d.]+ kWh, Thu 10 Sept?$/);
  assert.equal(await page.locator('.ch-bar.on').count(), 1);
  await page.getByRole('button', { name: 'kWh' }).tap();
  assert.equal(await page.locator('.ch-bar.on').count(), 1);
  await page.getByRole('button', { name: 'The month before' }).tap();
  await page.locator('.en-when h2', { hasText: /^August$/ }).waitFor();
  assert.ok(await page.getByRole('button', { name: 'The month before' }).isDisabled());
  assert.deepEqual(await page.locator('.en-row dt').allTextContents(), ['Yesterday', 'Average day, last 7 days', 'September so far', 'August', '2026 so far', 'What you pay']);

  await tab(page, 'Costs').tap();
  await page.locator('.co-row').first().waitFor();
  assert.equal(await page.getByRole('button', { name: 'Radiator sizes' }).count(), 0, 'those are the panel\'s to set');
  await page.goBack(); // one step back, however many tabs
  await page.locator('h1', { hasText: 'Heating' }).waitFor();
  assert.ok(await page.locator('.hr-row').first().isVisible());
  assert.ok(calls.every((c) => c.service !== 'fuse'), 'the phone never asks Fuse');
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('gas is read once a day: no hours, and the newest days are estimates; old readings, none, and an older relay say so', async () => {
  const at = Date.parse('2026-09-25T08:41:00Z');
  let { ctx, page } = await openPhone({ saved: true, energy: { at: Date.now() - 26 * 3600e3, data: houseEnergy(at) } });
  await tab(page, 'Gas').tap();
  await page.locator('.en-when h2', { hasText: 'Last 7 days' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Day', exact: true }).count(), 0);
  assert.match(await page.locator('.en-sum p').textContent(), /^About \d+ kWh\. £\d\.\d\d of it is estimated, because gas is read about once a day\.$/);
  await page.locator('.ch-hit').nth(5).tap();
  assert.match(await page.locator('.en-read').textContent(), /^About £\d\.\d\d Thu 24 Sept?, until gas is read$/);
  await page.locator('.en-from.old', { hasText: 'The wall panel last sent readings at 07:41 yesterday' }).waitFor().catch(async () => assert.match(await page.locator('.en-from.old').textContent(), /yesterday/));
  await ctx.close();

  ({ ctx, page } = await openPhone({ saved: true }));
  await tab(page, 'Gas').tap();
  await page.locator('.hs-empty', { hasText: 'No readings yet. The wall panel sends its gas and electricity readings' }).waitFor();
  await ctx.close();

  ({ ctx, page } = await openPhone({ saved: true, relay14: true }));
  await page.locator('.hr-row').first().waitFor();
  await tab(page, 'Electricity').tap();
  await page.locator('.hs-empty', { hasText: 'need the newer relay (version 1.5.0)' }).waitFor();
  await ctx.close();
});
