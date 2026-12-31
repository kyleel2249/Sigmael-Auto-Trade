import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { executionStatus, handleExecution, type ExecutionEnv } from "./execution.ts";
import { internalRequest } from "./auth/internal.ts";
import { releaseReservation, reserveOrder, type OrderFacts } from "./safeguards.ts";

const TOKEN = "t".repeat(40), NOW = 1_900_000_000_000;
class KV {
  m = new Map<string, string>();
  async get(k: string) { return this.m.get(k) ?? null; }
  async put(k: string, v: string) { this.m.set(k, v); }
  async delete(k: string) { this.m.delete(k); }
  async list(o: { prefix: string; limit?: number }) { return { keys: [...this.m.keys()].filter(k => k.startsWith(o.prefix)).sort().slice(0, o.limit ?? 1000).map(name => ({ name })), list_complete: true }; }
  keys(prefix: string) { return [...this.m.keys()].filter(k => k.startsWith(prefix)); }
}
const mkEnv = (o: Record<string, unknown> = {}) => {
  const kv = new KV();
  return { env: { ETI_EXECUTION_TOKEN: TOKEN, ETI_EXECUTION_LOG: kv as any, ETI_READINESS_GATE: "off", ETI_PAPER_START_BALANCE: "10000", ETI_MAX_ORDER_QUANTITY: "100", ...o } as ExecutionEnv, kv };
};
let counter = 0;
const newId = () => "eti-order-" + String(++counter).padStart(5, "0");
const manualSource = { actorType: "manual_user", actorId: "gold_day_long", sourceName: "unit test", strategyId: "intraday" };
const order = (o: Record<string, unknown> = {}) => ({
  broker: "eti_paper", symbol: "XAUUSDT", side: "buy", type: "market", quantity: 0.01, strategyId: "intraday", interval: "15m",
  clientOrderId: newId(), riskConfirmed: true, executionSource: manualSource, ...o,
});
const deps: any = { now: () => NOW, priceOf: async () => 100, fetchImpl: async () => new Response("{}", { status: 200 }) };
const post = (env: ExecutionEnv, body: unknown, path = "/api/orders", token: string | null = TOKEN) =>
  handleExecution(new Request("https://e.test" + path, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: typeof body === "string" ? body : JSON.stringify(body) }), env, deps);
const history = (env: ExecutionEnv, qs = "") => handleExecution(new Request("https://e.test/api/execution/history" + qs, { headers: { authorization: "Bearer " + TOKEN } }), env, deps);
const postInternal = (env: ExecutionEnv, body: unknown, path = "/api/orders") =>
  handleExecution(internalRequest("https://e.internal" + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), env, deps);

test("execution status reports Bitget live readiness and no external risk gateway", () => {
  const { env } = mkEnv({ ETI_LIVE_TRADING_ENABLED: "true" });
  const status: any = executionStatus(env);
  assert.equal(status.external_risk_gateway, false);
  assert.equal(status.bitget_live_enabled, false);
  assert.equal(status.live_trading_available, false);
  assert.equal(status.bitget_configured, false);
  assert.equal(status.withdrawal_permissions, false);
});




test("Bitget live entries fail closed until live flag, egress and credentials are ready", async () => {
  const { env } = mkEnv();
  const live = order({ broker: "bitget", bitgetMarket: "usdt-futures", clientOrderId: "eti0123456789abcdef", liveConfirmed: true, strategyId: "intraday",
    executionSource: { actorType: "automation", actorId: "gold_day_long", sourceName: "Gold day trader", strategyId: "intraday" }, interval: "15m" });
  const r = await post(env, live, "/api/orders/live");
  const body: any = await r.json();
  assert.notEqual(r.status, 201, "live execution must remain fail-closed until all Bitget gates are enabled");
  assert.equal(body.broker_contacted, false);
});

test("kill switch, auth, method and audit-log checks fail closed before execution", async () => {
  const killed = mkEnv({ ETI_KILL_SWITCH: "true" });
  assert.equal((await post(killed.env, order())).status, 423);
  const open = mkEnv();
  assert.equal((await post(open.env, order(), "/api/orders", null)).status, 401);
  assert.equal((await post(open.env, order(), "/api/orders", "x".repeat(40))).status, 401);
  assert.equal((await handleExecution(new Request("https://e.test/api/orders"), open.env)).status, 405);
  assert.equal((await post({ ...open.env, ETI_EXECUTION_LOG: undefined }, order())).status, 503);
  assert.equal((await post(open.env, "{not json")).status, 400);
});


test("reservation helper works on a KV without delete", async () => {
  const m = new Map<string, string>(), kv = { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); } };
  const facts: OrderFacts = { broker: "bitget", symbol: "XAUUSDT", side: "buy", type: "market", quantity: 1, clientOrderId: "abcdefgh12", actorId: "gold_day_long" };
  const a = await reserveOrder(kv, facts, 60); assert.equal(a.ok, true);
  assert.equal((await reserveOrder(kv, facts, 60)).ok, false);
  await releaseReservation(kv, (a as any).reservation); assert.equal((await reserveOrder(kv, facts, 60)).ok, true);
});

test("execution source contains no external risk gateway or live broker hosts", () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
  const files = walk(new URL(".", import.meta.url).pathname).filter((p) => p.endsWith(".ts") && !p.endsWith(".test.ts"));
  for (const file of files.filter((x) => !x.endsWith("/safeguards.ts"))) {
    const text = readFileSync(file, "utf8");
    assert.ok(!/ETI_RISK_GATE|makeGatePreflight|riskGateConfigured|risk_gate_not_configured|live_without_risk_gate|risk-gateway\/preflight/i.test(text), file);
  }
  for (const file of ["execution.ts", "safeguards.ts", "futures.ts"]) {
    const text = readFileSync(new URL("./" + file, import.meta.url), "utf8");
    assert.ok(!/https:\/\/api\.alpaca\.markets|api\.binance\.com\/api\/v3\/order|ALPACA_LIVE|BINANCE_LIVE|ETI_LIVE_ACTIVATION|ETI_LIVE_MAX/.test(text), file);
  }
});

