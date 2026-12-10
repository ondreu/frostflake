// #12: ordered-list numbers are computed for display; note bytes are untouched.
import assert from "node:assert/strict";
import test from "node:test";
import { displayMarkers, type Unit } from "../src/units.ts";

function item(level: number, ordered = true, kind: Unit["kind"] = "list_item"): Unit {
  return {
    kind, start: 0, end: 0, content_start: 0, content_end: 0,
    level, ordered, task: null, hash: "", inline: [], cells: [], aligns: [],
  };
}
function paragraph(): Unit {
  return {
    kind: "paragraph", start: 0, end: 0, content_start: 0, content_end: 0,
    level: 0, ordered: false, task: null, hash: "", inline: [], cells: [], aligns: [],
  };
}

test("ordered items typed as 1. on every line number 1. 2. 3.", () => {
  const units = [item(0), item(0), item(0)];
  assert.deepEqual(displayMarkers(units, ["1.", "1.", "1."]), ["1.", "2.", "3."]);
});

test("a list starting at 5 continues 5. 6. 7.", () => {
  const units = [item(0), item(0), item(0)];
  assert.deepEqual(displayMarkers(units, ["5.", "1.", "1."]), ["5.", "6.", "7."]);
});

test("nested lists keep one counter per level", () => {
  const units = [item(0), item(4), item(4), item(0)];
  assert.deepEqual(displayMarkers(units, ["1.", "1.", "1.", "1."]), ["1.", "1.", "2.", "2."]);
});

test("the raw punctuation style is kept", () => {
  const units = [item(0), item(0)];
  assert.deepEqual(displayMarkers(units, ["3)", "1)"]), ["3)", "4)"]);
});

test("a paragraph breaks the list; a list paragraph continues it", () => {
  assert.deepEqual(
    displayMarkers([item(0), paragraph(), item(0)], ["1.", "", "1."]),
    ["1.", "", "1."],
  );
  assert.deepEqual(
    displayMarkers([item(0), item(0, true, "list_paragraph"), item(0)], ["1.", "", "1."]),
    ["1.", "", "2."],
  );
});

test("unordered items keep the bullet", () => {
  assert.deepEqual(displayMarkers([item(0, false), item(0, false)], ["-", "*"]), ["•", "•"]);
});
