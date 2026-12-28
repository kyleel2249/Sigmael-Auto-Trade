import test from "node:test";
import assert from "node:assert/strict";
import app from "./index.ts";

const get = (path: string) => app.fetch(new Request("https://eti.test" + path), {} as any);

test("research pages are served and link only to routes that exist", async () => {
  for (const path of ["/research/wallets", "/research/tokens"]) {
    const r = await get(path);
    assert.equal(r.status, 200);
    const html = await r.text();
    assert.doesNotMatch(html, /coach|research\/advanced/i);
    for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => new Function(script));
    for (const [, href] of html.matchAll(/href="(\/[^"#?]*)"/g)) assert.equal((await get(href)).status, 200, `${path} -> ${href}`);
  }
});
