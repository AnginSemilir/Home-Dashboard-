// SPDX-License-Identifier: AGPL-3.0-only
// The radiators relay: a Cloudflare Worker between your Sonoff TRVZB radiator valves (in the eWeLink app)
// and the two things that use them:
//   • the panel's Radiators pop-up: GET/POST /radiators, only from the panel's page and only with your access key;
//   • Claude, as a custom connector: /mcp/<access key>, with three tools (list_radiators,
//     set_radiator_temperature, set_radiator_mode).
// It signs in to eWeLink through your own free developer app (OAuth), keeps that sign-in in a KV namespace and
// renews it by itself. It stores nothing else. Setup: docs/radiators.md. Tests: web/test/unit/radiators-relay.test.js.
//
// To deploy: Cloudflare dashboard → Workers & Pages → Create → Create Worker → Edit code, paste this whole file, Deploy.
// Then, on the worker (docs/radiators.md has every click):
//   Settings → Variables and Secrets, each as a *Secret*:
//     EWELINK_APP_ID, EWELINK_APP_SECRET   your app's APPID and APP SECRET from dev.ewelink.cc
//     ACCESS_KEY                           a long random password you make up (the panel and Claude's address use it)
//   Bindings → KV namespace, variable name TOKENS (where the eWeLink sign-in is kept)
//   Settings → Trigger events → Cron: 17 4 * * *  (renews the sign-in even if nothing uses it for weeks)

const PANEL = 'https://anginsemilir.github.io'; // the only page allowed to use /radiators
const OAUTH_PAGE = 'https://c2ccdn.coolkit.cc/oauth/index.html';
const TRV_UIIDS = new Set([7017, 7049]); // eWeLink's device types for the TRVZB
const MODES = { 0: 'manual', 1: 'off', 2: 'schedule' }; // eWeLink's workMode
const MODE_CODE = { manual: '0', off: '1', schedule: '2' };
const DAY = 864e5;
const AT_LIFE = 30 * DAY; // eWeLink's access token lasts 30 days…
const RT_LIFE = 60 * DAY; // …and the token that renews it, 60
const RENEW_BEFORE = 7 * DAY; // renew once the access token has less than a week left…
const CRON_RENEW_BEFORE = 8 * DAY; // …and the daily trigger a day sooner, so it's nearly always the one that does it
const LIST_FRESH = 30e3; // reuse eWeLink's answer for 30 s: the free app allows 50,000 calls a month
const GAP = 600; // ms between calls when changing several radiators (eWeLink asks for 500 ms or more)
const STATE_LIFE = 15 * 60e3; // how long a Connect eWeLink link stays valid
export const MIN_C = 4, MAX_C = 35;
const VERSION = '1.0.0';

const enc = new TextEncoder();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** HMAC-SHA256, Base64: how eWeLink signs requests made before sign-in. */
export async function sign(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
  return btoa(String.fromCharCode(...sig));
}

function nonce(n = 8) {
  const abc = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => abc[b % abc.length]).join('');
}

/** Compare secrets without the time taken giving away how much matched. */
function same(a, b) {
  a = String(a ?? ''); b = String(b ?? '');
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0 && a.length > 0;
}

const REGIONS = ['eu', 'us', 'as', 'cn'];
const apiHost = (region) => `https://${region}-apia.coolkit.${region === 'cn' ? 'cn' : 'cc'}`;

/** A problem to report to whoever asked, with an HTTP status. */
export class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** An error eWeLink returned, in words a person can act on. */
export class EwelinkError extends Error {
  constructor(code, msg = '') {
    const words = {
      401: 'eWeLink ended the sign-in. Open the relay\'s setup page and press Connect eWeLink again.',
      402: 'The eWeLink sign-in has run out. Open the relay\'s setup page and press Connect eWeLink again.',
      406: 'eWeLink refused: this account isn\'t allowed to change that device.',
      407: 'eWeLink doesn\'t let your developer app do that (error 407).',
      412: 'Your free eWeLink developer app has used its 50,000 calls for this month. It starts again next month.',
      4002: 'The radiator didn\'t take the change (error 4002). Check it\'s online in the eWeLink app.',
      30022: 'The radiator is offline, so it couldn\'t be changed.',
    }[code];
    super(words || `eWeLink error ${code}${msg ? `: ${msg}` : ''}`);
    this.code = code;
    this.status = code === 412 ? 429 : 502;
  }
}

async function readJson(res) {
  if (res.status === 403) throw new EwelinkError(412); // eWeLink's monthly limit can also come back as a bare HTTP 403
  let j;
  try { j = await res.json(); } catch { throw new Problem(502, `eWeLink answered ${res.status} with something that isn't JSON`); }
  if (!j || typeof j !== 'object') throw new Problem(502, `eWeLink answered ${res.status} with nothing useful`);
  return j;
}

/** Tenths of a degree (how the TRVZB reports, as a number or a string) → °C. */
const tenths = (v) => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) / 10 : null;
};

/** One TRVZB, from eWeLink's device record, in plain terms. */
export function parseRadiator(d) {
  const p = d.params || {};
  const mode = MODES[String(p.workMode)] || 'unknown';
  const manualC = tenths(p.manTargetTemp), scheduleC = tenths(p.autoTargetTemp), offC = tenths(p.ecoTargetTemp);
  const battery = p.battery == null || p.battery === '' || !Number.isFinite(Number(p.battery)) ? null : Number(p.battery);
  return {
    id: String(d.deviceid),
    name: String(d.name || d.deviceid),
    online: d.online !== false,
    tempC: tenths(p.temperature),
    targetC: tenths(p.curTargetTemp) ?? { manual: manualC, schedule: scheduleC, off: offC }[mode] ?? null,
    mode,
    heating: String(p.workState) === '1',
    battery,
    manualC, scheduleC, offC,
  };
}

const isRadiator = (t) => (t.itemType === 1 || t.itemType === 2) && t.itemData
  && (TRV_UIIDS.has(Number(t.itemData.extra?.uiid)) || ('manTargetTemp' in (t.itemData.params || {}) && 'workMode' in (t.itemData.params || {})));

const fmt = (c) => (c == null ? '?' : Number.isInteger(c) ? String(c) : c.toFixed(1));

/** One line about a radiator, for Claude. */
export function describe(r) {
  const parts = [r.tempC != null ? `${fmt(r.tempC)}°C now` : 'room temperature not known'];
  if (r.mode === 'off') parts.push(`off (only keeps the room above ${fmt(r.offC ?? r.targetC)}°C)`);
  else parts.push(`target ${fmt(r.targetC)}°C (${r.mode === 'schedule' ? 'following its schedule' : r.mode === 'manual' ? 'manual: not following its schedule' : 'mode not known'})`);
  parts.push(r.heating ? 'valve open, heating' : 'not heating');
  if (r.battery != null) parts.push(`battery ${r.battery}%`);
  if (!r.online) parts.push('OFFLINE in eWeLink');
  return `${r.name}: ${parts.join(', ')}`;
}

/** Which radiators `who` means: an exact name or ID, a unique part of a name, or "all". */
export function pick(list, who) {
  const q = String(who ?? '').trim().toLowerCase();
  if (!q) throw new Problem(400, 'Say which radiator (its name, or "all").');
  if (!list.length) throw new Problem(404, 'eWeLink didn\'t list any radiator valves.');
  if (['all', 'every', 'everything', 'all radiators', 'every radiator', 'everywhere'].includes(q)) return list;
  const names = list.map((r) => r.name).join(', ');
  const exact = list.filter((r) => r.id.toLowerCase() === q || r.name.toLowerCase() === q);
  if (exact.length) return exact;
  const part = list.filter((r) => r.name.toLowerCase().includes(q));
  if (part.length === 1) return part;
  if (part.length > 1) throw new Problem(409, `"${who}" could be ${part.map((r) => r.name).join(' or ')}. Which one?`);
  throw new Problem(404, `There's no radiator called "${who}". The radiators are: ${names}.`);
}

/** The change to send, from a temperature or a mode. A temperature always means manual mode. */
export function changeFor({ temperature, mode } = {}) {
  if (temperature != null && temperature !== '') {
    const t = Number(temperature);
    if (!Number.isFinite(t) || t < MIN_C || t > MAX_C) throw new Problem(400, `Pick a temperature from ${MIN_C} to ${MAX_C}°C.`);
    if (mode && mode !== 'manual') throw new Problem(400, 'A temperature puts the radiator in manual mode, so it can\'t go with schedule or off.');
    const c = Math.round(t * 2) / 2; // the TRVZB works in half degrees
    return { c, params: { workMode: MODE_CODE.manual, manTargetTemp: Math.round(c * 10) } };
  }
  if (!(mode in MODE_CODE)) throw new Problem(400, 'Say a temperature, or a mode: schedule, manual or off.');
  return { params: { workMode: MODE_CODE[mode] } };
}

/** What a radiator looks like once a change has gone through (eWeLink sends no new state back). */
function applyChange(r, params) {
  if (params.workMode != null) r.mode = MODES[params.workMode];
  if (params.manTargetTemp != null) r.manualC = params.manTargetTemp / 10;
  r.targetC = { manual: r.manualC, schedule: r.scheduleC, off: r.offC }[r.mode] ?? r.targetC;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function page(title, body, status = 200) {
  return new Response(`<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>${esc(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:44em;margin:2em auto;padding:0 1em;color:#111418}code{background:#eef0f3;padding:.1em .35em;border-radius:4px;word-break:break-all}
.btn{display:inline-block;padding:.6em 1.1em;border-radius:8px;background:#111418;color:#fff;text-decoration:none;font-weight:600}.bad{color:#b42318}.ok{color:#11805a}
table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:.35em .5em;border-top:1px solid #dcdfe4}.muted{color:#535a65}</style></head><body>${body}</body></html>`,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' } });
}

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });

// ---------- Claude (MCP) ----------
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const RADIATOR_ARG = { type: 'string', description: 'The radiator\'s name as listed by list_radiators (a unique part of it is enough), or "all" for every radiator.' };
export const TOOLS = [
  {
    name: 'list_radiators',
    title: 'List the radiators',
    description: 'List the Sonoff radiator valves (TRVs) in the home: for each, the room temperature it measures, its target temperature, its mode (following its schedule, manual, or off), whether its valve is open and heating, its battery and whether it is online. Temperatures are in °C.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'set_radiator_temperature',
    title: 'Set a radiator\'s temperature',
    description: 'Set the target temperature of one radiator, or of all of them, in °C (4 to 35, in steps of 0.5). This puts the radiator in manual mode: it stops following its own schedule until set_radiator_mode puts it back on "schedule". Tell the user that when it matters. The boiler still has to be on for the room to warm up.',
    inputSchema: {
      type: 'object',
      properties: { radiator: RADIATOR_ARG, temperature: { type: 'number', minimum: MIN_C, maximum: MAX_C, description: 'Target temperature in °C.' } },
      required: ['radiator', 'temperature'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'set_radiator_mode',
    title: 'Set a radiator\'s mode',
    description: 'Set the mode of one radiator, or of all of them. "schedule": follow the schedule set in the eWeLink app. "manual": hold its manual target temperature. "off": keep the valve shut except to stop the room getting very cold (its frost temperature, usually 7°C).',
    inputSchema: {
      type: 'object',
      properties: { radiator: RADIATOR_ARG, mode: { type: 'string', enum: ['schedule', 'manual', 'off'] } },
      required: ['radiator', 'mode'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];
const INSTRUCTIONS = 'These tools control the Sonoff TRVZB radiator valves in the user\'s home, through their eWeLink account. Temperatures are °C. '
  + 'Call list_radiators first to see the radiators\' names. Setting a temperature switches that radiator to manual mode until it is set back to "schedule". '
  + 'A radiator only gets warm while the boiler is heating.';

const MODE_WORDS = { schedule: 'back on its schedule', manual: 'on manual (holding its manual temperature)', off: 'off' };

// ---------- The worker ----------
/** The worker. `fetch` and `gap` can be swapped in tests (the panel's browser tests run it against a fake eWeLink). */
export function makeRelay({ fetch: http = (...a) => fetch(...a), gap = GAP } = {}) {
  let cached = null; // { at, list, others }: eWeLink's last answer, shared by the panel and Claude for LIST_FRESH

  const missing = (env) => [
    ...['EWELINK_APP_ID', 'EWELINK_APP_SECRET', 'ACCESS_KEY'].filter((k) => !env[k]),
    ...(env.TOKENS?.get ? [] : ['TOKENS (KV namespace binding)']),
  ];

  const loadTokens = async (env) => env.TOKENS.get('ewelink', 'json');
  const saveTokens = (env, t) => env.TOKENS.put('ewelink', JSON.stringify(t));

  async function signedPost(env, region, path, bodyObj) {
    const body = JSON.stringify(bodyObj); // signed exactly as sent
    const res = await http(`${apiHost(region)}${path}`, {
      method: 'POST', body,
      headers: { 'Content-Type': 'application/json', 'X-CK-Appid': env.EWELINK_APP_ID, 'X-CK-Nonce': nonce(), Authorization: `Sign ${await sign(env.EWELINK_APP_SECRET, body)}` },
    });
    const j = await readJson(res);
    if (j.error !== 0) throw new EwelinkError(j.error, j.msg);
    return j.data || {};
  }

  async function renew(env, t) {
    if (t.rtExpires <= Date.now()) throw new Problem(503, 'The eWeLink sign-in ran out (nothing renewed it for 60 days). Open the relay\'s setup page and press Connect eWeLink again.');
    let d;
    try {
      d = await signedPost(env, t.region, '/v2/user/refresh', { rt: t.rt });
    } catch (e) {
      // Another request (the panel, Claude or the daily trigger) may have renewed it a moment ago: use that.
      const latest = await loadTokens(env);
      if (latest?.at && latest.rt !== t.rt) return latest;
      throw e;
    }
    if (!d.at || !d.rt) throw new Problem(502, 'eWeLink didn\'t send a new sign-in when asked to renew it.');
    const now = Date.now();
    const next = { ...t, at: d.at, rt: d.rt, atExpires: now + AT_LIFE, rtExpires: now + RT_LIFE, renewed: now };
    await saveTokens(env, next);
    return next;
  }

  async function session(env, { force = false } = {}) {
    const t = await loadTokens(env);
    if (!t?.at) throw new Problem(503, 'Not connected to eWeLink yet. Open the relay\'s setup page and press Connect eWeLink.');
    return force || t.atExpires - Date.now() < RENEW_BEFORE ? renew(env, t) : t;
  }

  /** A call to eWeLink with the sign-in; renews it once if eWeLink says it has expired. */
  async function call(env, method, path, { query, body } = {}) {
    const send = async (t) => {
      const url = new URL(apiHost(t.region) + path);
      for (const [k, v] of Object.entries(query || {})) if (v != null) url.searchParams.set(k, String(v));
      const res = await http(url, {
        method,
        headers: { Authorization: `Bearer ${t.at}`, 'X-CK-Appid': env.EWELINK_APP_ID, 'X-CK-Nonce': nonce(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      return readJson(res);
    };
    let j = await send(await session(env));
    if (j.error === 401 || j.error === 402) j = await send(await session(env, { force: true }));
    if (j.error !== 0) throw new EwelinkError(j.error, j.msg);
    return j.data || {};
  }

  /** Every radiator valve on the account (eWeLink's answer is reused for LIST_FRESH). */
  async function radiators(env, { fresh = false } = {}) {
    if (!fresh && cached && Date.now() - cached.at < LIST_FRESH) return cached.list;
    const seen = new Map();
    let begin = -9999999;
    for (let n = 0; n < 10; n++) {
      const d = await call(env, 'GET', '/v2/device/thing', { query: { num: 30, beginIndex: begin, lang: 'en' } });
      const batch = d.thingList || [];
      const before = seen.size;
      for (const t of batch) if (t.itemData?.deviceid) seen.set(t.itemData.deviceid, t);
      if (!batch.length || seen.size === before || seen.size >= (d.total ?? 0)) break;
      begin = batch[batch.length - 1].index;
    }
    const all = [...seen.values()];
    const list = all.filter(isRadiator).map((t) => parseRadiator(t.itemData)).sort((a, b) => a.name.localeCompare(b.name, 'en-GB'));
    cached = { at: Date.now(), list, others: all.filter((t) => !isRadiator(t)).map((t) => ({ name: t.itemData?.name || t.itemData?.deviceid || '?', uiid: t.itemData?.extra?.uiid ?? '?' })) };
    return list;
  }

  /** Change one radiator or several (one at a time, as eWeLink asks). */
  async function change(env, who, wanted) {
    const { params, c } = changeFor(wanted);
    const targets = pick(await radiators(env), who);
    const done = [], failed = [];
    for (const [i, r] of targets.entries()) {
      if (i) await sleep(gap);
      try {
        await call(env, 'POST', '/v2/device/thing/status', { body: { type: 1, id: r.id, params } });
        applyChange(r, params);
        done.push(r.name);
      } catch (e) {
        if (e instanceof Problem && e.status === 503) throw e; // not signed in: nothing else will work either
        failed.push({ name: r.name, error: e.message });
      }
    }
    return { done, failed, c, mode: wanted.temperature != null && wanted.temperature !== '' ? 'manual' : wanted.mode };
  }

  // --- MCP (Streamable HTTP, without sessions: every call stands alone) ---
  async function tool(env, name, args) {
    if (name === 'list_radiators') {
      const list = await radiators(env);
      if (!list.length) return 'eWeLink didn\'t list any radiator valves on this account. (A free eWeLink developer app may not be allowed to see them: the relay\'s setup page shows what eWeLink did list.)';
      return list.map(describe).join('\n');
    }
    if (name === 'set_radiator_temperature' || name === 'set_radiator_mode') {
      const wanted = name === 'set_radiator_temperature' ? { temperature: args.temperature } : { mode: args.mode };
      const r = await change(env, args.radiator, wanted);
      const what = r.c != null ? `to ${fmt(r.c)}°C (manual mode: it won't follow its schedule until it's set back to schedule)` : MODE_WORDS[r.mode];
      const lines = [];
      if (r.done.length) lines.push(`Set ${r.done.join(', ')} ${what}.`);
      for (const f of r.failed) lines.push(`${f.name}: not changed. ${f.error}`);
      return { text: lines.join('\n'), isError: !r.done.length };
    }
    return null;
  }

  async function rpc(env, m) {
    const reply = (result) => ({ jsonrpc: '2.0', id: m.id, result });
    const fail = (code, message) => ({ jsonrpc: '2.0', id: m?.id ?? null, error: { code, message } });
    if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return fail(-32600, 'Invalid request');
    if (m.id === undefined || m.id === null) return null; // a notification (e.g. notifications/initialized): nothing to answer
    switch (m.method) {
      case 'initialize': {
        const asked = m.params?.protocolVersion;
        return reply({
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[1],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'home-radiators', title: 'Home radiators', version: VERSION },
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping': return reply({});
      case 'tools/list': return reply({ tools: TOOLS });
      case 'tools/call': {
        const name = m.params?.name;
        if (!TOOLS.some((t) => t.name === name)) return fail(-32602, `Unknown tool: ${name}`);
        try {
          const out = await tool(env, name, m.params?.arguments || {});
          const { text, isError = false } = typeof out === 'string' ? { text: out } : out;
          return reply({ content: [{ type: 'text', text }], isError });
        } catch (e) {
          return reply({ content: [{ type: 'text', text: e.message || String(e) }], isError: true });
        }
      }
      default: return fail(-32601, `Method not found: ${m.method}`);
    }
  }

  async function mcp(req, env) {
    if (req.method !== 'POST') return new Response('This address takes MCP requests (POST) from Claude.', { status: 405, headers: { Allow: 'POST' } });
    let msg;
    try { msg = await req.json(); } catch { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400); }
    const batch = Array.isArray(msg);
    const out = [];
    for (const m of batch ? msg : [msg]) { const r = await rpc(env, m); if (r) out.push(r); }
    if (!out.length) return new Response(null, { status: 202 });
    return json(batch ? out : out[0]);
  }

  // --- The panel ---
  const cors = { 'Access-Control-Allow-Origin': PANEL, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type, x-access-key', 'Access-Control-Max-Age': '86400', Vary: 'Origin' };

  async function panel(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!same(req.headers.get('X-Access-Key'), env.ACCESS_KEY)) return json({ error: 'The relay refused the access key. Check it in Settings → Radiators.' }, 401, cors);
    try {
      if (req.method === 'GET') {
        const list = await radiators(env, { fresh: new URL(req.url).searchParams.has('fresh') });
        return json({ radiators: list, at: cached?.at ?? Date.now() }, 200, cors);
      }
      if (req.method === 'POST') {
        let body;
        try { body = await req.json(); } catch { throw new Problem(400, 'The request wasn\'t JSON.'); }
        const r = await change(env, body?.radiator, { temperature: body?.temperature, mode: body?.mode });
        if (!r.done.length) throw new Problem(502, r.failed[0]?.error || 'Nothing was changed.');
        return json({ done: r.done, failed: r.failed, radiators: cached?.list ?? [], at: cached?.at ?? Date.now() }, 200, cors);
      }
      return json({ error: 'Not allowed' }, 405, cors);
    } catch (e) {
      return json({ error: e.message || String(e) }, e.status || 500, cors);
    }
  }

  // --- Connecting eWeLink (a page for you, in a browser) ---
  async function state(env) {
    const ts = String(Date.now());
    return `${ts}.${(await sign(env.ACCESS_KEY, `state:${ts}`)).replace(/[^A-Za-z0-9]/g, '').slice(0, 24)}`;
  }
  async function stateOk(env, s) {
    const [ts, mac] = String(s || '').split('.');
    if (!/^\d{13}$/.test(ts || '') || Date.now() - Number(ts) > STATE_LIFE || Number(ts) > Date.now() + 60e3) return false;
    return same(mac, (await sign(env.ACCESS_KEY, `state:${ts}`)).replace(/[^A-Za-z0-9]/g, '').slice(0, 24));
  }

  /** eWeLink's sign-in page for your app. Its signature can't contain + or / (the page reads the address as it is). */
  async function loginUrl(env, redirectUrl) {
    let seq = Date.now(), sig = '';
    for (let i = 0; i < 300; i++, seq++) {
      sig = await sign(env.EWELINK_APP_SECRET, `${env.EWELINK_APP_ID}_${seq}`);
      if (!/[+/]/.test(sig)) break;
    }
    const q = [['clientId', env.EWELINK_APP_ID], ['seq', seq], ['authorization', sig], ['redirectUrl', redirectUrl],
      ['grantType', 'authorization_code'], ['state', await state(env)], ['nonce', nonce()], ['showQRCode', 'false']];
    return `${OAUTH_PAGE}?${q.map(([k, v]) => `${k}=${v}`).join('&')}`;
  }

  function radiatorTable(list) {
    if (!list.length) return '';
    const rows = list.map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(fmt(r.tempC))}°</td><td>${esc(fmt(r.targetC))}°</td><td>${esc(r.mode)}${r.heating ? ' · heating' : ''}</td><td>${r.battery != null ? `${esc(r.battery)}%` : ''}</td><td>${r.online ? '' : '<span class="bad">offline</span>'}</td></tr>`).join('');
    return `<table><tr><th>Radiator</th><th>Now</th><th>Target</th><th>Mode</th><th>Battery</th><th></th></tr>${rows}</table>`;
  }

  function othersNote() {
    const others = cached?.others || [];
    return others.length
      ? `<p class="muted">eWeLink did list: ${others.map((o) => `${esc(o.name)} (type ${esc(o.uiid)})`).join(', ')}. If your radiators aren't here at all, your free developer app probably isn't allowed to see them: see docs/radiators.md.</p>`
      : '<p class="muted">eWeLink didn\'t list any devices at all for this app. If you have radiators in the app, your free developer app probably isn\'t allowed to see them: see docs/radiators.md.</p>';
  }

  async function setup(req, env, origin, key) {
    const gaps = missing(env);
    if (gaps.length) {
      return page('Radiators relay', `<h1>Radiators relay</h1><p class="bad">Not set up yet. Missing: ${gaps.map((g) => `<code>${esc(g)}</code>`).join(', ')}.</p><p>See docs/radiators.md, step 3.</p>`);
    }
    if (!same(key, env.ACCESS_KEY)) return new Response('Not found', { status: 404 });
    const t = await loadTokens(env);
    let status, list = '';
    if (!t?.at) {
      status = '<p>eWeLink: <b>not connected yet</b>.</p>';
    } else {
      status = `<p>eWeLink: <span class="ok"><b>connected</b></span> (region ${esc(t.region)}). The sign-in renews itself; it was last renewed ${esc(new Date(t.renewed || 0).toUTCString())}.</p>`;
      try {
        const rads = await radiators(env, { fresh: true });
        list = rads.length ? `<h2>Radiators eWeLink lists</h2>${radiatorTable(rads)}` : `<h2>No radiators found</h2>${othersNote()}`;
      } catch (e) {
        list = `<p class="bad">${esc(e.message)}</p>`;
      }
    }
    return page('Radiators relay', `<h1>Radiators relay</h1>${status}
<p><a class="btn" href="/login?key=${encodeURIComponent(key)}">${t?.at ? 'Connect eWeLink again' : 'Connect eWeLink'}</a></p>
${list}
<h2>Addresses</h2>
<p>In your eWeLink developer app, the <b>Redirect URL</b> must be exactly:<br><code>${esc(origin)}/callback</code></p>
<p>On the panel (⚙ → Radiators): relay address <code>${esc(origin)}</code> and your access key.</p>
<p>For Claude (a custom connector), the address is:<br><code>${esc(origin)}/mcp/${esc(key)}</code><br><span class="muted">It contains your access key, so keep it as private as a password.</span></p>`);
  }

  async function callback(req, env, origin) {
    const q = new URL(req.url).searchParams;
    if (!(await stateOk(env, q.get('state')))) {
      return page('Radiators relay', '<h1>That sign-in link has expired</h1><p>Go back to the relay\'s setup page and press Connect eWeLink again.</p>', 400);
    }
    const region = q.get('region');
    if (!REGIONS.includes(region) || !q.get('code')) return page('Radiators relay', '<h1>eWeLink didn\'t send a sign-in</h1><p>Try Connect eWeLink again.</p>', 400);
    try {
      const d = await signedPost(env, region, '/v2/user/oauth/token', { code: q.get('code'), redirectUrl: `${origin}/callback`, grantType: 'authorization_code' });
      if (!d.accessToken || !d.refreshToken) throw new Problem(502, 'eWeLink didn\'t send the sign-in.');
      const now = Date.now();
      await saveTokens(env, { at: d.accessToken, rt: d.refreshToken, atExpires: d.atExpiredTime || now + AT_LIFE, rtExpires: d.rtExpiredTime || now + RT_LIFE, region, renewed: now });
    } catch (e) {
      return page('Radiators relay', `<h1>Couldn't connect eWeLink</h1><p class="bad">${esc(e.message)}</p><p>The code from eWeLink only lasts 30 seconds: try Connect eWeLink again.</p>`, 502);
    }
    let found;
    try {
      const rads = await radiators(env, { fresh: true });
      found = rads.length ? `<p>Found ${rads.length} radiator${rads.length === 1 ? '' : 's'}:</p>${radiatorTable(rads)}` : `<p class="bad">But eWeLink didn't list any radiator valves.</p>${othersNote()}`;
    } catch (e) {
      found = `<p class="bad">Connected, but listing the radiators failed: ${esc(e.message)}</p>`;
    }
    return page('Radiators relay', `<h1 class="ok">Connected to eWeLink</h1>${found}<p>You can close this page. The panel and Claude can use the radiators now.</p>`);
  }

  return {
    async fetch(req, env) {
      const url = new URL(req.url);
      const origin = url.origin;
      const path = url.pathname.replace(/\/+$/, '') || '/';
      if (path === '/radiators') {
        const from = req.headers.get('Origin');
        if (from && from !== PANEL) return new Response('Not allowed', { status: 403 });
        if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
        if (missing(env).length) return json({ error: `The relay isn't set up yet (missing ${missing(env).join(', ')}): see docs/radiators.md.` }, 503, cors);
        return panel(req, env);
      }
      if (path.startsWith('/mcp/')) {
        let key = '';
        try { key = decodeURIComponent(path.slice(5)); } catch { /* a malformed address: refused below */ }
        if (missing(env).length || !same(key, env.ACCESS_KEY)) return new Response('Not found', { status: 404 });
        return mcp(req, env);
      }
      if (req.method !== 'GET') return new Response('Not found', { status: 404 });
      if (path === '/setup') return setup(req, env, origin, url.searchParams.get('key'));
      if (path === '/login') {
        if (missing(env).length || !same(url.searchParams.get('key'), env.ACCESS_KEY)) return new Response('Not found', { status: 404 });
        return Response.redirect(await loginUrl(env, `${origin}/callback`), 302);
      }
      if (path === '/callback') {
        if (missing(env).length) return new Response('Not found', { status: 404 });
        return callback(req, env, origin);
      }
      if (path === '/') return page('Radiators relay', '<h1>Radiators relay</h1><p>Running. Open <code>/setup?key=</code> followed by your access key to connect eWeLink and see the radiators.</p>');
      return new Response('Not found', { status: 404 });
    },

    /** The daily Cron Trigger: renew the sign-in before it can run out, even if nothing used it for weeks. */
    async scheduled(event, env, ctx) {
      const job = (async () => {
        if (missing(env).length) return;
        const t = await loadTokens(env);
        if (t?.at && t.atExpires - Date.now() < CRON_RENEW_BEFORE) await renew(env, t);
      })();
      ctx?.waitUntil?.(job);
      return job;
    },
  };
}

export default makeRelay();
