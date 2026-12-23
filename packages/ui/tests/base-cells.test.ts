import assert from "node:assert/strict";
import { test } from "node:test";
import { cellValue, copyText, keepsValue, noteEdits } from "../src/base-cells.ts";

test("a value goes to the clipboard as text that reads back as the same value", () => {
  for (const [kind, value] of [["text", "To read"], ["number", 4.5], ["checkbox", true], ["checkbox", false], ["date", "2026-06-30"],
    ["link", "[[People/Ada Example]]"], ["list", ["one", "two"]], ["list", ["[[Lamps, a history]]", "two"]], ["tags", ["home"]]] as const) {
    assert.deepEqual(cellValue(kind, copyText(value as never)), value, `${kind}: ${JSON.stringify(value)}`);
  }
  assert.equal(copyText(null), "");
  assert.equal(cellValue("number", " "), null, "an empty cell empties the property");
});

test("text that is no value of the kind is refused instead of guessed", () => {
  assert.equal(cellValue("number", "four"), undefined);
  assert.equal(cellValue("number", "1,5"), 1.5);
  assert.equal(cellValue("number", "1 200"), 1200);
  assert.equal(cellValue("number", "1,234"), undefined, "a thousand or one and a bit: nobody can tell");
  assert.equal(cellValue("date", "2026-02-30"), undefined, "there is no such day");
  assert.equal(cellValue("date", "24. 12. 2026"), "2026-12-24");
  assert.equal(cellValue("checkbox", "maybe"), undefined);
  assert.equal(cellValue("link", "Ada Example"), "[[Ada Example]]");
});

test("each note is written once, with what it gets and what it loses", () => {
  assert.deepEqual(noteEdits([
    { path: "a.md", key: "status", value: "Read" }, { path: "b.md", key: "status", value: null }, { path: "a.md", key: "rating", value: 4 }, { path: "a.md", key: "done", value: "" },
  ]), [
    { path: "a.md", edit: { set: { status: "Read", rating: 4 }, remove: ["done"] } },
    { path: "b.md", edit: { remove: ["status"] } },
  ]);
  assert.deepEqual(noteEdits([{ path: "a.md", key: "done", value: false }]), [{ path: "a.md", edit: { set: { done: false } } }], "No is a value");
});

test("a copied value stays itself only where the kind is its own", () => {
  assert.equal(keepsValue(4, "number"), true);
  assert.equal(keepsValue(4, "text"), false);
  assert.equal(keepsValue(["a"], "tags"), true);
});
