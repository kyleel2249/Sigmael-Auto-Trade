import { test } from "node:test";
import assert from "node:assert/strict";
import { demoBook } from "./trade-desk/command.ts";
import { placeDemoSimulatedOrder } from "./demo-simulator.ts";
import { tradeHistory } from "./trade-desk/history.ts";

const kv = () => { const m = new Map<string, string>(); return { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); }, list: async () => ({ keys: [] }) }; };

test("the trade desk Demo view is the Demo wallet, not a separate paper ledger", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => { throw new TypeError("offline"); }) as any;
  try {
    const env: any = { ETI_EXECUTION_LOG: kv(), ETI_PAPER_START_BALANCE: "999" };
    assert.equal((await placeDemoSimulatedOrder(env, { symbol: "XAUUSDT", side: "buy", quantity: 1, referencePrice: 100, clientOrderId: "desk-wallet-1" })).status, 201);
    const book: any = await demoBook(env);
    assert.equal(book.exchange, "Demo wallet");
    assert.equal(book.account.openPositions, 1);
    assert.equal(book.positions[0].book, "sim");
    assert.ok(book.account.balance < 10_000 && book.account.balance > 9_999, "Demo wallet balance less the entry fee");
  } finally { globalThis.fetch = realFetch; }
});

test("Demo history holds no retired paper books", async () => {
  const store = kv();
  await store.put("eti:paper:state", JSON.stringify({ closed: [{ id: "old", symbol: "XAUUSDT", pnl: 1, fees: 0, closedAt: 1 }] }));
  const h = await tradeHistory({ ETI_EXECUTION_LOG: store }, "demo");
  assert.equal(h.trades.length, 0);
});
