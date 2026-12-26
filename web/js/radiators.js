// SPDX-License-Identifier: AGPL-3.0-only
// Radiators: Sonoff TRVZB radiator valves (in the eWeLink app), through your own relay on Cloudflare
// (relay/radiators-relay.js; setup in docs/radiators.md). The relay holds the eWeLink sign-in; the panel only
// keeps the relay's address and your access key, and sends the key to the relay alone.

import { fetchJSON } from './util.js';
import { readEnergy } from './energy.js';
import { readPlan } from './floor-plan.js';

export const MIN_C = 4, MAX_C = 35, STEP = 0.5;
export const MODE_LABEL = { schedule: 'Schedule', manual: 'Manual', off: 'Off' };

/** A temperature the valves accept: half degrees, 4–35°C. */
export const toStep = (c) => Math.min(MAX_C, Math.max(MIN_C, Math.round(c / STEP) * STEP));

const DAYS = ['mon', 'tues', 'wed', 'thur', 'fri', 'sat', 'sun'];
/** A valve's week, or null if any day isn't a proper schedule (then it is never edited here). */
function cleanWeek(w) {
  if (!w || typeof w !== 'object') return null;
  const out = {};
  for (const d of DAYS) {
    const day = w[d];
    if (!Array.isArray(day) || !day.length || day[0]?.at !== 0) return null;
    if (!day.every((p, i) => Number.isInteger(p?.at) && p.at < 1440 && num(p.c) != null && (!i || p.at > day[i - 1].at))) return null;
    out[d] = day.map((p) => ({ at: p.at, c: p.c }));
  }
  return out;
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A temperature for a while: { c, until, back, away, then }. `away`: the room isn't in use; `then`: it isn't, once this ends. */
function cleanBoost(b, now) {
  if (num(b?.c) == null || !(num(b.leftMs) > 0)) return null;
  const then = num(b.then?.c) != null && num(b.then.leftMs) > b.leftMs ? { c: b.then.c, until: now + b.then.leftMs } : null;
  // Before version 1.5 the relay didn't say, so a long one counts.
  return { c: b.c, until: now + b.leftMs, back: b.back in MODE_LABEL ? b.back : 'schedule', away: b.away ?? b.leftMs > 24 * 3600e3, then };
}

/** A schedule for a while: { until, back }, `back` being the usual week. `until` can be past: the valve hasn't gone back yet. */
function cleanTemp(t, now) {
  const back = cleanWeek(t?.back);
  return back && num(t.leftMs) != null ? { until: now + t.leftMs, back } : null;
}

/** Keep only what the panel shows, as the right types (the relay's answer is checked, not trusted). */
export function cleanList(list, now = Date.now()) {
  if (!Array.isArray(list)) throw new Error('The relay sent something that isn\'t a list of radiators');
  return list.filter((r) => r && typeof r.id === 'string' && r.id).map((r) => ({
    id: r.id,
    name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : r.id,
    online: r.online !== false,
    tempC: num(r.tempC),
    targetC: num(r.targetC),
    manualC: num(r.manualC), // what Manual holds: where + and − start from when it's Off
    mode: r.mode in MODE_LABEL ? r.mode : 'unknown',
    heating: r.heating === true,
    battery: num(r.battery),
    week: cleanWeek(r.week),
    // Time left, not an end time, so a tablet clock that's wrong doesn't matter.
    boost: cleanBoost(r.boost, now),
    temp: cleanTemp(r.temp, now),
  }));
}

/** What the relay says the boiler is doing (when it runs the boiler through the Nest). */
export function cleanBoiler(b) {
  if (!b || typeof b !== 'object' || b.enabled !== true) return { enabled: false };
  return {
    enabled: true,
    calling: b.calling === true,
    fallback: b.fallback === true,
    demand: Array.isArray(b.demand) ? b.demand.filter((x) => typeof x === 'string') : [],
    words: typeof b.words === 'string' ? b.words.slice(0, 300) : '',
  };
}

export class Radiators {
  constructor(settings) { this.s = settings; }

  get base() { return String(this.s.radiators?.relay || '').trim().replace(/\/+$/, ''); }
  get configured() { return /^https:\/\/[^/\s]+$/.test(this.base) && !!this.s.radiators?.key; }

  #check() {
    if (!/^https:\/\/[^/\s]+$/.test(this.base)) throw new Error('The relay address should look like https://radiators-relay.yourname.workers.dev');
    if (!this.s.radiators?.key) throw new Error('Type the access key you set on the relay');
  }

  async #ask(path, opts = {}, timeoutMs) {
    this.#check();
    return fetchJSON(`${this.base}${path}`, { ...opts, headers: { 'X-Access-Key': this.s.radiators.key, ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } }, timeoutMs);
  }

  #read(body) {
    const version = typeof body?.version === 'string' ? body.version : '';
    return { radiators: cleanList(body?.radiators), at: Date.now(), boiler: cleanBoiler(body?.boiler), version }; // the tablet's clock, not the relay's
  }

  /** Every radiator, as the relay last heard from eWeLink (`fresh`: ask eWeLink now). */
  async list({ fresh = false } = {}) {
    return this.#read(await this.#ask(`/radiators${fresh ? '?fresh' : ''}`));
  }

  /**
   * Change one radiator (or 'all'): `{ temperature }` (held until changed), `{ mode }`, `{ boost: { temperature, minutes } }`,
   * `{ boost: null }` (end it), `{ week }` (only the days in it), `{ week, minutes }` (then the usual one comes back) or
   * `{ week: null }` (bring the usual one back now). Several valves, or a week the relay checks was kept,
   * can take a while: the valves run on batteries and wake now and then.
   */
  async set(id, change) {
    const body = await this.#ask('/radiators', { method: 'POST', body: JSON.stringify({ radiator: id, ...change }) }, 60e3);
    return { ...this.#read(body), done: Array.isArray(body?.done) ? body.done : [], failed: Array.isArray(body?.failed) ? body.failed : [], kept: body?.kept !== false };
  }

  /** How long each room has heated, by day, and the last day's temperatures by the half hour. */
  async usage() { return cleanUsage(await this.#ask('/radiators/usage')); }

  /** Leave the house's gas and electricity readings for the phone app (energy.js), or read what was left. */
  async shareEnergy(readings) { return this.#ask('/radiators/energy', { method: 'POST', body: JSON.stringify(readings) }); }
  async energy() { return readEnergy(await this.#ask('/radiators/energy')); }

  /** The floor plan Claude left with the relay (floor-plan.js), or null. */
  async plan() { return readPlan((await this.#ask('/radiators/plan'))?.plan); }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HALF_HOUR = 30 * 60e3;
/** The relay's heating log: { recording, days: { date: { boiler, rooms } }, trace: { start, step, temps, heat } | null }. */
export function cleanUsage(u, now = Date.now()) {
  const days = {};
  for (const [k, d] of Object.entries(u?.days || {})) {
    if (!DATE.test(k)) continue;
    days[k] = { boiler: num(d?.boiler) ?? 0, rooms: Object.fromEntries(Object.entries(d?.rooms || {}).filter(([, m]) => num(m) != null)) };
  }
  const rows = (o, blank) => Object.fromEntries(Object.entries(o || {}).filter(([, a]) => Array.isArray(a)).map(([id, a]) => [id, a.map((x) => num(x) ?? blank)]));
  const t = u?.trace;
  const temps = rows(t?.temps, null), heat = rows(t?.heat, 0);
  const n = Object.values(temps)[0]?.length || 0;
  return {
    recording: u?.recording === true, days, at: now,
    trace: n && num(t.agoMs) != null ? {
      start: now - t.agoMs - (n - 1) * HALF_HOUR, step: HALF_HOUR,
      temps: Object.fromEntries(Object.entries(temps).map(([id, a]) => [id, a.map((x) => (x == null ? null : x / 10))])), heat,
    } : null,
  };
}

/** Is a relay at least this version? (Older ones have no boosts, schedules or heating log.) */
export function atLeast(version, want) {
  const a = String(version || '0').split('.').map(Number), b = want.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return true;
}

/** The link that sets up the Heating screen on a phone. The key is after the #, which a browser never sends anywhere. */
export const phoneLink = (site, { relay, key }) => `${new URL('heating/', site)}#relay=${encodeURIComponent(String(relay).replace(/^https:\/\//, '').replace(/\/+$/, ''))}&key=${encodeURIComponent(key)}`;

/** A relay's address and key out of that link, or out of the relay's own setup and Claude links; null if it's neither. */
export function readRelayLink(text) {
  let u;
  try { u = new URL(String(text).trim()); } catch { return null; }
  const host = (x) => (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.workers\.dev$/i.test(x || '') ? `https://${x.toLowerCase()}` : null);
  const hash = new URLSearchParams(u.hash.slice(1));
  if (hash.has('relay')) { const relay = host(hash.get('relay')); return relay ? { relay, key: hash.get('key') || '' } : null; }
  const relay = u.protocol === 'https:' ? host(u.host) : null;
  const key = u.searchParams.get('key') || u.pathname.match(/^\/mcp\/([^/]+)/)?.[1] || '';
  return relay && key ? { relay, key: decodeURIComponent(key) } : null;
}

/** A new access key for the relay: 32 letters and digits (it goes in Claude's address, so nothing that needs escaping). */
export function newAccessKey(n = 32) {
  const abc = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/l/I to misread
  const out = [];
  while (out.length < n) {
    for (const b of crypto.getRandomValues(new Uint8Array(n))) if (b < 228 && out.length < n) out.push(abc[b % abc.length]); // 228 = 4 × 57: no bias
  }
  return out.join('');
}

/** For the Indoor tile: how many are heating, and the warmest and coolest rooms. */
export function summary(list = []) {
  const temps = list.filter((r) => r.online && r.tempC != null).map((r) => r.tempC);
  return {
    total: list.length,
    heating: list.filter((r) => r.online && r.heating).length,
    min: temps.length ? Math.min(...temps) : null,
    max: temps.length ? Math.max(...temps) : null,
    offline: list.filter((r) => !r.online).map((r) => r.name),
    lowBattery: list.filter((r) => r.battery != null && r.battery <= 20).map((r) => r.name),
  };
}
