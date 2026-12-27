// Focus pairs gate: only Gold, GBP/USD and EUR/USD are scanned, listed and charted.
// Account, position and order routes are not filtered, so an older position on another pair can still be seen and closed.
import { TRADING_INSTRUMENTS, TRADING_SYMBOLS, normalizePair } from "./trade-desk/instruments.ts";

const ACCOUNT_PREFIXES = ["/api/portfolio", "/api/bitget", "/api/bybit", "/api/perp", "/api/execution", "/api/orders", "/api/auth", "/api/paper", "/api/trading-coach", "/api/wallets", "/api/chain", "/api/omnisignal/execute", "/api/omnisignal/manage"];
const BODY_PREFIXES = ["/api/omnisignal", "/api/alpha/", "/api/analysis"];
const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": "*" };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
const rejected = (symbol: string) => reply({ error: "symbol_not_enabled", symbol: symbol.slice(0, 32), allowedSymbols: TRADING_SYMBOLS }, 400);

export function focusCatalogue(url: URL): Response {
  const want = url.searchParams.get("market") || "all", venue = url.searchParams.get("venue") || "bitget";
  const listed = (want === "all" || want === "futures") && venue === "bitget";
  const symbols = listed ? TRADING_INSTRUMENTS.map(i => [i.symbol, i.symbol.slice(0, -4), "USDT", "futures", i.symbol === "XAUUSDT" ? "commodity" : "forex", "bitget", "USDT-FUTURES"]) : [];
  return reply({ provider: "bitget", venues: ["bitget"], markets: ["futures"], categories: ["USDT-FUTURES"], refreshEverySeconds: 60, refreshIntervalsSeconds: { bitget: 60 },
    count: symbols.length, generatedAt: new Date().toISOString(), sources: { futures: { host: "eti-focus-pairs", count: symbols.length, cached: false, stale: false } }, warnings: [], symbols });
}

/** Returns the response to send, a rewritten request (alias -> canonical symbol), or the request unchanged. */
export async function focusGate(request: Request): Promise<Response | Request> {
  const url = new URL(request.url), path = url.pathname;
  if (!path.startsWith("/api/") || ACCOUNT_PREFIXES.some(p => path === p || path.startsWith(p + "/"))) return request;
  if (request.method === "GET" && path === "/api/market/symbols") return focusCatalogue(url);
  let rewritten = false;
  for (const key of ["symbol", "symbols"]) {
    const raw = url.searchParams.get(key);
    if (!raw) continue;
    const out: string[] = [];
    for (const part of raw.split(",").map(s => s.trim()).filter(Boolean)) {
      const symbol = normalizePair(part);
      if (!symbol) return rejected(part);
      out.push(symbol);
    }
    if (path.startsWith("/api/market/") && out.join(",") !== raw) { url.searchParams.set(key, out.join(",")); rewritten = true; }
  }
  if (request.method === "POST" && BODY_PREFIXES.some(p => path.startsWith(p))) {
    const body: any = await request.clone().json().catch(() => null);
    if (path === "/api/alpha/scan" && body?.kind && body.kind !== "crypto" && !["investors", "filers"].includes(body.kind)) return reply({ error: "market_not_enabled", allowedSymbols: TRADING_SYMBOLS }, 400);
    for (const part of [body?.symbol, ...(Array.isArray(body?.symbols) ? body.symbols : [])]) if (typeof part === "string" && part && !normalizePair(part)) return rejected(part);
  }
  return rewritten ? new Request(url.toString(), request) : request;
}
