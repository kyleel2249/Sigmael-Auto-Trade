import test from "node:test";
import assert from "node:assert/strict";
import { bitgetWriteBlocked, serverExecutionOff } from "./server-execution.ts";
import { bitgetPost, placeBitgetLiveOrder } from "./bitget/trading.ts";
import { oandaApi, placeOandaLiveOrder } from "./oanda.ts";
import { withDefaultVars } from "./config/defaults.ts";
import { liveBlockers } from "./trade-desk/control.ts";

const off = { ETI_SERVER_EXECUTION: "false" };
const noNetwork = { fetchImpl: (async () => { throw new Error("must not reach the exchange"); }) as unknown as typeof fetch };

test("the deployed default is off, and a dashboard variable turns it back on", () => {
  assert.equal(serverExecutionOff(withDefaultVars({})), true);
  assert.equal(serverExecutionOff(withDefaultVars({ ETI_SERVER_EXECUTION: "true", ETI_PHONE_ONLY: "false" })), false);
  assert.equal(serverExecutionOff(withDefaultVars({ ETI_SERVER_EXECUTION: "" })), true);
  assert.ok(liveBlockers(withDefaultVars({})).some((b) => b.startsWith("server execution is off")));
});

test("no real-money write passes, not even a close, cancel or protective stop", async () => {
  assert.equal(bitgetWriteBlocked(off), true);
  assert.equal(bitgetWriteBlocked({ ...off, BITGET_DEMO_TRADING: "true" }), false);
  assert.equal(bitgetWriteBlocked({ ETI_SERVER_EXECUTION: "true" }), false);
  for (const path of ["/api/v2/mix/order/close-positions", "/api/v2/mix/order/cancel-order", "/api/v2/mix/order/place-tpsl-order", "/api/v3/trade/place-strategy-order"]) {
    const sent = await bitgetPost({ ...off, BITGET_API_KEY: "k", BITGET_API_SECRET: "s", BITGET_API_PASSPHRASE: "p" } as any, path, { symbol: "XAUUSDT" }, noNetwork);
    assert.equal(sent.ok === false && sent.status, 423, path);
  }
  const live = { ...off, OANDA_API_TOKEN: "t", OANDA_ACCOUNT_ID: "a", OANDA_ENVIRONMENT: "live" } as any;
  await assert.rejects(oandaApi(live, "/v3/accounts/a/orders/1/cancel", { method: "PUT" }, noNetwork), /server_execution_off/);
  assert.equal((await placeOandaLiveOrder(live, { tradeSide: "close", reduceOnly: true }, noNetwork)).status, 423);
});

test("a live Bitget entry is refused before anything is sent", async () => {
  const response = await placeBitgetLiveOrder(off as any, { symbol: "XAUUSDT", side: "buy", tradeSide: "open", bitgetMarket: "usdt-futures" }, noNetwork);
  assert.equal(response.status, 423);
  assert.equal(((await response.json()) as any).error, "server_execution_off");
  const sent = await bitgetPost(off as any, "/api/v2/mix/order/place-order", { symbol: "XAUUSDT", tradeSide: "open" }, noNetwork);
  assert.equal(sent.ok, false);
});

