import { test } from "node:test";
import assert from "node:assert/strict";
import {
  changeLines, countSummary, doneVault, exactVault, safeDestination, skipLines, sourceLabel,
  INTRO_VAULT, NEW_VAULT, UNAVAILABLE,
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

test("the count sentence names every count, including broken links", () => {
  const text = countSummary(counts);
  for (const part of ["4 notes", "2 attachments", "3 folders", "1 with frontmatter",
    "5 links resolve", "1 links break", "2 skipped"]) {
    assert.ok(text.includes(part), `${part} missing from ${text}`);
  }
});

test("the preview names every skipped file and every changed file", () => {
  assert.deepEqual(skipLines(probe.skipped), [
    ".DS_Store — hidden_or_system", "Big.png — too_large",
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

test("browser vault wording is additive and the unavailable message is generic", () => {
  assert.equal(NEW_VAULT, "New vault name");
  assert.match(INTRO_VAULT, /one new vault in this browser/);
  assert.equal(exactVault("Imported notes"), "New vault: Imported notes");
  const run: RunResult = {
    destination: "Imported notes", notes_written: 3, attachments_written: 1,
    skipped: [], report_path: "_Import report.md", report_text: "report",
  };
  assert.match(doneVault(run), /Wrote 3 notes and 1 attachments/);
  assert.match(doneVault(run), /Undo by deleting the new vault in this browser/);
  assert.equal(UNAVAILABLE, "Import is not available in this app build.");
  assert.doesNotMatch(UNAVAILABLE, /desktop app/);
});