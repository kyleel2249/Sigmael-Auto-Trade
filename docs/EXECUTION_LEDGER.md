# Demo and Live execution records

`execution_ledger` (migration `0023`, portfolio D1) permanently keeps orders (including partial fills and cancellations), fills and closures. `mode` is `demo` or `live`, is part of the primary key, and comes from the record itself. A record whose mode cannot be established is not imported.

- **Capture:** every audit write is copied to the ledger as it happens.
- **Recovery:** older records that have not expired (audit keys last 90 days), the Demo account and the paper and testnet books are backfilled by the one-minute cron, 40 keys at a time. Records already expired or erased before this release cannot be recovered locally; exchange history can still be imported.
- **Reports:** `/trade-reports` offers Demo, Live, or both (separate sections, money never added together). `GET /api/records?mode=demo|live|combined` returns the same as JSON. The journal accepts `?mode=demo|live`.

## Reconciling demo

Demo orders filled by the built-in simulator never reach Bitget, so they are listed as simulated, not as missing. Live records are never used in demo reconciliation.

The Worker reconciles every 15 minutes when `BITGET_DEMO_API_KEY`, `BITGET_DEMO_API_SECRET` and `BITGET_DEMO_API_PASSPHRASE` are set. If Bitget refuses the Worker's address, run this from your own computer (same three variables plus `ETI_URL` and `ETI_EXECUTION_TOKEN`):

    node scripts/reconcile-demo.mjs

Bitget returns only its recent history, so older exchange trades may no longer be available.
