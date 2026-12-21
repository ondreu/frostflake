import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as grid from "../src/grid.ts";
import * as parity from "../src/grid-parity.ts";

const src = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");

test("a long cell opens in the pop-out editor and stays one Markdown line", () => {
  assert.equal(typeof (grid as Record<string, unknown>).isLongCell, "function", "isLongCell helper missing");
  const isLongCell = (grid as unknown as { isLongCell: (value: string, limit?: number) => boolean }).isLongCell;
  assert.equal(isLongCell("short"), false);
  assert.equal(isLongCell("x".repeat(80)), true);
  assert.equal(isLongCell("line one\nline two"), true, "a pasted line break counts as long");
  const flatten = (grid as unknown as { flattenCellText: (value: string) => string }).flattenCellText;
  assert.equal(typeof flatten, "function", "flattenCellText helper missing");
  assert.equal(flatten("one\r\ntwo"), "one two");
  assert.equal(flatten("  one \n two  "), "  one two  ");
  const rows = (grid as unknown as { popoutEditorRows: (value: string) => number }).popoutEditorRows;
  assert.equal(typeof rows, "function", "popoutEditorRows helper missing");
  assert.ok(rows("short") >= 3);
  assert.ok(rows("x".repeat(400)) >= 6);
  const markdownGrid = src("markdown-grid.tsx");
  assert.match(markdownGrid, /grid-popout/, "the grid renders the pop-out editor");
  assert.match(markdownGrid, /isLongCell\(/, "opening a long cell goes to the pop-out editor");
});

test("the plugin's MIT licence stays on the conditional-formatting module", () => {
  const conditional = src("grid-conditional.ts");
  assert.match(conditional, /MIT License/);
  assert.match(conditional, /Copyright \(c\) 2026 ondreu/);
  assert.match(conditional, /markdown-spreadsheets/);
});

test("a %%cf comment parses into a range and formats the note in plain Markdown", () => {
  const formatRule = (parity as Record<string, unknown>).formatConditionalRule as
    ((rule: Record<string, unknown>) => string) | undefined;
  assert.equal(typeof formatRule, "function", "formatConditionalRule missing");
  assert.equal(
    formatRule!({ r1: 1, c1: 5, r2: 8, c2: 5, op: ">", value: "1000", format: "bold" }),
    "%%cf F2:F9 > 1000 bold%%",
  );
  assert.equal(
    formatRule!({ r1: 2, c1: 2, r2: 2, c2: 2, op: "contains", value: "open", format: "highlight" }),
    "%%cf C3 contains open highlight%%",
  );
  const parseRule = (parity as Record<string, unknown>).parseConditionalRule as
    ((body: string) => Record<string, unknown> | null) | undefined;
  assert.equal(typeof parseRule, "function", "parseConditionalRule missing");
  assert.deepEqual(parseRule!("cf F2:F9 > 1000 bold"), {
    range: { r1: 1, c1: 5, r2: 8, c2: 5 }, op: ">", value: "1000", format: "bold",
  });
  assert.equal(parseRule!("cf F2:F9 > bold"), null);
  assert.equal(parseRule!("cf nope > 1 bold"), null);
  assert.equal(parseRule!("cf A1 > 1 purple"), null);
  assert.equal(parseRule!("not a rule"), null);
});

test("applying a numeric rule bolds matching cells, leaves text alone, and is idempotent", () => {
  const apply = (parity as Record<string, unknown>).applyConditionalFormatting as
    ((rows: string[][]) => { rows: string[][]; changed: { row: number; column: number }[] }) | undefined;
  assert.equal(typeof apply, "function", "applyConditionalFormatting missing");
  const rows = [
    ["Total %%cf A2:A4 > 1000 bold%%"],
    ["900"],
    ["1200"],
    ["**done**"],
  ];
  const once = apply!(rows);
  assert.equal(once.rows[1][0], "900");
  assert.equal(once.rows[2][0], "**1200**");
  assert.equal(once.rows[3][0], "**done**", "a numeric rule must not strip a manually bolded text cell");
  assert.equal(once.rows[0][0], "Total %%cf A2:A4 > 1000 bold%%", "the rule comment stays in the note");
  assert.deepEqual(once.changed, [{ row: 2, column: 0 }]);
  const twice = apply!(once.rows);
  assert.deepEqual(twice.rows, once.rows, "the pass is idempotent");
  assert.deepEqual(twice.changed, []);

  const lowered = once.rows.map((row) => row.map((cell) => cell.replace("**1200**", "500")));
  const after = apply!(lowered);
  assert.equal(after.rows[2][0], "500", "a cell that no longer matches loses the rule's mark");
});

test("text rules compare case-insensitively and support italic, strike, code and highlight", () => {
  const apply = (parity as Record<string, unknown>).applyConditionalFormatting as
    ((rows: string[][]) => { rows: string[][]; changed: { row: number; column: number }[] }) | undefined;
  assert.equal(typeof apply, "function", "applyConditionalFormatting missing");
  const rows = [
    ["State", "Note %%cf B2 contains OPEN highlight%%"],
    ["1", "is open"],
    ["2", "closed"],
  ];
  const result = apply!(rows);
  assert.equal(result.rows[1][1], "==is open==");
  assert.equal(result.rows[2][1], "closed");
  const equal = apply!([["x %%cf A2 = yes strike%%"], ["YES"], ["no"]]);
  assert.equal(equal.rows[1][0], "~~YES~~");
  assert.equal(equal.rows[2][0], "no");
  const code = apply!([["x %%cf A2 >= 1 code%%"], ["2"]]);
  assert.equal(code.rows[1][0], "`2`");
  const italic = apply!([["x %%cf A2 < 0 italic%%"], ["-1"]]);
  assert.equal(italic.rows[1][0], "*-1*");
});

test("the rule lives in the first cell of its range and can be read back from rows", () => {
  const rules = (parity as Record<string, unknown>).conditionalRules as
    ((rows: string[][]) => Record<string, unknown>[]) | undefined;
  assert.equal(typeof rules, "function", "conditionalRules missing");
  const found = rules!([
    ["H %%cf B2:B3 >= 10 bold%%"],
    ["1", "12"],
    ["2", "3"],
  ]);
  assert.equal(found.length, 1);
  assert.deepEqual(found[0], {
    r1: 1, c1: 1, r2: 2, c2: 1, op: ">=", value: "10", format: "bold", row: 0, col: 0,
  });
});
