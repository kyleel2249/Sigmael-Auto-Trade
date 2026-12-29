import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import type { Kline } from "../market.ts";
import type { History } from "../algo/replay.ts";
import { TIMEFRAMES, TF_SECONDS } from "../algo/timeframes.ts";
import { AGENTS, START_EQUITY, backtest, candlePlan, forwardTest, newForward, periodStart } from "./engine.ts";
import { loadHistory, weekly } from "./data.ts";
import { candles, handleTesting } from "./route.ts";
import { TESTING_JS } from "./page.ts";

// Deterministic synthetic market: rising and falling phases with pullbacks.
const price = (t: number) => 100 * (1 + 0.08 * Math.sin(t / 2.6e8) + 0.012 * Math.sin(t / 1.7e7) + 0.003 * Math.sin(t / 2.1e6));
const NOW = Date.UTC(2026, 11, 29);
function series(tf: (typeof TIMEFRAMES)[number], count: number, end = NOW): Kline[] {
  const ms = TF_SECONDS[tf] * 1000, last = Math.floor(end / ms) * ms - ms;
  return Array.from({ length: count }, (_, i) => {
    const t = last - (count - 1 - i) * ms, o = price(t), c = price(t + ms);
    return [t, o, Math.max(o, c) * 1.001, Math.min(o, c) * 0.999, c, 1000 + (i % 7) * 100] as Kline;
  });
}
function history(agentId: string, since: number, end = NOW): History {
  return Object.fromEntries(candlePlan(agentId, since, end).map(({ tf, count }) => [tf, series(tf, Math.min(count, 2500), end)])) as History;
}

test("six agents, each with the live symbol, strategy and direction", () => {
  assert.equal(AGENTS.length, 6);
  assert.ok(AGENTS.every((a) => a.side === "BUY/SELL"), "every agent can go long or short");
});

test("backtest reports consistent results for every agent and respects its direction", async () => {
  for (const a of AGENTS) {
    const r = await backtest(history(a.id, periodStart(a.id, 300, NOW)), a.id, 300, 60, NOW);
    assert.equal(r.mode, "backtest");
    assert.ok(r.evaluations > 0, a.id);
    assert.equal(r.closed, r.trades.length);
    assert.ok(Number.isFinite(r.returnPct) && r.drawdownPct >= 0);
    assert.ok(Math.abs(r.equity - START_EQUITY * (1 + r.returnPct / 100)) < 1e-6);
  }
});

test("forward test ignores candles before the start and never revises earlier results", async () => {
  const id = AGENTS[0].id, start = NOW - 200 * 900_000;
  const none = await forwardTest(history(id, start, start), newForward(id, start), 0, start);
  assert.equal(none.summary.evaluations, 0);
  assert.equal(none.summary.closed, 0);
  const mid = start + 100 * 900_000;
  const first = await forwardTest(history(id, start, mid), newForward(id, start), 0, mid);
  assert.ok(first.summary.evaluations > 0);
  assert.ok(first.state.lastProcessed > start && first.state.lastProcessed <= mid);
  assert.ok((first.state.paper?.closed ?? []).every((t) => t.openedAt >= start));
  const again = await forwardTest(history(id, first.state.lastProcessed, mid), first.state, 0, mid);
  assert.deepEqual(again.state.paper?.closed, first.state.paper?.closed);
  const later = await forwardTest(history(id, first.state.lastProcessed), first.state, 0, NOW);
  assert.ok(later.state.lastProcessed > first.state.lastProcessed);
  assert.deepEqual(later.state.paper!.closed.slice(0, first.state.paper!.closed.length), first.state.paper!.closed);
});

test("backtest says when there is too little history", async () => {
  await assert.rejects(backtest({ "15m": series("15m", 50) }, AGENTS[0].id, 300, 60, NOW), /Not enough history/);
});

test("history pages backwards until the exchange runs out", async () => {
  const all = series("1h", 500);
  const got = await loadHistory(async (_s, _tf, end) => all.filter((r) => end === null || r[0] < end).slice(-200), "XAUUSDT", [{ tf: "1h", count: 1000 }], NOW);
  assert.equal(got["1h"]!.length, 500);
  assert.equal(weekly(series("1d", 21)).length >= 3, true);
});

test("candle route validates input and parses Bitget rows", async () => {
  const bad = await candles(new URL("https://x/api/testing/candles?symbol=BTCUSDT&tf=1m"), {} as any);
  assert.equal(bad.status, 400);
  let asked = "";
  const ok = await candles(new URL("https://x/api/testing/candles?symbol=XAUUSDT&tf=1h&endTime=5000"), {} as any, (async (u: string) => {
    asked = u;
    return Response.json({ code: "00000", data: [["2000", "2", "3", "1", "2", "9", "1"], ["1000", "2", "3", "1", "2", "9", "1"]] });
  }) as any);
  assert.match(asked, /history-candles\?limit=200&endTime=5000.*granularity=1H/);
  assert.deepEqual(((await ok.json()) as any).rows.map((r: number[]) => r[0]), [1000, 2000]);
});

test("page serves both buttons and its scripts parse", async () => {
  const get = async (p: string) => (await handleTesting(new Request("https://x" + p), {} as any))!;
  const html = await (await get("/testing")).text();
  assert.match(html, /Run backtest/);
  assert.match(html, /Start forward test/);
  new vm.Script(TESTING_JS);
  new vm.Script(await (await get("/testing-worker.js")).text());
});

test("the committed engine bundle is up to date", async () => {
  const { bundle } = await import("../../scripts/build-testing.mjs" as string);
  assert.equal(readFileSync(new URL("./bundle.generated.ts", import.meta.url), "utf8"), await bundle(), "run: npm run build:testing");
});
