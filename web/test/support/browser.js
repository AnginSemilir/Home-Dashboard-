// Shared setup for the Playwright tests: one browser and one static server per test file,
// a fresh context per test with every outside service faked.
import { chromium } from 'playwright';
import { startServer } from './serve.js';
import { installMocks, fullSettings, radiatorSettings } from './mocks.js';

export const NOW = Date.parse('2026-09-25T09:41:00+01:00');
export const dayStartOf = (ms) => Date.parse(new Date(ms + 3600e3).toISOString().slice(0, 10) + 'T00:00:00+01:00'); // BST test dates only

export const UA = {
  webview: 'Mozilla/5.0 (Linux; Android 12; TB328FU Build/SP1A.210812.016; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/139.0.7258.143 Safari/537.36',
  chrome: 'Mozilla/5.0 (Linux; Android 12; TB328FU) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.7258.143 Safari/537.36',
};

export async function startBrowser() {
  const { server, url } = await startServer();
  const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  return { browser, url, close: async () => { await browser.close(); server.close(); } };
}

/**
 * Open the panel. `clock`: 'fixed' (Date frozen, timers real) or 'install' (fake timers the
 * test drives with page.clock.runFor). `settings`: null for a first run.
 */
export async function openPanel(env, {
  now = NOW, settings, viewport = { width: 1280, height: 800 }, userAgent, clock = 'fixed', fail, xss, kiaReading, initScript, homeMiniStopsAt,
  style, theme, geolocation, spotify, touch, readingsUntil, brightUntil, glow, brightAccount, fuse, fuseUntil, fuseNoGas, fuseNoElec, fuseView = 'D', fuseFuel = 'both',
  radiators, // true: the radiators relay is set up (mocks.js runs the real relay in front of a fake eWeLink)
  boiler, // the relay's boiler rule state (mocks.js)
  house, // true: eight valves with their own weeks, rather than five
  oldRelay, // true: a relay from before boosts, schedules and the heating log
  relay14, // true: a relay from before rooms not in use, and shared gas and electricity
  heatLog, // false: a relay that has recorded nothing yet
  plan, // the floor plan the relay has (mocks.js, housePlan)
} = {}) {
  // `geolocation`: { latitude, longitude } the tablet reports (location allowed); by default it's refused.
  const ctx = await env.browser.newContext({ viewport, userAgent, timezoneId: 'Europe/London', locale: 'en-GB', serviceWorkers: 'block',
    ...(geolocation ? { geolocation, permissions: ['geolocation'] } : {}), ...(touch ? { hasTouch: true } : {}) });
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  if (clock === 'install') await page.clock.install({ time: now });
  else await page.clock.setFixedTime(now);
  const calls = await installMocks(page, { now, dayStart: dayStartOf(now), fail, xss, kiaReading, homeMiniStopsAt, readingsUntil, brightUntil, glow, brightAccount, fuseUntil, fuseNoGas, fuseNoElec, boiler, house, oldRelay, relay14, heatLog, plan });
  // PANEL_STYLE / PANEL_THEME run the whole suite in another look (CI runs every style).
  style ??= process.env.PANEL_STYLE;
  theme ??= process.env.PANEL_THEME;
  const s = settings === undefined ? fullSettings(now) : settings;
  if (s && (style || theme)) s.panel = { ...s.panel, ...(style ? { style } : {}), ...(theme ? { theme } : {}) };
  if (s && radiators) s.radiators = radiatorSettings();
  if (s) {
    // Only on the first load, so tests can reload and keep what the page saved.
    await page.addInitScript((json) => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('wallpanel.settings.v1', json); sessionStorage.setItem('seeded', '1'); } }, JSON.stringify(s));
  }
  // spotify: true = already connected to Spotify (a sign-in waiting to be refreshed).
  if (spotify) {
    await page.addInitScript(() => { if (!sessionStorage.getItem('seeded-sp')) { localStorage.setItem('wallpanel.spotify.v1', JSON.stringify({ refreshToken: 'sp-rt-0' })); sessionStorage.setItem('seeded-sp', '1'); } });
  }
  // fuse: true = already signed in to Fuse; or { access, refresh } (an expired access token: the panel renews it).
  if (fuse) {
    const tokens = fuse === true ? { access: 'fuse-acc-1', refresh: 'fuse-ref-1' } : fuse;
    // `fuseView` (D, M or Y) and `fuseFuel` (both, elec, gas): what the card starts on. The panel's own default is M (the
    // month so far); most tests are about today, so they start on D.
    await page.addInitScript(([t, view, fuel]) => {
      if (!sessionStorage.getItem('seeded-fuse')) {
        localStorage.setItem('wallpanel.fuse.v1', JSON.stringify({ deviceId: 'dev-test', ...t }));
        if (view) localStorage.setItem('wallpanel.fuse.view.v2', view);
        if (fuel) localStorage.setItem('wallpanel.fuse.fuel', fuel);
        sessionStorage.setItem('seeded-fuse', '1');
      }
    }, [tokens, fuseView, fuseFuel]);
  }
  if (initScript) await page.addInitScript(initScript);
  await page.goto(env.url);
  return { ctx, page, calls, problems };
}

/** Record every navigation the page asks for, including intent: links Chromium can't open. */
export async function recordNavigations(page) {
  const urls = [];
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Page.enable');
  cdp.on('Page.frameRequestedNavigation', (e) => urls.push(e.url));
  return urls;
}

export const text = (page, sel) => page.locator(sel).first().innerText();
