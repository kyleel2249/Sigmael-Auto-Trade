import test from "node:test";
import assert from "node:assert/strict";
import app from "../root.ts";
import { APP_AGENT, refuseOutsideApp } from "./only.ts";
import { serverExecutionOff } from "../server-execution.ts";

const on = { ETI_PHONE_ONLY: "true" };
const post = (path: string, agent?: string, body: unknown = {}) =>
  new Request("https://e.test" + path, { method: "POST", headers: { "content-type": "application/json", ...(agent ? { "user-agent": agent } : {}) }, body: JSON.stringify(body) });
const ORDER_ROUTES = ["/api/orders", "/api/orders/live", "/api/orders/live/", "/api/command", "/api/autotrade", "/api/demo/close", "/api/demo/reset", "/api/agents/execute",
  "/api/agents/futures/execute", "/api/perp/order", "/api/perp/close", "/api/perp/cancel", "/api/portfolio/cancel", "/api/omnisignal/execute", "/api/gainz/execute", "/api/phone/tick"];

test("browsers cannot reach any order route; the app can", async () => {
  for (const path of ORDER_ROUTES) {
    assert.equal((await refuseOutsideApp(post(path, "Mozilla/5.0"), on))?.status, 403, path);
    assert.equal(await refuseOutsideApp(post(path, APP_AGENT + "/1"), on), null, path);
    assert.equal(await refuseOutsideApp(post(path, "Mozilla/5.0 (Linux; Android 15) wv " + APP_AGENT), on), null, path);
  }
});

test("reading, analysis and stopping the agents stay open, and the rule can be switched off", async () => {
  assert.equal(await refuseOutsideApp(new Request("https://e.test/api/command"), on), null);
  for (const path of ["/api/agents/analyze", "/api/omnisignal", "/api/perp/preview", "/api/agents/phone-plan"]) assert.equal(await refuseOutsideApp(post(path), on), null, path);
  assert.equal(await refuseOutsideApp(post("/api/autotrade", undefined, { action: "stop" }), on), null);
  assert.equal(await refuseOutsideApp(post("/api/orders/live"), { ETI_PHONE_ONLY: "false" }), null);
});

test("the deployed Worker applies the rule by default, and it overrides server execution", async () => {
  const res = await app.fetch(post("/api/orders/live", "Mozilla/5.0"), {});
  assert.equal(res.status, 403);
  assert.equal(((await res.json()) as any).error, "phone_app_only");
  assert.equal(serverExecutionOff({ ETI_PHONE_ONLY: "true", ETI_SERVER_EXECUTION: "true" }), true);
});

test("the phone tick is app-only and reports open Demo exposure", async () => {
  const store = new Map<string, string>();
  const kv = { get: async (k: string) => store.get(k) ?? null, put: async (k: string, v: string) => { store.set(k, v); }, delete: async (k: string) => { store.delete(k); },
    list: async (o: { prefix?: string } = {}) => ({ keys: [...store.keys()].filter((k) => k.startsWith(o.prefix ?? "")).map((name) => ({ name })), list_complete: true }) };
  const env = { ETI_EXECUTION_LOG: kv };
  assert.equal((await app.fetch(post("/api/phone/tick", "Mozilla/5.0"), env)).status, 403);
  const first: any = await (await app.fetch(post("/api/phone/tick", APP_AGENT), env)).json();
  assert.deepEqual([first.ran, first.open], [true, 0]);
  const second: any = await (await app.fetch(post("/api/phone/tick", APP_AGENT), env)).json();
  assert.equal(second.ran, false, "a second call inside the interval does nothing");
});
