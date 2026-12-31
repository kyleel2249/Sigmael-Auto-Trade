import test from "node:test";
import assert from "node:assert/strict";
import { cycleEvents, recordEvents } from "./trade-desk/feed.ts";
import { COMMAND_JS } from "./trade-desk/command-ui.ts";

const at = "2026-12-24T23:14:00.000Z";
test("a refused order is a failure, never a submission", () => {
  assert.deepEqual(recordEvents({ outcome: "rejected", at, clientOrderId: "a", reasons: ["Risk."] }).map((e) => e.kind), ["Execution failure"]);
  assert.deepEqual(recordEvents({ outcome: "executed", mode: "live", at, clientOrderId: "b", broker: "bitget", side: "buy" }).map((e) => e.kind), ["Order submission", "Exchange acknowledgement"]);
});
test("skipped cycles add nothing, and the script parses", () => {
  assert.equal(cycleEvents({ at, skipped: "autopilot_disabled" }).length, 0);
  new Function(COMMAND_JS);
});
