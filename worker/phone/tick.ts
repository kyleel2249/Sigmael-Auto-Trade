/**
 * POST /api/phone/tick — while phone-only execution is on, the app drives what the Cron Triggers used to execute:
 * Demo exits and resting fills, and the paper and testnet books. Replies with how much Demo exposure is still open.
 */
import { demoState, marketPrice, sweepDemoPositions } from "../demo-simulator.ts";
import { acquireLock } from "../execution-lock.ts";
import { runFuturesMonitor } from "../futures-monitor.ts";
import { runPortfolioCycle } from "../portfolio/routes.ts";
import { runPerpCycle } from "../perp/routes.ts";
import { enforceLiveTpsl } from "../trade-desk/tpsl-live.ts";

const EVERY_MS = 20_000;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });

/** True when a trailing-stop pass would write to a demo venue from the server. */
export const demoVenueWrites = (env: any): boolean => env?.BITGET_DEMO_TRADING === "true" || env?.OANDA_ENVIRONMENT === "practice";

/** One caller per interval: the D1 lock is left to expire, so it both throttles and prevents overlapping passes. */
async function claim(env: any, now: number): Promise<boolean> {
  if (env.ETI_PORTFOLIO_DB?.prepare) return (await acquireLock(env.ETI_PORTFOLIO_DB, "phone-tick", EVERY_MS, now).catch(() => null)) !== null;
  const last = Number(await env.ETI_EXECUTION_LOG.get("phone:tick")) || 0;
  if (now - last < EVERY_MS) return false;
  await env.ETI_EXECUTION_LOG.put("phone:tick", String(now), { expirationTtl: 3600 });
  return true;
}

export async function phoneTick(request: Request, env: any, now = Date.now()): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!env.ETI_EXECUTION_LOG) return json({ error: "storage_not_configured" }, 503);
  const ran = await claim(env, now), failed: string[] = [];
  if (ran) {
    const jobs: [string, () => Promise<unknown>][] = [
      ["demo", () => sweepDemoPositions(env, marketPrice(env), now)],
      ["futures", () => runFuturesMonitor(env, now)],
      ["portfolio", () => runPortfolioCycle(env)],
      ["perp", () => runPerpCycle(env)],
    ];
    if (demoVenueWrites(env)) jobs.push(["tpsl", () => enforceLiveTpsl(env)]);
    await Promise.all(jobs.map(([name, run]) => run().catch((e) => { failed.push(name); console.error("phone tick", name, e instanceof Error ? e.message : e); })));
  }
  const demo = await demoState(env);
  return json({ ok: failed.length === 0, ran, failed, open: demo.positions.length + demo.pending.length });
}
