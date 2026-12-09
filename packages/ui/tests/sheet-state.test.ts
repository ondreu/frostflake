import assert from "node:assert/strict";
import { test } from "node:test";
import { nextSheet, prevSheet, SWIPE_THRESHOLD, sheetRows, stepSheet, tapSheet } from "../src/sheet-state.ts";

test("next and prev step one state and stop at the ends", () => {
  assert.equal(nextSheet("compact"), "half");
  assert.equal(nextSheet("half"), "full");
  assert.equal(nextSheet("full"), "full");
  assert.equal(prevSheet("full"), "half");
  assert.equal(prevSheet("half"), "compact");
  assert.equal(prevSheet("compact"), "compact");
});

test("a swipe up opens, a swipe down closes, one step each", () => {
  assert.equal(stepSheet("compact", -SWIPE_THRESHOLD), "half");
  assert.equal(stepSheet("half", -200), "full");
  assert.equal(stepSheet("full", -200), "full");
  assert.equal(stepSheet("full", SWIPE_THRESHOLD), "half");
  assert.equal(stepSheet("half", 500), "compact");
  assert.equal(stepSheet("compact", 500), "compact");
});

test("a drag below the threshold, or a bad number, changes nothing", () => {
  assert.equal(stepSheet("half", -(SWIPE_THRESHOLD - 1)), "half");
  assert.equal(stepSheet("half", SWIPE_THRESHOLD - 1), "half");
  assert.equal(stepSheet("half", 0), "half");
  assert.equal(stepSheet("half", Number.NaN), "half");
  assert.equal(stepSheet("compact", -30, 40), "compact");
  assert.equal(stepSheet("compact", -40, 40), "half");
});

test("the handle opens step by step and closes from full", () => {
  assert.equal(tapSheet("compact"), "half");
  assert.equal(tapSheet("half"), "full");
  assert.equal(tapSheet("full"), "compact");
});

test("rows: compact one, half two, full every tool in one grid", () => {
  const rows = [["b", "i"], ["h", "q"], ["x"]];
  assert.deepEqual(sheetRows("compact", rows), [["b", "i"]]);
  assert.deepEqual(sheetRows("half", rows), [["b", "i"], ["h", "q"]]);
  assert.deepEqual(sheetRows("full", rows), [["b", "i", "h", "q", "x"]]);
  assert.deepEqual(sheetRows("half", [["a"]]), [["a"]]);
});
