/** Order, fill, closure and P/L record for ONE mode. A combined report is two of these, never a sum of demo and live money. */
import type { Trade } from "../trade-desk/history.ts";
import type { LedgerRow, Mode } from "./ledger.ts";

/** The exchange's own row replaces the app's row for the same order. */
export function unique(rows: LedgerRow[]): LedgerRow[] {
  const exchange = new Set(rows.filter((r) => r.source === "bitget_demo_exchange" && r.kind === "order").flatMap((r) => [r.clientOrderId, r.brokerOrderId]).filter(Boolean));
  return rows.filter((r) => !(r.kind === "order" && r.source === "bitget_demo" && (exchange.has(r.clientOrderId) || exchange.has(r.brokerOrderId))));
}

export function summarise(rows: LedgerRow[], trades: Trade[]) {
  const orders = unique(rows).filter((r) => r.kind === "order"), known = trades.filter((t) => t.net !== null);
  const by: Record<string, number> = {};
  for (const o of orders) by[o.status ?? "unknown"] = (by[o.status ?? "unknown"] ?? 0) + 1;
  return { orders: orders.length, byStatus: by, fills: rows.filter((r) => r.kind === "fill").length, partialFills: by.partially_filled ?? 0, cancellations: by.cancelled ?? 0,
    closures: trades.length, netPnl: known.length ? known.reduce((s, t) => s + t.net!, 0) : null, withoutPnl: trades.length - known.length };
}

const when = (t: number) => new Date(t).toISOString().replace("T", " ").slice(0, 19) + " UTC";
const v = (x: unknown) => (x === null || x === undefined ? "not recorded" : String(x));

export function recordsBody(mode: Mode, rows: LedgerRow[], trades: Trade[]): string {
  const s = summarise(rows, trades), orders = unique(rows).filter((r) => r.kind === "order"), fills = rows.filter((r) => r.kind === "fill");
  const list = (title: string, lines: string[]) => ["", title + (lines.length > 500 ? ` (newest 500 of ${lines.length})` : ""), ...(lines.length ? lines.slice(0, 500) : ["None recorded."])];
  return [`${mode.toUpperCase()} execution record`,
    `Orders ${s.orders} | fills ${s.fills} | partially filled ${s.partialFills} | cancelled ${s.cancellations} | closures ${s.closures} | net P/L ${s.netPnl === null ? "not recorded" : s.netPnl.toFixed(4)}`,
    ...list("Orders", orders.map((o) => `${when(o.at)} | ${o.venue} | ${o.symbol} ${v(o.side)} | ${v(o.status)} | qty ${v(o.qty)} filled ${v(o.filled)} at ${v(o.price)} | ${o.agent} | ref ${o.clientOrderId ?? o.brokerOrderId}`)),
    ...list("Fills", fills.map((f) => `${when(f.at)} | ${f.venue} | ${f.symbol} ${v(f.side)} ${v(f.qty)} at ${v(f.price)} | fee ${v(f.fee)}`)),
    ...list("Closures and P/L", trades.map((t) => `${when(t.closedAt)} | ${t.venue} | ${t.symbol} ${v(t.side)} | entry ${v(t.entry)} exit ${v(t.exit)} size ${v(t.qty)} | net ${t.net === null ? "not recorded" : t.net.toFixed(4)} | ${t.agent}`)),
  ].join("\n");
}
