import assert from "node:assert/strict";
import { test } from "node:test";
import { renameSummary, semanticFallback, taggedNotesCriteria } from "../src/tag-actions.ts";

test("tagged note lists use descendant tag filtering", () => {
  assert.deepEqual(taggedNotesCriteria("project/alpha"), {
    tags: ["project/alpha"], tagMatch: "descendants",
  });
});

test("rename preview summarizes the exact notes and skipped notes", () => {
  const summary = renameSummary({
    from: "project", to: "work", batch_id: "batch-1", plan: "plan-1",
    updates: [
      { path: "A.md", expected_revision: "r1", start_byte: 4, end_byte: 11, replacement: "work" },
      { path: "B.md", expected_revision: "r2", start_byte: 9, end_byte: 20, replacement: "work/design" },
    ],
    skipped: [{ path: "C.md", reason: "out_of_write_scope" }],
  });
  assert.equal(summary.updated, 2);
  assert.deepEqual(summary.paths, ["A.md", "B.md"]);
  assert.deepEqual(summary.skipped, [["C.md", "out_of_write_scope"]]);
  assert.match(summary.text, /2 notes/);
});

test("semantic mode reports a clear fallback when there is no local model", () => {
  assert.equal(semanticFallback("hybrid-lexical-1", "hybrid"), false);
  assert.equal(semanticFallback("bm25-lexical-1", "hybrid"), true);
  assert.equal(semanticFallback("bm25-lexical-1", "bm25"), false);
  assert.equal(semanticFallback(undefined, "hybrid"), true);
});
