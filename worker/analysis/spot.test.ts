import test from "node:test";
import assert from "node:assert/strict";
import { spotCandles, resetSpotCache } from "./spot.ts";

const rows = [["1798452900000", "2", "3", "1", "2.5", "10", "25"], ["1798452000000", "1", "2", "0.5", "1.5", "9", "13"]];

test("analyst candles come only from Bitget, sorted oldest first, and are cached", async () => {
  resetSpotCache();
  const seen: URL[] = [];
  const fetcher = (async (input: unknown) => { seen.push(new URL(String((input as Request).url ?? input))); return new Response(JSON.stringify({ code: "00000", data: rows })); }) as typeof fetch;
  const reply = await spotCandles({}, fetcher, 1000);
  await spotCandles({}, fetcher, 2000);
  assert.equal(seen.length, 3);
  assert.ok(seen.every((u) => u.hostname.endsWith(".bitget.com") && u.searchParams.get("category") === "USDT-FUTURES"));
  assert.deepEqual(Object.keys(reply.bars).sort(), ["EURUSDUSDT", "GBPUSDUSDT", "XAUUSDT"]);
  assert.ok(reply.bars.XAUUSDT[0][0] < reply.bars.XAUUSDT[1][0]);
});

test("a Bitget failure is reported per symbol and never filled in", async () => {
  resetSpotCache();
  const reply = await spotCandles({}, (async () => new Response("{}", { status: 500 })) as typeof fetch, 1000);
  assert.deepEqual(reply.bars, {});
  assert.equal(Object.keys(reply.errors).length, 3);
});
