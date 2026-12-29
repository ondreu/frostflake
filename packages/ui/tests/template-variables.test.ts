import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  VARIABLES, VARIABLE_PATTERN, filledPattern, hasVariables, nameFrom, piecesOf, tokensFor, variableLabel, variablesFor, type Sample,
} from "../src/template-variables.ts";

const shared = JSON.parse(readFileSync(new URL("../../../crates/pkm-template/tests/variables.json", import.meta.url), "utf8")) as {
  title: string; type: string; platform: string; device: string; cases: { now: [number, number, number, number, number]; results: Record<string, string> }[];
};
const at = ([year, month, day, hour, minute]: number[]): Sample =>
  ({ title: shared.title, type: shared.type, platform: shared.platform, device: shared.device, now: new Date(year, month - 1, day, hour, minute) });

test("the examples are what the core writes", () => {
  for (const { now, results } of shared.cases) {
    for (const [pattern, wanted] of Object.entries(results)) assert.equal(filledPattern(pattern, at(now)), wanted, `${pattern} at ${now}`);
  }
});

test("every way to write a variable that the picker offers is held to the core", () => {
  const tried = new Set(shared.cases.flatMap(({ results }) => Object.keys(results).map((token) => token.replace("yesterday", "date").replace("tomorrow", "date"))));
  for (const variable of VARIABLES) for (const place of ["text", "name", "date"] as const) {
    if (!variablesFor(place).includes(variable)) continue;
    for (const token of tokensFor(variable, place)) {
      if (place === "text") assert.ok(tried.has(token.replace("yesterday", "date").replace("tomorrow", "date")), `${token} is in variables.json`);
      const sample = at([2026, 12, 28, 9, 5]);
      if (place === "name") assert.equal(nameFrom(`x ${token}`, sample), `x ${filledPattern(token, sample)}`, `${token} is a file name as it is`);
    }
  }
});

test("a variable has a plain name, never its syntax", () => {
  assert.equal(variableLabel("date"), "Date");
  assert.equal(variableLabel("date", "MMMM"), "Month");
  assert.equal(variableLabel("date", "dddd"), "Weekday");
  assert.equal(variableLabel("date", "D MMMM YYYY"), "Date");
  assert.equal(variableLabel("prep_time"), "Prep time");
});

test("a text is cut at its variables and nothing is lost", () => {
  const text = "{{date}} – {{ title }} ({{date:D. M. YYYY}}) {% if x %} {{ a | upper }}";
  assert.equal(piecesOf(text).map((piece) => "token" in piece ? piece.token : piece.text).join(""), text);
  assert.equal([...text.matchAll(VARIABLE_PATTERN)].length, 4);
  assert.equal(hasVariables("plain { text }"), false);
});

test("the picker finds by what it is called and by what it means", () => {
  assert.deepEqual(variablesFor("text", "today").map(({ id }) => id), ["date"]);
  assert.deepEqual(variablesFor("date").map(({ id }) => id), ["date", "yesterday", "tomorrow"]);
  assert.ok(!variablesFor("name").some(({ id }) => id === "cursor"));
});
