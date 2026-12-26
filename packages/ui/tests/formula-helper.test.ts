import assert from "node:assert/strict";
import { test } from "node:test";
import { addMore, argumentText, buildFormula, chooseFunction, functionWords, goTo, helperFormula, isExpression, openHelper, pickReferenceInto, searchFunctions, slotsOf, typeValue } from "../src/formula-args.ts";
import { FORMULA_FUNCTIONS } from "../src/formula-functions.ts";
import { argumentHint } from "../src/formula-hints.ts";

const fn = (name: string) => FORMULA_FUNCTIONS.find((one) => one.name === name)!;
const build = (name: string, values: string[], more = 0) => buildFormula(fn(name), slotsOf(fn(name), more), values);

test("every function of the engine is listed, and each of its arguments has a hint", () => {
  assert.equal(searchFunctions("").length, FORMULA_FUNCTIONS.length);
  for (const one of FORMULA_FUNCTIONS) {
    assert.ok(one.about, one.name);
    assert.ok(searchFunctions(one.name)[0].name === one.name, `${one.name} is found first by its name`);
    for (const { id } of slotsOf(one, 1)) assert.ok(argumentHint(one.name, id), `${one.name}: ${id}`);
  }
  for (const name of functionWords) assert.ok(fn(name), name);
});

test("a function is found by its name, by what it does and by everyday words", () => {
  const names = (query: string) => searchFunctions(query).map((one) => one.name);
  assert.equal(names("sum")[0], "SUM");
  assert.equal(names("total")[0], "SUM");
  assert.ok(names("vlook").includes("VLOOKUP"));
  assert.ok(names("working days").includes("NETWORKDAYS"));
  assert.ok(names("=round").length > 2);
  assert.deepEqual(names("zzz"), []);
});

test("text gets its quotes, and references, numbers and calculations stay", () => {
  const value = (raw: string, name = "IF", id = "then") => argumentText(raw, name, id);
  assert.equal(value("pump"), '"pump"');
  assert.equal(value('say "hi"'), '"say ""hi"""');
  assert.equal(value('"pump"'), '"pump"');
  assert.equal(value("B2*1.21"), "B2*1.21");
  assert.equal(value("=B2"), "B2");
  assert.equal(value("2,5"), "2.5");
  assert.equal(value("-,5"), "-0.5");
  assert.equal(value("12 %"), "12 %");
  assert.equal(value("true"), "true");
  assert.equal(value("total (net)"), '"total (net)"');
  assert.equal(value("SUM(B2:B4)/2"), "SUM(B2:B4)/2");
  assert.equal(value("'Q1 A1'!B2"), "'Q1 A1'!B2");
  assert.equal(value("[@Price]"), "[@Price]");
  assert.equal(value("2026-12-25", "YEAR", "date"), '"2026-12-25"', "no subtraction");
  assert.equal(value("25.12.2026", "YEAR", "date"), '"25.12.2026"');
  assert.equal(value("14:30", "HOUR", "time"), '"14:30"');
  assert.equal(value("  "), "");
  assert.equal(value(", ", "TEXTJOIN", "between"), '", "');
  assert.equal(value("", "TEXTJOIN", "between"), '""');
  assert.equal(value(" ", "SUBSTITUTE", "old"), '" "');
  assert.equal(value("Y", "DATEDIF", "unit"), '"Y"');
});

test("a condition over cells is a text, and one of its own a comparison", () => {
  assert.equal(argumentText(">5", "SUMIF", "condition"), '">5"');
  assert.equal(argumentText(">= 2,5", "COUNTIFS", "condition"), '">=2.5"');
  assert.equal(argumentText("pump", "COUNTIF", "condition"), '"pump"');
  assert.equal(argumentText(">B2", "SUMIF", "condition"), '">"&B2');
  assert.equal(argumentText(">2026-12-01", "SUMIF", "condition"), '">2026-12-01"');
  assert.equal(argumentText("D2", "SUMIF", "condition"), "D2");
  assert.equal(argumentText("B2>5", "IF", "condition"), "B2>5");
});

test("an expression is told from a text", () => {
  for (const text of ["A1", "$A$1", "B:C", "B2:C5", "-A1+3%", "(A1+B1)*2", 'A1&"x"', "A1<>B1", "A1>=2", "IF(A1,,2)", "TODAY()", "Costs!B2", "[Total]"]) assert.ok(isExpression(text), text);
  for (const text of ["", "A1 B1", "A1+", "(A1", "A1)", "B", "pump", "1 000", "foo(1)", "A1,B1", "A1:B", '"open', "Costs!"]) assert.ok(!isExpression(text), text);
});

test("the formula leaves out what is optional and says what is missing", () => {
  assert.deepEqual(build("SUM", ["B2:B4"]), { formula: "=SUM(B2:B4)", missing: [] });
  assert.deepEqual(build("ROUND", ["B2", ""]), { formula: "=ROUND(B2)", missing: [] });
  assert.deepEqual(build("XLOOKUP", ["A2", "B:B", "C:C", "", "", "-1"]).formula, "=XLOOKUP(A2, B:B, C:C, , , -1)");
  assert.deepEqual(build("SUMIFS", ["C:C", "A:A"]).missing, [2]);
  assert.deepEqual(build("PI", []), { formula: "=PI()", missing: [] });
  assert.equal(build("SUBSTITUTE", ["A2", "-", ""]).formula, '=SUBSTITUTE(A2, "-", "")');
});

test("ranges and their conditions repeat in pairs", () => {
  assert.deepEqual(slotsOf(fn("SUMIFS"), 1).map((slot) => slot.id + (slot.number ?? "")), ["values", "range1", "condition1", "range2", "condition2"]);
  assert.deepEqual(build("SUMIFS", ["C:C", "A:A", "pump", "B:B", ""], 1).missing, [4]);
  assert.deepEqual(build("SUMIFS", ["C:C", "A:A", "pump", "", ""], 1), { formula: '=SUMIFS(C:C, A:A, "pump")', missing: [] });
  assert.deepEqual(build("SWITCH", ["A2", "1", "one", "other", ""], 1), { formula: '=SWITCH(A2, 1, "one", "other")', missing: [] });
});

test("cells picked with the pointer go into the open box", () => {
  let state = goTo(chooseFunction(openHelper({ row: 4, column: 1 }), fn("SUMIF")), 0);
  state = pickReferenceInto(state, { row: 1, column: 0 }, { row: 1, column: 0 }, false);
  state = pickReferenceInto(state, { row: 1, column: 0 }, { row: 3, column: 0 }, false);
  assert.equal(state.values[0], "A2:A4", "a drag grows the same reference");
  state = typeValue(goTo(state, 1), 1, ">", 1);
  state = pickReferenceInto(state, { row: 0, column: 3 }, { row: 0, column: 3 }, false);
  assert.equal(state.values[1], ">D1");
  state = pickReferenceInto(goTo(state, 2), { row: 0, column: 1 }, { row: 0, column: 1 }, true);
  assert.equal(helperFormula(state)!.formula, '=SUMIF(A2:A4, ">"&D1, B:B)');
  state = pickReferenceInto(goTo(state, 2), { row: 1, column: 2 }, { row: 3, column: 2 }, false);
  assert.equal(state.values[2], "C2:C4", "another pick takes the place of a finished one");
  state = pickReferenceInto(typeValue(state, 2, "C2*", 3), { row: 1, column: 1 }, { row: 1, column: 1 }, false);
  assert.equal(state.values[2], "C2*B2", "and is added where a value is due");
});

test("one more value opens a new box", () => {
  const state = addMore(typeValue(chooseFunction(openHelper({ row: 1, column: 1 }), fn("SUM")), 0, "A2", 2));
  assert.equal(state.active, 1);
  assert.equal(helperFormula(typeValue(state, 1, "B2", 2))!.formula, "=SUM(A2, B2)");
});
