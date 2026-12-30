/** GET /api/records?mode=demo|live|combined · POST /api/records/reconcile (demo only). */
import { authenticate, isOperator, rateLimit, sameOrigin } from "../auth/session.ts";
import { tradeHistory } from "../trade-desk/history.ts";
import { backfill } from "./backfill.ts";
import { readRows, type Mode } from "./ledger.ts";
import { lastReconciliation, reconcileDemo } from "./reconcile.ts";
import { summarise, unique } from "./report.ts";

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });

export async function handleRecords(request: Request, env: any): Promise<Response> {
  const url = new URL(request.url), auth = await authenticate(request, env), operator = isOperator(auth);
  if (url.pathname === "/api/records/reconcile") {
    if (request.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
    // Importing writes records, so it needs the operator.
    if (!operator) return reply({ error: "unauthorized", message: "Reconciling needs the API token." }, 401);
    if (auth.viaCookie && !sameOrigin(request)) return reply({ error: "csrf_origin_mismatch" }, 403);
    if (!(await rateLimit(env, "records:reconcile", 12, 600, Date.now())).ok) return reply({ error: "rate_limited" }, 429);
    const text = await request.text();
    if (text.length > 4_000_000) return reply({ error: "payload_too_large" }, 413);
    let body: any = null;
    if (text) try { body = JSON.parse(text); } catch { return reply({ error: "invalid_json" }, 400); }
    const payload = body && ["positions", "orders", "fills"].some((k) => Array.isArray(body[k]))
      ? Object.fromEntries(["positions", "orders", "fills"].map((k) => [k, Array.isArray(body[k]) ? body[k].slice(0, 2000) : []])) : undefined;
    const recovered = await backfill(env);
    const result = await reconcileDemo(env, { payload });
    return reply({ ...result, recovered }, result.ok ? 200 : 503);
  }
  if (url.pathname !== "/api/records") return reply({ error: "not_found" }, 404);
  if (request.method !== "GET") return reply({ error: "method_not_allowed" }, 405);
  const wanted = url.searchParams.get("mode") ?? "demo";
  if (!["demo", "live", "combined"].includes(wanted)) return reply({ error: "invalid_mode" }, 400);
  if (!operator && (wanted !== "demo" || (!auth.open && !auth.scopes.has("paper")))) return reply({ error: "unauthorized", message: wanted === "demo" ? "Start a demo session to see demo records." : "Sign in to see live records." }, 401);
  const load = async (mode: Mode) => {
    const [rows, history] = await Promise.all([readRows(env, mode).catch(() => null), tradeHistory(env, mode)]);
    const warnings = [...history.warnings, ...(rows ? [] : ["The execution ledger could not be read (is migration 0023 applied?)"])];
    return { summary: summarise(rows ?? [], history.trades), records: unique(rows ?? []).slice(0, 500), trades: history.trades.slice(0, 200), warnings, ...(mode === "demo" ? { reconciliation: await lastReconciliation(env) } : {}) };
  };
  if (wanted !== "combined") return reply({ mode: wanted, ...(await load(wanted as Mode)) });
  const [demo, live] = await Promise.all([load("demo"), load("live")]);
  return reply({ mode: "combined", demo, live });
}
