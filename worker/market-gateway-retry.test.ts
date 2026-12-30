import { test } from "node:test";
import assert from "node:assert/strict";
import { createMarketFetcher } from "./market.ts";

const URL_ = "https://api.bitget.com/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=XAUUSDT";
const reply = (status: number, upstream = true) => new Response("{}", { status, headers: upstream ? { "x-eti-upstream-host": "api.bitget.com" } : {} });

function setup(replies: Response[]) {
  const calls = { n: 0 };
  const env: any = { ETI_EXECUTION_TOKEN: "t", MARKET_DATA_GATEWAY: { fetch: async () => replies[Math.min(calls.n++, replies.length - 1)] } };
  return { calls, fetcher: createMarketFetcher(env) };
}

test("a public read refused by Bitget is retried until accepted", async () => {
  const { calls, fetcher } = setup([reply(403), reply(403), reply(200)]);
  assert.equal((await fetcher(URL_)).status, 200);
  assert.equal(calls.n, 3);
});

test("retries are bounded", async () => {
  const { calls, fetcher } = setup([reply(403)]);
  assert.equal((await fetcher(URL_)).status, 403);
  assert.equal(calls.n, 3);
});

test("writes and the gateway's own refusals are never retried", async () => {
  const post = setup([reply(403)]);
  await post.fetcher(URL_, { method: "POST" });
  assert.equal(post.calls.n, 1);
  const own = setup([reply(403, false)]);
  await own.fetcher(URL_);
  assert.equal(own.calls.n, 1);
});
