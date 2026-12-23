import assert from "node:assert/strict";
import { test } from "node:test";
import * as model from "../src/explorer-model.ts";
import * as menu from "../src/context-menu-model.ts";

const caps = (over: Partial<menu.ExplorerMenuCaps> = {}): menu.ExplorerMenuCaps => ({
  canWrite: true, hasDrawing: true, hasBeside: true, noteCount: 0,
  hasFolderWrite: false, hasRename: true, hasTrash: true, ...over,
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

const ids = (items: menu.ExplorerMenuItem[]) => items.map((item) => item.id);

test("a file's menu holds only what works: nothing is listed that the host or a read-only vault refuses", () => {
  assert.deepEqual(ids(menu.explorerMenuItems("note", caps())), ["open", "openBeside", "rename", "copyPath", "delete"]);
  assert.deepEqual(ids(menu.explorerMenuItems("note", caps({ hasBeside: false }))), ["open", "rename", "copyPath", "delete"]);
  assert.deepEqual(ids(menu.explorerMenuItems("note", caps({ hasRename: false, hasTrash: false }))), ["open", "openBeside", "copyPath"]);
  assert.deepEqual(ids(menu.explorerMenuItems("note", caps({ canWrite: false }))), ["open", "openBeside", "copyPath"]);
});

test("a folder's and an empty place's menu hold only what works", () => {
  const whole = menu.explorerMenuItems("folder", caps({ noteCount: 3, hasFolderWrite: true }));
  assert.deepEqual(ids(whole), ["newNoteHere", "newFolderHere", "newDrawing", "copyPath", "rename", "delete"]);
  assert.match(whole.find((item) => item.id === "delete")!.label, /3/);
  assert.deepEqual(ids(menu.explorerMenuItems("folder", caps())), ["newNoteHere", "newFolderHere", "newDrawing", "copyPath"]);
  assert.deepEqual(ids(menu.explorerMenuItems("folder", caps({ canWrite: false, hasFolderWrite: true }))), ["copyPath"]);
  assert.deepEqual(ids(menu.explorerMenuItems("empty", caps())), ["newNote", "newFolder", "newDrawing"]);
  assert.deepEqual(menu.explorerMenuItems("empty", caps({ canWrite: false })), []);
  assert.deepEqual(menu.explorerMenuItems("page", caps()), []);
});

test("a picture or a PDF is renamed and deleted where the host writes folders", () => {
  for (const path of ["Plan.md", "Bed.png", "Scan.pdf", "Bird.mp3"]) assert.ok(menu.canRename(path, true) && menu.canTrash(path, true), path);
  for (const path of ["Plan.md", "Costs.csv", "Books.base", "Map.canvas"]) assert.ok(menu.canRename(path, false) && menu.canTrash(path, false), path);
  for (const path of ["Bed.png", "Scan.pdf", "Bird.mp3"]) assert.ok(!menu.canRename(path, false) && !menu.canTrash(path, false), path);
  assert.deepEqual([menu.canRename("Bed.svg", false), menu.canTrash("Bed.svg", false)], [false, true]);
});
