# Phone-direct trading (Android)

All live trades are sent by the Android app on the phone's own connection. Cloudflare sends nothing that opens, changes, closes or cancels a real position.

- The Worker default `ETI_SERVER_EXECUTION=false` refuses every real-money write from every server path: entries, closes, cancels and stops, on Bitget and OANDA. Set it to `true` to hand execution back.
- Trailing stops are set and moved only by this phone, so keep it running and online while positions are open. OANDA positions must be managed in OANDA's own app.
- The Worker still analyses the market for the phone agents (`/api/agents/phone-plan`), and still runs Demo orders.

## Set up
1. In Bitget, create an API key with futures read and trade only. Leave withdrawal and transfer off.
2. Android app → Trade → **Phone-direct trading** → **Keys and limits**. Save, then check that **Test** says "Connected from this phone".
3. Optionally set a daily agent order limit (0 = none). There is no per-order USDT limit.

## How it works
- Manual LIVE orders are signed on the phone and sent to Bitget. Keys are encrypted with Android Keystore and are never sent to the Worker.
- Agents (LIVE mode → Start auto-trade): the phone reads Bitget, sends market data, balances, positions and pending orders to `POST /api/agents/phone-plan`, and the Worker runs the same agent gates and returns sized order intents. The endpoint cannot place orders and stores nothing; the signal history it scores is kept on the phone and sent with each request. The phone signs and sends.
- At most one position or order per contract and three in total. Agent size is the Worker's risk-based size (by default at most 20% of equity and no more than available balance). A manual order is limited only by your balance and Bitget's own rules.
- TPSL: the phone places a trailing order (0.5% callback, armed beyond breakeven, 0.35% costs and accrued funding). It removes any stop loss on the losing side of breakeven, including one you set yourself, and keeps your take profit.

## Limits
- Agents and new trailing stops need the phone on, online and the foreground service running. Android may stop it; turn off battery optimisation for the app. After a reboot, open the app.
- A losing position has no stop loss, and the app will not close it on its own. **Stop agents and close profits** closes only positions in net profit. To cut a loss, use **Close trade** or **Close all** on the Trade page (market order, after you confirm), or close it in Bitget.
- Demo positions are recorded on the server but change only when the app asks (`ETI_PHONE_ONLY`). Demo take-profit and trailing exits and resting orders are checked while the app's auto-trade service runs (about once a minute), not while the phone is off.
- Browsers can view but not trade. Turning the agents off works from anywhere.

- On a Unified Trading Account the app uses `/api/v3` (`BitgetDirect`, `uta = true` by default).

## Cancel one order
**Show positions and orders** lists open positions and resting orders, refreshed every 10 seconds. **Cancel** beside an order cancels only that order, after you confirm.

## Market data freshness
- A price used by the phone must carry a Bitget timestamp no more than 10 seconds old.
- An agent order is not sent if the live price has moved more than 1% from the planned entry.
- A failed or unreadable market reply is marked unusable and never analysed.
- A missing, stale or inconsistent order book is left out of scoring. It does not reject a trade by itself.
- If positions or orders cannot be read, the lists are cleared rather than left showing old values.

## Signal threshold
Every directional candidate, taken or not, is recorded on the phone and later replayed against candles, net of an assumed 0.25% cost. No score threshold applies until 50 outcomes are resolved and a higher cut-off earns more total R. These are candle replays with a stop and 2R target, **not your exchange fills**; live exits use trailing stops and no stop loss, so real results can differ. Uninstalling or clearing app data erases the history.
