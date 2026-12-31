import test from "node:test";
import assert from "node:assert/strict";
import { closeDemoPosition, demoState, handleDemo, placeDemoSimulatedOrder, sweepDemoPositions } from "./demo-simulator.ts";
function kv(){const m=new Map<string,string>();return {m,get:async(k:string)=>m.get(k)??null,put:async(k:string,v:string)=>{m.set(k,v)}};}
const order=(over:any={})=>({symbol:"XAUUSDT",side:"sell",quantity:2,referencePrice:2500,clientOrderId:"demo-order-001",executionSource:{actorId:"gold_scalper_short",strategyId:"gold_scalp"},...over});
test("Demo fills simulated futures orders with no exchange credentials or network",async()=>{
 const store=kv(),env:any={ETI_EXECUTION_LOG:store};
 const r=await placeDemoSimulatedOrder(env,order(),1700000000000),b:any=await r.json();
 assert.equal(r.status,201);assert.equal(b.broker,"eti_demo_simulator");assert.equal(b.simulated,true);assert.equal(b.exchangeOrderPlaced,false);assert.equal(b.brokerContacted,false);
 assert.equal(b.position.direction,"short");assert.equal(b.fill.quantity,2);assert.equal(b.fill.fee>0,true);
 assert.equal(store.m.has("demo-sim:position:XAUUSDT"),true);
});
test("Demo simulator is idempotent and blocks duplicate positions",async()=>{
 const store=kv(),env:any={ETI_EXECUTION_LOG:store};
 await placeDemoSimulatedOrder(env,order(),1700000000000);
 const duplicate=await placeDemoSimulatedOrder(env,order(),1700000001000);
 assert.equal(duplicate.status,409);
 const second=await placeDemoSimulatedOrder(env,order({clientOrderId:"demo-order-002"}),1700000002000);
 assert.equal(second.status,409);
});
test("Demo simulator kill switch and missing storage fail closed",async()=>{
 assert.equal((await placeDemoSimulatedOrder({ETI_KILL_SWITCH:"true",ETI_EXECUTION_LOG:kv()} as any,order())).status,423);
 assert.equal((await placeDemoSimulatedOrder({} as any,order())).status,503);
});

const storage = () => ({ ETI_EXECUTION_LOG: kv() } as any);
const price = (value: number) => async () => value;
test("a short closes with profit when price falls, and the account reflects fees", async () => {
  const env = storage();
  await placeDemoSimulatedOrder(env, order({ quantity: 1 }), 1700000000000);
  const res = await closeDemoPosition(env, "XAUUSDT", 1, price(2400), 1700000060000), body: any = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.trade.net > 90 && body.trade.net < 100, true);
  const state = await demoState(env);
  assert.equal(state.positions.length, 0);
  assert.equal(state.closed.length, 1);
  assert.ok(Math.abs(state.account.equity - (10000 + body.trade.net)) < 1e-9);
});
test("partial close keeps the remainder open and a close order cannot flip the position", async () => {
  const env = storage();
  await placeDemoSimulatedOrder(env, order(), 1700000000000);
  await closeDemoPosition(env, "XAUUSDT", 0.5, price(2400), 1700000001000);
  assert.equal((await demoState(env)).positions[0].quantity, 1);
  const wrongSide = await placeDemoSimulatedOrder(env, order({ clientOrderId: "demo-close-001", side: "sell", reduceOnly: true }), 1700000002000);
  assert.equal(wrongSide.status, 409);
  const close = await placeDemoSimulatedOrder(env, order({ clientOrderId: "demo-close-002", side: "buy", quantity: 50, referencePrice: 2400, tradeSide: "close" }), 1700000003000);
  assert.equal(close.status, 201);
  assert.equal((await demoState(env)).positions.length, 0);
});
test("no stop-loss: a losing position stays open and the TPSL trails only in profit", async () => {
  const env = storage();
  await placeDemoSimulatedOrder(env, order({ side: "buy", quantity: 1, plan: { stop: 2450, tp1: 2600 } }), 1700000000000);
  assert.equal((await demoState(env)).positions[0].stop, null);
  const at = (p: number) => sweepDemoPositions(env, async () => p, 1700000001000);
  assert.deepEqual(await at(2000), []); // far below the old stop level
  assert.deepEqual(await at(2540), []); // arms the TPSL
  const stop = (await demoState(env)).positions[0].stop!;
  assert.ok(stop > 2500 && stop < 2540);
  assert.deepEqual(await at(stop - 1), ["XAUUSDT"]);
  const t = (await demoState(env)).closed[0];
  assert.equal(t.reason, "trailing profit stop");
  assert.ok(t.net > 0);
});
test("a stop-loss stored by an earlier version is ignored", async () => {
  const env = storage();
  await placeDemoSimulatedOrder(env, order({ side: "buy", quantity: 1 }), 1700000000000);
  const key = "demo-sim:position:XAUUSDT";
  await env.ETI_EXECUTION_LOG.put(key, JSON.stringify({ ...JSON.parse(await env.ETI_EXECUTION_LOG.get(key)), stop: 2450 }));
  assert.deepEqual(await sweepDemoPositions(env, price(2400), 1700000001000), []);
});
test("an agent's unreached limit rests, blocks duplicates, then fills and moves the wallet", async () => {
  const env = storage();
  const o = order({ side: "buy", quantity: 1, type: "limit", limitPrice: 2400, restIfUnreached: true });
  const res = await placeDemoSimulatedOrder(env, o, 1700000000000);
  assert.equal(res.status, 201);
  assert.equal(((await res.json()) as any).outcome, "resting");
  assert.equal((await demoState(env)).pending.length, 1);
  assert.equal((await placeDemoSimulatedOrder(env, { ...o, clientOrderId: "demo-order-002" }, 1700000001000)).status, 409);
  await sweepDemoPositions(env, price(2450), 1700000060000);
  assert.equal((await demoState(env)).positions.length, 0);
  await sweepDemoPositions(env, price(2399), 1700000120000);
  const s = await demoState(env, price(2420));
  assert.equal(s.pending.length, 0);
  assert.equal(s.positions[0].entryPrice, 2400);
  assert.ok(s.account.equity > 10000);
});
test("a resting order expires unfilled", async () => {
  const env = storage();
  await placeDemoSimulatedOrder(env, order({ side: "buy", quantity: 1, type: "limit", limitPrice: 2400, restIfUnreached: true }), 1700000000000);
  await sweepDemoPositions(env, price(2000), 1700000000000 + 61 * 60_000);
  const s = await demoState(env);
  assert.equal(s.pending.length + s.positions.length, 0);
});
test("unreached limits and oversized orders are refused", async () => {
  const env = storage();
  assert.equal((await placeDemoSimulatedOrder(env, order({ side: "buy", type: "limit", limitPrice: 2000 }))).status, 409);
  assert.equal((await placeDemoSimulatedOrder(env, order({ quantity: 1000 }))).status, 409);
});
test("demo routes require a session and reset needs confirmation", async () => {
  const env = { ...storage(), ETI_EXECUTION_TOKEN: "t".repeat(32) };
  const post = (path: string, body: unknown, token?: string) => handleDemo(new Request("https://x.test" + path, { method: "POST", headers: token ? { authorization: "Bearer " + token } : {}, body: JSON.stringify(body) }), env, price(2500));
  assert.equal((await post("/api/demo/reset", { confirm: "RESET" })).status, 401);
  assert.equal((await post("/api/demo/reset", {}, env.ETI_EXECUTION_TOKEN)).status, 400);
  assert.equal((await post("/api/demo/reset", { confirm: "RESET" }, env.ETI_EXECUTION_TOKEN)).status, 200);
  assert.equal((await handleDemo(new Request("https://x.test/api/demo/state"), env, price(2500))).status, 200);
});

test("a manual close may take a loss, an agent close may not", async () => {
  const env = storage();
  await placeDemoSimulatedOrder(env, order({ quantity: 1 }), 1700000000000);
  const agent = await placeDemoSimulatedOrder(env, order({ side: "buy", tradeSide: "close", quantity: 1, referencePrice: 2600, clientOrderId: "demo-close-001", executionSource: { actorType: "automation", actorId: "gold_scalper_short" } }), 1700000001000);
  assert.equal(agent.status, 409);
  const manual: any = await (await closeDemoPosition(env, "XAUUSDT", 1, price(2600), 1700000002000)).json();
  assert.ok(manual.trade.net < 0);
  const state = await demoState(env);
  assert.equal(state.positions.length, 0);
  assert.ok(state.account.balance < 10_000);
  assert.equal(state.orders, 2);
  assert.equal(state.fills, 2);
});

test("book fills buy at the ask, sell at the bid, and refuse without a fresh quote", async (t) => {
  const env = { ...storage(), ETI_DEMO_BOOK_FILLS: "true" };
  let at = Date.now();
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ code: "00000", data: [{ bidPr: "2499", askPr: "2501", ts: String(at) }] })));
  const bought: any = await (await placeDemoSimulatedOrder(env, order({ side: "buy", quantity: 1 }), 1700000000000)).json();
  assert.ok(Math.abs(bought.fill.price - 2501 * 1.00015) < 1e-9);
  const sold: any = await (await closeDemoPosition(env, "XAUUSDT", 1, price(2500), 1700000001000)).json();
  assert.ok(Math.abs(sold.fill.price - 2499 * (1 - 0.00015)) < 1e-9);
  at = Date.now() - 60_000;
  assert.equal((await placeDemoSimulatedOrder(env, order({ clientOrderId: "demo-order-009" }), 1700000002000)).status, 409);
});
