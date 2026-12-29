/**
 * Real-money orders are sent only by the Android app, with the key stored on the phone.
 * With ETI_SERVER_EXECUTION off (the default) the Worker sends nothing that opens, changes, closes or cancels one:
 * no entries, exits, cancels, take profits or trailing stops. It still reads the account and runs the simulators.
 * To hand execution back to the Worker, set ETI_PHONE_ONLY=false and ETI_SERVER_EXECUTION=true.
 */
export const SERVER_EXECUTION_OFF_MESSAGE =
  "Real trades are placed, closed, cancelled and protected only by the Android app (Trade → AutoBot → Phone-direct trading). Cloudflare execution is off, so nothing was sent.";

/** Unset means on only for callers that bypass the defaults; the deployed Worker always merges "false". */
export function serverExecutionOff(env: unknown): boolean {
  // Phone-only execution wins over ETI_SERVER_EXECUTION.
  if ((env as { ETI_PHONE_ONLY?: string } | undefined)?.ETI_PHONE_ONLY === "true") return true;
  const value = (env as { ETI_SERVER_EXECUTION?: string } | undefined)?.ETI_SERVER_EXECUTION;
  return value !== undefined && value !== "true";
}

/** For every Bitget write. Only Bitget Demo (virtual funds) passes while server execution is off. */
export function bitgetWriteBlocked(env: unknown): boolean {
  return serverExecutionOff(env) && (env as { BITGET_DEMO_TRADING?: string }).BITGET_DEMO_TRADING !== "true";
}
