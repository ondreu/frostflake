import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  calculate, columnValues, displayedOrder, emptyView, escapeCell, gridCommand, inRange, jumpEdge, jumpFocus,
  matches, moveFocus, normalizeRange, numeric, amount, CURRENCIES, onShownRows, parseTsv, pasteCells, rangeCells, rangeValues,
  shownRow, toTsv, unescapeCell, usedBounds, type Bounds,
} from "../src/grid-parity.ts";

const table = [
  ["Item", "Qty", "Price"],
  ["Řepa", "2", "2,5"],
  ["Desk", "10", "12"],
  ["Book", "1 200", "3"],
  ["Chair", "2", "2,5"],
];

const bounds: Bounds = { rows: table.length, columns: 3 };

test("a shift selection is a rectangle of real cells", () => {
  assert.deepEqual(normalizeRange({ row: 3, column: 2 }, { row: 1, column: 0 }),
    { top: 1, left: 0, bottom: 3, right: 2 });
  assert.deepEqual(rangeCells(normalizeRange({ row: 1, column: 1 }, { row: 2, column: 2 })), [
    { row: 1, column: 1 }, { row: 1, column: 2 }, { row: 2, column: 1 }, { row: 2, column: 2 },
  ]);
  assert.equal(inRange({ row: 2, column: 2 }, { top: 1, left: 1, bottom: 2, right: 2 }), true);
  assert.equal(inRange({ row: 0, column: 2 }, { top: 1, left: 1, bottom: 2, right: 2 }), false);
});

test("arrows move and clamp to the table, never past the header or last cell", () => {
  const mods = { shift: false };
  assert.deepEqual(moveFocus({ row: 0, column: 0 }, "ArrowLeft", mods, bounds), { row: 0, column: 0 });
  assert.deepEqual(moveFocus({ row: 0, column: 0 }, "ArrowUp", mods, bounds), { row: 0, column: 0 });
  assert.deepEqual(moveFocus({ row: 4, column: 2 }, "ArrowRight", mods, bounds), { row: 4, column: 2 });
  assert.deepEqual(moveFocus({ row: 1, column: 0 }, "ArrowDown", { ...mods, shift: true }, bounds), { row: 2, column: 0 });
});

test("Ctrl+arrows go by the filled cells, as in a spreadsheet, and never past the data", () => {
  const sheet = [["a", "b", "c"], ["1", "", "3"], ["2", "", ""], ["", "", ""], ["4", "", "5"]];
  const jump = (row: number, column: number, key: string) => { const to = jumpEdge(sheet, { row, column }, key)!; return [to.row, to.column]; };
  assert.deepEqual(jump(0, 0, "ArrowDown"), [2, 0], "the end of the filled cells");
  assert.deepEqual(jump(2, 0, "ArrowDown"), [4, 0], "over a gap to the next filled cell");
  assert.deepEqual(jump(0, 1, "ArrowDown"), [4, 1], "nothing ahead: the edge of the data");
  assert.deepEqual(jump(4, 0, "ArrowDown"), [4, 0], "already at the edge");
  assert.deepEqual(jump(4, 2, "ArrowUp"), [1, 2]);
  assert.deepEqual(jump(1, 0, "ArrowRight"), [1, 2]);
  assert.deepEqual(jump(0, 2, "ArrowLeft"), [0, 0]);
  assert.deepEqual(jump(30, 0, "ArrowDown"), [30, 0], "from an empty cell past the data it stays");
  assert.deepEqual(jump(30, 0, "ArrowUp"), [4, 0], "and comes back to the data");
  assert.equal(jumpEdge(sheet, { row: 0, column: 0 }, "Enter"), null);
  assert.deepEqual(jumpFocus("Home", bounds), { row: 0, column: 0 });
  assert.deepEqual(jumpFocus("End", bounds), { row: 4, column: 2 });
});

test("Tab, Shift+Tab, Enter and Shift+Enter step through cells", () => {
  assert.deepEqual(moveFocus({ row: 1, column: 0 }, "Tab", { shift: false }, bounds), { row: 1, column: 1 });
  assert.deepEqual(moveFocus({ row: 1, column: 1 }, "Tab", { shift: true }, bounds), { row: 1, column: 0 });
  assert.deepEqual(moveFocus({ row: 1, column: 1 }, "Enter", { shift: false }, bounds), { row: 2, column: 1 });
  assert.deepEqual(moveFocus({ row: 2, column: 1 }, "Enter", { shift: true }, bounds), { row: 1, column: 1 });
});

test("the grid claims undo and redo keys before the editor's keymap sees them", () => {
  assert.equal(gridCommand("z", { ctrl: true, meta: false, shift: false }), "undo");
  assert.equal(gridCommand("z", { ctrl: false, meta: true, shift: true }), "redo");
  assert.equal(gridCommand("y", { ctrl: true, meta: false, shift: false }), "redo");
  assert.equal(gridCommand("z", { ctrl: false, meta: false, shift: false }), null);
});

test("view sort is numeric-aware, stable and keeps row 1 on top", () => {
  const order = displayedOrder(table, { sort: { column: 1, direction: "ascending" }, filter: null });
  assert.deepEqual(order, [0, 1, 4, 2, 3], "numeric order: 2, 2, 10, 1 200");
});

test("view sort descending keeps equal values in their original order", () => {
  const order = displayedOrder(table, { sort: { column: 1, direction: "descending" }, filter: null });
  assert.deepEqual(order, [0, 3, 2, 1, 4]);
  assert.deepEqual(table[0], ["Item", "Qty", "Price"], "sorting the view never mutates the note rows");
});

test("view filter hides rows but leaves the note rows and header alone", () => {
  const view = { sort: null, filter: { column: 0, mode: "contains" as const, query: "e" } };
  assert.deepEqual(displayedOrder(table, view), [0, 1, 2]);
  assert.equal(matches("22", { mode: "greater", query: "10" }), true);
  assert.equal(matches("2,5", { mode: "less", query: "10" }), true);
  assert.equal(matches("Řepa", { mode: "equals", query: "řepa" }), true);
  assert.equal(matches("", { mode: "contains", query: "anything" }), false);
  assert.deepEqual(table[3], ["Book", "1 200", "3"], "the filtered-out row stays in the table");
});

test("a filter with no column chosen searches every column", () => {
  const view = { sort: null, filter: { column: -1, mode: "contains" as const, query: "2,5" } };
  assert.deepEqual(displayedOrder(table, view), [0, 1, 4], "the price column matches too");
});

test("filter and sort compose on the same view", () => {
  const view = {
    sort: { column: 2, direction: "ascending" as const },
    filter: { column: 1, mode: "greater" as const, query: "2" },
  };
  assert.deepEqual(displayedOrder(table, view), [0, 3, 2]);
  assert.deepEqual(displayedOrder(table, emptyView), [0, 1, 2, 3, 4]);
});

test("cells with spaces, commas and diacritics parse as numbers only when they are numbers", () => {
  assert.deepEqual(["$68.10", "-€2,5", "1 234,50 Kč", "15 %", "$1,234", "1,234.5", "3 apples", "$x"].map(amount), [68.1, -2.5, 1234.5, 0.15, 1234, 1234.5, null, null]);
  assert.equal(calculate(["$120.00", "$340.50"], "sum"), "460.5", "money is added up, as a formula does");
  assert.equal(numeric("1 200"), 1200);
  assert.equal(numeric("2,5"), 2.5);
  assert.equal(numeric("2\u00a0500"), 2500);
  assert.equal(numeric("-3"), -3);
  assert.equal(numeric("Řepa"), null);
  assert.equal(numeric(""), null);
  assert.equal(numeric("12abc"), null);
});

test("one-time calculations cover sum, average, count, min and max", () => {
  const values = columnValues(table, displayedOrder(table, emptyView), 1);
  assert.equal(calculate(values, "count"), "4");
  assert.equal(calculate(values, "sum"), "1214");
  assert.equal(calculate(values, "average"), "303.5");
  assert.equal(calculate(values, "min"), "2");
  assert.equal(calculate(values, "max"), "1200");
  assert.equal(calculate(["x", "", "y"], "sum"), "");
  assert.deepEqual(rangeValues(table, normalizeRange({ row: 1, column: 1 }, { row: 2, column: 2 })), ["2", "2,5", "10", "12"]);
});

test("paste and write escape literal pipes without doubling escapes", () => {
  assert.equal(escapeCell("a|b"), "a\\|b");
  assert.equal(escapeCell("a\\|b"), "a\\|b");
  assert.equal(unescapeCell("a\\|b"), "a|b");
  const pasted = parseTsv("a|b\tc\\|d\r\n1\t2");
  assert.deepEqual(pasted, [["a|b", "c\\|d"], ["1", "2"]]);
  const written = pasted[0].map(escapeCell);
  assert.deepEqual(written, ["a\\|b", "c\\|d"]);
  assert.deepEqual(written.map(unescapeCell), ["a|b", "c|d"]);
});

test("copy round-trips a rectangle through TSV, including quotes and tabs", () => {
  const copied = toTsv([["a|b", "say \"hi\""], ["one\ttwo", ""]]);
  assert.equal(copied, "a|b\t\"say \"\"hi\"\"\"\r\n\"one\ttwo\"\t");
  assert.deepEqual(parseTsv(copied), [["a|b", "say \"hi\""], ["one\ttwo", ""]]);
});

test("pasting a block past the right or bottom edge writes only cells that exist", () => {
  const cells = pasteCells(bounds, { row: 3, column: 2 }, [["x", "y"], ["", "z"], ["w"]]);
  assert.deepEqual(cells, [{ row: 3, column: 2 }]);
  assert.deepEqual(pasteCells(bounds, { row: 1, column: 0 }, [["a", "b"], ["c", "d"]]), [
    { row: 1, column: 0 }, { row: 1, column: 1 }, { row: 2, column: 0 }, { row: 2, column: 1 },
  ]);
});

test("keyboard range focus preserves its anchor while plain focus updates both endpoints", () => {
  const grid = readFileSync(new URL("../src/markdown-grid.tsx", import.meta.url), "utf8");
  assert.match(grid, /movingFocus.current = true;[\s\S]*?\.focus\(\);[\s\S]*?movingFocus.current = false;/);
  assert.match(grid, /onFocus=\{\(event\) => \{[\s\S]{0,200}!movingFocus\.current[\s\S]{0,300}setSelection\(cellSelection\(at\)\)/);
  assert.match(grid, /function extendTo[\s\S]*?active: current\.active, extent: next/);
});

test("a range paste starts at the selection's top-left cell", () => {
  const grid = readFileSync(new URL("../src/markdown-grid.tsx", import.meta.url), "utf8");
  assert.match(grid, /pasteCells\(target, \{ row: top, column: block\.left \}, tiled\)/);
  assert.match(grid, /block\.top \+ tiled\.length\)\), columns: bounds\.columns \}, block\.top\)/);
});

test("in a sorted or filtered view changes go to the rows shown and to no other", () => {
  const rows = [["Name", "Qty"], ["Seal", "2"], ["Desk", "10"], ["Book", "3"], ["Lamp", "20"]];
  const paste = (shown: string[][], top: number) => pasteCells({ rows: shown.length, columns: 2 }, { row: top, column: 1 }, [["X"], ["Y"], ["Z"]]);
  assert.deepEqual(onShownRows(rows, [0, 2, 4], 2, paste), [{ row: 2, column: 1 }, { row: 4, column: 1 }], "the hidden row 3 is left alone");
  assert.deepEqual(onShownRows(rows, [0, 4, 2, 3, 1], 2, paste).map((cell) => cell.row), [2, 3, 1], "as they stand in the view");
  assert.deepEqual(onShownRows(rows, [0, 2, 4], 3, paste), [], "nothing starts on a hidden row");
  assert.equal(shownRow([0, 4, 2], 2), 2);
  assert.equal(shownRow([0, 4, 2], 1), 2, "the next row shown");
  assert.equal(shownRow([0, 2], 3), 2, "or the last");
  assert.equal(shownRow([0], 3), 0);
});

test("sequential grid writes find the table at its position after its hash changes", () => {
  const editor = readFileSync(new URL("../src/rich-editor.tsx", import.meta.url), "utf8");
  const plan = editor.slice(editor.indexOf("planTable(unit: Unit"), editor.indexOf("mermaidEdit(", editor.indexOf("planTable(unit: Unit")));
  assert.match(plan, /this\.tableAt\(base\.units, unit\)/, "a range paste must not refuse its second cell");
});

test("the app reads the currencies that the formula engine reads", async () => {
  const { readFile } = await import("node:fs/promises");
  const engine = await readFile(new URL("../../../crates/pkm-formula/src/number.rs", import.meta.url), "utf8");
  const list = /pub const CURRENCIES[^=]*= \[([^\]]*)\]/.exec(engine)![1];
  assert.deepEqual(CURRENCIES, [...list.matchAll(/"([^"]+)"/g)].map(([, mark]) => mark));
});
