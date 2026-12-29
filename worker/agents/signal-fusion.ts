/**
 * Flexible signal confirmation. Each engine is one weighted voter; none is mandatory.
 * A direction needs at least one engine that actually detected a setup. Engines with nothing to say
 * (including unavailable FVG / liquidity data) abstain and are left out of the score.
 */
export type SignalDirection = "BUY" | "SELL";
export interface Vote { source: "council" | "omnisignal" | "liquidity_fvg"; direction: SignalDirection | null; strength: number; trigger: boolean; note: string }
export interface FusedSignal { direction: SignalDirection | null; score: number; votes: Vote[]; reason: "signal" | "no_directional_signal" | "signals_conflict" }
export const VOTE_WEIGHTS = { council: 1, omnisignal: 1, liquidity_fvg: 0.75 } as const;

const unit = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0; };
const side = (v: unknown): SignalDirection | null => v === "BUY" || v === "SELL" ? v : null;

export function councilVote(analysis: any): Vote {
  const d = analysis?.decision, c = d?.consensus, direction = analysis?.deliberation?.direction ?? c?.direction;
  const agreement = Number(c?.agreement ?? analysis?.deliberation?.agreement ?? 0);
  const called = side(d?.action) ?? (direction === "long" ? "BUY" : direction === "short" ? "SELL" : null);
  if (called) return { source: "council", direction: called, strength: unit(Math.abs(agreement) || d?.confidence), trigger: true, note: "council consensus" };
  // A lean below the council's own consensus line is supporting context only, never a trigger.
  const lean = Number.isFinite(agreement) && agreement !== 0 ? (agreement > 0 ? "BUY" : "SELL") : null;
  return { source: "council", direction: lean, strength: lean ? unit(Math.abs(agreement) / 2) : 0, trigger: false, note: lean ? "council lean" : "no council view" };
}

export function omnisignalVote(result: any, httpStatus: number): Vote {
  const ok = httpStatus >= 200 && httpStatus < 300 && result?.tradeable === true && !(result?.hardFailures?.length || result?.validation?.hardFailures?.length);
  const direction = ok ? side(result?.decision) : null;
  return { source: "omnisignal", direction, strength: direction ? unit(Number(result.confidence) / 100) : 0, trigger: !!direction, note: direction ? "strategy signal" : "no strategy signal" };
}

export function liquidityVote(result: any, httpStatus: number): Vote {
  const none: Vote = { source: "liquidity_fvg", direction: null, strength: 0, trigger: false, note: "unavailable or no setup (abstains)" };
  if (!(httpStatus >= 200 && httpStatus < 300) || !result) return none;
  const full = result.autopilotEligible === true ? side(result.direction) : null;
  if (full) return { source: "liquidity_fvg", direction: full, strength: unit(Number(result.score ?? 100) / 100), trigger: true, note: "sweep + structure + FVG retest" };
  const best = result.precision?.best;
  const partial = best?.state === "confirmed" ? side(best.direction) : null;
  return partial ? { source: "liquidity_fvg", direction: partial, strength: unit(Number(result.score ?? 50) / 100), trigger: true, note: "confirmed FVG retest" } : none;
}

export function fuseSignals(votes: Vote[]): FusedSignal {
  const voting = votes.filter((v) => v.direction && v.strength > 0);
  if (!voting.some((v) => v.trigger)) return { direction: null, score: 0, votes, reason: "no_directional_signal" };
  const weight = voting.reduce((s, v) => s + VOTE_WEIGHTS[v.source], 0);
  const net = voting.reduce((s, v) => s + VOTE_WEIGHTS[v.source] * v.strength * (v.direction === "BUY" ? 1 : -1), 0);
  const score = Math.round((Math.abs(net) / weight) * 1000) / 1000;
  const direction: SignalDirection = net > 0 ? "BUY" : "SELL";
  // The winning side must be backed by an engine that detected a setup, not only by a weak lean.
  if (score === 0 || !voting.some((v) => v.trigger && v.direction === direction)) return { direction: null, score: 0, votes, reason: "signals_conflict" };
  return { direction, score, votes, reason: "signal" };
}
