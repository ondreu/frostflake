import assert from "node:assert/strict";
import { test } from "node:test";
import { appendEdit, isEmptyDocumentUnits } from "../src/edit-map.ts";
import type { Unit } from "../src/units.ts";

/** A bom/blank unit as the core parses an empty (or BOM-only) note into. */
function blankUnit(fields: Partial<Unit> & { kind: Unit["kind"] }): Unit {
  return {
    start: 0, end: 0, content_start: 0, content_end: 0, level: 0, ordered: false,
    task: null, hash: "blank", inline: [], cells: [], aligns: [], ...fields,
  };
}

test("an empty note's pending paragraph needs no focus race to save the first line", () => {
  // The bytes of a truly empty note and of a BOM-only note, parsed to blank
  // units only. ensureEmptyCaret clears those hidden entries and inserts the
  // pending paragraph, so the save sees an empty base and after=null.
  for (const [label, bytes, units] of [
    ["empty", new Uint8Array(), [blankUnit({ kind: "blank" })]],
    ["bom-only", new Uint8Array([0xef, 0xbb, 0xbf]), [blankUnit({ kind: "bom", start: 0, end: 3, content_start: 3, content_end: 3 })]],
  ] as const) {
    const saved = appendEdit(bytes, units, null, "first line");
    const text = "patch" in saved ? saved.patch.replacement : saved.step.text;
    assert.equal(text, "first line\n", `${label}: the first typed line is saved whole`);
  }
});

test("typing at once into a freshly created note appends after its heading", () => {
  // createNote with no body writes "# <title>\\n": a heading unit, no blank.
  // The pending paragraph follows it (after = the heading), so the append
  // adds the blank separator and the typed line.
  const bytes = new TextEncoder().encode("# Fresh empty note\n");
  const heading = blankUnit({
    kind: "heading", start: 0, end: bytes.length, content_start: 0, content_end: bytes.length - 1,
    hash: "heading",
  });
  const saved = appendEdit(bytes, [heading], heading, "fresh first line");
  const text = "patch" in saved ? saved.patch.replacement : saved.step.text;
  assert.equal(text, "\nfresh first line\n", "created note: heading, blank line, typed line");
});

test("isEmptyDocumentUnits names exactly the blank/BOM-only notes sync() must give a pending paragraph", () => {
  assert.equal(isEmptyDocumentUnits([]), true, "no units at all");
  assert.equal(isEmptyDocumentUnits([blankUnit({ kind: "blank" })]), true);
  assert.equal(isEmptyDocumentUnits([blankUnit({ kind: "bom", start: 0, end: 3 })]), true);
  assert.equal(isEmptyDocumentUnits([blankUnit({ kind: "bom", start: 0, end: 3 }), blankUnit({ kind: "blank", start: 3, end: 4 })]), true);
  assert.equal(isEmptyDocumentUnits([blankUnit({ kind: "heading", hash: "h" })]), false, "a created note's heading is real content");
  assert.equal(isEmptyDocumentUnits([blankUnit({ kind: "paragraph", hash: "p" })]), false);
  assert.equal(isEmptyDocumentUnits([blankUnit({ kind: "frontmatter", hash: "f" })]), false, "frontmatter-only is not empty for the editor");
});
