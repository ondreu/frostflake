import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeTimeline } from "../src/timeline.ts";
import { mergeDeleted } from "../src/deleted-model.ts";

test("the timeline keeps local order, appends sync versions and dedupes shared bytes", () => {
  const rows = mergeTimeline(
    [
      { revision: "one", time: "2026-12-14T10:00:00Z", device: "Local", size: 3, kind: "edit", deleted: false },
      { revision: "two", time: "2026-12-14T11:00:00Z", device: "Local", size: 4, kind: "edit", deleted: false },
    ],
    [
      { revision: "two", time: "2026-12-14T11:00:00Z", device: "Phone", size: 4 },
      { revision: "three", time: "2026-12-14T12:00:00Z", device: "Phone", size: 5 },
    ],
  );
  assert.deepEqual(rows.map((row) => [row.revision, row.source]), [
    ["one", "local"], ["two", "local"], ["three", "sync"],
  ]);
  assert.equal(rows[1].kind, "edit");
});

test("recently deleted unions snapshot tombstones with trash entries", () => {
  const rows = mergeDeleted(
    [{ id: "sha-1", path: "Gone.md", time: "2026-12-14T10:00:00Z", size: 6, source: "snapshot" }],
    [{ trashPath: ".trash/Old.md", originalPath: "Old.md", originalFolder: "", name: "Old.md",
      deletedAtMs: Date.parse("2026-12-14T11:00:00Z"), revision: "sha-2" }],
  );
  assert.deepEqual(rows.map((row) => [row.path, row.source]), [
    ["Old.md", "trash"], ["Gone.md", "snapshot"],
  ]);
  assert.equal(rows[0].id, ".trash/Old.md");
});

test("the same file deleted twice appears once, newest first", () => {
  const rows = mergeDeleted(
    [{ id: "sha-1", path: "Gone.md", time: "2026-12-14T10:00:00Z", size: 6, source: "snapshot" }],
    [{ trashPath: ".trash/Gone.md", originalPath: "Gone.md", originalFolder: "", name: "Gone.md",
      deletedAtMs: Date.parse("2026-12-14T12:00:00Z"), revision: "sha-2" }],
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, ".trash/Gone.md");
});
