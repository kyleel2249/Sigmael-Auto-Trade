/** The agent planner, bundled to run inside the app. Network: public Bitget reads only. */
import { phonePlan } from "../../worker/phone/plan.ts";
import main from "../../worker/main.ts";
import { withDefaultVars } from "../../worker/config/defaults.ts";
import { withD1KvCompatibility } from "../../worker/storage/d1-kv.ts";

declare const __VARS__: Record<string, string>;
const g = globalThis as any;

g.fetch = async (input: any, init?: any) => {
  const url = new URL(typeof input === "string" ? input : input.url ?? String(input));
  const method = String(init?.method ?? input?.method ?? "GET").toUpperCase();
  if (method !== "GET" || (url.hostname !== "api.bitget.com" && url.hostname !== "capi.bitget.com")) throw new Error("blocked: only Bitget reads are allowed (" + url.hostname + ")");
  const reply = JSON.parse(g.SigmaelNative.get(url.href));
  return new Response(reply.body, { status: reply.status, headers: { "content-type": "application/json" } });
};
Object.defineProperty(g, "caches", { configurable: true, value: { default: { match: async () => undefined, put: async () => {}, delete: async () => false } } });

g.sigmaelPlan = async (body: string) => {
  try {
    const raw: any = { ...__VARS__ };
    const env: any = withD1KvCompatibility(withDefaultVars(raw));
    const request = new Request("https://phone.local/api/agents/phone-plan", { method: "POST", body });
    const response = await phonePlan(request, env, raw, (r: Request, scoped: any) => main.fetch(r, scoped));
    g.SigmaelNative.done(response.status, await response.text());
  } catch (e: any) {
    g.SigmaelNative.done(500, JSON.stringify({ error: "engine", message: String(e?.message ?? e) }));
  }
};
