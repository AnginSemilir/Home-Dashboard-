// Settings live only in this browser's localStorage. Nothing here is ever sent anywhere
// except to the service it belongs to (Octopus key → Octopus, Google secrets → Google).

const KEY = 'wallpanel.settings.v1';
const CACHE_KEY = 'wallpanel.cache.v1';

export const DEFAULTS = Object.freeze({
  tz: 'Europe/London',
  octopus: {
    account: '',        // A-XXXXXXXX
    apiKey: '',         // sk_live_…
    tariff: '',         // optional override, e.g. E-1R-AGILE-24-10-01-C (else discovered)
    pollSeconds: 60,    // Home Mini refresh; Octopus allows ~100 API calls an hour
    discovered: null,   // { tariff, product, mpan, serial, deviceId, at }
    proxy: '',          // only if the browser can't reach Octopus directly: https://….workers.dev (docs/octopus.md)
  },
  // Where usage comes from: 'octopus' (Agile prices and the Octopus Home Mini), 'bright'
  // (Hildebrand's Bright app: any supplier, with a fixed price per kWh) or 'fuse' (the Fuse
  // Energy app: electricity and gas, hourly).
  energy: {
    source: 'octopus',
    unitRate: 0,        // p/kWh including VAT (fixed tariff, for "today so far" in pounds)
    standing: 0,        // p/day including VAT
  },
  bright: {
    username: '',       // the Bright app's email
    password: '',
    proxy: '',          // only if this browser can't reach Bright directly: https://….workers.dev (docs/bright.md)
    discovered: null,   // { ve, consumption, cost, live, at }
  },
  // Fuse Energy. The sign-in tokens and device ID are kept apart (fuse.js) and never exported.
  fuse: {
    phone: '',          // the mobile number on the Fuse account
    proxy: '',          // only if this browser can't reach Fuse directly: https://….workers.dev (docs/fuse.md)
    premisesId: '',     // found at sign-in
    premisesName: '',
  },
  google: {
    clientId: '',
    clientSecret: '',
    projectId: '',      // Device Access project ID (Nest); leave empty for Calendar only
    refreshToken: '',
    scopes: '',
    calendars: [],      // [{ id, name, color }]
    shoppingList: null, // { id, name }: a Google Tasks list shown as the shopping list
    cameraId: '',       // enterprises/…/devices/…
    thermostatId: '',
    doorbellSub: '',    // projects/<cloud-project-id>/subscriptions/<id>: doorbell presses (docs/doorbell.md)
  },
  weather: { lat: null, lon: null, place: '' },
  kia: { url: '', key: '' },
  // Sonoff TRVZB radiator valves through your own relay (docs/radiators.md). The key goes to that relay only.
  radiators: {
    relay: '',          // https://radiators-relay.<you>.workers.dev
    key: '',            // the ACCESS_KEY set on the relay
  },
  // The Heating screen's cost estimates (heating.js). Real gas use comes from Fuse when the panel has it.
  heating: {
    sizes: {},          // radiator id → s | m | l | xl (medium unless you say)
    noValve: 's',       // a radiator with no valve (a bathroom towel rail): its size, or '' for none
    baseKwh: 6,         // gas a day that isn't heating: hot water and cooking (a summer day's use)
    gasP: 8.5,          // p/kWh for gas, when the panel can't read it from Fuse
    boostMin: '60',     // how long a boost lasts unless you pick another
  },
  spotify: { clientId: '' }, // Spotify controls (optional; needs Premium). The sign-in itself is kept apart: see spotify.js
  panel: {
    cameraName: 'Front door',
    cameraBattery: true,   // battery cams: tap-for-live, Google stops the stream after 5 minutes
    cheap: 15,             // p/kWh: below this is green
    pricey: 25,            // p/kWh: at or above this is red
    nightFrom: '22:30',
    nightTo: '06:30',
    reloadAt: '03:30',
    launcher: 'auto',      // auto | webview | chrome | fully
    carApp: 'com.kia.oneapp.eu',
    carName: 'e-Niro',
    music: 'spotify',      // spotify | amazonmusic: what the music button opens
    assistant: 'claude',   // claude | gemini: the AI button (the tablet's own assistant has its own button)
    style: 'bold',         // bold | ambient (two looks; see Settings → Panel)
    theme: 'auto',         // auto (light from sunrise to sunset where the tablet is) | dark | light
    chimeSound: 'classic', // doorbell sound: a built-in id (chime-sounds.js) or 'track:<id>' (a file added in Settings; tracks.js)
    chimeVolume: 100,      // doorbell chime, 10–100 (100 = as loud as a page can make it; see chime.js)
  },
});

const clone = (o) => JSON.parse(JSON.stringify(o));

function merge(base, over) {
  const out = clone(base);
  if (!Object.keys(base).length) return clone(over || {}); // a list by name (radiator sizes): any names
  for (const [k, v] of Object.entries(over || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
      out[k] = merge(out[k], v);
    } else if (k in out) {
      out[k] = v;
    }
  }
  return out;
}

export function loadSettings(storage = globalThis.localStorage) {
  try {
    return merge(DEFAULTS, JSON.parse(storage.getItem(KEY) || '{}'));
  } catch {
    return clone(DEFAULTS);
  }
}

export function saveSettings(s, storage = globalThis.localStorage) {
  storage.setItem(KEY, JSON.stringify(s));
}

/** Settings as text, to copy from one browser to another on the same tablet. Contains secrets. */
export const exportSettings = (s) => JSON.stringify(s);

export function importSettings(text) {
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || !('panel' in parsed || 'octopus' in parsed || 'google' in parsed)) {
    throw new Error("That doesn't look like wall panel settings");
  }
  return merge(DEFAULTS, parsed);
}

export function loadCache(storage = globalThis.localStorage) {
  try { return JSON.parse(storage.getItem(CACHE_KEY) || '{}'); } catch { return {}; }
}

export function saveCache(c, storage = globalThis.localStorage) {
  try { storage.setItem(CACHE_KEY, JSON.stringify(c)); } catch { /* quota: not fatal */ }
}
