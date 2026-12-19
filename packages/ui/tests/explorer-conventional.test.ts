import assert from "node:assert/strict";
import { test } from "node:test";
import * as model from "../src/explorer-model.ts";
import * as menu from "../src/context-menu-model.ts";

const caps = (over: Partial<menu.ExplorerMenuCaps> = {}): menu.ExplorerMenuCaps => ({
  canWrite: true, hasDrawing: true, hasBeside: true, noteCount: 0,
  hasFolderWrite: false, hasDuplicate: false, ...over,
});

test("New targets the selected folder, the selected note's folder, then the open note, then root", () => {
  assert.equal(model.targetFolder({ kind: "folder", path: "Projects" }), "Projects");
  assert.equal(model.targetFolder({ kind: "note", path: "Projects/Plan.md" }), "Projects");
  assert.equal(model.targetFolder(null, "Inbox/Today.md"), "Inbox");
  assert.equal(model.targetFolder(null), "");
});

test("arrow keys walk only visible rows and Left returns to the parent folder", () => {
  const rows: model.ExplorerRow[] = [
    { path: "Projects", kind: "folder" },
    { path: "Projects/Plan.md", kind: "note" },
    { path: "Readme.md", kind: "note" },
  ];
  assert.equal(model.nextSelection(rows, null, "ArrowDown").selection?.path, "Projects");
  const onNote = model.nextSelection(rows, { kind: "note", path: "Projects/Plan.md" }, "ArrowUp");
  assert.equal(onNote.selection?.path, "Projects");
  const right = model.nextSelection(rows, { kind: "folder", path: "Projects" }, "ArrowRight");
  assert.equal(right.selection?.path, "Projects/Plan.md");
  const left = model.nextSelection(rows, { kind: "note", path: "Projects/Plan.md" }, "ArrowLeft");
  assert.deepEqual(left, { selection: { kind: "folder", path: "Projects" } });
  const back = model.nextSelection(rows, { kind: "folder", path: "Projects" }, "ArrowLeft");
  assert.equal(back.toggle, "Projects");
});

test("a moved note keeps its file name and extension, and refuses an occupied target", () => {
  assert.deepEqual(model.movePath("Inbox/Plan.md", "Projects", ["Projects/Plan.md"]), { error: "A file named Plan.md is already in that folder." });
  assert.deepEqual(model.movePath("Inbox/Plan.md", "", []), { path: "Plan.md" });
  assert.deepEqual(model.movePath("Inbox/Plan.excalidraw.md", "Projects", []), { path: "Projects/Plan.excalidraw.md" });
  assert.deepEqual(model.movePath("Inbox/Plan.md", "Inbox", []), { error: "It is already in that folder." });
});

test("inline rename strips only the note's own extension and keeps dotted titles", () => {
  assert.deepEqual(model.renameTitle("Version 2.0.md", "Notes/Version 2.0.md"), { title: "Version 2.0" });
  assert.deepEqual(model.renameTitle("Plan.md", "Notes/Old.md"), { title: "Plan" });
  assert.match(JSON.stringify(model.renameTitle("../escape", "Notes/Old.md")), /error/);
});

test("note context menu shows every entry and disables what the host cannot do", () => {
  const writable = menu.explorerMenuItems("note", caps()).map((entry) => entry.id);
  assert.deepEqual(writable, ["open", "openBeside", "rename", "duplicate", "copyPath", "delete"]);
  const readOnly = new Map(menu.explorerMenuItems("note", caps({ canWrite: false, hasBeside: false })).map((e) => [e.id, e.disabled]));
  assert.equal(readOnly.get("open"), false);
  assert.equal(readOnly.get("copyPath"), false);
  assert.equal(readOnly.get("rename"), true);
  assert.equal(readOnly.get("openBeside"), true);
  assert.equal(readOnly.get("duplicate"), true);
});

test("folder and empty menus list their entries; unavailable folder writes are disabled, not hidden", () => {
  const folder = menu.explorerMenuItems("folder", caps({ noteCount: 3 }));
  assert.deepEqual(folder.map((e) => e.id), ["newNoteHere", "newFolderHere", "newDrawing", "rename", "delete"]);
  assert.match(folder.find((e) => e.id === "delete")!.label, /3/);
  assert.equal(folder.find((e) => e.id === "delete")!.disabled, true);
  assert.equal(folder.find((e) => e.id === "rename")!.disabled, true);
  assert.equal(folder.find((e) => e.id === "newNoteHere")!.disabled, false);
  const enabled = menu.explorerMenuItems("folder", caps({ noteCount: 3, hasFolderWrite: true }));
  assert.equal(enabled.find((e) => e.id === "rename")!.disabled, false);
  assert.equal(enabled.find((e) => e.id === "delete")!.disabled, false);
  assert.deepEqual(menu.explorerMenuItems("empty", caps()).map((e) => e.id), ["newNote", "newFolder", "newDrawing"]);
  assert.deepEqual(menu.explorerMenuItems("page", caps()), []);
});
