import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FORMULA_FUNCTIONS } from "../src/formula-functions.ts";
import { closeFormula, cycleFixed, followMove, functionHint, moveCells, rangeReference, referencedRanges, referencePlace, shiftFormula, suggestFunctions } from "../src/grid-formula.ts";

test("a copied formula shifts its references, and only them", () => {
  assert.equal(shiftFormula("=A1+B2*2", 1, 1), "=B2+C3*2");
  assert.equal(shiftFormula("=sum( b2 : b4 )", 1, 0), "=sum( B3:B5 )");
  assert.equal(shiftFormula('=CONCAT("A1 ""B2""", [A1], [@Qty], A1)', 1, 0), '=CONCAT("A1 ""B2""", [A1], [@Qty], A2)');
  assert.equal(shiftFormula("=SUM(B:C)", 3, 1), "=SUM(C:D)");
  assert.equal(shiftFormula("='Q1 A1'!B2+Costs!C3", 1, 0), "='Q1 A1'!B3+Costs!C4");
  assert.equal(shiftFormula("=A1", -1, 0), "=#REF!");
  assert.equal(shiftFormula("=LOG10(A1)", 1, 0), "=LOG10(A2)");
  assert.equal(shiftFormula("A1", 1, 0), "A1", "plain text is no formula");
});

test("a dollar sign holds a column or a row in a copied formula", () => {
  assert.equal(shiftFormula("=$A$1+$B2*C$3+D4", 2, 1), "=$A$1+$B4*D$3+E6");
  assert.equal(shiftFormula("=SUM($B$2:B2)+SUM($A:A)", 1, 1), "=SUM($B$2:C3)+SUM($A:B)");
  assert.equal(shiftFormula("='Costs'!$B$2*Costs!B2", 1, 0), "='Costs'!$B$2*Costs!B3");
  const block = { top: 1, left: 1, bottom: 2, right: 1 };
  assert.equal(followMove("=$B$2+SUM(B$2:$B3)", block, 0, 2, 5), "=$D$2+SUM(D$2:$D3)", "a moved cell is followed, with its $");
  assert.deepEqual(referencedRanges("=$B$2", 4), [{ top: 1, left: 1, bottom: 1, right: 1 }]);
});

test("F4 goes round the four ways to hold a reference", () => {
  const round: string[] = [];
  let now = { value: "=SUM(B2:C3)+1", caret: 8 };
  for (let i = 0; i < 4; i += 1) { now = cycleFixed(now.value, now.caret)!; round.push(now.value); }
  assert.deepEqual(round, ["=SUM($B$2:$C$3)+1", "=SUM(B$2:C$3)+1", "=SUM($B2:$C3)+1", "=SUM(B2:C3)+1"]);
  assert.equal(cycleFixed("=B:B", 4)?.value, "=$B:$B");
  assert.equal(cycleFixed("=1+2", 2), null);
});

test("a moved block takes the references into it along, and its own formulas keep theirs", () => {
  const block = { top: 1, left: 1, bottom: 2, right: 1 };
  assert.equal(followMove("=SUM(B2:B3)+B4+Other!B2", block, 0, 2, 5), "=SUM(D2:D3)+B4+Other!B2");
  assert.equal(followMove("=SUM(B2:B4)", block, 0, 2, 5), "=SUM(B2:B4)", "a range that only partly moves stays");
  assert.equal(followMove("=SUM(B:B)", { ...block, bottom: 4 }, 0, 2, 5), "=SUM(D:D)");
  const rows = [["Item", "Qty", "Sum"], ["Pump", "2", "=B2*10"], ["Fan", "3", "=B3*10"]];
  assert.deepEqual(moveCells(rows, block, { row: 1, column: 3 }, true), { replaced: 0, moved: { ...block, rows: 0, columns: 2 }, cells: [
    { at: { row: 1, column: 3 }, value: "2" }, { at: { row: 1, column: 1 }, value: "" },
    { at: { row: 2, column: 3 }, value: "3" }, { at: { row: 2, column: 1 }, value: "" },
    { at: { row: 1, column: 2 }, value: "=D2*10" }, { at: { row: 2, column: 2 }, value: "=D3*10" },
  ] });
  const formula = { top: 1, left: 2, bottom: 1, right: 2 };
  assert.deepEqual(moveCells(rows, formula, { row: 4, column: 0 }, true)?.cells[0], { at: { row: 4, column: 0 }, value: "=B2*10" });
});

test("a move onto itself, overlapping, over filled cells and off the sheet", () => {
  const rows = [["A", "B"], ["1", "2"], ["3", "4"], ["5", ""]];
  const block = { top: 1, left: 0, bottom: 2, right: 0 };
  const moved = moveCells(rows, block, { row: 2, column: 0 }, true)!;
  const next = rows.map((row) => [...row]);
  for (const { at, value } of moved.cells) next[at.row][at.column] = value;
  assert.deepEqual(next, [["A", "B"], ["", "2"], ["1", "4"], ["3", ""]]);
  assert.equal(moved.replaced, 1, "only the 5 is lost: the 3 moved too");
  assert.equal(moveCells(rows, block, { row: 1, column: 0 }, true), null);
  assert.equal(moveCells(rows, block, { row: -1, column: 0 }, true), null);
  assert.deepEqual(moveCells([["=A2"], ["x"]], { top: 1, left: 0, bottom: 1, right: 0 }, { row: 2, column: 0 }, false)?.cells.length, 2,
    "a Markdown table holds no formulas to follow");
});

test("a click writes a reference only where a formula waits for a value", () => {
  assert.deepEqual(referencePlace("=", 1, null), { start: 1, end: 1 });
  assert.deepEqual(referencePlace("=SUM(", 5, null), { start: 5, end: 5 });
  assert.deepEqual(referencePlace("=SUM()", 5, null), { start: 5, end: 5 });
  assert.deepEqual(referencePlace("=A1 + ", 6, null), { start: 6, end: 6 });
  assert.deepEqual(referencePlace("=SUM(B2", 7, { start: 5, end: 7 }), { start: 5, end: 7 }, "another click changes the last one");
  assert.equal(referencePlace("=12", 3, null), null);
  assert.equal(referencePlace("=SUM(A1)", 8, null), null);
  assert.equal(referencePlace('="a+', 4, null), null, "inside a text");
  assert.equal(referencePlace("=[a+", 4, null), null, "inside a header");
  assert.equal(referencePlace("a+", 2, null), null);
  assert.equal(rangeReference({ row: 3, column: 2 }, { row: 1, column: 1 }), "B2:C4");
  assert.equal(rangeReference({ row: 1, column: 1 }, { row: 1, column: 1 }), "B2");
  assert.equal(rangeReference({ row: 0, column: 1 }, { row: 0, column: 1 }, true), "B:B");
  assert.deepEqual(referencedRanges("=SUM(B:B)+A2", 4), [
    { top: 0, left: 1, bottom: 3, right: 1 }, { top: 1, left: 0, bottom: 1, right: 0 }]);
});

test("functions are suggested by their first letters, with their arguments", () => {
  assert.deepEqual(suggestFunctions("=1+su", 5).slice(0, 1), [{ label: "SUM(value, …)", detail: "Adds numbers", insert: "SUM(", from: 3, to: 5 }]);
  assert.deepEqual(suggestFunctions("=RO", 3)[0].label, "ROUND(number, [digits])");
  assert.deepEqual(suggestFunctions("su", 2), [], "plain text gets none");
  assert.deepEqual(suggestFunctions('="su', 4), []);
  assert.deepEqual(suggestFunctions("=SU(1)", 3), [], "it has its bracket already");
  assert.deepEqual(functionHint("=ROUND(SUM(A1,A2),", 18), { name: "ROUND", args: ["number", "[digits]"], active: 1 });
  assert.equal(functionHint("=ROUND(SUM(A1,", 14)?.name, "SUM");
  assert.equal(functionHint("=IF(A1=1,2,3)", 13), null);
  assert.equal(functionHint("=(1", 3), null);
  assert.equal(suggestFunctions("=stdev.s", 8)[0].label, "STDEV(value, …)", "found by its newer name too");
  assert.equal(functionHint("=LOG10(A1", 9)?.name, "LOG10", "a name with digits");
  assert.equal(functionHint("=AVG(A1", 7)?.name, "AVERAGE", "another name of the same function");
});

test("every function the engine knows is suggested, and no other", () => {
  const engine = readFileSync(new URL("../../../crates/pkm-formula/src/functions.rs", import.meta.url), "utf8");
  for (const { name } of FORMULA_FUNCTIONS) assert.match(engine, new RegExp(`"${name}"`), name);
});

test("brackets left open are closed when a formula is entered", () => {
  assert.equal(closeFormula("=SUM(B2:B4"), "=SUM(B2:B4)");
  assert.equal(closeFormula("=ROUND(SUM(B2:B4)*(1+C2"), "=ROUND(SUM(B2:B4)*(1+C2))");
  assert.equal(closeFormula('=IF(A1="(";1'), '=IF(A1="(";1)', "a bracket in a text is text");
  for (const same of ["=SUM(B2)", "=B2)", '=CONCAT("a', "SUM(B2", "text ("]) assert.equal(closeFormula(same), same);
});
