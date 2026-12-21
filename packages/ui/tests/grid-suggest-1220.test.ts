import assert from "node:assert/strict";
import { test } from "node:test";
import * as grid from "../src/grid.ts";

const context = {
  paths: ["Projects/Kick-off.md", "Meetings/Weekly.md", "Notes/recipe.md"],
  tags: ["#ops", "#project", "#recipe"],
  columnValues: ["Pump", "Valve", "Pump"],
};

test("typing [[ suggests notes and picking replaces the partial link", () => {
  const suggest = (grid as unknown as {
    suggestGrid?: (value: string, caret: number, ctx: typeof context, forced?: boolean) => {
      label: string; insert: string; from: number; to: number;
    }[];
  }).suggestGrid;
  assert.equal(typeof suggest, "function", "the grid exposes a pure suggestion model");
  const items = suggest!("x [[Me", 6, context, false);
  assert.equal(items[0]?.label, "Weekly", "a note matches its path");
  assert.deepEqual(items[0] && { from: items[0].from, to: items[0].to, insert: items[0].insert },
    { from: 2, to: 6, insert: "[[Meetings/Weekly]]" });
  const picked = (grid as unknown as {
    acceptSuggestion?: (value: string, item: { insert: string; from: number; to: number; caret?: number }) => string;
  }).acceptSuggestion;
  assert.equal(typeof picked, "function", "the model applies a picked suggestion");
  assert.equal(picked!("x [[Me", items[0]!), "x [[Meetings/Weekly]]");
});

test("typing # suggests vault tags and the column suggests used values", () => {
  const suggest = (grid as unknown as {
    suggestGrid: (value: string, caret: number, ctx: typeof context, forced?: boolean) => {
      label: string; insert: string; from: number; to: number; commits?: boolean;
    }[];
  }).suggestGrid;
  const tags = suggest("#op", 3, context, false);
  assert.deepEqual(tags.map((item) => item.insert), ["#ops "]);
  assert.deepEqual(tags[0] && { from: tags[0].from, to: tags[0].to }, { from: 0, to: 3 });
  const values = suggest("Pu", 2, context, false);
  assert.deepEqual(values.map((item) => item.label), ["Pump"], "duplicate column values collapse");
  assert.equal(values[0]?.commits, true, "picking a used value commits the cell");
  const forced = suggest("", 0, context, true);
  assert.deepEqual(forced.map((item) => item.label), ["Pump", "Valve"], "Alt+Down lists the whole column");
  assert.equal(suggest("=SUM(", 5, context, false).length, 0, "formula text is not a column value");
});

test("the Markdown grid shows empty spreadsheet cells beyond the used range only in the flat view", () => {
  const shape = (grid as unknown as {
    gridDisplayShape?: (rows: string[][], viewActive: boolean) => { rows: number; columns: number };
  }).gridDisplayShape;
  assert.equal(typeof shape, "function", "display shape is a pure part of the grid model");
  assert.deepEqual(shape!([["A", "B"], ["1", "2"]], false), { rows: 30, columns: 8 });
  assert.deepEqual(shape!([["A", "B"], ["1", "2"]], true), { rows: 2, columns: 2 });
  assert.deepEqual(shape!([], false), { rows: 30, columns: 8 });
});

test("the workbook expands Markdown tables through the atomic byte plan", async () => {
  const { readFile } = await import("node:fs/promises");
  const parts = await readFile(new URL("../src/workbook-view.tsx", import.meta.url), "utf8");
  assert.match(parts, /planExpandedTable\(source,/, "growth uses the pure atomic planner");
  assert.match(parts, /function writeCells/, "grid edits route through the expansion wrapper");
  const grid = await readFile(new URL("../src/markdown-grid.tsx", import.meta.url), "utf8");
  assert.match(grid, /suggestGrid\(value, caret/, "the cell bar shows suggestions");
});

test("the flat grid always keeps a margin past the furthest cell reached and grows near the scroll edge", () => {
  const rows = [["A", "B"], ["1", "2"]];
  assert.deepEqual(grid.gridDisplayShape(rows, false, { row: 29, column: 7 }), { rows: 42, columns: 14 },
    "moving to the last shown cell shows more rows and columns past it");
  assert.deepEqual(grid.gridDisplayShape(rows, false, { row: 5000, column: 500 }), { rows: 2000, columns: 128 },
    "the growth limits only guard the size");
  const shape = { rows: 30, columns: 8 };
  const far = { top: 0, left: 0, height: 600, width: 900, scrollHeight: 2000, scrollWidth: 3000 };
  assert.deepEqual(grid.reachAfterScroll({ row: 0, column: 0 }, shape, far), { row: 0, column: 0 }, "no growth away from the edges");
  const atEdge = { top: 1400, left: 2100, height: 600, width: 900, scrollHeight: 2000, scrollWidth: 3000 };
  const reach = grid.reachAfterScroll({ row: 0, column: 0 }, shape, atEdge);
  assert.deepEqual(grid.gridDisplayShape(rows, false, reach), { rows: 80, columns: 18 }, "a scroll at the edge adds a step of rows and columns");
});

test("the grid viewport fits whole and partial columns using their actual widths", () => {
  assert.equal(grid.gridViewportColumns(0, {}), 0);
  assert.equal(grid.gridViewportColumns(960, {}), 9, "an exact fit still leaves room to scroll");
  assert.equal(grid.gridViewportColumns(1240, {}), 11);
  assert.equal(grid.gridViewportColumns(1240, { 0: 400, 4: 80 }), 9);
  assert.equal(grid.gridViewportColumns(100_000, {}), 128);
  assert.equal(grid.gridViewportRows(1200, 40), 31);
  assert.equal(grid.gridViewportRows(100_000, 28), 2000);
});
