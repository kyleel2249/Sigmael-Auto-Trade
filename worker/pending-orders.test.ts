import test from "node:test";
import assert from "node:assert/strict";
import { orderState, pendingOrders } from "./trade-desk/pending.ts";
import { blockingUnknown, lookupOrder, readRecords, unresolvedUnknown } from "./trade-desk/unknown.ts";
import { COMMAND_JS } from "./trade-desk/command-ui.ts";

const at = new Date(Date.now() - 120_000).toISOString();
function kvWith() {
  const m = new Map([["exec:live:rec:" + at + ":abc12345", JSON.stringify({ outcome: "unknown", broker: "oanda", mode: "live", symbol: "EUR_USD", side: "buy", quantity: 5, clientOrderId: "abc12345", at })]]);
  return { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); }, list: async ({ prefix }: { prefix: string }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) }) };
}
const env = () => ({ ETI_EXECUTION_LOG: kvWith(), OANDA_API_TOKEN: "t", OANDA_ACCOUNT_ID: "1" });
const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

test("exchange statuses map to the seven labels", () => {
  assert.deepEqual(["live", "partially_filled", "filled", "canceled", "rejected", "expired", "unknown"].map((s) => orderState(s, 0)), ["Pending", "Partially filled", "Filled", "Cancelled", "Rejected", "Expired", "Execution unknown"]);
});
test("an unknown order is listed and blocks its venue only", async () => {
  const e = env();
  assert.ok(await unresolvedUnknown(e.ETI_EXECUTION_LOG, "oanda"));
  assert.equal(await unresolvedUnknown(e.ETI_EXECUTION_LOG, "bitget"), null);
  const listed = await pendingOrders({ ETI_EXECUTION_LOG: e.ETI_EXECUTION_LOG }, "live");
  assert.equal(listed.orders[0].status, "Execution unknown");
});
test("reconciliation clears only on a definite answer", async () => {
  const e = env();
  assert.equal((await lookupOrder(e, "abc12345", { fetchImpl: answer(500, {}) })).resolved, false);
  assert.ok(await unresolvedUnknown(e.ETI_EXECUTION_LOG, "oanda"));
  assert.equal((await lookupOrder(e, "abc12345", { fetchImpl: answer(404, {}) })).resolved, true);
  assert.equal(await unresolvedUnknown(e.ETI_EXECUTION_LOG, "oanda"), null);
});
test("the served script still parses", () => { new Function(COMMAND_JS); });

test("a new order reconciles an unknown one first, and stays blocked without a definite answer", async () => {
  const e = env();
  assert.match((await blockingUnknown(e, "oanda", { fetchImpl: answer(500, {}) }))!, /unknown outcome/);
  assert.equal(await blockingUnknown(e, "oanda", { fetchImpl: answer(404, {}) }), null);
});
test("an earlier order found on the exchange refuses one request, then clears", async () => {
  const e = env(), found = answer(200, { order: { id: "9", state: "FILLED" } });
  assert.match((await blockingUnknown(e, "oanda", { fetchImpl: found }))!, /found on the exchange/);
  assert.equal(await blockingUnknown(e, "oanda", { fetchImpl: found }), null);
});
test("Bitget demo unknown orders are listed, looked up in the demo account and cleared", async () => {
  const kv = kvWith();
  await kv.put("exec:bitget-demo:rec:" + at + ":demo0001", JSON.stringify({ outcome: "unknown", broker: "bitget_demo", mode: "demo", market: "usdt-futures", symbol: "XAUUSDT", side: "buy", quantity: 1, clientOrderId: "demo0001", at }));
  const e = { ETI_EXECUTION_LOG: kv, BITGET_API_KEY: "k", BITGET_API_SECRET: "s", BITGET_API_PASSPHRASE: "p", BITGET_DEMO_API_KEY: "k", BITGET_DEMO_API_SECRET: "s", BITGET_DEMO_API_PASSPHRASE: "p" };
  assert.ok((await readRecords(kv)).some((x) => x.record.clientOrderId === "demo0001"));
  let demoHeader = "";
  const fetchImpl = (async (_u: string, init: any) => { demoHeader = init.headers.paptrading; return new Response(JSON.stringify({ code: "00000", data: { orderId: "77", state: "filled" } })); }) as unknown as typeof fetch;
  assert.equal((await lookupOrder(e, "demo0001", { fetchImpl })).resolved, true);
  assert.equal(demoHeader, "1");
  assert.equal(await unresolvedUnknown(kv, "bitget_demo"), null);
});
