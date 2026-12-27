import test from "node:test";
import assert from "node:assert/strict";
import { focusGate } from "./focus.ts";

const call = (path: string, init?: RequestInit) => focusGate(new Request("https://x.test" + path, init));

test("catalogue lists only Gold, GBP/USD and EUR/USD", async () => {
  const body = await ((await call("/api/market/symbols?market=all")) as Response).json() as any;
  assert.deepEqual(body.symbols.map((r: any) => r[0]).sort(), ["EURUSDUSDT", "GBPUSDUSDT", "XAUUSDT"]);
});
test("other pairs are refused and aliases are canonicalised", async () => {
  for (const p of ["/api/market/klines?symbol=BTCUSDT", "/api/omnisignal/scan?symbols=XAUUSDT,ETHUSDT"]) assert.equal(((await call(p)) as Response).status, 400, p);
  assert.equal(((await call("/api/omnisignal", { method: "POST", body: JSON.stringify({ symbol: "SOLUSDT" }) })) as Response).status, 400);
  const r = (await call("/api/market/klines?symbol=GBPUSD")) as Request;
  assert.equal(new URL(r.url).searchParams.get("symbol"), "GBPUSDUSDT");
});
test("account and close routes are never filtered", async () => {
  for (const p of ["/api/bitget/positions?symbol=BTCUSDT", "/api/perp/close?symbol=BTCUSDT"]) assert.ok((await call(p)) instanceof Request, p);
});
