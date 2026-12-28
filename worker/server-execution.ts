/**
 * Live trades are sent by the Android app with the key stored on the phone, not by the Worker.
 * With ETI_SERVER_EXECUTION off (the default) the Worker never opens a real-money position. It can still
 * cancel orders, close positions and place protective exits, so nothing already open is left stranded.
 * Set ETI_SERVER_EXECUTION=true to let the Worker send entries again.
 */
export const SERVER_EXECUTION_OFF_MESSAGE =
  "Live trades are placed from the Android app (Trade → AutoBot → Phone-direct trading). Server execution is off, so nothing was sent to the exchange.";

/** Unset means on only for callers that bypass the defaults; the deployed Worker always merges "false". */
export function serverExecutionOff(env: unknown): boolean {
  const value = (env as { ETI_SERVER_EXECUTION?: string } | undefined)?.ETI_SERVER_EXECUTION;
  return value !== undefined && value !== "true";
}

const PROTECT_OR_CANCEL = new Set([
  "/api/v2/mix/order/cancel-order", "/api/v2/spot/trade/cancel-order", "/api/v2/mix/order/cancel-plan-order",
  "/api/v2/mix/order/close-positions", "/api/v2/mix/order/place-tpsl-order",
  "/api/v3/trade/cancel-order", "/api/v3/trade/close-positions",
  "/api/v3/trade/place-strategy-order", "/api/v3/trade/modify-strategy-order", "/api/v3/trade/cancel-strategy-order",
]);

/** For a Bitget write, before any UTA translation. Anything not known to cancel, reduce or protect is refused. */
export function bitgetWriteBlocked(env: unknown, path: string, payload: Record<string, unknown>): boolean {
  if (!serverExecutionOff(env)) return false;
  if ((env as { BITGET_DEMO_TRADING?: string }).BITGET_DEMO_TRADING === "true") return false; // Demo funds only.
  if (PROTECT_OR_CANCEL.has(path)) return false;
  const reducing = payload.tradeSide === "close" || payload.reduceOnly === "YES";
  return !(path === "/api/v2/mix/order/place-order" && reducing);
}
