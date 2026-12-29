import test from "node:test";
import assert from "node:assert/strict";
import { councilVote, fuseSignals, liquidityVote, omnisignalVote } from "./signal-fusion.ts";

const council = (direction: string, agreement: number) => councilVote({ deliberation: { direction }, decision: { action: "NO_TRADE", consensus: { agreement } } });
const omni = (decision: string, confidence = 80) => omnisignalVote({ decision, tradeable: true, confidence }, 200);
const noFvg = liquidityVote(null, 503);

test("one detecting engine is enough; abstaining engines do not dilute it", () => {
  const f = fuseSignals([council("none", 0), omni("BUY"), noFvg]);
  assert.equal(f.direction, "BUY");
  assert.equal(f.score, 0.8);
});
test("a council lean cannot trigger a trade on its own", () => {
  assert.equal(fuseSignals([council("none", 0.3), omni("HOLD"), noFvg]).reason, "no_directional_signal");
});
test("opposing signals net out; exactly opposed signals are not traded", () => {
  assert.equal(fuseSignals([council("short", -0.9), omni("BUY", 40), noFvg]).direction, "SELL");
  assert.equal(fuseSignals([council("short", -0.8), omni("BUY", 80), noFvg]).reason, "signals_conflict");
});
test("strategy hard failures and untradeable results abstain", () => {
  assert.equal(omnisignalVote({ decision: "BUY", tradeable: true, confidence: 90, validation: { hardFailures: ["x"] } }, 200).direction, null);
  assert.equal(omnisignalVote({ decision: "BUY", tradeable: false, confidence: 90 }, 200).direction, null);
});
