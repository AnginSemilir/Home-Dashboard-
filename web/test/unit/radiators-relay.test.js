// SPDX-License-Identifier: AGPL-3.0-only
// The radiators relay a user deploys on Cloudflare (relay/radiators-relay.js), run here against a fake eWeLink,
// a fake Google (the Nest) and a fake KV store: signing as eWeLink documents, connecting, renewing the sign-in,
// what the panel and Claude (MCP) can read and change, what it refuses, and the boiler rule.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { makeRelay, sign, parseRadiator, pick, changeFor, describe, decide, boilerConfig, boilerWords, BOILER, parseDay, dayCode, weekWords, DAYS, keepLog, addHistory, localDay, weekCodes, leftWords } from '../../../relay/radiators-relay.js';

const PANEL = 'https://anginsemilir.github.io';
const RELAY = 'https://radiators-relay.example.workers.dev';
const KEY = 'correct-horse-battery-staple-42';
const DAY = 864e5;

// eWeLink's records for a gateway and three TRVZBs (one on firmware 1.4+, which sends strings).
const things = () => [
  { itemType: 1, index: 1, itemData: { deviceid: '1000aaaa01', name: 'Zigbee Bridge Pro', online: true, extra: { uiid: 168 }, params: {} } },
  { itemType: 1, index: 2, itemData: { deviceid: 'a4c138trv1', name: 'Living room', online: true, extra: { uiid: 7017 },
    params: { workMode: '0', curTargetTemp: 210, manTargetTemp: 210, autoTargetTemp: 195, ecoTargetTemp: 70, workState: '1', temperature: '195', battery: 92 } } },
  { itemType: 1, index: 3, itemData: { deviceid: 'a4c138trv2', name: 'Kitchen', online: true, extra: { uiid: 7017 },
    params: { workMode: 2, curTargetTemp: 180, manTargetTemp: 200, autoTargetTemp: 180, ecoTargetTemp: 70, workState: 0, temperature: 188, battery: 15 } } },
  { itemType: 1, index: 4, itemData: { deviceid: 'a4c138trv3', name: 'Dining room', online: false, extra: { uiid: 7017 },
    params: { workMode: '1', curTargetTemp: 70, manTargetTemp: 200, autoTargetTemp: 180, ecoTargetTemp: 70, workState: '0', temperature: '171' } } },
];

const puts = []; // KV writes with options
let kv, sent, answers, env, relay;
const fakeKv = () => {
  const m = new Map();
  return { m, async get(k, type) { const v = m.get(k); return v == null ? null : type === 'json' ? JSON.parse(v) : v; }, async put(k, v, o) { m.set(k, v); if (o) puts.push([k, o]); }, async delete(k) { m.delete(k); } };
};
const tokens = (over = {}) => ({ at: 'at-1', rt: 'rt-1', atExpires: Date.now() + 20 * DAY, rtExpires: Date.now() + 50 * DAY, region: 'eu', renewed: Date.now() - DAY, ...over });

beforeEach(() => {
  kv = fakeKv();
  env = { EWELINK_APP_ID: 'APPID123', EWELINK_APP_SECRET: 'app-secret-xyz', ACCESS_KEY: KEY, TOKENS: kv };
  relay = makeRelay();
  sent = [];
  answers = {}; // path → (call) => body (or a Response)
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    const call = { url: u, method: opts.method || 'GET', headers: opts.headers || {}, body: opts.body };
    sent.push(call);
    const fn = answers[u.pathname] || ({ '/v2/device/thing': () => ({ error: 0, msg: '', data: { thingList: things(), total: 4 } }), '/v2/device/thing/status': () => ({ error: 0, msg: '', data: {} }) })[u.pathname];
    if (!fn) throw new Error(`unexpected call to ${u}`);
    const out = await fn(call);
    return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
  };
});

const ask = (path, { method = 'GET', headers = {}, body, origin = PANEL, key = KEY } = {}) => relay.fetch(new Request(`${RELAY}${path}`, {
  method, body: body == null ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  headers: { ...(origin ? { Origin: origin } : {}), ...(key ? { 'X-Access-Key': key } : {}), ...(body != null ? { 'Content-Type': 'application/json' } : {}), ...headers },
}), env);
const mcp = (body, key = KEY) => relay.fetch(new Request(`${RELAY}/mcp/${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) }), env);
const toEwelink = () => sent.filter((c) => c.url.host.endsWith('coolkit.cc'));

test('signatures match the worked examples in eWeLink\'s own documentation', async () => {
  assert.equal(await sign('abc', 'ABC_123'), 'v1+mfNY2ukxswM8sZOTg99srZsVnUVv9DGXeav1096M=');
  assert.equal(await sign('OdPuCZ4PkPPi0rVKRVcGmll2NM6vVk0c', JSON.stringify({ email: '1234@gmail.com', password: '12345678', countryCode: '+1' })), 'ttZ/gluzqrafvGonjMD20p4//arW6KoZKbo1SOMEzCA=');
});

test('a TRVZB record becomes plain numbers, whether the firmware sends strings or numbers', () => {
  const [liv, kit, din] = things().slice(1).map((t) => parseRadiator(t.itemData));
  assert.deepEqual(liv, { id: 'a4c138trv1', name: 'Living room', online: true, tempC: 19.5, targetC: 21, mode: 'manual', heating: true, battery: 92, manualC: 21, scheduleC: 19.5, offC: 7 });
  assert.equal(kit.mode, 'schedule');
  assert.equal(kit.tempC, 18.8);
  assert.equal(kit.heating, false);
  assert.equal(din.mode, 'off');
  assert.equal(din.battery, null);
  assert.equal(din.online, false);
  // No curTargetTemp (older firmware): the target for the mode it's in.
  assert.equal(parseRadiator({ deviceid: 'x', params: { workMode: '2', autoTargetTemp: 185 } }).targetC, 18.5);
  assert.match(describe(liv), /^Living room: 19\.5°C now, target 21°C \(manual: not following its schedule\), valve open, heating, battery 92%$/);
  assert.match(describe(din), /off \(only keeps the room above 7°C\).*OFFLINE/);
});

test('which radiator: exact names and IDs, a unique part of a name, "all", and clear refusals', () => {
  const list = things().slice(1).map((t) => parseRadiator(t.itemData));
  assert.deepEqual(pick(list, 'kitchen').map((r) => r.name), ['Kitchen']);
  assert.deepEqual(pick(list, 'A4C138TRV1').map((r) => r.name), ['Living room']);
  assert.deepEqual(pick(list, 'living').map((r) => r.name), ['Living room']);
  assert.equal(pick(list, 'all').length, 3);
  assert.throws(() => pick(list, 'room'), /could be Living room or Dining room/);
  assert.throws(() => pick(list, 'bathroom'), /no radiator called "bathroom". The radiators are: Living room, Kitchen, Dining room/);
  assert.throws(() => pick(list, ''), /Say which radiator/);
});

test('a temperature always means manual mode, in half degrees, within 4–35°C; or a mode on its own', () => {
  assert.deepEqual(changeFor({ temperature: 21.4 }), { c: 21.5, params: { workMode: '0', manTargetTemp: 215 } });
  assert.deepEqual(changeFor({ temperature: '18' }), { c: 18, params: { workMode: '0', manTargetTemp: 180 } });
  assert.deepEqual(changeFor({ mode: 'schedule' }), { params: { workMode: '2' } });
  assert.deepEqual(changeFor({ mode: 'off' }), { params: { workMode: '1' } });
  assert.throws(() => changeFor({ temperature: 40 }), /from 4 to 35/);
  assert.throws(() => changeFor({ temperature: 'warm' }), /from 4 to 35/);
  assert.throws(() => changeFor({ temperature: 20, mode: 'schedule' }), /manual mode/);
  assert.throws(() => changeFor({ mode: 'boost' }), /schedule, manual or off/);
  assert.throws(() => changeFor({}), /schedule, manual or off/);
});

test('Connect eWeLink: only with the key, to eWeLink\'s page, signed as documented, coming back here', async () => {
  assert.equal((await ask('/login?key=wrong', { origin: null, key: null })).status, 404);
  const r = await ask(`/login?key=${KEY}`, { origin: null, key: null });
  assert.equal(r.status, 302);
  const loc = r.headers.get('location');
  assert.ok(loc.startsWith('https://c2ccdn.coolkit.cc/oauth/index.html?'));
  const q = Object.fromEntries(loc.split('?')[1].split('&').map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]));
  assert.equal(q.clientId, 'APPID123');
  assert.equal(q.redirectUrl, `${RELAY}/callback`);
  assert.equal(q.grantType, 'authorization_code');
  assert.equal(q.showQRCode, 'false');
  assert.match(q.nonce, /^[A-Za-z0-9]{8}$/);
  assert.match(q.seq, /^\d{13}$/);
  assert.equal(q.authorization, await sign('app-secret-xyz', `APPID123_${q.seq}`));
  assert.doesNotMatch(q.authorization, /[+/]/, 'no characters a page could read differently');
  assert.match(q.state, /^\d{13}\.[A-Za-z0-9]{24}$/);
  assert.equal(toEwelink().length, 0);
});

test('the way back from eWeLink: a forged or stale return is refused; a real one is exchanged, kept and shows the radiators', async () => {
  let r = await ask('/callback?code=c-1&region=eu&state=1700000000000.AAAAAAAAAAAAAAAAAAAAAAAA', { origin: null, key: null });
  assert.equal(r.status, 400);
  assert.match(await r.text(), /expired/);
  assert.equal(toEwelink().length, 0);

  const loc = (await ask(`/login?key=${KEY}`, { origin: null, key: null })).headers.get('location');
  const state = loc.match(/state=([^&]+)/)[1];
  answers['/v2/user/oauth/token'] = () => ({ error: 0, msg: '', data: { accessToken: 'at-new', atExpiredTime: Date.now() + 30 * DAY, refreshToken: 'rt-new', rtExpiredTime: Date.now() + 60 * DAY } });
  r = await ask(`/callback?code=c-1&region=eu&state=${state}`, { origin: null, key: null });
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /Connected to eWeLink/);
  assert.match(html, /Found 3 radiators/);
  assert.match(html, /Living room/);
  assert.doesNotMatch(html, /Zigbee Bridge Pro/, 'only radiators are listed');

  const [exchange, list] = toEwelink();
  assert.equal(exchange.url.href, 'https://eu-apia.coolkit.cc/v2/user/oauth/token');
  assert.equal(exchange.method, 'POST');
  assert.deepEqual(JSON.parse(exchange.body), { code: 'c-1', redirectUrl: `${RELAY}/callback`, grantType: 'authorization_code' });
  assert.equal(exchange.headers['X-CK-Appid'], 'APPID123');
  assert.equal(exchange.headers.Authorization, `Sign ${await sign('app-secret-xyz', exchange.body)}`);
  assert.equal(list.headers.Authorization, 'Bearer at-new');
  const saved = JSON.parse(kv.m.get('ewelink'));
  assert.deepEqual([saved.at, saved.rt, saved.region], ['at-new', 'rt-new', 'eu']);

  // A made-up region never becomes an address to call.
  r = await ask(`/callback?code=c-2&region=evil.example%2F&state=${state}`, { origin: null, key: null });
  assert.equal(r.status, 400);
});

test('the setup page needs the key, says what is missing, and gives the addresses for eWeLink, the panel and Claude', async () => {
  assert.equal((await ask('/setup?key=nope', { origin: null, key: null })).status, 404);
  let html = await (await ask(`/setup?key=${KEY}`, { origin: null, key: null })).text();
  assert.match(html, /not connected yet/);
  assert.match(html, new RegExp(`${RELAY}/callback`));
  assert.match(html, new RegExp(`${RELAY}/mcp/${KEY}`));
  await kv.put('ewelink', JSON.stringify(tokens()));
  html = await (await ask(`/setup?key=${KEY}`, { origin: null, key: null })).text();
  assert.match(html, /connected<\/b><\/span> \(region eu\)/);
  assert.match(html, /Kitchen/);

  delete env.EWELINK_APP_SECRET; delete env.TOKENS;
  html = await (await ask('/setup', { origin: null, key: null })).text();
  assert.match(html, /Missing: <code>EWELINK_APP_SECRET<\/code>, <code>TOKENS \(KV namespace binding\)<\/code>/);
  const r = await ask('/radiators');
  assert.equal(r.status, 503);
  assert.match((await r.json()).error, /isn't set up yet/);
});

test('the panel: its page only, with the key; the radiators come back in plain terms, and eWeLink is asked once per 30 s', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  const pre = await ask('/radiators', { method: 'OPTIONS', key: null });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), PANEL);
  assert.match(pre.headers.get('access-control-allow-headers'), /x-access-key/);
  assert.equal((await ask('/radiators', { origin: 'https://evil.example' })).status, 403);
  const refused = await ask('/radiators', { key: 'guess' });
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get('access-control-allow-origin'), PANEL, 'the panel can read why');
  assert.equal(toEwelink().length, 0);

  const r = await ask('/radiators');
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.deepEqual(body.radiators.map((x) => x.name), ['Dining room', 'Kitchen', 'Living room']);
  assert.equal(body.radiators[2].tempC, 19.5);
  const [list] = toEwelink();
  assert.equal(list.url.origin + list.url.pathname, 'https://eu-apia.coolkit.cc/v2/device/thing');
  assert.equal(list.headers.Authorization, 'Bearer at-1');
  assert.equal(list.headers['X-CK-Appid'], 'APPID123');
  await ask('/radiators');
  assert.equal(toEwelink().length, 1, 'the second look used the first answer');
  await ask('/radiators?fresh');
  assert.equal(toEwelink().length, 2, '…unless the panel asks for a fresh one');
});

test('the panel changes a radiator: a temperature (manual), a mode, or all of them one at a time', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  let r = await ask('/radiators', { method: 'POST', body: { radiator: 'a4c138trv2', temperature: 21.4 } });
  assert.equal(r.status, 200);
  let body = await r.json();
  assert.deepEqual(body.done, ['Kitchen']);
  const set = toEwelink().find((c) => c.method === 'POST');
  assert.equal(set.url.href, 'https://eu-apia.coolkit.cc/v2/device/thing/status');
  assert.deepEqual(JSON.parse(set.body), { type: 1, id: 'a4c138trv2', params: { workMode: '0', manTargetTemp: 215 } });
  const kitchen = body.radiators.find((x) => x.name === 'Kitchen');
  assert.deepEqual([kitchen.mode, kitchen.targetC], ['manual', 21.5], 'the answer shows the change straight away');

  r = await ask('/radiators', { method: 'POST', body: { radiator: 'Kitchen', mode: 'schedule' } });
  body = await r.json();
  assert.deepEqual(JSON.parse(toEwelink().filter((c) => c.method === 'POST')[1].body).params, { workMode: '2' });
  assert.deepEqual([body.radiators.find((x) => x.name === 'Kitchen').mode, body.radiators.find((x) => x.name === 'Kitchen').targetC], ['schedule', 18]);

  const before = toEwelink().length;
  const t0 = Date.now();
  r = await ask('/radiators', { method: 'POST', body: { radiator: 'all', mode: 'off' } });
  const sets = toEwelink().slice(before).filter((c) => c.method === 'POST');
  assert.deepEqual(sets.map((c) => JSON.parse(c.body).id), ['a4c138trv3', 'a4c138trv2', 'a4c138trv1']);
  assert.ok(Date.now() - t0 >= 1100, 'eWeLink asks for half a second between calls');

  r = await ask('/radiators', { method: 'POST', body: { radiator: 'bathroom', temperature: 20 } });
  assert.equal(r.status, 404);
  assert.match((await r.json()).error, /The radiators are: Dining room, Kitchen, Living room/);
  r = await ask('/radiators', { method: 'POST', body: 'not json' });
  assert.equal(r.status, 400);
});

test('eWeLink\'s errors reach the panel as words: offline, the monthly limit, and a change nobody took', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  answers['/v2/device/thing/status'] = () => ({ error: 4002, msg: 'device control fail', data: {} });
  let r = await ask('/radiators', { method: 'POST', body: { radiator: 'Kitchen', temperature: 20 } });
  assert.equal(r.status, 502);
  assert.match((await r.json()).error, /didn't take the change.*online in the eWeLink app/);

  relay = makeRelay();
  answers['/v2/device/thing'] = () => new Response('Forbidden', { status: 403 });
  r = await ask('/radiators');
  assert.equal(r.status, 429);
  assert.match((await r.json()).error, /50,000 calls for this month/);
});

test('the sign-in renews itself: a week before it runs out, when eWeLink says it expired, and from the daily trigger', async () => {
  // Under a week left: renewed first (signed, as eWeLink asks), then used.
  await kv.put('ewelink', JSON.stringify(tokens({ atExpires: Date.now() + 2 * DAY })));
  let renewals = 0;
  answers['/v2/user/refresh'] = (c) => { renewals++; assert.deepEqual(JSON.parse(c.body), { rt: renewals === 1 ? 'rt-1' : `rt-r${renewals - 1}` }); return { error: 0, msg: '', data: { at: `at-r${renewals}`, rt: `rt-r${renewals}` } }; };
  await ask('/radiators');
  const refresh = toEwelink()[0];
  assert.equal(refresh.url.href, 'https://eu-apia.coolkit.cc/v2/user/refresh');
  assert.equal(refresh.headers.Authorization, `Sign ${await sign('app-secret-xyz', refresh.body)}`);
  assert.equal(toEwelink()[1].headers.Authorization, 'Bearer at-r1');
  let saved = JSON.parse(kv.m.get('ewelink'));
  assert.equal(saved.rt, 'rt-r1');
  assert.ok(saved.atExpires > Date.now() + 29 * DAY && saved.rtExpires > Date.now() + 59 * DAY);

  // eWeLink says the token is no longer valid (signed in elsewhere): renew once and try again.
  relay = makeRelay();
  let first = true;
  answers['/v2/device/thing'] = () => (first ? (first = false, { error: 401, msg: 'token invalid', data: {} }) : { error: 0, msg: '', data: { thingList: things(), total: 4 } });
  assert.equal((await ask('/radiators')).status, 200);
  assert.equal(renewals, 2);

  // The daily trigger renews only when it's due.
  await relay.scheduled({}, env, { waitUntil() {} });
  assert.equal(renewals, 2);
  await kv.put('ewelink', JSON.stringify(tokens({ atExpires: Date.now() + DAY, rt: 'rt-r2' })));
  await relay.scheduled({}, env, { waitUntil() {} });
  assert.equal(renewals, 3);

  // The trigger goes a day sooner than a request would (so it's nearly always the one that renews).
  await kv.put('ewelink', JSON.stringify(tokens({ atExpires: Date.now() + 7.5 * DAY, rt: 'rt-r3' })));
  await relay.scheduled({}, env, { waitUntil() {} });
  assert.equal(renewals, 4);

  // Two renewals at once: the one that loses (its token already used) takes the winner's.
  relay = makeRelay();
  await kv.put('ewelink', JSON.stringify(tokens({ atExpires: Date.now() + DAY, rt: 'rt-old' })));
  answers['/v2/user/refresh'] = async () => {
    await kv.put('ewelink', JSON.stringify(tokens({ at: 'at-winner', rt: 'rt-winner' }))); // the other request got there first
    return { error: 401, msg: 'refresh token invalid', data: {} };
  };
  assert.equal((await ask('/radiators')).status, 200);
  assert.equal(sent.at(-1).headers.Authorization, 'Bearer at-winner');

  // Left alone for 60 days: it says how to connect again.
  await kv.put('ewelink', JSON.stringify(tokens({ atExpires: Date.now() - DAY, rtExpires: Date.now() - 1 })));
  const r = await ask('/radiators?fresh');
  assert.equal(r.status, 503);
  assert.match((await r.json()).error, /ran out.*Connect eWeLink again/);
  saved = JSON.parse(kv.m.get('ewelink'));
  assert.equal(saved.rt, 'rt-1', 'nothing was overwritten');

  // Not set up yet: the browser's pre-check still passes, so the panel can read why.
  delete env.ACCESS_KEY;
  assert.equal((await ask('/radiators', { method: 'OPTIONS', key: null })).status, 204);
  assert.equal((await ask('/radiators')).status, 503);
});

test('not connected yet: the panel and Claude are told how to connect', async () => {
  const r = await ask('/radiators');
  assert.equal(r.status, 503);
  assert.match((await r.json()).error, /Not connected to eWeLink yet/);
  const m = await (await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_radiators', arguments: {} } })).json();
  assert.equal(m.result.isError, true);
  assert.match(m.result.content[0].text, /Not connected to eWeLink yet/);
});

test('Claude (MCP): only at the secret address; initialize, the tools, and notifications', async () => {
  assert.equal((await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, 'wrong-key')).status, 404);
  assert.equal((await relay.fetch(new Request(`${RELAY}/mcp/${KEY}`), env)).status, 405, 'no event stream on GET');
  assert.equal((await relay.fetch(new Request(`${RELAY}/mcp/%E0%A4%A`, { method: 'POST', body: '{}' }), env)).status, 404);

  let r = await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-ai', version: '0.1.0' } } });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /application\/json/);
  const init = await r.json();
  assert.equal(init.id, 1);
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
  assert.equal(init.result.serverInfo.name, 'home-radiators');
  assert.match(init.result.instructions, /manual mode/);
  const odd = await (await mcp({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } })).json();
  assert.equal(odd.result.protocolVersion, '2025-06-18', 'a version it doesn\'t know gets one it does');

  r = await mcp({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(r.status, 202);
  assert.equal(await r.text(), '');

  const tools = (await (await mcp({ jsonrpc: '2.0', id: 3, method: 'tools/list' })).json()).result.tools;
  assert.deepEqual(tools.map((t) => t.name), ['list_radiators', 'set_radiator_temperature', 'set_radiator_mode', 'boost_radiator', 'get_radiator_schedule', 'get_heating_history', 'get_floor_plan', 'set_floor_plan', 'set_radiator_schedule']);
  for (const t of tools) assert.equal(t.inputSchema.type, 'object');
  assert.equal(tools[0].annotations.readOnlyHint, true);
  assert.deepEqual(tools[2].inputSchema.properties.mode.enum, ['schedule', 'manual', 'off']);

  assert.deepEqual((await (await mcp({ jsonrpc: '2.0', id: 4, method: 'ping' })).json()).result, {});
  assert.equal((await (await mcp({ jsonrpc: '2.0', id: 5, method: 'resources/list' })).json()).error.code, -32601);
  assert.equal((await (await mcp({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'boil_kettle' } })).json()).error.code, -32602);
  assert.equal((await relay.fetch(new Request(`${RELAY}/mcp/${KEY}`, { method: 'POST', body: '{nope' }), env)).status, 400);
  assert.equal(toEwelink().length, 0);
});

test('Claude (MCP): list, set a temperature, set a mode, and helpful refusals', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  const callTool = async (name, args) => (await (await mcp({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } })).json()).result;

  let res = await callTool('list_radiators', {});
  assert.equal(res.isError, false);
  assert.deepEqual(res.content[0].text.split('\n').map((l) => l.split(':')[0]), ['Dining room', 'Kitchen', 'Living room']);
  assert.match(res.content[0].text, /Kitchen: 18\.8°C now, target 18°C \(following its schedule\), not heating, battery 15%/);

  res = await callTool('set_radiator_temperature', { radiator: 'living', temperature: 22 });
  assert.equal(res.isError, false);
  assert.match(res.content[0].text, /^Set Living room to 22°C \(manual mode/);
  assert.deepEqual(JSON.parse(toEwelink().find((c) => c.method === 'POST').body), { type: 1, id: 'a4c138trv1', params: { workMode: '0', manTargetTemp: 220 } });

  res = await callTool('set_radiator_mode', { radiator: 'Living room', mode: 'schedule' });
  assert.match(res.content[0].text, /^Set Living room back on its schedule\.$/);

  res = await callTool('set_radiator_temperature', { radiator: 'room', temperature: 20 });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /could be Dining room or Living room\. Which one\?/);
  res = await callTool('set_radiator_temperature', { radiator: 'Kitchen', temperature: 60 });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /from 4 to 35/);

  // One of several fails: the others still change, and the answer says which didn't.
  answers['/v2/device/thing/status'] = (c) => (JSON.parse(c.body).id === 'a4c138trv3' ? { error: 30022, msg: 'offline', data: {} } : { error: 0, msg: '', data: {} });
  res = await callTool('set_radiator_temperature', { radiator: 'all', temperature: 17 });
  assert.equal(res.isError, false);
  assert.match(res.content[0].text, /^Set Kitchen, Living room to 17°C/);
  assert.match(res.content[0].text, /Dining room: not changed\. The radiator is offline/);
});

test('nothing else is answered', async () => {
  for (const [method, path] of [['GET', '/radiators/extra'], ['POST', '/setup'], ['GET', '/mcp'], ['GET', '/v2/device/thing'], ['DELETE', '/radiators']]) {
    const r = await relay.fetch(new Request(`${RELAY}${path}`, { method, headers: { 'X-Access-Key': KEY } }), env);
    assert.ok([404, 405, 503].includes(r.status), `${method} ${path} → ${r.status}`);
  }
  const home = await relay.fetch(new Request(`${RELAY}/`), env);
  assert.equal(home.status, 200);
  assert.doesNotMatch(await home.text(), new RegExp(KEY), 'the front page never shows the key');
  assert.equal(toEwelink().length, 0);
});

// ---------- The boiler, through the Nest ----------

const rad = (name, heating, online = true) => ({ name, heating, online });
const cfg0 = boilerConfig({});

test('the boiler rule: on while any radiator heats, off when none does, never flicking on and off', () => {
  const t0 = 1_800_000_000_000;
  let { state, target } = decide([rad('Kitchen', true), rad('Hall', false)], { enabled: true }, cfg0, t0);
  assert.equal(target, 25);
  assert.deepEqual([state.calling, state.demand, state.since], [true, ['Kitchen'], t0]);

  // Kitchen warm one minute later: it stays on (at least 4 minutes)…
  ({ state, target } = decide([rad('Kitchen', false)], state, cfg0, t0 + 60e3));
  assert.deepEqual([state.calling, state.held, target], [true, true, 25]);
  assert.match(boilerWords(state), /on for a few more minutes/);
  // …then goes off.
  ({ state, target } = decide([rad('Kitchen', false)], state, cfg0, t0 + 5 * 60e3));
  assert.deepEqual([state.calling, target, state.since], [false, 14, t0 + 5 * 60e3]);
  assert.equal(boilerWords(state), 'Boiler off: no radiator needs heat.');
  // A room wants heat a minute later: it waits out its 4-minute rest.
  ({ state, target } = decide([rad('Hall', true)], state, cfg0, t0 + 6 * 60e3));
  assert.deepEqual([state.calling, target], [false, 14]);
  assert.match(boilerWords(state), /Boiler off: Hall wants heat, so it starts in a few minutes/);
  ({ state, target } = decide([rad('Hall', true), rad('Kitchen', true)], state, cfg0, t0 + 9 * 60e3));
  assert.deepEqual([state.calling, target], [true, 25]);
  assert.equal(boilerWords(state), 'Boiler on: Hall and Kitchen are heating.');

  // An offline radiator never starts it; with BOILER_CALLERS, only the rooms named do.
  assert.equal(decide([rad('Kitchen', true, false), rad('Hall', false)], { enabled: true }, cfg0).target, 14);
  const only = boilerConfig({ BOILER_CALLERS: 'Living room, kitchen' });
  assert.equal(decide([rad('Hall', true), rad('Kitchen', false)], { enabled: true }, only).target, 14);
  assert.equal(decide([rad('Kitchen', true)], { enabled: true }, only).target, 25);
  // Turned off: it does nothing.
  assert.equal(decide([rad('Kitchen', true)], { enabled: false }, cfg0).target, null);
});

test('the boiler rule when the radiators can\'t be read: as it was, then after 15 minutes a plain thermostat', () => {
  const t0 = 1_800_000_000_000;
  let { state, target } = decide(null, { enabled: true, calling: true, since: t0 - 60e3, demand: ['Kitchen'] }, cfg0, t0);
  assert.deepEqual([target, state.calling, state.failSince, state.fallback], [null, true, t0, false]);
  assert.match(boilerWords(state), /couldn't be read just now, so the boiler stays on/);
  ({ state, target } = decide(null, state, cfg0, t0 + 16 * 60e3));
  assert.deepEqual([target, state.fallback, state.calling], [18, true, false]);
  assert.match(boilerWords(state), /plain thermostat at 18°C/);
  // Back: straight to the rule again, without waiting out a rest.
  ({ state, target } = decide([rad('Kitchen', true)], state, cfg0, t0 + 17 * 60e3));
  assert.deepEqual([target, state.fallback, state.failSince, state.calling], [25, false, 0, true]);
});

test('the boiler rule\'s settings: the worker\'s variables, within sensible bounds', () => {
  assert.deepEqual([cfg0.onC, cfg0.offC, cfg0.fallbackC, cfg0.callers], [25, 14, 18, []]);
  const c = boilerConfig({ BOILER_ON_C: '24', BOILER_OFF_C: '15.5', BOILER_FALLBACK_C: 'warm', BOILER_CALLERS: ' Lounge ,, Kitchen ' });
  assert.deepEqual([c.onC, c.offC, c.fallbackC, c.callers], [24, 15.5, 18, ['lounge', 'kitchen']]);
  assert.equal(boilerConfig({ BOILER_ON_C: '60' }).onC, BOILER.onC);
  assert.match(boilerWords({ enabled: false }), /Nest runs the boiler by itself/);
});

// A fake Google (sign-in and the Nest) to go with the fake eWeLink.
const NEST = 'enterprises/proj-1/devices/stat-1';
function fakeNest(over = {}) {
  const nest = { mode: 'HEAT', eco: 'OFF', heatC: 20.5, ambientC: 19.2, hvac: 'OFF', sets: [], tokens: 0, ...over };
  answers['/token'] = (c) => {
    const p = new URLSearchParams(c.body);
    if (p.get('grant_type') === 'authorization_code') return { access_token: 'g-at-1', expires_in: 3599, refresh_token: 'g-rt-1', scope: 'https://www.googleapis.com/auth/sdm.service' };
    nest.tokens++;
    return nest.revoked ? new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }) : { access_token: `g-at-r${nest.tokens}`, expires_in: 3599 };
  };
  answers['/v1/enterprises/proj-1/devices'] = () => ({ devices: [{ name: 'enterprises/proj-1/devices/cam-1', type: 'sdm.devices.types.DOORBELL' }, { name: NEST, type: 'sdm.devices.types.THERMOSTAT', parentRelations: [{ displayName: 'Hallway' }] }] });
  answers[`/v1/${NEST}`] = () => ({ name: NEST, type: 'sdm.devices.types.THERMOSTAT', parentRelations: [{ displayName: 'Hallway' }], traits: {
    'sdm.devices.traits.ThermostatMode': { mode: nest.mode }, 'sdm.devices.traits.ThermostatEco': { mode: nest.eco },
    'sdm.devices.traits.ThermostatTemperatureSetpoint': { heatCelsius: nest.heatC }, 'sdm.devices.traits.Temperature': { ambientTemperatureCelsius: nest.ambientC },
    'sdm.devices.traits.ThermostatHvac': { status: nest.hvac } } });
  answers[`/v1/${NEST}:executeCommand`] = (c) => { const b = JSON.parse(c.body); nest.sets.push(b); nest.heatC = b.params.heatCelsius; return {}; };
  return nest;
}
const googleEnv = () => Object.assign(env, { GOOGLE_CLIENT_ID: 'cid.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'gsecret', NEST_PROJECT_ID: 'proj-1' });
const toGoogle = () => sent.filter((c) => /googleapis\.com$/.test(c.url.host));
const runTrigger = () => relay.scheduled({}, env, { waitUntil() {} });
const boilerState = () => JSON.parse(kv.m.get('boiler') || '{}');

test('Connect Nest: only with the key, through Google\'s Nest device screen, back here, kept, and the thermostat shown', async () => {
  googleEnv(); fakeNest();
  assert.equal((await ask('/nest/login?key=nope', { origin: null, key: null })).status, 404);
  const r = await ask(`/nest/login?key=${KEY}`, { origin: null, key: null });
  assert.equal(r.status, 302);
  const u = new URL(r.headers.get('location'));
  assert.equal(u.origin + u.pathname, 'https://nestservices.google.com/partnerconnections/proj-1/auth');
  assert.equal(u.searchParams.get('client_id'), 'cid.apps.googleusercontent.com');
  assert.equal(u.searchParams.get('redirect_uri'), `${RELAY}/nest/callback`);
  assert.equal(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/sdm.service');
  assert.deepEqual([u.searchParams.get('access_type'), u.searchParams.get('prompt'), u.searchParams.get('response_type')], ['offline', 'consent', 'code']);

  assert.equal((await ask('/nest/callback?code=x&state=1700000000000.AAAAAAAAAAAAAAAAAAAAAAAA', { origin: null, key: null })).status, 400);
  const back = await ask(`/nest/callback?code=g-code&state=${u.searchParams.get('state')}`, { origin: null, key: null });
  assert.equal(back.status, 200);
  assert.match(await back.text(), /Nest connected.*Found <b>Hallway<\/b>: 19\.2° now, set to 20\.5°/s);
  const ex = toGoogle()[0];
  assert.equal(ex.url.href, 'https://oauth2.googleapis.com/token');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(ex.body)), { code: 'g-code', client_id: 'cid.apps.googleusercontent.com', client_secret: 'gsecret', redirect_uri: `${RELAY}/nest/callback`, grant_type: 'authorization_code' });
  assert.equal(JSON.parse(kv.m.get('google')).rt, 'g-rt-1');
  assert.equal(toGoogle().at(-1).headers.Authorization, 'Bearer g-at-1');
});

test('the setup page: what the boiler needs, the Nest as it is, and a button that turns the rule on and off', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  let html = await (await ask(`/setup?key=${KEY}`, { origin: null, key: null })).text();
  assert.match(html, /It needs <code>GOOGLE_CLIENT_ID<\/code>, <code>GOOGLE_CLIENT_SECRET<\/code>, <code>NEST_PROJECT_ID<\/code>/);
  assert.match(html, new RegExp(`${RELAY}/nest/callback`));

  googleEnv(); const nest = fakeNest();
  html = await (await ask(`/setup?key=${KEY}`, { origin: null, key: null })).text();
  assert.match(html, /Nest: <b>not connected yet<\/b>/);
  await kv.put('google', JSON.stringify({ rt: 'g-rt-1' }));
  html = await (await ask(`/setup?key=${KEY}`, { origin: null, key: null })).text();
  assert.match(html, /Nest: <span class="ok"><b>connected<\/b><\/span>: Hallway, 19\.2° now, set to 20\.5°, heat/);
  assert.match(html, /Boiler rule: off/);
  assert.equal(nest.sets.length, 0, 'looking changes nothing');

  // A form post with the wrong key does nothing.
  const post = (body) => relay.fetch(new Request(`${RELAY}/boiler`, { method: 'POST', body: new URLSearchParams(body) }), env);
  assert.equal((await post({ key: 'nope', on: '1' })).status, 404);
  assert.equal(kv.m.get('boiler'), undefined);

  // On: it runs straight away (the living room is heating in the fake eWeLink) and turns the Nest up.
  let r = await post({ key: KEY, on: '1' });
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), `/setup?key=${KEY}`);
  assert.deepEqual(nest.sets, [{ command: 'sdm.devices.commands.ThermostatTemperatureSetpoint.SetHeat', params: { heatCelsius: 25 } }]);
  assert.deepEqual([boilerState().enabled, boilerState().calling, boilerState().demand], [true, true, ['Living room']]);
  html = await (await ask(`/setup?key=${KEY}`, { origin: null, key: null })).text();
  assert.match(html, /Boiler rule: on.<\/b> Boiler on: Living room is heating\./);

  // Off: the Nest goes back to being a plain thermostat.
  r = await post({ key: KEY, on: '0' });
  assert.deepEqual(nest.sets.at(-1).params, { heatCelsius: 18 });
  assert.equal(boilerState().enabled, false);
});

test('the trigger runs the rule every time: the Nest is changed only when it has to be, and KV written only when something changed', async () => {
  googleEnv(); const nest = fakeNest({ heatC: 16 });
  await kv.put('ewelink', JSON.stringify(tokens()));
  await kv.put('google', JSON.stringify({ rt: 'g-rt-1' }));
  // Not turned on: the trigger leaves the Nest alone.
  await runTrigger();
  assert.equal(nest.sets.length, 0);
  assert.equal(toGoogle().length, 0);

  await kv.put('boiler', JSON.stringify({ enabled: true }));
  let puts = 0; const put = kv.put; kv.put = async (k, v) => { if (k === 'boiler') puts++; return put.call(kv, k, v); };
  await runTrigger();
  assert.deepEqual(nest.sets.map((x) => x.params.heatCelsius), [25], 'Living room is heating');
  assert.equal(puts, 1);
  await runTrigger();
  await runTrigger();
  assert.equal(nest.sets.length, 1, 'already at 25: nothing sent');
  assert.equal(puts, 1, 'nothing changed: nothing written');

  // Somebody turns the Nest down by hand: the next run puts it back.
  nest.heatC = 18;
  await runTrigger();
  assert.deepEqual(nest.sets.map((x) => x.params.heatCelsius), [25, 25]);

  // The Nest is switched off (summer) or in Eco: left alone, and the setup page says why.
  nest.mode = 'OFF'; nest.heatC = 18;
  await runTrigger();
  assert.equal(nest.sets.length, 2);
  assert.match(boilerState().problem, /The Nest is off, so the boiler rule leaves it alone/);
  nest.mode = 'HEAT'; nest.eco = 'MANUAL_ECO';
  await runTrigger();
  assert.equal(nest.sets.length, 2);
  assert.match(boilerState().problem, /in Eco/);
  kv.put = put;
});

test('the trigger: no radiator heating → down to 14°; eWeLink down for 15 minutes → a plain thermostat; Google sign-in gone → said', async () => {
  googleEnv(); const nest = fakeNest({ heatC: 25 });
  await kv.put('ewelink', JSON.stringify(tokens()));
  await kv.put('google', JSON.stringify({ rt: 'g-rt-1' }));
  answers['/v2/device/thing'] = () => ({ error: 0, msg: '', data: { thingList: things().map((t) => ({ ...t, itemData: { ...t.itemData, params: { ...t.itemData.params, workState: '0' } } })), total: 4 } });
  await kv.put('boiler', JSON.stringify({ enabled: true, calling: true, since: Date.now() - 10 * 60e3, demand: ['Kitchen'] }));
  await runTrigger();
  assert.deepEqual(nest.sets.map((x) => x.params.heatCelsius), [14]);
  assert.equal(boilerState().calling, false);

  // eWeLink stops answering: the Nest stays as it is at first…
  answers['/v2/device/thing'] = () => ({ error: 500, msg: 'oops', data: {} });
  relay = makeRelay();
  await runTrigger();
  assert.equal(nest.sets.length, 1);
  assert.ok(boilerState().failSince > 0);
  // …and after 15 minutes it becomes a plain thermostat at 18°.
  await kv.put('boiler', JSON.stringify({ ...boilerState(), failSince: Date.now() - 16 * 60e3 }));
  await runTrigger();
  assert.deepEqual(nest.sets.map((x) => x.params.heatCelsius), [14, 18]);
  assert.equal(boilerState().fallback, true);

  // Google's sign-in revoked (once the saved access token has run out): nothing changes, and it says how to fix it.
  relay = makeRelay();
  nest.revoked = true;
  await kv.put('google', JSON.stringify({ rt: 'g-rt-1', device: NEST }));
  answers['/v2/device/thing'] = () => ({ error: 0, msg: '', data: { thingList: things(), total: 4 } });
  await runTrigger();
  assert.match(boilerState().problem, /Couldn't reach the Nest: Google ended the Nest sign-in.*Connect Nest again/);
});

test('a fresh worker (as the trigger often is) reuses the Google token and the thermostat it found, instead of asking again', async () => {
  googleEnv(); const nest = fakeNest({ heatC: 16 });
  await kv.put('ewelink', JSON.stringify(tokens()));
  await kv.put('google', JSON.stringify({ rt: 'g-rt-1' }));
  await kv.put('boiler', JSON.stringify({ enabled: true }));
  await runTrigger();
  assert.equal(nest.tokens, 1);
  assert.deepEqual([JSON.parse(kv.m.get('google')).at, JSON.parse(kv.m.get('google')).device], ['g-at-r1', NEST]);
  const lists = () => sent.filter((c) => c.url.pathname === '/v1/enterprises/proj-1/devices').length;
  assert.equal(lists(), 1);
  relay = makeRelay();
  await runTrigger();
  assert.equal(nest.tokens, 1, 'the saved token was still good');
  assert.equal(lists(), 1, 'the saved thermostat was used');
  assert.equal(JSON.parse(kv.m.get('google')).rt, 'g-rt-1', 'the sign-in itself is kept');
});

test('the panel and Claude are told what the boiler is doing', async () => {
  googleEnv(); fakeNest({ heatC: 16 });
  await kv.put('ewelink', JSON.stringify(tokens()));
  await kv.put('google', JSON.stringify({ rt: 'g-rt-1' }));
  let body = await (await ask('/radiators')).json();
  assert.deepEqual(body.boiler, { enabled: false, calling: false, demand: [], fallback: false, words: 'Boiler rule off: the Nest runs the boiler by itself, like a normal thermostat.' });

  await kv.put('boiler', JSON.stringify({ enabled: true }));
  await runTrigger();
  body = await (await ask('/radiators')).json();
  assert.deepEqual(body.boiler, { enabled: true, calling: true, demand: ['Living room'], fallback: false, words: 'Boiler on: Living room is heating.' });
  const list = (await (await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_radiators', arguments: {} } })).json()).result.content[0].text;
  assert.match(list, /^Boiler on: Living room is heating\.\nDining room:/);
});

test('every radiator offline (the Zigbee bridge is down), or none listed, is not "nobody wants heat": a plain thermostat after 15 minutes', () => {
  const now = Date.now();
  const st = { enabled: true, calling: false, since: now - 60 * 60e3 };
  const off = [{ name: 'Nursery', online: false, heating: false }, { name: 'Hall', online: false, heating: true }];
  for (const list of [off, []]) {
    let d = decide(list, st, cfg0, now);
    assert.equal(d.target, null, 'left as it was at first');
    d = decide(list, d.state, cfg0, now + 16 * 60e3);
    assert.equal(d.target, 18);
  }
  // One still online: the rule goes on.
  assert.equal(decide([...off, { name: 'Kitchen', online: true, heating: false }], st, cfg0, now).target, 14);
});

test('the rule says so when its timer has stopped, and records that it ran without writing every time', async () => {
  googleEnv(); fakeNest({ heatC: 16 });
  await kv.put('ewelink', JSON.stringify(tokens()));
  await kv.put('google', JSON.stringify({ rt: 'g-rt-1' }));
  await kv.put('boiler', JSON.stringify({ enabled: true }));
  await runTrigger();
  const first = boilerState();
  assert.ok(first.ran > 0);
  await kv.put('boiler', JSON.stringify({ ...first, ran: Date.now() - 40 * 60e3 }));
  assert.match((await (await ask('/radiators')).json()).boiler.words, /hasn't run for 40 minutes/);
  await runTrigger();
  assert.ok(Date.now() - boilerState().ran < 5000);
});

test('Google ends the access token early: a new one is fetched and the Nest still set', async () => {
  googleEnv(); const nest = fakeNest({ heatC: 16 });
  await kv.put('ewelink', JSON.stringify(tokens()));
  await kv.put('google', JSON.stringify({ rt: 'g-rt-1', at: 'dead', exp: Date.now() + 50 * 60e3, device: NEST }));
  await kv.put('boiler', JSON.stringify({ enabled: true }));
  const good = answers[`/v1/${NEST}`];
  answers[`/v1/${NEST}`] = (c) => (c.headers.Authorization === 'Bearer dead' ? new Response('{}', { status: 401 }) : good(c));
  await runTrigger();
  assert.deepEqual(nest.sets.map((x) => x.params.heatCelsius), [25]);
  assert.equal(boilerState().problem, '');
});

test('turned off while a run is under way: it stays off', async () => {
  googleEnv(); fakeNest({ heatC: 16 });
  await kv.put('ewelink', JSON.stringify(tokens()));
  await kv.put('google', JSON.stringify({ rt: 'g-rt-1' }));
  await kv.put('boiler', JSON.stringify({ enabled: true }));
  answers['/v2/device/thing'] = async () => { await kv.put('boiler', JSON.stringify({ enabled: false })); return { error: 0, msg: '', data: { thingList: things(), total: 4 } }; };
  await runTrigger();
  assert.equal(boilerState().enabled, false);
});

test('eWeLink won\'t renew yet, but the sign-in is still good: it is used', async () => {
  await kv.put('ewelink', JSON.stringify(tokens({ atExpires: Date.now() + 3 * DAY })));
  answers['/v2/user/refresh'] = () => ({ error: 500, msg: 'busy', data: {} });
  assert.equal((await ask('/radiators')).status, 200);
  await kv.put('ewelink', JSON.stringify(tokens({ atExpires: Date.now() - DAY })));
  relay = makeRelay();
  assert.equal((await ask('/radiators')).status, 502);
});

test('calls to eWeLink and Google carry a time limit', async () => {
  let signal; const f = globalThis.fetch;
  globalThis.fetch = (u, o) => { signal = o.signal; return f(u, o); };
  await kv.put('ewelink', JSON.stringify(tokens()));
  await ask('/radiators');
  assert.ok(signal instanceof AbortSignal);
});

// ---------- Schedules ----------
// The codes are from valves people have posted (homebridge issue 3577, SonoffLAN issue 1559) and eWeLink's own add-on.
const WEEKDAY = '000000a001a400be025800a0025800a003fc00be056400a0'; // 16°, 19° from 07:00 to 10:00 and 17:00 to 23:00
const WEEKEND = '000000a001a400be025800be025800be025800be056400a0'; // 16°, 19° from 07:00 to 23:00
const week = () => ({ mon: WEEKDAY, tues: WEEKDAY, wed: WEEKDAY, thur: WEEKDAY, fri: WEEKDAY, sat: WEEKEND, sun: WEEKEND });
/** eWeLink, remembering what it's sent. */
function fakeValves({ forget = false, ...over } = {}) {
  const list = things();
  list[1].itemData.params = { ...list[1].itemData.params, ...week() };
  list[2].itemData.params = { ...list[2].itemData.params, ...week(), ...over };
  list[2].itemData.name = 'Kitchen radiator ';
  answers['/v2/device/thing'] = () => ({ error: 0, msg: '', data: { thingList: JSON.parse(JSON.stringify(list)), total: 4 } });
  answers['/v2/device/thing/status'] = (c) => {
    const b = JSON.parse(c.body);
    if (!forget) Object.assign(list.find((t) => t.itemData.deviceid === b.id).itemData.params, b.params);
    return { error: 0, msg: '', data: {} };
  };
  relay = makeRelay({ gap: 1 });
}
const callTool = async (name, args) => (await (await mcp({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } })).json()).result;
const posted = () => toEwelink().filter((c) => c.method === 'POST').map((c) => JSON.parse(c.body));

test('a day\'s schedule code: read, written back the same, and never guessed at', () => {
  assert.deepEqual(parseDay(WEEKDAY), [{ at: 0, c: 16 }, { at: 420, c: 19 }, { at: 600, c: 16 }, { at: 1020, c: 19 }, { at: 1380, c: 16 }]);
  assert.deepEqual(parseDay(WEEKEND), [{ at: 0, c: 16 }, { at: 420, c: 19 }, { at: 1380, c: 16 }]);
  assert.deepEqual(parseDay('000000a0016800be021c00a003c000be052800a0052800a0').map((p) => p.at), [0, 360, 540, 960, 1320]);
  for (const bad of [undefined, null, '', 'zz', WEEKDAY.slice(1), '01a400be', '0000ffff', '000000a0ffffffff', '000000a0025800be01a400a0']) assert.equal(parseDay(bad), null, String(bad));

  assert.equal(dayCode([{ start: '00:00', temperature: 16 }, { start: '6:30', temperature: 21 }, { start: '20:00', temperature: 16 }]), '000000a0018600d204b000a004b000a004b000a004b000a0');
  assert.equal(dayCode([{ start: '20:00', temperature: 16 }, { start: '00:00', temperature: 20.5 }], 2), '000000cd04b000a0', 'put in order');
  const p = (...x) => x.map(([start, temperature]) => ({ start, temperature }));
  assert.throws(() => dayCode(p(['06:00', 21])), /must start at 00:00/);
  assert.throws(() => dayCode(p(['00:00', 16], ['24:00', 21])), /isn't a time/);
  assert.throws(() => dayCode(p(['00:00', 16], ['00:00', 21])), /same time/);
  assert.throws(() => dayCode(p(['00:00', 50])), /from 4 to 35/);
  assert.throws(() => dayCode([{ start: '00:00' }]), /from 4 to 35/);
  assert.throws(() => dayCode([]), /Give the day's periods/);
  assert.throws(() => dayCode(p(['00:00', 16], ['01:00', 17], ['02:00', 16], ['03:00', 17], ['04:00', 16], ['05:00', 17], ['06:00', 16])), /at most 6/);
  assert.equal(weekWords(week()), 'Mon, Tue, Wed, Thu, Fri: 00:00 16°, 07:00 19°, 10:00 16°, 17:00 19°, 23:00 16°. Sat, Sun: 00:00 16°, 07:00 19°, 23:00 16°');
  assert.match(weekWords({ ...week(), sun: 'nonsense' }), /Sun: not known$/);
});

test('Claude (MCP): reads a schedule, and changes some days without touching the others or the mode', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  fakeValves();
  let res = await callTool('get_radiator_schedule', { radiator: 'Kitchen radiator' });
  assert.equal(res.isError, false);
  assert.equal(res.content[0].text, `Kitchen radiator (following it): ${weekWords(week())}`);

  res = await callTool('set_radiator_schedule', { radiator: 'kitchen', days: ['weekend'], periods: [{ start: '00:00', temperature: 16 }, { start: '07:00', temperature: 21 }, { start: '23:00', temperature: 16 }] });
  assert.equal(res.isError, false);
  assert.match(res.content[0].text, /^Kitchen radiator: schedule changed, and eWeLink shows the new one\./);
  assert.match(res.content[0].text, /Before: .*Sat, Sun: 00:00 16°, 07:00 19°, 23:00 16°\n  Now: .*Sat, Sun: 00:00 16°, 07:00 21°, 23:00 16°$/);
  const sat = '000000a001a400d2056400a0056400a0056400a0056400a0';
  assert.deepEqual(posted(), [{ type: 1, id: 'a4c138trv2', params: { ...week(), sat, sun: sat } }], 'one change, all seven days, no mode');
  res = await callTool('get_radiator_schedule', { radiator: 'kitchen' });
  assert.match(res.content[0].text, /Sat, Sun: 00:00 16°, 07:00 21°, 23:00 16°$/);

  // On manual: it says the schedule isn't running.
  res = await callTool('set_radiator_schedule', { radiator: 'living', days: ['monday'], periods: [{ start: '00:00', temperature: 18 }] });
  assert.match(res.content[0].text, /It isn't following its schedule at the moment \(it's on manual\)/);
});

test('Claude (MCP): a schedule that can\'t be read is never overwritten, a bad request changes nothing, and an unconfirmed change is said to be', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  const periods = [{ start: '00:00', temperature: 16 }];
  fakeValves({ wed: undefined });
  let res = await callTool('set_radiator_schedule', { radiator: 'kitchen', days: ['monday'], periods });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /schedule not changed\. eWeLink didn't send a schedule the relay understands/);
  for (const [args, why] of [[{ days: ['someday'], periods }, /isn't a day/], [{ days: ['all'], periods: [{ start: '07:00', temperature: 21 }] }, /must start at 00:00/], [{ days: ['all'] }, /Give the day's periods/]]) {
    res = await callTool('set_radiator_schedule', { radiator: 'living', ...args });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, why);
  }
  assert.equal(posted().length, 0);

  fakeValves({ forget: true });
  res = await callTool('set_radiator_schedule', { radiator: 'kitchen', days: ['all'], periods });
  assert.match(res.content[0].text, /eWeLink took the change but doesn't show it yet/);
  assert.equal(DAYS.length, 7);
});

test('eWeLink says a radiator didn\'t take a change when it did: the relay looks before saying so', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  const periods = [{ start: '00:00', temperature: 16 }, { start: '06:30', temperature: 21 }, { start: '21:00', temperature: 16 }];
  const falseError = (body) => {
    fakeValves();
    const take = answers['/v2/device/thing/status'];
    answers['/v2/device/thing/status'] = (c) => { take(c); if (body instanceof Error) throw body; return body; };
  };
  // The change went through, whatever eWeLink answered (or if it never answered).
  for (const body of [{ error: 4002, msg: 'timeout', data: {} }, new DOMException('timed out', 'TimeoutError')]) {
    falseError(body);
    let res = await callTool('set_radiator_schedule', { radiator: 'kitchen', days: ['all'], periods });
    assert.equal(res.isError, false);
    assert.match(res.content[0].text, /schedule changed, and eWeLink shows the new one.*\n.*\n  Now: Every day: 00:00 16°, 06:30 21°, 21:00 16°$/);
    res = await callTool('set_radiator_temperature', { radiator: 'kitchen', temperature: 21 });
    assert.equal(res.isError, false);
    assert.match(res.content[0].text, /^Set Kitchen radiator to 21°C/);
    assert.match((await callTool('list_radiators', {})).content[0].text, /Kitchen radiator: .*target 21°C \(manual/);
  }
  // It really didn't take it: still an error.
  fakeValves({ forget: true });
  answers['/v2/device/thing/status'] = () => ({ error: 4002, msg: '', data: {} });
  let res = await callTool('set_radiator_schedule', { radiator: 'kitchen', days: ['all'], periods });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /schedule not changed\. The radiator didn't take the change/);
  res = await callTool('set_radiator_temperature', { radiator: 'kitchen', temperature: 21 });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /not changed\. The radiator didn't take the change/);
  // A clear refusal is believed straight away, without looking.
  answers['/v2/device/thing/status'] = () => ({ error: 30022, msg: '', data: {} });
  await callTool('list_radiators', {});
  const reads = () => toEwelink().filter((c) => c.method === 'GET').length;
  const n = reads();
  res = await callTool('set_radiator_temperature', { radiator: 'kitchen', temperature: 21 });
  assert.match(res.content[0].text, /offline/);
  assert.equal(reads(), n);
});

// ---------- Boosts, the panel's schedules, and how long each room heats ----------
const post = (body) => ask('/radiators', { method: 'POST', body: JSON.stringify(body) });

const boostsKept = () => [...kv.m.keys()].filter((k) => k.startsWith('boost:'));
/** An hour goes by: the boost is due, and the worker is a new one that only knows what KV says. */
const timeUp = async (id) => {
  const b = await kv.get(`boost:${id}`, 'json');
  await kv.put(`boost:${id}`, JSON.stringify({ ...b, until: Date.now() - 1, from: Date.now() - 3600e3 }));
  relay = makeRelay();
};

test('a boost: holds the room, says how long is left, and the trigger puts it back even with the panel off', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  fakeValves();
  let res = await post({ radiator: 'a4c138trv2', boost: { temperature: 22, minutes: 60 } });
  assert.equal(res.status, 200);
  let k = (await res.json()).radiators.find((x) => x.id === 'a4c138trv2');
  assert.deepEqual([k.mode, k.targetC, k.boost.c, k.boost.back], ['manual', 22, 22, 'schedule']);
  assert.ok(k.boost.leftMs > 59 * 60e3 && k.boost.leftMs <= 60 * 60e3);
  assert.deepEqual(posted().at(-1), { type: 1, id: 'a4c138trv2', params: { workMode: '0', manTargetTemp: 220 } });
  assert.match((await callTool('list_radiators', {})).content[0].text, /Kitchen radiator: .*for 60 minutes more, then back on its schedule/);

  assert.ok(puts.at(-1)[1].expirationTtl > 8 * 86400, 'and tidies itself away if the valve never comes back');

  // Not up yet: the trigger leaves it.
  const n = posted().length;
  await relay.scheduled({}, env);
  assert.equal(posted().length, n);
  // A longer one keeps what it goes back to.
  res = await post({ radiator: 'a4c138trv2', boost: { temperature: 23, minutes: 120 } });
  k = (await res.json()).radiators.find((x) => x.id === 'a4c138trv2');
  assert.deepEqual([k.targetC, k.boost.back], [23, 'schedule']);

  // Time's up.
  await timeUp('a4c138trv2');
  await relay.scheduled({}, env);
  assert.deepEqual(posted().at(-1), { type: 1, id: 'a4c138trv2', params: { workMode: '2' } });
  assert.deepEqual(boostsKept(), []);
});

test('a boost ends early when asked, goes back to manual or off if that is what the room was on, and never undoes a later change', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  fakeValves();
  // Living room is on manual at 20 in the fakes: it goes back to that.
  const before = (await (await ask('/radiators')).json()).radiators.find((x) => x.id === 'a4c138trv1');
  assert.equal(before.mode, 'manual');
  await post({ radiator: 'a4c138trv1', boost: { temperature: 24, minutes: 30 } });
  let res = await post({ radiator: 'a4c138trv1', boost: null }); // seconds later
  assert.equal(res.status, 200);
  assert.deepEqual(posted().at(-1).params, { workMode: '0', manTargetTemp: before.manualC * 10 });
  assert.equal((await res.json()).radiators.find((x) => x.id === 'a4c138trv1').boost, undefined);
  assert.equal((await post({ radiator: 'a4c138trv1', boost: null })).status, 200, 'nothing to end is fine');

  // Set by hand (here, or in the app) while boosted: the boost is forgotten.
  await post({ radiator: 'a4c138trv2', boost: { temperature: 22, minutes: 30 } });
  await post({ radiator: 'a4c138trv2', temperature: 18 });
  assert.deepEqual(boostsKept(), []);
  await post({ radiator: 'a4c138trv2', boost: { temperature: 22, minutes: 30 } });
  await timeUp('a4c138trv2');
  answers['/v2/device/thing/status']({ body: JSON.stringify({ id: 'a4c138trv2', params: { workMode: '1' } }) }); // turned off in the app
  const n = posted().length;
  await relay.scheduled({}, env);
  assert.equal(posted().length, n, 'left off');
  assert.deepEqual(boostsKept(), []);
});

test('a boost that can\'t be ended yet is tried again; one that wasn\'t taken isn\'t kept; bad ones are refused', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  fakeValves();
  await post({ radiator: 'a4c138trv2', boost: { temperature: 22, minutes: 30 } });
  await timeUp('a4c138trv2');
  const take = answers['/v2/device/thing/status'];
  answers['/v2/device/thing/status'] = () => ({ error: 30022, msg: 'offline', data: {} });
  await relay.scheduled({}, env);
  assert.deepEqual(boostsKept(), ['boost:a4c138trv2'], 'kept for the next run');
  const res = await post({ radiator: 'a4c138trv1', boost: { temperature: 22, minutes: 30 } });
  assert.equal(res.status, 502);
  assert.deepEqual(boostsKept(), ['boost:a4c138trv2'], 'not kept for the one that failed');
  answers['/v2/device/thing/status'] = take;
  await relay.scheduled({}, env);
  assert.deepEqual(boostsKept(), []);
  for (const boost of [{ temperature: 22, minutes: 1 }, { temperature: 22 }, { temperature: 50, minutes: 60 }, { minutes: 60 }, { temperature: 20, minutes: 200000 }]) {
    assert.equal((await post({ radiator: 'a4c138trv1', boost })).status, 400, JSON.stringify(boost));
  }
});

test('Claude (MCP): boost_radiator, and ending it', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  fakeValves();
  let res = await callTool('boost_radiator', { radiator: 'kitchen', temperature: 21.5, minutes: 90 });
  assert.equal(res.content[0].text, 'Set Kitchen radiator to 21.5°C for 90 minutes. It goes back to what it was doing by itself.');
  res = await callTool('boost_radiator', { radiator: 'kitchen', minutes: 0 });
  assert.equal(res.content[0].text, 'Ended the boost: Kitchen radiator.');
  res = await callTool('boost_radiator', { radiator: 'kitchen', minutes: 0 });
  assert.deepEqual([res.isError, res.content[0].text], [false, 'No boost to end there.']);
  res = await callTool('boost_radiator', { radiator: 'kitchen', minutes: 60 });
  assert.equal(res.isError, true);
  // The panel can name several at once (every room but the nursery, say).
  const j = await (await post({ radiator: ['a4c138trv1', 'a4c138trv2'], boost: { temperature: 21, minutes: 60 } })).json();
  assert.deepEqual([j.done, j.radiators.filter((x) => x.boost).length], [['Kitchen radiator', 'Living room'], 2]);
  assert.equal((await post({ radiator: [], temperature: 20 })).status, 400);
  assert.equal((await post({ radiator: ['nope'], temperature: 20 })).status, 404);
  assert.deepEqual([60e3, 99 * 60e3, 3 * 3600e3, 3 * DAY].map(leftWords), ['1 minute', '99 minutes', '3 hours', '3 days']);
});

test('the panel reads and changes a week: only the days given, checked first, with a version it can test for', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  fakeValves();
  let j = await (await ask('/radiators')).json();
  assert.match(j.version, /^\d+\.\d+\.\d+$/);
  const kitchen = (x) => x.radiators.find((y) => y.id === 'a4c138trv2');
  assert.deepEqual(kitchen(j).week.sat, [{ at: 0, c: 16 }, { at: 420, c: 19 }, { at: 1380, c: 16 }]);
  assert.equal(j.radiators.find((y) => y.name === 'Dining room').week.mon, null, 'one it can\'t read is null, not a guess');
  const day = [{ at: 0, c: 16 }, { at: 390, c: 21 }, { at: 1260, c: 16 }];
  const res = await post({ radiator: 'a4c138trv2', week: { sat: day, sun: day } });
  assert.equal(res.status, 200);
  j = await res.json();
  assert.equal(j.kept, true);
  assert.deepEqual(kitchen(j).week.sun, day);
  assert.equal(posted().at(-1).params.mon, WEEKDAY);
  const n = posted().length;
  for (const week of [{}, [], { someday: day }, { mon: [{ at: 60, c: 20 }] }, { mon: 'x' }, { mon: [{ at: 0, c: 99 }] }, { mon: [{ at: 0, c: 16 }, { at: 1440, c: 20 }] }]) {
    assert.equal((await post({ radiator: 'a4c138trv2', week })).status, 400, JSON.stringify(week));
  }
  assert.equal((await post({ radiator: 'all', week: { mon: day } })).status, 400);
  assert.equal(posted().length, n);
  assert.deepEqual(weekCodes({ mon: day }, 6), { mon: '000000a0018600d204ec00a004ec00a004ec00a004ec00a0' });
});

const weeksKept = () => [...kv.m.keys()].filter((k) => k.startsWith('week:'));
/** The temporary schedule's date comes, in a new worker that only knows what KV says. */
const weekUp = async (id, more = {}) => {
  await kv.put(`week:${id}`, JSON.stringify({ ...await kv.get(`week:${id}`, 'json'), until: Date.now() - 1, ...more }));
  relay = makeRelay({ gap: 1 });
};
const EVEN = [{ at: 0, c: 17 }, { at: 480, c: 20 }], EVEN_CODE = '000000aa01e000c801e000c801e000c801e000c801e000c8';

test('a temporary schedule: the usual one is kept, shown with the time left, and put back by the trigger', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  fakeValves();
  const id = 'a4c138trv2', all = Object.fromEntries(DAYS.map((d) => [d, EVEN]));
  let j = await (await post({ radiator: id, week: all, minutes: 3 * 1440 })).json();
  let k = j.radiators.find((x) => x.id === id);
  assert.equal(j.kept, true);
  assert.deepEqual(k.week.sat, EVEN);
  assert.deepEqual(k.temp.back.sat, [{ at: 0, c: 16 }, { at: 420, c: 19 }, { at: 1380, c: 16 }]);
  assert.ok(k.temp.leftMs > 3 * DAY - 60e3 && k.temp.leftMs <= 3 * DAY);
  assert.equal(posted().at(-1).params.tues.slice(0, 16), EVEN_CODE.slice(0, 16));
  assert.ok(j.radiators.filter((x) => x.id !== id).every((x) => !x.temp));
  assert.deepEqual(weeksKept(), [`week:${id}`]);
  assert.ok(puts.at(-1)[1].expirationTtl > 60 * 86400, 'kept long after its end, for a valve that is offline then');
  assert.match((await callTool('list_radiators', {})).content[0].text, /Kitchen radiator: .*on a temporary schedule for 3 days more, then its usual one/);
  assert.match((await callTool('get_radiator_schedule', { radiator: 'kitchen' })).content[0].text, /That is temporary, for 3 days more\. Its usual schedule: Mon, Tue, Wed, Thu, Fri: 00:00 16°, 07:00 19°/);

  // Changed while it's on: still temporary, with the same end and the same usual schedule.
  j = await (await post({ radiator: id, week: { sat: [{ at: 0, c: 18 }] } })).json();
  k = j.radiators.find((x) => x.id === id);
  assert.deepEqual([k.week.sat, k.week.mon], [[{ at: 0, c: 18 }], EVEN]);
  assert.deepEqual(k.temp.back.sat, [{ at: 0, c: 16 }, { at: 420, c: 19 }, { at: 1380, c: 16 }]);
  // A new date keeps the first usual one too.
  j = await (await post({ radiator: id, week: k.week, minutes: 7 * 1440 })).json();
  k = j.radiators.find((x) => x.id === id);
  assert.ok(k.temp.leftMs > 6.9 * DAY);
  assert.equal(k.temp.back.mon.length, 5);

  // Not due: left alone. Due: put back, whatever the panel is doing.
  let n = posted().length;
  await relay.scheduled({}, env);
  assert.equal(posted().length, n);
  await weekUp(id);
  await relay.scheduled({}, env);
  assert.deepEqual(posted().at(-1), { type: 1, id, params: week() }, 'all seven days, and nothing about its mode');
  assert.deepEqual(weeksKept(), []);
  n = posted().length;
  await relay.scheduled({}, env);
  assert.equal(posted().length, n);
  k = (await (await ask('/radiators?fresh')).json()).radiators.find((x) => x.id === id);
  assert.equal(k.temp, undefined);
});

test('a temporary schedule ended early, by the panel or Claude; and one that never took doesn\'t undo later changes', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  fakeValves();
  const id = 'a4c138trv2';
  await post({ radiator: id, week: { mon: EVEN }, minutes: 1440 });
  let j = await (await post({ radiator: id, week: null })).json();
  assert.deepEqual(j.done, ['Kitchen radiator']);
  assert.deepEqual(posted().at(-1).params, week());
  assert.equal(j.radiators.find((x) => x.id === id).temp, undefined);
  assert.deepEqual(weeksKept(), []);

  const periods = [{ start: '00:00', temperature: 15 }];
  let res = await callTool('set_radiator_schedule', { radiator: 'kitchen', days: ['all'], periods, minutes: 2 * 1440 });
  assert.match(res.content[0].text, /This is temporary: in 2 days its usual schedule comes back by itself \(Mon, Tue/);
  res = await callTool('set_radiator_schedule', { radiator: 'kitchen', minutes: 0 });
  assert.equal(res.content[0].text, 'Back on the usual schedule: Kitchen radiator.');
  assert.deepEqual(posted().at(-1).params, week());
  assert.equal((await callTool('set_radiator_schedule', { radiator: 'kitchen', minutes: 0 })).content[0].text, 'No temporary schedule there.');
  assert.equal((await callTool('set_radiator_schedule', { radiator: 'kitchen' })).isError, true, 'days and periods are still needed');

  // Refused before anything is touched.
  let n = posted().length;
  for (const minutes of [1, 91 * 1440, -5, 'soon']) assert.equal((await post({ radiator: id, week: { mon: EVEN }, minutes })).status, 400, String(minutes));
  assert.deepEqual([posted().length, weeksKept()], [n, []]);

  // The valve refuses it: the usual one is still there, so it isn't on a temporary one, and a later change is for good.
  const ok = answers['/v2/device/thing/status'];
  answers['/v2/device/thing/status'] = () => ({ error: 30022, msg: 'offline', data: {} });
  assert.notEqual((await post({ radiator: id, week: { mon: EVEN }, minutes: 1440 })).status, 200);
  answers['/v2/device/thing/status'] = ok;
  j = await (await ask('/radiators?fresh')).json();
  assert.equal(j.radiators.find((x) => x.id === id).temp, undefined);
  await post({ radiator: id, week: { sun: EVEN } });
  assert.deepEqual(weeksKept(), []);
  n = posted().length;
  await relay.scheduled({}, env);
  assert.equal(posted().length, n);
});

test('a usual schedule the valve won\'t take back: tried again, less and less often, and not forgotten', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  fakeValves();
  const id = 'a4c138trv2', ok = answers['/v2/device/thing/status'];
  await post({ radiator: id, week: { mon: EVEN }, minutes: 1440 });
  answers['/v2/device/thing/status'] = () => ({ error: 30022, msg: 'offline', data: {} });
  await weekUp(id);
  await relay.scheduled({}, env);
  let w = await kv.get(`week:${id}`, 'json');
  assert.equal(w.tries, 1);
  assert.ok(w.next > Date.now() + 3 * 60e3 && w.next < Date.now() + 5 * 60e3);
  assert.deepEqual(w.back, week());
  // The next run is too soon.
  let n = posted().length;
  await weekUp(id);
  await relay.scheduled({}, env);
  assert.equal(posted().length, n);
  await weekUp(id, { tries: 20, next: 0 });
  await relay.scheduled({}, env);
  w = await kv.get(`week:${id}`, 'json');
  assert.ok(w.next < Date.now() + 6.1 * 3600e3, 'at least four times a day');

  // Changed for good while it waits: that's the usual schedule with the change, and nothing undoes it.
  answers['/v2/device/thing/status'] = ok;
  await weekUp(id);
  const j = await (await post({ radiator: id, week: { sun: [{ at: 0, c: 18 }] } })).json();
  assert.deepEqual([posted().at(-1).params.mon, posted().at(-1).params.sat], [WEEKDAY, WEEKEND]);
  assert.deepEqual(j.radiators.find((x) => x.id === id).week.sun, [{ at: 0, c: 18 }]);
  assert.deepEqual(weeksKept(), []);

  // And when it takes it at last, it's done.
  await post({ radiator: id, week: { mon: EVEN }, minutes: 1440 });
  const usual = (await kv.get(`week:${id}`, 'json')).back;
  await weekUp(id, { tries: 3, next: Date.now() - 1 });
  await relay.scheduled({}, env);
  assert.deepEqual(posted().at(-1).params, usual);
  assert.deepEqual(weeksKept(), []);
});

test('the floor plan: Claude leaves it with the relay, by the radiators\' names; the panel reads it by their IDs', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  fakeValves();
  const box = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  const plan = { floors: [{ name: 'Ground floor', outline: box(0, 0, 200, 100), doors: [[100, 40, 100, 60.04]], rooms: [
    { radiator: 'kitchen', shape: box(5, 5, 90, 90), heater: [10, 20, 10, 60], open_to: { radiator: 'Living', line: [95, 5, 95, 95] } },
    { radiator: 'Living', name: 'Lounge', shape: box(95, 5, 60, 90) }, { name: 'WC', shape: box(160, 5, 35, 90) }] }] };
  assert.deepEqual(await (await ask('/radiators/plan')).json(), { plan: null });
  assert.match((await callTool('get_floor_plan', {})).content[0].text, /no floor plan yet/);

  let res = await callTool('set_floor_plan', { plan });
  assert.equal(res.isError, false, res.content[0].text);
  assert.match(res.content[0].text, /^Saved the floor plan: Ground floor\. On it: .*Kitchen radiator/);
  const kept = (await (await ask('/radiators/plan')).json()).plan.floors[0];
  assert.deepEqual([kept.rooms[0].id, kept.rooms[0].open.id === kept.rooms[1].id, kept.rooms[1].name, kept.rooms[2].id], ['a4c138trv2', true, 'Lounge', undefined]);
  assert.deepEqual([kept.doors, kept.walls], [[[100, 40, 100, 60]], []]);
  // Read back in the form it was given, so a part of it can be changed.
  const back = JSON.parse((await callTool('get_floor_plan', {})).content[0].text);
  assert.equal(back.floors[0].rooms[0].radiator, 'Kitchen radiator');
  assert.equal((await callTool('set_floor_plan', { plan: back })).isError, false);

  // Anything odd is refused, and what was there stays.
  const but = (change) => { const p = structuredClone(plan); change(p.floors[0]); return { plan: p }; };
  for (const [args, why] of [[{}, /1 to 4 floors/], [but((f) => { f.rooms[1].radiator = 'kitchen'; }), /there twice/], [but((f) => { f.rooms[0].radiator = 'Attic'; }), /Attic|No radiator/i],
    [but((f) => { f.rooms[2].shape = [[1, 2]]; }), /WC should be 3 to 60 corners/], [but((f) => { f.outline[0] = ['0', 0]; }), /2 numbers/], [but((f) => { f.windows = [[1, 2, 3]]; }), /windows should be 4 numbers/]]) {
    res = await callTool('set_floor_plan', args);
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, why);
  }
  assert.equal((await (await ask('/radiators/plan')).json()).plan.floors[0].rooms.length, 3);
  assert.equal((await relay.fetch(new Request('https://relay.example/radiators/plan', { headers: { Origin: 'https://anginsemilir.github.io', 'X-Access-Key': 'wrong' } }), env)).status, 401, 'it needs the key');
  await callTool('set_floor_plan', { plan: { floors: [] } });
  assert.deepEqual(await (await ask('/radiators/plan')).json(), { plan: null });
});

test('the heating log: minutes by room and day, across midnight, from what was on at the last save; gaps don\'t count', () => {
  const at = Date.parse('2026-12-23T23:50:00Z');
  const list = [{ id: 'k', online: true, heating: true, tempC: 18.4 }, { id: 'l', online: true, heating: false, tempC: 20 }, { id: 'x', online: false, heating: true, tempC: 9 }];
  let log = keepLog(null, list, true, at);
  assert.deepEqual([log.on, log.boiler, Object.keys(log.days)], [['k'], true, ['2026-12-23']]);
  assert.equal(log.trace.t.k.at(-1), 184);
  assert.equal(log.trace.t.x, undefined, 'an offline valve\'s old reading isn\'t a reading');
  log = keepLog(log, list, true, at + 20 * 60e3); // 10 minutes each side of midnight
  assert.deepEqual(log.days, { '2026-12-23': { boiler: 10, rooms: { k: 10 } }, '2026-12-24': { boiler: 10, rooms: { k: 10 } } });
  assert.deepEqual(log.trace.h.k.slice(-2), [10, 10]);
  assert.deepEqual(log.trace.t.l.slice(-2), [200, 200]);
  // The boiler is off: an open valve isn't heating.
  log = keepLog(log, list, false, at + 22 * 60e3);
  assert.deepEqual([log.on, log.days['2026-12-24'].rooms.k], [[], 12]);
  log = keepLog(log, list, true, at + 30 * 60e3);
  assert.equal(log.days['2026-12-24'].rooms.k, 12);
  // The trigger stopped for three hours: not three hours of heating, and the chart has a hole.
  log = keepLog(log, list, true, at + 3.5 * 3600e3);
  assert.equal(log.days['2026-12-24'].rooms.k, 12);
  assert.ok(log.trace.t.k.slice(-6, -1).every((x) => x === null));
  assert.equal(log.trace.t.k.length, 48);
  assert.equal(localDay(Date.parse('2026-07-01T23:30:00Z')), '2026-07-02', 'by the clock at home');
  // Two months are kept.
  let long = keepLog(null, list, true, at);
  for (let d = 1; d < 80; d++) long = keepLog(long, list, true, at + d * DAY);
  assert.equal(Object.keys(long.days).length, 62);
});

test('the boiler rule keeps the log with its own state (one write), and the panel can read it', async () => {
  googleEnv(); fakeNest({ heatC: 16 });
  await kv.put('ewelink', JSON.stringify(tokens()));
  await kv.put('google', JSON.stringify({ rt: 'g-rt-1' }));
  await kv.put('boiler', JSON.stringify({ enabled: true }));
  await runTrigger();
  const on = boilerState().log.on;
  assert.ok(on.length >= 1);
  // Six minutes later it still knows what has been on since.
  const b = boilerState();
  b.log.at -= 6 * 60e3;
  await kv.put('boiler', JSON.stringify(b));
  let u = await (await ask('/radiators/usage')).json();
  assert.equal(u.recording, true);
  const total = Object.values(u.days).reduce((t, d) => t + (d.rooms[on[0]] || 0), 0);
  assert.ok(Math.abs(total - 6) < 0.3, String(total));
  assert.equal(u.trace.temps[on[0]].length, 48);
  assert.ok(u.trace.agoMs >= 0 && u.trace.agoMs < 1800e3);
  assert.equal((await relay.fetch(new Request(`${RELAY}/radiators/usage`, { headers: { Origin: 'https://anginsemilir.github.io', 'X-Access-Key': 'wrong' } }), env)).status, 401);
  // Turning the rule off keeps the history.
  await relay.fetch(new Request(`${RELAY}/boiler`, { method: 'POST', body: new URLSearchParams({ key: KEY, on: '0' }) }), env);
  u = await (await ask('/radiators/usage')).json();
  assert.equal(u.recording, false);
  assert.ok(Object.keys(u.days).length >= 1);
});

test('one reading of the valves per run of the trigger, boosts or not', async () => {
  googleEnv(); fakeNest({ heatC: 16 });
  await kv.put('ewelink', JSON.stringify(tokens()));
  await kv.put('google', JSON.stringify({ rt: 'g-rt-1' }));
  await kv.put('boiler', JSON.stringify({ enabled: true }));
  await kv.put('boost:a4c138trv2', JSON.stringify({ from: Date.now() - 600e3, until: Date.now() + 600e3, c: 22, back: { mode: 'schedule' } }));
  sent.length = 0;
  await relay.scheduled({}, env);
  assert.equal(toEwelink().filter((c) => c.url.pathname === '/v2/device/thing').length, 1);
});

test('a room not in use: a shorter boost goes back to it, stopping that goes back to it too, and it ends on its own', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  fakeValves();
  const id = 'a4c138trv2', kitchen = async (res) => (await res.json()).radiators.find((x) => x.id === id);
  let k = await kitchen(await post({ radiator: id, boost: { temperature: 12, minutes: 14 * 1440 } }));
  assert.deepEqual([k.targetC, k.boost.away, k.boost.back, k.boost.then], [12, true, 'schedule', undefined]);
  assert.match((await callTool('list_radiators', {})).content[0].text, /Kitchen radiator: .*not in use, for 14 days more, then back on its schedule/);

  k = await kitchen(await post({ radiator: id, boost: { temperature: 21, minutes: 60 } }));
  assert.deepEqual([k.targetC, k.boost.away, k.boost.back, k.boost.then.c], [21, false, 'schedule', 12]);
  assert.ok(k.boost.then.leftMs > 13.9 * DAY);
  assert.match((await callTool('list_radiators', {})).content[0].text, /for 60 minutes more, then 12°C while it isn't in use/);
  // Time's up: 12° again, not the schedule.
  await timeUp(id);
  await relay.scheduled({}, env);
  assert.deepEqual(posted().at(-1), { type: 1, id, params: { workMode: '0', manTargetTemp: 120 } });
  let b = await kv.get(`boost:${id}`, 'json');
  assert.deepEqual([b.c, b.away, b.back.mode, b.under], [12, true, 'schedule', undefined]);
  assert.ok(b.until > Date.now() + 13.9 * DAY);

  // Boosted twice, then stopped by hand: back to 12°. Stopped again: back on its schedule.
  await post({ radiator: id, boost: { temperature: 21, minutes: 60 } });
  await post({ radiator: id, boost: { temperature: 22, minutes: 30 } });
  k = await kitchen(await post({ radiator: id, boost: null }));
  assert.deepEqual([k.targetC, k.boost.away], [12, true]);
  k = await kitchen(await post({ radiator: id, boost: null }));
  assert.deepEqual([k.mode, k.boost], ['schedule', undefined]);
  assert.deepEqual(boostsKept(), []);

  // A boost that outlasts it doesn't go back to it; a few hours can be said to be "not in use".
  await post({ radiator: id, boost: { temperature: 12, minutes: 60, away: true } });
  k = await kitchen(await post({ radiator: id, boost: { temperature: 21, minutes: 120 } }));
  assert.deepEqual([k.boost.away, k.boost.then], [false, undefined]);
});

test('going back to a room not in use that can\'t be done yet is tried again', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  fakeValves();
  const id = 'a4c138trv2';
  await post({ radiator: id, boost: { temperature: 12, minutes: 14 * 1440 } });
  await post({ radiator: id, boost: { temperature: 21, minutes: 60 } });
  await timeUp(id);
  const take = answers['/v2/device/thing/status'];
  answers['/v2/device/thing/status'] = () => ({ error: 30022, msg: 'offline', data: {} });
  await relay.scheduled({}, env);
  assert.equal((await kv.get(`boost:${id}`, 'json')).c, 21, 'still the boost, still due');
  answers['/v2/device/thing/status'] = take;
  await relay.scheduled({}, env);
  assert.equal(posted().at(-1).params.manTargetTemp, 120);
  assert.equal((await kv.get(`boost:${id}`, 'json')).away, true);
});

test('gas and electricity readings: left by the panel, read by the phone, behind the key, and only so big', async () => {
  const at = (opts, key) => (key ? relay.fetch(new Request(`${RELAY}/radiators/energy`, { ...opts, headers: { Origin: 'https://anginsemilir.github.io', 'X-Access-Key': key } }), env) : ask('/radiators/energy', opts));
  assert.deepEqual(await (await at()).json(), { agoMs: null, data: null });
  const readings = { v: 1, months: { 'M:2026-12': { gas: [{ start: 1, kwh: 2 }] } } };
  let res = await at({ method: 'POST', body: JSON.stringify(readings) });
  assert.deepEqual([res.status, await res.json()], [200, { ok: true }]);
  const got = await (await at()).json();
  assert.deepEqual(got.data, readings);
  assert.ok(got.agoMs >= 0 && got.agoMs < 5000);
  assert.equal((await at({}, 'wrong')).status, 401);
  assert.equal((await at({ method: 'POST', body: '{}' }, 'wrong')).status, 401);
  for (const [body, status] of [['nope', 400], ['[1]', 400], ['null', 400], [JSON.stringify({ x: 'y'.repeat(70000) }), 413]]) assert.equal((await at({ method: 'POST', body })).status, status);
  assert.deepEqual((await (await at()).json()).data, readings, 'a refused one changes nothing');
});

test('the whole house down for days isn\'t "not in use": a room that is goes back to that afterwards; old boosts still count', async () => {
  await kv.put('ewelink', JSON.stringify(tokens()));
  fakeValves();
  const id = 'a4c138trv2', all = async (res) => (await res.json()).radiators.filter((x) => x.boost);
  await post({ radiator: id, boost: { temperature: 12, minutes: 14 * 1440 } });
  const list = await all(await post({ radiator: 'all', boost: { temperature: 14, minutes: 2 * 1440 } }));
  assert.ok(list.length > 1);
  for (const x of list) assert.deepEqual([x.boost.away, x.boost.then?.c], [false, x.id === id ? 12 : undefined], x.name);
  // The panel can say which it is, whatever the length.
  const [k] = await all(await post({ radiator: id, boost: { temperature: 13, minutes: 3 * 1440, away: false } }));
  assert.equal(k.boost.away, false);
  // One kept by the version before this: the long ones are rooms not in use.
  const b = await kv.get(`boost:${id}`, 'json');
  delete b.away; delete b.under;
  await kv.put(`boost:${id}`, JSON.stringify(b));
  relay = makeRelay();
  assert.equal((await all(await ask('/radiators'))).find((x) => x.id === id).boost.away, true);
});

test('the long history: saved every six hours by month, once each, and only what was recorded', async () => {
  const HALF = 1800e3, at = Date.parse('2026-12-31T20:05:00Z'), list = (c, heating) => [{ id: 'k', name: 'Kitchen', online: true, heating, tempC: c }, { id: 'l', name: 'Living room', online: true, heating: false, tempC: 18 }];
  // Eight hours over new year, saved every ten minutes; the boiler ran for the first hour.
  let log = null;
  for (let m = 0; m <= 480; m += 10) log = keepLog(log, list(18 + m / 60 / 10, m < 60), m < 60, at + m * 60e3);
  const slot = Math.floor((at + 480 * 60e3) / HALF), from = Math.floor(at / HALF);
  assert.deepEqual(log.trace.b.slice(-17, -13), [25, 30, 5, 0], 'boiler minutes by the half hour');
  assert.equal(log.trace.b[0], null, 'before it started isn\'t 0');
  const dec = addHistory('2026-12', null, log, { k: 'Kitchen' }, from, slot), jan = addHistory('2027-01', null, log, {}, from, slot);
  assert.equal(dec.from, Date.parse('2026-12-01T00:00:00Z') / HALF);
  assert.equal(dec.b.length, 31 * 48, 'to the end of the month');
  assert.deepEqual(dec.h.k.slice(-8), [25, 30, 5, 0, 0, 0, 0, 0]);
  assert.equal(dec.t.k.at(-1), 184);
  assert.equal(dec.t.k[0], null);
  assert.equal(jan.t.l.length, 8);
  assert.deepEqual(addHistory('2026-12', JSON.parse(JSON.stringify(dec)), log, {}, from, slot), dec, 'saving the same hours again changes nothing');
});

test('what the Nest really did is kept too, even when no radiator asked', async () => {
  const HALF = 1800e3, at = Date.parse('2026-12-27T03:00:00Z'), list = [{ id: 'k', name: 'Kitchen', online: true, heating: false, tempC: 16.5 }];
  // Half an hour of nothing, then the Nest's own room gets cold and it fires for 40 minutes by itself.
  let log = null;
  for (let m = 0; m <= 120; m += 10) log = keepLog(log, list, false, at + m * 60e3, undefined, { firing: m >= 30 && m < 70, c: 15.7 });
  assert.deepEqual(log.trace.f.slice(-5, -1), [0, 30, 10, 0], 'minutes it really ran');
  assert.deepEqual(log.trace.b.slice(-5, -1), [0, 0, 0, 0], 'minutes the radiators asked for');
  assert.equal(log.days['2026-12-27'].boiler, 0, 'the rooms\' costs are still from what they asked for');
  assert.equal(log.trace.n.at(-2), 157);
  // The Nest can't be reached: what it did until then counts, and after that it's blank, not 0.
  log = keepLog(log, list, false, at + 130 * 60e3, undefined, { firing: true, c: 15.7 });
  log = keepLog(log, list, false, at + 140 * 60e3);
  for (let m = 150; m <= 220; m += 10) log = keepLog(log, list, false, at + m * 60e3);
  assert.deepEqual(log.trace.f.slice(-4), [10, null, null, null]);
  assert.equal(log.trace.n.at(-1), null);
  // A month begun before this was recorded carries on, blank until now.
  const slot = Math.floor((at + 220 * 60e3) / HALF), from = Math.floor(at / HALF), old = { from: Date.parse('2026-12-01T00:00:00Z') / HALF, names: {}, t: {}, h: {}, b: [0, 0] };
  const dec = addHistory('2026-12', old, log, {}, from, slot);
  assert.equal(dec.f.length, dec.b.length);
  assert.deepEqual([dec.f[0], dec.f.at(from - dec.from + 1), dec.n.at(from - dec.from + 1)], [null, 30, 157]);
});

test('the trigger saves as soon as the Nest starts or stops firing by itself, and not otherwise', async () => {
  googleEnv(); const nest = fakeNest({ heatC: 14, ambientC: 13.8 });
  await kv.put('ewelink', JSON.stringify(tokens()));
  await kv.put('google', JSON.stringify({ rt: 'g-rt-1', device: NEST }));
  answers['/v2/device/thing'] = () => ({ error: 0, msg: '', data: { thingList: things().map((t) => ({ ...t, itemData: { ...t.itemData, params: { ...t.itemData.params, workState: '0' } } })), total: 4 } });
  await kv.put('boiler', JSON.stringify({ enabled: true }));
  await runTrigger();
  const put = kv.put; let n = 0;
  kv.put = async (k, ...a) => { if (k === 'boiler') n++; return put.call(kv, k, ...a); };
  await runTrigger();
  assert.equal(n, 0, 'nothing changed');
  nest.hvac = 'HEATING';
  await runTrigger();
  assert.deepEqual([n, boilerState().log.fire, boilerState().log.boiler, boilerState().calling], [1, true, false, false]);
  await runTrigger();
  assert.equal(n, 1);
  nest.hvac = 'OFF';
  await runTrigger();
  assert.deepEqual([n, boilerState().log.fire], [2, false]);
  assert.equal(nest.sets.length, 0, 'the Nest is left where it is');
  assert.equal(boilerState().log.trace.n.at(-1), 138);
  kv.put = put;
});

test('the boiler rule saves the history itself, and Claude reads it with the weather and the meters', async () => {
  googleEnv(); fakeNest({ heatC: 16 });
  await kv.put('ewelink', JSON.stringify(tokens()));
  await kv.put('google', JSON.stringify({ rt: 'g-rt-1' }));
  await kv.put('boiler', JSON.stringify({ enabled: true }));
  assert.match((await callTool('get_heating_history', {})).content[0].text, /No history yet/);
  const saves = () => [...kv.m.keys()].filter((k) => k.startsWith('history:'));
  await runTrigger();
  // As it is for the first run of a version that keeps history: a day in the log, none of it saved.
  assert.ok(saves().length >= 1);
  const kept = boilerState().log.kept, now = Math.floor(Date.now() / 1800e3);
  assert.ok(now - kept <= 1);
  const puts = kv.put;
  let n = 0;
  kv.put = async (k, ...a) => { if (k.startsWith('history:')) n++; return puts.call(kv, k, ...a); };
  await runTrigger();
  assert.equal(n, 0, 'not again until six hours are up');

  const day = (ms) => new Date(ms).toISOString().slice(0, 10), midnight = Math.floor(Date.now() / DAY) * DAY;
  await ask('/radiators/energy', { method: 'POST', body: JSON.stringify({ v: 1, place: { lat: 53.5, lon: -2.2 }, periods: { [`M:${day(midnight - DAY).slice(0, 7)}`]: { gas: [[midnight - DAY, midnight, 41.2, 380, 12, 0], [midnight, midnight + DAY, 0, 12, 12, 1]], elec: [[midnight - DAY, midnight, 9.1, 250, 52, 0]] } } }) });
  answers['/v1/forecast'] = (c) => {
    assert.deepEqual([c.url.host, c.url.searchParams.get('latitude'), c.url.searchParams.get('start_date'), c.url.searchParams.get('end_date')], ['api.open-meteo.com', '53.5', day(midnight - DAY), day(Date.now() - 1)]);
    return { hourly: { time: [(midnight - DAY) / 1000], temperature_2m: [4.5], wind_speed_10m: [12], shortwave_radiation: [0] } };
  };
  const text = (await callTool('get_heating_history', { days: 2 })).content[0].text, lines = text.split('\n');
  const head = lines.find((l) => l.startsWith('time_utc')).split(',');
  assert.deepEqual(head.slice(0, 7), ['time_utc', 'outdoor_c', 'wind_kmh', 'sun_w_m2', 'boiler_min', 'boiler_fired_min', 'nest_c']);
  assert.ok(head.includes('Kitchen c') && head.includes('Kitchen heat_min'));
  assert.match(text, new RegExp(`^${day(midnight - DAY)}T00:00,4\\.5,12,0,`, 'm'));
  assert.match(text, new RegExp(`^${day(midnight - DAY)},41\\.2,9\\.1$`, 'm'));
  assert.doesNotMatch(text, new RegExp(`^${day(midnight)},0`, 'm'), 'a gas day that hasn\'t been read isn\'t 0');
  for (const l of lines.filter((x) => /^\d{4}-\d\d-\d\dT/.test(x))) assert.equal(l.split(',').length, head.length);

  // The weather can't be had: the rest still comes, and says so. A silly date is refused.
  answers['/v1/forecast'] = () => new Response('busy', { status: 503 });
  assert.match((await callTool('get_heating_history', { days: 1 })).content[0].text, /No outdoor weather: Open-Meteo answered 503\./);
  assert.equal((await callTool('get_heating_history', { until: 'soon' })).isError, true);
  assert.equal((await callTool('get_heating_history', { until: '2999-01-01' })).isError, true);
});

test('the deploy settings name the worker, its store and its timer, and hold no secrets', async () => {
  const text = await readFile(new URL('../../../relay/wrangler.jsonc', import.meta.url), 'utf8');
  const c = JSON.parse(text.replace(/^\s*\/\/.*$/gm, '').replace(/ \/\/ .*$/gm, ''));
  assert.deepEqual([c.name, c.main, c.keep_vars, c.triggers.crons, c.kv_namespaces.map((k) => k.binding)], ['radiators-relay', 'radiators-relay.js', true, ['*/2 * * * *'], ['TOKENS']]);
  assert.equal(c.vars, undefined);
  // Cloudflare refuses a module that exports a plain number or string.
  for (const [k, v] of Object.entries(await import('../../../relay/radiators-relay.js'))) assert.match(typeof v, /^(function|object)$/, k);
});
