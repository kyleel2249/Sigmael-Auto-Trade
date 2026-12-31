import test from "node:test";
import assert from "node:assert/strict";
import entry from "./entry.ts";
import { getMarketData, isFxPerp } from "./market.ts";

test("forex perpetuals are recognised and priced from Bitget futures only", async () => {
  for (const s of ["EURUSDUSDT", "GBPUSDUSDT"]) assert.ok(isFxPerp(s), s);
  for (const s of ["BTCUSDT", "USDJPYUSDT", "EURUSDT", "USDUSDUSDT"]) assert.ok(!isFxPerp(s), s);
  const urls: string[] = [];
  const fake = (async (u: RequestInfo | URL) => {
    urls.push(String(u));
    return new Response(JSON.stringify({ code: "00000", data: [{ lastPrice: "1.1463", highPrice24h: "1.15", lowPrice24h: "1.14", volume24h: "1000", turnover24h: "1100", price24hPcnt: "0.001" }] }));
  }) as typeof fetch;
  const r = await getMarketData("ticker", { symbol: "EURUSDUSDT", interval: "1m", limit: 1, market: "spot", category: "spot" }, ["bybit"], fake);
  assert.equal(r.provider, "bitget_mix");
  assert.ok(urls.every((u) => u.includes("bitget.com") && u.includes("USDT-FUTURES")), urls.join());
});

