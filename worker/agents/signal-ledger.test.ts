import test from "node:test";
import assert from "node:assert/strict";
import { readLedger, recordSignal, resolveSignals, thresholdReport, type SignalRecord } from "./signal-ledger.ts";

const kv = () => { const d = new Map<string, string>(); return { get: async (k: string) => d.get(k) ?? null, put: async (k: string, v: string) => { d.set(k, v); } }; };
const rec = (over: Partial<SignalRecord> = {}): SignalRecord => ({ id: "a", at: new Date(1_000_000).toISOString(), symbol: "XAUUSDT", interval: "1m", style: "scalping", side: "SELL", score: 0.5, entry: 100, stop: 101, targets: [99, 98, 97], taken: true, status: "open", r: null, ...over });

test("a persisting setup is recorded once and resolved from candles", async () => {
  const store = kv();
  await recordSignal(store, rec()); await recordSignal(store, rec({ id: "b" }));
  assert.equal((await readLedger(store)).length, 1);
  await resolveSignals(store, async () => [[900_000, 100, 100, 100, 100, 1], [1_060_000, 100, 100.5, 97.5, 98, 1]]);
  const [r] = await readLedger(store);
  assert.equal(r.status, "win"); assert.equal(r.r, 2);
});
test("no threshold is recommended until the sample is large enough", () => {
  const rows = Array.from({ length: 49 }, (_, i) => rec({ score: i < 30 ? 0.8 : 0.2, status: i < 30 ? "win" : "loss", r: i < 30 ? 2 : -1 }));
  assert.equal(thresholdReport(rows).recommendedThreshold, 0);
});
test("a threshold is recommended only when skipping low scores earns more total R", () => {
  const good = Array.from({ length: 40 }, () => rec({ score: 0.8, status: "win", r: 2 }));
  const bad = Array.from({ length: 40 }, () => rec({ score: 0.2, status: "loss", r: -1 }));
  assert.equal(thresholdReport([...good, ...bad]).recommendedThreshold, 0.3);
  const profitableLow = Array.from({ length: 40 }, () => rec({ score: 0.2, status: "win", r: 2 }));
  assert.equal(thresholdReport([...good, ...profitableLow]).recommendedThreshold, 0);
});
