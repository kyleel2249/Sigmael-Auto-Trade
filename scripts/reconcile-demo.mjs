#!/usr/bin/env node
// Reads your Bitget DEMO history from this computer (useful when Bitget refuses the Worker) and uploads it for reconciliation.
// BITGET_DEMO_API_KEY, BITGET_DEMO_API_SECRET, BITGET_DEMO_API_PASSPHRASE, ETI_URL, ETI_EXECUTION_TOKEN
import { createHmac } from "node:crypto";

const env = process.env;
const missing = ["BITGET_DEMO_API_KEY", "BITGET_DEMO_API_SECRET", "BITGET_DEMO_API_PASSPHRASE", "ETI_URL", "ETI_EXECUTION_TOKEN"].filter((k) => !env[k]);
if (missing.length) { console.error("Set: " + missing.join(", ")); process.exit(1); }

async function pages(path) {
  const out = [];
  let idLessThan;
  for (let i = 0; i < 20; i++) {
    const q = new URLSearchParams({ productType: "USDT-FUTURES", limit: "100", ...(idLessThan ? { idLessThan } : {}) }).toString();
    const ts = String(Date.now());
    const sign = createHmac("sha256", env.BITGET_DEMO_API_SECRET).update(ts + "GET" + path + "?" + q).digest("base64");
    const res = await fetch("https://api.bitget.com" + path + "?" + q, { signal: AbortSignal.timeout(20000), headers: { "ACCESS-KEY": env.BITGET_DEMO_API_KEY, "ACCESS-SIGN": sign, "ACCESS-TIMESTAMP": ts, "ACCESS-PASSPHRASE": env.BITGET_DEMO_API_PASSPHRASE, paptrading: "1", locale: "en-US" } });
    const body = await res.json();
    if (body.code !== "00000") throw new Error(path + ": " + (body.msg || res.status));
    const data = body.data, list = Array.isArray(data) ? data : data?.list ?? data?.entrustedList ?? data?.fillList ?? [];
    out.push(...list);
    if (list.length < 100 || !data?.endId || String(data.endId) === idLessThan) break;
    idLessThan = String(data.endId);
  }
  return out;
}

const payload = {
  positions: await pages("/api/v2/mix/position/history-position"),
  orders: await pages("/api/v2/mix/order/orders-history"),
  fills: await pages("/api/v2/mix/order/fill-history"),
};
const res = await fetch(new URL("/api/records/reconcile", env.ETI_URL), { method: "POST", headers: { authorization: "Bearer " + env.ETI_EXECUTION_TOKEN, "content-type": "application/json", "user-agent": "SigmaelApp reconcile-demo" }, body: JSON.stringify(payload) });
console.log(res.status, JSON.stringify(await res.json(), null, 2));
process.exit(res.ok ? 0 : 1);
