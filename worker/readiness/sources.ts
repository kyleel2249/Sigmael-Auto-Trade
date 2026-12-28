// Price-data sources for markets outside the crypto set. Read-only; ETI never fabricates quotes or candles.
//   * US equities/ETFs: Alpaca Market Data v2 (uses the existing ALPACA_API_KEY / ALPACA_SECRET_KEY Worker secrets, IEX feed).
//   * Forex and gold: Bitget USDT-futures public data. No key and no other provider.
import { createMarketFetcher, getMarketData, validateKlines, type Kline, type MarketEnv, type Ticker } from "../market.ts";
import type { Timeframe } from "../algo/timeframes.ts";

export interface SourceEnv extends MarketEnv { ALPACA_API_KEY?: string; ALPACA_SECRET_KEY?: string }
export interface Quote { bid: number; ask: number; time: number | null }
export interface PriceSource { name: string; candles(symbol: string, tf: Timeframe, limit: number): Promise<Kline[]>; quote(symbol: string): Promise<Quote | null> }
type FetchLike = typeof fetch;

const num = (v: unknown): number => { const n = typeof v === "string" ? Number(v) : (v as number); if (typeof n !== "number" || !Number.isFinite(n)) throw new Error("non-numeric value in provider payload"); return n; };
const toMs = (v: unknown): number => {
  if (typeof v === "number") return v > 1e12 ? v : v * 1000;
  if (typeof v === "string") { if (/^\d+$/.test(v)) return toMs(Number(v)); const t = Date.parse(v); if (Number.isFinite(t)) return t; }
  throw new Error("unrecognised timestamp in provider payload");
};
async function getJson(f: FetchLike, url: string, headers: Record<string, string>): Promise<unknown> {
  const res = await f(url, { headers: { accept: "application/json", ...headers }, signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text(); if (text.length > 5_000_000) throw new Error("response too large");
  return JSON.parse(text);
}

// ---------------------------------------------------------------- Alpaca (US stocks / ETFs)
const ALPACA_TF: Record<string, string> = { "1m": "1Min", "5m": "5Min", "15m": "15Min", "30m": "30Min", "1h": "1Hour", "4h": "4Hour", "1d": "1Day", "1w": "1Week" };
export const US_SYMBOL_RE = /^[A-Z]{1,5}(\.[A-Z])?$/;
export function alpacaSource(env: SourceEnv, f: FetchLike = fetch, now = Date.now()): PriceSource | null {
  if (!env.ALPACA_API_KEY || !env.ALPACA_SECRET_KEY) return null;
  const headers = { "APCA-API-KEY-ID": env.ALPACA_API_KEY, "APCA-API-SECRET-KEY": env.ALPACA_SECRET_KEY }, host = "https://data.alpaca.markets";
  return {
    name: "alpaca-iex",
    async candles(symbol, tf, limit) {
      if (!US_SYMBOL_RE.test(symbol) || !ALPACA_TF[tf]) throw new Error("unsupported symbol or timeframe");
      // sort=desc with a distant start returns the NEWEST `limit` bars regardless of how many are market hours.
      const q = new URLSearchParams({ timeframe: ALPACA_TF[tf], start: new Date(now - 800 * 86_400_000).toISOString(), limit: String(limit), sort: "desc", adjustment: "raw", feed: "iex" });
      const j = await getJson(f, `${host}/v2/stocks/${encodeURIComponent(symbol)}/bars?${q}`, headers) as { bars?: { t: string; o: number; h: number; l: number; c: number; v: number }[] | null };
      if (!Array.isArray(j.bars) || !j.bars.length) throw new Error("no bars returned");
      return validateKlines(j.bars.map(b => [toMs(b.t), num(b.o), num(b.h), num(b.l), num(b.c), num(b.v)] as Kline), limit);
    },
    async quote(symbol) {
      const j = await getJson(f, `${host}/v2/stocks/${encodeURIComponent(symbol)}/quotes/latest?feed=iex`, headers) as { quote?: { bp: number; ap: number; t: string } };
      const q = j.quote; if (!q) return null;
      const bid = num(q.bp), ask = num(q.ap); return bid > 0 && ask > 0 ? { bid, ask, time: toMs(q.t) } : null;
    },
  };
}

// ---------------------------------------------------------------- forex and gold (Bitget)
/** Bitget contract that prices each pair. Pairs without one are refused, never substituted. */
export const BITGET_FX_CONTRACTS: Readonly<Record<string, string>> = Object.freeze({ XAUUSD: "XAUUSDT", GBPUSD: "GBPUSDUSDT", EURUSD: "EURUSDUSDT" });
export function fxSource(env: SourceEnv, f: FetchLike = fetch): PriceSource {
  const contract = (symbol: string) => { const c = BITGET_FX_CONTRACTS[symbol]; if (!c) throw new Error("no Bitget contract for " + symbol); return c; };
  return {
    name: "bitget-usdt-futures",
    async candles(symbol, tf, limit) { return (await getMarketData("klines", { symbol: contract(symbol), interval: tf, limit }, ["bitget_mix"], createMarketFetcher(env, f))).data as Kline[]; },
    async quote(symbol) {
      const t = (await getMarketData("ticker", { symbol: contract(symbol), interval: "1m", limit: 1 }, ["bitget_mix"], createMarketFetcher(env, f))).data as Ticker;
      const bid = t.bidPrice ?? 0, ask = t.askPrice ?? 0;
      return bid > 0 && ask > 0 ? { bid, ask, time: t.timestamp ?? null } : null;
    },
  };
}
export function sourceFor(market: "forex" | "equities", env: SourceEnv, f: FetchLike = fetch, now = Date.now()): PriceSource | null {
  return market === "equities" ? alpacaSource(env, f, now) : fxSource(env, f);
}
