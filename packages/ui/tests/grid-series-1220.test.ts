import assert from "node:assert/strict";
import { test } from "node:test";
import { detectSeries } from "../src/grid-series.ts";

test("fill extends numeric, date, weekday and numbered-text series", () => {
  assert.equal(detectSeries(["2", "4"])?.(2), "6");
  assert.equal(detectSeries(["2026-12-31"])?.(1), "2027-01-01");
  assert.equal(detectSeries(["Friday"])?.(1), "Saturday");
  assert.equal(detectSeries(["Item 09"])?.(1), "Item 10");
});

test("a single number, gaps and irregular sequences repeat instead of extrapolating", () => {
  assert.equal(detectSeries(["7"]), null);
  assert.equal(detectSeries(["1", "", "3"]), null);
  assert.equal(detectSeries(["1", "3", "6"]), null);
});

test("fill extends the selected cells without changing the source", async () => {
  const { fillSeriesCells } = await import("../src/grid-series.ts");
  const rows = [["Item", "Qty"], ["Item 1", "2"], ["Item 2", "4"], ["", ""], ["", ""]];
  assert.deepEqual(fillSeriesCells(rows, { top: 1, left: 0, bottom: 2, right: 1 }, { row: 4, column: 1 }), [
    { at: { row: 3, column: 0 }, value: "Item 3" }, { at: { row: 4, column: 0 }, value: "Item 4" },
    { at: { row: 3, column: 1 }, value: "6" }, { at: { row: 4, column: 1 }, value: "8" },
  ]);
  assert.deepEqual(fillSeriesCells(rows, { top: 1, left: 1, bottom: 2, right: 1 }, { row: 6, column: 1 }).at(-1),
    { at: { row: 6, column: 1 }, value: "12" }, "a fill goes on past the last row, as in a spreadsheet");
  assert.equal(rows[3][0], "");
});

test("fill down copies the first selected row or the row above a single cell", async () => {
  const { fillDownCells } = await import("../src/grid-series.ts");
  const rows = [["Name", "Qty"], ["Pump", "2"], ["Valve", "4"], ["Desk", "9"]];
  assert.deepEqual(fillDownCells(rows, { top: 1, left: 0, bottom: 3, right: 1 }), [
    { at: { row: 2, column: 0 }, value: "Pump" }, { at: { row: 2, column: 1 }, value: "2" },
    { at: { row: 3, column: 0 }, value: "Pump" }, { at: { row: 3, column: 1 }, value: "2" },
  ]);
  assert.deepEqual(fillDownCells(rows, { top: 2, left: 1, bottom: 2, right: 1 }), [
    { at: { row: 2, column: 1 }, value: "2" },
  ]);
  assert.deepEqual(fillDownCells(rows, { top: 0, left: 0, bottom: 0, right: 0 }), []);
});

test("filling a formula in a CSV sheet shifts its references instead of counting them up", async () => {
  const { fillDownCells, fillSeriesCells } = await import("../src/grid-series.ts");
  const rows = [["A", "B", "Sum"], ["1", "2", "=A2+B2"], ["3", "4"], ["5", "6"]];
  const at = { top: 1, left: 2, bottom: 1, right: 2 };
  assert.deepEqual(fillSeriesCells(rows, at, { row: 3, column: 2 }, true).map(({ value }) => value), ["=A3+B3", "=A4+B4"]);
  assert.deepEqual(fillDownCells(rows, { ...at, bottom: 3 }, true).map(({ value }) => value), ["=A3+B3", "=A4+B4"]);
  assert.deepEqual(fillSeriesCells(rows, at, { row: 1, column: 3 }, true).map(({ value }) => value), ["=B2+C2"]);
});

test("a fill in a CSV sheet stores a pipe as it is; a Markdown table escapes it", async () => {
  const { fillSeriesCells } = await import("../src/grid-series.ts");
  const at = { top: 1, left: 0, bottom: 1, right: 0 };
  assert.equal(fillSeriesCells([["A"], ["x|y"]], at, { row: 2, column: 0 }, true)[0].value, "x|y");
  assert.equal(fillSeriesCells([["A"], ["x\\|y"]], at, { row: 2, column: 0 })[0].value, "x\\|y");
});
