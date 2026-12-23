import assert from "node:assert/strict";
import { test } from "node:test";
import { initialNoteFolder, moveTargetPath, retargetTabs } from "../src/note-actions-model.ts";

test("a move keeps the note's extension and lands in the chosen folder", () => {
  assert.equal(moveTargetPath("Links/Target note.md", "Archive", "Moved note"), "Archive/Moved note.md");
  assert.equal(moveTargetPath("Links/Target note.md", "", "Moved note"), "Moved note.md");
  assert.equal(moveTargetPath("Links/Target note.canvas", "Docs", "Graph"), "Docs/Graph.canvas");
  // Surrounding slashes on the folder are not part of the answer.
  assert.equal(moveTargetPath("A.md", "/Archive/2026/", "Note"), "Archive/2026/Note.md");
});

test("a dotted title is a title: only a redundant trailing extension is dropped", () => {
  assert.equal(moveTargetPath("A.md", "", "Version 2.0"), "Version 2.0.md");
  assert.equal(moveTargetPath("A.md", "", "Version 2.0.md"), "Version 2.0.md");
  for (const typed of ["Plan", "Plan.md", "Plan.excalidraw", "Plan.excalidraw.md"]) assert.equal(moveTargetPath("D/A.excalidraw.md", "D", typed), typed === "Plan.md" ? "D/Plan.md.excalidraw.md" : "D/Plan.excalidraw.md");
  assert.equal(moveTargetPath("A.md", "", "  Spaced name  "), "Spaced name.md");
});

test("names a person cannot use as a file name are refused before any write", () => {
  assert.equal(moveTargetPath("A.md", "", ""), null);
  assert.equal(moveTargetPath("A.md", "", ".hidden"), null);
  assert.equal(moveTargetPath("A.md", "", "x/y"), null);
  assert.equal(moveTargetPath("A.md", "", "x\\y"), null);
  assert.equal(moveTargetPath("A.md", "../Outside", "Note"), null);
});

test("the dialog starts in the open note's folder", () => {
  assert.equal(initialNoteFolder("Links/Target note.md"), "Links");
  assert.equal(initialNoteFolder("Archive/2026/Note.md"), "Archive/2026");
  assert.equal(initialNoteFolder("Note.md"), "");
});

test("tabs follow a rename: the open note keeps its place under its new path", () => {
  const tabs = [
    { id: "quick", label: "Quick access" },
    { id: "file:Links/Target note.md", label: "Target note", path: "Links/Target note.md" },
    { id: "daily", label: "Daily" },
  ];
  const moved = retargetTabs(tabs, "Links/Target note.md", "Archive/Moved note.md", "Moved note");
  assert.deepEqual(moved.map((tab) => tab.id), ["quick", "file:Archive/Moved note.md", "daily"]);
  assert.equal(moved[1].label, "Moved note");
  assert.equal(moved[1].path, "Archive/Moved note.md");
  // The input list is not changed.
  assert.equal(tabs[1].path, "Links/Target note.md");
});

test("retargeting onto an already-open tab leaves one tab for the note", () => {
  const tabs = [
    { id: "file:Archive/Moved note.md", label: "Moved note", path: "Archive/Moved note.md" },
    { id: "file:Links/Target note.md", label: "Target note", path: "Links/Target note.md" },
  ];
  const moved = retargetTabs(tabs, "Links/Target note.md", "Archive/Moved note.md", "Moved note");
  assert.equal(moved.filter((tab) => tab.id === "file:Archive/Moved note.md").length, 1);
});

test("other tabs are untouched by a retarget", () => {
  const tabs = [
    { id: "file:Other.md", label: "Other", path: "Other.md" },
    { id: "file:Links/Target note.md", label: "Target note", path: "Links/Target note.md" },
  ];
  const moved = retargetTabs(tabs, "Links/Target note.md", "Links/Renamed.md", "Renamed");
  assert.deepEqual(moved[0], tabs[0]);
  assert.equal(moved[1].path, "Links/Renamed.md");
});

test("a rename keeps the note and its workbook as distinct tabs", () => {
  const location = { start: 20, hash: "table" };
  const tabs = [
    { id: "file:Costs.md", path: "Costs.md", label: "Costs" },
    { id: "grid:Costs.md", path: "Costs.md", label: "Grid: Costs", workbook: location },
  ];
  assert.deepEqual(retargetTabs(tabs, "Costs.md", "Actuals.md", "Actuals", "Grid: Actuals"), [
    { id: "file:Actuals.md", path: "Actuals.md", label: "Actuals" },
    { id: "grid:Actuals.md", path: "Actuals.md", label: "Grid: Actuals", workbook: location },
  ]);
});
