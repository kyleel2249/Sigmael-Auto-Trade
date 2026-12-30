/**
 * Permanent record of every order (including partial fills and cancellations), fill and closure, demo and live.
 * The mode is taken from the record itself and is part of the primary key. A record whose mode cannot be
 * established is not stored: guessing could put a demo trade in the live books or the reverse.
 */
export type Mode = "demo" | "live";
export type Status = "submitted" | "accepted" | "open" | "partially_filled" | "filled" | "cancelled" | "rejected" | "expired" | "unknown";
export interface LedgerRow {
  mode: Mode; kind: "order" | "fill" | "closure"; source: string; uid: string; at: number; venue: string; symbol: string; side: string | null;
  status: Status | null; qty: number | null; filled: number | null; price: number | null; fee: number | null; gross: number | null; net: number | null; funding: number | null;
  entry: number | null; openedAt: number | null; clientOrderId: string | null; brokerOrderId: string | null; agentId: string | null; agent: string; strategy: string; reason: string | null;
}

export const num = (v: unknown) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const text = (v: unknown) => (v === null || v === undefined || v === "" ? null : String(v).slice(0, 300));
export const ledgerDb = (env: any): any => (env?.ETI_PORTFOLIO_DB?.prepare ? env.ETI_PORTFOLIO_DB : null);

export function row(r: Partial<LedgerRow> & Pick<LedgerRow, "mode" | "kind" | "source" | "uid" | "at">): LedgerRow {
  return { venue: r.source, symbol: "Unknown", side: null, status: null, qty: null, filled: null, price: null, fee: null, gross: null, net: null, funding: null, entry: null, openedAt: null,
    clientOrderId: null, brokerOrderId: null, agentId: null, agent: "Not recorded", strategy: "Not recorded", reason: null, ...r };
}

/** A newer state replaces an older one; a stale re-import never rolls a filled or cancelled order back. */
export async function saveRows(db: any, rows: LedgerRow[], now: number | "record-time" = Date.now()): Promise<number> {
  if (!db || !rows.length) return 0;
  const statements = rows.map((r) => db.prepare(
    "INSERT INTO execution_ledger (mode, kind, source, uid, at, updated_at, body) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(mode, kind, source, uid) DO UPDATE SET at = excluded.at, updated_at = excluded.updated_at, body = excluded.body " +
    "WHERE excluded.updated_at >= execution_ledger.updated_at AND execution_ledger.body <> excluded.body",
  ).bind(r.mode, r.kind, r.source, r.uid, r.at, now === "record-time" ? r.at : now, JSON.stringify(r)));
  if (db.batch) for (let i = 0; i < statements.length; i += 50) await db.batch(statements.slice(i, i + 50));
  else for (const s of statements) await s.run();
  return rows.length;
}

/** Newest first. A mode is always required, so no caller can read the two together by accident. */
export async function readRows(env: any, mode: Mode, options: { kind?: LedgerRow["kind"]; from?: number; to?: number; limit?: number } = {}): Promise<LedgerRow[]> {
  const db = ledgerDb(env);
  if (!db) return [];
  const { results } = await db.prepare("SELECT body FROM execution_ledger WHERE mode = ? AND (? = '' OR kind = ?) AND at >= ? AND at < ? ORDER BY at DESC LIMIT ?")
    .bind(mode, options.kind ?? "", options.kind ?? "", options.from ?? 0, options.to ?? Number.MAX_SAFE_INTEGER, options.limit ?? 5000).all();
  return (results ?? []).map((x: any) => JSON.parse(x.body));
}

const EXECUTED: ReadonlySet<Status> = new Set<Status>(["accepted", "filled", "partially_filled"]);

/** True when a demo or live trade was executed in [from, to). Cancel requests, rejections, resting and unconfirmed orders do not count. */
export async function tradeExecutedBetween(env: any, from: number, to: number): Promise<boolean> {
  for (const mode of ["live", "demo"] as const) {
    const rows = await readRows(env, mode, { from, to });
    if (rows.some((r) => r.kind !== "order" || (r.status !== null && EXECUTED.has(r.status)))) return true;
  }
  return false;
}

export function modeOf(r: any): Mode | null {
  if (r?.mode === "live" || r?.environment === "live") return r?.mode && r.mode !== "live" ? null : "live";
  if (["demo", "paper", "testnet", "internal_paper"].includes(r?.mode) || ["bitget_demo", "internal_paper", "exchange_testnet", "oanda_practice"].includes(r?.environment)) return "demo";
  return null;
}

const SOURCES: Record<string, string> = { eti_demo_simulator: "simulator", bitget_demo: "bitget_demo", bitget: "bitget", oanda: "oanda", eti_paper: "paper", alpaca: "testnet", binance: "testnet" };

function statusOf(r: any): Status {
  const o = String(r.outcome ?? "executed");
  if (o === "resting") return "open";
  if (o === "filled") return "filled";
  if (o === "partially_filled" || o === "cancelled" || o === "expired" || o === "accepted") return o;
  if (o === "rejected" || o === "broker_rejected" || o === "cancel_rejected") return "rejected";
  if (o === "unknown" || o === "unconfirmed") return "unknown";
  if (o === "sending") return "submitted";
  // "executed": the paper books fill at once, while an exchange has only acknowledged the order.
  return r.broker === "eti_paper" ? "filled" : "accepted";
}

/** Ledger rows for one stored execution record. */
export function rowsFromRecord(value: any): LedgerRow[] {
  const q = value?.request ?? {}, r = { ...q, ...value };
  const mode = modeOf(r), cid = text(r.clientOrderId ?? q.clientOrderId);
  if (!mode || !cid) return [];
  const source = SOURCES[String(r.broker)] ?? String(r.broker ?? "unrouted");
  const who = r.executionSource ?? q.executionSource ?? {}, trade = r.trade, fill = r.fill;
  const at = Date.parse(r.executedAt ?? r.at);
  if (!Number.isFinite(at)) return [];
  const agentId = text(who.actorId ?? trade?.agent ?? r.position?.agentId), status = statusOf(r), cancel = r.action === "cancel";
  const base = { mode, source, venue: source === "simulator" ? "Demo futures (simulated)" : String(r.broker ?? source), symbol: text(r.symbol) ?? "Unknown", side: text(r.side),
    clientOrderId: cid, brokerOrderId: text(r.brokerOrderId), agentId, agent: text(who.sourceName) ?? agentId ?? "Not recorded", strategy: text(who.strategyId ?? trade?.strategy) ?? "Not recorded" };
  const price = num(fill?.price ?? r.fillPrice ?? r.limitPrice);
  const out = [row({ ...base, kind: "order", uid: cid, at, status: cancel && status !== "rejected" && status !== "unknown" ? "cancelled" : status, qty: num(r.quantity), filled: status === "filled" ? num(fill?.quantity ?? r.quantity) : null,
    price, reason: cancel ? "cancel request" : text(r.reasons?.[0] ?? r.resolution ?? r.reason ?? r.error) })];
  if (fill?.id) out.push(row({ ...base, kind: "fill", uid: String(fill.id), at, qty: num(fill.quantity), price: num(fill.price), fee: num(fill.fee) }));
  if (trade?.ref) out.push(closureRow(mode, source, base.venue, trade));
  return out;
}

export function closureRow(mode: Mode, source: string, venue: string, t: any): LedgerRow {
  return row({ mode, kind: "closure", source, venue, uid: String(t.ref), at: num(t.closedAt)!, symbol: t.symbol, side: t.side ?? null, qty: num(t.qty), entry: num(t.entry), price: num(t.exit), openedAt: num(t.openedAt),
    gross: num(t.gross), fee: num(t.fees), funding: num(t.funding), net: num(t.net), agentId: text(t.agentId ?? t.agent), agent: t.agent ?? "Not recorded", strategy: t.strategy ?? "Not recorded", reason: text(t.reason) });
}

export const RECORD_KEY = /^(exec:(live|bitget-demo|paper):rec:|order:|reject:)/;

/** Called after every audit write. A ledger failure never blocks a trade; the backfill picks the record up later. */
export async function mirrorWrite(db: any, key: string, value: string): Promise<void> {
  if (!db?.prepare || !RECORD_KEY.test(key)) return;
  try { await saveRows(db, rowsFromRecord(JSON.parse(value))); }
  catch (e) { console.error("execution ledger", key, e instanceof Error ? e.message : e); }
}
