// Web Worker entry: bundled by scripts/build-testing.mjs and served as /testing-worker.js.
import type { Kline } from "../market.ts";
import { agentById, backtest, candlePlan, forwardTest, periodStart } from "./engine.ts";
import { loadHistory } from "./data.ts";

const scope = self as any;

async function page(symbol: string, tf: string, endTime: number | null): Promise<Kline[]> {
  const url = "/api/testing/candles?symbol=" + symbol + "&tf=" + tf + (endTime ? "&endTime=" + endTime : "");
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url);
    if (res.ok) return ((await res.json()) as { rows: Kline[] }).rows;
    if (attempt === 6) throw new Error("Market data is unavailable right now (" + tf + ", HTTP " + res.status + "). Try again shortly.");
    await new Promise((r) => setTimeout(r, attempt * 2000));
  }
}

scope.onmessage = async (event: { data: any }) => {
  const { mode, agentId, bars, state, minConfidence, equity } = event.data;
  try {
    const now = Date.now(), symbol = agentById(agentId).symbol;
    const since = mode === "forward" ? state.lastProcessed : periodStart(agentId, bars, now);
    const history = await loadHistory(page, symbol, candlePlan(agentId, since, now), now, (tf) => scope.postMessage({ type: "progress", text: "Downloading " + tf + " candles…" }));
    let shown = 0;
    const progress = (done: number, total: number) => { if (Date.now() - shown > 300) { shown = Date.now(); scope.postMessage({ type: "progress", text: "Testing bar " + done + " of " + total + "…" }); } };
    if (mode === "forward") scope.postMessage({ type: "done", ...(await forwardTest(history, state, minConfidence, now, progress)) });
    else scope.postMessage({ type: "done", summary: await backtest(history, agentId, bars, minConfidence, now, progress, equity) });
  } catch (error) {
    scope.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
};
