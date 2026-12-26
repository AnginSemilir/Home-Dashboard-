// SPDX-License-Identifier: AGPL-3.0-only
// The Heating screen: every room's day on one clock, a dial and a week for each room, and what each room costs.
// It draws from what main.js gives it (`api`) and keeps only what the person is in the middle of doing. Changes go to
// the relay one at a time, and show at once while they're on their way (the valves can take a few seconds).

import { h, svg, clamp, describeError } from './util.js';
import { UI } from './icons.js';
import { hhmm, startOfDay, dayKey, weekdayShort } from './time.js';
import { atLeast, toStep, MIN_C } from './radiators.js';
import { drawPlan } from './floor-plan.js';
import {
  DAYS, DAY_NAME, DAY_SHORT, SNAP, NURSERY_MAX, NO_VALVE, SIZES, SIZE_ORDER, roomName, isNursery, heatPct, deg, clock, dayOf, minuteOf, planAt, targetOf,
  whenWords, dateWords, leftText, stateOf, boostTo, copyDay, moveStart, setTemp, splitPeriod, removePeriod, changedDays, costs, gasByDay, datesFor, money, hours,
  stretches, planToday, traceToday, scopesFor, usualScope,
} from './heating.js';

const icon = (name) => svg(UI[name]);
const SVG_NS = 'http://www.w3.org/2000/svg';
const draw = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  el.append(...kids);
  return el;
};
const pct = (x) => `${Math.round(x * 1000) / 10}%`;
const heat = (c) => `ht-${Math.round(heatPct(c) / 10)}`; // a colour step, cold to hot (heating.css)
const LOW = 9, HIGH = 24; // °C at the bottom and top of a day's chart
const SHORT = 0.36; // of a day's height: too short for its number to go inside
const rise = (c) => clamp((c - LOW) / (HIGH - LOW), 0.04, 1);

const DIAL_MIN = 10, DIAL_MAX = 25, DIAL_STEPS = (DIAL_MAX - DIAL_MIN) * 2;
const SEND_AFTER = 1300; // ms after the dial last moved: turning it makes one change
const NEEDS = '1.4.0'; // the relay version with boosts, schedules and the heating log
const KEEPS = '1.5.0'; // the one where a room not in use goes back to that after a boost, for up to 90 days (not 14)
const TEMPS = '1.7.0'; // the one with a schedule for a while
export const IDLE_CLOSE = 3 * 60e3;
const LAYOUT = 'heating.layout'; // this device shows the rooms as a 'list' or on the floor 'plan'

const andList = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const minutesWords = (m) => (m < 60 ? `${m} minutes` : m === 60 ? '1 hour' : m < 1440 ? `${Math.round(m / 6) / 10} hours` : m === 1440 ? '1 day' : m === 10080 ? '1 week' : `${Math.round(m / 1440)} days`);

export class HeatingScreen {
  /**
   * @param {object} api
   *   data(): { list, at, boiler, version } | null; status(); usage(): the relay's heating log | null; gas(): Fuse's daily
   *   bars; plan(): the floor plan | null; outside(): °C | null; settings; save(); change(ids, change): Promise; toast(text, ms, action); closed()
   *   alone: true when there's no panel behind it (the phone app): no way out, and foot() gives more buttons
   */
  constructor(api, tz) {
    this.api = api;
    this.tz = tz;
    this.pend = new Map(); // id → { tag, patch }: changes on their way
    this.queue = Promise.resolve();
    this.touched = 0;
    try { this.layout = localStorage.getItem(LAYOUT) || 'list'; } catch { this.layout = 'list'; }
    this.reset();
    this.head = h('header', { class: 'hs-head' });
    this.note = h('div', { class: 'hs-note hidden', role: 'status' });
    this.body = h('div', { class: 'hs-body' });
    this.sheet = h('div', { class: 'hs-sheet hidden' });
    this.el = h('section', { class: 'heat-screen hidden', id: 'heating', role: 'dialog', 'aria-label': 'Heating' }, this.head, this.note, this.body, this.sheet);
    // Redrawing under a finger would lose its tap, so anything new waits until it lifts.
    this.el.addEventListener('pointerdown', () => { this.touched = Date.now(); this.pressed = true; }, true);
    const lifted = () => { if (!this.pressed) return; this.pressed = false; setTimeout(() => { if (this.waiting) this.render(); }, 0); };
    addEventListener('pointerup', lifted, true);
    addEventListener('pointercancel', lifted, true);
    this.sheet.addEventListener('pointerdown', (e) => { this.downOutside = e.target === this.sheet; });
    this.sheet.addEventListener('click', (e) => { if (e.target === this.sheet && this.downOutside) this.ask(null); });
  }

  reset() {
    this.view = 'rooms'; // rooms | costs | room
    this.range = this.range || 'today';
    this.id = null; // the room on show
    this.edit = null; // its week being changed: { base, day (the changed one), key, i, scope }
    this.dial = null; // { id, c }: turned, not sent yet
    this.asking = null; // the open sheet: { kind, c, min }
    this.chosen = null; // on the panel's floor plan: the room whose dial is beside it
  }

  get isOpen() { return !this.el.classList.contains('hidden'); }

  get full() { return atLeast(this.api.data()?.version, NEEDS); }

  /** Can a room not in use be boosted for an hour without losing that? */
  get keeps() { return atLeast(this.api.data()?.version, KEEPS); }

  /** Can a room have a schedule for a while? */
  get temps() { return atLeast(this.api.data()?.version, TEMPS); }

  get costing() { return this.full && !this.api.alone; }

  /** The rooms on the floor plan, if that's what this device shows and the relay has one. */
  get mapped() { return this.layout === 'plan' && !!this.api.plan?.(); }

  setLayout(layout) {
    this.layout = layout;
    try { localStorage.setItem(LAYOUT, layout); } catch { /* until it's closed */ }
    this.body.scrollTop = 0;
    this.render();
  }

  open() {
    this.touched = Date.now();
    if (!this.isOpen) this.reset();
    this.el.classList.remove('hidden');
    this.render();
  }

  close() {
    this.flush();
    this.el.classList.add('hidden');
    this.reset();
    this.ask(null);
    this.api.closed?.();
  }

  /** Left alone for a few minutes: close, unless there are changes to a schedule waiting to be saved (then ten). */
  tick(now = Date.now()) {
    if (this.isOpen && !this.api.alone && now - this.touched > (this.changed() ? 10 * 60e3 : IDLE_CLOSE)) this.close();
  }

  /** The rooms, with whatever is on its way already showing. */
  rooms() {
    return (this.api.data()?.list || []).map((r) => {
      const p = this.pend.get(r.id);
      return { ...r, ...(p?.patch || {}), name: roomName(r.name), busy: !!p };
    });
  }

  room(id = this.id) { return this.rooms().find((r) => r.id === id); }

  // ---------- Changes ----------
  /** Send a change for some rooms: shown at once, put right by the answer. One at a time, in the order they were made. */
  send(rooms, change, patch, words, action = null) {
    const tag = {}, ids = rooms.map((r) => r.id);
    for (const r of rooms) this.pend.set(r.id, { tag, patch: typeof patch === 'function' ? patch(r) : patch });
    this.render();
    const names = andList(rooms.map((r) => r.name));
    this.queue = this.queue.then(async () => {
      try {
        const got = await this.api.change(ids.length === 1 ? ids[0] : ids, change);
        if (got.failed.length) this.api.toast(`Not changed: ${andList(got.failed.map((f) => roomName(f.name)))}. ${got.failed[0].error || ''}`, 8000);
        else this.api.toast(typeof words === 'function' ? words(got) : words, 6000, action);
        return true;
      } catch (e) {
        this.api.toast(`${names} wasn't changed: ${describeError(e)}`, 8000);
        return false;
      } finally {
        for (const id of ids) if (this.pend.get(id)?.tag === tag) this.pend.delete(id);
        this.api.done?.();
      }
    });
    return this.queue;
  }

  boost(rooms, c, min, { undo = false, away = false } = {}) {
    const until = Date.now() + min * 60e3;
    // What a room not in use goes back to once this ends.
    const then = (b) => { const t = !this.keeps || away ? null : b?.away ? { c: b.c, until: b.until } : b?.then; return t?.until > until ? t : null; };
    return this.send(rooms, { boost: { temperature: c, minutes: min, ...(away || min >= 1440 ? { away } : {}) } },
      (r) => ({ mode: 'manual', targetC: c, manualC: c, boost: { c, until, back: r.boost?.back || r.mode, away, then: then(r.boost) } }),
      away ? `${andList(rooms.map((r) => r.name))}: ${deg(c)} until ${dateWords(until, this.tz)}` : `${rooms.length > 3 ? 'Every room' : andList(rooms.map((r) => r.name))}: ${deg(c)} for ${minutesWords(min)}`,
      undo && rooms.length ? { label: 'Undo', fn: () => this.endBoost(rooms.map((r) => this.room(r.id) || r)) } : null);
  }

  endBoost(rooms) {
    const [r] = rooms, names = andList(rooms.map((x) => x.name));
    return this.send(rooms, { boost: null },
      (x) => (x.boost?.then ? { mode: 'manual', targetC: x.boost.then.c, manualC: x.boost.then.c, boost: { ...x.boost.then, back: x.boost.back, away: true, then: null } } : { boost: null, mode: x.boost?.back || 'schedule' }),
      rooms.length === 1 && r.boost?.then ? `${names}: back to ${deg(r.boost.then.c)} until ${dateWords(r.boost.then.until, this.tz)}` : rooms.length === 1 && r.boost?.away ? `${names}: in use again` : `${names}: boost stopped`);
  }

  /** Leave a room at a low temperature until the start of a day. */
  unuse(r, c, days) {
    const min = Math.ceil((startOfDay(Date.now(), this.tz, days) - Date.now()) / 60e3);
    return this.boost([r], c, clamp(min, 5, this.mostDays * 1440), { away: true });
  }

  get mostDays() { return this.keeps ? 90 : 14; }

  minutesTo(until) { return clamp(Math.ceil((until - Date.now()) / 60e3), 5, 90 * 1440); }

  /** Keep a schedule until the start of a day; the usual one then comes back by itself. */
  keepWeekUntil(r, week, until) {
    const old = r.week, was = r.temp, when = dateWords(until, this.tz);
    this.edit = null;
    return this.send([r], { week, minutes: this.minutesTo(until) }, { week: { ...old, ...week }, temp: { until, back: was?.back || old } },
      (got) => (got.kept ? `${r.name}: temporary schedule until ${when}` : `${r.name}: eWeLink took the temporary schedule but doesn't show it yet. Check it in a minute.`),
      { label: 'Undo', fn: () => { const x = this.room(r.id); if (x && was) this.keepWeekUntil(x, old, was.until); else if (x) this.endTemp(x, false); } });
  }

  /** Back to the usual schedule now. */
  endTemp(r, undo = true) {
    const { week, temp } = r;
    this.edit = null;
    return this.send([r], { week: null }, { week: temp?.back || week, temp: null }, `${r.name}: back to its usual schedule`,
      undo && temp?.until - Date.now() > 10 * 60e3 ? { label: 'Undo', fn: () => { const x = this.room(r.id); if (x) this.keepWeekUntil(x, week, temp.until); } } : null);
  }

  setMode(rooms, mode) {
    return this.send(rooms, { mode }, { mode, boost: null },
      `${rooms.length > 3 ? `${rooms.length} rooms` : andList(rooms.map((r) => r.name))}: ${mode === 'off' ? 'off' : 'back on schedule'}`);
  }

  // ---------- Drawing ----------
  render() {
    if (!this.isOpen) return;
    this.waiting = !!(this.dragging || this.pressed);
    if (this.waiting) return;
    const now = Date.now(), data = this.api.data(), st = this.api.status();
    if (this.view === 'room' && !this.room()) { this.view = 'rooms'; this.id = null; }
    this.drawHead(now, data);
    const why = st?.error ? h('span', { class: 'bad' }, st.error)
      : data && !this.full ? 'Boosts, schedules and costs need the newer relay (version 1.4.0): see docs/radiators.md. Temperatures work as they are.' : null;
    this.note.classList.toggle('hidden', !why);
    this.note.replaceChildren(why || '');
    const top = this.body.scrollTop;
    this.body.className = `hs-body v-${this.view}${this.view === 'rooms' && this.mapped ? ` as-plan${this.api.alone ? '' : ' beside'}` : ''}`;
    this.body.replaceChildren(...this.drawBody(now, data));
    this.body.scrollTop = top;
    this.drawSheet(now);
  }

  drawBody(now, data) { return this.view === 'room' ? this.drawRoom(now) : this.view === 'costs' ? this.drawCosts(now) : this.drawRooms(now, data); }

  drawHead(now, data) {
    const inRoom = this.view === 'room';
    const back = this.api.alone && !inRoom ? '' : h('button', { class: 'hs-back', type: 'button', 'aria-label': inRoom ? 'Back to all rooms' : 'Back to the panel', onclick: () => (inRoom ? this.go('rooms') : this.close()) }, icon('back'));
    const b = data?.boiler;
    const out = this.api.outside();
    const boiler = b?.enabled ? h('div', { class: `hs-boiler${b.calling ? ' on' : ''}`, role: 'status' }, b.calling ? icon('flame') : null, h('span', {}, boilerSays(b))) : h('div', { class: 'hs-boiler' });
    const tab = (view, label, layout = null) => {
      const on = this.view === view && (!layout || (layout === 'plan') === this.mapped);
      return h('button', { class: `hs-seg${on ? ' on' : ''}`, type: 'button', 'aria-pressed': String(on), onclick: () => { if (layout) this.setLayout(layout); this.go(view); } }, label);
    };
    this.head.replaceChildren(back, h('h1', {}, inRoom ? this.room().name : 'Heating'), boiler,
      out != null ? h('div', { class: 'hs-out' }, `${Math.round(out)}° outside`) : '',
      ...(inRoom || !this.full ? [] : [
        this.costing && !this.api.alone ? h('div', { class: 'hs-segs', role: 'group', 'aria-label': 'Show' },
          ...(this.api.plan?.() ? [tab('rooms', 'Rooms', 'list'), tab('rooms', 'Floor plan', 'plan')] : [tab('rooms', 'Rooms')]), tab('costs', 'Costs')) : '',
        h('div', { class: 'hs-acts' },
          h('button', { class: 'hs-btn', type: 'button', onclick: () => this.ask({ kind: 'boost', c: 21, min: 60 }) }, icon('flame'), 'Boost all'),
          h('button', { class: 'hs-btn', type: 'button', onclick: () => this.ask({ kind: 'away', c: 14, min: 2880 }) }, icon('away'), 'Away')),
      ]));
  }

  go(view, id = null) {
    if (this.changed() && this.view === 'room') {
      // Leaving with changes: they aren't thrown away without a way back.
      const kept = { id: this.id, edit: this.edit };
      this.api.toast(`${this.room().name}'s schedule wasn't saved`, 8000, { label: 'Go back', fn: () => { this.view = 'room'; this.id = kept.id; this.edit = kept.edit; this.touched = Date.now(); this.el.classList.remove('hidden'); this.render(); } });
    }
    this.flush();
    this.view = view;
    this.id = id;
    this.edit = null;
    this.keep = null;
    this.body.scrollTop = 0;
    this.render();
  }

  // ---------- Every room's day, on one clock ----------
  drawRooms(now, data) {
    const rooms = this.rooms();
    if (!rooms.length) {
      return [h('div', { class: 'hs-empty' }, this.api.status()?.error ? 'No radiators to show yet.' : data ? 'eWeLink didn\'t list any radiator valves. The relay\'s setup page shows what it did list.' : 'Asking eWeLink…')];
    }
    const c = this.costing ? this.cost('today', now) : null;
    if (this.mapped) {
      const side = this.api.alone ? null : this.drawBeside(rooms, now);
      const map = this.drawMap(rooms, now, side && this.chosen), foot = this.drawFoot(rooms, c);
      const left = side && h('div', { class: 'fp-map' }, ...map);
      left?.style.setProperty('--fp-ratio', map[0].style.getPropertyValue('--fp-ratio'));
      return side ? [left, h('div', { class: 'fp-side' }, side, foot)] : [this.drawLayouts(), ...map, foot];
    }
    const min = minuteOf(now, this.tz);
    const axis = h('div', { class: 'hr-axis', 'aria-hidden': 'true' }, h('div', { class: 'hr-hours' },
      ...[0, 3, 6, 9, 12, 15, 18, 21, 24].filter((x) => Math.abs(x * 60 - min) > 85).map((x) => h('span', { style: { left: pct(x / 24) } }, clock(x * 60).replace(/^00:00$/, x ? '24:00' : '00:00'))),
      h('b', { style: { left: pct(min / 1440) } }, hhmm(now, this.tz))), ...(this.full ? [h('span', {}, c && !this.api.alone ? 'Today' : ''), h('span', {}, 'Boost to')] : []));
    return [
      this.drawLayouts(),
      h('div', { class: `hr-list${this.api.alone ? ' no-cost' : ''}` }, axis, ...rooms.map((r) => this.drawRow(r, now, this.api.alone ? null : c?.rooms[r.id]))),
      this.drawFoot(rooms, c, this.full ? h('div', { class: 'hr-key' },
          h('span', {}, h('i', { class: 'k-plan' }), 'planned'), h('span', {}, h('i', { class: 'k-real' }), 'measured'), h('span', {}, h('i', { class: 'k-heat' }), 'radiator on')) : h('span')),
    ];
  }

  /** The switch at the top: a list, or the floor plan (if there is one). */
  drawLayouts() {
    if (!this.api.plan?.() || !this.api.alone) return ''; // (the panel has it in the bar along the top)
    const seg = (layout, label) => h('button', { class: `hs-seg${this.layout === layout ? ' on' : ''}`, type: 'button', 'aria-pressed': String(this.layout === layout), onclick: () => this.setLayout(layout) }, label);
    return h('div', { class: 'hs-segs hr-as', role: 'group', 'aria-label': 'Show the rooms as' }, seg('list', 'List'), seg('plan', 'Floor plan'));
  }

  /** On the panel there's space for a room's dial beside the plan: the one tapped, or to begin with one that's warming up. */
  drawBeside(rooms, now) {
    const r = rooms.find((x) => x.id === this.chosen) || rooms.find((x) => x.online && x.heating && x.mode !== 'off') || rooms.find((x) => x.online) || rooms[0];
    this.chosen = r.id;
    const beside = this.drawDialSide(r, now);
    beside.prepend(h('div', { class: 'fp-head' }, h('h2', {}, r.name), this.full && r.week ? h('button', { class: 'hs-btn', type: 'button', onclick: () => this.go('room', r.id) }, icon('clock'), 'Its schedule') : null));
    return beside;
  }

  pickRoom(id) {
    if (id !== this.chosen) { this.flush(); this.keep = null; }
    this.chosen = id;
    this.render();
  }

  /** Every room on the floor plan, coloured by how warm it is; its radiator glows while it's on. `chosen`: the one with its dial beside it. */
  drawMap(rooms, now, chosen = null) {
    const on = Object.fromEntries(rooms.map((r) => {
      const state = stateOf(r, now, this.tz), hot = r.online && r.heating && r.mode !== 'off', c = r.online ? r.tempC : null;
      const note = !r.online ? 'Offline' : r.boost && !r.boost.away ? `Boost ${deg(r.boost.c)}` : r.boost?.away ? 'Not in use' : r.mode === 'off' ? 'Off' : r.mode === 'manual' ? `Held ${deg(r.targetC)}` : hot ? `To ${deg(targetOf(r, now, this.tz))}` : '';
      return [r.id, { name: r.name, c, hot, note, on: chosen ? r.id === chosen : null, busy: r.busy, says: `${r.name}: ${c == null ? 'temperature not known' : `${deg(c)} now`}. ${state.text}` }];
    }));
    const placed = new Set(this.api.plan().floors.flatMap((f) => f.rooms.map((r) => r.id))), rest = rooms.filter((r) => !placed.has(r.id));
    const mark = (cls, label) => h('span', {}, h('i', { class: cls }), label);
    const tap = (id) => (chosen ? this.pickRoom(id) : this.go('room', id));
    return [...drawPlan(this.api.plan(), on, tap, [h('div', { class: 'fp-marks' }, mark('m-hot', 'Radiator on'), mark('m-rad', 'Radiator off'))]),
      rest.length ? h('div', { class: 'fp-rest' }, h('span', {}, 'Not on the plan'), ...rest.map((r) => h('button', { class: 'hs-btn', type: 'button', onclick: () => tap(r.id) }, `${r.name} ${deg(on[r.id].c)}`))) : ''];
  }

  drawFoot(rooms, c, key = '') {
    // Rooms not in use stay that way.
    const off = rooms.filter((r) => r.online && (r.boost ? !r.boost.away && !r.boost.then : r.mode === 'manual'));
    return h('footer', { class: 'hr-foot' }, key,
      c ? h('div', { class: 'hr-total' }, `About ${money(c.pence)} ${key || this.api.alone ? 'of heating' : 'for all rooms'} so far today`) : h('span'),
      this.full && (off.length > 1 || off.some((r) => !r.boost)) ? h('button', { class: 'hs-btn', type: 'button', onclick: () => this.setMode(off, 'schedule') }, icon('clock'), off.length === 1 ? `Put ${off[0].name} back on schedule` : `Put ${off.length} rooms back on schedule`) : h('span'), ...(this.api.foot?.() || []));
  }

  drawRow(r, now, cost) {
    const state = stateOf(r, now, this.tz);
    const up = boostTo(r, now, this.tz);
    const low = r.battery != null && r.battery <= 20;
    const button = !this.full ? h('span')
      : r.boost && !(r.boost.away && this.keeps) ? h('button', { class: `hr-boost${r.boost.away ? '' : ' on'}`, type: 'button', 'aria-label': r.boost.away ? `Use ${r.name} again now` : `Stop the boost in ${r.name}`, disabled: !r.online, onclick: () => this.endBoost([r]) }, icon('close'), r.boost.away ? 'End' : 'Stop')
        : h('button', { class: 'hr-boost', type: 'button', 'aria-label': `Boost ${r.name} to ${deg(up)} for ${minutesWords(this.boostMin)}`, disabled: !r.online || up <= (r.tempC ?? 0), onclick: () => this.boost([r], up, this.boostMin, { undo: true }) }, icon('flame'), deg(up));
    const row = h('div', { class: `hr-row s-${state.key}${r.busy ? ' busy' : ''}`, 'data-id': r.id },
      h('button', { class: 'hr-id', type: 'button', 'aria-label': `${r.name}: ${deg(r.tempC)} now. ${state.text}` },
        h('span', { class: 'hr-temp' }, r.tempC == null ? '–' : r.tempC.toFixed(1), h('sup', {}, '°')),
        h('span', { class: 'hr-what' }, h('span', { class: 'hr-name' }, r.name),
          h('span', { class: 'hr-state' }, r.online && r.heating && (state.key === 'heating' || r.boost?.c > r.tempC) ? icon('flame') : null, h('span', {}, low && r.online ? `Battery ${Math.round(r.battery)}%. ${state.text}` : state.text)))),
      this.drawDay(r, now),
      h('span', { class: 'hr-cost' }, cost && cost.min > 0 ? money(cost.pence) : ''),
      button);
    row.addEventListener('click', (e) => { if (!e.target.closest('.hr-boost')) this.go('room', r.id); });
    return row;
  }

  get boostMin() { return clamp(Number(this.api.settings.heating.boostMin) || 60, 5, 720); }

  /** One room's day: what's planned as a shape (higher is warmer), what was measured as a line, and when its radiator was on. */
  drawDay(r, now) {
    const el = h('div', { class: 'day today' });
    const min = minuteOf(now, this.tz);
    const plan = planToday(r, now, this.tz), least = this.el.clientWidth > 800 ? 75 : 165; // minutes with room for a number
    plan.forEach((s, i) => {
      const before = plan[i - 1];
      const joined = before && before.kind === s.kind && before.c === s.c && before.to === s.from;
      const wide = s.to - s.from >= least, said = joined && before.to - before.from >= least;
      el.append(this.block(s, `${s.kind}${s.past ? ' past' : ''}${joined ? ' joined' : ''}`, !wide || said ? '' : s.kind === 'off' ? 'Off' : deg(s.c)));
    });
    if (!plan.length) el.append(h('span', { class: 'day-none' }, this.full && !r.week ? 'Its schedule is only in the eWeLink app' : ''));
    const { temps, heat: burns } = traceToday(this.api.usage()?.trace, r.id, now, this.tz);
    for (const b of burns) el.append(h('i', { class: 'burn', style: { left: pct(b.min / 1440), width: pct(b.on / 1440) } }));
    if (r.tempC != null && r.online) temps.push({ min, c: r.tempC });
    let d = '', pen = 'M';
    for (const p of temps) {
      if (!p) { pen = 'M'; continue; }
      d += `${pen}${p.min} ${(100 - rise(p.c) * 100).toFixed(1)}`;
      pen = 'L';
    }
    if (d.includes('L')) el.append(draw('svg', { class: 'real', viewBox: '0 0 1440 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, draw('path', { d })));
    el.append(h('span', { class: 'now', style: { left: pct(min / 1440) } }));
    if (r.tempC != null && r.online) el.append(h('span', { class: 'dot-now', style: { left: pct(min / 1440), bottom: pct(rise(r.tempC)) } }));
    return el;
  }

  block(s, cls, label = '') {
    return h('span', { class: `blk ${cls} ${s.c == null ? 'ht-0' : heat(s.c)}${s.c != null && rise(s.c) < SHORT ? ' low' : ''}`, style: { left: pct(s.from / 1440), width: pct((s.to - s.from) / 1440), height: pct(s.c == null ? 0.06 : rise(s.c)) } }, label ? h('em', {}, label) : null);
  }

  // ---------- One room ----------
  drawRoom(now) {
    const r = this.room();
    return [this.drawDialSide(r, now), this.drawWeekSide(r, now)];
  }

  /** How long a turn of the dial lasts: minutes, 'next' (until the schedule changes), 'left' (a boost's own time) or 'hold'. */
  keepNow(r, now) {
    if (!this.full) return 'hold';
    if (this.keep) return this.keep;
    if (r.boost?.away && this.keeps) return 60;
    if (r.boost) return 'left';
    if (r.mode === 'manual') return 'hold';
    const next = planAt(r.week, now, this.tz)?.next;
    return next && next.at - now < 24 * 3600e3 && next.at - now > 10 * 60e3 ? 'next' : 60;
  }

  drawDialSide(r, now) {
    const target = this.dial?.id === r.id ? this.dial.c : targetOf(r, now, this.tz);
    const turning = this.dial?.id === r.id;
    const keep = this.keepNow(r, now);
    const next = planAt(r.week, now, this.tz)?.next;
    const usable = r.online;

    const face = draw('svg', { class: 'dial-face', viewBox: '0 0 300 262', role: 'slider', tabindex: '0', 'aria-label': `${r.name} temperature`, 'aria-valuemin': DIAL_MIN, 'aria-valuemax': DIAL_MAX, 'aria-valuenow': target ?? '', 'aria-valuetext': deg(target) });
    const at = (c, rad) => { const a = ((135 + ((c - DIAL_MIN) / (DIAL_MAX - DIAL_MIN)) * 270) * Math.PI) / 180; return [150 + rad * Math.cos(a), 146 + rad * Math.sin(a)].map((x) => x.toFixed(1)); };
    const ticks = Array.from({ length: DIAL_STEPS + 1 }, (_, i) => {
      const c = DIAL_MIN + i / 2, [x1, y1] = at(c, 104), [x2, y2] = at(c, 130);
      const t = draw('line', { x1, y1, x2, y2, class: heat(c) });
      face.append(t);
      return { c, t };
    });
    if (r.tempC != null) { const [cx, cy] = at(clamp(r.tempC, DIAL_MIN, DIAL_MAX), 142); face.append(draw('circle', { cx, cy, r: 4.5, class: 'dial-room' })); }
    const big = h('div', { class: 'dial-target', 'aria-hidden': 'true' });
    const under = h('div', { class: 'dial-now' });
    const paint = (c) => {
      for (const x of ticks) { x.t.classList.toggle('lit', r.mode !== 'off' || turning || this.dragging ? x.c <= c : false); x.t.classList.toggle('at', x.c === clamp(c, DIAL_MIN, DIAL_MAX) && (r.mode !== 'off' || turning || !!this.dragging)); }
      big.replaceChildren(r.mode === 'off' && !turning && !this.dragging ? 'Off' : h('span', {}, String(c ?? '–'), h('sup', {}, '°')));
      face.setAttribute('aria-valuenow', c ?? '');
    };
    paint(target);
    under.replaceChildren(r.heating ? icon('flame') : '', r.tempC == null ? 'Room temperature not known' : `${r.tempC.toFixed(1)}° in the room`);

    // Turn it: by its ring, or a step at a time.
    const from = (e) => {
      const box = face.getBoundingClientRect(), k = 300 / box.width;
      const x = (e.clientX - box.left) * k - 150, y = (e.clientY - box.top) * k - 146;
      const rel = ((Math.atan2(y, x) * 180) / Math.PI - 135 + 720) % 360;
      return { far: Math.hypot(x, y), c: rel > 315 ? DIAL_MIN : rel > 270 ? DIAL_MAX : DIAL_MIN + Math.round((rel / 270) * DIAL_STEPS) / 2 };
    };
    let held = null;
    if (usable) {
      face.addEventListener('pointerdown', (e) => {
        const p = from(e);
        if (p.far < 78) return;
        e.preventDefault();
        face.setPointerCapture(e.pointerId);
        clearTimeout(this.dialTimer);
        this.dragging = true;
        held = p.c;
        paint(held);
      });
      face.addEventListener('pointermove', (e) => {
        if (held == null) return;
        const { c } = from(e);
        if (Math.abs(c - held) > 7) return; // across the gap at the bottom: not from hottest to coldest in one go
        if (c !== held) { held = c; paint(held); }
      });
      const drop = () => { if (held == null) return; const c = held; held = null; this.dragging = false; this.turn(r.id, c); };
      face.addEventListener('pointerup', drop);
      face.addEventListener('pointercancel', drop);
      face.addEventListener('keydown', (e) => { const by = { ArrowUp: 0.5, ArrowRight: 0.5, ArrowDown: -0.5, ArrowLeft: -0.5 }[e.key]; if (by) { e.preventDefault(); this.turn(r.id, this.stepped(r, by, now)); } });
    }
    const step = (by, label) => h('button', { class: `dial-step${by > 0 ? ' more' : ''}`, type: 'button', 'aria-label': `${r.name} ${label}`, disabled: !usable, onclick: () => this.turn(r.id, this.stepped(r, by, now)) });

    const chip = (key, label) => h('button', { class: `hs-chip${keep === key ? ' on' : ''}`, type: 'button', 'aria-pressed': String(keep === key), disabled: !usable, onclick: () => this.keepFor(r, key) }, label);
    const chips = this.full ? h('div', { class: 'keep' }, h('div', { class: 'keep-label' }, r.boost && !r.boost.away && !turning ? 'Keep this temperature for' : 'When you turn it, keep that for'),
      h('div', { class: 'keep-chips' }, chip(60, '1 hour'), chip(120, '2 hours'),
        !r.boost?.away && !r.boost?.then && next && next.at - now < 24 * 3600e3 && next.at - now > 10 * 60e3 ? chip('next', `Until ${hhmm(next.at, this.tz)}`) : chip(240, '4 hours'), chip('hold', 'Until changed'))) : null;
    const mode = (m, ico, label) => h('button', { class: `hs-btn wide${r.mode === m && !turning ? ' on' : ''}`, type: 'button', 'aria-pressed': String(r.mode === m && !turning), disabled: !usable, onclick: () => { this.drop(); if (r.mode !== m || r.boost) this.setMode([r], m); else this.render(); } }, icon(ico), label);
    const cost = this.costing ? [this.cost('today', now), this.cost('week', now)] : null;
    return h('section', { class: `rm-now${r.busy ? ' busy' : ''}` },
      h('div', { class: 'dial' }, face, h('div', { class: 'dial-mid' }, big, under), step(-0.5, 'cooler'), step(0.5, 'warmer')),
      h('p', { class: 'rm-says' }, this.says(r, now, target, turning, keep)),
      chips,
      h('div', { class: 'rm-modes' }, mode('schedule', 'clock', r.mode === 'schedule' && !turning ? 'On schedule' : 'Back to schedule'), mode('off', 'power', r.mode === 'off' ? 'Off' : 'Turn off'),
        this.full ? h('button', { class: `hs-btn wide${r.boost?.away && !turning ? ' on' : ''}`, type: 'button', disabled: !usable, onclick: () => this.askUnused(r) }, icon('away'), r.boost?.away || r.boost?.then ? 'Change dates' : 'Not in use') : null,
        this.temps && r.week ? h('button', { class: `hs-btn wide${r.temp ? ' on' : ''}`, type: 'button', disabled: !usable, onclick: () => this.askWeek(r) }, icon('calendar'), 'Temporary schedule') : null),
      cost && cost[1].days ? h('p', { class: 'rm-cost' }, `About ${money(cost[0].rooms[r.id]?.pence ?? 0)} today${cost[1].days > 1 ? ` and ${money(cost[1].rooms[r.id]?.pence ?? 0)} over ${cost[1].days} days` : ''}`) : null);
  }

  /** What the room is doing, or is about to do, in a sentence. */
  says(r, now, target, turning, keep) {
    const baby = isNursery(r.name) && target > NURSERY_MAX && r.mode !== 'off' ? ' A baby\'s room is best between 16° and 20°.' : '';
    if (!r.online) return 'Offline: eWeLink can\'t reach this valve. Check its batteries.';
    const next = planAt(r.week, now, this.tz)?.next;
    const rest = r.boost?.away && this.keeps ? r.boost : r.boost?.then;
    const unused = rest ? `${deg(rest.c)} until ${dateWords(rest.until, this.tz)}` : '';
    if (turning) {
      return `${deg(target)} ${keep === 'hold' ? 'until you change it' : keep === 'next' ? `until ${hhmm(next.at, this.tz)}` : keep === 'left' ? `for the ${leftText(r.boost.until - now)} left` : `for ${minutesWords(keep)}`}${keep === 'hold' ? '' : unused ? `, then back to ${unused}` : ', then back to its schedule'}.${baby}`;
    }
    if (r.boost?.away) return `Not in use: ${deg(r.boost.c)} until ${dateWords(r.boost.until, this.tz)}, then ${{ schedule: 'back to its schedule', off: 'off' }[r.boost.back] || 'back to what it was'}.`;
    if (r.boost && unused) return `${deg(r.boost.c)} for another ${leftText(r.boost.until - now)}, then back to ${unused}.${baby}`;
    if (r.boost) return `${deg(r.boost.c)} for another ${leftText(r.boost.until - now)}, then ${{ schedule: 'back to its schedule', off: 'off again' }[r.boost.back] || 'back to what it was'}.${baby}`;
    if (r.mode === 'off') return 'Off. It only opens to keep the room from freezing.';
    if (r.mode === 'manual') return `Held at ${deg(r.targetC)} until you change it.${baby}`;
    // Once a temporary schedule has ended, the next change is the usual one's.
    const until = r.temp?.until > now ? ` Temporary schedule until ${dateWords(r.temp.until, this.tz)}.` : '';
    return `${next && !(until && next.at >= r.temp.until) ? `Next change: ${deg(next.c)} at ${whenWords(next.at, now, this.tz)}.` : until ? `${deg(target)} for now.` : `Its schedule is ${deg(target)} all week.`}${until}${baby}`;
  }

  stepped(r, by, now) {
    if (this.dial?.id === r.id) return clamp(toStep(this.dial.c + by), DIAL_MIN, DIAL_MAX);
    // From Off, the first tap starts from its own manual temperature rather than the frost one.
    if (r.mode === 'off') return clamp(toStep(r.manualC ?? 19), DIAL_MIN, DIAL_MAX);
    return clamp(toStep((targetOf(r, now, this.tz) ?? 19) + by), DIAL_MIN, DIAL_MAX);
  }

  turn(id, c) {
    if (this.dial && this.dial.id !== id) this.flush();
    this.dial = { id, c };
    clearTimeout(this.dialTimer);
    this.dialTimer = setTimeout(() => this.flush(), SEND_AFTER);
    this.render();
  }

  drop() { clearTimeout(this.dialTimer); this.dial = null; }

  /** Send the dial's temperature now, if it was turned. */
  flush() {
    clearTimeout(this.dialTimer);
    const d = this.dial;
    this.dial = null;
    const r = d && this.room(d.id);
    if (r) this.apply(r, d.c);
  }

  keepFor(r, key) {
    this.keep = key;
    // A temperature is being turned to, or already held or boosted: that is what the new time is for.
    if (this.dial?.id === r.id) return this.turn(r.id, this.dial.c);
    if (r.boost ? !r.boost.away : r.mode === 'manual') return this.apply(r, r.boost?.c ?? r.targetC);
    this.render();
  }

  apply(r, c) {
    const now = Date.now(), keep = this.keepNow(r, now);
    if (keep === 'hold') {
      if (r.mode === 'manual' && !r.boost && r.targetC === c) return this.render();
      return this.send([r], { temperature: c }, { mode: 'manual', targetC: c, manualC: c, boost: null }, `${r.name}: ${deg(c)} until you change it`);
    }
    // Turned back to where the schedule already has it.
    if (r.mode === 'schedule' && c === targetOf(r, now, this.tz)) return this.render();
    const next = planAt(r.week, now, this.tz)?.next;
    const min = keep === 'next' && next ? (next.at - now) / 60e3 : keep === 'left' && r.boost ? (r.boost.until - now) / 60e3 : Number(keep) || 60;
    this.keep = null;
    return this.boost([r], c, clamp(Math.round(min), 5, this.mostDays * 1440), { away: keep === 'left' && !!r.boost?.away });
  }

  // ---------- A room's week ----------
  changed() { return !!this.edit && Object.keys(this.toSave()).length > 0; }

  /** The week as it would be saved: the day being changed, on every day it's for. */
  draft() {
    const { base, day, key, scope } = this.edit;
    const days = scopesFor(key).find((s) => s.key === scope).days;
    return Object.fromEntries(DAYS.map((d) => [d, d === key || days.includes(d) ? day : base[d]]));
  }

  toSave() {
    const week = this.api.data()?.list.find((r) => r.id === this.edit?.id)?.week;
    return week ? changedDays(week, this.draft()) : {};
  }

  /** Choose a stretch to change. Another day: what was changed so far is kept. */
  choose(key, i) {
    const e = this.edit, base = this.draft();
    const inScope = scopesFor(e.key).find((s) => s.key === e.scope).days.includes(key);
    this.edit = { ...e, base, key, day: copyDay(base[key]), i: Math.min(i, base[key].length - 1), scope: inScope && e.scope !== 'day' ? e.scope : usualScope(base, key) };
    this.render();
  }

  drawWeekSide(r, now) {
    if (!this.full || !r.week) {
      return h('section', { class: 'rm-week' }, h('div', { class: 'hs-empty' }, this.full ? 'eWeLink didn\'t send this valve\'s schedule, so change it in the eWeLink app.' : 'Its schedule shows here once the relay is updated.'));
    }
    const today = dayOf(now, this.tz);
    if (this.edit?.id !== r.id) {
      const min = minuteOf(now, this.tz);
      this.edit = { id: r.id, base: r.week, key: today, day: copyDay(r.week[today]), i: r.week[today].filter((p) => p.at <= min).length - 1, scope: usualScope(r.week, today) };
    }
    const e = this.edit, week = this.draft();
    const scopes = scopesFor(e.key), forDays = scopes.find((s) => s.key === e.scope).days;
    const rows = DAYS.map((d) => this.drawEditDay(d, week[d], { now: d === today ? minuteOf(now, this.tz) : null, on: d === e.key, linked: forDays.includes(d) }));
    const p = e.day[e.i], end = e.day[e.i + 1]?.at ?? 1440;
    const put = (day, i = e.i) => { this.edit = { ...e, day, i }; this.render(); };
    const split = splitPeriod(e.day, e.i);
    const save = Object.keys(this.toSave()).length;
    const stepper = (label, value, down, up, canDown, canUp) => h('div', { class: 'ed-step', role: 'group', 'aria-label': label }, h('span', { class: 'ed-what' }, label),
      h('button', { type: 'button', 'aria-label': `${label} down`, disabled: !canDown, onclick: down }), h('b', {}, value), h('button', { type: 'button', class: 'more', 'aria-label': `${label} up`, disabled: !canUp, onclick: up }));
    const starts = (by) => { const day = moveStart(e.day, e.i, p.at + by); return day[e.i].at !== p.at ? () => put(day) : null; };
    const earlier = starts(-SNAP), later = starts(SNAP);
    const editor = h('div', { class: 'ed' },
      h('div', { class: 'ed-top' }, h('h2', {}, `${DAY_NAME[e.key]}, ${clock(p.at)} to ${end === 1440 ? 'midnight' : clock(end)}`),
        h('div', { class: 'hs-segs', role: 'group', 'aria-label': 'Which days this changes' }, ...scopes.map((s) => h('button', { class: `hs-seg${s.key === e.scope ? ' on' : ''}`, type: 'button', 'aria-pressed': String(s.key === e.scope), onclick: () => { this.edit = { ...e, scope: s.key }; this.render(); } }, s.label)))),
      h('div', { class: 'ed-row' },
        stepper('Temperature', deg(p.c), () => put(setTemp(e.day, e.i, p.c - 0.5)), () => put(setTemp(e.day, e.i, p.c + 0.5)), p.c > MIN_C, p.c < DIAL_MAX),
        stepper('Starts', clock(p.at), earlier, later, !!earlier && e.i > 0, !!later && e.i > 0),
        h('button', { class: 'hs-btn', type: 'button', disabled: !split, onclick: () => put(split, e.i + 1) }, icon('plus'), 'Add a change'),
        h('button', { class: 'hs-btn', type: 'button', disabled: e.day.length < 2, onclick: () => put(removePeriod(e.day, e.i), Math.max(0, e.i - 1)) }, icon('close'), 'Remove')),
      this.drawSave(r, now, save, isNursery(r.name) && p.c > NURSERY_MAX ? 'A baby\'s room is best between 16° and 20°.' : ''));
    // On a phone the line below the week that says this is off the screen while the days are changed.
    const until = r.temp ? (r.temp.until > now ? r.temp.until : null) : e.until;
    return h('section', { class: `rm-week${r.busy ? ' busy' : ''}` }, until ? h('p', { class: 'rm-temp', 'aria-hidden': 'true' }, icon('calendar'), `Temporary until ${dateWords(until, this.tz)}`) : null,
      h('div', { class: 'wk' }, h('div', { class: 'hr-hours', 'aria-hidden': 'true' }, ...[0, 6, 12, 18, 24].map((x) => h('span', { style: { left: pct(x / 24) } }, `${String(x).padStart(2, '0')}:00`))), ...rows), editor);
  }

  /** Below the week: save it for good or until a day, or what a temporary schedule is up to. */
  drawSave(r, now, changed, warning) {
    const until = r.temp ? (r.temp.until > now ? r.temp.until : null) : this.edit.until;
    const when = until && dateWords(until, this.tz), off = !r.online || !!r.busy;
    const button = (label, onclick, { go = false, disabled = off } = {}) => h('button', { class: `hs-btn${go ? ' go' : ''}`, type: 'button', disabled, onclick }, label);
    const drop = () => { this.edit = null; this.render(); };
    const says = warning || (changed ? '' : r.temp ? (when ? `Temporary until ${when}, then its usual schedule.` : 'Its usual schedule is on its way back.')
      : when ? `Until ${when}. Now change its times.` : 'Tap a stretch to change it, or drag where it starts.');
    return h('div', { class: 'ed-save' }, h('span', { class: 'ed-says' }, says),
      ...(changed ? [button('Discard', drop, { disabled: false }),
        when ? null : this.temps && !r.temp ? button('Save until…', () => this.askWeek(r)) : null,
        button(when ? `Save until ${when}` : 'Save schedule', () => (when && !r.temp ? this.keepWeekUntil(r, this.toSave(), until) : this.saveWeek(r)), { go: true })]
        : r.temp ? [when ? button('Change date', () => this.askWeek(r)) : null, button(when ? 'End now' : 'Try now', () => this.endTemp(r))]
          : when ? [button('Cancel', drop, { disabled: false })] : []));
  }

  drawEditDay(d, day, { now, on, linked }) {
    const strip = h('div', { class: 'day edit' });
    stretches(day).forEach((s, i) => {
      const b = h('button', { type: 'button', class: `blk plan ${heat(s.c)}${rise(s.c) < SHORT ? ' low' : ''}${on && i === this.edit.i ? ' sel' : ''}`, 'aria-label': `${DAY_NAME[d]} ${clock(s.from)} to ${clock(s.to)}: ${deg(s.c)}`, style: { left: pct(s.from / 1440), width: pct((s.to - s.from) / 1440), height: '100%' } },
        h('span', { class: 'fill', style: { height: pct(rise(s.c)) } }), s.to - s.from >= 75 ? h('em', {}, deg(s.c)) : null);
      b.style.setProperty('--up', pct(rise(s.c)));
      b.addEventListener('click', () => this.choose(d, i));
      strip.append(b);
    });
    if (now != null) strip.append(h('span', { class: 'now', style: { left: pct(now / 1440) } }));
    // Where each stretch starts can be dragged, on the day being changed.
    if (on) {
      day.slice(1).forEach((p, j) => {
        const i = j + 1;
        const grip = h('span', { class: `grip${i === this.edit.i ? ' sel' : ''}`, style: { left: pct(p.at / 1440) } }, h('b', {}, clock(p.at)));
        grip.addEventListener('pointerdown', (ev) => {
          ev.preventDefault();
          grip.setPointerCapture(ev.pointerId);
          this.dragging = true;
          const box = strip.getBoundingClientRect();
          const e = this.edit;
          let next = e.day;
          const move = (m) => {
            next = moveStart(e.day, i, ((m.clientX - box.left) / box.width) * 1440);
            const at = next[i].at;
            grip.style.left = pct(at / 1440);
            grip.firstChild.textContent = clock(at);
            const blks = strip.querySelectorAll('.blk');
            stretches(next).forEach((s, k) => { blks[k].style.left = pct(s.from / 1440); blks[k].style.width = pct((s.to - s.from) / 1440); });
          };
          const stop = () => {
            grip.removeEventListener('pointermove', move);
            this.dragging = false;
            this.edit = { ...e, day: next, i };
            this.render();
          };
          grip.addEventListener('pointermove', move);
          grip.addEventListener('pointerup', stop, { once: true });
          grip.addEventListener('pointercancel', stop, { once: true });
        });
        strip.append(grip);
      });
    }
    return h('div', { class: `wk-day${on ? ' on' : ''}${linked ? ' linked' : ''}${now != null ? ' today' : ''}`, 'data-day': d }, h('span', { class: 'wk-name' }, DAY_SHORT[d]), strip);
  }

  saveWeek(r) {
    // A temporary schedule whose time is up: what's changed is the usual one.
    const days = this.toSave(), names = DAYS.filter((d) => days[d]), temp = r.temp?.until > Date.now(), old = r.temp && !temp ? r.temp.back : r.week;
    if (!names.length) return;
    this.edit = null;
    const which = names.length === 7 ? 'every day' : names.length === 5 && !days.sat && !days.sun ? 'Monday to Friday' : names.length === 2 && days.sat && days.sun ? 'the weekend' : andList(names.map((d) => DAY_NAME[d]));
    const before = Object.fromEntries(names.map((d) => [d, old[d]]));
    this.send([r], { week: days }, { week: { ...old, ...days } },
      (got) => (got.kept ? `${r.name}: ${temp ? 'temporary' : 'new'} schedule saved for ${which}` : `${r.name}: eWeLink took the new schedule but doesn't show it yet. Check it in a minute.`),
      { label: 'Undo', fn: () => { const x = this.room(r.id); if (x) this.send([x], { week: before }, { week: { ...x.week, ...before } }, `${r.name}: old schedule put back`); } });
  }

  // ---------- Costs ----------
  cost(range, now) {
    const u = this.api.usage(), set = this.api.settings.heating;
    return costs({
      days: u?.days || {}, want: datesFor(range, now, this.tz), ids: (this.api.data()?.list || []).map((r) => r.id), sizes: set.sizes, noValve: set.noValve,
      gas: gasByDay(this.api.gas(), this.tz), baseKwh: Number(set.baseKwh) || 0, priceP: Number(set.gasP) || 0,
    });
  }

  drawCosts(now) {
    const u = this.api.usage(), c = this.cost(this.range, now);
    if (!u || !Object.keys(u.days).length) {
      return [h('div', { class: 'hs-empty' }, !u ? 'Asking the relay…' : u.recording ? 'Nothing recorded yet. Costs start once a radiator has been on.' : 'Costs are worked out from how long each radiator is on while the boiler runs, so they need the boiler rule on (the relay\'s setup page).')];
    }
    const names = Object.fromEntries(this.rooms().map((r) => [r.id, r.name]));
    const rows = Object.entries(c.rooms).map(([id, x]) => ({ id, name: id === NO_VALVE ? 'Bathroom (no valve)' : names[id], ...x })).sort((a, b) => b.pence - a.pence || a.name.localeCompare(b.name));
    const top = Math.max(...rows.map((x) => x.pence), 1);
    const seg = (key, label) => h('button', { class: `hs-seg${this.range === key ? ' on' : ''}`, type: 'button', 'aria-pressed': String(this.range === key), onclick: () => { this.range = key; this.render(); } }, label);
    const first = Object.keys(u.days).sort()[0];
    const partial = datesFor(this.range, now, this.tz).length > c.days;
    const head = h('div', { class: 'co-head' },
      h('div', { class: 'co-sum' }, h('b', {}, money(c.pence)), h('span', {}, `about ${c.kwh < 10 ? c.kwh.toFixed(1) : Math.round(c.kwh)} kWh of gas${this.range === 'today' ? ' so far today' : partial ? ` since ${shortDate(first)}` : this.range === 'week' ? ' in the last 7 days' : ' this month'}. The boiler ran for ${hours(c.boilerMin)}.`)),
      h('div', { class: 'hs-segs', role: 'group', 'aria-label': 'Period' }, seg('today', 'Today'), seg('week', '7 days'), seg('month', 'This month')));
    const table = h('div', { class: 'co-rooms', role: 'table', 'aria-label': 'Heating cost by room' }, ...rows.map((x) => h('div', { class: 'co-row', role: 'row', 'data-id': x.id },
      h('span', { class: 'co-name', role: 'cell' }, x.name),
      h('span', { class: 'co-bar', role: 'presentation' }, h('i', { style: { width: pct(x.pence / top) } })),
      h('b', { role: 'cell' }, money(x.pence)),
      h('span', { class: 'co-more', role: 'cell' }, x.min >= 1 ? `on for ${hours(x.min)}` : 'not on'))));

    // Day by day: two weeks, or the month.
    const range = this.range === 'month' ? 'month' : 'week';
    const all = this.cost(range, now).byDay, tall = Math.max(...all.map((d) => d.pence || 0), 1);
    const today = dayKey(now, this.tz);
    const days = h('div', { class: 'co-days' }, h('h2', {}, range === 'month' ? 'Each day this month' : 'Each day this week'),
      h('div', { class: `co-cols${all.length > 10 ? ' many' : ''}` }, ...all.map((d) => h('div', { class: `co-col${d.day === today ? ' today' : ''}`, title: d.pence == null ? '' : `${shortDate(d.day)}: ${money(d.pence)}` },
        h('span', { class: 'co-v' }, d.pence == null || all.length > 10 ? '' : money(d.pence)),
        h('i', { style: { height: pct(d.pence == null ? 0 : Math.max(0.01, d.pence / tall)) } }),
        h('span', { class: 'co-d' }, all.length > 10 ? String(Number(d.day.slice(8))) : d.day === today ? 'Today' : weekdayShort(Date.parse(`${d.day}T12:00:00Z`), this.tz))))));
    const how = h('div', { class: 'co-how' },
      h('p', {}, c.calibrated
        ? `Estimates: each room's share is how long its radiator was on, times its size. ${c.metered ? `${c.metered === c.days ? (c.days === 1 ? 'The day adds' : 'The days add') : `${c.metered} of the ${c.days} days add`} up to your gas meter` : 'The total is based on your recent gas meter readings'}, less ${set1(this.api.settings.heating.baseKwh)} kWh a day for hot water and cooking.`
        : `Estimates, from how long each radiator was on and its size, at ${set1(c.priceP)}p a kWh. They're matched to your gas meter once there's a full day of readings.`),
      this.api.alone ? '' : h('button', { class: 'hs-btn', type: 'button', onclick: () => this.ask({ kind: 'sizes' }) }, icon('gear'), 'Radiator sizes'));
    return [h('div', { class: 'co-main' }, head, table), h('div', { class: 'co-side' }, days, how)];
  }

  // ---------- Sheets: the whole house, and radiator sizes ----------
  ask(what) { this.asking = what; this.touched = Date.now(); this.drawSheet(Date.now()); }

  drawSheet(now) {
    const a = this.asking;
    this.sheet.classList.toggle('hidden', !a);
    if (!a) { this.sheet.replaceChildren(); return; }
    const set = (x) => { this.asking = { ...a, ...x }; this.drawSheet(now); };
    const close = h('button', { class: 'sh-close', type: 'button', 'aria-label': 'Close', onclick: () => this.ask(null) }, icon('close'));
    if (a.kind === 'sizes') { this.sheet.replaceChildren(this.drawSizes(close)); return; }
    if (a.kind === 'unused') { this.sheet.replaceChildren(this.drawUnused(a, set, close, now)); return; }
    if (a.kind === 'week') { this.sheet.replaceChildren(this.drawFor(a, set, close, now)); return; }
    const online = this.rooms().filter((r) => r.online);
    const away = a.kind === 'away';
    // A room that isn't in use is left as it is, unless the house is away for longer.
    const unused = online.filter((r) => r.boost?.away && !(away && r.boost.until < now + a.min * 60e3)), rooms = online.filter((r) => !unused.includes(r));
    const babies = rooms.filter((r) => isNursery(r.name));
    const but = unused.length ? ` ${andList(unused.map((r) => r.name))} ${unused.length > 1 ? 'aren\'t in use, so they stay as they are' : `isn't in use, so it stays at ${deg(unused[0].boost.c)}`}.` : '';
    const morning = startOfDay(now, this.tz, 1) + 6 * 3600e3;
    const times = away ? [[240, '4 hours'], [Math.round((morning - now) / 60e3), 'Until 06:00'], [1440, '1 day'], [2880, '2 days'], [10080, '1 week']] : [[30, '30 min'], [60, '1 hour'], [120, '2 hours'], [180, '3 hours']];
    const lo = away ? 8 : 16, hi = away ? 18 : 23;
    const until = now + a.min * 60e3;
    const go = () => {
      this.ask(null);
      const cap = !away && a.c > NURSERY_MAX ? babies : [];
      const rest = rooms.filter((r) => !cap.includes(r));
      if (rest.length) this.boost(rest, a.c, a.min);
      if (cap.length) this.boost(cap, NURSERY_MAX, a.min);
    };
    this.sheet.replaceChildren(h('div', { class: 'sh-card', role: 'dialog', 'aria-label': away ? 'Away' : 'Boost all' }, close,
      h('h2', {}, away ? 'Turn the house down' : 'Boost every room'),
      h('p', {}, `${away ? 'Every room holds this temperature, then goes back to its schedule by itself.' : `Every room warms to this, then goes back to its schedule.${babies.length && a.c > NURSERY_MAX ? ` ${andList(babies.map((r) => r.name))} stops at ${NURSERY_MAX}°.` : ''}`}${but}`),
      this.drawTemp(a.c, lo, hi, set),
      h('div', { class: 'keep-chips' }, ...times.map(([m, label]) => h('button', { class: `hs-chip${a.min === m ? ' on' : ''}`, type: 'button', 'aria-pressed': String(a.min === m), onclick: () => set({ min: m }) }, label))),
      h('button', { class: 'hs-btn go', type: 'button', disabled: !rooms.length, onclick: go }, `${away ? 'Hold' : 'Boost to'} ${deg(a.c)} until ${whenWords(until, now, this.tz)}`)));
  }

  drawTemp(c, lo, hi, set) {
    return h('div', { class: `sh-temp ${heat(c)}` },
      h('button', { class: 'dial-step', type: 'button', 'aria-label': 'Cooler', disabled: c <= lo, onclick: () => set({ c: c - 0.5 }) }), h('b', {}, deg(c)),
      h('button', { class: 'dial-step more', type: 'button', 'aria-label': 'Warmer', disabled: c >= hi, onclick: () => set({ c: c + 0.5 }) }));
  }

  /** One room that won't be used for a while. Opened again, it starts from what was chosen. */
  /** How many days from today `until` is. */
  daysTo(until) { return Math.max(1, Math.round((startOfDay(until, this.tz) - startOfDay(Date.now(), this.tz)) / 864e5)); }

  askUnused(r) {
    this.drop();
    const b = r.boost?.away ? r.boost : r.boost?.then;
    const days = b ? this.daysTo(b.until) : 7;
    this.ask({ kind: 'unused', id: r.id, c: b ? clamp(b.c, 8, 18) : 12, days: Math.min(days, this.mostDays) });
  }

  drawUnused(a, set, close, now) {
    const r = this.room(a.id), most = this.mostDays;
    const until = startOfDay(now, this.tz, a.days);
    return h('div', { class: 'sh-card', role: 'dialog', 'aria-label': `${r.name} not in use` }, close,
      h('h2', {}, `${r.name} isn't in use`),
      h('p', {}, 'It holds this temperature, then goes back to its schedule by itself.'),
      this.drawTemp(a.c, 8, 18, set),
      ...this.drawUntil('Back in use on', a.days, most, until, set),
      h('button', { class: 'hs-btn go', type: 'button', disabled: !r.online, onclick: () => { this.ask(null); this.unuse(r, a.c, a.days); } }, `Keep at ${deg(a.c)} until ${dateWords(until, this.tz)}`));
  }

  /** Which day something ends: a day at a time, or in one tap. */
  drawUntil(label, days, most, until, set) {
    const chips = [[3, '3 days'], [7, '1 week'], [14, '2 weeks'], [28, '4 weeks']].filter(([d]) => d <= most);
    return [h('div', { class: 'ed-step sh-until', role: 'group', 'aria-label': label }, h('span', { class: 'ed-what' }, 'Until'),
      h('button', { type: 'button', 'aria-label': 'A day earlier', disabled: days <= 1, onclick: () => set({ days: days - 1 }) }), h('b', {}, dateWords(until, this.tz)),
      h('button', { type: 'button', class: 'more', 'aria-label': 'A day later', disabled: days >= most, onclick: () => set({ days: days + 1 }) })),
    h('div', { class: 'keep-chips' }, ...chips.map(([d, words]) => h('button', { class: `hs-chip${days === d ? ' on' : ''}`, type: 'button', 'aria-pressed': String(days === d), onclick: () => set({ days: d }) }, words)))];
  }

  /** A schedule for a while: until which day? */
  askWeek(r) {
    this.drop();
    const until = r.temp?.until > Date.now() ? r.temp.until : this.edit?.id === r.id ? this.edit.until : null;
    this.ask({ kind: 'week', id: r.id, days: until ? Math.min(this.daysTo(until), 90) : 7 });
  }

  drawFor(a, set, close, now) {
    const r = this.room(a.id), until = startOfDay(now, this.tz, a.days), when = dateWords(until, this.tz);
    const changed = this.changed();
    const go = () => {
      this.ask(null);
      if (r.temp || changed) return this.keepWeekUntil(r, r.temp ? { ...r.week, ...this.toSave() } : this.toSave(), until);
      // Which day comes first; then its times, in the room itself.
      if (this.view !== 'room') this.go('room', r.id);
      this.edit = { ...this.edit, until };
      this.render();
      this.body.querySelector('.rm-week')?.scrollIntoView({ block: 'start' });
    };
    return h('div', { class: 'sh-card', role: 'dialog', 'aria-label': `${r.name}: temporary schedule` }, close,
      h('h2', {}, r.temp ? 'Temporary schedule' : changed ? 'Save it until when?' : `${r.name}: temporary schedule`),
      h('p', {}, r.temp || changed ? 'Its usual schedule comes back by itself at the start of that day.' : 'Different times for a while. Its usual schedule comes back by itself at the start of the day you choose.'),
      ...this.drawUntil('Usual schedule back on', a.days, 90, until, set),
      h('button', { class: 'hs-btn go', type: 'button', disabled: !r.online, onclick: go }, r.temp ? `Keep it until ${when}` : changed ? `Save until ${when}` : 'Next: choose its times'));
  }

  drawSizes(close) {
    const cfg = this.api.settings.heating;
    const row = (id, name, value, more = []) => h('div', { class: 'sz-row', 'data-id': id }, h('span', {}, name),
      h('div', { class: 'hs-segs', role: 'group', 'aria-label': `${name} radiator size` }, ...more, ...SIZE_ORDER.map((k) => ({ k, label: SIZES[k].label })).map(({ k, label }) => h('button', { class: `hs-seg${value === k ? ' on' : ''}`, type: 'button', 'aria-pressed': String(value === k), onclick: () => pick(id, k) }, label))));
    const pick = (id, k) => {
      if (id === NO_VALVE) cfg.noValve = k; else cfg.sizes = { ...cfg.sizes, [id]: k };
      this.api.save();
      this.render();
    };
    const base = Number(cfg.baseKwh) || 0;
    const setBase = (x) => { cfg.baseKwh = clamp(x, 0, 30); this.api.save(); this.render(); };
    return h('div', { class: 'sh-card sizes', role: 'dialog', 'aria-label': 'Radiator sizes' }, close, h('h2', {}, 'Radiator sizes'),
      h('p', {}, 'A bigger radiator uses more gas in the same time. Medium is about a metre wide with two panels. Small is half that, or a single panel. Large is about 1.6 metres. Extra large is two radiators.'),
      h('div', { class: 'sz-rows' }, ...this.rooms().map((r) => row(r.id, r.name, SIZES[cfg.sizes[r.id]] ? cfg.sizes[r.id] : 'm')),
        row(NO_VALVE, 'Bathroom, with no valve', cfg.noValve, [h('button', { class: `hs-seg${cfg.noValve ? '' : ' on'}`, type: 'button', 'aria-pressed': String(!cfg.noValve), onclick: () => pick(NO_VALVE, '') }, 'None')]),
        h('div', { class: 'sz-row' }, h('span', {}, 'Hot water and cooking'), h('div', { class: 'ed-step', role: 'group', 'aria-label': 'Hot water and cooking' }, h('button', { type: 'button', 'aria-label': 'Less', disabled: base <= 0, onclick: () => setBase(base - 1) }), h('b', {}, `${set1(base)} kWh a day`), h('button', { type: 'button', class: 'more', 'aria-label': 'More', onclick: () => setBase(base + 1) })))));
  }

  /** For the dock button: what the heating is up to, in two or three words. */
  static summary(data) {
    const on = (data?.list || []).filter((r) => r.online && r.heating);
    if (!data?.list?.length) return '';
    if (data.boiler?.enabled && !data.boiler.calling) return 'Boiler off';
    return on.length ? `${on.length} room${on.length === 1 ? '' : 's'} warming` : 'All warm enough';
  }
}

/** What the boiler is doing. The relay's own words when there's more to it than which rooms it's on for. */
const boilerSays = (b) => (b.calling && b.demand?.length && !b.fallback && /^Boiler on: /.test(b.words) ? `Boiler on for ${andList(b.demand.map(roomName))}` : (b.words || (b.calling ? 'Boiler on' : 'Boiler off')).replace(/ radiator\b/g, ''));
const set1 = (x) => String(Math.round(Number(x) * 100) / 100);
const shortDate = (day) => { const [, m, d] = day.split('-').map(Number); return `${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]}`; };
