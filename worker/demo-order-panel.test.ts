import test from "node:test";
import assert from "node:assert/strict";
import { handleExecution } from "./execution.ts";
import { demoOrderPanel } from "./demo-order-panel.ts";

test("demo panel script parses and offers all six assignments", () => {
  const html = demoOrderPanel();
  assert.equal(html.match(/data-symbol=/g)?.length, 6);
  new Function(html.split("<script>")[1].split("</script>")[0]);
});

test("every panel assignment can open a manual bitget_demo order", async () => {
  for (const m of demoOrderPanel().matchAll(/value="([a-z_]+)" data-symbol="(\w+)" data-strategy="(\w+)" data-interval="(\w+)"/g)) {
    const [, actorId, symbol, strategyId, interval] = m, store = new Map<string, string>();
    const env: any = { ETI_EXECUTION_TOKEN: "t".repeat(32), ETI_EXECUTION_LOG: { get: async (k: string) => store.get(k) ?? null, put: async (k: string, v: string) => { store.set(k, v); }, delete: async (k: string) => { store.delete(k); } } };
    const res = await handleExecution(new Request("https://e.test/api/orders/live", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + env.ETI_EXECUTION_TOKEN },
      body: JSON.stringify({ broker: "bitget_demo", bitgetMarket: "usdt-futures", symbol, side: "buy", type: "market", quantity: 1, interval, strategyId, clientOrderId: "demo" + actorId, executionSource: { actorType: "manual_user", actorId } }) }), env, { priceOf: async () => 100 } as any);
    assert.equal(res.status, 201, actorId + " " + await res.clone().text());
  }
});
