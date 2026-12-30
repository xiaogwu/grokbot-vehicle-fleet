# Changelog

## 0.9.14

Location-based charging schedule create/update, enable/disable, and remove for the MCP server. No Home Assistant command entities added.

MCP:
- **`add_charge_schedule`**. Confirm-gated tool that POSTs Fleet API `add_charge_schedule` through your `tesla-http-proxy` (scope `vehicle_charging_cmds`). Needs `tesla-http-proxy` v0.2.1 or newer (handlers from [teslamotors/vehicle-command#305](https://github.com/teslamotors/vehicle-command/pull/305); present in v0.4.1). Required: `days_of_week`, `enabled`, `start_enabled`, `end_enabled`. At least one of `start_enabled` or `end_enabled` must be true. When `start_enabled`, pass `start_time` (minutes after midnight, car local) or `start` (HH:MM, same as `get_schedules`). When `end_enabled`, pass `end_time` or `end`. Setting `enabled: false` starts charging on plug-in only if no other schedule at that location is still enabled. `lat`/`lon` are required to create. On an update by `id` they may be omitted: one fresh live `charge_schedule_data` read copies the saved location (and saved `name` if omitted), which is never returned (`get_schedules` still omits locations; never use the car's current position). Optional: `one_time`, `id`, `name`. Updating by `id` replaces days, times, `enabled` and `one_time`. The stock proxy drops `name` on write. Coordinates are not echoed in previews or dry-runs. Respects `TESLA_FLEET_READ_ONLY` / `TESLA_FLEET_DRY_RUN`, never auto-wakes, no retries. Read back with `get_schedules`.
- **`set_charge_schedule_enabled`**. Confirm-gated tool that enables or disables an existing charge schedule by `id`. Disable so the car charges as soon as it is plugged in at that location, but only if no other schedule at that location is still enabled; enable to restore scheduled charging. At send time it reads the saved schedule (location, days, time window, `one_time`, `name`) and POSTs `add_charge_schedule` with only `enabled` changed. If the schedule is already in the requested state, nothing is sent, even when other saved fields could not be rewritten. The owner does not re-enter those settings. Locations stay out of the tool result. The stock proxy drops `name` on write.
- **`remove_charge_schedule`**. Confirm-gated tool that POSTs `remove_charge_schedule` with `{ id }` (from `get_schedules`). Same proxy version, scope and gates as the other charge-schedule commands.
- **Docs / skills / tests.** README tool list and counts (79 with commands on, 88 with all opt-ins), BACKLOG, in-car guide and command/status/in-car skills updated. New `test/v095.test.ts` covers encoding, dry-run coordinate redaction, enable/disable preserving saved settings, validation, send path, and error handling.

## 0.9.13

In-car preconditioning schedule create/update and remove for the MCP server. No Home Assistant command entities added.

MCP:
- **`add_precondition_schedule`**. Confirm-gated tool that POSTs Fleet API `add_precondition_schedule` through your `tesla-http-proxy` (scope `vehicle_cmds`). Needs `tesla-http-proxy` v0.2.1 or newer (handlers from [teslamotors/vehicle-command#305](https://github.com/teslamotors/vehicle-command/pull/305); present in v0.4.1). Required: `days_of_week`, `enabled`, `lat`, `lon`, and either `precondition_time` (minutes after midnight, car local) or `departure` (HH:MM, same as `get_schedules`). Optional: `one_time`, `id` (omit to create; pass an existing id to update), `name`. `days_of_week` accepts `"All"` / `"Weekdays"`, a comma-separated or list of day names (combined into one bitmask, so `"Weekdays,Sat"` keeps Saturday; Tue/Thu normalised to Tues/Thurs), or the bitmask integer from `get_schedules`. Updating by `id` replaces the whole schedule: pass every field again, ask the person for the location (`get_schedules` does not return it; never use the car's current position), and pass `one_time` explicitly (omitted = `false`). The stock proxy drops `name`. Coordinates are required; previews and dry-runs do not echo them. Respects `TESLA_FLEET_READ_ONLY` / `TESLA_FLEET_DRY_RUN`, never auto-wakes, no retries. Read back with `get_schedules`.
- **`remove_precondition_schedule`**. Confirm-gated tool that POSTs `remove_precondition_schedule` with `{ id }` (from `get_schedules`). Same proxy version and gates as other signed vehicle commands.
- **Docs / skills / tests.** README tool list and counts (76 with commands on, 85 with all opt-ins), BACKLOG, in-car guide and command/status skills updated. `get_schedules` description no longer claims schedules are never changed. New `test/v094.test.ts` covers encoding, dry-run coordinate redaction, validation, send path, and error handling.

## 0.9.12

Multi-stop navigation for the MCP server. No Home Assistant command entities added.

MCP:
- **`share_navigation_waypoints`**. Confirm-gated tool that POSTs Fleet API `navigation_waypoints_request` through your `tesla-http-proxy` with body `{"waypoints":"refId:<id>,refId:<id>,..."}` (same encoding as Home Assistant `tesla_fleet.navigate_to_waypoints` and `tesla-fleet-api`). Pass ordered bare Google Place IDs (`place_ids`; last = final destination). Max 9 stops. No geocoding (would need a Google API key); get IDs from Google's Place ID Finder. Scope `vehicle_cmds`. Respects `TESLA_FLEET_READ_ONLY` / `TESLA_FLEET_DRY_RUN`, never auto-wakes, no retries. Place IDs are never echoed in previews or dry-runs.
- **Proxy requirement.** Not REST-only: modern cars need the Vehicle Command Protocol via the proxy. Stock tagged `tesla-http-proxy` has no handler yet (same `invalid_command` path as Parental Controls); a confirmed call returns `proxy_too_old` with a waypoints-specific message until the operator deploys a build that implements the command (e.g. [teslamotors/vehicle-command#443](https://github.com/teslamotors/vehicle-command/pull/443)). No unsigned REST fallback.
- **Docs / skills / tests.** README tool list and counts (74 with commands on, 83 with all opt-ins), BACKLOG, in-car guide and command skills updated. New `test/v093.test.ts` covers encoding (order, repeats, validation), proxy body, echo redaction, dry-run, `proxy_too_old`, and read-only hiding.

## 0.9.11

Review follow-ups. No new entities, no command tools, no wakes.

Home Assistant:
- **`cut_text` protects only our own placeholders.** It used to treat any `<lowercase>` text as a placeholder. It now protects only the placeholders the redaction writes: `<vin>`, `<url>` and `<redacted>` (`PLACEHOLDERS` in `sanitize.py`). Text such as `</body>` or `<html>` is cut like plain text.
- **Placeholder at the start, longer than the limit.** When the text starts with a placeholder that does not fit, backing up would have returned an empty string. Without an ellipsis the plain cut is kept instead. With an ellipsis the result is just the ellipsis.
- **Preview PNG check.** The PNG scan now also reads the decompressed zTXt and iTXt text and any bytes after IEND. An optional check for brand, host or personal terms reads a comma-separated list from the `PUBLIC_GATE_TERMS` environment variable and is skipped, with a reason, when it is unset. The list is not stored in the repository. Tests plant dummy terms (`example-brand`, `host.example.com`) in each chunk type and after IEND.
- **Glass example "Commands off" notes.** The note now reads "Commands not available (off or unavailable)", and a comment explains that it is shown when `lock.<car>_lock` is missing or unavailable.
- **Docs.** Setup step 5 in `docs/HOME-ASSISTANT.md` names "Developer tools → YAML → Reload themes" next to `frontend.reload_themes`. The README development section documents the optional `PUBLIC_GATE_TERMS`.

## 0.9.10

Review fixes for the error-text sanitiser and the glass dashboard example. No new entities, no command tools, no wakes.

Home Assistant:
- **No placeholder split by a length cap.** The 200-character excerpt cap and the 260-character reason cap could cut inside a placeholder such as `<vin>`, leaving a fragment like `<vi`. If a cut lands inside a `<...>` placeholder, it now moves back to just before the `<`. The shared helper is `cut_text` in `sanitize.py`.
- **`redact` no longer cuts.** Its docstring said it does not cut the text, but it applied the 260-character cap. The cap is now only in `sanitise_reason` and `error_excerpt`, the two callers that produce capped output. `redact` itself returns the full redacted text.
- **Dashboard example.** In the map Markdown card of `docs/examples/dashboard-glass.yaml`, the latitude and longitude are passed through `| float(none)`, and the `is not none` guards are kept. A missing or non-numeric coordinate stays `none`, so the map links are left out instead of pointing at `0, 0` (plain `| float` would have turned it into `0.0`). A test renders the card with Home Assistant's templates for a missing value, a non-numeric value and a valid one.
- **Tests.** New tests for the placeholder-safe cut. `tests/ha/test_example_dashboard.py` now skips the `button.press` service name and `zone.home` by exact name instead of by prefix, checks the full-VIN pattern case-insensitively, and scans the preview PNG's text and metadata chunks (and its raw bytes) for VIN, URL, IP and host-name patterns.

- **Docs and examples kept in sync.** New `tests/ha/test_docs_sync.py` fails when the docs and the example dashboards drift. It sets up the integration in a test Home Assistant and reads back the entity ids it registers, then checks: every entity id in `docs/examples/dashboard.yaml` and `dashboard-glass.yaml` is one the integration creates (or is allowlisted with a reason); every entity the integration creates is shown in at least one example or listed as a known gap with a reason; every relative Markdown link in `README.md` and `docs/*.md` resolves, and both example dashboards and the glass theme are linked from `README.md` and `docs/HOME-ASSISTANT.md`; the version in the `docs/HOME-ASSISTANT.md` title equals `manifest.json` and the MCP package version.
- **Drift fixed.** The glass example used `binary_sensor.vehicle_fleet_commands_available` for its "Commands off" notes. The integration does not create that entity, so those notes now look at `lock.<car>_lock`, which exists only when commands are enabled (missing or unavailable means commands are off). The plain example gained a charging history section (recent sessions bars, last charge session, history read) and tiles for odometer, connectivity status, service mode, showing cached values and data as of. The glass example gained the destination tracker, gear and heading tiles and the Wall Connector charger status, fault and last session car rows.

Docs and examples (from the glass dashboard example):

- **Glass dashboard example.** `docs/examples/dashboard-glass.yaml` is a Tesla view in a dark, frosted-glass style, built from core Home Assistant cards only (no HACS card needed): status gauge, charging, a "Recent charge sessions" bar list from `sensor.<car>_last_charge_session`, Wall Connector, location and trip, climate and seats, doors and tires, controls, and API usage. Placeholder entity ids (`example_car`). Command tiles keep their confirmation; tiles for entities that may not exist are hidden by `visibility`, and buttons only when `unavailable`.
- **Theme.** `docs/examples/themes/vehicle_fleet_glass.yaml` (dark mode) sets the card, background, header and sidebar variables, including `ha-card-backdrop-filter`. Dialogs keep an opaque background.
- **Preview.** `docs/examples/dashboard-glass-preview.png` is a static mock with placeholder data, not a Home Assistant screenshot.
- **Test.** `tests/ha/test_example_dashboard.py` checks that the example parses, uses placeholder ids only, never carries a full VIN, and that the theme keeps an opaque dialog background.

## 0.9.9

Follow-ups to the 0.9.8 charging-history review. No new entities, no command tools, no wakes.

Home Assistant:
- **Error excerpt sanitised before it is cut.** The excerpt of Tesla's error body was cut to 200 characters before sanitising, so a VIN, scheme-less URL or JWT that crossed the cut escaped the patterns (a probe left a 16-character VIN prefix in `last_error`). The whole body is now redacted first and cut afterwards. The sanitiser moved to `sanitize.py` so the API client can use it.
- **408 keeps the hourly retry.** The 24-hour deferral for a 4xx also caught 408 (offline or asleep), which is often transient. 408 now retries in an hour like a 5xx or network error.
- **`sessions_skipped` is reset for every attempt.** It was stale after an unrecognised answer and after HTTP or network errors. It now starts at 0 for each attempt and is set only when that attempt parsed a list of sessions, so it always describes the latest attempt.
- **Tests.** The request test now checks the URL actually sent through the mock instead of the source text.

MCP:
- **No `sortBy`/`sortOrder` on charging history.** `get_charging_history` no longer sends `sortBy=chargeStartDateTime` or `sortOrder`, matching the Home Assistant change in 0.9.8. The returned page is sorted by charge start time on our side; `sort_order` (`ASC` or `DESC`, default `DESC`) still chooses the order and is reported as `sortOrder` in the result.

Note (unverified): with no sort sent, page 1 may come back oldest-first on accounts with more than 20 sessions, so the newest sessions could be on a later page. This is not checked until a live read works, so paging is unchanged.

## 0.9.8

Home Assistant follow-ups to the 0.9.7 charging-history review and the live `HTTP 400` on the first charging-history read. No new entities, no MCP tool changes, no command tools, no wakes.

Home Assistant:
- **Charging-history request.** The first scheduled read on 0.9.6 failed with `HTTP 400`. Tesla's docs list `vin`, `startTime`, `endTime`, `pageNo`, `pageSize`, `sortBy` and `sortOrder` as optional and give no allowed values for `sortBy`; Tesla's own app sorts by `start_datetime`, and other Fleet API clients leave `sortBy` out. The request no longer sends `sortBy=chargeStartDateTime` or `sortOrder`; it sends only `vin`, `pageNo=1` and `pageSize=20`. The sessions are sorted newest first on our side, as before.
- **Tesla's error body is logged.** On a non-2xx answer, a short excerpt of Tesla's error body (about 200 characters, sanitised) is added to the warning and to `last_error`, for example `FleetError: HTTP 400: {"error":"..."}`. Before, `last_error` was only `FleetError: HTTP 400`.
- **No hourly retry after a 4xx.** A 4xx other than 401 and 429 (a 400, say) will not fix itself, so the next scheduled read is the normal daily one (24 hours later) instead of an hour later. An unplug still gets its own read. The deferral is saved across restarts. 5xx and network errors still retry in an hour.
- **Attempts counted.** New `attempts_since_start` attribute on `sensor.<car>_charging_history_updated`, next to `reads_since_start`, which counts answered reads only.
- **`sessions_skipped` no longer goes stale.** It is set to 0 on a 404 and when every session is readable, and to the number of sessions when none of them is readable.
- **Sanitiser.** A bare `token:` followed by a plain word is left alone (`Invalid token: expired` stays readable). `token=...` and `access_token`, `refresh_token`, `id_token` and `api_token` pairs are still redacted, as is a bare `token:` followed by a token-like value.
- **CHANGELOG.** The 0.9.7 wording is corrected: on an unrecognised answer, `last_error` is replaced with `unrecognised response shape`, not kept.

## 0.9.7

Home Assistant follow-ups to the 0.9.6 charging-history diagnostics. No new entities, no MCP tool changes, no command tools, no wakes.

Home Assistant:
- **Unrecognised answers are errors.** A dict with no list of sessions under a known key (a list under an unknown key, `{"response": null}`, a 200 error body) was treated as an empty history: `no_data`, the saved sessions wiped, `last_error` cleared and the next read a day away. It is now `error` with the reason `unrecognised response shape`, the previous sessions are kept, `last_error` is replaced with `unrecognised response shape` (plus the shape), and it is retried in an hour. A genuinely empty known list (`{"response": {"data": []}}`) is still `no_data`.
- **Skipped sessions are counted.** A mixed list dropped sessions with no readable start time and still reported `ok`. The number dropped is now the `sessions_skipped` attribute of `sensor.<car>_charging_history_updated`, a warning is logged with a sanitised reason, and `last_error` says how many of how many were skipped.
- **Sanitiser.** The VIN pattern is case-insensitive; `access_token=`, `refresh_token=`, `id_token=` and similar key/value pairs and JWT-like strings are redacted; scheme-less `host.tld/path` URLs are redacted; the unrecognised-shape warning goes through the sanitiser; a restored `last_error` is sanitised again.
- **401.** The reason of a 401 on the history read is saved before the auth failure is raised, so it survives a restart.

## 0.9.6

Home Assistant follow-ups to the 0.9.5 charging history and `Retry-After` fixes. No new entities, no MCP tool changes, no command tools, no wakes.

Home Assistant:
- **Second unplug during a read.** If an unplug was already pending and another arrived while a read was in flight, the second one did not advance the unplug counter, so the finished read cleared it. Every unplug now advances the counter, including one that finds another pending, so it keeps its own read.
- **`Retry-After` with leading zeros.** A digit string of 10 or more characters was treated as the 24-hour maximum even when leading zeros made the value small (`0000000120` is 120 seconds). Leading zeros are now ignored and only the significant digits are counted.
- **Failed reads say why.** Every failed charging-history read is now logged as a warning with a sanitised reason (HTTP status and exception class or message; no tokens, VINs or URLs). Before, the generic error path (any status other than 401, 403, 404, 412 or 429, a network error or timeout, a failed token refresh) logged only at debug level, so a failed first read left `status: error` with nothing in the log. New attributes on `sensor.<car>_charging_history_updated`: `last_error` and `last_error_at` (saved across restarts, cleared by the next successful read).
- **Tolerant parsing.** The history answer is read from the documented `{"response": {"data": [...]}}` and from likely variants (a bare list, other common list keys, extra wrapper levels). An answer with no list of sessions is `error` with the reason `unrecognised response shape`, not `no_data`. Sessions whose start time cannot be read (camelCase or snake_case names are both accepted) give `error` with the reason, keep the previous sessions and retry in an hour.
- **README.** The charging-history chart example now uses a built-in Markdown card that draws one bar per session, next to the tile that opens the details pop-up; the apexcharts-card example is kept as an optional alternative, with a note that `history-graph` and `statistics-graph` only plot the newest session's value.
- **Tests.** The two unplug tests now hold the history read open with a gate, so the read is really in flight when the unplug arrives; they failed before when the fix was reverted. New tests cover a second unplug during a read and leading-zero `Retry-After` values.

## 0.9.5

Home Assistant follow-ups to the 0.9.4 charging history and `Retry-After` changes (no new entities, no wakes), plus the MCP Parental Controls commands.

Home Assistant:
- **15-minute gap counts attempts.** Charging history now records and saves the time of the last attempt, answered or not, and never makes two attempts within 15 minutes. Before, only answered reads counted, so a 429 with a short `Retry-After` followed by an unplug could cause a second billed attempt about 11 minutes later. Saved data from 0.9.4 has no attempt time; the last read time is used instead.
- **Unplug during a read is kept.** A finished read cleared any pending unplug, including one that arrived while the request was in flight. It now clears the pending unplug only if it was scheduled before the read started (a sequence counter), so an unplug that arrives during a read still gets its own read.
- **Huge `Retry-After` digit strings.** `Retry-After` in seconds with more than 9 digits is treated as the 24-hour maximum instead of being converted (Python refuses very long digit strings with a `ValueError`).

MCP server: five new opt-in command tools for Tesla's Parental Controls (tool counts: 32 read-only, 73 with commands on, 82 with all three opt-ins; two fewer each with location off). No Home Assistant change, no new API calls except when a confirmed command is sent, no wakes.

- **`parental_controls_activate`, `parental_controls_deactivate`, `parental_controls_enable_setting`, `parental_controls_set_speed_limit` (mph), `parental_controls_clear_pin_admin`.** Opt-in behind the new `TESLA_FLEET_ENABLE_PARENTAL` (default off), modeled on the Valet opt-in: hidden and refused unless it is on, and hidden and refused while `TESLA_FLEET_READ_ONLY` is on whatever the flag says (read-only wins, fails closed). Otherwise the same gates as the other vehicle commands: `confirm=true` and `user_request` required, dry-run and `TESLA_FLEET_DRY_RUN` supported, explicit `vin`, online check, never wakes, signed through your configured `tesla-http-proxy`. No unsigned fallback.
- **Needs a newer proxy.** Tesla's `tesla-http-proxy` v0.4.1 and older does not handle these commands (they are only on `vehicle-command` main). On such a proxy a confirmed call returns `code: proxy_too_old` ("needs a release newer than v0.4.1"), `sent: false`, with `vinLast4` like the other results.
- **PIN checked before any read.** A missing or malformed `TESLA_FLEET_PARENTAL_PIN` is refused before the VIN lookup, online check and `fleet_status`, so it makes no billable calls.
- **PIN.** New `TESLA_FLEET_PARENTAL_PIN` (4 digits), read at send time for activate and deactivate only. Never a tool argument, never logged or shown (previews show a placeholder), scrubbed from every command result and error and from stderr.
- Docs: README, the commands, in-car and boundary skills and the in-car guide note the proxy requirement. The README tool-count line is corrected to the current numbers.

## 0.9.4

Home Assistant: a charging-history sensor for a chart card, and a `Retry-After` fix. No MCP tool changes (tool counts unchanged: 32 read-only, 73 with commands on, 77 with both opt-ins), no command tools, no wakes.

Home Assistant:
- **Charging history** (new option "Read charging history", on by default). Tesla's own public and Supercharger sessions for each car (`GET dx/charging/history`, the same endpoint as the MCP `get_charging_history`; an account-level cloud read that never contacts or wakes the car; needs the `vehicle_charging_cmds` scope, already in the sign-in scopes). It is read once a day and once about 10 minutes after the car unplugs (charge state goes to Disconnected, or the Wall Connector reports the car left), never per query or dashboard view, and never twice within 15 minutes. The time of the last read, any back-off and the sessions are saved, so a restart does not read again. Typical cost: 1 to 3 billed data requests a day per car.
- New `sensor.<car>_last_charge_session` (kWh of the newest session; attributes `started`, `ended`, `cost`, `currency`, `location`, `location_type`, `session_id`, `session_count`, `status`, `fetched_at`, `vin`, `vin_last6` and `sessions`). `sessions` is the 20 most recent, newest first, and is excluded from the recorder. New diagnostic `sensor.<car>_charging_history_updated` (when Tesla last answered; `status`, `unplug_read_pending`, `reads_since_start`). The site name is left out when Read location is off.
- Answers: 403 turns the feature off until reload (warning logged once, entities unavailable), 412 does the same, 429 backs off for `Retry-After` (1 minute to 24 hours, one hour when absent, saved across restarts), 404 means no data (next read in a day), other errors wait an hour.
- README: an example chart card (apexcharts-card plus a tile whose tap opens the details pop-up) and a core-only Markdown fallback.
- **`Retry-After` as an HTTP-date.** The Fleet client only parsed all-digit values, so a date fell back to the one-hour default. A date is now parsed and turned into seconds from now, clamped to 1 minute .. 24 hours (a date in the past gives 1 minute). Non-ASCII digit strings no longer crash the parser; an unusable value is treated as missing.
- `manifest.json` lists the `vehicles_transport` category (clears the HACS "no categories" warning).
- `docs/HOME-ASSISTANT.md`: removed the outdated "first version, not yet released or field-tested" status line.

Packaging (no code changes):
- **Brand icon.** Added `custom_components/vehicle_fleet/brand/icon.png` (256 x 256) and `brand/icon@2x.png` (512 x 512), rendered from the project's own `assets/logo.svg` (a generic car with signal arcs). Home Assistant 2026.3 and newer shows these local brand images. No Tesla logo or trademark artwork is used.
- **Validation.** New `.github/workflows/validate.yml` runs the HACS action (category `integration`, no ignored checks) and hassfest on every push, pull request, a weekly schedule and manual runs. The existing `ci.yml` is unchanged.
- **Docs.** "Open your Home Assistant instance" HACS badge added to the README and `docs/HOME-ASSISTANT.md`. `docs/HOME-ASSISTANT.md` now opens with a disclaimer that the integration is unofficial and not affiliated with Tesla.

## 0.9.3

Home Assistant fixes and one new flag. No command tools, no wakes. MCP server: `get_vehicle_status` also returns `serviceModePlus` (tool counts unchanged: 32 read-only, 73 with commands on, 77 with both opt-ins).

Home Assistant:
- **One cached read per sleep.** The paid `vehicle_data_cached` read now happens at most once per sleep: on the first poll after the car goes away. The 6-hour repeats are gone. The next read is allowed only after the car has been seen online (a live read) again, and never within an hour of the last one; the marker is saved, so a restart during the same sleep does not read again. A copy that is not newer than the last live read is ignored. Typical cost: 1 to 3 requests a day per car (roughly $0.06 to $0.18 a month at the data rate). The option stays, default on, and is now labelled "One cached read per sleep".
- **Free mode.** With the option off no cached read is made, and `sensor.<car>_data_as_of` and `binary_sensor.<car>_showing_cached_values` still work from the last live data at no cost (`data_source` is `stored`), so a card can say "Asleep, values from X".
- **Service mode.** New `binary_sensor.<car>_service_mode` (from `vehicle_state.service_mode`, with a `service_mode_plus` attribute when the car reports it), filled from live data and from the cached read. Reading it never wakes the car.
- **Unknown fault codes.** A Wall Connector fault code other than 0 and 2 now reads "Unknown fault (code N), check the Tesla app" and turns the fault binary sensor on. Codes 0 and 2 still mean no fault.
- **429 on `charger_live_status`.** The Wall Connector read now honours `Retry-After` (at least 1 minute, at most 24 hours), otherwise waits an hour, instead of asking again on every poll. The back-off is saved and survives a restart. A 403 latch still resets on restart (follow-up: saving it needs a reset when the token is renewed with the energy scope).

## 0.9.2

Home Assistant: cached car data while the car sleeps, and clearer Wall Connector status. MCP server: one new read-only tool (tool counts: 32 read-only, 73 with commands on, 77 with both opt-ins; two fewer each with location off). No command tools, no wakes.

Home Assistant:
- **Cached data while the car sleeps** (new option, on by default). While the car is asleep or offline, Tesla's last known copy (`vehicle_data_cached`, documented 2026-11-11; never wakes the car; no location) is read once after the car goes away and then at most every 6 hours (never within an hour of the last read), instead of leaving values stale. An older copy never replaces newer live values, only the four documented blocks are used, and the last location, route and gear states are kept. `vehicle_data` is still never called while the car is away. The request is billed by Tesla: at most about 4 a day per car (about $0.24 a month at the data rate); see `docs/HOME-ASSISTANT.md`.
- New `sensor.<car>_data_as_of` (when the values shown were measured, with `is_cached`, `data_source`) and `binary_sensor.<car>_showing_cached_values` (on whenever the car is not online), so a card can say "Asleep, showing values from ...".
- **Wall Connector live status** (new option, on by default). `charger_live_status` is read on the energy poll while a connector is plugged in, drawing power or faulted, and at most hourly while all are idle; its answer wins over `live_status` for state, fault, power and VIN, with a field-by-field fallback. New `sensor.<connector>_charger_status` (plain words, for example "Charging at 7.2 kW") and `binary_sensor.<connector>_fault` (problem). Existing entity ids and unique ids are unchanged.
- Fault codes: 0 and 2 now count as "no fault reported" (public captures show 2 on healthy connectors); any other code is shown as "Fault code N". State code 3 now maps to `plugged_not_charging`.
- Options flow: two new switches. The options text explains the cost.

MCP server:
- `get_charger_live_status` (`GET charger_live_status`): Wall Connectors and Wall Boxes in plain words with power, fault and only the last six characters of the VIN. Cached 60 s, needs `energy_device_data`. The cached-vehicle-data read already exists: section reads default to `vehicle_data_cached`, so there is no new tool for it.

## 0.9.1

Follow-up docs and hardening. No new tools and no command-tool changes (tool counts unchanged: 31 read-only, 72 with commands on, 76 with both opt-ins).

- README and the setup skill: a short "Install from the self-hosted marketplace" section for the unofficial Grok Build marketplace (`matthew-rutledge-dev/grokbot-plugins`), used until the official listing lands. The pinned version there can lag behind the latest release.
- Invoice ids must contain at least one letter or digit, so `.` and `..` are rejected before the request URL is built.
- Binary downloads (invoices) enforce the 2 MB cap while streaming, not only from `Content-Length`, so a missing or understated `Content-Length` cannot pull an oversized body into memory.

## 0.9.0

Home Assistant location pack, and five new read-only MCP tools. No command tools, no wakes, no new Home Assistant API calls.

Home Assistant (only while the Read location option is on; unavailable when Tesla does not send the field, and route and gear values are unavailable while the car is not online, so a sleeping car never shows an old trip):
- New `device_tracker.<car>_destination` from the active route's coordinates, with `destination`, `miles_to_arrival` and `minutes_to_arrival` attributes. Its state becomes the zone name when the destination is inside a zone.
- New sensors: `Destination`, `Traffic delay` (min), `Battery on arrival` (%), `Gear` (parked / drive / reverse / neutral) and `Heading` (degrees, with a `compass` attribute).
- The location tracker now has `heading`, `speed` and `gps_as_of` attributes.
- Everything comes from the `drive_state` data the existing poll already reads. With location off none of these entities exist and the coordinator drops the route, heading, gear and GPS-time fields.

MCP server (tool counts: 31 read-only, 72 with commands on, 76 with both opt-ins; two fewer each with location off):
- `get_nearby_charging_sites` (`GET nearby_charging_sites`): a location tool, so it is hidden and refused when `TESLA_FLEET_ENABLE_LOCATION` is off. The car must already be online (it never wakes it), the token needs `vehicle_location`, and site coordinates are coarse unless `precision=precise`.
- `get_charging_history` (`GET dx/charging/history`) and `get_charging_invoice` (`GET dx/charging/invoice/{id}`): public and Supercharger sessions, fees and invoice references; invoice size and hash by default, the PDF as base64 only on request and only up to 600 KB. Account-level cloud reads that never touch the car. They need the `vehicle_charging_cmds` scope (auth helper `url --commands`; commands stay hidden while read-only). Business-fleet `charging_sessions` is not included.
- `get_backup_time_remaining` and `get_tariff_rate` (`GET backup_time_remaining`, `GET tariff_rate`): Powerwall backup hours (42 = no load) and the utility rate plan. Read-only; `time_of_use_settings` is not touched.
- 404, 412, 400 and 408 answers from these endpoints come back with specific codes (for example `nearby_sites_unavailable`, `no_charging_history`, `invoice_not_found`, `site_offline`, `no_gateway`) instead of a generic error; a missing scope gives `missing_location_scope`, `missing_charging_scope` or `missing_energy_scope` with the fix.
- The HTTP layer can download binary bodies (used only for invoices, capped at 2 MB).

## 0.8.10

Follow-up fixes for Wall Connector session energy in the Home Assistant integration. The MCP server is unchanged apart from the version number (tool counts unchanged: 26 read-only, 67 with commands on, 71 with both opt-ins).

- The lifetime-meter baseline is established whenever no baseline exists yet, not only at plug-in. A reported field that first appears mid-session (or after an upgrade with a session already in progress) is not used raw. A meter under 1000 kWh is still treated as a lifetime meter when it is much larger than the energy accumulated so far.
- If a session counter resets in the same poll that shows unplug, `last_session_energy` keeps the energy already accumulated (`max` of that value and `reported - baseline`) instead of becoming 0.
- If a lifetime meter rolls back below the baseline mid-session, the integration re-baselines and keeps the energy accumulated so far, so later increments still add.

## 0.8.9

Adds per-session energy on the Home Assistant Wall Connector entities, so you can chart how much each car used. The MCP server is unchanged apart from the version number (tool counts unchanged: 26 read-only, 67 with commands on, 71 with both opt-ins).

- A `session_energy` sensor (kWh, `energy` device class, `total_increasing`) tracks energy delivered while a VIN is connected and resets at the next plug-in. A `last_session_energy` sensor keeps the completed session total, with the full VIN in a `vin` attribute (states are energy, not the VIN).
- Energy is the trapezoid of `wall_connector_power` between `live_status` polls. If the wall-connector object includes a session energy field (`energy_kwh`, `energy_added_kwh`, `energy_added_wh`, and the same names with `session_` / `wall_connector_` prefixes), that value is used instead. A lifetime-scale reading (1000 kWh or more at plug-in) is treated as a meter and differenced from the plug-in reading.
- Gaps longer than 30 minutes or two scan intervals (for example after Home Assistant was down) are not filled in at the last power, so a long outage is not counted as a continuous charge.
- The `vehicle_fleet_wall_connector_session` unplug event includes `energy_kwh`, `started`, `ended` and `vin` (the car that just left), so Home Assistant can build per-VIN totals and a per-car charging chart. A VIN change also includes the ended session's energy. Session state is persisted in `.storage` (full VIN included). Entity states still show `vin_last6` for vehicle sensors; the full VIN stays in attributes, events and storage.

## 0.8.8

Adds read-only Wall Connector entities to the Home Assistant integration, so you can see which vehicle is on the charger (including a car that is not on the Tesla account). They come from `GET /api/1/energy_sites/{id}/live_status` only: no vehicle endpoints, no wakes, no commands. The MCP server is unchanged apart from the version number (tool counts unchanged: 26 read-only, 67 with commands on, 71 with both opt-ins).

- Energy sites are discovered from `GET /api/1/products`. Each site is polled on the same scan interval as the vehicles (default 15 minutes, minimum 5, which matches Tesla's energy-site rate limit). `live_status` is a billed data call; the products list is unpriced "other", like the vehicle list.
- Per Wall Connector (keyed by `din`): connected vehicle last 6 of the VIN as the state (unknown when unplugged; full VIN in a `vin` attribute), mapped status (`unplugged` = 2, `plugged_not_charging` = 4, `charging` = 1, from public captures; the raw code is kept as an attribute), power (W, shown in kW) and fault state. A "last session vehicle" sensor keeps the last six as the state after unplug (full VIN in a `vin` attribute).
- Fires a `vehicle_fleet_wall_connector_session` event on plug-in, unplug or VIN change, with `din`, `vin`, `vin_last6`, `previous_vin` and timestamps, so Home Assistant can log who charged. There is no documented separate car SID in `live_status`; the VIN is the unique car identifier when the handshake reports it. If Tesla includes a `sid` / `vehicle_id` / `session_id` field, it is passed through as an attribute.
- A missing `wall_connectors` list is treated as empty. A 403 (missing `energy_device_data` scope, or no access to the site) is logged once and does not fail setup or vehicle polling.
- OAuth now requests the `energy_device_data` scope. Existing installs need to sign in again once (and the Fleet API application must have the Energy Product Information scope enabled) or Wall Connector entities will stay empty.

## 0.8.7

Fixes for the Home Assistant command entities. The MCP server is unchanged apart from the version number (tool counts unchanged: 26 read-only, 67 with commands on, 71 with both opt-ins).

- Defrost switch state: the car reports `defrost_mode` 0 (off), 1 (normal) or 2 (max). The switch sends max defrost (`set_preconditioning_max`), so it now shows on only for 2. Before, any non-zero value (including normal defrost, 1) showed as on. Commands are unchanged.
- Rear center seat heater: unavailable when vehicle data has no `seat_heater_rear_center` key, even if `rear_seat_heaters` is set. Before, the entity stayed available and showed unknown. Rear left and right are unchanged.
- Tests cover `defrost_mode` 0, 1 and 2, and a payload with the rear-center key missing.

## 0.8.6

Adds the remaining dashboard command entities to the Home Assistant integration, using the plugin's command endpoints and request bodies (`mcp/vehicle-fleet/src/tools/commands.ts`). Keys, platforms, translation keys and units match HA core `tesla_fleet`, so existing cards resolve. All of them exist only with commands enabled and a valid proxy URL. Each one checks the car is already online, never wakes it, and sends one signed POST through the proxy. The MCP server is unchanged apart from the version number (tool counts unchanged: 26 read-only, 67 with commands on, 71 with both opt-ins).

- Number: charge current (`set_charging_amps`, `charging_amps` 1-48, bounded by the car's reported maximum) and charge limit (`set_charge_limit`, `percent` 50-100).
- Switch: defrost (`set_preconditioning_max` with `on`) and steering wheel heater, on/off only (`remote_steering_wheel_heater_request` with `on`). There is no heat-level entity, because the stock proxy has no handler for it.
- Climate: cabin overheat protection, off / cool / fan only (`set_cabin_overheat_protection`). Its level is 30/35/40 °C (`set_cop_temp`). The level number follows the plugin's field-tested rule: 1/2/3 for a car that takes signed commands, 0/1/2 otherwise, decided by one `fleet_status` call. If that can't be told, nothing is sent.
- Select: seven seat heaters, off/low/medium/high (`remote_seat_heater_request`). The body is exactly the plugin's `seatHeaterBody` (both `seat_position`/`seat_heater_level` and `heater`/`level`; seats 0, 1, 2, 4, 5, 7, 8). It is not yet pinned against the current proxy.
- Seat heat above off and steering wheel heat on are refused while climate is off. Climate is never started automatically.
- No-op answers count as success, scoped per command as in the plugin's `NOOP_REASONS_BY_COMMAND`: `already_set` for charge limit and current, and the existing `charge_start` / `charge_stop` reasons. The proxy's "car could not execute command:" prefix is stripped first.
- Not added on purpose: fart / boombox (the stock proxy cannot send it), keyless driving (not a plugin command), covers, Powerwall.
- Different from core: cabin overheat protection and the rear seat heaters are enabled by default, so dashboard cards resolve. Third-row seats stay disabled by default.

## 0.8.5

Adds a local API usage report to the Home Assistant integration, so you can chart Tesla Fleet API calls, wakes and estimated cost by day. No new API calls, no wakes. The MCP server is unchanged apart from the version number (tool counts unchanged: 26 read-only, 67 with commands on, 71 with both opt-ins).

- Every HTTP response the integration receives from the Fleet API or the command proxy is counted at the single HTTP layer (`api.py`), by Tesla pricing category, mirroring the plugin's `usage.ts`: `data` (vehicle_data), `command` (proxy commands), `wake` (Wake button), `other` (vehicle list, vehicle-state check and region lookup; counted, not priced) and `auth` (OAuth token refresh; not billed). Status below 500 is billable, 500 and above is not billed, and requests with no reply (network error, timeout) are counted separately.
- Home Assistant's OAuth token refresh is counted too, by wrapping the OAuth implementation so each real refresh is one `auth` call. Calls made in the setup flow before the config entry exists (region lookup, first vehicle list, sign-in) are not counted.
- New "Fleet API usage" service device per config entry (calls are account-wide): calls today and this month per category, estimated cost today and this month in USD, each with and without the $10 monthly discount. Counters are `total` sensors with `last_reset` (local midnight for today, UTC month start for this month, as Tesla bills), so long-term statistics and statistics graphs work. Unpriced `other` and `auth` counters are diagnostic.
- Rates are Tesla's published ones from `usage.ts` (500 data calls, 1,000 commands, 50 wakes per $1). It is a local estimate that covers only Home Assistant's own calls; the Tesla developer portal billing page is the source of truth.
- Totals only are stored (`homeassistant.helpers.storage.Store`): no VINs, tokens or URLs. They survive restarts; 13 months are kept.
- Docs: new section in `docs/HOME-ASSISTANT.md` and a usage card in `docs/examples/dashboard.yaml`.
- Existing entities and unique_ids are unchanged; commands stay off by default and fail closed. The device page now lists two devices (the vehicle and the usage service).

## 0.8.4

Home Assistant deprecation follow-ups from the v0.8.3 field install. The MCP server is unchanged apart from the version number (tool counts unchanged: 26 read-only, 67 with commands on, 71 with both opt-ins).

- Command platforms (climate, lock, switch, button) are no longer imported or loaded while commands are off. Previously they were always forwarded and each platform's setup returned immediately, which still imported `climate.py` and logged Home Assistant's climate temperature-property deprecation warnings (removed in 2027.11).
- The climate entity uses the current native temperature API (`native_temperature_unit`, `native_current_temperature`, `native_target_temperature`), matching Home Assistant core's `tesla_fleet`. The old names are kept as aliases so Home Assistant before 2026.11 still works; 2026.11 and later do not warn when both are present.
- The location tracker imports `TrackerEntity` from `homeassistant.components.device_tracker` instead of the deprecated `device_tracker.config_entry` alias (removed in 2027.6).
- Entity unique_ids and name handling are unchanged.

## 0.8.3

Adds read-only Home Assistant entities that were missing from the v0.8.2 migration, built from the `vehicle_data` payload the coordinator already fetches (no new API calls, no wakes). The MCP server is unchanged apart from the version number (tool counts unchanged: 26 read-only, 67 with commands on, 71 with both opt-ins).

- Sensors: charge energy added (kWh), charge rate (speed, miles per hour native, same as HA core), time to full charge (timestamp from remaining minutes, same as HA core), speed (null treated as 0), distance to arrival and time to arrival (unavailable when there is no route). Arrival distance and time are kept even when the location option is off; they do not expose coordinates.
- Binary sensors: dashcam (on when the car reports `Recording`), user present, and charge port door.
- Update entity: installed and latest software versions from `vehicle_state` (read-only; no install action).
- Keys, translation keys and native units mirror HA core's `tesla_fleet`, so entity ids line up with the old ones.


## 0.8.2

Naming only. No behavior changes; tool counts unchanged (26 read-only, 67 with commands on, 71 with both opt-ins).

- The Home Assistant integration's display name is now "Vehicle Fleet" (`manifest.json`, `hacs.json`, docs). The domain stays `vehicle_fleet`, so existing config entries, entity ids and unique_ids are unchanged. The MCP plugin's own name is unchanged.

## 0.8.1

Review follow-ups for the Home Assistant integration from 0.8.0. The MCP server is unchanged apart from the version number (tool counts unchanged: 26 read-only, 67 with commands on, 71 with both opt-ins).

- No full VIN on displays: the device no longer sets a serial number (it showed the full VIN on the device page). The VIN stays only in the device identifier and entity unique_ids.
- Commands fail closed on bad stored options: only a boolean `true` enables commands (a string such as `"false"` no longer does). The stored proxy URL is checked again at setup with the options-flow rules (https, or http on localhost only; no credentials, query or fragment); if it is missing or invalid, the integration runs read-only and logs a warning.
- Poll interval: an unparsable stored value falls back to the 15-minute default and any value is clamped to 5-1440 minutes, instead of failing setup.
- Token refresh errors: connection errors and timeouts (including Home Assistant's OAuth2 token request errors) during a refresh become a setup retry at setup and an update failure while polling, never a raw exception. A 4xx rejection (other than 429) still starts reauth; 429 and 5xx retry.
- A token refresh (which updates the entry data) no longer reloads the entry; only option changes do. Previously each refresh repeated the setup reads.
- Tests for each fix (65 Home Assistant tests in total).

## 0.8.0

First version of the Home Assistant custom integration. The MCP server is unchanged apart from the version number (tool counts unchanged: 26 read-only, 67 with commands on, 71 with both opt-ins).

- New `custom_components/vehicle_fleet/` ("Grok Bot Vehicle Fleet", domain `vehicle_fleet`, `iot_class` `cloud_polling`) and a root `hacs.json`. Python, no shared runtime code with `mcp/vehicle-fleet/`; no third-party Python requirements.
- Sign-in: OAuth2 through Home Assistant's Application credentials (your own client ID and secret), with token refresh by Home Assistant's `OAuth2Session`. Reauth on a rejected token. Region: auto-detect via `/api/1/users/region` (North America, then Europe; the answer is used only if it is a Fleet API host) or pick North America, Europe or China.
- Polling never wakes the car and makes no billed data read while it sleeps: each poll reads the vehicle summary first and calls `vehicle_data` only when the state is `online`. Asleep or offline: last values are kept (and saved across restarts) and a data-age sensor shows their age. Interval 15 minutes by default, 5 minimum. A 429 keeps the last values and honors `Retry-After`. The documented cost figures are estimates.
- Entities: sensors (battery level and range, charging state, charge limit, charger power, inside and outside temperature, odometer, tire pressures, vehicle state, data age), binary sensors (status, charge cable, Sentry, doors, frunk, trunk, windows) and a location tracker (on by default; opt out in the options). Keys, translation keys and native units mirror HA core's `tesla_fleet`.
- Read-only by default and fails closed: lock, climate, switch (Sentry, charging) and button (Wake, flash, honk, HomeLink) entities exist only after commands are enabled in the options with a command proxy URL; the API client also refuses commands while read-only. Signed commands go only to the configured `tesla-http-proxy` (optional CA file); every command first checks the car is online and never wakes it. Wake is a button only. HomeLink makes one live read for the car's coordinates and the HomeLink-nearby flag before sending. No remote start, automations, blueprints or geofence actions.
- Tests (`tests/ha/`, pytest-homeassistant-custom-component): config and options flow, token refresh and reauth, asleep/online gating (no `vehicle_data` call while asleep), location opt-out, rate limiting, read-only gating, and commands through a mocked proxy. CI runs them plus `hassfest` and HACS validation; the manifest version check now includes the integration's `manifest.json`.
- Docs: README section, `docs/HOME-ASSISTANT.md`, `docs/HA-MIGRATION.md` and `docs/examples/dashboard.yaml` (placeholder entities only).

## 0.7.5

Review follow-ups from 0.7.4. No new tools; tool counts unchanged (26 read-only, 67 with commands on, 71 with both opt-ins).

- Off-grid deadline clock: the 55 s budget is computed and checked with `FleetClient.clock()`, which defaults to a monotonic clock (`performance.now`) instead of `Date.now`. `TokenManager` uses the same clock (refresh caps and in-memory expiry), so a wall-clock wait cannot shrink a budget that a test or injected clock is counting separately. Tests inject it via `fleetOptions.now` or `now`. Stored `refresh_issued_at` is still a wall-clock ISO timestamp. Timeouts passed to `AbortSignal.timeout` are floored to integers, because a monotonic clock is fractional.
- An already in-flight token refresh is now capped to this caller's timeout; the in-flight refresh itself is not cancelled. The token-store lock wait is also capped to that same timeout, and any time left after the lock is acquired is what the refresh HTTP request may use.
- Other `call()` paths (vehicle list and state, live and cached vehicle data, ownership reads, energy live/history reads, wake, vehicle commands, and signed commands) accept an optional `deadline` and pass it through. Existing callers that omit it are unchanged.
- Tests: a confirmed off-grid reserve call whose token refresh uses up the budget returns `budget_exhausted` and sends no command POST.

## 0.7.4

Fix for the off-grid reserve time budget. No new tools; tool counts unchanged (26 read-only, 67 with commands on, 71 with both opt-ins).

- `set_off_grid_vehicle_charging_reserve`: the 55 s budget now covers token refresh and the one 401 retry, not only the site lookup, pre-read, send and read-back HTTP timeouts. Those extra steps used to sit outside the cap (a refresh uses the default 15 s HTTP timeout, and a 401 retry starts a second refresh plus a second full request timeout), so a confirmed call could run past a 60 s MCP client timeout. Each of those steps is now capped to the time left; if a refresh leaves no room to start the send, nothing is sent (`budget_exhausted`); if a 401 leaves no time for a retry, the original 401 is returned and the request is not repeated. Read-back still stops early with `pending` / `readBackReason: "time_budget"` when the budget is spent. Never resent.

## 0.7.3

Review follow-ups from 0.7.2. No new tools; tool counts unchanged (26 read-only, 67 with commands on, 71 with both opt-ins).

- `set_off_grid_vehicle_charging_reserve` time budget: the 0.7.2 read-back (up to 3 reads, 5 s apart) could, in the worst case, run past a 60 s MCP client timeout. A confirmed live call now has a 55 s budget for the site lookup, pre-read, send and read-back. The pre-read is capped at 10 s and must leave room for the 30 s send; if the steps before the send already used too much time, nothing is sent (`budget_exhausted`). Each read-back read is capped at 5 s, and a read is only started if it (with its 5 s pause) fits in what is left; otherwise the read-back stops and reports `pending` with `readBackReason: "time_budget"`. Never resent.
- Read-back values: only a finite number counts. A string, `NaN`, `Infinity` (e.g. `1e999` in the JSON), an array or an object is never echoed and counts as a failed read, so it can be neither `confirmed` nor `mismatch`; if every read failed or was unusable, the result is `unavailable`.
- Tests: the proxied vehicle-command path clears cached vehicle data in its `finally` on success, a car refusal, an HTTP 500 and a dropped connection (the REST-only path was already covered).
- `remote_boombox` evidence (docs): `fart` (sound id 0) was verified live on 2026-10-30 with the owner outside the parked car and the phone key inside: accepted and heard outside the car. In the same session the car refused `locate_ping` (robotaxi mode only). No vehicle identifiers recorded.

## 0.7.2

Field-test follow-ups and review fixes from 0.7.1. No new tools; tool counts unchanged (26 read-only, 67 with commands on, 71 with both opt-ins).

- `set_off_grid_vehicle_charging_reserve` read-back: in a field test the Powerwall accepted an in-range change, but a read made right after still showed the old value (the restore read back fine). After Tesla accepts, the tool now re-reads `site_info` up to 3 times about 5 s apart (roughly 15 s, at most 3 extra billed reads, stopping early) and adds `readBack`: `confirmed` (the site reports the requested value), `pending` (accepted, but the site still reports the previous value, or no value, after the last read: reported as accepted-not-yet-visible, not as a failure), `mismatch` (a third value; only when the pre-read gave `previous`) or `unavailable` (every read-back failed), plus `readBackValue`, `readBackReads` and a `readBackMessage` when not confirmed. Nothing is ever resent. No read-back after a rejection, a `noop`, a preview or `TESLA_FLEET_DRY_RUN`. The preview's `estimatedBillableCalls` lists the extra reads.
- Errors: URLs are now stripped from Tesla's nested energy message (`invalid_value`) and from the 404 / 412 / 422 fallback messages (`not_found`, `precondition_failed`, `invalid_resource`), not only from unknown 4xx text.
- `invalid_command` no longer says "the command proxy" (the same reply text can come from the Fleet API REST endpoint); the message names both possible sources.
- Vehicle commands (REST-only `navigation_request` and proxied ones) clear cached vehicle data in a `finally`, so a failed or timed-out send that may still have reached the car never leaves the pre-send data cached.
- Tests: `share_navigation` with no proxy configured is still refused when the virtual key is unpaired (`virtual_key_missing`) or the car is asleep or offline (`vehicle_not_online`, no wake), with nothing sent.
- `remote_boombox` docs (tool description, skills, README, docs): `fart` is field-tested (accepted and heard outside the car). Owner cars refuse `locate_ping` with "locate ping only allowed in robotaxi mode under 10 mph" even with the owner outside the parked car and the phone key inside. The refusal is matched as a case-insensitive phrase anywhere in the car's reason, not an exact string; a test covers different surrounding wording.
- BACKLOG: 0.7.1 field-test results recorded (navigation by address shown on screen, boombox `fart`, valet on/off, HomeLink and media confirmed, off-grid reserve change and restore accepted with read-back lag).

## 0.7.1

Field-test fixes. No new tools; tool counts unchanged (26 read-only, 67 with commands on, 71 with both opt-ins).

- `share_navigation` (address or `lat`/`lon`) now posts `navigation_request` straight to the Fleet API REST endpoint (unsigned, no proxy dispatcher, no proxy needed). `tesla-http-proxy` marks it REST-only (`pkg/proxy/command.go` returns `ErrCommandUseRESTAPI`, "command requires using the REST API", for the sharing endpoints); in a field test a proxy build answered with that error and also forwarded the request, so the reply was the error JSON followed by the forwarded gzip bytes. `REST_ONLY_COMMANDS` lists only `navigation_request` (the proxy's other REST-only commands, managed charging, are not tools here). Previews and dry-runs show `<fleet base>` and a `transport` note. Every other vehicle command still goes through the proxy.
- Error bodies that are not plain JSON: a leading JSON object is used and appended data is dropped (`trailingData: true`); otherwise only printable text is kept. No raw binary reaches a tool result. New codes: `rest_required` (the proxy's "command requires using the REST API"; the hint says the request may still have reached the car, so check before resending) and `invalid_command` (proxy "invalid command" / "command not implemented" / "unknown command").
- Tesla energy rejections shaped `<internal url> => {Message: "...", Status: 400}` now come back as `invalid_value` with Tesla's message and no internal URL. Unknown 4xx error text no longer becomes the error code and has URLs removed.
- `set_off_grid_vehicle_charging_reserve` accepts a whole percent 10-95 and refuses anything else before any network call. Source: Tesla's Powerwall 3 Device Setup Guide (Frequency-Based Load Shed, "the same setting" as the app's vehicle-charging threshold, "between 10% and 95%"); a field test send of 96 was rejected with HTTP 400 "Invalid off grid vehicle charging reserve values". Tesla documents no step size.
- `remote_boombox`: the car's refusal "RemoteBoombox locate ping only allowed in robotaxi mode under 10 mph" (field test here; also reported in teslamotors/vehicle-command#266) now returns code `locate_ping_robotaxi_only` with a hint to ask before trying `fart`, and the description states the limit. `fart` (id 0, empty `BoomboxAction`, same bytes as the Go and Python implementations reported working) is not field-tested here. No unsigned REST fallback was added: the Fleet API answers `remote_boombox` with 403 on cars that require signed commands (#242, #266) and the stock proxy has no handler.
- BACKLOG: 0.6.x field-test results recorded (COP level mapping, climate keeper, auto seat climate, window vent/close, volume verified by read-back; HomeLink and media skip/toggle sent, visual result pending; valet still to test).

## 0.7.0

One new energy command, a skipped vehicle command with the reasons, and review follow-ups from 0.6.2.

- New `set_off_grid_vehicle_charging_reserve` (`POST /api/1/energy_sites/{id}/off_grid_vehicle_charging_reserve`, body `{"off_grid_vehicle_charging_reserve_percent": <int>}`, scope `energy_cmds`, sent directly to the Fleet API like the other energy commands). Body and type checked against Tesla's Fleet API docs (integer, example 20; the docs give no range, so the tool accepts a whole percent 0-100 and refuses floats, strings, booleans, null and anything out of range). Same gates as the other energy commands: hidden and refused unless `TESLA_FLEET_READ_ONLY` is explicitly off (fails closed), preview without `confirm`, `user_request` required with `confirm=true`, `TESLA_FLEET_DRY_RUN` honoured, never retried. A confirmed live send first makes one fresh `site_info` read (bypassing the cache): `off_grid_vehicle_charging_reserve_supported: false` is refused (`not_supported`), a value already equal to the request returns `noop: true` with nothing sent, otherwise the result carries `previous`; a failed read or an absent value sends anyway with `precheck: "unavailable"` and `precheckReason` (`read_failed` or `value_absent`), except a read failing with `login_required` / `no_refresh_token`, which returns that error with nothing sent. Not field-tested yet.
- `get_energy_site_info` now passes through `off_grid_vehicle_charging_reserve_percent` when the site returns it (Tesla's documented example shows only `components.off_grid_vehicle_charging_reserve_supported`, which was already shown).
- Not added: steering wheel heat level (`remote_steering_wheel_heat_level_request`). Tesla's docs list it with `level` 0 = off, 1 = low, 3 = high; the stock `tesla-http-proxy` has no handler (falls through to `invalid_command`), and Tesla's published protos have no action for it, only the `StwHeatLevel` state enum (0 unknown, 1 off, 2 low, 3 high), which numbers the levels differently from the docs. Nothing verifiable to sign, so recorded in BACKLOG. `set_steering_wheel_heater` stays on/off; no climate default or warm-up step changed.
- Energy command cache invalidation now deletes the site's exact `site_info` / `live_status` keys instead of a prefix (a prefix could also drop another site whose id starts with the same digits), and does so in a `finally`, so after a 5xx, timeout or dropped connection (`state_unknown`) a read-back with `get_energy_site_info` / `get_energy_live_status` reaches the network instead of serving the value cached before the send.
- Docs: the location filter deliberately drops ordinary words containing a long location stem, such as `relocation`, `dislocation` and `colocation` (safe default; only `allocation` is kept).
- Changelog: headings for 0.6.0 and older no longer say unreleased.
- Tool counts: 26 read-only, 67 with commands on, 71 with both opt-ins.

## 0.6.2

Review follow-ups from 0.6.1 and a docs pointer. No new commands; tool counts unchanged.

- Location filtering for undocumented records (`get_wall_connector_charge_history` sessions): trailing digits are stripped from each key word (`lat1`, `lon2`, `longitude2`), run-together pairs (`latlng`, `latlon`, `lnglat`, `lonlat`) are location words, and each word is also checked for the long stems `latitude`, `longitude`, `location` and `coordinate` as substrings (`homelatitude`, `sitelocation`, `gpscoordinates`). Short stems (`lat`, `lon`, `lng`, `geo`) are still matched only as whole words, so `translation`, `platform`, `salon`, `flatness` and `latency_ms` are kept; `allocation` is kept explicitly.
- Docs: the event-bridge section (README, `docs/TELEMETRY-FIELDS.md`, setup skill) now names `grok-bot-universal-bridge`'s Tesla adapter as the reference event bridge; any compatible bridge still works, and the plugin still neither ships nor starts it.
- Changelog: the 0.6.1 heading no longer says unreleased.

## 0.6.1

Review follow-ups from 0.6.0 and a navigation check. No new commands; tool counts unchanged.

- Navigation research: `navigation_sc_request` (Supercharger by id) and `navigation_waypoints_request` (multi-stop) are **not added**. Tesla's Fleet API docs list them without request parameters, the stock `tesla-http-proxy` has no handler for either (`invalid_command`, like `navigation_gps_request`), and Tesla's published protos have no action for them; the only signed encodings are unverified third-party reverse engineering. Reasons recorded in BACKLOG, README and skills. `share_navigation` stays one destination per send.
- Valet PIN redaction: only a well-formed 4-digit `TESLA_FLEET_VALET_PIN` is registered as a short secret. A malformed value (never sent anyway) no longer masks unrelated numbers in other tools' replies.
- Valet arguments: `code`, `secret`, `valet_code`, `valet_secret` and `valet_passcode` (any case or separator, e.g. `Valet-Code`, `valetCode`) are now refused like `pin`/`password`, not ignored.
- Docs: a valid PIN such as `2000` also masks ordinary numbers equal to it (for example `remote_boombox` sound id 2000) in command results and errors.
- Location filtering for undocumented records (`get_wall_connector_charge_history` sessions): keys are split on separators and camelCase, so `coords`, `homeLatitude`, `homeLongitude`, `HomeLat`, `gpsLng`, `geoLocation` and similar are dropped at every depth, alongside the snake_case names already covered.

## 0.6.0

More commands and reads. Every new command is hidden unless `TESLA_FLEET_READ_ONLY` is explicitly off (fails closed), previews without `confirm`, needs `user_request` with `confirm=true`, honours `TESLA_FLEET_DRY_RUN`, never wakes the car and is never retried. Request bodies follow the parameter names and enums the stock `tesla-http-proxy` reads (`pkg/proxy/command.go`); new read field names follow Tesla's Fleet Telemetry field list (`vehicle_data` equivalents).

- Fix: `share_navigation` with `lat`/`lon` now goes through `navigation_request` as `lat,lon` text. It used to post to `navigation_gps_request`, which the stock proxy has no handler for (`invalid_command`); `order` is no longer sent. Coordinates are never echoed. `destination` and `lat`/`lon` together are refused. The `lat,lon` share text is not field-tested yet.
- `trigger_homelink`: one live read first; sent only when the car reports `homelink_nearby` (`homelink_not_nearby` / `homelink_state_unknown` otherwise). `lat`/`lon` optional; omitted = the car's live location (needs location on). For a person asking right now only; the description, skills and guide forbid automation.
- `window_control` (`vent`/`close`, explicit `vin`): `vent` only when a live read shows Park (`shift_state` `P`, or `shift_state` explicitly null with `speed` 0 or null); anything else (missing, empty or null `drive_state` or reply, no `shift_state`, null gear without a speed field, a failed read) is refused with `gear_unknown`; a gear other than P, or null gear while moving, is `not_parked`.
- Media: `media_toggle_playback`, `media_next_track`, `media_prev_track`, `media_next_fav`, `media_prev_fav`, `media_volume_up`, `media_volume_down`, `adjust_volume` (0-10; out of range refused, not clamped).
- Climate: `set_cop_temp` (`low`/`medium`/`high` = 30/35/40 °C). Tesla's docs number them 0/1/2, but the stock proxy passes the value straight into the protocol enum (0 = unspecified, 1-3 = low-high), so the tool sends 1-3 when `fleet_status` says the car needs signed commands and 0-2 otherwise; if unknown it refuses with `cop_mapping_unknown`. `set_climate_keeper_mode` (`off`/`on`/`dog`/`camp`), `set_auto_seat_climate` (`remote_auto_seat_climate_request`, driver/passenger).
- Valet (opt-in, new `TESLA_FLEET_ENABLE_VALET`, off by default): `set_valet_mode` on/off and `reset_valet_pin`, explicit `vin`. The PIN comes only from new `TESLA_FLEET_VALET_PIN` (4 digits), read at send time; it is never a tool argument (`pin`/`password`-like argument names are refused, case- and separator-insensitive) and never logged, echoed or shown in a preview. It is on the server's redaction list: every command result and error body is scrubbed (digit-bounded matches, numbers and keys), so a proxy 400 body or `result:false` reason that echoes the request cannot leak it; stderr logging is scrubbed too. Off and reset send no PIN.
- Experimental signed extras (opt-in, new `TESLA_FLEET_ENABLE_EXPERIMENTAL_COMMANDS`, off by default): `dashcam_save_clip` (action 47) and `remote_boombox` (action 64, `fart` = 0 or `locate_ping` = 2000 only). Same key, audit log and gates as `play_video_on_screen`, whose code path is unchanged.
- Reads: `get_security_status` (also snapshot section `security`, now the default six sections): Valet Mode and PIN-needed, Speed Limit Mode, HomeLink nearby; never a PIN. `get_media_state` and `get_schedules` (charge and preconditioning schedules; schedule locations dropped), live only. `get_climate` adds steering wheel heat level and auto, auto seat climate, rear seat heaters and COP activation temperature; `get_battery_charge` adds `charge_current_request_max`, scheduled-charging pending and preconditioning. `get_wall_connector_charge_history` (`telemetry_history?kind=charge`, up to 31 days; session fields are undocumented, so passed through with location-like keys dropped at every depth).
- `describe_boundary` shows the valet block (enabled, PIN configured: yes/no only) and whether the experimental extras are on.
- Not added: auto steering wheel heat (`remote_auto_steering_wheel_heat_climate_request` has no stock proxy handler and no action in Tesla's published protos; its state is readable). Out of scope: guest mode, Speed Limit Mode changes, PIN to Drive, remote start, seat cooler, schedule writes, Teslemetry-only extras.
- Windows key ACL check (review nits from 0.5.1): `icacls` runs asynchronously (no 5 s stall of a preview) from `%SystemRoot%\System32` by full path; the PowerShell example uses `${env:USERNAME}`. The 0.5.1 changelog heading was already corrected.
- Tool counts: 26 read-only, 66 with commands on, 70 with both opt-ins (one fewer each with location off, and one fewer each with NHTSA disabled).

## 0.5.1

Field results for `play_video_on_screen` and small fixes.

- `play_video_on_screen` gets the MCP title "Open URL on car screen (experimental)"; the tool name is unchanged. Its description now says what the car was seen to do: video sites open in the player without auto-play, other https pages open in the car's web browser, the first send tends to come to the front while later ones may load silently, some sites are accepted but never shown, and local http/IP addresses are refused by design.
- Docs: `docs/EXPERIMENTAL-SIGNED-COMMANDS.md` adds generic field results (firmware 2026.38.x: action 57 accepted, a video site and a general web page opened, a home-automation remote URL accepted but not shown; action 47 dashcam save confirmed by a manual-save entry) and narrows the "not verified" list.
- Windows: previews add a non-fatal `commandKeyWarning` when `icacls` shows Everyone, Users or Authenticated Users (or their SIDs) with read, write or full rights on `TESLA_FLEET_COMMAND_KEY_FILE`. POSIX checks are unchanged (still enforced).
- VIN placeholder in docs, schema and tests is now 17 characters (`5YJ0000000EXAMPLE`).
- Dependencies: `@types/node` 26.6.6.

## 0.5.0

Experimental `play_video_on_screen`.

- New EXPERIMENTAL command `play_video_on_screen` (hidden unless read-only is off): asks the car to open a video URL on its screen via CarServer `videoRequestAction` (field 57, community-documented, unverified on live vehicles). Dry-run without `confirm`; `confirm=true` needs `user_request`; honours `TESLA_FLEET_DRY_RUN`; vehicle must be online (no auto-wake) and the key paired; never retried.
- URL checks before anything else: `https` only, no credentials, no IP literals, no `localhost` / single-label / private or special-use names, no whitespace, max 2048 characters. New `TESLA_FLEET_VIDEO_HOST_ALLOWLIST` (exact hosts or `*.domain`); any other host, or every host when the list is unset, also needs `allow_unlisted_host=true`. Non-default ports only when an allowlist entry names them (`host:port`). The normalised URL is also capped at 2048 characters. Documented limit: names resolving to private addresses and look-alike characters are not detected, hence the explicit approval for unlisted hosts.
- New self-contained signed_command helper (`src/signed/`): Vehicle Command Protocol handshake (session info HMAC-verified), HMAC-SHA256 personalized command authentication, AES-GCM ack decryption, sent to Fleet API `/api/1/vehicles/{vin}/signed_command` (not the proxy, which cannot encode this action). Needs the virtual-key private key on the same host: new `TESLA_FLEET_COMMAND_KEY_FILE`, which must be `chmod 600` and owned by the server's user on POSIX (`command_key_insecure_permissions` otherwise); previews only stat it. Unencrypted replies are reported as unverified; an unusable 200 reply to the command is `state_unknown`. Checked against `vehicle-command`'s protocol.md examples and byte for byte against its Go implementation. 2 billed command requests per call.
- New audit log for experimental signed commands, `TESLA_FLEET_AUDIT_LOG` (default `audit.jsonl` next to the token store, `0600`): refused / dry_run / attempt / result / failure, with the full VIN of a car confirmed on the account (new `TESLA_FLEET_AUDIT_FULL_VIN`, default on; off = last 6; an unconfirmed caller-supplied VIN = last 4) and the URL host + keyed path hash only (HMAC with a per-install salt in `<log>.salt`). Existing log files and folders are tightened to `0600`/`0700`. Writability is checked before the billable pre-checks; a command is not sent if its audit line cannot be written.
- `describe_boundary` shows an `experimental` block (key configured, allowlist size, audit on). Docs: `docs/EXPERIMENTAL-SIGNED-COMMANDS.md`.
- Tool counts: 22 read-only, 49 with commands on (one fewer each with location off, and one fewer each with NHTSA disabled).

## 0.4.0

Ownership reads. All read-only, no confirm, never wake the car; nothing is hidden or unlocked by them, and the read-only switch still fails closed.

- `get_vehicle_status` (and snapshot section `status`): firmware version, a pending or in-progress software update (`status`, `version`, `download_perc`, `install_perc`, `expected_duration_sec`, `scheduled_time_ms`, plus `pending`), odometer in mi and km, service mode. From `vehicle_state`, cached by default. `get_vehicle_snapshot` now defaults to all five sections.
- `get_tires` adds `recommendedPsi` and `psiBelowRecommended` per tire when the car reports a recommended cold pressure.
- `get_recent_alerts` (`recent_alerts`), `get_release_notes` (`release_notes`; image links left out), `get_service_status` (`service_data`: service status, estimated completion, visit number) and `get_warranty` (`dx/warranty/details`: active, upcoming, expired). One billable data call each, cached in memory 5 min to 6 h, rate-limited like other data reads.
- `get_recalls`: the Fleet API has no recalls endpoint, so this reads the public NHTSA recalls API by make, model and model year decoded from the VIN locally. Neither the VIN nor the token is sent to NHTSA, and the call is not counted as Fleet API usage. Covers the model year, not the exact car. An undecodable VIN is refused before any call unless `model` and `model_year` are passed.
- `get_recalls` hardening: the `model` argument is checked in the handler against the five Tesla models (case-insensitive) and anything else, such as free text or a VIN, is refused with `invalid_arguments` before any network call. VIN decoding now requires a Tesla manufacturer code (`5YJ`, `7SA`, `7G2`, `LRW`, `XP7`, `SFZ`). A local NHTSA limiter (one request per 5 s, 20 per rolling hour, on top of the 6 h cache) refuses with `rate_limited_locally` and sends nothing.
- New `TESLA_FLEET_DISABLE_NHTSA`: `1`/`true`/`yes`/`on` (or an unrecognised value, with a warning) hides and refuses `get_recalls`, so nothing is sent to NHTSA. `describe_boundary` shows `nhtsaRecallsEnabled`.
- `get_tires`: `psiBelowRecommended` is clamped at 0 (a tire at or above the recommended pressure reads 0, never negative).
- `get_service_status`: `otherKeys` lists up to 20 names of other fields Tesla returned (names only, never values); documented.
- HTTP: `Content-Type` is sent only with a request body (bodiless GETs, including NHTSA, no longer send it).
- Docs: `docs/TELEMETRY-FIELDS.md` lists the Fleet Telemetry fields and intervals the separate event bridge needs for ownership events, what Tesla does not expose, the `alert_types` caveat and an example `fleet_telemetry_config` body (placeholders; reference only, not pushed). README endpoint table adds NHTSA.
- Tool counts: 22 read-only, 48 with commands on (one fewer each with location off, and one fewer each with NHTSA disabled).

## 0.3.3

- New, opt-in and **off by default**: `TESLA_FLEET_ACCESS_TOKEN_EXPORT_FILE`. When set to an absolute path, the MCP server (not the auth helper) refreshes once at startup and then about 10 minutes before each access-token expiry, and writes the raw token string there each time (no newline, no JSON, never the refresh token), atomically (temp `0600` + fsync + rename), with a missing parent directory created `0700`. The keep-fresh loop shares the server's single-flight refresh, store lock and auth rate limit, backs off 1/5/15 min on failure, stops on `login_required` (file left as is), and its timer is unref'd. The file stays fresh only while the server runs; after it stops the token expires within about 8 h.
- Collision guard: a relative path (on Windows, anything but a drive-letter or UNC path), or one that resolves (symlinks followed; case-insensitive on Windows and macOS) to or inside the token store, its lock file or `usage.json`, or an existing target with the same device + inode, is refused with a warning, and the server keeps serving. Re-checked before every write. One safe warning if the parent directory is group- or world-writable. A failed write warns once and continues. The token and path are never logged or returned; `describe_boundary` shows `accessTokenExport: on/off`. Windows: best effort, no ACLs set.
- Docs: a loud warning that the exported token carries all granted scopes (vehicle data, full-precision location regardless of the location settings, and `vehicle_cmds` / `energy_cmds` if granted; energy commands need no proxy signing), not to use `/tmp` or shared or synced folders, and to prefer a separate read-only sign-in for read-only consumers.

## 0.3.2

- Fix: no-op command reasons wrapped by tesla-http-proxy ("car could not execute command: already_set") are now recognised, so e.g. setting the charge limit to its current value reports `noChange` instead of a rejection. Reasons are normalised (prefix stripped, trimmed, lower-cased); the original text is kept in `rawReason`. The `vcsec could not execute command:` prefix is deliberately not stripped (stays a rejection).
- No-op reasons are now scoped to their command: `already_set` (set_charge_limit, set_charging_amps), `is_charging` / `complete` / `requested` (charge_start), `not_charging` (charge_stop), `already_started` (charge_standard, charge_max_range), `already closed` (charge_port_door_close). Any other reason is a rejection. `disconnected` and `no_power` are no longer treated as no-ops: charge_start now reports them as rejections with friendly text.
- Energy command TLS / connection failures name the Fleet API (`fleet_api_tls_error`, `fleet_api_unreachable`) and no longer point at the proxy CA variable.
- Docs: full generic `tesla-http-proxy` walkthrough in the setup skill (pinned official image or release build, run as the uid:gid owning the key files, self-signed CA and SAN, loopback/LAN-only binding, health check, dry-run then fleet_status then flash_lights), and a README pointer noting the proxy has no client authentication.

## 0.3.1

- **Location is on by default** (the server runs for its owner). `get_location` is listed unless `TESLA_FLEET_ENABLE_LOCATION` is `0`/`false`/`no`/`off`; an unrecognised value turns location off with a warning. Coarse (~1 km) stays the default; new `TESLA_FLEET_DEFAULT_LOCATION_PRECISION` (`coarse`/`precise`). An invalid `precision` argument is refused before any network call (no token refresh or vehicle lookup).
- `get_location` reports `missing_location_scope` with the fix when the token lacks `vehicle_location`.
- Auth helper: `vehicle_location` is now in the default scopes; `url --no-location` / `TESLA_AUTH_LOCATION=0` drops it. Turning location off on the server does not remove the scope from an existing token.
- Energy commands: success is `{}` (seen live), `{response: {}}`, an empty (0-byte or whitespace-only) body, `{code: 201}` or another plain result object. Results include a debug-safe `rawShape` (shape only, no values). An `error` key, `result: false` (reason surfaced) or code 400+ is `rejected` (`sent: true`); a null, string or other non-object body is `state_unknown`. No retries.
- `wake_vehicle` dry-run masks the VIN; `describe_boundary` text updated for location on by default. Docs: energy commands are unsigned and need no command proxy (verified live).
- `TESLA_FLEET_PROXY_CA_FILE` is accepted as an alias for `TESLA_COMMAND_PROXY_CA_CERT` (used only when the primary name is unset).
- Tool counts: 16 read-only, 42 with commands on (one fewer each with location off).

## 0.3.0

Command tools. Still read-only by default; every command stays hidden and refused unless `TESLA_FLEET_READ_ONLY` is explicitly off.

- New vehicle commands: `set_seat_heater`, `set_steering_wheel_heater`, `set_cabin_overheat_protection`, `set_defrost_max`, `set_sentry_mode`, `flash_lights`, `honk_horn`, `set_charging_amps`, `charge_port_door_open`, `charge_port_door_close`.
- `climate_warm_up` preset: climate on plus setpoints, and seat / steering wheel heat and max defrost when the cached outside temperature is cold. Defaults are configurable with `TESLA_FLEET_DEFAULT_CLIMATE_TEMP_C`, `TESLA_FLEET_DEFAULT_SEAT_HEAT_LEVEL`, `TESLA_FLEET_DEFAULT_HEATED_SEATS`, `TESLA_FLEET_COLD_OUTSIDE_BELOW_C`, `TESLA_FLEET_DEFROST_OUTSIDE_BELOW_C` and `TESLA_FLEET_STEERING_WHEEL_HEAT_WHEN_COLD`.
- Energy-site commands: `set_backup_reserve`, `set_operation_mode`, `set_storm_mode`, `set_grid_import_export` (scope `energy_cmds`; sent directly to the Fleet API).
- `TESLA_FLEET_DRY_RUN=1`: confirmed commands are validated and return the exact request without sending it (VIN masked, navigation destination not echoed). Fails closed: unrecognised values turn dry-run on with a warning.
- Command outcome is `state_unknown` (`sent: "unknown"`, no retry) for timeouts, 408, 5xx and connection errors after the request started; pre-connect failures stay `sent: false`. Multi-step presets report `sent: "partial"` when some steps ran.
- Clearer command errors: `proxy_unreachable` and `proxy_tls_error` (not sent), and `missing_scope` names the scope and the auth-helper flag to add.
- Auth helper: opt-in `--commands` / `TESLA_AUTH_COMMANDS` (vehicle_cmds, vehicle_charging_cmds) and `--energy-commands` / `TESLA_AUTH_ENERGY_COMMANDS` (energy_cmds); unknown flags are rejected. Default scopes unchanged.
- `describe_boundary` shows the dry-run mode and climate defaults.
- Tests for every command's request shape, confirm/read-only/dry-run gates, parameter validation before any network call, proxy failures, scope hints and redaction.

## 0.2.2

- CI also runs on Node 22.19.0 (the exact `engines` minimum) next to latest 22 and 24, on ubuntu and windows.
- Bootstrap scripts warn (without failing) when Node is older than 22.19.
- `not_configured` and `proxy_not_configured` messages mention the `TESLA_FLEET_*` aliases.
- README: why `@types/node` stays at latest.

## 0.2.1

Dependency updates.

- undici 8, TypeScript 7, @types/node 26.
- Node.js 22.19 or newer is now required (`engines` `>=22.19`; undici 8 needs it).
- README: dependency policy (latest versions, majors when CI passes, pins only with a stated reason, bump `engines` with dependencies).

## 0.2.0

Energy-site reads (Powerwall / solar; Wall Connector via site live status). Read-only; no energy commands.

- New read tools: `list_energy_sites` (`GET /api/1/products`, vehicles filtered out, gateway ids dropped), `get_energy_live_status` (power flows, battery %, grid/island status, storm watch, plus `wall_connectors` state and power; cached 60 s), `get_energy_site_info` (backup reserve, operation mode, storm watch, export rule, battery count, nameplate; address and tariff fields are not returned; cached 10 min) and `get_energy_history` (`calendar_history`, `kind=energy` totals or `kind=backup` events; bounded ranges per period; validated before any call; cached 5 min).
- Site resolution: explicit `energy_site_id` > `TESLA_DEFAULT_ENERGY_SITE_ID` > the only site; the product list is reused for 5 minutes.
- `percentage_charged` is rounded to one decimal; live status includes a power sign note.
- Only scope-related 403s map to `missing_scope` (energy calls: `missing_energy_scope` with the re-consent hint); other 403s stay a generic `forbidden`.
- `energy_site_id` must be a string of digits; numbers are refused, and an unsafe numeric id from the API is refused instead of rounded.
- Auth helper: `url --energy` or `TESLA_AUTH_ENERGY=1` adds the `energy_device_data` scope. The default scopes are unchanged.
- Energy reads are counted as `data` in `get_api_usage`.
- Tool counts: 15 read-only (11 vehicle + 4 energy), 26 with commands on.
- Manifests, MCP configs, README, skills and troubleshooting reference updated.

## 0.1.2

Fixes from the first read-only live test.

- VIN resolution reuses the vehicle list for 5 minutes instead of listing vehicles again on every read (saves one billable call per tool call when no default VIN is set). `list_vehicles` still fetches a fresh list.
- `TESLA_FLEET_CLIENT_ID`, `TESLA_FLEET_CLIENT_SECRET` and `TESLA_FLEET_PROXY_URL` are accepted as aliases (server and auth helper); the primary `TESLA_*` name wins. Both MCP configs pass the aliases through.
- `api_status` returns Tesla's plain-text status body (`ok`) instead of a `non_json_response` error object. Plain-text success bodies are kept as text; error bodies keep the structured shape.
- `get_closures` reports `windowsOpen` as unknown when the data source has no window fields (cached data often omits them) instead of an empty object.
- Docs: PowerShell env loaders should run under PowerShell 7 (`pwsh`).

## 0.1.1

Review fixes.

- Node.js 22 or newer is now required (`engines` `>=22`); Node 20 is end of life.
- CI runs on Node 22 and 24 (ubuntu + windows), with workflow concurrency (cancel in progress) and a 15-minute job timeout.
- Broader token redaction: error output and startup stderr also redact the stored, spent and rotated refresh tokens and the in-memory access token, not only the `TESLA_REFRESH_TOKEN` seed.
- Bootstrap scripts and CI install with `npm ci --ignore-scripts`.
- Dependabot: weekly updates for GitHub Actions and npm.

## 0.1.0

- First scaffold: one `vehicle-fleet` stdio MCP server, five skills, three manifests (Grok Build, Grok Bot/root, Cursor) and two MCP configs.
- Read tools (cached-first, never wake), opt-in coarse location, confirm-gated command tools hidden unless `TESLA_FLEET_READ_ONLY` is explicitly off (fails closed).
- TokenManager with single-flight refresh and atomic, locked, persisted refresh-token rotation; access tokens memory-only.
- Command proxy with configured CA (TLS never disabled); key-pairing and online pre-checks; no automatic retries.
- Local rate buckets under the documented per-vehicle limits; Fleet API error mapping.
- Optional operator-run `scripts/auth-helper.mjs`.
- Local Fleet API usage counter and `get_api_usage` read tool: counts every Fleet API / proxy response by pricing category (data, command, wake; `other` kept apart and not priced; `auth` info only), billable (<500) vs not billed (>=500), UTC month buckets persisted to `usage.json` next to the token store (totals only), estimated cost before/after the monthly discount. Rates overridable via `TESLA_FLEET_RATE_*` and `TESLA_FLEET_MONTHLY_DISCOUNT_USD`. Local estimate only; the developer portal billing page is the source of truth.
- Tool counts: 11 read-only, 22 with commands on (+ `get_location` when enabled).
- Tests: unit (mocked HTTP) + MCP stdio smoke against a local fake server; CI on ubuntu + windows.
