---
name: vehicle-fleet-status
description: use this when the user asks about their car's battery, range, charging, cabin temperature, doors, locks, trunk, windows, tire pressure, whether it is asleep, or where it is, its software version or pending update, mileage, service visit, warranty, recalls, alerts or release notes, valet or speed limit mode, whether the garage remote is in range, what is playing or the volume, charge or preconditioning schedules, or about their Powerwall, solar, grid, home energy use or Wall Connector (including charging sessions)
---

# Vehicle fleet status (reads)

Read tools need no confirm and never wake the car.

## Cheapest path

1. One question about one area: call the matching tool with defaults (cached data):
   `get_battery_charge`, `get_climate`, `get_closures`, `get_tires`, `get_vehicle_status` (firmware, pending update, odometer, service mode), `get_security_status` (Valet Mode, Speed Limit Mode, HomeLink nearby; never a PIN).
2. Several areas: one `get_vehicle_snapshot` call (`sections` optional).
3. Cached data can be hours old: report the `timestamp` / age in plain words ("as of about 2 hours ago").
4. Need fresher data? Check `get_vehicle_state`. If `online`, repeat with `live=true`. If `asleep`/`offline`, say so and offer `wake_vehicle` (only if commands are enabled; it costs a wake). Never loop.

## Notes

- `get_media_state` and `get_schedules` are live-only (cached data has neither): the car must be online; otherwise say so. `get_schedules` itself is read-only (schedule locations are not shown); to create/update/enable/disable/remove a charge schedule, or create/update/remove a preconditioning schedule, use the confirm-gated tools in skill vehicle-fleet-commands.
- `get_climate` also has steering wheel heat level/auto, auto seat climate and the cabin overheat activation temperature.
- Tire pressures come in bar; the tool adds psi. Mention soft/hard warnings if present.
- Closure codes: `0` = closed; anything else = open.
- `get_location` (on by default unless the operator opted out): live read, car must be online; coarse (~1 km) by default, `precision=precise` (~1 m + heading) only when the user asks for an exact spot; the car shows a location-sharing indicator on each read; nothing is stored. `missing_location_scope`: operator re-runs the auth helper (default scopes include `vehicle_location`).
- No VIN given: the tool uses `TESLA_DEFAULT_VIN` or the only car; with several cars, ask which one (last 4 of VIN or name).
- "How much have I used / what will it cost?": call `get_api_usage` (no network, not billed). Say it is a **local estimate** of this server's calls only (not Home Assistant or other apps), give this month's billable counts and the after-discount estimate, mention the `other` bucket is not priced, and point to the developer portal billing page as the real number.

## Ownership (alerts, updates, service, warranty, recalls)

- "Any alerts / warnings?": `get_recent_alerts`. "What's new in the update?": `get_release_notes`. "Is it done at the service center?": `get_service_status`. "What's still under warranty?": `get_warranty` (give expiry date and mileage limit).
- "Any recalls?": `get_recalls`. It is the public NHTSA list for the model and model year (no VIN or token leaves the machine). Say it covers the model year, not this exact car, and that the Tesla app shows whether a recall applies and is done. If the VIN cannot be decoded, ask for the model and year (`model` must be one of Model S, Model 3, Model X, Model Y, Cybertruck; never put a VIN or other text in it). If `get_recalls` is not listed, the operator turned NHTSA off (`TESLA_FLEET_DISABLE_NHTSA`); point to the Tesla app instead. On `rate_limited_locally`, wait; do not retry in a loop.
- Each Fleet read here is one billable data call (cached for minutes to hours); `get_recalls` is not Fleet usage. Answer from one read; never poll these on a schedule (a separate event bridge does change detection).

## Energy site (Powerwall / solar / Wall Connector)

- "How's the Powerwall / solar / grid?": `get_energy_live_status` (one billable call, cached 60 s). Power is in W; say kW in replies. Wall Connector state and power are in its `wall_connectors` list.
- Settings (backup reserve, mode, storm watch): `get_energy_site_info`.
- "How much solar did I make / grid did I use today / this month?": `get_energy_history` with dates in the user's time zone (pass `time_zone`); keep ranges within the limits; totals are Wh. Backup (outage) events: `kind=backup`.
- "Where can I charge near the car?": `get_nearby_charging_sites` (location tool, car must already be online, coarse positions by default; never wake the car for it). "What did my Supercharger sessions cost?": `get_charging_history` (public / Supercharger sessions; needs the `vehicle_charging_cmds` scope, `missing_charging_scope` means the operator must re-run the auth helper with `--commands`). "Get the invoice": `get_charging_invoice` with `invoices[].contentId` (size and hash by default; the PDF only if the user asks, it is a billing document).
- "How much did the Wall Connector charge this week?": `get_wall_connector_charge_history` (up to 31 days; session count and total kWh; `include_sessions=true` only if the user wants the list).
- "How long would the Powerwall last in an outage?": `get_backup_time_remaining` (42 hours means no load: say "more than 24 hours"). "What rate plan is it on?": `get_tariff_rate` (read-only; `configured=false` is normal for Tesla Electric; `no_gateway` means no Powerwall Gateway).
- "Is the Wall Connector charging / faulted?": `get_charger_live_status` (plain words; one billable call, cached 60 s; only the last six VIN characters are returned). Fault codes 0 and 2 mean no fault; any other code is reported as an unknown fault with its number ("check the Tesla app"), because Tesla publishes no list.
- No site id: the tools use `TESLA_DEFAULT_ENERGY_SITE_ID` or the only site; with several, call `list_energy_sites` and ask.
- `missing_energy_scope` or no sites listed: the token lacks `energy_device_data`; the operator re-runs the auth helper with `--energy` and signs in once.
- Never poll energy tools on a schedule; a local gateway integration is the better source for continuous data.
- Changing energy settings: skill vehicle-fleet-commands (confirm-gated, needs `energy_cmds`).
