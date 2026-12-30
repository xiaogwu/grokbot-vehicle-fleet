# Backlog - grokbot-vehicle-fleet

No secrets in this file.

## TODO

- Pin the seat heater body field names and seat numbering against the current proxy (0.3.0 sends both documented key sets).
- Steering wheel heat level (`set_steering_wheel_heat_level`): skipped in 0.7.0. Tesla's docs list `remote_steering_wheel_heat_level_request` with `level` 0 = off, 1 = low, 3 = high (no 2). The stock `tesla-http-proxy` has no handler (`invalid_command`); Tesla's published protos have no action for it, only the `StwHeatLevel` state enum (0 unknown, 1 off, 2 low, 3 high), which numbers levels differently (the same off-by-one risk as `set_cop_temp`). Add only if the stock proxy or Tesla's published protos gain it; then pin the level mapping per path and never send it from climate defaults or warm-up.
- Pin energy `live_status` / `site_info` / `calendar_history` field names against a redacted real response; add fixtures.
- Pin `vehicle_data_cached` and TPMS field names/units against a redacted real response; add it as a fixture.
- Confirm the pricing category of `GET /api/1/vehicles/{vin}` and `fleet_status` and adjust the dry-run cost estimate and the `other` bucket of `get_api_usage`.
- Field-tested (0.7.1): `share_navigation` address via the Fleet API REST endpoint (destination shown on the car screen); `remote_boombox` `fart` (heard outside the car); `locate_ping` refused (robotaxi-only) also with nobody in the car and the phone key inside. Still to field-test: `share_navigation` with `lat`/`lon`.
- Field-tested (0.7.1): `set_off_grid_vehicle_charging_reserve` in-range change and restore accepted (96 rejected with HTTP 400); the read right after an accepted change still showed the old value, hence the 0.7.2 read-back. Still to check: how long the new value takes to show, and the `noop` pre-read. Step size undocumented.
- Field-tested (0.6.x, one signed-command car, each with read-back and restore): `set_cop_temp` level mapping (medium and high read back as set), `set_climate_keeper_mode` (dog, off), `set_auto_seat_climate` (off, on), `window_control` (vent, close), `adjust_volume`. Sent ok, visual result still to confirm: `trigger_homelink`, `media_next_track` (it can start playback, so a following `media_toggle_playback` pauses), `media_toggle_playback`. Valet on/off field-tested (read back); `reset_valet_pin` still to field-test. HomeLink, media skip/toggle and volume confirmed visually. Pin the `telemetry_history?kind=charge` session fields against a redacted real response.
- Multi-stop routes (`share_navigation_waypoints` / `navigation_waypoints_request`): added in 0.9.12 (HA-compatible Place ID encoding). Still to field-test on a car with a waypoints-capable proxy. Stock tagged `tesla-http-proxy` still answers `invalid_command` (`proxy_too_old`); needs a build that implements the handler (e.g. vehicle-command PR #443).
- Preconditioning schedules (`add_precondition_schedule` / `remove_precondition_schedule`): added in 0.9.13 (stock proxy handlers, `tesla-http-proxy` v0.2.1+). Still to field-test create/update/remove with read-back via `get_schedules`. An update by `id` replaces the whole schedule. The stock proxy drops `name` (it never sets the protobuf Name).
- Charge schedules (`add_charge_schedule` / `set_charge_schedule_enabled` / `remove_charge_schedule`): added in 0.9.14 (same stock proxy handlers, `tesla-http-proxy` v0.2.1+, present in v0.4.1; scope `vehicle_charging_cmds`). Still to field-test create/update/enable/disable/remove with read-back via `get_schedules`. Enable/disable rewrites the saved schedule from a live read so location, days and the time window stay put; `get_schedules` still omits locations. The stock proxy drops `name` (it never sets the protobuf Name).
- Navigation to a Supercharger by id (`navigation_sc_request`): still skipped. Tesla's docs list it without parameters; the stock proxy has no handler; published protos have no action. Share the Supercharger's address/coordinates with `share_navigation` instead. Add only if the stock proxy or Tesla's published protos gain it.
- Auto steering wheel heat (`remote_auto_steering_wheel_heat_climate_request`): add only if the stock proxy or Tesla's published protos gain it.
- Fleet Telemetry (separate project; needs a public server).
- Marketplace submission (xAI plugin marketplace remote entry; Cursor) after the repo is public and a fresh-clone walk passes.

## Home Assistant integration

First version shipped in 0.8.0 (`custom_components/vehicle_fleet/`, see `docs/HOME-ASSISTANT.md`). Its data-source rule overrides the plan below: the coordinator reads the vehicle summary first and calls `vehicle_data` only while the car is online (no `vehicle_data_cached` polling, no billed reads while asleep, never wakes); location follows the plugin (on, with an opt-out).

Still to do for the integration:

- Energy-site entities (battery %, solar, load, grid power, grid status): still out of scope; Wall Connector live_status entities (VIN, state, power, fault, session event) shipped in 0.8.8; session energy (integrated from `wall_connector_power`, or a reported energy field when present) shipped in 0.8.9; baseline and unplug fixes in 0.8.10. Prefer a local gateway integration where available for current and voltage.
- Navigation (share a destination via the Fleet REST endpoint), windows, trunk/frunk and charge port covers. (Charge limit / charge current numbers, seat heaters, defrost, cabin overheat protection and steering wheel heater on/off shipped in 0.8.6.)
- Field-test the 0.8.6 command entities through the proxy, each with read-back and restore. Seat heaters first: the body is the plugin's (both `seat_position`/`seat_heater_level` and `heater`/`level`, seats 0, 1, 2, 4, 5, 7, 8), still not pinned against the current proxy (same open item as the plugin above). Also confirm that `charge_current_request_max` and `charge_limit_soc_min`/`_max` bound the numbers correctly on a real car.
- Field-test the 0.9.0 location pack on one real online read (no extra call: the existing poll): confirm that the active-route destination, coordinates, traffic delay and battery-on-arrival fields arrive in `drive_state` or `location_data`, and that they clear when the route ends. Then confirm `nearby_charging_sites` count / radius parameters, the `charging_history` paging fields and the `backup_time_remaining` / `tariff_rate` shapes with one read each, and trim the pass-through fields to what Tesla returns.
- Field-test the 0.9.4 charging history on one real read (the daily read or the one after an unplug): confirm the field names (`chargeStartDateTime`, `fees[].usageBase` in kWh, `siteLocationName`), whether Tesla sends a site-type field for `location_type` (it reads `public` otherwise), and whether `vin` filtering and `pageSize=20` are accepted. Possible follow-up: save the 403 latch across restarts (needs a reset when the token is renewed with the new scope).
- Not planned as entities: fart / boombox (stock proxy cannot send it), keyless driving (not a plugin command; no-autonomous-control rule), steering wheel heat level (no stock proxy handler).
- Field-test with a real car (state gating, a command through the proxy, HomeLink) before any release; packaging review; brands entry; repository topics for HACS validation; Marketplace listing.
- Decide whether to back off polling for older cars that stay awake while data is read (HA core has a pre-2021 back-off).

### Original plan

- **Where:** `custom_components/vehicle_fleet/` plus a root `hacs.json`. Python, separate from the Node MCP server in `mcp/vehicle-fleet/` (no shared runtime code).
- **Distribution:** the Home Assistant Marketplace (built into HA core from 2026.11; uses the same `hacs.json` / catalog as HACS), and HACS on older HA versions. Adding it as a custom repository needs the repo to be public and the user's GitHub connection.
- **Naming:** domain `vehicle_fleet`; neutral display name "Vehicle Fleet" (since 0.8.2; 0.8.0-0.8.1 used "Grok Bot Vehicle Fleet"); no "Tesla" in the name (Fleet API Agreement §7), only a plain compatibility line (§14.4). Must **not** use domain `tesla_fleet`, which would override HA's core integration.
- **Versions:** shares GitHub release tags/versions with the plugin (one version across manifests, `package.json`, `version.ts` and the integration's `manifest.json`).
- **CI:** add hassfest and the HACS validation action alongside the Node tests.
- **Rate limits are per vehicle across all apps on the account:** only one poller per vehicle. Disable HA core's vehicle polling for the car before switching to this integration.
- **Dashboards:** the Marketplace installs integrations and dashboard cards (auto-registered as resources) but not full dashboards. Ship an example dashboard YAML in the docs; an optional custom card later.
- **Entity compatibility / migration goal:** existing dashboards, history and statistics must keep working. Entity names, translation keys, keys (flattened Fleet field names) and native units mirror HA core's integration so a fresh install produces the same entity_ids. HA cannot share a unique_id across integrations, so ship a documented migration step: back up the registry and dashboards, rename the old integration's (disabled) vehicle entity_ids out of the way (e.g. `_legacy` suffix) via the entity registry, install, verify every id resolves; rollback = reverse the renames. Fallback: a generic dashboard rewrite script that takes an old-id -> new-id mapping file (dry-run diff first).
- **Data sources and poll budget:** default coordinator polls `vehicle_data_cached` (never wakes the car) at a configurable interval (default 15 min, about $6/month at 500 data calls per $1); `drive_state` / location values are live-only and refresh on demand (a user-pressed refresh button, car must be online), never on a timer by default. Location: follow the plugin (on by default with an opt-out) or a separate toggle; decide when building. Show data age and an estimated monthly API usage sensor.
- **Energy-site support is a prerequisite** for energy-site entities (battery %, solar, load, grid power, grid status) and any automations built on them: needs the energy read tools above (`energy_device_data`, `live_status`), off by default, interval of 5 min or more. Document that a local gateway integration, where available, gives the same values with no API cost and is the preferred source.
- **HomeLink button (user-initiated only):** `trigger_homelink` is a signed command (via the configured proxy) and requires `lat` and `lon`; the car only acts near its programmed HomeLink device. Expose a button that runs only on a user press: car must be online (optional, off-by-default wake on press), one live location read for lat/lon (or the configured home-zone coordinates), optional `homelink_nearby` pre-check, then the command. The integration ships no automations, blueprints or geofence auto-open (Fleet API Agreement §5.6.22, no automatic or autonomous control); docs caution users against wiring command entities into their own automations. Voice or dashboard taps with a confirmation are the intended paths.
- **Command entities:** confirmations on dashboard tiles; remote start (keyless driving) omitted by default (separate opt-in if ever added).
- **Example dashboard:** ship `docs/examples/dashboard.yaml` built only from placeholder entity names, for example:

  ```yaml
  type: sections
  title: Vehicle
  sections:
    - type: grid
      cards:
        - type: tile
          entity: sensor.example_car_battery_level
        - type: tile
          entity: sensor.example_car_data_age
        - type: tile
          entity: lock.example_car_lock
        - type: tile
          entity: button.example_car_homelink
          tap_action:
            action: perform-action
            perform_action: button.press
            target:
              entity_id: button.example_car_homelink
            confirmation:
              text: Open/close the garage door via the car?
  ```
- **Release gate:** packaging review by the Home Assistant packaging owner before the first release.
