// SPDX-License-Identifier: AGPL-3.0-only
// Tests for web/js/radiators.js: the panel's side of the radiators relay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Radiators, cleanList, summary, toStep, newAccessKey } from '../../js/radiators.js';
import { loadSettings } from '../../js/config.js';

const settings = (relay, key) => {
  const s = loadSettings({ getItem: () => null, setItem() {} });
  s.radiators = { relay, key };
  return s;
};

test('set up only with an https relay address and a key; the address is tidied', () => {
  assert.equal(new Radiators(settings('', '')).configured, false);
  assert.equal(new Radiators(settings('https://r.example.workers.dev', '')).configured, false);
  assert.equal(new Radiators(settings('http://r.example.workers.dev', 'k')).configured, false);
  assert.equal(new Radiators(settings('https://r.example.workers.dev/radiators', 'k')).configured, false, 'just the address, not a path');
  const r = new Radiators(settings(' https://r.example.workers.dev/ ', 'k'));
  assert.equal(r.configured, true);
  assert.equal(r.base, 'https://r.example.workers.dev');
});

test('a new access key: 32 letters and digits, safe in an address, and different each time', () => {
  const keys = new Set(Array.from({ length: 200 }, () => newAccessKey()));
  assert.equal(keys.size, 200);
  for (const k of keys) assert.match(k, /^[a-km-zA-HJ-NP-Z2-9]{32}$/);
});

test('temperatures go in half degrees, from 4 to 35', () => {
  assert.equal(toStep(20.3), 20.5);
  assert.equal(toStep(20.2), 20);
  assert.equal(toStep(3), 4);
  assert.equal(toStep(36), 35);
});

test('the relay\'s answer is checked: wrong types are dropped or made safe', () => {
  assert.throws(() => cleanList({ radiators: [] }), /isn't a list/);
  const got = cleanList([
    { id: 'a', name: ' Lounge ', online: true, tempC: 19.5, targetC: 21, mode: 'manual', heating: true, battery: 80 },
    { id: 'b', name: '', tempC: '19', targetC: null, mode: 'boost', heating: 'yes', battery: '5' },
    { name: 'no id' }, null, { id: 7 },
  ]);
  assert.deepEqual(got, [
    { id: 'a', name: 'Lounge', online: true, tempC: 19.5, targetC: 21, manualC: null, mode: 'manual', heating: true, battery: 80, week: null, boost: null, temp: null },
    { id: 'b', name: 'b', online: true, tempC: null, targetC: null, manualC: null, mode: 'unknown', heating: false, battery: null, week: null, boost: null, temp: null },
  ]);
});

test('the Indoor tile\'s summary counts only radiators that are online', () => {
  const s = summary([
    { name: 'A', online: true, heating: true, tempC: 18.2, battery: 90 },
    { name: 'B', online: true, heating: false, tempC: 20.6, battery: 15 },
    { name: 'C', online: false, heating: true, tempC: 10, battery: null },
  ]);
  assert.deepEqual(s, { total: 3, heating: 1, min: 18.2, max: 20.6, offline: ['C'], lowBattery: ['B'] });
  assert.deepEqual(summary([]), { total: 0, heating: 0, min: null, max: null, offline: [], lowBattery: [] });
});

test('it sends the key to the relay only, and a change as the relay expects it', async () => {
  const sent = [];
  globalThis.fetch = async (url, opts = {}) => {
    sent.push({ url, method: opts.method || 'GET', headers: opts.headers, body: opts.body });
    return new Response(JSON.stringify({ radiators: [{ id: 'a', name: 'Lounge', mode: 'manual', targetC: 21 }], done: ['Lounge'] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const r = new Radiators(settings('https://r.example.workers.dev', 'sekret'));
  const list = await r.list({ fresh: true });
  assert.equal(list.radiators[0].name, 'Lounge');
  await r.set('a', { temperature: 21 });
  assert.deepEqual(sent.map((c) => [c.method, c.url]), [['GET', 'https://r.example.workers.dev/radiators?fresh'], ['POST', 'https://r.example.workers.dev/radiators']]);
  assert.ok(sent.every((c) => c.headers['X-Access-Key'] === 'sekret'));
  assert.deepEqual(JSON.parse(sent[1].body), { radiator: 'a', temperature: 21 });

  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'The relay refused the access key. Check it in Settings → Radiators.' }), { status: 401, headers: { 'content-type': 'application/json' } });
  await assert.rejects(r.list(), /401 The relay refused the access key/);
  await assert.rejects(new Radiators(settings('https://r.example.workers.dev', '')).list(), /access key/);
});

test('the boiler\'s state from the relay is checked too', async () => {
  const { cleanBoiler } = await import('../../js/radiators.js');
  assert.deepEqual(cleanBoiler(undefined), { enabled: false });
  assert.deepEqual(cleanBoiler({ enabled: 'yes' }), { enabled: false });
  assert.deepEqual(cleanBoiler({ enabled: true, calling: true, demand: ['Kitchen', 7], words: 'Boiler on: Kitchen is heating.', extra: 1 }),
    { enabled: true, calling: true, fallback: false, demand: ['Kitchen'], words: 'Boiler on: Kitchen is heating.' });
});
