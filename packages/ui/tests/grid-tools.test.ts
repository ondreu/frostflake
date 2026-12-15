import assert from "node:assert/strict";
import { test } from "node:test";
import { filteredRowIndices, inPlaceCellEditable, inferColumnType, sortedViewIndices } from "../src/grid-tools.ts";

const rows = [
  ["Name", "Score"],
  ["Bo", "3"],
  ["Ana", "10"],
  ["Cy", "1"],
  ["", ""],
];

test("the filter keeps original row indices so edits keep their address", () => {
  assert.deepEqual(filteredRowIndices(rows, ""), [0, 1, 2, 3, 4]);
  assert.deepEqual(filteredRowIndices(rows, "an"), [2]);
  assert.deepEqual(filteredRowIndices(rows, "  "), [0, 1, 2, 3, 4]);
});

test("the view sort is numeric, keeps the header first and does not reorder stored rows", () => {
  assert.deepEqual(sortedViewIndices(rows, filteredRowIndices(rows, ""), 1, false), [0, 3, 1, 2, 4]);
  assert.deepEqual(sortedViewIndices(rows, filteredRowIndices(rows, ""), 1, true), [0, 2, 1, 3, 4]);
  assert.deepEqual(sortedViewIndices(rows, [0, 1, 2], 0, false), [0, 2, 1]);
  const saved = structuredClone(rows);
  sortedViewIndices(rows, [0, 1, 2, 3], 1, false);
  assert.deepEqual(rows, saved);
});

test("in-place editing marks the cell itself, never a replacement input", () => {
  assert.equal(inPlaceCellEditable(true, true).contentEditable, true);
  assert.equal(inPlaceCellEditable(true, true).role, "textbox");
  assert.equal(inPlaceCellEditable(true, false).contentEditable, undefined);
  assert.equal(inPlaceCellEditable(false, true).contentEditable, undefined);
});

test("the column type is a display hint inferred from stored text", () => {
  assert.equal(inferColumnType(rows, 1), "number");
  assert.equal(inferColumnType(rows, 0), "text");
  assert.equal(inferColumnType([["x"], ["=SUM(A1:A2)"]], 0), "formula");
  assert.equal(inferColumnType([["date"], ["2026-12-14"]], 0), "date");
});
