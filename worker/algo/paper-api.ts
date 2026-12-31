// Authenticated strategy analysis API. It holds no account: there is no balance, position or order here.
//   POST /api/paper/evaluate   {symbol, strategy}   read-only signal analysis
//   GET  /api/paper/params, POST .../propose|promote|rollback
//   GET  /api/paper/calibration
import type { ExecutionEnv } from "../execution.ts";
import { authenticate, can } from "../auth/session.ts";
import type { MarketEnv } from "../market.ts";
import type { Strategy } from "./timeframes.ts";
import { STRATEGIES } from "./omni-api.ts";
import { loadSignalInputs } from "./market-inputs.ts";
import { expectancyFor, expectancyOptions } from "./expectancy.ts";
import { costBpsFrom, runOmnisignal } from "./omnisignal.ts";
import { activeOptions, paramsOp } from "./params.ts";
import { raiseAlerts } from "./alerts.ts";
import { loadCalibration } from "./calibration.ts";
import type { KVLike } from "./paper.ts";
import { TRADING_SYMBOLS } from "../agents/portfolio-config.ts";

export interface PaperEnv extends ExecutionEnv, MarketEnv { ETI_PAPER_AUTOEXECUTE?: string; ETI_ROUND_TRIP_COST_BPS?: string; ETI_PAPER_RISK_FRACTION?: string; ETI_PAPER_MAX_NOTIONAL_FRACTION?: string; ETI_PAPER_MAX_OPEN_POSITIONS?: string; ETI_PAPER_MAX_DAILY_LOSS_PCT?: string; ETI_PAPER_MAX_CONSECUTIVE_LOSSES?: string; ETI_RISK_PER_TRADE?: string; ETI_RISK_MAX_NOTIONAL?: string; ETI_RISK_MAX_POSITIONS?: string; ETI_RISK_MAX_DAILY_LOSS?: string; ETI_RISK_MAX_CONSECUTIVE_LOSSES?: string }
export interface PaperDeps { now?: () => number; fetchImpl?: typeof fetch }

const HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body, (k, v) => (v === Infinity ? "Infinity" : v)), { status, headers: HEADERS });

export async function handlePaper(req: Request, env: PaperEnv, deps: PaperDeps = {}): Promise<Response> {
  const url = new URL(req.url), now = (deps.now ?? Date.now)(), path = url.pathname.replace(/\/+$/, "");
  const known: Record<string, string> = { "/api/paper/evaluate": "POST", "/api/paper/params": "GET", "/api/paper/params/propose": "POST", "/api/paper/params/promote": "POST", "/api/paper/params/rollback": "POST", "/api/paper/calibration": "GET" };
  if (!(path in known)) return reply({ error: "not_found" }, 404);
  { const a = await authenticate(req, env, now); if (!can(a, "paper")) return reply({ error: a.scopes.size ? "environment_scope_mismatch" : "unauthorized", message: "The strategy analysis API needs an INTERNAL PAPER session or the master execution token." }, a.scopes.size ? 403 : 401); }
  if (req.method !== known[path]) return reply({ error: "method_not_allowed", allowed: known[path] }, 405);
  const body: any = req.method === "POST" ? await req.json().catch(() => null) : {};
  if (req.method === "POST" && (body === null || typeof body !== "object")) return reply({ error: "invalid_json_body" }, 400);
  if (path === "/api/paper/evaluate" && body?.execute === true) return reply({ error: "legacy_autonomous_trader_retired", message: "New entries are restricted to the six registered portfolio agents or authenticated manual orders.", allowedSymbols: TRADING_SYMBOLS }, 403);
  if (!env.ETI_EXECUTION_LOG) return reply({ error: "audit_log_not_configured", message: "Bind the ETI_EXECUTION_LOG KV namespace; strategy parameters are stored there." }, 503);
  const kv = env.ETI_EXECUTION_LOG as unknown as KVLike;
  const symbolOf = () => String(body?.symbol ?? "XAUUSDT").toUpperCase();
  const validSymbol = (s: string) => /^[A-Z0-9]{5,20}$/.test(s);
  if (path === "/api/paper/calibration") { const t = await loadCalibration(kv as any).catch(() => null); return reply({ table: t, status: t?.status ?? "uncalibrated" }); }
  if (path.startsWith("/api/paper/params")) { const r = await paramsOp(path.split("/").pop() === "params" ? "get" : (path.split("/").pop() as "propose" | "promote" | "rollback"), env.ETI_EXECUTION_LOG as any, body, now);
    const op = path.split("/").pop();
    if (r.status === 200 && (op === "promote" || op === "rollback")) await raiseAlerts(env as any, [{ type: "parameter_change", severity: "warning", title: op === "promote" ? "A challenger configuration was promoted to champion" : "The champion configuration was rolled back", detail: `Active configuration is now "${(r.body as any)?.promoted?.name ?? (r.body as any)?.restored?.name ?? (r.body as any)?.champion?.name ?? "?"}". ${op === "promote" ? "Approved by " + String(body?.approver ?? "?") + "." : "Reason: " + String(body?.reason ?? "manual rollback").slice(0, 200)}`, dedupeKey: `params:${op}:${now}` }], { fetchImpl: deps.fetchImpl, now: () => now });
    return reply(r.body, r.status); }

  const symbol = symbolOf();
  if (!validSymbol(symbol)) return reply({ error: "invalid_symbol" }, 400);

  const strategy = String(body?.strategy ?? "intraday") as Strategy;
  if (!STRATEGIES.includes(strategy)) return reply({ error: "invalid_strategy", strategies: STRATEGIES }, 400);
  if (body?.execute !== undefined && typeof body.execute !== "boolean") return reply({ error: "invalid_request", message: "'execute' must be boolean" }, 400);
  const r = await evaluateSymbol(env, symbol, strategy, body?.execute === true, now, deps.fetchImpl);
  return reply(r.body, r.status);
}

export interface OpResult { status: number; body: Record<string, unknown> }
/** Read-only legacy signal analysis. The generic strategy runner has no trading authority. */
export async function evaluateSymbol(env: PaperEnv, symbol: string, strategy: Strategy, execute: boolean, now: number, fetchImpl?: typeof fetch): Promise<OpResult> {
  if (execute) return { status: 403, body: { error: "legacy_autonomous_trader_retired", allowedSymbols: TRADING_SYMBOLS, submitsOrder: false } };
  let active; try { active = await activeOptions(env.ETI_EXECUTION_LOG as any, () => now); } catch { return { status: 503, body: { error: "params_unavailable", message: "The parameter registry could not be read, so no new analysis or entry is made.", submitsOrder: false } }; }
  const { version, name, ...opts } = active;
  const inputs = await loadSignalInputs(env, symbol, strategy, null, now, "spot", undefined, fetchImpl);
  if ("error" in inputs) return { status: 503, body: { decision: "DATA_UNRELIABLE", ...inputs, parameters: { version, name }, executed: false, event: null, submitsOrder: false } };
  const plan = runOmnisignal({ symbol, strategy, candles: inputs.candles, depth: inputs.depth, now }, { roundTripCostBps: costBpsFrom(env), ...opts, ...expectancyOptions(await expectancyFor(env, strategy, symbol, now)) });
  const out: Record<string, unknown> = { symbol, strategy, parameters: { version, name }, plan, executed: false, event: null, submitsOrder: false };
  return { status: 200, body: out };
}

/** Shape of a scheduled-pass summary, read by the alert rules. */
export interface CycleItem { symbol: string; action: "tick" | "evaluate"; decision?: string; event?: string; reasons?: string[]; events?: string[]; error?: string }
export interface CycleSummary { ran: boolean; reason?: string; at: string; items: CycleItem[] }
