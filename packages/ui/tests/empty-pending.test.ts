import assert from "node:assert/strict";
import { test } from "node:test";
import { isEmptyDocumentUnits } from "../src/edit-map.ts";
import type { Unit } from "../src/units.ts";

/** A bom/blank unit as the core parses an empty (or BOM-only) note into. */
function blankUnit(fields: Partial<Unit> & { kind: Unit["kind"] }): Unit {
  return {
    start: 0, end: 0, content_start: 0, content_end: 0, level: 0, ordered: false,
    task: null, hash: "blank", inline: [], cells: [], aligns: [], ...fields,
  };
}

test("isEmptyDocumentUnits names exactly the blank/BOM-only notes sync() must give a pending paragraph", () => {
  assert.equal(isEmptyDocumentUnits([]), true, "no units at all");
  assert.equal(isEmptyDocumentUnits([blankUnit({ kind: "blank" })]), true);
  assert.equal(isEmptyDocumentUnits([blankUnit({ kind: "bom", start: 0, end: 3 })]), true);
  assert.equal(isEmptyDocumentUnits([blankUnit({ kind: "bom", start: 0, end: 3 }), blankUnit({ kind: "blank", start: 3, end: 4 })]), true);
  assert.equal(isEmptyDocumentUnits([blankUnit({ kind: "heading", hash: "h" })]), false, "a created note's heading is real content");
  assert.equal(isEmptyDocumentUnits([blankUnit({ kind: "paragraph", hash: "p" })]), false);
  assert.equal(isEmptyDocumentUnits([blankUnit({ kind: "frontmatter", hash: "f" })]), false, "frontmatter-only is not empty for the editor");
});
