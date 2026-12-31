/**
 * Phase 2 views for the command centre: Market Scanner
 * (the universe leaderboard at /api/omnisignal/universe). They are composed onto the base page by exact-marker replacement;
 * if a marker ever disappears from page.ts, composition throws and the tests fail instead of shipping a half-built page.
 * Same rules as page.ts: no backticks, dollar-brace sequences or backslashes inside the script text.
 */
import { commandPage } from "./page.ts";

const NAV_SCANNER_OLD = `<a class="item soon" aria-disabled="true" title="Not built yet">Market Scanner <em>soon</em></a>`;

const BODY = `
<section class="view" id="v-scanner">
 <div class="grid">
  <section class="card c12"><h3>Market Scanner <small>universe leaderboard, ranked by evidence quality</small></h3>
   <div class="row"><input id="scanTok" type="password" autocomplete="off" placeholder="ETI execution token (needed only to refresh a batch)" style="min-width:260px"><button id="scanRefresh">Refresh one batch</button><span class="mut">A refresh spends market-data requests; the scheduled job normally does this.</span></div>
   <div class="body" id="b-scan"></div><div class="foot" id="f-scan"></div></section>
 </div>
</section>
`;

const JS = `
VIEWS.push('scanner');
function kp(label,val,cls,sub){return '<div class="kpi"><small>'+esc(label)+'</small><b class="'+(cls||'')+'">'+val+'</b>'+(sub?'<small>'+sub+'</small>':'')+'</div>';}
async function loadScan(){
 var r=await api('/api/omnisignal/universe?limit=30');var d=r.data,c=d.coverage||{};
 var h='<div class="kpis">'+kp('Universe',esc(c.universeSize))+kp('Fresh',esc(c.fresh),'pos')+kp('Stale',esc(c.stale),c.stale?'neg':'')+kp('Never analysed',esc(c.neverAnalysed))+kp('Errors',esc(c.errors),c.errors?'neg':'')+kp('Oldest result',ageStr(c.oldestAgeMs))+kp('Actionable',esc(d.actionable))+'</div>';
 h+='<div class="foot">Universe built '+esc(c.builtAt||'never')+(c.strategy?' \u00b7 strategy '+esc(c.strategy):'')+'. The 1,000 to 2,000 market scan every 10 minutes target is not met: ETI currently tracks '+esc(c.universeSize)+' liquidity-filtered symbols and analyses them in rotating batches, so only the fresh count above is current.</div>';
 var rows=d.leaderboard||[];
 h+=rows.length?'<div class="scroll" style="margin-top:8px;max-height:420px"><table><tr><th>#</th><th>Symbol</th><th>Decision</th><th>Dir</th><th>Opportunity</th><th>Validation</th><th>Confidence</th><th>R:R to TP3</th><th>Agreement</th><th>Liquidity</th></tr>'+rows.map(function(x){return '<tr><td>'+esc(x.rank==null?'\u2014':x.rank)+'</td><td><b>'+esc(x.symbol)+'</b></td><td>'+esc(x.decision)+'</td><td class="'+(x.direction==='LONG'?'pos':x.direction==='SHORT'?'neg':'mut')+'">'+esc(x.direction||'\u2014')+'</td><td>'+esc(x.opportunityScore==null?'\u2014':x.opportunityScore)+'</td><td>'+esc(x.validationScore==null?'\u2014':x.validationScore)+'</td><td>'+esc(x.confidence==null?'\u2014':x.confidence)+'</td><td>'+esc(x.riskRewardToTP3==null?'\u2014':x.riskRewardToTP3)+'</td><td class="mut">'+esc(x.agreement||'\u2014')+'</td><td class="mut">'+esc(x.liquidity||'\u2014')+'</td></tr>';}).join('')+'</table></div>':'<div class="empty" style="margin-top:8px">The leaderboard is empty: no symbols have been analysed yet. The scheduled scan fills it over time.</div>';
 h+='<div class="foot">'+esc(d.note||'')+' Analysis only: this scanner never submits orders.</div>';
 $('b-scan').innerHTML=h;feed('universe scanner',true,r.ms,rows.length);
 return {ms:r.ms,source:'universe leaderboard'};
}
async function scanRefresh(){
 var tok=$('scanTok').value||S.token;if(!tok){openModal('Refresh scanner batch','<div class="empty">Enter the ETI execution token first. Refreshing spends market-data requests.</div>');return;}
 openModal('Refresh scanner batch','<div class="mut">Analysing the next batch\u2026</div>');
 try{var r=await api('/api/omnisignal/universe/refresh?strategy=intraday',{method:'POST',headers:{Authorization:'Bearer '+tok}});var d=r.data;$('mb').innerHTML='<div class="row"><span class="pill">Analysed: <b>'+esc((d.analysed||[]).join(', ')||'none')+'</b></span><span class="pill">Errors: <b>'+esc((d.errors||[]).length)+'</b></span><span class="mut">'+r.ms+' ms</span></div>'+((d.errors||[]).length?'<div class="err" style="margin-top:8px">'+esc(d.errors.join(', '))+'</div>':'')+(d.universeError?'<div class="err" style="margin-top:8px">Universe refresh error: '+esc(d.universeError)+'</div>':'');run('scan',loadScan);}
 catch(e){$('mb').innerHTML='<div class="err">Refresh failed: '+esc(e.message)+'</div>';feed('universe scanner',false,0,0,e.message);}
}
/* Updated for the in-process safeguards engine (the external risk gateway was removed). These declarations replace the earlier ones of the same name. */
function sgRows(d){var sg=d.safeguards||{};return sg;}
async function loadHealth(){
 var rs=await Promise.allSettled([api('/api/system/health'),api('/api/execution/status'),api('/api/readiness/status'),api('/api/market/diag?symbol='+S.symbol)]);
 var h='<table>';var ms=0;
 var r=rs[0];if(r.status==='fulfilled'){ms=r.value.ms;h+=hrow('Cloudflare Worker','ok','status '+esc(r.value.data.status)+' \u00b7 '+r.value.ms+' ms');}else h+=hrow('Cloudflare Worker','bad',r.reason.message);
 r=rs[1];if(r.status==='fulfilled'){var d=r.value.data,sg=sgRows(d);
  h+=hrow('Execution gateway','ok','mode '+d.mode+' \u00b7 live trading '+(d.live_trading_enabled?'ON':'off')+' \u00b7 live available: '+yn(d.live_trading_available));
  var sgOk=sg.valid_order_checks===true&&sg.duplicate_protection===true&&sg.balance_check===true&&sg.holdings_check===true;
  h+=hrow('In-process safeguards',sg.engine?(sgOk?'ok':'warn'):'warn',sg.engine?('engine '+sg.engine+' \u00b7 order checks '+yn(sg.valid_order_checks)+' \u00b7 balance '+yn(sg.balance_check)+' \u00b7 holdings '+yn(sg.holdings_check)+' \u00b7 duplicate protection '+yn(sg.duplicate_protection)+(sg.duplicate_window_seconds?' ('+sg.duplicate_window_seconds+' s)':'')+' \u00b7 max order qty '+(sg.max_order_quantity==null?'not reported':sg.max_order_quantity)):'not reported');
  h+=hrow('Rejection audit',sg.rejection_audit===true?'ok':'warn',sg.rejection_audit===true?'rejected orders are logged':'rejected orders are not being logged');
  h+=hrow('Execution audit log',d.audit_log_configured===true?'ok':'warn',d.audit_log_configured===true?'configured':(d.audit_log_configured===false?'not configured':'not reported'));
  h+=hrow('Kill switch',d.kill_switch?'bad':'ok',d.kill_switch?'ACTIVE: execution blocked':'inactive');
  h+=hrow('Transfers',d.transfers===false?'ok':'warn',d.transfers===false?'disabled':yn(d.transfers));
 }else h+=hrow('Execution gateway','bad',r.reason.message);
 r=rs[2];if(r.status==='fulfilled'){var m=r.value.data.markets||{};['crypto','forex','equities'].forEach(function(k){var v=m[k]&&m[k].priceData;h+=hrow(k.charAt(0).toUpperCase()+k.slice(1)+' price data',String(v).indexOf('connected')===0?'ok':'warn',v);});}else h+=hrow('Readiness engine','bad',r.reason.message);
 r=rs[3];if(r.status==='fulfilled'){h+=hrow('Market providers (diagnostics)','ok','diagnostic endpoint reachable \u00b7 '+r.value.ms+' ms');D.diag=r.value.data;}else h+=hrow('Market providers (diagnostics)','bad',r.reason.message);
 h+='</table>';$('b-health').innerHTML=h;D.health=true;return {ms:ms,source:'Worker status endpoints'};
}
async function loadRisk(){
 var rs=await Promise.allSettled([api('/api/execution/status')]);if(rs[0].status==='rejected')throw new Error(rs[0].reason.message);
 var d=rs[0].value.data,sg=sgRows(d);
 var rows=[['Execution mode',d.mode],['Live trading enabled',d.live_trading_enabled],['Live trading available',d.live_trading_available],['Readiness gate',d.readiness_gate],['Kill switch',d.kill_switch],['Safeguards engine',sg.engine],['Valid-order checks',sg.valid_order_checks],['Balance check',sg.balance_check],['Holdings check (spot SELL needs an existing holding)',sg.holdings_check],['Duplicate-order protection',sg.duplicate_protection],['Duplicate window (seconds)',sg.duplicate_window_seconds],['Maximum order quantity',sg.max_order_quantity],['Rejection audit',sg.rejection_audit],['Audit log configured',d.audit_log_configured],['Withdrawal permissions enabled',d.withdrawal_permissions],['Transfers enabled',d.transfers],['Alpaca paper configured',d.alpaca_paper_configured],['Binance testnet configured',d.binance_testnet_configured],['Internal paper ledger available',d.internal_paper_available],['Automatic sessions',d.auto_sessions]];
 var show=function(v){return v===true?'yes':v===false?'no':(v==null?'not reported':String(v));};
 $('b-risk').innerHTML='<table>'+rows.map(function(x){return '<tr><td>'+esc(x[0])+'</td><td><b>'+esc(show(x[1]))+'</b></td></tr>';}).join('')+'</table><div class="foot">Read-only view of the in-process safeguards. They run on the server for every order; this page cannot change or bypass them, and no button here can enable live trading.</div>';
 return {ms:rs[0].value.ms,source:'execution status endpoints'};
}
async function autoStatus(){
 var ex=S.exec||null;var h='<table><tr><td>Environment</td><td><b>'+(ex?(ex.live_trading_enabled?'LIVE SWITCH ON':'PAPER / TESTNET ONLY'):'unknown (status unavailable)')+'</b></td></tr><tr><td>Live trading available</td><td>'+(ex?yn(ex.live_trading_available):'unknown')+'</td></tr></table>';
 openModal('Auto Trade status',h+'<div class="foot">Auto-trading is configured on the server and cannot be switched on from this page. No dashboard control can enable live trading.</div>');
}
LOADERS.scanner=function(){run('scan',loadScan);};
$('scanRefresh').onclick=scanRefresh;
(function(){var h=(location.hash||'').slice(1);if(h==='scanner')showView(h);})();
`;

function swap(html: string, old: string, neu: string): string {
  if (!html.includes(old)) throw new Error("command page composition failed: marker not found: " + old.slice(0, 60));
  return html.replace(old, () => neu);
}

export function commandPageFull(): string {
  let h = commandPage();
  h = swap(h, NAV_SCANNER_OLD, `<a class="item" data-view="scanner" href="#scanner">Market Scanner</a>`);
  h = swap(h, `</main>\n<div class="qa"`, BODY + `</main>\n<div class="qa"`);
  const i = h.lastIndexOf("</script>");
  if (i < 0) throw new Error("command page composition failed: script end not found");
  return h.slice(0, i) + JS + h.slice(i);
}
