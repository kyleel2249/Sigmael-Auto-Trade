/**
 * Measures what a score threshold actually does. Every directional candidate is recorded (taken or not),
 * later replayed against candles, and a threshold is recommended only when the recorded outcomes show
 * that skipping low scores earns more total R. Outcomes are candle replays, not exchange fills.
 */
import { evaluateDecision } from "./controls.ts";
import type { Kline } from "../market.ts";

export interface SignalRecord {
  id: string; at: string; symbol: string; interval: string; style: string; side: "BUY" | "SELL"; score: number;
  entry: number; stop: number; targets: number[]; taken: boolean; status: "open" | "win" | "loss" | "unfilled" | "expired"; r: number | null;
  /** R after assumed round-trip fees and slippage; thresholds are chosen on this when present. */
  netR?: number;
}
export const ASSUMED_COST_PCT = 0.25;
interface KV { get(k: string): Promise<string | null>; put(k: string, v: string, o?: { expirationTtl?: number }): Promise<void> }
export const LEDGER_KEY = "agent-signals:ledger";
const MAX_RECORDS = 1500, TTL = 60 * 60 * 24 * 180;
export const MIN_RESOLVED = 50, MIN_ABOVE_THRESHOLD = 30;

export async function readLedger(kv: KV): Promise<SignalRecord[]> {
  try { const v = JSON.parse((await kv.get(LEDGER_KEY)) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}
const write = (kv: KV, rows: SignalRecord[]) => kv.put(LEDGER_KEY, JSON.stringify(rows.slice(-MAX_RECORDS)), { expirationTtl: TTL });

/** One open record per symbol, style and side, so a setup that persists for many cycles is counted once. */
export async function recordSignal(kv: KV, rec: SignalRecord): Promise<void> {
  const rows = await readLedger(kv);
  const open = rows.find((r) => r.status === "open" && r.symbol === rec.symbol && r.style === rec.style && r.side === rec.side);
  if (open) { if (rec.taken && !open.taken) { Object.assign(open, rec); await write(kv, rows); } return; }
  rows.push(rec);
  await write(kv, rows);
}

export async function resolveSignals(kv: KV, load: (symbol: string, interval: string) => Promise<Kline[]>): Promise<number> {
  const rows = await readLedger(kv), series = new Map<string, Kline[] | null>();
  let resolved = 0;
  for (const rec of rows) {
    if (rec.status !== "open") continue;
    const key = rec.symbol + "|" + rec.interval;
    if (!series.has(key)) { try { series.set(key, await load(rec.symbol, rec.interval)); } catch { series.set(key, null); } }
    const candles = series.get(key);
    if (!candles?.length) continue;
    if (candles[0][0] > Date.parse(rec.at)) { rec.status = "expired"; resolved++; continue; }
    const o = evaluateDecision({ schema: "eti.agent.decision/1", id: rec.id, at: rec.at, symbol: rec.symbol, interval: rec.interval, action: rec.side, confidence: rec.score, entry: rec.entry, stop: rec.stop, targets: rec.targets, riskDecision: null, stances: {}, disputes: 0, vetoedBy: null }, candles);
    if (o.status === "win" || o.status === "loss") { rec.status = o.status; rec.r = o.rMultiple; resolved++;
      if (typeof o.rMultiple === "number") rec.netR = Math.round((o.rMultiple - (rec.entry * ASSUMED_COST_PCT / 100) / Math.abs(rec.entry - rec.stop)) * 1000) / 1000; }
    else if (o.status === "unfilled" && o.candlesObserved >= 48) { rec.status = "unfilled"; resolved++; }
  }
  if (resolved) await write(kv, rows);
  return resolved;
}

export interface ThresholdRow { threshold: number; trades: number; winRate: number | null; avgR: number | null; totalR: number }
export function thresholdReport(rows: SignalRecord[]) {
  const done = rows.filter((r) => (r.status === "win" || r.status === "loss") && typeof r.r === "number");
  const table: ThresholdRow[] = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8].map((threshold) => {
    const set = done.filter((r) => r.score >= threshold), totalR = set.reduce((s, r) => s + (r.netR ?? (r.r as number)), 0);
    return { threshold, trades: set.length, winRate: set.length ? set.filter((r) => r.status === "win").length / set.length : null, avgR: set.length ? totalR / set.length : null, totalR: Math.round(totalR * 100) / 100 };
  });
  let best = table[0];
  if (done.length >= MIN_RESOLVED) for (const row of table) if (row.trades >= MIN_ABOVE_THRESHOLD && row.totalR > best.totalR) best = row;
  return {
    recorded: rows.length, open: rows.filter((r) => r.status === "open").length, resolved: done.length, minResolved: MIN_RESOLVED,
    recommendedThreshold: best.threshold, sufficientSample: done.length >= MIN_RESOLVED, table,
    notes: ["Threshold 0 (no filtering) applies until the sample is large enough and a higher value earns more total R.", `Outcomes are candle replays (stop first, 2R target, less an assumed ${ASSUMED_COST_PCT}% for fees and slippage, no funding), not exchange fills.`, "A threshold chosen on past signals can overfit; review this table before relying on it."],
  };
}

/** Phone-supplied history: keeps only well-formed rows, newest last. */
export function parseLedger(value: unknown, max = 600): SignalRecord[] {
  if (!Array.isArray(value)) return [];
  const text = (v: unknown) => typeof v === "string" && v.length <= 80, num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  return value.filter((r: any) => r && text(r.id) && text(r.at) && text(r.symbol) && text(r.interval) && text(r.style) && (r.side === "BUY" || r.side === "SELL")
    && num(r.score) && num(r.entry) && num(r.stop) && Array.isArray(r.targets) && r.targets.length <= 5 && r.targets.every(num) && typeof r.taken === "boolean"
    && ["open", "win", "loss", "unfilled", "expired"].includes(r.status) && (r.r === null || num(r.r)) && (r.netR === undefined || num(r.netR))).slice(-max) as SignalRecord[];
}
