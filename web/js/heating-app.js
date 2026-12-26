// SPDX-License-Identifier: AGPL-3.0-only
// The Heating screen on its own, for a phone, with Gas and Electricity beside it: heating/ on the panel's site. It
// talks to the same relay as the panel (which leaves its gas and electricity readings there) and needs only the relay's
// address and access key, which come from the panel's code (Settings → Radiators → Use on a phone), from a phone that
// has the app already (Settings → Add another phone), or are typed in. They stay in this browser.

import { h, svg, describeError } from './util.js';
import { UI } from './icons.js';
import { loadSettings, saveSettings } from './config.js';
import { Radiators, atLeast, phoneLink, readRelayLink } from './radiators.js';
import { qrSvg } from './qr.js';
import { HeatingScreen } from './heating-ui.js';
import { gasBars } from './energy.js';
import { drawEnergy, FUEL } from './energy-ui.js';
import { loadLook, saveLook, applyLook, drawSettings } from './phone-settings.js';

const KEPT = 'heating.app.v1'; // the last answer, so the app opens with something to show
const EVERY = 60e3; // look again this often while it's on screen

const settings = loadSettings();
const relay = new Radiators(settings);
let state = null, use = null, energy = null, plan = null, status = null;
try { ({ state = null, use = null, energy = null, plan = null } = JSON.parse(localStorage.getItem(KEPT) || '{}') || {}); } catch { /* start empty */ }
const keep = () => { try { localStorage.setItem(KEPT, JSON.stringify({ state, use, energy, plan })); } catch { /* not fatal */ } };
/** The panel's readings, and its radiator sizes and prices, so the costs here are the same as there. */
function takeEnergy(e) { if (!e) return; energy = e; Object.assign(settings.heating, e.heating); }
if (energy) takeEnergy(energy);
const take = (r) => { state = { list: r.radiators, at: r.at, boiler: r.boiler, version: r.version }; };

// ---------- Colours and text size ----------
const light = matchMedia('(prefers-color-scheme: light)'), look = loadLook();
const dress = () => applyLook(look, light.matches);
light.addEventListener('change', dress);
dress();

// ---------- Messages ----------
const toastEl = h('div', { class: 'toast hidden', role: 'status' });
let toastTimer;
function toast(text, ms = 3500, action = null) {
  toastEl.replaceChildren(text, action ? h('button', { class: 'toast-action', type: 'button', onclick: () => { toastEl.classList.add('hidden'); action.fn(); } }, action.label) : '');
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), ms);
}

// ---------- The screen, with the phone's Back button ----------
let install = null; // Chrome's offer to put the app on the home screen

const TABS = [['rooms', 'radiator', 'Rooms'], ['costs', 'pound', 'Costs'], ['gas', FUEL.gas.icon, 'Gas'], ['elec', FUEL.elec.icon, 'Electricity'], ['settings', 'gear', 'Settings']];

class PhoneHeating extends HeatingScreen {
  constructor(api, tz) {
    super(api, tz);
    this.nav = h('nav', { class: 'ha-nav', 'aria-label': 'Screens' });
    this.sheet.before(this.nav);
  }

  reset() {
    super.reset();
    this.shown = { gas: { view: 'W', back: 0, unit: 'cost', pick: null }, elec: { view: 'D', back: 0, unit: 'cost', pick: null } };
  }

  /** What each room costs needs the panel's gas readings and radiator sizes, or it would say something else than the panel. */
  get costing() { return this.full && !!energy; }

  drawHead(now, data) {
    const title = { costs: 'Heating costs', gas: 'Gas', elec: 'Electricity', settings: 'Settings' }[this.view];
    if (title) this.head.replaceChildren(h('h1', {}, title)); else super.drawHead(now, data);
    this.nav.replaceChildren(...TABS.map(([view, ico, label]) => {
      const on = this.view === view || (view === 'rooms' && this.view === 'room');
      return h('button', { class: `ha-tab${on ? ' on' : ''}`, type: 'button', 'data-view': view, 'aria-current': on ? 'page' : null, onclick: () => this.go(view) }, svg(UI[ico]), label);
    }));
  }

  drawBody(now, data) {
    if (this.view === 'settings') return this.drawSettings();
    const fuel = { gas: 'gas', elec: 'elec' }[this.view];
    if (!fuel && this.view !== 'costs') return super.drawBody(now, data);
    if (!energy) return [h('div', { class: 'hs-empty' }, !this.keeps && data ? 'Gas, electricity and costs need the newer relay (version 1.5.0). See docs/radiators.md.' : 'No readings yet. The wall panel sends its gas and electricity readings here every half hour, while it\'s on and signed in to Fuse.')];
    if (!fuel) return this.drawCosts(now);
    if (!energy.has[fuel]) return [h('div', { class: 'hs-empty' }, `Your Fuse account has no ${FUEL[fuel].name.toLowerCase()}.`)];
    const box = getComputedStyle(this.el), fs = parseFloat(box.fontSize) || 16;
    return drawEnergy({ energy, fuel, at: this.shown[fuel], set: (x) => { Object.assign(this.shown[fuel], x); this.render(); }, width: this.el.clientWidth - parseFloat(box.paddingLeft) - parseFloat(box.paddingRight), fs, now, tz: this.tz });
  }

  drawSettings() {
    const v = state?.version;
    return drawSettings({
      look, setLook: (x) => { Object.assign(look, x); saveLook(look); dress(); this.render(); },
      boostMin: settings.heating.boostMin, setBoost: (min) => { settings.heating.boostMin = min; saveSettings(settings); this.render(); },
      connection: status?.error ? 'Not working' : status?.ok ? 'Connected' : '',
      about: !v ? '' : `Your relay is version ${v}.${this.keeps ? '' : ' Gas, electricity and costs need version 1.5.0.'}`,
      share: () => this.ask({ kind: 'share' }),
      connect: () => { this.ask({ kind: 'connect' }); connect(); },
    });
  }

  drawSheet(now) {
    if (this.asking?.kind === 'connect') { this.sheet.classList.add('hidden'); return; } // it has the whole screen
    if (this.asking?.kind !== 'share') { super.drawSheet(now); return; }
    if (this.sheet.querySelector('.ha-code')) return; // nothing in it changes
    this.sheet.classList.remove('hidden');
    this.sheet.replaceChildren(h('div', { class: 'sh-card', role: 'dialog', 'aria-label': 'Add another phone' },
      h('button', { class: 'sh-close', type: 'button', 'aria-label': 'Close', onclick: () => this.ask(null) }, svg(UI.close)),
      h('h2', {}, 'Add another phone'),
      h('p', {}, 'Scan this with the other phone\'s camera and open the link. The app opens there, already connected.'),
      h('div', { class: 'ha-code' }, svg(qrSvg(phoneLink(new URL('..', location.href), settings.radiators)))),
      h('p', {}, 'Anyone who scans it can control the heating and see your gas and electricity use, so don\'t send it as a screenshot.')));
  }

  /** A room, another tab or a sheet is one step in (a sheet over a room, two); Back comes out a step rather than closing the app. */
  render() {
    super.render();
    const depth = (this.view !== 'rooms' ? 1 : 0) + (this.asking ? 1 : 0), was = history.state?.depth || 0;
    if (this.leaving || depth === was) return;
    if (depth > was) { for (let d = was + 1; d <= depth; d++) history.pushState({ depth: d }, ''); return; }
    this.leaving = true;
    history.go(depth - was);
  }

  ask(what) { super.ask(what); this.render(); }

  back() {
    if (this.leaving) { this.leaving = false; this.render(); return; } // we went back ourselves
    if (!form.classList.contains('hidden')) { if (relay.configured) shut(); return; }
    if (this.asking) this.ask(null);
    else if (this.view !== 'rooms') this.go('rooms');
  }
}

const screen = new PhoneHeating({
  settings, save: () => saveSettings(settings),
  alone: true, // no panel behind it
  data: () => state, status: () => status, usage: () => use, outside: () => null, gas: () => gasBars(energy), plan: () => plan,
  async change(who, change) {
    const r = await relay.set(who, change);
    take(r);
    status = { ok: true, at: Date.now() };
    return r;
  },
  done: () => { keep(); screen.render(); },
  toast,
  foot: () => [
    install ? h('button', { class: 'hs-btn go', type: 'button', onclick: addToHome }, svg(UI.plus), 'Add to home screen') : '',
  ],
}, settings.tz);

async function addToHome() {
  const ask = install;
  install = null;
  await ask.prompt();
  screen.render();
}
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); install = e; screen.render(); });
addEventListener('appinstalled', () => { install = null; screen.render(); });
addEventListener('popstate', () => screen.back());

let reading = null, planAt = 0;
/** What the valves say now, then how the day has gone. */
function read() {
  if (!relay.configured) return null;
  reading ??= (async () => {
    try {
      take(await relay.list({ fresh: true }));
      status = { ok: true, at: Date.now() };
      screen.render();
      if (atLeast(state.version, '1.4.0')) use = await relay.usage();
      if (atLeast(state.version, '1.5.0') && !(Date.now() - (energy?.at ?? 0) < 20 * 60e3)) takeEnergy(await relay.energy());
      if (atLeast(state.version, '1.8.0') && Date.now() - planAt > 3600e3) { plan = await relay.plan(); planAt = Date.now(); }
      keep();
    } catch (e) {
      status = { error: e?.status === 401 ? 'The relay didn\'t accept this phone\'s key. If you changed it, scan the panel\'s code again.' : describeError(e), at: Date.now() };
    }
    reading = null;
    screen.render();
  })();
  return reading;
}

// ---------- Connecting ----------
const form = h('section', { class: 'ha-connect hidden' });

/** Ask for the relay (or, with one from a link, whether to use it instead of the one there is). */
function connect({ link = null, why = '' } = {}) {
  const has = relay.configured;
  const address = h('input', { type: 'url', name: 'relay', inputmode: 'url', autocomplete: 'off', placeholder: 'https://radiators-relay.yourname.workers.dev', value: link?.relay ?? settings.radiators.relay });
  const key = h('input', { type: 'password', name: 'key', autocomplete: 'off', value: link?.key ?? settings.radiators.key });
  // The whole setup link in the address box fills in both.
  address.addEventListener('input', () => { const l = readRelayLink(address.value); if (l?.key) { address.value = l.relay; key.value = l.key; } });
  const says = h('p', { class: 'ha-says', role: 'status' }, why);
  const go = h('button', { class: 'hs-btn go', type: 'submit' }, 'Connect');
  const f = h('form', { novalidate: true },
    h('h1', {}, has ? (link ? 'Use this relay instead?' : 'Connection') : 'Control the heating from this phone'),
    has ? '' : h('p', {}, 'On the wall panel, open Settings, then Radiators, and press “Use on a phone”. Or, on a phone that has this app already, open its Settings and press “Add another phone”. Then scan the code with this phone\'s camera, or type the address and key here.'),
    h('label', {}, 'Relay address', address), h('label', {}, 'Access key', key), says,
    h('div', { class: 'ha-buttons' }, go,
      has ? h('button', { class: 'hs-btn', type: 'button', onclick: () => shut() }, 'Cancel') : '',
      has && !link ? h('button', { class: 'ha-link', type: 'button', onclick: forget }, 'Disconnect this phone') : ''));
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    go.disabled = true;
    says.textContent = 'Connecting…';
    try { await join({ relay: address.value, key: key.value }); } catch (err) { says.textContent = whyNot(err); go.disabled = false; }
  });
  form.replaceChildren(f);
  form.classList.remove('hidden');
  screen.el.classList.add('hidden');
}

const whyNot = (e) => (e?.status === 401 ? 'The relay answered, but that isn\'t its access key.' : describeError(e));

/** Try a relay; keep it only if it answers. */
async function join({ relay: address, key }) {
  const wanted = { relay: address.trim().replace(/\/+$/, ''), key: key.trim() };
  const r = await new Radiators({ radiators: wanted }).list({ fresh: true });
  Object.assign(settings.radiators, wanted);
  saveSettings(settings);
  take(r);
  use = energy = plan = null;
  planAt = 0;
  status = { ok: true, at: Date.now() };
  shut();
  read();
}

/** Back to what was there before: Settings, if it was opened from there. */
function shut() {
  form.classList.add('hidden');
  form.replaceChildren();
  if (screen.asking?.kind !== 'connect') { screen.open(); return; }
  screen.el.classList.remove('hidden');
  screen.ask(null);
}

function forget() {
  Object.assign(settings.radiators, { relay: '', key: '' });
  saveSettings(settings);
  state = use = energy = plan = status = null;
  localStorage.removeItem(KEPT);
  screen.reset();
  connect();
}

// ---------- Start ----------
document.getElementById('app').replaceWith(screen.el, form, toastEl);
screen.el.setAttribute('role', 'main');
history.replaceState(null, '', location.pathname + location.search + location.hash); // a reload starts at the top

async function start() {
  const link = readRelayLink(location.href);
  if (location.hash) history.replaceState(null, '', location.pathname); // the key doesn't stay in the address
  const same = link && link.relay === relay.base && link.key === settings.radiators.key;
  if (link?.key && !same) {
    connect({ link, why: relay.configured ? '' : 'Connecting…' });
    if (relay.configured) return; // one is set up already: ask before changing it
    try { await join(link); } catch (e) { connect({ link, why: whyNot(e) }); }
    return;
  }
  if (!relay.configured) { connect(); return; }
  screen.open();
  read();
}
start();
addEventListener('hashchange', () => { if (readRelayLink(location.href)) start(); });

const onScreen = () => document.visibilityState === 'visible' && screen.isOpen;
setInterval(() => { if (!onScreen()) return; if (Date.now() - (state?.at || 0) > EVERY - 10e3) read(); else screen.render(); }, 30e3);
document.addEventListener('visibilitychange', () => { if (onScreen()) { screen.render(); if (Date.now() - (state?.at || 0) > 15e3) read(); } else { screen.flush(); if (screen.asking?.kind === 'share') screen.ask(null); } }); // (the code isn't left in the list of open apps)
addEventListener('online', () => { if (onScreen()) read(); });

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('../sw.js').catch(() => {});
