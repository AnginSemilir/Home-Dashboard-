// SPDX-License-Identifier: AGPL-3.0-only
// The Heating screen: every room's day, boosts, the dial, the week, and costs. Behind it is the real relay
// (relay/radiators-relay.js) in front of a fake eWeLink, so these also check that the two understand each other.
// The panel's clock is Friday 25 September 2026, 09:41.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startBrowser, openPanel, NOW } from '../support/browser.js';
import { fuseSettings, housePlan } from '../support/mocks.js';

let env;
before(async () => { env = await startBrowser(); });
after(async () => { await env?.close(); });

const sets = (calls) => calls.filter((c) => c.service === 'ewelink' && c.method === 'POST').map((c) => c.body);
const asked = (calls) => calls.filter((c) => c.service === 'radiators' && c.method === 'POST').map((c) => c.body);
const state = (page, id) => page.locator(`.hr-row[data-id="${id}"] .hr-state`).textContent();
const toast = (page, text) => page.locator('.toast:not(.hidden)', { hasText: text }).waitFor();
const boiler = () => ({ enabled: true, calling: true, since: Date.now() - 60e3, demand: ['Dining room', 'Living room'], fallback: false, ran: Date.now() });
async function openHeating(opts = {}) {
  const got = await openPanel(env, { radiators: true, ...opts });
  await got.page.locator('#dock .b-heat').click();
  await got.page.locator('#heating .hr-row').first().waitFor();
  return got;
}
/** Hex as the valve keeps it → "00:00 16, 06:30 21". */
const readDay = (hex) => [...new Set(hex.match(/.{8}/g))].map((p) => { const m = parseInt(p.slice(0, 4), 16); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')} ${parseInt(p.slice(4), 16) / 10}`; }).join(', ');

test('the Heating button says what the boiler is doing and opens every room, with its day', async () => {
  const { ctx, page, problems } = await openPanel(env, { radiators: true, boiler: boiler() });
  const button = page.locator('#dock .b-heat');
  await button.locator('.d-sub', { hasText: '2 rooms warming' }).waitFor();
  await button.click();
  await page.locator('#heating .hr-row').first().waitFor();
  assert.deepEqual(await page.$$eval('#heating .hr-row', (els) => els.map((el) => [el.querySelector('.hr-name').textContent, el.querySelector('.hr-temp').textContent, el.querySelector('.hr-state').textContent])), [
    ['Cloakroom', '16.9°', 'Offline: check its batteries'],
    ['Dining room', '17.8°', 'Battery 12%. Warming to 19°'],
    ['Hallway', '17.1°', 'Off'],
    ['Kitchen', '19.6°', 'Held at 19°'],
    ['Living room', '19.2°', 'Warming to 20.5°'],
  ]);
  await page.locator('.hs-boiler.on', { hasText: 'Boiler on for Dining room and Living room' }).waitFor();
  // The day: what's planned, what was measured, and when it was on. Held rooms show what they're held at from now on.
  const living = page.locator('.hr-row[data-id="trv-living"] .day');
  assert.deepEqual(await living.locator('.blk em').allTextContents(), ['16°', '20.5°', '16°']);
  await living.locator('svg.real path').waitFor({ state: 'attached' });
  assert.ok(await living.locator('.burn').count() > 0);
  assert.equal(await page.locator('.hr-row[data-id="trv-kitchen"] .blk.hold').count(), 1);
  assert.equal(await page.locator('.hr-row[data-id="trv-hall"] .blk.off').count(), 1);
  assert.equal(await page.locator('.hr-hours b').textContent(), '09:41');
  assert.match(await page.locator('.hr-total').textContent(), /^About \d+p of heating so far today$/);
  assert.ok(await page.getByRole('button', { name: /^Boost Cloakroom/ }).isDisabled(), 'an offline room can\'t be changed');

  await page.getByRole('button', { name: 'Back to the panel' }).click();
  assert.ok(await page.locator('#heating').isHidden());
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('the floor plan has the chosen room\'s dial beside it, and the panel remembers it', async () => {
  const { ctx, page, calls, problems } = await openHeating({ house: true, plan: housePlan() });
  const show = (name) => page.getByRole('group', { name: 'Show' }).getByRole('button', { name });
  await show('Floor plan').click();
  await page.locator('.fp-head h2', { hasText: 'Kitchen' }).waitFor(); // it's warming up
  assert.equal(await page.locator('button.fp-label').count(), 8);
  // Everything is on the screen at once: the plan, the dial and its buttons.
  assert.deepEqual(await page.evaluate(() => {
    const body = document.querySelector('.hs-body').getBoundingClientRect();
    return ['.fp-map', '.fp-side', '.rm-modes', '.hr-foot'].filter((q) => { const b = document.querySelector(q).getBoundingClientRect(); return b.top < body.top - 1 || b.bottom > body.bottom + 1 || b.right > body.right + 1; });
  }), []);
  await page.locator('.fp-label[data-id="h-nursery"]').click();
  await page.locator('.fp-head h2', { hasText: 'Nursery' }).waitFor();
  assert.equal(await page.locator('.fp-label[aria-pressed="true"]').getAttribute('data-id'), 'h-nursery');
  await page.getByRole('button', { name: 'Nursery warmer' }).click();
  // Another room straight after: the first one's change is still sent.
  await page.locator('.fp-label[data-id="h-utility"]').click();
  await toast(page, 'Nursery: 19.5°');
  assert.equal(asked(calls).at(-1).radiator, 'h-nursery');
  await page.locator('.fp-label[data-id="h-nursery"]', { hasText: 'Boost 19.5°' }).waitFor();

  // A schedule is changed in the room itself; Back comes back to the plan.
  await page.getByRole('button', { name: 'Temporary schedule' }).click();
  await page.getByRole('button', { name: 'Next: choose its times' }).click();
  await page.locator('h1', { hasText: 'Utility room' }).waitFor();
  await page.locator('.ed-says', { hasText: 'Until Fri 2 Oct. Now change its times.' }).waitFor();
  await page.getByRole('button', { name: 'Back to all rooms' }).click();
  await page.getByRole('button', { name: 'Its schedule' }).click();
  await page.locator('.wk-day').first().waitFor();
  await page.getByRole('button', { name: 'Back to all rooms' }).click();
  await show('Costs').click();
  await page.locator('.co-row').first().waitFor();

  await page.reload();
  await page.locator('#dock .b-heat').click();
  await page.locator('.fp-label').first().waitFor();
  await show('Rooms').click();
  await page.locator('.hr-row').first().waitFor();
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('one tap boosts a room for an hour, with a way back; Stop ends it', async () => {
  const { ctx, page, calls, problems } = await openHeating();
  await page.getByRole('button', { name: 'Boost Living room to 22.5° for 1 hour' }).click();
  await page.locator('.hr-row[data-id="trv-living"] .hr-boost.on').waitFor(); // at once
  await toast(page, 'Living room: 22.5° for 1 hour');
  assert.equal(await state(page, 'trv-living'), 'Boost to 22.5°, 1 h left');
  assert.deepEqual(asked(calls), [{ radiator: 'trv-living', boost: { temperature: 22.5, minutes: 60 } }]);
  assert.deepEqual(sets(calls), [{ type: 1, id: 'trv-living', params: { workMode: '0', manTargetTemp: 225 } }]);

  await page.locator('.toast button', { hasText: 'Undo' }).click();
  await toast(page, 'Living room: boost stopped');
  assert.deepEqual(sets(calls).at(-1), { type: 1, id: 'trv-living', params: { workMode: '2' } });
  assert.equal(await state(page, 'trv-living'), 'Warming to 20.5°');

  // Two at once go one after the other; a room that was off goes back to off.
  await page.getByRole('button', { name: /^Boost Hallway/ }).click();
  await page.getByRole('button', { name: /^Boost Dining room/ }).click();
  await toast(page, 'Dining room: 21° for 1 hour');
  await page.getByRole('button', { name: 'Stop the boost in Hallway' }).click();
  await toast(page, 'Hallway: boost stopped');
  assert.deepEqual(sets(calls).slice(2).map((s) => [s.id, s.params.workMode]), [['trv-hall', '0'], ['trv-dining', '0'], ['trv-hall', '1']]);
  assert.equal(await state(page, 'trv-hall'), 'Off');

  // Kitchen is held and the dining room is boosted: both back on schedule in one go.
  await page.getByRole('button', { name: 'Put 2 rooms back on schedule' }).click();
  await toast(page, 'Dining room and Kitchen: back on schedule');
  assert.deepEqual(asked(calls).at(-1), { radiator: ['trv-dining', 'trv-kitchen'], mode: 'schedule' });
  assert.deepEqual(sets(calls).slice(-2).map((s) => s.params.workMode), ['2', '2']);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('the dial: several taps make one change, kept until the schedule\'s next change, or for as long as you choose', async () => {
  const { ctx, page, calls, problems } = await openHeating();
  await page.locator('.hr-row[data-id="trv-living"]').click({ position: { x: 400, y: 30 } }); // anywhere on the row
  await page.locator('#heating h1', { hasText: 'Living room' }).waitFor();
  assert.equal(await page.locator('.dial-target').textContent(), '20.5°');
  assert.equal(await page.locator('.rm-says').textContent(), 'Next change: 16° at 22:00.');
  assert.equal(await page.locator('.keep .hs-chip.on').textContent(), 'Until 22:00');
  const warmer = page.getByRole('button', { name: 'Living room warmer' });
  await warmer.click();
  await warmer.click();
  await warmer.click();
  await page.getByRole('button', { name: 'Living room cooler' }).click();
  assert.equal(await page.locator('.dial-target').textContent(), '21.5°', 'shown at once');
  assert.equal(await page.locator('.rm-says').textContent(), '21.5° until 22:00, then back to its schedule.');
  assert.equal(asked(calls).length, 0, 'nothing sent while still tapping');
  await toast(page, 'Living room: 21.5° for 12.3 hours');
  assert.deepEqual(asked(calls), [{ radiator: 'trv-living', boost: { temperature: 21.5, minutes: 739 } }]);

  // A different time for the same temperature; then for good.
  await page.locator('.keep .hs-chip', { hasText: '2 hours' }).click();
  await toast(page, 'Living room: 21.5° for 2 hours');
  assert.equal(await page.locator('.rm-says').textContent(), '21.5° for another 2 h, then back to its schedule.');
  await page.locator('.keep .hs-chip', { hasText: 'Until changed' }).click();
  await toast(page, 'Living room: 21.5° until you change it');
  assert.deepEqual(asked(calls).at(-1), { radiator: 'trv-living', temperature: 21.5 });
  assert.equal(await page.locator('.rm-says').textContent(), 'Held at 21.5° until you change it.');

  // Turned by its ring, and sent when the room is left rather than lost.
  const box = await page.locator('.dial-face').boundingBox();
  const at = (deg, rad = 117) => [box.x + (150 + rad * Math.cos((deg * Math.PI) / 180)) * (box.width / 300), box.y + (146 + rad * Math.sin((deg * Math.PI) / 180)) * (box.width / 300)];
  await page.mouse.move(...at(135 + 270 * (11.5 / 15)));
  await page.mouse.down();
  await page.mouse.move(...at(135 + 270 * (10 / 15)), { steps: 4 });
  await page.mouse.move(...at(135 + 270 * (8 / 15)), { steps: 4 });
  assert.equal(await page.locator('.dial-target').textContent(), '18°');
  await page.mouse.up();
  await page.getByRole('button', { name: 'Back to all rooms' }).click();
  await toast(page, 'Living room: 18° until you change it');

  await page.locator('.hr-row[data-id="trv-living"] .hr-id').click();
  await page.getByRole('button', { name: 'Turn off' }).click();
  await toast(page, 'Living room: off');
  assert.equal(await page.locator('.dial-target').textContent(), 'Off');
  // From off, + starts from its manual temperature, not from the frost one.
  await page.getByRole('button', { name: 'Living room warmer' }).click();
  assert.equal(await page.locator('.dial-target').textContent(), '18°');
  await page.getByRole('button', { name: 'Back to schedule' }).click();
  await toast(page, 'Living room: back on schedule');
  await page.waitForTimeout(1500);
  assert.deepEqual(sets(calls).at(-1).params, { workMode: '2' }, 'and the turn before it was dropped');
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('the week: a change goes to the days that were the same, and only when saved; Undo puts the old one back', async () => {
  const { ctx, page, calls, problems } = await openHeating();
  await page.locator('.hr-row[data-id="trv-living"] .hr-id').click();
  // It opens on now: Friday's daytime, which is the same Monday to Friday.
  await page.locator('.ed h2', { hasText: 'Friday, 07:00 to 22:00' }).waitFor();
  assert.equal(await page.locator('.ed .hs-seg.on').textContent(), 'Mon to Fri');
  assert.equal(await page.locator('.wk-day.linked').count(), 5);
  await page.getByRole('button', { name: 'Temperature up' }).click();
  await page.getByRole('button', { name: 'Starts down' }).click();
  await page.getByRole('button', { name: 'Starts down' }).click();
  await page.locator('.ed h2', { hasText: 'Friday, 06:30 to 22:00' }).waitFor();
  assert.deepEqual(await page.locator('.wk-day[data-day="tues"] em').allTextContents(), ['16°', '21°', '16°'], 'Tuesday follows');
  assert.deepEqual(await page.locator('.wk-day[data-day="sat"] em').allTextContents(), ['16°', '20.5°'], 'Saturday doesn\'t (and its last hour is too short for a number)');
  assert.equal(asked(calls).length, 0);

  // Drag where the evening starts: 22:00 to 20:00.
  const strip = await page.locator('.wk-day.on .day').boundingBox(), grip = page.locator('.wk-day.on .grip').nth(1);
  const g = await grip.boundingBox();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(strip.x + (strip.width * 20) / 24, g.y + g.height / 2, { steps: 5 });
  await page.mouse.up();
  await page.locator('.ed h2', { hasText: 'Friday, 20:00 to midnight' }).waitFor();

  // Another stretch on Saturday, for Saturday only.
  await page.locator('.wk-day[data-day="sat"] .blk').nth(1).click();
  await page.locator('.ed .hs-seg.on', { hasText: 'Sat and Sun' }).waitFor();
  await page.locator('.ed .hs-seg', { hasText: 'Just Sat' }).click();
  await page.getByRole('button', { name: 'Add a change' }).click();
  await page.locator('.ed h2', { hasText: 'Saturday, 16:00 to 23:00' }).waitFor();

  await page.getByRole('button', { name: 'Save schedule' }).click();
  await toast(page, 'Living room: new schedule saved for Monday, Tuesday, Wednesday, Thursday, Friday and Saturday');
  const saved = sets(calls).at(-1).params;
  assert.equal(readDay(saved.mon), '00:00 16, 06:30 21, 20:00 16');
  assert.equal(readDay(saved.fri), '00:00 16, 06:30 21, 20:00 16');
  assert.equal(readDay(saved.sat), '00:00 16, 08:30 20.5, 16:00 18.5, 23:00 16');
  assert.equal(readDay(saved.sun), '00:00 16, 08:30 20.5, 23:00 16', 'all seven days are always sent');
  assert.deepEqual(Object.keys(asked(calls).at(-1).week), ['mon', 'tues', 'wed', 'thur', 'fri', 'sat'], 'the relay is only given the changed ones');
  assert.equal(await page.getByRole('button', { name: 'Save schedule' }).count(), 0);

  await page.locator('.toast button', { hasText: 'Undo' }).click();
  await toast(page, 'Living room: old schedule put back');
  assert.equal(readDay(sets(calls).at(-1).params.sat), '00:00 16, 08:30 20.5, 23:00 16');

  // Left without saving: nothing is sent, and it can be gone back to.
  await page.locator('.ed h2').waitFor();
  await page.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('button', { name: 'Back to all rooms' }).click();
  await toast(page, 'Living room\'s schedule wasn\'t saved');
  await page.locator('.toast button', { hasText: 'Go back' }).click();
  await page.getByRole('button', { name: 'Discard' }).click();
  assert.equal(await page.getByRole('button', { name: 'Discard' }).count(), 0);
  assert.equal(asked(calls).length, 2);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('the whole house: Boost all keeps the nursery at 20° or below, and Away holds every room until a time', async () => {
  const { ctx, page, calls, problems } = await openHeating({ house: true });
  await page.getByRole('button', { name: 'Boost all' }).click();
  await page.locator('.sh-card p', { hasText: 'Nursery stops at 20°.' }).waitFor();
  await page.getByRole('button', { name: 'Boost to 21° until 10:41' }).click();
  await toast(page, 'Nursery: 20° for 1 hour');
  assert.deepEqual(asked(calls).map((c) => [c.radiator.length, c.boost]), [[7, { temperature: 21, minutes: 60 }], ['h-nursery'.length, { temperature: 20, minutes: 60 }]]);
  assert.equal(await page.locator('.hr-boost.on').count(), 8);

  await page.getByRole('button', { name: 'Away' }).click();
  await page.locator('.hs-sheet .hs-chip', { hasText: '1 week' }).click();
  await page.getByRole('button', { name: 'Cooler' }).click();
  await page.getByRole('button', { name: /^Hold 13\.5° until 09:41 on Fri$/ }).click();
  await toast(page, 'Every room: 13.5° for 1 week');
  assert.equal(await state(page, 'h-kitchen'), 'At 13.5° for 7 days');
  await page.getByRole('button', { name: 'Put 8 rooms back on schedule' }).click();
  await toast(page, '8 rooms: back on schedule');
  assert.equal(await page.locator('.hr-boost.on').count(), 0);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('costs: each room\'s share, against the gas meter; radiator sizes change them and are kept', async () => {
  const { ctx, page, problems } = await openHeating({ settings: fuseSettings(NOW), fuse: true, house: true, boiler: boiler() });
  await page.getByRole('button', { name: 'Costs' }).click();
  await page.locator('.co-row').first().waitFor();
  assert.equal(await page.locator('.co-row').count(), 9, 'eight rooms and the bathroom');
  await page.locator('.hs-seg', { hasText: '7 days' }).click();
  await page.locator('.co-how', { hasText: /6 of the 7 days add up to your gas meter, less 6 kWh a day for hot water and cooking/ }).waitFor();
  const total = await page.locator('.co-sum b').textContent();
  const pence = async (id) => { const t = await page.locator(`.co-row[data-id="${id}"] b`).textContent(); return t.startsWith('£') ? Math.round(Number(t.slice(1)) * 100) : parseInt(t, 10); };
  const before = await pence('h-kitchen');
  await page.getByRole('button', { name: 'Radiator sizes' }).click();
  await page.locator('.sz-row[data-id="h-kitchen"] .hs-seg', { hasText: 'Extra large' }).click();
  await page.locator('.sh-close').click();
  assert.ok(await pence('h-kitchen') > before * 1.5, 'a bigger radiator, a bigger share');
  assert.ok(Math.abs(parseFloat(total.slice(1)) - parseFloat((await page.locator('.co-sum b').textContent()).slice(1))) < 0.8, 'of about the same total');
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('wallpanel.settings.v1')).heating);
  assert.deepEqual(kept.sizes, { 'h-kitchen': 'xl' });
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('nothing recorded yet, and a relay from before all this: both say what to do, and temperatures still work', async () => {
  let { ctx, page, calls, problems } = await openHeating({ heatLog: false });
  await page.getByRole('button', { name: 'Costs' }).click();
  await page.locator('.hs-empty', { hasText: 'they need the boiler rule on' }).waitFor();
  await ctx.close();

  ({ ctx, page, calls, problems } = await openHeating({ oldRelay: true }));
  await page.locator('.hs-note', { hasText: 'need the newer relay' }).waitFor();
  assert.equal(await page.locator('.hr-boost').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Costs' }).count(), 0);
  await page.locator('.hr-row[data-id="trv-living"] .hr-id').click();
  await page.getByRole('button', { name: 'Living room warmer' }).click();
  await toast(page, 'Living room: 21° until you change it');
  assert.deepEqual(asked(calls), [{ radiator: 'trv-living', temperature: 21 }]);
  assert.equal(calls.filter((c) => c.url?.endsWith('/usage')).length, 0);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('when eWeLink fails: a change that didn\'t go through says why and is put back, and the screen says what is wrong', async () => {
  let { ctx, page } = await openHeating({ fail: new Set(['radiator-offline']) });
  await page.getByRole('button', { name: /^Boost Living room/ }).click();
  await toast(page, /Living room wasn't changed: .*didn't take the change/);
  assert.equal(await state(page, 'trv-living'), 'Warming to 20.5°');
  await ctx.close();

  ({ ctx, page } = await openPanel(env, { radiators: true, fail: new Set(['radiators']) }));
  await page.locator('#tiles .indoor .dot.error').waitFor();
  await page.locator('#dock .b-heat').click();
  await page.locator('#heating .hs-note .bad', { hasText: 'eWeLink error 500: internal error' }).waitFor();
  await ctx.close();
});

test('everything fits, at both sizes, and it closes by itself when left', async () => {
  for (const viewport of [{ width: 1280, height: 800 }, { width: 960, height: 600 }]) {
    const { ctx, page, problems } = await openHeating({ house: true, settings: fuseSettings(NOW), fuse: true, boiler: boiler(), viewport });
    const fits = async (what) => {
      const over = await page.evaluate(() => {
        const body = document.querySelector('#heating .hs-body'), out = [];
        if (body.scrollHeight > body.clientHeight + 1) out.push(`body ${body.scrollHeight} > ${body.clientHeight}`);
        for (const el of document.querySelectorAll('#heating button, #heating h1, #heating h2, #heating .hr-state, #heating .co-row')) {
          const b = el.getBoundingClientRect();
          if (b.width && (b.right > innerWidth + 1 || b.bottom > innerHeight + 1 || b.left < -1 || b.top < -1)) out.push(`${el.className || el.tagName} "${el.textContent.slice(0, 30)}"`);
        }
        return out;
      });
      assert.deepEqual(over, [], `${what} at ${viewport.width}`);
    };
    await fits('rooms');
    await page.locator('.hr-row[data-id="h-nursery"] .hr-id').click();
    await page.getByRole('button', { name: 'Temperature up' }).click();
    await fits('a room');
    await page.getByRole('button', { name: 'Discard' }).click();
    await page.getByRole('button', { name: 'Back to all rooms' }).click();
    await page.getByRole('button', { name: 'Costs' }).click();
    await fits('costs');
    await page.getByRole('button', { name: 'Radiator sizes' }).click();
    await fits('sizes');
    assert.deepEqual(problems, []);
    await ctx.close();
  }
  const { ctx, page } = await openHeating({ clock: 'install' });
  await page.clock.runFor(170e3);
  assert.ok(await page.locator('#heating').isVisible());
  await page.clock.runFor(15e3);
  assert.ok(await page.locator('#heating').isHidden());
  await ctx.close();
});

test('a room not in use: held low until a day, left out of Boost all, and boosted without losing that', async () => {
  const { ctx, page, calls, problems } = await openHeating({ house: true });
  await page.locator('.hr-row[data-id="h-living"] .hr-id').click();
  await page.getByRole('button', { name: 'Not in use' }).click();
  await page.getByRole('button', { name: 'Cooler', exact: true }).click();
  await page.getByRole('button', { name: '2 weeks' }).click();
  await page.getByRole('button', { name: 'A day later' }).click();
  await page.getByRole('button', { name: 'Keep at 11.5° until Sat 10 Oct' }).click();
  await toast(page, 'Living room: 11.5° until Sat 10 Oct');
  // From 09:41 today to the start of that day.
  assert.deepEqual(asked(calls).at(-1), { radiator: 'h-living', boost: { temperature: 11.5, minutes: 14 * 1440 + 14 * 60 + 19, away: true } });
  await page.locator('.rm-says', { hasText: 'Not in use: 11.5° until Sat 10 Oct, then back to its schedule.' }).waitFor();
  assert.ok(await page.getByRole('button', { name: 'Change dates' }).isVisible());

  // Turned up from here: an hour, then low again.
  await page.getByRole('button', { name: 'Living room warmer' }).click();
  await page.locator('.rm-says', { hasText: '12° for 1 hour, then back to 11.5° until Sat 10 Oct.' }).waitFor();
  await toast(page, 'Living room: 12° for 1 hour');
  await page.locator('.rm-says', { hasText: /^12° for another .*, then back to 11\.5° until Sat 10 Oct\./ }).waitFor();
  await page.getByRole('button', { name: 'Back to all rooms' }).click();
  await page.getByRole('button', { name: 'Stop the boost in Living room' }).click();
  await toast(page, 'Living room: back to 11.5° until Sat 10 Oct');
  await page.waitForFunction(() => document.querySelector('.hr-row[data-id="h-living"] .hr-state').textContent === 'Not in use until Sat 10 Oct');
  assert.equal(sets(calls).at(-1).params.manTargetTemp, 115);

  await page.getByRole('button', { name: 'Boost all' }).click();
  await page.locator('.sh-card p', { hasText: 'Living room isn\'t in use, so it stays at 11.5°.' }).waitFor();
  await page.getByRole('button', { name: /^Boost to 21° until/ }).click();
  await page.waitForFunction(() => document.querySelector('.hr-row[data-id="h-tv"] .hr-state')?.textContent.startsWith('Boost to 21°'));
  await toast(page, 'Nursery: 20°');
  assert.ok(!asked(calls).slice(-2).flatMap((b) => b.radiator).includes('h-living'));
  await page.getByRole('button', { name: /^Put 7 rooms back on schedule/ }).click();
  await page.waitForFunction(() => !document.querySelector('.hr-boost.on'));
  assert.equal(await state(page, 'h-living'), 'Not in use until Sat 10 Oct');

  // In use again.
  await page.locator('.hr-row[data-id="h-living"] .hr-id').click();
  await page.getByRole('button', { name: 'Back to schedule' }).click();
  await toast(page, 'Living room: back on schedule');
  assert.equal(sets(calls).at(-1).params.workMode, '2');
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('a temporary schedule: which day it ends, its times, and the usual one back on that day or sooner', async () => {
  const { ctx, page, calls, problems } = await openHeating({ house: true });
  const says = (text) => page.locator('.ed-says', { hasText: text }).waitFor();
  await page.locator('.hr-row[data-id="h-living"] .hr-id').click();
  const usual = await page.locator('.wk-day[data-day="mon"] .blk').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));

  // The day first, then its times. Nothing is sent before Save.
  await page.getByRole('button', { name: 'Temporary schedule' }).click();
  await page.getByRole('button', { name: '2 weeks' }).click();
  await page.getByRole('button', { name: 'A day later' }).click();
  await page.getByRole('button', { name: 'Next: choose its times' }).click();
  await says('Until Sat 10 Oct. Now change its times.');
  assert.equal(asked(calls).length, 0);
  await page.locator('.wk-day.on .blk').nth(1).click();
  await page.getByRole('button', { name: 'Temperature down' }).click();
  await page.getByRole('button', { name: 'Save until Sat 10 Oct' }).click();
  await toast(page, 'Living room: temporary schedule until Sat 10 Oct');
  const { week, ...rest } = asked(calls).at(-1);
  assert.deepEqual(rest, { radiator: 'h-living', minutes: 14 * 1440 + 14 * 60 + 19 }, 'to the start of that day');
  assert.deepEqual(Object.keys(week), ['mon', 'tues', 'wed', 'thur', 'fri']);
  await says('Temporary until Sat 10 Oct, then its usual schedule.');
  await page.locator('.rm-says', { hasText: 'Temporary schedule until Sat 10 Oct.' }).waitFor();

  // Changed while it's on: still temporary. Then a sooner day.
  await page.getByRole('button', { name: 'Temperature down' }).click();
  await page.getByRole('button', { name: 'Save until Sat 10 Oct' }).click();
  await toast(page, 'Living room: temporary schedule saved for Monday to Friday');
  assert.equal(asked(calls).at(-1).minutes, undefined, 'the relay keeps the day it ends');
  await page.getByRole('button', { name: 'Change date' }).click();
  await page.getByRole('button', { name: '3 days' }).click();
  await page.getByRole('button', { name: 'Keep it until Mon 28 Sept' }).click();
  await toast(page, 'Living room: temporary schedule until Mon 28 Sept');
  assert.equal(asked(calls).at(-1).minutes, 2 * 1440 + 14 * 60 + 19);
  await page.getByRole('button', { name: 'Back to all rooms' }).click();
  await page.waitForFunction(() => document.querySelector('.hr-row[data-id="h-living"] .hr-state').textContent === 'Temporary until Mon 28 Sept');

  // Ended early, undone, and ended again: the first usual schedule is what comes back.
  await page.locator('.hr-row[data-id="h-living"] .hr-id').click();
  await page.getByRole('button', { name: 'End now' }).click();
  await toast(page, 'Living room: back to its usual schedule');
  await page.locator('.toast button', { hasText: 'Undo' }).click();
  await toast(page, 'Living room: temporary schedule until Mon 28 Sept');
  await says('Temporary until Mon 28 Sept');
  await page.getByRole('button', { name: 'End now' }).click();
  await toast(page, 'Living room: back to its usual schedule');
  await says('Tap a stretch to change it');
  assert.deepEqual(asked(calls).at(-1), { radiator: 'h-living', week: null });
  assert.deepEqual(await page.locator('.wk-day[data-day="mon"] .blk').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label'))), usual);

  // Or the times first, then until when; Undo puts the usual one straight back.
  await page.locator('.wk-day.on .blk').nth(1).click();
  await page.getByRole('button', { name: 'Temperature up' }).click();
  await page.getByRole('button', { name: 'Save until…' }).click();
  await page.getByRole('button', { name: 'Save until Fri 2 Oct' }).click();
  await toast(page, 'Living room: temporary schedule until Fri 2 Oct');
  await page.locator('.toast button', { hasText: 'Undo' }).click();
  await toast(page, 'Living room: back to its usual schedule');
  assert.deepEqual(asked(calls).at(-1), { radiator: 'h-living', week: null });
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('a room not in use with version 1.4 of the relay: up to 14 days, and it can be ended from the list', async () => {
  const { ctx, page, calls, problems } = await openHeating({ house: true, relay14: true });
  await page.locator('.hr-row[data-id="h-spare"] .hr-id').click();
  assert.equal(await page.getByRole('button', { name: 'Temporary schedule' }).count(), 0, 'that needs version 1.7');
  await page.getByRole('button', { name: 'Not in use' }).click();
  assert.equal(await page.getByRole('button', { name: '4 weeks' }).count(), 0);
  await page.getByRole('button', { name: '2 weeks' }).click();
  assert.ok(await page.getByRole('button', { name: 'A day later' }).isDisabled());
  await page.getByRole('button', { name: /^Keep at 12° until Fri 9 Oct/ }).click();
  await toast(page, 'Spare bedroom: 12° until Fri 9 Oct');
  await page.getByRole('button', { name: 'Back to all rooms' }).click();
  await page.getByRole('button', { name: 'Use Spare bedroom again now' }).click();
  await toast(page, 'Spare bedroom: in use again');
  assert.equal(sets(calls).at(-1).params.workMode, '2');
  assert.equal(calls.filter((c) => c.service === 'radiators' && c.url.endsWith('/energy')).length, 0, 'no readings shared with a relay that can\'t take them');
  assert.deepEqual(problems, []);
  await ctx.close();
});
