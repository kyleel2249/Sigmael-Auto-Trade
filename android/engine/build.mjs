import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const jsonc = readFileSync(at("../../wrangler.jsonc"), "utf8")
  .replace(/("(?:\\.|[^"\\])*")|\/\/.*$|\/\*[\s\S]*?\*\//gm, (_, s) => s ?? "")
  .replace(/,(\s*[}\]])/g, "$1");

// The knowledge index is gitignored, so a clean checkout has to generate it first.
execFileSync(process.execPath, [at("../../scripts/build-knowledge.mjs")], { cwd: at("../../"), stdio: "inherit" });

await build({
  entryPoints: [at("./entry.ts")],
  outfile: at("../app/src/main/assets/engine.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "chrome100",
  loader: { ".html": "text", ".css": "text" },
  define: { __VARS__: JSON.stringify(JSON.parse(jsonc).vars ?? {}) },
  plugins: [{ name: "shims", setup(b) { b.onResolve({ filter: /^node:async_hooks$/ }, () => ({ path: at("./async-hooks.js") }));
    b.onResolve({ filter: /^cloudflare:email$/ }, () => ({ path: at("./cloudflare-email.js") })); } }],
});
