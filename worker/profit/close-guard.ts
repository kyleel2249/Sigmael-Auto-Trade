/** Why closing at `mark` would not leave a net profit, or null when it would. For venues closed at market. */
export function lossRefusal(symbol: string, entry: number, mark: number, side: Side, env: any = {}): string | null {
  if (!(entry > 0) || !(mark > 0)) return `${symbol} could not be priced, so it was not closed.`;
  const floor = tpslFloor(entry, side, tpslConfig(env));
  return (mark - floor) * (side === "long" ? 1 : -1) >= 0 ? null : `${symbol} held: not yet in net profit. Closes at ${+floor.toPrecision(8)} or better.`;
}

/** A futures close is sent only as a limit IOC at breakeven plus charges, funding and minimum profit, or better. */
import { getPositions } from "../bitget/api.ts";
import { tpslConfig, tpslFloor, type Side } from "../trade-desk/tpsl.ts";

/** The price a futures position closes at or beyond: breakeven, charges, minimum profit and accrued funding. */
export function closeFloor(position: any, side: Side, env: any = {}): number | null {
  const entry = Number(position.openPriceAvg), size = Number(position.total ?? position.size);
  if (!(entry > 0) || !(size > 0)) return null;
  return tpslFloor(entry, side, tpslConfig(env)) + ((side === "long" ? 1 : -1) * Math.abs(Number(position.totalFundingFee ?? position.totalFee) || 0)) / size;
}

export type ProfitClose = { ok: true; price: string } | { ok: false; message: string };
const rows = (v: any): any[] => (Array.isArray(v) ? v : Array.isArray(v?.list) ? v.list : []);

export async function profitClose(env: any, order: { symbol: string; market: string; side: string; tradeSide: string }, deps: { fetchImpl?: typeof fetch; now?: () => number } = {}): Promise<ProfitClose> {
  try {
    const held = rows(await getPositions(env, order.market as any, deps)).filter((p) => p.symbol === order.symbol && Number(p.total ?? p.size) > 0);
    // With both sides open (hedge mode), tradeSide=close names the position side: buy is the long.
    const wanted = (order.side === "buy") === (order.tradeSide === "close") ? "long" : "short";
    const p = held.length === 1 ? held[0] : held.find((x) => String(x.holdSide ?? x.posSide).toLowerCase() === wanted);
    if (!p) return { ok: false, message: "No matching open position." };
    const side: Side = String(p.holdSide ?? p.posSide).toLowerCase() === "short" ? "short" : "long";
    const d = side === "long" ? 1 : -1, entry = Number(p.openPriceAvg), size = Number(p.total ?? p.size), mark = Number(p.markPrice);
    if (!(entry > 0) || !(size > 0) || !(mark > 0)) return { ok: false, message: "Position data incomplete; not closed." };
    const floor = closeFloor(p, side, env)!;
    const res = await (deps.fetchImpl ?? fetch)("https://api.bitget.com/api/v2/mix/market/contracts?productType=" + order.market + "&symbol=" + order.symbol, { signal: AbortSignal.timeout(8000) });
    const contract = ((await res.json()) as any)?.data?.[0];
    if (!contract) return { ok: false, message: "Contract rules unavailable; not closed." };
    const places = Math.max(0, Math.min(12, Number(contract.pricePlace) || 0)), step = (Number(contract.priceEndStep) || 1) / 10 ** places;
    const price = ((d > 0 ? Math.ceil(floor / step - 1e-9) : Math.floor(floor / step + 1e-9)) * step).toFixed(places);
    if ((mark - Number(price)) * d < 0) return { ok: false, message: order.symbol + " held: not yet in net profit. Closes at " + price + " or better." };
    return { ok: true, price };
  } catch (e) {
    return { ok: false, message: "Profit check failed; not closed: " + (e instanceof Error ? e.message : "unavailable") };
  }
}
