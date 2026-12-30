/**
 * Test helpers. Every HTTP call goes to an in-process fake: an unmatched
 * route throws, so no test can reach a real network endpoint.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { FetchLike } from "../src/http.js";
import { buildContext, createServer } from "../src/server.js";
import type { ToolContext } from "../src/context.js";

export const READ_TOOLS = [
  "describe_boundary", "get_api_usage", "api_status", "list_vehicles", "get_vehicle_state", "get_fleet_status",
  "get_battery_charge", "get_climate", "get_closures", "get_tires", "get_vehicle_status", "get_vehicle_snapshot",
  "get_recent_alerts", "get_release_notes", "get_service_status", "get_warranty", "get_recalls",
  "list_energy_sites", "get_energy_live_status", "get_energy_site_info", "get_energy_history",
  "get_security_status", "get_media_state", "get_schedules", "get_wall_connector_charge_history",
  "get_charging_history", "get_charging_invoice", "get_backup_time_remaining", "get_tariff_rate", "get_charger_live_status",
];
/** Location tools: listed unless TESLA_FLEET_ENABLE_LOCATION is off. */
export const LOCATION_TOOLS = ["get_location", "get_nearby_charging_sites"];
export const VEHICLE_COMMANDS = [
  "wake_vehicle", "climate_warm_up", "door_lock", "door_unlock", "actuate_trunk", "climate_start", "climate_stop",
  "set_temps", "set_seat_heater", "set_steering_wheel_heater", "set_cabin_overheat_protection", "set_defrost_max",
  "set_sentry_mode", "flash_lights", "honk_horn", "charge_start", "charge_stop", "set_charge_limit",
  "set_charging_amps", "charge_port_door_open", "charge_port_door_close", "share_navigation",
  "share_navigation_waypoints",
  "trigger_homelink", "window_control", "set_cop_temp", "set_climate_keeper_mode", "set_auto_seat_climate",
  "media_toggle_playback", "media_next_track", "media_prev_track", "media_next_fav", "media_prev_fav",
  "media_volume_up", "media_volume_down", "adjust_volume",
  "add_precondition_schedule", "remove_precondition_schedule",
  "add_charge_schedule", "set_charge_schedule_enabled", "remove_charge_schedule",
];
export const ENERGY_COMMANDS = ["set_backup_reserve", "set_operation_mode", "set_storm_mode", "set_grid_import_export", "set_off_grid_vehicle_charging_reserve"];
/** EXPERIMENTAL command tools (signed locally, see src/signed). */
export const EXPERIMENTAL_COMMANDS = ["play_video_on_screen"];
/** Parental Controls commands: opt-in (TESLA_FLEET_ENABLE_PARENTAL) and hidden in read-only mode; need a proxy newer than v0.4.1. */
export const PARENTAL_COMMANDS = [
  "parental_controls_activate", "parental_controls_deactivate", "parental_controls_enable_setting",
  "parental_controls_set_speed_limit", "parental_controls_clear_pin_admin",
];
export const COMMANDS = [...VEHICLE_COMMANDS, ...ENERGY_COMMANDS, ...EXPERIMENTAL_COMMANDS];
/** Opt-in command tools: hidden unless read-only is off AND their own flag is on. */
export const VALET_COMMANDS = ["set_valet_mode", "reset_valet_pin"];
export const OPT_IN_EXPERIMENTAL_COMMANDS = ["dashcam_save_clip", "remote_boombox"];
export const OPT_IN_COMMANDS = [...VALET_COMMANDS, ...PARENTAL_COMMANDS, ...OPT_IN_EXPERIMENTAL_COMMANDS];

export const VIN = "5YJ0000000EXAMPLE";
export const BASE = "https://fleet-api.example.test";
export const AUTH = "https://fleet-auth.example.test";
export const PROXY = "https://proxy.example.com";
export const SEED = "seed-refresh-token-EXAMPLE-0001";

export type Call = { method: string; url: string; body?: string; headers: Record<string, string>; dispatcher?: unknown };
export type Reply = {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** Raw bytes (a PDF); exposed as arrayBuffer() and as a ReadableStream body. */
  bytes?: Uint8Array;
  /** Optional body stream. When set, used instead of wrapping `bytes` (for size-cap tests). */
  stream?: ReadableStream<Uint8Array>;
  /** Called when the body stream is cancelled (size cap). */
  onCancel?: () => void;
};
export type Route = (call: Call, n: number) => Reply | Promise<Reply>;

export function fakeFetch(routes: Record<string, Route>) {
  const calls: Call[] = [];
  const counts = new Map<string, number>();
  const impl: FetchLike = async (url, init) => {
    const u = new URL(url);
    const key = `${init.method as string} ${u.origin}${u.pathname}`;
    const call: Call = {
      method: init.method as string,
      url,
      body: init.body as string | undefined,
      headers: init.headers as Record<string, string>,
      dispatcher: init.dispatcher,
    };
    calls.push(call);
    const route = routes[key];
    if (!route) throw new Error(`unexpected network call: ${key}`);
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    const r = await route(call, n);
    const text = r.body === undefined ? "" : typeof r.body === "string" ? r.body : JSON.stringify(r.body);
    const bytes = r.bytes;
    const stream = r.stream ?? (bytes ? bytesStream(bytes, r.onCancel) : undefined);
    return {
      status: r.status,
      headers: new Headers(r.headers ?? {}),
      text: async () => text,
      arrayBuffer: bytes ? async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer : undefined,
      body: stream,
    };
  };
  return { impl, calls };
}


/** Chunked ReadableStream over a Uint8Array; onCancel runs if the reader is cancelled. */
export function bytesStream(bytes: Uint8Array, onCancel?: () => void, chunkSize = 1024): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(offset + chunkSize, bytes.byteLength);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
    },
    cancel() {
      onCancel?.();
    },
  });
}

export function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "vehicle-fleet-test-"));
}

export function baseEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    TESLA_CLIENT_ID: "example-client-id",
    TESLA_REFRESH_TOKEN: SEED,
    TESLA_FLEET_BASE_URL: BASE,
    TESLA_FLEET_AUTH_BASE_URL: AUTH,
    TESLA_COMMAND_PROXY_URL: PROXY,
    TESLA_TOKEN_STORE: path.join(tmpDir(), "tokens.json"),
    ...extra,
  };
}

/** Standard happy-path routes; override per test. */
export function routes(over: Record<string, Route> = {}): Record<string, Route> {
  let rt = 0;
  return {
    [`POST ${AUTH}/oauth2/v3/token`]: () => {
      rt++;
      return { status: 200, body: { access_token: `access-EXAMPLE-${rt}`, refresh_token: `rotated-EXAMPLE-${rt}`, expires_in: 28800 } };
    },
    [`GET ${BASE}/api/1/vehicles`]: () => ({ status: 200, body: { response: [{ vin: VIN, display_name: "Example", state: "online" }] } }),
    [`GET ${BASE}/api/1/vehicles/${VIN}`]: () => ({ status: 200, body: { response: { vin: VIN, state: "online" } } }),
    [`POST ${BASE}/api/1/vehicles/fleet_status`]: () => ({ status: 200, body: { response: { key_paired_vins: [VIN], unpaired_vins: [], vehicle_info: { [VIN]: { firmware_version: "2026.1.0", vehicle_command_protocol_required: true, total_number_of_keys: 3 } } } } }),
    [`GET ${BASE}/api/1/vehicles/${VIN}/vehicle_data_cached`]: () => ({ status: 200, body: { response: fixtureData() } }),
    [`GET ${BASE}/api/1/vehicles/${VIN}/vehicle_data`]: () => ({ status: 200, body: { response: fixtureData(true) } }),
    [`POST ${PROXY}/api/1/vehicles/${VIN}/command/door_lock`]: () => ({ status: 200, body: { response: { result: true, reason: "" } } }),
    ...over,
  };
}

export function fixtureData(live = false): Record<string, unknown> {
  const ts = 1_790_000_000_000;
  const data: Record<string, unknown> = {
    charge_state: { timestamp: ts, battery_level: 72, battery_range: 210.5, charge_limit_soc: 80, charging_state: "Stopped" },
    climate_state: { timestamp: ts, inside_temp: 21.5, outside_temp: 12, is_climate_on: false, driver_temp_setting: 21 },
    vehicle_state: {
      timestamp: ts, locked: true, df: 0, dr: 0, pf: 0, pr: 0, ft: 0, rt: 0,
      fd_window: 0, fp_window: 0, rd_window: 0, rp_window: 0, sentry_mode: false,
      tpms_pressure_fl: 2.9, tpms_pressure_fr: 2.9, tpms_pressure_rl: 2.85, tpms_pressure_rr: 2.85,
      tpms_soft_warning_fl: false, tpms_last_seen_pressure_time_fl: 1_790_000_000,
    },
  };
  if (live) data.drive_state = { latitude: 37.123456, longitude: -122.654321, heading: 90, gps_as_of: 1_790_000_000 };
  return data;
}

export async function connect(ctx: ToolContext) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(b);
  return client;
}

export function setup(env: Record<string, string>, over: Record<string, Route> = {}) {
  const f = fakeFetch(routes(over));
  const ctx = buildContext({ env, fetchImpl: f.impl, fleetOptions: { sleep: async () => {}, wakePollMs: 5000, wakeTimeoutMs: 15000 } });
  return { ctx, calls: f.calls };
}

export function body(res: unknown): Record<string, unknown> {
  const c = (res as { content: Array<{ text: string }> }).content;
  return JSON.parse(c[0].text) as Record<string, unknown>;
}

export function isError(res: unknown): boolean {
  return (res as { isError?: boolean }).isError === true;
}
