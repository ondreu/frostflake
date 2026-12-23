import assert from "node:assert/strict";
import { test } from "node:test";
import { cellEdge, gapAt, gapLine, landing } from "../src/drop-gap.ts";

const items = [{ start: 0, end: 20 }, { start: 30, end: 50 }, { start: 60, end: 100 }];

/** What a list is after its `from`th item becomes its `to`th, as the core moves rows and columns. */
function moved<T>(list: T[], from: number, to: number): T[] {
  const next = list.filter((_, index) => index !== from);
  next.splice(to, 0, list[from]);
  return next;
}

test("the item lands where the line was, moving down as well as up", () => {
  const list = ["a", "b", "c", "d"];
  for (let from = 0; from < 4; from += 1) for (let gap = 0; gap <= 4; gap += 1) {
    const to = landing(from, gap);
    const shown = [...list.slice(0, gap), "|", ...list.slice(gap)].filter((item) => item !== list[from]);
    const wanted = shown.map((item) => (item === "|" ? list[from] : item));
    assert.deepEqual(to === null ? list : moved(list, from, to), wanted, `from ${from}, gap ${gap}`);
  }
});

test("both halves around a gap are one drop position with one line", () => {
  // The lower half of the first item, the space between, and the upper half of the second.
  assert.deepEqual([12, 20, 25, 30, 38].map((at) => gapAt(items, at)), [1, 1, 1, 1, 1]);
  assert.equal(gapLine(items, 1), 25);
  assert.deepEqual([gapAt(items, -40), gapLine(items, 0)], [0, 0]);
  assert.deepEqual([gapAt(items, 900), gapLine(items, 3)], [3, 100]);
});

test("a table draws the line on one edge of one row or column", () => {
  assert.deepEqual([0, 1, 2].map((index) => cellEdge(index, 3, 1)), [null, "before", null]);
  assert.deepEqual([0, 1, 2].map((index) => cellEdge(index, 3, 3)), [null, null, "after"]);
});
