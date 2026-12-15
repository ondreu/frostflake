import assert from "node:assert/strict";
import test from "node:test";
import { handleDialog } from "../../../scripts/web_drafts_dialogs.mjs";

test("a beforeunload prompt accepts so the test reload proceeds", async () => {
  const calls = [];
  const errors = [];
  const dialog = {
    type: () => "beforeunload",
    message: () => "",
    accept: async () => { calls.push("accept"); },
    dismiss: async () => { calls.push("dismiss"); },
  };
  await handleDialog(dialog, errors);
  assert.deepEqual(calls, ["accept"], "dismissing a beforeunload cancels the reload");
  assert.deepEqual(errors, [], "the editor's WEX-02 guard is expected here");
});

test("an unexpected dialog is still reported and dismissed", async () => {
  const calls = [];
  const errors = [];
  const dialog = {
    type: () => "alert",
    message: () => "boom",
    accept: async () => { calls.push("accept"); },
    dismiss: async () => { calls.push("dismiss"); },
  };
  await handleDialog(dialog, errors);
  assert.deepEqual(calls, ["dismiss"]);
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /boom/);
});
