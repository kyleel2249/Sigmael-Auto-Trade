// Bitget USDT-futures 15m candles for the Oracle and Meridian analysts. Public market data, no key.
// The route keeps its /api/analysts/spot name and reply shape so installed app versions keep working.
import { createMarketFetcher, getMarketData, type Kline, type MarketEnv } from "../market.ts";

const SYMBOLS = ["XAUUSDT", "GBPUSDUSDT", "EURUSDUSDT"];
const TTL_MS = 60_000;

export type SpotBar = [number, number, number, number, number];
export interface SpotReply { bars: Record<string, SpotBar[]>; errors: Record<string, string> }

let cached: { at: number; value: Promise<SpotReply> } | null = null;

async function load(env: MarketEnv, fetcher: typeof fetch): Promise<SpotReply> {
  const out: SpotReply = { bars: {}, errors: {} }, marketFetch = createMarketFetcher(env, fetcher);
  await Promise.all(SYMBOLS.map(async (symbol) => {
    try {
      const r = await getMarketData("klines", { symbol, interval: "15m", limit: 96 }, ["bitget_mix"], marketFetch);
      out.bars[symbol] = (r.data as Kline[]).map((k): SpotBar => [k[0], k[1], k[2], k[3], k[4]]);
    } catch { out.errors[symbol] = "Bitget candles are unavailable"; }
  }));
  return out;
}

export function spotCandles(env: MarketEnv, fetcher: typeof fetch = fetch, now = Date.now()): Promise<SpotReply> {
  // Failures are cached too, so a rate limit is not hammered.
  if (!cached || now - cached.at >= TTL_MS) cached = { at: now, value: load(env, fetcher) };
  return cached.value;
}

export function resetSpotCache(): void { cached = null; }
