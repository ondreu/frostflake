import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_SAFETY, backupSummary, downloadName, previewNote,
  retentionChoices, shouldRemind, snapshotRetentionText,
  type BackupStatus,
} from "../src/safety-backup-model.ts";

const WEEK = 7 * 86_400_000;
const status: BackupStatus = {
  enabled: true, folder: "Backups", keep: 14, includeTrash: false,
  lastAt: "2026-12-15T10:00:00Z", lastResult: "Verified", sizeBytes: 2048,
  files: [{ name: "frostflake-backup-2026-12-15.zip", size: 2048 }],
};
import { RETENTIONS } from "../src/storage-use.ts";

test("backup is off by default until the user chooses a folder", () => {
  assert.deepEqual(DEFAULT_SAFETY, { enabled: false, folder: "", keep: 14, includeTrash: false });
});

test("retention offers a small, explicit set of counts", () => {
  assert.deepEqual(retentionChoices(), [7, 14, 30]);
});

test("the status line states the last verified result without exposing paths", () => {
  const line = backupSummary(status);
  assert.match(line, /2026-12-15/);
  assert.match(line, /Verified/);
  assert.doesNotMatch(line, /Backups/);
});

test("the weekly reminder fires after seven days and not before", () => {
  assert.equal(shouldRemind(null, WEEK), true);
  assert.equal(shouldRemind(WEEK - 1, WEEK), false);
  assert.equal(shouldRemind(0, WEEK), true);
  assert.equal(shouldRemind(0, WEEK - 1), false);
});

test("download names carry only a UTC date, never a vault name or token", () => {
  assert.equal(downloadName(new Date("2026-12-15T21:04:00Z")), "frostflake-backup-2026-12-15.zip");
  const name = downloadName(new Date("2026-12-15T23:59:00Z"));
  assert.doesNotMatch(name, /secret|token|vault|2026-12-16/);
});

test("snapshot retention is stated plainly without exposing paths", () => {
  const text = snapshotRetentionText(RETENTIONS.balanced);
  assert.match(text, /7 days/);
  assert.match(text, /90 days/);
  assert.match(text, /30 days/);
  assert.match(text, /2 GB/);
  assert.match(snapshotRetentionText(RETENTIONS.less), /500 MB/);
  assert.match(snapshotRetentionText(null), /Every version stays/);
  assert.doesNotMatch(text, /\//);
});

test("a restore preview states exactly what would be written", () => {
  const note = previewNote({ name: "frostflake-backup-2026-12-15.zip", totalBytes: 9,
    entries: [{ path: "Poznámka.md", size: 9 }] });
  assert.match(note, /1 file/);
  assert.match(note, /Poznámka\.md/);
  assert.match(note, /new folder/);
});
