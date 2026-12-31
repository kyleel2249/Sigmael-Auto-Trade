import test from "node:test";
import assert from "node:assert/strict";
import { tradeHistory } from "./trade-desk/history.ts";
import { COMMAND_JS } from "./trade-desk/command-ui.ts";

test("an empty system has an empty history, and the script parses", async () => {
  assert.deepEqual((await tradeHistory({}, "live")).trades, []);
  new Function(COMMAND_JS);
});
