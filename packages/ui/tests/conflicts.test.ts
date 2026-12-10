import assert from "node:assert/strict";
import { test } from "node:test";
import { conflictStore, foldUnchanged, reviewLabel } from "../src/conflicts.ts";

const same = (text: string) => ({ side: "same" as const, text });

test("long unchanged runs fold to a count, keeping context around changes", () => {
  const lines = [
    ...Array.from({ length: 6 }, (_, index) => same(`a${index}`)),
    { side: "note" as const, text: "pump" },
    { side: "copy" as const, text: "valve" },
    ...Array.from({ length: 10 }, (_, index) => same(`b${index}`)),
    { side: "copy" as const, text: "Call Ana" },
    same("c0"), same("c1"), same("c2"),
  ];
  const rows = foldUnchanged(lines);
  const shown = rows.map((row) => row.kind === "gap" ? `…${row.count}` : row.line.text);
  assert.deepEqual(shown, [
    "…4", "a4", "a5", "pump", "valve", "b0", "b1", "…6", "b8", "b9", "Call Ana", "c0", "c1", "c2",
  ]);
  // A short run between changes stays whole; nothing changed is all one gap.
  assert.deepEqual(foldUnchanged([{ side: "note", text: "x" }, same("1"), same("2"), same("3"), same("4"), same("5"),
    { side: "copy", text: "y" }]).filter((row) => row.kind === "gap").length, 0);
  assert.deepEqual(foldUnchanged([same("1"), same("2")]).map((row) => row.kind), ["gap"]);
  assert.deepEqual(foldUnchanged([]), []);
});

test("the review label counts copies", () => {
  assert.equal(reviewLabel(1), "1 change to review");
  assert.equal(reviewLabel(3), "3 changes to review");
});

test("the conflict store shares one load and keeps the last list on failure", async () => {
  let loads = 0;
  let fail = false;
  const store = conflictStore(async () => {
    loads += 1;
    if (fail) throw new Error("offline");
    return [{ copy: "A (conflict 3f9edc47).md", note: "A.md", note_exists: true }];
  });
  let heard = 0;
  store.subscribe(() => { heard += 1; });
  await Promise.all([store.refresh(), store.refresh()]);
  assert.equal(loads, 1);
  assert.equal(heard, 1);
  assert.equal(store.get().length, 1);
  fail = true;
  await store.refresh();
  assert.equal(store.get().length, 1);
});
