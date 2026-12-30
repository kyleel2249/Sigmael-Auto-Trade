import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handleDemo, placeDemoSimulatedOrder, sweepDemoPositions } from "../demo-simulator.ts";
import { tradeHistory } from "../trade-desk/history.ts";
import { backfill } from "./backfill.ts";
import { mirrorWrite, readRows, row, saveRows } from "./ledger.ts";
import { reconcileDemo } from "./reconcile.ts";

function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../../migrations/0023_execution_ledger.sql", import.meta.url), "utf8"));
  return { prepare(sql: string) { let args: any[] = []; const s = { bind: (...a: any[]) => { args = a; return s; }, run: async () => db.prepare(sql).run(...args), all: async () => ({ results: db.prepare(sql).all(...args) }), first: async () => db.prepare(sql).get(...args) ?? null }; return s; } };
}
/** A KV that mirrors audit writes, as the Worker's adapter does. */
function setup() {
  const m = new Map<string, string>(), ledger = d1();
  const kv = { m, get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); await mirrorWrite(ledger, k, v); },
    list: async ({ prefix }: { prefix: string }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }) };
  return { m, env: { ETI_EXECUTION_LOG: kv, ETI_PORTFOLIO_DB: ledger } as any };
}
const T = 1_700_000_000_000;
const order = (over: any = {}) => ({ symbol: "XAUUSDT", side: "buy", quantity: 2, referencePrice: 2500, clientOrderId: "demo-order-001", executionSource: { actorId: "agent-a", strategyId: "s" }, ...over });
const price = (p: number) => async () => p;

test("demo fills, partial and full closures and P/L are kept, and never appear as live", async () => {
  const { env } = setup();
  await placeDemoSimulatedOrder(env, order(), T);
  await placeDemoSimulatedOrder(env, order({ side: "sell", quantity: 1, referencePrice: 2600, tradeSide: "close", clientOrderId: "demo-close-001" }), T + 1000);
  await placeDemoSimulatedOrder(env, order({ side: "sell", quantity: 1, referencePrice: 2600, tradeSide: "close", clientOrderId: "demo-close-002" }), T + 2000);
  const rows = await readRows(env, "demo");
  assert.equal(rows.filter((r) => r.kind === "order").length, 3);
  assert.equal(rows.filter((r) => r.kind === "fill").length, 3);
  assert.equal(rows.filter((r) => r.kind === "closure").length, 2);
  assert.ok(rows.filter((r) => r.kind === "closure").every((r) => r.net! > 0));
  assert.deepEqual(await readRows(env, "live"), []);
  assert.equal((await tradeHistory(env, "demo")).trades.length, 2, "ledger and account are not double counted");
});

test("closures survive a Demo reset, and expired and cancelled resting orders are recorded", async () => {
  const { env } = setup();
  await placeDemoSimulatedOrder(env, order({ type: "limit", limitPrice: 2000, restIfUnreached: true, interval: "1m" }), T);
  await sweepDemoPositions(env, price(2500), T + 10 * 60_000);
  assert.deepEqual((await readRows(env, "demo", { kind: "order" })).map((r) => r.status), ["expired"]);
  await placeDemoSimulatedOrder(env, order({ clientOrderId: "demo-order-002" }), T + 11 * 60_000);
  await placeDemoSimulatedOrder(env, order({ side: "sell", tradeSide: "close", referencePrice: 2600, clientOrderId: "demo-close-002" }), T + 12 * 60_000);
  await placeDemoSimulatedOrder(env, order({ type: "limit", limitPrice: 2000, restIfUnreached: true, clientOrderId: "demo-order-003" }), T + 13 * 60_000);
  const reset = await handleDemo(new Request("https://x/api/demo/reset", { method: "POST", headers: { authorization: "Bearer " + "t".repeat(32) }, body: JSON.stringify({ confirm: "RESET" }) }), { ...env, ETI_EXECUTION_TOKEN: "t".repeat(32) });
  assert.equal(reset.status, 200);
  assert.ok((await readRows(env, "demo", { kind: "order" })).some((r) => r.status === "cancelled"));
  assert.equal((await tradeHistory(env, "demo")).trades.length, 1);
});

test("backfill recovers old records by their own mode and skips unclassifiable ones", async () => {
  const { env, m } = setup();
  const rec = (mode: string, cid: string) => JSON.stringify({ mode, outcome: "executed", broker: "bitget", symbol: "XAUUSDT", side: "buy", quantity: 1, clientOrderId: cid, at: new Date(T).toISOString() });
  m.set("exec:live:rec:a:l1", rec("live", "l1"));
  m.set("exec:bitget-demo:rec:a:d1", rec("demo", "d1"));
  m.set("reject:x", JSON.stringify({ at: new Date(T).toISOString(), mode: "unknown", request: { clientOrderId: "u1" } }));
  const out = await backfill(env, 200, T);
  assert.equal(out.done, true);
  assert.equal(out.unclassified, 1);
  assert.deepEqual((await readRows(env, "live")).map((r) => r.clientOrderId), ["l1"]);
  assert.deepEqual((await readRows(env, "demo")).map((r) => r.clientOrderId), ["d1"]);
});

test("a stale write never rolls a newer order state back", async () => {
  const { env } = setup();
  const o = row({ mode: "demo", kind: "order", source: "paper", uid: "1", at: T, status: "filled" });
  await saveRows(env.ETI_PORTFOLIO_DB, [o], T + 10);
  await saveRows(env.ETI_PORTFOLIO_DB, [{ ...o, status: "open" }], T);
  assert.equal((await readRows(env, "demo"))[0].status, "filled");
});

test("demo reconciliation imports partial fills, cancellations and closures into demo only", async () => {
  const { env } = setup();
  await saveRows(env.ETI_PORTFOLIO_DB, [row({ mode: "live", kind: "order", source: "bitget", uid: "L", at: T, brokerOrderId: "9" })]);
  const payload = {
    orders: [{ orderId: "1", clientOid: "c1", status: "partially_filled", size: "2", baseVolume: "1", uTime: String(T), symbol: "XAUUSDT", side: "buy" }, { orderId: "2", status: "canceled", size: "1", uTime: String(T), symbol: "XAUUSDT", side: "buy" }, { orderId: "9", status: "filled", uTime: String(T) }],
    fills: [{ tradeId: "f1", orderId: "1", baseVolume: "1", price: "2500", cTime: String(T), symbol: "XAUUSDT", side: "buy" }],
    positions: [{ positionId: "p1", symbol: "XAUUSDT", holdSide: "long", openAvgPrice: "2500", closeAvgPrice: "2600", closeTotalPos: "1", pnl: "100", netProfit: "98", openFee: "-1", closeFee: "-1", utime: String(T + 5) }],
  };
  const out: any = await reconcileDemo(env, { payload, now: T + 10 });
  assert.equal(out.imported, 4);
  assert.match(out.warnings[0], /live account/);
  await reconcileDemo(env, { payload, now: T + 20 });
  const demo = await readRows(env, "demo");
  assert.equal(demo.length, 4, "re-import does not duplicate");
  assert.deepEqual(demo.filter((r) => r.kind === "order").map((r) => r.status).sort(), ["cancelled", "partially_filled"]);
  assert.equal((await readRows(env, "live")).length, 1);
  assert.equal((await tradeHistory(env, "demo")).trades[0].net, 98);
});

test("reconciliation without demo credentials says so and contacts nothing", async () => {
  const { env } = setup();
  const out: any = await reconcileDemo(env, { fetchImpl: (() => { throw new Error("no call expected"); }) as any });
  assert.equal(out.error, "demo_credentials_missing");
});
