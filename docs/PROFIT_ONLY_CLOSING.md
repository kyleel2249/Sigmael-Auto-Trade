# Profit-only closing

On its own, the app closes a live position only in net profit: past `ETI_TPSL_COST_PCT` (0.25%: fees, slippage, funding allowance) plus `ETI_TPSL_MIN_PROFIT_PCT` (0.1%), plus funding already accrued.

| Path | Method |
| --- | --- |
| Bitget: order API, command centre close and partial close, phone close | Limit immediate-or-cancel at the floor or better. It may not fill; the position then stays open. |
| OANDA and SigmaFX closes | Checked before a market order, so a fast market can fill below the estimate. |
| Demo simulator | A close that would not net a profit is not filled. |

SigmaFX uses its own cost figure (`TakeProfitLadder.BREAKEVEN_PCT`).

**A loss is still possible:**

- **You close it yourself.** **Close trade** and **Close all** on the Android Trade page send a market order after you confirm, whether the position is winning or losing.
- **Liquidation.** No stop-loss is used, so a position that keeps moving against you stays open until it recovers or is liquidated, which can lose its whole margin (all available balance in cross margin).
- **Trailing stops and SigmaFX or OANDA market closes** can slip in a gap.
- **Closing on the exchange itself,** which the app cannot block. It is the way to cut a losing position.
