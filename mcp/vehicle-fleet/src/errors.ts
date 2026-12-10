/** Fleet API error mapping (developer.tesla.com, Conventions -> Response Codes). */

export type FleetErrorInfo = {
  status: number;
  code: string;
  message: string;
  hint?: string;
  retryAfterSec?: number;
  /** Tesla bills every response below 500 (Billing and Limits). */
  billed: boolean;
};

export class FleetApiError extends Error {
  readonly info: FleetErrorInfo;
  constructor(info: FleetErrorInfo) {
    super(info.message);
    this.name = "FleetApiError";
    this.info = info;
  }
}

/** Local refusal that never reached the network (not billed). */
export class LocalRefusal extends Error {
  readonly code: string;
  readonly hint?: string;
  readonly extra?: Record<string, unknown>;
  constructor(code: string, message: string, hint?: string, extra?: Record<string, unknown>) {
    super(message);
    this.name = "LocalRefusal";
    this.code = code;
    this.hint = hint;
    this.extra = extra;
  }
}

/**
 * The overall deadline was reached before an HTTP request started (for example a
 * token refresh used the time left, or a 401 retry would have run past it).
 * The request was not sent.
 */
export class DeadlineExceeded extends Error {
  constructor(message = "The time limit ran out before the request was sent.") {
    super(message);
    this.name = "DeadlineExceeded";
  }
}

function parseRetryAfter(headers: Headers | undefined): number | undefined {
  if (!headers) return undefined;
  for (const h of ["retry-after", "ratelimit-reset"]) {
    const v = headers.get(h);
    if (v && /^\d+$/.test(v.trim())) return Number(v.trim());
  }
  return undefined;
}

/** Drop URLs from upstream error text (internal Tesla hosts, the proxy address). */
function noUrls(s: string): string {
  return s.replace(/https?:\/\/\S+/g, "[url]").slice(0, 300);
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export function mapFleetError(
  status: number,
  body: unknown,
  headers?: Headers,
): FleetApiError {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const err = str(b.error);
  const desc = str(b.error_description);
  const text = `${err} ${desc}`.toLowerCase();
  const billed = status < 500;
  const base = { status, billed };
  const mk = (code: string, message: string, hint?: string, extra: Partial<FleetErrorInfo> = {}) =>
    new FleetApiError({ ...base, code, message, hint, ...extra });

  // Command-proxy answers (tesla-http-proxy pkg/proxy/command.go), any status below 500.
  if (status < 500 && text.includes("command requires using the rest api")) {
    return mk("rest_required",
      "The command proxy says this command must use the Fleet API REST endpoint, not the proxy.",
      `This plugin sends REST-only commands straight to the Fleet API. Some proxy builds also forward the request after this error${b.trailingData ? " (this reply had forwarded data appended)" : ""}, so it may have reached the car: check before resending.`);
  }
  if (status < 500 && /\b(invalid[ _]command|command not implemented|unknown command)\b/.test(text)) {
    return mk("invalid_command", "The endpoint that received this command (the Fleet API, or your command proxy for signed commands) does not support it; nothing was executed.",
      "Use a command this plugin documents as supported. If it went through tesla-http-proxy, a newer proxy may add a handler.");
  }
  // Tesla energy backend rejections arrive as `<internal url> => {Message: "...", Status: 400}`.
  const inner = /Message:\s*"([^"]{1,300})"/.exec(`${err} ${desc}`);
  if (status === 400 && inner) {
    return mk("invalid_value", `Tesla rejected the request: ${noUrls(inner[1])}`,
      "Nothing changed. Read the current value back and pick an allowed value; it was not retried.");
  }

  switch (status) {
    case 401:
      if (text.includes("login_required"))
        return mk("login_required", "Refresh token expired, already used, revoked, or the password was reset.",
          "Re-consent with scripts/auth-helper.mjs (skill vehicle-fleet-setup), then reload the MCP server.");
      if (text.includes("mobile_access_disabled"))
        return mk("mobile_access_disabled", "The vehicle has remote (mobile) access turned off.",
          "Enable mobile access in the vehicle's settings.");
      return mk("unauthorized", "Access token rejected or expired.");
    case 402:
      return mk("payment_required", "The developer account needs a payment method or a higher billing limit.",
        "Check billing on the developer portal.");
    case 403:
      if (text.includes("command protocol"))
        return mk("command_protocol_required", "This vehicle requires signed commands (Vehicle Command Protocol).",
          "Set TESLA_COMMAND_PROXY_URL to your own tesla-http-proxy.");
      if (/scope/.test(text))
        return mk("missing_scope", "Not authorized: the token is missing an OAuth scope this endpoint needs.",
          "Re-consent with the scopes this tool needs (see skill vehicle-fleet-troubleshoot).");
      return mk("forbidden", "Forbidden: the Fleet API refused this request for this account or resource.",
        "Check that the account owns or shares this vehicle or site; if it persists, see skill vehicle-fleet-troubleshoot.");
    case 404:
      return mk("not_found", noUrls(desc || err) || "Resource not found (or no cached data for this vehicle).");
    case 408:
      return mk("vehicle_unavailable", "Vehicle is asleep, offline, or has poor connectivity (this request was still billed).",
        "Do not retry in a loop. Ask the user before calling wake_vehicle, or try again later.");
    case 412:
      if (text.includes("regist"))
        return mk("partner_not_registered", "The developer app is not registered in this region.",
          "Call the partner register endpoint for this region (skill vehicle-fleet-setup).");
      return mk("precondition_failed", noUrls(desc || err) || "Precondition failed (e.g. cached data not supported for this vehicle).");
    case 421:
      return mk("wrong_region", "This account is not in the configured Fleet API region.",
        "Unset TESLA_FLEET_BASE_URL/TESLA_FLEET_REGION to auto-detect, or set the right region.");
    case 422:
      if (text.includes("not_paired") || text.includes("unsigned") || text.includes("key"))
        return mk("virtual_key_missing", "The app's virtual key is not paired with this vehicle.",
          "Pair the key with https://www.tesla.com/_ak/<your-domain> in the Tesla app.");
      return mk("invalid_resource", noUrls(desc || err) || "Invalid request data.");
    case 423:
      return mk("account_locked", "The account is locked and must be unlocked by Tesla.");
    case 429:
      return mk("rate_limited", "Fleet API rate limit reached.", "Wait for retryAfterSec before trying again; do not loop.",
        { retryAfterSec: parseRetryAfter(headers) });
    case 451:
      return mk("unavailable_legal", "Resource unavailable for legal/privacy reasons (often wrong region).");
    case 540:
      return mk("device_error", "Vehicle responded with an unexpected error (may need a reboot or service).");
    default:
      if (status >= 500)
        return mk("server_error", `Fleet API server error (${status}); not billed.`, "Try again later.");
      return mk(/^[a-z0-9_]{1,64}$/i.test(err) ? err : "http_error", noUrls(desc || err) || `HTTP ${status}`);
  }
}

/** Friendly reading of command `reason` values documented on the commands page. */
/**
 * tesla-http-proxy wraps the car's reason as "car could not execute command: <reason>"
 * (vehicle-command pkg/vehicle/infotainment.go). Strip that prefix (any case), trim and
 * lower-case so "already_set" matches in both forms.
 */
export const PROXY_REASON_PREFIX = /^\s*car could not execute command:\s*/i;
// The proxy also reports security-controller failures as "vcsec could not execute command: ...".
// That prefix is deliberately NOT stripped: such reasons never match a no-op entry and stay
// rejections (fails safe).
export function normalizeCommandReason(reason: unknown): string {
  if (typeof reason !== "string") return "";
  return reason.replace(PROXY_REASON_PREFIX, "").trim().toLowerCase();
}

/**
 * No-op reasons, scoped to the command endpoint that can return them. A reason that is not on
 * its own command's list is a rejection (e.g. charge_start + "disconnected" is a failure).
 */
export const NOOP_REASONS_BY_COMMAND: Record<string, Record<string, string>> = {
  set_charge_limit: { already_set: "Already at the requested value." },
  set_charging_amps: { already_set: "Already at the requested value." },
  charge_start: {
    is_charging: "Already charging.",
    complete: "Charging is already complete.",
    requested: "A start-charge request is already pending.",
  },
  charge_stop: { not_charging: "The vehicle was not charging." },
  // Not exposed as tools; kept so the mapping matches the documented reasons.
  charge_standard: { already_started: "Already started." },
  charge_max_range: { already_started: "Already started." },
  charge_port_door_close: { "already closed": "The charge port door is already closed." },
};

/** Friendly text for known rejection reasons (still failures). */
export const REJECTION_REASON_TEXT: Record<string, string> = {
  disconnected: "No charger is connected.",
  no_power: "The connected charger is not providing power.",
};

/** No-op message for this command + normalised reason, or undefined (= rejection). */
export function noopMessage(endpoint: string, reason: string): string | undefined {
  if (!Object.hasOwn(NOOP_REASONS_BY_COMMAND, endpoint)) return undefined;
  const m = NOOP_REASONS_BY_COMMAND[endpoint];
  return Object.hasOwn(m, reason) ? m[reason] : undefined;
}

/**
 * Commands the stock tesla-http-proxy up to v0.4.1 (and current tagged releases) do not know.
 * An old proxy answers 400 invalid_command / "command not implemented" for them. Parental Controls
 * are only on vehicle-command main so far; navigation_waypoints_request needs a proxy that
 * implements that handler (e.g. teslamotors/vehicle-command PR #443 or a release that includes it).
 */
export const PROXY_NEWER_THAN_V041_COMMANDS: ReadonlySet<string> = new Set([
  "parental_controls_activate",
  "parental_controls_deactivate",
  "parental_controls_enable_setting",
  "parental_controls_set_speed_limit",
  "parental_controls_clear_pin_admin",
  "navigation_waypoints_request",
]);

export const PROXY_TOO_OLD_MESSAGE =
  "Your tesla-http-proxy does not support this command: it needs a release newer than v0.4.1 (Parental Controls are only in Tesla's unreleased vehicle-command code so far). Nothing was executed.";

/** Clear proxy_too_old copy for a specific endpoint (Parental Controls vs waypoints). */
export function proxyTooOldMessage(endpoint: string): string {
  if (endpoint === "navigation_waypoints_request") {
    return "Your tesla-http-proxy does not support navigation_waypoints_request: it needs a build that implements that command (for example teslamotors/vehicle-command PR #443 or a release that includes it). Nothing was executed.";
  }
  return PROXY_TOO_OLD_MESSAGE;
}

export function proxyTooOldHint(endpoint: string): string {
  if (endpoint === "navigation_waypoints_request") {
    return "Ask the operator to deploy a tesla-http-proxy that handles navigation_waypoints_request. This plugin does not fall back to an unsigned request.";
  }
  return "Ask the operator to deploy a tesla-http-proxy release newer than v0.4.1 once Tesla tags one. This plugin does not fall back to an unsigned request.";
}