# Home panel for a Lenovo Tab M10

A wall panel for a Lenovo Tab M10 (3rd gen, TB328), built as **one web page on GitHub Pages**. There's no Home Assistant, no server and nothing else to leave switched on. The tablet's browser talks straight to Google, Octopus and the weather service.

**Your panel:** `https://anginsemilir.github.io/Home-Dashboard-/` (after the one-off setup below)

![The panel at 1280×800 in the Bold style, dark theme, with made-up data](docs/img/panel.jpg)

<details><summary>The Ambient style, light theme</summary>

![The panel in the Ambient style, light theme](docs/img/panel-ambient-light.jpg)
</details>

## What's on it

| | Status | How |
|---|---|---|
| **Nest camera** (battery) | ✅ | The first button in the dock ("Front door"). A tap starts a live WebRTC stream straight from Google, full screen; tap the picture to shrink it to a corner and keep an eye on the door. A battery camera stops after 5 minutes to save its battery; ✕ stops it sooner. |
| **Doorbell pop-up** (optional) | ✅ | When someone rings, the doorbell's live view fills the screen with "Someone's at the door" and a sound you choose (seven built-in ones, or your own tracks, always cut at 30 seconds, with a volume bar), even at night. Google sends presses through Pub/Sub in your own Cloud project (free tier). See [docs/doorbell.md](docs/doorbell.md). |
| **Nest thermostat** temperature | ✅ | Nest (Smart Device Management) API, every 5 min. Shows the target temperature and Heating/Idle/Eco. |
| **Google Calendar**, today and tomorrow | ✅ | Calendar API, same Google sign-in. Finished events drop off; all-day events show as chips. |
| **Shopping list** | ✅ | A Google Tasks list, under the calendar. Tap an item to tick it off (with Undo), **+** to add one, or several separated by commas; add by voice with "Hey Google". Same Google sign-in. (Google Keep has no API a web page can use, so the list lives in Google Tasks.) |
| **Weather** now + 4 days | ✅ | Open-Meteo (free, no key). |
| **Agile price now**, rest of today, tomorrow after ~4pm | ✅ ⚠️ | Octopus's public prices API. The panel finds your tariff and region from your account. Colours: green < 15p, amber, red ≥ 25p, blue at or below 0p (you can change these); the price box takes the colour of the price now. Tap a bar for its price and time. Until tomorrow's prices arrive (about 4pm) the chart spreads today's across its width. The small chart button on the price box shows, for the last 30 minutes, the last hour, today, this week, this month and this year, **what you paid per kWh** (to compare with a fixed tariff) and the plain average Agile price. The clock button beside it shows **when you use electricity**: your usage by hour of the day, coloured by what you paid then. |
| **Home Mini live usage** + £ so far today | ✅ ⚠️ | Octopus's API (`smartMeterTelemetry`), every 60 s. |
| **Left Octopus?** Usage with any supplier | ✅ ⚠️ | The free **Bright** app (Hildebrand) reads your smart meter whoever supplies you: today so far in £ at your fixed price, a chart of today's half hours, the last half hour and yesterday. Live usage with a Glow display. See [docs/bright.md](docs/bright.md). |
| **On Fuse?** Electricity and gas, month so far | ✅ ⚠️ | The panel signs in as the Fuse app does (your mobile number and a text-message code) and reads its usage: a big total in £ and kWh for the **month so far** (or the day or year, with **D / M / Y**, and for **both fuels, just electricity or just gas**; gas's newest unreported days are estimated from the week before), a chart for the same period (a row per fuel, or **stacked** in £), and small boxes for today's electricity and yesterday's gas. Usually about an hour behind (gas can be later); it can't show live watts. Unofficial, so it may need a relay or a version bump: see [docs/fuse.md](docs/fuse.md). |
| **Spotify controls** (optional, needs Premium) | ✅ | The music button shows what's playing; a tap opens play/pause, skip, volume and **Play on** (move it to another speaker). Spotify's Web API, signed in once from the panel. See [docs/spotify.md](docs/spotify.md). Amazon Music has no API for this, so its button just opens the app. |
| **Buttons:** Camera, Music (Spotify or Amazon Music), AI (Claude or Gemini), Assistant, Home | ✅ | Android `intent:` links. In the free **WebView Kiosk** app, Claude and the Assistant go straight to listening and Home goes to the home screen; in Chrome they open the apps normally and Home can't work (use the swipe). See [docs/voice-and-apps.md](docs/voice-and-apps.md). |
| **Radiators** (optional, Sonoff TRVZB) | ✅ 🧪 | Every room's temperature from your Sonoff TRVZB valves (eWeLink app). A **Heating** screen shows every room's day on one clock: tap to boost a room, turn its dial, change its weekly schedule by touch, set a room aside while nobody uses it, or see roughly what each room costs. On the phone, the rooms can be a heat map on your own floor plan. It also works on its own as a phone app, with your gas and electricity from Fuse beside it. The same relay lets **Claude** read and change them (a custom connector), and can let the radiators **run the boiler through your Nest**: whenever any room is heating, the boiler fires. Through your own free relay on Cloudflare and eWeLink's free developer app. See [docs/radiators.md](docs/radiators.md). |
| **Kia e-Niro battery** (optional) | 🧪 | A free GitHub Action reads the car's last-reported battery once an hour and publishes it **encrypted**. It's an experiment: Kia may block it. See [docs/kia.md](docs/kia.md). |
| Two looks, light by day | ✅ | ⚙ → Panel → **Style**: *Bold* or *Ambient*. **Theme**: *Auto* goes light at sunrise and dark at sunset where the tablet is (its location, if allowed: [docs/tablet.md](docs/tablet.md), step 4), or always light / always dark. |
| Night dimming, screen always on, offline start | ✅ | Near-black screen 22:30–06:30 when nobody's touched it for 90 s (tap to wake); Wake Lock; cached data if the internet drops. |

⚠️ = expected to work from the browser, but **the first thing to check on the tablet**: some sites say Octopus blocks direct browser calls, others work fine. If yours is blocked, a free 5-minute fix is in [docs/octopus.md](docs/octopus.md#if-octopus-is-blocked).

**Cost:** £0, plus Google's one-off **US$5** Device Access fee (every app that reads Nest devices needs it). GitHub Pages, Open-Meteo and the Octopus API are free.

## Your keys stay on the tablet

The site is public, so it contains **no keys and no personal data**. Anyone else who opens the URL sees an empty "set me up" screen. You type your Octopus API key and Google details once, into the panel's own Settings screen on the tablet. They're stored only in that browser's storage, and the panel only ever sends each one to the service it belongs to. (One caveat: the browser shares that storage with any other page on `anginsemilir.github.io`. See [docs/tablet.md](docs/tablet.md#keeping-the-keys-safe).)

The exceptions are the optional Kia job, whose Kia login goes into GitHub's encrypted **Actions secrets**, and the optional radiators relay, whose eWeLink app secret and sign-in stay in your own Cloudflare account. Neither is ever in the code.

## Set it up (about an hour)

1. **Turn on GitHub Pages:** in this repository, Settings → Pages → Source: **GitHub Actions**. Then Actions → "Test and publish" → Re-run. After a minute the URL above works.
2. **Tablet:** install WebView Kiosk and point it at the URL: [docs/tablet.md](docs/tablet.md). The first time, the panel opens its Settings screen with a setup checklist.
3. **Weather:** type your postcode → Find.
4. **Octopus:** account number + API key → Connect ([docs/octopus.md](docs/octopus.md)). The checklist turns ✓ for prices and Home Mini, **or tells you if Octopus is blocked**.
5. **Google (Nest, Calendar, shopping list):** the longest step, about 30 minutes, done once. [docs/google.md](docs/google.md). You'll sign in **in Chrome on the tablet**, then copy the settings into the kiosk app (Google doesn't allow sign-in inside kiosk apps).
6. **Voice:** "Hey Google", the shopping list and Spotify: [docs/voice-and-apps.md](docs/voice-and-apps.md).
7. Optional: **Spotify controls** on the panel: [docs/spotify.md](docs/spotify.md). **Doorbell pop-up and chime**: [docs/doorbell.md](docs/doorbell.md).
8. Optional: **Kia battery**: [docs/kia.md](docs/kia.md).
9. Optional: **Radiators** (Sonoff TRVZB), on the panel and in Claude: [docs/radiators.md](docs/radiators.md).

If something shows a small amber or red dot, tap the card for the reason, or see [docs/troubleshooting.md](docs/troubleshooting.md). To change colours, layout or add something, see [docs/customising.md](docs/customising.md).

The research behind each part (APIs, what's possible on Android, sources) is saved in [docs/research](docs/research/README.md).

## What I could and couldn't test

Everything was tested in a browser against **fake** versions of every service: 260 unit tests and 150 browser tests (the browser tests run once per style), including clock-change days, midnight, night mode, sunrise/sunset theme changes, the camera's 5-minute stop and error handling, a Home Mini or Kia job that stops reporting, ticking off and adding shopping items, the radiators relay (run for real against a fake eWeLink, signed as eWeLink's own worked examples) and its Claude tools, every button's link and three screen sizes. These things can only be confirmed on your tablet, and the setup checklist shows them:

- that Octopus accepts calls from the page (if not, use the proxy in [docs/octopus.md](docs/octopus.md#if-octopus-is-blocked));
- real Google sign-in and a real camera stream;
- exactly what the AI (Claude or Gemini), Assistant and Home buttons open inside WebView Kiosk;
- whether Kia lets GitHub's servers log in;
- whether eWeLink's free developer app is allowed to see your TRVZBs (the relay's setup page shows what it sees).

## How it's built

Plain HTML, CSS and JavaScript modules in [`web/`](web/), with no build step and no libraries, so you (or Claude) can edit it directly. [`web/js/`](web/js/) has one file per service (`octopus.js`, `google.js`, `nest.js`, `calendar.js`, `tasks.js`, `spotify.js`, `weather.js`, `kia.js`, `radiators.js`), plus `heating.js` and `heating-ui.js` for the Heating screen (`heating-app.js` and `web/heating/` are the phone app, `energy.js` and `energy-ui.js` its gas and electricity, `phone-settings.js` its settings, `floor-plan.js` the heat map, `qr.js` its code), `launcher.js` for the buttons, `ui.js` for the cards and `sun.js` for the light/dark switch. The two looks are `web/css/bold.css` and `web/css/ambient.css`, and `web/css/heating.css` styles the Heating screen in both. `.github/workflows/pages.yml` runs the tests and publishes `web/` on every push. [`relay/`](relay/) has the optional Cloudflare relays you paste into your own account: `fuse-relay.js` and `radiators-relay.js` (which is also Claude's connector).

```sh
npm install                      # Playwright, for the browser tests
npx playwright install chromium  # once: the browser the tests drive (add --with-deps on Linux)
npm test             # unit tests
npm run test:e2e     # browser tests (all services faked)
npm run preview      # screenshots in shots/ at three tablet sizes
npm run serve        # http://127.0.0.1:8080/Home-Dashboard-/
```

## Licence

[AGPL-3.0-only](LICENSE): anyone may use, change and share the panel's code, as long as they share their changes on the same terms (including when they run a changed copy for others over the web). The Fuse support builds on two community projects; [NOTICE](NOTICE) credits them and keeps their copyright notices.

**The earlier Home Assistant version** (commit [`46756f4`](https://github.com/AnginSemilir/Home-Dashboard-/tree/46756f4)) is still in the history if you ever want it. It needed an always-on computer; this version doesn't.
