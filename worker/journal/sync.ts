/**
 * ETI AUTONOMOUS TRADE JOURNAL: backfill/sync. Idempotent: every entry has a deterministic id, so re-running never duplicates and
 * anything a live hook missed is picked up here. It only READS the ledger and execution records and APPENDS journal entries.
 */
import { modeOf, readRows } from "../records/ledger.ts";
import type { KVL } from "../portfolio/store.ts";
import type { Environment, Ledger } from "../portfolio/ledger.ts";
import { openJournal, sha256, type JournalEnv, type JournalStore, type NewEntry } from "./store.ts";
import { fromExecutionRecord, fromRejection, idForRejection } from "./record.ts";
import { getMarketData, providerOrder, type Kline } from "../market.ts";

export type SyncEnv = JournalEnv & { [k: string]: any };
export interface SyncResult { ok: boolean; added: number; scanned: number; byKind: Record<string, number>; errors: string[]; predictionsEvaluated: number; at: number }

const MAX_NEW_PER_RUN = 400;

async function listAll(kv: KVL, prefix: string, cap = 2000): Promise<string[]> {
  const keys: string[] = []; let cursor: string | undefined;
  for (let i = 0; i < 20 && keys.length < cap; i++) { const r = await kv.list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) }); keys.push(...r.keys.map(k => k.name)); if (r.list_complete !== false || !r.cursor) break; cursor = r.cursor; }
  return keys.slice(0, cap);
}

export async function syncJournal(env: SyncEnv, now = Date.now(), opts: { evaluate?: boolean; fetchImpl?: typeof fetch } = {}): Promise<SyncResult> {
  const res: SyncResult = { ok: true, added: 0, scanned: 0, byKind: {}, errors: [], predictionsEvaluated: 0, at: now }, st = openJournal(env);
  if (!st) return { ...res, ok: false, errors: ["journal_storage_not_configured"] };
  const put = async (n: NewEntry) => { res.scanned++; if (res.added >= MAX_NEW_PER_RUN) return; const r = await st.append(n, now); if (r.created) { res.added++; res.byKind[n.kind] = (res.byKind[n.kind] ?? 0) + 1; } };
  const guarded = async (label: string, f: () => Promise<void>) => { try { await f(); } catch (e) { res.ok = false; res.errors.push(label + ": " + (e instanceof Error ? e.message : "failed")); } };

  const kv = env.ETI_EXECUTION_LOG as KVL | undefined;
  if (kv) {
    await guarded("rejections", async () => { for (const key of await listAll(kv, "reject:")) { if (res.added >= MAX_NEW_PER_RUN) break; if (await st.get(idForRejection(key))) { res.scanned++; continue; } const raw = await kv.get(key); if (!raw) continue; let rec: any; try { rec = JSON.parse(raw); } catch { continue; } await put(fromRejection(key, rec)); } });
    await guarded("order_records", async () => { for (const prefix of ["order:", "exec:paper:rec:", "exec:live:rec:", "exec:bitget-demo:rec:"]) for (const key of await listAll(kv, prefix)) { if (res.added >= MAX_NEW_PER_RUN) break; const raw = await kv.get(key); if (!raw) continue; let rec: any; try { rec = JSON.parse(raw); } catch { continue; } if (!rec?.clientOrderId) continue;
      // Only an order that reached a venue is "submitted"; the environment comes from the record's own mode.
      if (["broker_rejected", "rejected", "unknown", "unconfirmed", "sending", "cancel_rejected", "cancelled", "expired"].includes(rec.outcome) || rec.action === "cancel") continue;
      const mode = modeOf(rec); await put(fromExecutionRecord({ ...rec, executedAt: rec.executedAt ?? rec.at, environment: rec.environment ?? (mode === "live" ? "live" : mode === "demo" ? "bitget_demo" : null) })); } });
    await guarded("paper_engine", async () => {
      const raw = await kv.get("eti:paper:state"); if (!raw) return; const s = JSON.parse(raw);
      for (const t of Array.isArray(s?.closed) ? s.closed : []) {
        if (!t?.id || typeof t.pnl !== "number") continue;
        await put({ id: "pe:close:" + t.id, at: Number(t.closedAt) || now, kind: "trade_closed", tradeId: "pe-" + t.id, symbol: t.symbol ?? null, environment: "internal_paper", source: "eti_auto", actor: "paper_engine",
          data: { entryAt: t.openedAt ?? null, exitAt: t.closedAt ?? null, holdingMs: t.openedAt && t.closedAt ? t.closedAt - t.openedAt : null, gross: null, fees: typeof t.fees === "number" ? t.fees : null, net: t.pnl, unknownFees: 0, slippageCost: typeof t.slippage === "number" ? t.slippage : null,
            strategy: t.engine ?? null, riskAmount: typeof t.riskAmount === "number" ? t.riskAmount : null, confidence: t.confidence ?? null, result: t.pnl > 0 ? "win" : t.pnl < 0 ? "loss" : "breakeven", via: "paper_engine" } });
      }
    });
  }
  // Demo and live closures and cancellations kept in the permanent ledger (the paper book is journaled above).
  for (const mode of ["demo", "live"] as const) await guarded("saved:" + mode, async () => {
    for (const r of await readRows(env, mode)) {
      if (r.source === "paper" || r.source === "testnet") continue;
      const environment = mode === "live" ? "live" : "bitget_demo", common = { symbol: r.symbol, environment, source: "eti_auto" as const, actor: r.agentId ?? "eti" };
      if (r.kind === "closure") await put({ ...common, id: `saved:${mode}:close:${r.uid}`, at: r.at, kind: "trade_closed", tradeId: r.clientOrderId ?? r.uid, data: { entryAt: r.openedAt, exitAt: r.at, holdingMs: r.openedAt ? r.at - r.openedAt : null, entryPrice: r.entry, exitPrice: r.price, qty: r.qty, gross: r.gross, fees: r.fee, net: r.net, unknownFees: r.fee === null ? 1 : 0, strategy: r.strategy, result: r.net === null ? null : r.net > 0 ? "win" : r.net < 0 ? "loss" : "breakeven", via: r.source } });
      else if (r.kind === "order" && (r.status === "cancelled" || r.status === "expired")) await put({ ...common, id: `saved:${mode}:${r.status}:${r.uid}`, at: r.at, kind: r.status === "cancelled" ? "order_cancelled" : "order_expired", tradeId: r.clientOrderId ?? r.uid, data: { reason: r.reason, via: r.source } });
    }
  });
  if (opts.evaluate !== false) await guarded("predictions", async () => { res.predictionsEvaluated = await evaluatePredictions(env, st, now, opts.fetchImpl); });
  await st.setMeta("lastSync", { at: now, added: res.added, ok: res.ok });
  return res;
}

/**
 * Judge each BUY/SELL analysis against what the market then did (1h candles). Misses are recorded exactly like hits.
 * hit = first target reached before the stop; miss = stop reached first, or horizon passed without the target; ambiguous candle = stop first (conservative).
 */
export function judge(a: { decision: string; entryZone: [number, number] | null; stop: number | null; targets: (number | null)[]; referencePrice: number | null }, bars: Kline[]): { outcome: "hit" | "miss" | "inconclusive"; reason: string } {
  const long = String(a.decision).toUpperCase() === "BUY", tp = a.targets.find(t => typeof t === "number") as number | undefined;
  if (!bars.length) return { outcome: "inconclusive", reason: "no market data available for the period" };
  if (tp === undefined || a.stop == null) return { outcome: "inconclusive", reason: "analysis had no stop or target to judge against" };
  for (const k of bars) {
    const hi = k[2], lo = k[3], stopHit = long ? lo <= a.stop : hi >= a.stop, tpHit = long ? hi >= tp : lo <= tp;
    if (stopHit) return { outcome: "miss", reason: tpHit ? "stop and target in the same candle: counted as stop first" : "stop reached before the target" };
    if (tpHit) return { outcome: "hit", reason: "first target reached before the stop" };
  }
  return { outcome: "miss", reason: "neither level reached within the horizon" };
}
async function evaluatePredictions(env: SyncEnv, st: JournalStore, now: number, fetchImpl?: typeof fetch): Promise<number> {
  const { entries } = await st.all(), done = new Set(entries.filter(e => e.kind === "prediction_evaluated").map(e => String((e.data as any).analysisId)));
  const due = entries.filter(e => e.kind === "analysis" && ["BUY", "SELL"].includes(String((e.data as any).decision).toUpperCase()) && !done.has(e.id) && now - e.at >= ((e.data as any).horizonMs ?? 6 * 3600_000)).slice(0, 25);
  let n = 0;
  for (const a of due) {
    const d: any = a.data, horizon = d.horizonMs ?? 6 * 3600_000; let bars: Kline[] = [];
    try { const r = await getMarketData("klines", { symbol: a.symbol!, interval: "1h", limit: 200 }, providerOrder(env as any, null)); bars = (r.data as Kline[]).filter(k => k[0] >= a.at - 3600_000 && k[0] <= a.at + horizon); } catch { bars = []; }
    const j = judge({ decision: d.decision, entryZone: d.entryZone ?? null, stop: d.stop ?? null, targets: d.targets ?? [], referencePrice: d.referencePrice ?? null }, bars);
    if (j.outcome === "inconclusive" && bars.length === 0 && now - a.at < horizon + 24 * 3600_000 && !(d.stop == null)) continue; // data may arrive later; retry next run
    const r = await st.append({ id: "eval:" + a.id, at: now, kind: "prediction_evaluated", tradeId: a.tradeId, symbol: a.symbol, environment: a.environment, source: "derived", actor: "eti_evaluator", data: { analysisId: a.id, outcome: j.outcome, reason: j.reason, barsUsed: bars.length, horizonMs: horizon } }, now);
    if (r.created) n++;
  }
  return n;
}

/** Cron entry point: never throws. */
export const SYNC_INTERVAL_MS = 5 * 60_000;
export async function runJournalCycle(env: SyncEnv, now = Date.now()): Promise<SyncResult | null> {
  try { const st = openJournal(env); if (!st) return null; const last = await st.meta<{ at?: number } | null>("lastSync", null); if (last?.at && now - last.at < SYNC_INTERVAL_MS) return null; return await syncJournal(env, now); } catch (e) { console.error(JSON.stringify({ level: "error", event: "journal_cycle_failed", error: e instanceof Error ? e.message : "unknown" })); return null; }
}
