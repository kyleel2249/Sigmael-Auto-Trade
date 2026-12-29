/**
 * Phone-app-only execution (ETI_PHONE_ONLY). Orders are placed, changed, closed or cancelled only while the Sigmael
 * app is asking: browsers are refused and the Cron Triggers execute nothing. Stopping or pausing stays open to all.
 *
 * The app is recognised by its User-Agent. That keeps browsers and timers out, but it is not authentication: a caller
 * who forges it reaches only simulated books, because real-money orders are signed with the key held on the phone.
 */
export const APP_AGENT = "SigmaelApp";

export const phoneOnly = (env: unknown): boolean => (env as { ETI_PHONE_ONLY?: string } | undefined)?.ETI_PHONE_ONLY === "true";

export const fromApp = (request: Request): boolean => (request.headers.get("user-agent") ?? "").includes(APP_AGENT);

const EXECUTION = [
  /^\/api\/orders(\/live)?$/, /^\/api\/trading\//, /^\/api\/command$/, /^\/api\/autotrade$/, /^\/api\/phone\/tick$/,
  /^\/api\/demo\/(close|reset)$/, /^\/api\/agents\/(futures\/)?execute$/, /^\/api\/futures\/(monitor\/run|positions)$/,
  /^\/api\/perp\/(order|close|cancel|sync)$/, /^\/api\/portfolio\/(cancel|sync|autonomy)$/, /^\/api\/paper\/tick$/,
  /^\/api\/omnisignal\/(execute|manage)$/, /^\/api\/gainz\/execute$/,
];

/** The refusal to send, or null when the request may go ahead. */
export async function refuseOutsideApp(request: Request, env: unknown): Promise<Response | null> {
  if (!phoneOnly(env) || ["GET", "HEAD", "OPTIONS"].includes(request.method) || fromApp(request)) return null;
  const path = new URL(request.url).pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  if (!EXECUTION.some((route) => route.test(path))) return null;
  // Turning the agents off must work from anywhere.
  if (path === "/api/autotrade" && ((await request.clone().json().catch(() => null)) as { action?: string } | null)?.action === "stop") return null;
  return new Response(JSON.stringify({ error: "phone_app_only", broker_contacted: false, message: "Orders and trades are made only in the Sigmael Android app. Nothing was sent." }),
    { status: 403, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}
