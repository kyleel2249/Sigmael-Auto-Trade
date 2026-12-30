/**
 * Demo reconciliation against the Bitget DEMO account (never the live one). Exchange rows are stored in demo mode only.
 * Simulated fills never reached an exchange, so they are counted separately and are not reported as missing.
 */
import { bitgetCreds, bitgetGetSigned } from "../bitget/api.ts";
import { closureRow, ledgerDb, num, readRows, row, saveRows, type LedgerRow, type Status } from "./ledger.ts";

export const EXCHANGE = "bitget_demo_exchange";
const VENUE = "Bitget Demo";
export interface Payload { positions?: any[]; orders?: any[]; fills?: any[] }
const LAST = "records:reconcile:demo";

const orderStatus = (s: unknown, filled: number): Status => {
  const x = String(s ?? "").toLowerCase();
  if (/partial/.test(x)) return /cancel/.test(x) ? "cancelled" : "partially_filled";
  if (/cancel/.test(x)) return "cancelled";
  if (/fill/.test(x)) return "filled";
  if (/reject/.test(x)) return "rejected";
  if (/live|new|init|open/.test(x)) return filled > 0 ? "partially_filled" : "open";
  return "unknown";
};

export function exchangeRows(data: Payload): LedgerRow[] {
  const out: LedgerRow[] = [], base = { mode: "demo" as const, source: EXCHANGE, venue: VENUE };
  for (const o of data.orders ?? []) {
    const id = String(o?.orderId ?? ""), at = num(o?.uTime ?? o?.cTime);
    if (!id || at === null) continue;
    const filled = num(o.baseVolume ?? o.filledQty ?? o.cumExecQty) ?? 0;
    out.push(row({ ...base, kind: "order", uid: id, at, symbol: o.symbol, side: o.side, status: orderStatus(o.status ?? o.state ?? o.orderStatus, filled), qty: num(o.size ?? o.qty), filled, price: num(o.priceAvg) || num(o.price), fee: num(o.fee), brokerOrderId: id, clientOrderId: o.clientOid || null }));
  }
  for (const f of data.fills ?? []) {
    const id = String(f?.tradeId ?? f?.execId ?? ""), at = num(f?.cTime ?? f?.createdTime);
    if (!id || at === null) continue;
    out.push(row({ ...base, kind: "fill", uid: id, at, symbol: f.symbol, side: f.side, qty: num(f.baseVolume ?? f.execQty ?? f.size), price: num(f.price ?? f.execPrice), brokerOrderId: f.orderId ? String(f.orderId) : null,
      fee: Array.isArray(f.feeDetail) ? Math.abs(f.feeDetail.reduce((s: number, d: any) => s + (num(d.totalFee ?? d.fee) ?? 0), 0)) : null }));
  }
  for (const h of data.positions ?? []) {
    const id = String(h?.positionId ?? ""), closedAt = num(h?.utime ?? h?.uTime);
    if (!id || closedAt === null) continue;
    const open = num(h.openFee), close = num(h.closeFee);
    out.push(closureRow("demo", EXCHANGE, VENUE, { ref: "bitget-demo:" + id, symbol: h.symbol, side: h.holdSide === "short" ? "sell" : "buy", entry: h.openAvgPrice, exit: h.closeAvgPrice, qty: h.closeTotalPos, openedAt: num(h.ctime ?? h.cTime), closedAt,
      gross: h.pnl, fees: open === null || close === null ? null : -(open + close), funding: h.totalFunding, net: h.netProfit, reason: "Closed on the demo exchange" }));
  }
  return out;
}

async function pages(env: any, path: string, fetchImpl?: typeof fetch): Promise<any[]> {
  const out: any[] = [];
  let idLessThan: string | undefined;
  for (let i = 0; i < 10; i++) {
    const data: any = await bitgetGetSigned(env, path, { productType: "USDT-FUTURES", limit: "100", idLessThan }, { fetchImpl });
    const list: any[] = Array.isArray(data) ? data : data?.list ?? data?.entrustedList ?? data?.fillList ?? [];
    out.push(...list);
    if (list.length < 100 || !data?.endId || String(data.endId) === idLessThan) break;
    idLessThan = String(data.endId);
  }
  return out;
}

/** Stores exchange data (fetched here, or uploaded by the owner when Bitget refuses the Worker) and compares it with what the app recorded. */
export async function reconcileDemo(env: any, options: { payload?: Payload; fetchImpl?: typeof fetch; now?: number } = {}) {
  const now = options.now ?? Date.now(), db = ledgerDb(env), warnings: string[] = [];
  if (!db) return { ok: false, error: "ledger_not_configured", message: "The execution ledger database is not configured." };
  let data = options.payload;
  if (!data) {
    const demo = { ...env, BITGET_DEMO_TRADING: "true" };
    if (!bitgetCreds(demo).complete) return { ok: false, error: "demo_credentials_missing", message: "Set BITGET_DEMO_API_KEY, BITGET_DEMO_API_SECRET and BITGET_DEMO_API_PASSPHRASE, or upload the demo history with scripts/reconcile-demo.mjs." };
    data = {};
    for (const [key, path] of [["positions", "/api/v2/mix/position/history-position"], ["orders", "/api/v2/mix/order/orders-history"], ["fills", "/api/v2/mix/order/fill-history"]] as const) {
      try { data[key] = await pages(demo, path, options.fetchImpl); }
      catch (e) { warnings.push("Demo " + key + " could not be read: " + (e instanceof Error ? e.message : "unavailable")); }
    }
    if (warnings.length === 3) {
      // Remembered, so the scheduled check waits before asking again.
      const failed = { ok: false as const, at: now, error: "demo_exchange_unreadable", message: warnings[0], warnings };
      await env.ETI_EXECUTION_LOG?.put(LAST, JSON.stringify(failed));
      return failed;
    }
  }

  // An id already recorded as live is never copied into demo.
  const live = new Set((await readRows(env, "live")).flatMap((r) => [r.brokerOrderId, r.kind === "closure" ? "bitget-demo:" + r.uid : null]).filter(Boolean));
  const incoming = exchangeRows(data), rows = incoming.filter((r) => !live.has(r.brokerOrderId ?? "") && !(r.kind === "closure" && live.has(r.uid)));
  if (incoming.length > rows.length) warnings.push(`${incoming.length - rows.length} rows belong to the live account and were not imported`);
  await saveRows(db, rows, now);

  const local = await readRows(env, "demo", { kind: "order" });
  const exchange = local.filter((r) => r.source === EXCHANGE), sent = local.filter((r) => r.source === "bitget_demo");
  const keys = (r: LedgerRow) => [r.clientOrderId, r.brokerOrderId].filter(Boolean) as string[];
  const onExchange = new Set(exchange.flatMap(keys)), inApp = new Set(sent.flatMap(keys));
  // Orders older than what the exchange still returns cannot be judged.
  const horizon = exchange.length ? Math.min(...exchange.map((r) => r.at)) : Infinity;
  const comparable = sent.filter((r) => r.status !== "rejected" && r.at >= horizon);
  const summary = {
    ok: true as const, at: now, imported: rows.length, matched: comparable.filter((r) => keys(r).some((k) => onExchange.has(k))).length,
    missingOnExchange: comparable.filter((r) => !keys(r).some((k) => onExchange.has(k))).map((r) => r.clientOrderId),
    onlyOnExchange: exchange.filter((r) => !keys(r).some((k) => inApp.has(k))).length,
    simulatedNotOnExchange: local.filter((r) => r.source === "simulator").length, warnings,
  };
  await env.ETI_EXECUTION_LOG?.put(LAST, JSON.stringify(summary));
  return summary;
}

export const lastReconciliation = async (env: any) => { try { return JSON.parse((await env.ETI_EXECUTION_LOG?.get(LAST)) || "null"); } catch { return null; } };
