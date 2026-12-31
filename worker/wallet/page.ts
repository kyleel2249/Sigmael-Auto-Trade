/**
 * ETI Wallet page (/wallet), served by the Worker so it shows even when no FastAPI backend (BACKEND_URL) is configured.
 * It shows the single Demo wallet from /api/demo/state.
 * Nothing is invented: when storage is unbound, the session fails or a price is stale the page says so.
 * NOTE: this HTML lives in a template literal. Keep the embedded script free of backticks, dollar-brace sequences and backslashes.
 */
const CSS = `
:root{color-scheme:dark;--bg:#020817;--ok:#00f59b;--bad:#ff365d;--warn:#ffc247;--txt:#eaf5ff;--mut:#91a9c4;--line:#11658d}
*{box-sizing:border-box}body{margin:0;background:#041329;color:var(--txt);font:14px/1.5 Inter,system-ui,sans-serif}
a{color:#00e5ff;text-decoration:none}main{max-width:1100px;margin:0 auto;padding:20px 16px 40px}
nav{display:flex;gap:14px;flex-wrap:wrap;margin-bottom:16px}h1{margin:0 0 4px;font-size:22px}
.grid{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));margin:14px 0}
.card{border:1px solid var(--line);border-radius:14px;padding:14px;background:#061a30}.card small{display:block;color:var(--mut)}.card b{font-size:22px}
.up{color:var(--ok)}.dn{color:var(--bad)}.mut{color:var(--mut)}.note{border:1px dashed rgba(255,194,71,.6);color:var(--warn);border-radius:10px;padding:10px;margin:10px 0}
table{width:100%;border-collapse:collapse}th,td{padding:7px 5px;border-bottom:1px solid #153047;text-align:left;font-size:13px}th{color:var(--mut)}.scroll{overflow-x:auto}
button{background:#081d37;color:var(--txt);border:1px solid #102f50;border-radius:8px;padding:6px 12px;cursor:pointer}
`;

const BODY = `
<main>
<nav><a href="/">Dashboard</a><a href="/command">Command Centre</a><a href="/pro">ETI Pro</a><a href="/wallet"><b>Wallet</b></a></nav>
<h1>Wallet</h1>
<div class="mut">Simulated Demo wallet. No real funds are held or moved from this page.</div>
<h2>Demo trading wallet</h2>
<div class="mut">Agent runs and demo orders trade this account.</div>
<div id="demoStatus" class="note" aria-live="polite">Loading demo wallet...</div>
<div class="grid" id="demoKpis"></div>
<div class="card"><b>Open demo positions and resting orders</b><div class="scroll"><table><thead><tr><th>Symbol</th><th>Side</th><th>Qty</th><th>Entry / limit</th><th>Mark</th><th>Unrealized</th></tr></thead><tbody id="demoPos"><tr><td colspan="6" class="mut">Loading...</td></tr></tbody></table></div></div>
<div class="card" style="margin-top:12px"><b>Recent closed demo trades</b><div class="scroll"><table><thead><tr><th>Closed</th><th>Symbol</th><th>Side</th><th>Net</th><th>Reason</th></tr></thead><tbody id="demoClosed"></tbody></table></div></div>
<div class="card" style="margin-top:12px"><b>Last agent run</b><div id="demoRun" class="mut">Loading...</div></div>
<p><button id="reload">Reload</button></p>
</main>
`;

const SCRIPT = `
(function(){
function $(i){return document.getElementById(i)}
function num(v){return typeof v==='number'&&isFinite(v)}
function fmt(v,d){return num(v)?v.toLocaleString(undefined,{maximumFractionDigits:d==null?2:d}):'n/a'}
function esc(s){return String(s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function kpi(l,v,cls){return '<div class="card"><small>'+esc(l)+'</small><b class="'+(cls||'')+'">'+esc(v)+'</b></div>'}
function sign(v){return num(v)?(v>=0?'up':'dn'):'mut'}
var busy=false;
function row(c,n){return '<tr><td colspan="'+n+'" class="mut">'+esc(c)+'</td></tr>'}
async function loadDemo(){
  if(busy)return;busy=true;var st=$('demoStatus');
  try{
    var r=await fetch('/api/demo/state',{cache:'no-store'}),d=await r.json();
    if(!r.ok||!d.account)throw new Error(d.error||('HTTP '+r.status));
    var a=d.account;
    st.className='mut';st.textContent='Updated '+new Date().toLocaleTimeString();
    $('demoKpis').innerHTML=kpi('Equity (USDT)',fmt(a.equity),sign(a.equity-a.startingBalance))+kpi('Balance',fmt(a.balance))+kpi('Available',fmt(a.available))+kpi('Used margin',fmt(a.usedMargin))+kpi('Unrealized P/L',fmt(a.unrealized),sign(a.unrealized))+kpi('Realized P/L',fmt(a.realized),sign(a.realized))+kpi('Closed trades',fmt(a.trades))+kpi('Starting balance',fmt(a.startingBalance));
    var open=(d.positions||[]).map(function(x){return '<tr><td>'+esc(x.symbol)+'</td><td>'+esc(x.direction)+'</td><td>'+fmt(x.quantity,6)+'</td><td>'+fmt(x.entryPrice,5)+'</td><td>'+fmt(x.markPrice,5)+'</td><td class="'+sign(x.unrealizedPnl)+'">'+fmt(x.unrealizedPnl,4)+'</td></tr>'}).concat((d.pending||[]).map(function(x){return '<tr><td>'+esc(x.symbol)+'</td><td>'+esc(x.side)+' (waiting)</td><td>'+fmt(x.quantity,6)+'</td><td>'+fmt(x.limitPrice,5)+'</td><td></td><td></td></tr>'}));
    $('demoPos').innerHTML=open.join('')||row('No open positions or resting orders.',6);
    $('demoClosed').innerHTML=(d.closed||[]).slice(-20).reverse().map(function(t){return '<tr><td>'+esc(new Date(t.closedAt).toLocaleString())+'</td><td>'+esc(t.symbol)+'</td><td>'+esc(t.side)+'</td><td class="'+sign(t.net)+'">'+fmt(t.net,4)+'</td><td>'+esc(t.reason)+'</td></tr>'}).join('')||row('No closed trades yet.',5);
  }catch(e){st.className='note';st.textContent='Demo wallet unavailable: '+(e&&e.message?e.message:'network error')}
  try{
    var q=await fetch('/api/autotrade',{cache:'no-store'}),j=await q.json(),l=j.last;
    var text=!l?'No agent run recorded. Agents run when you press Run agents now on the trade page, or while the Android auto-trade loop is on.'
      :new Date(l.at).toLocaleString()+' - '+(l.submitted||0)+' order(s)'+(l.skipped?' - skipped: '+l.skipped:'')+(l.outcomes||[]).map(function(o){return ' | '+o.symbol+' '+o.status+(o.reason||o.error?': '+(o.reason||o.error):'')}).join('');
    $('demoRun').textContent=text;
  }catch(e){$('demoRun').textContent='Agent status unavailable.'}
  busy=false;
}
$('reload').onclick=loadDemo;loadDemo();setInterval(loadDemo,15000);
})();
`;

export function walletPage(): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ETI Wallet</title><style>${CSS}</style></head><body>${BODY}<script>${SCRIPT}</script></body></html>`;
}
