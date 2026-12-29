/**
 * Profit-only closing. A live position may be closed by this app only when the estimate after every charge is a profit:
 * entry and exit fees, slippage, a funding allowance (tpslConfig costPct), the funding already accrued on the position
 * and a minimum profit on top. When a position cannot be read, nothing is closed.
 *
 * This is an estimate made before a market order, so a fast market can still fill worse. It does not govern closes made
 * on the exchange itself, or liquidation.
 */
import { tpslConfig, tpslFloor, type Side } from "./tpsl.ts";

export const PROFIT_ONLY = "close_not_profitable";
const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/**
 * Entry price moved against the trade by the funding accrued per unit. The sign convention differs between Bitget
 * account types, so the amount is always treated as a cost.
 */
export function chargedEntry(position: any): number {
  const entry = n(position?.openPriceAvg), size = n(position?.total), side = sideOf(position);
  const funding = Math.abs(n(position?.totalFee ?? position?.totalFundingFee));
  return entry > 0 && size > 0 ? entry + (side === "long" ? 1 : -1) * (funding / size) : entry;
}

export const sideOf = (position: any): Side => (String(position?.holdSide).toLowerCase() === "short" ? "short" : "long");

/** Why closing at `mark` would not leave a net profit, or null when it would. */
export function lossRefusal(symbol: string, entry: number, mark: number, side: Side, env: any = {}): string | null {
  if (!(entry > 0) || !(mark > 0)) return `${symbol} could not be priced, so nothing was closed.`;
  const floor = tpslFloor(entry, side, tpslConfig(env));
  if ((mark - floor) * (side === "long" ? 1 : -1) >= 0) return null;
  return `${symbol} ${side} is not in net profit after fees and charges, so it was not closed. It needs a price of ${+floor.toPrecision(8)} or better (now ${+mark.toPrecision(8)}).`;
}

/** Every position an order would close must pass. `positions` are Bitget's own rows. */
export function positionsRefusal(symbol: string, positions: any[], holdSide: string | undefined, env: any = {}): string | null {
  const held = positions.filter((p) => String(p.symbol) === symbol && n(p.total) > 0 && (!holdSide || sideOf(p) === holdSide));
  if (!held.length) return `No open ${symbol} position was reported, so nothing was closed.`;
  for (const p of held) {
    const refusal = lossRefusal(symbol, chargedEntry(p), n(p.markPrice), sideOf(p), env);
    if (refusal) return refusal;
  }
  return null;
}
