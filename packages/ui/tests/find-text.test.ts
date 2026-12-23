import assert from "node:assert/strict";
import { test } from "node:test";
import { findText, pieceAt } from "../src/find-text.ts";

test("finds without regard to capitals, one match after another", () => {
  assert.deepEqual(findText("Plan, plan\u00a0B, PLAN", "plan"), [{ from: 0, to: 4 }, { from: 6, to: 10 }, { from: 14, to: 18 }]);
  assert.deepEqual(findText("plan\u00a0b", "Plan B"), [{ from: 0, to: 6 }]);
  assert.deepEqual(findText("aaaa", "aa"), [{ from: 0, to: 2 }, { from: 2, to: 4 }]);
  // A capital that grows when it is made small must not shift what follows.
  assert.deepEqual(findText("İİ x", "X"), [{ from: 3, to: 4 }]);
  assert.deepEqual(findText("ŘEKA", "řek"), [{ from: 0, to: 3 }]);
});

test("nothing is found for nothing", () => {
  assert.deepEqual(findText("a  b", " "), []);
  assert.deepEqual(findText("abc", ""), []);
});

test("a place belongs to the piece it is in, and an end to the piece before it", () => {
  const starts = [0, 4, 9];
  assert.deepEqual(pieceAt(starts, 4), { piece: 1, offset: 0 });
  assert.deepEqual(pieceAt(starts, 4, true), { piece: 0, offset: 4 });
  assert.deepEqual(pieceAt(starts, 11), { piece: 2, offset: 2 });
});
