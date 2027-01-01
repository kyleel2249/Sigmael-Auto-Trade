import assert from "node:assert/strict";
import test from "node:test";
import { netFigures } from "./positions.ts";

const base: any = { book: "bitget", productType: "USDT-FUTURES", size: 2, entry: 100, mark: 110, pnl: 20, margin: 20, funding: -0.5, openFee: null };

test("net profit takes both fees and funding off open P&L", () => {
  const f = netFigures(base);
  assert.ok(Math.abs(f.net! - (20 - 0.12 - 0.132 - 0.5)) < 1e-9);
  assert.ok(Math.abs(f.netPct! - f.net! * 5) < 1e-9);
});

test("no net is invented without a price or for coin-margined contracts", () => {
  assert.equal(netFigures({ ...base, mark: null }).net, null);
  assert.equal(netFigures({ ...base, productType: "COIN-FUTURES" }).net, null);
});
