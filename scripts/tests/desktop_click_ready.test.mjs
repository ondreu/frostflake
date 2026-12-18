#!/usr/bin/env node
// Deterministic regression for the two December 18 desktop harness timeouts:
// a WebDriver click sent while React is re-rendering or the control is briefly
// disabled is a no-op, so the wait for the following durable state times out
// (safety restore message, import wizard). The helper must wait for an enabled
// control and re-click only while that control is still enabled; a click that
// landed disables or unmounts it and must never be sent twice.
// Run: node --test scripts/tests/desktop_click_ready.test.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const RESTORE_DONE = "return document.body.innerText.includes('A copy was restored into a new folder.')";
const RESTORE_UNTIL = "document.body.innerText.includes('A copy was restored into a new folder.')";
const IMPORT_DONE = "return document.querySelector('[data-import-wizard]') !== null";

/** Fake WebDriver window: `disabledPolls` polls report a disabled control,
 *  `loseClicks` clicks fail to reach React (the race), and `slow` keeps the
 *  control enabled after a landed click (the double-click trap). */
function fakeWindow({ disabledPolls = 0, loseClicks = 0, slow = false } = {}) {
  const element = { "element-6066-11e4-a52e-4f735466cecf": "control-1" };
  let polls = 0;
  let clicks = 0;
  let done = false;
  return {
    css() { return element; },
    run(script, arg) {
      if (typeof script === "string" && script.includes("arguments[0]")) {
        polls += 1;
        return Boolean(arg) && polls > disabledPolls;
      }
      if (script === RESTORE_DONE || script === IMPORT_DONE) return done;
      throw new Error(`unexpected script: ${script}`);
    },
    async click() {
      clicks += 1;
      if (clicks <= loseClicks) return; // the click was lost by a re-render
      done = true;
      if (!slow) element.disabled = true; // React's busy state / unmount
    },
    get counts() { return { clicks, polls, done }; },
  };
}

async function helper() {
  const mod = await import("../desktop_click_ready.mjs").catch(() => ({}));
  assert.equal(typeof mod.clickReady, "function",
    "the native harness needs a bounded click-ready helper for the two timeout races");
  return mod;
}

test("clickReady waits for a disabled control instead of losing the click", async () => {
  const { clickReady } = await helper();
  const window = fakeWindow({ disabledPolls: 2 });
  const attempts = await clickReady(window, () => window.css(), () => window.run(RESTORE_DONE),
    { delay: 1, settleMs: 1, timeoutMs: 100 });
  assert.equal(window.counts.clicks, 1, "exactly one click after the control became enabled");
  assert.ok(window.counts.polls >= 3, "it polled through the disabled state");
  assert.equal(attempts, 1);
  assert.equal(window.counts.done, true, "the restore message appeared");
});

test("clickReady retries a click lost to a re-rendering control", async () => {
  const { clickReady } = await helper();
  const window = fakeWindow({ loseClicks: 1 });
  const attempts = await clickReady(window, () => window.css(), () => window.run(IMPORT_DONE),
    { delay: 1, settleMs: 1, timeoutMs: 100 });
  assert.equal(attempts, 2, "the lost click is retried");
  assert.equal(window.counts.done, true, "the import wizard opened");
});

test("clickReady never sends a second click to a control a landed click disabled", async () => {
  const { clickReady } = await helper();
  const window = fakeWindow({ slow: true });
  const attempts = await clickReady(window, () => window.css(), () => window.run(RESTORE_DONE),
    { delay: 1, settleMs: 1, timeoutMs: 100 });
  assert.equal(attempts, 1, "a slow restore must not start twice");
});

test("clickReady gives up when the control never becomes enabled", async () => {
  const { clickReady } = await helper();
  const window = fakeWindow({ disabledPolls: Number.MAX_SAFE_INTEGER });
  const attempts = await clickReady(window, () => window.css(), () => window.run(IMPORT_DONE),
    { delay: 1, settleMs: 1, timeoutMs: 20 });
  assert.equal(attempts, 0, "no click on a permanently disabled control");
});

test("both harness sites use the helper and keep their original waits", async () => {
  const [safety, welcome] = await Promise.all([
    readFile(join(root, "desktop_safety_backup.mjs"), "utf8"),
    readFile(join(root, "desktop_welcome.mjs"), "utf8"),
  ]);
  for (const [name, source] of [["desktop_safety_backup.mjs", safety], ["desktop_welcome.mjs", welcome]]) {
    assert.ok(source.includes('import { clickReady } from "./desktop_click_ready.mjs"'),
      `${name} imports the click-ready helper`);
  }
  assert.ok(safety.includes('await clickReady(window, () => window.button("Restore into a new folder")'),
    "the safety restore click goes through the helper");
  assert.ok(safety.includes(`await window.until("${RESTORE_UNTIL}")`),
    "the original restore message assertion is unchanged");
  assert.ok(welcome.includes('await clickReady(window, () => window.css(\'button.welcome-choice[aria-label="Import notes…"]\')'),
    "the welcome import click goes through the helper");
  assert.ok(welcome.includes(`await window.until("${IMPORT_DONE}")`),
    "the original wizard assertion is unchanged");
});
