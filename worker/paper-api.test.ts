import test from "node:test";
import assert from "node:assert/strict";
import { handlePaper, type PaperEnv } from "./algo/paper-api.ts";
import worker from "./index.ts";
import { series } from "./algo/fixtures.ts";
import { bybitCompat } from "./test-support/bybit-compat.ts";

const TOKEN = "t".repeat(40), NOW = Date.UTC(2026, 10, 9, 12, 0, 0), PX = series(300, { drift: 0.25, noise: 0.8, seed: 7, stepMs: 900000, end: 0 }).at(-1)![4]; // every timeframe ends at this same price in the fixture
const MS: Record<string, number> = { "1m": 60000, "5m": 300000, "15m": 900000, "30m": 1800000, "1h": 3600000, "4h": 14400000, "1d": 86400000, "1w": 604800000 };
function fakeKV() {
  const m = new Map<string, string>();
  return { m, get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); }, list: async (o: { prefix: string; limit?: number }) => ({ keys: [...m.keys()].filter(k => k.startsWith(o.prefix)).sort().slice(0, o.limit ?? 1000).map(name => ({ name })) }) };
}
interface World { clock: number; minuteOverride: ((interval: string) => unknown[][] | null) | null;externalCalls: string[]; depthOk: boolean }
const world: World = { clock: NOW, minuteOverride: null, externalCalls: [], depthOk: true };
const fetchImpl = bybitCompat((async (input: any, init?: any) => {
  const u = new URL(String(input));
  if (u.host !== "data-api.binance.vision") { world.externalCalls.push(u.host); return new Response("down", { status: 500 }); }
  if (u.pathname.includes("klines")) {
    const iv = u.searchParams.get("interval") || "1h", ov = world.minuteOverride?.(iv);
    if (ov) return new Response(JSON.stringify(ov), { status: 200 });
    const step = MS[iv], rows = series(300, { drift: 0.25, noise: 0.8, seed: 7, stepMs: step, end: world.clock - step * 0.5 });
    return new Response(JSON.stringify(rows.map(k => [k[0], String(k[1]), String(k[2]), String(k[3]), String(k[4]), String(k[5]), 0, "0", 1, "0", "0", "0"])), { status: 200 });
  }
  if (u.pathname.includes("depth") && world.depthOk) return new Response(JSON.stringify({ lastUpdateId: 1, bids: Array.from({ length: 50 }, (_, i) => [String(PX - 0.01 - i * 0.01), "50"]), asks: Array.from({ length: 50 }, (_, i) => [String(PX + 0.01 + i * 0.01), "50"]) }), { status: 200 });
  return new Response("down", { status: 500 });
}) as typeof fetch);
const realFetch = globalThis.fetch;
test.beforeEach(() => { globalThis.fetch = fetchImpl; world.clock = NOW; world.minuteOverride = null; world.externalCalls = []; world.depthOk = true; });
test.afterEach(() => { globalThis.fetch = realFetch; });

const mkEnv = (o: Partial<PaperEnv> = {}): PaperEnv & { kv: ReturnType<typeof fakeKV> } => { const kv = fakeKV(); return { ETI_EXECUTION_TOKEN: TOKEN, ETI_EXECUTION_LOG: kv as any,  ETI_ROUND_TRIP_COST_BPS: "0", MARKET_PROVIDER_ORDER: "binance,bybit,okx", ...o, kv } as any; };
const call = (env: PaperEnv, path: string, method = "GET", body?: unknown, token: string | null = TOKEN) =>
  handlePaper(new Request("https://eti.test" + path, { method, headers: { ...(token ? { authorization: "Bearer " + token } : {}), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }), env, { now: () => world.clock, fetchImpl });
const json = async (r: Response) => r.json() as Promise<any>;

test("evaluate without execute is analysis-only and records unavailable data as an explicit abstention", async () => {
  const env = mkEnv(), res = await call(env, "/api/paper/evaluate", "POST", { symbol: "XAUUSDT", strategy: "intraday" }), b = await json(res);
  assert.ok([200, 503].includes(res.status));
  assert.equal(b.executed, false); assert.equal(b.event, null); assert.equal(b.submitsOrder, false);
  if (b.plan) assert.ok(["BUY", "SELL", "HOLD", "REJECTED", "DATA_UNRELIABLE"].includes(b.plan.decision));
  else assert.equal(b.decision, "DATA_UNRELIABLE");
  assert.deepEqual(world.externalCalls, []);
  assert.equal((await call(env, "/api/paper/status")).status, 404, "there is no paper account");
});
test("input validation and read-only analysis data failure", async () => {
  const env = mkEnv();
  assert.equal((await call(env, "/api/paper/evaluate", "POST", { symbol: "bad!" })).status, 400);
  assert.equal((await call(env, "/api/paper/evaluate", "POST", { symbol: "XAUUSDT", strategy: "yolo" })).status, 400);
  assert.equal((await call(env, "/api/paper/evaluate", "POST", { symbol: "XAUUSDT", execute: "yes" })).status, 400);
  assert.equal((await handlePaper(new Request("https://eti.test/api/paper/evaluate", { method: "POST", headers: { authorization: "Bearer " + TOKEN }, body: "{not json" }), env, { now: () => NOW, fetchImpl })).status, 400);
  const down = await handlePaper(new Request("https://eti.test/api/paper/evaluate", { method: "POST", headers: { authorization: "Bearer " + TOKEN, "content-type": "application/json" }, body: JSON.stringify({ symbol: "XAUUSDT" }) }), env, { now: () => NOW, fetchImpl: (async () => { throw new TypeError("down"); }) as any });
  assert.equal(down.status, 503);
  assert.equal((await json(down)).decision, "DATA_UNRELIABLE");
});
const minute = (t: number, o: number, h: number, l: number, c: number) => [t, String(o), String(h), String(l), String(c), "10", 0, "0", 1, "0", "0", "0"];

// ---- parameter registry API ----
const recommendation = (name: string) => ({ challenger: { name }, promotion: { decision: "RECOMMEND_PROMOTION_PENDING_HUMAN_APPROVAL", reasons: [], autoApplied: false }, oosChallenger: { meanR: 0.3, trades: 40, bootstrap: { low95: 0.1 }, report: { maxDrawdownPct: 3 } }, oosChampion: {}, folds: [], caveats: [] });
test("params API: auth required, defaults to the built-in champion, no live/risk fields", async () => {
  const env = mkEnv();
  assert.equal((await call(env, "/api/paper/params", "GET", undefined, null)).status, 401);
  const g = await json(await call(env, "/api/paper/params"));
  assert.equal(g.champion.name, "default"); assert.equal(g.champion.approvedBy, "system-default");
  assert.equal((await call(env, "/api/paper/params", "POST", {})).status, 405);
});
test("params API: propose resolves candidates server-side; promotion needs a named human; rollback restores", async () => {
  const env = mkEnv();
  assert.equal((await call(env, "/api/paper/params/propose", "POST", { name: "evil", result: recommendation("evil") })).status, 400);
  assert.equal((await call(env, "/api/paper/params/propose", "POST", { name: "default", result: recommendation("default") })).status, 400);
  assert.equal((await call(env, "/api/paper/params/propose", "POST", { name: "tight_rr2", result: recommendation("other") })).status, 400);
  const bad = await call(env, "/api/paper/params/propose", "POST", { name: "tight_rr2", result: { ...recommendation("tight_rr2"), promotion: { decision: "KEEP_CHAMPION", reasons: [], autoApplied: false } } });
  assert.equal(bad.status, 409);
  const p = await json(await call(env, "/api/paper/params/propose", "POST", { name: "tight_rr2", result: recommendation("tight_rr2") }));
  assert.deepEqual(p.proposed.tighten, { minRiskReward: 2 }); assert.equal(p.champion.name, "default");
  for (const who of [undefined, "", "claude", "AI"]) assert.equal((await call(env, "/api/paper/params/promote", "POST", { id: p.proposed.id, approver: who })).status, 409);
  assert.equal((await call(env, "/api/paper/params/promote", "POST", { id: "x", approver: "Kyle" })).status, 400);
  const pr = await json(await call(env, "/api/paper/params/promote", "POST", { id: p.proposed.id, approver: "Kyle" })); assert.equal(pr.champion.name, "tight_rr2");
  const rb = await json(await call(env, "/api/paper/params/rollback", "POST", { reason: "test" })); assert.equal(rb.champion.name, "default");
  assert.equal((await call(mkEnv(), "/api/paper/params/rollback", "POST", {})).status, 409); // nothing approved to return to
});
test("evaluate uses the champion parameters and reports their version; an unreadable registry fails closed", async () => {
  const env = mkEnv(); let b = await json(await call(env, "/api/paper/evaluate", "POST", { symbol: "XAUUSDT" })); assert.deepEqual(b.parameters, { version: 1, name: "default" });
  const p = await json(await call(env, "/api/paper/params/propose", "POST", { name: "tight_rr2_5", result: recommendation("tight_rr2_5") }));
  await call(env, "/api/paper/params/promote", "POST", { id: p.proposed.id, approver: "Kyle" });
  b = await json(await call(env, "/api/paper/evaluate", "POST", { symbol: "XAUUSDT" })); assert.equal(b.parameters.name, "tight_rr2_5");
  const broken = mkEnv(); const kv = broken.ETI_EXECUTION_LOG as any, realGet = kv.get; kv.get = async (k: string) => { if (k === "algo:params:v1") throw new Error("kv down"); return realGet(k); };
  const r = await call(broken, "/api/paper/evaluate", "POST", { symbol: "XAUUSDT" }); assert.equal(r.status, 503); assert.equal((await json(r)).error, "params_unavailable");
});
