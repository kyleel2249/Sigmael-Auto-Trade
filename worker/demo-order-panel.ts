import { TRADING_PORTFOLIOS, tradingAssignmentByAgentId } from "./agents/portfolio-config.ts";

/** Manual Bitget Demo practice orders. A new order must match an agent's assignment, so the person picks one. */
export function demoOrderPanel(): string {
  const options = TRADING_PORTFOLIOS.flatMap((p) => [p.dayAgent, p.scalpAgent]).map((id) => {
    const a = tradingAssignmentByAgentId(id)!;
    return `<option value="${id}" data-symbol="${a.symbol}" data-strategy="${a.strategy}" data-interval="${a.interval}">${a.symbol} · ${a.interval} · ${a.strategy} (${id})</option>`;
  }).join("");
  return `<div id="demoOrderPanel" style="margin-top:12px"><strong>Bitget Demo practice order (simulated)</strong>
<label>Agent assignment<select id="demoAgent">${options}</select></label>
<label>Action<select id="demoAction"><option value="buy">Buy (open long)</option><option value="sell">Sell (open short)</option><option value="close-sell">Close long</option><option value="close-buy">Close short</option></select></label>
<label>Quantity<input id="demoQty" type="number" min="0" step="any"></label>
<button type="button" id="demoSubmit">Place demo order</button>
<div id="demoResult" class="execution-output" role="status" aria-live="polite">Simulated only. No real money is used.</div></div>
<script>
(function(){
 var el=function(id){return document.getElementById(id);};
 el('demoSubmit').onclick=async function(){
  var o=el('demoAgent').selectedOptions[0],act=el('demoAction').value,close=act.indexOf('close-')===0,qty=Number(el('demoQty').value),out=el('demoResult');
  if(!(qty>0)){out.textContent='Enter a quantity above zero.';return;}
  var body={broker:'bitget_demo',bitgetMarket:'usdt-futures',symbol:o.dataset.symbol,side:close?act.slice(6):act,type:'market',quantity:qty,interval:o.dataset.interval,strategyId:o.dataset.strategy,
   clientOrderId:'demo'+crypto.randomUUID().replace(/-/g,'').slice(0,28),executionSource:{actorType:'manual_user',actorId:o.value,sourceName:'ETI Dashboard',triggerReason:'Manual demo practice order'}};
  if(close)body.tradeSide='close';
  var send=function(){return fetch('/api/orders/live',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify(body)});};
  el('demoSubmit').disabled=true;out.textContent='Submitting…';
  try{
   var r=await send();
   if(r.status===401&&typeof startSessions==='function'){await startSessions();r=await send();}
   var d=await r.json().catch(function(){return {};});
   out.textContent=(r.ok&&d.ok!==false?'Demo order accepted. ':'Demo order refused ('+r.status+'). ')+(d.message||d.error||d.outcome||'');
  }catch(e){out.textContent='No response received: '+e.message;}
  el('demoSubmit').disabled=false;
 };
})();
</script>`;
}
