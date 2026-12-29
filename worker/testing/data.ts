// Downloads the candle history a test needs, paging backwards through /api/testing/candles.
import type { Kline } from "../market.ts";
import type { History } from "../algo/replay.ts";
import type { Timeframe } from "../algo/timeframes.ts";

export type Page = (symbol: string, tf: string, endTime: number | null) => Promise<Kline[]>;

async function series(page: Page, symbol: string, tf: string, count: number, pauseMs: number): Promise<Kline[]> {
  const rows = new Map<number, Kline>();
  let endTime: number | null = null;
  while (rows.size < count) {
    const batch: Kline[] = await page(symbol, tf, endTime);
    let oldest: number = endTime ?? Infinity;
    for (const r of batch) { rows.set(r[0], r); oldest = Math.min(oldest, r[0]); }
    if (!batch.length || oldest === endTime || !Number.isFinite(oldest)) break; // no older data
    endTime = oldest;
    if (rows.size < count) await new Promise((r) => setTimeout(r, pauseMs)); // stay inside the exchange rate limit
  }
  return [...rows.values()].sort((a, b) => a[0] - b[0]).slice(-count);
}

/** Monday-aligned weekly candles from daily ones, as the live feed builds them. */
export function weekly(days: Kline[]): Kline[] {
  const weeks = new Map<number, Kline>();
  for (const r of days) {
    const d = new Date(r[0]), key = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    const w = weeks.get(key);
    if (!w) weeks.set(key, [key, r[1], r[2], r[3], r[4], r[5]]);
    else { w[2] = Math.max(w[2], r[2]); w[3] = Math.min(w[3], r[3]); w[4] = r[4]; w[5] += r[5]; }
  }
  return [...weeks.values()].sort((a, b) => a[0] - b[0]);
}

export async function loadHistory(page: Page, symbol: string, plan: { tf: Timeframe; count: number }[], now: number, progress?: (tf: string) => void, pauseMs = 120): Promise<History> {
  const history: History = {};
  const closed = (rows: Kline[], ms: number) => rows.filter((r) => r[0] + ms <= now);
  const MS: Record<string, number> = { "1m": 6e4, "5m": 3e5, "15m": 9e5, "30m": 18e5, "1h": 36e5, "4h": 144e5, "1d": 864e5, "1w": 6048e5 };
  for (const { tf, count } of plan) {
    progress?.(tf);
    const rows = tf === "1w" ? weekly(await series(page, symbol, "1d", Math.min(count * 7, 2_100), pauseMs)) : await series(page, symbol, tf, count, pauseMs);
    history[tf] = closed(rows, MS[tf]);
  }
  return history;
}
