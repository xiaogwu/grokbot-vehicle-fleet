/**
 * 0.9.12: share_navigation_waypoints (navigation_waypoints_request).
 * Encoding matches Home Assistant tesla_fleet.navigate_to_waypoints / tesla-fleet-api.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeNavigationWaypoints, MAX_NAVIGATION_WAYPOINTS } from "../src/tools/commands.js";
import { LocalRefusal, PROXY_NEWER_THAN_V041_COMMANDS, proxyTooOldHint, proxyTooOldMessage } from "../src/errors.js";
import { BASE, PROXY, VIN, baseEnv, body, connect, isError, setup } from "./helpers.js";
import type { Call, Route } from "./helpers.js";

const ON = { TESLA_FLEET_READ_ONLY: "false", TESLA_DEFAULT_VIN: VIN };
const intent = { confirm: true, user_request: "send the school run then the office" };
const ok: Route = () => ({ status: 200, body: { response: { result: true, reason: "" } } });
const PLACE_A = "ExamplePlaceIdSchool";
const PLACE_B = "ExamplePlaceIdOffice";
const PLACE_C = "ExamplePlaceIdHome";

const cmd = (r: Route = ok) => ({
  [`POST ${PROXY}/api/1/vehicles/${VIN}/command/navigation_waypoints_request`]: r,
});
const cmdCalls = (calls: Call[]) => calls.filter((x) => x.url.includes("/command/"));
const sentBody = (c: Call) => JSON.parse(c.body ?? "{}") as Record<string, unknown>;

test("encodeNavigationWaypoints: HA-compatible refId list, order and repeats preserved", () => {
  assert.deepEqual(encodeNavigationWaypoints([PLACE_A, PLACE_B]), {
    waypoints: `refId:${PLACE_A},refId:${PLACE_B}`,
    stopCount: 2,
  });
  assert.deepEqual(encodeNavigationWaypoints([PLACE_A]), {
    waypoints: `refId:${PLACE_A}`,
    stopCount: 1,
  });
  assert.deepEqual(encodeNavigationWaypoints([PLACE_A, PLACE_B, PLACE_A]), {
    waypoints: `refId:${PLACE_A},refId:${PLACE_B},refId:${PLACE_A}`,
    stopCount: 3,
  });
  assert.equal(
    encodeNavigationWaypoints(["Eic" + "x".repeat(1021)]).waypoints,
    `refId:Eic${"x".repeat(1021)}`,
  );
});

test("encodeNavigationWaypoints: refuse empty, malformed, prefixed, over-cap", () => {
  const bad: unknown[] = [
    [],
    "ID_A",
    [42],
    [null],
    [""],
    [" "],
    ["ID A"],
    ["ID_A\n"],
    ["ID_A,ID_B"],
    ["refId:ID_A"],
    ["ID_A:"],
    [PLACE_A, PLACE_B, PLACE_C, "d", "e", "f", "g", "h", "i", "j"], // 10
  ];
  for (const place_ids of bad) {
    assert.throws(
      () => encodeNavigationWaypoints(place_ids),
      (e: unknown) => e instanceof LocalRefusal && e.code === "invalid_arguments",
      JSON.stringify(place_ids),
    );
  }
  assert.throws(
    () => encodeNavigationWaypoints(["x".repeat(1025)]),
    (e: unknown) => e instanceof LocalRefusal && e.code === "invalid_arguments",
  );
  assert.equal(MAX_NAVIGATION_WAYPOINTS, 9);
});

test("share_navigation_waypoints: exact proxy body, never Fleet REST, never wakes, place ids not echoed", async () => {
  const { ctx, calls } = setup(baseEnv(ON), cmd());
  const c = await connect(ctx);
  const pre = body(await c.callTool({
    name: "share_navigation_waypoints",
    arguments: { place_ids: [PLACE_A, PLACE_B, PLACE_C] },
  }));
  assert.equal(pre.dryRun, true);
  assert.equal(pre.sent, false);
  assert.equal(pre.endpoint, "POST /api/1/vehicles/{vin}/command/navigation_waypoints_request");
  assert.deepEqual(pre.body, { waypoints: "[3 Google Place IDs, not echoed]", stopCount: 3 });
  assert.ok(!JSON.stringify(pre).includes(PLACE_A));
  assert.ok(!JSON.stringify(pre).includes("refId:"));
  assert.equal(calls.length, 0);

  const b = body(await c.callTool({
    name: "share_navigation_waypoints",
    arguments: { place_ids: [PLACE_A, PLACE_B, PLACE_C], ...intent },
  }));
  assert.equal(b.ok, true);
  assert.equal(b.sent, true);
  assert.ok(!JSON.stringify(b).includes(PLACE_A), "result never echoes place ids");
  const sent = cmdCalls(calls);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, `${PROXY}/api/1/vehicles/${VIN}/command/navigation_waypoints_request`);
  assert.deepEqual(sentBody(sent[0]), { waypoints: `refId:${PLACE_A},refId:${PLACE_B},refId:${PLACE_C}` });
  assert.ok(!calls.some((x) => x.url.startsWith(BASE) && x.url.includes("/command/")), "never direct Fleet command");
  assert.ok(!calls.some((x) => x.url.includes("wake_up")), "no auto-wake");
});

test("share_navigation_waypoints: dry-run and TESLA_FLEET_DRY_RUN never echo place ids; proxy required", async () => {
  {
    const { ctx, calls } = setup(baseEnv({ ...ON, TESLA_FLEET_DRY_RUN: "1" }), cmd());
    const b = body(await (await connect(ctx)).callTool({
      name: "share_navigation_waypoints",
      arguments: { place_ids: [PLACE_A, PLACE_B], ...intent },
    }));
    assert.equal(b.dryRunMode, "TESLA_FLEET_DRY_RUN");
    assert.equal(b.sent, false);
    const text = JSON.stringify(b);
    assert.ok(!text.includes(PLACE_A) && !text.includes(PLACE_B));
    assert.ok(!text.includes("refId:"));
    assert.match(text, /not echoed/);
    assert.equal(calls.length, 0);
  }
  {
    const env = baseEnv(ON);
    delete (env as Record<string, string | undefined>).TESLA_COMMAND_PROXY_URL;
    const { ctx, calls } = setup(env, {
      [`POST ${BASE}/api/1/vehicles/${VIN}/command/navigation_waypoints_request`]: ok,
    });
    const b = body(await (await connect(ctx)).callTool({
      name: "share_navigation_waypoints",
      arguments: { place_ids: [PLACE_A], ...intent },
    }));
    assert.equal(b.code, "proxy_not_configured");
    assert.equal(b.sent, false);
    assert.equal(calls.length, 0);
  }
});

test("share_navigation_waypoints: stock proxy invalid_command -> proxy_too_old, no unsigned fallback", async () => {
  assert.ok(PROXY_NEWER_THAN_V041_COMMANDS.has("navigation_waypoints_request"));
  assert.match(proxyTooOldMessage("navigation_waypoints_request"), /navigation_waypoints_request/);
  assert.match(proxyTooOldHint("navigation_waypoints_request"), /does not fall back/);

  const replies: Array<[string, Route]> = [
    ["400 invalid_command", () => ({ status: 400, body: { response: null, error: "invalid_command", error_description: "" } })],
    ["400 command not implemented", () => ({ status: 400, body: { error: "command not implemented" } })],
    ["404 unknown command", () => ({ status: 404, body: { error: "unknown command" } })],
  ];
  for (const [label, route] of replies) {
    const { ctx, calls } = setup(baseEnv(ON), cmd(route));
    const b = body(await (await connect(ctx)).callTool({
      name: "share_navigation_waypoints",
      arguments: { place_ids: [PLACE_A, PLACE_B], ...intent },
    }));
    assert.equal(b.ok, false, label);
    assert.equal(b.sent, false, label);
    assert.equal(b.code, "proxy_too_old", label);
    assert.match(String(b.error), /navigation_waypoints_request/);
    assert.match(String(b.hint), /does not fall back to an unsigned request/);
    assert.ok(!JSON.stringify(b).includes(PLACE_A));
    assert.equal(cmdCalls(calls).length, 1, label);
    assert.ok(cmdCalls(calls).every((x) => x.url.startsWith(PROXY)), "never Fleet REST");
  }
});

test("share_navigation_waypoints: invalid args refused with zero network; read-only hides", async () => {
  const { ctx, calls } = setup(baseEnv(ON), cmd());
  const c = await connect(ctx);
  for (const args of [
    {},
    { place_ids: [] },
    { place_ids: ["refId:AlreadyPrefixed"] },
    { place_ids: ["has space"] },
    { place_ids: Array.from({ length: 10 }, (_, i) => `Stop${i}`) },
  ]) {
    for (const extra of [{}, intent]) {
      const res = await c.callTool({ name: "share_navigation_waypoints", arguments: { ...args, ...extra } });
      assert.equal(isError(res), true, JSON.stringify(args));
      assert.equal(body(res).code, "invalid_arguments");
    }
  }
  assert.equal(calls.length, 0);

  const env = baseEnv({ TESLA_DEFAULT_VIN: VIN });
  const ro = setup(env);
  const names = (await (await connect(ro.ctx)).listTools()).tools.map((t) => t.name);
  assert.ok(!names.includes("share_navigation_waypoints"));
});
