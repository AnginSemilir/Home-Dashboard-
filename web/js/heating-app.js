// SPDX-License-Identifier: AGPL-3.0-only
// The Heating screen on its own, for a phone: heating/ on the panel's site. It talks to the same relay as the panel
// and needs only the relay's address and access key, which come from the panel's code (Settings → Radiators → Use on
// a phone) or are typed in. They stay in this browser.

import { h, svg, describeError } from './util.js';
import { UI } from './icons.js';
import { loadSettings, saveSettings } from './config.js';
import { Radiators, atLeast, readRelayLink } from './radiators.js';
import { HeatingScreen } from './heating-ui.js';

const KEPT = 'heating.app.v1'; // the last answer, so the app opens with something to show
const EVERY = 60e3; // look again this often while it's on screen

const settings = loadSettings();
const relay = new Radiators(settings);
let state = null, use = null, status = null;
try { ({ state = null, use = null } = JSON.parse(localStorage.getItem(KEPT) || '{}') || {}); } catch { /* start empty */ }
const keep = () => { try { localStorage.setItem(KEPT, JSON.stringify({ state, use })); } catch { /* not fatal */ } };
const take = (r) => { state = { list: r.radiators, at: r.at, boiler: r.boiler, version: r.version }; };

// ---------- Light or dark, as the phone is ----------
const light = matchMedia('(prefers-color-scheme: light)');
function theme() {
  document.documentElement.dataset.theme = light.matches ? 'light' : 'dark';
  document.documentElement.style.colorScheme = light.matches ? 'light' : 'dark';
  document.querySelector('meta[name="theme-color"]').content = light.matches ? '#f4f5f7' : '#0a0b0d';
}
light.addEventListener('change', theme);
theme();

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

class PhoneHeating extends HeatingScreen {
  /** A room or a sheet is one step in; Back comes out of it rather than closing the app. */
  render() {
    super.render();
    const deep = this.view !== 'rooms' || !!this.asking, was = history.state?.deep === true;
    if (deep && !was) history.pushState({ deep: true }, '');
    else if (!deep && was && !this.leaving) { this.leaving = true; history.back(); }
  }

  ask(what) { super.ask(what); this.render(); }

  back() {
    if (this.leaving) { this.leaving = false; this.render(); return; } // we went back ourselves
    if (this.asking) this.ask(null);
    else if (this.view !== 'rooms') this.go('rooms');
  }
}

const screen = new PhoneHeating({
  settings, save: () => saveSettings(settings),
  alone: true, // no panel behind it, and no costs: those need the panel's gas readings
  data: () => state, status: () => status, usage: () => use, outside: () => null, gas: () => [],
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
    h('button', { class: 'ha-link', type: 'button', onclick: () => connect() }, 'Connection'),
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

let reading = null;
/** What the valves say now, then how the day has gone. */
function read() {
  if (!relay.configured) return null;
  reading ??= (async () => {
    try {
      take(await relay.list({ fresh: true }));
      status = { ok: true, at: Date.now() };
      screen.render();
      if (atLeast(state.version, '1.4.0')) use = await relay.usage();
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
    has ? '' : h('p', {}, 'On the wall panel, open Settings, then Radiators, and press “Use on a phone”. Scan the code with this phone\'s camera. Or type the same address and key here.'),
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
  use = null;
  status = { ok: true, at: Date.now() };
  shut();
  read();
}

function shut() { form.classList.add('hidden'); form.replaceChildren(); screen.open(); }

function forget() {
  Object.assign(settings.radiators, { relay: '', key: '' });
  saveSettings(settings);
  state = use = status = null;
  localStorage.removeItem(KEPT);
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
document.addEventListener('visibilitychange', () => { if (onScreen()) { screen.render(); if (Date.now() - (state?.at || 0) > 15e3) read(); } else screen.flush(); });
addEventListener('online', () => { if (onScreen()) read(); });

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('../sw.js').catch(() => {});
