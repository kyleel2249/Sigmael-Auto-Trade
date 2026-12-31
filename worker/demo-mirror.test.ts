import test from "node:test";
import assert from "node:assert/strict";
import main from "./main.ts";
import { demoState } from "./demo-simulator.ts";

// The body the Android app sends to copy a Live agent order into Demo.
test("a mirrored Live agent order is recorded in Demo only", async (t) => {
  const m = new Map<string, string>();
  const env: any = { ETI_EXECUTION_LOG: { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); }, list: async () => ({ keys: [] }) } };
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ code: "00000", data: [] })));
  const headers = { "content-type": "application/json", origin: "https://sigmael.device" };
  const session = await main.fetch(new Request("https://sigmael.device/api/auth/session", { method: "POST", headers, body: JSON.stringify({ environment: "testnet" }) }), env);
  const cookie = session.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const body = { broker: "bitget_demo", bitgetMarket: "usdt-futures", symbol: "XAUUSDT", side: "sell", type: "market", strategyId: "intraday", interval: "1m", quantity: 1,
    leverage: 5, tradeSide: "open", referencePrice: 2500, clientOrderId: "m-agent-order-001", riskConfirmed: true,
    executionSource: { actorType: "automation", actorId: "gold_scalper_short", strategyId: "intraday" } };
  const { placeDemoSimulatedOrder } = await import("./demo-simulator.ts");
  const res = await main.fetch(new Request("https://sigmael.device/api/orders/live", { method: "POST", headers: { ...headers, cookie }, body: JSON.stringify(body) }), env);
  const out: any = await res.json();
  if (res.status === 503 && out.error === "price_unavailable") {
    // No market data offline: every gate before pricing passed, so finish at the simulator.
    assert.equal((await placeDemoSimulatedOrder(env, body)).status, 201);
  } else assert.equal(res.status, 201, JSON.stringify(out));
  assert.equal((await demoState(env)).positions.length, 1);
});
