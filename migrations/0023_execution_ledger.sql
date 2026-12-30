-- Permanent demo/live execution ledger. Unlike the 90-day audit keys, rows here never expire.
-- `mode` is part of the key, so a demo row can never overwrite or become a live row.
CREATE TABLE IF NOT EXISTS execution_ledger (
  mode TEXT NOT NULL CHECK (mode IN ('demo','live')),
  kind TEXT NOT NULL CHECK (kind IN ('order','fill','closure')),
  source TEXT NOT NULL,
  uid TEXT NOT NULL,
  at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (mode, kind, source, uid)
);
CREATE INDEX IF NOT EXISTS execution_ledger_time ON execution_ledger (mode, kind, at);
