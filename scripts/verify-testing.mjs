// Post-deploy check: runs a short backtest for every agent on real candles served by the deployed Worker.
import { AGENTS, backtest, candlePlan, periodStart } from "../worker/testing/engine.ts";
import { loadHistory } from "../worker/testing/data.ts";

const base = process.argv[2] || "https://sigmael-auto-trade.cintexatechnologies.workers.dev";
const page = async (symbol, tf, endTime) => {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${base}/api/testing/candles?symbol=${symbol}&tf=${tf}${endTime ? "&endTime=" + endTime : ""}`, { signal: AbortSignal.timeout(30_000) });
    if (res.ok) return (await res.json()).rows;
    if (attempt === 6) throw new Error(`candles ${symbol} ${tf}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, attempt * 3000));
  }
};
for (const agent of AGENTS) {
  const now = Date.now(), bars = 300;
  let sizes = "";
  try {
    const history = await loadHistory(page, agent.symbol, candlePlan(agent.id, periodStart(agent.id, bars, now), now), now, undefined, 300);
    sizes = Object.entries(history).map(([tf, rows]) => `${tf}:${rows.length}`).join(" ");
    const r = await backtest(history, agent.id, bars, 60, now);
    console.log(`::notice title=Backtest ${agent.id}::decisions=${r.evaluations} closed=${r.closed} open=${r.open.length} return=${r.returnPct.toFixed(2)}% candles ${sizes}`);
  } catch (error) {
    const shortHistory = /Not enough history/.test(error.message);
    console.log(`::${shortHistory ? "warning" : "error"} title=Backtest ${agent.id}::${error.message} ${sizes}`);
    if (!shortHistory) process.exitCode = 1;
  }
}
