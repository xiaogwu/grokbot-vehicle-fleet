/**
 * Vehicle command tools. Hidden and refused unless TESLA_FLEET_READ_ONLY is an
 * explicit off value. Each needs confirm=true AND user_request; otherwise a
 * dry-run preview is returned and nothing is sent. With TESLA_FLEET_DRY_RUN on,
 * even confirmed calls only return the exact request(s) that would be sent.
 *
 * Send pipeline: validate -> resolve VIN -> proxy configured -> vehicle online
 * (never auto-wake) -> virtual key paired (fleet_status, cached) -> POST via
 * proxy -> map result. No automatic retry; timeouts return "state unknown".
 */
import { FleetApiError, LocalRefusal, noopMessage, normalizeCommandReason, PROXY_NEWER_THAN_V041_COMMANDS, proxyTooOldHint, proxyTooOldMessage, REJECTION_REASON_TEXT } from "../errors.js";
import { COMMAND_REQUEST_ERRORS } from "../http.js";
import { maskVin } from "../redact.js";
import type { ToolArgs, ToolContext } from "../context.js";
import { CONFIRM_PROPS, VIN_PROP } from "./schema.js";
import type { ToolDef } from "./types.js";
import { REST_ONLY_COMMANDS } from "../fleet.js";

/** One POST to /api/1/vehicles/{vin}/command/{endpoint}. */
export type Step = { endpoint: string; body: Record<string, unknown> };
/**
 * preview.body (or preview.destination for navigation) replaces the step body in every preview and
 * dry-run echo, so values that must not be echoed (coordinates, a PIN) never appear in output.
 */
export type Built = {
  steps: Step[];
  preview?: Record<string, unknown>;
  /** When set, runVehicle returns this and sends nothing (send-time no-op). */
  skipSend?: Record<string, unknown>;
};

type CommandSpec = {
  name: string;
  description: string;
  endpoint: string;
  scope: string;
  requireExplicitVin?: boolean;
  properties?: Record<string, unknown>;
  required?: string[];
  build?: (args: ToolArgs) => { body: Record<string, unknown>; preview?: Record<string, unknown> };
  /**
   * Optional send-time step (after the online + key-paired checks): reads state and refuses
   * (LocalRefusal) or adjusts the body. Never runs for previews or TESLA_FLEET_DRY_RUN.
   */
  sendPlan?: (args: ToolArgs, vin: string, ctx: ToolContext, built: Built) => Promise<Built>;
  /** Extra checks listed in previews (each costs at most one small read). */
  extraChecks?: string[];
  /** Notes shown in previews. */
  notes?: string[];
  readBack: string;
};

export function bad(message: string): never {
  throw new LocalRefusal("invalid_arguments", `${message}; nothing was sent.`);
}

export function num(v: unknown, name: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) bad(`${name} must be a number`);
  return v as number;
}

export function int(v: unknown, name: string, min: number, max: number): number {
  const n = num(v, name);
  if (!Number.isInteger(n) || n < min || n > max) bad(`${name} must be an integer from ${min} to ${max}`);
  return n;
}

export function bool(v: unknown, name: string): boolean {
  if (typeof v !== "boolean") bad(`${name} must be true or false`);
  return v as boolean;
}

export const MIN_TEMP_C = 15;
export const MAX_TEMP_C = 28;
export const MIN_CHARGING_AMPS = 1;
export const MAX_CHARGING_AMPS = 48;

export function toCelsius(value: number, unit: unknown): number {
  const c = unit === "F" ? ((value - 32) * 5) / 9 : value;
  return Math.round(Math.min(MAX_TEMP_C, Math.max(MIN_TEMP_C, c)) * 2) / 2;
}

/** Seat positions (Fleet API remote_seat_heater_request). */
export const SEATS: Record<string, number> = {
  driver: 0, front_left: 0, passenger: 1, front_right: 1,
  rear_left: 2, rear_center: 4, rear_right: 5, third_row_left: 7, third_row_right: 8,
};

/**
 * Seat heater body. The Fleet API docs name the fields seat_position / seat_heater_level;
 * tesla-http-proxy has historically read heater / level. Both are sent so either reader works.
 */
export function seatHeaterBody(position: number, level: number): Record<string, unknown> {
  return { seat_position: position, seat_heater_level: level, heater: position, level };
}

const ON_PROP = { on: { type: "boolean" } } as const;

/** Both lat and lon, in range. */
export function coords(a: ToolArgs): { lat: number; lon: number } {
  const lat = num(a.lat, "lat");
  const lon = num(a.lon, "lon");
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) bad("lat/lon out of range");
  return { lat, lon };
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** navigation_request share body (Fleet API share format). */
export function shareBody(text: string): Record<string, unknown> {
  return { type: "share_ext_content_raw", locale: "en-US", timestamp_ms: String(Date.now()), value: { "android.intent.extra.TEXT": text } };
}

/**
 * Multi-stop navigation via navigation_waypoints_request. Same encoding as Home Assistant's
 * tesla_fleet.navigate_to_waypoints / tesla-fleet-api: bare Google Place IDs joined as
 * "refId:<id>,refId:<id>,..." (last id = final destination). Place IDs must not contain
 * whitespace, commas or colons (so a caller-supplied "refId:" prefix is refused). Cap matches
 * community reports that more than nine unique stops are unreliable; no geocoding (would need a
 * Google API key). Obtain IDs with Google's Place ID Finder; this tool does not look them up.
 */
export const MAX_NAVIGATION_WAYPOINTS = 9;
export const MAX_PLACE_ID_LENGTH = 1024;
/** Same character class as HA core: `^[^\s,:]+\Z` (no whitespace, comma, or colon). */
const PLACE_ID_RE = /^[^\s,:]+$/;

/** Validate and encode place_ids for navigation_waypoints_request. Place IDs are never returned. */
export function encodeNavigationWaypoints(placeIds: unknown): { waypoints: string; stopCount: number } {
  if (!Array.isArray(placeIds) || placeIds.length === 0) {
    bad("place_ids must be a nonempty list of Google Place IDs (last is the final destination)");
  }
  if (placeIds.length > MAX_NAVIGATION_WAYPOINTS) {
    bad(`place_ids supports at most ${MAX_NAVIGATION_WAYPOINTS} stops (community reports more unique stops are unreliable)`);
  }
  const ids: string[] = [];
  for (let i = 0; i < placeIds.length; i++) {
    const raw = placeIds[i];
    if (typeof raw !== "string") bad(`place_ids[${i}] must be a string Google Place ID`);
    const id = raw.trim();
    if (!id) bad(`place_ids[${i}] must be a nonempty Google Place ID`);
    if (id !== raw) bad(`place_ids[${i}] must not have leading or trailing whitespace`);
    if (id.length > MAX_PLACE_ID_LENGTH) bad(`place_ids[${i}] is too long (max ${MAX_PLACE_ID_LENGTH} characters)`);
    if (!PLACE_ID_RE.test(id)) {
      bad(`place_ids[${i}] must be a bare Google Place ID (no spaces, commas, or colons; do not include a refId: prefix)`);
    }
    ids.push(id);
  }
  return { waypoints: ids.map((id) => `refId:${id}`).join(","), stopCount: ids.length };
}

/**
 * Cabin Overheat Protection level numbers. Tesla's Fleet API docs: 0/1/2 = low/medium/high. The stock
 * tesla-http-proxy (pkg/proxy/command.go, set_cop_temp) passes cop_temp straight into the
 * ClimateState.CopActivationTemp enum (vehicle.proto: 0 Unspecified, 1 Low, 2 Medium, 3 High), so a
 * signed (proxy) command needs 1/2/3; the docs' 0/1/2 apply only where the proxy forwards the
 * request unsigned (cars that do not take the Vehicle Command Protocol).
 */
export const COP_PROTO = { low: 1, medium: 2, high: 3 } as const;
export const COP_REST = { low: 0, medium: 1, high: 2 } as const;
function copLevel(v: unknown): keyof typeof COP_PROTO {
  if (v !== "low" && v !== "medium" && v !== "high") bad("level must be low, medium or high");
  return v as keyof typeof COP_PROTO;
}

/** set_climate_keeper_mode values (Fleet API docs and HvacClimateKeeperAction agree). */
export const CLIMATE_KEEPER: Record<string, number> = { off: 0, on: 1, dog: 2, camp: 3 };
/** AutoSeatClimateAction.AutoSeatPosition_E (FrontLeft 1, FrontRight 2). */
export const AUTO_SEAT: Record<string, number> = { driver: 1, passenger: 2 };

export const MIN_VOLUME = 0;
export const MAX_VOLUME = 10;

/** Minutes after midnight (car local time), matching get_schedules / Fleet API. */
export const MIN_SCHEDULE_MINUTES = 0;
export const MAX_SCHEDULE_MINUTES = 24 * 60 - 1;
/** Aliases kept for precondition-schedule callers. */
export const MIN_PRECONDITION_TIME = MIN_SCHEDULE_MINUTES;
export const MAX_PRECONDITION_TIME = MAX_SCHEDULE_MINUTES;
/** Schedule display name length (protobuf string; community clients cap near 64). */
export const MAX_SCHEDULE_NAME_LENGTH = 64;

/** Schedule names may not contain control characters (newlines, tabs, NUL, DEL). */
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

const ALL_DAYS_MASK = 127;
const WEEKDAYS_MASK = 62;

/**
 * Day tokens accepted for add_precondition_schedule and their bit values, matching
 * extract.daysOf and the stock tesla-http-proxy getDays map (Sun=1 … Sat=64; All=127;
 * Weekdays=62). A Map, so prototype keys such as "constructor" are not day names.
 */
const DAY_TOKEN_BITS: ReadonlyMap<string, number> = new Map([
  ["sun", 1], ["sunday", 1],
  ["mon", 2], ["monday", 2],
  ["tue", 4], ["tues", 4], ["tuesday", 4],
  ["wed", 8], ["wednesday", 8],
  ["thu", 16], ["thurs", 16], ["thursday", 16],
  ["fri", 32], ["friday", 32],
  ["sat", 64], ["saturday", 64],
  ["all", ALL_DAYS_MASK],
  ["weekdays", WEEKDAYS_MASK],
]);
/** Proxy day names (Tues/Thurs, not Tue/Thu: the proxy's getDays has no Tue/Thu keys). */
const DAY_BITS_TO_PROXY: Array<[number, string]> = [
  [1, "Sun"], [2, "Mon"], [4, "Tues"], [8, "Wed"], [16, "Thurs"], [32, "Fri"], [64, "Sat"],
];

function daysMaskToProxy(mask: number): string {
  if (mask === ALL_DAYS_MASK) return "All";
  if (mask === WEEKDAYS_MASK) return "Weekdays";
  return DAY_BITS_TO_PROXY.filter(([b]) => (mask & b) !== 0).map(([, d]) => d).join(",");
}

/**
 * Encode days_of_week for tesla-http-proxy: a string ("All", "Weekdays", or comma-joined
 * day names). Accepts that string, an array of day names (as get_schedules returns in
 * `days`), or the bitmask number get_schedules returns as `days_of_week`. Tokens are
 * OR-ed into one bitmask, so "Weekdays,Sat" keeps Saturday.
 */
export function encodeDaysOfWeek(v: unknown): string {
  if (typeof v === "number") {
    if (v === 0) {
      bad("days_of_week 0 cannot be encoded: tesla-http-proxy getDays requires a day-name string (All, Weekdays, or Sun–Sat); a one-time schedule with no days cannot be written through the stock proxy");
    }
    if (!Number.isInteger(v) || v < 1 || v > ALL_DAYS_MASK) bad("days_of_week bitmask must be an integer from 1 to 127");
    return daysMaskToProxy(v);
  }
  const tokens: string[] = [];
  if (typeof v === "string") {
    const s = v.trim();
    if (s === "0") {
      bad("days_of_week 0 cannot be encoded: tesla-http-proxy getDays requires a day-name string (All, Weekdays, or Sun–Sat); a one-time schedule with no days cannot be written through the stock proxy");
    }
    if (!s) bad("days_of_week must be All, Weekdays, or a comma-separated list of day names");
    for (const part of s.split(",")) {
      const t = part.trim();
      if (!t) bad("days_of_week has an empty day name");
      tokens.push(t);
    }
  } else if (Array.isArray(v)) {
    if (v.length === 0) bad("days_of_week must be a nonempty list of day names");
    for (let i = 0; i < v.length; i++) {
      if (typeof v[i] !== "string" || !(v[i] as string).trim()) bad(`days_of_week[${i}] must be a nonempty day name`);
      tokens.push((v[i] as string).trim());
    }
  } else {
    bad("days_of_week must be a day-name string, a list of day names, or a bitmask integer");
  }
  let mask = 0;
  for (const raw of tokens) {
    const bits = DAY_TOKEN_BITS.get(raw.toLowerCase());
    if (bits === undefined) bad(`days_of_week has unrecognized day name "${raw}" (use Sun–Sat, All, or Weekdays)`);
    mask |= bits;
  }
  return daysMaskToProxy(mask);
}

/** HH:MM (car local) → minutes after midnight, matching get_schedules `departure`. */
export function departureToMinutes(v: unknown): number {
  return clockToMinutes(v, "departure");
}

/**
 * Resolve precondition_time (minutes) or departure (HH:MM from get_schedules). Exactly one.
 */
export function resolvePreconditionTime(a: ToolArgs): number {
  const hasMin = a.precondition_time !== undefined;
  const hasDep = a.departure !== undefined;
  if (hasMin && hasDep) bad("pass either precondition_time (minutes) or departure (HH:MM), not both");
  if (!hasMin && !hasDep) bad("pass precondition_time (minutes after midnight) or departure (HH:MM)");
  if (hasDep) return departureToMinutes(a.departure);
  return int(a.precondition_time, "precondition_time", MIN_PRECONDITION_TIME, MAX_PRECONDITION_TIME);
}

/**
 * Optional schedule name for add_precondition_schedule. Forwarded for proxies that read it;
 * the stock tesla-http-proxy (v0.2.1 through v0.4.1) never sets Name, so the car drops it.
 */
export function optionalScheduleName(a: ToolArgs): string | undefined {
  if (a.name === undefined) return undefined;
  if (typeof a.name !== "string") bad("name must be a string");
  if (CONTROL_CHARS_RE.test(a.name)) bad("name must not contain control characters or newlines");
  const n = a.name.trim();
  if (!n) bad("name must be nonempty when provided");
  if (n !== a.name) bad("name must not have leading or trailing whitespace");
  if (n.length > MAX_SCHEDULE_NAME_LENGTH) bad(`name is too long (max ${MAX_SCHEDULE_NAME_LENGTH} characters)`);
  return n;
}

/**
 * Build add_precondition_schedule body; lat/lon are never put in preview.body. The stock proxy
 * builds a whole new schedule from the request, so an update by id replaces every field.
 */
export function buildAddPreconditionSchedule(a: ToolArgs): { body: Record<string, unknown>; preview: Record<string, unknown> } {
  const { lat, lon } = coords(a);
  const days_of_week = encodeDaysOfWeek(a.days_of_week);
  const precondition_time = resolvePreconditionTime(a);
  const enabled = bool(a.enabled, "enabled");
  const body: Record<string, unknown> = { days_of_week, enabled, lat, lon, precondition_time };
  if (a.one_time !== undefined) body.one_time = bool(a.one_time, "one_time");
  if (a.id !== undefined) body.id = int(a.id, "id", 1, Number.MAX_SAFE_INTEGER);
  const name = optionalScheduleName(a);
  if (name !== undefined) body.name = name;
  const previewBody: Record<string, unknown> = {
    days_of_week, enabled, lat: "[coordinates, not echoed]", lon: "[coordinates, not echoed]", precondition_time,
  };
  if (body.one_time !== undefined) previewBody.one_time = body.one_time;
  if (body.id !== undefined) previewBody.id = body.id;
  if (body.name !== undefined) previewBody.name = body.name;
  return { body, preview: { body: previewBody } };
}

const COORD_ECHO = "[coordinates, not echoed]";
const COORD_FROM_CAR = "[schedule location, read at send time]";

/** HH:MM (car local) → minutes after midnight. */
export function clockToMinutes(v: unknown, name: string): number {
  if (typeof v !== "string" || !v.trim()) bad(`${name} must be an HH:MM time string (car local time)`);
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(v.trim());
  if (!m) bad(`${name} must be HH:MM (00:00–23:59, car local time)`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Resolve a charge-schedule clock: minutes (`start_time` / `end_time`) or HH:MM (`start` / `end`
 * from get_schedules). When required is false and both are omitted, returns undefined.
 */
export function resolveChargeClock(a: ToolArgs, minutesKey: string, hhmmKey: string, required: boolean): number | undefined {
  const hasMin = a[minutesKey] !== undefined;
  const hasClock = a[hhmmKey] !== undefined;
  if (hasMin && hasClock) bad(`pass either ${minutesKey} (minutes) or ${hhmmKey} (HH:MM), not both`);
  if (!hasMin && !hasClock) {
    if (required) bad(`pass ${minutesKey} (minutes after midnight) or ${hhmmKey} (HH:MM)`);
    return undefined;
  }
  if (hasClock) return clockToMinutes(a[hhmmKey], hhmmKey);
  return int(a[minutesKey], minutesKey, MIN_SCHEDULE_MINUTES, MAX_SCHEDULE_MINUTES);
}

/** Both lat and lon, or neither. One without the other is refused. */
export function optionalCoords(a: ToolArgs): { lat: number; lon: number } | undefined {
  const hasLat = a.lat !== undefined;
  const hasLon = a.lon !== undefined;
  if (!hasLat && !hasLon) return undefined;
  if (hasLat !== hasLon) bad("pass both lat and lon, or neither");
  return coords(a);
}

function redactChargePreview(body: Record<string, unknown>, locEcho: string): Record<string, unknown> {
  const preview: Record<string, unknown> = {
    days_of_week: body.days_of_week,
    enabled: body.enabled,
    start_enabled: body.start_enabled,
    end_enabled: body.end_enabled,
    start_time: body.start_time,
    end_time: body.end_time,
    lat: locEcho,
    lon: locEcho,
  };
  if (body.one_time !== undefined) preview.one_time = body.one_time;
  if (body.id !== undefined) preview.id = body.id;
  if (body.name !== undefined) preview.name = body.name;
  else if (body.id !== undefined && locEcho === COORD_FROM_CAR) preview.name = "[saved name, kept if present at send time]";
  return preview;
}

/**
 * Build add_charge_schedule body. lat/lon are never put in preview.body. Create requires
 * coordinates. Update by id may omit them: sendPlan then copies the saved location from the car.
 * The stock proxy builds a whole new schedule from the request, so an update by id replaces
 * every field except a location that is filled from the car.
 */
export function buildAddChargeSchedule(a: ToolArgs): { body: Record<string, unknown>; preview: Record<string, unknown> } {
  const days_of_week = encodeDaysOfWeek(a.days_of_week);
  const enabled = bool(a.enabled, "enabled");
  const start_enabled = bool(a.start_enabled, "start_enabled");
  const end_enabled = bool(a.end_enabled, "end_enabled");
  if (!start_enabled && !end_enabled) bad("at least one of start_enabled or end_enabled must be true");
  const start_time = resolveChargeClock(a, "start_time", "start", start_enabled) ?? 0;
  const end_time = resolveChargeClock(a, "end_time", "end", end_enabled) ?? 0;
  const id = a.id !== undefined ? int(a.id, "id", 1, Number.MAX_SAFE_INTEGER) : undefined;
  const loc = optionalCoords(a);
  if (!loc && id === undefined) bad("lat and lon are required when creating a charge schedule");
  const body: Record<string, unknown> = { days_of_week, enabled, start_enabled, end_enabled, start_time, end_time };
  if (loc) {
    body.lat = loc.lat;
    body.lon = loc.lon;
  }
  if (a.one_time !== undefined) body.one_time = bool(a.one_time, "one_time");
  if (id !== undefined) body.id = id;
  const name = optionalScheduleName(a);
  if (name !== undefined) body.name = name;
  return { body, preview: { body: redactChargePreview(body, loc ? COORD_ECHO : COORD_FROM_CAR) } };
}

export type SavedChargeSchedule = {
  id: number;
  days_of_week: string;
  enabled: boolean;
  start_enabled: boolean;
  end_enabled: boolean;
  start_time: number;
  end_time: number;
  one_time: boolean;
  lat: number;
  lon: number;
  name?: string;
};

export type SavedChargeLocation = {
  id: number;
  lat: number;
  lon: number;
  name?: string;
};

function finiteCoord(v: unknown, min: number, max: number): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) return undefined;
  return v;
}

function scheduleId(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= Number.MAX_SAFE_INTEGER) return v;
  return undefined;
}

function clockMinutes(v: unknown): number | undefined {
  if (typeof v !== "number" || !Number.isInteger(v) || v < MIN_SCHEDULE_MINUTES || v > MAX_SCHEDULE_MINUTES) return undefined;
  return v;
}

/** Saved display name, if it is a nonempty string the write path can forward. */
function savedScheduleName(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  if (CONTROL_CHARS_RE.test(v)) return undefined;
  const n = v.trim();
  if (!n || n.length > MAX_SCHEDULE_NAME_LENGTH) return undefined;
  return n;
}

/**
 * Encode a days_of_week value from vehicle_data. Accepts the bitmask number, a
 * numeric string, or a day-name string. Returns undefined when it cannot be rewritten.
 */
function encodeSavedDaysOfWeek(v: unknown): string | undefined {
  try {
    if (typeof v === "string" && /^\s*\d+\s*$/.test(v)) return encodeDaysOfWeek(Number(v.trim()));
    return encodeDaysOfWeek(v);
  } catch {
    return undefined;
  }
}

function savedDaysAreZero(v: unknown): boolean {
  if (v === 0) return true;
  if (typeof v !== "string") return false;
  const s = v.trim();
  return s === "0" || s === "00";
}

/**
 * Parse one charge_schedules[] row from vehicle_data. Locations stay in the returned object
 * for a rewrite command; callers must never put them in tool output.
 */
export function parseSavedChargeSchedule(raw: unknown): SavedChargeSchedule | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const id = scheduleId(r.id);
  if (id === undefined) return undefined;
  const days_of_week = encodeSavedDaysOfWeek(r.days_of_week);
  if (days_of_week === undefined) return undefined;
  if (typeof r.enabled !== "boolean" || typeof r.start_enabled !== "boolean" || typeof r.end_enabled !== "boolean") return undefined;
  const start_time = clockMinutes(r.start_time) ?? (r.start_enabled ? undefined : 0);
  const end_time = clockMinutes(r.end_time) ?? (r.end_enabled ? undefined : 0);
  if (start_time === undefined || end_time === undefined) return undefined;
  const loc = parseSavedChargeLocation(raw);
  if (!loc) return undefined;
  const name = savedScheduleName(r.name);
  return {
    id,
    days_of_week,
    enabled: r.enabled,
    start_enabled: r.start_enabled,
    end_enabled: r.end_enabled,
    start_time,
    end_time,
    one_time: r.one_time === true,
    lat: loc.lat,
    lon: loc.lon,
    ...(name !== undefined ? { name } : {}),
  };
}

/**
 * Location-only parse for an update by id that omitted lat/lon. Other rewrite fields
 * are not required: the caller already supplied days, times and enabled.
 */
export function parseSavedChargeLocation(raw: unknown): SavedChargeLocation | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const id = scheduleId(r.id);
  if (id === undefined) return undefined;
  const lat = finiteCoord(r.latitude ?? r.lat, -90, 90);
  const lon = finiteCoord(r.longitude ?? r.lon, -180, 180);
  if (lat === undefined || lon === undefined) return undefined;
  const name = savedScheduleName(r.name);
  return { id, lat, lon, ...(name !== undefined ? { name } : {}) };
}

function chargeScheduleBody(s: SavedChargeSchedule, enabled: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    id: s.id,
    days_of_week: s.days_of_week,
    enabled,
    start_enabled: s.start_enabled,
    end_enabled: s.end_enabled,
    start_time: s.start_time,
    end_time: s.end_time,
    one_time: s.one_time,
    lat: s.lat,
    lon: s.lon,
  };
  if (s.name !== undefined) body.name = s.name;
  return body;
}

type ChargeLoadPurpose = "update_location" | "rewrite";

const CHARGE_UNREADABLE_HINT = "The check is required before this command. Locations stay omitted from get_schedules and from this tool's output.";

function chargeLoadHint(purpose: ChargeLoadPurpose): string {
  if (purpose === "update_location") {
    return "Read schedules with get_schedules (locations stay omitted). This update omitted lat and lon, and the saved location could not be copied.";
  }
  return "Read schedules with get_schedules (locations stay omitted). Enable or disable uses the saved schedule; do not pass a location.";
}

function chargeScheduleRows(data: Record<string, unknown>): unknown[] {
  const block = data.charge_schedule_data;
  if (!block || typeof block !== "object" || Array.isArray(block)) {
    throw new LocalRefusal(
      "charge_schedule_unreadable",
      "The car's charge_schedule_data was missing or malformed; nothing was sent.",
      CHARGE_UNREADABLE_HINT,
    );
  }
  const rows = (block as Record<string, unknown>).charge_schedules;
  if (!Array.isArray(rows)) {
    throw new LocalRefusal(
      "charge_schedule_unreadable",
      "The car's charge_schedules list was missing or malformed; nothing was sent.",
      CHARGE_UNREADABLE_HINT,
    );
  }
  return rows;
}

function findScheduleRow(rows: unknown[], id: number): Record<string, unknown> | undefined {
  for (const row of rows) {
    if (row && typeof row === "object" && !Array.isArray(row) && scheduleId((row as Record<string, unknown>).id) === id) {
      return row as Record<string, unknown>;
    }
  }
  return undefined;
}

async function readChargeScheduleRows(ctx: ToolContext, vin: string): Promise<unknown[]> {
  const data = await liveOrRefuse(ctx, vin, ["charge_schedule_data"], "charge_schedule_unreadable",
    "Could not read the car's charge schedules", true, CHARGE_UNREADABLE_HINT);
  return chargeScheduleRows(data);
}

function savedEnabledFlag(row: Record<string, unknown>): boolean | undefined {
  return typeof row.enabled === "boolean" ? row.enabled : undefined;
}

function incompleteRewriteMessage(row: Record<string, unknown>): string {
  if (!parseSavedChargeLocation(row)) {
    return "The saved charge schedule is missing its location, so it cannot be rewritten; nothing was sent.";
  }
  return "The saved charge schedule is missing fields needed to rewrite it; nothing was sent.";
}

async function loadSavedChargeLocation(ctx: ToolContext, vin: string, id: number): Promise<SavedChargeLocation> {
  const rows = await readChargeScheduleRows(ctx, vin);
  const row = findScheduleRow(rows, id);
  const match = row ? parseSavedChargeLocation(row) : undefined;
  if (!match) {
    throw new LocalRefusal(
      row ? "charge_schedule_incomplete" : "charge_schedule_not_found",
      row
        ? "The saved charge schedule is missing its location, so it cannot be updated without lat and lon; nothing was sent."
        : `No charge schedule with id ${id} is saved in the car; nothing was sent.`,
      chargeLoadHint("update_location"),
    );
  }
  return match;
}

async function loadSavedChargeRow(ctx: ToolContext, vin: string, id: number): Promise<Record<string, unknown>> {
  const rows = await readChargeScheduleRows(ctx, vin);
  const row = findScheduleRow(rows, id);
  if (!row) {
    throw new LocalRefusal(
      "charge_schedule_not_found",
      `No charge schedule with id ${id} is saved in the car; nothing was sent.`,
      chargeLoadHint("rewrite"),
    );
  }
  return row;
}

function parseRewriteSchedule(row: Record<string, unknown>): SavedChargeSchedule {
  if (savedDaysAreZero(row.days_of_week)) {
    throw new LocalRefusal(
      "charge_schedule_incomplete",
      "The saved charge schedule has days_of_week 0, which tesla-http-proxy cannot encode (getDays needs a day-name string); nothing was sent.",
      chargeLoadHint("rewrite"),
    );
  }
  const match = parseSavedChargeSchedule(row);
  if (!match) {
    throw new LocalRefusal(
      "charge_schedule_incomplete",
      incompleteRewriteMessage(row),
      chargeLoadHint("rewrite"),
    );
  }
  return match;
}

/**
 * Gear check for vent (fails closed). "parked" only when drive_state is present and either
 * shift_state === "P", or shift_state is explicitly null AND speed is 0 or null (a parked car
 * often reports no gear). A missing/empty/null drive_state, a missing shift_state, or null gear
 * without a speed field is "gear_unknown"; a gear other than P, or null gear with a non-zero speed,
 * is "not_parked".
 */
export type ParkCheck = "parked" | "not_parked" | "gear_unknown";
export function parkCheck(data: unknown): ParkCheck {
  if (!data || typeof data !== "object" || Array.isArray(data)) return "gear_unknown";
  const ds = (data as Record<string, unknown>).drive_state;
  if (!ds || typeof ds !== "object" || Array.isArray(ds)) return "gear_unknown";
  const d = ds as Record<string, unknown>;
  if (!("shift_state" in d)) return "gear_unknown";
  const g = d.shift_state;
  if (g === "P") return "parked";
  if (g === null) {
    if (!("speed" in d)) return "gear_unknown";
    if (d.speed === 0 || d.speed === null) return "parked";
    if (typeof d.speed === "number" && Number.isFinite(d.speed)) return "not_parked";
    return "gear_unknown";
  }
  if (typeof g === "string" && g !== "") return "not_parked";
  return "gear_unknown";
}

/** One live vehicle_data read for a send-time check; any failure refuses (fails closed). */
async function liveOrRefuse(ctx: ToolContext, vin: string, endpoints: string[], code: string, what: string, fresh = false, hint = "Try again in a moment; the check is required before this command."): Promise<Record<string, unknown>> {
  try {
    return (await ctx.fleet.vehicleDataLive(vin, endpoints, undefined, fresh ? { fresh: true } : undefined)).data;
  } catch (e) {
    if (e instanceof LocalRefusal) throw e;
    if (e instanceof FleetApiError && e.info.code === "missing_scope") throw e;
    throw new LocalRefusal(code, `${what}; nothing was sent.`, hint);
  }
}

const MEDIA = [
  ["media_toggle_playback", "Play or pause the current media."],
  ["media_next_track", "Skip to the next track."],
  ["media_prev_track", "Go back to the previous track."],
  ["media_next_fav", "Go to the next favorite."],
  ["media_prev_fav", "Go to the previous favorite."],
  ["media_volume_up", "Turn the volume up one step."],
  ["media_volume_down", "Turn the volume down one step."],
] as const;

const MEDIA_SPECS: CommandSpec[] = MEDIA.map(([name, d]) => ({
  name, endpoint: name, scope: "vehicle_cmds", readBack: "get_media_state",
  description: `${d} The car needs someone in it and mobile access on.`,
}));

const SPECS: CommandSpec[] = [
  {
    name: "door_lock", endpoint: "door_lock", scope: "vehicle_cmds", readBack: "get_closures",
    description: "Lock the vehicle.",
  },
  {
    name: "door_unlock", endpoint: "door_unlock", scope: "vehicle_cmds", readBack: "get_closures",
    requireExplicitVin: true,
    description: "Unlock the vehicle. Needs an explicit vin. Make sure the user really wants the car unlocked.",
  },
  {
    name: "actuate_trunk", endpoint: "actuate_trunk", scope: "vehicle_cmds", readBack: "get_closures",
    requireExplicitVin: true,
    description: "Open the front trunk (frunk) or open/close the rear trunk. Needs an explicit vin. The frunk usually cannot be closed remotely.",
    properties: { which_trunk: { type: "string", enum: ["front", "rear"] } },
    required: ["which_trunk"],
    build: (a) => {
      if (a.which_trunk !== "front" && a.which_trunk !== "rear") bad("which_trunk must be front or rear");
      return { body: { which_trunk: a.which_trunk } };
    },
  },
  {
    name: "climate_start", endpoint: "auto_conditioning_start", scope: "vehicle_cmds", readBack: "get_climate",
    description: "Start climate at the current set points. For a plain 'turn on the heat / warm up the car' use climate_warm_up.",
  },
  {
    name: "climate_stop", endpoint: "auto_conditioning_stop", scope: "vehicle_cmds", readBack: "get_climate",
    description: "Stop climate preconditioning.",
  },
  {
    name: "set_temps", endpoint: "set_temps", scope: "vehicle_cmds", readBack: "get_climate",
    description: `Set cabin temperature set points (sent in Celsius, clamped to ${MIN_TEMP_C}-${MAX_TEMP_C} C).`,
    properties: {
      driver_temp: { type: "number" },
      passenger_temp: { type: "number", description: "Default: same as driver_temp." },
      unit: { type: "string", enum: ["C", "F"], description: "Default C." },
    },
    required: ["driver_temp"],
    build: (a) => {
      const d = toCelsius(num(a.driver_temp, "driver_temp"), a.unit);
      const p = a.passenger_temp === undefined ? d : toCelsius(num(a.passenger_temp, "passenger_temp"), a.unit);
      return { body: { driver_temp: d, passenger_temp: p } };
    },
  },
  {
    name: "set_seat_heater", endpoint: "remote_seat_heater_request", scope: "vehicle_cmds", readBack: "get_climate",
    description: "Set one seat heater level 0-3 (0 = off). Climate must be on for it to take effect.",
    properties: {
      seat: { type: "string", enum: Object.keys(SEATS), description: "driver/front_left, passenger/front_right, rear_left, rear_center, rear_right, third_row_left, third_row_right." },
      level: { type: "integer", minimum: 0, maximum: 3 },
    },
    required: ["seat", "level"],
    build: (a) => {
      if (typeof a.seat !== "string" || !(a.seat in SEATS)) bad(`seat must be one of ${Object.keys(SEATS).join(", ")}`);
      return { body: seatHeaterBody(SEATS[a.seat as string], int(a.level, "level", 0, 3)) };
    },
  },
  {
    name: "set_steering_wheel_heater", endpoint: "remote_steering_wheel_heater_request", scope: "vehicle_cmds", readBack: "get_climate",
    description: "Turn the steering wheel heater on or off. Climate must be on.",
    properties: ON_PROP, required: ["on"],
    build: (a) => ({ body: { on: bool(a.on, "on") } }),
  },
  {
    name: "set_cabin_overheat_protection", endpoint: "set_cabin_overheat_protection", scope: "vehicle_cmds", readBack: "get_climate",
    description: "Cabin overheat protection on/off; fan_only=true uses the fan without A/C.",
    properties: { ...ON_PROP, fan_only: { type: "boolean", description: "Default false." } },
    required: ["on"],
    build: (a) => ({ body: { on: bool(a.on, "on"), fan_only: a.fan_only === undefined ? false : bool(a.fan_only, "fan_only") } }),
  },
  {
    name: "set_defrost_max", endpoint: "set_preconditioning_max", scope: "vehicle_cmds", readBack: "get_climate",
    description: "Max defrost / preconditioning on or off (front defrost and max heat).",
    properties: ON_PROP, required: ["on"],
    build: (a) => ({ body: { on: bool(a.on, "on") } }),
  },
  {
    name: "set_sentry_mode", endpoint: "set_sentry_mode", scope: "vehicle_cmds", readBack: "get_closures",
    description: "Sentry mode on or off (keeps the car awake while on).",
    properties: ON_PROP, required: ["on"],
    build: (a) => ({ body: { on: bool(a.on, "on") } }),
  },
  {
    name: "flash_lights", endpoint: "flash_lights", scope: "vehicle_cmds", readBack: "get_vehicle_state",
    description: "Briefly flash the headlights.",
  },
  {
    name: "honk_horn", endpoint: "honk_horn", scope: "vehicle_cmds", readBack: "get_vehicle_state",
    description: "Honk the horn once (noisy: make sure the user means it).",
  },
  {
    name: "charge_start", endpoint: "charge_start", scope: "vehicle_charging_cmds", readBack: "get_battery_charge",
    description: "Start charging (vehicle must be plugged in).",
  },
  {
    name: "charge_stop", endpoint: "charge_stop", scope: "vehicle_charging_cmds", readBack: "get_battery_charge",
    description: "Stop charging.",
  },
  {
    name: "set_charge_limit", endpoint: "set_charge_limit", scope: "vehicle_charging_cmds", readBack: "get_battery_charge",
    description: "Set the charge limit percent (50-100). Does not start charging.",
    properties: { percent: { type: "integer", minimum: 50, maximum: 100 } },
    required: ["percent"],
    build: (a) => ({ body: { percent: int(a.percent, "percent", 50, 100) } }),
  },
  {
    name: "set_charging_amps", endpoint: "set_charging_amps", scope: "vehicle_charging_cmds", readBack: "get_battery_charge",
    description: `Set the charging current in amps (${MIN_CHARGING_AMPS}-${MAX_CHARGING_AMPS}; the car caps it at what the charger allows).`,
    properties: { charging_amps: { type: "integer", minimum: MIN_CHARGING_AMPS, maximum: MAX_CHARGING_AMPS } },
    required: ["charging_amps"],
    build: (a) => ({ body: { charging_amps: int(a.charging_amps, "charging_amps", MIN_CHARGING_AMPS, MAX_CHARGING_AMPS) } }),
  },
  {
    name: "charge_port_door_open", endpoint: "charge_port_door_open", scope: "vehicle_charging_cmds", readBack: "get_battery_charge",
    description: "Open the charge port door (also unlatches a connected cable on some models).",
  },
  {
    name: "charge_port_door_close", endpoint: "charge_port_door_close", scope: "vehicle_charging_cmds", readBack: "get_battery_charge",
    description: "Close the charge port door.",
  },
  {
    name: "share_navigation", endpoint: "navigation_request", scope: "vehicle_cmds", readBack: "get_vehicle_state",
    description: "Send a destination to the vehicle's navigation: either an address/place text, or lat+lon. Both go through navigation_request, sent straight to the Fleet API (Tesla's tesla-http-proxy marks it REST-only); coordinates are shared as the text \"lat,lon\" for the car's navigation to resolve (not field-tested yet: ask the person whether the car showed the place). Pass one or the other; both is refused. For a multi-stop trip use share_navigation_waypoints with Google Place IDs.",
    properties: {
      destination: { type: "string", description: "Address or place name." },
      lat: { type: "number", description: "Latitude (-90 to 90). Pass with lon instead of destination." },
      lon: { type: "number", description: "Longitude (-180 to 180)." },
    },
    build: (a) => {
      let text: string;
      let shown: string;
      const hasCoords = a.lat !== undefined || a.lon !== undefined;
      if (hasCoords && a.destination !== undefined) bad("pass either destination text or lat+lon, not both");
      if (hasCoords) {
        const { lat, lon } = coords(a);
        text = `${round6(lat)},${round6(lon)}`;
        shown = "[coordinates, not echoed]";
      } else {
        if (typeof a.destination !== "string" || !a.destination.trim()) bad("pass destination text or lat+lon");
        text = (a.destination as string).trim();
        shown = "[address text, not echoed]";
      }
      return { body: shareBody(text), preview: { destination: shown } };
    },
  },
  {
    name: "share_navigation_waypoints", endpoint: "navigation_waypoints_request", scope: "vehicle_cmds", readBack: "get_vehicle_state",
    description: `Send an ordered multi-stop trip to the vehicle's navigation (Fleet API navigation_waypoints_request). Pass place_ids: bare Google Place IDs in travel order (last = final destination; earlier = intermediate stops). Same encoding as Home Assistant tesla_fleet.navigate_to_waypoints: the body is waypoints="refId:<id>,refId:<id>,...". Not addresses, coordinates or map links (no geocoding here; get IDs from Google's Place ID Finder). Max ${MAX_NAVIGATION_WAYPOINTS} stops. Signed via your tesla-http-proxy; stock tagged proxies have no handler yet (proxy_too_old until the operator deploys a build that implements the command, e.g. vehicle-command PR #443). Place IDs are never echoed.`,
    properties: {
      place_ids: {
        type: "array",
        items: { type: "string" },
        minItems: 1,
        maxItems: MAX_NAVIGATION_WAYPOINTS,
        description: `Bare Google Place IDs in travel order (1-${MAX_NAVIGATION_WAYPOINTS}). No refId: prefix. Last is the final destination.`,
      },
    },
    required: ["place_ids"],
    notes: [
      "Needs a tesla-http-proxy that implements navigation_waypoints_request (stock tagged releases answer invalid_command / proxy_too_old). Not REST-only: modern cars need the Vehicle Command Protocol via the proxy.",
      "Caller supplies Google Place IDs; this tool does not geocode addresses or coordinates (that would need a Google API key).",
      "Community reports: keep to about nine unique stops; the driver may still need to tap Start on the car screen.",
    ],
    build: (a) => {
      const { waypoints, stopCount } = encodeNavigationWaypoints(a.place_ids);
      return {
        body: { waypoints },
        preview: { body: { waypoints: `[${stopCount} Google Place ID${stopCount === 1 ? "" : "s"}, not echoed]`, stopCount } },
      };
    },
  },
  {
    name: "trigger_homelink", endpoint: "trigger_homelink", scope: "vehicle_cmds", readBack: "get_security_status",
    description: "Press HomeLink (garage door / gate) once. ONLY when the person explicitly asks right now: never from a routine, schedule, geofence, arrival trigger or an agent's own idea. Before sending, one live read checks that the car reports a HomeLink device nearby (refused otherwise). lat/lon = where the car is (the car checks it is near the programmed device); omit both to use the car's own live location (needs location on). Coordinates are never echoed.",
    properties: {
      lat: { type: "number", description: "Car latitude. Omit lat and lon to use the vehicle's live location." },
      lon: { type: "number", description: "Car longitude." },
    },
    extraChecks: ["live vehicle_state: homelink_nearby must be true (1 data read; also drive_state + location_data when lat/lon are omitted)"],
    build: (a) => {
      if (a.lat === undefined && a.lon === undefined) {
        return { body: {}, preview: { body: { lat: "[vehicle location, read at send time]", lon: "[vehicle location, read at send time]" } } };
      }
      const { lat, lon } = coords(a);
      return { body: { lat, lon }, preview: { body: { lat: "[coordinates, not echoed]", lon: "[coordinates, not echoed]" } } };
    },
    sendPlan: async (a, vin, ctx, built) => {
      const useCar = a.lat === undefined && a.lon === undefined;
      if (useCar && !ctx.config.locationEnabled) {
        throw new LocalRefusal("location_required", "trigger_homelink without lat/lon needs the vehicle's location, but location is off; nothing was sent.",
          "Pass lat and lon, or turn location on (TESLA_FLEET_ENABLE_LOCATION).");
      }
      const endpoints = useCar ? ["vehicle_state", "location_data", "drive_state"] : ["vehicle_state"];
      const data = await liveOrRefuse(ctx, vin, endpoints, "homelink_state_unknown", "Could not read whether a HomeLink device is nearby");
      const vs = (data.vehicle_state ?? {}) as Record<string, unknown>;
      if (vs.homelink_nearby !== true) {
        throw new LocalRefusal("homelink_not_nearby",
          vs.homelink_nearby === false
            ? "The car does not report a HomeLink device nearby; nothing was sent."
            : "The car did not report HomeLink state (no HomeLink, or unknown); nothing was sent.",
          "HomeLink only works next to a programmed device. Ask the person to use the button on the car's screen.");
      }
      if (!useCar) return built;
      const d = (data.drive_state ?? {}) as Record<string, unknown>;
      if (typeof d.latitude !== "number" || typeof d.longitude !== "number") {
        throw new LocalRefusal("location_unavailable", "The car's location was not available; nothing was sent.", "Pass lat and lon instead.");
      }
      return { ...built, steps: [{ endpoint: "trigger_homelink", body: { lat: d.latitude, lon: d.longitude } }] };
    },
  },
  {
    name: "window_control", endpoint: "window_control", scope: "vehicle_cmds", readBack: "get_closures",
    requireExplicitVin: true,
    description: "Vent (open a crack) or close all windows. Needs an explicit vin. vent is refused unless a live read shows the car in Park (shift_state P, or no gear reported and not moving); if the gear cannot be read, vent is refused. close has no pre-check.",
    properties: { command: { type: "string", enum: ["vent", "close"] } },
    required: ["command"],
    extraChecks: ["vent only: live drive_state shift_state must be P, or explicitly null with speed 0/null; anything else is refused (1 data read)"],
    build: (a) => {
      if (a.command !== "vent" && a.command !== "close") bad("command must be vent or close");
      return { body: { command: a.command } };
    },
    sendPlan: async (a, vin, ctx, built) => {
      if (a.command !== "vent") return built;
      const data = await liveOrRefuse(ctx, vin, ["drive_state"], "gear_unknown", "Could not read the gear, so vent was not sent");
      const check = parkCheck(data);
      if (check === "gear_unknown") {
        throw new LocalRefusal("gear_unknown", "Could not confirm the car is in Park (no gear reported), so vent was not sent; nothing was sent.",
          "Venting is only sent when a live read shows the car in Park.");
      }
      if (check === "not_parked") {
        const d = (data as Record<string, unknown>).drive_state as Record<string, unknown>;
        throw new LocalRefusal("not_parked", "The car is not in Park, so the windows were not vented; nothing was sent.",
          "Venting is only sent while the car is parked.", { shift_state: d.shift_state ?? null });
      }
      return built;
    },
  },
  {
    name: "set_cop_temp", endpoint: "set_cop_temp", scope: "vehicle_cmds", readBack: "get_climate",
    description: "Set the Cabin Overheat Protection activation temperature: low (30 C / 90 F), medium (35 C / 95 F) or high (40 C / 100 F). Does not turn COP on (use set_cabin_overheat_protection).",
    properties: { level: { type: "string", enum: ["low", "medium", "high"] } },
    required: ["level"],
    notes: ["cop_temp shown for a car that takes signed commands (proxy enum: low 1, medium 2, high 3). A car that does not take them gets the Fleet API docs' numbers (low 0, medium 1, high 2), chosen at send time from fleet_status; unknown = refused."],
    build: (a) => {
      const level = copLevel(a.level);
      return { body: { cop_temp: COP_PROTO[level] }, preview: { body: { cop_temp: COP_PROTO[level] }, copLevel: level } };
    },
    sendPlan: async (a, vin, ctx, built) => {
      const level = copLevel(a.level);
      const fs = await ctx.fleet.fleetStatus(vin);
      if (fs.commandProtocolRequired === true) return built;
      if (fs.commandProtocolRequired === false) {
        return { ...built, steps: [{ endpoint: "set_cop_temp", body: { cop_temp: COP_REST[level] } }] };
      }
      throw new LocalRefusal("cop_mapping_unknown",
        "Could not tell whether this car takes signed commands, so the COP level number is ambiguous; nothing was sent.",
        "Check get_fleet_status (vehicle_command_protocol_required) and try again.");
    },
  },
  {
    name: "set_climate_keeper_mode", endpoint: "set_climate_keeper_mode", scope: "vehicle_cmds", readBack: "get_climate",
    description: "Climate keeper: off, on (Keep mode), dog (Dog mode) or camp (Camp mode). Keeps climate running while parked; uses battery.",
    properties: { mode: { type: "string", enum: Object.keys(CLIMATE_KEEPER) } },
    required: ["mode"],
    build: (a) => {
      if (typeof a.mode !== "string" || !Object.hasOwn(CLIMATE_KEEPER, a.mode)) bad("mode must be off, on, dog or camp");
      return { body: { climate_keeper_mode: CLIMATE_KEEPER[a.mode as string] } };
    },
  },
  {
    name: "set_auto_seat_climate", endpoint: "remote_auto_seat_climate_request", scope: "vehicle_cmds", readBack: "get_climate",
    description: "Turn automatic seat heating/cooling on or off for the driver or front passenger seat. Climate must be on.",
    properties: { seat: { type: "string", enum: ["driver", "passenger"] }, ...ON_PROP },
    required: ["seat", "on"],
    build: (a) => {
      if (a.seat !== "driver" && a.seat !== "passenger") bad("seat must be driver or passenger");
      return { body: { auto_seat_position: AUTO_SEAT[a.seat as string], auto_climate_on: bool(a.on, "on") } };
    },
  },
  ...MEDIA_SPECS,
  {
    name: "adjust_volume", endpoint: "adjust_volume", scope: "vehicle_cmds", readBack: "get_media_state",
    description: `Set the media volume to an absolute level ${MIN_VOLUME}-${MAX_VOLUME} (out of range is refused). The car needs someone in it and mobile access on.`,
    properties: { volume: { type: "number", minimum: MIN_VOLUME, maximum: MAX_VOLUME } },
    required: ["volume"],
    build: (a) => {
      const v = num(a.volume, "volume");
      if (v < MIN_VOLUME || v > MAX_VOLUME) bad(`volume must be from ${MIN_VOLUME} to ${MAX_VOLUME}`);
      return { body: { volume: v } };
    },
  },
  {
    name: "add_precondition_schedule", endpoint: "add_precondition_schedule", scope: "vehicle_cmds", readBack: "get_schedules",
    description: "Create or update an in-car preconditioning (departure) schedule, like the Tesla app Schedule screen. Needs tesla-http-proxy v0.2.1 or newer. Required: days_of_week, enabled, lat, lon, and either precondition_time (minutes after midnight, car local) or departure (HH:MM, same as get_schedules). Optional: one_time, id (omit to create; pass an existing id from get_schedules to update), name. Updating by id REPLACES the whole schedule: pass every field again; ask the person for the schedule's location (get_schedules does not return it; never substitute the car's current position); pass one_time explicitly (omitted = false). The stock proxy drops name (the car keeps no name you send). lat/lon are the schedule's location (the car only runs it nearby); previews and dry-runs never echo them. Only when the person asks to set or change a schedule now — never from a routine, geofence or an agent's own plan.",
    properties: {
      days_of_week: {
        description: 'Days the schedule runs: "All", "Weekdays", a comma-separated list (e.g. "Mon,Wed" or "Weekdays,Sat"), a list of day names as get_schedules returns in `days`, or the bitmask integer from get_schedules `days_of_week` (Sun=1 … Sat=64). Tokens are combined.',
        oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }, { type: "integer", minimum: 1, maximum: 127 }],
      },
      enabled: { type: "boolean", description: "Whether the schedule is considered for execution." },
      lat: { type: "number", minimum: -90, maximum: 90, description: "Latitude of the schedule location. Required, also on an update (ask the person; never the car's current position). Not echoed in previews or dry-runs." },
      lon: { type: "number", minimum: -180, maximum: 180, description: "Longitude of the schedule location. Required, also on an update. Not echoed in previews or dry-runs." },
      precondition_time: { type: "integer", minimum: MIN_PRECONDITION_TIME, maximum: MAX_PRECONDITION_TIME, description: "Minutes after midnight (0–1439) when preconditioning should finish (car local time). Pass this or departure, not both." },
      departure: { type: "string", description: 'Departure time as HH:MM (car local), matching get_schedules. Pass this or precondition_time, not both.' },
      one_time: { type: "boolean", description: "When true, run once then clear. Omitted = false, also on an update by id, so pass it explicitly when updating a one-time schedule." },
      id: { type: "integer", minimum: 1, description: "Existing schedule id from get_schedules to update (replaces that whole schedule). Omit to create (the proxy assigns an id)." },
      name: { type: "string", minLength: 1, maxLength: MAX_SCHEDULE_NAME_LENGTH, description: "Optional display name, no control characters. The stock tesla-http-proxy drops it (never sets the schedule name); only a proxy that reads name forwards it." },
    },
    required: ["days_of_week", "enabled", "lat", "lon"],
    notes: [
      "days_of_week is sent as a string the stock tesla-http-proxy getDays parser accepts (All, Weekdays, or comma-joined day names; Tue/Thu become Tues/Thurs).",
      "Time is always sent as precondition_time in minutes; departure HH:MM is converted locally.",
      "Update by id replaces the whole schedule: location from the person (not the car's current position), one_time explicit (omitted = false). The stock proxy drops name.",
      "Coordinates are required and not echoed in previews or dry-runs. Read schedules back with get_schedules (locations stay omitted there).",
      "Needs tesla-http-proxy v0.2.1 or newer (teslamotors/vehicle-command PR #305).",
    ],
    build: (a) => buildAddPreconditionSchedule(a),
  },
  {
    name: "remove_precondition_schedule", endpoint: "remove_precondition_schedule", scope: "vehicle_cmds", readBack: "get_schedules",
    description: "Remove an in-car preconditioning (departure) schedule by id (from get_schedules). Needs tesla-http-proxy v0.2.1 or newer. Only when the person asks to remove a schedule now — never from a routine or an agent's own plan.",
    properties: {
      id: { type: "integer", minimum: 1, description: "Schedule id from get_schedules preconditionSchedules[].id." },
    },
    required: ["id"],
    build: (a) => ({ body: { id: int(a.id, "id", 1, Number.MAX_SAFE_INTEGER) } }),
  },
  {
    name: "add_charge_schedule", endpoint: "add_charge_schedule", scope: "vehicle_charging_cmds", readBack: "get_schedules",
    description: "Create or update a location-based charging schedule, like the Tesla app Schedule screen. Needs tesla-http-proxy v0.2.1 or newer (handlers present in v0.4.1) and the vehicle_charging_cmds scope. Required: days_of_week, enabled, start_enabled, end_enabled. At least one of start_enabled or end_enabled must be true. When start_enabled, pass start_time (minutes after midnight, car local) or start (HH:MM, same as get_schedules). When end_enabled, pass end_time or end. lat/lon are required to create; on an update by id they may be omitted, and the saved location is read from the car at send time (get_schedules does not return it; never substitute the car's current position). Optional: one_time, id (omit to create; pass an existing id from get_schedules to update), name. Updating by id REPLACES days, times, enabled and one_time: pass those fields again; pass one_time explicitly (omitted = false). Setting enabled false only causes charging to start on plug-in if no other schedule at that location is still enabled. The stock tesla-http-proxy drops name on write. To turn a saved schedule off or back on without re-entering its settings, use set_charge_schedule_enabled. Previews and dry-runs never echo coordinates. Only when the person asks to set or change a schedule now — never from a routine, geofence or an agent's own plan.",
    properties: {
      days_of_week: {
        description: 'Days the schedule runs: "All", "Weekdays", a comma-separated list (e.g. "Mon,Wed" or "Weekdays,Sat"), a list of day names as get_schedules returns in `days`, or the bitmask integer from get_schedules `days_of_week` (Sun=1 … Sat=64). Tokens are combined.',
        oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }, { type: "integer", minimum: 1, maximum: 127 }],
      },
      enabled: { type: "boolean", description: "Whether the schedule is considered for execution. false starts charging on plug-in at that location only if no other schedule there is still enabled." },
      start_enabled: { type: "boolean", description: "Whether charging should wait until the start time. At least one of start_enabled or end_enabled must be true." },
      end_enabled: { type: "boolean", description: "Whether charging should stop at the end time. At least one of start_enabled or end_enabled must be true." },
      start_time: { type: "integer", minimum: MIN_SCHEDULE_MINUTES, maximum: MAX_SCHEDULE_MINUTES, description: "Start time as minutes after midnight (0–1439, car local). Pass this or start, not both. Required when start_enabled is true." },
      start: { type: "string", description: "Start time as HH:MM (car local), matching get_schedules. Pass this or start_time, not both." },
      end_time: { type: "integer", minimum: MIN_SCHEDULE_MINUTES, maximum: MAX_SCHEDULE_MINUTES, description: "End time as minutes after midnight (0–1439, car local). Pass this or end, not both. Required when end_enabled is true." },
      end: { type: "string", description: "End time as HH:MM (car local), matching get_schedules. Pass this or end_time, not both." },
      lat: { type: "number", minimum: -90, maximum: 90, description: "Latitude of the schedule location. Required to create. On an update by id, omit lat and lon to keep the saved location (read from the car at send time). Not echoed in previews or dry-runs." },
      lon: { type: "number", minimum: -180, maximum: 180, description: "Longitude of the schedule location. Required to create. On an update by id, omit with lat to keep the saved location. Not echoed in previews or dry-runs." },
      one_time: { type: "boolean", description: "When true, run once then clear. Omitted = false, also on an update by id, so pass it explicitly when updating a one-time schedule." },
      id: { type: "integer", minimum: 1, description: "Existing schedule id from get_schedules to update (replaces days, times, enabled and one_time). Omit to create (the proxy assigns an id)." },
      name: { type: "string", minLength: 1, maxLength: MAX_SCHEDULE_NAME_LENGTH, description: "Optional display name, no control characters. The stock tesla-http-proxy drops it (never sets the schedule name); only a proxy that reads name forwards it." },
    },
    required: ["days_of_week", "enabled", "start_enabled", "end_enabled"],
    extraChecks: ["on an update by id without lat/lon: one fresh live charge_schedule_data read for the saved location (never returned)"],
    notes: [
      "days_of_week is sent as a string the stock tesla-http-proxy getDays parser accepts (All, Weekdays, or comma-joined day names; Tue/Thu become Tues/Thurs).",
      "Times are always sent as start_time / end_time in minutes; start / end HH:MM are converted locally.",
      "At least one of start_enabled or end_enabled must be true.",
      "Create requires lat/lon. Update by id may omit them so the saved location is kept without putting it in get_schedules or in this tool's output.",
      "enabled false starts charging on plug-in only if no other schedule at that location is still enabled.",
      "Update by id replaces days, times, enabled and one_time: pass those again; one_time omitted = false.",
      "Optional name is validated and forwarded; the stock tesla-http-proxy drops it on write.",
      "To disable or re-enable without re-entering days, times or location, use set_charge_schedule_enabled.",
      "Needs tesla-http-proxy v0.2.1 or newer (teslamotors/vehicle-command PR #305; included in v0.4.1) and vehicle_charging_cmds.",
    ],
    build: (a) => buildAddChargeSchedule(a),
    sendPlan: async (_a, vin, ctx, built) => {
      const body = built.steps[0].body;
      if (typeof body.lat === "number" && typeof body.lon === "number") return built;
      const id = body.id;
      if (typeof id !== "number") {
        throw new LocalRefusal("invalid_arguments", "lat and lon are required when creating a charge schedule; nothing was sent.");
      }
      const saved = await loadSavedChargeLocation(ctx, vin, id);
      const next: Record<string, unknown> = { ...body, lat: saved.lat, lon: saved.lon };
      if (next.name === undefined && saved.name !== undefined) next.name = saved.name;
      return { ...built, steps: [{ endpoint: "add_charge_schedule", body: next }] };
    },
  },
  {
    name: "set_charge_schedule_enabled", endpoint: "add_charge_schedule", scope: "vehicle_charging_cmds", readBack: "get_schedules",
    description: "Enable or disable an existing location-based charging schedule by id (from get_schedules). Disable so the car charges as soon as it is plugged in at that location, but only if no other schedule at that location is still enabled; enable to restore scheduled charging. The saved location, days, time window, one_time flag and name are read from the car and written back unchanged; they are not returned, and get_schedules still omits locations. If the schedule is already in the requested enabled state, nothing is sent. The stock tesla-http-proxy drops name on write. Needs tesla-http-proxy v0.2.1 or newer (present in v0.4.1) and the vehicle_charging_cmds scope. Only when the person asks to change charging now — never from a routine, geofence or an agent's own plan.",
    properties: {
      id: { type: "integer", minimum: 1, description: "Schedule id from get_schedules chargeSchedules[].id." },
      enabled: { type: "boolean", description: "true = scheduled charging; false = charge as soon as the car is plugged in at that location, only if no other schedule there is still enabled." },
    },
    required: ["id", "enabled"],
    extraChecks: ["one fresh live charge_schedule_data read: saved location, days and time window (locations never returned)"],
    notes: [
      "Sends add_charge_schedule with the saved schedule rewritten and only enabled changed.",
      "The owner does not re-enter location, days or the time window. Those values are read from the car at send time and never echoed.",
      "If the saved schedule is already in the requested enabled state, the rewrite is skipped.",
      "Disabling one schedule starts charging on plug-in only if no other schedule at that location is still enabled.",
      "The stock tesla-http-proxy drops name on write.",
      "Needs tesla-http-proxy v0.2.1 or newer (included in v0.4.1) and vehicle_charging_cmds.",
    ],
    build: (a) => {
      const id = int(a.id, "id", 1, Number.MAX_SAFE_INTEGER);
      const enabled = bool(a.enabled, "enabled");
      return {
        body: { id, enabled },
        preview: {
          body: {
            id,
            enabled,
            lat: COORD_FROM_CAR,
            lon: COORD_FROM_CAR,
            days_of_week: "[saved days, read at send time]",
            start_enabled: "[saved start_enabled, read at send time]",
            end_enabled: "[saved end_enabled, read at send time]",
            start_time: "[saved start, read at send time]",
            end_time: "[saved end, read at send time]",
            one_time: "[saved one_time, read at send time]",
            name: "[saved name, read at send time]",
          },
        },
      };
    },
    sendPlan: async (a, vin, ctx) => {
      const id = int(a.id, "id", 1, Number.MAX_SAFE_INTEGER);
      const enabled = bool(a.enabled, "enabled");
      const row = await loadSavedChargeRow(ctx, vin, id);
      if (savedEnabledFlag(row) === enabled) {
        return {
          steps: [],
          skipSend: {
            ok: true,
            sent: false,
            noop: true,
            command: "set_charge_schedule_enabled",
            vinLast4: vin.slice(-4),
            id,
            enabled,
            message: enabled
              ? "The charge schedule is already enabled; nothing was sent."
              : "The charge schedule is already disabled; nothing was sent.",
          },
        };
      }
      const saved = parseRewriteSchedule(row);
      const body = chargeScheduleBody(saved, enabled);
      return { steps: [{ endpoint: "add_charge_schedule", body }] };
    },
  },
  {
    name: "remove_charge_schedule", endpoint: "remove_charge_schedule", scope: "vehicle_charging_cmds", readBack: "get_schedules",
    description: "Remove a location-based charging schedule by id (from get_schedules). Needs tesla-http-proxy v0.2.1 or newer (present in v0.4.1) and the vehicle_charging_cmds scope. Only when the person asks to remove a schedule now — never from a routine or an agent's own plan.",
    properties: {
      id: { type: "integer", minimum: 1, description: "Schedule id from get_schedules chargeSchedules[].id." },
    },
    required: ["id"],
    build: (a) => ({ body: { id: int(a.id, "id", 1, Number.MAX_SAFE_INTEGER) } }),
  },
];

/** VIN without any network call (for dry-runs). */
export function offlineVin(args: ToolArgs, ctx: ToolContext, explicit?: boolean): string | undefined {
  if (typeof args.vin === "string" && args.vin.trim()) return args.vin.trim().toUpperCase();
  return explicit ? undefined : ctx.config.defaultVin?.toUpperCase();
}

export function requireIntent(args: ToolArgs): void {
  if (typeof args.user_request !== "string" || args.user_request.trim().length < 3) {
    throw new LocalRefusal("user_request_required",
      "confirm=true needs user_request: a short quote of the human's explicit request in this conversation. Nothing was sent.",
      "Commands are never sent from routines, schedules, triggers, or on the agent's own initiative.");
  }
}

export function pairingHint(ctx: ToolContext): string {
  const domain = ctx.config.keyDomain ?? "<your-domain>";
  return `Pair the app's virtual key in the Tesla app: https://www.tesla.com/_ak/${domain}`;
}

/** Which auth-helper flag adds a scope. */
export function scopeHint(scope: string): string {
  const flag = scope === "energy_cmds" ? "--energy-commands" : scope === "energy_device_data" ? "--energy" : "--commands";
  return `Add the ${scope} scope: re-run node scripts/auth-helper.mjs url ${flag}, sign in once, then reload the MCP server.`;
}

function isTimeout(e: unknown): boolean {
  const n = (e as { name?: string })?.name;
  return n === "TimeoutError" || n === "AbortError";
}

const NOT_SENT_NET = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"]);
const TLS_CODES = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME|ERR_TLS/;

/** Connection-level failure before any request reached the target: definitely not sent. */
export function connectFailure(e: unknown, target: "proxy" | "fleet" = "proxy"): { code: string; message: string } | undefined {
  const cause = (e as { cause?: { code?: string } })?.cause;
  const code = cause?.code ?? (e as { code?: string })?.code;
  if (!code) return undefined;
  if (target === "fleet") {
    if (NOT_SENT_NET.has(code)) return { code: "fleet_api_unreachable", message: `Could not connect to the Fleet API (${code}); nothing was sent.` };
    if (TLS_CODES.test(code)) return { code: "fleet_api_tls_error", message: `TLS check failed for the Fleet API (${code}); nothing was sent. Check the system clock, TESLA_FLEET_BASE_URL, and any TLS-intercepting proxy.` };
    return undefined;
  }
  if (NOT_SENT_NET.has(code)) return { code: "proxy_unreachable", message: `Could not connect to the command proxy (${code}); nothing was sent.` };
  if (TLS_CODES.test(code)) return { code: "proxy_tls_error", message: `TLS check failed for the command proxy (${code}); nothing was sent. Check TESLA_COMMAND_PROXY_CA_CERT (alias TESLA_FLEET_PROXY_CA_FILE) and the certificate's host name.` };
  return undefined;
}

/**
 * What a failed send means. not_sent: the connection never opened (refused, DNS, TLS).
 * unknown: the request may have reached the vehicle (timeout, 408, 5xx, reset mid-request,
 * or any other network error after connect). undefined: rethrow (local refusals, 4xx).
 */
export function classifySendFailure(e: unknown, target: "proxy" | "fleet" = "proxy"):
  | { kind: "not_sent"; code: string; message: string }
  | { kind: "unknown"; detail: string }
  | undefined {
  if (e instanceof LocalRefusal) return undefined;
  if (!e || typeof e !== "object" || !COMMAND_REQUEST_ERRORS.has(e)) return undefined; // failed before the command request
  if (isTimeout(e)) return { kind: "unknown", detail: "timeout" };
  if (e instanceof FleetApiError) {
    const st = e.info.status ?? 0;
    if (st === 408 || st >= 500) return { kind: "unknown", detail: `HTTP ${st}` };
    return undefined;
  }
  const cf = connectFailure(e, target);
  if (cf) return { kind: "not_sent", ...cf };
  const cause = (e as { cause?: { code?: string } })?.cause;
  const code = cause?.code ?? (e as { code?: string })?.code;
  return { kind: "unknown", detail: code ? `network error ${code}` : "network error" };
}

/** Steps planned for the climate_warm_up preset (cold-dependent steps resolved at send time). */
export type WarmUpPlan = { steps: Step[]; conditional: Array<Step & { when: string }> };

export function planWarmUp(args: ToolArgs, ctx: ToolContext, outsideC?: number): WarmUpPlan {
  const d = ctx.config.climate;
  const temp = args.temp === undefined ? d.tempC : toCelsius(num(args.temp, "temp"), args.unit);
  const seatArg = args.seat_heat ?? "auto";
  if (!(seatArg === "auto" || seatArg === "off" || (typeof seatArg === "number" && Number.isInteger(seatArg) && seatArg >= 0 && seatArg <= 3))) {
    bad("seat_heat must be auto, off, or a level 0-3");
  }
  const defArg = args.defrost ?? "auto";
  if (!(defArg === "auto" || defArg === true || defArg === false)) bad("defrost must be auto, true or false");
  const seatsArg = args.seats ?? d.seats;
  if (!(seatsArg === "driver" || seatsArg === "front" || seatsArg === "none")) bad("seats must be driver, front or none");

  const steps: Step[] = [
    { endpoint: "auto_conditioning_start", body: {} },
    { endpoint: "set_temps", body: { driver_temp: temp, passenger_temp: temp } },
  ];
  const conditional: Array<Step & { when: string }> = [];
  const positions = seatsArg === "front" ? [SEATS.driver, SEATS.passenger] : seatsArg === "driver" ? [SEATS.driver] : [];
  const cold = outsideC !== undefined && outsideC < d.coldBelowC;
  const level = typeof seatArg === "number" ? seatArg : d.seatLevel;
  for (const p of positions) {
    const s = { endpoint: "remote_seat_heater_request", body: seatHeaterBody(p, level) };
    if (typeof seatArg === "number") steps.push(s);
    else if (seatArg === "auto") {
      if (outsideC === undefined) conditional.push({ ...s, when: `outside temp below ${d.coldBelowC} C` });
      else if (cold && level > 0) steps.push(s);
    }
  }
  if (seatArg !== "off" && d.wheelWhenCold && positions.includes(SEATS.driver)) {
    const s = { endpoint: "remote_steering_wheel_heater_request", body: { on: true } };
    if (typeof seatArg === "number" && seatArg > 0) steps.push(s);
    else if (seatArg === "auto") {
      if (outsideC === undefined) conditional.push({ ...s, when: `outside temp below ${d.coldBelowC} C` });
      else if (cold) steps.push(s);
    }
  }
  const defrost = { endpoint: "set_preconditioning_max", body: { on: true } };
  if (defArg === true) steps.push(defrost);
  else if (defArg === "auto") {
    if (outsideC === undefined) conditional.push({ ...defrost, when: `outside temp below ${d.defrostBelowC} C` });
    else if (outsideC < d.defrostBelowC) steps.push(defrost);
  }
  return { steps, conditional };
}

function needsOutsideTemp(args: ToolArgs): boolean {
  return (args.seat_heat ?? "auto") === "auto" || (args.defrost ?? "auto") === "auto";
}

export type SendOpts = {
  name: string;
  /** Extra send-time checks listed in previews. */
  extraChecks?: string[];
  /** Extra notes shown in previews. */
  notes?: string[];
  /**
   * Local check run on a confirmed call before any network request (VIN lookup, online check,
   * fleet_status), so a refusal here costs nothing. Throw a LocalRefusal.
   */
  precheck?: (ctx: ToolContext) => void;
  scope: string;
  readBack: string;
  requireExplicitVin?: boolean;
  /** Static steps, or a planner that may read cached data first (warm-up). */
  plan: (vin: string | undefined, ctx: ToolContext) => Promise<Built>;
  previewPlan: () => Built & { conditional?: Array<Step & { when: string }> };
};

/** Dry-run request echo: VIN masked to the last 4, navigation destination not echoed. */
export function previewBody(s: Step, preview?: Record<string, unknown>): Record<string, unknown> {
  if (preview?.body && typeof preview.body === "object") return preview.body as Record<string, unknown>;
  return preview?.destination ? { destination: preview.destination } : s.body;
}

function requestOf(ctx: ToolContext, vin: string | undefined, s: Step, preview?: Record<string, unknown>) {
  const base = REST_ONLY_COMMANDS.has(s.endpoint) ? "<fleet base>" : ctx.config.proxyUrl ?? "<TESLA_COMMAND_PROXY_URL>";
  const body = previewBody(s, preview);
  return { method: "POST", url: `${base}/api/1/vehicles/${vin ? maskVin(vin) : "{vin}"}/command/${s.endpoint}`, body };
}

export async function runVehicle(args: ToolArgs, ctx: ToolContext, o: SendOpts): Promise<Record<string, unknown>> {
  if (args.confirm !== true) {
    const p = o.previewPlan();
    const vin = offlineVin(args, ctx, o.requireExplicitVin);
    const single = p.steps.length === 1 && !p.conditional?.length;
    return {
      dryRun: true,
      sent: false,
      command: o.name,
      ...(single
        ? { endpoint: `POST /api/1/vehicles/{vin}/command/${p.steps[0].endpoint}`, body: previewBody(p.steps[0], p.preview) }
        : { steps: p.steps.map((s) => ({ endpoint: s.endpoint, body: s.body })), ...(p.conditional?.length ? { conditionalSteps: p.conditional } : {}) }),
      vinLast4: vin ? vin.slice(-4) : o.requireExplicitVin ? "(explicit vin required)" : "(resolved at send time)",
      proxyConfigured: Boolean(ctx.config.proxyUrl),
      ...(p.steps.every((st) => REST_ONLY_COMMANDS.has(st.endpoint)) ? { transport: "Fleet API REST endpoint (REST-only command; no proxy, not signed)" } : {}),
      checksBeforeSend: ["vehicle online (no auto-wake)", "virtual key paired", "local rate limit", ...(o.extraChecks ?? [])],
      ...(o.notes ? { notes: o.notes } : {}),
      estimatedBillableCalls: `${p.steps.length + (p.conditional?.length ?? 0)} command(s) max + up to 3 small reads (state, fleet_status, cached data)`,
      toSend: "Ask the user to confirm, then call again with confirm=true and user_request.",
    };
  }
  requireIntent(args);
  o.precheck?.(ctx);
  if (ctx.config.dryRun) {
    const p = o.previewPlan();
    const vin = offlineVin(args, ctx, o.requireExplicitVin);
    if (o.requireExplicitVin && !vin) throw new LocalRefusal("vin_required", "This command needs an explicit vin (no default) because it can open the vehicle.");
    return {
      dryRun: true, dryRunMode: "TESLA_FLEET_DRY_RUN", sent: false, command: o.name,
      wouldSend: p.steps.map((s) => requestOf(ctx, vin, s, p.preview)),
      vinLast4: vin ? vin.slice(-4) : "(resolved at send time)",
      ...(p.conditional?.length ? { conditionalSteps: p.conditional.map((s) => ({ ...requestOf(ctx, vin, s), when: s.when })) } : {}),
      wouldCheckFirst: ["GET /api/1/vehicles/{vin} (must be online)", "POST /api/1/vehicles/fleet_status (key paired)", ...(o.extraChecks ?? [])],
      proxyConfigured: Boolean(ctx.config.proxyUrl),
      ...(p.steps.every((st) => REST_ONLY_COMMANDS.has(st.endpoint)) ? { transport: "Fleet API REST endpoint (REST-only command; no proxy, not signed)" } : {}),
      ...(o.notes ? { notes: o.notes } : {}),
      note: "Validated only; no network call was made.",
    };
  }
  const vin = await ctx.fleet.resolveVin(args.vin, { requireExplicit: o.requireExplicitVin });
  const restOnly = o.previewPlan().steps.every((s) => REST_ONLY_COMMANDS.has(s.endpoint));
  if (!ctx.config.proxyUrl && !restOnly) {
    throw new LocalRefusal("proxy_not_configured", "TESLA_COMMAND_PROXY_URL (or TESLA_FLEET_PROXY_URL) is not set; nothing was sent.",
      "Run your own tesla-http-proxy and set TESLA_COMMAND_PROXY_URL (or its alias TESLA_FLEET_PROXY_URL), plus TESLA_COMMAND_PROXY_CA_CERT (alias TESLA_FLEET_PROXY_CA_FILE) for a private CA (skill vehicle-fleet-setup).");
  }
  await ctx.fleet.requireOnline(vin);
  const fs = await ctx.fleet.fleetStatus(vin);
  if (fs.paired === false) {
    throw new LocalRefusal("virtual_key_missing", "This app's virtual key is not paired with the vehicle; nothing was sent.", pairingHint(ctx));
  }
  const planned = await o.plan(vin, ctx);
  if (planned.skipSend) return planned.skipSend;
  const { steps } = planned;
  const done: Array<Record<string, unknown>> = [];
  const multi = steps.length > 1;
  for (const s of steps) {
    try {
      const r = await ctx.fleet.command(vin, s.endpoint, s.body);
      const rawReason = typeof r.reason === "string" ? r.reason : "";
      const reason = normalizeCommandReason(rawReason);
      const raw = rawReason ? { rawReason } : {};
      if (r.result === true) { done.push({ endpoint: s.endpoint, ok: true }); continue; }
      const noop = noopMessage(s.endpoint, reason);
      if (noop) { done.push({ endpoint: s.endpoint, ok: true, noChange: true, reason, ...raw, message: noop }); continue; }
      const friendly = Object.hasOwn(REJECTION_REASON_TEXT, reason) ? ` (${REJECTION_REASON_TEXT[reason]})` : "";
      const fail = { ok: false, sent: true as boolean | "partial", command: o.name, vinLast4: vin.slice(-4), reason, ...raw, message: `Vehicle rejected the command: ${reason || "no reason given"}${friendly}` };
      return multi ? { ...fail, ...(done.length ? { sent: "partial", failedStepSent: true } : {}), failedStep: s.endpoint, completedSteps: done } : fail;
    } catch (e) {
      const partial = multi ? { failedStep: s.endpoint, completedSteps: done } : {};
      const sentField = (failed: boolean | "unknown") => (done.length ? { sent: "partial", failedStepSent: failed } : { sent: failed });
      if (e instanceof FleetApiError && e.info.code === "virtual_key_missing") throw new FleetApiError({ ...e.info, hint: pairingHint(ctx) });
      if (e instanceof FleetApiError && e.info.code === "missing_scope") throw new FleetApiError({ ...e.info, hint: scopeHint(o.scope) });
      if (e instanceof FleetApiError && e.info.code === "invalid_command" && PROXY_NEWER_THAN_V041_COMMANDS.has(s.endpoint)) {
        // The proxy refused before anything reached the car: say so, and say what to do.
        return {
          ok: false, ...(done.length ? { sent: "partial", failedStepSent: false } : { sent: false }), command: o.name, vinLast4: vin.slice(-4), code: "proxy_too_old",
          error: proxyTooOldMessage(s.endpoint),
          hint: proxyTooOldHint(s.endpoint),
          ...(multi ? { failedStep: s.endpoint, completedSteps: done } : {}),
        };
      }
      const f = classifySendFailure(e);
      if (f?.kind === "unknown") {
        return {
          ok: false, ...sentField("unknown"), command: o.name, vinLast4: vin.slice(-4), code: "state_unknown", cause: f.detail,
          message: `The command may or may not have run (${f.detail}). It was not retried; do not resend blindly.`,
          hint: `Read the state back with ${o.readBack} before doing anything else.`, ...partial,
        };
      }
      if (f?.kind === "not_sent") return { ok: false, ...sentField(false), command: o.name, code: f.code, error: f.message, ...partial };
      if (done.length) return { ok: false, ...sentField(false), command: o.name, error: e instanceof Error ? e.message : String(e), ...partial };
      throw e;
    }
  }
  const noChange = done.length > 0 && done.every((d) => d.noChange);
  if (!multi) {
    const d = done[0];
    return d.noChange
      ? { ok: true, sent: true, command: o.name, vinLast4: vin.slice(-4), noChange: true, reason: d.reason, ...(d.rawReason ? { rawReason: d.rawReason } : {}), message: d.message }
      : { ok: true, sent: true, command: o.name, vinLast4: vin.slice(-4), readBackWith: o.readBack };
  }
  return { ok: true, sent: true, command: o.name, vinLast4: vin.slice(-4), steps: done, ...(noChange ? { noChange: true } : {}), readBackWith: o.readBack };
}

function commandTool(spec: CommandSpec): ToolDef {
  const build = (args: ToolArgs): Built => {
    const b = spec.build ? spec.build(args) : { body: {} };
    const endpoint = (b.preview?.endpoint as string | undefined) ?? spec.endpoint;
    return { steps: [{ endpoint, body: b.body }], preview: b.preview };
  };
  const sendPlan = spec.sendPlan;
  return {
    kind: "command",
    tool: {
      name: spec.name,
      description: `${spec.description} ${REST_ONLY_COMMANDS.has(spec.endpoint) ? "Sent straight to the Fleet API REST endpoint (Tesla's proxy treats it as REST-only; not signed, no proxy needed)" : "Signed via your tesla-http-proxy"} (scope ${spec.scope}). Without confirm=true returns a dry-run. Requires the vehicle to be online already (never auto-wakes).`,
      inputSchema: {
        type: "object",
        properties: { ...VIN_PROP, ...(spec.properties ?? {}), ...CONFIRM_PROPS },
        ...(spec.required ? { required: spec.required } : {}),
      },
    },
    handler: async (args, ctx) => {
      const built = build(args); // validate before anything else
      return runVehicle(args, ctx, {
        name: spec.name, scope: spec.scope, readBack: spec.readBack, requireExplicitVin: spec.requireExplicitVin,
        extraChecks: spec.extraChecks,
        notes: spec.notes,
        plan: async (vin) => (sendPlan && vin ? sendPlan(args, vin, ctx, built) : built), previewPlan: () => built,
      });
    },
  };
}

const WARM_UP: ToolDef = {
  kind: "command",
  tool: {
    name: "climate_warm_up",
    description: "Preset for 'turn on the heat' / 'warm up the car': climate on + both set points to the default temperature; when it is cold outside (cached reading) also the default seat heater(s) and steering wheel heat; max defrost when it is very cold. Every argument is optional; defaults come from TESLA_FLEET_DEFAULT_* / *_OUTSIDE_BELOW_C variables. Several signed commands (scope vehicle_cmds); without confirm=true returns the plan.",
    inputSchema: {
      type: "object",
      properties: {
        ...VIN_PROP,
        temp: { type: "number", description: "Set point for both sides (default from TESLA_FLEET_DEFAULT_CLIMATE_TEMP_C)." },
        unit: { type: "string", enum: ["C", "F"], description: "Default C." },
        seat_heat: { description: "auto (default: only when cold), off, or a level 0-3 (always).", oneOf: [{ type: "string", enum: ["auto", "off"] }, { type: "integer", minimum: 0, maximum: 3 }] },
        seats: { type: "string", enum: ["driver", "front", "none"], description: "Which seats get heat (default from TESLA_FLEET_DEFAULT_HEATED_SEATS)." },
        defrost: { description: "auto (default: only when very cold), true or false.", oneOf: [{ type: "string", enum: ["auto"] }, { type: "boolean" }] },
        ...CONFIRM_PROPS,
      },
    },
  },
  handler: async (args, ctx) => {
    const preview = planWarmUp(args, ctx); // validates
    return runVehicle(args, ctx, {
      name: "climate_warm_up", scope: "vehicle_cmds", readBack: "get_climate",
      previewPlan: () => preview,
      plan: async (vin) => {
        let outside: number | undefined;
        if (needsOutsideTemp(args) && vin) {
          try {
            const { data } = await ctx.fleet.vehicleDataCached(vin);
            const t = (data.climate_state as Record<string, unknown> | undefined)?.outside_temp;
            if (typeof t === "number") outside = t;
          } catch {
            outside = undefined; // no cached reading: skip the cold-only extras
          }
        }
        const p = planWarmUp(args, ctx, outside ?? Number.POSITIVE_INFINITY);
        return { steps: p.steps };
      },
    });
  },
};

const WAKE: ToolDef = {
  kind: "command",
  tool: {
    name: "wake_vehicle",
    description: "Wake the vehicle (POST wake_up; billed as a wake, limited to 3/min). Only when the user explicitly asks. Without confirm=true returns a dry-run. Does nothing if already online.",
    inputSchema: { type: "object", properties: { ...VIN_PROP, ...CONFIRM_PROPS } },
  },
  handler: async (args, ctx) => {
    if (args.confirm !== true) {
      const vin = offlineVin(args, ctx);
      return {
        dryRun: true, sent: false, command: "wake_vehicle", endpoint: "POST /api/1/vehicles/{vin}/wake_up",
        vinLast4: vin ? vin.slice(-4) : "(resolved at send time)",
        estimatedBillableCalls: "1 wake + up to 12 state checks over 60 s (skipped if already online)",
        toSend: "Ask the user to confirm, then call again with confirm=true and user_request.",
      };
    }
    requireIntent(args);
    if (ctx.config.dryRun) {
      const vin = offlineVin(args, ctx);
      return {
        dryRun: true, dryRunMode: "TESLA_FLEET_DRY_RUN", sent: false, command: "wake_vehicle",
        wouldSend: [{ method: "POST", url: `<fleet base>/api/1/vehicles/${vin ? maskVin(vin) : "{vin}"}/wake_up`, body: {} }],
        vinLast4: vin ? vin.slice(-4) : "(resolved at send time)",
        note: "Validated only; no network call was made.",
      };
    }
    const vin = await ctx.fleet.resolveVin(args.vin);
    const before = await ctx.fleet.getVehicle(vin, true);
    if (before?.state === "online") return { ok: true, sent: false, vinLast4: vin.slice(-4), state: "online", message: "Already online; no wake sent." };
    const r = await ctx.fleet.wakeUp(vin);
    return {
      ok: r.state === "online", sent: true, vinLast4: vin.slice(-4), state: r.state, waitedSec: r.waitedSec,
      message: r.state === "online" ? "Vehicle is online." : "Wake sent but the vehicle is not online yet; do not resend in a loop.",
    };
  },
};

export const VEHICLE_COMMAND_TOOLS: ToolDef[] = [WAKE, WARM_UP, ...SPECS.map(commandTool)];
