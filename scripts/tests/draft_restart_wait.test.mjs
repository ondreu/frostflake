#!/usr/bin/env node
// The desktop WEX-02 restart check must wait for the restored draft to be
// SAVED into the vault, not merely for the editor to render its units.
// These tests pin that wait with an injected clock: a single read right
// after the unit wait samples the old bytes when the restore's editNote
// has not landed yet (CI run 49420295947, desktop attempt 1).
import assert from "node:assert/strict";
import test from "node:test";

const base = "Restart draft base.\n\nSecond paragraph stays.\n";
const expected = "Restart draft base. RESTART_DRAFT\n\nSecond paragraph stays.\n";

test("restart check polls until the restored draft is saved", async () => {
  const mod = await import("../draft_restart_wait.mjs").catch(() => ({}));
  assert.equal(typeof mod.waitForSavedDraft, "function",
    "the desktop restart check needs a bounded wait for the saved draft bytes");

  let clock = 0;
  let reads = 0;
  const actual = await mod.waitForSavedDraft({
    read: async () => {
      reads += 1;
      // The first two polls see the pre-restore file, the third sees the
      // bytes written by openDraft()'s asynchronous editNote.
      return reads < 3 ? base : expected;
    },
    expected,
    timeoutMs: 1000,
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
  });
  assert.equal(actual, expected, "the wait returns the saved bytes");
  assert.equal(reads, 3, "it polls instead of sampling the file once");
});

test("restart check reports the observed bytes when the draft never saves", async () => {
  const mod = await import("../draft_restart_wait.mjs").catch(() => ({}));
  assert.equal(typeof mod.waitForSavedDraft, "function",
    "the desktop restart check needs a bounded wait for the saved draft bytes");

  let clock = 0;
  await assert.rejects(
    mod.waitForSavedDraft({
      read: async () => base,
      expected,
      timeoutMs: 100,
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
      what: "draft saved after restart",
    }),
    (error) => {
      assert.match(error.message, /draft saved after restart/);
      assert.ok(error.message.includes(JSON.stringify(base)),
        `the error names the bytes actually observed: ${error.message}`);
      return true;
    },
  );
});
