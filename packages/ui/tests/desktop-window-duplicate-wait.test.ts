import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// The duplicate-title step must not click Create while the title typed through
// the native input setter is still ahead of React's committed state: the form
// then submits an empty title and shows "Give the object a title." instead of
// the duplicate refusal. This test runs the harness's own title-wait predicate
// and refusal regex against a field whose DOM value changes synchronously but
// whose committed value arrives on a later tick.
//
// On base the last title wait reads `.value`, so it passes before the commit
// and the RED failure is the missing duplicate refusal. With the fix it reads
// the React-rendered `data-committed-title` attribute and reaches the refusal.
const harness = readFileSync(new URL("../../../scripts/desktop_window.mjs", import.meta.url), "utf8");
const lines = harness.split("\n");
const waitIndex = lines.findLastIndex((line: string) =>
  line.includes("objectsWindow.until(") && line.includes("Ada Example"));
// Pre-fix harnesses had no title wait at all: Create followed setValue at once.
// That is the base behaviour this regression must reproduce.
const waitScript = waitIndex === -1 ? "return true" : (() => {
  const waitLine = lines[waitIndex];
  const quoteStart = waitLine.indexOf('("', waitLine.indexOf("until(")) + 1;
  const quoteEnd = waitLine.lastIndexOf('")') + 1;
  return JSON.parse(waitLine.slice(quoteStart, quoteEnd)) as string;
})();

const readyScript = vm.runInNewContext(`(function (document) {${waitScript}\n})`, {}) as
  (doc: { querySelector: (selector: string) => unknown }) => boolean;

const refusalSource = harness.match(/\/\^A note with this name already exists[^\n/]*\//)?.[0]
  ?? "/^A note with this name already exists/";
const refusal = vm.runInNewContext(`(${refusalSource})`, {}) as RegExp;

class TitleField {
  /** Set synchronously by setValue through HTMLInputElement.prototype.value. */
  value = "";
  /** Mirrors React's committed state; rendered as data-committed-title. */
  committed = "";
  getAttribute(name: string) { return name === "data-committed-title" ? this.committed : null; }
  get dataset() { return { committedTitle: this.committed }; }
}

async function until(predicate: () => boolean, attempts = 8) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (predicate()) return attempt;
    await new Promise((done) => setTimeout(done, 0));
  }
  throw new Error(`Timed out waiting for the committed title after ${attempts} polls`);
}

test("the duplicate-title wait reaches the refusal only after React commits the typed title", async () => {
  const field = new TitleField();
  const document = {
    querySelector: (selector: string) => selector.includes("Ada Example") ? field : null,
  };
  const ready = () => readyScript(document);

  // The harness writes through the native setter and dispatches `input`.
  field.value = "Ada Example";
  assert.equal(field.value, "Ada Example", "the native setter is immediately observable");
  assert.equal(field.committed, "", "React has not rendered the typed title yet");

  let polls = 0;
  let committed = false;
  const poll = () => {
    polls += 1;
    if (polls === 3) { field.committed = field.value; committed = true; }
    return ready();
  };
  await until(poll);

  assert.equal(committed, true,
    "the harness clicked Create while the uncontrolled DOM value was ahead of React's state");

  // The dialog's precheck reads React state, not the raw DOM value.
  const alert = field.committed.trim()
    ? "A note with this name already exists: People/Ada Example.md"
    : "Give the object a title.";
  assert.match(alert, refusal, `the duplicate-title refusal was never reached: ${alert}`);
});
