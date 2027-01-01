# Device ↔ app ↔ Bitget

The Android app is the whole system. Nothing is hosted.

| Part | Where it runs | File |
|---|---|---|
| Screens (command centre, terminal, reports, testing, wallet) | WebViews, served on `127.0.0.1` behind a random token | `android/app/src/main/java/com/sigmael/bot/data/LocalServer.kt` |
| Application engine (`worker/*.ts`) | Hidden WebView | `android/engine/server.ts`, `android/app/.../data/LocalEngine.kt` |
| Records (Demo, journal, reports, settings) | SQLite on the phone | `android/app/.../data/LocalSql.kt` |
| Scheduled work | App process, every minute while it is alive | `android/app/.../SigmaelApplication.kt` |
| Agent planning for Live | Hidden WebView | `android/engine/entry.ts` |
| Live orders, closes, TPSL | Native code, signed with Android Keystore keys | `android/app/.../data/PhoneDirect.kt` |

Rules:

- The engine may only send GET requests to `api.bitget.com` / `capi.bitget.com`. It can never place, change or cancel a Live order.
- Demo is simulated on the phone from Bitget public prices.
- A request that names no market uses a Bitget contract (XAUUSDT by default; XAUUSD, EURUSD and GBPUSD map to the app's contracts).
- Pages may open connections only to the phone and `wss://ws.bitget.com`.
- Research sources outside Bitget (news feeds, SEC, arXiv, Yahoo, CoinGecko, the event feed) are blocked and show as unavailable.
- Firebase Analytics collection is deactivated. The only non-Bitget request the app starts on its own buttons is **Update**, which asks GitHub for a newer APK.
- The hosted Worker has no public address and no schedules (`wrangler.jsonc`); the Cloudflare Pages site is a static download notice.
- Records previously held in Cloudflare D1 are not copied to the phone.
- Scheduled work pauses when Android stops the app; the agent service keeps it alive while agents run or trades are open.
- The hosting workflows (`deploy.yml`, `relay.yml`, diagnostics) run only when started by hand. To restore the website, set `workers_dev` and the two crons in `wrangler.jsonc` first.
