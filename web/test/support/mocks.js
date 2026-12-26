// Fake versions of every outside service, for browser tests and screenshots.
// Prices, telemetry, weather and events are generated around the given "now".

import { encryptReading } from '../../js/kia.js';
import { startOfDay, dayKey } from '../../js/time.js';
import { packEnergy, monthOf, yearOf } from '../../js/energy.js';
import { makeRelay } from '../../../relay/radiators-relay.js';

export const ACCOUNT = 'A-1234ABCD';
export const TARIFF = 'E-1R-AGILE-24-10-01-C';
export const CAMERA_ID = 'enterprises/proj-123/devices/CAM1';
export const THERMO_ID = 'enterprises/proj-123/devices/THERMO1';
export const KIA_KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='; // 32 bytes, test only
export const KIA_URL = 'https://raw.githubusercontent.com/example/panel/kia-data/kia.json';
export const RAD_RELAY = 'https://radiators.example.workers.dev';
export const RAD_KEY = 'test-access-key-0123456789';

/** eWeLink's records: a Zigbee bridge and five TRVZBs (firmware 1.4+ sends strings), as the relay sees them. */
export function trvThings() {
  const trv = (n, id, name, p, online = true) => ({ itemType: 1, index: n, itemData: { deviceid: id, name, online, extra: { uiid: 7017 }, params: { manTargetTemp: 200, autoTargetTemp: 190, ecoTargetTemp: 70, battery: 90, ...trvWeek([['00:00', 16], ['06:30', 19], ['21:00', 16]]), ...p } } });
  return [
    { itemType: 1, index: 0, itemData: { deviceid: '1000bridge', name: 'Zigbee Bridge Pro', online: true, extra: { uiid: 168 }, params: {} } },
    trv(1, 'trv-living', 'Living room', { workMode: '2', curTargetTemp: 205, autoTargetTemp: 205, workState: '1', temperature: '192', ...trvWeek([['00:00', 16], ['07:00', 20.5], ['22:00', 16]], [['00:00', 16], ['08:30', 20.5], ['23:00', 16]]) }),
    trv(2, 'trv-kitchen', 'Kitchen', { workMode: '0', curTargetTemp: 190, manTargetTemp: 190, workState: '0', temperature: '196' }),
    trv(3, 'trv-dining', 'Dining room', { workMode: '2', curTargetTemp: 190, workState: '1', temperature: '178', battery: 12 }),
    trv(4, 'trv-hall', 'Hallway', { workMode: '1', curTargetTemp: 70, workState: '0', temperature: '171' }),
    trv(5, 'trv-cloak', 'Cloakroom', { workMode: '2', curTargetTemp: 180, workState: '0', temperature: '169' }, false),
  ];
}

const TRV_DAYS = ['mon', 'tues', 'wed', 'thur', 'fri', 'sat', 'sun'];
/** A day as the valve keeps it, from [['00:00', 16], ['06:30', 21], …]. */
const trvDay = (...p) => Array.from({ length: 6 }, (_, i) => p[Math.min(i, p.length - 1)]).map(([t, c]) => { const [hh, mm] = t.split(':').map(Number); return (hh * 60 + mm).toString(16).padStart(4, '0') + Math.round(c * 10).toString(16).padStart(4, '0'); }).join('');
export const trvWeek = (weekday, weekend = weekday) => Object.fromEntries(TRV_DAYS.map((d, i) => [d, trvDay(...(i < 5 ? weekday : weekend))]));

/** A whole house: eight valves with their own weeks (screenshots, and tests of the Heating screen's layout). */
export function houseThings() {
  const trv = (n, name, week, p) => ({ itemType: 1, index: n, itemData: { deviceid: `h-${name.toLowerCase().split(' ')[0]}`, name: `${name} radiator`, online: true, extra: { uiid: 7017 }, params: { workMode: '2', manTargetTemp: 200, autoTargetTemp: 190, ecoTargetTemp: 70, workState: '0', battery: 100, ...week, ...p } } });
  const flat = (c) => [['00:00', c]], day = (from, to, on, off) => [['00:00', off], [from, on], [to, off]];
  return [
    { itemType: 1, index: 0, itemData: { deviceid: '1000bridge', name: 'Zigbee Bridge Pro', online: true, extra: { uiid: 168 }, params: {} } },
    trv(1, 'Hallway', trvWeek(day('06:00', '21:00', 19, 16)), { temperature: '193', curTargetTemp: 190 }),
    trv(2, 'Kitchen', trvWeek(day('06:30', '21:00', 21, 16)), { temperature: '202', curTargetTemp: 210, workState: '1' }),
    trv(3, 'Living room', trvWeek(day('07:30', '17:00', 20.5, 12), flat(12)), { temperature: '205', curTargetTemp: 205 }),
    trv(4, 'Master bedroom', trvWeek(day('08:00', '18:00', 16, 18), flat(18)), { temperature: '176', curTargetTemp: 160 }),
    trv(5, 'Nursery', trvWeek(flat(19)), { temperature: '183', curTargetTemp: 190, workState: '1' }),
    trv(6, 'Spare bedroom', trvWeek(day('07:30', '17:00', 20.5, 16), flat(16)), { temperature: '198', curTargetTemp: 205, workState: '1' }),
    trv(7, 'TV room', trvWeek(day('06:30', '21:00', 21, 16)), { temperature: '209', curTargetTemp: 210 }),
    trv(8, 'Utility room', trvWeek(flat(16)), { temperature: '184', curTargetTemp: 160 }),
  ];
}

/** A made-up floor plan for those valves, as the relay keeps it. The bathroom has no valve; the kitchen is open to the TV room. */
export function housePlan() {
  const box = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  return { floors: [
    { name: 'Ground floor', outline: box(0, 0, 300, 480), walls: [[6, 250, 14, 50]], windows: [[60, 3, 150, 3], [40, 477, 130, 477]], doors: [[182, 350, 182, 390], [188, 180, 188, 210]], stairs: [[230, 340, 64, 80]], rooms: [
      { id: 'h-kitchen', shape: box(6, 6, 180, 160), heater: [12, 40, 12, 90], open: { id: 'h-tv', line: [6, 166, 186, 166] } },
      { id: 'h-tv', shape: box(6, 166, 180, 144), heater: [12, 190, 12, 240] },
      { id: 'h-utility', name: 'Utility', shape: box(192, 6, 102, 160), heater: [288, 40, 288, 80] },
      { name: 'WC', shape: box(192, 172, 102, 80) },
      { id: 'h-living', shape: box(6, 316, 174, 158), heater: [50, 468, 120, 468] },
      { id: 'h-hallway', shape: [[186, 316], [186, 258], [294, 258], [294, 474], [186, 474]], box: [186, 258, 108, 80], heater: [192, 400, 192, 440] }] },
    { name: 'First floor', outline: box(0, 0, 300, 330), walls: [], windows: [[60, 3, 130, 3], [50, 327, 130, 327], [220, 327, 270, 327]], doors: [[183, 120, 183, 150]], stairs: [[230, 150, 64, 60]], rooms: [
      { id: 'h-spare', shape: box(6, 6, 174, 150), heater: [60, 12, 130, 12] },
      { name: 'Bathroom', shape: box(186, 6, 108, 90) },
      { name: 'Landing', shape: box(186, 102, 108, 108), box: [186, 102, 108, 40] },
      { id: 'h-master', shape: box(6, 162, 174, 162), heater: [55, 318, 125, 318] },
      { id: 'h-nursery', shape: box(186, 216, 108, 108), heater: [220, 318, 270, 318] }] },
  ] };
}

/** Gas and electricity as the panel leaves them with the relay: made up, but steady from run to run. Gas is read once a day. */
export function houseEnergy(now, tz = 'Europe/London') {
  const wobble = (n) => ((n * 7919) % 17) / 17 - 0.5;
  const today = startOfDay(now, tz), bar = (start, end, kwh, rate, standingP, inProgress = false) => ({ start, end, kwh, pence: kwh * rate + standingP, standingP, inProgress });
  const elecHour = (t) => { const hr = new Date(t).getUTCHours(); return hr < 6 ? 0.12 : hr >= 16 && hr < 21 ? 0.75 + 0.3 * wobble(t / 3600e3) : 0.33 + 0.2 * wobble(t / 3600e3); };
  const hoursOf = (d) => Array.from({ length: 24 }, (_, i) => d + i * 3600e3).filter((t) => t < now).map((t) => { const part = t + 3600e3 > now; return bar(t, t + 3600e3, elecHour(t) * (part ? 0.5 : 1), 24.6, 2.2, part); });
  const daysOf = (from, to, gas) => {
    const out = [];
    for (let i = 0, d = from; d < Math.min(to, now); d = startOfDay(from, tz, ++i)) {
      const n = Math.round(d / 864e5), late = gas && d >= startOfDay(now, tz, -1);
      if (late) out.push(bar(d, startOfDay(d, tz, 1), 0, 0, 28)); // not read yet: only its standing charge
      else out.push(gas ? bar(d, startOfDay(d, tz, 1), 44 + 26 * wobble(n), 6.2, 28) : bar(d, startOfDay(d, tz, 1), 9.2 + 4 * wobble(n + 3), 24.6, 52.8, d === today));
    }
    return out;
  };
  const yr = yearOf(now, tz), months = (gas) => Array.from({ length: 12 }, (_, i) => monthOf(yr.start + (i * 30.5 + 5) * 864e5, 0, tz)).filter((m) => m.start < now)
    .map((m) => bar(m.start, m.end, gas ? [1400, 1180, 900, 520, 240, 150, 140, 150, 230, 620, 980, 1300][m.month - 1] : 270 + 40 * wobble(m.month), gas ? 6.2 : 24.6, gas ? 860 : 1600, m.end > now));
  const pid = 'p', both = (key, elec, gas) => ({ [key]: { pid, elec, gas, has: { elec: true, gas: true } } });
  const m0 = monthOf(now, 0, tz), m1 = monthOf(now, -1, tz), y = startOfDay(now, tz, -1);
  return packEnergy({
    pid, days: { ...both(dayKey(today, tz), hoursOf(today), []), ...both(dayKey(y, tz), hoursOf(y), []) },
    ranges: { ...both(m0.key, daysOf(m0.start, m0.end, false), daysOf(m0.start, m0.end, true)), ...both(m1.key, daysOf(m1.start, m1.end, false), daysOf(m1.start, m1.end, true)), ...both(yr.key, months(false), months(true)) },
    heating: { sizes: { 'h-living': 'l' }, noValve: 's', baseKwh: 6, gasP: 8.5 },
  });
}

/** The relay's heating log for those valves, as it answers /radiators/usage: made up, but steady from run to run. */
export function heatUsage(things, now, back = 20) {
  const ids = things.map((t) => t.itemData).filter((d) => d.extra.uiid === 7017);
  const days = {};
  for (let n = back; n >= 0; n--) {
    const key = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date(now - n * 864e5));
    const part = n ? 1 : (((now / 60e3) % 1440) + 60) / 1440;
    const rooms = Object.fromEntries(ids.map((d, i) => [d.deviceid, Math.round((60 + ((i * 53 + n * 37) % 170)) * part * (/utility|cloak/i.test(d.name) ? 0.15 : 1))]));
    days[key] = { boiler: Math.round(Math.max(...Object.values(rooms)) * 1.25), rooms };
  }
  const slot = 1800e3, start = Math.floor(now / slot) - 47;
  const temps = {}, heat = {};
  ids.forEach((d, i) => {
    const c = Number(d.params.temperature);
    temps[d.deviceid] = Array.from({ length: 48 }, (_, k) => { const left = 47 - k; return Math.round(c - 10 * Math.min(1, left / 7) * (1 + (i % 3) * 0.6) + 4 * Math.sin((k + i * 3) / 3) * Math.min(1, left / 4)); });
    heat[d.deviceid] = Array.from({ length: 48 }, (_, k) => { const at = new Date((start + k) * slot).getUTCHours() + 1; return at >= 6 && at < 21 && (k * 7 + i * 11) % 5 < 3 && !/utility/i.test(d.name) ? 8 + ((k * 5 + i * 7) % 20) : 0; });
  });
  return { recording: true, today: Object.keys(days).at(-1), days, trace: { slotMinutes: 30, agoMs: now - Math.floor(now / slot) * slot, temps, heat } };
}

/** A realistic Agile day: cheap overnight, solar dip at lunch, 4–7pm peak. Pence inc VAT. */
export function agilePrice(ms) {
  const d = new Date(ms);
  const hr = (d.getUTCHours() + 1) % 24 + d.getUTCMinutes() / 60; // BST-ish local hour for shape only
  let p = 17 + 5 * Math.sin(((hr - 9) / 24) * 2 * Math.PI);
  if (hr >= 2 && hr < 5.5) p -= 10;
  if (hr >= 12 && hr < 14.5) p -= 8;
  if (hr >= 16 && hr < 19) p += 14;
  if (hr >= 3 && hr < 4) p = -1.2; // a plunge slot
  return Math.round(p * 100) / 100;
}

/** Octopus REST results (newest first, like the real API), from `from` to `to`, 30-min slots. */
export function rateResults(from, to) {
  const out = [];
  for (let t = from; t < to; t += 1800e3) {
    out.push({ value_exc_vat: +(agilePrice(t) / 1.05).toFixed(4), value_inc_vat: agilePrice(t), valid_from: new Date(t).toISOString().replace('.000', ''), valid_to: new Date(t + 1800e3).toISOString().replace('.000', ''), payment_method: null });
  }
  return out.reverse();
}

/** kWh used in the half hour starting at `t` (the Home Mini and the smart meter agree). */
export const usedKwh = (t) => (180 + (Math.floor(t / 1800e3) % 5) * 60) / 1000;

export function telemetry(now, dayStart, stopsAt = Infinity, end = Infinity) {
  const rows = [];
  for (let t = dayStart; t <= Math.min(now, stopsAt) && t < end; t += 1800e3) {
    rows.push({ readAt: new Date(t).toISOString(), consumption: 1000, consumptionDelta: usedKwh(t) * 1000, demand: 520 + ((t / 1800e3) % 7) * 40, export: 0 });
  }
  return rows;
}

/** Smart meter readings (REST), oldest first: every half hour until `until` (readings arrive late). */
export function consumptionResults(from, to, until) {
  const out = [];
  for (let t = from; t < Math.min(to, until); t += 1800e3) {
    out.push({ consumption: usedKwh(t), interval_start: new Date(t).toISOString().replace('.000Z', 'Z'), interval_end: new Date(t + 1800e3).toISOString().replace('.000Z', 'Z') });
  }
  return out;
}

export function weather(now) {
  const days = [...Array(5)].map((_, i) => new Date(now + i * 864e5).toISOString().slice(0, 10));
  return {
    current: { time: new Date(Math.floor((now + 3600e3) / 900e3) * 900e3).toISOString().slice(0, 16), temperature_2m: 14.2, apparent_temperature: 12.6, weather_code: 2, is_day: 1, wind_speed_10m: 9, relative_humidity_2m: 71, precipitation: 0 },
    daily: {
      time: days,
      weather_code: [2, 61, 3, 0, 80],
      temperature_2m_max: [17.4, 15.1, 16.3, 19.2, 18.0],
      temperature_2m_min: [9.1, 10.4, 8.2, 9.3, 11.0],
      precipitation_probability_max: [10, 80, 20, 0, 60],
      sunrise: days.map((d) => `${d}T06:53`),
      sunset: days.map((d) => `${d}T18:55`),
    },
  };
}

export function calendarEvents(dayStart, { xss = false } = {}) {
  const at = (hours) => new Date(dayStart + hours * 3600e3).toISOString();
  const date = (offset) => new Date(dayStart + offset * 864e5 + 12 * 3600e3).toISOString().slice(0, 10);
  return {
    family: [
      { id: 'bin', summary: 'Bin day – recycling', start: { date: date(0) }, end: { date: date(1) } },
      { id: 'school', summary: 'School run', start: { dateTime: at(8.25) }, end: { dateTime: at(8.75) } },
      { id: 'dentist', summary: 'Dentist – Sam', location: 'High St Dental', start: { dateTime: at(11.5) }, end: { dateTime: at(12.5) } },
      { id: 'swim', summary: 'Swimming lessons', start: { dateTime: at(16.75) }, end: { dateTime: at(17.75) } },
      { id: 'dinner', summary: 'Dinner with Alex & Jo', location: 'The Crown', start: { dateTime: at(19.5) }, end: { dateTime: at(22) } },
      { id: 'parkrun', summary: 'Parkrun', start: { dateTime: at(24 + 9) }, end: { dateTime: at(24 + 10) } },
      { id: 'boiler', summary: xss ? '<img src=x onerror="window.__xss=1">Boiler service' : 'Boiler service', start: { dateTime: at(24 + 13) }, end: { dateTime: at(24 + 14) } },
    ],
  };
}

export function thermostat() {
  return {
    name: THERMO_ID, type: 'sdm.devices.types.THERMOSTAT',
    traits: {
      'sdm.devices.traits.Info': { customName: '' },
      'sdm.devices.traits.Temperature': { ambientTemperatureCelsius: 20.54 },
      'sdm.devices.traits.Humidity': { ambientHumidityPercent: 48 },
      'sdm.devices.traits.ThermostatMode': { mode: 'HEAT' },
      'sdm.devices.traits.ThermostatEco': { mode: 'OFF', heatCelsius: 16 },
      'sdm.devices.traits.ThermostatHvac': { status: 'HEATING' },
      'sdm.devices.traits.ThermostatTemperatureSetpoint': { heatCelsius: 21 },
    },
    parentRelations: [{ parent: 'enterprises/proj-123/structures/S/rooms/R', displayName: 'Hallway' }],
  };
}

export function camera() {
  return {
    name: CAMERA_ID, type: 'sdm.devices.types.CAMERA',
    traits: {
      'sdm.devices.traits.Info': { customName: 'Front door' },
      'sdm.devices.traits.CameraLiveStream': { supportedProtocols: ['WEB_RTC'], videoCodecs: ['H264'], audioCodecs: ['OPUS'] },
    },
  };
}

/** Settings for a household that left Octopus: usage from Bright, on a fixed price. */
export function brightSettings(now) {
  const s = fullSettings(now);
  s.octopus = { account: '', apiKey: '', discovered: null };
  s.energy = { source: 'bright', unitRate: 26.64, standing: 47.35 };
  s.bright = { username: 'sam@example.com', password: 'bright-pass', proxy: '', discovered: null };
  return s;
}

export const FUSE_PHONE = '+447700900123';
export const FUSE_RELAY = 'https://fuse-relay.example.workers.dev';

/** Settings for a household on Fuse: electricity and gas from the Fuse app, signed in (see openPanel's `fuse`). */
export function fuseSettings(now) {
  const s = fullSettings(now);
  s.octopus = { account: '', apiKey: '', discovered: null };
  s.energy = { source: 'fuse', unitRate: 0, standing: 0 };
  s.fuse = { phone: '07700 900123', proxy: '', premisesId: 'prem-1', premisesName: '1 Test Street' };
  return s;
}

/** Settings as they'd look after a complete setup. */
/** Settings for the radiators relay (opt-in: openPanel's `radiators: true`). */
export const radiatorSettings = () => ({ relay: RAD_RELAY, key: RAD_KEY });

export function fullSettings(now) {
  return {
    octopus: { account: ACCOUNT, apiKey: 'sk_test_key', pollSeconds: 60, discovered: { tariff: TARIFF, product: 'AGILE-24-10-01', mpan: '1900026354329', serial: '22L4132637', deviceId: '00-11-22-33-44-55-66-77', at: now } },
    google: { clientId: 'cid.apps.googleusercontent.com', clientSecret: 'secret', projectId: 'proj-123', refreshToken: 'rt-123', scopes: 'https://www.googleapis.com/auth/sdm.service https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/tasks', calendars: [{ id: 'family@group.calendar.google.com', name: 'Family', color: '#4f9cff' }], shoppingList: { id: 'shop', name: 'Shopping' }, cameraId: CAMERA_ID, thermostatId: THERMO_ID },
    weather: { lat: 51.5, lon: -0.12, place: 'Westminster' },
    kia: { url: KIA_URL, key: KIA_KEY },
    spotify: { clientId: 'sp-client' }, // connected only when a test also seeds the sign-in (openPanel spotify: true)
    panel: { cameraName: 'Front door', cameraBattery: true, launcher: 'auto' },
  };
}

/**
 * Install fake network for a Playwright page. Returns a log of calls, and `fail` to make a
 * service return errors (e.g. fail.add('octopus')).
 */
export async function installMocks(page, { now, dayStart, fail = new Set(), kiaReading, xss = false, homeMiniStopsAt, readingsUntil, brightUntil, glow = false, brightAccount = 'one', fuseUntil, fuseNoGas = false, fuseNoElec = false, boiler, house = false, oldRelay = false, relay14 = false, energy, plan, heatLog } = {}) {
  const calls = [];
  const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  const kiaPayload = await encryptReading(kiaReading || { battery: 78, range: 182, charging: false, plugged: false, updated: now - 2 * 3600e3 }, KIA_KEY);

  await page.route(/^https:\/\/api\.octopus\.energy\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    calls.push({ service: 'octopus', url: req.url(), headers: req.headers(), body: req.postData() });
    if (fail.has('octopus')) return json(route, { detail: 'Service unavailable' }, 503);
    if (url.pathname === '/v1/graphql/' && fail.has('graphql')) return json(route, { errors: [{ message: 'Invalid API key.', extensions: { errorCode: 'KT-CT-1138' } }] });
    if (url.pathname.includes('/standard-unit-rates/') && fail.has('rates')) return json(route, { detail: 'Service unavailable' }, 503);
    // Only the long lookups (the price averages ask for 1500 a page): the panel's own prices still work.
    if (url.pathname.includes('/standard-unit-rates/') && fail.has('rate-history') && url.searchParams.get('page_size') === '1500') return json(route, { detail: 'Service unavailable' }, 503);
    if (url.pathname === '/v1/graphql/') {
      const q = JSON.parse(req.postData() || '{}').query || '';
      if (q.includes('obtainKrakenToken')) {
        const exp = Math.floor(now / 1000) + 3600;
        const token = `h.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`;
        return json(route, { data: { obtainKrakenToken: { token, refreshToken: 'krt', refreshExpiresIn: exp + 86400 } } });
      }
      if (q.includes('smartMeterTelemetry')) {
        // Any range, like the real service (the panel asks for today; the averages for past days).
        const from = Date.parse(/start: "([^"]+)"/.exec(q)?.[1]), to = Date.parse(/end: "([^"]+)"/.exec(q)?.[1]);
        return json(route, { data: { smartMeterTelemetry: telemetry(now, Number.isFinite(from) ? from : dayStart, homeMiniStopsAt, Number.isFinite(to) ? to : Infinity) } });
      }
      if (q.includes('electricityAgreements')) {
        return json(route, { data: { account: { electricityAgreements: [{ meterPoint: { mpan: '1900026354329', direction: 'IMPORT', meters: [{ serialNumber: '22L4132637', smartImportElectricityMeter: { deviceId: '00-11-22-33-44-55-66-77' } }], agreements: [{ validFrom: '2025-01-01T00:00:00+00:00', validTo: null, tariff: { productCode: 'AGILE-24-10-01', tariffCode: TARIFF } }] } }] } } });
      }
      return json(route, { errors: [{ message: 'unknown query' }] });
    }
    if (url.pathname.includes('/standard-unit-rates/')) {
      const from = Date.parse(url.searchParams.get('period_from'));
      let to = Date.parse(url.searchParams.get('period_to'));
      // Like the real service: tomorrow's prices only exist after 4pm UK time.
      const publishedUntil = now >= dayStart + 16 * 3600e3 ? dayStart + 2 * 864e5 : dayStart + 864e5;
      to = Math.min(to, publishedUntil);
      // Pages, newest first, like the real service.
      const all = rateResults(from, to);
      const size = Math.min(1500, Number(url.searchParams.get('page_size')) || 100);
      const page = Number(url.searchParams.get('page')) || 1;
      const next = page * size < all.length ? new URL(url) : null;
      next?.searchParams.set('page', String(page + 1));
      return json(route, { count: all.length, next: next ? next.toString() : null, previous: null, results: all.slice((page - 1) * size, page * size) });
    }
    if (/^\/v1\/electricity-meter-points\/[^/]+\/meters\/[^/]+\/consumption\/$/.test(url.pathname)) {
      if (req.headers().authorization !== `Basic ${Buffer.from('sk_test_key:').toString('base64')}`) return json(route, { detail: 'Authentication credentials were not provided.' }, 401);
      if (fail.has('usage')) return json(route, { detail: 'Service unavailable' }, 503);
      // By default the meter's readings are in up to midnight (yesterday complete).
      const results = consumptionResults(Date.parse(url.searchParams.get('period_from')), Date.parse(url.searchParams.get('period_to')), readingsUntil ?? dayStart);
      return json(route, { count: results.length, next: null, previous: null, results });
    }
    if (url.pathname.includes('/standing-charges/')) return json(route, { results: [{ value_exc_vat: 45.6, value_inc_vat: 47.88, valid_from: '2025-04-01T00:00:00Z', valid_to: null }] });
    return json(route, { detail: 'Not found' }, 404);
  });

  // Hildebrand's Glowmarkt API (the Bright app). Readings are about 40 minutes behind, as Bright's
  // usually are; with \`glow\`, a Glow display gives live watts.
  await page.route(/^https:\/\/api\.glowmarkt\.com\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const h = req.headers();
    calls.push({ service: 'bright', url: req.url(), path: url.pathname.replace('/api/v0-1', ''), method: req.method(), headers: h, body: req.postData() });
    if (fail.has('bright-blocked')) return route.abort('failed'); // as a browser sees a missing CORS header
    if (h.applicationid !== 'b0f1b774-a586-4f72-9edd-27ead8aa7a8d') return json(route, { error: 'unknown application' }, 400);
    if (url.pathname === '/api/v0-1/auth') {
      const b = JSON.parse(req.postData() || '{}');
      if (fail.has('bright-auth') || b.password !== 'bright-pass') return json(route, { valid: false, error: 'invalid credentials' }, 401);
      return json(route, { valid: true, token: 'glow-token-1', exp: Math.floor(now / 1000) + 7 * 86400 });
    }
    if (h.token !== 'glow-token-1') return json(route, { error: 'invalid token' }, 401);
    if (fail.has('bright')) return json(route, { error: 'Service unavailable' }, 503);
    // As the real API: the list names each place's resources by ID only; what they are comes from
    // /virtualentity/{id}/resources. brightAccount: 'one' (the usual "DCC Sourced"), 'two-places'
    // (another place listed first, whose meter has no readings), 'adhoc' (an "adhoc" consumption
    // resource listed before the DCC one, with readings right up to now even while the DCC ones lag),
    // 'broken-place' (an old place listed first whose resource list fails).
    const places = {
      one: [{ veId: 've-1', name: 'DCC Sourced', resources: [
        { resourceId: 'res-gas', classifier: 'gas.consumption', name: 'gas consumption', description: 'DCC SM profile reads' },
        { resourceId: 'res-elec', classifier: 'electricity.consumption', name: 'electricity consumption', description: 'DCC SM profile reads' },
        { resourceId: 'res-elec-cost', classifier: 'electricity.consumption.cost', name: 'electricity cost' },
      ] }],
      'two-places': [
        { veId: 've-0', name: 'Flat', resources: [{ resourceId: 'res-empty', classifier: 'electricity.consumption', name: 'electricity consumption' }] },
        { veId: 've-1', name: 'House', resources: [{ resourceId: 'res-elec', classifier: 'electricity.consumption', name: 'electricity consumption' }] },
      ],
      'broken-place': [
        { veId: 've-old', name: 'Old flat', resources: [{ resourceId: 'res-gone', classifier: 'electricity.consumption' }] },
        { veId: 've-1', name: 'DCC Sourced', resources: [{ resourceId: 'res-elec', classifier: 'electricity.consumption', name: 'electricity consumption', description: 'DCC SM profile reads' }] },
      ],
      adhoc: [{ veId: 've-1', name: 'DCC Sourced', resources: [
        { resourceId: 'res-adhoc', classifier: 'electricity.consumption', name: 'adhoc electricity consumption' },
        { resourceId: 'res-elec', classifier: 'electricity.consumption', name: 'electricity consumption', description: 'DCC SM profile reads' },
      ] }],
    }[brightAccount];
    if (url.pathname === '/api/v0-1/virtualentity') {
      return json(route, places.map((ve) => ({ veId: ve.veId, name: ve.name, applicationId: 'b0f1b774-a586-4f72-9edd-27ead8aa7a8d', resources: ve.resources.map((r) => ({ resourceId: r.resourceId, resourceTypeId: `type-${r.resourceId}` })) })));
    }
    const ve = /^\/api\/v0-1\/virtualentity\/([^/]+)\/resources$/.exec(url.pathname);
    if (ve) {
      if (ve[1] === 've-old') return json(route, { error: 'Not found' }, 404);
      const place = places.find((p) => p.veId === ve[1]);
      return place ? json(route, { veId: place.veId, name: place.name, resources: place.resources.map((r) => ({ ...r, baseUnit: 'kWh', active: true })) }) : json(route, { error: 'Not found' }, 404);
    }
    const m = /^\/api\/v0-1\/resource\/([^/]+)\/(readings|current|catchup)$/.exec(url.pathname);
    if (m && ['res-elec', 'res-empty', 'res-adhoc'].includes(m[1])) {
      if (m[2] === 'catchup') return json(route, { data: { valid: true } });
      // glow: true = a reading 8 s old; a number = the time of the display's newest reading (it has stopped).
      if (m[2] === 'current') return json(route, glow && m[1] === 'res-elec' ? { data: [[Math.floor((typeof glow === 'number' ? glow : now - 8e3) / 1000), 742]], units: 'W' } : { data: [], units: 'W' });
      // offset=0: times are UTC with no zone. Half hours, or (period P1D) daily totals from UTC midnight.
      const from = Date.parse(`${url.searchParams.get('from')}Z`), to = Date.parse(`${url.searchParams.get('to')}Z`);
      const period = url.searchParams.get('period');
      const until = brightUntil ?? now - 40 * 60e3;
      const has = (t) => m[1] !== 'res-empty' && t + 1800e3 <= (m[1] === 'res-adhoc' ? now - 40 * 60e3 : until);
      const query = { from: url.searchParams.get('from'), to: url.searchParams.get('to'), period, function: 'sum' };
      if (fail.has('bright-empty')) return json(route, { status: 'OK', name: 'electricity consumption', resourceId: m[1], query, data: [], units: 'kWh' });
      const data = [];
      if (period === 'P1D') {
        for (let d = Math.floor(from / 864e5) * 864e5; d < to; d += 864e5) {
          let k = null;
          for (let t = d; t < d + 864e5; t += 1800e3) if (has(t)) k = (k ?? 0) + usedKwh(t);
          data.push([d / 1000, k]);
        }
      } else {
        for (let t = from; t < to; t += 1800e3) data.push([t / 1000, has(t) ? usedKwh(t) : null]);
      }
      return json(route, { status: 'OK', name: 'electricity consumption', resourceId: m[1], classifier: 'electricity.consumption', query, data, units: 'kWh' });
    }
    return json(route, { error: 'Not found' }, 404);
  });

  // Fuse Energy's private API (the Fuse app), on its two hosts and, for the relay test, a relay in front.
  // Sign in with +447700900123 and the code 123456 (with `fuse-dob`, after the date of birth 1965-03-04).
  // Tokens rotate on every refresh and the old refresh token dies at once, as Fuse's do. Charts are hourly:
  // complete hours up to `fuseUntil` (default: the start of this hour), then the hour in progress with a
  // climbing value (it steps at half past), then forecasts. Fail flags: fuse-blocked (as CORS), fuse-sms-wait,
  // fuse-dob, fuse-signed-out (refresh refused), fuse-426, fuse-no-gas-today, fuse-empty, fuse-premises-once
  // (the first look-up of the property fails), fuse-gas-standing-only (gas bars with a standing charge but no usage).
  const fuseSrv = { n: 1, premisesFails: fail.has('fuse-premises-once') ? 1 : 0 };
  const fuseTok = () => ({ access_token: `fuse-acc-${fuseSrv.n}`, refresh_token: `fuse-ref-${fuseSrv.n}` });
  const pad = (n) => String(n).padStart(2, '0');
  const trunc2 = (x) => (Math.floor(x * 100 + 1e-9) / 100).toFixed(2);
  const gasHour = (h) => (h >= 6 && h < 9 ? 2.9 : h >= 17 && h < 22 ? 2.1 : 0.25);
  const dobQuestion = { key: 'DATE_OF_BIRTH', title: 'Date of birth', type: 'DATE' };
  await page.route(/^https:\/\/(api\.fuseenergy\.com|www\.fuseenergy\.com|fuse-relay\.example\.workers\.dev)\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const h = req.headers();
    const path = url.pathname.replace(/^\/web(?=\/api\/trpc)/, ''); // a relay maps /web/… to the website
    const body = req.postData() ? JSON.parse(req.postData()) : undefined;
    calls.push({ service: 'fuse', host: url.host, url: req.url(), path, method: req.method(), headers: h, body });
    if (fail.has('fuse-blocked')) return route.abort('failed'); // as a browser sees a missing CORS header
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    if (path === '/api/trpc/phoneSignIn') {
      if (body?.phone !== FUSE_PHONE) return json(route, { result: { data: { error: { errorCode: 'incorrect_phone_number' } } } });
      if (fail.has('fuse-sms-wait')) return json(route, { error: { json: { message: 'Too soon', code: -32600, data: { code: 'issue_otp_premature_retry' } } } });
      return json(route, { result: { data: {} } });
    }
    if (!h['device-id']) return json(route, { status_string: 'missing_device_id' }, 400);
    if (path === '/api/v3/auth') {
      const type = body?.challenge_type;
      if (type === 'INITIAL') {
        if (body.data?.data?.phone_number !== FUSE_PHONE) return json(route, { status_string: 'unknown_user' }, 400);
        return json(route, { auth_flow_token: 'flow-1', challenge_type: 'PHONE_OTP', data: {} });
      }
      if (!/^Bearer flow-/.test(h.authorization || '')) return json(route, { status_string: 'bad_flow' }, 401);
      if (type === 'PHONE_OTP') {
        if (body.data?.code !== '123456') return json(route, { status_string: 'invalid_code' }, 400);
        if (fail.has('fuse-dob')) return json(route, { challenge_type: 'ADDITIONAL_INFO', auth_flow_token: 'flow-2', data: { title: 'Verify your date of birth', subtitle: 'Fuse needs to check it is you', questions: [dobQuestion] } });
        return json(route, { challenge_type: 'AUTHORIZED', data: fuseTok() });
      }
      if (type === 'ADDITIONAL_INFO') {
        if (body.data?.responses?.DATE_OF_BIRTH !== '1965-03-04') return json(route, { challenge_type: 'ADDITIONAL_INFO', auth_flow_token: 'flow-3', data: { title: 'That does not match', questions: [dobQuestion] } });
        return json(route, { challenge_type: 'AUTHORIZED', data: fuseTok() });
      }
      return json(route, { status_string: 'unsupported' }, 400);
    }
    if (path === '/api/v1/auth/refresh') {
      if (fail.has('fuse-signed-out') || body?.refresh_token !== fuseTok().refresh_token) return json(route, { status_string: 'refresh_failed' }, 401);
      fuseSrv.n++;
      return json(route, fuseTok());
    }
    if (fail.has('fuse-426')) return json(route, { status_string: 'app_version_too_old' }, 426);
    if (fail.has('fuse-signed-out') || h.authorization !== `Bearer ${fuseTok().access_token}`) return json(route, { status_string: 'token_expired' }, 401);
    if (path === '/api/v2/customer/premises' && fuseSrv.premisesFails-- > 0) return json(route, { error: 'Service unavailable' }, 503);
    if (path === '/api/v2/customer/premises') return json(route, [{ premises: { id: 'prem-1', address_line_1: '1 Test Street' }, supplies: [], default_date_uk: '2026-05-25' }]);
    const m = /^\/api\/v1\/premises\/([^/]+)\/chart$/.exec(path);
    if (!m || m[1] !== 'prem-1') return json(route, { error: 'Not found' }, 404);
    const [y, mo, d] = ['year', 'month', 'day'].map((k) => +url.searchParams.get(k));
    if (fail.has('fuse-range-fails') && !d) return json(route, { error: 'Service unavailable' }, 503); // the month and year charts only
    const hourStart = Math.floor(now / 3600e3) * 3600e3;
    const elecUntil = fuseUntil ?? hourStart;
    const gasUntil = fail.has('fuse-no-gas-today') ? dayStart : elecUntil;
    const flat = fail.has('fuse-gas-flat'); // gas shared out evenly through the day: the same figure every hour
    const rate = (fuel) => (fuel === 'gas' ? 0.0687 : 0.2664), standingH = (fuel) => (fuel === 'gas' ? 0.28 : 0.4735) / 24;
    const midnightOf = (yy, mm, dd) => { const ymd = `${yy}-${pad(mm)}-${pad(dd)}`; return Date.parse(`${ymd}T00:00:00Z`) - (ymd >= '2026-03-29' && ymd < '2026-10-25' ? 3600e3 : 0); }; // UK midnight
    // One hour of one fuel: what it truly was (full), and what Fuse reports (realised hours only, the hour in
    // progress climbing; later hours are forecasts).
    const hourOf = (fuel, start, spread) => {
      const until = fuel === 'gas' ? gasUntil : elecUntil;
      const lh = new Date(start + 3600e3).getUTCHours();
      const full = fuel === 'gas' ? (spread ? 0.37 : gasHour(lh)) : +(usedKwh(start) + usedKwh(start + 1800e3)).toFixed(3);
      const done = start + 3600e3 <= until, nowIn = start === until && start <= now && now < start + 3600e3;
      let kwh = done ? full : nowIn ? (now - start >= 1800e3 ? +(full / 2).toFixed(3) : 0) : 0;
      if (fuel === 'gas' && fail.has('fuse-gas-standing-only') && (done || nowIn)) kwh = 0;
      return { kwh, full, realised: done || nowIn };
    };
    const money = (usage, standing) => ({ amount: trunc2(usage + standing), currency: 'GBP' });
    const entry = (fuel, index, hours, kind) => { // a bar for some hours (one hour, a day or a month)
      const real = hours.filter((x) => x.realised);
      const kwh = real.reduce((t, x) => t + x.kwh, 0), usage = kwh * rate(fuel), standing = real.length * standingH(fuel);
      const ok = real.length > 0 && kind !== 'forecast';
      const shown = ok ? kwh : hours.reduce((t, x) => t + x.full, 0); // a forecast shows something non-zero, to prove it is ignored
      return { bar: { index, kWh: String(+shown.toFixed(3)), money: money(ok ? usage : shown * rate(fuel), ok ? standing : 0), type: ok ? 'REALISED' : 'FORECASTED' },
        breakdown: [{ name: 'USAGE', value: { amount: usage.toFixed(4) }, kWh: String(+kwh.toFixed(3)) }, { name: 'STANDING', value: { amount: standing.toFixed(4) }, kWh: null }] };
    };
    const hoursOfDay = (fuel, yy, mm, dd, spread) => [...Array(24).keys()].map((h) => hourOf(fuel, midnightOf(yy, mm, dd) + h * 3600e3, spread));
    const daysIn = (yy, mm) => new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    const barsFor = (fuel) => {
      if (d) { const hrs = hoursOfDay(fuel, y, mo, d, flat); return hrs.map((x, hour) => entry(fuel, { year: y, month: mo, day: d, hour }, [x])); }
      if (mo) return [...Array(daysIn(y, mo)).keys()].map((i) => entry(fuel, { year: y, month: mo, day: i + 1 }, hoursOfDay(fuel, y, mo, i + 1, false)));
      return [...Array(12).keys()].map((i) => entry(fuel, { year: y, month: i + 1 }, [...Array(daysIn(y, i + 1)).keys()].flatMap((dd) => hoursOfDay(fuel, y, i + 1, dd + 1, false))));
    };
    const local = new Date(now + 3600e3); // BST (the test dates are all in summer time)
    const padding = d ? { bar: { index: { year: y, month: mo, day: d - 1, hour: 23 }, kWh: '9', money: { amount: '9.00', currency: 'GBP' }, type: 'REALISED' } } // a neighbouring day
      : { bar: { index: mo ? { year: y, month: mo - 1 || 12, day: 28 } : { year: y - 1, month: 12 }, kWh: '9', money: { amount: '9.00', currency: 'GBP' }, type: 'REALISED' } };
    const supplies = fuseNoElec ? [] : [{ supply_fid: 's1', supply_type: 'ELEC_IMPORT', bars: fail.has('fuse-empty') ? [] : [padding, ...barsFor('elec')] }, { supply_fid: 's2', supply_type: 'ELEC_EXPORT', bars: [] }];
    if (!fuseNoGas) supplies.push({ supply_fid: 's3', supply_type: 'GAS', bars: fail.has('fuse-empty') ? [] : barsFor('gas') });
    return json(route, { current_index: { year: local.getUTCFullYear(), month: local.getUTCMonth() + 1, day: local.getUTCDate(), hour: local.getUTCHours() }, supplies });
  });

  await page.route(/^https:\/\/(oauth2\.googleapis\.com\/token|www\.googleapis\.com\/oauth2\/v4\/token)/, async (route) => {
    const body = new URLSearchParams(route.request().postData() || '');
    calls.push({ service: 'google-token', url: route.request().url(), grant: body.get('grant_type'), body: Object.fromEntries(body) });
    if (fail.has('google')) return json(route, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400);
    if (body.get('grant_type') === 'authorization_code') return json(route, { access_token: 'at-new', refresh_token: 'rt-new', expires_in: 3599, scope: 'https://www.googleapis.com/auth/sdm.service https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/tasks', token_type: 'Bearer' });
    return json(route, { access_token: 'at-refreshed', expires_in: 3599, token_type: 'Bearer' });
  });

  await page.route(/^https:\/\/oauth2\.googleapis\.com\/revoke/, (route) => {
    calls.push({ service: 'google-revoke', body: Object.fromEntries(new URLSearchParams(route.request().postData() || '')) });
    return json(route, {});
  });
  await page.route(/^https:\/\/smartdevicemanagement\.googleapis\.com\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    calls.push({ service: 'nest', url: req.url(), method: req.method(), body: req.postData(), auth: req.headers().authorization });
    if (fail.has('nest')) return json(route, { error: { message: 'Nest unavailable' } }, 503);
    if (url.pathname.endsWith(':executeCommand')) {
      const cmd = JSON.parse(req.postData());
      if (cmd.command.endsWith('GenerateWebRtcStream')) return json(route, { results: { answerSdp: 'v=0\r\nfake-answer', expiresAt: new Date(now + 5 * 60e3).toISOString(), mediaSessionId: 'session-1' } });
      return json(route, { results: {} });
    }
    if (url.pathname.endsWith('/devices')) return json(route, { devices: [camera(), thermostat()] });
    if (url.pathname.endsWith('THERMO1')) return json(route, thermostat());
    if (url.pathname.endsWith('CAM1')) return json(route, camera());
    return json(route, { error: { message: 'not found' } }, 404);
  });

  // Google Tasks: the shopping list.
  const shopping = [
    { id: 't1', title: 'Milk', status: 'needsAction', position: '00000000000000000001' },
    { id: 't2', title: 'Bread', status: 'needsAction', position: '00000000000000000002' },
    { id: 't3', title: 'Bananas', status: 'needsAction', position: '00000000000000000003' },
    { id: 't4', title: 'Washing-up liquid', status: 'needsAction', position: '00000000000000000004' },
  ];
  await page.route(/^https:\/\/www\.googleapis\.com\/tasks\/v1\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    calls.push({ service: 'tasks', method: req.method(), url: req.url(), body });
    if (fail.has('tasks')) return json(route, { error: { code: 403, message: 'Request had insufficient authentication scopes.', status: 'PERMISSION_DENIED', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', metadata: { service: 'tasks.googleapis.com' } }] } }, 403);
    if (fail.has('tasks-off')) {
      return json(route, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Google Tasks API has not been used in project 123 before or it is disabled.', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED', metadata: { service: 'tasks.googleapis.com', serviceTitle: 'Google Tasks API', activationUrl: 'https://console.developers.google.com/apis/api/tasks.googleapis.com/overview?project=123' } }] } }, 403);
    }
    if (url.pathname.endsWith('/users/@me/lists')) {
      if (req.method() === 'POST') return json(route, { id: 'shop', title: body.title });
      return json(route, { items: [{ id: 'mine', title: 'My Tasks' }, { id: 'shop', title: 'Shopping' }] });
    }
    const m = /\/lists\/([^/]+)\/tasks(?:\/([^/?]+))?/.exec(url.pathname);
    if (m && req.method() === 'GET') return json(route, { items: shopping.filter((t) => t.status !== 'completed') });
    if (m && req.method() === 'POST') { const t = { id: `t${shopping.length + 1}`, title: body.title, status: 'needsAction', position: '0' }; shopping.unshift(t); return json(route, t); }
    if (m && req.method() === 'PATCH') { const t = shopping.find((x) => x.id === decodeURIComponent(m[2])); Object.assign(t, body); return json(route, t); }
    return json(route, { error: { message: 'not found' } }, 404);
  });

  await page.route(/^https:\/\/www\.googleapis\.com\/calendar\/v3\//, async (route) => {
    const url = new URL(route.request().url());
    calls.push({ service: 'calendar', url: route.request().url() });
    if (fail.has('calendar')) return json(route, { error: { message: 'Calendar unavailable' } }, 500);
    if (url.pathname.endsWith('/calendarList')) return json(route, { items: [{ id: 'family@group.calendar.google.com', summary: 'Family', backgroundColor: '#4f9cff' }, { id: 'me@gmail.com', summary: 'me@gmail.com', primary: true, backgroundColor: '#ff7f50' }] });
    return json(route, { items: calendarEvents(dayStart, { xss }).family });
  });

  await page.route(/^https:\/\/api\.open-meteo\.com\//, (route) => {
    calls.push({ service: 'weather', url: route.request().url() });
    return fail.has('weather') ? json(route, { reason: 'down' }, 500) : json(route, weather(now));
  });
  await page.route(/^https:\/\/api\.postcodes\.io\//, (route) => json(route, { status: 200, result: { postcode: 'SW1A 1AA', latitude: 51.501, longitude: -0.1416, admin_district: 'Westminster' } }));
  await page.route(/^https:\/\/geocoding-api\.open-meteo\.com\//, (route) => json(route, { results: [{ name: 'Leeds', latitude: 53.8, longitude: -1.55 }] }));
  await page.route(/^https:\/\/raw\.githubusercontent\.com\//, (route) => {
    calls.push({ service: 'kia', url: route.request().url() });
    return fail.has('kia') ? json(route, {}, 404) : json(route, kiaPayload);
  });
  // Spotify: sign-in (PKCE), tokens that rotate, and a player on a kitchen speaker.
  const track = (name, artist) => ({ name, duration_ms: 185000, artists: [{ name: artist }], album: { images: [{ url: 'https://i.scdn.co/image/big', width: 640 }, { url: 'https://i.scdn.co/image/mid', width: 300 }, { url: 'https://i.scdn.co/image/small', width: 64 }] } });
  const sp = {
    playing: true, item: track('Here Comes the Sun', 'The Beatles'), progress: 61000, active: 'kitchen', volume: 40,
    devices: [
      { id: 'kitchen', name: 'Kitchen speaker', type: 'Speaker', supports_volume: true },
      { id: 'tablet', name: 'Lenovo TB328FU', type: 'Tablet', supports_volume: false },
    ],
  };
  let spTokens = 0;
  await page.route(/^https:\/\/accounts\.spotify\.com\/authorize/, (route) => {
    const u = new URL(route.request().url());
    calls.push({ service: 'spotify-auth', url: route.request().url() });
    const back = `${u.searchParams.get('redirect_uri')}?code=sp-code&state=${encodeURIComponent(u.searchParams.get('state'))}`;
    return route.fulfill({ status: 302, headers: { location: back } });
  });
  await page.route(/^https:\/\/accounts\.spotify\.com\/api\/token/, (route) => {
    const body = new URLSearchParams(route.request().postData() || '');
    calls.push({ service: 'spotify-token', grant: body.get('grant_type'), body: Object.fromEntries(body) });
    if (fail.has('spotify-expired')) return json(route, { error: 'invalid_grant', error_description: 'Refresh token revoked' }, 400);
    spTokens++;
    return json(route, { access_token: `sp-at-${spTokens}`, token_type: 'Bearer', expires_in: 3600, refresh_token: `sp-rt-${spTokens}`, scope: 'user-read-playback-state user-modify-playback-state' });
  });
  await page.route(/^https:\/\/api\.spotify\.com\/v1\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname.replace('/v1', '');
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    calls.push({ service: 'spotify', method: req.method(), path: p, query: url.search, body, auth: req.headers().authorization });
    const done = () => route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
    const dev = () => sp.devices.find((d) => d.id === sp.active);
    if (fail.has('spotify-idle') && !sp.active) {
      if (req.method() === 'GET' && p === '/me/player') return done();
      if (p.startsWith('/me/player/play')) return json(route, { error: { status: 404, message: 'Player command failed: No active device found', reason: 'NO_ACTIVE_DEVICE' } }, 404);
    }
    if (req.method() !== 'GET' && fail.has('spotify-premium')) return json(route, { error: { status: 403, message: 'Player command failed: Premium required', reason: 'PREMIUM_REQUIRED' } }, 403);
    if (req.method() === 'GET' && p === '/me/player') {
      const d = dev();
      return json(route, { is_playing: sp.playing, progress_ms: sp.progress, shuffle_state: false, currently_playing_type: 'track', item: sp.item, device: d && { id: d.id, name: d.name, type: d.type, is_active: true, is_restricted: false, supports_volume: d.supports_volume, volume_percent: d.supports_volume ? sp.volume : null } });
    }
    if (req.method() === 'GET' && p === '/me/player/devices') return json(route, { devices: sp.devices.map((d) => ({ ...d, is_active: d.id === sp.active, is_restricted: false, volume_percent: d.supports_volume ? sp.volume : null })) });
    if (p === '/me/player/pause') { sp.playing = false; return done(); }
    if (p === '/me/player/play') { sp.playing = true; return done(); }
    if (p === '/me/player/next') { sp.item = track('Something', 'The Beatles'); sp.progress = 0; return done(); }
    if (p === '/me/player/previous') { sp.progress = 0; return done(); }
    if (p === '/me/player/volume') { sp.volume = Number(url.searchParams.get('volume_percent')); return done(); }
    if (p === '/me/player' && req.method() === 'PUT') { sp.active = body.device_ids[0]; sp.playing = body.play !== false; if (!sp.item) sp.item = track('Here Comes the Sun', 'The Beatles'); return done(); }
    return json(route, { error: { status: 404, message: 'not found' } }, 404);
  });
  if (fail.has('spotify-idle')) { sp.active = null; sp.playing = false; sp.item = null; }
  await page.route(/^https:\/\/i\.scdn\.co\//, (route) => route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') }));
  calls.spotify = sp;

  // Google Cloud Pub/Sub: the doorbell subscription. Tests push events into calls.pubsub.queue.
  calls.pubsub = { queue: [], pulls: 0, acks: [] };
  let ackN = 0;
  await page.route(/^https:\/\/pubsub\.googleapis\.com\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'POST' } });
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    if (fail.has('pubsub-404')) return json(route, { error: { code: 404, message: `Resource not found (resource=panel-doorbell).`, status: 'NOT_FOUND' } }, 404);
    if (fail.has('pubsub-disabled')) return json(route, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Cloud Pub/Sub API has not been used in project 555 before or it is disabled.', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED', metadata: { service: 'pubsub.googleapis.com', serviceTitle: 'Cloud Pub/Sub API', consumer: 'projects/555' } }] } }, 403);
    if (url.pathname.endsWith(':acknowledge')) { calls.pubsub.acks.push(...body.ackIds); return json(route, {}); }
    if (url.pathname.endsWith(':pull')) {
      calls.pubsub.pulls++;
      calls.pubsub.lastPull = { url: req.url(), body, auth: req.headers().authorization };
      if (!calls.pubsub.queue.length) await new Promise((r) => setTimeout(r, 250)); // Google holds an empty pull a while
      const got = calls.pubsub.queue.splice(0);
      return json(route, got.length ? { receivedMessages: got.map((ev) => ({ ackId: `ack-${++ackN}`, message: { data: Buffer.from(JSON.stringify(ev)).toString('base64'), messageId: String(ackN), publishTime: ev.timestamp } })) } : {});
    }
    return json(route, { error: { code: 404, message: 'not found' } }, 404);
  });

  // The radiators relay: the real worker (relay/radiators-relay.js), in front of a fake eWeLink. The page is
  // served from 127.0.0.1, so the mock says the request came from the panel's real address, and lets the test
  // page read the answer. `fail`: 'radiators' (eWeLink down), 'radiator-offline' (a change doesn't go through).
  const ewelink = { things: house ? houseThings() : trvThings() };
  const fakeKv = new Map([['ewelink', JSON.stringify({ at: 'at-test', rt: 'rt-test', atExpires: Date.now() + 20 * 864e5, rtExpires: Date.now() + 50 * 864e5, region: 'eu', renewed: Date.now() })]]);
  // `boiler`: the boiler rule's last decision, as the relay keeps it (the rule itself is tested in the unit tests).
  if (boiler) fakeKv.set('boiler', JSON.stringify(boiler));
  // `energy`: gas and electricity readings the panel has left there (houseEnergy), or { at, data }.
  if (energy) fakeKv.set('energy', JSON.stringify(energy.data ? energy : { at: Date.now(), data: energy }));
  // `plan`: the floor plan Claude has left there (housePlan).
  if (plan) fakeKv.set('plan', JSON.stringify(plan));
  const relayEnv = { EWELINK_APP_ID: 'APPIDTEST', EWELINK_APP_SECRET: 'secret-test', ACCESS_KEY: RAD_KEY, ...(boiler ? { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'gs', NEST_PROJECT_ID: 'proj' } : {}), TOKENS: { get: async (k, t) => (fakeKv.has(k) ? (t === 'json' ? JSON.parse(fakeKv.get(k)) : fakeKv.get(k)) : null), put: async (k, v) => { fakeKv.set(k, v); }, delete: async (k) => { fakeKv.delete(k); } } };
  const relay = makeRelay({
    gap: 0,
    fetch: async (url, opts = {}) => {
      const u = new URL(String(url));
      const reply = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      calls.push({ service: 'ewelink', path: u.pathname, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : undefined });
      if (fail.has('radiators')) return reply({ error: 500, msg: 'internal error', data: {} });
      if (u.pathname === '/v2/device/thing') return reply({ error: 0, msg: '', data: { thingList: JSON.parse(JSON.stringify(ewelink.things)), total: ewelink.things.length } });
      if (u.pathname === '/v2/device/thing/status' && opts.method === 'POST') {
        if (fail.has('radiator-offline')) return reply({ error: 4002, msg: 'device control fail', data: {} });
        const { id, params } = JSON.parse(opts.body);
        const d = ewelink.things.find((t) => t.itemData.deviceid === id)?.itemData;
        Object.assign(d.params, params);
        d.params.curTargetTemp = { 0: d.params.manTargetTemp, 1: d.params.ecoTargetTemp, 2: d.params.autoTargetTemp }[d.params.workMode];
        return reply({ error: 0, msg: '', data: {} });
      }
      return reply({ error: 403, msg: 'api not found', data: {} });
    },
  });
  await page.route(/^https:\/\/radiators\.example\.workers\.dev\//, async (route) => {
    const req = route.request();
    const h = req.headers();
    calls.push({ service: 'radiators', url: req.url(), method: req.method(), headers: h, body: req.postData() ? JSON.parse(req.postData()) : undefined });
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, x-access-key', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    // The heating log is made up around the test's own clock (the relay's, by its unit tests).
    if (req.method() === 'GET' && req.url().endsWith('/radiators/usage')) return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify(heatLog === false ? { recording: false, days: {}, trace: null } : heatUsage(ewelink.things, now)) });
    const headers = { Origin: 'https://anginsemilir.github.io', ...(h['x-access-key'] ? { 'X-Access-Key': h['x-access-key'] } : {}), ...(h['content-type'] ? { 'Content-Type': h['content-type'] } : {}) };
    const res = await relay.fetch(new Request(req.url(), { method: req.method(), headers, body: req.method() === 'POST' ? req.postData() : undefined }), relayEnv);
    let body = res.status === 204 ? '' : await res.text();
    // An older relay: no version, weeks or boosts in its answers.
    if (oldRelay && body.startsWith('{')) { const j = JSON.parse(body); delete j.version; for (const r of j.radiators || []) { delete r.week; delete r.boost; } body = JSON.stringify(j); }
    // Version 1.4: it doesn't know about rooms not in use.
    if (relay14 && body.startsWith('{')) { const j = JSON.parse(body); if (j.version) j.version = '1.4.0'; for (const r of j.radiators || []) if (r.boost) { delete r.boost.away; delete r.boost.then; } body = JSON.stringify(j); }
    return route.fulfill({ status: res.status, body, headers: { 'content-type': res.headers.get('content-type') || 'text/plain', ...cors } });
  });

  // Google's sign-in page: pretend the user approved and bounce back with a code.
  await page.route(/^https:\/\/(nestservices\.google\.com|accounts\.google\.com)\//, (route) => {
    const u = new URL(route.request().url());
    calls.push({ service: 'google-auth', url: route.request().url() });
    const back = `${u.searchParams.get('redirect_uri')}?code=auth-code-1&state=${encodeURIComponent(u.searchParams.get('state'))}&scope=x`;
    return route.fulfill({ status: 302, headers: { location: back } });
  });
  return calls;
}
