import test from "node:test";
import assert from "node:assert/strict";
import { analyzeLiquidity } from "./liquidity.ts";
import { parseLedger, thresholdReport } from "../agents/signal-ledger.ts";

const side = (from: number, step: number) => Array.from({ length: 6 }, (_, i) => [from + i * step, 1] as [number, number]);

test("a missing, stale or inconsistent book is marked unusable", () => {
  const now = 1_000_000, book = { bids: side(99.99, -0.01), asks: side(100.01, 0.01), timestamp: now };
  assert.equal(analyzeLiquidity(book, 100, now).usable, true);
  assert.equal(analyzeLiquidity(null, 100, now).usable, false);
  assert.equal(analyzeLiquidity({ ...book, timestamp: now - 60_000 }, 100, now).usable, false);
  assert.equal(analyzeLiquidity(book, 120, now).usable, false);
});

test("phone history drops malformed rows and thresholds use net R", () => {
  const row = { id: "a", at: new Date(0).toISOString(), symbol: "XAUUSDT", interval: "1m", style: "scalping", side: "BUY", score: 0.5, entry: 100, stop: 99, targets: [101, 102, 103], taken: true, status: "win", r: 2, netR: 1.75 };
  assert.equal(parseLedger([row, { ...row, score: "x" }, null]).length, 1);
  assert.equal(parseLedger("junk").length, 0);
  assert.equal(thresholdReport(parseLedger([row])).table[0].totalR, 1.75);
});
