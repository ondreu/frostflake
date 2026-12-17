#!/usr/bin/env node
// Deterministic regression for the desktop-rest3 vault-name races.
// Run 50034285396 (job 154241679392) showed "NotesSecond": clear()+typed keys
// lost a race with a late React render of the controlled name field (default
// "Notes"). A first fix that set the value before the form mounted failed in
// run 50041700882: the app kept "Notes". The helper must re-apply until the
// app's own path hint proves React committed the name.
// Run: node --test scripts/desktop_server_setup_input.test.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const harness = join(root, "scripts/desktop_server_setup.mjs");
const helper = join(root, "scripts/desktop_input.mjs");
const NAME_SELECTOR = "form.welcome-card input:not([type])";

test("createVault sets the name deterministically and keeps the header assertion", () => {
  const source = readFileSync(harness, "utf8");
  const start = source.indexOf("async function createVault");
  const snippet = source.slice(start, source.indexOf("async function openRecent", start));
  assert.ok(snippet, "createVault must exist in the harness");
  assert.match(snippet, new RegExp(`setControlledInput\\(window, "${NAME_SELECTOR.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}", name\\)`));
  assert.match(snippet, /window\.until\("return document\.querySelector\('header \.subtitle'\)\?\.textContent === arguments\[0\]", name\)/);
  // clear()+typed keys is exactly the race that produced "NotesSecond".
  assert.doesNotMatch(snippet, new RegExp(`window\\.fill\\(\\s*"${NAME_SELECTOR.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
});

test("the helper waits for the app-rendered path, not just the DOM value", () => {
  assert.ok(existsSync(helper), "scripts/desktop_input.mjs must provide the deterministic fill helper");
  const source = readFileSync(helper, "utf8");
  assert.match(source, /window\.until\(SET_AND_SETTLED_SCRIPT, selector, value\)/);
  assert.match(source, /\.welcome-location/);
});

/** Minimal controlled input: an instance-level React value tracker over the
 *  real prototype property. A late render re-commits the state React saw. */
class InputBase {
  constructor(value) { this._domValue = value; }
}
class ControlledInput extends InputBase {
  constructor(value) {
    super(value);
    this.reactState = value;
    this.listeners = [];
    Object.defineProperty(this, "value", {
      get: () => this._domValue,
      set: (value) => { this._domValue = value; }, // React's tracker, not a state change
      configurable: true,
    });
  }
  addEventListener(type, listener) {
    if (type === "input") this.listeners.push(listener);
  }
  dispatchEvent(event) {
    // An input event before React attaches onChange leaves app state alone.
    if (event.type === "input" && this.listeners.length) {
      this.reactState = this._domValue;
      const state = this.reactState;
      queueMicrotask(() => { this._domValue = state; }); // late React commit
      for (const listener of this.listeners) listener(event);
    }
    return true;
  }
}
Object.defineProperty(ControlledInput.prototype, "value", {
  get() { return this._domValue; },
  set(value) { this._domValue = value; },
  configurable: true,
});
class FakeEvent {
  constructor(type, options) { this.type = type; this.bubbles = !!options?.bubbles; }
}
class FakeTextArea extends ControlledInput {}

function fakeWindow(getInput) {
  const document = {
    querySelector: (selector) => selector === NAME_SELECTOR ? getInput() : null,
    querySelectorAll: (selector) => selector === ".welcome-location"
      ? [{ textContent: `The vault will be the new folder /tmp/${getInput().reactState}.` }] : [],
  };
  let evaluations = 0;
  const evaluate = (script, ...args) => {
    evaluations++;
    return new Function(
      "document", "Event", "HTMLInputElement", "HTMLTextAreaElement",
      `return function () { ${script} };`,
    )(document, FakeEvent, ControlledInput, FakeTextArea)(...args);
  };
  return {
    run: evaluate,
    async until(script, ...args) {
      for (let attempt = 0; attempt < 10; attempt++) {
        const value = evaluate(script, ...args);
        if (value) return value;
        // The welcome form finishes mounting between the first two polls.
        if (attempt === 0) getInput().addEventListener("input", () => {});
        await new Promise((done) => setTimeout(done, 1));
      }
      throw new Error(`Timed out waiting for ${script}`);
    },
    get polls() { return evaluations; },
  };
}

test("clear plus typing appends to the default name (the reproduced CI failure)", async () => {
  const input = new ControlledInput("Notes");
  input.addEventListener("input", () => {});
  input.value = ""; // WebDriver clear: the DOM changes, React state still "Notes"
  queueMicrotask(() => { input._domValue = input.reactState; }); // pending render wins
  await Promise.resolve(); // the default is back before the first keystroke
  for (const character of "Second") {
    input.value += character;
    input.dispatchEvent(new FakeEvent("input", { bubbles: true }));
  }
  await Promise.resolve();
  assert.equal(input.value, "NotesSecond", "the old fill path produced the vault name seen in the CI log");
});

test("setControlledInput retries until the app path shows the full name", async () => {
  assert.ok(existsSync(helper), "scripts/desktop_input.mjs must provide the deterministic fill helper");
  const { setControlledInput } = await import("./desktop_input.mjs");
  const input = new ControlledInput("Notes");
  const window = fakeWindow(() => input);
  await setControlledInput(window, NAME_SELECTOR, "Second");
  await Promise.resolve();
  assert.ok(window.polls > 1, "the first set landed before React's listener and had to be retried");
  assert.equal(input.value, "Second", "the full name is committed, not appended to the default");
  assert.equal(input.reactState, "Second", "React state agrees with the DOM before Create vault is clicked");
});
