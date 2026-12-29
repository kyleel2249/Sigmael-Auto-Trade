/**
 * Public agent cards and operating model. Only six portfolio-bound traders are registered.
 * Shared risk, security, execution and audit controls are platform services.
 */
import { AGENT_ROSTER } from "./types.ts";
import { DEFAULT_RISK_PARAMS as R } from "./controls.ts";
import { readAutopilotConfig } from "./autopilot.ts";

export interface AgentGuide { role: "Portfolio trader"; duties: string[]; method: string; demo: string; live: string }

export const AGENT_GUIDE: Record<string, AgentGuide> = {
  gold_day_long: {
    role: "Portfolio trader",
    duties: ["Trade XAUUSDT only", "Open long or short positions from its own analysis", "Run the assigned Gold intraday strategy on 15-minute candles"],
    method: "Dedicated Gold day-trading assignment. The Worker scores the council, strategy and liquidity/FVG signals; none is individually mandatory. The risk service sizes the order.",
    demo: "Demo simulator takes longs and shorts; internal paper records longs only.",
    live: "Can open a Bitget USDT-futures long or short when the live execution gates pass.",
  },
  gold_scalper_short: {
    role: "Portfolio trader",
    duties: ["Trade XAUUSDT only", "Open long or short positions from its own analysis", "Run the assigned Gold intraday strategy on one-minute candles"],
    method: "Dedicated Gold scalping assignment. The role cannot trade another portfolio.",
    demo: "Demo simulator takes longs and shorts; internal paper records longs only.",
    live: "Can open a Bitget USDT-futures long or short when the live execution gates pass.",
  },
  gbp_day_long: {
    role: "Portfolio trader",
    duties: ["Trade GBPUSDUSDT only", "Open long or short positions from its own analysis", "Run the assigned GBP swing strategy on 15-minute candles"],
    method: "Dedicated GBP day-trading assignment. No symbol or strategy overrides are accepted.",
    demo: "Demo simulator takes longs and shorts; internal paper records longs only.",
    live: "Can open a Bitget USDT-futures long or short when the live execution gates pass.",
  },
  gbp_scalper_short: {
    role: "Portfolio trader",
    duties: ["Trade GBPUSDUSDT only", "Open long or short positions from its own analysis", "Run the assigned GBP swing strategy on one-minute candles"],
    method: "Dedicated GBP scalping assignment. The role cannot trade another portfolio.",
    demo: "Demo simulator takes longs and shorts; internal paper records longs only.",
    live: "Can open a Bitget USDT-futures long or short when the live execution gates pass.",
  },
  eur_day_long: {
    role: "Portfolio trader",
    duties: ["Trade EURUSDUSDT only", "Open long or short positions from its own analysis", "Run the assigned EUR position strategy on 15-minute candles"],
    method: "Dedicated EUR day-trading assignment. No symbol or strategy overrides are accepted.",
    demo: "Demo simulator takes longs and shorts; internal paper records longs only.",
    live: "Can open a Bitget USDT-futures long or short when the live execution gates pass.",
  },
  eur_scalper_short: {
    role: "Portfolio trader",
    duties: ["Trade EURUSDUSDT only", "Open long or short positions from its own analysis", "Run the assigned EUR position strategy on one-minute candles"],
    method: "Dedicated EUR scalping assignment. The role cannot trade another portfolio.",
    demo: "Demo simulator takes longs and shorts; internal paper records longs only.",
    live: "Can open a Bitget USDT-futures long or short when the live execution gates pass.",
  },
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const items = (l: string[]) => l.map((x) => "<li>" + esc(x) + "</li>").join("");
const mode = (m: "demo" | "live", text: string) => `<div class='m-${m}'><span class='badge ${m}'>${m === "demo" ? "Demo" : "Live"}</span> ${esc(text)}</div>`;

export function agentCardsHtml(): string {
  return AGENT_ROSTER.map((a) => {
    const g = AGENT_GUIDE[a.id];
    return `<article class='card' id='agent-${a.id}'><h3>${a.number}. ${esc(a.name)}</h3><span class='badge'>${g.role}</span><p>${esc(a.mandate)}</p>`
      + `<b>Responsibilities</b><ul>${items(g.duties)}</ul><b>How it works</b><p class='mut'>${esc(g.method)}</p>${mode("demo", g.demo)}${mode("live", g.live)}`
      + (a.externalDataRequired ? `<p class='mut'>Data: ${esc(a.externalDataRequired)}</p>` : "")
      + `<div class='result' data-agent='${a.id}'><span class='badge no_data'>not run yet</span></div></article>`;
  }).join("");
}

export function workflowHtml(): string {
  const c = readAutopilotConfig({} as never);
  const demo = [
    "Only three portfolios are enabled: Gold XAUUSDT, GBP GBPUSDUSDT and EUR EURUSDUSDT.",
    "Each portfolio has exactly two dedicated agents: a 15-minute day trader and a one-minute scalper. Both can go long or short.",
    "Each pair has one assigned strategy; neither agent can trade another pair or select another strategy.",
    "The council, strategy and liquidity/FVG engines each cast a weighted vote; an engine with no setup abstains.",
    "Longs and shorts run in the Demo simulator; the internal paper ledger records longs only.",
    `One position per symbol, maximum ${c.maxPositions} concurrent. The score threshold is measured from recorded signal outcomes (${c.minScore === null ? "none until the sample is large enough" : "configured: " + c.minScore}).`,
  ];
  const live = [
    "The same six portfolio-bound agents can place live Bitget USDT-futures orders, long or short.",
    "Whichever agent holds a symbol keeps it until the position closes, so two agents never oppose each other.",
    "Live execution requires the live enablement flag, verified Worker egress, complete Bitget credentials, durable execution audit storage and an inactive kill switch.",
    `The risk service sizes orders at ${R.maxRiskPerTradePct}% risk per trade (maximum ${R.maxPositionPctEquity}% position). Loss, drawdown and spread limits are warnings, not stops, unless ETI_RISK_MANAGER_MODE=enforce.`,
    "Exchange state, duplicate-order protection, exit levels and reconciliation are checked before and after execution.",
  ];
  return `<div class='grid two'><section class='card m-demo'><h3><span class='badge demo'>Demo</span> Internal paper</h3><ol>${items(demo)}</ol></section>`
    + `<section class='card m-live'><h3><span class='badge live'>Live</span> Bitget futures</h3><ol>${items(live)}</ol></section></div>`;
}
