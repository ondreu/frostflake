import { test } from "node:test";
import assert from "node:assert/strict";
import { askBeforeClose } from "../src/ask-before-close.ts";

const closes = (window: EventTarget) => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

test("words that go from the editor to the vault while the tab closes are asked about", () => {
  const window = new EventTarget();
  const [vault, editor] = [{ unsent: 0 }, { holds: true }];
  askBeforeClose(() => vault.unsent > 0, window);
  // An editor that opens later: its save lands just before its own check.
  window.addEventListener("beforeunload", () => { editor.holds = false; vault.unsent = 1; });
  window.addEventListener("beforeunload", (event) => { if (editor.holds) event.preventDefault(); });
  assert.equal(closes(window), false);
  vault.unsent = 0;
  const quiet = new EventTarget();
  askBeforeClose(() => false, quiet);
  assert.equal(closes(quiet), true, "nothing is asked when all is sent");
});
