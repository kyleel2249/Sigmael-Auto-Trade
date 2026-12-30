import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import vm from "node:vm";

test("phone engine bundles from a clean checkout and loads", () => {
  execFileSync(process.execPath, ["android/engine/build.mjs"], { stdio: "pipe" });
  const context = vm.createContext({ console, URL, Request, Response, Headers, TextEncoder, TextDecoder, crypto, setTimeout, clearTimeout, AbortController, AbortSignal, atob, btoa, structuredClone, URLSearchParams });
  vm.runInContext(readFileSync("android/app/src/main/assets/engine.js", "utf8"), context);
  assert.equal(typeof context.sigmaelPlan, "function");
});
