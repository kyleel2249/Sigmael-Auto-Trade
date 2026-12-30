import test from "node:test";
import assert from "node:assert/strict";
import { TRADING_SYMBOLS } from "../agents/portfolio-config.ts";
import { overrides, parseControl, styleForCron } from "./control.ts";

test("saved trade-desk controls are normalized to the three fixed portfolios", () => {
  const control = parseControl({ mode: "demo", enabled: true, symbols: ["BTCUSDT", "SOLUSDT"], styles: ["day_trading"] });
  assert.ok(control);
  assert.deepEqual(control.symbols, TRADING_SYMBOLS);
  assert.deepEqual(control.styles, ["scalping", "day_trading"]);
});

test("Demo controls select Bitget Demo rather than the ETI paper ledger", () => {
  const control = parseControl({ mode: "demo", enabled: true });
  assert.ok(control);
  const env = overrides(control);
  assert.equal(env.ETI_AGENT_AUTOPILOT_EXECUTION_MODE, "bitget_demo");
});

test("runtime overrides do not publish a stale dynamic symbol allowlist", () => {
  const control = parseControl({ mode: "live", enabled: true, symbols: ["BTCUSDT"], leverage: 2 });
  assert.ok(control);
  const env = overrides(control);
  assert.equal(env.ETI_AGENT_AUTOPILOT_ENABLED, "true");
  assert.equal(env.ETI_AGENT_AUTOPILOT_EXECUTION_MODE, "bitget_live");
  assert.equal("ETI_AGENT_AUTOPILOT_SYMBOLS" in env, false);
});

test("only the two registered trading cadences resolve to agent styles", () => {
  assert.equal(styleForCron("* * * * *"), "scalping");
  assert.equal(styleForCron("*/15 * * * *"), "day_trading");
  assert.equal(styleForCron("0 * * * *"), null);
});

test("assessment selection is independent from both environment run states", () => {
  const live = parseControl({ mode: "live", enabled: true });
  assert.ok(live);
  assert.equal(live.liveEnabled, true);
  assert.equal(live.demoEnabled, true);
  const selectedDemo = parseControl({ ...live, mode: "demo", enabled: true, liveEnabled: live.liveEnabled, demoEnabled: true });
  assert.ok(selectedDemo);
  assert.equal(selectedDemo.mode, "demo");
  assert.equal(selectedDemo.liveEnabled, true, "choosing Demo must not disable Live");
  assert.equal(selectedDemo.demoEnabled, true);
  const env = overrides(selectedDemo);
  assert.equal(env.ETI_AGENT_AUTOPILOT_LIVE_ENABLED, "true");
  assert.equal(env.ETI_AGENT_AUTOPILOT_DEMO_ENABLED, "true");
});
test("stopping Demo preserves an independently enabled Live engine", () => {
  const control = parseControl({ mode: "demo", enabled: true, liveEnabled: true, demoEnabled: false });
  assert.ok(control);
  assert.equal(control.enabled, true);
  assert.equal(control.liveEnabled, true);
  assert.equal(control.demoEnabled, false);
  const env = overrides(control);
  assert.equal(env.ETI_AGENT_AUTOPILOT_ENABLED, "true");
  assert.equal(env.ETI_AGENT_AUTOPILOT_LIVE_ENABLED, "true");
  assert.equal(env.ETI_AGENT_AUTOPILOT_DEMO_ENABLED, "false");
});
