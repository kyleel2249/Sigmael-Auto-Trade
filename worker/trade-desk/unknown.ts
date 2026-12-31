/** Orders with no definite answer: find them, block new ones, and reconcile them against the exchange. */
import { bitgetGetSigned } from "../bitget/api.ts";
import { oandaApi } from "../oanda.ts";
import { newestKeys } from "./guard.ts";

const IN_FLIGHT_MS = 15_000, SETTLE_MS = 60_000;

const settled = new WeakMap<object, Map<string, string>>();

export async function readRecords(kv: any): Promise<{ key: string; record: any }[]> {
  if (!kv?.list) return [];
  const out: { key: string; record: any }[] = [], cache = settled.get(kv) ?? new Map<string, string>();
  settled.set(kv, cache);
  for (const prefix of ["exec:live:rec:", "exec:bitget-demo:rec:", "exec:paper:rec:", "order:", "reject:"]) {
    const names = await newestKeys(kv, prefix, 100);
    const found = await Promise.all(names.map(async (key) => { try {
      const raw = cache.get(key) ?? await kv.get(key), record = JSON.parse(raw);
      if (record?.outcome && record.outcome !== "unknown" && record.outcome !== "sending") { if (cache.size > 1000) cache.clear(); cache.set(key, raw); }
      return { key, record };
    } catch { return null; } }));
    for (const f of found) {
      if (!f?.record) continue;
      const r = f.record, q = r.request ?? {};
      // Refusal journals keep the order under `request`.
      const broker = r.broker ?? q.broker, clientOrderId = r.clientOrderId ?? q.clientOrderId;
      if (clientOrderId) out.push({ key: f.key, record: { ...q, ...r, broker, clientOrderId, executionSource: r.executionSource ?? q.executionSource } });
    }
  }
  return out;
}

export async function unresolvedUnknown(kv: any, broker: string, now = Date.now()) {
  return (await readRecords(kv)).map((x) => x.record).find((r) => r.outcome === "unknown" && r.broker === broker && !(now - Date.parse(r.at) < IN_FLIGHT_MS)) ?? null;
}
export const unknownMessage = (r: any) => `An earlier ${r.broker} order (${r.symbol}, ${r.clientOrderId}) has an unknown outcome. Reconcile it under Pending orders before submitting another.`;

export async function markResolved(kv: any, clientOrderId: string, outcome: "executed" | "broker_rejected", resolution: string, extra: Record<string, unknown> = {}) {
  for (const { key, record } of await readRecords(kv)) {
    if (record.clientOrderId !== clientOrderId || record.outcome !== "unknown") continue;
    await kv.put(key, JSON.stringify({ ...record, ...extra, outcome, resolution, reconciledAt: new Date().toISOString() }), { expirationTtl: 90 * 86400 });
    if (record.broker === "bitget_demo") await kv.put("exec:bitget-demo:id:" + clientOrderId, outcome, { expirationTtl: 90 * 86400 });
    if (record.mode === "live") await kv.put("exec:live:id:" + clientOrderId, outcome, { expirationTtl: 90 * 86400 });
  }
}


export async function lookupOrder(env: any, cid: string, deps: { fetchImpl?: typeof fetch; now?: number } = {}): Promise<{ resolved: boolean; message: string; found?: boolean }> {
  const kv = env.ETI_EXECUTION_LOG, r = (await readRecords(kv)).map((x) => x.record).find((x) => x.clientOrderId === cid && x.outcome === "unknown");
  if (!r) return { resolved: true, message: "Already reconciled." };
  let found: any = null, missing = false;
  try {
    if (r.broker === "bitget" || r.broker === "bitget_demo") {
      // A demo order only exists in the demo account, so it is looked up there.
      const account = r.broker === "bitget_demo" ? { ...env, BITGET_DEMO_TRADING: "true" } : env;
      const spot = r.market === "spot";
      const data = await bitgetGetSigned(account, spot ? "/api/v2/spot/trade/orderInfo" : "/api/v2/mix/order/detail", spot ? { clientOid: cid } : { symbol: r.symbol, productType: r.productType ?? String(r.market ?? "usdt-futures").toUpperCase(), clientOid: cid }, { fetchImpl: deps.fetchImpl });
      found = Array.isArray(data) ? data[0] ?? null : data?.orderId ? data : null;
      missing = Array.isArray(data) && !data.length;
    } else if (r.broker === "oanda") {
      found = ((await oandaApi(env, "/v3/accounts/" + encodeURIComponent(env.OANDA_ACCOUNT_ID) + "/orders/@" + encodeURIComponent(cid), {}, { fetchImpl: deps.fetchImpl })) as any).order ?? null;
    }
  } catch (e: any) { missing = e?.notFound === true || /^bitget_(40109|25204)$/.test(e?.code ?? "") || /oanda_http_404/.test(e?.message ?? ""); }
  if (found) {
    await markResolved(kv, cid, "executed", "found on the exchange", { brokerOrderId: found.orderId ?? found.id ?? null, brokerStatus: found.status ?? found.state ?? null });
    return { resolved: true, found: true, message: "The exchange has this order (" + (found.status ?? found.state ?? "accepted") + ")." };
  }
  if (missing && (deps.now ?? Date.now()) - Date.parse(r.at) >= SETTLE_MS) {
    await markResolved(kv, cid, "broker_rejected", "the exchange has no order with this id");
    return { resolved: true, message: "The exchange has no such order. New orders are allowed again." };
  }
  return { resolved: false, message: missing ? "Not on the exchange yet. Try again in a minute." : "The exchange could not be read, so the order stays unknown." };
}

/**
 * The check made before a new entry. An unknown order is first looked up on the exchange (read-only), so it cannot
 * block a venue for good. Returns why the new order must still be refused, or null when it may go ahead.
 * An order found on the exchange refuses this one request, because it may already be the position being asked for.
 */
export async function blockingUnknown(env: any, broker: string, deps: { fetchImpl?: typeof fetch; now?: number } = {}): Promise<string | null> {
  const kv = env.ETI_EXECUTION_LOG, now = deps.now ?? Date.now();
  const stuck = await unresolvedUnknown(kv, broker, now);
  if (!stuck) return null;
  // Margin orders have no lookup here: they are resolved by the operator under Pending orders.
  if (String(stuck.market ?? "").startsWith("margin")) return unknownMessage(stuck);
  const result = await lookupOrder(env, stuck.clientOrderId, deps).catch(() => null);
  if (!result?.resolved) return unknownMessage(stuck);
  if (result.found) return `An earlier ${broker} order (${stuck.symbol}, ${stuck.clientOrderId}) was found on the exchange and is now reconciled. Check your positions, then submit again.`;
  const next = await unresolvedUnknown(kv, broker, now);
  return next ? unknownMessage(next) : null;
}
