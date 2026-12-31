import { getMarketData, providerOrder, INTERVALS, type MarketEnv } from "../market.ts";
import { independentMarketAssessment, parseSignal, evaluateConsensus, type NormalizedGainzSignal } from "./engine.ts";
import { detectFVG, detectDisplacement } from "../analysis/smc.ts";

export interface GainzEnv extends MarketEnv {
  ETI_PORTFOLIO_DB?: D1Database;
  ETI_GAINZ_WEBHOOK_SECRET?: string;
  ETI_GAINZ_ADMIN_TOKEN?: string;
  ETI_EXECUTION_TOKEN?: string;
}
const H = { "content-type":"application/json; charset=utf-8", "cache-control":"no-store", "access-control-allow-origin":"*" };
const reply = (data: unknown, status=200, extra: Record<string,string>={}) => new Response(JSON.stringify(data),{status,headers:{...H,...extra}});
const MAX_BODY = 256 * 1024;
const nowIso = (n:number) => new Date(n).toISOString();
async function bodyText(req:Request):Promise<string|null>{ const len=Number(req.headers.get("content-length")||0); if(len>MAX_BODY)return null; const t=await req.text(); return t.length<=MAX_BODY?t:null; }
async function jsonBody(req:Request){ const t=await bodyText(req); if(t===null)return null; try{return JSON.parse(t)}catch{return null;} }
async function tokenOk(req:Request, env:GainzEnv):Promise<boolean>{
  const expected=env.ETI_GAINZ_ADMIN_TOKEN||env.ETI_EXECUTION_TOKEN, supplied=(req.headers.get("authorization")||"").replace(/^Bearer\s+/i,"");
  if(!expected||!supplied||supplied.length!==expected.length)return false;
  const [a,b]=await Promise.all([expected,supplied].map(v=>crypto.subtle.digest("SHA-256",new TextEncoder().encode(v))));
  const x=new Uint8Array(a),y=new Uint8Array(b);let diff=0;for(let i=0;i<x.length;i++)diff|=x[i]^y[i];return diff===0;
}
async function hmacOk(secret:string,ts:string,raw:string,signature:string):Promise<boolean>{
  if(!/^\d{10,13}$/.test(ts)||!/^sha256=[a-f0-9]{64}$/i.test(signature))return false;
  const ms=Number(ts)*(ts.length===10?1000:1); if(!Number.isFinite(ms)||Math.abs(Date.now()-ms)>300_000)return false;
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const mac=new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(ts+"."+raw)));
  const hex=[...mac].map(x=>x.toString(16).padStart(2,"0")).join("");
  const got=signature.slice(7).toLowerCase();let d=hex.length^got.length;for(let i=0;i<Math.min(hex.length,got.length);i++)d|=hex.charCodeAt(i)^got.charCodeAt(i);return d===0;
}
function db(env:GainzEnv){return env.ETI_PORTFOLIO_DB;}
async function event(d:D1Database,id:string,type:string,payload:unknown,at:number){await d.prepare("INSERT INTO gainz_events(signal_id,event_type,payload_json,created_at) VALUES(?,?,?,?)").bind(id,type,JSON.stringify(payload),at).run();}
async function persistSignal(d:D1Database,s:NormalizedGainzSignal){
  const existing=await d.prepare("SELECT id FROM gainz_signals WHERE id=?").bind(s.id).first<{id:string}>();
  if(existing)return {duplicate:true};
  const peer=await d.prepare("SELECT engine,direction,signal_timestamp FROM gainz_signals WHERE symbol=? AND timeframe=? AND engine<>? AND received_at>=? ORDER BY received_at DESC LIMIT 1")
    .bind(s.symbol,s.timeframe,s.engine,s.receivedAt-900_000).first<{engine:string;direction:string;signal_timestamp:number}>();
  const c=evaluateConsensus(s,peer||null);s.consensus=c.consensus;s.consensusScore=c.consensusScore;
  await d.prepare("INSERT INTO gainz_signals(id,engine,preset,symbol,exchange_name,market,direction,timeframe,signal_timestamp,received_at,entry,stop_loss,tp1,tp2,tp3,state,score,consensus,consensus_score,reward_risk,reasons_json,payload_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .bind(s.id,s.engine,s.preset,s.symbol,s.exchange,s.market,s.direction,s.timeframe,s.signalTimestamp,s.receivedAt,s.entry,s.stopLoss,s.targets[0]??null,s.targets[1]??null,s.targets[2]??null,s.state,s.score,s.consensus,s.consensusScore,s.rewardRisk,JSON.stringify(s.reasons),JSON.stringify(s.payload)).run();
  await event(d,s.id,"signal_received",{engine:s.engine,direction:s.direction,state:s.state},s.receivedAt);
  if(peer)await event(d,s.id,"dual_engine_"+s.consensus,{peerEngine:peer.engine,peerDirection:peer.direction,consensusScore:s.consensusScore},s.receivedAt);
  return {duplicate:false,consensus:s.consensus,consensusScore:s.consensusScore};
}
async function ensureTables(d:D1Database){return await d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='gainz_signals'").first<{name:string}>();}
const LIMIT=(v:string|null,d=50)=>Math.max(1,Math.min(200,Math.floor(Number(v)||d)));
export async function handleGainz(req:Request,env:GainzEnv,now=Date.now()):Promise<Response>{
  const url=new URL(req.url),path=url.pathname.replace(/\/+$/,"")||"/";
  if(!path.startsWith("/api/gainz"))return reply({error:"not_found"},404);
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers:{...H,"access-control-allow-methods":"GET,POST,PUT,OPTIONS","access-control-allow-headers":"authorization,content-type,x-eti-gainz-timestamp,x-eti-gainz-signature"}});
  if(path==="/api/gainz/webhook"){
    if(req.method!=="POST")return reply({error:"method_not_allowed"},405);
    if(!env.ETI_GAINZ_WEBHOOK_SECRET)return reply({error:"webhook_not_configured",detail:"Set ETI_GAINZ_WEBHOOK_SECRET as a Worker secret."},503);
    const raw=await bodyText(req);if(raw===null)return reply({error:"body_too_large_or_unreadable"},413);
    if(!await hmacOk(env.ETI_GAINZ_WEBHOOK_SECRET,req.headers.get("x-eti-gainz-timestamp")||"",raw,req.headers.get("x-eti-gainz-signature")||""))return reply({error:"invalid_webhook_signature_or_timestamp"},401);
    let p:any;try{p=JSON.parse(raw)}catch{return reply({error:"invalid_json"},400);}
    const d=db(env);if(!d)return reply({error:"database_not_configured"},503);
    try{
      const cfgRow=await d.prepare("SELECT config_json FROM gainz_config WHERE id=1").first<any>();
      const cfg={...defaultConfig,...(cfgRow?JSON.parse(cfgRow.config_json):{})};
      const s=parseSignal(p,now,cfg.maxSignalAgeSeconds,cfg.minimumRewardRisk);if(!s)return reply({error:"invalid_signal_payload",required:["engine","symbol","direction","timeframe","signalTimestamp"]},400);
      if(!await ensureTables(d))return reply({error:"migration_required",migration:"0014_gainz_intelligence.sql"},503);
      const saved=await persistSignal(d,s);
      return reply({accepted:!saved.duplicate,duplicate:saved.duplicate,signalId:s.id,state:s.state,consensus:s.consensus,consensusScore:s.consensusScore},saved.duplicate?200:202);
    }catch(e){return reply({error:"signal_persistence_failed",detail:e instanceof Error?e.message:"database error"},503);}
  }
  if(path==="/api/gainz/status"&&req.method==="GET"){
    const d=db(env);let ready=false;try{ready=!!(d&&await ensureTables(d));}catch{}
    return reply({service:"ETI GainzAlgo Intelligence Centre",engines:["gainz_v2","gainz_v2_alpha"],databaseConfigured:!!d,databaseReady:ready,webhookConfigured:!!env.ETI_GAINZ_WEBHOOK_SECRET,executionMode:"existing ETI paper/testnet safeguards only",automaticOrderSubmission:false,proprietaryAlgorithmsAccessible:false,asOf:nowIso(now)});
  }
  if(!await tokenOk(req,env))return reply({error:"unauthorized",detail:"Use the ETI Gainz admin token or execution token."},401,{"www-authenticate":"Bearer"});
  const d=db(env);if(!d)return reply({error:"database_not_configured"},503);
  if(!await ensureTables(d))return reply({error:"migration_required",migration:"0014_gainz_intelligence.sql"},503);
  if(path==="/api/gainz/signals"&&req.method==="GET"){
    const engine=url.searchParams.get("engine"),symbol=url.searchParams.get("symbol")?.toUpperCase(),limit=LIMIT(url.searchParams.get("limit"));
    const rows=await d.prepare("SELECT id,engine,preset,symbol,exchange_name,market,direction,timeframe,signal_timestamp,received_at,entry,stop_loss,tp1,tp2,tp3,state,score,consensus,consensus_score,reward_risk,reasons_json FROM gainz_signals WHERE (? IS NULL OR engine=?) AND (? IS NULL OR symbol=?) ORDER BY received_at DESC LIMIT ?")
      .bind(engine,engine,symbol||null,symbol||null,limit).all();
    return reply({count:rows.results.length,signals:rows.results});
  }
  if(path==="/api/gainz/compare"&&req.method==="GET"){
    const rows=await d.prepare("SELECT s.engine,COUNT(*) AS signals, SUM(CASE WHEN s.consensus='agreement' THEN 1 ELSE 0 END) AS agreements,SUM(CASE WHEN s.consensus='conflict' THEN 1 ELSE 0 END) AS conflicts,COUNT(o.signal_id) AS resolved,SUM(CASE WHEN o.outcome='win' THEN 1 ELSE 0 END) AS wins,SUM(CASE WHEN o.outcome='loss' THEN 1 ELSE 0 END) AS losses,AVG(o.net_r) AS avg_net_r FROM gainz_signals s LEFT JOIN gainz_outcomes o ON o.signal_id=s.id GROUP BY s.engine").all();
    const outcomes=await d.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN outcome='win' THEN 1 ELSE 0 END) AS wins, SUM(CASE WHEN outcome='loss' THEN 1 ELSE 0 END) AS losses, SUM(net_r) AS net_r FROM gainz_outcomes").first<any>();
    return reply({engines:rows.results,combined:outcomes,note:"Metrics use only manually or independently resolved outcomes; no win rate is inferred from signal direction."});
  }
  if(path==="/api/gainz/config"&&req.method==="GET"){
    const row=await d.prepare("SELECT config_json,updated_at FROM gainz_config WHERE id=1").first<any>();
    return reply({config:row?JSON.parse(row.config_json):defaultConfig,updatedAt:row?.updated_at??null});
  }
  if(path==="/api/gainz/config"&&req.method==="PUT"){
    const p=await jsonBody(req);if(!p||typeof p!=="object")return reply({error:"invalid_json"},400);
    const c:any={...defaultConfig,...p};
    if(!["manual_approval","analysis_only"].includes(c.executionMode))return reply({error:"invalid_execution_mode"},400);
    if(!Number.isFinite(c.v2Weight)||!Number.isFinite(c.alphaWeight)||c.v2Weight<0||c.alphaWeight<0||c.v2Weight+c.alphaWeight<=0)return reply({error:"invalid_engine_weights"},400);
    if(!Number.isFinite(c.minimumRewardRisk)||c.minimumRewardRisk<0.1||c.minimumRewardRisk>20)return reply({error:"invalid_minimum_reward_risk"},400);
    if(!Number.isInteger(c.maxSignalAgeSeconds)||c.maxSignalAgeSeconds<60||c.maxSignalAgeSeconds>86400)return reply({error:"invalid_max_signal_age"},400);
    c.v2Weight=Math.min(100,c.v2Weight);c.alphaWeight=Math.min(100,c.alphaWeight);c.autoExecute=false;
    await d.prepare("INSERT INTO gainz_config(id,config_json,updated_at) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET config_json=excluded.config_json,updated_at=excluded.updated_at").bind(JSON.stringify(c),now).run();
    return reply({saved:true,config:c,updatedAt:nowIso(now)});
  }

  if((path==="/api/gainz/execute/preview"||path==="/api/gainz/execute")&&req.method==="POST"){
    return reply({error:"perpetual_paper_retired",detail:"Protected perpetual execution was removed with the paper and testnet futures accounts. Signals remain available for analysis."},410);
  }
  if(path==="/api/gainz/outcomes"&&req.method==="POST"){
    const p=await jsonBody(req);if(!p||typeof p!=="object"||typeof p.signalId!=="string"||!["win","loss","breakeven","cancelled"].includes(p.outcome))return reply({error:"invalid_outcome"},400);
    const netR=Number(p.netR);if(!Number.isFinite(netR)||Math.abs(netR)>100)return reply({error:"invalid_net_r"},400);
    const signal=await d.prepare("SELECT id FROM gainz_signals WHERE id=?").bind(p.signalId).first<any>();if(!signal)return reply({error:"signal_not_found"},404);
    try{await d.prepare("INSERT INTO gainz_outcomes(signal_id,outcome,net_r,pnl,closed_at,notes) VALUES(?,?,?,?,?,?)").bind(p.signalId,p.outcome,netR,Number.isFinite(Number(p.pnl))?Number(p.pnl):null,now,String(p.notes||"").slice(0,1000)).run();}
    catch{return reply({error:"outcome_already_recorded"},409);}
    await event(d,p.signalId,"outcome_recorded",{outcome:p.outcome,netR},now);return reply({saved:true,signalId:p.signalId});
  }
  if(path==="/api/gainz/analyse"&&req.method==="GET"){
    const symbol=(url.searchParams.get("symbol")||"XAUUSDT").toUpperCase(),interval=url.searchParams.get("interval")||"15m",market=url.searchParams.get("market")==="futures"?"futures":"spot";
    if(!/^[A-Z0-9]{5,24}$/.test(symbol)||!INTERVALS.includes(interval))return reply({error:"invalid_symbol_or_interval"},400);
    try{
      const result=await getMarketData("klines",{symbol,interval,limit:300,market},providerOrder(env));
      const rows=result.data as any[];
      const assessment=independentMarketAssessment(rows as any);
      return reply({symbol,interval,market,provider:result.provider,assessment,fairValueGaps:detectFVG(rows as any[]).slice(-12),displacements:detectDisplacement(rows as any[]).slice(-12),asOf:nowIso(now),source:"ETI independent analysis; not GainzAlgo proprietary logic"});
    }catch(e){return reply({error:"market_data_unavailable",detail:e instanceof Error?e.message:"provider failure"},503);}
  }
  return reply({error:"not_found",path},404);
}
const defaultConfig={v2Enabled:true,alphaEnabled:true,v2Weight:40,alphaWeight:40,etiValidationWeight:20,executionMode:"manual_approval",minimumRewardRisk:1.5,maxSignalAgeSeconds:900,autoExecute:false};
