# Mobile Trade desk

The Android Trade screen exposes exactly three portfolios: Gold (`XAUUSDT`), GBP (`GBPUSDUSDT`) and EUR (`EURUSDUSDT`). Pair discovery, custom pairs and strategy switching are not available.

Each portfolio displays its assigned strategy and two directional roles:

- Day trader: long or short, 15-minute profile.
- Scalper: long or short, one-minute profile.

The client displays the fixed assignments, but the server independently enforces them. Changing a client request cannot create a new agent, symbol, strategy or direction.

The Android Trade desk uses the same Worker execution gateway as other clients. Broker credentials remain server-side. A manual order belongs to the agent matching the selected chart style, whichever its direction.

The terminal's responsive account, positions and order views remain available. Existing legacy positions outside the three active portfolios are close-only and reconciled separately.

Tests: `worker/trade-mobile.test.ts`.
