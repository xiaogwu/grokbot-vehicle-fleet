/**
 * Fleet API client: reads go to the Fleet API base URL; commands go to the
 * installer's own tesla-http-proxy (VIN in the path), with a configured CA.
 * TLS verification is never disabled.
 */
import fs from "node:fs";
import { Agent, type Dispatcher } from "undici";
import type { TokenManager } from "./auth.js";
import { TtlCache } from "./cache.js";
import { REGION_BASE_URLS, type Config } from "./config.js";
import { DeadlineExceeded, FleetApiError, LocalRefusal } from "./errors.js";
import { SignedCommandError } from "./signed/crypto.js";
import { HTTP_DEFAULT_TIMEOUT_MS, unwrap, type BinaryBody, type Http } from "./http.js";
import { NhtsaLimiter, type RateLimiter } from "./ratelimit.js";
import type { UsageCategory } from "./usage.js";

/**
 * Vehicle commands that must use the Fleet API REST endpoint, never the command proxy.
 * Source: teslamotors/vehicle-command pkg/proxy/command.go, where extractCommandAction returns
 * ErrCommandUseRESTAPI ("command requires using the REST API") for navigation_request ("Sharing
 * options. These endpoints often require server-side processing, which prevents strict end-to-end
 * authentication"). The proxy's own fallback forwards these unsigned to the Fleet API; sending them
 * directly skips proxy builds whose fallback answers with an error first. Only commands this plugin
 * sends are listed (the managed-charging REST-only commands are not tools here).
 */
export const REST_ONLY_COMMANDS: ReadonlySet<string> = new Set(["navigation_request"]);

export type VehicleSummary = {
  vin: string;
  display_name?: string;
  state?: string;
  granular_access?: { hide_private?: boolean };
};

export type FleetStatus = {
  paired?: boolean;
  commandProtocolRequired?: boolean;
  firmware?: string;
  totalKeys?: number;
};

export const STATE_TTL_MS = 30_000;
export const LIVE_TTL_MS = 60_000;
export const CACHED_TTL_MS = 60_000;
export const FLEET_STATUS_TTL_MS = 10 * 60_000;
/** Vehicle list reused for VIN resolution (the set of cars rarely changes). */
export const VEHICLE_LIST_TTL_MS = 5 * 60_000;
/** Ownership reads: slow-changing, so cached longer. */
export const RECENT_ALERTS_TTL_MS = 5 * 60_000;
export const SERVICE_TTL_MS = 10 * 60_000;
export const RELEASE_NOTES_TTL_MS = 60 * 60_000;
export const WARRANTY_TTL_MS = 6 * 60 * 60_000;
export const RECALLS_TTL_MS = 6 * 60 * 60_000;
/** Public NHTSA recalls API (no token, no VIN: queried by make / model / model year). */
export const NHTSA_BASE_URL = "https://api.nhtsa.gov";
/** Nearby charging sites are location data: kept briefly. */
export const NEARBY_SITES_TTL_MS = 60_000;
/** Public charging history changes only after a session ends. */
export const CHARGING_HISTORY_TTL_MS = 5 * 60_000;
/** A charging invoice PDF is a page or two; anything bigger is not downloaded into memory. */
export const INVOICE_MAX_BYTES = 2 * 1024 * 1024;
/**
 * Path-safe invoice id: 1–128 of [A-Za-z0-9._-], with at least one letter or digit.
 * `.` and `..` (and other punctuation-only strings) are rejected so they cannot
 * change the request path.
 */
export const INVOICE_ID_RE = /^(?=.*[A-Za-z0-9])[A-Za-z0-9._-]{1,128}$/;

export function isInvoiceId(id: string): boolean {
  return INVOICE_ID_RE.test(id);
}

export const INVOICE_ID_REFUSAL =
  "id must be the invoice id (letters, digits, . _ -; at least one letter or digit; up to 128 characters) from get_charging_history; nothing was sent.";
export const BACKUP_TIME_TTL_MS = 60_000;
export const TARIFF_TTL_MS = 60 * 60_000;
export const ENERGY_LIVE_TTL_MS = 60_000;
export const ENERGY_INFO_TTL_MS = 10 * 60_000;
export const ENERGY_HISTORY_TTL_MS = 5 * 60_000;
/** Timeout for one energy-site command POST (the request itself; a 401 retry is separate unless a deadline is passed). */
export const ENERGY_COMMAND_TIMEOUT_MS = 30_000;

/** One energy product from GET /api/1/products (fields used here only). */
export type EnergyProduct = { energy_site_id: number | string; site_name?: string; resource_type?: string } & Record<string, unknown>;

/** Build the proxy dispatcher. Uses the configured CA only; certificate verification is never disabled. */
export function buildProxyDispatcher(caPath: string | undefined): Dispatcher | undefined {
  if (!caPath) return undefined; // system trust store
  const ca = fs.readFileSync(caPath, "utf8");
  return new Agent({ connect: { ca } });
}

export type FleetClientOptions = {
  sleep?: (ms: number) => Promise<void>;
  /** Clock for time budgets (injectable for tests). */
  now?: () => number;
  wakePollMs?: number;
  wakeTimeoutMs?: number;
  /** Local NHTSA limiter (injectable for tests). */
  nhtsaLimiter?: NhtsaLimiter;
};

export class FleetClient {
  private baseUrl?: string;
  private proxyDispatcher?: Dispatcher;
  private proxyDispatcherLoaded = false;
  readonly cache = new TtlCache();
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly wakePollMs: number;
  private readonly wakeTimeoutMs: number;
  private readonly nhtsaLimiter: NhtsaLimiter;

  constructor(
    private readonly config: Config,
    private readonly http: Http,
    private readonly tokens: TokenManager,
    private readonly limiter: RateLimiter,
    opts: FleetClientOptions = {},
  ) {
    this.baseUrl = config.baseUrl;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? (() => performance.now());
    this.wakePollMs = opts.wakePollMs ?? 5_000;
    this.wakeTimeoutMs = opts.wakeTimeoutMs ?? 60_000;
    this.nhtsaLimiter = opts.nhtsaLimiter ?? new NhtsaLimiter();
  }

  get billableCalls(): number {
    return this.http.billable;
  }

  /**
   * Cap `want` to the time left before `deadline`. Throws DeadlineExceeded when none is left,
   * so the caller does not start a refresh or request that would run past the limit.
   */
  private capTimeout(deadline: number | undefined, want: number): number {
    if (deadline === undefined) return want;
    const left = deadline - this.now();
    // AbortSignal.timeout requires an integer; a monotonic clock is fractional.
    if (left < 1) throw new DeadlineExceeded();
    return Math.min(want, Math.floor(left));
  }

  /**
   * Authenticated call with one retry after a bodiless 401 (expired access token).
   * When `deadline` is set (ms on the same clock as `clock()`, monotonic by default),
   * token refresh, the request, and that one retry all share it: each step is capped to
   * the time left, and a retry is not started if no time remains (the original 401 is
   * thrown). Without a deadline, behaviour is unchanged.
   */
  private async call(category: UsageCategory, method: "GET" | "POST", url: string, json?: unknown, dispatcher?: Dispatcher, timeoutMs?: number, deadline?: number) {
    const token = await this.tokens.getAccessToken({ timeoutMs: this.capTimeout(deadline, HTTP_DEFAULT_TIMEOUT_MS) });
    try {
      return await this.http.request({ method, url, token, json, dispatcher, timeoutMs: this.capTimeout(deadline, timeoutMs ?? HTTP_DEFAULT_TIMEOUT_MS) }, category);
    } catch (e) {
      if (e instanceof FleetApiError && e.info.status === 401 && e.info.code === "unauthorized") {
        this.tokens.invalidate();
        let fresh: string;
        try {
          fresh = await this.tokens.getAccessToken({ timeoutMs: this.capTimeout(deadline, HTTP_DEFAULT_TIMEOUT_MS) });
        } catch (err) {
          if (err instanceof DeadlineExceeded) throw e;
          throw err;
        }
        try {
          return await this.http.request({ method, url, token: fresh, json, dispatcher, timeoutMs: this.capTimeout(deadline, timeoutMs ?? HTTP_DEFAULT_TIMEOUT_MS) }, category);
        } catch (err) {
          if (err instanceof DeadlineExceeded) throw e;
          throw err;
        }
      }
      throw e;
    }
  }

  /** Base URL: explicit config > region > stored > auto-detect via /api/1/users/region. */
  async resolveBaseUrl(deadline?: number): Promise<string> {
    if (this.baseUrl) return this.baseUrl;
    const stored = this.tokens.storedBaseUrl();
    if (stored) return (this.baseUrl = stored);
    let lastErr: unknown;
    for (const region of ["na", "eu"]) {
      try {
        const res = await this.call("other", "GET", `${REGION_BASE_URLS[region]}/api/1/users/region`, undefined, undefined, undefined, deadline);
        const r = unwrap<{ region?: string; fleet_api_base_url?: string }>(res.body);
        const url = r?.fleet_api_base_url;
        if (!url || !/^https:\/\/fleet-api\.prd\.[a-z]+\.vn\.cloud\.tesla\.(com|cn)$/.test(url)) {
          throw new Error("region endpoint returned an unexpected base URL");
        }
        this.baseUrl = url;
        await this.tokens.saveRegion(r.region, url);
        return url;
      } catch (e) {
        lastErr = e;
        if (e instanceof FleetApiError && [412, 421].includes(e.info.status)) continue;
        throw e;
      }
    }
    throw lastErr;
  }

  async apiStatus(): Promise<string> {
    const base = await this.resolveBaseUrlNoAuth();
    const res = await this.http.request({ method: "GET", url: `${base}/status`, timeoutMs: 10_000 }, "other");
    return typeof res.body === "string" ? res.body : JSON.stringify(res.body ?? "ok");
  }

  private async resolveBaseUrlNoAuth(): Promise<string> {
    return this.baseUrl ?? this.tokens.storedBaseUrl() ?? REGION_BASE_URLS.na;
  }

  /** GET /api/1/vehicles. fresh=false reuses a list fetched in the last 5 min. */
  async listVehicles(fresh = true, deadline?: number): Promise<VehicleSummary[]> {
    if (!fresh) {
      const hit = this.cache.get<VehicleSummary[]>("vehicles", VEHICLE_LIST_TTL_MS);
      if (hit) return hit.value;
    }
    const base = await this.resolveBaseUrl(deadline);
    const res = await this.call("other", "GET", `${base}/api/1/vehicles`, undefined, undefined, undefined, deadline);
    const list = unwrap<VehicleSummary[]>(res.body) ?? [];
    for (const v of list) this.cache.set(`state:${v.vin}`, v);
    this.cache.set("vehicles", list);
    return list;
  }

  /** Resolve the VIN: explicit > TESLA_DEFAULT_VIN > the only vehicle on the account. */
  async resolveVin(vin: unknown, opts: { requireExplicit?: boolean; deadline?: number } = {}): Promise<string> {
    if (typeof vin === "string" && vin.trim()) return vin.trim().toUpperCase();
    if (opts.requireExplicit) {
      throw new LocalRefusal("vin_required", "This command needs an explicit vin (no default) because it can open the vehicle.");
    }
    if (this.config.defaultVin) return this.config.defaultVin.toUpperCase();
    const list = await this.listVehicles(false, opts.deadline);
    if (list.length === 1) return list[0].vin;
    if (list.length === 0) throw new LocalRefusal("no_vehicles", "No vehicles on this account.");
    throw new LocalRefusal("vin_ambiguous", "More than one vehicle; pass vin.", undefined, {
      vehicles: list.map((v) => ({ vinLast4: v.vin.slice(-4), display_name: v.display_name })),
    });
  }

  /** Connectivity state from GET /api/1/vehicles/{vin} (cached 30 s). */
  async getVehicle(vin: string, fresh = false, deadline?: number): Promise<VehicleSummary> {
    if (!fresh) {
      const hit = this.cache.get<VehicleSummary>(`state:${vin}`, STATE_TTL_MS);
      if (hit) return hit.value;
    }
    const base = await this.resolveBaseUrl(deadline);
    const res = await this.call("other", "GET", `${base}/api/1/vehicles/${encodeURIComponent(vin)}`, undefined, undefined, undefined, deadline);
    const v = unwrap<VehicleSummary>(res.body);
    this.cache.set(`state:${vin}`, v);
    return v;
  }

  /** Throws LocalRefusal unless the vehicle is online. Never wakes. */
  async requireOnline(vin: string, deadline?: number): Promise<VehicleSummary> {
    const v = await this.getVehicle(vin, true, deadline);
    if (v?.state !== "online") {
      throw new LocalRefusal("vehicle_not_online", `Vehicle is ${v?.state ?? "unknown"}; nothing was sent.`,
        "Use cached data, try later, or ask the user to confirm wake_vehicle (costs a wake).", { state: v?.state });
    }
    return v;
  }

  async fleetStatus(vin: string, deadline?: number): Promise<FleetStatus> {
    const hit = this.cache.get<FleetStatus>(`fleet_status:${vin}`, FLEET_STATUS_TTL_MS);
    if (hit) return hit.value;
    const base = await this.resolveBaseUrl(deadline);
    const res = await this.call("other", "POST", `${base}/api/1/vehicles/fleet_status`, { vins: [vin] }, undefined, undefined, deadline);
    const r = unwrap<Record<string, unknown>>(res.body) ?? {};
    const paired = Array.isArray(r.key_paired_vins) ? (r.key_paired_vins as string[]) : undefined;
    const unpaired = Array.isArray(r.unpaired_vins) ? (r.unpaired_vins as string[]) : undefined;
    const info = ((r.vehicle_info ?? {}) as Record<string, Record<string, unknown>>)[vin] ?? {};
    const out: FleetStatus = {
      paired: paired?.includes(vin) ? true : unpaired?.includes(vin) ? false : undefined,
      commandProtocolRequired: typeof info.vehicle_command_protocol_required === "boolean"
        ? (info.vehicle_command_protocol_required as boolean) : undefined,
      firmware: typeof info.firmware_version === "string" ? (info.firmware_version as string) : undefined,
      totalKeys: typeof info.total_number_of_keys === "number" ? (info.total_number_of_keys as number) : undefined,
    };
    this.cache.set(`fleet_status:${vin}`, out);
    return out;
  }

  /**
   * Live vehicle_data for the given endpoints. Caller must ensure online first.
   * `fresh: true` skips the 60 s memory cache (used when a command must rewrite a saved schedule).
   */
  async vehicleDataLive(vin: string, endpoints: string[], deadline?: number, opts?: { fresh?: boolean }): Promise<{ data: Record<string, unknown>; ageSec: number }> {
    const key = `live:${vin}:${[...endpoints].sort().join(";")}`;
    if (!opts?.fresh) {
      const hit = this.cache.get<Record<string, unknown>>(key, LIVE_TTL_MS);
      if (hit) return { data: hit.value, ageSec: hit.ageSec };
    }
    this.limiter.take("data", vin);
    const base = await this.resolveBaseUrl(deadline);
    const q = encodeURIComponent(endpoints.join(";"));
    const res = await this.call("data", "GET", `${base}/api/1/vehicles/${encodeURIComponent(vin)}/vehicle_data?endpoints=${q}`, undefined, undefined, undefined, deadline);
    const data = unwrap<Record<string, unknown>>(res.body) ?? {};
    this.cache.set(key, data);
    return { data, ageSec: 0 };
  }

  /** vehicle_data_cached: last reported data; never wakes, works asleep. */
  async vehicleDataCached(vin: string, deadline?: number): Promise<{ data: Record<string, unknown>; ageSec: number }> {
    const key = `cached:${vin}`;
    const hit = this.cache.get<Record<string, unknown>>(key, CACHED_TTL_MS);
    if (hit) return { data: hit.value, ageSec: hit.ageSec };
    this.limiter.take("data", vin);
    const base = await this.resolveBaseUrl(deadline);
    const res = await this.call("data", "GET", `${base}/api/1/vehicles/${encodeURIComponent(vin)}/vehicle_data_cached`, undefined, undefined, undefined, deadline);
    const data = unwrap<Record<string, unknown>>(res.body) ?? {};
    this.cache.set(key, data);
    return { data, ageSec: 0 };
  }

  // ---- Ownership reads (read-only; never wake the vehicle). ----

  private async vehicleGet(key: string, ttl: number, vin: string, path: string, deadline?: number): Promise<{ data: unknown; ageSec: number }> {
    const hit = this.cache.get<unknown>(key, ttl);
    if (hit) return { data: hit.value, ageSec: hit.ageSec };
    this.limiter.take("data", vin);
    const base = await this.resolveBaseUrl(deadline);
    const res = await this.call("data", "GET", `${base}${path}`, undefined, undefined, undefined, deadline);
    const data = unwrap<unknown>(res.body) ?? {};
    this.cache.set(key, data);
    return { data, ageSec: 0 };
  }

  /** GET /api/1/vehicles/{vin}/recent_alerts (cached 5 min). */
  recentAlerts(vin: string, deadline?: number) {
    return this.vehicleGet(`alerts:${vin}`, RECENT_ALERTS_TTL_MS, vin, `/api/1/vehicles/${encodeURIComponent(vin)}/recent_alerts`, deadline);
  }

  /** GET /api/1/vehicles/{vin}/release_notes (cached 1 h). */
  releaseNotes(vin: string, deadline?: number) {
    return this.vehicleGet(`release_notes:${vin}`, RELEASE_NOTES_TTL_MS, vin, `/api/1/vehicles/${encodeURIComponent(vin)}/release_notes`, deadline);
  }

  /** GET /api/1/vehicles/{vin}/service_data (cached 10 min). */
  serviceData(vin: string, deadline?: number) {
    return this.vehicleGet(`service:${vin}`, SERVICE_TTL_MS, vin, `/api/1/vehicles/${encodeURIComponent(vin)}/service_data`, deadline);
  }

  /** GET /api/1/dx/warranty/details?vin= (cached 6 h). */
  warrantyDetails(vin: string, deadline?: number) {
    return this.vehicleGet(`warranty:${vin}`, WARRANTY_TTL_MS, vin, `/api/1/dx/warranty/details?vin=${encodeURIComponent(vin)}`, deadline);
  }

  /** GET /api/1/vehicles/{vin}/nearby_charging_sites (cached 60 s). Query is already validated. */
  nearbyChargingSites(vin: string, query: Record<string, string>, deadline?: number) {
    const q = new URLSearchParams(query).toString();
    return this.vehicleGet(`nearby:${vin}:${q}`, NEARBY_SITES_TTL_MS, vin,
      `/api/1/vehicles/${encodeURIComponent(vin)}/nearby_charging_sites${q ? `?${q}` : ""}`, deadline);
  }

  /**
   * GET /api/1/dx/charging/history (public / Supercharger sessions; cached 5 min). Account-level
   * endpoint (no car needs to be online); the optional vin and paging are already validated.
   * Counted as one data call against the account.
   */
  async chargingHistory(query: Record<string, string>, deadline?: number): Promise<{ data: unknown; ageSec: number }> {
    const q = new URLSearchParams(query).toString();
    const key = `charging_history:${q}`;
    const hit = this.cache.get<unknown>(key, CHARGING_HISTORY_TTL_MS);
    if (hit) return { data: hit.value, ageSec: hit.ageSec };
    this.limiter.take("data", "account:charging");
    const base = await this.resolveBaseUrl(deadline);
    const res = await this.call("data", "GET", `${base}/api/1/dx/charging/history${q ? `?${q}` : ""}`, undefined, undefined, undefined, deadline);
    const data = unwrap<unknown>(res.body) ?? {};
    this.cache.set(key, data);
    return { data, ageSec: 0 };
  }

  /**
   * GET /api/1/dx/charging/invoice/{id}: a PDF. Returns the bytes only up to INVOICE_MAX_BYTES (bytes
   * is null above that). Not cached: an invoice is a billing document.
   */
  async chargingInvoice(id: string, deadline?: number): Promise<BinaryBody> {
    if (!isInvoiceId(id)) {
      throw new LocalRefusal("invalid_arguments", INVOICE_ID_REFUSAL);
    }
    this.limiter.take("data", "account:charging");
    const base = await this.resolveBaseUrl(deadline);
    const token = await this.tokens.getAccessToken({ timeoutMs: this.capTimeout(deadline, HTTP_DEFAULT_TIMEOUT_MS) });
    const url = `${base}/api/1/dx/charging/invoice/${encodeURIComponent(id)}`;
    const send = (t: string) => this.http.request({ method: "GET", url, token: t, binary: { maxBytes: INVOICE_MAX_BYTES }, timeoutMs: this.capTimeout(deadline, 30_000) }, "data");
    try {
      return (await send(token)).body as BinaryBody;
    } catch (e) {
      if (e instanceof FleetApiError && e.info.status === 401 && e.info.code === "unauthorized") {
        this.tokens.invalidate();
        const fresh = await this.tokens.getAccessToken({ timeoutMs: this.capTimeout(deadline, HTTP_DEFAULT_TIMEOUT_MS) });
        return (await send(fresh)).body as BinaryBody;
      }
      throw e;
    }
  }

  /**
   * NHTSA recalls for a make / model / model year (cached 6 h). Public API: no token is sent, the
   * VIN is not sent, and the call is not Fleet API usage. Fleet API has no recalls endpoint.
   */
  async nhtsaRecalls(model: string, modelYear: number): Promise<{ data: unknown; ageSec: number }> {
    const q = new URLSearchParams({ make: "TESLA", model: model.toUpperCase(), modelYear: String(modelYear) }).toString();
    const key = `recalls:${q}`;
    const hit = this.cache.get<unknown>(key, RECALLS_TTL_MS);
    if (hit) return { data: hit.value, ageSec: hit.ageSec };
    this.nhtsaLimiter.take(); // throws LocalRefusal before any request
    const res = await this.http.request({ method: "GET", url: `${NHTSA_BASE_URL}/recalls/recallsByVehicle?${q}`, external: true, timeoutMs: 15_000 }, "other");
    this.cache.set(key, res.body);
    return { data: res.body, ageSec: 0 };
  }

  // ---- Energy sites (Powerwall / solar / Wall Connector via site live_status). Read-only. ----

  /** Energy products from GET /api/1/products (vehicles filtered out). fresh=false reuses a 5-min list. */
  async listEnergySites(fresh = true, deadline?: number): Promise<EnergyProduct[]> {
    if (!fresh) {
      const hit = this.cache.get<EnergyProduct[]>("energy_sites", VEHICLE_LIST_TTL_MS);
      if (hit) return hit.value;
    }
    const base = await this.resolveBaseUrl(deadline);
    const res = await this.call("other", "GET", `${base}/api/1/products`, undefined, undefined, undefined, deadline);
    const all = unwrap<Array<Record<string, unknown>>>(res.body) ?? [];
    const sites = all.filter((p) => p && p.energy_site_id !== undefined && p.energy_site_id !== null) as EnergyProduct[];
    this.cache.set("energy_sites", sites);
    return sites;
  }

  /** Site id: explicit > TESLA_DEFAULT_ENERGY_SITE_ID > the only energy site on the account. */
  async resolveSiteId(id: unknown, deadline?: number): Promise<string> {
    const clean = (v: string) => {
      if (!/^\d{1,20}$/.test(v)) throw new LocalRefusal("bad_site_id", "energy_site_id must be a string of digits (e.g. \"1234567890\").");
      return v;
    };
    if (id !== undefined && id !== null && typeof id !== "string") {
      throw new LocalRefusal("bad_site_id", "energy_site_id must be a string of digits (e.g. \"1234567890\"), not a number.");
    }
    if (typeof id === "string" && id.trim()) return clean(id.trim());
    if (this.config.defaultEnergySiteId) return clean(this.config.defaultEnergySiteId);
    const sites = await this.listEnergySites(false, deadline);
    const ids = [...new Set(sites.map((s) => String(s.energy_site_id)))];
    if (sites.some((s) => typeof s.energy_site_id === "number" && !Number.isSafeInteger(s.energy_site_id))) {
      throw new LocalRefusal("bad_site_id", "An energy_site_id from the API is too large to handle exactly; set TESLA_DEFAULT_ENERGY_SITE_ID to the id as a string.");
    }
    if (ids.length === 1) return ids[0];
    if (ids.length === 0) throw new LocalRefusal("no_energy_sites", "No energy sites on this account (or the token lacks energy_device_data).");
    throw new LocalRefusal("site_ambiguous", "More than one energy site; pass energy_site_id.", undefined, {
      sites: sites.map((s) => ({ energy_site_id: String(s.energy_site_id), site_name: s.site_name, resource_type: s.resource_type })),
    });
  }

  private async energyGet(key: string, ttl: number, siteId: string, path: string, timeoutMs?: number, deadline?: number): Promise<{ data: Record<string, unknown>; ageSec: number }> {
    const hit = this.cache.get<Record<string, unknown>>(key, ttl);
    if (hit) return { data: hit.value, ageSec: hit.ageSec };
    this.limiter.take("data", `site:${siteId}`);
    const base = await this.resolveBaseUrl(deadline);
    const res = await this.call("data", "GET", `${base}/api/1/energy_sites/${encodeURIComponent(siteId)}/${path}`, undefined, undefined, timeoutMs, deadline);
    const data = unwrap<Record<string, unknown>>(res.body) ?? {};
    this.cache.set(key, data);
    return { data, ageSec: 0 };
  }

  /**
   * Energy-site setting change: POST /api/1/energy_sites/{id}/{path} directly to the Fleet API
   * (energy commands are not signed by the vehicle proxy). Billed; never retried.
   */
  /** Returns the raw response body (not unwrapped); the caller decides success. */
  async energyCommand(siteId: string, path: string, body: Record<string, unknown>, deadline?: number): Promise<unknown> {
    this.limiter.take("command", `site:${siteId}`);
    const base = await this.resolveBaseUrl(deadline);
    try {
      const res = await this.call("command", "POST", `${base}/api/1/energy_sites/${encodeURIComponent(siteId)}/${path}`, body, undefined, ENERGY_COMMAND_TIMEOUT_MS, deadline);
      return res.body;
    } finally {
      // Always, even when the POST throws (5xx, timeout, dropped connection): the outcome may be
      // unknown, so a read-back must hit the network, not a value cached before the send.
      // Exact keys: a prefix delete would also drop another site whose id starts with this one.
      this.cache.delete(`energy_info:${siteId}`);
      this.cache.delete(`energy_live:${siteId}`);
    }
  }

  /** GET /energy_sites/{id}/backup_time_remaining (cached 60 s). 408 = site offline. */
  energyBackupTimeRemaining(siteId: string, deadline?: number) {
    return this.energyGet(`energy_backup_time:${siteId}`, BACKUP_TIME_TTL_MS, siteId, "backup_time_remaining", undefined, deadline);
  }

  /** GET /energy_sites/{id}/charger_live_status (cached 60 s): live state and power of Wall Connectors and Wall Boxes. */
  energyChargerLiveStatus(siteId: string, deadline?: number) {
    return this.energyGet(`energy_charger_live:${siteId}`, ENERGY_LIVE_TTL_MS, siteId, "charger_live_status", undefined, deadline);
  }

  /** GET /energy_sites/{id}/tariff_rate (cached 1 h). Tesla Electric sites answer an empty 200; no gateway = 400. */
  energyTariffRate(siteId: string, deadline?: number) {
    return this.energyGet(`energy_tariff:${siteId}`, TARIFF_TTL_MS, siteId, "tariff_rate", undefined, deadline);
  }

  /** GET /energy_sites/{id}/live_status (cached 60 s). Includes wall_connectors when present. */
  energyLiveStatus(siteId: string, deadline?: number) {
    return this.energyGet(`energy_live:${siteId}`, ENERGY_LIVE_TTL_MS, siteId, "live_status", undefined, deadline);
  }

  /**
   * GET /energy_sites/{id}/site_info (cached 10 min; fresh=true skips the cache, for send-time checks).
   * timeoutMs bounds this one request (default: the HTTP layer's 15 s).
   */
  energySiteInfo(siteId: string, fresh = false, timeoutMs?: number, deadline?: number) {
    if (fresh) this.cache.delete(`energy_info:${siteId}`);
    return this.energyGet(`energy_info:${siteId}`, ENERGY_INFO_TTL_MS, siteId, "site_info", timeoutMs, deadline);
  }

  /** GET /energy_sites/{id}/calendar_history with an already-validated, bounded query (cached 5 min). */
  energyHistory(siteId: string, query: Record<string, string>, deadline?: number) {
    const q = new URLSearchParams(query).toString();
    return this.energyGet(`energy_hist:${siteId}:${q}`, ENERGY_HISTORY_TTL_MS, siteId, `calendar_history?${q}`, undefined, deadline);
  }

  /** Wall Connector charge history: GET telemetry_history?kind=charge (bounded dates; cached like energy history). */
  chargeHistory(siteId: string, query: Record<string, string>, deadline?: number) {
    const q = new URLSearchParams(query).toString();
    return this.energyGet(`charge_hist:${siteId}:${q}`, ENERGY_HISTORY_TTL_MS, siteId, `telemetry_history?${q}`, undefined, deadline);
  }

  /** POST wake_up, then poll connectivity state (bounded). Only via the wake_vehicle tool. */
  async wakeUp(vin: string, deadline?: number): Promise<{ state?: string; waitedSec: number }> {
    this.limiter.take("wake", vin);
    const base = await this.resolveBaseUrl(deadline);
    const res = await this.call("wake", "POST", `${base}/api/1/vehicles/${encodeURIComponent(vin)}/wake_up`, undefined, undefined, undefined, deadline);
    let v = unwrap<VehicleSummary>(res.body);
    let waited = 0;
    while (v?.state !== "online" && waited < this.wakeTimeoutMs) {
      await this.sleep(this.wakePollMs);
      waited += this.wakePollMs;
      v = await this.getVehicle(vin, true, deadline);
    }
    this.cache.deletePrefix(`live:${vin}`);
    return { state: v?.state, waitedSec: Math.round(waited / 1000) };
  }

  private proxy(): Dispatcher | undefined {
    if (!this.proxyDispatcherLoaded) {
      this.proxyDispatcher = buildProxyDispatcher(this.config.proxyCaCertPath);
      this.proxyDispatcherLoaded = true;
    }
    return this.proxyDispatcher;
  }

  /**
   * Vehicle command. Signed through the installer's tesla-http-proxy, except the REST-only
   * commands in REST_ONLY_COMMANDS, which go straight to the Fleet API (no proxy, unsigned).
   */
  async command(vin: string, name: string, body: Record<string, unknown>, deadline?: number): Promise<{ result?: boolean; reason?: string }> {
    if (REST_ONLY_COMMANDS.has(name)) {
      this.limiter.take("command", vin);
      const base = await this.resolveBaseUrl(deadline);
      try {
        const res = await this.call("command", "POST", `${base}/api/1/vehicles/${encodeURIComponent(vin)}/command/${name}`, body, undefined, 30_000, deadline);
        return unwrap<{ result?: boolean; reason?: string }>(res.body) ?? {};
      } finally {
        // Also on errors: a timeout or garbled reply may still have reached the car.
        this.invalidateVehicle(vin);
      }
    }
    if (!this.config.proxyUrl) {
      throw new LocalRefusal("proxy_not_configured", "TESLA_COMMAND_PROXY_URL (or TESLA_FLEET_PROXY_URL) is not set; nothing was sent.",
        "Run your own tesla-http-proxy and set TESLA_COMMAND_PROXY_URL (or its alias TESLA_FLEET_PROXY_URL), plus TESLA_COMMAND_PROXY_CA_CERT (alias TESLA_FLEET_PROXY_CA_FILE) for a private CA (skill vehicle-fleet-setup).");
    }
    this.limiter.take("command", vin);
    const url = `${this.config.proxyUrl}/api/1/vehicles/${encodeURIComponent(vin)}/command/${name}`;
    try {
      const res = await this.call("command", "POST", url, body, this.proxy(), 30_000, deadline);
      return unwrap<{ result?: boolean; reason?: string }>(res.body) ?? {};
    } finally {
      this.invalidateVehicle(vin);
    }
  }

  /** Drop cached live and cached vehicle data after any command attempt. */
  private invalidateVehicle(vin: string): void {
    this.cache.deletePrefix(`live:${vin}`);
    this.cache.deletePrefix(`cached:${vin}`);
  }

  /** Bounded wait used by post-send read-backs (injectable sleep, so tests do not wait). */
  pause(ms: number): Promise<void> {
    return this.sleep(ms);
  }

  /** Current time in ms (injectable; defaults to a monotonic clock), for per-command time budgets. */
  clock(): number {
    return this.now();
  }

  /**
   * EXPERIMENTAL: POST one Vehicle Command Protocol RoutableMessage (base64) to Fleet API
   * /api/1/vehicles/{vin}/signed_command and return the base64 response message. Goes to
   * the Fleet API directly (not the proxy): the message is already signed locally.
   * Billed as a command; never retried.
   */
  async signedCommand(vin: string, routableMessageB64: string, deadline?: number): Promise<string> {
    this.limiter.take("command", vin);
    const base = await this.resolveBaseUrl(deadline);
    const url = `${base}/api/1/vehicles/${encodeURIComponent(vin)}/signed_command`;
    const res = await this.call("command", "POST", url, { routable_message: routableMessageB64 }, undefined, 30_000, deadline);
    this.cache.deletePrefix(`live:${vin}`);
    this.cache.deletePrefix(`cached:${vin}`);
    const r = unwrap<unknown>(res.body);
    if (typeof r !== "string" || !/^[A-Za-z0-9+/=_-]+$/.test(r)) {
      // The request reached Fleet API (HTTP 2xx), so the command may have been delivered: callers treat this as unknown state.
      throw new SignedCommandError("bad_response", "signed_command returned an unexpected body (no base64 response message)");
    }
    return r;
  }
}
