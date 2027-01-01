/**
 * The whole application, run inside the Android app. Storage is SQLite on the phone and the only network access is
 * read requests to Bitget. Live orders are signed and sent by the app's native code, never from here.
 */
import "./http.js";
import app from "../../worker/root.ts";
import { deviceCsp, devicePath } from "./device.ts";
import { localD1 } from "./d1.js";

declare const __VARS__: Record<string, string>;
declare const __MIGRATIONS__: Record<string, { name: string; sql: string }[]>;
const g = globalThis as any;

export const ORIGIN = "https://sigmael.device";
const BITGET_HOSTS = new Set(["api.bitget.com", "capi.bitget.com"]);
const CDN_CHARTS = /https:\/\/cdn\.jsdelivr\.net\/npm\/lightweight-charts@[0-9.]+\/dist\/lightweight-charts\.standalone\.production\.js/g;

const pending = new Map<number, (reply: any) => void>();
let sequence = 0;

g.fetch = (input: any, init: any = {}) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (!BITGET_HOSTS.has(url.hostname) || url.protocol !== "https:") return Promise.reject(new TypeError("blocked: this app connects only to Bitget (" + url.hostname + ")"));
  if (request.method !== "GET") return Promise.resolve(new Response(JSON.stringify({ code: "40300", msg: "Live orders are sent by the app's Trade page." }), { status: 403, headers: { "content-type": "application/json" } }));
  if (init.signal?.aborted) return Promise.reject(new DOMException("The operation was aborted.", "AbortError"));
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const abort = () => { pending.delete(id); reject(new DOMException("The operation was aborted.", "AbortError")); };
    init.signal?.addEventListener("abort", abort, { once: true });
    pending.set(id, (reply) => {
      init.signal?.removeEventListener("abort", abort);
      if (!reply.status) reject(new TypeError("Network unavailable"));
      else resolve(new Response(reply.body, { status: reply.status, headers: { "content-type": "application/json" } }));
    });
    g.SigmaelNative.fetch(id, url.href, JSON.stringify(Object.fromEntries(request.headers)));
  });
};
g.__fetched = (id: number, reply: string) => { const done = pending.get(id); pending.delete(id); done?.(JSON.parse(reply)); };
Object.defineProperty(g, "caches", { configurable: true, value: { default: { match: async () => undefined, put: async () => {}, delete: async () => false } } });

const databases = { ETI_PORTFOLIO_DB: localD1("portfolio"), ETI_AGENT_DB: localD1("agent"), ETI_MARKET_DB: localD1("market") };

let migrated: Promise<void> | null = null;
/** Applies each bundled migration once. A failed file is rolled back and tried again on the next request. */
function migrate(): Promise<void> {
  return migrated ??= (async () => {
    for (const [binding, files] of Object.entries(__MIGRATIONS__)) {
      const db = (databases as any)[binding];
      await db.prepare("CREATE TABLE IF NOT EXISTS app_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)").run();
      for (const file of files) {
        if (await db.prepare("SELECT 1 FROM app_migrations WHERE name = ?").bind(file.name).first()) continue;
        await db.exec(file.sql + ";\nINSERT INTO app_migrations (name, applied_at) VALUES ('" + file.name.replace(/'/g, "''") + "', " + Date.now() + ")");
      }
    }
  })().catch((e) => { migrated = null; throw e; });
}

/** Rebuilt for each call so that keys added or removed in the app take effect at once. */
function environment() {
  return { ...__VARS__, ETI_DEMO_BOOK_FILLS: "true", ETI_ON_DEVICE: "true", ...JSON.parse(g.SigmaelNative.secrets()), ...databases };
}

function context() {
  const waiting: Promise<unknown>[] = [];
  return { ctx: { waitUntil: (p: Promise<unknown>) => { waiting.push(p); }, passThroughOnException() {} }, settled: () => Promise.allSettled(waiting) };
}

function base64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** Keeps the pages on the phone: the chart library ships with the app and web fonts fall back to system fonts. */
export function localise(html: string): string {
  return html.replace(CDN_CHARTS, "/vendor/lightweight-charts.js").replace(/<link[^>]+fonts\.(googleapis|gstatic)\.com[^>]*>/g, "");
}

g.sigmaelHandle = async (id: number, message: string) => {
  try {
    const input = JSON.parse(message);
    await migrate();
    const bodyless = input.method === "GET" || input.method === "HEAD";
    const request = new Request(ORIGIN + devicePath(input.method, input.path), { method: input.method, headers: input.headers, body: bodyless ? null : input.body ?? "" });
    const { ctx } = context();
    const response: any = await (app as any).fetch(request, environment(), ctx);
    const headers = new Headers(response.headers);
    for (const name of ["strict-transport-security", "content-length", "content-encoding"]) headers.delete(name);
    const csp = headers.get("content-security-policy");
    if (csp) headers.set("content-security-policy", deviceCsp(csp));
    const type = headers.get("content-type") ?? "";
    let bytes = new Uint8Array(await response.arrayBuffer());
    if (/^text\/html/i.test(type)) bytes = new TextEncoder().encode(localise(new TextDecoder().decode(bytes)));
    g.SigmaelNative.reply(id, JSON.stringify({ status: response.status, headers: [...headers.raw()], body: base64(bytes) }));
  } catch (e: any) {
    const text = JSON.stringify({ error: "engine", message: String(e?.message ?? e) });
    g.SigmaelNative.reply(id, JSON.stringify({ status: 500, headers: [["content-type", "application/json"]], body: base64(new TextEncoder().encode(text)) }));
  }
};

/** What the Cron Triggers did, driven by the app's own clock. */
g.sigmaelTick = async (id: number, cron: string) => {
  try {
    await migrate();
    const { ctx, settled } = context();
    await (app as any).scheduled({ cron, scheduledTime: Date.now() }, environment(), ctx);
    await settled();
    g.SigmaelNative.reply(id, JSON.stringify({ status: 200, headers: [], body: "" }));
  } catch (e: any) {
    g.SigmaelNative.reply(id, JSON.stringify({ status: 500, headers: [], body: btoa("tick failed") }));
    console.error("tick", e?.message ?? e);
  }
};
