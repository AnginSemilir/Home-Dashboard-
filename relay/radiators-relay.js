// SPDX-License-Identifier: AGPL-3.0-only
// The radiators relay: a Cloudflare Worker between your Sonoff TRVZB radiator valves (in the eWeLink app)
// and the two things that use them:
//   • the panel's Heating screen: /radiators, only from the panel's page and only with your access key;
//   • Claude, as a custom connector: /mcp/<access key>, with tools to list the radiators, set a temperature or a
//     mode, boost a room for a while, and read or change the valves' weekly schedules.
// It signs in to eWeLink through your own free developer app (OAuth), keeps that sign-in in a KV namespace and
// renews it by itself. Optionally it also signs in to your Nest (Google's Smart Device Management API) and lets the
// radiators run the boiler: every 2 minutes, while any radiator is heating it turns the Nest up so the boiler fires,
// and once none is, back down. A boost (a temperature for a while) is ended by the same trigger, so it ends even if
// the panel is off; so is a temporary schedule, and the usual one put back. It stores the two sign-ins, that rule's last decision, the boosts and temporary schedules under way, and how long each
// room heated each day for the last two months (what the panel's costs are worked out from), the latest gas and
// electricity readings the panel shares, for your phone to show, and a year of half-hourly room temperatures, for
// working out how well the house holds its heat.
// Setup: docs/radiators.md. Tests: web/test/unit/radiators-relay.test.js.
//
// It can deploy itself from GitHub (relay/wrangler.jsonc; docs/radiators.md, "Updating the relay"). By hand: Cloudflare
// dashboard → Workers & Pages → Create → Create Worker → Edit code, paste this whole file, Deploy.
// Then, on the worker (docs/radiators.md has every click):
//   Settings → Variables and Secrets, each as a *Secret*:
//     EWELINK_APP_ID, EWELINK_APP_SECRET   your app's APPID and APP SECRET from dev.ewelink.cc
//     ACCESS_KEY                           a long random password you make up (the panel and Claude's address use it)
//   Bindings → KV namespace, variable name TOKENS (where the sign-ins are kept)
//   Settings → Trigger events → Cron: */2 * * * *  (every 2 minutes: runs the boiler rule, ends boosts, and
//     renews the eWeLink sign-in even if nothing uses it for weeks)
// To let the radiators run the boiler through your Nest, also these Secrets (docs/radiators.md, "The boiler"):
//     GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET   the panel's Google OAuth client (docs/google.md)
//     NEST_PROJECT_ID                          the panel's Device Access project ID
//   and, if you like, these Text variables: BOILER_ON_C (default 25), BOILER_OFF_C (14), BOILER_FALLBACK_C (18),
//     BOILER_CALLERS (radiator names, with commas, allowed to start the boiler; default: all of them), and
//     HOME_TZ (your time zone, for the daily figures; default Europe/London).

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
const MIN_C = 4, MAX_C = 35; // (not exported: Cloudflare only takes functions and objects)
const VERSION = '1.9.0';
const TIMEOUT = 15e3; // give up on eWeLink or Google after this long, rather than hang
const HEARTBEAT = 10 * 60e3; // save that the boiler rule ran at least this often (144 KV writes a day, of 1,000)
const BOOST_MIN = 5, BOOST_MAX = 90 * 24 * 60; // minutes a boost can last
const AWAY_FROM = 24 * 60; // some rooms held for this long or more aren't in use (all of them: the house is empty)
const ENERGY_MAX = 64 * 1024; // characters of gas and electricity readings the panel can share with your phone
const PLAN_MAX = 48 * 1024; // characters of floor plan
const HALF_HOUR = 30 * 60e3;
const TRACE = 48; // half hours of temperatures and heating kept for the panel's charts: a day
const ARCHIVE_EVERY = 12; // half hours between saving them to the long history: 4 KV writes a day
const HISTORY_LIFE = 400 * DAY / 1000; // seconds each month of it is kept
const HISTORY_DAYS = 14; // the most Claude can read at once (the free plan allows little working time)
const LOG_DAYS = 62; // days of heating minutes kept: this month and last
const STALE = 30 * 60e3; // …so that if it hasn't for this long, the timer has stopped, and the panel says so

// The boiler, through the Nest.
const SDM = 'https://smartdevicemanagement.googleapis.com/v1';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const SCOPE_SDM = 'https://www.googleapis.com/auth/sdm.service';
export const BOILER = {
  onC: 25, // the Nest's target while a radiator wants heat: well above the room, so the Nest calls for heat
  offC: 14, // …and while none does. The Nest still keeps its own room above this, so it's also the backup; low enough that
  // it doesn't fire the boiler by itself on a cold night, with every valve shut
  fallbackC: 18, // when the radiators can't be read for `fallbackAfter`, or the rule is turned off: a plain thermostat
  minOn: 4 * 60e3, // once on, the boiler stays on at least this long…
  minOff: 4 * 60e3, // …and once off, off this long, so it doesn't flick on and off
  fallbackAfter: 15 * 60e3,
};

/** The boiler rule's settings: the defaults above, or the worker's BOILER_* variables. */
export function boilerConfig(env = {}) {
  const c = (v, d) => {
    const x = Number(v);
    return v != null && v !== '' && Number.isFinite(x) && x >= 5 && x <= 32 ? x : d;
  };
  return {
    ...BOILER,
    onC: c(env.BOILER_ON_C, BOILER.onC),
    offC: c(env.BOILER_OFF_C, BOILER.offC),
    fallbackC: c(env.BOILER_FALLBACK_C, BOILER.fallbackC),
    callers: String(env.BOILER_CALLERS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),
  };
}

const andList = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/**
 * The boiler rule: what to do now. `list` is the radiators (null when they couldn't be read), `st` what was
 * decided last time. Returns the new state, and the Nest target to set (null: leave the Nest as it is).
 */
export function decide(list, st, cfg, now = Date.now()) {
  const s = { enabled: false, calling: false, since: 0, failSince: 0, fallback: false, demand: [], ...st };
  if (!s.enabled) return { state: s, target: null };
  const callers = (list || []).filter((r) => !cfg.callers.length || cfg.callers.includes(r.name.toLowerCase()));
  if (!callers.some((r) => r.online)) {
    // The radiators can't be read, or all are offline (the Zigbee bridge is down): nobody could ask for heat, which
    // is not the same as nobody wanting it. For a while, carry on as before; then the Nest becomes a plain thermostat.
    const failSince = s.failSince || now;
    const fallback = now - failSince >= cfg.fallbackAfter;
    const state = { ...s, failSince, fallback };
    if (fallback) Object.assign(state, { calling: false, demand: [], since: s.fallback ? s.since : now });
    return { state, target: fallback ? cfg.fallbackC : null };
  }
  const demand = callers.filter((r) => r.online && r.heating).map((r) => r.name);
  let calling = demand.length > 0;
  const held = !s.fallback && calling !== s.calling && s.since && now - s.since < (s.calling ? cfg.minOn : cfg.minOff);
  if (held) calling = s.calling;
  const changed = calling !== s.calling || s.fallback;
  return { state: { ...s, calling, demand, held: !!held, since: changed ? now : s.since, failSince: 0, fallback: false }, target: calling ? cfg.onC : cfg.offC };
}

// ---------- How long each room heats ----------
const dayFmt = new Map();
/** The local calendar date of an instant, e.g. "2026-12-23". */
export function localDay(ms, tz = 'Europe/London') {
  if (!dayFmt.has(tz)) dayFmt.set(tz, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }));
  return dayFmt.get(tz).format(new Date(ms));
}

/**
 * Bring the heating log up to `now`. `log`: { at, on: ids heating since then (valve open and boiler running), boiler,
 * days: { date: { boiler: minutes, rooms: { id: minutes } } }, trace: { slot, t: { id: [°C × 10] }, h: { id: [minutes] },
 * b: [boiler minutes, as the rule asked], f: [minutes the Nest really ran it], n: [the Nest's own room, °C × 10] },
 * fire: whether the Nest was running it (null: not known), kept: the first half hour not yet in the long history }.
 * `nest`: { firing, c } as the Nest says now; left out when it wasn't asked.
 * It is saved whenever a room starts or stops (and every 10 minutes), so what was heating since `at` is known exactly
 * without a write every run. A gap longer than two missed saves (the trigger stopped) isn't counted as heating.
 */
export function keepLog(log, list, calling, now = Date.now(), tz = 'Europe/London', nest = null) {
  const slotOf = (ms) => Math.floor(ms / HALF_HOUR);
  const old = log && typeof log === 'object' && log.at ? log : { at: now, on: [], boiler: false, days: {}, trace: null };
  const days = Object.fromEntries(Object.entries(old.days || {}).map(([k, d]) => [k, { boiler: d.boiler, rooms: { ...d.rooms } }]));
  // The chart's half hours: move along to this one, blank where nothing was recorded.
  const slot = slotOf(now), last = old.trace?.slot ?? slot;
  const shift = Math.max(0, slot - last);
  const along = (row, blank) => {
    const a = Array.from({ length: TRACE }, (_, i) => row?.[i] ?? blank);
    return shift >= TRACE ? Array(TRACE).fill(blank) : [...a.slice(shift), ...Array(shift).fill(blank)];
  };
  const t = {}, h = {};
  for (const id of Object.keys(old.trace?.t || {})) t[id] = along(old.trace.t[id], null);
  for (const id of Object.keys(old.trace?.h || {})) h[id] = along(old.trace.h[id], 0);
  const boil = along(old.trace?.b, null); // null: the rule wasn't running then
  boil[TRACE - 1] ??= 0;
  // What the Nest did, whoever asked: it also fires by itself when its own room gets cold.
  const fired = along(old.trace?.f, null), room = along(old.trace?.n, null);
  if (nest?.firing != null) fired[TRACE - 1] ??= 0;
  if (nest?.c != null) room[TRACE - 1] = Math.round(nest.c * 10);
  // What was heating since the last save, shared out over the half hours and days it covers.
  if (now > old.at && now - old.at <= 2.2 * HEARTBEAT && (old.boiler || old.on.length || old.fire)) {
    for (let from = old.at; from < now;) {
      const to = Math.min(now, (slotOf(from) + 1) * HALF_HOUR);
      const min = (to - from) / 60e3, key = localDay(from, tz), i = TRACE - 1 - (slot - slotOf(from));
      const d = (days[key] ??= { boiler: 0, rooms: {} });
      if (old.boiler) { d.boiler += min; if (i >= 0) boil[i] = (boil[i] ?? 0) + min; }
      if (old.fire && i >= 0) fired[i] = (fired[i] ?? 0) + min;
      for (const id of old.on) {
        d.rooms[id] = (d.rooms[id] || 0) + min;
        if (i >= 0) (h[id] ??= Array(TRACE).fill(0))[i] += min;
      }
      from = to;
    }
  }
  const tidy = (x) => Math.round(x * 10) / 10;
  for (const d of Object.values(days)) { d.boiler = tidy(d.boiler); for (const id of Object.keys(d.rooms)) d.rooms[id] = tidy(d.rooms[id]); }
  for (const row of [...Object.values(h), boil, fired]) row.forEach((x, i) => { if (x != null) row[i] = tidy(x); });
  for (const r of list || []) {
    if (r.tempC == null || !r.online) continue;
    (t[r.id] ??= Array(TRACE).fill(null))[TRACE - 1] = Math.round(r.tempC * 10);
  }
  days[localDay(now, tz)] ??= { boiler: 0, rooms: {} };
  const keep = Object.keys(days).sort().slice(-LOG_DAYS);
  return {
    at: now, boiler: !!calling, fire: nest?.firing ?? null,
    on: list ? (calling ? list.filter((r) => r.online && r.heating).map((r) => r.id).sort() : []) : (calling ? old.on : []),
    days: Object.fromEntries(keep.map((k) => [k, days[k]])),
    trace: { slot, t, h, b: boil, f: fired, n: room },
    ...(old.kept ? { kept: old.kept } : {}),
  };
}

// ---------- The long history: a KV value a month, history:2026-12 ----------
// { from: its first half hour, names: { id: name }, t: { id: [°C × 10] }, h: { id: [minutes] }, b: [boiler minutes], f, n: as in the log }
const monthOf = (slot) => new Date(slot * HALF_HOUR).toISOString().slice(0, 7);
const monthStart = (month) => Date.parse(`${month}-01T00:00:00Z`) / HALF_HOUR;

/** Copy the log's half hours from `from` up to (not including) `to` into a month's history. */
export function addHistory(month, old, log, names, from, to) {
  const start = monthStart(month), h = old?.from === start ? old : { from: start, names: {}, t: {}, h: {}, b: [] };
  const { slot, t, h: heat, b, f, n } = log.trace;
  const put = (row, s, v) => { while (row.length < s - start) row.push(null); row[s - start] = v; };
  Object.assign(h.names, names);
  for (let s = Math.max(from, start, slot - TRACE + 1); s < to && monthOf(s) === month; s++) {
    const i = TRACE - 1 - (slot - s);
    put(h.b, s, b?.[i] ?? null);
    put((h.f ??= []), s, f?.[i] ?? null);
    put((h.n ??= []), s, n?.[i] ?? null);
    for (const id of Object.keys(t)) { put((h.t[id] ??= []), s, t[id][i]); put((h.h[id] ??= []), s, b?.[i] == null ? null : heat[id]?.[i] ?? 0); }
  }
  return h;
}

/** The rule's state in a sentence (the setup page, the panel and Claude all show it). */
export function boilerWords(b, cfg = BOILER, now = Date.now()) {
  if (!b?.enabled) return 'Boiler rule off: the Nest runs the boiler by itself, like a normal thermostat.';
  if (b.ran && now - b.ran > STALE) return `The boiler rule hasn't run for ${Math.round((now - b.ran) / 60e3)} minutes, so the Nest is staying where it was. Check the relay's Cron Trigger on Cloudflare.`;
  if (b.problem) return b.problem;
  if (b.fallback) return `The radiators can't be read (or are all offline), so the Nest is a plain thermostat at ${fmt(cfg.fallbackC)}°C until they're back.`;
  if (b.failSince) return `The radiators couldn't be read just now, so the boiler stays ${b.calling ? 'on' : 'off'} for the moment. If it lasts 15 minutes, the Nest becomes a plain thermostat at ${fmt(cfg.fallbackC)}°C.`;
  if (b.calling) return b.demand?.length ? `Boiler on: ${andList(b.demand)} ${b.demand.length === 1 ? 'is' : 'are'} heating.` : 'Boiler on for a few more minutes (it runs at least 4 minutes at a time).';
  return b.held ? `Boiler off: ${andList(b.demand)} ${b.demand.length === 1 ? 'wants' : 'want'} heat, so it starts in a few minutes (it rests at least 4).` : 'Boiler off: no radiator needs heat.';
}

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
    name: String(d.name || '').trim() || String(d.deviceid),
    online: d.online !== false,
    tempC: tenths(p.temperature),
    targetC: tenths(p.curTargetTemp) ?? { manual: manualC, schedule: scheduleC, off: offC }[mode] ?? null,
    mode,
    heating: String(p.workState) === '1',
    battery,
    manualC, scheduleC, offC,
  };
}

// ---------- Schedules ----------
// The TRVZB keeps a schedule for each day of the week, as `mon`, `tues`… in its settings: a hex string of slots (six on
// the TRVZB), each a start time in minutes and a temperature in tenths, four hex digits apiece. Unused slots repeat the
// last one. "000000a001a400be…" is 00:00 16°, 07:00 19°… (From eWeLink's own cc.ewelink.smart.home.addon, UIID 7017.)
export const DAYS = ['mon', 'tues', 'wed', 'thur', 'fri', 'sat', 'sun'];
const DAY_WORDS = { mon: 'Mon', tues: 'Tue', wed: 'Wed', thur: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const DAY_ARG = { monday: 'mon', tuesday: 'tues', wednesday: 'wed', thursday: 'thur', friday: 'fri', saturday: 'sat', sunday: 'sun' };
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** One day's schedule → [{ at: minutes, c }], or null if it isn't one we understand (then it's never overwritten). */
export function parseDay(hex) {
  if (typeof hex !== 'string' || !/^([0-9a-f]{8}){1,12}$/i.test(hex)) return null;
  const out = [];
  for (let i = 0; i < hex.length; i += 8) {
    const at = parseInt(hex.slice(i, i + 4), 16), c = parseInt(hex.slice(i + 4, i + 8), 16) / 10;
    if (at >= 1440 || c < MIN_C || c > MAX_C || (out.length && at < out.at(-1).at)) return null;
    if (out.length && at === out.at(-1).at) out.pop(); // an unused slot repeats the one before
    out.push({ at, c });
  }
  if (out[0].at !== 0) return null;
  return out.filter((p, i) => !i || p.c !== out[i - 1].c);
}

/** [{ start: 'HH:MM', temperature }] → a day's hex string with `slots` slots. */
export function dayCode(periods, slots = 6) {
  if (!Array.isArray(periods) || !periods.length) throw new Problem(400, 'Give the day\'s periods, each with a start time and a temperature.');
  const list = periods.map((p) => {
    const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(p?.start ?? '').trim());
    if (!m) throw new Problem(400, `"${p?.start}" isn't a time from 00:00 to 23:59.`);
    const { c } = changeFor({ temperature: p.temperature ?? NaN });
    return { at: Number(m[1]) * 60 + Number(m[2]), c };
  }).sort((a, b) => a.at - b.at);
  if (list.some((p, i) => i && p.at === list[i - 1].at)) throw new Problem(400, 'Two periods start at the same time.');
  if (list[0].at !== 0) throw new Problem(400, 'The first period must start at 00:00 (the overnight temperature until the next one).');
  if (list.length > slots) throw new Problem(400, `The valve takes at most ${slots} periods a day.`);
  while (list.length < slots) list.push(list.at(-1));
  return list.map((p) => [p.at, Math.round(p.c * 10)].map((n) => n.toString(16).padStart(4, '0')).join('')).join('');
}

/** A whole or part week from the panel, { mon: [{ at: minutes, c }], … } → the same days as hex strings. */
export function weekCodes(week, slots = 6) {
  if (!week || typeof week !== 'object' || Array.isArray(week)) throw new Problem(400, 'Give the days to change, each with its periods.');
  const days = Object.keys(week);
  if (!days.length) throw new Problem(400, 'Give at least one day to change.');
  const out = {};
  for (const d of days) {
    if (!DAYS.includes(d)) throw new Problem(400, `"${d}" isn't a day.`);
    if (!Array.isArray(week[d])) throw new Problem(400, 'Give the day\'s periods, each with a start time and a temperature.');
    out[d] = dayCode(week[d].map((p) => {
      if (!Number.isInteger(p?.at) || p.at < 0 || p.at > 1439) throw new Problem(400, 'Each period starts at a minute from 0 to 1439.');
      return { start: hhmm(p.at), temperature: p.c };
    }), slots);
  }
  return out;
}

/** Which days: "all", "weekdays", "weekend", or a list of day names. */
function daysFor(days) {
  const wanted = (Array.isArray(days) ? days : [days]).map((d) => String(d ?? '').trim().toLowerCase());
  const out = new Set();
  for (const d of wanted) {
    const set = d === 'all' ? DAYS : d === 'weekdays' ? DAYS.slice(0, 5) : d === 'weekend' ? DAYS.slice(5) : DAY_ARG[d] ? [DAY_ARG[d]] : null;
    if (!set) throw new Problem(400, `"${d}" isn't a day. Use all, weekdays, weekend, or day names such as monday.`);
    set.forEach((x) => out.add(x));
  }
  return DAYS.filter((d) => out.has(d));
}

/** A week in words, with days that match grouped: "Mon, Tue: 00:00 16°, 06:00 21°, 20:00 16°. Sat…". */
export function weekWords(week) {
  const groups = new Map();
  for (const d of DAYS) {
    const p = parseDay(week?.[d]);
    const words = p ? p.map((x) => `${hhmm(x.at)} ${fmt(x.c)}°`).join(', ') : 'not known';
    groups.set(words, [...(groups.get(words) || []), DAY_WORDS[d]]);
  }
  return [...groups].map(([words, ds]) => `${ds.length === 7 ? 'Every day' : ds.join(', ')}: ${words}`).join('. ');
}

const isRadiator = (t) => (t.itemType === 1 || t.itemType === 2) && t.itemData
  && (TRV_UIIDS.has(Number(t.itemData.extra?.uiid)) || ('manTargetTemp' in (t.itemData.params || {}) && 'workMode' in (t.itemData.params || {})));

const fmt = (c) => (c == null ? '?' : Number.isInteger(c) ? String(c) : c.toFixed(1));

/** How long a boost has left: "40 minutes", "2 hours", "3 days". */
export function leftWords(ms) {
  const m = Math.max(1, Math.round(ms / 60e3));
  if (m < 100) return `${m} minute${m === 1 ? '' : 's'}`;
  const hrs = Math.round(m / 60);
  return hrs < 48 ? `${hrs} hours` : `${Math.round(hrs / 24)} days`;
}

/** One line about a radiator, for Claude. */
export function describe(r) {
  const parts = [r.tempC != null ? `${fmt(r.tempC)}°C now` : 'room temperature not known'];
  if (r.mode === 'off') parts.push(`off (only keeps the room above ${fmt(r.offC ?? r.targetC)}°C)`);
  else parts.push(`target ${fmt(r.targetC)}°C (${r.mode === 'schedule' ? 'following its schedule' : r.mode === 'manual' ? 'manual: not following its schedule' : 'mode not known'})`);
  if (r.boost?.away) parts.push('not in use');
  if (r.boost) parts.push(`for ${leftWords(r.boost.leftMs)} more, then ${r.boost.then ? `${fmt(r.boost.then.c)}°C while it isn't in use` : r.boost.back === 'schedule' ? 'back on its schedule' : r.boost.back === 'off' ? 'off again' : 'back to what it was'}`);
  parts.push(r.heating ? 'valve open, heating' : 'not heating');
  if (r.temp) parts.push(`on a temporary schedule for ${leftWords(r.temp.leftMs)} more, then its usual one`);
  if (r.battery != null) parts.push(`battery ${r.battery}%`);
  if (!r.online) parts.push('OFFLINE in eWeLink');
  return `${r.name}: ${parts.join(', ')}`;
}

/** Which radiators `who` means: an exact name or ID, a unique part of a name, or "all". */
export function pick(list, who) {
  if (Array.isArray(who)) { // the panel names several by ID
    if (!who.length) throw new Problem(400, 'Say which radiator (its name, or "all").');
    const all = who.flatMap((w) => pick(list, w));
    return list.filter((r) => all.includes(r));
  }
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
// The parts of a floor plan: a shape's corners, four numbers (a line or a box), and a list of those.
const LINE_ARG = { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4 };
const LINES_ARG = { type: 'array', items: LINE_ARG, maxItems: 60 };
const SHAPE_ARG = { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, minItems: 3, maxItems: 60 };

export const TOOLS = [
  {
    name: 'list_radiators',
    title: 'List the radiators',
    description: 'List the Sonoff radiator valves (TRVs) in the home: for each, the room temperature it measures, its target temperature, its mode (following its schedule, manual, or off), whether its valve is open and heating, its battery and whether it is online. Also says whether the boiler is on, when the radiators run it. Temperatures are in °C.',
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
  {
    name: 'boost_radiator',
    title: 'Change a radiator for a while',
    description: 'Hold one radiator, or all of them, at a temperature for a while, then put it back to what it was doing (usually its schedule) by itself. Use it for "warm the living room for an hour" or "turn everything down until tomorrow". For a room nobody will use for days or weeks, give a low temperature (12°C, say) and the whole time: a shorter boost during that time goes back to it. minutes 0 ends a boost now.',
    inputSchema: {
      type: 'object',
      properties: {
        radiator: RADIATOR_ARG,
        temperature: { type: 'number', minimum: MIN_C, maximum: MAX_C, description: 'Target in °C, in steps of 0.5. Not needed to end a boost.' },
        minutes: { type: 'integer', minimum: 0, maximum: BOOST_MAX, description: 'How long, in minutes (5 or more). 0 ends a boost now.' },
      },
      required: ['radiator', 'minutes'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'get_radiator_schedule',
    title: 'Read a radiator\'s schedule',
    description: 'Read the weekly schedule kept on one radiator valve, or on all of them: for each day, the times when the target temperature changes. Read it before changing it.',
    inputSchema: { type: 'object', properties: { radiator: RADIATOR_ARG }, required: ['radiator'], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_heating_history',
    title: 'Read the heating history',
    description: `Read what the house has been doing, for working out how well it holds its heat: every half hour, each room's temperature and how long its radiator heated, how long the boiler ran, and the weather outside; then each day's gas and electricity from the meters. CSV, up to ${HISTORY_DAYS} days at a time, going back up to a year. It is long: save it to a file and compute from that.`,
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 1, maximum: HISTORY_DAYS, description: 'How many days (default 7).' },
        until: { type: 'string', description: 'The last day, YYYY-MM-DD. Default: today, up to now.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_floor_plan',
    title: 'Read the floor plan',
    description: 'Read the floor plan that the phone app and the wall panel draw their heat map on, as JSON, in the form set_floor_plan takes. Read it before changing part of it, such as where a radiator is.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'set_floor_plan',
    title: 'Set the floor plan',
    description: 'Give the home\'s floor plan, so the phone app and the wall panel can show the rooms as a heat map, where tapping a room opens its radiator. It replaces the whole plan (an empty list of floors removes it), and stays in the user\'s own relay. Trace it from the picture the user gives: '
      + 'coordinates are in any unit, the same for every floor (the picture\'s pixels are fine), x to the right and y down. Shapes are lists of [x, y] corners. A room\'s shape is its floor, inside its walls: the outline, filled with the wall colour, shows between rooms. Give the ground floor first.',
    inputSchema: {
      type: 'object',
      properties: {
        plan: {
          type: 'object', required: ['floors'], additionalProperties: false,
          properties: {
            floors: {
              type: 'array', maxItems: 4,
              items: {
                type: 'object', required: ['name', 'outline', 'rooms'], additionalProperties: false,
                properties: {
                  name: { type: 'string', description: 'Such as "Ground floor".' },
                  outline: { ...SHAPE_ARG, description: 'Outside of the outer walls.' },
                  rooms: {
                    type: 'array', minItems: 1, maxItems: 24,
                    items: {
                      type: 'object', required: ['shape'], additionalProperties: false,
                      properties: {
                        radiator: { type: 'string', description: 'Its radiator, as list_radiators names it. Leave out for a room without a smart valve.' },
                        name: { type: 'string', description: 'A short label. Default: the radiator\'s own name.' },
                        shape: SHAPE_ARG,
                        box: { ...LINE_ARG, description: '[x, y, width, height]: the clear part of the room, where its label goes. Default: all of it.' },
                        heater: { ...LINE_ARG, description: '[x1, y1, x2, y2]: where the radiator is, as a line just inside the wall.' },
                        open_to: { type: 'object', required: ['radiator', 'line'], additionalProperties: false, properties: { radiator: { type: 'string' }, line: LINE_ARG }, description: 'For a room open to another without a door: that room\'s radiator, and the line [x1, y1, x2, y2] where they meet (their shapes should touch there).' },
                      },
                    },
                  },
                  walls: { ...LINES_ARG, description: '[x, y, width, height] of anything solid inside a room\'s shape, such as a chimney breast.' },
                  windows: { ...LINES_ARG, description: '[x1, y1, x2, y2], along the middle of the wall.' },
                  doors: { ...LINES_ARG, description: '[x1, y1, x2, y2] of each doorway, along the middle of the wall.' },
                  stairs: { ...LINES_ARG, description: '[x, y, width, height] of each flight.' },
                },
              },
            },
          },
        },
      },
      required: ['plan'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'set_radiator_schedule',
    title: 'Change a radiator\'s schedule',
    description: 'Replace the schedule of one radiator valve (or all of them) for the days given; other days stay as they are. Call get_radiator_schedule first, and keep every period the user did not ask to change. '
      + 'Give the whole day: the first period must start at 00:00, each period lasts until the next one, the last until midnight, and there are at most 6 a day. It does not change the radiator\'s mode: the schedule only runs in "schedule" mode. The answer gives the schedule before and after. '
      + 'For a schedule that is only for a while (a holiday, a visitor), give minutes: the usual schedule comes back by itself afterwards. While a temporary schedule is on, changes without minutes are to the temporary one.',
    inputSchema: {
      type: 'object',
      properties: {
        radiator: RADIATOR_ARG,
        days: { type: 'array', minItems: 1, items: { type: 'string', enum: ['all', 'weekdays', 'weekend', ...Object.keys(DAY_ARG)] }, description: 'The days to replace.' },
        periods: {
          type: 'array', minItems: 1, maxItems: 12, description: 'The whole day, in order.',
          items: { type: 'object', properties: { start: { type: 'string', description: 'When it starts, 24-hour HH:MM.' }, temperature: { type: 'number', minimum: MIN_C, maximum: MAX_C, description: 'Target in °C, in steps of 0.5.' } }, required: ['start', 'temperature'], additionalProperties: false },
        },
        minutes: { type: 'integer', minimum: 0, maximum: BOOST_MAX, description: 'Only for a temporary schedule: how many minutes until the usual one comes back (up to 90 days). Leave out to change it for good. 0 brings the usual one back now (no days or periods needed).' },
      },
      required: ['radiator'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
];
const INSTRUCTIONS = 'These tools control the Sonoff TRVZB radiator valves in the user\'s home, through their eWeLink account. Temperatures are °C. '
  + 'Call list_radiators first to see the radiators\' names. Setting a temperature switches that radiator to manual mode until it is set back to "schedule". '
  + 'To change a radiator for a while, use boost_radiator: it goes back by itself. '
  + 'To change what a radiator does at certain times, change its schedule (get_radiator_schedule, then set_radiator_schedule) rather than its temperature. With minutes, the change is temporary and the usual schedule comes back by itself. '
  + 'A radiator only gets warm while the boiler is heating. If the boiler rule is on (list_radiators says), the boiler fires by itself '
  + 'whenever any radiator is heating, through the Nest thermostat: don\'t change the Nest\'s temperature, change the radiators.';

const MODE_WORDS = { schedule: 'back on its schedule', manual: 'on manual (holding its manual temperature)', off: 'off' };

// ---------- The floor plan ----------
/** A floor plan as Claude gives it, checked, with each radiator as its valve's ID (its name may change). `list`: the valves. */
export function checkPlan(plan, list) {
  const bad = (what) => new Problem(400, `The floor plan wasn't saved: ${what}.`);
  if (!Array.isArray(plan?.floors) || !plan.floors.length || plan.floors.length > 4) throw bad('it needs 1 to 4 floors');
  const nums = (v, n, what) => {
    if (!Array.isArray(v) || v.length !== n || !v.every((x) => typeof x === 'number' && Math.abs(x) <= 1e5)) throw bad(`${what} should be ${n} numbers`);
    return v.map((x) => Math.round(x * 10) / 10);
  };
  const shape = (v, what) => {
    if (!Array.isArray(v) || v.length < 3 || v.length > 60) throw bad(`${what} should be 3 to 60 corners`);
    return v.map((p) => nums(p, 2, `each corner of ${what}`));
  };
  const lines = (v, what) => { if (v != null && (!Array.isArray(v) || v.length > 60)) throw bad(`${what} should be a list`); return (v || []).map((x) => nums(x, 4, `each of the ${what}`)); };
  const word = (v) => String(v ?? '').trim().slice(0, 30);
  const valve = (who) => { const [r, ...more] = pick(list, String(who)); if (more.length) throw bad(`"${who}" is more than one radiator`); return r.id; };
  const seen = new Set();
  return {
    floors: plan.floors.map((f, i) => {
      const floor = word(f?.name) || `Floor ${i + 1}`;
      if (!Array.isArray(f?.rooms) || !f.rooms.length || f.rooms.length > 24) throw bad(`${floor} needs 1 to 24 rooms`);
      return {
        name: floor, outline: shape(f.outline, `${floor}'s outline`),
        rooms: f.rooms.map((r) => {
          const id = r?.radiator ? valve(r.radiator) : null, what = word(r?.name) || word(r?.radiator) || 'a room';
          if (id && seen.has(id)) throw bad(`${r.radiator} is there twice`);
          seen.add(id);
          return {
            ...(id ? { id } : {}), ...(word(r.name) ? { name: word(r.name) } : {}), shape: shape(r.shape, what),
            ...(r.box ? { box: nums(r.box, 4, `${what}'s box`) } : {}), ...(r.heater ? { heater: nums(r.heater, 4, `${what}'s heater`) } : {}),
            ...(r.open_to ? { open: { id: valve(r.open_to.radiator), line: nums(r.open_to.line, 4, `${what}'s open_to line`) } } : {}),
          };
        }),
        ...Object.fromEntries(['walls', 'windows', 'doors', 'stairs'].map((k) => [k, lines(f[k], k)])),
      };
    }),
  };
}

// ---------- The worker ----------
/** The worker. `fetch` and `gap` can be swapped in tests (the panel's browser tests run it against a fake eWeLink). */
export function makeRelay({ fetch: rawFetch = (...a) => fetch(...a), gap = GAP } = {}) {
  const http = (url, opts = {}) => rawFetch(url, { ...opts, signal: AbortSignal.timeout(TIMEOUT) });
  let cached = null; // { at, list, others, weeks }: eWeLink's last answer, shared by the panel and Claude for LIST_FRESH
  let gAccess = null; // { token, exp }: Google's short-lived access token
  let nestName = null; // enterprises/…/devices/…: the thermostat, once found

  const missing = (env) => [
    ...['EWELINK_APP_ID', 'EWELINK_APP_SECRET', 'ACCESS_KEY'].filter((k) => !env[k]),
    ...(env.TOKENS?.get ? [] : ['TOKENS (KV namespace binding)']),
  ];

  const missingGoogle = (env) => ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'NEST_PROJECT_ID'].filter((k) => !env[k]);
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
    if (force) return renew(env, t);
    if (t.atExpires - Date.now() >= RENEW_BEFORE) return t;
    try {
      return await renew(env, t);
    } catch (e) {
      if (t.atExpires > Date.now()) return t; // still good for days: use it, and renew next time
      throw e;
    }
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
    const weeks = new Map(all.filter(isRadiator).map((t) => [String(t.itemData.deviceid), Object.fromEntries(DAYS.map((d) => [d, t.itemData.params?.[d]]))]));
    cached = { at: Date.now(), list, weeks, others: all.filter((t) => !isRadiator(t)).map((t) => ({ name: t.itemData?.name || t.itemData?.deviceid || '?', uiid: t.itemData?.extra?.uiid ?? '?' })) };
    return list;
  }

  // eWeLink sometimes says a radiator didn't take a change (error 4002), or doesn't answer in time, when it did: the
  // valves run on batteries and can be slow to reply. So after those, look before calling it a failure.
  const unsure = (e) => (e instanceof EwelinkError ? e.code === 4002 || e.code === 500 : !(e instanceof Problem));

  /** Read the radiators again, up to three times, until `ok()` is happy with what eWeLink shows. */
  async function shows(env, ok) {
    for (let n = 0; n < 3; n++) {
      await sleep(gap * 3);
      try {
        await radiators(env, { fresh: true });
        if (ok()) return true;
      } catch { /* try again */ }
    }
    return false;
  }

  /** Change one radiator or several (one at a time, as eWeLink asks). */
  async function change(env, who, wanted) {
    const { params, c } = changeFor(wanted);
    const targets = pick(await radiators(env), who);
    const done = [], failed = [], changed = [];
    const now = (r) => cached.list.find((x) => x.id === r.id); // the list may have been read again since
    for (const [i, r] of targets.entries()) {
      if (i) await sleep(gap);
      try {
        await call(env, 'POST', '/v2/device/thing/status', { body: { type: 1, id: r.id, params } });
      } catch (e) {
        if (e instanceof Problem && e.status === 503) throw e; // not signed in: nothing else will work either
        const took = unsure(e) && await shows(env, () => {
          const x = now(r);
          return x && MODE_CODE[x.mode] === params.workMode && (params.manTargetTemp == null || Math.round(x.manualC * 10) === params.manTargetTemp);
        });
        if (!took) {
          failed.push({ id: r.id, name: r.name, error: e.message });
          continue;
        }
      }
      changed.push(r);
      done.push(r.name);
    }
    for (const r of changed) applyChange(now(r) || r, params);
    return { done, failed, ids: changed.map((r) => r.id), c, mode: wanted.temperature != null && wanted.temperature !== '' ? 'manual' : wanted.mode };
  }

  // --- Boosts: a temperature for a while. The trigger ends them, so they end even if the panel is off. ---
  // Each room's is its own KV key, boost:<id> = { from, until, c, back: { mode, manualC }, away, under }, so two changes
  // at once can't lose one. `away`: the room isn't in use. Anything shorter on top of that keeps it as `under`:
  // { until, c }, and goes back to it. A boost is written before the valve is changed: if anything fails in between, it's
  // found not to match the valve later and is dropped without touching it. KV can take a minute to show a change
  // everywhere, so this worker's own latest changes are remembered too.
  const boostMem = new Map(); // id → { at, b: the boost, or null once ended }
  const loadBoosts = async (env, list, now = Date.now()) => Object.fromEntries((await Promise.all(list.map(async ({ id }) => {
    const m = boostMem.get(id);
    return [id, m && now - m.at < 90e3 ? m.b : await env.TOKENS.get(`boost:${id}`, 'json')];
  }))).filter(([, b]) => b));
  const saveBoost = async (env, id, b) => {
    // Forgotten by itself eight days after it was due to end, for a valve that never comes back.
    if (b) await env.TOKENS.put(`boost:${id}`, JSON.stringify(b), { expirationTtl: Math.round((b.until - Date.now() + 8 * DAY) / 1000) });
    else await env.TOKENS.delete(`boost:${id}`);
    boostMem.set(id, { at: Date.now(), b });
  };

  /**
   * Is the valve still doing what the boost asked (rather than something set since, in the app or on the valve)?
   * eWeLink can take a moment to show a change, so a boost that has only just started counts.
   */
  const boosted = (x, b, now = Date.now()) => (x.mode === 'manual' && x.manualC === b.c) || now - b.from < 3 * 60e3;

  /** Boosts kept by version 1.4 don't say: the long ones. */
  const notInUse = (b) => b.away ?? b.until - b.from >= AWAY_FROM * 60e3;

  async function boost(env, who, { temperature, minutes, away: said }) {
    const { c } = changeFor({ temperature: temperature ?? NaN });
    const min = Number(minutes);
    if (!Number.isFinite(min) || min < BOOST_MIN || min > BOOST_MAX) throw new Problem(400, `A boost lasts from ${BOOST_MIN} minutes to 90 days.`);
    const every = await radiators(env, { fresh: true }), targets = pick(every, who);
    const away = typeof said === 'boolean' ? said : min >= AWAY_FROM && targets.length < every.length;
    const had = await loadBoosts(env, targets);
    const from = Date.now(), until = from + Math.round(min * 60e3);
    for (const x of targets) {
      // A second boost keeps what the first would have gone back to; one that ends sooner keeps the room out of use too.
      const old = had[x.id] && boosted(x, had[x.id]) ? had[x.id] : null;
      const under = away || !old ? null : notInUse(old) ? { until: old.until, c: old.c } : old.under;
      await saveBoost(env, x.id, {
        from, until, c, back: old?.back || { mode: MODE_CODE[x.mode] ? x.mode : 'schedule', manualC: x.manualC },
        away, ...(under?.until > until ? { under } : {}),
      });
    }
    const r = await change(env, targets.map((x) => x.id), { temperature: c });
    // Those that didn't take it have nothing to go back from (or still have their old boost).
    for (const f of r.failed) await saveBoost(env, f.id, had[f.id] || null);
    return { ...r, minutes: min };
  }

  /** End boosts: those of `who`, or (from the trigger) those whose time is up. */
  async function endBoosts(env, { who = null, now = Date.now() } = {}) {
    let list = who ? pick(await radiators(env, { fresh: true }), who) : await radiators(env);
    const all = await loadBoosts(env, list, now);
    const due = list.filter((x) => all[x.id] && (who || all[x.id].until <= now)).map((x) => x.id);
    const done = [], failed = [];
    if (!due.length) return { done, failed };
    if (!who) list = await radiators(env, { fresh: true });
    for (const id of due) {
      const x = list.find((y) => y.id === id), b = all[id];
      if (x && boosted(x, b)) {
        // Back to a room that isn't in use: that goes on until its own time.
        const rest = b.under?.until > now + 60e3 ? { from: now, until: b.under.until, c: b.under.c, back: b.back, away: true } : null;
        if (rest) await saveBoost(env, id, rest);
        const wanted = rest ? { temperature: rest.c } : b.back.mode === 'manual' && b.back.manualC != null ? { temperature: b.back.manualC } : { mode: b.back.mode === 'manual' ? 'schedule' : b.back.mode };
        const r = await change(env, id, wanted);
        // Not taken (offline, say): try again at the next run, for up to a week.
        if (r.failed.length && now - b.until < 7 * DAY) {
          failed.push(...r.failed);
          if (rest) await saveBoost(env, id, b);
          continue;
        }
        done.push(...r.done);
        if (rest) continue;
      }
      await saveBoost(env, id, null);
    }
    return { done, failed };
  }

  /** A temperature or a mode set by hand ends any boost there: that's what the room does now. */
  async function set(env, who, wanted) {
    const r = await change(env, who, wanted);
    for (const id of Object.keys(await loadBoosts(env, r.ids.map((id) => ({ id }))))) await saveBoost(env, id, null);
    return r;
  }

  /** The radiators with their boosts (for the panel and Claude). */
  async function withBoosts(env, list, now = Date.now()) {
    const all = await loadBoosts(env, list, now);
    return list.map((x) => {
      const b = all[x.id];
      return b && b.until > now && boosted(x, b) ? { ...x, mode: 'manual', manualC: b.c, targetC: b.c, boost: { c: b.c, leftMs: b.until - now, back: b.back.mode, away: notInUse(b), ...(b.under?.until > b.until ? { then: { c: b.under.c, leftMs: b.under.until - now } } : {}) } } : x;
    });
  }

  /** Send one radiator a new week (all seven days, as eWeLink's own code does) and see that it was kept. */
  async function putWeek(env, r, codesFor) {
    const before = cached.weeks.get(r.id);
    if (!DAYS.every((d) => parseDay(before[d]))) throw new Problem(502, 'eWeLink didn\'t send a schedule the relay understands, so it was left alone. Change it in the eWeLink app.');
    const after = { ...before, ...codesFor(before.mon.length / 8) };
    let error = null;
    try {
      await call(env, 'POST', '/v2/device/thing/status', { body: { type: 1, id: r.id, params: after } });
    } catch (e) {
      if (!unsure(e)) throw e;
      error = e;
    }
    const kept = await shows(env, () => DAYS.every((d) => String(cached.weeks.get(r.id)?.[d]).toLowerCase() === after[d].toLowerCase()));
    if (error && !kept) throw error;
    return { before, after, kept };
  }

  // --- A schedule for a while ---
  // The usual week waits in its own KV value, week:<id> = { until, back: { mon: codes, … } }, saved before the valve is
  // changed so it can't be lost, and kept two months past its end in case the valve is offline then. `tries` and `next`:
  // how often putting it back has failed, and when to try again (less and less often: eWeLink allows 50,000 calls a month).
  const weekMem = new Map(); // id → { at, w }, as boostMem
  const WEEK_LIFE = 60 * DAY;
  async function loadWeek(env, id) {
    const m = weekMem.get(id);
    return m && Date.now() - m.at < 90e3 ? m.w : await env.TOKENS.get(`week:${id}`, 'json');
  }
  async function saveWeek(env, id, w) {
    if (w) await env.TOKENS.put(`week:${id}`, JSON.stringify(w), { expirationTtl: Math.round((Math.max(w.until, Date.now()) - Date.now() + WEEK_LIFE) / 1000) });
    else await env.TOKENS.delete(`week:${id}`);
    weekMem.set(id, { at: Date.now(), w });
  }
  /** Does the valve hold this week? */
  const holds = (id, week) => DAYS.every((d) => String(cached.weeks.get(id)?.[d]).toLowerCase() === String(week[d]).toLowerCase());
  /** The temporary schedule a valve is on: { until, back }. Not if its week is the usual one already. */
  async function tempWeek(env, id) {
    const w = await loadWeek(env, id);
    return w && !holds(id, w.back) ? w : null;
  }

  /** Change a valve's week: for good, or for so many minutes. While it's on a temporary one, that is what's changed. */
  async function useWeek(env, x, codesFor, minutes) {
    const old = await tempWeek(env, x.id), min = minutes == null ? null : Math.round(Number(minutes));
    if (min != null && !(min >= BOOST_MIN && min <= BOOST_MAX)) throw new Problem(400, `Give how long the schedule is for as ${BOOST_MIN} minutes to 90 days.`);
    if (min != null) {
      const now = cached.weeks.get(x.id);
      if (!DAYS.every((d) => parseDay(now?.[d]))) throw new Problem(502, 'eWeLink didn\'t send a schedule the relay understands, so it was left alone. Change it in the eWeLink app.');
      await saveWeek(env, x.id, { until: Date.now() + min * 60e3, back: old?.back || Object.fromEntries(DAYS.map((d) => [d, now[d]])) });
    } else if (old && old.until <= Date.now()) {
      // Its time is up, but the valve hasn't taken the usual one back yet: this is a change to the usual one.
      const r = await putWeek(env, x, (slots) => ({ ...old.back, ...codesFor(slots) }));
      await saveWeek(env, x.id, null);
      return r;
    } else if (!old && await loadWeek(env, x.id)) await saveWeek(env, x.id, null); // left over: it mustn't undo this one later
    // If this fails, what was saved stays: with the usual week still on the valve it counts for nothing.
    return putWeek(env, x, codesFor);
  }

  /** Put usual schedules back: those that are due (every run of the trigger), or `who`'s now. */
  async function endWeeks(env, { who = null, now = Date.now() } = {}) {
    const list = who ? pick(await radiators(env, { fresh: true }), who) : await radiators(env);
    const done = [], failed = [];
    let sent = 0;
    for (const x of list) {
      const w = await loadWeek(env, x.id);
      if (!w || (!who && w.until > now)) continue;
      if (holds(x.id, w.back)) { await saveWeek(env, x.id, null); done.push(x.name); continue; }
      if (!who && (!x.online || w.next > now || sent >= 4)) continue; // once it's back, or at a later run
      if (sent++) await sleep(gap);
      const later = { until: Math.min(w.until, now), back: w.back, tries: (w.tries || 0) + 1, next: now + Math.min(2 ** (w.tries || 0) * 4 * 60e3, 6 * 3600e3) };
      try {
        const { kept } = await putWeek(env, x, () => w.back);
        await saveWeek(env, x.id, kept ? null : later); // not shown yet: looked at again, and sent again if need be
        done.push(x.name);
      } catch (e) {
        failed.push({ name: x.name, error: e.message });
        if (!who) await saveWeek(env, x.id, later);
      }
    }
    return { done, failed };
  }

  /** The radiators with their temporary schedules (for the panel and Claude). */
  const withTemps = async (env, list, now = Date.now()) => Promise.all(list.map(async (x) => {
    const w = await tempWeek(env, x.id);
    return w ? { ...x, temp: { leftMs: Math.max(0, w.until - now), back: Object.fromEntries(DAYS.map((d) => [d, parseDay(w.back[d])])) } } : x;
  }));

  /** Replace some days of one radiator's schedule, or several radiators'; read it back to be sure it was kept. */
  async function changeSchedule(env, who, days, periods, minutes) {
    if (minutes != null && Number(minutes) === 0) {
      const r = await endWeeks(env, { who });
      const lines = [...(r.done.length ? [`Back on the usual schedule: ${r.done.join(', ')}.`] : []), ...r.failed.map((f) => `${f.name}: not changed. ${f.error}`)];
      return { text: lines.join('\n') || 'No temporary schedule there.', isError: !r.done.length && r.failed.length > 0 };
    }
    const which = daysFor(days);
    dayCode(periods, 12); // refuse a bad request before touching anything
    const targets = pick(await radiators(env, { fresh: true }), who); // fresh: someone may just have changed it in the app
    const lines = [];
    let ok = 0;
    for (const [i, r] of targets.entries()) {
      if (i) await sleep(gap);
      try {
        const { before, after, kept } = await useWeek(env, r, (slots) => Object.fromEntries(which.map((d) => [d, dayCode(periods, slots)])), minutes);
        const temp = await loadWeek(env, r.id);
        ok++;
        lines.push(`${r.name}: ${kept ? 'schedule changed, and eWeLink shows the new one.' : 'eWeLink took the change but doesn\'t show it yet. Read the schedule again in a minute to be sure.'}`,
          `  Before: ${weekWords(before)}`, `  Now: ${weekWords(after)}`,
          ...(temp ? [`  This is temporary: in ${leftWords(temp.until - Date.now())} its usual schedule comes back by itself (${weekWords(temp.back)}).`] : []),
          ...(r.mode === 'schedule' ? [] : [`  It isn't following its schedule at the moment (it's ${r.mode === 'off' ? 'off' : 'on manual'}).`]));
      } catch (e) {
        if (e instanceof Problem && e.status === 503) throw e;
        lines.push(`${r.name}: schedule not changed. ${e.message}`);
      }
    }
    return { text: lines.join('\n'), isError: !ok };
  }

  // --- The Nest (Google's Smart Device Management API) ---
  // The trigger often starts in a fresh worker, so the access token (an hour) and the thermostat's name are
  // kept with the sign-in in KV too: about one write an hour.
  async function googleToken(env, { force = false } = {}) {
    if (!force && gAccess && gAccess.exp > Date.now() + 60e3) return gAccess.token;
    const g = await env.TOKENS.get('google', 'json');
    if (!g?.rt) throw new Problem(503, 'The Nest isn\'t connected yet. Open the relay\'s setup page and press Connect Nest.');
    if (!force && g.at && g.exp > Date.now() + 60e3) {
      gAccess = { token: g.at, exp: g.exp };
      return g.at;
    }
    const res = await http(GOOGLE_TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, refresh_token: g.rt, grant_type: 'refresh_token' }).toString(),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.access_token) {
      if (j.error === 'invalid_grant') throw new Problem(503, 'Google ended the Nest sign-in. Open the relay\'s setup page and press Connect Nest again. (If it happens every 7 days, your Google app is still in Testing: publish it, as in docs/google.md.)');
      throw new Problem(502, `Google wouldn't renew the Nest sign-in (${j.error_description || j.error || res.status}).`);
    }
    gAccess = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
    try { await env.TOKENS.put('google', JSON.stringify({ ...g, at: gAccess.token, exp: gAccess.exp })); } catch { /* only saves asking again */ }
    return gAccess.token;
  }

  async function sdm(env, method, path, body) {
    const send = async (token) => http(`${SDM}/${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    let res = await send(await googleToken(env));
    if (res.status === 401) res = await send(await googleToken(env, { force: true })); // the saved token was ended early
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) gAccess = null;
      throw new Problem(res.status === 429 ? 429 : 502, `Google's Nest service answered ${res.status}${j.error?.message ? `: ${j.error.message}` : ''}`);
    }
    return j;
  }

  const nestLabel = (d) => d.parentRelations?.[0]?.displayName || d.traits?.['sdm.devices.traits.Info']?.customName || 'Nest thermostat';

  /** The Nest thermostat, as it is now. */
  async function thermostat(env) {
    if (!nestName) nestName = (await env.TOKENS.get('google', 'json'))?.device || null;
    if (!nestName) {
      const { devices = [] } = await sdm(env, 'GET', `enterprises/${encodeURIComponent(env.NEST_PROJECT_ID)}/devices`);
      const stats = devices.filter((d) => d.type === 'sdm.devices.types.THERMOSTAT');
      const want = String(env.NEST_DEVICE || '').trim().toLowerCase();
      const d = (want && stats.find((x) => nestLabel(x).toLowerCase() === want || x.name.toLowerCase().endsWith(want))) || stats[0];
      if (!d) throw new Problem(404, 'Google lists no Nest thermostat for this sign-in. Press Connect Nest again and tick the thermostat on Google\'s screen.');
      nestName = d.name;
      const g = await env.TOKENS.get('google', 'json');
      if (g) await env.TOKENS.put('google', JSON.stringify({ ...g, device: nestName }));
    }
    let d;
    try {
      d = await sdm(env, 'GET', nestName);
    } catch (e) {
      // Gone (removed from the sign-in, or replaced): look for it again next time.
      if (/answered 404/.test(e.message)) {
        nestName = null;
        const g = await env.TOKENS.get('google', 'json');
        if (g?.device) { delete g.device; await env.TOKENS.put('google', JSON.stringify(g)); }
      }
      throw e;
    }
    const t = d.traits || {};
    const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
    return {
      name: d.name, label: nestLabel(d),
      mode: t['sdm.devices.traits.ThermostatMode']?.mode || 'UNKNOWN',
      eco: t['sdm.devices.traits.ThermostatEco']?.mode || 'OFF',
      heatC: n(t['sdm.devices.traits.ThermostatTemperatureSetpoint']?.heatCelsius),
      ambientC: n(t['sdm.devices.traits.Temperature']?.ambientTemperatureCelsius),
      hvac: t['sdm.devices.traits.ThermostatHvac']?.status || 'UNKNOWN',
    };
  }

  /** Point the Nest at `c` °C, if it isn't already and can be changed. Returns why not, or ''. `seen` is told what the Nest was doing. */
  async function setNest(env, c, seen = () => {}) {
    const t = await thermostat(env);
    seen({ firing: t.hvac === 'UNKNOWN' ? null : t.hvac === 'HEATING', c: t.ambientC });
    if (t.mode !== 'HEAT') return `The Nest is ${t.mode === 'OFF' ? 'off' : `in ${t.mode.toLowerCase()} mode`}, so the boiler rule leaves it alone. Set it to Heat to let the radiators run the boiler.`;
    if (t.eco === 'MANUAL_ECO') return 'The Nest is in Eco, which blocks changes, so the boiler rule leaves it alone. Turn Eco off on the Nest (and Home/Away Assist\'s automatic Eco).';
    if (t.heatC == null || Math.abs(t.heatC - c) > 0.05) {
      await sdm(env, 'POST', `${t.name}:executeCommand`, { command: 'sdm.devices.commands.ThermostatTemperatureSetpoint.SetHeat', params: { heatCelsius: c } });
    }
    return '';
  }

  const loadBoiler = async (env) => (await env.TOKENS.get('boiler', 'json')) || { enabled: false };
  // KV's free plan allows 1,000 writes a day, and the rule runs 720 times: so it saves only what changed.
  const boilerKey = (b) => JSON.stringify([b.enabled, b.calling, b.since, b.failSince, b.fallback, b.held, b.demand, b.problem]);

  /** One run of the boiler rule (the trigger, every 2 minutes). */
  async function boilerStep(env) {
    const before = await loadBoiler(env);
    if (!before.enabled || missingGoogle(env).length) return before;
    const cfg = boilerConfig(env);
    let list = null;
    try { list = await radiators(env, { fresh: true }); } catch { /* treated as "can't read the radiators" */ }
    const { state, target } = decide(list, before, cfg);
    state.problem = '';
    let nest = null;
    if (target != null) {
      try { state.problem = await setNest(env, target, (x) => { nest = x; }); } catch (e) { state.problem = `Couldn't reach the Nest: ${e.message}`; }
    }
    const now = Date.now();
    const log = keepLog(before.log, list, state.calling, now, env.HOME_TZ || undefined, nest);
    const heats = JSON.stringify([log.on, log.fire]) !== JSON.stringify([before.log?.on || [], before.log?.fire ?? null]);
    if (boilerKey(state) !== boilerKey(before) || heats || now - (before.ran || 0) >= HEARTBEAT) {
      // Turned off while this run was under way: leave it off.
      if (!(await loadBoiler(env)).enabled) return { ...state, enabled: false };
      try { await archive(env, log, list); } catch { /* the log still has it for a day: tried again at the next save */ }
      await env.TOKENS.put('boiler', JSON.stringify({ ...state, log, changed: now, ran: now }));
    }
    return state;
  }

  /** Every six hours, copy the half hours that are finished to the long history. */
  async function archive(env, log, list) {
    const { slot } = log.trace, from = Math.max(log.kept || 0, slot - TRACE + 1);
    if (slot - from < ARCHIVE_EVERY) return;
    const names = Object.fromEntries((list || []).map((r) => [r.id, r.name]));
    for (const month of new Set([monthOf(from), monthOf(slot - 1)])) {
      const key = `history:${month}`;
      await env.TOKENS.put(key, JSON.stringify(addHistory(month, await env.TOKENS.get(key, 'json'), log, names, from, slot)), { expirationTtl: HISTORY_LIFE });
    }
    log.kept = slot;
  }

  /** Turn the boiler rule on or off. Off: the Nest goes back to being a plain thermostat. */
  async function setBoiler(env, on) {
    const cfg = boilerConfig(env);
    const b = { ...(await loadBoiler(env)), enabled: on, calling: false, since: 0, failSince: 0, fallback: false, held: false, demand: [], problem: '', ran: 0 };
    if (b.log) b.log = { ...b.log, on: [], boiler: false, fire: null, at: Date.now() };
    await env.TOKENS.put('boiler', JSON.stringify({ ...b, changed: Date.now() }));
    if (on) return boilerStep(env);
    try { b.problem = await setNest(env, cfg.fallbackC); } catch (e) { b.problem = `Couldn't reach the Nest: ${e.message}`; }
    if (b.problem) await env.TOKENS.put('boiler', JSON.stringify({ ...b, changed: Date.now() }));
    return b;
  }

  /** What the panel and Claude are told about the boiler. */
  async function boilerStatus(env) {
    if (missingGoogle(env).length) return { enabled: false, words: '' };
    const b = await loadBoiler(env);
    return { enabled: !!b.enabled, calling: !!b.calling, demand: b.demand || [], fallback: !!b.fallback, words: boilerWords(b, boilerConfig(env)) };
  }

  /** How long each room has heated (for the panel's charts and costs). */
  async function heatLog(env) {
    const b = await loadBoiler(env);
    const now = Date.now(), tz = env.HOME_TZ || 'Europe/London';
    // Up to this moment: what was heating at the last save still is (a change would have been saved).
    const log = b.log ? keepLog(b.log, null, b.enabled && b.calling, now, tz) : null;
    return {
      recording: !!b.enabled && !missingGoogle(env).length, today: localDay(now, tz), days: log?.days || {},
      trace: log ? { slotMinutes: 30, agoMs: now - log.trace.slot * HALF_HOUR, temps: log.trace.t, heat: log.trace.h } : null,
    };
  }

  /** The house's gas and electricity readings: the panel (which is signed in to the supplier) leaves them, your phone reads them. */
  async function energy(req, env) {
    if (req.method === 'POST') {
      const text = await req.text();
      if (text.length > ENERGY_MAX) throw new Problem(413, 'That\'s too many readings to keep.');
      let data;
      try { data = JSON.parse(text); } catch { throw new Problem(400, 'The readings weren\'t JSON.'); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Problem(400, 'The readings weren\'t understood.');
      await env.TOKENS.put('energy', JSON.stringify({ at: Date.now(), data }));
      return { ok: true };
    }
    const kept = await env.TOKENS.get('energy', 'json');
    return kept ? { agoMs: Math.max(0, Date.now() - kept.at), data: kept.data } : { agoMs: null, data: null };
  }

  /** Claude changes the floor plan, and says which radiators are on it. */
  async function setPlan(env, plan) {
    if (Array.isArray(plan?.floors) && !plan.floors.length) { await env.TOKENS.delete('plan'); return 'The floor plan is gone. The phone app and the panel show the rooms as a list.'; }
    const list = await radiators(env), kept = checkPlan(plan, list), text = JSON.stringify(kept);
    if (text.length > PLAN_MAX) throw new Problem(413, 'That\'s too much floor plan to keep: leave out some detail.');
    await env.TOKENS.put('plan', text);
    const on = new Set(kept.floors.flatMap((f) => f.rooms.map((r) => r.id))), name = (yes) => list.filter((r) => on.has(r.id) === yes).map((r) => r.name).join(', ');
    return `Saved the floor plan: ${kept.floors.map((f) => f.name).join(', ')}. On it: ${name(true) || 'no radiators'}.${name(false) ? ` Not on it: ${name(false)}.` : ''} The phone app and the panel pick it up the next time they're opened.`;
  }

  /** The plan in the form it was given. */
  async function getPlan(env) {
    const plan = await env.TOKENS.get('plan', 'json');
    if (!plan) return 'There is no floor plan yet. Ask the user for a picture of one, then use set_floor_plan.';
    const names = Object.fromEntries((await radiators(env)).map((r) => [r.id, r.name])), named = (id) => names[id] || id;
    return JSON.stringify({ floors: plan.floors.map((f) => ({ ...f, rooms: f.rooms.map(({ id, open, ...r }) => ({ ...(id ? { radiator: named(id) } : {}), ...r, ...(open ? { open_to: { radiator: named(open.id), line: open.line } } : {}) })) })) });
  }

  /** Outdoor weather by the hour from Open-Meteo (free, no key), near where the panel is: { hour: [°C, km/h, W/m²] }. */
  async function weather(place, from, to) {
    const day = (ms) => new Date(ms).toISOString().slice(0, 10);
    const host = Date.now() - from > 80 * DAY ? 'archive-api.open-meteo.com/v1/archive' : 'api.open-meteo.com/v1/forecast';
    const q = new URLSearchParams({ latitude: place.lat, longitude: place.lon, hourly: 'temperature_2m,wind_speed_10m,shortwave_radiation', start_date: day(from), end_date: day(to), timeformat: 'unixtime', timezone: 'GMT' });
    const r = await http(`https://${host}?${q}`);
    if (!r.ok) throw new Error(`Open-Meteo answered ${r.status}`);
    const { hourly: w } = await r.json();
    return Object.fromEntries((w?.time || []).map((t, i) => [t * 1000, [w.temperature_2m?.[i], w.wind_speed_10m?.[i], w.shortwave_radiation?.[i]]]));
  }

  /** What Claude reads to work out how well the house holds its heat: half hours as CSV, then each day's gas and electricity. */
  async function history(env, { days = 7, until } = {}) {
    const n = Math.min(HISTORY_DAYS, Math.max(1, Math.round(Number(days)) || 7));
    const last = until ? Date.parse(`${until}T00:00:00Z`) : Math.floor(Date.now() / DAY) * DAY; // midnight at its start
    if (!Number.isFinite(last) || last > Date.now()) throw new Problem(400, 'Give the last day as YYYY-MM-DD, not after today.');
    const start = (last - (n - 1) * DAY) / HALF_HOUR, end = Math.max(start + 1, Math.floor(Math.min(last + DAY, Date.now()) / HALF_HOUR));
    const months = {};
    for (const m of new Set([monthOf(start), monthOf(end - 1)])) months[m] = await env.TOKENS.get(`history:${m}`, 'json');
    // The last few hours are still in the log.
    const log = (await loadBoiler(env)).log, kept = log?.trace ? Math.max(log.kept || 0, log.trace.slot - TRACE + 1) : Infinity;
    for (const m of Object.keys(months)) if (log?.trace?.slot > kept) months[m] = addHistory(m, months[m], log, {}, kept, log.trace.slot);
    const names = Object.assign({}, ...Object.values(months).map((m) => m?.names || {}));
    const ids = [...new Set(Object.values(months).flatMap((m) => Object.keys(m?.t || {})))];
    if (!ids.length) return 'No history yet. The relay records it while the boiler rule is on, and saves it every six hours.';
    const shared = (await env.TOKENS.get('energy', 'json'))?.data, notes = [];
    let out = {};
    if (Number.isFinite(shared?.place?.lat) && Number.isFinite(shared.place.lon)) {
      try { out = await weather(shared.place, start * HALF_HOUR, (end - 1) * HALF_HOUR); } catch (e) { notes.push(`No outdoor weather: ${e.message}.`); }
    } else notes.push('No outdoor weather: the panel hasn\'t shared where it is yet.');
    const cell = (v, tenth) => (v == null ? '' : tenth ? v / 10 : v);
    const quoted = (s) => String(s).replace(/[",\n]/g, ' ').trim();
    const rows = [['time_utc', 'outdoor_c', 'wind_kmh', 'sun_w_m2', 'boiler_min', 'boiler_fired_min', 'nest_c', ...ids.flatMap((id) => [`${quoted(names[id] || id)} c`, `${quoted(names[id] || id)} heat_min`])].join(',')];
    for (let s = start; s < end; s++) {
      const m = months[monthOf(s)], i = s - monthStart(monthOf(s)), ms = s * HALF_HOUR;
      rows.push([new Date(ms).toISOString().slice(0, 16), ...(out[ms] || ['', '', '']).map((x) => cell(x)), cell(m?.b?.[i]), cell(m?.f?.[i]), cell(m?.n?.[i], true), ...ids.flatMap((id) => [cell(m?.t[id]?.[i], true), cell(m?.h[id]?.[i])])].join(','));
    }
    // Daily meter readings, if the panel shares them: [start, end, kWh, …]. A gas day of 0 hasn't been read yet.
    const tz = env.HOME_TZ || 'Europe/London', daily = {};
    for (const [key, p] of Object.entries(shared?.periods || {})) {
      if (!key.startsWith('M:')) continue;
      for (const f of ['gas', 'elec']) for (const b of p?.[f] || []) if (b[2] > 0 && b[0] >= start * HALF_HOUR - DAY && b[0] < end * HALF_HOUR) (daily[localDay(b[0], tz)] ??= {})[f] = b[2];
    }
    const meter = Object.keys(daily).sort().map((d) => [d, cell(daily[d].gas), cell(daily[d].elec)].join(','));
    if (!meter.length) notes.push('No daily gas or electricity: the panel hasn\'t shared any yet.');
    return ['Every half hour, UTC. Outdoor figures are hourly. heat_min: minutes that radiator was heating (valve open and boiler running). boiler_min: minutes the radiators asked for the boiler. boiler_fired_min: minutes the Nest really ran it, which it also does by itself when its own room (nest_c) gets cold. Blank: not recorded.',
      ...notes, ...rows, ...(meter.length ? ['', 'day,gas_kwh,electricity_kwh', ...meter] : [])].join('\n');
  }

  // --- MCP (Streamable HTTP, without sessions: every call stands alone) ---
  async function tool(env, name, args) {
    if (name === 'list_radiators') {
      const list = await withTemps(env, await withBoosts(env, await radiators(env)));
      const boiler = await boilerStatus(env);
      if (!list.length) return 'eWeLink didn\'t list any radiator valves on this account. (A free eWeLink developer app may not be allowed to see them: the relay\'s setup page shows what eWeLink did list.)';
      return [...(boiler.enabled ? [boiler.words] : []), ...list.map(describe)].join('\n');
    }
    if (name === 'get_radiator_schedule') {
      const targets = pick(await radiators(env, { fresh: true }), args.radiator);
      return (await Promise.all(targets.map(async (x) => {
        const w = await tempWeek(env, x.id);
        return `${x.name} (${x.mode === 'schedule' ? 'following it' : `not following it: ${x.mode}`}): ${weekWords(cached.weeks.get(x.id))}${w ? `\n  That is temporary, for ${leftWords(w.until - Date.now())} more. Its usual schedule: ${weekWords(w.back)}` : ''}`;
      }))).join('\n');
    }
    if (name === 'get_heating_history') return history(env, args);
    if (name === 'get_floor_plan') return getPlan(env);
    if (name === 'set_floor_plan') return setPlan(env, args.plan);
    if (name === 'set_radiator_schedule') return changeSchedule(env, args.radiator, args.days, args.periods, args.minutes);
    if (name === 'boost_radiator') {
      const end = Number(args.minutes) === 0;
      const r = end ? await endBoosts(env, { who: args.radiator }) : await boost(env, args.radiator, args);
      const lines = [];
      if (r.done.length) lines.push(end ? `Ended the boost: ${r.done.join(', ')}.` : `Set ${r.done.join(', ')} to ${fmt(r.c)}°C for ${leftWords(r.minutes * 60e3)}. It goes back to what it was doing by itself.`);
      for (const f of r.failed) lines.push(`${f.name}: not changed. ${f.error}`);
      if (!lines.length) lines.push('No boost to end there.');
      return { text: lines.join('\n'), isError: !r.done.length && r.failed.length > 0 };
    }
    if (name === 'set_radiator_temperature' || name === 'set_radiator_mode') {
      const wanted = name === 'set_radiator_temperature' ? { temperature: args.temperature } : { mode: args.mode };
      const r = await set(env, args.radiator, wanted);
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
      const url = new URL(req.url);
      const answer = async (more = {}) => json({
        version: VERSION, ...more, at: cached?.at ?? Date.now(), boiler: await boilerStatus(env),
        radiators: (await withTemps(env, await withBoosts(env, cached?.list ?? []))).map((x) => {
          const w = cached.weeks.get(x.id);
          return { ...x, week: Object.fromEntries(DAYS.map((d) => [d, parseDay(w?.[d])])) };
        }),
      }, 200, cors);
      if (req.method === 'GET' && /\/usage\/?$/.test(url.pathname)) return json(await heatLog(env), 200, cors);
      if (/\/energy\/?$/.test(url.pathname)) return json(await energy(req, env), 200, cors);
      if (req.method === 'GET' && /\/plan\/?$/.test(url.pathname)) return json({ plan: await env.TOKENS.get('plan', 'json') }, 200, cors);
      if (req.method === 'GET') {
        await radiators(env, { fresh: url.searchParams.has('fresh') });
        return await answer();
      }
      if (req.method === 'POST') {
        let body;
        try { body = await req.json(); } catch { throw new Problem(400, 'The request wasn\'t JSON.'); }
        // One of: { week }, { week, minutes } (then the usual one comes back), { week: null } (bring it back now), { boost: { temperature, minutes } }, { boost: null } (end it), { temperature } or { mode }.
        if (body?.week) {
          const [x, ...more] = pick(await radiators(env, { fresh: true }), body.radiator); // fresh: it may just have been changed in the app
          if (more.length) throw new Problem(400, 'Change one radiator\'s schedule at a time.');
          weekCodes(body.week, 12); // refuse a bad request before touching anything
          const { kept } = await useWeek(env, x, (slots) => weekCodes(body.week, slots), body.minutes);
          return await answer({ done: [x.name], failed: [], kept });
        }
        const usual = body && 'week' in body, ending = usual || (body && 'boost' in body && !body.boost);
        const r = usual ? await endWeeks(env, { who: body.radiator }) : ending ? await endBoosts(env, { who: body.radiator })
          : body?.boost ? await boost(env, body.radiator, body.boost)
            : await set(env, body?.radiator, { temperature: body?.temperature, mode: body?.mode });
        if (!r.done.length && (r.failed.length || !ending)) throw new Problem(502, r.failed[0]?.error || 'Nothing was changed.');
        return await answer({ done: r.done, failed: r.failed });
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
${await boilerSection(env, origin, key)}
<h2>Addresses</h2>
<p>In your eWeLink developer app, the <b>Redirect URL</b> must be exactly:<br><code>${esc(origin)}/callback</code></p>
<p>On the panel (⚙ → Radiators): relay address <code>${esc(origin)}</code> and your access key.</p>
<p>For Claude (a custom connector), the address is:<br><code>${esc(origin)}/mcp/${esc(key)}</code><br><span class="muted">It contains your access key, so keep it as private as a password.</span></p>
<p class="muted">Relay version ${VERSION}.</p>`);
  }

  /** The setup page's part about the boiler (the Nest). */
  async function boilerSection(env, origin, key) {
    const head = '<h2>The boiler (through your Nest)</h2>';
    const gaps = missingGoogle(env);
    const redirect = `<p class="muted">In Google Cloud, your OAuth client's <b>Authorised redirect URIs</b> must include:<br><code>${esc(origin)}/nest/callback</code></p>`;
    if (gaps.length) return `${head}<p>Optional: let the radiators start and stop the boiler. It needs ${gaps.map((g) => `<code>${esc(g)}</code>`).join(', ')} (docs/radiators.md, "The boiler").</p>${redirect}`;
    const g = await env.TOKENS.get('google', 'json');
    const connect = `<a class="btn" href="/nest/login?key=${encodeURIComponent(key)}">${g?.rt ? 'Connect Nest again' : 'Connect Nest'}</a>`;
    if (!g?.rt) return `${head}<p>Nest: <b>not connected yet</b>.</p><p>${connect}</p>${redirect}`;
    let nest;
    try {
      const t = await thermostat(env);
      nest = `<p>Nest: <span class="ok"><b>connected</b></span>: ${esc(t.label)}, ${esc(fmt(t.ambientC))}° now, set to ${esc(fmt(t.heatC))}°, ${esc(t.mode.toLowerCase())}${t.eco === 'MANUAL_ECO' ? ', <span class="bad">in Eco</span>' : ''}${t.hvac === 'HEATING' ? ', <b>heating</b>' : ''}.</p>`;
    } catch (e) {
      nest = `<p class="bad">${esc(e.message)}</p>`;
    }
    const b = await loadBoiler(env);
    const cfg = boilerConfig(env);
    const form = (on, label) => `<form method="post" action="/boiler" style="display:inline"><input type="hidden" name="key" value="${esc(key)}"><input type="hidden" name="on" value="${on ? 1 : 0}"><button class="btn" type="submit">${label}</button></form>`;
    const rule = b.enabled
      ? `<p><b>Boiler rule: on.</b> ${esc(boilerWords(b, cfg))}</p><p class="muted">While any radiator${cfg.callers.length ? ` among ${esc(cfg.callers.join(', '))}` : ''} is heating, the Nest is set to ${fmt(cfg.onC)}°, so the boiler fires; once none is, back to ${fmt(cfg.offC)}°. Checked every 2 minutes, by the worker's Cron Trigger (*/2 * * * *).</p>${form(false, 'Turn the boiler rule off')}`
      : `<p><b>Boiler rule: off.</b> The Nest runs the boiler by itself.</p>${form(true, 'Turn the boiler rule on')}<p class="muted">Before you do: turn off the Nest's schedule and Auto-Schedule, and Eco (docs/radiators.md).</p>`;
    return `${head}${nest}<p>${connect}</p>${rule}${redirect}`;
  }

  async function nestLogin(env, origin) {
    const params = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID, redirect_uri: `${origin}/nest/callback`, response_type: 'code',
      access_type: 'offline', prompt: 'consent', scope: SCOPE_SDM, state: await state(env),
    });
    return `https://nestservices.google.com/partnerconnections/${encodeURIComponent(env.NEST_PROJECT_ID)}/auth?${params}`;
  }

  async function nestCallback(req, env, origin) {
    const q = new URL(req.url).searchParams;
    if (!(await stateOk(env, q.get('state')))) return page('Radiators relay', '<h1>That sign-in link has expired</h1><p>Go back to the relay\'s setup page and press Connect Nest again.</p>', 400);
    if (q.get('error') || !q.get('code')) return page('Radiators relay', `<h1>Google didn't connect the Nest</h1><p>${esc(q.get('error') || 'No code came back.')} Try Connect Nest again.</p>`, 400);
    const res = await http(GOOGLE_TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code: q.get('code'), client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: `${origin}/nest/callback`, grant_type: 'authorization_code' }).toString(),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.refresh_token) {
      const why = j.error_description || j.error || `Google answered ${res.status}`;
      return page('Radiators relay', `<h1>Couldn't connect the Nest</h1><p class="bad">${esc(why)}</p><p>${/redirect_uri/i.test(why) ? `Add <code>${esc(origin)}/nest/callback</code> to your OAuth client's Authorised redirect URIs in Google Cloud, then try again.` : 'Try Connect Nest again.'}</p>`, 502);
    }
    gAccess = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
    await env.TOKENS.put('google', JSON.stringify({ rt: j.refresh_token, scope: j.scope || '', connected: Date.now(), at: gAccess.token, exp: gAccess.exp }));
    nestName = null;
    let found;
    try {
      const t = await thermostat(env);
      found = `<p>Found <b>${esc(t.label)}</b>: ${esc(fmt(t.ambientC))}° now, set to ${esc(fmt(t.heatC))}°.</p>`;
    } catch (e) {
      found = `<p class="bad">Connected, but the thermostat couldn't be read: ${esc(e.message)}</p>`;
    }
    return page('Radiators relay', `<h1 class="ok">Nest connected</h1>${found}<p>Go back to the setup page to turn the boiler rule on.</p>`);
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
    boilerStep, // for tests
    async fetch(req, env) {
      const url = new URL(req.url);
      const origin = url.origin;
      const path = url.pathname.replace(/\/+$/, '') || '/';
      if (path === '/radiators' || path === '/radiators/usage' || path === '/radiators/energy' || path === '/radiators/plan') {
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
      if (path === '/boiler' && req.method === 'POST') {
        let form;
        try { form = await req.formData(); } catch { return new Response('Not found', { status: 404 }); }
        const key = form.get('key');
        if (missing(env).length || missingGoogle(env).length || !same(key, env.ACCESS_KEY)) return new Response('Not found', { status: 404 });
        await setBoiler(env, form.get('on') === '1');
        return new Response(null, { status: 303, headers: { Location: `/setup?key=${encodeURIComponent(key)}`, 'Cache-Control': 'no-store' } });
      }
      if (req.method !== 'GET') return new Response('Not found', { status: 404 });
      if (path === '/setup') return setup(req, env, origin, url.searchParams.get('key'));
      if (path === '/nest/login') {
        if (missing(env).length || missingGoogle(env).length || !same(url.searchParams.get('key'), env.ACCESS_KEY)) return new Response('Not found', { status: 404 });
        return Response.redirect(await nestLogin(env, origin), 302);
      }
      if (path === '/nest/callback') {
        if (missing(env).length || missingGoogle(env).length) return new Response('Not found', { status: 404 });
        return nestCallback(req, env, origin);
      }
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

    /** The Cron Trigger: renew the eWeLink sign-in before it can run out, end boosts, and run the boiler rule. */
    async scheduled(event, env, ctx) {
      const job = (async () => {
        if (missing(env).length) return;
        try {
          const t = await loadTokens(env);
          if (t?.at && t.atExpires - Date.now() < CRON_RENEW_BEFORE) await renew(env, t);
        } catch { /* the setup page and the panel say what's wrong; the boiler rule still runs */ }
        try {
          if (!missingGoogle(env).length) await boilerStep(env);
        } finally {
          // After the boiler rule, so both use the same reading of the valves (eWeLink's calls are counted).
          try { await endBoosts(env); } catch { /* tried again at the next run */ }
          try { await endWeeks(env); } catch { /* and so is this */ }
        }
      })();
      ctx?.waitUntil?.(job);
      return job;
    },
  };
}

export default makeRelay();
