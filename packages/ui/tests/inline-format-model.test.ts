import assert from "node:assert/strict";
import { test } from "node:test";
import { codeSpanAt, expandToCodeSpans, planMark } from "../src/inline-format-model.ts";

// "ab code cd": characters 3..6 are code.
const keys = ["", "", "", "code", "code", "code", "code", "", "", ""];

test("a selection inside a code span grows to the whole span", () => {
  assert.deepEqual(expandToCodeSpans(keys, 4, 6), { from: 3, to: 7 });
});

test("a selection that overlaps one edge grows over the span only", () => {
  assert.deepEqual(expandToCodeSpans(keys, 1, 5), { from: 1, to: 7 });
  assert.deepEqual(expandToCodeSpans(keys, 5, 9), { from: 3, to: 9 });
});

test("a selection outside any span is unchanged", () => {
  assert.deepEqual(expandToCodeSpans(keys, 0, 2), { from: 0, to: 2 });
});

test("bold on part of code applies to the whole span", () => {
  assert.deepEqual(planMark(keys, "strong", 4, 6), { kind: "range", from: 3, to: 7 });
});

test("code at a caret inside a span removes the whole span; elsewhere it stores a mark", () => {
  assert.deepEqual(planMark(keys, "code", 5, 5), { kind: "range", from: 3, to: 7 });
  assert.deepEqual(planMark(keys, "code", 1, 1), { kind: "stored" });
  assert.deepEqual(planMark(keys, "strong", 5, 5), { kind: "stored" });
});

test("codeSpanAt finds a span from inside or either edge", () => {
  assert.deepEqual(codeSpanAt(keys, 3), { from: 3, to: 7 });
  assert.deepEqual(codeSpanAt(keys, 7), { from: 3, to: 7 });
  assert.equal(codeSpanAt(keys, 1), null);
});

test("two adjacent spans with different mark keys are still one code run", () => {
  const mixed = ["code", "code+strong", "code+strong", ""];
  assert.deepEqual(expandToCodeSpans(mixed, 1, 2), { from: 0, to: 3 });
});
