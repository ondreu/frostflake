import assert from "node:assert/strict";
import { test } from "node:test";
import * as model from "../src/explorer-model.ts";
import * as menu from "../src/context-menu-model.ts";

// The Explorer's folder write layer. Each test names the behaviour it pins;
// everything here runs on the pure models the React components import, so a
// missing rule fails on an assertion, not on a missing host or a DOM.

const hostWithFolders = {
  planFolder: async () => ({}), moveFolder: async () => ({}),
  deleteFolder: async () => ({}), undoFolder: async () => ({}),
};
const caps = (over: Partial<menu.ExplorerMenuCaps> = {}): menu.ExplorerMenuCaps => ({
  canWrite: true, hasDrawing: false, hasBeside: false, noteCount: 3,
  hasFolderWrite: false, hasRename: true, hasTrash: true, ...over,
});
const plan = (over: Record<string, unknown> = {}) => ({
  action: { kind: "move", path: "Projects/Alpha", new_path: "Archive/Alpha" },
  from: "Projects/Alpha", to: "Archive/Alpha",
  entries: [
    { path: "Projects/Alpha", revision: null },
    { path: "Projects/Alpha/One.md", revision: "a" },
    { path: "Projects/Alpha/Two.md", revision: "b" },
  ],
  links: [], problems: [], collisions: [], revision: "r",
  ...over,
});

test("folder menu entries are enabled only when every folder method exists and the vault is writable", () => {
  assert.equal(typeof model.folderWriteAvailable, "function", "the capability is a pure model rule");
  assert.equal(model.folderWriteAvailable(true, hostWithFolders), true);
  assert.equal(model.folderWriteAvailable(false, hostWithFolders), false, "read-only stays read-only");
  for (const missing of ["planFolder", "moveFolder", "deleteFolder", "undoFolder"]) {
    const partial = { ...hostWithFolders } as Record<string, unknown>;
    delete partial[missing];
    assert.equal(model.folderWriteAvailable(true, partial), false, `${missing} is required`);
  }
  const offered = (over: Partial<menu.ExplorerMenuCaps>) => menu.explorerMenuItems("folder", caps(over)).map((item) => item.id).filter((id) => id === "rename" || id === "delete");
  assert.deepEqual(offered({ hasFolderWrite: true }), ["rename", "delete"]);
  assert.deepEqual(offered({ hasFolderWrite: false }), []);
  assert.deepEqual(offered({ canWrite: false, hasFolderWrite: true }), []);
});

test("folder collisions block the apply and name the occupying folder or note", () => {
  assert.equal(typeof model.folderApplyDecision, "function", "the plan is the preview, not a guess");
  assert.equal(typeof model.folderCollisionMessage, "function");
  const blocked = plan({ collisions: ["Archive/Alpha"] });
  assert.equal(model.folderApplyDecision(blocked, true), "block", "a collision is never overridden by a confirmation");
  assert.match(model.folderCollisionMessage(blocked), /Alpha.*already exists/i);
  assert.doesNotMatch(model.folderCollisionMessage(blocked), /Archive\/Alpha/,
    "the message names the entry, not a raw vault path");
  assert.equal(model.folderApplyDecision(plan(), false), "apply",
    "a clean move needs no dialog");
});

test("link problems block the apply (the core refuses them) and say how many links", () => {
  const broken = plan({ problems: [{ path: "Outside.md", start_byte: 0, end_byte: 4, reason: "ambiguous" }],
    links: [{ path: "One.md", start_byte: 1, end_byte: 2, removed: "a", inserted: "b" }] });
  assert.equal(model.folderApplyDecision(broken, false), "block");
  assert.equal(model.folderApplyDecision(broken, true), "block", "no Continue that the core would refuse");
  assert.match(model.folderBlockMessage(broken), /1 links? could not be updated safely, so nothing was moved/i);
  assert.match(model.folderConfirmText(broken, "move"), /1 link.*stop working/i);
  assert.match(model.folderConfirmText(broken, "move"), /1 link.*updated/i);
  assert.equal(model.folderConfirmText(plan({ links: [{ path: "One.md", start_byte: 1, end_byte: 2, removed: "a", inserted: "b" }] }), "rename"), "",
    "links alone do not open a dialog for a rename");
});

test("folder delete is always planned to Trash and needs a count confirmation for a non-empty folder", () => {
  assert.equal(typeof model.folderAction, "function");
  assert.deepEqual(model.folderAction("delete", "Projects/Alpha"), { kind: "delete", path: "Projects/Alpha" },
    "a folder delete never carries a new_path and never removes bytes");
  assert.deepEqual(model.folderAction("rename", "Projects/Alpha", "Projects/Beta"),
    { kind: "move", path: "Projects/Alpha", new_path: "Projects/Beta" });
  assert.deepEqual(model.folderAction("move", "Projects/Alpha", "Archive/Alpha"),
    { kind: "move", path: "Projects/Alpha", new_path: "Archive/Alpha" });
  const deleting = plan({ action: { kind: "delete", path: "Projects/Alpha" }, from: "Projects/Alpha", to: ".trash/Alpha" });
  assert.equal(model.folderNoteCount(deleting), 2);
  assert.equal(model.folderApplyDecision(deleting, false), "confirm");
  assert.match(model.folderConfirmText(deleting, "delete"), /folder "Alpha" and its 2 notes to Trash/i);
  const empty = plan({ action: { kind: "delete", path: "Projects/Empty" }, entries: [{ path: "Projects/Empty", revision: null }] });
  assert.equal(model.folderNoteCount(empty), 0);
  assert.equal(model.folderApplyDecision(empty, false), "apply", "an empty folder needs no confirmation");
});

test("each applied folder action names its own Undo and calls undoFolder with the receipt id", () => {
  assert.equal(typeof model.folderUndoLabel, "function");
  assert.equal(model.folderUndoLabel("folder-rename"), "Undo rename folder");
  assert.equal(model.folderUndoLabel("folder-move"), "Undo move folder");
  assert.equal(model.folderUndoLabel("folder-delete"), "Undo delete folder");
  assert.equal(model.explorerUndoLabel("folder-rename"), "Undo rename folder",
    "the Explorer menu and the notice button share one label");
  assert.deepEqual(model.folderUndoCall("folder-rename", "receipt-7"), { method: "undoFolder", id: "receipt-7" });
});

test("dropping a folder on itself or its own descendant is rejected before a plan is made", () => {
  assert.equal(typeof model.folderDropTarget, "function");
  assert.equal(model.folderDropTarget("Projects/Alpha", "Projects/Alpha"), null, "self drop is a no-op");
  assert.equal(model.folderDropTarget("Projects/Alpha", "Projects/Alpha/Sub"), null, "descendant drop is a no-op");
  assert.equal(model.folderDropTarget("Projects/Alpha", "Projects"), "Projects", "sibling parent is a valid target");
  assert.equal(model.folderDropTarget("Projects/Alpha", ""), "", "the vault root is a valid target");
  assert.deepEqual(model.folderMovePath("Projects/Alpha", "Archive"), { path: "Archive/Alpha" });
  assert.deepEqual(model.folderMovePath("Projects/Alpha", ""), { path: "Alpha" });
});

test("an action recorded during an awaited Undo write is not cleared by the old action", () => {
  assert.equal(typeof model.undoAfterWrite, "function", "Undo keeps the newest action after a stale write");
  const old = { kind: "move" as const, path: "a" };
  const newer = { kind: "delete" as const, path: "b" };
  assert.equal(model.undoAfterWrite(old, old), null, "the applied action is still cleared");
  assert.equal(model.undoAfterWrite(newer, old), newer,
    "an action recorded while the first write was awaited survives");
});

test("undo of a file's receipt says nothing of a folder", () => {
  assert.equal(model.explorerUndoLabel("folder-delete", true), "Undo delete");
  assert.equal(model.explorerUndoLabel("folder-rename", true), "Undo rename");
  assert.deepEqual(model.folderUndoCall("folder-delete", "receipt-8"), { method: "undoFolder", id: "receipt-8" });
});
