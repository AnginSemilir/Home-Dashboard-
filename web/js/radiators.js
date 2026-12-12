// SPDX-License-Identifier: AGPL-3.0-only
// Radiators: Sonoff TRVZB radiator valves (in the eWeLink app), through your own relay on Cloudflare
// (relay/radiators-relay.js; setup in docs/radiators.md). The relay holds the eWeLink sign-in; the panel only
// keeps the relay's address and your access key, and sends the key to the relay alone.

import { fetchJSON } from './util.js';

export const MIN_C = 4, MAX_C = 35, STEP = 0.5;
export const MODE_LABEL = { schedule: 'Schedule', manual: 'Manual', off: 'Off' };

/** A temperature the valves accept: half degrees, 4–35°C. */
export const toStep = (c) => Math.min(MAX_C, Math.max(MIN_C, Math.round(c / STEP) * STEP));

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Keep only what the panel shows, as the right types (the relay's answer is checked, not trusted). */
export function cleanList(list) {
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

  /** Every radiator, as the relay last heard from eWeLink (`fresh`: ask eWeLink now). */
  async list({ fresh = false } = {}) {
    this.#check();
    const body = await fetchJSON(`${this.base}/radiators${fresh ? '?fresh' : ''}`, { headers: { 'X-Access-Key': this.s.radiators.key } });
    return { radiators: cleanList(body?.radiators), at: Date.now(), boiler: cleanBoiler(body?.boiler) }; // the tablet's clock, not the relay's
  }

  /** Change one radiator: `{ temperature }` (which also puts it on manual) or `{ mode }`. */
  async set(id, change) {
    this.#check();
    const body = await fetchJSON(`${this.base}/radiators`, {
      method: 'POST',
      headers: { 'X-Access-Key': this.s.radiators.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ radiator: id, ...change }),
    });
    return { radiators: cleanList(body?.radiators), at: Date.now(), boiler: cleanBoiler(body?.boiler), done: Array.isArray(body?.done) ? body.done : [] };
  }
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
