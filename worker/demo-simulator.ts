/**
 * Credential-free Demo venue.
 * Uses public market prices and keeps simulated futures positions, fills and P&L in the execution KV.
 * It never contacts a broker. Exits: manual close (full or partial), take-profit and TPSL (the trailing profit stop).
 * There is no stop-loss: `stop` on a position is the armed TPSL level and stays null until the trade is in profit.
 * Automatic and agent exits are only filled when they net a profit after fees and slippage; a manual close fills at any result.
 * A Worker agent's limit order the market has not reached rests until it fills or expires.
 */
import { authenticate, rateLimit, sameOrigin } from "./auth/session.ts";
import { loadMinuteBars } from "./algo/market-inputs.ts";
import { TRADING_SYMBOLS } from "./agents/portfolio-config.ts";
import { advanceTrail, tpslConfig, type Trail } from "./trade-desk/tpsl.ts";

type KV = { get(k: string): Promise<string | null>; put(k: string, v: string, o?: any): Promise<void>; delete?(k: string): Promise<void> };
export type DemoEnv = { ETI_EXECUTION_LOG?: KV; ETI_KILL_SWITCH?: string; ETI_EXECUTION_TOKEN?: string; ETI_TPSL_CALLBACK_PCT?: string; ETI_TPSL_COST_PCT?: string; ETI_TPSL_MIN_PROFIT_PCT?: string; ETI_DEMO_BOOK_FILLS?: string };
export type PriceOf = (symbol: string) => Promise<number | null>;
export interface DemoPosition {
  symbol: string; direction: "long" | "short"; quantity: number; entryPrice: number; markPrice: number; unrealizedPnl: number; entryFee: number; leverage: number;
  stop: number | null; takeProfit: number | null; openedAt: string; agentId: string; strategyId: string; clientOrderId: string; trail?: Trail | null;
}
export interface DemoPending {
  symbol: string; side: "buy" | "sell"; quantity: number; limitPrice: number; leverage: number; takeProfit: number | null;
  createdAt: number; expiresAt: number; agentId: string; strategyId: string; clientOrderId: string;
}
export interface DemoTrade { ref: string; symbol: string; side: "buy" | "sell"; entry: number; exit: number; qty: number; openedAt: number; closedAt: number; gross: number; fees: number; net: number; agent: string; strategy: string; reason: string }

export const DEMO_STARTING_BALANCE = 10_000;
const FEE_RATE = 0.0006, SLIPPAGE_BPS = 1.5, LIMIT_TOLERANCE_BPS = 10, TTL = { expirationTtl: 60 * 60 * 24 * 180 };
const ACCOUNT_KEY = "demo-sim:account";
const positionKey = (symbol: string) => "demo-sim:position:" + symbol;
const pendingKey = (symbol: string) => "demo-sim:pending:" + symbol;
const json = (v: unknown) => JSON.stringify(v);
const reply = (v: unknown, status = 200) => new Response(json(v), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
const n = (v: unknown) => (v !== null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : NaN);
const sign = (p: { direction: "long" | "short" }) => (p.direction === "long" ? 1 : -1);
const refused = (error: string, status: number, extra: Record<string, unknown> = {}) => reply({ error, simulated: true, broker_contacted: false, ...extra }, status);
export const marketPrice = (env: any): PriceOf => async (symbol) => { try { const p = Number((await loadMinuteBars(env, symbol, null, Date.now())).price); return p > 0 ? p : null; } catch { return null; } };

const QUOTE_MAX_AGE_MS = 15_000;
/**
 * The price a market order would take: the ask to buy, the bid to sell. With ETI_DEMO_BOOK_FILLS on, a missing or old
 * book returns null so no price is invented; otherwise the caller's reference price is used.
 */
async function executable(env: DemoEnv, symbol: string, buy: boolean, reference: number): Promise<number | null> {
  if (env.ETI_DEMO_BOOK_FILLS !== "true") return reference;
  try {
    const res = await fetch("https://api.bitget.com/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=" + encodeURIComponent(symbol), { signal: AbortSignal.timeout(5000) });
    const body: any = await res.json();
    const row = body?.data?.[0], bid = Number(row?.bidPr), ask = Number(row?.askPr), at = Number(row?.ts ?? body?.requestTime);
    return res.ok && bid > 0 && ask >= bid && Math.abs(Date.now() - at) <= QUOTE_MAX_AGE_MS ? (buy ? ask : bid) : null;
  } catch { return null; }
}
const COUNTS_KEY = "demo-sim:counts";
type Counts = { orders: number; fills: number };
const readCounts = (kv: KV) => read<Counts | null>(kv, COUNTS_KEY, null);
async function count(kv: KV, orders: number, fills: number) {
  const c = (await readCounts(kv)) ?? { orders: 0, fills: 0 };
  await kv.put(COUNTS_KEY, json({ orders: c.orders + orders, fills: c.fills + fills }), TTL);
}

async function read<T>(kv: KV, key: string, fallback: T): Promise<T> {
  const raw = await kv.get(key);
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}
const readAccount = (kv: KV) => read<{ closed: DemoTrade[]; startingBalance?: number }>(kv, ACCOUNT_KEY, { closed: [] });
const readPosition = async (kv: KV, symbol: string) => {
  const p = await read<DemoPosition | null>(kv, positionKey(symbol), null);
  // Positions opened by earlier versions carried a stop-loss level; only an armed TPSL level counts.
  return p && p.quantity > 0 ? { ...p, stop: p.trail?.stop ?? null } : null;
};
const readPending = async (kv: KV, symbol: string) => {
  const p = await read<DemoPending | null>(kv, pendingKey(symbol), null);
  return p && p.quantity > 0 ? p : null;
};
const dropPending = (kv: KV, symbol: string) => kv.put(pendingKey(symbol), "null", { expirationTtl: 60 });
/** Cancel one resting Demo order. Returns false when there is none with that id. */
export async function cancelDemoPending(env: DemoEnv, clientOrderId: string, now = Date.now()): Promise<boolean> {
  const o = (await demoPending(env)).find((x) => x.clientOrderId === clientOrderId);
  if (!o || !env.ETI_EXECUTION_LOG) return false;
  await recordUnfilled(env.ETI_EXECUTION_LOG, o, "cancelled", "Cancelled from the trade desk", now);
  await dropPending(env.ETI_EXECUTION_LOG, o.symbol);
  return true;
}

export async function demoPending(env: DemoEnv): Promise<DemoPending[]> {
  const kv = env.ETI_EXECUTION_LOG;
  if (!kv) return [];
  return (await Promise.all(TRADING_SYMBOLS.map((s) => readPending(kv, s)))).filter((p): p is DemoPending => !!p);
}
/** An emptied key, so this also works with stores that have no delete. */
const dropPosition = (kv: KV, symbol: string) => kv.put(positionKey(symbol), "null", { expirationTtl: 60 });

async function record(kv: KV, oid: string, at: string, value: Record<string, unknown>) {
  await kv.put("demo-sim:order:" + oid, json(value), TTL);
  await kv.put("exec:demo:id:" + oid, "executed", TTL);
  await kv.put("order:" + at + ":demo:" + oid, json(value), TTL);
}

/** A resting order that leaves the book unfilled is recorded, so it is not lost. */
async function recordUnfilled(kv: KV, o: DemoPending, outcome: "expired" | "cancelled", reason: string, now: number) {
  const at = new Date(now).toISOString();
  await kv.put("order:" + at + ":demo:" + o.clientOrderId, json({ outcome, broker: "eti_demo_simulator", mode: "demo", environment: "bitget_demo", simulated: true, exchangeOrderPlaced: false, brokerOrderId: "sim-" + o.clientOrderId, clientOrderId: o.clientOrderId,
    symbol: o.symbol, side: o.side, type: "limit", quantity: o.quantity, limitPrice: o.limitPrice, reason, at, executedAt: at, executionSource: { actorType: "automation", actorId: o.agentId, strategyId: o.strategyId, sourceName: o.agentId } }), TTL);
}

export async function demoPositions(env: DemoEnv, priceOf?: PriceOf): Promise<DemoPosition[]> {
  const kv = env.ETI_EXECUTION_LOG;
  if (!kv) return [];
  const held = (await Promise.all(TRADING_SYMBOLS.map((s) => readPosition(kv, s)))).filter((p): p is DemoPosition => !!p);
  if (!priceOf) return held;
  return Promise.all(held.map(async (p) => {
    const mark = await priceOf(p.symbol);
    return mark ? { ...p, markPrice: mark, unrealizedPnl: (mark - p.entryPrice) * p.quantity * sign(p) } : p;
  }));
}

export async function demoState(env: DemoEnv, priceOf?: PriceOf) {
  const kv = env.ETI_EXECUTION_LOG;
  const positions = await demoPositions(env, priceOf);
  const stored = kv ? await readAccount(kv) : { closed: [] as DemoTrade[], startingBalance: undefined };
  const closed = stored.closed, start = stored.startingBalance! > 0 ? stored.startingBalance! : DEMO_STARTING_BALANCE;
  const realized = closed.reduce((s, t) => s + t.net, 0);
  const unrealized = positions.reduce((s, p) => s + p.unrealizedPnl, 0);
  const openFees = positions.reduce((s, p) => s + p.entryFee, 0);
  const usedMargin = positions.reduce((s, p) => s + (p.entryPrice * p.quantity) / p.leverage, 0);
  const balance = start + realized - openFees, equity = balance + unrealized;
  const counts = kv ? await readCounts(kv) : null;
  // Accounts from before counting began show at least what their history proves.
  const known = closed.length * 2 + positions.length;
  return {
    simulated: true as const, currency: "USDT",
    orders: Math.max(counts?.orders ?? 0, closed.length + positions.length), fills: Math.max(counts?.fills ?? 0, known),
    account: { startingBalance: start, balance, equity, available: Math.max(0, balance - usedMargin), usedMargin, realized, unrealized, trades: closed.length,
      winRate: closed.length ? (closed.filter((t) => t.net > 0).length / closed.length) * 100 : null },
    positions, closed, pending: await demoPending(env),
  };
}

/** The market price beyond which closing a Demo position nets a profit after both fees and slippage. */
export function demoCloseFloor(p: { direction: "long" | "short"; entryPrice: number; entryFee: number; quantity: number }) {
  const d = p.direction === "long" ? 1 : -1;
  return (p.entryPrice + (d * p.entryFee) / p.quantity) / ((1 - (d * SLIPPAGE_BPS) / 10_000) * (1 - d * FEE_RATE));
}

/** Changes the leverage of an open simulated position. Entry, size and P&L stay; only its margin changes. */
export async function setDemoLeverage(env: DemoEnv, symbol: string, leverage: number) {
  const kv = env.ETI_EXECUTION_LOG, p = kv ? await readPosition(kv, symbol) : null;
  if (!kv || !p) return null;
  await kv.put(positionKey(symbol), json({ ...p, leverage }), TTL);
  return { ...p, leverage };
}

/** Closes all or part of a simulated position at `price`. Only a manual close (`allowLoss`) may take a loss. Returns null when nothing is held. */
async function settle(kv: KV, symbol: string, price: number, reason: string, now: number, quantity?: number, oid?: string, allowLoss = false) {
  const p = await readPosition(kv, symbol);
  if (!p) return null;
  const qty = quantity && quantity > 0 ? Math.min(quantity, p.quantity) : p.quantity;
  const exit = price * (1 - (sign(p) * SLIPPAGE_BPS) / 10_000);
  const entryFee = p.entryFee * (qty / p.quantity), exitFee = exit * qty * FEE_RATE;
  const gross = (exit - p.entryPrice) * qty * sign(p), net = gross - entryFee - exitFee;
  if (!allowLoss && !(net > 0)) return { ok: false as const, error: "close_not_in_net_profit", message: symbol + " held: closing now would not net a profit.", simulated: true, broker_contacted: false, netIfClosed: net };
  const id = oid ?? ("x" + now.toString(36) + symbol.slice(0, 6)).slice(0, 36);
  const at = new Date(now).toISOString();
  const trade: DemoTrade = { ref: "sim:" + id, symbol, side: p.direction === "long" ? "buy" : "sell", entry: p.entryPrice, exit, qty, openedAt: Date.parse(p.openedAt), closedAt: now, gross, fees: entryFee + exitFee, net, agent: p.agentId, strategy: p.strategyId, reason };
  const account = await readAccount(kv);
  account.closed = [...account.closed, trade].slice(-500);
  await kv.put(ACCOUNT_KEY, json(account), TTL);
  const remaining = p.quantity - qty;
  const position = remaining > p.quantity * 1e-9 ? { ...p, quantity: remaining, entryFee: p.entryFee - entryFee, unrealizedPnl: (price - p.entryPrice) * remaining * sign(p), markPrice: price } : null;
  if (position) await kv.put(positionKey(symbol), json(position), TTL); else await dropPosition(kv, symbol);
  const side = p.direction === "long" ? "sell" : "buy";
  const fill = { id: "sim-" + id, orderId: "sim-" + id, symbol, side, quantity: qty, price: exit, notional: exit * qty, fee: exitFee, feeRate: FEE_RATE, slippageBps: SLIPPAGE_BPS, filledAt: at };
  const value = { ok: true as const, outcome: "filled", broker: "eti_demo_simulator", mode: "demo", environment: "bitget_demo", simulated: true, exchangeOrderPlaced: false, brokerContacted: false,
    clientOrderId: id, symbol, side, quantity: qty, referencePrice: price, reduceOnly: true, tradeSide: "close", order: fill, fill, position, trade, reason, at, executedAt: at,
    executionSource: { actorType: "automation", actorId: p.agentId, strategyId: p.strategyId, sourceName: p.agentId } };
  await record(kv, id, at, value);
  await count(kv, 1, 1);
  return value;
}

export async function placeDemoSimulatedOrder(env: DemoEnv, body: any, now = Date.now()) {
  const kv = env.ETI_EXECUTION_LOG;
  if (!kv) return reply({ error: "demo_storage_unavailable", broker_contacted: false }, 503);
  if (env.ETI_KILL_SWITCH === "true") return refused("execution_disabled", 423);
  const symbol = String(body?.symbol ?? "").toUpperCase(), side = String(body?.side ?? "").toLowerCase();
  const qty = n(body?.quantity), ref = n(body?.referencePrice), oid = String(body?.clientOrderId ?? "");
  if (!/^[A-Z0-9._-]{2,24}$/.test(symbol) || !["buy", "sell"].includes(side) || !(qty > 0) || !(ref > 0) || !/^[A-Za-z0-9_-]{8,36}$/.test(oid))
    return refused("invalid_demo_order", 400);
  if (await kv.get("demo-sim:order:" + oid)) return refused("duplicate_client_order_id", 409);
  const open = await readPosition(kv, symbol);
  if (body?.tradeSide === "close" || body?.reduceOnly === true) {
    if (!open || (open.direction === "long") !== (side === "sell")) return refused("no_matching_demo_position", 409, { symbol });
    const exitAt = await executable(env, symbol, side === "buy", ref);
    if (exitAt === null) return refused("demo_market_data_stale", 409, { symbol });
    const manual = body?.restIfUnreached !== true && body?.executionSource?.actorType !== "automation";
    const result = await settle(kv, symbol, exitAt, "manual close", now, qty, oid, manual);
    return reply(result, result && !result.ok ? 409 : 201);
  }
  if (open) return refused("demo_position_already_open", 409, { symbol });
  if (await readPending(kv, symbol)) return refused("demo_order_already_resting", 409, { symbol });
  const limit = n(body?.limitPrice), leverage = Math.max(1, Math.min(150, Math.floor(n(body?.leverage) || 1)));
  const order: DemoPending = { symbol, side: side as "buy" | "sell", quantity: qty, limitPrice: limit, leverage, takeProfit: n(body?.plan?.tp1) > 0 ? n(body.plan.tp1) : null,
    createdAt: now, expiresAt: now + (body?.interval === "1m" ? 4 : 60) * 60_000,
    agentId: String(body?.executionSource?.actorId ?? "manual"), strategyId: String(body?.executionSource?.strategyId ?? "demo"), clientOrderId: oid };
  if (body?.type === "limit" && limit > 0 && (side === "buy" ? ref > limit * (1 + LIMIT_TOLERANCE_BPS / 10_000) : ref < limit * (1 - LIMIT_TOLERANCE_BPS / 10_000))) {
    // A manual order is refused at once. A Worker agent's approved order waits for its entry price (`restIfUnreached` is set by the server only).
    if (body?.restIfUnreached !== true) return refused("demo_limit_not_reached", 409, { symbol, marketPrice: ref, limitPrice: limit });
    const at = new Date(now).toISOString();
    await kv.put(pendingKey(symbol), json(order), TTL);
    const value = { ok: true, outcome: "resting", broker: "eti_demo_simulator", mode: "demo", environment: "bitget_demo", simulated: true, exchangeOrderPlaced: false, brokerContacted: false,
      brokerOrderId: "sim-" + oid, clientOrderId: oid, symbol, side, quantity: qty, referencePrice: ref, limitPrice: limit, order, executionSource: body?.executionSource ?? null, at };
    await record(kv, oid, at, value);
    await count(kv, 1, 0);
    return reply(value, 201);
  }
  const entryAt = await executable(env, symbol, side === "buy", ref);
  if (entryAt === null) return refused("demo_market_data_stale", 409, { symbol });
  const opened = await open_(env, kv, order, entryAt * (1 + ((side === "buy" ? 1 : -1) * SLIPPAGE_BPS) / 10_000), ref, body?.executionSource ?? null, now);
  if ("refused" in opened) return opened.refused;
  await count(kv, 1, 0);
  return reply(opened.value, 201);
}

/** Opens a position at `fillPrice`, charging the fee. */
async function open_(env: DemoEnv, kv: KV, o: DemoPending, fillPrice: number, ref: number, executionSource: unknown, now: number): Promise<{ refused: Response } | { value: Record<string, unknown> }> {
  const { symbol, side, quantity: qty, leverage, clientOrderId: oid } = o;
  const direction = side === "buy" ? "long" as const : "short" as const, d = direction === "long" ? 1 : -1;
  const notional = fillPrice * qty, fee = notional * FEE_RATE;
  const { account } = await demoState(env);
  if (notional / leverage + fee > account.available) return { refused: refused("demo_insufficient_balance", 409, { available: account.available, required: notional / leverage + fee }) };
  const at = new Date(now).toISOString();
  const fill = { id: "sim-" + oid, orderId: "sim-" + oid, symbol, side, quantity: qty, price: fillPrice, notional, fee, feeRate: FEE_RATE, slippageBps: SLIPPAGE_BPS, filledAt: at };
  // A take-profit on the wrong side of the fill is dropped, so it can never close the trade at once. No stop-loss is kept.
  const position: DemoPosition = { symbol, direction, quantity: qty, entryPrice: fillPrice, markPrice: ref, unrealizedPnl: (ref - fillPrice) * qty * d, entryFee: fee, leverage,
    stop: null, takeProfit: o.takeProfit !== null && (o.takeProfit - fillPrice) * d > 0 ? o.takeProfit : null, openedAt: at, clientOrderId: oid, agentId: o.agentId, strategyId: o.strategyId };
  const value = { ok: true, outcome: "filled", broker: "eti_demo_simulator", mode: "demo", environment: "bitget_demo", simulated: true, exchangeOrderPlaced: false, brokerContacted: false,
    brokerOrderId: fill.orderId, clientOrderId: oid, symbol, side, quantity: qty, referencePrice: ref, order: fill, fill, position, executionSource, at, executedAt: at };
  await kv.put(positionKey(symbol), json(position), TTL);
  await record(kv, oid, at, value);
  await count(kv, 0, 1);
  return { value };
}

/**
 * Fills resting agent orders whose price has been reached, then runs take-profit and TPSL exits. Runs from the one-minute cron.
 * The TPSL level used for an exit always comes from earlier prices; the current price only ratchets it afterwards.
 */
export async function sweepDemoPositions(env: DemoEnv, priceOf: PriceOf, now = Date.now()) {
  const kv = env.ETI_EXECUTION_LOG, closed: string[] = [];
  if (!kv) return closed;
  for (const o of await demoPending(env)) {
    if (now >= o.expiresAt) { await recordUnfilled(kv, o, "expired", "entry price not reached in time", now); await dropPending(kv, o.symbol); continue; }
    if (env.ETI_KILL_SWITCH === "true") continue;
    const price = await priceOf(o.symbol);
    if (!price || (o.side === "buy" ? price > o.limitPrice : price < o.limitPrice)) continue;
    await dropPending(kv, o.symbol);
    if (!(await readPosition(kv, o.symbol))) await open_(env, kv, o, o.limitPrice, price, { actorType: "automation", actorId: o.agentId, strategyId: o.strategyId }, now);
  }
  const base = tpslConfig(env), cfg = { ...base, costPct: Math.max(base.costPct, 2 * (FEE_RATE * 100 + SLIPPAGE_BPS / 100)) };
  for (const p of await demoPositions(env)) {
    const price = await priceOf(p.symbol);
    if (!price) continue;
    const d = sign(p);
    const reason = p.stop !== null && (price - p.stop) * d <= 0 ? "trailing profit stop"
      : p.takeProfit !== null && p.takeProfit !== undefined && (price - p.takeProfit) * d >= 0 ? "take profit" : null;
    if (reason) {
      const exitAt = await executable(env, p.symbol, p.direction === "short", price);
      if (exitAt === null) continue;
      const result = await settle(kv, p.symbol, exitAt, reason, now);
      if (result?.ok) closed.push(p.symbol);
      continue;
    }
    const trail = advanceTrail(p.trail, p.entryPrice, p.direction, price, cfg);
    if (trail.stop !== (p.trail?.stop ?? null) || trail.best !== p.trail?.best) await kv.put(positionKey(p.symbol), json({ ...p, trail, stop: trail.stop }), TTL);
  }
  return closed;
}

export async function closeDemoPosition(env: DemoEnv, symbol: string, fraction: number, priceOf: PriceOf, now = Date.now()) {
  const kv = env.ETI_EXECUTION_LOG;
  if (!kv) return refused("demo_storage_unavailable", 503);
  const p = await readPosition(kv, symbol);
  if (!p) return refused("no_matching_demo_position", 409, { symbol });
  const price = await priceOf(symbol);
  if (!price) return refused("price_unavailable", 503);
  const exitAt = await executable(env, symbol, p.direction === "short", price);
  if (exitAt === null) return refused("demo_market_data_stale", 409, { symbol });
  const result = await settle(kv, symbol, exitAt, "manual close", now, fraction > 0 && fraction < 1 ? p.quantity * fraction : p.quantity, undefined, true);
  return reply(result, result && !result.ok ? 409 : 200);
}

/** GET /api/demo/state (public), POST /api/demo/close and /api/demo/reset (demo session or operator). */
export async function handleDemo(request: Request, env: any, priceOf: PriceOf = marketPrice(env), now = Date.now()): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === "/api/demo/state") {
    if (request.method !== "GET") return reply({ error: "method_not_allowed" }, 405);
    return reply(await demoState(env, priceOf));
  }
  if (path !== "/api/demo/close" && path !== "/api/demo/reset") return reply({ error: "not_found" }, 404);
  if (request.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
  const auth = await authenticate(request, env, now);
  if (!auth.master && !auth.scopes.has("paper") && !auth.scopes.has("testnet")) return reply({ error: "unauthorized" }, 401);
  if (auth.viaCookie && !sameOrigin(request)) return reply({ error: "csrf_origin_mismatch" }, 403);
  if (!auth.master) {
    const limit = await rateLimit(env, "demo:" + (auth.refs.paper || auth.refs.testnet || "anon"), 60, 600, now);
    if (!limit.ok) return reply({ error: "rate_limited" }, 429);
  }
  let body: any;
  try { body = await request.json(); } catch { return reply({ error: "invalid_json" }, 400); }
  if (path === "/api/demo/reset") {
    if (body?.confirm !== "RESET") return reply({ error: "confirmation_required", message: "Send confirm: RESET to erase the demo account." }, 400);
    const kv = env.ETI_EXECUTION_LOG as KV | undefined;
    if (!kv) return refused("demo_storage_unavailable", 503);
    // Any positive starting balance; omitted keeps the current one.
    const startingBalance = body.startingBalance === undefined ? (await readAccount(kv)).startingBalance ?? DEMO_STARTING_BALANCE : Number(body.startingBalance);
    if (!(Number.isFinite(startingBalance) && startingBalance > 0)) return reply({ error: "invalid_starting_balance", message: "Enter a starting balance above zero." }, 400);
    for (const o of await demoPending(env)) await recordUnfilled(kv, o, "cancelled", "Demo account reset", now);
    for (const symbol of TRADING_SYMBOLS) { await dropPosition(kv, symbol); await dropPending(kv, symbol); }
    await kv.put(ACCOUNT_KEY, json({ closed: [], startingBalance }), TTL);
    await kv.put(COUNTS_KEY, json({ orders: 0, fills: 0 }), TTL);
    return reply({ ok: true, ...(await demoState(env)) });
  }
  const symbol = String(body?.symbol ?? "").toUpperCase();
  return closeDemoPosition(env, symbol, Number(body?.fraction ?? 1), priceOf, now);
}
