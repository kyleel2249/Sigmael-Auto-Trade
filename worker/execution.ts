import { unresolvedUnknown, unknownMessage } from "./trade-desk/unknown.ts";
/**
 * ETI execution gateway: ETI Internal Paper and explicitly confirmed Bitget USDT-futures Live.
 *
 * New Alpaca and Binance entries are retired; legacy positions remain close-only. No withdrawal, transfer, funding or wallet endpoints are exposed.
 *
 * Every order is checked in-process, in this order, before a broker is contacted (see safeguards.ts):
 *   kill switch -> bearer auth -> audit log bound -> valid order -> quantity cap -> broker configured ->
 *   duplicate protection -> readiness (advisory by default) -> paper balance / holdings -> broker.
 * A refusal at any step never reaches the broker and is written to the audit log under "reject:".
 * No separately hosted risk service is required.
 */
import { checkPublicLiveOrder } from "./public-limits.ts";
import { marketRiskReview } from "./markets.ts";
import { placeBitgetLiveOrder } from "./bitget/trading.ts";
import { marketPrice, placeDemoSimulatedOrder } from "./demo-simulator.ts";
import { placeOandaLiveOrder } from "./oanda.ts";
import { isAllowedPortfolioSymbol, tradingAssignmentByAgentId } from "./agents/portfolio-config.ts";
import { journalExecution, journalRejection } from "./journal/hooks.ts";
import { readinessForOrder } from "./readiness/api.ts";
import { authenticate, can, isOperator, type EnvScope } from "./auth/session.ts";
import { credentialReport, markInvalid } from "./auth/credentials.ts";
import { placeInternal, recordExchangeOrder, type EngineEnv } from "./portfolio/engine.ts";
import {
  AUDIT_TTL_SECONDS, ALPACA_PAPER_BASE, BINANCE_TESTNET_BASE, duplicateWindowSeconds, evaluateFunds, hmacHex, legacyGatewayConfigPresent, loadPaperAccount,
  recordRejection, releaseReservation, reserveOrder, settleReservation, summariseRequest, summariseSource,
  type FundsEvidence, type OrderFacts, type Reservation, type SafeKV,
} from "./safeguards.ts";

/** off | advisory (default: readiness is recorded on every order, never blocks) | enforce (AVOID TRADING and HIGH RISK block orders; a readiness failure blocks too) */
export type ReadinessGateMode = "off" | "advisory" | "enforce";
export interface ExecutionEnv {
  ETI_READINESS_GATE?: string;
  ETI_EXECUTION_TOKEN?: string;
  ALPACA_API_KEY?: string;
  ALPACA_SECRET_KEY?: string;
  ALPACA_DATA_FEED?: string;
  BINANCE_API_KEY?: string;
  BINANCE_SECRET_KEY?: string;
  BITGET_API_KEY?: string;
  BITGET_API_SECRET?: string;
  BITGET_API_PASSPHRASE?: string;
  BITGET_KEY?: string;
  BITGET_ACCESS_KEY?: string;
  BITGET_SECRET_KEY?: string;
  BITGET_SECRET?: string;
  BITGET_PASSPHRASE?: string;
  ETI_BITGET_LIVE_ENABLED?: string;
  ETI_BITGET_EGRESS_VERIFIED?: string;
  ETI_BITGET_MAX_LEVERAGE?: string;
  ETI_BITGET_MAX_NOTIONAL_USDT?: string;
  OANDA_API_TOKEN?: string;
  OANDA_ACCOUNT_ID?: string;
  OANDA_ENVIRONMENT?: "live" | "practice";
  OANDA_LIVE_ENABLED?: string;
  OANDA_EGRESS_VERIFIED?: string;
  ETI_OANDA_MAX_UNITS?: string;
  ETI_MAX_ORDER_QUANTITY?: string;
  ETI_KILL_SWITCH?: string;
  /** Seconds in which an identical order from the same actor is refused as an accidental duplicate (default 60, 0 disables). */
  ETI_DUPLICATE_WINDOW_SECONDS?: string;
  /** Global legacy switch is ignored; Bitget live execution is controlled separately by ETI_BITGET_LIVE_ENABLED. */
  ETI_LIVE_TRADING_ENABLED?: string;
  ETI_EXECUTION_LOG?: KVNamespace;
  /** Cloudflare secret used to sign execution sessions (a random key is kept in KV when unset). */
  ETI_SESSION_SECRET?: string;
  ETI_SESSION_SECRET_PREVIOUS?: string;
  /** off | paper | paper_testnet (default). */
  ETI_AUTO_SESSIONS?: string;
  ETI_OPEN_TRADING?: string;
  ETI_KEY_ROTATION_DAYS?: string;
  ETI_ROUND_TRIP_COST_BPS?: string;
  /** Simulated starting balance (default 10000), fee and slippage in basis points for the internal paper venue. */
  ETI_PAPER_START_BALANCE?: string;
  ETI_PAPER_FEE_BPS?: string;
  ETI_PAPER_SLIPPAGE_BPS?: string;
}
const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : NaN);
const safeOrderId = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_-]{8,36}$/.test(value);
const maxQuantity = (env: ExecutionEnv) => Number(env.ETI_MAX_ORDER_QUANTITY ?? "100");
const readinessMode = (env: ExecutionEnv): ReadinessGateMode => {
  const raw = (env.ETI_READINESS_GATE || "advisory").toLowerCase();
  return raw === "off" || raw === "enforce" ? raw : "advisory";
};
export const EXEC_ENVIRONMENTS = ["internal_paper", "exchange_testnet", "bitget_demo", "live"] as const;
export type ExecEnvironment = typeof EXEC_ENVIRONMENTS[number];
export interface ExecDeps { now?: () => number; fetchImpl?: typeof fetch; priceOf?: (symbol: string) => Promise<number | null> }
interface KVList extends SafeKV {
  list(o: { prefix: string; limit?: number; cursor?: string }): Promise<{ keys: { name: string }[]; list_complete?: boolean; cursor?: string }>;
}

export async function authorized(req: Request, env: ExecutionEnv): Promise<boolean> {
  const token = env.ETI_EXECUTION_TOKEN;
  const supplied = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token || !supplied || supplied.length !== token.length) return false;
  const [a, b] = await Promise.all([token, supplied].map((v) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(v))));
  const aa = new Uint8Array(a), bb = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < aa.length; i++) diff |= aa[i] ^ bb[i];
  return diff === 0;
}

/** Public, secret-free description of how orders are handled. The dashboard renders this verbatim. */
export function executionStatus(env: ExecutionEnv) {
  const cap = maxQuantity(env);
  const bitgetKey = env.BITGET_API_KEY || env.BITGET_KEY || env.BITGET_ACCESS_KEY;
  const bitgetSecret = env.BITGET_API_SECRET || env.BITGET_SECRET_KEY || env.BITGET_SECRET;
  const bitgetPassphrase = env.BITGET_API_PASSPHRASE || env.BITGET_PASSPHRASE;
  const bitgetMissingCredentials = [!bitgetKey ? "API key" : null, !bitgetSecret ? "API secret" : null, !bitgetPassphrase ? "API passphrase" : null].filter(Boolean);
  const oandaConfigured = !!(env.OANDA_API_TOKEN && env.OANDA_ACCOUNT_ID);
  const bitgetConfigured = bitgetMissingCredentials.length === 0;
  return {
    mode: env.ETI_BITGET_LIVE_ENABLED === "true" && env.ETI_BITGET_EGRESS_VERIFIED === "true" ? "bitget_live_plus_paper_testnet" : "paper_testnet_only",
    live_trading_enabled: env.ETI_BITGET_LIVE_ENABLED === "true",
    live_trading_available: env.ETI_BITGET_LIVE_ENABLED === "true" && bitgetConfigured && env.ETI_BITGET_EGRESS_VERIFIED === "true",
    bitget_live_enabled: env.ETI_BITGET_LIVE_ENABLED === "true",
    bitget_egress_verified: env.ETI_BITGET_EGRESS_VERIFIED === "true",
    bitget_configured: bitgetConfigured,
    oanda_live_enabled: false,
    oanda_egress_verified: false,
    oanda_configured: oandaConfigured,
    oanda_live_available: false,
    legacy_oanda_close_only_configured: oandaConfigured,
    bitget_missing_credentials: bitgetMissingCredentials,
    bitget_max_leverage: Math.min(150, Math.max(1, Number(env.ETI_BITGET_MAX_LEVERAGE || 150))),
    live_flag_ignored: env.ETI_LIVE_TRADING_ENABLED === "true",
    external_risk_gateway: false,
    legacy_gateway_config_ignored: legacyGatewayConfigPresent(env),
    safeguards: {
      engine: "in_process",
      kill_switch: env.ETI_KILL_SWITCH === "true",
      valid_order_checks: true,
      max_order_quantity: Number.isFinite(cap) && cap > 0 ? cap : null,
      balance_check: true,
      holdings_check: true,
      duplicate_protection: true,
      duplicate_window_seconds: duplicateWindowSeconds(env),
      rejection_audit: !!env.ETI_EXECUTION_LOG,
    },
    readiness_gate: readinessMode(env),
    alpaca_paper_configured: !!(env.ALPACA_API_KEY && env.ALPACA_SECRET_KEY),
    binance_testnet_configured: !!(env.BINANCE_API_KEY && env.BINANCE_SECRET_KEY),
    audit_log_configured: !!env.ETI_EXECUTION_LOG,
    kill_switch: env.ETI_KILL_SWITCH === "true",
    withdrawal_permissions: false,
    transfers: false,
    internal_paper_available: true,
    auto_sessions: env.ETI_AUTO_SESSIONS || "paper_testnet",
  };
}

const isoOf = (key: string, prefix: string) => key.slice(prefix.length, prefix.length + 24);
/** Environment a stored record belongs to (refusal records carry only a mode). */
const environmentOf = (r: any): ExecEnvironment | "any" =>
  r.environment || (r.mode === "live" ? "live" : r.mode === "internal_paper" ? "internal_paper" : r.mode === "paper" || r.mode === "testnet" ? "exchange_testnet" : "any");
/** Newest-first page of audit records (executed and refused) across the given environments. KV lists keys oldest-first, so keys are listed (1 subrequest per 1000) and only the newest `limit` are fetched. */
async function newestRecords(kv: KVList, want: ExecEnvironment[], limit: number): Promise<any[]> {
  const prefixes = new Set<string>(["reject:"]);
  for (const e of want) prefixes.add(e === "internal_paper" ? "exec:paper:rec:" : e === "live" ? "exec:live:rec:" : "order:");
  const names: { name: string; at: string }[] = [];
  for (const prefix of prefixes) {
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const l = await kv.list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) });
      for (const k of l.keys) names.push({ name: k.name, at: isoOf(k.name, prefix) });
      if (l.list_complete !== false || !l.cursor) break;
      cursor = l.cursor;
    }
  }
  names.sort((a, b) => b.at.localeCompare(a.at));
  const rows = await Promise.all(names.slice(0, limit * 2).map(async (k) => { try { return JSON.parse((await kv.get(k.name)) || "null"); } catch { return null; } }));
  return rows.filter(Boolean)
    .filter((r) => { const env = environmentOf(r); return env === "any" || want.includes(env); })
    .map((r) => ({ ...r, outcome: r.outcome ?? "executed", at: r.executedAt ?? r.at }))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, limit);
}


export async function handleExecution(req: Request, env: ExecutionEnv, deps: ExecDeps = {}): Promise<Response> {
  const url = new URL(req.url), now = (deps.now ?? Date.now)(), fetchImpl = deps.fetchImpl ?? fetch;
  if (url.pathname === "/api/execution/status" && req.method === "GET") return reply(executionStatus(env));
  if (url.pathname === "/api/execution/history") {
    if (req.method !== "GET") return reply({ error: "method_not_allowed" }, 405);
    const auth = await authenticate(req, env, now);
    if (!auth.master && auth.scopes.size === 0) return reply({ error: "unauthorized" }, 401);
    if (!env.ETI_EXECUTION_LOG) return reply({ error: "audit_log_not_configured" }, 503);
    // Separate records per environment. A session sees only its own environment; the master token may ask for any.
    const asked = url.searchParams.get("environment");
    const allowed: ExecEnvironment[] = auth.master ? [...EXEC_ENVIRONMENTS] : [...(auth.scopes.has("paper") ? ["internal_paper" as const] : []), ...(auth.scopes.has("testnet") ? ["exchange_testnet" as const] : []), ...(auth.scopes.has("paper") || auth.scopes.has("testnet") ? ["bitget_demo" as const] : [])];
    if (asked && !(allowed as string[]).includes(asked)) return reply({ error: "environment_scope_mismatch", allowed }, 403);
    const want: ExecEnvironment[] = asked ? [asked as ExecEnvironment] : allowed;
    const limit = Math.max(1, Math.min(100, Math.floor(Number(url.searchParams.get("limit") || 40)) || 40));
    const records = await newestRecords(env.ETI_EXECUTION_LOG as unknown as KVList, want, limit);
    return reply({ environments: want, records, count: records.length, limit, note: "Executed orders and refused orders (outcome 'rejected': never sent to a broker), newest first." });
  }
  if (url.pathname !== "/api/orders" && url.pathname !== "/api/orders/live") return reply({ error: "not_found" }, 404);
  if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
  if (env.ETI_KILL_SWITCH === "true") {
    // The refusal is still part of the permanent journal, but only for a caller that proved who they are (no unauthenticated writes).
    try {
      const a = await authenticate(req, env as any, now);
      if (a.master || a.scopes.size > 0) {
        const b: any = await req.clone().json().catch(() => ({})), at = new Date(now).toISOString();
        await journalRejection(env, "reject:" + at + ":killswitch", { outcome: "rejected", stage: "kill_switch", error: "execution_disabled", reasons: ["Emergency kill switch is active"], brokerContacted: false, at, request: summariseRequest(b), executionSource: summariseSource(b?.executionSource) });
      }
    } catch { /* never changes the refusal */ }
    return reply({ error: "execution_disabled", reason: "Emergency kill switch is active" }, 423);
  }
  const auth = await authenticate(req, env, now);
  if (!auth.master && auth.scopes.size === 0) return reply({ error: "unauthorized", message: "No valid ETI session or execution token. Open the dashboard to start an automatic session." }, 401);
  if (url.pathname === "/api/orders/live") {
    let liveBody: any;
    try { liveBody = await req.json(); } catch { return reply({ error: "invalid_json" }, 400); }
    const liveSymbol = typeof liveBody?.symbol === "string" ? liveBody.symbol.toUpperCase() : "";
    const liveCloseOnly = liveBody?.tradeSide === "close" || liveBody?.reduceOnly === true;
    const liveBroker = String(liveBody?.broker ?? "bitget").toLowerCase();
    const bitgetDemo = liveBroker === "bitget_demo";
    if (!auth.agent && !auth.open && !isOperator(auth) && !auth.master && !(bitgetDemo && (auth.scopes.has("paper") || auth.scopes.has("testnet")))) return reply({ error: "live_requires_operator", broker_contacted: false, message: "Live orders require an operator; Bitget Demo orders require a dedicated exchange-demo session." }, 403);
    if (liveBroker !== "bitget" && !bitgetDemo && !liveCloseOnly) return reply({ error: "legacy_broker_entries_retired", broker_contacted: false }, 410);
    if (bitgetDemo && !auth.scopes.has("testnet") && !auth.scopes.has("paper") && !auth.master && !isOperator(auth) && !auth.agent) return reply({ error: "demo_requires_exchange_session", broker_contacted: false }, 403);
    if (!isAllowedPortfolioSymbol(liveSymbol) && !liveCloseOnly) return reply({ error: "portfolio_not_enabled", allowedSymbols: ["XAUUSDT", "GBPUSDUSDT", "EURUSDUSDT"], broker_contacted: false }, 403);
    const liveActorId = liveBody?.executionSource?.actorId;
    const liveAssignment = typeof liveActorId === "string" ? tradingAssignmentByAgentId(liveActorId) : null;
    const liveStrategy = liveBody?.strategyId ?? liveBody?.executionSource?.strategyId;
    const liveInterval = liveBody?.interval ?? liveBody?.timeframe;
    const liveAssignmentMatches = !!liveAssignment && (liveBroker === "bitget" || bitgetDemo) &&
      liveAssignment.symbol === liveSymbol &&
      liveAssignment.sides.includes(String(liveBody?.side ?? "").toUpperCase()) &&
      liveStrategy === liveAssignment.strategy &&
      liveInterval === liveAssignment.interval;
    if (!liveCloseOnly && (!liveAssignmentMatches || (!auth.agent && !isOperator(auth) && !auth.open && !(bitgetDemo && (auth.scopes.has("paper") || auth.scopes.has("testnet")))))) return reply({ error: "trading_agent_assignment_mismatch", broker_contacted: false }, 403);
    if ((liveBroker === "bitget" || bitgetDemo) && liveBody?.bitgetMarket !== "usdt-futures") return reply({ error: "portfolio_contract_type_not_enabled", required: "usdt-futures", broker_contacted: false }, 400);
    if (!auth.agent && (liveBody?.broker === "bitget" || liveBody?.broker === "oanda")) {
      const checked = await checkPublicLiveOrder(env as any, liveBody, now, deps.priceOf);
      if (!checked.ok) return reply({ ok: false, error: checked.error, message: checked.message, broker_contacted: false }, checked.status);
      liveBody = checked.body;
    }
    if (liveBody?.broker === "bitget") return placeBitgetLiveOrder(env as any, liveBody, deps);
    if (liveBody?.broker === "bitget_demo") {
      // Only the Worker's own agents may supply the fill price. Everyone else gets the current market price.
      if (!auth.agent) {
        const price = await (deps.priceOf ?? marketPrice(env))(liveSymbol);
        if (!price) return reply({ error: "price_unavailable", simulated: true, broker_contacted: false }, 503);
        liveBody = { ...liveBody, referencePrice: price };
      }
      // Only a Worker agent's order may wait for its price; a caller cannot ask for this.
      return placeDemoSimulatedOrder(env as any, { ...liveBody, restIfUnreached: !!auth.agent }, now);
    }
    if (liveBody?.broker === "oanda") return placeOandaLiveOrder(env as any, liveBody, deps);
    return reply({ error: "live_broker_not_supported", message: "Select a configured live venue adapter. Bitget supports spot/margin/perpetual futures; OANDA supports only instruments listed and tradeable on the connected account." }, 423);
  }
  if (!env.ETI_EXECUTION_LOG) return reply({ error: "audit_log_not_configured", message: "Configure the ETI_EXECUTION_LOG KV binding before submitting orders." }, 503);
  const kv = env.ETI_EXECUTION_LOG as unknown as KVList;

  let body: any;
  try { body = await req.json(); } catch { return reply({ error: "invalid_json" }, 400); }
  const broker = body?.broker, symbol = typeof body?.symbol === "string" ? body.symbol.toUpperCase() : "";
  const side = body?.side, type = body?.type ?? "market", quantity = num(body?.quantity), clientOrderId = body?.clientOrderId;
  const source = body?.executionSource;
  return reply({ error: "broker_retired", message: "Only Bitget Live, OANDA and the Demo wallet accept orders.", broker_contacted: false }, 410);
}
