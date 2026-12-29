import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

// The New object form is gone: picking the same type twice now makes a second
// note with a unique title. The desktop harness must wait for that note's
// durable header instead of for a duplicate-title alert in a form it no
// longer has. This test executes the harness's own wait predicate against a
// DOM stand-in whose header arrives on a later tick.
const harness = readFileSync(new URL("../../../scripts/desktop_window.mjs", import.meta.url), "utf8");
const lines = harness.split("\n");
const second = harness.match(/const second = "([^"]+)"/)?.[1];
assert.equal(second, "People/Untitled person 2.md", "the second pick names a unique note");

const secondLine = lines.findIndex((line: string) => line.includes("const second ="));
const waitIndex = lines.findIndex((line: string, index: number) =>
  index > secondLine && line.includes("objectsWindow.until(") && line.includes(".note-header[data-path="));
assert.ok(waitIndex >= 0, "the harness waits for the second note's header");
const waitLine = lines[waitIndex]!;
const tick = waitLine.indexOf("`");
const predicate = waitLine.slice(tick + 1, waitLine.lastIndexOf("`"))
  .replaceAll("${second}", second);
const readyScript = vm.runInNewContext(`(function (document) {${predicate}\n})`, {}) as
  (doc: { querySelector: (selector: string) => unknown }) => boolean;

async function until(predicateFn: () => boolean, attempts = 8) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (predicateFn()) return attempt;
    await new Promise((done) => setTimeout(done, 0));
  }
  throw new Error("the second note header never arrived");
}

test("the second type pick waits for a unique note path, not a form refusal", async () => {
  assert.ok(!harness.includes("dialog.new-object input"),
    "the desktop scenario no longer fills a New object form");
  assert.ok(!harness.includes("A note with this name already exists"),
    "a second pick makes a unique note instead of a duplicate-title alert");
  assert.ok(harness.includes("window.getSelection()?.toString()"),
    "the created note's title is checked as selected for rename");

  let polls = 0;
  const document = {
    querySelector: (selector: string) =>
      selector.includes(second) && polls >= 3 ? { dataset: { path: second } } : null,
  };
  const waited = await until(() => { polls += 1; return readyScript(document); });
  assert.equal(waited, 3, "the wait follows the note header arriving after the pick");
  assert.equal(polls, 3);
});
