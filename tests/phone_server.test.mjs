import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import vm from "node:vm";
import { splitSql } from "../android/engine/d1.js";

const bars = () => {
  const now = Math.floor(Date.now() / 60_000) * 60_000;
  return Array.from({ length: 200 }, (_, i) => [String(now - (199 - i) * 60_000), "100", "101", "99", "100", "10", "1000"]);
};

/** The native bridge as the app provides it, with in-memory SQLite and a stand-in for Bitget. */
function device() {
  const dbs = new Map(), replies = new Map(), urls = [];
  const context = vm.createContext({ console, URL, URLSearchParams, TextEncoder, TextDecoder, crypto, setTimeout, clearTimeout, setInterval, clearInterval, AbortController, AbortSignal, DOMException, atob, btoa, structuredClone, queueMicrotask });
  context.SigmaelNative = {
    secrets: () => "{}",
    reply: (id, message) => replies.get(id)(JSON.parse(message)),
    fetch: (id, url) => {
      urls.push(url);
      const data = url.includes("candles") ? bars() : [{ symbol: "XAUUSDT", lastPr: "100", markPrice: "100", bidPr: "99.99", askPr: "100.01", change24h: "0.01", high24h: "101", low24h: "99", baseVolume: "10", quoteVolume: "1000", open24h: "99", bidSz: "1", askSz: "1", usdtVolume: "1000", ts: String(Date.now()) }];
      setImmediate(() => context.__fetched(id, JSON.stringify({ status: 200, body: JSON.stringify({ code: "00000", data }) })));
    },
    sql: (name, message) => {
      if (!dbs.has(name)) dbs.set(name, new DatabaseSync(":memory:"));
      const db = dbs.get(name);
      db.exec("BEGIN");
      try {
        const total = () => db.prepare("SELECT total_changes() AS n").get().n;
        const results = JSON.parse(message).map(({ sql, args }) => {
          const before = total(), rows = db.prepare(sql).all(...args), changed = total() - before;
          const last = db.prepare("SELECT changes() AS c, last_insert_rowid() AS r").get();
          return { rows, changes: changed ? last.c : 0, lastRowId: last.r };
        });
        db.exec("COMMIT");
        return JSON.stringify({ ok: true, results });
      } catch (e) {
        db.exec("ROLLBACK");
        return JSON.stringify({ ok: false, error: e.message });
      }
    },
  };
  vm.runInContext(readFileSync("android/app/src/main/assets/server.js", "utf8"), context);
  let id = 0;
  const wait = (start) => new Promise((resolve) => { const n = ++id; replies.set(n, resolve); start(n); });
  const call = async (method, path, body, headers = {}) => {
    const reply = await wait((n) => context.sigmaelHandle(n, JSON.stringify({ method, path, body: body && JSON.stringify(body), headers: { origin: "https://sigmael.device", "user-agent": "SigmaelApp/1", "content-type": "application/json", ...headers } })));
    return { status: reply.status, headers: new Headers(reply.headers), cookies: reply.headers.filter(([k]) => k === "set-cookie").map(([, v]) => v), text: Buffer.from(reply.body, "base64").toString("utf8") };
  };
  return { context, dbs, urls, call, tick: (cron) => wait((n) => context.sigmaelTick(n, cron)) };
}

test("migration splitter keeps quoted text and trigger bodies whole", () => {
  const parts = splitSql("-- note;\nCREATE TABLE a(x TEXT DEFAULT ';');\nCREATE TRIGGER t BEFORE DELETE ON a BEGIN SELECT RAISE(ABORT,'no;'); END;\n/* ; */ SELECT 1;");
  assert.equal(parts.length, 3);
  assert.match(parts[1], /^CREATE TRIGGER[\s\S]*END$/);
});

test("the app serves its own pages, sessions and Demo trading with Bitget as the only remote", async () => {
  execFileSync(process.execPath, ["android/engine/build.mjs"], { stdio: "pipe" });
  const phone = device();
  for (const path of ["/", "/terminal?view=command", "/terminal?view=market&symbol=XAUUSDT", "/wallet", "/trade-reports", "/trade-intelligence", "/testing?mode=backtest&symbol=XAUUSDT", "/command"]) {
    const page = await phone.call("GET", path);
    assert.equal(page.status, 200, path + " " + page.text.slice(0, 200));
    assert.doesNotMatch(page.text, /cdn\.jsdelivr\.net|fonts\.googleapis|workers\.dev|pages\.dev/, path);
  }
  const session = await phone.call("POST", "/api/auth/session", { environment: "testnet" });
  assert.equal(session.status, 201, session.text);
  assert.ok(session.cookies.length > 0, "a session cookie reaches the app");
  const cookie = session.cookies.map((c) => c.split(";")[0]).join("; ");
  const reset = await phone.call("POST", "/api/demo/reset", { confirm: "RESET", startingBalance: 5000 }, { cookie });
  assert.equal(reset.status, 200, reset.text);
  assert.equal(JSON.parse(reset.text).account.startingBalance, 5000);
  for (const path of ["/api/autotrade", "/api/trade-desk/notifications?mode=live", "/api/market/ticker?venue=bitget&market=futures&category=USDT-FUTURES&symbol=XAUUSDT", "/api/command?mode=demo"]) {
    const reply = await phone.call("GET", path, undefined, { cookie });
    assert.equal(reply.status, 200, path + " " + reply.text.slice(0, 300));
  }
  const dashboardPage = await phone.call("GET", "/", undefined, { cookie });
  assert.doesNotMatch(dashboardPage.headers.get("content-security-policy") ?? "", /binance/);
  for (const path of ["/api/analysis/confluence", "/api/analysis/fvg?symbol=GBPUSD", "/api/analysis/liquidity-fvg"]) {
    const reply = await phone.call("GET", path, undefined, { cookie });
    assert.doesNotMatch(reply.text, /yahoo|blocked/i, path);
  }
  const tick = await phone.call("POST", "/api/phone/tick", {});
  assert.equal(tick.status, 200, tick.text);
  assert.equal((await phone.tick("* * * * *")).status, 200);
  assert.equal((await phone.tick("*/15 * * * *")).status, 200);
  assert.deepEqual([...new Set(phone.urls.map((u) => new URL(u).hostname))].filter((h) => !h.endsWith("bitget.com")), []);
  assert.ok(phone.dbs.get("portfolio").prepare("SELECT COUNT(*) AS n FROM app_migrations").get().n > 0);
});

test("the on-device server never reaches another host or writes to Bitget", async () => {
  const phone = device();
  await assert.rejects(phone.context.fetch("https://example.com/"), /only to Bitget/);
  const write = await phone.context.fetch("https://api.bitget.com/api/v2/mix/order/place-order", { method: "POST", body: "{}" });
  assert.equal(write.status, 403);
  assert.equal(phone.urls.length, 0);
});

test("the phone names Bitget when a request names no market, and pages may connect only to Bitget", async () => {
  const { devicePath, deviceCsp } = await import("../android/engine/device.ts");
  assert.equal(devicePath("GET", "/api/analysis/confluence"), "/api/analysis/confluence?symbol=XAUUSDT&venue=bitget&market=futures");
  assert.equal(devicePath("GET", "/api/analysis/fvg?symbol=eurusd"), "/api/analysis/fvg?symbol=EURUSDUSDT&venue=bitget&market=futures");
  assert.equal(devicePath("GET", "/api/market/depth?venue=bitget&market=spot&symbol=BTCUSDT"), "/api/market/depth?venue=bitget&market=spot&symbol=BTCUSDT");
  assert.equal(devicePath("GET", "/api/demo/state"), "/api/demo/state");
  assert.equal(devicePath("POST", "/api/analysis/fvg"), "/api/analysis/fvg");
  const csp = deviceCsp("default-src 'self'; connect-src 'self' wss://data-stream.binance.vision https://data-api.binance.vision; upgrade-insecure-requests");
  assert.equal(csp, "default-src 'self'; connect-src 'self' wss://ws.bitget.com");
});
