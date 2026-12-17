/**
 * 0.9.13: add_precondition_schedule / remove_precondition_schedule.
 * Request shape matches stock tesla-http-proxy pkg/proxy/command.go (days_of_week string,
 * precondition_time minutes, required lat/lon/enabled; optional one_time/id/name).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildAddPreconditionSchedule,
  departureToMinutes,
  encodeDaysOfWeek,
  MAX_PRECONDITION_TIME,
  MAX_SCHEDULE_NAME_LENGTH,
  resolvePreconditionTime,
} from "../src/tools/commands.js";
import { LocalRefusal } from "../src/errors.js";
import { BASE, PROXY, VIN, baseEnv, body, connect, isError, setup } from "./helpers.js";
import type { Call, Route } from "./helpers.js";

const ON = { TESLA_FLEET_READ_ONLY: "false", TESLA_DEFAULT_VIN: VIN };
const intent = { confirm: true, user_request: "schedule cabin heat for 7:00 on weekdays" };
const ok: Route = () => ({ status: 200, body: { response: { result: true, reason: "" } } });

const addCmd = (r: Route = ok) => ({
  [`POST ${PROXY}/api/1/vehicles/${VIN}/command/add_precondition_schedule`]: r,
});
const removeCmd = (r: Route = ok) => ({
  [`POST ${PROXY}/api/1/vehicles/${VIN}/command/remove_precondition_schedule`]: r,
});
const cmdCalls = (calls: Call[]) => calls.filter((x) => x.url.includes("/command/"));
const sentBody = (c: Call) => JSON.parse(c.body ?? "{}") as Record<string, unknown>;

const BASE_ADD = {
  days_of_week: "Weekdays",
  enabled: true,
  lat: 1.5,
  lon: 2.5,
  precondition_time: 420,
};

function assertInvalid(fn: () => unknown): void {
  assert.throws(fn, (e: unknown) => e instanceof LocalRefusal && e.code === "invalid_arguments");
}

test("encodeDaysOfWeek: All, Weekdays, lists, bitmask; Tue/Thu → Tues/Thurs for the proxy", () => {
  assert.equal(encodeDaysOfWeek("All"), "All");
  assert.equal(encodeDaysOfWeek("weekdays"), "Weekdays");
  assert.equal(encodeDaysOfWeek("Mon,Wed"), "Mon,Wed");
  assert.equal(encodeDaysOfWeek("Monday, Wednesday"), "Mon,Wed");
  assert.equal(encodeDaysOfWeek(["Sun", "Tue", "Thu"]), "Sun,Tues,Thurs");
  assert.equal(encodeDaysOfWeek(127), "All");
  assert.equal(encodeDaysOfWeek(62), "Weekdays");
  assert.equal(encodeDaysOfWeek(65), "Sun,Sat");
  assert.equal(encodeDaysOfWeek("Tue"), "Tues");
  assert.equal(encodeDaysOfWeek("Thu"), "Thurs");
  // Weekdays/All are bits, so extra days are kept rather than dropped.
  assert.equal(encodeDaysOfWeek("Weekdays,Sat"), "Mon,Tues,Wed,Thurs,Fri,Sat");
  assert.equal(encodeDaysOfWeek(["Weekdays", "Sun", "Sat"]), "All");
  assert.equal(encodeDaysOfWeek("All,Mon"), "All");
});

test("encodeDaysOfWeek: refuse empty, unknown, prototype keys, out-of-range bitmask", () => {
  for (const v of ["", " ", [], "Blursday", "constructor", "__proto__", "toString", 0, 128, -1, 1.5, null, {}, "Mon,"]) {
    assertInvalid(() => encodeDaysOfWeek(v));
  }
});

test("departureToMinutes / resolvePreconditionTime: HH:MM or minutes, not both", () => {
  assert.equal(departureToMinutes("00:00"), 0);
  assert.equal(departureToMinutes("7:30"), 450);
  assert.equal(departureToMinutes("23:59"), MAX_PRECONDITION_TIME);
  assert.equal(resolvePreconditionTime({ departure: "07:00" }), 420);
  assert.equal(resolvePreconditionTime({ precondition_time: 65 }), 65);
  assertInvalid(() => departureToMinutes("24:00"));
  assertInvalid(() => departureToMinutes("7:60"));
  assertInvalid(() => departureToMinutes("7"));
  assertInvalid(() => resolvePreconditionTime({}));
  assertInvalid(() => resolvePreconditionTime({ departure: "07:00", precondition_time: 420 }));
  assertInvalid(() => resolvePreconditionTime({ precondition_time: 1440 }));
});

test("buildAddPreconditionSchedule: proxy body; coordinates never in preview", () => {
  const { body: b, preview } = buildAddPreconditionSchedule({
    ...BASE_ADD,
    one_time: true,
    id: 99,
    name: "Work",
  });
  assert.deepEqual(b, {
    days_of_week: "Weekdays",
    enabled: true,
    lat: 1.5,
    lon: 2.5,
    precondition_time: 420,
    one_time: true,
    id: 99,
    name: "Work",
  });
  const pb = preview.body as Record<string, unknown>;
  assert.equal(pb.lat, "[coordinates, not echoed]");
  assert.equal(pb.lon, "[coordinates, not echoed]");
  assert.equal(pb.days_of_week, "Weekdays");
  assert.equal(pb.precondition_time, 420);
  assert.ok(!JSON.stringify(preview).includes("1.5"));
  assert.ok(!JSON.stringify(preview).includes("2.5"));

  const fromDeparture = buildAddPreconditionSchedule({
    days_of_week: ["Mon", "Wed"],
    enabled: false,
    lat: 1,
    lon: 2,
    departure: "08:15",
  });
  assert.deepEqual(fromDeparture.body, {
    days_of_week: "Mon,Wed",
    enabled: false,
    lat: 1,
    lon: 2,
    precondition_time: 495,
  });
});

test("buildAddPreconditionSchedule: validation before any network shape", () => {
  assertInvalid(() => buildAddPreconditionSchedule({ days_of_week: "Mon", enabled: true, lat: 91, lon: 0, precondition_time: 0 }));
  assertInvalid(() => buildAddPreconditionSchedule({ days_of_week: "Mon", enabled: true, lat: 0, lon: 181, precondition_time: 0 }));
  assertInvalid(() => buildAddPreconditionSchedule({ days_of_week: "Mon", enabled: "yes", lat: 0, lon: 0, precondition_time: 0 }));
  assertInvalid(() => buildAddPreconditionSchedule({ days_of_week: "Mon", enabled: true, lat: 0, lon: 0, precondition_time: 0, id: 0 }));
  assertInvalid(() => buildAddPreconditionSchedule({ days_of_week: "Mon", enabled: true, lat: 0, lon: 0, precondition_time: 0, name: "" }));
  assertInvalid(() => buildAddPreconditionSchedule({
    days_of_week: "Mon", enabled: true, lat: 0, lon: 0, precondition_time: 0, name: "x".repeat(MAX_SCHEDULE_NAME_LENGTH + 1),
  }));
  assertInvalid(() => buildAddPreconditionSchedule({ days_of_week: "Mon", enabled: true, lat: 0, lon: 0 }));
  assertInvalid(() => buildAddPreconditionSchedule({ days_of_week: "Mon", enabled: true, lat: Number.NaN, lon: 0, precondition_time: 0 }));
  assertInvalid(() => buildAddPreconditionSchedule({ days_of_week: "Mon", enabled: true, lat: 0, lon: Number.POSITIVE_INFINITY, precondition_time: 0 }));
  assertInvalid(() => buildAddPreconditionSchedule({ days_of_week: "Mon", enabled: true, lat: 0, lon: 0, precondition_time: 0, one_time: "yes" }));
  assertInvalid(() => buildAddPreconditionSchedule({ days_of_week: "Mon", enabled: true, lat: 0, lon: 0, precondition_time: 0, name: "Work\n" }));
  assertInvalid(() => buildAddPreconditionSchedule({ days_of_week: "Mon", enabled: true, lat: 0, lon: 0, precondition_time: 0, name: "Work\u0000" }));
  assertInvalid(() => buildAddPreconditionSchedule({ days_of_week: "constructor", enabled: true, lat: 0, lon: 0, precondition_time: 0 }));
});

test("add_precondition_schedule: dry-run hides coordinates and makes zero network calls", async () => {
  const { ctx, calls } = setup(baseEnv(ON));
  const c = await connect(ctx);
  const b = body(await c.callTool({ name: "add_precondition_schedule", arguments: BASE_ADD }));
  assert.equal(b.dryRun, true);
  assert.equal(b.sent, false);
  assert.equal(b.endpoint, "POST /api/1/vehicles/{vin}/command/add_precondition_schedule");
  assert.deepEqual(b.body, {
    days_of_week: "Weekdays",
    enabled: true,
    lat: "[coordinates, not echoed]",
    lon: "[coordinates, not echoed]",
    precondition_time: 420,
  });
  assert.ok(!JSON.stringify(b).includes("1.5"));
  assert.equal(calls.length, 0);
});

test("add_precondition_schedule: confirm without user_request refused; nothing sent", async () => {
  const { ctx, calls } = setup(baseEnv(ON));
  const c = await connect(ctx);
  const b = body(await c.callTool({
    name: "add_precondition_schedule",
    arguments: { ...BASE_ADD, confirm: true },
  }));
  assert.equal(b.code, "user_request_required");
  assert.equal(calls.length, 0);
});

test("add_precondition_schedule: happy path via proxy; never Fleet REST; never wakes", async () => {
  const { ctx, calls } = setup(baseEnv(ON), addCmd());
  const c = await connect(ctx);
  const b = body(await c.callTool({
    name: "add_precondition_schedule",
    arguments: {
      days_of_week: ["Tue", "Thu"],
      enabled: true,
      lat: 3.5,
      lon: 4.5,
      departure: "06:30",
      one_time: false,
      name: "Gym",
      ...intent,
    },
  }));
  assert.equal(b.ok, true);
  assert.equal(b.sent, true);
  assert.equal(b.readBackWith, "get_schedules");
  assert.ok(!JSON.stringify(b).includes("3.5"));
  const sent = cmdCalls(calls);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, `${PROXY}/api/1/vehicles/${VIN}/command/add_precondition_schedule`);
  assert.deepEqual(sentBody(sent[0]), {
    days_of_week: "Tues,Thurs",
    enabled: true,
    lat: 3.5,
    lon: 4.5,
    precondition_time: 390,
    one_time: false,
    name: "Gym",
  });
  assert.match(sent[0].headers.Authorization, /^Bearer access-EXAMPLE-/);
  assert.ok(!calls.some((x) => x.url.startsWith(BASE) && x.url.includes("/command/")));
  assert.ok(!calls.some((x) => x.url.includes("wake_up")));
});

test("add_precondition_schedule: update existing id; TESLA_FLEET_DRY_RUN masks coordinates", async () => {
  const { ctx, calls } = setup(baseEnv({ ...ON, TESLA_FLEET_DRY_RUN: "1" }));
  const c = await connect(ctx);
  const b = body(await c.callTool({
    name: "add_precondition_schedule",
    arguments: { ...BASE_ADD, id: 12345, ...intent },
  }));
  assert.equal(b.dryRunMode, "TESLA_FLEET_DRY_RUN");
  assert.equal(b.sent, false);
  assert.equal(calls.length, 0);
  const would = (b.wouldSend as Array<{ body: Record<string, unknown> }>)[0];
  assert.equal(would.body.lat, "[coordinates, not echoed]");
  assert.equal(would.body.lon, "[coordinates, not echoed]");
  assert.equal(would.body.id, 12345);
  assert.ok(!JSON.stringify(b).includes("1.5"));
});

test("add_precondition_schedule: asleep / unpaired / no proxy refused before send", async () => {
  {
    const { ctx, calls } = setup(baseEnv(ON), {
      ...addCmd(),
      [`GET ${BASE}/api/1/vehicles/${VIN}`]: () => ({ status: 200, body: { response: { vin: VIN, state: "asleep" } } }),
    });
    const b = body(await (await connect(ctx)).callTool({ name: "add_precondition_schedule", arguments: { ...BASE_ADD, ...intent } }));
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
    const b = body(await (await connect(ctx)).callTool({ name: "add_precondition_schedule", arguments: { ...BASE_ADD, ...intent } }));
    assert.equal(b.code, "virtual_key_missing");
    assert.equal(cmdCalls(calls).length, 0);
  }
  {
    const env = baseEnv(ON);
    delete (env as Record<string, string | undefined>).TESLA_COMMAND_PROXY_URL;
    const { ctx, calls } = setup(env);
    const b = body(await (await connect(ctx)).callTool({ name: "add_precondition_schedule", arguments: { ...BASE_ADD, ...intent } }));
    assert.equal(b.code, "proxy_not_configured");
    assert.equal(calls.length, 0);
  }
});

test("add_precondition_schedule: 408 → state_unknown not retried; vehicle rejection surfaced", async () => {
  {
    const { ctx, calls } = setup(baseEnv(ON), addCmd(() => ({ status: 408, body: { error: "vehicle unavailable" } })));
    const b = body(await (await connect(ctx)).callTool({ name: "add_precondition_schedule", arguments: { ...BASE_ADD, ...intent } }));
    assert.equal(b.code, "state_unknown");
    assert.equal(cmdCalls(calls).length, 1);
  }
  {
    const { ctx } = setup(baseEnv(ON), addCmd(() => ({
      status: 200,
      body: { response: { result: false, reason: "could_not_execute" } },
    })));
    const b = body(await (await connect(ctx)).callTool({ name: "add_precondition_schedule", arguments: { ...BASE_ADD, ...intent } }));
    assert.equal(b.ok, false);
    assert.equal(b.sent, true);
    assert.equal(b.reason, "could_not_execute");
  }
});

test("add_precondition_schedule: invalid args refused with zero network", async () => {
  const { ctx, calls } = setup(baseEnv(ON));
  const c = await connect(ctx);
  const bad: Record<string, unknown>[] = [
    { days_of_week: "Mon", enabled: true, lat: 1, lon: 2 },
    { days_of_week: "Nope", enabled: true, lat: 1, lon: 2, precondition_time: 0 },
    { days_of_week: "Mon", enabled: true, lat: 1, lon: 2, departure: "25:00" },
    { days_of_week: "Mon", enabled: true, lat: 1, lon: 2, precondition_time: 420, departure: "07:00" },
    { days_of_week: "Mon", enabled: true, lat: 1, lon: 2, precondition_time: -1 },
    { days_of_week: "Mon", enabled: true, lat: "1", lon: 2, precondition_time: 0 },
    { days_of_week: "constructor", enabled: true, lat: 1, lon: 2, precondition_time: 0 },
    { days_of_week: "__proto__", enabled: true, lat: 1, lon: 2, precondition_time: 0 },
    { days_of_week: "Mon", enabled: true, lat: Number.NaN, lon: 2, precondition_time: 0 },
    { days_of_week: "Mon", enabled: true, lat: 1, lon: Number.POSITIVE_INFINITY, precondition_time: 0 },
    { days_of_week: "Mon", enabled: true, lat: 1, lon: 2, precondition_time: 0, one_time: "yes" },
    { days_of_week: "Mon", enabled: true, lat: 1, lon: 2, precondition_time: 0, name: "line\nbreak" },
  ];
  for (const a of bad) {
    for (const extra of [{}, intent]) {
      const res = await c.callTool({ name: "add_precondition_schedule", arguments: { ...a, ...extra } });
      assert.equal(isError(res), true, JSON.stringify(a));
      assert.equal(body(res).code, "invalid_arguments", JSON.stringify(a));
    }
  }
  assert.equal(calls.length, 0);
});

test("remove_precondition_schedule: dry-run, send, validation, errors", async () => {
  {
    const { ctx, calls } = setup(baseEnv(ON));
    const c = await connect(ctx);
    const pre = body(await c.callTool({ name: "remove_precondition_schedule", arguments: { id: 42 } }));
    assert.equal(pre.dryRun, true);
    assert.deepEqual(pre.body, { id: 42 });
    assert.equal(calls.length, 0);
    const bad = body(await c.callTool({ name: "remove_precondition_schedule", arguments: { id: 0, ...intent } }));
    assert.equal(bad.code, "invalid_arguments");
    for (const id of ["42", 1.5, -1, null, Number.NaN]) {
      const shaped = body(await c.callTool({ name: "remove_precondition_schedule", arguments: { id, ...intent } }));
      assert.equal(shaped.code, "invalid_arguments", JSON.stringify(id));
    }
    const noIntent = body(await c.callTool({ name: "remove_precondition_schedule", arguments: { id: 42, confirm: true } }));
    assert.equal(noIntent.code, "user_request_required");
    assert.equal(calls.length, 0);
  }
  {
    const { ctx, calls } = setup(baseEnv({ ...ON, TESLA_FLEET_DRY_RUN: "1" }));
    const b = body(await (await connect(ctx)).callTool({
      name: "remove_precondition_schedule",
      arguments: { id: 42, ...intent },
    }));
    assert.equal(b.dryRunMode, "TESLA_FLEET_DRY_RUN");
    assert.equal(b.sent, false);
    assert.deepEqual((b.wouldSend as Array<{ body: Record<string, unknown> }>)[0].body, { id: 42 });
    assert.equal(calls.length, 0);
  }
  {
    const { ctx, calls } = setup(baseEnv(ON), removeCmd());
    const b = body(await (await connect(ctx)).callTool({
      name: "remove_precondition_schedule",
      arguments: { id: 42, confirm: true, user_request: "remove the work precondition schedule" },
    }));
    assert.equal(b.ok, true);
    assert.equal(b.readBackWith, "get_schedules");
    assert.equal(cmdCalls(calls)[0].url, `${PROXY}/api/1/vehicles/${VIN}/command/remove_precondition_schedule`);
    assert.deepEqual(sentBody(cmdCalls(calls)[0]), { id: 42 });
  }
  {
    const { ctx, calls } = setup(baseEnv(ON), {
      ...removeCmd(),
      [`GET ${BASE}/api/1/vehicles/${VIN}`]: () => ({ status: 200, body: { response: { vin: VIN, state: "offline" } } }),
    });
    const b = body(await (await connect(ctx)).callTool({
      name: "remove_precondition_schedule",
      arguments: { id: 1, confirm: true, user_request: "delete schedule 1" },
    }));
    assert.equal(b.code, "vehicle_not_online");
    assert.equal(cmdCalls(calls).length, 0);
  }
  {
    const { ctx, calls } = setup(baseEnv(ON), removeCmd(() => ({ status: 503, body: { error: "unavailable" } })));
    const b = body(await (await connect(ctx)).callTool({
      name: "remove_precondition_schedule",
      arguments: { id: 7, confirm: true, user_request: "remove schedule" },
    }));
    assert.equal(b.code, "state_unknown");
    assert.equal(cmdCalls(calls).length, 1);
  }
});

test("schedule commands: hidden and refused in read-only; listed when commands on", async () => {
  for (const n of ["add_precondition_schedule", "remove_precondition_schedule"] as const) {
    const { ctx, calls } = setup(baseEnv({ TESLA_DEFAULT_VIN: VIN }));
    const c = await connect(ctx);
    const names = (await c.listTools()).tools.map((t) => t.name);
    assert.ok(!names.includes(n), n);
    const args = n === "add_precondition_schedule" ? BASE_ADD : { id: 1 };
    const res = await c.callTool({ name: n, arguments: { ...args, ...intent } });
    assert.equal(isError(res), true);
    assert.equal(body(res).readOnly, true);
    assert.equal(calls.length, 0);
  }
  const { ctx } = setup(baseEnv(ON));
  const tools = (await (await connect(ctx)).listTools()).tools;
  const add = tools.find((t) => t.name === "add_precondition_schedule");
  const rem = tools.find((t) => t.name === "remove_precondition_schedule");
  assert.ok(add && rem);
  assert.match(String(add.description), /never from a routine/i);
  assert.match(String(add.description), /previews and dry-runs never echo/i);
  assert.match(String(add.description), /replaces the whole schedule/i);
  assert.match(String(add.description), /v0\.2\.1/);
  const schema = add.inputSchema as { properties: Record<string, { minimum?: number; maximum?: number; minLength?: number; maxLength?: number }> };
  assert.equal(schema.properties.lat.minimum, -90);
  assert.equal(schema.properties.lat.maximum, 90);
  assert.equal(schema.properties.lon.minimum, -180);
  assert.equal(schema.properties.lon.maximum, 180);
  assert.equal(schema.properties.name.minLength, 1);
  assert.equal(schema.properties.name.maxLength, MAX_SCHEDULE_NAME_LENGTH);
  assert.match(String(rem.description), /get_schedules/);
});
