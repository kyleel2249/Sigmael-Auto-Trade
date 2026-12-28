import test from "node:test";
import assert from "node:assert/strict";
import app from "./entry.ts";
import { TRADING_TERMINAL_CSS, TRADING_TERMINAL_JS } from "./ui/trading-terminal.ts";

const page = async (path: string) => (await app.fetch(new Request("https://eti.test" + path), {} as any)).text();

test("the app's Market tab gets the Pro Terminal without the command centre or order desk", async () => {
  const html = await page("/terminal?view=market&symbol=XAUUSDT");
  assert.match(html, /Professional Trading Terminal/);
  assert.match(html, /\/terminal\.js/);
  assert.doesNotMatch(html, /\/command\.js|\/trade-desk\.js|\/notifications\.js|\/agent-floor\.js/);
});

test("the website terminal and the app command view keep their desk scripts", async () => {
  for (const path of ["/terminal", "/terminal?view=command&app=1&tab=positions"]) {
    assert.match(await page(path), /\/trade-desk\.js.*\/command\.js.*\/notifications\.js/s);
  }
});

test("the terminal opens on the requested market and reports market changes to the app", () => {
  assert.match(TRADING_TERMINAL_JS, /applyLaunchParams\(\);init\(\)/);
  assert.match(TRADING_TERMINAL_JS, /replaceState\(null,"","\?view=market&symbol="\+S\.symbol\)/);
  assert.match(TRADING_TERMINAL_CSS, /body\.tt-app-market \.tt-ticket>a\{display:none\}/);
});
