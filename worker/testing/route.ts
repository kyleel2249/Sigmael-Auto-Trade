// Routes for backtesting and forward testing. Read-only: public candles in, nothing traded or stored on the server.
import { createMarketFetcher, type Kline, type MarketEnv } from "../market.ts";
import { TRADING_SYMBOLS } from "../agents/portfolio-config.ts";
import { TESTING_CSS, TESTING_HTML, TESTING_JS } from "./page.ts";
import { TESTING_WORKER_JS } from "./bundle.generated.ts";

const GRANULARITY: Record<string, string> = { "1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m", "1h": "1H", "4h": "4H", "1d": "1D" };

const asset = (body: string, type: string) => new Response(body, { headers: { "content-type": type + "; charset=utf-8", "cache-control": "no-cache", "x-content-type-options": "nosniff" } });
const json = (body: unknown, status = 200, cache = "no-store") => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": cache, "x-content-type-options": "nosniff" } });

export async function candles(url: URL, env: MarketEnv, fetchImpl: typeof fetch = createMarketFetcher(env, fetch)): Promise<Response> {
  const symbol = url.searchParams.get("symbol") ?? "", granularity = GRANULARITY[url.searchParams.get("tf") ?? ""];
  const raw = url.searchParams.get("endTime"), endTime = raw === null ? null : Number(raw);
  if (!(TRADING_SYMBOLS as readonly string[]).includes(symbol) || !granularity || (endTime !== null && !(Number.isSafeInteger(endTime) && endTime > 0))) return json({ error: "invalid_parameters" }, 400);
  const path = endTime === null ? "candles?limit=1000" : "history-candles?limit=200&endTime=" + endTime;
  try {
    const res = await fetchImpl(`https://api.bitget.com/api/v2/mix/market/${path}&productType=USDT-FUTURES&symbol=${symbol}&granularity=${granularity}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    const body: any = await res.json().catch(() => null);
    if (!res.ok || body?.code !== "00000" || !Array.isArray(body.data)) return json({ error: "market_data_unavailable", upstreamStatus: res.status }, 502);
    const rows: Kline[] = body.data.map((r: any[]) => [0, 1, 2, 3, 4, 5].map((i) => Number(r[i])) as unknown as Kline)
      .filter((r: Kline) => r.every(Number.isFinite) && r[1] > 0 && r[3] > 0).sort((a: Kline, b: Kline) => a[0] - b[0]);
    return json({ rows }, 200, endTime === null ? "no-store" : "public, max-age=3600");
  } catch {
    return json({ error: "market_data_unavailable" }, 502);
  }
}

export async function handleTesting(request: Request, env: MarketEnv): Promise<Response | null> {
  const url = new URL(request.url), path = url.pathname;
  if (!["/testing", "/testing.js", "/testing.css", "/testing-worker.js", "/api/testing/candles"].includes(path)) return null;
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  if (path === "/testing") return asset(TESTING_HTML, "text/html");
  if (path === "/testing.js") return asset(TESTING_JS, "application/javascript");
  if (path === "/testing.css") return asset(TESTING_CSS, "text/css");
  if (path === "/testing-worker.js") return asset(TESTING_WORKER_JS, "application/javascript");
  return candles(url, env);
}
