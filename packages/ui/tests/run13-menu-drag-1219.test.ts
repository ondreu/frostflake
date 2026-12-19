import assert from "node:assert/strict";
import { test } from "node:test";
import * as menu from "../src/context-menu-model.ts";
import * as model from "../src/explorer-model.ts";

// Dana run 13, findings 3, 4, 11 and 12. Each test states the intended
// behaviour; the models are shared by the React components and pinned here.

test("run13-3: a tab menu advertises no Delete shortcut; the Explorer note row keeps its real one", () => {
  const tab = menu.tabMenuItems("document", {
    canWrite: true, hasRename: true, hasTrash: true, hasPin: false,
    othersCount: 1, rightCount: 1,
  });
  assert.equal(tab.find((entry) => entry.id === "close")?.shortcut, undefined,
    "the app does not handle Ctrl+W, so Close advertises no key");
  assert.equal(tab.find((entry) => entry.id === "delete")?.shortcut, undefined,
    "Delete on a tab closes it, so it cannot advertise Trash");
  const row = menu.explorerMenuItems("note", {
    canWrite: true, hasDrawing: false, hasBeside: true, noteCount: 0,
    hasFolderWrite: false, hasDuplicate: false,
  });
  assert.equal(row.find((entry) => entry.id === "delete")?.shortcut, "Delete",
    "the Explorer handles Delete on a focused row");
});

test("run13-4: the editing group is rows, divided from the app group and into two groups", () => {
  assert.equal(typeof menu.editingMenuGroups, "function", "the menu model owns the editing rows");
  const groups = menu.editingMenuGroups({ undoLabel: "Undo delete", editorFocus: false });
  assert.deepEqual(groups.map((group) => group.map((row) => row.label)), [
    ["Undo delete", "Redo"],
    ["Cut", "Copy", "Paste", "Select all"],
  ], "every command owns one accessible row, in two divided groups");
  assert.deepEqual(groups[0].map((row) => row.id), ["explorerUndo", "redo"]);
  assert.deepEqual(menu.editingMenuGroups({ undoLabel: "", editorFocus: false })[0].map((row) => row.id),
    ["redo"], "no Explorer undo and no editor: hide Undo instead of showing a dead command");
  assert.deepEqual(menu.editingMenuGroups({ undoLabel: "", editorFocus: true })[0].map((row) => row.id),
    ["undo", "redo"], "inside an editor Undo keeps its text meaning");
});

test("run13-12: the Explorer undo names the last action and disappears with none", () => {
  assert.equal(typeof model.explorerUndoLabel, "function", "the Explorer model names undo actions");
  assert.equal(model.explorerUndoLabel("delete"), "Undo delete");
  assert.equal(model.explorerUndoLabel("move"), "Undo move");
  assert.equal(model.explorerUndoLabel("rename"), "Undo rename");
  assert.equal(model.explorerUndoLabel("create"), "Undo create");
  assert.equal(model.explorerUndoLabel(null), "", "nothing to undo leaves no menu entry");
});

test("run13-11: touch drag waits for the hold, ignores a scroll, and opens the menu only on release in place", () => {
  assert.equal(typeof model.touchDragDown, "function", "the Explorer model owns touch drag decisions");
  assert.ok(model.TOUCH_HOLD_MS >= 400 && model.TOUCH_HOLD_MS <= 500, "long press starts in 400-500 ms");
  const start = model.touchDragDown("Inbox/Welcome capture.md", 100, 300);
  assert.equal(model.touchDragEnd(model.touchDragMove(start, 104, 348)).action, "none",
    "a scroll before the hold never starts a drag or a menu");
  const armed = model.touchDragHold(start);
  assert.equal(model.touchDragEnd(armed).action, "menu", "released without moving opens the menu");
  const dragging = model.touchDragMove(armed, 160, 520);
  assert.equal(model.touchDragEnd(dragging).action, "drop", "moving after the hold moves the note");
  assert.equal(model.touchDragEnd(model.touchDragEscape(dragging)).action, "none",
    "Esc cancels a drag instead of moving the note");
  const outside = model.touchDragMove(dragging, 410, 900);
  assert.equal(outside.phase, "dragging", "the ghost follows the finger outside the tree");
  assert.equal(model.touchDragEnd(outside).action, "drop", "the drop decision is made on release");
});
