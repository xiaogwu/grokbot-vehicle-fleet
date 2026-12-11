/**
 * Parental Controls commands: read-only hiding (fail closed), confirm and dry-run gates, exact
 * proxy bodies, PIN only from the environment, proxy-too-old error, no unsigned fallback.
 * All HTTP goes to the fake fetch; no real vehicle, proxy or token is involved.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { PARENTAL_SETTINGS } from "../src/tools/parental.js";
import {
  BASE, PARENTAL_COMMANDS, PROXY, VIN, baseEnv, body, connect, isError, setup, type Call, type Route,
} from "./helpers.js";

const PIN = "4826";
const ON = { TESLA_FLEET_READ_ONLY: "false", TESLA_FLEET_ENABLE_PARENTAL: "1", TESLA_DEFAULT_VIN: VIN, TESLA_FLEET_PARENTAL_PIN: PIN };
const intent = { confirm: true, user_request: "please do it" };
const ok: Route = () => ({ status: 200, body: { response: { result: true, reason: "" } } });
const cmd = (n: string, r: Route = ok) => ({ [`POST ${PROXY}/api/1/vehicles/${VIN}/command/${n}`]: r });
const allCmds = (r: Route = ok) => Object.assign({}, ...PARENTAL_COMMANDS.map((n) => cmd(n, r)));
const cmdCalls = (calls: Call[]) => calls.filter((x) => x.url.includes("/command/"));
const sentBody = (c: Call) => JSON.parse(c.body ?? "{}");

/** Valid arguments for each tool. */
const ARGS: Record<string, Record<string, unknown>> = {
  parental_controls_activate: {},
  parental_controls_deactivate: {},
  parental_controls_enable_setting: { setting: "speed_limit", enable: true },
  parental_controls_set_speed_limit: { limit_mph: 65 },
  parental_controls_clear_pin_admin: {},
};

test("read-only (default, explicit, placeholder, junk value) hides and refuses all five; nothing sent", async () => {
  for (const ro of [undefined, "true", "maybe", "${TESLA_FLEET_READ_ONLY}"]) {
    const { ctx, calls } = setup(baseEnv({ TESLA_DEFAULT_VIN: VIN, TESLA_FLEET_PARENTAL_PIN: PIN, ...(ro === undefined ? {} : { TESLA_FLEET_READ_ONLY: ro }) }));
    const c = await connect(ctx);
    const names = (await c.listTools()).tools.map((t) => t.name);
    for (const n of PARENTAL_COMMANDS) {
      assert.ok(!names.includes(n), `${n} hidden (read-only ${String(ro)})`);
      const res = await c.callTool({ name: n, arguments: { ...ARGS[n], vin: VIN, ...intent } });
      assert.equal(isError(res), true);
      assert.equal(body(res).readOnly, true, n);
      assert.equal(body(res).sent, false, n);
      assert.ok(!JSON.stringify(body(res)).includes(PIN));
    }
    assert.equal(calls.length, 0);
  }
});

test("opt-in: hidden unless read-only is off AND TESLA_FLEET_ENABLE_PARENTAL is on (read-only wins); refused when hidden, nothing sent", async () => {
  const cases: Array<[Record<string, string>, string]> = [
    [{ TESLA_FLEET_READ_ONLY: "false" }, "optInRequired"],
    [{ TESLA_FLEET_READ_ONLY: "false", TESLA_FLEET_ENABLE_PARENTAL: "maybe" }, "optInRequired"],
    [{ TESLA_FLEET_READ_ONLY: "false", TESLA_FLEET_ENABLE_PARENTAL: "${TESLA_FLEET_ENABLE_PARENTAL}" }, "optInRequired"],
    [{ TESLA_FLEET_ENABLE_PARENTAL: "1" }, "readOnly"],
    [{ TESLA_FLEET_READ_ONLY: "true", TESLA_FLEET_ENABLE_PARENTAL: "1" }, "readOnly"],
  ];
  for (const [envx, code] of cases) {
    const { ctx, calls } = setup(baseEnv({ TESLA_DEFAULT_VIN: VIN, TESLA_FLEET_PARENTAL_PIN: PIN, ...envx }), allCmds());
    const c = await connect(ctx);
    const names = (await c.listTools()).tools.map((t) => t.name);
    for (const n of PARENTAL_COMMANDS) {
      assert.ok(!names.includes(n), `${n} hidden ${JSON.stringify(envx)}`);
      const res = await c.callTool({ name: n, arguments: { ...ARGS[n], vin: VIN, ...intent } });
      assert.equal(isError(res), true);
      assert.equal(body(res)[code], code === "readOnly" ? true : "TESLA_FLEET_ENABLE_PARENTAL", `${n} ${JSON.stringify(envx)}`);
      assert.equal(body(res).sent, false);
      assert.ok(!JSON.stringify(body(res)).includes(PIN));
    }
    assert.equal(calls.length, 0, JSON.stringify(envx));
  }
  for (const v of ["1", "true", "yes", "on"]) {
    const { ctx } = setup(baseEnv({ ...ON, TESLA_FLEET_ENABLE_PARENTAL: v }));
    const names = (await (await connect(ctx)).listTools()).tools.map((t) => t.name);
    assert.ok(PARENTAL_COMMANDS.every((n) => names.includes(n)), v);
  }
});

test("read-only off and TESLA_FLEET_ENABLE_PARENTAL on: all five are listed; PIN is not in any tool schema", async () => {
  const { ctx } = setup(baseEnv(ON));
  const tools = (await (await connect(ctx)).listTools()).tools;
  for (const n of PARENTAL_COMMANDS) assert.ok(tools.some((t) => t.name === n), n);
  assert.ok(!JSON.stringify(tools).includes(PIN));
  for (const t of tools.filter((x) => PARENTAL_COMMANDS.includes(x.name))) {
    const props = Object.keys((t.inputSchema as { properties: Record<string, unknown> }).properties);
    assert.ok(!props.includes("pin"), `${t.name} has no pin argument`);
    assert.ok(props.includes("confirm") && props.includes("user_request"), t.name);
    assert.match(t.description ?? "", /v0\.4\.1/, `${t.name} documents the proxy requirement`);
  }
});

test("no confirm: dry-run with zero HTTP, exact request echo, PIN placeholder only", async () => {
  const { ctx, calls } = setup(baseEnv(ON));
  const c = await connect(ctx);
  const expected: Record<string, Record<string, unknown>> = {
    parental_controls_activate: { pin: "[from TESLA_FLEET_PARENTAL_PIN, never shown]" },
    parental_controls_deactivate: { pin: "[from TESLA_FLEET_PARENTAL_PIN, never shown]" },
    parental_controls_enable_setting: { setting: "SpeedLimit", enable: true },
    parental_controls_set_speed_limit: { limit_mph: 65 },
    parental_controls_clear_pin_admin: {},
  };
  for (const n of PARENTAL_COMMANDS) {
    const b = body(await c.callTool({ name: n, arguments: { ...ARGS[n], vin: VIN } }));
    assert.equal(b.dryRun, true, n);
    assert.equal(b.sent, false, n);
    assert.equal(b.command, n);
    assert.equal(b.endpoint, `POST /api/1/vehicles/{vin}/command/${n}`);
    assert.deepEqual(b.body, expected[n], n);
    assert.equal(b.proxyConfigured, true);
    assert.equal(b.transport, undefined, "signed through the proxy, not REST-only");
    assert.match(JSON.stringify(b.notes), /newer than v0\.4\.1/);
    assert.ok(!JSON.stringify(b).includes(PIN));
  }
  assert.equal(calls.length, 0, "no HTTP at all");
});

test("explicit vin is required for every Parental Controls command; nothing sent", async () => {
  const { ctx, calls } = setup(baseEnv(ON), allCmds());
  const c = await connect(ctx);
  for (const n of PARENTAL_COMMANDS) {
    const b = body(await c.callTool({ name: n, arguments: { ...ARGS[n], ...intent } }));
    assert.equal(b.ok, false, n);
    assert.equal(b.sent, false, n);
  }
  assert.equal(cmdCalls(calls).length, 0);
});

test("confirm without user_request is refused; nothing sent", async () => {
  const { ctx, calls } = setup(baseEnv(ON), allCmds());
  const c = await connect(ctx);
  for (const n of PARENTAL_COMMANDS) {
    const b = body(await c.callTool({ name: n, arguments: { ...ARGS[n], vin: VIN, confirm: true } }));
    assert.equal(b.ok, false, n);
    assert.equal(b.sent, false, n);
  }
  assert.equal(calls.length, 0);
});

test("TESLA_FLEET_DRY_RUN: a confirmed call is validated and previewed; no network, PIN never read into output", async () => {
  const { ctx, calls } = setup(baseEnv({ ...ON, TESLA_FLEET_DRY_RUN: "1" }));
  const c = await connect(ctx);
  for (const n of PARENTAL_COMMANDS) {
    const b = body(await c.callTool({ name: n, arguments: { ...ARGS[n], vin: VIN, ...intent } }));
    assert.equal(b.dryRunMode, "TESLA_FLEET_DRY_RUN", n);
    assert.equal(b.sent, false, n);
    assert.ok(!JSON.stringify(b).includes(PIN));
  }
  assert.equal(calls.length, 0);
});

test("confirmed: exact endpoint and body through the configured proxy only; PIN reaches only activate/deactivate bodies", async () => {
  const { ctx, calls } = setup(baseEnv(ON), allCmds());
  const c = await connect(ctx);
  const outputs: unknown[] = [];
  const want: Record<string, Record<string, unknown>> = {
    parental_controls_activate: { pin: PIN },
    parental_controls_deactivate: { pin: PIN },
    parental_controls_enable_setting: { setting: "SpeedLimit", enable: true },
    parental_controls_set_speed_limit: { limit_mph: 65 },
    parental_controls_clear_pin_admin: {},
  };
  for (const n of PARENTAL_COMMANDS) {
    const before = cmdCalls(calls).length;
    const b = body(await c.callTool({ name: n, arguments: { ...ARGS[n], vin: VIN, ...intent } }));
    outputs.push(b);
    assert.equal(b.ok, true, n);
    assert.equal(b.sent, true, n);
    assert.equal(b.readBackWith, "get_security_status");
    const s = cmdCalls(calls);
    assert.equal(s.length, before + 1, `${n}: exactly one command request`);
    assert.equal(s[before].method, "POST");
    assert.equal(s[before].url, `${PROXY}/api/1/vehicles/${VIN}/command/${n}`);
    assert.deepEqual(sentBody(s[before]), want[n], n);
  }
  assert.ok(cmdCalls(calls).every((x) => x.url.startsWith(PROXY)), "never the Fleet API REST endpoint");
  assert.ok(!calls.some((x) => x.url.startsWith(BASE) && x.url.includes("/command/")));
  const db = body(await c.callTool({ name: "describe_boundary", arguments: {} }));
  outputs.push(db);
  assert.equal((db.parentalControls as Record<string, unknown>).pinConfigured, true);
  for (const o of outputs) assert.ok(!JSON.stringify(o).includes(PIN), "PIN never in output");
});

test("enable_setting: every documented setting maps to the proxy's enum name; enable false is sent", async () => {
  const { ctx, calls } = setup(baseEnv(ON), cmd("parental_controls_enable_setting"));
  const c = await connect(ctx);
  assert.deepEqual(PARENTAL_SETTINGS, {
    speed_limit: "SpeedLimit", acceleration: "Acceleration", safety_features: "SafetyFeatures", curfew: "Curfew",
    browser_blocked: "BrowserBlocked", theater_blocked: "TheaterBlocked", arcade_blocked: "ArcadeBlocked",
  });
  let i = 0;
  for (const [setting, wire] of Object.entries(PARENTAL_SETTINGS)) {
    const enable = i++ % 2 === 0;
    const b = body(await c.callTool({ name: "parental_controls_enable_setting", arguments: { setting, enable, vin: VIN, ...intent } }));
    assert.equal(b.ok, true, setting);
    assert.deepEqual(sentBody(cmdCalls(calls).at(-1)!), { setting: wire, enable }, setting);
  }
});

test("invalid arguments are refused before anything is sent (setting, enable, limit_mph)", async () => {
  const { ctx, calls } = setup(baseEnv(ON), allCmds());
  const c = await connect(ctx);
  const bads: Array<[string, Record<string, unknown>]> = [
    ["parental_controls_enable_setting", { enable: true }],
    ["parental_controls_enable_setting", { setting: "SpeedLimit", enable: true }],
    ["parental_controls_enable_setting", { setting: "toString", enable: true }],
    ["parental_controls_enable_setting", { setting: "speed_limit" }],
    ["parental_controls_enable_setting", { setting: "speed_limit", enable: "yes" }],
    ["parental_controls_set_speed_limit", {}],
    ["parental_controls_set_speed_limit", { limit_mph: "65" }],
    ["parental_controls_set_speed_limit", { limit_mph: 0 }],
    ["parental_controls_set_speed_limit", { limit_mph: -5 }],
    ["parental_controls_set_speed_limit", { limit_mph: 151 }],
    ["parental_controls_set_speed_limit", { limit_mph: null }],
  ];
  for (const [n, a] of bads) {
    for (const extra of [{}, intent]) {
      const b = body(await c.callTool({ name: n, arguments: { ...a, vin: VIN, ...extra } }));
      assert.equal(b.code, "invalid_arguments", `${n} ${JSON.stringify(a)}`);
      assert.equal(b.sent, false);
    }
  }
  assert.equal(calls.length, 0);
  // Boundaries that are valid: 1 and 150 mph, fractional.
  for (const mph of [1, 25.5, 150]) {
    const b = body(await c.callTool({ name: "parental_controls_set_speed_limit", arguments: { limit_mph: mph, vin: VIN, ...intent } }));
    assert.equal(b.ok, true, String(mph));
    assert.deepEqual(sentBody(cmdCalls(calls).at(-1)!), { limit_mph: mph });
  }
});

test("PIN is never accepted as an argument (any spelling) and a bad env PIN is refused without echo", async () => {
  {
    const { ctx, calls } = setup(baseEnv(ON), allCmds());
    const c = await connect(ctx);
    for (const n of PARENTAL_COMMANDS) {
      for (const k of ["pin", "PIN", "password", "parental_pin", "Parental-Pin", "passcode", "code", "secret"]) {
        const b = body(await c.callTool({ name: n, arguments: { ...ARGS[n], vin: VIN, [k]: "1234", ...intent } }));
        assert.equal(b.code, "invalid_arguments", `${n} ${k}`);
        assert.ok(!JSON.stringify(b).includes("1234"));
      }
    }
    assert.equal(cmdCalls(calls).length, 0);
  }
  for (const [pin, code] of [[undefined, "parental_pin_not_configured"], ["12345", "parental_pin_invalid"], ["12a4", "parental_pin_invalid"], ["", "parental_pin_not_configured"]] as const) {
    for (const n of ["parental_controls_activate", "parental_controls_deactivate"]) {
      const envx: Record<string, string> = { TESLA_FLEET_READ_ONLY: "false", TESLA_FLEET_ENABLE_PARENTAL: "1", TESLA_DEFAULT_VIN: VIN };
      if (pin !== undefined) envx.TESLA_FLEET_PARENTAL_PIN = pin;
      const { ctx, calls } = setup(baseEnv(envx), cmd(n));
      const b = body(await (await connect(ctx)).callTool({ name: n, arguments: { vin: VIN, ...intent } }));
      assert.equal(b.code, code, `${n} ${String(pin)}`);
      assert.equal(b.sent, false);
      if (pin) assert.ok(!JSON.stringify(b).includes(pin));
      assert.equal(cmdCalls(calls).length, 0);
    }
  }
  // The PIN-free commands do not need it.
  const { ctx, calls } = setup(baseEnv({ TESLA_FLEET_READ_ONLY: "false", TESLA_FLEET_ENABLE_PARENTAL: "1", TESLA_DEFAULT_VIN: VIN }), allCmds());
  const c = await connect(ctx);
  for (const n of ["parental_controls_enable_setting", "parental_controls_set_speed_limit", "parental_controls_clear_pin_admin"]) {
    assert.equal(body(await c.callTool({ name: n, arguments: { ...ARGS[n], vin: VIN, ...intent } })).ok, true, n);
  }
  assert.equal(cmdCalls(calls).length, 3);
});

test("a reply that echoes the request never leaks the PIN (400 body, result:false reason, 5xx)", async () => {
  const echoes: Array<[string, Route]> = [
    ["400 echo", (call) => ({ status: 400, body: { error: `invalid request: ${call.body}`, error_description: `pin ${PIN} rejected`, pin: Number(PIN) } })],
    ["result:false echo", (call) => ({ status: 200, body: { response: { result: false, reason: `bad pin ${PIN}; request was ${call.body}` } } })],
    ["result:false bare", () => ({ status: 200, body: { response: { result: false, reason: PIN } } })],
    ["500", () => ({ status: 500, body: { error: `pin=${PIN}` } })],
  ];
  for (const n of ["parental_controls_activate", "parental_controls_deactivate"]) {
    for (const [label, route] of echoes) {
      const { ctx, calls } = setup(baseEnv(ON), cmd(n, route));
      const res = await (await connect(ctx)).callTool({ name: n, arguments: { vin: VIN, ...intent } });
      assert.equal(cmdCalls(calls).length, 1, `${label}: sent once, no retry`);
      assert.deepEqual(sentBody(cmdCalls(calls)[0]), { pin: PIN });
      assert.ok(!JSON.stringify(res).includes(PIN), `${n} ${label}: ${JSON.stringify(res)}`);
    }
  }
});

test("a missing or malformed PIN is refused before any network call (VIN lookup, online check, fleet_status): no billable reads", async () => {
  for (const [pin, code] of [[undefined, "parental_pin_not_configured"], ["12345", "parental_pin_invalid"], ["12a4", "parental_pin_invalid"]] as const) {
    for (const n of ["parental_controls_activate", "parental_controls_deactivate"]) {
      const envx: Record<string, string> = { TESLA_FLEET_READ_ONLY: "false", TESLA_FLEET_ENABLE_PARENTAL: "1" };
      if (pin !== undefined) envx.TESLA_FLEET_PARENTAL_PIN = pin;
      const { ctx, calls } = setup(baseEnv(envx), allCmds());
      const c = await connect(ctx);
      // explicit vin and no vin: both refuse locally with zero HTTP
      for (const args of [{ vin: VIN, ...intent }, { ...intent }]) {
        const b = body(await c.callTool({ name: n, arguments: args }));
        assert.equal(b.code, code, `${n} ${String(pin)}`);
        assert.equal(b.sent, false);
        if (pin) assert.ok(!JSON.stringify(b).includes(pin));
      }
      assert.equal(calls.length, 0, `${n}: zero HTTP`);
    }
  }
  // A good PIN still goes through the online check and fleet_status before the command.
  const { ctx, calls } = setup(baseEnv(ON), cmd("parental_controls_activate"));
  assert.equal(body(await (await connect(ctx)).callTool({ name: "parental_controls_activate", arguments: { vin: VIN, ...intent } })).ok, true);
  assert.ok(calls.some((x) => x.url.endsWith(`/api/1/vehicles/${VIN}`) || x.url.includes("fleet_status")));
});

test("proxy_too_old carries vinLast4 like the other results and no full VIN", async () => {
  const route: Route = () => ({ status: 400, body: { response: null, error: "invalid_command", error_description: "" } });
  for (const n of PARENTAL_COMMANDS) {
    const { ctx } = setup(baseEnv(ON), cmd(n, route));
    const b = body(await (await connect(ctx)).callTool({ name: n, arguments: { ...ARGS[n], vin: VIN, ...intent } }));
    assert.equal(b.code, "proxy_too_old", n);
    assert.equal(b.vinLast4, VIN.slice(-4), n);
    assert.ok(!JSON.stringify(b).includes(VIN), n);
  }
});

test("vehicle rejection (parental_controls_active) is reported as a failure, not success", async () => {
  const rej: Route = () => ({ status: 200, body: { response: { result: false, reason: "car could not execute command: parental_controls_active" } } });
  const { ctx } = setup(baseEnv(ON), cmd("parental_controls_set_speed_limit", rej));
  const b = body(await (await connect(ctx)).callTool({ name: "parental_controls_set_speed_limit", arguments: { limit_mph: 60, vin: VIN, ...intent } }));
  assert.equal(b.ok, false);
  assert.equal(b.sent, true);
  assert.equal(b.reason, "parental_controls_active");
  assert.equal(b.noChange, undefined);
});

test("proxy v0.4.1 or older (invalid_command / command not implemented): clear proxy_too_old error, nothing executed, no unsigned REST fallback", async () => {
  const replies: Array<[string, Route]> = [
    ["400 invalid_command", () => ({ status: 400, body: { response: null, error: "invalid_command", error_description: "" } })],
    ["400 command not implemented", () => ({ status: 400, body: { error: "command not implemented" } })],
    ["404 unknown command", () => ({ status: 404, body: { error: "unknown command" } })],
  ];
  for (const n of PARENTAL_COMMANDS) {
    for (const [label, route] of replies) {
      const { ctx, calls } = setup(baseEnv(ON), cmd(n, route));
      const res = await (await connect(ctx)).callTool({ name: n, arguments: { ...ARGS[n], vin: VIN, ...intent } });
      const b = body(res);
      assert.equal(b.ok, false, `${n} ${label}`);
      assert.equal(b.sent, false, `${n} ${label}`);
      assert.equal(b.code, "proxy_too_old", `${n} ${label}`);
      assert.match(String(b.error), /newer than v0\.4\.1/);
      assert.match(String(b.hint), /does not fall back to an unsigned request/);
      assert.ok(!JSON.stringify(b).includes(PIN));
      assert.equal(cmdCalls(calls).length, 1, `${n} ${label}: one proxy request only`);
      assert.ok(cmdCalls(calls).every((x) => x.url.startsWith(PROXY)), "never the Fleet API REST endpoint");
    }
  }
});

test("other tools' invalid_command stays the generic error (proxy_too_old is only for Parental Controls and waypoints)", async () => {
  const route: Route = () => ({ status: 400, body: { response: null, error: "invalid_command", error_description: "" } });
  const { ctx } = setup(baseEnv(ON), cmd("door_lock", route));
  const res = await (await connect(ctx)).callTool({ name: "door_lock", arguments: { vin: VIN, ...intent } });
  assert.equal(body(res).code, "invalid_command");
});

test("no proxy configured: refused, nothing sent, never falls back to the Fleet API", async () => {
  const env = baseEnv(ON);
  delete (env as Record<string, string | undefined>).TESLA_COMMAND_PROXY_URL;
  const { ctx, calls } = setup(env);
  const c = await connect(ctx);
  for (const n of PARENTAL_COMMANDS) {
    const b = body(await c.callTool({ name: n, arguments: { ...ARGS[n], vin: VIN, ...intent } }));
    assert.equal(b.code, "proxy_not_configured", n);
    assert.equal(b.sent, false, n);
  }
  assert.equal(cmdCalls(calls).length, 0);
  assert.equal(calls.length, 0);
});

test("the proxy URL is configuration: a different proxy host receives the request", async () => {
  const other = "https://other-proxy.example.com";
  const { ctx, calls } = setup(baseEnv({ ...ON, TESLA_COMMAND_PROXY_URL: other }), {
    [`POST ${other}/api/1/vehicles/${VIN}/command/parental_controls_clear_pin_admin`]: ok,
  });
  const b = body(await (await connect(ctx)).callTool({ name: "parental_controls_clear_pin_admin", arguments: { vin: VIN, ...intent } }));
  assert.equal(b.ok, true);
  assert.equal(cmdCalls(calls)[0].url, `${other}/api/1/vehicles/${VIN}/command/parental_controls_clear_pin_admin`);
});

test("offline vehicle: refused before any command request (never wakes)", async () => {
  const { ctx, calls } = setup(baseEnv(ON), {
    ...allCmds(),
    [`GET ${BASE}/api/1/vehicles/${VIN}`]: () => ({ status: 200, body: { response: { vin: VIN, state: "asleep" } } }),
  });
  const b = body(await (await connect(ctx)).callTool({ name: "parental_controls_clear_pin_admin", arguments: { vin: VIN, ...intent } }));
  assert.equal(b.ok, false);
  assert.equal(cmdCalls(calls).length, 0);
  assert.ok(!calls.some((x) => x.url.includes("wake_up")));
});
