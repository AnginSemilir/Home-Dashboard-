# Sonoff TRVZB radiator valves through eWeLink: for the panel and for Claude

> Current: the research behind `relay/radiators-relay.js` and `web/js/radiators.js` (6 December 2026).

**The question:** five Sonoff TRVZB valves are in the eWeLink app, behind a Sonoff Zigbee gateway. How can the panel show and change them, and Claude control them, without paying and without a computer at home that stays on?

## What eWeLink charges for

- eWeLink's own **MCP server** (its AI connector) is for **Prime** subscribers only ([eWeLink: What's new in V5.22](https://ewelink.cc/?p=23763); [MCP Server tutorial](https://help.ewelink.cc/hc/en-us/articles/61899619862169-eWeLink-MCP-Server-Tutorial-Control-Your-Smart-Home-with-AI)).
- **eWeLink Web** and the **IFTTT** link need the paid **Advanced** plan ([eWeLink Web V3.0](https://help.ewelink.cc/hc/en-us/articles/23868876306713-eWeLink-WEB-V3-0-Beta-is-available); App Store listing: "All features, Cast, Web, IFTTT and more").
- **Free:** an individual's **developer app** at dev.ewelink.cc ("OAuth2.0", "Standard Role"). It is approved by email in 1–2 working days ([eWeLinkOAuthLoginDemo README](https://github.com/nocmt/eWeLinkOAuthLoginDemo)). It lasts a year with no automatic renewal ([node-red-ewelink-v2-oauth docs](https://github.com/FloFlal/node-red-ewelink-v2-oauth/blob/main/docs/index.md)).

## The free developer app's rules (eWeLink's OAuth 2.0 document)

From [CoolKit-Technologies/eWeLink-API, en/OAuth2.0.md](https://github.com/CoolKit-Technologies/eWeLink-API) (read 6 Dec 2026):

- **Sign-in page:** `https://c2ccdn.coolkit.cc/oauth/index.html?clientId=…&seq=<ms>&authorization=<sig>&redirectUrl=…&grantType=authorization_code&state=…&nonce=<8 alphanumerics>&showQRCode=false`.
  - `sig` is Base64(HMAC-SHA256(key = app secret, message = `clientId_seq`)). Their worked example (`ABC`, `123`, `abc` → `v1+mfNY2ukxswM8sZOTg99srZsVnUVv9DGXeav1096M=`) is a unit test.
  - The document's example address and the official library ([nocmt/ewelink-api-next](https://github.com/nocmt/ewelink-api-next), `createLoginUrl.ts`) don't URL-encode the values. So the relay picks a `seq` whose signature has no `+` or `/`, and the address reads the same whichever way the page parses it.
- **Coming back:** `{redirectUrl}?code=…&region=eu&state=…`. The code lasts **30 seconds**.
- **Token:** `POST https://{region}-apia.coolkit.cc/v2/user/oauth/token` with body `{code, redirectUrl, grantType}`. Headers: `X-CK-Appid`, and `Authorization: Sign <Base64 HMAC-SHA256 of the exact JSON body>`. The answer has `accessToken`, `atExpiredTime`, `refreshToken` and `rtExpiredTime`. The worked body example is also a unit test.
- **Renew:** `POST /v2/user/refresh` `{rt}`, signed the same way. The new `at` lasts **30 days** and `rt` **60 days**.
- **Calls after sign-in:** `Authorization: Bearer <at>`, plus `X-CK-Appid` and an 8-character `X-CK-Nonce`.
  - `GET /v2/device/thing?num=30&beginIndex=-9999999`: `thingList[]` of `{itemType, index, itemData: {deviceid, name, online, extra: {uiid}, params}}`.
  - `POST /v2/device/thing/status` `{type: 1, id, params}` changes a device.
- **Regions:** `eu-apia.coolkit.cc`, `us-apia.coolkit.cc`, `as-apia.coolkit.cc`, `cn-apia.coolkit.cn`.
- **Limits for a free app:** 50,000 calls a month per region. Past that, HTTP 403 or error 412. At least 500 ms between calls from one IP, and no more than 300 in 5 minutes.
- **Only some brands and device types** are open to free apps: "at present, we only authorize the brands of Sonoff and CoolKit", and the device types are being "released in batches". The TRVZB is Sonoff, but nobody has confirmed whether its type is open. That's the main open risk, and the relay's setup page shows what eWeLink returns, so it can be checked.
- **Errors:** 401/402 (token invalid or expired), 406 (not allowed), 407 (the app may not use that interface), 412 (limit), 4002 (control failed), 30022 (offline).

## The TRVZB in eWeLink's cloud

From [AlexxIT/SonoffLAN](https://github.com/AlexxIT/SonoffLAN) (MIT), `custom_components/sonoff/climate.py` (`XThermostatTRVZB`) and `core/devices.py`. Only the parameter names were used; no code was copied.

| What | eWeLink parameter |
|---|---|
| Device type | `uiid` 7017 (SonoffLAN treats 7049 the same) |
| Weekly schedule (added 22 Dec) | `mon`, `tues`, `wed`, `thur`, `fri`, `sat`, `sun`: each a hex string of six slots, start minute then temperature × 10, four hex digits each; unused slots repeat the last. From eWeLink's own [add-on code](https://github.com/eWeLinkCUBE/cc.ewelink.smart.home.addon) (UIID7017, `setSchedule`) and [valves people have posted](https://github.com/homebridge/homebridge/issues/3577) |
| Mode | `workMode`: `"0"` manual, `"1"` off/eco (frost), `"2"` auto (its schedule) |
| Room temperature | `temperature`, in tenths (firmware 1.4+ sends a string, e.g. `"205"` = 20.5°C) |
| Target now | `curTargetTemp`, in tenths |
| Each mode's target | `manTargetTemp`, `autoTargetTemp`, `ecoTargetTemp`, in tenths. **Integers** on firmware 1.4+ |
| Valve open | `workState`: `"1"` heating |
| Battery | `battery`, % |

SonoffLAN sets a temperature by sending the current mode's target key, and changes the mode by sending `workMode`. The relay always uses manual for a set temperature (`{workMode: "0", manTargetTemp: …}`). That way "set the lounge to 21" means the same thing whatever mode the radiator was in. Claude and the panel both say it leaves the schedule.

## Why a Cloudflare Worker

- Claude's custom connectors connect "from Anthropic's cloud infrastructure, rather than from your local device", so the server must be reachable on the public internet over HTTPS on port 443 ([Claude Help: custom connectors](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)). Custom connectors are added under **Customize → Connectors** ([Claude Help: connectors](https://support.claude.com/en/articles/11176164-use-connectors-to-extend-claude-s-capabilities)).
- A Worker on the free plan is that, at no cost, with nothing at home switched on. The panel already uses one for Fuse. Its KV store keeps the rotating eWeLink sign-in. A Cron Trigger renews it.
- The MCP part is written by hand: stateless Streamable HTTP, JSON answers (no event stream), `initialize`, `tools/list`, `tools/call` and `ping`. A single file can then be pasted into Cloudflare's editor with no build step. The secret is in the address because the connector has no other way to send one without an OAuth server.
- The other free route was Home Assistant, with SonoffLAN or a Zigbee dongle and its built-in MCP server. It needs an always-on computer and a public HTTPS address, which the panel was built to avoid.

## Added 12 December 2026: the boiler, through the Nest

- The TRVZBs can't switch a boiler. The panel's owner already has a Nest Learning Thermostat on the boiler (through its Heat Link), and the panel already uses Google's Smart Device Management API for it. So the relay changes the Nest's heat setpoint: 25° while any radiator reports `workState` "1" (heating), 16° when none does. This costs nothing and needs no wiring. The free alternative was a Sonoff MINI-ZBD dry-contact relay (about £14) wired in parallel with the Heat Link's terminals 2 and 3, plus an electrician.
- **Command:** `sdm.devices.commands.ThermostatTemperatureSetpoint.SetHeat` with `heatCelsius`. It only works in HEAT mode, and every Set* command is refused in Eco ([Google: ThermostatTemperatureSetpoint](https://developers.google.com/nest/device-access/traits/device/thermostat-temperature-setpoint)). So the relay leaves the Nest alone when it is off or in Eco, and says so.
- **Limits** ([Google: Device Access limits](https://developers.google.com/nest/device-access/project/limits)):
  - `devices.get`: 10 a minute per project and user.
  - Each trait command: 5 a minute per device.
  - A thermostat: 5 commands a minute or 100 an hour, shared across projects.
  - The rule reads the Nest every 2 minutes and sends a command only when the target has to change.
- **Sign-in:** the relay signs in through Google's partner-connection page for the same Device Access project and OAuth client as the panel, with its own redirect URI (`/nest/callback`). A refresh token from an app left in "Testing" lasts 7 days, which is why docs/google.md says to publish the app.

