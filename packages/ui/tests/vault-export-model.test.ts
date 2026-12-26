import assert from "node:assert/strict";
import test from "node:test";
import { exportName, progressText, reportText, sizeText } from "../src/vault-export-model.ts";

const day = new Date(2026, 11, 6);

test("the file is named after the vault, never like a daily backup, on every platform", () => {
  assert.equal(exportName("Poznámky", day), "Poznámky 2026-12-06.zip");
  assert.equal(exportName(' a/b\\c: "d"\n', day), "a b c d 2026-12-06.zip");
  assert.equal(exportName("...", day), "Vault 2026-12-06.zip");
  assert.doesNotMatch(exportName("frostflake-backup-", day), /^frostflake-backup-\d/);
});

test("what is left out is always said", () => {
  assert.equal(reportText({ files: 3, size: 1234, temporary: 0, links: 0 }, false), "Exported and checked: 3 files, 1 kB.");
  assert.equal(reportText({ files: 1, size: 5_400_000_000, temporary: 1, links: 2 }, true),
    "Exported and checked: 1 file, 5.4 GB. Not in it: the Trash, 1 temporary file, 2 links to other places.");
});

test("progress names the step", () => {
  const at = { files: 2, totalFiles: 9, bytes: 12_000, totalBytes: 40_000 };
  assert.match(progressText({ ...at, checking: false }), /Writing file 2 of 9/);
  assert.match(progressText({ ...at, checking: true }), /Checking the file: 12 kB of 40 kB/);
  assert.equal(sizeText(0), "0 B");
});
