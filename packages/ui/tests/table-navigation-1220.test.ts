import assert from "node:assert/strict";
import { test } from "node:test";
import { nextInNoteCell } from "../src/grid.ts";

const rows = [["Name", "Qty"], ["Pump", "6"], ["Valve", "8"]];

test("in-note Tab preserves the destination cell's existing text", () => {
  assert.deepEqual(nextInNoteCell(rows, { row: 1, column: 0 }, "Tab", false),
    { row: 1, column: 1, draft: "6", insertRow: false });
  assert.deepEqual(nextInNoteCell(rows, { row: 2, column: 0 }, "Tab", true),
    { row: 1, column: 1, draft: "6", insertRow: false });
});

test("in-note Enter moves down and requests a new row at the end", () => {
  assert.deepEqual(nextInNoteCell(rows, { row: 1, column: 1 }, "Enter", false),
    { row: 2, column: 1, draft: "8", insertRow: false });
  assert.deepEqual(nextInNoteCell(rows, { row: 2, column: 1 }, "Enter", false),
    { row: 3, column: 1, draft: "", insertRow: true });
  assert.equal(nextInNoteCell(rows, { row: 0, column: 0 }, "Tab", true), null);
});

test("Markdown formula guidance appears only for an equals-prefixed draft", async () => {
  const { needsCsvForFormula } = await import("../src/grid.ts");
  assert.equal(needsCsvForFormula("=SUM(A1:A2)"), true);
  assert.equal(needsCsvForFormula("=literal"), true);
  assert.equal(needsCsvForFormula("a=b"), false);
  assert.equal(needsCsvForFormula(""), false);
});

test("the workbook and Excel library load only when used", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/editor.tsx", import.meta.url), "utf8");
  assert.match(source, /lazy\(\(\) => import\("\.\/workbook-view"\)/);
  assert.doesNotMatch(source, /import\s+WorkbookView\s+from/);
  const workbook = await readFile(new URL("../src/workbook-view.tsx", import.meta.url), "utf8");
  assert.match(workbook, /await import\("\.\/grid-excel"\)/);
  assert.doesNotMatch(workbook, /import[^\n]*from "\.\/grid-excel"/);
});

test("table tabs follow a uniquely moved table and refuse ambiguous duplicates", async () => {
  const { tableTabIndex } = await import("../src/grid.ts");
  const tables = [{ start: 10, hash: "first" }, { start: 50, hash: "second" }];
  assert.equal(tableTabIndex(tables, { start: 50, hash: "second" }), 1);
  assert.equal(tableTabIndex(tables, { start: 40, hash: "second" }), 1);
  assert.equal(tableTabIndex(tables, { start: 50, hash: "old" }), 1);
  assert.equal(tableTabIndex([{ start: 10, hash: "same" }, { start: 50, hash: "same" }], { start: 30, hash: "same" }), -1);
  assert.equal(tableTabIndex(tables, { start: 80, hash: "gone" }), -1);
});

test("Tab in the last cell goes on into a new row", () => {
  const two = [["Part", "Qty"], ["Valve", "2"]];
  assert.deepEqual(nextInNoteCell(two, { row: 1, column: 1 }, "Tab", false), { row: 2, column: 0, draft: "", insertRow: true });
});
