# Sigmael Auto Trade

Deterministic, LLM-free trading system with exactly three enabled portfolios and six dedicated directional agents.

**Repository:** https://github.com/kyleel2249/Sigmael-Auto-Trade  
**Production Worker:** `sigmael-auto-trade`  
**Primary branch:** `main`

## Mandatory Live + Demo parity policy

**Permanent development rule:** every future code, strategy, agent, bot, indicator, risk, execution, configuration, bug-fix and architecture change must apply to BOTH Live and Demo in the same change. Live and Demo must run in parallel, independently, using the same market data and shared trading decision logic with separate execution adapters and isolated accounts. Selecting an environment in the app is display-only and must never stop or alter either engine.

All changes must include Live/Demo parity and isolation tests. Demo must never submit real exchange orders or require exchange credentials. See [Permanent Live + Demo parity policy](docs/LIVE_DEMO_PARITY_POLICY.md) for mandatory architecture, safety and verification requirements.


## Fixed trading universe

| Portfolio | Bitget contract | Assigned strategy | Day trader | Scalper |
|---|---|---|---|---|
| Gold | `XAUUSDT` | Intraday | LONG/SHORT · 15m | LONG/SHORT · 1m |
| GBP | `GBPUSDUSDT` | Swing | LONG/SHORT · 15m | LONG/SHORT · 1m |
| EUR | `EURUSDUSDT` | Position | LONG/SHORT · 15m | LONG/SHORT · 1m |

Each portfolio has exactly two trading agents. Each agent is restricted to its assigned contract, strategy and timeframe. No other autonomous actor may open a position. Shared risk, audit, market-data integrity, exchange validation and reconciliation components are controls, not additional trading agents.

New entries outside the three contracts are rejected before broker contact across the Worker execution gateway and supported exchange adapters. Existing off-scope positions and orders are retained for close-only management and reconciliation; they are not eligible for new exposure.

## Agent responsibilities and scheduling

- **Day trader:** one 15-minute profile per portfolio, long or short.
- **Scalper:** one one-minute profile per portfolio, long or short.
- Agents run on demand (**Run agents now**, or the Android app's loop). Set `ETI_AGENT_SCHEDULE=auto` to run them from the Cron Triggers. TPSL and monitors always run on the triggers.
- Each profile evaluates only its assigned portfolio strategy.
- Council, strategy and liquidity/FVG signals are weighted votes; none is mandatory. The score threshold comes from measured outcomes (`GET /api/agents/thresholds`).
- The Risk Manager sizes orders and warns; it cannot veto a trade.
- One position per symbol, duplicate-cycle claims and execution auditing are always enforced.
- Short entries need a Bitget futures route (live or demo). The internal paper ledger records longs only and refuses to simulate a short as a long-position sale.

Live execution remains fail-closed unless Bitget credentials, the live enablement flag, verified Worker egress, audit storage, protective levels, exchange validation and the kill-switch checks all pass. An exchange acknowledgement is not treated as a confirmed fill; reconciliation determines final status.

A Bitget order with an unknown outcome blocks new entries on that account. The next entry attempt first looks it up on the exchange: if the exchange has no such order (at least 60 seconds after sending), the entry goes ahead; if the order exists, it is reconciled and that one attempt is refused so positions can be checked; if the exchange cannot be read, the block stays. Margin orders, and unknown orders on other venues, are reconciled under Pending orders.

## Cloudflare architecture

- `ETI_PORTFOLIO_DB`: authoritative portfolio, order, fill, balance and reconciliation records.
- `ETI_AGENT_DB`: agent state and durable agent records.
- `ETI_MARKET_DB`: market catalogue and market metadata.
- `ETI_EXECUTION_LOG`: execution idempotency, audit and scheduler state.

Runtime schema creation is not performed on request paths. Database schema changes are migration-managed. Market catalogue and agent KV data are stored in their workload databases rather than duplicated in the portfolio database.

See [D1 architecture](docs/D1_ARCHITECTURE.md), [environment variables](docs/ENVIRONMENT_VARIABLES.md), and [agent autopilot](docs/AGENT_AUTOPILOT.md).

## Backtest and forward test

Open `/testing` (or tap **Backtest** / **Forward test** in the app). Both run on the device and send no orders.

- **Backtest** replays an agent's signal engine on past candles with fees and slippage.
- **Forward test** starts at the moment you tap it and paper-trades only candles that close afterwards. Recorded decisions are never recalculated. Progress is kept on that device and catches up when the page is reopened.

The live agent council, liquidity/FVG vote and position sizing are not replayed, so live results can differ. After changing engine code run `npm run build:testing`.

## Demo (no keys, no sign-in)

`/demo` on the Worker, or open [`demo/sigmael-demo.html`](demo/sigmael-demo.html) straight from disk. It trades virtual funds on Bitget's public market data and switches to clearly labelled simulated prices when Bitget cannot be reached. It never sends an order to an exchange. Its six agents use a simple demo rule, not the production engine. Edit `demo/src/`, then run `npm run build:demo`.

## Android application

The native Android client is under `android/`. The Trade screen exposes only Gold, GBP and EUR, with the two assigned agent roles and fixed strategy shown for the selected portfolio. Broker credentials remain server-side unless you turn on [phone-direct trading](docs/PHONE_DIRECT.md), which stores your own Bitget key encrypted on the phone. The app uses the same Worker execution policy; the client is not trusted to enforce the trading universe by itself.

## Local development

Requirements: Node.js and the package manager versions pinned by the repository lockfile.

```cmd
git clone https://github.com/kyleel2249/Sigmael-Auto-Trade.git
cd Sigmael-Auto-Trade
npm ci
npm test
npm run typecheck
```

Use the repository's Wrangler configuration and documented Cloudflare bindings for Worker development and deployment. Never put exchange secrets in source control or in the Android package.

## Operational endpoints

| Endpoint | Purpose |
|---|---|
| `GET /api/agents` | Six-agent roster and runtime status |
| `GET /api/agents/autopilot` | Portfolio assignments, scheduler and latest cycle |
| `POST /api/agents/analyze` | Read-only analysis for an enabled portfolio |
| `POST /api/agents/execute` | Risk-checked agent execution |
| `GET /api/perp/*` | Futures account, order and position operations |
| `GET /api/system/health` | Worker health |

For the detailed assignment and execution policy, see [docs/AGENT_AUTOPILOT.md](docs/AGENT_AUTOPILOT.md).
