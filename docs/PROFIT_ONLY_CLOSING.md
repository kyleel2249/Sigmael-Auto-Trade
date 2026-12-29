# Profit-only closing

The app closes a live Bitget or OANDA position only when the estimate is a net profit.

**Required move past entry:** `ETI_TPSL_COST_PCT` (0.25%: fees, slippage, funding allowance) plus `ETI_TPSL_MIN_PROFIT_PCT` (0.1%), plus funding already accrued on the position. The Android SigmaFX screens use their own all-in cost figure (`TakeProfitLadder.BREAKEVEN_PCT`).

**Applies to:** command centre close and partial close, the live order API's close orders, the phone's close, partial close and close-all, SigmaFX manual and automatic exits, and the trailing profit stop. A position that cannot be read or priced is not closed.

**Does not apply to (a loss is still possible):**

- **Liquidation.** No stop-loss is used, so a position that keeps moving against you stays open until it recovers or is liquidated, which can lose its whole margin (all available balance in cross margin).
- **Slippage and gaps.** Closes are market orders; a fast market can fill below the estimate.
- **Closing on the exchange itself,** which this app cannot block. It is the way to cut a losing position.
- **Paper and demo simulators,** which hold no money.
