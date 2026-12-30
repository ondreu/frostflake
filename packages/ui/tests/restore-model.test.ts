import assert from "node:assert/strict";
import { test } from "node:test";
import { backupLabel, foundText, restoredName } from "../src/restore-model.ts";

test("a restored notebook is called as the file says", () => {
  assert.equal(restoredName("Moje poznámky 2026-12-30.zip"), "Moje poznámky");
  assert.equal(restoredName("Notes 2026-12-30 (1).zip"), "Notes");
  assert.equal(restoredName("/home/someone/frostflake-backup-moje-poznamky-1a2b3c4d-2026-12-30.zip"), "Moje poznamky");
  assert.equal(restoredName("frostflake-backup-notes-1a2b3c4d-2026-12-30-2.zip"), "Notes");
  assert.equal(restoredName("frostflake-backup-1a2b3c4d-2026-12-30.zip"), "Notes");
  assert.equal(restoredName("frostflake-backup-2026-12-15.zip"), "Notes");
  assert.equal(restoredName(""), "Notes");
});

test("what is in a backup is said with its day", () => {
  assert.equal(foundText({ name: "", files: 1203, notes: 482, bytes: 340e6, newest: Date.parse("2026-12-28T12:00:00Z") / 1000 }),
    "482 notes, 1,203 files in all, 340 MB. Last changed Dec 28, 2026.");
  assert.equal(foundText({ name: "", files: 1, notes: 1, bytes: 12, newest: 0 }), "1 note, 1 file in all, 12 B.");
});

test("a backup in the list is its day", () => {
  assert.equal(backupLabel("frostflake-backup-notes-1a2b3c4d-2026-12-30-1.zip"), "Dec 30, 2026 (1)");
  assert.equal(backupLabel("other.zip"), "other.zip");
});
