/** Saved auto-trade switch set from the trade page. It overrides the autopilot variables; every existing risk gate still applies. */
import { bitgetCreds } from "../bitget/api.ts";
import { TRADING_SYMBOLS } from "../agents/portfolio-config.ts";
import { serverExecutionOff } from "../server-execution.ts";

export const CONTROL_KEY = "autotrade:control";
export type Style = "scalping" | "day_trading";
export interface Control { enabled: boolean; demoEnabled: boolean; liveEnabled: boolean; mode: "demo" | "live"; symbols: string[]; styles: Style[]; leverage: number; marginMode: "isolated" | "crossed"; updatedAt: string; tradeAmountUsd?: number; equityUsd?: number }

export function parseControl(v: any): Control | null {
  if (!v || (v.mode !== "demo" && v.mode !== "live")) return null;
  const symbols = [...TRADING_SYMBOLS];
  const styles: Style[] = ["scalping", "day_trading"];
  const leverage = Math.max(1, Math.floor(Number(v.leverage) || 1));
  // Owner-chosen amounts. Zero, blank or invalid means automatic sizing.
  const own = (x: unknown) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Number(x) : undefined);
  const tradeAmountUsd = own(v.tradeAmountUsd), equityUsd = own(v.equityUsd);
  const requested = v.enabled === true;
  const demoEnabled = typeof v.demoEnabled === "boolean" ? v.demoEnabled : requested;
  const liveEnabled = typeof v.liveEnabled === "boolean" ? v.liveEnabled : requested && v.mode === "live";
  return { ...(tradeAmountUsd ? { tradeAmountUsd } : {}), ...(equityUsd ? { equityUsd } : {}), enabled: demoEnabled || liveEnabled, demoEnabled, liveEnabled, mode: v.mode, symbols, styles, leverage, marginMode: v.marginMode === "crossed" ? "crossed" : "isolated", updatedAt: String(v.updatedAt ?? "") };
}

export async function readControl(kv: { get(k: string): Promise<string | null> } | undefined, strict = false): Promise<Control | null> {
  try {
    const raw = await kv?.get(CONTROL_KEY);
    if (!raw) return null;
    const control = parseControl(JSON.parse(raw));
    if (!control) throw new Error("invalid_control");
    return control;
  } catch (e) { if (strict) throw e; return null; }
}

export const overrides = (c: Control): Record<string, string> => ({
  ETI_AGENT_AUTOPILOT_ENABLED: String(c.enabled),
  ETI_AGENT_AUTOPILOT_DEMO_ENABLED: String(c.demoEnabled),
  ETI_AGENT_AUTOPILOT_LIVE_ENABLED: String(c.liveEnabled),
  ETI_AGENT_AUTOPILOT_EXECUTION_MODE: c.mode === "live" ? "bitget_live" : "bitget_demo",
  ETI_AGENT_AUTOPILOT_LEVERAGE: String(c.leverage),
  ETI_AGENT_AUTOPILOT_MARGIN_MODE: c.marginMode,
  ETI_AGENT_TRADE_AMOUNT_USD: String(c.tradeAmountUsd ?? ""),
  ETI_AGENT_EQUITY_USD: String(c.equityUsd ?? ""),
});

/** Cron must obey the saved in-app switch. Without an explicit saved selection, scheduled trading is OFF. */
export interface ScheduledAutopilotSettings {
  ETI_AGENT_AUTOPILOT_ENABLED: string;
  ETI_AGENT_AUTOPILOT_EXECUTION_MODE: string;
  ETI_AGENT_AUTOPILOT_LEVERAGE?: string;
  ETI_AGENT_AUTOPILOT_MARGIN_MODE?: string;
}
export async function scheduledAutopilotEnv<T extends Record<string, any>>(env: T): Promise<T & ScheduledAutopilotSettings> {
  const control = await readControl(env.ETI_EXECUTION_LOG);
  return {
    ...env,
    ...(control ? overrides(control) : { ETI_AGENT_AUTOPILOT_ENABLED: "false", ETI_AGENT_AUTOPILOT_EXECUTION_MODE: "bitget_demo" }),
  } as T & ScheduledAutopilotSettings;
}

export function liveBlockers(env: any): string[] {
  return [
    env.ETI_KILL_SWITCH === "true" && "kill switch on",
    serverExecutionOff(env) && "server execution is off (live trades run from the Android app)",
    env.ETI_BITGET_LIVE_ENABLED !== "true" && "ETI_BITGET_LIVE_ENABLED is not true",
    env.ETI_BITGET_EGRESS_VERIFIED !== "true" && "ETI_BITGET_EGRESS_VERIFIED is not true",
    !bitgetCreds(env).complete && "Bitget API credentials missing",
  ].filter(Boolean) as string[];
}

export const styleForCron = (cron?: string): Style | null => cron === "* * * * *" ? "scalping" : cron === "*/15 * * * *" ? "day_trading" : null;
