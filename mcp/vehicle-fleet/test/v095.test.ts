/**
 * 0.9.14: add_charge_schedule / set_charge_schedule_enabled / remove_charge_schedule.
 * Request shape matches stock tesla-http-proxy pkg/proxy/command.go (v0.2.1+, present in v0.4.1).
 * Enable/disable rewrites the saved schedule from a live charge_schedule_data read so location,
 * days and the time window stay put. Locations never appear in tool output.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildAddChargeSchedule,
  clockToMinutes,
  parseSavedChargeSchedule,
  resolveChargeClock,
} from "../src/tools/commands.js";
import { LocalRefusal } from "../src/errors.js";
import { BASE, PROXY, VIN, baseEnv, body, connect, fixtureData, isError, setup } from "./helpers.js";
import type { Call, Route } from "./helpers.js";

const ON = { TESLA_FLEET_READ_ONLY: "false", TESLA_DEFAULT_VIN: VIN };
const intent = { confirm: true, user_request: "charge on the saved night schedule" };
const ok: Route = () => ({ status: 200, body: { response: { result: true, reason: "" } } });

const addCmd = (r: Route = ok) => ({
  [`POST ${PROXY}/api/1/vehicles/${VIN}/command/add_charge_schedule`]: r,
});
const removeCmd = (r: Route = ok) => ({
  [`POST ${PROXY}/api/1/vehicles/${VIN}/command/remove_charge_schedule`]: r,
});
const cmdCalls = (calls: Call[]) => calls.filter((x) => x.url.includes("/command/"));
const dataCalls = (calls: Call[]) => calls.filter((x) => new URL(x.url).pathname.endsWith("/vehicle_data"));
const sentBody = (c: Call) => JSON.parse(c.body ?? "{}") as Record<string, unknown>;

/** Synthetic saved schedule. Coordinates are placeholders, not a real place. */
const SAVED = {
  id: 42,
  name: "Night",
  days_of_week: 62,
  start_enabled: true,
  start_time: 90,
  end_enabled: true,
  end_time: 360,
  one_time: false,
  enabled: true,
  latitude: 1.5,
  longitude: 2.5,
};

const liveSchedules = (rows: unknown[] = [SAVED]): Route => () => ({
  status: 200,
  body: { response: { ...fixtureData(true), charge_schedule_data: { charge_schedules: rows } } },
});

const BASE_ADD = {
  days_of_week: "Weekdays",
  enabled: true,
  start_enabled: true,
  end_enabled: false,
  start_time: 90,
  lat: 1.5,
  lon: 2.5,
};

function assertInvalid(fn: () => unknown): void {
  assert.throws(fn, (e: unknown) => e instanceof LocalRefusal && e.code === "invalid_arguments");
}

function noCoords(value: unknown): void {
  const s = JSON.stringify(value);
  assert.ok(!s.includes("1.5"), "latitude leaked");
  assert.ok(!s.includes("2.5"), "longitude leaked");
}

test("clockToMinutes / resolveChargeClock: HH:MM or minutes, not both", () => {
  assert.equal(clockToMinutes("01:30", "start"), 90);
  assert.equal(resolveChargeClock({ start: "01:30" }, "start_time", "start", true), 90);
  assert.equal(resolveChargeClock({ start_time: 90 }, "start_time", "start", true), 90);
  assert.equal(resolveChargeClock({}, "end_time", "end", false), undefined);
  assertInvalid(() => clockToMinutes("24:00", "start"));
  assertInvalid(() => resolveChargeClock({}, "start_time", "start", true));
  assertInvalid(() => resolveChargeClock({ start: "01:30", start_time: 90 }, "start_time", "start", true));
});

test("buildAddChargeSchedule: proxy body; coordinates never in preview", () => {
  const { body: b, preview } = buildAddChargeSchedule({
    ...BASE_ADD,
    end_enabled: true,
    end: "06:00",
    one_time: true,
    id: 42,
  });
  assert.deepEqual(b, {
    days_of_week: "Weekdays",
    enabled: true,
    start_enabled: true,
    end_enabled: true,
    start_time: 90,
    end_time: 360,
    lat: 1.5,
    lon: 2.5,
    one_time: true,
    id: 42,
  });
  const pb = preview.body as Record<string, unknown>;
  assert.equal(pb.lat, "[coordinates, not echoed]");
  assert.equal(pb.lon, "[coordinates, not echoed]");
  noCoords(preview);

  const updateNoLoc = buildAddChargeSchedule({
    days_of_week: ["Mon", "Wed"],
    enabled: false,
    start_enabled: true,
    end_enabled: false,
    start: "08:15",
    id: 42,
  });
  assert.equal(updateNoLoc.body.lat, undefined);
  assert.equal(updateNoLoc.body.lon, undefined);
  assert.equal((updateNoLoc.preview.body as Record<string, unknown>).lat, "[schedule location, read at send time]");
});

test("buildAddChargeSchedule: validation before any network shape", () => {
  assertInvalid(() => buildAddChargeSchedule({ ...BASE_ADD, lat: 91 }));
  assertInvalid(() => buildAddChargeSchedule({ days_of_week: "Mon", enabled: true, start_enabled: true, end_enabled: false, start_time: 0 }));
  assertInvalid(() => buildAddChargeSchedule({ ...BASE_ADD, start_enabled: false, end_enabled: false }));
  assertInvalid(() => buildAddChargeSchedule({ ...BASE_ADD, start_time: undefined }));
  assertInvalid(() => buildAddChargeSchedule({ ...BASE_ADD, lat: 1.5, lon: undefined }));
  assertInvalid(() => buildAddChargeSchedule({ ...BASE_ADD, start: "01:30" }));
  assertInvalid(() => buildAddChargeSchedule({ ...BASE_ADD, id: 0 }));
});

test("parseSavedChargeSchedule: keeps rewrite fields; refuses missing location", () => {
  const parsed = parseSavedChargeSchedule(SAVED);
  assert.ok(parsed);
  assert.equal(parsed.days_of_week, "Weekdays");
  assert.equal(parsed.lat, 1.5);
  assert.equal(parsed.lon, 2.5);
  assert.equal(parseSavedChargeSchedule({ ...SAVED, latitude: undefined, longitude: undefined }), undefined);
  assert.equal(parseSavedChargeSchedule({ ...SAVED, id: 0 }), undefined);
});

test("add_charge_schedule: dry-run hides coordinates and makes zero network calls", async () => {
  const { ctx, calls } = setup(baseEnv(ON));
  const c = await connect(ctx);
  const b = body(await c.callTool({ name: "add_charge_schedule", arguments: BASE_ADD }));
  assert.equal(b.dryRun, true);
  assert.equal(b.sent, false);
  assert.equal(b.endpoint, "POST /api/1/vehicles/{vin}/command/add_charge_schedule");
  noCoords(b);
  assert.equal(calls.length, 0);
});

test("add_charge_schedule: confirm without user_request refused; nothing sent", async () => {
  const { ctx, calls } = setup(baseEnv(ON));
  const c = await connect(ctx);
  const b = body(await c.callTool({
    name: "add_charge_schedule",
    arguments: { ...BASE_ADD, confirm: true },
  }));
  assert.equal(b.code, "user_request_required");
  assert.equal(calls.length, 0);
});

test("add_charge_schedule: happy path via proxy; never Fleet REST; never wakes", async () => {
  const { ctx, calls } = setup(baseEnv(ON), addCmd());
  const c = await connect(ctx);
  const b = body(await c.callTool({
    name: "add_charge_schedule",
    arguments: {
      days_of_week: ["Tue", "Thu"],
      enabled: true,
      start_enabled: true,
      end_enabled: true,
      start: "23:00",
      end_time: 360,
      lat: 3.5,
      lon: 4.5,
      one_time: false,
      ...intent,
    },
  }));
  assert.equal(b.ok, true);
  assert.equal(b.sent, true);
  assert.equal(b.readBackWith, "get_schedules");
  assert.ok(!JSON.stringify(b).includes("3.5"));
  const sent = cmdCalls(calls);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, `${PROXY}/api/1/vehicles/${VIN}/command/add_charge_schedule`);
  assert.deepEqual(sentBody(sent[0]), {
    days_of_week: "Tues,Thurs",
    enabled: true,
    start_enabled: true,
    end_enabled: true,
    start_time: 1380,
    end_time: 360,
    lat: 3.5,
    lon: 4.5,
    one_time: false,
  });
  assert.ok(!calls.some((x) => x.url.startsWith(BASE) && x.url.includes("/command/")));
  assert.ok(!calls.some((x) => x.url.includes("wake_up")));
  assert.equal(dataCalls(calls).length, 0);
});

test("add_charge_schedule: update by id without lat/lon copies saved location; output stays private", async () => {
  const { ctx, calls } = setup(baseEnv(ON), {
    ...addCmd(),
    [`GET ${BASE}/api/1/vehicles/${VIN}/vehicle_data`]: liveSchedules(),
  });
  const b = body(await (await connect(ctx)).callTool({
    name: "add_charge_schedule",
    arguments: {
      id: 42,
      days_of_week: "Weekdays",
      enabled: true,
      start_enabled: true,
      end_enabled: true,
      start_time: 120,
      end_time: 360,
      one_time: false,
      ...intent,
    },
  }));
  assert.equal(b.ok, true);
  noCoords(b);
  assert.equal(dataCalls(calls).length, 1);
  assert.equal(new URL(dataCalls(calls)[0].url).searchParams.get("endpoints"), "charge_schedule_data");
  assert.deepEqual(sentBody(cmdCalls(calls)[0]), {
    days_of_week: "Weekdays",
    enabled: true,
    start_enabled: true,
    end_enabled: true,
    start_time: 120,
    end_time: 360,
    one_time: false,
    id: 42,
    lat: 1.5,
    lon: 2.5,
  });
});

test("add_charge_schedule: TESLA_FLEET_DRY_RUN masks coordinates and makes no network call", async () => {
  const { ctx, calls } = setup(baseEnv({ ...ON, TESLA_FLEET_DRY_RUN: "1" }));
  const b = body(await (await connect(ctx)).callTool({
    name: "add_charge_schedule",
    arguments: { ...BASE_ADD, id: 42, ...intent },
  }));
  assert.equal(b.dryRunMode, "TESLA_FLEET_DRY_RUN");
  assert.equal(b.sent, false);
  assert.equal(calls.length, 0);
  noCoords(b);
});

test("set_charge_schedule_enabled: disable and re-enable preserve saved settings; locations stay private", async () => {
  for (const enabled of [false, true]) {
    const saved = { ...SAVED, enabled: !enabled };
    const { ctx, calls } = setup(baseEnv(ON), {
      ...addCmd(),
      [`GET ${BASE}/api/1/vehicles/${VIN}/vehicle_data`]: liveSchedules([saved]),
    });
    const b = body(await (await connect(ctx)).callTool({
      name: "set_charge_schedule_enabled",
      arguments: { id: 42, enabled, confirm: true, user_request: enabled ? "turn scheduled charging back on" : "charge as soon as I plug in" },
    }));
    assert.equal(b.ok, true, String(enabled));
    noCoords(b);
    assert.equal(cmdCalls(calls)[0].url, `${PROXY}/api/1/vehicles/${VIN}/command/add_charge_schedule`);
    assert.deepEqual(sentBody(cmdCalls(calls)[0]), {
      id: 42,
      days_of_week: "Weekdays",
      enabled,
      start_enabled: true,
      end_enabled: true,
      start_time: 90,
      end_time: 360,
      one_time: false,
      lat: 1.5,
      lon: 2.5,
    });
    assert.equal(dataCalls(calls).length, 1);
    assert.ok(!calls.some((x) => x.url.includes("wake_up")));
  }
});

test("set_charge_schedule_enabled: dry-run makes zero network calls and does not invent a location", async () => {
  const { ctx, calls } = setup(baseEnv(ON));
  const b = body(await (await connect(ctx)).callTool({
    name: "set_charge_schedule_enabled",
    arguments: { id: 42, enabled: false },
  }));
  assert.equal(b.dryRun, true);
  assert.equal(b.sent, false);
  assert.equal(b.endpoint, "POST /api/1/vehicles/{vin}/command/add_charge_schedule");
  noCoords(b);
  assert.equal(calls.length, 0);
});

test("set_charge_schedule_enabled: missing or incomplete schedule refused; nothing sent", async () => {
  {
    const { ctx, calls } = setup(baseEnv(ON), {
      ...addCmd(),
      [`GET ${BASE}/api/1/vehicles/${VIN}/vehicle_data`]: liveSchedules([]),
    });
    const b = body(await (await connect(ctx)).callTool({
      name: "set_charge_schedule_enabled",
      arguments: { id: 42, enabled: false, ...intent },
    }));
    assert.equal(b.code, "charge_schedule_not_found");
    assert.equal(cmdCalls(calls).length, 0);
  }
  {
    const { ctx, calls } = setup(baseEnv(ON), {
      ...addCmd(),
      [`GET ${BASE}/api/1/vehicles/${VIN}/vehicle_data`]: liveSchedules([{ ...SAVED, latitude: undefined, longitude: undefined }]),
    });
    const b = body(await (await connect(ctx)).callTool({
      name: "set_charge_schedule_enabled",
      arguments: { id: 42, enabled: true, ...intent },
    }));
    assert.equal(b.code, "charge_schedule_incomplete");
    assert.equal(cmdCalls(calls).length, 0);
    noCoords(b);
  }
});

test("charge schedule commands: asleep / unpaired / no proxy refused before send", async () => {
  {
    const { ctx, calls } = setup(baseEnv(ON), {
      ...addCmd(),
      [`GET ${BASE}/api/1/vehicles/${VIN}`]: () => ({ status: 200, body: { response: { vin: VIN, state: "asleep" } } }),
    });
    const b = body(await (await connect(ctx)).callTool({ name: "add_charge_schedule", arguments: { ...BASE_ADD, ...intent } }));
    assert.equal(b.code, "vehicle_not_online");
    assert.equal(cmdCalls(calls).length, 0);
  }
  {
    const { ctx, calls } = setup(baseEnv(ON), {
      ...addCmd(),
      [`POST ${BASE}/api/1/vehicles/fleet_status`]: () => ({
        status: 200,
        body: { response: { key_paired_vins: [], unpaired_vins: [VIN] } },
      }),
    });
    const b = body(await (await connect(ctx)).callTool({ name: "add_charge_schedule", arguments: { ...BASE_ADD, ...intent } }));
    assert.equal(b.code, "virtual_key_missing");
    assert.equal(cmdCalls(calls).length, 0);
  }
  {
    const env = baseEnv(ON);
    delete (env as Record<string, string | undefined>).TESLA_COMMAND_PROXY_URL;
    const { ctx, calls } = setup(env);
    const b = body(await (await connect(ctx)).callTool({ name: "add_charge_schedule", arguments: { ...BASE_ADD, ...intent } }));
    assert.equal(b.code, "proxy_not_configured");
    assert.equal(calls.length, 0);
  }
});

test("add_charge_schedule: 408 → state_unknown not retried; vehicle rejection surfaced", async () => {
  {
    const { ctx, calls } = setup(baseEnv(ON), addCmd(() => ({ status: 408, body: { error: "vehicle unavailable" } })));
    const b = body(await (await connect(ctx)).callTool({ name: "add_charge_schedule", arguments: { ...BASE_ADD, ...intent } }));
    assert.equal(b.code, "state_unknown");
    assert.equal(cmdCalls(calls).length, 1);
  }
  {
    const { ctx } = setup(baseEnv(ON), addCmd(() => ({
      status: 200,
      body: { response: { result: false, reason: "could_not_execute" } },
    })));
    const b = body(await (await connect(ctx)).callTool({ name: "add_charge_schedule", arguments: { ...BASE_ADD, ...intent } }));
    assert.equal(b.ok, false);
    assert.equal(b.sent, true);
    assert.equal(b.reason, "could_not_execute");
  }
});

test("add_charge_schedule: invalid args refused with zero network", async () => {
  const { ctx, calls } = setup(baseEnv(ON));
  const c = await connect(ctx);
  const bad: Record<string, unknown>[] = [
    { days_of_week: "Mon", enabled: true, start_enabled: true, end_enabled: false, lat: 1, lon: 2 },
    { ...BASE_ADD, days_of_week: "Nope" },
    { ...BASE_ADD, start: "25:00", start_time: undefined },
    { ...BASE_ADD, start: "01:30" },
    { ...BASE_ADD, start_enabled: false, end_enabled: false },
    { ...BASE_ADD, lat: "1" },
    { ...BASE_ADD, lat: undefined, lon: undefined },
  ];
  for (const a of bad) {
    for (const extra of [{}, intent]) {
      const res = await c.callTool({ name: "add_charge_schedule", arguments: { ...a, ...extra } });
      assert.equal(isError(res), true, JSON.stringify(a));
      assert.equal(body(res).code, "invalid_arguments", JSON.stringify(a));
    }
  }
  assert.equal(calls.length, 0);
});

test("remove_charge_schedule: dry-run, send, validation, errors", async () => {
  {
    const { ctx, calls } = setup(baseEnv(ON));
    const c = await connect(ctx);
    const pre = body(await c.callTool({ name: "remove_charge_schedule", arguments: { id: 42 } }));
    assert.equal(pre.dryRun, true);
    assert.deepEqual(pre.body, { id: 42 });
    assert.equal(calls.length, 0);
    const bad = body(await c.callTool({ name: "remove_charge_schedule", arguments: { id: 0, ...intent } }));
    assert.equal(bad.code, "invalid_arguments");
    const noIntent = body(await c.callTool({ name: "remove_charge_schedule", arguments: { id: 42, confirm: true } }));
    assert.equal(noIntent.code, "user_request_required");
    assert.equal(calls.length, 0);
  }
  {
    const { ctx, calls } = setup(baseEnv(ON), removeCmd());
    const b = body(await (await connect(ctx)).callTool({
      name: "remove_charge_schedule",
      arguments: { id: 42, confirm: true, user_request: "remove the night charge schedule" },
    }));
    assert.equal(b.ok, true);
    assert.equal(b.readBackWith, "get_schedules");
    assert.equal(cmdCalls(calls)[0].url, `${PROXY}/api/1/vehicles/${VIN}/command/remove_charge_schedule`);
    assert.deepEqual(sentBody(cmdCalls(calls)[0]), { id: 42 });
  }
});

test("charge schedule commands: hidden and refused in read-only; listed when commands on", async () => {
  for (const n of ["add_charge_schedule", "set_charge_schedule_enabled", "remove_charge_schedule"] as const) {
    const { ctx, calls } = setup(baseEnv({ TESLA_DEFAULT_VIN: VIN }));
    const c = await connect(ctx);
    const names = (await c.listTools()).tools.map((t) => t.name);
    assert.ok(!names.includes(n), n);
    const args = n === "add_charge_schedule" ? BASE_ADD : n === "set_charge_schedule_enabled" ? { id: 1, enabled: false } : { id: 1 };
    const res = await c.callTool({ name: n, arguments: { ...args, ...intent } });
    assert.equal(isError(res), true);
    assert.equal(body(res).readOnly, true);
    assert.equal(calls.length, 0);
  }
  const { ctx } = setup(baseEnv(ON));
  const tools = (await (await connect(ctx)).listTools()).tools;
  const add = tools.find((t) => t.name === "add_charge_schedule");
  const tog = tools.find((t) => t.name === "set_charge_schedule_enabled");
  const rem = tools.find((t) => t.name === "remove_charge_schedule");
  assert.ok(add && tog && rem);
  assert.match(String(add.description), /never from a routine/i);
  assert.match(String(add.description), /vehicle_charging_cmds/);
  assert.match(String(add.description), /v0\.2\.1/);
  assert.match(String(add.description), /v0\.4\.1/);
  assert.match(String(tog.description), /read from the car/i);
  assert.match(String(tog.description), /never echoed|not returned/i);
  assert.match(String(rem.description), /get_schedules/);
});

test("get_schedules still drops charge schedule locations after write tools exist", async () => {
  const { ctx } = setup(baseEnv({ TESLA_DEFAULT_VIN: VIN }), {
    [`GET ${BASE}/api/1/vehicles/${VIN}/vehicle_data`]: liveSchedules(),
  });
  const b = body(await (await connect(ctx)).callTool({ name: "get_schedules", arguments: {} }));
  const cs = (b.chargeSchedules as Array<Record<string, unknown>>)[0];
  assert.equal(cs.id, 42);
  assert.equal(cs.start, "01:30");
  noCoords(b);
  assert.equal(cs.latitude, undefined);
  assert.equal(cs.longitude, undefined);
});
