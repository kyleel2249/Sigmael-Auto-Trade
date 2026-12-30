import { build } from "esbuild";
import { copyFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const jsonc = readFileSync(at("../../wrangler.jsonc"), "utf8")
  .replace(/("(?:\\.|[^"\\])*")|\/\/.*$|\/\*[\s\S]*?\*\//gm, (_, s) => s ?? "")
  .replace(/,(\s*[}\]])/g, "$1");

// The knowledge index is gitignored, so a clean checkout has to generate it first.
execFileSync(process.execPath, [at("../../scripts/build-knowledge.mjs")], { cwd: at("../../"), stdio: "inherit" });

const shims = { name: "shims", setup(b) {
  b.onResolve({ filter: /^node:async_hooks$/ }, () => ({ path: at("./async-hooks.js") }));
  b.onResolve({ filter: /^cloudflare:email$/ }, () => ({ path: at("./cloudflare-email.js") }));
} };
const vars = JSON.stringify(JSON.parse(jsonc).vars ?? {});
const migrations = Object.fromEntries([["ETI_PORTFOLIO_DB", "migrations"], ["ETI_AGENT_DB", "migrations-agent"], ["ETI_MARKET_DB", "migrations-market"]]
  .map(([binding, dir]) => [binding, readdirSync(at("../../" + dir)).filter((f) => f.endsWith(".sql")).sort()
    .map((name) => ({ name, sql: readFileSync(at("../../" + dir + "/" + name), "utf8") }))]));

const common = { bundle: true, format: "iife", platform: "browser", target: "chrome100", loader: { ".html": "text", ".css": "text" }, plugins: [shims] };
mkdirSync(at("../app/src/main/assets"), { recursive: true });
// The agent planner for phone-direct trading, and the server behind the app's own screens.
await build({ ...common, entryPoints: [at("./entry.ts")], outfile: at("../app/src/main/assets/engine.js"), define: { __VARS__: vars } });
await build({ ...common, entryPoints: [at("./server.ts")], outfile: at("../app/src/main/assets/server.js"), define: { __VARS__: vars, __MIGRATIONS__: JSON.stringify(migrations) } });
copyFileSync(at("../../node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.js"), at("../app/src/main/assets/lightweight-charts.js"));
