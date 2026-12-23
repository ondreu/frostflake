import assert from "node:assert/strict";
import { test } from "node:test";
import { cellValue, copyText, keepsValue, noteEdits } from "../src/base-cells.ts";
import { flattenCellText } from "../src/grid.ts";
import { escapeCell, parseTsv, toTsv, unescapeCell } from "../src/grid-parity.ts";

test("a value goes to the clipboard as text that reads back as the same value", () => {
  for (const [kind, value] of [["text", "To read"], ["number", 4.5], ["checkbox", true], ["checkbox", false], ["date", "2026-06-30"],
    ["link", "[[People/Ada Example]]"], ["list", ["one", "two"]], ["list", ["[[Lamps, a history]]", "two"]], ["tags", ["home"]]] as const) {
    assert.deepEqual(cellValue(kind, copyText(value as never)), value, `${kind}: ${JSON.stringify(value)}`);
  }
  assert.equal(copyText(null), "");
  assert.equal(cellValue("number", " "), null, "an empty cell empties the property");
});

/** What a cell goes through from the table to the clipboard and back into a table. */
const pasted = (text: string) => unescapeCell(escapeCell(flattenCellText(parseTsv(toTsv([[unescapeCell(escapeCell(text)), "end"]]))[0][0])));

test("a list comes back from the clipboard with the same entries", () => {
  const lists = [["Smith, J"], ["Smith", "J"], ["Smith, J", "Doe, A"], ["two\nlines"], ["a\rb"], ["a\tb"], [" spaced "], [""], ["a", ""], ['say "x"'], ['["a"]'], ["[1]"],
    ["a|b"], ["a\\|b", "c"], ["a\\|b, c"], [1, 2], ["1", "2"], [true], ["true"], [null, "a"], ["#home"], ["home"], ["[[A]]"], ["[[Lamps, a history]]", "two"], ["[[A|B]]", "[[C]]"], ["[[open, x"], ["[[1]]"], [[1]]];
  for (const kind of ["list", "tags", "link"] as const) {
    const seen = new Map<string, string>();
    for (const value of lists) {
      const text = copyText(value, kind);
      assert.deepEqual(cellValue(kind, pasted(text)), value, `${kind}: ${JSON.stringify(value)} as ${text}`);
      assert.equal(seen.get(text), undefined, `${kind}: ${JSON.stringify(value)} and ${seen.get(text)} copy to the same text`);
      seen.set(text, JSON.stringify(value));
    }
  }
  assert.deepEqual(cellValue("list", copyText("Smith, J", "list")), ["Smith, J"], "one text in a list property is one entry");
  assert.equal(copyText(["one", "two"], "list"), "one, two", "a plain list stays plain text");
  assert.equal(cellValue("link", "[[2026]]"), "[[2026]]", "a link is no list in brackets");
  assert.deepEqual(cellValue("list", "[[2026]]"), ["[[2026]]"]);
  assert.notEqual(copyText(["[[A]]"], "link"), copyText("[[A]]", "link"), "one link and a list with one link");
});

test("a time is not cut off to fit a date", () => {
  for (const text of ["2026-06-30T10:15", "2026-06-30T10:15:00", "2026-06-30 10:15", "2026-06-30T00:00:00Z"]) assert.equal(cellValue("date", text), undefined, text);
  assert.equal(cellValue("date", "2026-06-30"), "2026-06-30");
  assert.equal(cellValue("datetime", "2026-06-30T10:15"), "2026-06-30T10:15:00");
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
  assert.equal(keepsValue(["a"], "text", "text"), true, "a list in a text property stays a list in one");
  assert.equal(keepsValue(["a"], "text", "tags"), false);
});
