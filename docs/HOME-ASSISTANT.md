# Home Assistant integration: `vehicle_fleet` (0.9.12)

A Home Assistant custom integration in `custom_components/vehicle_fleet/`. Display name: **Vehicle Fleet**. Works with Tesla vehicles through the official Fleet API, using your own developer application. It is a separate Python package and shares no runtime code with the Node MCP server in `mcp/vehicle-fleet/`; the two share only the version number.

Read-only by default.

> **Disclaimer:** Vehicle Fleet is an unofficial community integration. It is not made, approved, sponsored or endorsed by Tesla, Inc., and it is not affiliated with Tesla in any way. "Tesla" is a trademark of Tesla, Inc. and is used here only to say which vehicles the integration works with.

## Install

[![Open your Home Assistant instance and open a repository inside the Home Assistant Community Store.](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=matthew-rutledge-dev&repository=grokbot-vehicle-fleet&category=integration)

- **HACS (custom repository):** add this repository as a custom repository of type *Integration*, install **Vehicle Fleet**, restart Home Assistant.
- **Manual:** copy `custom_components/vehicle_fleet/` into your Home Assistant `config/custom_components/`, restart.

`hacs.json` declares Home Assistant 2025.6 as the minimum; the tests run on the current Home Assistant release only, so older versions are untested.

## Before you start

You need the same things as the MCP plugin (see the main README, "Before you start"):

1. Your own Fleet API application at developer.tesla.com, already registered for your region (partner registration and the public key on your domain are **not** done by this integration).
2. The application's allowed redirect URIs must include `https://my.home-assistant.io/redirect/oauth`.
3. For commands only: a running `tesla-http-proxy` with your virtual key paired to the car. This integration never signs commands itself.

**Only one poller per vehicle.** Fleet API rate limits are per vehicle across all apps on the account. Before switching, disable polling for the car in any other integration (for example HA core's `tesla_fleet`); see [HA-MIGRATION.md](HA-MIGRATION.md).

## Set up

1. Settings → Devices & services → Add integration → **Vehicle Fleet**.
2. Enter your application's client ID and client secret (stored by Home Assistant's *Application credentials*).
3. Sign in and approve the scopes (including `energy_device_data`, for Wall Connector live status). Home Assistant stores the refresh token and refreshes the access token itself. If you installed this integration before 0.8.8, sign in again once so the new scope is granted; the Fleet API application at developer.tesla.com must also have the Energy Product Information scope enabled.
4. Pick the region, or **Auto-detect** (asks `/api/1/users/region` on the North America then Europe endpoint, the same as the MCP server; a reply is used only if it is a Fleet API host).
5. Optional: add a dashboard. The integration does not create one. Copy [examples/dashboard.yaml](examples/dashboard.yaml) (plain look), or [examples/dashboard-glass.yaml](examples/dashboard-glass.yaml) with the theme [examples/themes/vehicle_fleet_glass.yaml](examples/themes/vehicle_fleet_glass.yaml) (dark glass look, core cards only), into a dashboard's raw configuration and replace `example_car` with your car's device name. For the theme, save it in your `themes/` folder, reload themes (Developer tools → YAML → Reload themes, or the `frontend.reload_themes` action) and select it on the view.

## How polling works (no wake, no billed reads while asleep)

Each poll, per vehicle:

1. `GET /api/1/vehicles/{vin}`: the vehicle summary with its connectivity state. This never wakes the car.
2. Only if the state is `online`: one `vehicle_data` read (charge, climate, drive, vehicle state and config, plus `location_data` when location is on).
3. If the car is `asleep` or `offline`: no `vehicle_data` call, ever. All sensors keep their last values (also saved across Home Assistant restarts), and `sensor.<car>_data_age` shows when they were last read live.
4. While the car is away, and the **One cached read per sleep** option is on (the default), Tesla's last known copy is read once per sleep from `vehicle_data_cached` (see [Cached data while the car sleeps](#cached-data-while-the-car-sleeps)). That endpoint never wakes the car and never contains location, so the last location is kept.
5. With the **Read charging history** option on (the default), Tesla's own charging history is read once a day and once after the car unplugs (see [Charging history](#charging-history)). It is an account-level cloud read: no car is contacted and nothing wakes.

The integration **never wakes the car on its own** and never polls to keep it awake. The only wake is the **Wake** button, and only when commands are enabled and you press it.

Each poll, per energy site (same interval; never touches a vehicle):

1. Energy sites are listed from `GET /api/1/products` at setup (unpriced "other", like the vehicle list).
2. `GET /api/1/energy_sites/{id}/live_status` (a billed data call) for Wall Connector state, power and the VIN of the vehicle on the cable, when the handshake reports one. This also works for a Tesla that is not on the account.
3. While a Wall Connector is plugged in, drawing power or reporting a fault, `GET /api/1/energy_sites/{id}/charger_live_status` (a second billed data call) on the same poll; while every connector is idle, at most once an hour. Its answer wins over `live_status` for the fields both carry (state, fault, power, VIN); a field it lacks, or sends in an unexpected form, is taken from `live_status`. See [Wall Connector live status](#wall-connector-live-status). The **Read Wall Connector live status** option turns this off.
4. If the token lacks `energy_device_data` (HTTP 403), the integration logs a warning once, leaves vehicle entities running, and skips Wall Connector updates until you sign in again.

- Interval: **15 minutes** by default, **5 minutes** minimum, set in the integration options (Tesla limits energy-site data to one call per site per 5 minutes).
- A `429` keeps the last values and waits for the `Retry-After` time (at least 1 minute).

### Cost estimate (estimate, not a fact)

Tesla bills Fleet API usage by category; check developer.tesla.com for current prices and any monthly credit. Using the "about 500 data calls per $1" figure from this repo's backlog:

- 15-minute interval = 96 polls a day, about 2,900 a month.
- `vehicle_data` is made only while the car is already online. Worst case (car online all month): about 2,900 data reads, roughly **$6 a month**. A car that sleeps most of the day costs a fraction of that.
- Each energy site adds one `live_status` data call per poll, about another 2,900 calls (~$6) a month at 15 minutes, whether or not a car is plugged in.
- `charger_live_status` adds one more data call per site per poll while a Wall Connector is in use (a 2-hour charge is 8 polls, so about 8 calls), and at most 24 calls a day while everything is idle (about 720 a month, ~$1.44). Turn the option off to drop it entirely.
- `vehicle_data_cached` adds one data call per sleep per car: the first poll after the car goes away, and nothing more until the car has been seen awake (online, read live) again. That is typically 1 to 3 a day (about 30 to 90 a month, roughly $0.06 to $0.18), and never more than one an hour even if the car keeps flipping between online and asleep. It is billed (a 404 or 412 answer still counts, any status below 500 does), so it is not free; it is just small. Turn the option off to drop it entirely; the data-as-of and cached-values entities still work, from the last live read, at no cost.
- Charging history adds one data call per car per day, plus one after each unplug: typically 1 to 3 a day (about 30 to 90 a month, roughly $0.06 to $0.18). Never per dashboard view. Turn the option off to drop it entirely.
- The pricing category of the state read (`GET /api/1/vehicles/{vin}`) is not confirmed (open item in `BACKLOG.md`). If it is billed as a data call, add up to another ~2,900 calls (~$6) a month at 15 minutes.
- Commands (user actions only) and the Wake button are billed in their own categories.

`sensor.<car>_data_age` carries a `vehicle_data_reads_since_start` attribute so you can see how many billed reads this Home Assistant run made, and `sensor.<car>_data_as_of` carries `cached_data_reads_since_start` for the cached ones.

### Cached data while the car sleeps

Tesla documents `GET /api/1/vehicles/{vin}/vehicle_data_cached` (added 2026-11-11) as "the last vehicle data that the vehicle reported to Tesla, without a call to the vehicle": it works while the car is asleep or offline, **never wakes it**, holds a subset of the `charge_state`, `climate_state`, `gui_settings` and `vehicle_state` keys with the same values as `vehicle_data`, and **never contains `drive_state`, location or media**. It can be hours old (each block has a `timestamp`), answers 404 when Tesla has no cached data and 412 for a car that does not support it. Source: <https://developer.tesla.com/docs/fleet-api/endpoints/vehicle-endpoints>. Rate limit: 60 cached requests per minute per device and account (<https://developer.tesla.com/docs/fleet-api/billing-and-limits>), far above what the integration uses.

How the integration uses it (never while the car is online, and never in place of a live read):

- **One read per sleep.** One read on the first poll after the car goes away (also once after a restart that finds no earlier read). No timed repeats: however long the car sleeps, there is no second read. The next one is allowed only after the car has been seen online (a live read) again, and never within an hour of the previous one. The read marker is saved, so a restart during the same sleep does not read again.
- The answer is used only if its newest block `timestamp` is newer than the last live read; otherwise it is ignored (and still counts as this sleep's one read), so an older copy never replaces newer values. Only the four documented blocks are taken; anything else in the answer (drive state, location, media, state, VIN) is ignored.
- A 404, a 5xx or a network error is not retried during the same sleep; a 412 stops cached reads for that car until Home Assistant restarts; a 401 starts reauth like any other read.
- Location is never part of it: the last location, route and gear states are kept as they were (route and gear still go unavailable while the car is away, as before).

Tesla's page lists the pricing category inside a collapsed section that this project could not read, so the cost above assumes the same "data" rate as `vehicle_data` ($1 per 500 requests, $0.002 each). Treat it as billed, and check the endpoint's *Pricing Category* in Tesla's docs and the billing page of your app. The local usage report counts it under data.

Entities that tell a dashboard what it is showing:

- `sensor.<car>_data_as_of` (timestamp, diagnostic): when the values shown were measured, the live read time or Tesla's cached timestamp. Attributes `is_cached`, `data_source` (`live`, `tesla_cache` or `stored`) and `cached_data_reads_since_start`.
- `binary_sensor.<car>_showing_cached_values` (diagnostic): on whenever the car is not online, so the values are last known ones. Attributes `data_source` and `data_as_of`.

**Free mode (option off).** No cached read is ever made. Both entities above still work from the last live data at zero cost: while the car is away the binary sensor is on, `data_source` is `stored`, and `data_as_of` is the time of the last live read. The dashboard can still say "Asleep, values from X".

- `binary_sensor.<car>_service_mode` (0.9.3): Tesla's `vehicle_state.service_mode` flag (on while the car is in service mode, for example at a service centre). The attribute `service_mode_plus` is added when the car reports `service_mode_plus`. It is filled from live data and from the one cached read per sleep, so it can be a few hours old while the car sleeps; like every value, it shows `data_as_of`. Unknown until the car has reported it. Reading it never wakes the car.

A card can say "Asleep, showing values from {{ states('sensor.<car>_data_as_of') }}" when the binary sensor is on.

### Wall Connector live status

`GET /api/1/energy_sites/{id}/charger_live_status` returns, per Tesla, "live charging state and power for Wall Connectors and Wall Boxes on the site"; `wall_connector_power` is in watts and Wall Boxes appear under `wall_boxes` with `charger_state` and `charger_power_watts`. Tesla publishes no response example, so the integration reads it defensively: for each connector it already knows (by `din`) it takes `wall_connector_state`, `wall_connector_fault_state`, `wall_connector_power` and `vin` when they have the expected type, and ignores everything else. Wall Boxes are not turned into entities.

Plain words:

- State codes: 1 charging, 2 not plugged in, 3 and 4 plugged in, not charging. Any other code shows as "Unknown status (code N)".
- Fault codes: Tesla publishes no list. Public captures show 2 on healthy connectors, plugged in and not, and a third-party schema documents 0 as "no fault". So 0 and 2 mean no fault reported; any other code turns the fault problem sensor on and is shown as "Unknown fault (code N), check the Tesla app". Nothing is guessed about what a code means.

Note: some older cars (pre-2021 Model S/X) may not fall asleep while their data is read regularly. If yours stays online, use a longer interval.

### Charging history

`GET /api/1/dx/charging/history?vin=<VIN>&pageNo=1&pageSize=20` lists Tesla's public and Supercharger sessions for the car: start and stop time, kWh, fees and the site name. No sort is sent, and the sessions are sorted newest first here. It is not yet known whether Tesla's page 1 without a sort is newest-first or oldest-first; on an account with more than 20 sessions the newest could be on a later page. This is left as it is until a live read works. It is an account-level cloud read: no car is contacted and nothing wakes. It needs the `vehicle_charging_cmds` scope, which is already in the sign-in scopes (existing installs may need to sign in again once).

When it is read (never per query, never per dashboard view, never to keep a car awake):

- Once a day per car (24 hours after the last answered read; a free hourly check decides, so it can be up to an hour late).
- Once about 10 minutes after the car unplugs (the charge state goes to Disconnected, or the Wall Connector reports the car left). Never twice within 15 minutes, however often the cable flaps. The 15 minutes count from the last attempt, whatever its answer, so a 429 or an error does not lead to a quick second attempt. An unplug that arrives while a read is in flight keeps its own read.
- Not at all after a restart if the last read was less than a day ago: the time of the last read, the time of the last attempt, the back-off and the sessions are saved.

Answers: `403` (token lacks the scope) turns the feature off until the integration reloads (a warning is logged once and the entities go unavailable); `412` (not supported) does the same; `429` backs off for `Retry-After` (a number of seconds or an HTTP-date, clamped to 1 minute to 24 hours; one hour when absent), saved across restarts; `404` means no data (the entities show no session and the next read is a day away); a 4xx other than `401`, `408` and `429` (a `400` bad request, say) pushes the next scheduled read out to the daily schedule (24 hours), because retrying it every hour only spends billed calls, but an unplug still gets its own read; any other error (a 5xx, a `408`, a network error) waits an hour. On a non-2xx answer, a short excerpt of Tesla's error body (about 200 characters, sanitised) is added to the reason, for example `FleetError: HTTP 400: {"error":"..."}`. Every failed read (including 429 and a rejected token) is logged as a warning with a sanitised reason: the HTTP status and the exception class or message, with no tokens, VINs or URLs. `sensor.<car>_charging_history_updated` carries `last_error` (that reason) and `last_error_at`, saved across restarts, and both are cleared by the next successful read. An answer with no list of sessions that we can find, or sessions with no readable start time, is `error` (not `no_data`) and is retried after an hour.

Entities (on the car's device, only while the option is on):

- `sensor.<car>_last_charge_session`: energy of the newest session in kWh. Attributes: `started`, `ended` (UTC), `cost` and `currency` (the sum of the session's fees in the currency of the charging fee; empty when Tesla sent no fees), `location` (the site name; empty when Read location is off), `location_type`, `session_id`, `session_count`, `status`, `fetched_at`, `vin` (full VIN, attribute only), `vin_last6`, and `sessions`.
- `sessions` is a list of up to 20 recent sessions, newest first, each with `session_id`, `started`, `ended`, `energy_kwh`, `cost`, `currency`, `location` and `location_type`. It is excluded from the recorder, so the database only stores the small attributes.
- `sensor.<car>_charging_history_updated` (timestamp, diagnostic): when Tesla last answered. Attributes `status` (`ok`, `no_data`, `missing_scope`, `unsupported`, `rate_limited` or `error`), `unplug_read_pending`, `reads_since_start` (answered reads since HA started), `attempts_since_start` (every attempt since HA started, answered or not), `sessions_skipped` (sessions in the latest attempt that had no readable start time; 0 when that attempt failed or its answer was unrecognised), `last_error` and `last_error_at`.

`location_type` is passed through when Tesla sends a site-type field, otherwise it reads `public`: this endpoint only lists public and Supercharger sessions, so your own Wall Connector sessions are not in it (use the Wall Connector entities for those). Tesla does not document the field names; they are matched on the first real answer (see `BACKLOG.md`).

An example chart card with a tap that opens the details pop-up is in the [README](../README.md#charging-history-card).

## API usage report (local estimate)

A **Fleet API usage** service device (one per account, not per car, because the calls and the Tesla bill are account-wide) counts the calls this integration makes, so you can chart them per day and per month and see an estimated cost.

**This is a local estimate that covers only Home Assistant's own calls.** It cannot see calls from other apps, other machines or the MCP plugin (which keeps its own monthly totals). **The billing and usage page of your app on the Tesla developer portal is the source of truth.** Rates are Tesla's published ones (500 data calls, 1,000 commands or 50 wakes per $1, with a $10 monthly discount), taken from the plugin's `get_api_usage`; if Tesla changes them, the estimate is off until the integration is updated.

What is counted: every HTTP response the integration receives from the Fleet API or your command proxy, by Tesla pricing category.

| Category | What it is | Priced |
|---|---|---|
| data | `vehicle_data`, `vehicle_data_cached`, energy `live_status` and `charger_live_status` reads | yes |
| command | signed commands sent through your proxy | yes |
| wake | the Wake button (`wake_up`) | yes |
| other | the vehicle list and the vehicle-state check made every poll, and the region lookup | no, pricing category not documented (see the "what if billed as data" attribute) |
| auth | OAuth token refresh by Home Assistant | no, authentication is not billed (info only) |

- Status below 500 is billable, 500 and above is not billed (the same rule as the plugin). The sensor state is the billable count; the `not_billed_5xx` and `no_response` attributes carry the rest. `no_response` is a request that got no reply at all (network error or timeout).
- Token refresh is counted by wrapping Home Assistant's OAuth implementation, so each real refresh is one `auth` call (a refresh that fails with no usable reply counts as `no_response`). Calls made while you are adding the integration (the region lookup and first vehicle list in the setup flow, and the sign-in itself) happen before the entry exists and are not counted.
- **Today** counters reset at local midnight (your Home Assistant time zone). **This month** counters follow Tesla's billing month, the UTC calendar month, so they can reset a few hours away from local midnight.
- Cost: today and this month, before the monthly discount, plus "after discount". The discount is a monthly credit, so "today after discount" is the part of the month's discount-adjusted bill added today (zero until the month's spend passes $10). Costs use data, command and wake calls only.
- Totals only are stored (`.storage/vehicle_fleet.<entry id>.usage`): no VIN, token or URL. They survive restarts, and the last 13 months are kept. The report makes no API calls and never wakes the car.

Entities (device **Fleet API usage**, entity ids such as `sensor.fleet_api_usage_data_calls_today`; a device area adds the area as a prefix): `Data/Command/Wake calls today` and `this month`, `Other calls ... (unpriced)` and `Token refreshes ...` (diagnostic), `Estimated cost today`, `Estimated cost today after discount`, `Estimated cost this month`, `Estimated cost this month after discount`. All use state class `total` with `last_reset`, so Home Assistant keeps long-term statistics; use a statistics graph with `period: day` and `stat_types: change` for calls per day (see [examples/dashboard.yaml](examples/dashboard.yaml)).

## Options

| Option | Default | Notes |
|---|---|---|
| Poll interval (minutes) | 15 | Minimum 5. |
| Read location | on | Adds `device_tracker.<car>_location` and the route and heading entities below. Turn off to drop `location_data` and the route fields from reads and remove all of them. The car shows a location-sharing indicator when location is read. |
| Enable commands | **off** | Read-only until you turn this on. While off, no lock, climate, number, select, switch or button entities exist, and the API client refuses commands (fails closed). If the stored proxy URL is missing or no longer valid at startup, the integration stays read-only and logs a warning. |
| Command proxy URL | empty | Base URL of your `tesla-http-proxy`, for example `https://proxy.example.com`. https only; plain http only on localhost. Required to enable commands. |
| Command proxy CA certificate path | empty | Optional CA file for a proxy with a private certificate. |
| One cached read per sleep | on | One read of Tesla's cached copy of the car data (`vehicle_data_cached`) per sleep, on the first poll after the car goes away (typically 1 to 3 billed requests a day per car). Off: the data-as-of entities still work from the last live data, at no cost. Never wakes the car, never touches location. See [Cached data while the car sleeps](#cached-data-while-the-car-sleeps). |
| Read Wall Connector live status | on | Reads `charger_live_status` for each energy site that has a Wall Connector: every poll while one is in use, at most hourly while all are idle. Billed as data. |
| Read charging history | on | Reads Tesla's charging history (`dx/charging/history`) once a day and once after the car unplugs, for the last-session sensor and a chart card. Billed as data: about 1 to 3 requests a day per car. Off: no reads and no history entities. |

## Entities

Device name = the car's display name (the full VIN is not shown on the device page); entity ids follow it (for example `sensor.example_car_battery_level`). Keys (`unique_id` = `{vin}-{key}`), translation keys and native units mirror HA core's `tesla_fleet`, so a fresh install produces the same entity ids where both have the entity.

**Always (read-only):**

- Sensors: battery level, battery range, charging (state), charge limit, charger power, charge energy added, charge rate, time to full charge, speed, distance and time to arrival (unavailable when there is no route), inside and outside temperature, odometer, four tire pressures, vehicle state (online/asleep/offline), data age, data as of (0.9.2: when the shown values were measured; attributes say whether they are cached).
- Binary sensors: status (connectivity), showing cached values (0.9.2), service mode (0.9.3; `service_mode_plus` attribute when the car reports it; filled from live data and the one cached read per sleep, never wakes the car), charge cable, Sentry mode, dashcam, user present, four doors, charge port door, frunk, trunk, four windows.
- Charging history (0.9.4, option on by default): `sensor.<car>_last_charge_session` (kWh, with the session summary and a bounded `sessions` list as attributes) and `sensor.<car>_charging_history_updated` (diagnostic). See [Charging history](#charging-history).
- Update: software version (read-only; no install action).
- API usage report on its own **Fleet API usage** device: calls and estimated cost per day and month (see above).
- Device tracker: location (unless turned off). It carries `heading`, `speed` (mph) and `gps_as_of` (time of the GPS fix) as attributes when Tesla sends them. Distance and time to arrival still work when location is off; they come from `drive_state`, not coordinates.
- Location pack (0.9.0, only while Read location is on, from the `drive_state` data the poll already reads, so no extra API calls and no wakes):
  - `device_tracker.<car>_destination`: where the active navigation route ends (latitude and longitude from the route; attributes `destination`, `miles_to_arrival`, `minutes_to_arrival`). Its state becomes the zone name when the destination is inside a zone. Unavailable when there is no route, when Tesla sends only half a coordinate, or when the car is not online.
  - Sensors `Destination` (text), `Traffic delay` (minutes) and `Battery on arrival` (%), unavailable without a route or when the car is not online.
  - Sensor `Gear` (parked, drive, reverse, neutral; null from Tesla means parked) and sensor `Heading` (degrees, with a `compass` attribute such as `NE`). `Gear` is unavailable when the car is not online; `Heading` keeps its last value.
  - A sleeping car keeps its last values for everything else, but never shows an old route or a gear: those go unavailable until the next online read.
- Wall Connector (one device per charger, from energy-site `live_status`, when the account has an energy site and the token has `energy_device_data`): connected vehicle last 6 of the VIN (unknown when unplugged; full VIN in a `vin` attribute), status (`unplugged`, `plugged_not_charging`, `charging`; raw code in an attribute), power and fault state (raw code), and, since 0.9.2, a plain-words **Charger status** line (for example "Charging at 7.2 kW", "Plugged in, not charging", "Not plugged in; Unknown fault (code 7), check the Tesla app") and a **Fault** problem sensor (on only for a fault code other than 0 or 2), plus last session vehicle (last 6 as the state, kept after unplug; full VIN in a `vin` attribute), session energy (kWh, `total_increasing`, resets at plug-in) and last session energy (full VIN in a `vin` attribute). Session energy is the trapezoid of `wall_connector_power` between polls, or a session energy field from `live_status` when one is present. A `vehicle_fleet_wall_connector_session` event is fired on plug-in, unplug or VIN change (`din`, `vin`, `vin_last6`, `previous_vin`, timestamps). The unplug event also includes `energy_kwh`, `started`, `ended` and `vin` (the car that left), so you can build per-VIN totals and a per-car charging chart in Home Assistant. There is no documented separate car SID; the VIN is the unique car identifier when Tesla reports it. If a `sid` / `vehicle_id` / `session_id` field is present, it is passed through as an attribute. A local Wall Connector integration, where you have one, is still the cheaper source for current and voltage, and for a lifetime energy meter; this path identifies which car charged and estimates session energy from Fleet `live_status`.

**Only with commands enabled** (each checks the car is already online first and refuses otherwise; nothing wakes the car):

- Lock: doors (`door_lock` / `door_unlock`).
- Climate: on/off (`auto_conditioning_start` / `_stop`) and temperature (`set_temps`, both seats).
- Climate: cabin overheat protection (0.8.6). Off / Cool (on with A/C) / Fan only (`set_cabin_overheat_protection` with `on` and `fan_only`). The target temperature is the activation level, 30 / 35 / 40 °C = low / medium / high (`set_cop_temp`), offered only when the car reports `cop_user_set_temp_supported`. The level number depends on the transport, the same rule as the plugin (field-tested on a signed-command car): before sending, one `fleet_status` call (unpriced "other") checks whether the car takes signed commands. If it does, it gets the protocol enum 1 / 2 / 3. If not, it gets the Fleet API docs' 0 / 1 / 2. If that can't be told, nothing is sent.
- Numbers (0.8.6): charge current in A (`set_charging_amps` with `charging_amps`, 1 to the car's reported maximum, capped at 48) and charge limit in % (`set_charge_limit` with `percent`, 50-100 or the car's reported range). If the car answers `already_set` (bare or wrapped by the proxy), that counts as success, not an error.
- Selects (0.8.6): seat heaters front left/right, rear left/center/right and third row left/right, each off/low/medium/high (`remote_seat_heater_request`). The body is exactly what the plugin's `set_seat_heater` sends: `seat_position` / `seat_heater_level` and `heater` / `level`, with plugin seat numbers 0, 1, 2, 4, 5, 7, 8. Rear seats are unavailable when the car reports no rear heaters. The rear center heater is also unavailable when the payload has no `seat_heater_rear_center` key (0.8.7). The two third-row seats are disabled by default, as in core. A level above off is refused while climate is off; climate is never started for you.
- Switches: Sentry mode (`set_sentry_mode`), charging (`charge_start` / `charge_stop`; "already charging" style answers count as success), defrost (0.8.6, max defrost `set_preconditioning_max` with `on`; on only while `defrost_mode` is 2, max, since 0.8.7), steering wheel heater (0.8.6, on/off only, `remote_steering_wheel_heater_request` with `on`; refused while climate is off).
- Buttons: Wake (`wake_up`, the only wake), Flash lights, Honk horn, Homelink.

**Not entities, on purpose:** Fart / boombox (the stock `tesla-http-proxy` cannot send `remote_boombox`), keyless driving / remote start (not a plugin command, and excluded by the no-autonomous-control rule), and a steering wheel heat *level* (core uses a select; the stock proxy has no handler for the level command, so only on/off is offered). A dashboard should show these as "not supported" rather than expect an entity.

Signed commands go only to your configured proxy, with your access token; Wake goes to the Fleet API. After an accepted command, the entity updates its own state (no extra billed read).

**HomeLink:** on press, checks the car is online, makes one live read (`vehicle_state` and, if location is on, `location_data`), refuses if the car reports no HomeLink device nearby, then sends `trigger_homelink` with the car's coordinates (or your Home Assistant home location when location is off). The car only acts near its programmed device.

## No automations

This integration ships **no automations, blueprints or geofence actions**, and never acts on its own (Fleet API Agreement: no automatic or autonomous control). Do not wire the command entities into your own automations. Use them from a dashboard tile with a confirmation, or by voice. See [examples/dashboard.yaml](examples/dashboard.yaml). Remote start (keyless driving) is not included.

## Not in this version

- Energy sites (Powerwall, solar power and settings): planned; see `BACKLOG.md`. Wall Connector live_status entities (VIN, state, power, fault, session event) shipped in 0.8.8; session energy and last-session energy shipped in 0.8.9 (baseline and unplug fixes in 0.8.10).
- Navigation (share a destination), windows, trunk/frunk and charge port actuation (covers), steering wheel heat level, boombox, keyless driving.
- Diagnostics download, repair issues, and a release to the HA Marketplace.
