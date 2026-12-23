import { test } from "node:test";
import assert from "node:assert/strict";
import * as importModel from "../src/import-model.ts";
import {
  changeLines, doneText, foundSummary, reasonText, safeDestination, skipLines, sourceLabel, UNAVAILABLE,
  type Counts, type PlannedFile, type Probe, type Skip, type RunResult,
} from "../src/import-model.ts";

const counts: Counts = {
  notes: 4, attachments: 2, folders: 3, frontmatter: 1,
  links_resolved: 5, links_broken: 1, skipped: 2,
};

const probe: Probe = {
  source: "/exports/Poznámka", kind: "notion_zip", counts,
  skipped: [{ path: ".DS_Store", reason: "hidden_or_system" }, { path: "Big.png", reason: "too_large" }],
  limits: ["The source is never modified", "Existing destinations are refused"],
};

test("anchor labels keep the English default for every source kind", () => {
  assert.equal(sourceLabel("obsidian_vault"), "Obsidian vault");
  assert.equal(sourceLabel("notion_zip"), "Notion Markdown and CSV export ZIP");
  assert.equal(sourceLabel("bear_markdown"), "Bear or Apple Notes Markdown export");
  assert.equal(sourceLabel("empty"), "No notes found");
});

test("the source is described in one sentence, with singular and plural", () => {
  assert.equal(foundSummary(probe), "Notion Markdown and CSV export ZIP: 4 notes and 2 other files.");
  assert.match(foundSummary({ ...probe, counts: { ...counts, notes: 1, attachments: 1 } }), /1 note and 1 other file\./);
});

test("reasons are plain words", () => {
  assert.equal(reasonText({ kind: "folder", value: "Books", notes: 1200 }), "1,200 in the folder “Books”");
  assert.equal(reasonText({ kind: "name", value: "", notes: 3 }), "3 named after a day");
  assert.equal(reasonText({ kind: "tag", value: "book", notes: 3 }), "3 tagged #book");
});

test("the preview names every skipped file and every changed file", () => {
  assert.deepEqual(skipLines(probe.skipped), [
    ".DS_Store — hidden or system file", "Big.png — too large",
  ]);
  const files: PlannedFile[] = [
    { source: "A.md", destination: "A.md", kind: "note", changed: false, changes: [] },
    { source: "Page 0123456789abcdef0123456789abcdef.md", destination: "Page.md", kind: "note",
      changed: true, changes: ["Notion ID suffix stripped from Page"] },
  ];
  assert.deepEqual(changeLines(files), ["Page.md — Notion ID suffix stripped from Page"]);
});

test("a destination must be a new, relative folder, even with non-ASCII names", () => {
  assert.equal(safeDestination("Imported vault"), "Imported vault");
  assert.equal(safeDestination("Poznámky/"), "Poznámky");
  assert.equal(safeDestination("  Notes\\Imported  "), "Notes/Imported");
  assert.equal(safeDestination("/tmp/Imported notes"), "/tmp/Imported notes");
  for (const bad of ["", ".", "..", "a/../b"]) {
    assert.equal(safeDestination(bad), null, `${bad} must be refused`);
  }
});

test("the end says what arrived and how to undo it", () => {
  const run: RunResult = {
    destination: "Imported notes", notes_written: 4, attachments_written: 1,
    skipped: [], report_path: "_Import report.md", report_text: "report",
  };
  assert.match(doneText(run), /^3 notes and 1 other file are in the new notebook “Imported notes”/);
  assert.match(doneText(run), /To undo the import, delete the notebook/);
  assert.doesNotMatch(UNAVAILABLE, /desktop app/);
});

test("a stopped import says so plainly and offers finish or start over", () => {
  assert.equal(typeof importModel.stoppedImport, "function", "stopped import helper must exist");
  const text = importModel.stoppedImport();
  assert.match(text.notice, /stopped before it finished/);
  assert.match(text.notice, /Nothing is deleted/);
  assert.equal(text.finish, "Finish the import");
  assert.equal(text.startOver, "Start over");
});
