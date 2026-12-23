import assert from "node:assert/strict";
import { test } from "node:test";
import { cellSelection, fillTarget, onSelectionEdge, selectedCells, selectionRange, selectLine, totalPlan } from "../src/grid-selection.ts";

const used = { rows: 4, columns: 3 };
const start = cellSelection({ row: 1, column: 1 });

test("a column letter, a row number and the corner select; Shift extends and Ctrl adds", () => {
  const column = selectLine(start, "columns", 1, "new", used);
  assert.deepEqual(selectionRange(column, used), { top: 0, bottom: 3, left: 1, right: 1 });
  const wider = selectLine(column, "columns", 0, "extend", used);
  assert.deepEqual(selectionRange(wider, used), { top: 0, bottom: 3, left: 0, right: 1 });
  assert.equal(wider.active.column, 1, "the active cell stays");
  const row = selectLine(start, "rows", 2, "new", used);
  assert.deepEqual(selectionRange(row, used), { top: 2, bottom: 2, left: 0, right: 2 });
  const added = selectLine(column, "rows", 2, "add", used);
  assert.deepEqual(added.extra, [{ top: 0, bottom: 3, left: 1, right: 1 }]);
  assert.equal(selectedCells([...added.extra, selectionRange(added, used)]).length, 6, "the crossing counts once");
  assert.deepEqual(selectionRange(selectLine(start, "all", 0, "new", used), used), { top: 0, bottom: 3, left: 0, right: 2 });
});

test("a fill goes one way only, and the selection's edge is where a move starts", () => {
  const block = { top: 1, bottom: 2, left: 1, right: 1 };
  assert.deepEqual(fillTarget(block, { row: 6, column: 3 }), { row: 6, column: 1 });
  assert.deepEqual(fillTarget(block, { row: 3, column: 5 }), { row: 1, column: 5 });
  assert.deepEqual(fillTarget(block, { row: 0, column: 1 }), { row: 0, column: 1 });
  assert.equal(fillTarget(block, { row: 2, column: 1 }), null);
  const box = { width: 120, height: 32 };
  assert.equal(onSelectionEdge({ row: 1, column: 1 }, block, box, 60, 2), true);
  assert.equal(onSelectionEdge({ row: 1, column: 1 }, block, box, 60, 31), false, "an inner edge is not the selection's");
  assert.equal(onSelectionEdge({ row: 1, column: 2 }, block, box, 1, 1), false);
});

test("a total is offered an empty cell, never one of the numbers it adds", () => {
  const rows = [["Item", "Qty"], ["Pump", "2"], ["Fan", "3"], ["Desk", "10"], ["", ""]];
  const column = totalPlan(rows, cellSelection({ row: 2, column: 1 }));
  assert.deepEqual(column, { ranges: [{ top: 1, bottom: 3, left: 1, right: 1 }], offer: { row: 4, column: 1 } });
  const block = { active: { row: 1, column: 1 }, extent: { row: 2, column: 1 }, kind: "cells" as const, extra: [] };
  assert.deepEqual(totalPlan(rows, block).offer, { row: 4, column: 1 }, "it goes past filled cells below the block");
  const across = { ...block, active: { row: 1, column: 0 }, extent: { row: 1, column: 1 } };
  assert.deepEqual(totalPlan(rows, across).offer, { row: 1, column: 2 });
});
