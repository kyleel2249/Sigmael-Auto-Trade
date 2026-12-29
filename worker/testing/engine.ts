// Backtests and forward tests for the six portfolio agents. Pure and browser-safe: it runs on the device, because a
// replay needs far more CPU than a Worker request allows. It uses the live signal engine and paper engine; no orders.
import type { Kline } from "../market.ts";
import { TRADING_PORTFOLIOS, tradingAssignment, tradingAssignmentByAgentId } from "../agents/portfolio-config.ts";
import { replay, type History, type ReplayResult } from "../algo/replay.ts";
import { DEFAULT_WEIGHTS, EXECUTION_TF, TF_SECONDS, TIMEFRAMES, type Timeframe } from "../algo/timeframes.ts";
import { runOmnisignal } from "../algo/omnisignal.ts";
import type { PaperState } from "../algo/paper.ts";

export const START_EQUITY = 10_000;
export const WINDOW = 300;
/** Per-timeframe download ceiling, so long periods on 1-minute context stay practical on a phone. */
export const MAX_CANDLES = 10_000;
export const AGENTS = TRADING_PORTFOLIOS.flatMap((p) => (["day_trading", "scalping"] as const).map((style) => {
  const a = tradingAssignment(p.symbol, style)!;
  return { id: a.agentId, label: `${p.label} ${a.role === "scalper" ? "scalper" : "day trader"} · long/short`, symbol: p.symbol, strategy: a.strategy, side: a.sides.join("/") };
}));

export function agentById(agentId: string) {
  const a = AGENTS.find((x) => x.id === agentId);
  if (!a) throw new Error("Unknown agent " + agentId);
  return a;
}

export interface ForwardState { agentId: string; startedAt: number; lastProcessed: number; paper: PaperState | null; curve: [number, number][]; drawdownPct: number; peak: number; evaluations: number; startEquity?: number }

/** Any positive amount; anything else falls back to the default. */
export const startOf = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : START_EQUITY);

export const newForward = (agentId: string, now: number, equity = START_EQUITY): ForwardState => ({ agentId, startedAt: now, lastProcessed: now, paper: null, curve: [], drawdownPct: 0, peak: startOf(equity), evaluations: 0, startEquity: startOf(equity) });

/** How many candles of each timeframe are needed to evaluate every execution bar since `since`, each with a full window. */
export function candlePlan(agentId: string, since: number, now: number): { tf: Timeframe; count: number }[] {
  const a = agent(agentId), exec = EXECUTION_TF[a.strategy];
  const need = TIMEFRAMES.filter((tf) => DEFAULT_WEIGHTS[a.strategy][tf] > 0 || tf === exec);
  return need.map((tf) => ({ tf, count: Math.min(MAX_CANDLES, WINDOW + Math.ceil((now - since) / (TF_SECONDS[tf] * 1000))) }));
}

export function periodStart(agentId: string, bars: number, now: number) {
  return now - bars * TF_SECONDS[EXECUTION_TF[agent(agentId).strategy]] * 1000;
}

function agent(agentId: string) {
  const a = tradingAssignmentByAgentId(agentId);
  if (!a) throw new Error("Unknown agent " + agentId);
  return a;
}

export interface TestSummary {
  mode: "backtest" | "forward"; agentId: string; symbol: string; strategy: string; side: string; timeframe: string; ranAt: number; startEquity: number;
  from: number; to: number; evaluations: number; returnPct: number; equity: number; drawdownPct: number; buyAndHoldPct: number;
  closed: number; wins: number; winRatePct: number | null; profitFactor: number | null; netPnl: number; openPnl: number;
  decisions: Record<string, number>;
  trades: { openedAt: number; closedAt: number; pnl: number }[];
  open: { openedAt: number; entry: number; pnl: number }[];
  curve: [number, number][]; signal: { at: number; decision: string; reason: string } | null; notes: string[];
}

const NOTES = [
  "Simulation only. No order is sent and past or simulated results do not predict profit.",
  "Tests the strategy signal engine in both directions. Live agents also weigh the council and liquidity/FVG votes, which are not replayed, so live results can differ.",
  "Fees 0.1% and slippage 5 bps per side. Funding and order-book depth are not modelled.",
  "Exits follow the trailing TPSL and targets. There is no stop loss, so always read the open-position P&L with the closed results.",
];

function latestSignal(history: History, agentId: string): TestSummary["signal"] {
  const a = agent(agentId), tf = EXECUTION_TF[a.strategy], last = history[tf]?.at(-1);
  if (!last) return null;
  const now = last[0] + TF_SECONDS[tf] * 1000, candles: History = {};
  for (const [t, rows] of Object.entries(history) as [Timeframe, Kline[]][]) candles[t] = rows.filter((r) => r[0] + TF_SECONDS[t] * 1000 <= now).slice(-WINDOW);
  const r = runOmnisignal({ symbol: a.symbol, strategy: a.strategy, candles, now });
  return { at: now, decision: r.decision, reason: r.reasons?.[0] ?? "" };
}

function summarise(mode: TestSummary["mode"], agentId: string, r: ReplayResult, history: History, now: number, start: number): TestSummary {
  const a = agent(agentId), rows = history[r.execTimeframe]!, price = rows.at(-1)![4];
  const trades = r.trades.map((t) => ({ openedAt: t.openedAt, closedAt: t.closedAt, pnl: t.pnl }));
  const open = r.openPositions.map((p) => ({ openedAt: p.openedAt, entry: p.entry, pnl: p.realizedPnl + (price - p.entry) * p.direction * p.remainingQty }));
  const wins = trades.filter((t) => t.pnl > 0).length, gain = trades.reduce((s, t) => s + Math.max(0, t.pnl), 0), loss = trades.reduce((s, t) => s - Math.min(0, t.pnl), 0);
  const equity = r.curve.at(-1)?.[1] ?? r.state.equity;
  return {
    mode, agentId, symbol: a.symbol, strategy: a.strategy, side: a.sides.join("/"), timeframe: r.execTimeframe, ranAt: now, startEquity: start,
    from: r.periodStart, to: r.periodEnd, evaluations: r.evaluations, equity, returnPct: (equity / start - 1) * 100,
    drawdownPct: r.equityDrawdownPct, buyAndHoldPct: r.buyAndHoldReturnPct, closed: trades.length, wins,
    winRatePct: trades.length ? (wins / trades.length) * 100 : null, profitFactor: loss > 0 ? gain / loss : null,
    decisions: { ...r.decisions, ...r.paperRejections }, netPnl: trades.reduce((s, t) => s + t.pnl, 0), openPnl: open.reduce((s, p) => s + p.pnl, 0), trades, open,
    curve: thin(r.curve), signal: latestSignal(history, agentId), notes: [...NOTES],
  };
}

/** Keeps at most ~200 points, always including the last one. */
export const thin = <T>(points: T[], max = 200): T[] => {
  if (points.length <= max) return points;
  const step = Math.ceil(points.length / max);
  return points.filter((_, i) => i % step === 0 || i === points.length - 1);
};

const config = (agentId: string, minConfidence: number, startingEquity: number) => {
  const a = agent(agentId);
  return { symbol: a.symbol, strategy: a.strategy, minConfidence, stepBars: 1, windowCandles: WINDOW, startingEquity, minBars: 101, bootstrapSamples: 200 };
};

export async function backtest(history: History, agentId: string, bars: number, minConfidence: number, now = Date.now(), onProgress?: (d: number, t: number) => void, equity = START_EQUITY): Promise<TestSummary> {
  const tf = EXECUTION_TF[agent(agentId).strategy], have = history[tf]?.length ?? 0;
  if (have < 105) throw new Error(`Not enough history: this market has ${have} ${tf} candles and a backtest needs at least 105.`);
  const r = await replay(history, { ...config(agentId, minConfidence, startOf(equity)), warmupBars: Math.max(100, have - bars), onProgress });
  const out = summarise("backtest", agentId, r, history, now, startOf(equity));
  if (have - 100 < bars) out.notes.unshift(`Only ${have - 100} test bars were available (asked for ${bars}).`);
  const capped = candlePlan(agentId, periodStart(agentId, bars, now), now).filter((p) => p.count >= MAX_CANDLES).map((p) => p.tf);
  if (capped.length) out.notes.unshift(`Older bars had no ${capped.join(", ")} context (download limit).`);
  return out;
}

/** Processes only the candles that closed since the last update; decisions already recorded are never revised. */
export async function forwardTest(history: History, state: ForwardState, minConfidence: number, now = Date.now(), onProgress?: (d: number, t: number) => void): Promise<{ state: ForwardState; summary: TestSummary }> {
  const start = startOf(state.startEquity);
  const r = await replay(history, { ...config(state.agentId, minConfidence, start), forward: { after: state.lastProcessed, state: state.paper }, onProgress });
  let peak = state.peak, drawdownPct = state.drawdownPct;
  for (const [, eq] of r.curve) { peak = Math.max(peak, eq); drawdownPct = Math.max(drawdownPct, peak > 0 ? ((peak - eq) / peak) * 100 : 0); }
  const next: ForwardState = { ...state, lastProcessed: r.lastProcessed, paper: r.state, curve: thin([...state.curve, ...r.curve], 400), peak, drawdownPct, evaluations: state.evaluations + r.evaluations };
  const summary = summarise("forward", state.agentId, r, history, now, start);
  const exec = history[r.execTimeframe]!, first = exec.find((c) => c[0] + TF_SECONDS[r.execTimeframe] * 1000 > state.startedAt);
  Object.assign(summary, {
    from: state.startedAt, to: Math.max(state.startedAt, r.lastProcessed), evaluations: next.evaluations, drawdownPct,
    curve: thin(next.curve), equity: next.curve.at(-1)?.[1] ?? start, returnPct: ((next.curve.at(-1)?.[1] ?? start) / start - 1) * 100,
    buyAndHoldPct: first ? (exec.at(-1)![4] / first[1] - 1) * 100 : 0,
  });
  summary.notes.unshift(next.evaluations || next.paper?.positions.length ? "Forward test: only candles that closed after you started count." : `Waiting for the first ${r.execTimeframe} candle to close and the next one to fill on.`);
  return { state: next, summary };
}
