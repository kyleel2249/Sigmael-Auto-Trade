import test from "node:test";
import assert from "node:assert/strict";
import { diff, pushHost } from "./trade-desk/notifications.ts";
import { NOTIFY_JS } from "./trade-desk/notifications-ui.ts";
const p = { key: "k", symbol: "BTCUSDT", side: "long", size: 1, entry: 100, mark: 100, pnl: 0, agent: "Atlas", stop: 90, target: 120, tpsl: { state: "active", summary: "TPSL active" } };

test("first observation is a baseline, then open, P&L, TPSL and close are reported", () => {
  const a = diff(null, { positions: [] }, [], [], 1);
  assert.equal(a.notes.length, 0);
  const b = diff(a.next, { positions: [p] }, [], [], 2);
  assert.match(b.notes[0].body, /Atlas.*BTCUSDT BUY.*at 100/);
  const c = diff(b.next, { positions: [{ ...p, pnl: 5, stop: 95 }] }, [], [], 3);
  assert.equal(c.notes.length, 2);
  const d = diff(c.next, { positions: [], closed: [{ symbol: "BTCUSDT", at: 4, pnl: 5 }] }, [], [], 4);
  assert.match(d.notes[0].body, /Realised P&L \+5\.00/);
});
test("a disconnect alerts once and never looks like a closure", () => {
  const a = diff(null, { positions: [p] }, [], [], 1), b = diff(a.next, { error: "timeout", positions: [] }, [], [], 2);
  assert.deepEqual(b.notes.map((n) => n.title), ["Exchange disconnected"]);
  assert.equal(diff(b.next, { error: "timeout" }, [], [], 3).notes.length, 0);
});
test("a location refusal warns once a day, not as a disconnect, and never loops", () => {
  const book = { down: "positions: HTTP 403", warnings: ["positions: HTTP 403"], positions: [] };
  const a = diff(null, { positions: [] }, [], [], 1), b = diff(a.next, book, [], [], 2);
  assert.deepEqual(b.notes.map((n) => n.title), ["Server cannot read Bitget"]);
  const c = diff(b.next, { positions: [] }, [], [], 3), d = diff(c.next, book, [], [], 4);
  assert.equal(c.notes.length + d.notes.length, 0);
});
test("a side product that cannot be read is not a disconnect and does not hide a USDT closure", () => {
  const usdt = { ...p, key: "bitget:USDT-FUTURES:XAUUSDT:long" }, coin = { ...p, key: "bitget:COIN-FUTURES:BTCUSD:long" };
  const a = diff(null, { positions: [usdt, coin] }, [], [], 1);
  const b = diff(a.next, { down: undefined, error: "x", warnings: ["COIN-FUTURES positions could not be read: HTTP 403"], positions: [] }, [], [], 2);
  assert.deepEqual(b.notes.map((n) => n.title), ["Trade closed · BTCUSDT"]);
  assert.ok(b.next.positions[coin.key]);
});
test("push endpoints are restricted and the page script parses", () => {
  assert.ok(pushHost("https://fcm.googleapis.com/fcm/send/x"));
  assert.ok(!pushHost("https://evil.example/fcm.googleapis.com"));
  new Function(NOTIFY_JS);
});
