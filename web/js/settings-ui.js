// Settings screen: a setup checklist plus one section per data source. Everything typed
// here is saved in this browser only.

import { h, svg, describeError } from './util.js';
import { exportSettings, importSettings } from './config.js';
import { Google, redirectUri } from './google.js';
import { Nest, isCamera, isThermostat, deviceName } from './nest.js';
import { listCalendars } from './calendar.js';
import { listTaskLists, createTaskList } from './tasks.js';
import { lookupPlace } from './weather.js';
import { newKey } from './kia.js';
import { detectEnv, MUSIC_APPS, ASSISTANTS } from './launcher.js';
import { hhmm, dayKey, startOfDay, partsInTz } from './time.js';
import { exportSpotify, importSpotify, spotifyEnded } from './spotify.js';
import { LOCATION_WHY } from './sun.js';
import { checkSubName } from './doorbell.js';
import { Chime } from './chime.js';
import { SOUNDS, soundById } from './chime-sounds.js';
import { listTracks, addTrack, removeTrack, MAX_BYTES } from './tracks.js';
import { Octopus, regionFromTariff } from './octopus.js';
import { Bright } from './bright.js';
import { Fuse, normaliseDateAnswer, chartSummary } from './fuse.js';
import { Radiators, newAccessKey, phoneLink } from './radiators.js';
import { qrSvg } from './qr.js';
import { slotWhen, untilWords } from './ui.js';

const ENV_LABEL = {
  webview: 'Kiosk app (all buttons work)',
  fully: 'Fully Kiosk (all buttons work)',
  chrome: 'Chrome (Home button not possible; Claude/Gemini open their apps)',
  desktop: 'Desktop browser (buttons only work on the tablet)',
};

export function checklist(s, st) {
  // 'pending' = set up but not tried yet (it's tried after Save & close).
  const res = (name) => (!st.status[name] ? 'pending' : st.status[name].error ? 'bad' : 'ok');
  // A ✗ shows its reason; otherwise the detail says what's set up.
  const item = (state, text, detail = '', source = '') => ({
    state, text,
    detail: state === 'bad' ? st.status[source]?.error || detail : state === 'pending' ? [detail, 'checked after Save & close'].filter(Boolean).join(' · ') : detail,
  });
  const signed = !!s.google.refreshToken;
  return [
    item(s.weather.lat != null ? res('weather') : 'todo', 'Weather location', s.weather.place, 'weather'),
    ...(s.energy.source === 'bright' ? [
      item(s.bright.username && s.bright.password ? res('bright') : 'todo', 'Electricity usage (Bright)', s.bright.username && s.bright.password
        ? [s.energy.unitRate > 0 ? `${s.energy.unitRate}p a kWh + ${s.energy.standing}p a day` : 'add your unit rate for £', st.brightNewest ? `newest reading ${slotWhen(st.brightNewest, Date.now(), s.tz)}` : ''].filter(Boolean).join(' · ')
        : 'type your Bright email and password, then Save & close', 'bright'),
      item(s.bright.discovered?.live ? res('brightlive') : 'off', 'Live usage (Glow display)', s.bright.discovered?.live ? '' : 'optional: needs a Glow display/CAD', 'brightlive'),
    ] : s.energy.source === 'fuse' ? [
      // A property but no sign-in: Fuse ended the session (or it was moved here in copied settings).
      item(s.fuse.premisesId && st.fuseSignedIn ? res('fuse') : s.fuse.premisesId ? 'bad' : 'todo', 'Electricity and gas (Fuse)', s.fuse.premisesId && st.fuseSignedIn
        ? [s.fuse.premisesName, ...(st.fuseNewest?.pid === s.fuse.premisesId ? [st.fuseNewest.elec ? `electricity to ${untilWords(st.fuseNewest.elec, Date.now(), s.tz)}` : '', st.fuseNewest.gas ? `gas to ${untilWords(st.fuseNewest.gas, Date.now(), s.tz)}` : ''] : [])].filter(Boolean).join(' · ')
        : s.fuse.premisesId ? 'Fuse signed the panel out. Press Send code to sign in again.' : 'press Send code, then type the code Fuse texts you', 'fuse'),
    ] : [
      item(s.octopus.tariff || s.octopus.discovered ? res('rates') : 'todo', 'Octopus Agile prices', s.octopus.discovered?.tariff || s.octopus.tariff, 'rates'),
      item(s.octopus.apiKey ? res('homemini') : 'todo', 'Octopus Home Mini (live usage)', '', 'homemini'),
    ]),
    item(signed ? 'ok' : 'todo', 'Google sign-in', signed ? '' : 'needed for Nest and Calendar'),
    item(s.google.thermostatId ? res('thermostat') : s.google.projectId ? 'todo' : 'off', 'Nest thermostat', '', 'thermostat'),
    item(s.google.cameraId ? 'ok' : s.google.projectId ? 'todo' : 'off', 'Nest camera (tap for live view)', st.status.camera?.error || ''),
    item(s.google.calendars.length ? res('calendar') : signed ? 'todo' : 'off', 'Google Calendar', s.google.calendars.map((c) => c.name).join(', '), 'calendar'),
    item(s.google.shoppingList?.id ? (s.google.scopes.includes('/auth/tasks') ? res('shopping') : 'bad') : signed ? 'todo' : 'off',
      'Shopping list (Google Tasks)', signed && !s.google.scopes.includes('/auth/tasks') ? 'sign in to Google again to allow it' : s.google.shoppingList?.name || '', 'shopping'),
    item(!s.google.doorbellSub ? 'off' : checkSubName(s.google.doorbellSub, s.google.projectId) || !s.google.projectId ? 'bad' : !signed || !s.google.scopes.includes('/auth/pubsub') ? 'bad' : res('doorbell'),
      'Doorbell alerts (pop-up and chime)',
      !s.google.doorbellSub ? 'optional: docs/doorbell.md'
        : checkSubName(s.google.doorbellSub, s.google.projectId) || (!s.google.projectId ? 'needs the Nest (Device Access) project ID'
          : !signed || !s.google.scopes.includes('/auth/pubsub') ? 'sign in to Google again to allow it' : ''), 'doorbell'),
    item(exportSpotify() && s.spotify.clientId ? (s.panel.music === 'amazonmusic' ? 'off' : res('spotify')) : s.spotify.clientId ? (spotifyEnded() ? 'bad' : 'todo') : 'off',
      'Spotify controls (optional, needs Premium)', s.panel.music === 'amazonmusic' ? 'the music button is set to Amazon Music'
        : s.spotify.clientId && !exportSpotify() ? (spotifyEnded() ? `the sign-in ended on ${new Date(spotifyEnded()).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })} (Spotify ends them after 6 months): tap Connect Spotify` : 'tap Connect Spotify') : '', 'spotify'),
    item(s.kia.url ? res('kia') : 'off', 'Kia battery (optional)', '', 'kia'),
    item(s.radiators?.relay ? (s.radiators.key ? res('radiators') : 'todo') : 'off', 'Radiators (Sonoff TRVZB, optional)',
      !s.radiators?.relay ? 'optional: docs/radiators.md' : !s.radiators.key ? 'type the access key' : st.radiators?.list?.length ? `${st.radiators.list.length} radiator${st.radiators.list.length === 1 ? '' : 's'}` : '', 'radiators'),
  ];
}

export function openSettings(root, ctx) {
  const { settings: s, save, state, google } = ctx;
  const draft = JSON.parse(JSON.stringify(s));
  let savedEarly = false; // Bright's Connect saved its details at once
  let connected = false; // …and Bright answered, so its checklist line shows that, not the panel's last try
  // Test buttons use clients bound to the unsaved draft, so Cancel really discards it.
  const draftGoogle = () => new Google(draft, () => {});
  const msg = h('div', { class: 'help' });
  // Results and errors appear right next to the button that was pressed.
  let active = null;
  const say = (t, bad = false, link = null) => {
    const el = active || msg;
    el.textContent = t;
    if (link) el.append(' ', h('a', { href: link.href, target: '_blank', rel: 'noopener noreferrer' }, link.text));
    el.classList.toggle('bad', bad);
  };

  const input = (obj, key, { type = 'text', placeholder = '', step, trim = true } = {}) => {
    const el = h('input', { type, placeholder, step, value: obj[key] ?? '', autocomplete: 'off', spellcheck: 'false' });
    el.addEventListener('input', () => { obj[key] = type === 'number' ? Number(el.value) : trim ? el.value.trim() : el.value; });
    return el;
  };
  const field = (label, el, help) => h('div', {}, h('label', {}, label, el), help ? h('div', { class: 'help' }, help) : null);
  const btn = (text, fn, secondary = false) => {
    const b = h('button', { class: `btn${secondary ? ' secondary' : ''}` }, text);
    const status = h('span', { class: 'btn-status', role: 'status' });
    b.addEventListener('click', async () => {
      b.disabled = true;
      active = status;
      say('Working…');
      try {
        await fn();
        if (status.textContent === 'Working…') say('');
      } catch (e) {
        say(describeError(e), true, e?.link);
      } finally {
        b.disabled = false;
        active = null;
      }
    });
    return h('span', { class: 'btn-wrap' }, b, status);
  };

  // Checklist
  const list = h('ul', { class: 'checklist' });
  const fuseApi = new Fuse(draft); // its tokens are in storage, shared with the panel; only the relay URL comes from the draft
  const listState = () => ({
    ...(connected && draft.energy.source === 'bright'
      ? { ...state, brightNewest: null, status: { ...state.status, bright: { ok: true }, brightlive: draft.bright.discovered?.live ? { ok: true } : null } }
      : connected && draft.energy.source === 'fuse'
        ? { ...state, fuseNewest: null, status: { ...state.status, fuse: { ok: true } } }
        : state),
    fuseSignedIn: fuseApi.signedIn,
  });
  const renderList = () => list.replaceChildren(...checklist(draft, listState()).map((i) => h('li', {},
    h('span', { class: i.state === 'ok' ? 'ok' : i.state === 'bad' ? 'bad' : 'off' }, i.state === 'ok' ? '✓' : i.state === 'bad' ? '✗' : i.state === 'pending' ? '…' : '○'),
    h('span', {}, i.text, i.detail ? h('span', { class: 'muted' }, ` · ${i.detail}`) : ''))));
  renderList();

  // Weather
  const place = h('input', { type: 'text', placeholder: 'Postcode or town, e.g. SW1A 1AA', value: '' });
  const placeNow = h('div', { class: 'help' }, draft.weather.place ? `Currently: ${draft.weather.place} (${draft.weather.lat?.toFixed?.(3)}, ${draft.weather.lon?.toFixed?.(3)})` : 'Not set');
  const weather = h('section', {}, h('h2', {}, 'Weather'), field('Where is the panel?', place), placeNow,
    btn('Find', async () => {
      const p = await lookupPlace(place.value);
      Object.assign(draft.weather, p);
      placeNow.textContent = `Currently: ${p.place} (${p.lat.toFixed(3)}, ${p.lon.toFixed(3)})`;
      say(`Found ${p.place}`);
    }));

  // Electricity: where usage comes from
  const brightInfo = h('div', { class: 'help' });
  const showBright = () => {
    const d = draft.bright.discovered;
    const meter = [d?.name, d?.veName].filter(Boolean).join(', ');
    brightInfo.textContent = d && (d.user ?? draft.bright.username) === draft.bright.username ? `Connected: meter found${meter ? ` (${meter})` : ''}${d.live ? ', with live usage from a Glow display' : '; live usage needs a Glow display'}.` : 'Not connected yet.';
  };
  showBright();
  const brightEmail = input(draft.bright, 'username', { placeholder: 'the email you use in the Bright app' });
  const brightPass = input(draft.bright, 'password', { type: 'password', trim: false });
  const brightEdited = () => { connected = false; showBright(); renderList(); };
  brightEmail.addEventListener('input', brightEdited);
  brightPass.addEventListener('input', brightEdited);
  const brightFields = h('div', {},
    field('Bright email', brightEmail),
    field('Bright password', brightPass, 'Stays on this tablet and goes only to Bright.'),
    brightInfo,
    btn('Connect', async () => {
      // A fresh sign-in, so a wrong password shows now rather than when the saved one runs out.
      connected = false;
      const b = new Bright(draft);
      b.forget();
      draft.bright.discovered = await b.discover();
      // Saved straight away (the sign-in and the switch to Bright), so Cancel can't lose a working
      // sign-in; the rest of the page (unit rate…) still waits for Save & close.
      s.bright = { ...draft.bright };
      s.energy = { ...s.energy, source: 'bright' };
      save();
      savedEarly = true;
      connected = true;
      showBright();
      renderList();
      say(draft.bright.discovered.live ? 'Bright connected and saved, with live usage' : 'Bright connected and saved');
    }),
    field('Unit rate (p/kWh, including VAT)', input(draft.energy, 'unitRate', { type: 'number', step: 0.01 }), 'From your Fuse (or other supplier) tariff details. For "today so far" in pounds.'),
    field('Standing charge (p/day, including VAT)', input(draft.energy, 'standing', { type: 'number', step: 0.01 })),
    field('Relay URL (only if needed)', input(draft.bright, 'proxy', { placeholder: 'https://bright-relay.<you>.workers.dev' }),
      'Leave empty. Only if the checklist says Bright is blocking this browser: see docs/bright.md (the address also has to be added to web/index.html).'));
  // Fuse Energy: a mobile number, an SMS code, sometimes identity questions. Only ever started by
  // a tap on "Send code": the panel never asks Fuse to text anyone by itself.
  const fuseInfo = h('div', { class: 'help' });
  const showFuse = (justNow = false) => {
    fuseInfo.textContent = draft.fuse.premisesId && fuseApi.signedIn ? `${justNow ? 'Fuse connected and saved. ' : ''}Signed in${draft.fuse.premisesName ? ` (${draft.fuse.premisesName})` : ''}.` : 'Not signed in yet.';
  };
  const codeIn = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 8, placeholder: '6-digit code', spellcheck: 'false' });
  const codeRow = h('div', { class: 'hidden' }, field('Code from the text message', codeIn));
  const questionsBox = h('div', { class: 'hidden' });
  const fuseDiag = h('pre', { class: 'diag hidden' }); // what Fuse sent, for a photo
  // The code worked (the sign-in is saved) but the property lookup after it didn't: pressing the button
  // again retries that, instead of asking for a code that has been used up.
  let pendingFinish = false;
  const finishFuse = async () => {
    let p;
    try { p = await fuseApi.premises(); } catch (e) {
      pendingFinish = true;
      throw new Error(`You're signed in, but Fuse didn't list your property (${describeError(e)}). Press the button again to retry: no new code is needed.`);
    }
    pendingFinish = false;
    Object.assign(draft.fuse, { premisesId: p.id, premisesName: p.name });
    // Saved straight away (the sign-in is, in storage; so are the switch and the property), so
    // Cancel can't lose a working sign-in. The rest of the page still waits for Save & close.
    s.fuse = { ...draft.fuse };
    s.energy = { ...s.energy, source: 'fuse' };
    draft.energy.source = 'fuse';
    sourceSel.value = 'fuse';
    save();
    savedEarly = true;
    connected = true;
    codeRow.classList.add('hidden');
    questionsBox.classList.add('hidden');
    codeIn.value = '';
    showSource();
    // Said here, not by the button that was pressed (a question's Continue button has just gone).
    showFuse(true);
  };
  const askQuestions = (q) => {
    const answers = q.questions.map((x) => ({ x, el: h('input', { type: x.kind === 'DATE' ? 'date' : 'text', autocomplete: 'off', spellcheck: 'false' }) }));
    questionsBox.replaceChildren(
      h('div', { class: 'help' }, [q.title, q.subtitle].filter(Boolean).join(': ') || 'Fuse wants to check who you are.'),
      ...answers.map(({ x, el }) => field(x.title, el)),
      btn('Continue', async () => {
        if (pendingFinish) return finishFuse();
        const responses = {};
        for (const { x, el } of answers) {
          const value = x.kind === 'DATE' ? normaliseDateAnswer(el.value) : el.value.trim();
          if (!value) throw new Error(x.kind === 'DATE' ? `${x.title}: type the date like 04/03/1965.` : `${x.title}: Fuse needs an answer.`);
          responses[x.key] = value;
        }
        const next = await fuseApi.answer(responses);
        if (next.done) await finishFuse(); else { askQuestions(next); say('Fuse has another question.'); }
      }));
    questionsBox.classList.remove('hidden');
    codeRow.classList.add('hidden');
  };
  const fuseFields = h('div', {},
    field('Mobile number on your Fuse account', input(draft.fuse, 'phone', { placeholder: '07700 900123' }), 'Fuse texts you a code to sign in, as its app does. There is no password.'),
    btn('Send code', async () => {
      connected = false;
      pendingFinish = false;
      await fuseApi.startSignIn(draft.fuse.phone);
      codeRow.classList.remove('hidden');
      questionsBox.classList.add('hidden');
      say('Code sent. Type it below. (Wait a few minutes before asking for another.)');
    }),
    codeRow,
    btn('Sign in', async () => {
      if (pendingFinish) return finishFuse();
      const r = await fuseApi.submitCode(codeIn.value);
      if (r.done) await finishFuse(); else askQuestions(r);
    }),
    questionsBox,
    fuseInfo,
    btn('Show what Fuse sent (for troubleshooting)', async () => {
      if (!draft.fuse.premisesId || !fuseApi.signedIn) throw new Error('Sign in to Fuse first.');
      const now = Date.now(), out = [];
      for (const ymd of [dayKey(now, draft.tz), dayKey(startOfDay(now, draft.tz, -1), draft.tz)]) out.push(chartSummary(await fuseApi.rawDay(draft.fuse.premisesId, ymd), ymd));
      // The month (a bar per day) and the year (a bar per month): what the D/M/Y chart is drawn from.
      const p = partsInTz(now, draft.tz), id = draft.fuse.premisesId;
      for (const [title, ask] of [[`${p.y}-${String(p.m).padStart(2, '0')} (this month, a bar per day)`, () => fuseApi.rawRange(id, p.y, p.m)], [`${p.y} (this year, a bar per month)`, () => fuseApi.rawRange(id, p.y)]]) {
        try { out.push(chartSummary(await ask(), title)); } catch (e) { out.push(`Fuse's chart for ${title}\ncouldn't be read: ${describeError(e)}`); }
      }
      fuseDiag.textContent = out.join('\n\n');
      fuseDiag.classList.remove('hidden');
    }, true),
    fuseDiag,
    btn('Sign out of Fuse', async () => {
      fuseApi.signOut();
      Object.assign(draft.fuse, { premisesId: '', premisesName: '' });
      s.fuse = { ...s.fuse, premisesId: '', premisesName: '' };
      save(); // can't be undone, so it isn't left for Save & close
      savedEarly = true;
      connected = false;
      showFuse();
      renderList();
      say('Signed out of Fuse.');
    }, true),
    field('Relay URL (only if needed)', input(draft.fuse, 'proxy', { placeholder: 'https://fuse-relay.<you>.workers.dev' }),
      'Leave empty. Only if the checklist says Fuse is blocking this browser: see docs/fuse.md (a Cloudflare workers.dev address needs nothing else).'));
  showFuse();
  const sourceSel = h('select', {},
    h('option', { value: 'octopus', selected: !['bright', 'fuse'].includes(draft.energy.source) }, 'Octopus: Agile prices and the Octopus Home Mini'),
    h('option', { value: 'bright', selected: draft.energy.source === 'bright' }, 'Bright app: any supplier, fixed price (half hours, often hours behind)'),
    h('option', { value: 'fuse', selected: draft.energy.source === 'fuse' }, 'Fuse app: electricity and gas, hourly (about an hour behind)'));
  const energy = h('section', {}, h('h2', {}, 'Electricity'),
    field('Usage comes from', sourceSel, "With Fuse, choose Fuse: it reads the same usage the Fuse app shows, electricity and gas. Bright reads any supplier's smart meter (set up in the free Bright app first; docs/bright.md)."),
    fuseFields, brightFields);

  // Octopus
  const octoInfo = h('div', { class: 'help' });
  const showOcto = () => {
    const d = draft.octopus.discovered;
    octoInfo.textContent = d
      ? `Found: tariff ${d.tariff} (region ${regionFromTariff(d.tariff)}), meter ${d.serial}, Home Mini ${d.deviceId ? 'yes' : 'not found'}`
      : 'Not connected yet';
  };
  showOcto();
  const octo = h('section', {}, h('h2', {}, 'Octopus Energy'),
    field('Account number', input(draft.octopus, 'account', { placeholder: 'A-1234ABCD' })),
    field('API key', input(draft.octopus, 'apiKey', { type: 'password', placeholder: 'sk_live_…' }),
      'From octopus.energy → Account → Personal details → API access. Stays on this tablet.'),
    octoInfo,
    btn('Connect', async () => {
      try {
        draft.octopus.discovered = await new Octopus(draft).discover();
      } catch (e) {
        if (e instanceof TypeError) throw new Error("Octopus didn't answer this browser. If the weather works, Octopus is blocking browser requests: see \"If Octopus is blocked\" in docs/octopus.md.");
        throw e;
      }
      showOcto();
      say('Octopus connected');
    }),
    field('Tariff code (optional)', input(draft.octopus, 'tariff', { placeholder: 'E-1R-AGILE-24-10-01-C' }),
      "Only needed if you don't add an API key: prices still work, live usage doesn't. The last letter is your region."),
    field('Home Mini refresh (seconds)', input(draft.octopus, 'pollSeconds', { type: 'number', step: 10 }),
      'Octopus allows about 100 requests an hour. 60 is safe.'),
    field('Proxy URL (only if needed)', input(draft.octopus, 'proxy', { placeholder: 'https://octopus-proxy.<you>.workers.dev' }),
      'Leave empty. Only if the checklist says Octopus is blocked in this browser: see docs/octopus.md (the address also has to be added to web/index.html).'));
  // Only the chosen source's details show.
  const showSource = () => {
    brightFields.classList.toggle('hidden', draft.energy.source !== 'bright');
    fuseFields.classList.toggle('hidden', draft.energy.source !== 'fuse');
    octo.classList.toggle('hidden', ['bright', 'fuse'].includes(draft.energy.source));
    if (!connected) showFuse();
    renderList();
  };
  sourceSel.addEventListener('change', () => { draft.energy.source = sourceSel.value; connected = false; showSource(); });
  showSource();

  // Google
  const redirect = redirectUri();
  const googleState = h('div', { class: 'help' });
  const devicePick = h('div', { class: 'pick' });
  const calPick = h('div', { class: 'pick' });
  const shopPick = h('div', { class: 'pick' });
  const showGoogle = () => {
    googleState.textContent = !draft.google.refreshToken ? 'Not signed in.'
      : draft.google.doorbellSub && !draft.google.scopes.includes('/auth/pubsub') ? 'Signed in, but not for doorbell alerts yet: sign in with Google again to allow them.' : 'Signed in.';
  };
  showGoogle();
  // Doorbell alerts: the Pub/Sub subscription (docs/doorbell.md), checked as it's typed.
  const subInput = input(draft.google, 'doorbellSub', { placeholder: 'projects/your-cloud-project-id/subscriptions/panel-doorbell' });
  const subWhy = h('div', { class: 'help' });
  const checkSub = () => {
    const why = checkSubName(draft.google.doorbellSub, draft.google.projectId);
    subWhy.textContent = why || 'Optional: a doorbell press opens its live view full screen with a chime. Set up in docs/doorbell.md, then sign in with Google again.';
    subWhy.classList.toggle('bad', !!why);
    showGoogle(); renderList();
  };
  subInput.addEventListener('input', checkSub);
  checkSub();
  // The sound: a built-in one, or a track of your own (kept on this tablet; only its first 30 seconds ever play).
  const soundSel = h('select', { 'aria-label': 'Doorbell sound' });
  const soundMsg = h('div', { class: 'help' });
  const soundSay = (t, bad = false) => { soundMsg.textContent = t; soundMsg.classList.toggle('bad', bad); };
  let myTracks = [];
  const fillSounds = async () => {
    try { myTracks = await listTracks(); } catch (e) { myTracks = []; soundSay(describeError(e), true); }
    const current = draft.panel.chimeSound || 'classic';
    const mine = myTracks.map((t) => ({ value: `track:${t.id}`, label: t.name }));
    const known = SOUNDS.some((x) => x.id === current) || mine.some((t) => t.value === current);
    const opt = (value, label) => h('option', { value, selected: value === current }, label);
    soundSel.replaceChildren(
      ...SOUNDS.map((x) => opt(x.id, x.label)),
      ...(mine.length ? [h('optgroup', { label: 'My tracks' }, ...mine.map((t) => opt(t.value, t.label)))] : []),
      ...(known ? [] : [opt(current, 'A track that is not on this tablet (the classic chime plays)')]));
    removeTrackBtn.classList.toggle('hidden', !current.startsWith('track:') || !known);
  };
  const addInput = h('input', { type: 'file', accept: 'audio/*,.mp3,.m4a,.aac,.ogg,.oga,.wav,.flac', class: 'hidden', 'aria-label': 'Choose a sound file' });
  const removeTrackBtn = h('button', { type: 'button', class: 'btn secondary hidden' }, 'Remove this track');
  const addTrackBtn = h('button', { type: 'button', class: 'btn secondary' }, 'Add my own track…');
  let testChime = ctx.chime || null; // one for the Test buttons, made when first needed
  const chimeForTest = () => (testChime ||= new Chime());
  soundSel.addEventListener('change', () => { draft.panel.chimeSound = soundSel.value; soundSay(''); fillSounds(); });
  addTrackBtn.addEventListener('click', () => addInput.click());
  addInput.addEventListener('change', async () => {
    const file = addInput.files?.[0];
    addInput.value = '';
    if (!file) return;
    soundSay(`Checking "${file.name}"…`);
    try {
      const t = await addTrack(file);
      draft.panel.chimeSound = `track:${t.id}`;
      await fillSounds();
      soundSay(`Added "${t.name}"${t.seconds ? ` (${Math.floor(t.seconds / 60)}:${String(Math.round(t.seconds % 60)).padStart(2, '0')})` : ''}. Only its first 30 seconds will play. Press Test chime to hear it, then Save & close.`);
    } catch (e) { soundSay(describeError(e), true); }
  });
  removeTrackBtn.addEventListener('click', async () => {
    const id = String(draft.panel.chimeSound || '').replace(/^track:/, '');
    const name = myTracks.find((t) => t.id === id)?.name || 'the track';
    try { await removeTrack(id); } catch (e) { return soundSay(describeError(e), true); }
    chimeForTest().stop();
    draft.panel.chimeSound = 'classic';
    await fillSounds();
    soundSay(`Removed "${name}". The classic chime is chosen. Save & close to keep that.`);
  });
  fillSounds();

  // The volume bar: even steps of loudness (see chime.js); 100% is as loud as a page can make it.
  const volume = h('input', { type: 'range', min: '10', max: '100', step: '5', value: String(Math.min(100, Math.max(10, Number(draft.panel.chimeVolume) || 100))), 'aria-label': 'Doorbell volume' });
  const volumeOut = h('output', { class: 'vol-out' }, `${volume.value}%`);
  volume.addEventListener('input', () => { draft.panel.chimeVolume = Number(volume.value); volumeOut.textContent = `${volume.value}%`; });
  const doorbellField = h('div', {}, h('label', {}, 'Doorbell subscription (optional)', subInput), subWhy,
    h('label', {}, 'Doorbell sound', soundSel),
    h('div', {}, addTrackBtn, removeTrackBtn, addInput),
    soundMsg,
    h('div', { class: 'help' }, `Your own tracks (mp3, m4a, ogg or wav, up to ${MAX_BYTES / 1048576} MB each) are kept on this tablet only: they are not uploaded and not in Copy settings. Any sound is cut at 30 seconds, and stops when you close the doorbell view.`),
    h('label', { class: 'vol' }, 'Doorbell volume', h('span', { class: 'vol-row' }, volume, volumeOut)),
    h('div', { class: 'help' }, "100% is the loudest the panel can make the chime; each step down is quieter. The tablet's own media volume still sets how loud that is: press Test chime after moving the bar."),
    btn('Test chime', async () => {
      const sound = draft.panel.chimeSound || 'classic';
      const ok = await chimeForTest().test({ volume: Number(volume.value) / 100, sound });
      if (!ok) throw new Error('Sound is blocked. Tap the screen once, and in WebView Kiosk → Settings → Web Engine turn Media Playback Requires User Gesture off. Turn the media volume up.');
      say(sound === 'classic' ? 'Ding-dong! (Turn the media volume up if that was quiet.)' : `Playing ${sound.startsWith('track:') ? 'your track' : soundById(sound).label.replace(/ \(.*\)$/, '')}. (Turn the media volume up if that was quiet.)`);
    }, true),
    btn('Stop', async () => { chimeForTest().stop(); }, true),
    btn('Test doorbell', async () => {
      if (!draft.google.cameraId) throw new Error('Choose the doorbell (camera & thermostat) first');
      ctx.testRing?.();
      say('Showing the doorbell as if it had been pressed.');
    }, true));

  const google_ = h('section', {}, h('h2', {}, 'Google (Nest camera, thermostat and Calendar)'),
    h('div', { class: 'help' }, 'Redirect URI to add to your Google OAuth client: ', h('span', { class: 'mono' }, redirect)),
    field('OAuth client ID', input(draft.google, 'clientId', { placeholder: '…apps.googleusercontent.com' })),
    field('OAuth client secret', input(draft.google, 'clientSecret', { type: 'password' })),
    field('Device Access project ID (Nest)', input(draft.google, 'projectId', { placeholder: 'leave empty for Calendar only' })),
    doorbellField,
    googleState,
    btn('Sign in with Google', async () => {
      if (!draft.google.clientId || !draft.google.clientSecret) throw new Error('Enter the client ID and secret first');
      // Any Android WebView (WebView Kiosk, Fully Kiosk…) gets Google's disallowed_useragent page.
      if (/; wv\)/.test(navigator.userAgent) || ['webview', 'fully'].includes(detectEnv())) throw new Error('Google blocks sign-in inside kiosk apps. Sign in using Chrome on this tablet, then use "Copy settings" below and paste them here.');
      Object.assign(s, draft); save();
      say('Opening Google…');
      google.signIn();
    }),
    btn('Choose camera & thermostat', async () => {
      const devs = await new Nest(draftGoogle(), draft).devices();
      const radios = (kind, test, key) => {
        const opts = devs.filter(test);
        if (!opts.length) return h('div', { class: 'muted' }, `No ${kind} found`);
        return h('div', {}, h('div', { class: 'muted' }, kind), ...opts.map((d) => {
          const r = h('input', { type: 'radio', name: key, checked: draft.google[key] === d.name });
          r.addEventListener('change', () => { draft.google[key] = d.name; if (key === 'cameraId') draft.panel.cameraName = deviceName(d); renderList(); });
          return h('label', {}, r, deviceName(d));
        }));
      };
      devicePick.replaceChildren(radios('Camera', isCamera, 'cameraId'), radios('Thermostat', isThermostat, 'thermostatId'));
    }, true),
    devicePick,
    btn('Choose calendars', async () => {
      const cals = await listCalendars(draftGoogle());
      calPick.replaceChildren(...cals.map((c) => {
        const cb = h('input', { type: 'checkbox', checked: draft.google.calendars.some((x) => x.id === c.id) });
        cb.addEventListener('change', () => {
          draft.google.calendars = draft.google.calendars.filter((x) => x.id !== c.id);
          if (cb.checked) draft.google.calendars.push({ id: c.id, name: c.name, color: c.color });
          renderList();
        });
        return h('label', {}, cb, c.name);
      }));
    }, true),
    calPick,
    btn('Choose shopping list', async () => {
      const g = draftGoogle();
      if (!g.signedIn) throw new Error('Sign in with Google first');
      // A sign-in from before the shopping list (or with Tasks unticked) can't read it: say so
      // rather than letting Google answer "403".
      if (!g.hasTasks) throw new Error("Your Google sign-in doesn't allow Google Tasks yet. In Chrome, tap Sign in with Google again and make sure the Tasks box is ticked on Google's screen (or tick Select all), then choose the list.");
      let lists = await listTaskLists(g);
      const pick = () => shopPick.replaceChildren(
        h('div', { class: 'help' }, 'A Google Tasks list. Add to it by voice ("Hey Google, add milk to my shopping list in Google Tasks") or with + on the panel.'),
        ...lists.map((l) => {
          const r = h('input', { type: 'radio', name: 'shopList', checked: draft.google.shoppingList?.id === l.id });
          r.addEventListener('change', () => { draft.google.shoppingList = { id: l.id, name: l.name }; renderList(); });
          return h('label', {}, r, l.name);
        }),
        lists.some((l) => /shopping/i.test(l.name)) ? null : btn('Create a "Shopping" list', async () => {
          const made = await createTaskList(g, 'Shopping');
          lists = [...lists, made];
          draft.google.shoppingList = made;
          pick();
          renderList();
        }, true));
      pick();
    }, true),
    shopPick,
    btn('Sign out of Google', async () => {
      // Revoke the token at Google too (a form post: no CORS preflight), then forget the choices.
      const token = draft.google.refreshToken;
      if (token) {
        await fetch('https://oauth2.googleapis.com/revoke', {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }),
        }).catch(() => {});
      }
      // Revoking can't be undone, so this is saved straight away (Cancel won't bring it back).
      const cleared = { refreshToken: '', scopes: '', calendars: [], shoppingList: null, cameraId: '', thermostatId: '' };
      Object.assign(draft.google, cleared);
      Object.assign(s.google, JSON.parse(JSON.stringify(cleared)));
      save();
      devicePick.replaceChildren();
      calPick.replaceChildren();
      showGoogle();
      renderList();
      say('Signed out of Google. Save & close to clear the calendar, thermostat and camera from the panel.');
    }, true));

  // Kia
  const keyOut = h('div', { class: 'help' });
  // Spotify
  const spState = h('div', { class: 'help' });
  const showSpotify = () => { spState.textContent = exportSpotify() ? 'Connected.' : spotifyEnded() ? 'Not connected: the sign-in ended (Spotify ends them after 6 months). Connect again.' : 'Not connected.'; };
  showSpotify();
  const spotify_ = h('section', {}, h('h2', {}, 'Spotify (music controls, optional)'),
    h('div', { class: 'help' }, "With Spotify Premium, the music button shows what's playing, and a tap opens controls: play/pause, skip, volume and which speaker. One-off setup in docs/spotify.md. Redirect URI for your Spotify app: ", h('span', { class: 'mono' }, redirect)),
    field('Spotify Client ID', input(draft.spotify, 'clientId', { placeholder: 'from developer.spotify.com/dashboard' })),
    spState,
    btn('Connect Spotify', async () => {
      if (!draft.spotify.clientId) throw new Error('Enter the Client ID first');
      Object.assign(s, draft); save();
      say('Opening Spotify…');
      location.assign(await ctx.spotify.authUrl(redirect));
    }),
    btn('Disconnect Spotify', async () => {
      ctx.spotify?.disconnect();
      showSpotify(); renderList();
      say('Disconnected. Save & close to hide the controls.');
    }, true));

  const kia = h('section', {}, h('h2', {}, 'Kia battery (optional)'),
    h('div', { class: 'help' }, 'Needs the GitHub Action described in docs/kia.md.'),
    field('Data URL', input(draft.kia, 'url', { placeholder: 'https://raw.githubusercontent.com/<you>/<repo>/kia-data/kia.json' })),
    field('Key', input(draft.kia, 'key', { type: 'password' })),
    btn('Generate a new key', async () => {
      draft.kia.key = newKey();
      keyOut.replaceChildren('New key (copy it into the GitHub secret KIA_PANEL_KEY): ', h('span', { class: 'mono' }, draft.kia.key));
    }, true), keyOut);

  // Radiators
  const radKey = input(draft.radiators, 'key', { type: 'password' });
  const radKeyOut = h('div', { class: 'help' });
  const phone = h('div', { class: 'phone-code' });
  const rads = h('section', {}, h('h2', {}, 'Radiators (optional)'),
    h('div', { class: 'help' }, 'Sonoff TRVZB radiator valves from the eWeLink app, through your own free relay on Cloudflare, which also lets Claude change them. One-off setup in docs/radiators.md. The Heating button opens them.'),
    field('Relay address', input(draft.radiators, 'relay', { placeholder: 'https://radiators-relay.yourname.workers.dev' })),
    field('Access key', radKey, 'The ACCESS_KEY you set on the relay. It is sent only to the relay.'),
    btn('Generate a new key', async () => {
      draft.radiators.key = newAccessKey();
      radKey.value = draft.radiators.key;
      radKeyOut.replaceChildren('New key (copy it into the relay\'s ACCESS_KEY secret, then Save & close): ', h('span', { class: 'mono' }, draft.radiators.key));
    }, true), radKeyOut,
    btn('Test', async () => {
      const { radiators: list } = await new Radiators(draft).list({ fresh: true });
      say(list.length
        ? `Found ${list.length}: ${list.map((r) => `${r.name}${r.tempC != null ? ` ${r.tempC.toFixed(1)}°` : ''}`).join(', ')}.`
        : "The relay answered, but eWeLink didn't list any radiator valves. Its setup page shows what eWeLink did list (docs/radiators.md).", !list.length);
    }, true),
    btn('Use on a phone', async () => {
      if (phone.firstChild) { phone.replaceChildren(); return; }
      if (!new Radiators(draft).configured) throw new Error('Fill in the relay address and access key first');
      phone.replaceChildren(svg(qrSvg(phoneLink(document.baseURI, draft.radiators))),
        h('div', { class: 'help' }, 'Scan this with the phone\'s camera and open the link. It opens Heating, already connected, and offers to go on the home screen. Anyone who scans it can control the heating and see your gas and electricity use, so only show it to people you want to. Press the button again to hide it.'));
    }, true), phone);

  // Panel
  const bool = (obj, key, label) => {
    const cb = h('input', { type: 'checkbox', checked: !!obj[key] });
    cb.addEventListener('change', () => { obj[key] = cb.checked; });
    return h('label', { class: 'row' }, cb, label);
  };
  const select = (obj, key, options) => {
    const el = h('select', {}, ...options.map(([v, label]) => h('option', { value: v, selected: obj[key] === v }, label)));
    el.addEventListener('change', () => { obj[key] = el.value; });
    return el;
  };
  const sunLine = h('div', { class: 'help' });
  const showSun = () => {
    const today = ctx.sun?.();
    const why = LOCATION_WHY[ctx.locateStatus?.()?.outcome];
    sunLine.textContent = `${today ? `Today: light from ${hhmm(today.rise)} (sunrise) to ${hhmm(today.set)} (sunset)` : 'Sunrise and sunset'} ${ctx.place?.() ? 'where the tablet is.' : `at the weather location${why ? ` (${why}: see docs/tablet.md)` : ''}.`}`;
  };
  showSun();
  const look = [
    field('Style', select(draft.panel, 'style', [['bold', 'Bold: big and clear, readable across the room'], ['ambient', 'Ambient: softer cards, tint follows the time of day']])),
    field('Theme', select(draft.panel, 'theme', [['auto', 'Auto: light from sunrise to sunset'], ['light', 'Always light'], ['dark', 'Always dark']])),
    sunLine,
    ctx.locateNow && !ctx.place?.() ? btn('Use this tablet\'s location', async () => {
      say('Asking the tablet…');
      const r = await ctx.locateNow();
      showSun();
      if (r !== 'ok') throw new Error(`No location: ${LOCATION_WHY[r] || r}. See docs/tablet.md.`);
      say('Done: sunrise and sunset are now for where the tablet is.');
    }, true) : null,
  ];
  const launcherSel = h('select', {}, ...['auto', 'webview', 'chrome', 'fully'].map((v) => h('option', { value: v, selected: draft.panel.launcher === v }, v)));
  launcherSel.addEventListener('change', () => { draft.panel.launcher = launcherSel.value; });
  const panel = h('section', {}, h('h2', {}, 'Panel'), ...look,
    field('Camera name', input(draft.panel, 'cameraName')),
    bool(draft.panel, 'cameraBattery', 'Battery-powered camera (tap for live view; stops after 5 minutes)'),
    field('Green below (p/kWh)', input(draft.panel, 'cheap', { type: 'number', step: 0.5 })),
    field('Red from (p/kWh)', input(draft.panel, 'pricey', { type: 'number', step: 0.5 })),
    field('Night mode from', input(draft.panel, 'nightFrom', { type: 'time' })),
    field('Night mode until', input(draft.panel, 'nightTo', { type: 'time' })),
    field('Reload the page daily at', input(draft.panel, 'reloadAt', { type: 'time' })),
    field('Music button', select(draft.panel, 'music', Object.entries(MUSIC_APPS)), 'Which app the music button opens.'),
    field('AI button', select(draft.panel, 'assistant', Object.entries(ASSISTANTS)), 'Claude or Gemini. The Assistant button (the tablet\'s own voice assistant) is always there as well.'),
    field('Car name', input(draft.panel, 'carName')),
    field('Car app (Android app ID)', input(draft.panel, 'carApp', { placeholder: 'com.kia.oneapp.eu' }),
      'What the car tile opens when there is no battery data. The ID is the id=… part of the app\'s Play Store link.'),
    field('App buttons mode', launcherSel, `Detected: ${ENV_LABEL[detectEnv()]}`));

  // Move settings
  const box = h('textarea', { placeholder: 'Paste settings here' });
  let movedSpotify = null;
  const move = h('section', {}, h('h2', {}, 'Copy settings to another browser'),
    h('div', { class: 'help' }, 'Use this to sign in to Google in Chrome, then move everything into the kiosk app. The text contains your keys, so paste it straight into the other app and nowhere else. The Fuse sign-in is not copied (Fuse ends a sign-in used in two places): sign in again with a new code in the other app.'),
    btn('Copy settings', async () => {
      // Spotify's sign-in can change each time it's used, so only one browser can keep it: it
      // moves with the copy, and this browser lets go of it. Copying again (say the clipboard
      // didn't carry over) still includes it.
      const sp = exportSpotify() || movedSpotify;
      movedSpotify = sp;
      const text = sp ? JSON.stringify({ ...JSON.parse(exportSettings(draft)), spotifyToken: sp }) : exportSettings(draft);
      const moved = sp ? ' Spotify moves with the settings, so this browser is now disconnected from it (Connect Spotify again here if you only wanted a copy).' : '';
      try { await navigator.clipboard.writeText(text); say(`Copied. Now open the panel in the other app → Settings → Paste.${moved}`); } catch { box.value = text; say(`Copy the text in the box below.${moved}`); }
      if (sp) { ctx.spotify?.disconnect(); showSpotify(); renderList(); }
    }, true),
    btn('Paste settings', async () => {
      const text = box.value.trim() || (await navigator.clipboard.readText());
      const imported = importSettings(text);
      let movedIn = false;
      try { const t = JSON.parse(text).spotifyToken; if (t && t !== exportSpotify()) { importSpotify(t); movedIn = true; } } catch { /* no Spotify sign-in in it */ }
      Object.assign(s, imported); save();
      say(movedIn ? 'Imported, including the Spotify sign-in. Reloading…' : 'Imported. Reloading…');
      setTimeout(() => location.reload(), 600);
    }, true), box);

  const close = btn('Save & close', async () => {
    Object.assign(s, draft);
    save();
    location.reload();
  });
  // Something was saved straight away (Bright's Connect): reload so the panel starts using it.
  // After Connect saved Bright: keep the choice the page shows (Octopus again, if switched back), and reload.
  const cancel = btn('Cancel', async () => {
    if (savedEarly) { s.energy = { ...s.energy, source: draft.energy.source }; save(); location.reload(); return; }
    overlay.remove();
    ctx.onClose?.();
  }, true);

  // Which published version this is (written by the publish workflow), to check an update arrived.
  const version = h('div', { class: 'help' });
  fetch('version.txt', { cache: 'no-store' }).then((r) => (r.ok ? r.text() : '')).then((v) => {
    version.textContent = `Panel version: ${v.trim() || 'unknown'}`;
  }).catch(() => {});
  const overlay = h('div', { class: 'settings', id: 'settings' }, h('div', { class: 'wrap' },
    h('h1', {}, 'Panel settings', h('span', {}, cancel, close)),
    h('section', {}, h('h2', {}, 'Setup checklist'), list, msg),
    weather, energy, octo, google_, spotify_, kia, rads, panel, move,
    h('div', { class: 'help' }, 'Everything here is stored only in this browser on this tablet.'), version,
    // AGPL-3.0: a web app shows where its source is.
    h('div', { class: 'help' }, 'Free software (AGPL-3.0). ', h('a', { href: 'https://github.com/AnginSemilir/Home-Dashboard-', target: '_blank', rel: 'noopener noreferrer' }, 'Source code'))));
  root.append(overlay);
  return overlay;
}
