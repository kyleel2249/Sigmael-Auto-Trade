/**
 * Dashboard Wallet section: the single Demo wallet from /api/demo/state. Injected into the dashboard HTML by
 * worker/wallet/inject.ts; kept free of backticks, dollar-brace sequences and backslashes.
 */
export const WALLET_CSS = `
.wl{margin-top:14px}.wl h2{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}
.wlk{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin:8px 0}
.wlk div{border:1px solid var(--line);border-radius:10px;padding:8px 10px;background:#0b1422}.wlk small{display:block;color:var(--muted);font-size:11px}.wlk b{font-size:18px}
.wl .pos{color:#21d69a}.wl .neg{color:#ff637d}.wlmsg{border:1px solid var(--line);color:var(--muted);border-radius:8px;padding:6px 10px;margin:6px 0;font-size:12px}
.wlmsg.warn{border-color:#b65c38;color:#ffb08c}.wl table{width:100%;border-collapse:collapse;font-size:12px}.wl th,.wl td{text-align:left;padding:6px 8px;border-bottom:1px solid #1d2a3e}.wl th{color:var(--muted)}
`;

export const WALLET_HTML = `
<section class="panel wl" id="walletPanel" aria-label="Wallet">
<h2><span>Wallet</span><span><span class="muted" id="wlMeta">Loading…</span> <button id="wlReload" type="button">Reload</button></span></h2>
<div id="wlDemo" class="wlmsg">Loading the Demo wallet…</div>
<div class="wlk" id="wlDemoKpis"></div>
<div style="overflow-x:auto"><table><thead><tr><th>Position</th><th>Quantity</th><th>Entry</th><th>Mark</th><th>Unrealized P/L</th></tr></thead><tbody id="wlRows"><tr><td colspan="5" class="muted">Loading…</td></tr></tbody></table></div>
<div class="wlmsg" style="margin-top:8px">Simulated Demo wallet: no real funds are held or moved.</div>
</section>
`;

export const WALLET_JS = `
function wlNum(v){return typeof v==='number'&&isFinite(v)}
function wlFmt(v,d){return wlNum(v)?v.toLocaleString(undefined,{maximumFractionDigits:d==null?2:d}):'n/a'}
function wlEsc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function wlCls(v){return wlNum(v)?(v>=0?'pos':'neg'):''}
function wlKpi(l,v,c){return '<div><small>'+wlEsc(l)+'</small><b class="'+(c||'')+'">'+wlEsc(v)+'</b></div>'}
async function walletDemo(){
  var m=document.getElementById('wlDemo');
  try{
    var r=await fetch('/api/demo/state',{cache:'no-store'}),d=await r.json(),a=d.account;
    if(!r.ok||!a)throw new Error(d.error||('HTTP '+r.status));
    m.className='wlmsg';m.textContent='Demo wallet: '+(d.positions||[]).length+' open, '+(d.pending||[]).length+' waiting, '+a.trades+' closed. Agent runs and demo orders trade this account.';
    document.getElementById('wlMeta').textContent='Updated '+new Date().toLocaleTimeString();
    document.getElementById('wlRows').innerHTML=(d.positions||[]).map(function(x){return '<tr><td>'+wlEsc(x.symbol+' '+x.direction)+'</td><td>'+wlFmt(x.quantity,6)+'</td><td>'+wlFmt(x.entryPrice,5)+'</td><td>'+wlFmt(x.markPrice,5)+'</td><td class="'+wlCls(x.unrealizedPnl)+'">'+wlFmt(x.unrealizedPnl,4)+'</td></tr>'}).join('')||'<tr><td colspan="5" class="muted">No open Demo positions.</td></tr>';
    document.getElementById('wlDemoKpis').innerHTML=wlKpi('Equity (USDT)',wlFmt(a.equity),wlCls(a.equity-a.startingBalance))+wlKpi('Balance',wlFmt(a.balance))+wlKpi('Available',wlFmt(a.available))+wlKpi('Unrealized P/L',wlFmt(a.unrealized),wlCls(a.unrealized))+wlKpi('Realized P/L',wlFmt(a.realized),wlCls(a.realized));
  }catch(e){m.className='wlmsg warn';m.textContent='Demo wallet unavailable: '+(e&&e.message?e.message:'network error')}
}
function walletInit(){var b=document.getElementById('wlReload');if(b)b.onclick=walletDemo;walletDemo();setInterval(walletDemo,30000)}
`;
