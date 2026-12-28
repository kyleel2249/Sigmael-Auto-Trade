import test from "node:test";
import assert from "node:assert/strict";
import { bitgetWriteBlocked, serverExecutionOff } from "./server-execution.ts";
import { bitgetPost, placeBitgetLiveOrder } from "./bitget/trading.ts";
import { withDefaultVars } from "./config/defaults.ts";
import { liveBlockers } from "./trade-desk/control.ts";

const off = { ETI_SERVER_EXECUTION: "false" };
const noNetwork = { fetchImpl: (async () => { throw new Error("must not reach the exchange"); }) as unknown as typeof fetch };

test("the deployed default is off, and a dashboard variable turns it back on", () => {
  assert.equal(serverExecutionOff(withDefaultVars({})), true);
  assert.equal(serverExecutionOff(withDefaultVars({ ETI_SERVER_EXECUTION: "true" })), false);
  assert.equal(serverExecutionOff(withDefaultVars({ ETI_SERVER_EXECUTION: "" })), true);
  assert.ok(liveBlockers(withDefaultVars({})).some((b) => b.startsWith("server execution is off")));
});

test("only cancel, close and protective writes pass", () => {
  const open = { symbol: "XAUUSDT", side: "buy", tradeSide: "open", reduceOnly: "NO" };
  for (const path of ["/api/v2/mix/order/place-order", "/api/v2/spot/trade/place-order", "/api/v2/margin/isolated/place-order", "/api/v3/trade/place-order", "/api/v2/mix/account/set-leverage", "/api/v2/unknown"])
    assert.equal(bitgetWriteBlocked(off, path, open), true, path);
  for (const path of ["/api/v2/mix/order/close-positions", "/api/v2/mix/order/cancel-order", "/api/v2/mix/order/place-tpsl-order", "/api/v3/trade/place-strategy-order"])
    assert.equal(bitgetWriteBlocked(off, path, {}), false, path);
  assert.equal(bitgetWriteBlocked(off, "/api/v2/mix/order/place-order", { tradeSide: "close" }), false);
  assert.equal(bitgetWriteBlocked(off, "/api/v2/mix/order/place-order", { reduceOnly: "YES" }), false);
  assert.equal(bitgetWriteBlocked({ ...off, BITGET_DEMO_TRADING: "true" }, "/api/v2/mix/order/place-order", open), false);
});

test("a live Bitget entry is refused before anything is sent", async () => {
  const response = await placeBitgetLiveOrder(off as any, { symbol: "XAUUSDT", side: "buy", tradeSide: "open", bitgetMarket: "usdt-futures" }, noNetwork);
  assert.equal(response.status, 423);
  assert.equal(((await response.json()) as any).error, "server_execution_off");
  const sent = await bitgetPost(off as any, "/api/v2/mix/order/place-order", { symbol: "XAUUSDT", tradeSide: "open" }, noNetwork);
  assert.equal(sent.ok, false);
});

