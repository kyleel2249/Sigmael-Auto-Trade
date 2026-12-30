# Permanent Live + Demo parity policy

**Mandatory repository-wide engineering policy. Applies to every contributor, automation agent, release and hotfix.**

## Non-negotiable invariant

Live and internal Demo are two independent execution environments driven by the same trading intelligence. Every change to market-data interpretation, agents, bots, strategies, indicators, timeframes, signal generation, entry/exit decisions, risk evaluation, sizing policy, portfolio assignments, scheduling or configuration semantics MUST be implemented and verified for both environments in the same change.

A change is not complete if one environment has been updated while the other has been left behind.

**Every change made in Demo must also be made in Live, and every change made in Live must also be made in Demo.**

## Frozen: stop-loss and TPSL behaviour

**No change may be made to the existing state of stop-losses (SL) and take-profit/stop-loss (TPSL) settings or behaviour**, in Live or Demo. This covers values, defaults, placement, modification, cancellation, enablement and the code paths that do them. Only an explicit request from the repository owner that names SL or TPSL can lift this for that one change.

## Architecture

- **Shared decision layer:** one source of truth for market-data normalization, candle/timeframe construction, agent orchestration, strategy evaluation, indicators, signal fusion, entry/exit intent, risk policy and trade eligibility.
- **Live adapter:** submits actual orders only through the configured and gated broker integration; reconciles actual exchange orders, fills, positions, balances, fees and funding.
- **Demo adapter:** submits no broker requests. It uses the same approved order intents and an internal simulator with independent virtual balances, orders, fills, positions and accounting.
- **Shared market data:** both adapters consume the same normalized market-data snapshot and timestamp for a given decision cycle. Record snapshot identifiers and timestamps so parity is auditable.
- **Independent state:** environment identity is mandatory on every order, fill, position, ledger event, idempotency key, report and audit record. Live and Demo must never share mutable account state.
- **Display selection:** Live/Demo selection is a read/display filter only. It must not control, pause, restart, cancel, reconfigure or otherwise affect either execution engine.

## Execution safety

1. Demo must never call Live order, cancel, amend, close, account-mutation or exchange-authenticated execution paths.
2. Demo must not read or require Live credentials. Public market data may be shared.
3. Live must never depend on Demo availability, balances, simulator health or selected UI environment.
4. A Demo simulator failure must not stop Live. A Live broker failure must not stop Demo.
5. Shared strategy decisions must be identical when both environments receive the same normalized market snapshot, portfolio-independent signal inputs and strategy version. Account-specific sizing and execution outcomes may differ only because the two accounts have independent balances, positions, fees and simulated-versus-real fills.
6. Every simulated fill and report must be unmistakably labelled simulated; never label a simulated fill as an exchange fill.
7. Preserve the existing SL and TPSL configuration and behaviour exactly. Do not add, remove or alter either one.

## Required verification for every change

The pull request or commit must include automated tests covering the affected shared logic in both environments. The full suite must prove, as applicable:

- Same market snapshot, normalized candles, indicators, agent/strategy versions and decision output are supplied to Live and Demo.
- Demo starts and runs without broker credentials.
- Demo execution is isolated from every real-exchange mutation endpoint.
- Live remains operational when Demo starts, stops, errors or is selected in the UI.
- UI environment switching is read-only and does not mutate engine state.
- Orders, fills, positions, balances, fees, P/L, history, reports and idempotency are environment-scoped.
- Simulated and exchange fills are separately identified.
- Failure isolation and restart/recovery behaviour are covered.
- Both environments pass build, typecheck, unit and integration tests.

## Required change checklist

Before merging any change, its author must:

1. Identify the shared decision logic and both execution adapters affected.
2. Implement the shared behaviour once where possible; do not fork strategy logic.
3. Update both adapter contracts and environment-specific accounting where required.
4. Add parity and isolation tests, including negative tests proving Demo cannot reach real execution.
5. Update this policy and operational documentation if the architecture changes.
6. Run the repository's complete required checks and record the results.

A change that cannot meet these requirements must not be merged as a completed feature. Environment-specific exceptions must be documented with their technical reason, scope, and tests demonstrating that they do not change strategy or signal decisions.

## Architecture acceptance criteria

The architecture is considered complete only when Live and Demo are independently scheduled and operational in parallel, use the shared decision layer and market snapshots, persist fully isolated state, and expose a read-only assessment selector. A UI-only simulator or a separate strategy implementation does not satisfy this policy.
