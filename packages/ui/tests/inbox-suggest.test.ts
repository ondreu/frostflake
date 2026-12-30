import assert from "node:assert/strict";
import { test } from "node:test";
import { textOfValue, valueFromText } from "../src/inbox-values.ts";

test("what was read from a capture becomes the value its property keeps", () => {
  assert.equal(valueFromText({ kind: "number" }, " 4 "), 4);
  assert.equal(valueFromText({ kind: "checkbox" }, "true"), true);
  assert.deepEqual(valueFromText({ kind: "list" }, "Fantasy, Classic,"), ["Fantasy", "Classic"]);
  assert.equal(valueFromText({ kind: "link" }, "[[Ada]]"), "[[Ada]]");
  assert.deepEqual(valueFromText({ kind: "link", many: true }, "[[Doe, Ada]], [[Grace]]"), ["[[Doe, Ada]]", "[[Grace]]"]);
  assert.equal(valueFromText({ kind: "date" }, "2026-12-30"), "2026-12-30");
});

test("an emptied value says nothing", () => {
  for (const value of [undefined, null, "", "  ", [], [""]]) assert.equal(textOfValue(value), "");
  assert.equal(textOfValue(["[[Ada]]", "[[Grace]]"]), "[[Ada]], [[Grace]]");
  assert.equal(textOfValue(false), "false");
  assert.equal(textOfValue(0), "0");
});
