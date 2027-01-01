import { demoState, setDemoLeverage } from "../demo-simulator.ts";
import { bitgetWriteBlocked, SERVER_EXECUTION_OFF_MESSAGE } from "../server-execution.ts";
import { lossRefusal, profitClose } from "../profit/close-guard.ts";
import { agentSchedule, MONITOR_HEARTBEAT } from "../agents/schedule.ts";
import { tpslConfig } from "./tpsl.ts";
import { recentTpslActions } from "./tpsl-live.ts";
/** Trade page command centre: one snapshot of agents, positions, orders, executions and PnL, plus position close / order cancel. */
import { buildTextPdf } from "../reports/pdf.ts";
import { REPORT_TYPES, reportBody } from "./reports.ts";
import { readRecords } from "./unknown.ts";
import { listSessions, sessionReport } from "./sessions.ts";
import { actionId, audited, newestKeys, oneAtATime } from "./guard.ts";
import { collect, listNotes, subscribe, vapid } from "./notifications.ts";
import { engineHealth, listReports } from "./intelligence.ts";
import { authenticate, isOperator, rateLimit } from "../auth/session.ts";
import { bitgetCreds, bitgetGetSigned, bitgetSign, getAssets, getOpenOrders, getPositions, signedNow } from "../bitget/api.ts";
import { isUta, utaWrite, bitgetBase } from "../bitget/uta.ts";
import { getMarketData, type Ticker } from "../market.ts";
import { tradeHistory } from "./history.ts";
import { readRows } from "../records/ledger.ts";
import { recordsBody } from "../records/report.ts";
import { activityFeed } from "./feed.ts";
import { workforce } from "./workforce.ts";
import { orderAction, pendingOrders } from "./pending.ts";
import { orderHistory, reconciliationRecords } from "./orders.ts";
import { liveBlockers, readControl } from "./control.ts";
import { closeOandaTrade, oandaConfigured, oandaOpenTrades } from "../oanda.ts";
import { bitgetLimits } from "../bitget/limits.ts";
import { netFigures, bitgetPositions, oandaPositions, simPositions } from "./positions.ts";

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const list = (v: any): any[] => (Array.isArray(v) ? v : Array.isArray(v?.entrustedList) ? v.entrustedList : Array.isArray(v?.list) ? v.list : []);
const manual = (sourceName: string) => ({ actorType: "manual_user", actorId: "command-centre", sourceName });

async function parse(kv: any, key: string): Promise<any> {
  try { return JSON.parse((await kv?.get(key)) || "null"); } catch { return null; }
}

async function mark(symbol: string): Promise<number> {
  try {
    const r = await getMarketData("ticker", { symbol, interval: "1m", limit: 1, market: "futures" }, ["bitget_mix"]);
    return n((r.data as Ticker).lastPrice);
  } catch { return 0; }
}

export async function demoBook(env: any) {
  if (!env.ETI_EXECUTION_LOG) return { error: "Demo wallet storage is not configured." };
  const now = Date.now();
  const state = await demoState(env, async (s) => (await mark(s)) || null);
  const positions = await simPositions(env);
  const a = state.account, today = new Date(now).setUTCHours(0, 0, 0, 0);
  const orders = state.pending.map((o) => ({ id: o.clientOrderId, symbol: o.symbol, side: o.side, type: "limit", size: o.quantity, price: o.limitPrice, status: "open", at: o.createdAt }));
  let running = a.startingBalance;
  return {
    exchange: "Demo wallet", currency: state.currency,
    account: { balance: a.balance, equity: a.equity, available: a.available, usedMargin: a.usedMargin, unrealized: a.unrealized, realized: a.realized, total: a.equity - a.startingBalance,
      today: state.closed.filter((t) => t.closedAt >= today).reduce((s, t) => s + t.net, 0) + a.unrealized, openPositions: positions.length, activeOrders: orders.length,
      trades: a.trades, winRate: a.winRate },
    closed: state.closed.slice(-30).reverse().map((t) => ({ symbol: t.symbol, side: t.side, pnl: t.net, entry: t.entry, exit: t.exit, at: t.closedAt })),
    positions,
    orders,
    executions: state.closed.slice(-30).reverse().map((t) => ({ id: t.ref, symbol: t.symbol, side: t.side === "buy" ? "sell" : "buy", type: "market", size: t.qty, price: t.exit, status: "filled", at: t.closedAt })),
    curve: state.closed.map((t) => (running += t.net)).slice(-200),
  };
}

export async function liveBook(source: any) {
  const env = { ...source, BITGET_DEMO_TRADING: "false" };
  if (!bitgetCreds(env).complete) {
    if (!oandaConfigured(env)) return { error: "Bitget API credentials are missing on the Worker." };
    const only = await oandaPositions(env);
    return { exchange: "OANDA", positions: only.positions, error: ["Bitget API credentials are missing on the Worker.", ...only.warnings].join(" · ") };
  }
  const errors: string[] = [];
  const safe = async (label: string, p: Promise<unknown>) => p.catch((e) => { errors.push(label + ": " + (e instanceof Error ? e.message : "unavailable")); return null; });
  const openOrders = async (market: "usdt-futures" | "usdc-futures" | "coin-futures") => list(await getOpenOrders(env, market)).map((o) => ({ ...o, productType: market.toUpperCase() }));
  const [assets, bitget, oanda, rawPositions, rawOrders, history, usdcOrders, coinOrders] = await Promise.all([
    safe("account", getAssets(env, "usdt-futures")),
    bitgetPositions(env),
    oandaPositions(env),
    safe("positions", getPositions(env, "usdt-futures")),
    safe("orders", openOrders("usdt-futures")),
    safe("history", bitgetGetSigned(env, "/api/v2/mix/position/history-position", { productType: "USDT-FUTURES", limit: "100" }, {})),
    // Failures for these two are reported by the Pending orders list.
    openOrders("usdc-futures").catch(() => null),
    openOrders("coin-futures").catch(() => null),
  ]);
  // Account totals are the USDT futures wallet; the list shows every open position from every venue.
  const positions = [...bitget.positions, ...oanda.positions];
  errors.push(...bitget.warnings, ...oanda.warnings);
  const orders = [rawOrders, usdcOrders, coinOrders].flatMap((v) => list(v));
  const closed = list(history).map((h) => ({ symbol: h.symbol, side: h.holdSide, pnl: n(h.netProfit ?? h.pnl), entry: n(h.openAvgPrice), exit: n(h.closeAvgPrice), at: n(h.utime ?? h.uTime ?? h.ctime ?? h.cTime) })).sort((a, b) => a.at - b.at);
  let sum = 0;
  const curve = closed.map((c) => (sum += c.pnl));
  const row: any = (Array.isArray(assets) ? assets.find((a: any) => String(a.marginCoin).toUpperCase() === "USDT") : assets) ?? {};
  const unrealized = bitget.positions.filter((p) => p.productType === "USDT-FUTURES").reduce((s, p) => s + n(p.pnl), 0), wins = closed.filter((c) => c.pnl > 0).length;
  const logs: any[] = [];
  try {
    const names = env.ETI_EXECUTION_LOG ? await newestKeys(env.ETI_EXECUTION_LOG, "exec:live:rec:", 30) : [];
    for (const name of names.reverse()) {
      const r = await parse(env.ETI_EXECUTION_LOG, name);
      if (r) logs.push({ symbol: r.symbol, side: r.side, type: r.type, size: r.quantity, price: r.referencePrice, status: r.outcome, at: r.at, by: r.executionSource?.sourceName });
    }
  } catch { errors.push("execution log unavailable"); }
  // A failed or empty exchange read is reported as unknown (null), never as zero.
  const num = (v: unknown) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
  const havePos = rawPositions !== null, haveHist = history !== null, today = new Date().setUTCHours(0, 0, 0, 0);
  const equity = num(row.accountEquity ?? row.usdtEquity), open = num(row.unrealizedPL) ?? (havePos ? unrealized : null);
  return {
    exchange: "Bitget USDT-M futures", currency: "USDT",
    account: { balance: equity !== null && open !== null ? equity - open : null, equity, available: num(row.available), unrealized: open,
      usedMargin: havePos ? list(rawPositions).reduce((s, p) => s + n(p.marginSize), 0) : null,
      realized: haveHist ? sum : null, total: haveHist && open !== null ? sum + open : null,
      today: haveHist && open !== null ? closed.filter((c) => c.at >= today).reduce((s, c) => s + c.pnl, 0) + open : null,
      openPositions: havePos && bitget.usdtRead ? positions.length : null, activeOrders: rawOrders !== null && usdcOrders !== null && coinOrders !== null ? orders.length : null,
      trades: haveHist ? closed.length : null, winRate: haveHist && closed.length ? (wins / closed.length) * 100 : null },
    positions,
    orders: orders.map((o) => ({ id: String(o.orderId ?? ""), symbol: o.symbol, side: o.side, type: o.orderType, size: n(o.size), price: n(o.price) || null, status: o.status ?? o.state, productType: o.productType })),
    executions: logs,
    closed: closed.slice(-30).reverse(),
    curve,
    warnings: errors,
    // Only a failed USDT futures read means the account is disconnected; the three traded pairs live there.
    down: !bitget.usdtRead || rawPositions === null ? errors.join(" · ") || "Positions could not be read." : undefined,
    error: errors.join(" · ") || undefined,
  };
}

async function send(env: any, path: string, payload: Record<string, unknown>): Promise<Response> {
  if (bitgetWriteBlocked(env)) return reply({ error: "server_execution_off", message: SERVER_EXECUTION_OFF_MESSAGE }, 423);
  let shape = (d: any) => d;
  const c = bitgetCreds(env);
  if (!c.complete) return reply({ error: "credentials_missing", message: "Bitget credentials are missing." }, 503);
  if (isUta(env)) {
    try {
      const t = await utaWrite(path, payload, async () => (await bitgetGetSigned(env, "/api/v2/mix/account/account", { symbol: String(payload.symbol), productType: String(payload.productType) }))?.posMode);
      if (t.skip) return reply({ ok: true });
      path = t.path; payload = t.payload; shape = t.shape ?? shape;
    } catch (e) { return reply({ error: "broker_rejected", message: "Nothing was sent to Bitget: " + (e instanceof Error ? e.message : "unknown") }, 502); }
  }
  const body = JSON.stringify(payload), ts = String(signedNow({}));
  const sign = await bitgetSign(c.secret!, ts, "POST", path, "", body);
  const noAnswer = () => reply({ error: "broker_outcome_unknown", message: "No answer from Bitget. Check Bitget before retrying." }, 502);
  try {
    const r = await fetch(bitgetBase(env) + path, { method: "POST", body, signal: AbortSignal.timeout(12000), headers: { "ACCESS-KEY": c.key!, "ACCESS-SIGN": sign, "ACCESS-TIMESTAMP": ts, "ACCESS-PASSPHRASE": c.passphrase!, "Content-Type": "application/json", locale: "en-US" } });
    const data: any = await r.json().catch(() => ({}));
    // A success or server error without Bitget's result code says nothing about what happened to the order.
    if (!data?.code && (r.ok || r.status >= 500)) return noAnswer();
    const failed = shape(data?.data)?.failureList?.[0];
    if (!r.ok || data?.code !== "00000" || failed) return reply({ error: "broker_rejected", message: String(failed?.errorMsg ?? data?.msg ?? "Bitget rejected the request").slice(0, 240) }, 502);
    return reply({ ok: true });
  } catch { return noAnswer(); }
}

const cancelAudited = (env: any, path: string, payload: Record<string, unknown>) =>
  audited(env, { action: "cancel", broker: "bitget", symbol: payload.symbol, side: "", type: "cancel", brokerOrderId: payload.orderId, clientOrderId: actionId("cancel"), executionSource: manual("Cancel order") }, () => send(env, path, payload));

/**
 * Closes the whole of each matching position with a limit immediate-or-cancel order at the net-profit floor or better.
 * A position that is not yet in net profit, or cannot be read, stays open.
 */
async function profitOnlyClose(env: any, symbol: string, productType: string, holdSide: "long" | "short" | undefined): Promise<Response> {
  const market = productType === "USDT-FUTURES" ? "usdt-futures" : productType === "USDC-FUTURES" ? "usdc-futures" : "coin-futures";
  let held: any[];
  try { held = list(await getPositions(env, market)).filter((p) => p.symbol === symbol && n(p.total) > 0 && (!holdSide || String(p.holdSide).toLowerCase() === holdSide)); }
  catch { return reply({ error: "position_unverified", message: "Bitget could not be read, so nothing was closed." }, 503); }
  if (!held.length) return reply({ error: "no_such_position", message: "Bitget reports no such open position." }, 409);
  let result = reply({ ok: true });
  const refused: string[] = [];
  for (const position of held) {
    const long = String(position.holdSide).toLowerCase() !== "short";
    const guard = await profitClose(env, { symbol, market, side: long ? "buy" : "sell", tradeSide: "close" });
    if (!guard.ok) { refused.push(guard.message); continue; }
    const hedge = position.posMode === "hedge_mode", clientOid = actionId("close");
    result = await audited(env, { broker: "bitget", productType, symbol, side: long ? "sell" : "buy", type: "limit", quantity: n(position.total), clientOrderId: clientOid, reduceOnly: true, fullClose: true, executionSource: manual("Close position") },
      () => send(env, "/api/v2/mix/order/place-order", { symbol, productType, marginMode: position.marginMode, marginCoin: position.marginCoin, size: String(position.total), orderType: "limit", price: guard.price, force: "ioc", clientOid,
        ...(hedge ? { side: long ? "buy" : "sell", tradeSide: "close" } : { side: long ? "sell" : "buy", reduceOnly: "YES" }) }), "unknown");
    if (!result.ok) return result;
  }
  return refused.length ? reply({ error: "close_not_in_net_profit", message: refused.join(" ") }, 409) : result;
}

/** Why an OANDA trade may not be closed now, as a response, or null when closing it is a net profit. */
async function oandaRefusal(env: any, id: string): Promise<Response | null> {
  try {
    const { trades, prices } = await oandaOpenTrades(env);
    const t = trades.find((x) => String(x.id) === id);
    if (!t) return reply({ error: "no_such_position", message: "OANDA reports no such open trade." }, 409);
    const refusal = lossRefusal(String(t.instrument), Number(t.price), prices[t.instrument] ?? 0, Number(t.currentUnits) >= 0 ? "long" : "short", env);
    return refusal ? reply({ error: "close_not_in_net_profit", message: refusal }, 409) : null;
  } catch { return reply({ error: "position_unverified", message: "OANDA could not be read, so nothing was closed." }, 503); }
}

/**
 * Part of a position, as a limit immediate-or-cancel order at the net-profit floor, sized from what Bitget reports right now and rounded down to the contract's step.
 * It can only reduce, and it leaves the position's TPSL orders alone.
 */
async function partialClose(env: any, symbol: string, productType: string, holdSide: string, fraction: number): Promise<Response> {
  if (fraction >= 1) return reply({ error: "invalid_fraction", message: "Use Close position to close all of it." }, 400);
  const market = productType === "USDT-FUTURES" ? "usdt-futures" : productType === "USDC-FUTURES" ? "usdc-futures" : "coin-futures";
  const long = holdSide === "long";
  let position: any, contract: any, unresolved: any;
  try {
    unresolved = (await readRecords(env.ETI_EXECUTION_LOG)).map((x) => x.record).find((r) => r.outcome === "unknown" && r.reduceOnly && r.symbol === symbol && r.side === (long ? "sell" : "buy"));
    position = list(await getPositions(env, market)).find((p) => p.symbol === symbol && n(p.total) > 0 && String(p.holdSide).toLowerCase() === holdSide);
    const res = await fetch("https://api.bitget.com/api/v2/mix/market/contracts?productType=" + productType.toLowerCase() + "&symbol=" + symbol, { signal: AbortSignal.timeout(8000) });
    contract = ((await res.json()) as any)?.data?.[0];
  } catch { return reply({ error: "position_unverified", message: "Bitget could not be read, so nothing was closed." }, 503); }
  if (unresolved) return reply({ error: "unresolved_order", message: "An earlier partial close of " + symbol + " has no definite answer. Reconcile it under Pending orders first." }, 409);
  if (!position) return reply({ error: "no_such_position", message: "Bitget reports no such open position." }, 409);
  if (!contract) return reply({ error: "position_unverified", message: "Bitget contract rules could not be read, so nothing was closed." }, 503);
  const guard = await profitClose(env, { symbol, market, side: long ? "buy" : "sell", tradeSide: "close" });
  if (!guard.ok) return reply({ error: "close_not_in_net_profit", message: guard.message }, 409);
  const places = Math.max(0, Math.min(12, n(contract.volumePlace))), step = 10 ** places;
  const size = Math.floor(n(position.total) * fraction * step + 1e-7) / step;
  if (!(size > 0) || size < n(contract.minTradeNum)) return reply({ error: "below_minimum", message: "That part is below Bitget's minimum of " + contract.minTradeNum + " " + symbol + ". Choose a larger part or close all." }, 422);
  const hedge = position.posMode === "hedge_mode", clientOid = actionId("part");
  // Hedge mode names the position side and tradeSide; one-way mode names the opposite side with reduceOnly.
  return audited(env, { broker: "bitget", productType, symbol, side: long ? "sell" : "buy", type: "limit", quantity: size, clientOrderId: clientOid, reduceOnly: true, executionSource: manual("Partial close") },
    () => send(env, "/api/v2/mix/order/place-order", { symbol, productType, marginMode: position.marginMode, marginCoin: position.marginCoin, size: size.toFixed(places), orderType: "limit", price: guard.price, force: "ioc", clientOid,
      ...(hedge ? { side: long ? "buy" : "sell", tradeSide: "close" } : { side: long ? "sell" : "buy", reduceOnly: "YES" }) }), "unknown");
}

/** Sets the leverage the user typed on one open position. It is never lowered or raised to something else. */
async function changeLeverage(env: any, demo: boolean, symbol: string, productType: string, holdSide: string | undefined, leverage: number): Promise<Response> {
  if (!Number.isInteger(leverage) || leverage < 1 || leverage > 150) return reply({ error: "invalid_leverage", message: "Leverage must be a whole number from 1 to 150." }, 400);
  if (demo) return (await setDemoLeverage(env, symbol, leverage)) ? reply({ ok: true }) : reply({ error: "no_such_position", message: "No such open Demo position." }, 409);
  if (env.ETI_KILL_SWITCH === "true") return reply({ error: "kill_switch", message: "Kill switch is on: leverage was not changed." }, 409);
  const market = productType === "USDT-FUTURES" ? "usdt-futures" : productType === "USDC-FUTURES" ? "usdc-futures" : "coin-futures";
  let position: any;
  try { position = list(await getPositions(env, market)).find((p) => p.symbol === symbol && n(p.total) > 0 && (!holdSide || String(p.holdSide).toLowerCase() === holdSide)); }
  catch { return reply({ error: "position_unverified", message: "Bitget could not be read, so nothing was changed." }, 503); }
  if (!position) return reply({ error: "no_such_position", message: "Bitget reports no such open position." }, 409);
  const limits = productType === "USDT-FUTURES" ? await bitgetLimits(symbol).catch(() => null) : null;
  if (limits && (leverage < limits.minLever || leverage > limits.maxLever)) return reply({ error: "leverage_out_of_range", message: `Bitget allows ${limits.minLever}x to ${limits.maxLever}x on ${symbol}.` }, 422);
  const lever = String(leverage), perSide = position.marginMode === "isolated" && position.posMode === "hedge_mode";
  const side = String(position.holdSide).toLowerCase() === "short" ? "shortLeverage" : "longLeverage";
  return send(env, "/api/v2/mix/account/set-leverage", { symbol, productType, marginCoin: position.marginCoin, marginMode: position.marginMode, ...(perSide ? { [side]: lever } : { leverage: lever }) });
}

/** `env` must already carry defaults and the KV compatibility layer. Live account data and actions need an operator or the API token. */
export async function tradeIntelligence(request: Request, env: any): Promise<Response> {
  if (request.method !== "GET") return reply({ error: "method_not_allowed" }, 405);
  const auth = await authenticate(request, env), q = new URL(request.url).searchParams, live = q.get("mode") === "live", kv = env.ETI_EXECUTION_LOG;
  if (!isOperator(auth) && (live || (!auth.open && !auth.scopes.has("paper")))) return reply({ error: "unauthorized", message: live ? "Sign in on the trade page to see live reports." : "Start a demo session to see demo reports." }, 401);
  if (!kv?.list) return reply({ error: "audit_log_not_configured", message: "The audit log is not configured." }, 503);
  const [page, health] = await Promise.all([listReports(kv, live ? "live" : "demo", { symbol: q.get("symbol")?.toUpperCase() || undefined, verdict: q.get("verdict") || undefined, cursor: q.get("cursor") || undefined }), engineHealth(kv, Date.now(), agentSchedule(env) === "manual")]);
  return reply({ ...page, health });
}

const loadFor = (env: any, mode: "demo" | "live") => async () => {
  const book: any = await (mode === "live" ? liveBook(env) : demoBook(env)).catch((e) => ({ error: e instanceof Error ? e.message : "Account unavailable." }));
  const [feed, pending]: any[] = await Promise.all([activityFeed(env, mode, [], []).catch(() => null), pendingOrders(env, mode).catch(() => null)]);
  return { book, events: feed?.events ?? [], pending: Array.isArray(pending) ? pending : pending?.orders ?? [] };
};

/** Cron entry: alerts are produced and pushed even when nobody has the app open. */
export async function collectAlerts(env: any): Promise<void> {
  if (!env.ETI_EXECUTION_LOG) return;
  for (const mode of ["demo", "live"] as const) {
    if (mode === "live" && !bitgetCreds(env).complete) continue;
    await collect(env.ETI_EXECUTION_LOG, mode, loadFor(env, mode)).catch((e) => console.error("alerts " + mode, e instanceof Error ? e.message : e));
  }
}

export async function tradeNotifications(request: Request, env: any): Promise<Response> {
  const auth = await authenticate(request, env), live = new URL(request.url).searchParams.get("mode") === "live", mode = live ? "live" : "demo", kv = env.ETI_EXECUTION_LOG;
  if (!isOperator(auth) && (live ? !auth.open : !auth.open && !auth.scopes.has("paper"))) return reply({ error: "unauthorized", message: live ? "Sign in on the trade page to see live alerts." : "Start a demo session to see demo alerts." }, 401);
  if (!kv) return reply({ error: "audit_log_not_configured", message: "The audit log is not configured." }, 503);
  if (request.method === "POST") {
    if (request.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "cross_site_refused" }, 403);
    const body: any = await request.json().catch(() => null);
    return (await subscribe(kv, mode, String(body?.endpoint ?? ""), body?.on !== false)) ? reply({ ok: true }) : reply({ error: "invalid_subscription" }, 400);
  }
  if (request.method !== "GET") return reply({ error: "method_not_allowed" }, 405);
  const state = JSON.parse((await kv.get("notify:state:" + mode)) || "null");
  if (!state || Date.now() - state.at > 60_000) await collect(kv, mode, loadFor(env, mode)).catch(() => undefined);
  const [items, keys] = await Promise.all([listNotes(kv, mode), vapid(kv)]);
  return reply({ items, publicKey: keys.publicKey });
}

async function stored(kv: any, prefix: string, pages: number, warnings: string[]): Promise<any[]> {
  const rows: any[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < pages; i++) {
    const page: any = await kv.list({ prefix, limit: 40, ...(cursor ? { cursor } : {}) });
    rows.push(...(await Promise.all(page.keys.map((k: any) => kv.get(k.name)))).flatMap((raw: any) => JSON.parse(raw || "[]")));
    if (page.list_complete !== false) return rows;
    cursor = page.cursor;
  }
  warnings.push(`only the newest ${pages * 40} stored entries of one evidence list were read`);
  return rows;
}

export async function tradeReport(request: Request, env: any): Promise<Response> {
  if (request.method !== "GET") return reply({ error: "method_not_allowed" }, 405);
  const auth = await authenticate(request, env), q = new URL(request.url).searchParams, wanted = q.get("mode"), mode = wanted === "live" ? "live" : "demo", kv = env.ETI_EXECUTION_LOG;
  const combined = wanted === "combined";
  if (!isOperator(auth) && (mode === "live" || combined || (!auth.open && !auth.scopes.has("paper")))) return reply({ error: "unauthorized", message: mode === "live" || combined ? "Sign in on the trade page to download live reports." : "Start a demo session to download demo reports." }, 401);
  if (!kv?.list) return reply({ error: "audit_log_not_configured", message: "The audit log is not configured." }, 503);
  const type = q.get("type") ?? "daily", date = q.get("date") || new Date().toISOString().slice(0, 10), end = Date.parse(date + "T00:00:00Z") + 86_400_000;
  if (![ "list", "session", "session_list"].includes(type) && !Object.hasOwn(REPORT_TYPES, type)) return reply({ error: "unknown_report_type" }, 400);
  if (!Number.isFinite(end)) return reply({ error: "invalid_date" }, 400);
  if (combined && ["list", "session", "session_list", "trade"].includes(type)) return reply({ error: "not_available_combined", message: "A session or single trade belongs to one mode. Choose Demo or Live." }, 400);
  if (q.get("check")) return reply({ ok: true });
  const download = (title: string, text: string, name: string) => new Response(buildTextPdf(title, text) as any, { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${name}.pdf"`, "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  if (type === "session_list") return reply({ sessions: await listSessions(env, mode) });
  if (type === "session") {
    const id = q.get("ref") ?? "", text = /^(run|day)-[0-9TZ:.-]{10,30}$/.test(id) ? await sessionReport(env, mode, id) : null;
    return text ? download(`Sigmael session report (${mode.toUpperCase()})`, text, `sigmael-session-${mode}-${id.replace(/[^0-9A-Za-z-]/g, "")}`) : reply({ error: "session_not_found", message: "Nothing is recorded for that session." }, 404);
  }
  const days = Math.min(30, Math.max(1, Number(q.get("days")) || 1)), from = end - days * 86_400_000;
  const build = async (m: "demo" | "live"): Promise<string> => {
    const history = await tradeHistory(env, m), warnings = [...history.warnings];
    if (type === "records") {
      const rows = await readRows(env, m, { from, to: end }).catch(() => { warnings.push("the execution ledger could not be read"); return []; });
      return (warnings.length ? "INCOMPLETE DATA: " + warnings.join("; ") + "\n" : "") + recordsBody(m, rows, history.trades.filter((t) => t.closedAt >= from && t.closedAt < end));
    }
    const decisions = type === "rejected" || type === "reconciliation" ? [] : await stored(kv, `intel:${m}:trade:`, 5, warnings);
    const rejected = type === "rejected" ? await stored(kv, `intel:${m}:cycle:`, 10, warnings) : [];
    const records = type === "reconciliation" ? (await readRecords(kv).catch(() => { warnings.push("order records could not be read"); return []; })).map((r) => r.record).filter((r: any) => (r.mode === "live") === (m === "live")) : [];
    return reportBody({ type, from, to: end, ref: q.get("ref") ?? undefined, trades: history.trades, decisions, rejected, records, warnings });
  };
  if (type === "list" || type === "trade") {
    const history = await tradeHistory(env, mode);
    if (type === "list") return reply({ trades: history.trades.slice(0, 200) });
    if (!history.trades.some((t) => t.ref === q.get("ref"))) return reply({ error: "trade_not_found" }, 404);
  }
  if (combined) return download(`Sigmael ${REPORT_TYPES[type]} (DEMO and LIVE)`, "Demo and Live are reported separately and their money is never added together.\n\n=== DEMO ===\n" + (await build("demo")) + "\n\n=== LIVE ===\n" + (await build("live")), `sigmael-${type}-combined-${date}`);
  return download(`Sigmael ${REPORT_TYPES[type]} (${mode.toUpperCase()})`, await build(mode), `sigmael-${type}-${mode}-${date}`);
}

export async function commandCentre(request: Request, env: any): Promise<Response> {
  const auth = await authenticate(request, env), operator = isOperator(auth), kv = env.ETI_EXECUTION_LOG;
  if (request.method === "GET") {
    const view = new URL(request.url).searchParams.get("view");
    if (view === "history" || view === "orders" || view === "reconciliation") {
      const live = new URL(request.url).searchParams.get("mode") === "live";
      if (!operator && (live || (!auth.open && !auth.scopes.has("paper")))) return reply({ error: "unauthorized", message: live ? "Enter the API token to see live history." : "Start a demo session to see demo history." }, 401);
      const read = view === "history" ? tradeHistory : view === "orders" ? orderHistory : reconciliationRecords;
      return reply(await read(env, live ? "live" : "demo"));
    }
    const wantLive = new URL(request.url).searchParams.get("mode") === "live";
    const [control, last, heartbeat, lastSuccess] = await Promise.all([readControl(kv), parse(kv, "agent-autopilot:last"), parse(kv, "agent-autopilot:heartbeat"), parse(kv, "agent-autopilot:last-success")]);
    let book: any;
    if (wantLive && !operator) book = { locked: true, error: "Enter the API token to see the live account." };
    else if (!wantLive && !operator && !auth.open && !auth.scopes.has("paper")) book = { locked: true, error: "Start a demo session to see the demo account." };
    else {
      try { book = wantLive ? await liveBook(env) : await demoBook(env); }
      catch (e) { book = { error: e instanceof Error ? e.message : "Account unavailable." }; }
    }
    if (!(book as any).locked) {
      const pending = await pendingOrders(env, wantLive ? "live" : "demo");
      (book as any).pending = pending;
      // The pending list covers every venue, so it is the count to show when all of it was read.
      if (wantLive && book.account && !pending.warnings.length) book.account.activeOrders = pending.orders.length;
    }
    for (const p of ((book as any).positions ?? [])) p.figures = netFigures(p);
    const team = (book as any).locked ? null : await workforce(env, wantLive ? "live" : "demo", control, (book as any).positions ?? []).catch(() => null);
    const timeline = (book as any).locked ? null : await activityFeed(env, wantLive ? "live" : "demo", (book as any).positions ?? [], (book as any).closed ?? []).catch(() => null);
    // The log records live-account orders, so only the operator viewing the live account receives it.
    let log: any[] | null = null;
    if (wantLive && operator) log = await recentTpslActions(env).catch(() => null);
    const tpsl = { config: tpslConfig(env), log };
    return reply({ tpsl, timeline, team, at: Date.now(), mode: wantLive ? "live" : "demo", agents: { schedule: agentSchedule(env), control, last, heartbeat, lastSuccess }, killSwitch: env.ETI_KILL_SWITCH === "true", liveBlockers: liveBlockers(env), book });
  }
  if (request.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
  const body: any = await request.json().catch(() => null);
  const orderOp = /^(cancel|reconcile|resolve)-order$/.test(String(body?.action));
  const demo = (orderOp || body?.action === "leverage") && body?.mode === "demo";
  if (!operator && !(demo && (auth.open || auth.scopes.has("paper")))) return reply({ error: "unauthorized", message: demo ? "Start a demo session first." : "Closing or cancelling live trades needs the API token." }, 401);
  const limit = await rateLimit(env, "command:" + (request.headers.get("cf-connecting-ip") || "operator"), 60, 600, Date.now());
  if (!limit.ok) return reply({ error: "rate_limited", message: "Too many requests." }, 429);
  const fraction = body?.fraction === undefined ? 1 : Number(body.fraction);
  if (!(fraction > 0 && fraction <= 1)) return reply({ error: "invalid_fraction" }, 400);
  if (orderOp) {
    const r = await orderAction(env, demo ? "demo" : "live", body.action, String(body.key ?? ""), "command-centre", (path, payload) => cancelAudited(env, path, payload));
    return reply(r.status === 200 ? { ok: true, message: r.message } : { error: "order_action_failed", message: r.message }, r.status);
  }
  if (body?.action === "close-oanda") {
    const id = String(body.id);
    if (!oandaConfigured(env) || !/^[0-9]{1,30}$/.test(id)) return reply({ error: "invalid_trade" }, 400);
    return oneAtATime(env, "manual:oanda:" + id, async () => (await oandaRefusal(env, id)) ?? audited(env, { broker: "oanda", symbol: "OANDA trade " + id, side: "close", type: "market", clientOrderId: actionId("oanda"), reduceOnly: true, fullClose: fraction >= 1, executionSource: manual(fraction >= 1 ? "Close position" : "Partial close") }, async () => {
      try { await closeOandaTrade(env, id, fraction); return reply({ ok: true }); }
      catch (e) {
        const message = e instanceof Error ? e.message : "OANDA did not answer";
        return reply({ error: /oanda_http_4/.test(message) ? "broker_rejected" : "broker_outcome_unknown", message: message.slice(0, 240) + ". Check OANDA before retrying." }, 502);
      }
    }));
  }
  const symbol = String(body?.symbol ?? "").toUpperCase();
  if (!/^[A-Z0-9]{5,24}$/.test(symbol)) return reply({ error: "invalid_symbol" }, 400);
  // Closing and cancelling only reduce risk, so they stay available while the kill switch is on.
  const productType = body.productType === undefined ? "USDT-FUTURES" : String(body.productType);
  if (!/^(USDT|USDC|COIN)-FUTURES$/.test(productType)) return reply({ error: "invalid_product" }, 400);
  const holdSide = body.holdSide === "long" || body.holdSide === "short" ? body.holdSide : undefined;
  const lock = "manual:bitget:" + symbol + ":" + (holdSide ?? "all");
  if (body.action === "leverage") return oneAtATime(env, lock, () => changeLeverage(env, demo, symbol, productType, holdSide, Number(body.leverage)));
  if (body.action === "partial") return oneAtATime(env, lock, () => partialClose(env, symbol, productType, String(body.holdSide), fraction));
  if (body.action === "close") return oneAtATime(env, lock, () => profitOnlyClose(env, symbol, productType, holdSide));
  if (body.action === "cancel" && /^[0-9]{5,30}$/.test(String(body.orderId))) return cancelAudited(env, "/api/v2/mix/order/cancel-order", { symbol, productType, orderId: String(body.orderId) });
  return reply({ error: "invalid_action" }, 400);
}
