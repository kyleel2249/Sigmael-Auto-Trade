/** Recovers records that still exist from before the ledger: audit keys, and the Demo wallet. Safe to repeat. */
import { closureRow, ledgerDb, num,  rowsFromRecord, saveRows, type LedgerRow } from "./ledger.ts";

const PREFIXES = ["exec:live:rec:", "exec:bitget-demo:rec:", "exec:paper:rec:", "order:", "reject:"];
const STATE = "records:backfill";
export interface BackfillResult { read: number; saved: number; unclassified: number; done: boolean; warnings: string[] }

/** One bounded step (a Worker request has a subrequest limit). Call until `done`. */
export async function backfill(env: any, budget = 200, now = Date.now()): Promise<BackfillResult> {
  const db = ledgerDb(env), kv = env.ETI_EXECUTION_LOG, out: BackfillResult = { read: 0, saved: 0, unclassified: 0, done: false, warnings: [] };
  if (!db || !kv?.list) return { ...out, warnings: ["Ledger storage is not configured"] };
  let state: { i: number; cursor?: string; doneAt?: number } = { i: 0 };
  try { state = JSON.parse((await kv.get(STATE)) || "null") ?? state; } catch { /* start again */ }
  // A finished pass is repeated daily, to pick up anything a failed write missed.
  if (state.doneAt) { if (now - state.doneAt < 86_400_000) return { ...out, done: true }; state = { i: 0 }; }

  if (state.i === 0 && !state.cursor) {
    const rows: LedgerRow[] = [];
    try {
      for (const t of (JSON.parse((await kv.get("demo-sim:account")) || "null")?.closed ?? []) as any[]) rows.push(closureRow("demo", "simulator", "Demo futures (simulated)", t));
    } catch { out.warnings.push("The Demo account could not be read"); }
    out.saved += await saveRows(db, rows, now);
  }

  while (state.i < PREFIXES.length && out.read < budget) {
    const page: any = await kv.list({ prefix: PREFIXES[state.i], limit: Math.min(100, budget - out.read), ...(state.cursor ? { cursor: state.cursor } : {}) });
    const rows: LedgerRow[] = [];
    for (const { name } of page.keys) {
      out.read++;
      try {
        const found = rowsFromRecord(JSON.parse(await kv.get(name)));
        if (found.length) rows.push(...found); else out.unclassified++;
      } catch { out.unclassified++; }
    }
    // Stamped with the record's own time, so it never overwrites a newer state written live.
    out.saved += await saveRows(db, rows, "record-time");
    if (page.list_complete === false && page.cursor) state.cursor = page.cursor;
    else state = { i: state.i + 1 };
  }
  out.done = state.i >= PREFIXES.length;
  await kv.put(STATE, JSON.stringify(out.done ? { i: 0, doneAt: now } : state));
  return out;
}
