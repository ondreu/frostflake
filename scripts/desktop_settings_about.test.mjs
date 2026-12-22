#!/usr/bin/env node
// Deterministic regression for the Settings click after the dark-mode reload
// in scripts/desktop_settings_about.mjs (main push CI run 50070119946). The
// outgoing document keeps its Settings button while navigating, so waiting on
// that button alone can return before the fresh app rendered; the following
// WebDriver element lookup then throws "no such element".
// Run: node --test scripts/desktop_settings_about.test.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";

// Import defensively: before the fix the harness exports no helpers and its
// top-level entrypoint refuses an import without a desktop binary.
const mod = await import("./desktop_settings_about.mjs").catch(() => ({}));

/** WebDriver stand-in: the old document keeps the button until `freshAfter`
 *  polls, and the first `failedLooks` element lookups throw no such element. */
function fakeWindow({ freshAfter = 1, failedLooks = 0, failure = '{"error":"no such element"}' } = {}) {
  let polls = 0;
  let looks = 0;
  let clicks = 0;
  let oldDocument = true;
  return {
    run(script) {
      if (script === mod.RELOAD_SCRIPT) { oldDocument = true; return true; }
      if (script === mod.FRESH_DOCUMENT_SCRIPT) {
        polls += 1;
        if (polls >= freshAfter) oldDocument = false;
        // A button-only check sees the button in the OLD document too.
        return !oldDocument;
      }
      throw new Error(`unexpected script: ${script}`);
    },
    async until(script) {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (this.run(script)) return true;
        await new Promise((done) => setTimeout(done, 1));
      }
      throw new Error(`Timed out waiting for ${script}`);
    },
    async css() {
      looks += 1;
      if (looks <= failedLooks) throw new Error(`POST /session/x/element: ${failure}`);
      return { [ELEMENT]: "settings-button" };
    },
    async call(method, path) {
      assert.equal(method, "POST");
      assert.match(path, /\/element\/settings-button\/click$/);
      clicks += 1;
      return true;
    },
    get counts() { return { polls, looks, clicks }; },
    get stale() { return oldDocument; },
  };
}

test("reload waits for the fresh document, not the stale Settings button", async () => {
  assert.equal(typeof mod.waitForSettingsReady, "function",
    "the harness needs a readiness wait that distinguishes the new document");
  assert.equal(typeof mod.FRESH_DOCUMENT_SCRIPT, "string");
  assert.match(mod.FRESH_DOCUMENT_SCRIPT, /__pkmDesktopAboutReloadPending/,
    "readiness must reject the outgoing document");
  assert.match(mod.FRESH_DOCUMENT_SCRIPT, /readyState/,
    "readiness must also wait for the new document to parse");

  const window = fakeWindow({ freshAfter: 3 });
  await mod.waitForSettingsReady(window);
  assert.equal(window.counts.polls, 3, "kept polling while the old document was live");
  assert.equal(window.stale, false, "the wait returned only after the fresh document");
});

test("Settings click retries no such element after the reload", async () => {
  assert.equal(typeof mod.clickReady, "function",
    "the harness needs a bounded retry around the Settings element lookup");
  const window = fakeWindow({ failedLooks: 2 });
  const attempts = await mod.clickReady(window, ".side-foot button[aria-label=Settings]", { delay: 0 });
  assert.equal(attempts, 3, "one lookup right after the reload can lose the race");
  assert.equal(window.counts.clicks, 1, "clicked once, on the live element");
});

test("one lookup loses the race (the bug this guards)", async () => {
  const window = fakeWindow({ failedLooks: 1 });
  await assert.rejects(window.css(".side-foot button[aria-label=Settings]"), /no such element/);
  assert.equal(window.counts.clicks, 0);
});

test("a non-transient WebDriver error is not retried", async () => {
  assert.equal(typeof mod.clickReady, "function");
  const window = fakeWindow({ failedLooks: 10, failure: '{"error":"invalid selector"}' });
  await assert.rejects(
    mod.clickReady(window, ".side-foot button[aria-label=Settings]", { delay: 0 }),
    /invalid selector/,
  );
  assert.equal(window.counts.looks, 1, "a genuine failure must not be hidden by retries");
});

test("both modes establish their own settings after a reload", async () => {
  assert.equal(typeof mod.LIGHT_RELOAD_SCRIPT, "string",
    "the light pass must reset state left by an earlier dark pass");
  assert.match(mod.RELOAD_SCRIPT, /mode: 'dark'/);
  assert.match(mod.LIGHT_RELOAD_SCRIPT, /mode: 'light'/);
  assert.match(mod.LIGHT_RELOAD_SCRIPT, /__pkmDesktopAboutReloadPending/,
    "the reset also waits for a fresh document");
  const source = await readFile(join(root, "scripts/desktop_settings_about.mjs"), "utf8");
  assert.match(source, /mode === "dark" \? RELOAD_SCRIPT : LIGHT_RELOAD_SCRIPT/,
    "every pass reloads into its own settings before asserting the theme");
});

test("the desktop harness keeps its strict About assertions", async () => {
  const source = await readFile(join(root, "scripts/desktop_settings_about.mjs"), "utf8");
  assert.match(source, /waitForSettingsReady\(window\)[\s\S]*clickReady\(window/,
    "the harness waits for the fresh document before clicking Settings");
  for (const assertion of [
    "assert.equal(shown.href, SOURCE", "assert.equal(shown.target, \"_blank\"",
    "assert.match(shown.license, new RegExp(LICENSE)", "assert.equal(shown.tabIndex, 0",
    "assert.equal(shown.theme, mode", "assert.equal(shown.density, density",
  ]) {
    assert.ok(source.includes(assertion), `kept strict assertion: ${assertion}`);
  }
});

// PR #187, desktop-window: the Settings button shows before React's effects
// run, so the app's first save of its own settings could land between this
// script and the unload, and the next document started with the defaults.
test("the chosen mode survives the app saving its settings before the page unloads", () => {
  for (const [script, mode, density] of [[mod.LIGHT_RELOAD_SCRIPT, "light", "comfortable"], [mod.RELOAD_SCRIPT, "dark", "compact"]]) {
    const stored = new Map([["pkm-settings", JSON.stringify({ mode: "system", density: "compact", uiSize: 13 })]]);
    const localStorage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) };
    const unload = [];
    const window = { addEventListener: (type, run) => { assert.equal(type, "pagehide"); unload.push(run); } };
    const location = { reload() {
      localStorage.setItem("pkm-settings", JSON.stringify({ mode: "system", density: "compact", uiSize: 13 }));
      unload.forEach((run) => run());
    } };
    new Function("window", "localStorage", "location", script)(window, localStorage, location);
    assert.deepEqual(JSON.parse(stored.get("pkm-settings")), { mode, density, uiSize: 13 });
  }
});
