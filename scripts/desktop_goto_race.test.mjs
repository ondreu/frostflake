#!/usr/bin/env node
// Deterministic regression for the post-reload Ctrl+K goTo race in
// desktop_window.mjs. The product attaches the shortcut listener in a React
// effect after the first paint, and the pre-reload document keeps its
// quick-open button while navigating: a single keydown sent as soon as that
// button exists can land before the listener (or in the old document).
// Run: node --test scripts/desktop_goto_race.test.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  FRESH_DOCUMENT_SCRIPT, RELOAD_SCRIPT, SHORTCUT_SCRIPT, SWITCHER_OPEN_SCRIPT,
  openSwitcher, reloadDocument,
} from "./desktop_goto.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A WebDriver stand-in: old document until `freshAfter` polls, shortcut
 *  listener attached only after `listenerAfter` dispatches. */
function fakeWindow({ freshAfter = 1, listenerAfter = 1 } = {}) {
  let shortcuts = 0;
  let polls = 0;
  let open = false;
  let oldDocument = true;
  return {
    run(script) {
      if (script === RELOAD_SCRIPT) { oldDocument = true; return true; }
      if (script === FRESH_DOCUMENT_SCRIPT) {
        polls += 1;
        if (polls >= freshAfter) oldDocument = false;
        return !oldDocument;
      }
      if (script === SHORTCUT_SCRIPT) {
        shortcuts += 1;
        // In the old document the event reaches the old React root (or
        // nothing) and can never open a switcher in the new document.
        if (!oldDocument && shortcuts >= listenerAfter) open = true;
        return true;
      }
      if (script === SWITCHER_OPEN_SCRIPT) return open;
      throw new Error(`unexpected script: ${script}`);
    },
    async until(script) {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (this.run(script)) return true;
        await new Promise((done) => setTimeout(done, 1));
      }
      throw new Error(`Timed out waiting for ${script}`);
    },
    get counts() { return { shortcuts, polls, open }; },
  };
}

test("reloadDocument waits for the new document, not the stale quick-open button", async () => {
  const window = fakeWindow({ freshAfter: 3, listenerAfter: 1 });
  await reloadDocument(window);
  assert.equal(window.counts.polls, 3, "kept polling while the old document was still live");
  assert.equal(window.counts.open, false, "no shortcut was sent into the old document");
});

test("openSwitcher retries the shortcut until the effect listener is attached", async () => {
  const window = fakeWindow({ freshAfter: 1, listenerAfter: 3 });
  window.run(RELOAD_SCRIPT);
  window.run(FRESH_DOCUMENT_SCRIPT); // new document is live; effect not attached yet
  const attempts = await openSwitcher(window, { delay: 1 });
  assert.equal(attempts, 3, "one dispatch is not enough right after a reload");
  assert.equal(window.counts.open, true, "the quick switcher actually opened");
});

test("a single dispatch loses the race (the bug this guards)", () => {
  const window = fakeWindow({ freshAfter: 1, listenerAfter: 3 });
  window.run(RELOAD_SCRIPT);
  window.run(FRESH_DOCUMENT_SCRIPT);
  window.run(SHORTCUT_SCRIPT);
  assert.equal(window.run(SWITCHER_OPEN_SCRIPT), false, "no listener yet: switcher stays closed");
});

test("goTo still types the exact path into the open switcher", async () => {
  const source = await readFile(join(root, "scripts/desktop_window.mjs"), "utf8");
  assert.match(source, /async goTo\(path\)[\s\S]*openSwitcher\(this\)[\s\S]*aria-label='Find a note'[\s\S]*\$\{path\}\\uE007/);
});
