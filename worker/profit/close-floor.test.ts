import test from "node:test";
import assert from "node:assert/strict";
import { closeFloor, lossRefusal } from "./close-guard.ts";
import { demoCloseFloor } from "../demo-simulator.ts";

const position = { openPriceAvg: "2000", total: "2" };

test("the live floor sits beyond breakeven on the profit side and funding pushes it further", () => {
  const long = closeFloor(position, "long")!, short = closeFloor(position, "short")!;
  assert.ok(long > 2000 && short < 2000);
  assert.equal(closeFloor({ ...position, totalFundingFee: "-4" }, "long"), long + 2);
  assert.equal(closeFloor({ ...position, totalFundingFee: "4" }, "short"), short - 2);
  assert.equal(closeFloor({ openPriceAvg: "0", total: "2" }, "long"), null);
  assert.equal(lossRefusal("XAUUSDT", 2000, long + 1, "long"), null);
  assert.match(lossRefusal("XAUUSDT", 2000, 2000, "long")!, /not yet in net profit/);
});

test("the Demo floor is exactly where a simulated close starts to net a profit", () => {
  for (const direction of ["long", "short"] as const) {
    const p = { direction, entryPrice: 100, quantity: 3, entryFee: 0.18 }, d = direction === "long" ? 1 : -1;
    const floor = demoCloseFloor(p);
    // Same arithmetic as the simulator: 0.06% fee and 2 bps slippage.
    const net = (price: number) => { const exit = price * (1 - d * 0.0002); return (exit - p.entryPrice) * p.quantity * d - p.entryFee - exit * p.quantity * 0.0006; };
    assert.ok(net(floor + d * 0.01) > 0, direction);
    assert.ok(net(floor - d * 0.01) < 0, direction);
  }
});
