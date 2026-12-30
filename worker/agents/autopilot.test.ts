import test from "node:test";
import assert from "node:assert/strict";
import { runParallelAgentAutopilotCycle, shareAutopilotDecisionResponses, agreementMagnitudeMeetsThreshold, autopilotSlot, autopilotTradingProfile, readAutopilotConfig, runAgentAutopilotCycle, scheduleAgentAutopilot } from "./autopilot.ts";

function memoryKV() {
  const data = new Map<string, string>();
  return {
    async get(k: string) { return data.get(k) ?? null; },
    async put(k: string, v: string) { data.set(k, v); },
    async delete(k: string) { data.delete(k); },
    async list({ prefix, limit = 1000 }: { prefix: string; limit?: number }) {
      return { keys: [...data.keys()].filter(k => k.startsWith(prefix)).sort().slice(0, limit).map(name => ({ name })), list_complete: true };
    },
    data,
  };
}

test("signed council agreement uses magnitude for both bullish and bearish consensus", () => {
  assert.equal(agreementMagnitudeMeetsThreshold(0.78, 0.65), true);
  assert.equal(agreementMagnitudeMeetsThreshold(-0.78, 0.65), true);
  assert.equal(agreementMagnitudeMeetsThreshold(-0.64, 0.65), false);
  assert.equal(agreementMagnitudeMeetsThreshold(0, 0.65), false);
  assert.equal(agreementMagnitudeMeetsThreshold(Number.NaN, 0.65), false);
});

test("consolidated autopilot JSON config supplies all strategy and risk settings", () => {
  const config = readAutopilotConfig({ ETI_AGENT_AUTOPILOT_CONFIG: JSON.stringify({
    symbols: "XAUUSDT,GBPUSDUSDT", interval: "15m", maxPerCycle: 3, minConfidence: 0.7,
    minAgreement: 0.75, maxPositions: 2, strategies: "intraday,swing,position",
    minStrategyAgreement: 1, minOmniConfidence: 68,
  }) } as any);
  assert.deepEqual(config, { symbols: "XAUUSDT,GBPUSDUSDT,EURUSDUSDT", interval: "15m", maxPerCycle: 3, minConfidence: 0.7, minAgreement: 0.75, maxPositions: 2, strategies: "intraday,swing,position", minStrategyAgreement: 1, minOmniConfidence: 68, confirmation: "flexible", minScore: null });
});

test("scalping claims advance every minute while day-trading claims advance every fifteen minutes",()=>{
 const t=1_800_000;
 assert.notEqual(autopilotSlot("scalping",t),autopilotSlot("scalping",t+60_000));
 assert.equal(autopilotSlot("day_trading",t),autopilotSlot("day_trading",t+60_000));
});

test("autopilot trading profiles separate one-minute scalping from intraday day trading", () => {
 const env:any={ETI_AGENT_AUTOPILOT_SCALP_INTERVAL:"1m",ETI_AGENT_AUTOPILOT_DAY_INTERVAL:"15m"};
 assert.deepEqual(autopilotTradingProfile("scalping"),{style:"scalping",interval:"1m"});
 assert.deepEqual(autopilotTradingProfile("day_trading"),{style:"day_trading",interval:"15m"});
});

test("autopilot trading profiles separate one-minute scalping from intraday day trading", () => {
 const env:any={ETI_AGENT_AUTOPILOT_SCALP_INTERVAL:"1m",ETI_AGENT_AUTOPILOT_DAY_INTERVAL:"15m"};
 assert.deepEqual(autopilotTradingProfile("scalping"),{style:"scalping",interval:"1m"});
 assert.deepEqual(autopilotTradingProfile("day_trading"),{style:"day_trading",interval:"15m"});
});

test("fifteen-minute intraday autopilot is scheduled independently of one-minute scalping", async () => {
  const kv = memoryKV();
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil(p: Promise<unknown>) { waits.push(p); } };
  const scheduled = scheduleAgentAutopilot("*/15 * * * *", {
    ETI_AGENT_AUTOPILOT_ENABLED: "false", ETI_EXECUTION_LOG: kv as any,
  } as any, { fetch: () => { throw new Error("disabled autopilot must not call app"); } }, ctx);
  assert.equal(scheduled, true);
  assert.equal(waits.length, 1, "fifteen-minute cron must enqueue the intraday autopilot");
  await Promise.all(waits);
  const last = JSON.parse(kv.data.get("agent-autopilot:last") || "null");
  assert.equal(last.skipped, "autopilot_disabled");
  assert.equal(last.submitted, 0);
  const heartbeat = JSON.parse(kv.data.get("agent-autopilot:heartbeat") || "null");
  assert.equal(heartbeat.status, "completed");
  assert.equal(heartbeat.cron, "*/15 * * * *");
  assert.equal(heartbeat.mode, "bitget_demo");
  assert.equal(heartbeat.liveOrdersAllowed, false);
  assert.equal(heartbeat.skipped, "autopilot_disabled");
  assert.ok(Date.parse(heartbeat.at) > 0);
  assert.ok(Date.parse(heartbeat.completedAt) >= Date.parse(heartbeat.at));
});

test("one-minute cron schedules the independent scalping cycle", async () => {
  const kv = memoryKV(); const waits: Promise<unknown>[] = [];
  const scheduled = scheduleAgentAutopilot("* * * * *", { ETI_AGENT_AUTOPILOT_ENABLED: "false", ETI_EXECUTION_LOG: kv as any } as any, { fetch: () => { throw new Error("disabled autopilot must not call app"); } }, { waitUntil(p) { waits.push(p); } });
  assert.equal(scheduled, true); await Promise.all(waits);
  const last = JSON.parse(kv.data.get("agent-autopilot:last") || "null");
  assert.equal(last.tradingStyle, "scalping");
  assert.equal(last.liveOrdersAllowed, false);
});

test("one-minute cron schedules the independent scalping cycle", async () => {
  const kv = memoryKV(); const waits: Promise<unknown>[] = [];
  const scheduled = scheduleAgentAutopilot("* * * * *", { ETI_AGENT_AUTOPILOT_ENABLED: "false", ETI_EXECUTION_LOG: kv as any } as any, { fetch: () => { throw new Error("disabled autopilot must not call app"); } }, { waitUntil(p) { waits.push(p); } });
  assert.equal(scheduled, true); await Promise.all(waits);
  const last = JSON.parse(kv.data.get("agent-autopilot:last") || "null");
  assert.equal(last.tradingStyle, "scalping");
  assert.equal(last.liveOrdersAllowed, false);
});

test("autopilot scheduler ignores unrelated cron expressions", () => {
  const waits: Promise<unknown>[] = [];
  const scheduled = scheduleAgentAutopilot("0 * * * *", {} as any, { fetch: () => { throw new Error("must not call"); } }, { waitUntil(p: Promise<unknown>) { waits.push(p); } });
  assert.equal(scheduled, false);
  assert.equal(waits.length, 0);
});

test("autopilot is disabled unless explicitly enabled", async () => {
  const kv = memoryKV();
  const result = await runAgentAutopilotCycle({ ETI_EXECUTION_LOG: kv as any } as any, { fetch: () => { throw new Error("must not call app"); } }, 1_800_000);
  assert.equal(result.skipped, "autopilot_disabled");
});

test("paper scalping with no engine detecting a setup takes no trade", async () => {
  const env: any = { ETI_AGENT_AUTOPILOT_ENABLED: "true", ETI_AGENT_DB: {}, ETI_EXECUTION_LOG: memoryKV(), ETI_PAPER_START_BALANCE: "10000" };
  let calls = 0;
  const app = { fetch: async () => { calls++; return Response.json({}); } };
  const result = await runAgentAutopilotCycle(env, app, 1_860_000, "scalping");
  assert.equal(result.submitted, 0);
  assert.equal(calls, 9, "council, liquidity and strategy for each portfolio");
  assert.ok(result.outcomes.every((o: any) => o.status === "no_trade" && o.reason === "no_directional_signal"));
});

test("autopilot preflights Commander, confidence and Risk Manager before demo order submission", async () => {
  const kv = memoryKV();
  const env: any = {
    ETI_AGENT_AUTOPILOT_ENABLED: "true", ETI_AGENT_DB: {}, ETI_AGENT_AUTOPILOT_SYMBOLS: "XAUUSDT",
    ETI_AGENT_AUTOPILOT_INTERVAL: "15m", ETI_AGENT_AUTOPILOT_MIN_CONFIDENCE: "0.65",
    ETI_AGENT_AUTOPILOT_MIN_AGREEMENT: "0.65", ETI_EXECUTION_TOKEN: "master-token",
    ETI_EXECUTION_LOG: kv, ETI_PAPER_START_BALANCE: "10000",
  };
  const calls: { path: string; body: any }[] = [];
  const app = { fetch: async (req: Request) => {
    const path = new URL(req.url).pathname, body = path.endsWith("/execute") || path.endsWith("/analyze") ? await req.json() : {};
    calls.push({ path, body });
    if (path === "/api/analysis/liquidity-fvg") return Response.json({ autopilotEligible: true, direction: "BUY", score: 91, manipulation: { level: "moderate" }, safety: { submitsOrder: false, bypassesRiskManager: false }, blocks: [] });
    if (path === "/api/omnisignal") return Response.json({ decision: "BUY", tradeable: true, confidence: 82, validation: { hardFailures: [] } });
    if (path.endsWith("/analyze")) return Response.json({ decision: { action: "BUY", confidence: 0.82, consensus: { agreement: 0.78 } }, risk: { approved: true, vetoes: [] }, security: { severity: "none" } });
    return Response.json({ ok: true, decision: { action: "BUY" }, broker: { fill: { price: 100 } } }, { status: 201 });
  } };
  const result = await runAgentAutopilotCycle(env, app, 1_800_000);
  assert.equal(result.submitted, 3);
  assert.equal(calls.length, 12);
  assert.equal(calls[0].path, "/api/agents/analyze", "the full council must run before strategy gates");
  assert.equal(calls[1].path, "/api/analysis/liquidity-fvg", "fusion gate must be evaluated");
  assert.equal(calls.slice(2, 3).every(x => x.path === "/api/omnisignal"), true, "the active profile strategy must be consulted");
  assert.equal(calls[0].body.provider, "bitget");
  assert.equal(calls[0].body.market, "futures");
  assert.equal(calls[0].body.execution.broker, "bitget_demo", "preflight carries the demo context; /analyze submits nothing");
  assert.equal(calls[0].body.record, true, "automatic council decisions must be durably recorded");
  assert.equal(calls[3].path, "/api/agents/execute");
  assert.equal(calls[3].body.execution.broker, "bitget_demo");
  assert.equal(calls[3].body.execution.executionSource.actorType, "automation");
  assert.equal(result.mode, "bitget_demo");
  assert.equal(result.liveOrdersAllowed, true, "demo orders are simulated");
  assert.equal(result.outcomes[0].simulated, true, "internal Demo fills must be labelled simulated");
  assert.equal(result.outcomes[0].exchangeOrderPlaced, false, "internal Demo must never claim an exchange order was placed");
});

test("live autopilot opens guarded Bitget futures in either direction after account and strategy approval",async()=>{
 const kv=memoryKV();
 const env:any={
  ETI_AGENT_AUTOPILOT_ENABLED:"true",ETI_AGENT_AUTOPILOT_EXECUTION_MODE:"bitget_live",ETI_AGENT_AUTOPILOT_SYMBOLS:"XAUUSDT",
  ETI_BITGET_LIVE_ENABLED:"true",ETI_BITGET_EGRESS_VERIFIED:"true",BITGET_API_KEY:"key",BITGET_API_SECRET:"secret",BITGET_API_PASSPHRASE:"pass",
  ETI_EXECUTION_TOKEN:"master-token",ETI_EXECUTION_LOG:kv,ETI_AGENT_DB:{},ETI_PAPER_START_BALANCE:"10000",
 };
 const calls:{path:string;body:any}[]=[];
 const app={fetch:async(req:Request)=>{
  const path=new URL(req.url).pathname,body=path.endsWith("/execute")||path.endsWith("/analyze")?await req.json():{};
  calls.push({path,body});
  if(path==="/api/analysis/liquidity-fvg")return Response.json({autopilotEligible:true,direction:"SELL",score:91,safety:{submitsOrder:false,bypassesRiskManager:false},blocks:[]});
  if(path==="/api/omnisignal")return Response.json({decision:"SELL",tradeable:true,confidence:82,validation:{hardFailures:[]}});
  if(path.endsWith("/analyze"))return Response.json({decision:{action:"SELL",confidence:0.82,consensus:{agreement:-0.78}},risk:{approved:true,vetoes:[]},security:{severity:"none"}});
  return Response.json({ok:true,decision:{action:"SELL"},broker:{outcome:"accepted"}},{status:201});
 }};
 const result=await runAgentAutopilotCycle(env,app,1_860_000,"scalping",{loadBitgetState:async()=>({positions:[],orders:[]})});
 assert.equal(result.mode,"bitget_live");assert.equal(result.liveOrdersAllowed,true);assert.equal(result.submitted,3);
 assert.equal(calls.length,12);assert.equal(calls[0].body.execution.broker,"bitget");assert.equal(calls[0].body.execution.marketDataProvider,"bitget");assert.equal(calls[0].body.provider,"bitget");
 assert.equal(calls[3].body.execution.broker,"bitget");assert.equal(calls[3].body.execution.bitgetMarket,"usdt-futures");
 assert.equal(calls[3].body.execution.tradeSide,"open");assert.equal(calls[3].body.execution.riskConfirmed,true);
 assert.equal(calls[3].body.execution.executionSource.actorType,"automation");
 assert.equal(result.outcomes[0].status,"live_order_accepted");assert.equal(result.outcomes[0].simulated,false);
 assert.deepEqual(result.outcomes.map((o:any)=>[o.agentId,o.signalSide,o.strategy]),[["gold_scalper_short","SELL","intraday"],["gbp_scalper_short","SELL","swing"],["eur_scalper_short","SELL","position"]]);
});
test("an open futures position without a stop loss does not block the autopilot: TPSL is the only stop",async()=>{
 const kv=memoryKV();let executed=0;
 const env:any={ETI_AGENT_AUTOPILOT_ENABLED:"true",ETI_AGENT_AUTOPILOT_EXECUTION_MODE:"bitget_live",ETI_BITGET_LIVE_ENABLED:"true",ETI_BITGET_EGRESS_VERIFIED:"true",BITGET_API_KEY:"key",BITGET_API_SECRET:"secret",BITGET_API_PASSPHRASE:"pass",ETI_EXECUTION_TOKEN:"master-token",ETI_EXECUTION_LOG:kv,ETI_AGENT_DB:{},ETI_PAPER_START_BALANCE:"10000"};
 const app={fetch:async(req:Request)=>{const path=new URL(req.url).pathname;if(path==="/api/agents/execute"){executed++;return Response.json({ok:true},{status:201});}if(path==="/api/analysis/liquidity-fvg")return Response.json({autopilotEligible:true,direction:"SELL",safety:{submitsOrder:false,bypassesRiskManager:false}});if(path==="/api/omnisignal")return Response.json({decision:"SELL",tradeable:true,confidence:90,validation:{hardFailures:[]}});return Response.json({decision:{action:"SELL",confidence:0.9,consensus:{agreement:-0.9,direction:"short"}},risk:{approved:true},security:{severity:"none"}});}};
 const result=await runAgentAutopilotCycle(env,app,1_860_000,"scalping",{loadBitgetState:async()=>({positions:[{symbol:"GBPUSDUSDT",total:"0.1"}],orders:[]})});
 assert.ok(result.outcomes.every((o:any)=>o.reason!=="existing_live_position_missing_protective_stop"));
});
test("live autopilot fails closed when Bitget live gates are incomplete",async()=>{
 const kv=memoryKV();let calls=0;
 const env:any={ETI_AGENT_AUTOPILOT_ENABLED:"true",ETI_AGENT_AUTOPILOT_EXECUTION_MODE:"bitget_live",ETI_EXECUTION_TOKEN:"master-token",ETI_EXECUTION_LOG:kv,ETI_AGENT_DB:{}};
 const result=await runAgentAutopilotCycle(env,{fetch:()=>{calls++;throw new Error("must not call");}},1_860_000,"scalping",{loadBitgetState:async()=>{throw new Error("must not call");}});
 assert.equal(result.submitted,0);assert.equal(result.liveOrdersAllowed,false);assert.equal(result.skipped,"bitget_live_gates_not_ready");assert.equal(calls,0);
});
test("autopilot preserves classified analysis failures and skips downstream calls", async () => {
  const kv = memoryKV();
  const env: any = { ETI_AGENT_AUTOPILOT_ENABLED: "true", ETI_AGENT_DB: {}, ETI_AGENT_AUTOPILOT_SYMBOLS: "XAUUSDT", ETI_EXECUTION_TOKEN: "master-token", ETI_EXECUTION_LOG: kv, ETI_PAPER_START_BALANCE: "10000" };
  const calls: string[] = [];
  const app = { fetch: async (req: Request) => {
    const path = new URL(req.url).pathname; calls.push(path);
    return Response.json({ error: "market_data_unavailable", detail: ["bitget:timeout"], submitsOrder: false }, { status: 503 });
  } };
  const result = await runAgentAutopilotCycle(env, app, 2_250_000);
  assert.equal(result.submitted, 0);
  assert.equal(calls.length, 3, "each fixed portfolio is independently preflighted; failed councils skip FVG and strategy calls");
  assert.equal(result.outcomes[0].reason, "agent_analysis_unavailable");
  assert.deepEqual(result.outcomes[0].analysisFailure, { httpStatus: 503, error: "market_data_unavailable", detail: ["bitget:timeout"], dataQuality: null });
  assert.equal(result.outcomes[0].downstreamChecksSkipped, true);
});

test("autopilot records council abstention diagnostics and skips downstream gates", async () => {
  const kv = memoryKV();
  const env: any = { ETI_AGENT_AUTOPILOT_ENABLED: "true", ETI_AGENT_DB: {}, ETI_AGENT_AUTOPILOT_CONFIG: '{"confirmation":"strict"}', ETI_AGENT_AUTOPILOT_SYMBOLS: "XAUUSDT", ETI_EXECUTION_TOKEN: "master-token", ETI_EXECUTION_LOG: kv, ETI_PAPER_START_BALANCE: "10000" };
  const calls: string[] = [];
  const app = { fetch: async (req: Request) => {
    const path = new URL(req.url).pathname; calls.push(path);
    return Response.json({
      decision: { action: "NO_TRADE", confidence: 0, consensus: { direction: "short", agreement: -0.668, coverage: 0.8, participating: ["quant","technical","crypto"], abstaining: [] }, proposal: null, vetoedBy: null, rationale: ["Consensus favoured SELL but no valid proposal could be built (ATR unavailable); standing aside."] },
      deliberation: { direction: "short", agreement: -0.668, reason: "Weighted agreement -0.67 ≤ -0.35.", coverage: 0.8, participating: ["quant","technical","crypto"], abstaining: [] },
      risk: null, security: { severity: "none" }, auditPersistence: "d1", dataQuality: { provider: "bybit", candles: 300, orderBook: "rest_snapshot" },
      reports: [{ agent: "technical", status: "ok", stance: "bearish", confidence: 0.8, summary: "Technical bearish", missingInputs: [] }],
    });
  } };
  const result = await runAgentAutopilotCycle(env, app, 2_550_000);
  assert.equal(result.submitted, 0);
  assert.equal(calls.length, 3, "strict confirmation: an abstaining council skips the downstream gates");
  assert.equal(result.outcomes[0].councilDiagnostics.deliberation.direction, "short");
  assert.equal(result.outcomes[0].councilDiagnostics.proposalAvailable, false);
  assert.match(result.outcomes[0].councilDiagnostics.rationale[0], /ATR unavailable/);
});

test("autopilot runs and records the full council before abstaining on strategy disagreement", async () => {
  const kv = memoryKV();
  const env: any = { ETI_AGENT_AUTOPILOT_ENABLED: "true", ETI_AGENT_DB: {}, ETI_AGENT_AUTOPILOT_SYMBOLS: "XAUUSDT", ETI_EXECUTION_TOKEN: "master-token", ETI_EXECUTION_LOG: kv, ETI_PAPER_START_BALANCE: "10000", ETI_AGENT_AUTOPILOT_CONFIG: '{"confirmation":"strict"}' };
  const calls: string[] = [];
  const app = { fetch: async (req: Request) => {
    const path = new URL(req.url).pathname;
    calls.push(path);
    if (path === "/api/analysis/liquidity-fvg") return Response.json({}, { status: 503 });
    if (path.endsWith("/analyze")) return Response.json({ decision: { action: "BUY", confidence: 0.82, consensus: { agreement: 0.78 } }, risk: { approved: true }, security: { severity: "none" }, auditPersistence: "d1" });
    return Response.json({ decision: "HOLD", tradeable: true, confidence: 80, validation: { hardFailures: [] } });
  } };
  const result = await runAgentAutopilotCycle(env, app, 1_950_000);
  assert.equal(result.submitted, 0);
  assert.equal(calls.length, 9, "every engine is consulted per portfolio");
  assert.equal(calls.filter(x => x === "/api/agents/analyze").length, 3);
  assert.equal(calls.filter(x => x === "/api/analysis/liquidity-fvg").length, 3);
  assert.equal(calls.filter(x => x === "/api/omnisignal").length, 3);
  assert.equal(result.outcomes[0].reason, "second_confirmation_missing");
  assert.equal(result.outcomes[0].council.auditPersistence, "d1");
});

test("demo mode never turns a short signal into a BUY", async () => {
  const env: any = { ETI_AGENT_AUTOPILOT_ENABLED: "true", ETI_AGENT_DB: {}, ETI_EXECUTION_TOKEN: "master-token", ETI_EXECUTION_LOG: memoryKV(), ETI_PAPER_START_BALANCE: "10000" };
  const calls: string[] = [];
  const app = { fetch: async (req: Request) => {
    const path = new URL(req.url).pathname; calls.push(path);
    if (path.endsWith("/analyze")) return Response.json({ decision: { action: "SELL", confidence: 0.9, consensus: { agreement: -0.9 } }, security: { severity: "none" } });
    if (path === "/api/omnisignal") return Response.json({ decision: "SELL", tradeable: true, confidence: 95 });
    return Response.json({}, { status: 503 });
  } };
  const result = await runAgentAutopilotCycle(env, app, 2_400_000, "scalping");
  assert.equal(result.submitted, 0);
  assert.equal(calls.filter(x => x === "/api/agents/execute").length, 3);
  assert.ok(result.outcomes.every((o: any) => o.signalSide !== "BUY"));
});

test("autopilot refuses a trade below configured confidence and agreement", async () => {
  const kv = memoryKV();
  const env: any = { ETI_AGENT_AUTOPILOT_ENABLED: "true", ETI_AGENT_DB: {}, ETI_AGENT_AUTOPILOT_SYMBOLS: "XAUUSDT", ETI_EXECUTION_TOKEN: "master-token", ETI_EXECUTION_LOG: kv, ETI_PAPER_START_BALANCE: "10000", ETI_AGENT_AUTOPILOT_CONFIG: '{"confirmation":"strict","minConfidence":0.65}' };
  const calls: string[] = [];
  const app = { fetch: async (req: Request) => {
    const path = new URL(req.url).pathname; calls.push(path);
    if (path === "/api/analysis/liquidity-fvg") return Response.json({ autopilotEligible: true, direction: "BUY", score: 91, manipulation: { level: "moderate" }, safety: { submitsOrder: false, bypassesRiskManager: false }, blocks: [] });
    if (path === "/api/omnisignal") return Response.json({ decision: "BUY", tradeable: true, confidence: 82, validation: { hardFailures: [] } });
    return Response.json({ decision: { action: "BUY", confidence: 0.54, consensus: { agreement: 0.9 } }, risk: { approved: true }, security: { severity: "none" }, auditPersistence: "d1" });
  } };
  const result = await runAgentAutopilotCycle(env, app, 2_100_000);
  assert.equal(result.submitted, 0);
  assert.equal(calls.length, 3, "each portfolio preflights once and low-confidence councils skip downstream gates");
  assert.equal(calls[0], "/api/agents/analyze");
  assert.equal(result.outcomes[0].status, "no_trade");
  assert.equal(result.outcomes[0].downstreamChecksSkipped, true);
});

test("autopilot idempotency claim prevents duplicate symbol-slot runs", async () => {
  const kv = memoryKV();
  const env: any = { ETI_AGENT_AUTOPILOT_ENABLED: "true", ETI_AGENT_DB: {}, ETI_AGENT_AUTOPILOT_SYMBOLS: "XAUUSDT", ETI_EXECUTION_TOKEN: "master-token", ETI_EXECUTION_LOG: kv, ETI_PAPER_START_BALANCE: "10000", ETI_AGENT_AUTOPILOT_CONFIG: '{"confirmation":"strict"}' };
  let calls = 0;
  const app = { fetch: async (req: Request) => { calls++; const path = new URL(req.url).pathname; if (path === "/api/analysis/liquidity-fvg") return Response.json({ autopilotEligible: true, direction: "BUY", score: 91, safety: { submitsOrder: false, bypassesRiskManager: false }, blocks: [] }); return path === "/api/omnisignal" ? Response.json({ decision: "HOLD", tradeable: false, confidence: 20, validation: { hardFailures: [] } }) : Response.json({ decision: { action: "NO_TRADE" } }); } };
  const now = 2_400_000;
  await runAgentAutopilotCycle(env, app, now);
  const second = await runAgentAutopilotCycle(env, app, now);
  assert.equal(calls, 3, "the first run preflights all three portfolios; repeated slot claims make no more requests");
  assert.equal(second.outcomes[0].reason, "already_processed_this_slot");
});

const liveEnv = (kv: any, extra: Record<string, string> = {}): any => ({ ETI_AGENT_AUTOPILOT_ENABLED: "true", ETI_AGENT_AUTOPILOT_EXECUTION_MODE: "bitget_live", ETI_BITGET_LIVE_ENABLED: "true", ETI_BITGET_EGRESS_VERIFIED: "true", BITGET_API_KEY: "key", BITGET_API_SECRET: "secret", BITGET_API_PASSPHRASE: "pass", ETI_EXECUTION_TOKEN: "master-token", ETI_EXECUTION_LOG: kv, ETI_AGENT_DB: {}, ...extra });
const oneSided = (side: "BUY" | "SELL", sent: any[], confidence = 70) => ({ fetch: async (req: Request) => {
  const path = new URL(req.url).pathname;
  if (path === "/api/agents/execute") { sent.push(await req.json()); return Response.json({ ok: true, decision: { action: side } }, { status: 201 }); }
  if (path === "/api/omnisignal") return Response.json({ decision: side, tradeable: true, confidence });
  if (path === "/api/analysis/liquidity-fvg") return Response.json({ error: "unavailable" }, { status: 503 });
  return Response.json({ decision: { action: "NO_TRADE", confidence: 0, consensus: { agreement: 0 } }, security: { severity: "none" }, dataQuality: { lastClose: 100, atr14: 1 } });
} });
const flat = { loadBitgetState: async () => ({ positions: [], orders: [] }), loadCandles: async () => [] };

test("day traders open shorts and scalpers open longs when one engine detects it and FVG is unavailable", async () => {
  for (const [style, side, now] of [["day_trading", "SELL", 1_800_000], ["scalping", "BUY", 1_860_000]] as const) {
    const sent: any[] = [];
    const result = await runAgentAutopilotCycle(liveEnv(memoryKV()), oneSided(side, sent), now, style, flat);
    assert.equal(result.submitted, 3);
    assert.deepEqual(sent[0].signal, { direction: side, score: 0.7 });
    assert.ok(result.outcomes.every((o: any) => o.signalSide === side));
  }
});

test("a symbol already held by one agent is not traded against by the other", async () => {
  const sent: any[] = [];
  const result = await runAgentAutopilotCycle(liveEnv(memoryKV()), oneSided("SELL", sent), 1_800_000, "day_trading", { loadBitgetState: async () => ({ positions: [{ symbol: "XAUUSDT", total: "1", holdSide: "long" }], orders: [] }), loadCandles: async () => [] });
  assert.equal(result.submitted, 2);
  assert.equal(result.outcomes[0].reason, "live_position_already_open");
});

test("a configured minimum score skips weak signals but still records them for measurement", async () => {
  const kv = memoryKV(), sent: any[] = [];
  const result = await runAgentAutopilotCycle(liveEnv(kv, { ETI_AGENT_AUTOPILOT_CONFIG: '{"minScore":0.9}' }), oneSided("BUY", sent), 1_800_000, "day_trading", flat);
  assert.equal(sent.length, 0);
  assert.ok(result.outcomes.every((o: any) => o.reason === "below_measured_threshold"));
  const ledger = JSON.parse(kv.data.get("agent-autopilot:signals:bitget_live:agent-signals:ledger")!);
  assert.equal(ledger.length, 3);
  assert.ok(ledger.every((r: any) => r.taken === false && r.status === "open"));
});

test("a scalper opens long and a day trader opens short, and neither trades against the other's open position", async () => {
  const gates = { ETI_AGENT_AUTOPILOT_ENABLED: "true", ETI_AGENT_AUTOPILOT_EXECUTION_MODE: "bitget_live", ETI_BITGET_LIVE_ENABLED: "true", ETI_BITGET_EGRESS_VERIFIED: "true", BITGET_API_KEY: "key", BITGET_API_SECRET: "secret", BITGET_API_PASSPHRASE: "pass", ETI_EXECUTION_TOKEN: "master-token", ETI_AGENT_DB: {} };
  const market = (action: "BUY" | "SELL", sent: any[]) => ({ fetch: async (req: Request) => {
    const path = new URL(req.url).pathname;
    if (path === "/api/agents/execute") { sent.push(await req.json()); return Response.json({ ok: true, decision: { action }, broker: { outcome: "accepted" } }, { status: 201 }); }
    if (path === "/api/analysis/liquidity-fvg") return Response.json({ autopilotEligible: true, direction: action, score: 90, safety: { submitsOrder: false, bypassesRiskManager: false } });
    if (path === "/api/omnisignal") return Response.json({ decision: action, tradeable: true, confidence: 90, validation: { hardFailures: [] } });
    return Response.json({ decision: { action, confidence: 0.9, consensus: { agreement: action === "BUY" ? 0.9 : -0.9 } }, risk: { approved: true }, security: { severity: "none" } });
  } });
  const flat = { loadBitgetState: async () => ({ positions: [], orders: [] }) };
  for (const [style, action, role] of [["scalping", "BUY", "scalper"], ["day_trading", "SELL", "day_trader"]] as const) {
    const sent: any[] = [];
    const result = await runAgentAutopilotCycle({ ...gates, ETI_EXECUTION_LOG: memoryKV() } as any, market(action, sent), 1_860_000, style, { ...flat, loadCandles: async () => [] });
    assert.equal(result.submitted, 3);
    assert.ok(sent.every((b) => b.signal.direction === action));
    assert.ok(result.outcomes.every((o: any) => o.role === role && o.signalSide === action));
  }
  const kv = memoryKV(), env: any = { ...gates, ETI_EXECUTION_LOG: kv }, sent: any[] = [];
  await runAgentAutopilotCycle(env, market("BUY", sent), 1_860_000, "scalping", flat);
  const held = { loadBitgetState: async () => ({ positions: [{ symbol: "XAUUSDT", total: "0.1", holdSide: "long" }], orders: [] }), loadCandles: async () => [] };
  for (const k of [...kv.data.keys()]) if (k.startsWith("agent-autopilot:lock:bitget_live:")) kv.data.delete(k);
  const second = await runAgentAutopilotCycle(env, market("SELL", sent), 2_760_000, "day_trading", held);
  const gold: any = second.outcomes.find((o: any) => o.symbol === "XAUUSDT");
  assert.equal(gold.reason, "live_position_already_open");
  assert.deepEqual(gold.heldBy, { agentId: "gold_scalper_short", role: "scalper", direction: "long" });
});

test("paired Live and Demo autopilots share read-only decision responses and keep execution separate", async () => {
  const kv = memoryKV();
  const env: any = {
    ETI_AGENT_AUTOPILOT_ENABLED: "true", ETI_AGENT_DB: {}, ETI_EXECUTION_LOG: kv,
    ETI_BITGET_LIVE_ENABLED: "true", ETI_BITGET_EGRESS_VERIFIED: "true",
    BITGET_API_KEY: "key", BITGET_API_SECRET: "secret", BITGET_API_PASSPHRASE: "pass",
  };
  const calls: { path: string; body: any }[] = [];
  const app = { fetch: async (request: Request) => {
    const path = new URL(request.url).pathname;
    const body = path === "/api/agents/analyze" ? await request.clone().json() : {};
    calls.push({ path, body });
    if (path === "/api/agents/analyze") return Response.json({ decision: { action: "NO_TRADE", confidence: 0, consensus: { agreement: 0 } }, risk: { approved: true, vetoes: [] }, security: { severity: "none" } });
    return Response.json({});
  } };
  const result = await runParallelAgentAutopilotCycle(env, app, 2_100_000, "scalping", { demoEnabled: true, liveEnabled: true }, {
    loadBitgetState: async () => ({ positions: [], orders: [] }),
  });
  assert.equal(result.environments.length, 2);
  assert.deepEqual(result.environments.map((x: any) => x.mode).sort(), ["bitget_demo", "bitget_live"]);
  assert.equal(result.mode, "parallel");
  assert.equal(result.environments.every((x: any) => x.submitted === 0), true);
  assert.equal(calls.filter(x => x.path === "/api/agents/analyze").length, 3, "the same three market decisions are evaluated once and shared between environments");
  assert.equal(kv.data.has("agent-autopilot:last:bitget_demo"), true);
  assert.equal(kv.data.has("agent-autopilot:last:bitget_live"), true);
  assert.equal(kv.data.has("agent-autopilot:last"), true);
});

test("shared decision response cache ignores account-specific execution context but preserves a single snapshot", async () => {
  let count = 0;
  const shared = shareAutopilotDecisionResponses({ fetch: async () => { count++; return Response.json({ snapshot: count }); } });
  const make = (account: number) => new Request("https://eti.internal/api/agents/analyze", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ symbol: "XAUUSDT", interval: "1m", account: { equityUsd: account }, execution: { broker: account === 100 ? "bitget_demo" : "bitget" }, record: true }),
  });
  const [a, b] = await Promise.all([shared.fetch(make(100), {}), shared.fetch(make(900), {})]);
  assert.deepEqual(await a.json(), await b.json());
  assert.equal(count, 1);
});

test("a Demo simulator failure is isolated and does not cancel the Live cycle", async () => {
  const kv = memoryKV();
  const originalGet = kv.get.bind(kv);
  kv.get = async (key: string) => {
    if (key.startsWith("demo-sim:pending:")) throw new Error("demo_store_unavailable");
    return originalGet(key);
  };
  const env: any = {
    ETI_AGENT_AUTOPILOT_ENABLED: "true", ETI_AGENT_DB: {}, ETI_EXECUTION_LOG: kv,
    ETI_BITGET_LIVE_ENABLED: "true", ETI_BITGET_EGRESS_VERIFIED: "true",
    BITGET_API_KEY: "key", BITGET_API_SECRET: "secret", BITGET_API_PASSPHRASE: "pass",
  };
  const app = { fetch: async () => Response.json({ decision: { action: "NO_TRADE", confidence: 0, consensus: { agreement: 0 } }, risk: { approved: true }, security: { severity: "none" } }) };
  const result = await runParallelAgentAutopilotCycle(env, app, 2_100_000, "scalping", { demoEnabled: true, liveEnabled: true }, {
    loadBitgetState: async () => ({ positions: [], orders: [] }),
  });
  const demo = result.environments.find((x: any) => x.mode === "bitget_demo");
  const live = result.environments.find((x: any) => x.mode === "bitget_live");
  assert.equal(demo.skipped, "environment_cycle_error");
  assert.match(demo.error, /demo_store_unavailable/);
  assert.notEqual(live.skipped, "environment_cycle_error");
  assert.equal(kv.data.has("agent-autopilot:last:bitget_live"), true);
});
