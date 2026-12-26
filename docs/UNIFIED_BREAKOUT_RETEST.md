# GBPUSD Unified Breakout & Retest Engine (`FOREX:MTF_BREAK_RETEST`)

Sole automated entry strategy for the Bitget `GBPUSDUSDT` USDT perpetual in the Android app (long and short).

## Decision chain (closed candles only)

| Stage | Rule | Owner |
|---|---|---|
| H4 bias | EMA20/EMA50 with price beyond EMA50; neutral = no trade | Atlas |
| H4 level | High/low of the preceding 20 completed H4 candles | Vega |
| H1 breakout | Directional close beyond the level by >= 0.05 H1 ATR, within 8 candles; wicks ignored | Vector |
| H1 agreement | Opposite H1 trend rejects; neutral lowers the score | Vector |
| M15 quality | Aligned +5, weakening -10, pullback waits, reversal rejects | M15 assessment |
| M5 retest | Within 0.35 M5 ATR, last 12 candles | Lyra |
| M5 rejection | Wick >= 30%, close in the outer 35%, 3-candle grace | Vector |
| Regime | H1 ATR/price band | Sage |
| Execution | `ForexExecutionController` | `execution_agent` |

Council assessments are all required in STRICT entry policy and advisory in OPEN (unchanged behaviour).

**M15 states.** Reversal: the last two M15 closes are both more than 0.25 M15 ATR back through the level.
Pullback: the latest close is back inside the level, or EMA9/21 and price are temporarily against the trade.
Weakening: momentum fading or a large counter bar. The older M15 engine (`FxBreakoutRetest`) is an observation
here (+5 agrees, -10 opposes) and has no order authority.

## Execution (one signal, one order)

`ForexExecutionController` is the only automated sender. In order: instrument/strategy/session policy, currency
news blackout, top-10 order book (spread <= 12 bps, slippage <= 8 bps; Asia 10 / 6; missing depth defers),
setup claim, then the router (server authorization, safety gate, order ledger, exchange reconciliation).

A setup is claimed by broken level and by breakout candle for 24 hours and survives restarts. A definite rejection
releases it; an unconfirmed outcome keeps it.

**Signal ID:** `GBPUSDUSDT:<LONG|SHORT>:<H1 breakout open ms>:<M5 rejection open ms>`.

## Target and stop

Target is 2R from the M5 swing extreme plus a 0.25 ATR buffer (maximum 2%). No stop-loss is attached at entry
(`EntryStopPolicy.ATTACH_STOP_LOSS_AT_ENTRY = false`): a losing position stays open until closed or liquidated.

## Known limits

- The backtester and Strategy Lab test the H4/H1/M5 rules only, not the M15, order-book or news checks.
- The Cloudflare Worker's Gold/GBP/EUR portfolio agents are a separate system and are not governed by this engine.
