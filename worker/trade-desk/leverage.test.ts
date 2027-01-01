import assert from "node:assert/strict";
import test from "node:test";
import { setDemoLeverage } from "../demo-simulator.ts";

test("an open Demo position takes the leverage the user chose", async () => {
  const store = new Map<string, string>([["demo-sim:position:XAUUSDT", JSON.stringify({ symbol: "XAUUSDT", leverage: 20, quantity: 1 })]]);
  const env: any = { ETI_EXECUTION_LOG: { get: async (k: string) => store.get(k) ?? null, put: async (k: string, v: string) => { store.set(k, v); } } };
  assert.equal((await setDemoLeverage(env, "XAUUSDT", 50))?.leverage, 50);
  assert.equal(JSON.parse(store.get("demo-sim:position:XAUUSDT")!).leverage, 50);
  assert.equal(await setDemoLeverage(env, "EURUSDUSDT", 50), null);
});
