import test from "node:test";
import assert from "node:assert/strict";
import { chargedEntry, lossRefusal, positionsRefusal } from "./profit-gate.ts";

const row = (over: Record<string, unknown> = {}) => ({ symbol: "BTCUSDT", holdSide: "long", total: "1", openPriceAvg: "100", markPrice: "101", ...over });

test("a long closes only past fees, slippage and the minimum profit", () => {
  assert.equal(lossRefusal("X", 100, 100.36, "long"), null);
  assert.match(lossRefusal("X", 100, 100.2, "long") ?? "", /not closed/);
  assert.match(lossRefusal("X", 100, 90, "long") ?? "", /not closed/);
});

test("a short closes only below the entry by more than the charges", () => {
  assert.equal(lossRefusal("X", 100, 99.6, "short"), null);
  assert.match(lossRefusal("X", 100, 99.8, "short") ?? "", /not closed/);
});

test("accrued funding raises the price a close needs", () => {
  assert.equal(chargedEntry(row({ totalFee: "-2" })), 102);
  assert.equal(chargedEntry(row({ holdSide: "short", totalFundingFee: "2" })), 98);
  assert.match(positionsRefusal("BTCUSDT", [row({ totalFee: "-2" })], "long") ?? "", /not closed/);
});

test("closing is refused when any covered position would lose or none is reported", () => {
  assert.equal(positionsRefusal("BTCUSDT", [row()], "long"), null);
  assert.match(positionsRefusal("BTCUSDT", [row(), row({ holdSide: "short" })], undefined) ?? "", /short/);
  assert.match(positionsRefusal("BTCUSDT", [], "long") ?? "", /nothing was closed/);
  assert.match(positionsRefusal("BTCUSDT", [row({ markPrice: "" })], "long") ?? "", /priced/);
});
