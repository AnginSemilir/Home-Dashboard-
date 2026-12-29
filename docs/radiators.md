# Radiators: Sonoff TRVZB valves, on the panel and in Claude

If your radiators have **Sonoff TRVZB** smart valves in the **eWeLink** app, the panel gets a **Heating** screen: every room's day at a glance, one-tap boosts, a dial and a weekly schedule for each room, and what each room costs. **Claude** can control them too: you can ask "which rooms are cold?" or "warm the living room for an hour". Both go through a small relay of your own on Cloudflare's free plan. Nothing at home has to stay switched on.

It costs nothing. eWeLink charges for its own website, its IFTTT link and its AI connector, but its **developer app** for individuals is free. That's what the relay signs in with.

The research behind this, with sources, is in [research/2026-12-06-ewelink-trvzb.md](research/2026-12-06-ewelink-trvzb.md).

## What you see

- **The Indoor tile** keeps showing your Nest thermostat, and adds how many radiators are heating (*Heating · 2/5 rads on*). Without a Nest, the tile is called **Radiators** and shows the coolest to the warmest room (*17–20°*).
- **The Heating button** at the bottom of the panel says what the boiler is doing. Tap it (or the Indoor tile) for the Heating screen.

![The Heating screen](img/heating.jpg)

**Every room, on one clock.** The shape is the temperature planned through the day, the line is what the room has really been, and the orange strip is when its radiator was on while the boiler ran. The number on the right is roughly what the room has cost today.

- **Boost a room:** tap its flame button. It warms to the temperature on the button for an hour, then goes back by itself. **Stop** ends it early.
- **Boost all** warms every room for a while. **Away** turns every room down until a time you pick, up to a week.
- **Tap a room** to change it.

**One room.** On the left is now, on the right is its week.

- **Turn the dial** (or tap − and +) for a temporary change. Pick how long it lasts: an hour, two hours, until the schedule's next change, or until you change it. The change is sent about a second after you stop.
- **Back to schedule** and **Turn off** do what they say. *Off* only stops the room getting very cold (the valve's frost temperature, usually 7°).
- **Not in use** is for a room nobody will use for days or weeks. Pick a temperature (12° to start with) and the day it's back in use, up to 90 days away. It goes back to its schedule at the start of that day. **Change dates** changes it, and **Back to schedule** ends it early. In the meantime you can still boost the room for an hour or two: it goes low again afterwards. *Boost all* leaves it alone, and so does *Away*, unless the house is away for longer.
- **To change the schedule, tap a stretch of a day.** Change its temperature or when it starts, or drag its edge. *Add a change* splits it in two, and *Remove* takes it out (a valve holds up to six stretches a day). A change goes to the days that already had the same schedule, such as Monday to Friday. You can pick just that day, or every day. Nothing is sent until you press **Save schedule**, and then **Undo** puts the old one back.
- **Temporary schedule** is for different times until a certain day, such as while you have visitors. Pick the day the usual schedule comes back (up to 90 days away), change the times, then press **Save until**. Or change the times first and press **Save until…**. The usual schedule comes back by itself at the start of that day. Until then the room says *Temporary until* and the day, anything you change is to the temporary schedule, **Change date** moves the day, and **End now** brings the usual one back at once. If the valve is offline on the day, the relay keeps trying. Each room has its own.

**Costs.** What each room's heating has cost today, over 7 days and this month. See *How the costs are worked out*, below.

A room called *Nursery* or *Baby* is never boosted above 20° by one tap or by Boost all, and the screen says so if you set it higher. The Lullaby Trust advises 16–20° for a room a baby sleeps in.

The panel checks the radiators every 5 minutes (every 15 at night), and every minute while the Heating screen is open. A radiator only warms up when the boiler is heating.

Boosts and temporary schedules are ended by the relay, not the panel, so they end even if the tablet is off. If someone changes the room by hand in the meantime (on the valve, or in the eWeLink app), the boost is forgotten and their change stays.

### The floor plan

The rooms can also be shown as a heat map on your home's floor plan: each room in the colour of its temperature (blue for 12°, grey for 17°, orange for 21° and over), with its radiator where it really is. A radiator that's on glows. Tap a room to open it. On the panel its dial appears beside the plan, and **Its schedule** opens its week. The switch at the top (**List** or **Rooms**, and **Floor plan**) goes back and forth, and each device remembers which it shows.

To set it up, give Claude a picture of the floor plan and ask it to put it on the heating app. Claude traces the rooms and leaves the plan with your relay (*set_floor_plan*). You can ask for changes the same way: *"the kitchen radiator is under the window"*. The plan is stored only on your relay, behind your access key, and not in this repository, which is public. Rooms without a smart valve are left empty, because nothing measures them.

### On your phone

The Heating screen also works on its own, as an app on a phone's home screen. It doesn't need the rest of the panel.

1. On the panel: Settings → **Radiators** → **Use on a phone**. A code appears.
2. Scan it with the phone's camera and open the link. The heating opens, already connected.
3. Press **Add to home screen** at the bottom, if it's there. Otherwise use the browser's own menu.

**Another phone:** in the app, **Settings** → **Add another phone**, and scan the code on its screen. You don't need the panel.

It works anywhere with an internet connection. Along the bottom are five tabs:

- **Rooms**: everything the panel's Heating screen does, as a list or on your [floor plan](#the-floor-plan).
- **Costs**: what each room's heating has cost, the same figures as on the panel.
- **Gas** and **Electricity**: what each has cost over a day, week, month or year, with a chart in pounds or kWh, and how that compares. Tap a bar for its figures, or the arrows for the days and months before.
- **Settings**: colours (day, night, sepia, or the same as the phone), text size, how long a one-tap boost lasts, adding another phone, and this phone's connection to the relay.

Costs, Gas and Electricity need your gas and electricity to come from **Fuse** on the panel. Fuse allows one sign-in and the panel has it, so the panel leaves a copy of its readings with your relay about every half hour, while it's on, and the phone reads them there. The copy has the usage and cost figures, your radiator sizes, and where the panel is to about 10 km (for the outdoor temperature in the heating history). It has no name, address, account number or sign-in. Gas is read about once a day, so its newest days are estimates, shown lighter.

The code holds your access key, so anyone who scans it can control the heating and see what you use. The key is kept in that phone's browser and sent only to your relay. If a phone is lost, change `ACCESS_KEY` on the relay, then update the panel, your other phones and Claude's connector.

No panel to hand? Open `heating/` at the panel's address and type the relay's address and key, or paste the relay's setup link into the first box.

### How the costs are worked out

They are **estimates**. Gas is metered for the whole house, so there's no reading for a room.

1. The relay notes how long each radiator is on while the boiler runs. This needs **the boiler rule** (*The boiler*, below) and starts from the day you turn it on. It keeps two months.
2. The panel multiplies that by how much heat a radiator of that size gives with water at about 50–55°C. Check the sizes: Heating → **Costs** → **Radiator sizes**. Every room starts as *Medium*.
3. If your gas readings come from **Fuse**, each day's rooms are scaled to add up to the day's real gas, less an amount for hot water and cooking (6 kWh a day unless you change it). Days with no reading yet are scaled like recent ones. Without Fuse, the figures rest on the radiator sizes alone, at 8.5p a kWh.

A radiator with no valve, like a bathroom towel rail, counts as on whenever the boiler is. Set its size, or *None*. The daily standing charge isn't included.

## Set up (about 30 minutes, plus a wait of 1–2 working days)

You'll need the eWeLink account your radiators are in, and a free Cloudflare account. Cloudflare's menus sometimes get renamed. If a name below doesn't match, look for the nearest equivalent.

### 1. Become an eWeLink developer (then wait)

1. Go to <https://dev.ewelink.cc> and log in with **the same eWeLink account your radiators are in**.
2. **Apply now** → **Individual developer** → fill in the form and submit.
3. eWeLink checks it and emails you, usually within **1–2 working days**. Do step 2 while you wait.

### 2. Create the relay on Cloudflare

1. Sign up at <https://dash.cloudflare.com/sign-up> (the free plan), or log in. If you made the Fuse relay, use the same account.
2. **Workers & Pages → Create → Create Worker**. Name it `radiators-relay` → **Deploy** → **Edit code**.
3. Open [relay/radiators-relay.js](../relay/radiators-relay.js) on GitHub and press **Copy raw file** (the two squares, top right). In Cloudflare's editor, select everything, paste, then **Deploy**.
4. Note the worker's address, like `https://radiators-relay.yourname.workers.dev`.
5. **Somewhere to keep the sign-in:** **Storage & Databases → KV → Create**. Name it `radiators` → **Create**. Then go back to the worker → **Settings → Bindings → Add → KV namespace**. Set the variable name to `TOKENS` and the namespace to `radiators` → **Add** (or **Deploy**).
6. **A regular check-up:** worker → **Settings → Trigger events → Add → Cron triggers**. Enter `*/2 * * * *` (every 2 minutes) → **Add**. It keeps the eWeLink sign-in fresh even if nothing uses the radiators for weeks. It also ends boosts, and runs the boiler rule if you use it (*The boiler*, below).

### 3. Create your eWeLink app and give the relay its secrets

1. Once eWeLink has approved you, go to the **Console** at <https://dev.ewelink.cc> → **Create**. Give the app any name (for example *Home panel*). For **Redirect URL**, enter your worker's address followed by `/callback`, exactly, like `https://radiators-relay.yourname.workers.dev/callback`. Save.
2. Open the app and copy its **APPID** and **APP SECRET**.
3. **An access key**, a long password that only the panel and Claude will know: on the panel, ⚙ → **Radiators** → **Generate a new key**, and copy it. (Any 32 or more letters and digits will do.)
4. On Cloudflare: worker → **Settings → Variables and Secrets → Add**. Add three, each with the type **Secret** (not *Text*, which can be read back):
   - `EWELINK_APP_ID`: the APPID
   - `EWELINK_APP_SECRET`: the APP SECRET
   - `ACCESS_KEY`: your access key

   Then **Deploy**.

### 4. Connect eWeLink

1. In a browser, open your worker's address followed by `/setup?key=` and your access key, like `https://radiators-relay.yourname.workers.dev/setup?key=YOURKEY`. If it lists something as missing, go back to step 2 or 3.
2. Press **Connect eWeLink** and log in to eWeLink with your usual app account.
3. You come back to a page that says **Connected to eWeLink** and lists your radiators. If it says **No radiators found**, see *Troubleshooting* below.

That page is also where to come back to later: it shows whether the sign-in is working, and gives you the addresses for the next two steps.

### 5. The panel

⚙ → **Radiators (optional)** → **Relay address**: the worker's address (without `/setup`). **Access key**: your key. → **Test**. It should list your radiators with their temperatures. Then **Save & close**. The checklist shows **✓ Radiators**.

Like the Fuse relay, nothing needs changing in the repository: the panel already allows any `https://….workers.dev` address. (A relay on your own domain would need adding to `connect-src` in `web/index.html`.)

### 6. Claude

1. In Claude (on the web, or in the Claude app): **Customize → Connectors → Add custom connector**.
2. **Name**: *Home radiators*. **URL**: your worker's address followed by `/mcp/` and your access key, like `https://radiators-relay.yourname.workers.dev/mcp/YOURKEY`. The setup page shows it ready to copy. Leave the OAuth settings empty.
3. **Add**, then turn it on in a chat. Try *"What are my radiators at?"* or *"Put the kitchen back on its schedule"*.

Claude gets nine tools:

- **list_radiators**: the temperatures, targets, modes and batteries;
- **set_radiator_temperature**: a temperature for one radiator or all of them, which puts them on Manual;
- **set_radiator_mode**: *schedule*, *manual* or *off*;
- **boost_radiator**: a temperature for a while, for one radiator or all of them, then back by itself (*"warm the spare room until 5"*, or *"we won't use the living room for two weeks"*);
- **get_radiator_schedule**: a valve's weekly schedule, day by day;
- **get_heating_history**: every half hour's room temperatures and heating, the boiler, the weather outside (from Open-Meteo), and each day's gas and electricity, for up to 14 days at a time. The relay records it while the boiler rule is on, and keeps it for about a year;
- **get_floor_plan** and **set_floor_plan**: the [floor plan](#the-floor-plan);
- **set_radiator_schedule**: replace some days of it (*"make the kitchen 21 from 6 to 8 every evening"*). The relay reads the schedule first, leaves the other days alone, and reads it back to check it was kept. The answer shows it before and after. It can also be for a while (*"…until the 7th, then back to normal"*).

eWeLink sometimes reports an error (4002) for a change that went through. The relay checks what the radiator is really set to before telling you it failed.

Claude normally asks before it uses a connector's tool, and you can change that in its settings. On Claude's free plan you can add one custom connector.

### Updating the relay

The panel's site updates by itself, but the relay is your own copy on Cloudflare. Link it to this repository once and it updates by itself too. It's all settings pages, so a phone's browser will do:

1. Sign in at [dash.cloudflare.com](https://dash.cloudflare.com) → **Workers & Pages** → **radiators-relay** → **Settings** → **Builds** → **Connect**.
2. Choose **GitHub**, allow Cloudflare to use the repository (only this one is needed), and pick it.
3. Set the **branch** to the one the panel is published from, and the **root directory** (or *Path*) to `/relay`. Leave the build command empty and the deploy command as `npx wrangler deploy`. Leave builds for other branches off.
4. Save. The next change to that branch deploys the relay.

[relay/wrangler.jsonc](../relay/wrangler.jsonc) tells Cloudflare what to deploy. Your secrets, sign-ins, boosts and history stay as they are. If you use your own copy of this repository, put your own KV namespace's id in that file first.

**By hand instead:** open [relay/radiators-relay.js](../relay/radiators-relay.js), press **Copy raw file**, and in Cloudflare open the worker → **Edit code**, select everything, paste, then **Deploy**. The version is on the line that starts `const VERSION`.

- **1.9.0** rests the Nest at 14° instead of 16°, so it doesn't fire the boiler by itself on a cold night with every valve shut. It also records when the Nest really ran the boiler, and its room's temperature.
- **1.8.0** keeps the floor plan. Disconnect and reconnect the connector in Claude so it sees the new tools.
- **1.7.0** adds temporary schedules: the relay keeps the usual one and puts it back on the day you choose.
- **1.6.0** keeps a year of half-hourly room temperatures, which Claude can read (*get_heating_history*) to work out how well the house holds its heat.
- **1.5.0** adds gas, electricity and costs on the phone, rooms not in use for up to 90 days (before it, 14), and going back to that after a boost.
- **1.4.0** added boosts, schedules and the heating log.

## The boiler: let the radiators run it, through your Nest (free)

On its own, a radiator valve can only shut its radiator. It can't start the boiler, so a cold room waits until the Nest's room is cold too. The boiler rule fixes that with no wiring and nothing to buy:

- **Every 2 minutes, the relay checks the radiators.** While any of them is heating, it sets your Nest to **25°**, so the Nest calls for heat and the boiler fires. Once none is, it sets the Nest back to **14°**.
- **The boiler only runs when a room needs heat,** and every room with a valve can start it, not just the Nest's room.
- **It doesn't flick on and off.** Once the boiler is on, it stays on for at least 4 minutes, and once it's off, it rests for at least 4.

The Heating screen shows what it's doing (*Boiler on for Kitchen and Living room*), and so does Claude.

### Before you turn it on

In the Google Home or Nest app:

- **Delete the Nest's schedule, and turn off Auto-Schedule.** The relay now sets the Nest. A schedule would fight it, and Auto-Schedule would learn from it.
- **Turn off Eco**, including Home/Away Assist's automatic Eco. Eco blocks changes.

In the eWeLink app:

- **Your heating schedule now lives on the radiators.** Give each TRVZB the schedule you want, in Auto mode: for example 20.5° from 5am to 8pm and 16° overnight in the rooms you use.

In the house:

- **The Nest's own room needs a valve.** The Nest no longer keeps its room at a set temperature, so its radiator needs a TRVZB (or an ordinary TRV) to stop the room overheating.
- **Rooms without a TRVZB only get heat while another radiator is calling** (upstairs, for now). Check the bedrooms stay warm enough, especially at night. If they don't, put a TRVZB up there too.

### Set it up (about 10 minutes)

It uses the Google sign-in you already made for the panel (docs/google.md).

1. **Google Cloud → APIs & Services → Credentials →** your panel's OAuth client **→ Authorised redirect URIs → Add URI**. Enter your worker's address followed by `/nest/callback`, like `https://radiators-relay.yourname.workers.dev/nest/callback` → **Save**.
2. **Cloudflare → your worker → Settings → Variables and Secrets → Add**. Add three, each as a **Secret**, then **Deploy**:
   - `GOOGLE_CLIENT_ID`: the panel's client ID
   - `GOOGLE_CLIENT_SECRET`: the panel's client secret
   - `NEST_PROJECT_ID`: the panel's Device Access project ID

   They're in ⚙ → Google on the panel.
3. Make sure the **Cron trigger** is `*/2 * * * *` (step 2.6).
4. Open the relay's **setup page** → **Connect Nest**. Sign in with the Google account your Nest is in. On Google's device screen, **keep ticked everything the panel uses** (at least the thermostat). It's the same Device Access project, so anything you untick there disappears from the panel too.
5. Setup page → **Turn the boiler rule on**. It runs straight away, and the page shows what it did.

**Settings you can change**, as *Text* variables on the worker:

- `BOILER_ON_C` (default 25)
- `BOILER_OFF_C` (default 14): this also keeps the Nest's room at least that warm. Much higher, and on a cold night the Nest fires the boiler by itself, with every valve shut
- `BOILER_FALLBACK_C` (default 18)
- `BOILER_CALLERS`: only these radiators can start the boiler. Use their names, separated by commas, like `Living room, Kitchen`.
- `HOME_TZ` (default `Europe/London`): your time zone, for each day's heating minutes

### What happens when something goes wrong

- **eWeLink can't be read, or every radiator is offline** (the Zigbee bridge is down): the boiler stays as it was for now. After 15 minutes, the Nest becomes a plain thermostat at 18° (`BOILER_FALLBACK_C`) until the radiators are back.
- **Google or the Nest can't be reached:** the Nest keeps the last temperature it was set to (25° or 14°). The setup page says what's wrong.
- **The timer stops running:** after 30 minutes, the panel, Claude and the setup page say so. The Nest keeps its last temperature.
- **Your home internet goes down:** the Nest keeps its last temperature (25° or 14°) and can't be changed until it's back, except by hand on the Nest itself. The radiators keep following their own schedules.
- **The Nest is set to Off** (for the summer) **or Eco:** the rule leaves it alone.
- **Someone changes the Nest by hand:** the rule puts it back within 2 minutes. Change the radiators instead.
- **To stop using it:** setup page → **Turn the boiler rule off**. The Nest goes back to 18° as a plain thermostat. Then give it its schedule back.
- **eWeLink's "heating" status is what starts the boiler,** so watch the first few days. If a valve shows **Heating** when its room is warm, the boiler keeps running for it. You can leave that room out with `BOILER_CALLERS`.

## Limits and upkeep

- **50,000 calls a month.** That's the limit for eWeLink's free developer app. The relay reuses each answer for 30 seconds, and the panel checks every 5 minutes, which comes to about 9,000 calls a month. The boiler rule, every 2 minutes, adds about 21,600, so about 31,000 in all. Asking Claude adds a few each time. If the limit runs out, the panel and Claude say so until the next month starts, and the Nest becomes a plain thermostat.
- **Google's limits are generous for this.** A thermostat can be changed 100 times an hour, and the rule only changes it when the boiler should go on or off. The relay saves to its KV store when a radiator starts or stops heating, and at least every 10 minutes. At most that's once per run of the trigger, or 720 a day, within the free plan's 1,000.
- **The sign-in renews itself.** eWeLink's sign-in lasts 30 days and the relay renews it a week before it ends. The daily trigger does this even when nothing has used it. If it ever lapses (for example the trigger was removed and nothing used it for 60 days), the panel says so. Open the setup page and press **Connect eWeLink** again.
- **The eWeLink app lasts a year.** eWeLink says an app made with a personal developer account is valid for one year and doesn't renew by itself. Put a reminder in your calendar. When it runs out, check the app in eWeLink's console, or make a new one with the same Redirect URL. Then update `EWELINK_APP_ID` and `EWELINK_APP_SECRET` and press **Connect eWeLink** again.

## Updating the relay

The panel updates itself, but the relay is a copy in your own Cloudflare account. When the panel says it needs a newer one, see [Updating the relay](#updating-the-relay). Your secrets, sign-ins and history stay. The setup page shows the version. If the update gave Claude new tools, disconnect and reconnect the connector to see them.

## Keeping it private

- **The access key is the only thing between the internet and your radiators.** It's in Claude's connector address, so treat that address like a password. Don't paste it anywhere public or show it in a screenshot. To change the key, generate a new one, update `ACCESS_KEY` on Cloudflare, the panel's Settings and Claude's connector.
- **The relay keeps only the sign-ins, any boosts under way, how long each room was heated** each day for two months, **a year of room temperatures, the copy of your gas and electricity readings, and your floor plan** if you gave it one (in the KV namespace). It passes only what the panel and Claude need: the radiators' readings and the changes you make. It can't see or change any other device on your eWeLink account, and it never sees your eWeLink password, which you type into eWeLink's own page.
- `/radiators` only answers your panel's page **and** needs the key. The setup page and Claude's address need the key. Everything else gets *Not found*.
- **To switch it all off**, delete the worker on Cloudflare (or delete the app in eWeLink's console).

## Troubleshooting

| What you see | What to do |
|---|---|
| **No radiators found** on the setup page | The page lists what eWeLink *did* send. eWeLink gives free developer apps only some brands and device types. If your radiators aren't in the list at all, the free app isn't allowed to see TRVZBs. Nothing in the relay can change that: eWeLink would have to (ask them at bd@coolkit.cn). If they're listed under another type number, tell Claude: the relay may just need to recognise that type. |
| eWeLink's login page says the signature or parameters are wrong | Check that `EWELINK_APP_ID` and `EWELINK_APP_SECRET` are exactly as shown in eWeLink's console, with no spaces. |
| **That sign-in link has expired** | Start again from the setup page (the link lasts 15 minutes, and eWeLink's code 30 seconds). |
| **Couldn't connect eWeLink … redirect** | The Redirect URL in your eWeLink app must be exactly your worker's address followed by `/callback`. |
| **The relay refused the access key** | The key in ⚙ → Radiators must be exactly the relay's `ACCESS_KEY`. |
| **Not connected to eWeLink yet** | Do step 4. |
| **50,000 calls for this month** | Wait for the next month. If it keeps happening, tell Claude, and it can make the panel check less often. |
| A radiator **wasn't changed … didn't take the change**, or says **offline** | Check that it shows as online in the eWeLink app. Its Zigbee bridge has to be online too. |
| **eWeLink doesn't let your developer app do that (error 407)** | eWeLink's free app isn't allowed to change that device type. Tell Claude what it says. |
