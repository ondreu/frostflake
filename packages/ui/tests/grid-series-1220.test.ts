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

test("fill extends the selected cells without changing the source or exceeding the table", async () => {
  const { fillSeriesCells } = await import("../src/grid-series.ts");
  const rows = [["Item", "Qty"], ["Item 1", "2"], ["Item 2", "4"], ["", ""], ["", ""]];
  assert.deepEqual(fillSeriesCells(rows, { top: 1, left: 0, bottom: 2, right: 1 }, { row: 4, column: 1 }), [
    { at: { row: 3, column: 0 }, value: "Item 3" }, { at: { row: 4, column: 0 }, value: "Item 4" },
    { at: { row: 3, column: 1 }, value: "6" }, { at: { row: 4, column: 1 }, value: "8" },
  ]);
  assert.deepEqual(fillSeriesCells(rows, { top: 1, left: 0, bottom: 2, right: 1 }, { row: 8, column: 1 }), []);
  assert.equal(rows[3][0], "");
});
