import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { demoState, handleDemo, placeDemoSimulatedOrder } from "./demo-simulator.ts";
import { riskManager } from "./agents/controls.ts";
import { overrides, parseControl } from "./trade-desk/control.ts";
import { newForward, startOf, START_EQUITY } from "./testing/engine.ts";

const E = new Function(readFileSync(new URL("../demo/src/engine.js", import.meta.url), "utf8") + "return DemoEngine;")();
const kv = () => { const m = new Map<string, string>(); return { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); }, delete: async (k: string) => { m.delete(k); } }; };

test("demo page account takes any starting balance and order amount", () => {
  for (const start of [0.5, 37, 10_000, 2_500_000_000]) {
    const S = E.fresh(start);
    assert.equal(E.account(S, {}).equity, start);
    assert.equal(E.account(S, {}).ret, 0);
  }
  assert.equal(E.fresh("-3").start, 10_000);
  // Accounts saved before this setting keep their old baseline.
  assert.equal(E.revive({ cash: 9000, pos: [], ord: [], hist: [] }).start, 10_000);
  const c = E.FALLBACK_SPECS.XAUUSDT, q = E.sizeForAmount(c, 1000, 5, 4000);
  const cost = q * 4000 / 5 + q * 4000 * 0.0006;
  assert.ok(q > 0 && cost <= 1000 && cost > 950);
  assert.equal(E.sizeForAmount(c, 0.001, 1, 4000), 0);
});

test("server Demo restarts with any balance and refuses an invalid one", async () => {
  const env: any = { ETI_EXECUTION_LOG: kv(), ETI_EXECUTION_TOKEN: "t".repeat(32) };
  const reset = (body: object) => handleDemo(new Request("https://x.test/api/demo/reset", { method: "POST", headers: { authorization: "Bearer " + "t".repeat(32) }, body: JSON.stringify({ confirm: "RESET", ...body }) }), env, async () => 100);
  assert.equal((await reset({ startingBalance: 123.45 })).status, 200);
  assert.equal((await demoState(env)).account.equity, 123.45);
  assert.equal((await reset({})).status, 200);
  assert.equal((await demoState(env)).account.startingBalance, 123.45);
  for (const bad of [0, -5, "abc"]) assert.equal((await reset({ startingBalance: bad })).status, 400);
  const order = (quantity: number, clientOrderId: string) => placeDemoSimulatedOrder(env, { symbol: "XAUUSDT", side: "buy", quantity, referencePrice: 100, clientOrderId });
  assert.equal((await order(2, "amount-test-1")).status, 409);
  assert.equal((await reset({ startingBalance: 5_000_000 })).status, 200);
  assert.equal((await order(20_000, "amount-test-2")).status, 201);
});

test("a chosen trade amount replaces risk sizing and cannot exceed available funds", () => {
  const input: any = {
    proposal: { symbol: "XAUUSDT", side: "buy", entry: 100, stop: 98, targets: [102, 104, 106] },
    market: { interval: "15m", candles: Array.from({ length: 60 }, (_, i) => [i * 900_000, 100, 101, 99, 100, 10]) },
    account: { equityUsd: 1000, availableUsd: 1000 }, integrity: { killSwitch: false }, security: { severity: "none" }, now: 60 * 900_000,
  };
  const sized = riskManager({ ...input, sizeOverride: { marginUsd: 900, leverage: 10 } });
  assert.equal(sized.sizing?.quantity, 90);
  const over = riskManager({ ...input, sizeOverride: { marginUsd: 1001, leverage: 10 } });
  assert.equal(over.sizing, null);
  assert.ok(over.vetoes.includes("position_size"));
  assert.ok((riskManager(input).sizing?.quantity ?? 0) < 90);
});

test("saved amounts reach the agents and blank clears them", () => {
  const c = parseControl({ mode: "demo", tradeAmountUsd: "250", equityUsd: 1e12 })!;
  assert.equal(overrides(c).ETI_AGENT_TRADE_AMOUNT_USD, "250");
  assert.equal(overrides(c).ETI_AGENT_EQUITY_USD, "1000000000000");
  const cleared = parseControl({ ...c, tradeAmountUsd: 0, equityUsd: -1 })!;
  assert.equal(overrides(cleared).ETI_AGENT_TRADE_AMOUNT_USD, "");
  assert.equal(overrides(cleared).ETI_AGENT_EQUITY_USD, "");
});

test("backtest and forward test accept any starting equity", () => {
  assert.equal(startOf(55.5), 55.5);
  assert.equal(startOf(0), START_EQUITY);
  assert.equal(newForward("gold_day_long", 1, 250).startEquity, 250);
});
