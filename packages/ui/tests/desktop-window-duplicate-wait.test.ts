import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import process from "node:process";

// Point DUP_HARNESS_SOURCE at a pre-fix checkout to prove this test goes RED.
const source = readFileSync(
  process.env.DUP_HARNESS_SOURCE ?? new URL("../../../scripts/desktop_window.mjs", import.meta.url),
  "utf8",
);
const start = source.indexOf("A second one with the same title");
const step = source.slice(start, start + 2200);

test("the duplicate-title step waits for the replacement dialog and its committed title", () => {
  assert.notEqual(start, -1, "the Objects scenario still contains the duplicate-title step");
  assert.match(step, /dialog\.new-object\[open\] input\[placeholder='Ada Example'\]/,
    "the second dialog must be open before its field is filled");
  assert.match(step, /\?\.value === 'Ada Example'/,
    "the typed title must reach the controlled input before Create is clicked");
  assert.match(step, /document\.querySelector\("dialog\.new-object \[role=alert\]"\)\?\.textContent/,
    "the unchanged refusal assertion is still present");
});
