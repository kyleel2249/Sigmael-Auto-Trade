/**
 * Defaults for the on-phone server. The application's own defaults name stocks (Yahoo) and Bybit, which this app
 * never contacts, so a request that names neither gets a Bitget contract. A venue or symbol the caller chose is kept.
 */
const ALIASES: Record<string, string> = { XAUUSD: "XAUUSDT", GBPUSD: "GBPUSDUSDT", EURUSD: "EURUSDUSDT" };
const DEFAULT_SYMBOL = "XAUUSDT";
/** These analysis routes fall back to a US stock when no symbol is given. */
const SYMBOL_ROUTES = /^\/api\/analysis\/(technical|mtf|fundamental|news|intelligence|calibrate|institutional|fvg|smc|orderflow|volume-profile|confluence|fvg-precision|liquidity-fvg)$/;
const VENUE_ROUTES = /^\/api\/(analysis|market|omnisignal)(\/|$)/;

export function devicePath(method: string, path: string): string {
  if (method !== "GET") return path;
  const url = new URL(path, "https://sigmael.device");
  if (!VENUE_ROUTES.test(url.pathname)) return path;
  const q = url.searchParams;
  if (url.pathname.startsWith("/api/analysis/")) {
    const symbol = (q.get("symbol") ?? "").toUpperCase().trim();
    if (ALIASES[symbol]) { q.set("symbol", ALIASES[symbol]); q.delete("assetClass"); q.delete("class"); }
    else if (!symbol && SYMBOL_ROUTES.test(url.pathname)) q.set("symbol", DEFAULT_SYMBOL);
  }
  if (!q.get("venue")) {
    q.set("venue", "bitget");
    if (!q.get("market")) q.set("market", "futures");
  }
  return url.pathname + url.search;
}

/** Pages on the phone may open connections only to the phone itself and Bitget's public stream. */
export const deviceCsp = (csp: string): string => csp
  .replace(/connect-src [^;]*/g, "connect-src 'self' wss://ws.bitget.com")
  .replace(/;?\s*upgrade-insecure-requests/g, "");
