# Automated portfolio trading

Automated trading is restricted to three fixed portfolios and six assigned agents. The trading universe is compiled into the Worker and enforced again at execution boundaries.

| Portfolio | Contract | Strategy | Day trader | Scalper |
|---|---|---|---|---|
| Gold | `XAUUSDT` | Intraday | LONG · 15m | SHORT · 1m |
| GBP | `GBPUSDUSDT` | Swing | LONG · 15m | SHORT · 1m |
| EUR | `EURUSDUSDT` | Position | LONG · 15m | SHORT · 1m |

## Scheduler

- Scalper profile: every minute.
- Day-trader profile: every fifteen minutes.
- Every cycle evaluates only the three portfolio assignments for that style.
- Idempotency claims prevent duplicate cycles from creating duplicate entries.
- Market-data integrity and execution preconditions are binding; the risk manager is advisory and liquidity/FVG and strategy signals are weighted votes (see AGENT_AUTOPILOT.md).

## Execution

Both day traders and scalpers go long or short through the Demo simulator or the gated Bitget USDT-futures live route. The internal-paper ledger records longs only.

Live execution remains disabled unless the Worker has complete Bitget credentials, explicit live enablement, verified private API egress, execution audit storage, protective levels, a passing risk decision and an inactive kill switch.

## Retired automation

The broad-symbol paper scanner, universe rotation, Global Alpha, AOTI, precision trading and other legacy autonomous loops are not scheduled. Historical data is retained. New orders from retired actors and instruments outside the three portfolios are rejected.

## Operational checks

- `GET /api/agents/autopilot` — current scheduler, assignments and cycle results.
- `GET /api/agents/runtime` — market, audit and execution readiness.
- `GET /api/agents/audit` — recorded decisions and outcomes.
- `GET /api/system/health` — Worker health.

Do not infer that an order filled from an HTTP acknowledgement. Confirm the exchange order/fill and reconciled portfolio state.
