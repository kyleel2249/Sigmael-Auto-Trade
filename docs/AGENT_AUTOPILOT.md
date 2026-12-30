# Sigmael Auto Trade — portfolio autopilot

The autopilot runs exactly six dedicated trading agents across three fixed portfolios. The symbol universe and assignments are compiled into the Worker; deployment variables cannot expand the universe.

| Portfolio | Symbol | Strategy | Day trader | Scalper |
|---|---|---|---|---|
| Gold | `XAUUSDT` | `intraday` | LONG/SHORT · 15m | LONG/SHORT · 1m |
| GBP | `GBPUSDUSDT` | `swing` | LONG/SHORT · 15m | LONG/SHORT · 1m |
| EUR | `EURUSDUSDT` | `position` | LONG/SHORT · 15m | LONG/SHORT · 1m |

## Responsibilities

Each portfolio has one day trader (15m) and one scalper (1m). Both open long or short from their own analysis, using the portfolio's single strategy. There is one position per symbol: whichever agent holds it, the other waits.

Agents run on demand by default. With `ETI_AGENT_SCHEDULE=auto`, the scheduler runs the scalping profile every minute and the day-trading profile every fifteen minutes.

## Signal confirmation

| Voter | Weight | Strength |
|---|---|---|
| Agent council | 1 | absolute agreement; a lean below its consensus line counts half and cannot trigger alone |
| Omnisignal strategy | 1 | confidence |
| Liquidity/FVG | 0.75 | setup score; unavailable or no setup abstains |

Direction is the sign of the weighted sum and the score is its size divided by the weights of the voters that had a view. At least one engine that detected a setup must back the direction. Exactly opposed signals are not traded.

`ETI_AGENT_AUTOPILOT_CONFIG` options: `"confirmation": "strict"` restores the previous all-engines-must-agree gate (with `minConfidence`, `minAgreement`, `minOmniConfidence`); `"minScore": 0.4` fixes a threshold instead of the measured one.

## Measured thresholds

Every directional candidate is recorded, taken or not, and replayed against candles on later day-trading cycles (stop first, 2R target). The threshold stays at 0 until at least 50 signals resolve and a higher cut (with at least 30 signals above it) earns more total R. See `GET /api/agents/thresholds`. These are candle replays, not exchange fills; fees, slippage and funding are ignored.

## Risk Manager

By default it sizes positions (1% risk, 20% maximum position) and records warnings for spread, volatility, stop distance, reward:risk, daily loss, drawdown, open risk, event windows and security severity. None of these stop a trade. Only execution preconditions do: kill switch, account state, fresh data, stop and target on the correct side, and a non-zero size. No setting turns these limits into vetoes.

## Parallel Live + Demo execution

The scheduled and manual autopilot dispatches run two independent cycles for each selected trading profile: `bitget_demo` and `bitget_live`. Both use the same shared read-only analysis responses for the same symbol/profile cycle. Each cycle has separate mode-scoped idempotency claims, signal-calibration ledger, position/order checks, execution adapter, result record and report. Demo uses `worker/demo-simulator.ts`; Live uses the gated Bitget adapter. A failure in one environment is recorded for that environment and does not reject or cancel the other cycle.

`ETI_AGENT_AUTOPILOT_DEMO_ENABLED` and `ETI_AGENT_AUTOPILOT_LIVE_ENABLED` control engine availability independently. The saved assessment selection (`mode`) does not set either engine's enabled state. A saved start enables both by default; explicit per-engine booleans are preserved when present. Live still fails closed unless the existing Bitget live flag, verified egress, complete credentials, execution audit storage and inactive kill switch pass. Demo never reads those credentials.

## Execution modes

- Longs and shorts run through the Demo simulator or the gated live Bitget futures path.
- Internal paper records longs only; short signals are reported as `short_entry_requires_bitget_futures`.
- A live order acknowledgement is not a guaranteed fill; exchange reconciliation remains required.

## Scope enforcement

The same three-symbol allowlist is enforced by the Worker execution gateway, Bitget adapter, internal paper ledger, agent analysis routes, shared instrument registry and Android client. Unsupported symbols are rejected before broker contact. Legacy history is preserved.

## API

- `GET /api/agents/autopilot` — scheduler cadence, readiness and the three fixed portfolio assignments.
- `GET /api/agents` — six active trading agents.
- `POST /api/agents/analyze` — analysis for an enabled portfolio only.
- `POST /api/agents/execute` — execution preconditions and position sizing.
- `GET /api/agents/thresholds` — measured effect of score thresholds.

## Safety

Kill switch, exchange-native validation, idempotency, position/order reconciliation, protective-order verification and execution audit requirements remain active. The agent engine is deterministic and uses no LLMs.
