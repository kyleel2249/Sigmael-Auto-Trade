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
- Records previously held in Cloudflare D1 are not copied to the phone.
- Scheduled work pauses when Android stops the app; the agent service keeps it alive while agents run or trades are open.
- The hosting workflows (`deploy.yml`, `relay.yml`, diagnostics) run only when started by hand.
