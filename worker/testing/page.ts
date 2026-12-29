// /testing: Backtest and Forward test buttons with their results. Works in the browser and inside the Android app.
import { AGENTS } from "./engine.ts";

const options = AGENTS.map((a) => `<option value="${a.id}" data-symbol="${a.symbol}">${a.label}</option>`).join("");

export const TESTING_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#07090c"><title>Backtest and Forward Test · Sigmael</title><link rel="stylesheet" href="/testing.css"></head><body><main>
<header><h1>Backtest &amp; Forward Test</h1><a href="/terminal">Terminal</a></header>
<p class="mut"><b>Backtest</b> replays the agent on past candles. <b>Forward test</b> starts now and paper-trades only new candles as they close. Neither sends an order.</p>
<label>Agent<select id="agent">${options}</select></label>
<label>Backtest length<select id="bars"><option value="300">Short · 300 candles</option><option value="600" selected>Medium · 600 candles</option><option value="1200">Long · 1200 candles</option></select></label>
<label>Starting equity (USDT)<input id="equity" type="number" inputmode="decimal" min="0" step="any" value="10000"></label>
<div class="row"><button id="backtest">Run backtest</button><button id="forward" class="alt">Start forward test</button></div>
<div class="row"><button id="reset" class="ghost" hidden>End forward test</button></div>
<p id="status" role="status" aria-live="polite"></p>
<section id="result" hidden aria-label="Result"></section>
<h2>Past results</h2><div id="history"></div>
<button id="clear" class="ghost">Clear past results</button>
</main><script src="/testing.js"></script></body></html>`;

export const TESTING_CSS = `:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#07090c;color:#eef2f7;font:14px/1.45 system-ui,sans-serif;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}
main{max-width:760px;margin:auto;padding:14px}header{display:flex;justify-content:space-between;align-items:center;gap:8px}h1{font-size:20px;margin:0}h2{font-size:15px;margin:22px 0 8px}a{color:#22d3ee}.mut,small{color:#8b94a3}
label{display:grid;gap:4px;margin:10px 0;color:#8b94a3;font-size:12px}input,select,button{font:inherit;min-height:44px;border-radius:10px;border:1px solid #2b3139;background:#12161c;color:#eef2f7;padding:8px 12px}
.row{display:flex;gap:10px;margin-top:8px}.row button{flex:1}button{cursor:pointer;font-weight:700}#backtest{background:#22d3ee;color:#07090c}.alt{background:#0ecb81;color:#07090c}.ghost{background:transparent}button:disabled{opacity:.5}button:focus-visible,select:focus-visible,input:focus-visible{outline:2px solid #fff}[hidden]{display:none!important}
.card{background:#12161c;border:1px solid #2b3139;border-radius:14px;padding:12px;margin-top:10px}.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin:10px 0}.stats div{background:#1a2029;border-radius:10px;padding:8px}.stats b{display:block;font-size:17px}
.up{color:#0ecb81}.down{color:#f6465d}svg{width:100%;height:120px;display:block}.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:12px;white-space:nowrap}td,th{padding:6px 8px;border-bottom:1px solid #2b3139;text-align:right}td:first-child,th:first-child{text-align:left}ul{padding-left:18px;color:#8b94a3;font-size:12px}`;

export const TESTING_JS = String.raw`(function(){
"use strict";
var $=function(id){return document.getElementById(id)}, worker=null, busy=false, MIN_CONFIDENCE=0;
function load(k,f){try{var v=localStorage.getItem("eti-testing:"+k);return v?JSON.parse(v):f}catch(e){return f}}
function save(k,v){try{if(v===null)localStorage.removeItem("eti-testing:"+k);else localStorage.setItem("eti-testing:"+k,JSON.stringify(v))}catch(e){say("This device could not save the result.")}}
function say(t){$("status").textContent=t}
function el(tag,text,cls){var n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n}
function pct(v){return (v>=0?"+":"")+v.toFixed(2)+"%"}
function money(v){return (v>=0?"+$":"-$")+Math.abs(v).toFixed(2)}
function when(t){return new Date(t).toLocaleString()}
function tone(v){return v>0?"up":v<0?"down":""}
function stat(box,name,value,cls){var d=el("div");d.appendChild(el("small",name));d.appendChild(el("b",value,cls));box.appendChild(d)}
function chart(points,start){
  var NS="http://www.w3.org/2000/svg",svg=document.createElementNS(NS,"svg");svg.setAttribute("viewBox","0 0 300 100");svg.setAttribute("preserveAspectRatio","none");svg.setAttribute("role","img");svg.setAttribute("aria-label","Equity curve");
  var ys=points.map(function(p){return p[1]}),lo=Math.min.apply(null,ys.concat(start)),hi=Math.max.apply(null,ys.concat(start)),span=hi-lo||1;
  function y(v){return 96-(v-lo)/span*92}
  function line(d,color,dash){var p=document.createElementNS(NS,"path");p.setAttribute("d",d);p.setAttribute("fill","none");p.setAttribute("stroke",color);p.setAttribute("vector-effect","non-scaling-stroke");if(dash)p.setAttribute("stroke-dasharray","4 4");svg.appendChild(p)}
  line("M0 "+y(start)+"H300","#8b94a3",true);
  line(points.map(function(p,i){return (i?"L":"M")+(i/(points.length-1||1)*300).toFixed(1)+" "+y(p[1]).toFixed(1)}).join(""),ys[ys.length-1]>=start?"#0ecb81":"#f6465d");
  return svg;
}
function table(head,rows){var wrap=el("div",undefined,"scroll"),t=el("table"),tr=el("tr");head.forEach(function(h){tr.appendChild(el("th",h))});t.appendChild(tr);
  rows.forEach(function(r){var tr=el("tr");r.forEach(function(c){tr.appendChild(el("td",c[0],c[1]))});t.appendChild(tr)});wrap.appendChild(t);return wrap}
function agentName(id){var o=$("agent").querySelector('option[value="'+id+'"]');return o?o.textContent:id}
function show(s){
  var box=$("result");box.textContent="";box.hidden=false;box.className="card";
  box.appendChild(el("h2",(s.mode==="forward"?"Forward test":"Backtest")+" · "+agentName(s.agentId)));
  box.appendChild(el("small",s.symbol+" · "+s.strategy+" · "+s.timeframe+" candles · "+when(s.from)+" to "+when(s.to)));
  var g=el("div",undefined,"stats");
  stat(g,"Return (incl. open)",pct(s.returnPct),tone(s.returnPct));stat(g,"Starting equity","$"+(s.startEquity||10000).toFixed(2));stat(g,"Simulated equity","$"+s.equity.toFixed(2));
  stat(g,"Closed trades",String(s.closed));stat(g,"Win rate (closed)",s.winRatePct===null?"—":s.winRatePct.toFixed(1)+"%");
  stat(g,"Profit factor",s.profitFactor===null?"—":s.profitFactor.toFixed(2));stat(g,"Max drawdown",s.drawdownPct.toFixed(2)+"%");
  stat(g,"Closed P&L",money(s.netPnl),tone(s.netPnl));stat(g,"Open P&L",money(s.openPnl),tone(s.openPnl));
  stat(g,"Buy and hold",pct(s.buyAndHoldPct),tone(s.buyAndHoldPct));stat(g,"Decisions checked",String(s.evaluations));
  box.appendChild(g);
  if(s.curve.length>1)box.appendChild(chart(s.curve,s.startEquity||10000));
  if(s.signal)box.appendChild(el("p","Latest signal ("+when(s.signal.at)+"): "+s.signal.decision+(s.signal.reason?" — "+s.signal.reason:"")));
  if(s.open.length){box.appendChild(el("h2","Open positions"));box.appendChild(table(["Opened","Entry","P&L"],s.open.map(function(p){return [[when(p.openedAt)],[String(+p.entry.toFixed(5))],[money(p.pnl),tone(p.pnl)]]})))}
  if(s.trades.length){box.appendChild(el("h2","Closed trades"));box.appendChild(table(["Opened","Closed","P&L"],s.trades.slice(-50).reverse().map(function(t){return [[when(t.openedAt)],[when(t.closedAt)],[money(t.pnl),tone(t.pnl)]]})))}
  else box.appendChild(el("p","No trade has closed in this period."));
  var why=Object.keys(s.decisions||{}).map(function(k){return k+": "+s.decisions[k]});
  if(why.length)box.appendChild(el("p",(s.mode==="forward"?"Signals since the last update — ":"What the signals said — ")+why.join(" · ")));
  var ul=el("ul");s.notes.forEach(function(n){ul.appendChild(el("li",n))});box.appendChild(ul);
}
function history(){
  var box=$("history"),list=load("history",[]);box.textContent="";$("clear").hidden=!list.length;
  if(!list.length){box.appendChild(el("p","No results yet.","mut"));return}
  list.forEach(function(s){var b=el("button",(s.mode==="forward"?"Forward":"Backtest")+" · "+agentName(s.agentId)+" · "+pct(s.returnPct)+" · "+s.closed+" trades · "+when(s.ranAt),"ghost");b.style.cssText="display:block;width:100%;text-align:left;margin-bottom:6px;font-weight:400";b.onclick=function(){show(s);$("result").scrollIntoView()};box.appendChild(b)});
}
function remember(s){
  var list=load("history",[]);
  // A running forward test keeps one entry that is brought up to date.
  if(s.mode==="forward")list=list.filter(function(x){return !(x.mode==="forward"&&x.agentId===s.agentId&&x.from===s.from)});
  list.unshift(s);save("history",list.slice(0,20));history();
}
function buttons(){
  var f=load("forward:"+$("agent").value,null);
  $("forward").textContent=f?"Update forward test":"Start forward test";$("reset").hidden=!f;
  ["backtest","forward","reset","agent","bars","equity","clear"].forEach(function(id){$(id).disabled=busy});
}
function run(mode){
  if(busy)return;
  var agentId=$("agent").value,state=null,equity=Number($("equity").value);
  if(!(equity>0&&isFinite(equity))&&!(mode==="forward"&&load("forward:"+agentId,null))){say("Enter a starting equity above zero.");return}
  save("equity",equity>0?equity:null);
  if(mode==="forward"){state=load("forward:"+agentId,null);if(!state){var now=Date.now();state={agentId:agentId,startedAt:now,lastProcessed:now,paper:null,curve:[],drawdownPct:0,peak:equity,evaluations:0,startEquity:equity};save("forward:"+agentId,state)}}
  busy=true;buttons();say("Starting…");
  if(worker)worker.terminate();
  worker=new Worker("/testing-worker.js");
  worker.onmessage=function(e){
    var m=e.data;if(m.type==="progress"){say(m.text);return}
    busy=false;
    if(m.type==="error")say(m.message);
    else{if(m.state)save("forward:"+agentId,m.state);show(m.summary);remember(m.summary);say(mode==="forward"?"Forward test updated "+when(Date.now())+". It updates while this page is open, and catches up when you return.":"Backtest finished.")}
    buttons();
  };
  worker.onerror=function(){busy=false;say("The test engine could not start. Reload the page.");buttons()};
  worker.postMessage({mode:mode,agentId:agentId,bars:Number($("bars").value),state:state,minConfidence:MIN_CONFIDENCE,equity:equity});
}
function selectAgent(){
  buttons();$("result").hidden=true;say("");
  var last=load("history",[]).filter(function(s){return s.agentId===$("agent").value})[0];if(last)show(last);
}
$("backtest").onclick=function(){run("backtest")};
$("forward").onclick=function(){run("forward")};
$("reset").onclick=function(){save("forward:"+$("agent").value,null);say("Forward test ended. Its last result stays in Past results.");buttons()};
$("clear").onclick=function(){save("history",null);$("result").hidden=true;history()};
$("agent").onchange=selectAgent;
var q=new URLSearchParams(location.search),match=$("agent").querySelector('option[data-symbol="'+(q.get("symbol")||"").replace(/[^A-Z]/g,"")+'"]');
if(match)$("agent").value=match.value;
$("equity").value=load("equity",10000);
history();selectAgent();
if(q.get("mode")==="forward"&&load("forward:"+$("agent").value,null))run("forward");
setInterval(function(){if(!document.hidden&&!busy&&load("forward:"+$("agent").value,null))run("forward")},60000);
})();`;
