import assert from "node:assert/strict";
import { test } from "node:test";
import { foldersOf, groupMessage, groupMoves, groupUndo, groupUndoLabel, NONE, pickedWith, pickRange, rowRange, togglePick, topMost } from "../src/explorer-pick.ts";
import { pickedMenuItems } from "../src/context-menu-model.ts";

const rows = [
  { kind: "folder", path: "Work", expanded: true }, { kind: "note", path: "Work/A.md" }, { kind: "note", path: "Work/B.md" },
  { kind: "folder", path: "Zoo", expanded: false }, { kind: "note", path: "C.md" }, { kind: "note", path: "D.md" },
] as Parameters<typeof rowRange>[0];

test("Ctrl picks one by one and takes the file that was selected first along", () => {
  const first = togglePick(NONE, "D.md", { kind: "note", path: "C.md" });
  assert.deepEqual(first.paths, ["C.md", "D.md"]);
  assert.deepEqual(togglePick(first, "C.md", null).paths, ["D.md"]);
  assert.deepEqual(togglePick(NONE, "D.md", { kind: "folder", path: "Work" }).paths, ["D.md"], "a folder that was only opened is not one of them");
});

test("Shift picks from the anchor, both ways, and keeps the anchor", () => {
  const down = pickRange(rows, NONE, "D.md", "Work/B.md");
  assert.deepEqual(down, { paths: ["Work/B.md", "Zoo", "C.md", "D.md"], anchor: "Work/B.md" });
  assert.deepEqual(pickRange(rows, down, "Work/A.md", null).paths, ["Work/A.md", "Work/B.md"]);
});

test("a range that ends inside an open folder leaves the folder itself out", () => {
  assert.deepEqual(rowRange(rows, "Work", "Work/A.md"), ["Work/A.md"]);
  assert.deepEqual(rowRange(rows, "Work", "Work/B.md"), ["Work", "Work/A.md", "Work/B.md"]);
});

test("what is in a picked folder goes with it once", () => {
  assert.deepEqual(topMost(["Work", "Work/A.md", "Workshop.md"]), ["Work", "Workshop.md"]);
  assert.deepEqual(pickedWith({ paths: ["Work", "Work/A.md"], anchor: null }, "Work/A.md"), ["Work"]);
  assert.deepEqual(pickedWith({ paths: ["Work"], anchor: null }, "C.md"), ["C.md"], "a row that is not picked goes alone");
});

test("a group moves only when nothing is in its way", () => {
  assert.deepEqual(groupMoves(["C.md", "Work/A.md"], "Work", ["C.md", "Work/A.md"]), { moves: [{ from: "C.md", to: "Work/C.md" }] });
  assert.match((groupMoves(["C.md", "D.md"], "Work", ["Work/d.MD"]) as { error: string }).error, /D\.md is already in that folder/);
  assert.match((groupMoves(["X/A.md", "Y/A.md"], "Work", []) as { error: string }).error, /Two of the selected/);
  assert.match((groupMoves(["Work", "C.md"], "Work/Deep", []) as { error: string }).error, /into itself/);
  assert.match((groupMoves(["Zoo"], "Work", ["Work/Zoo/x.md"]) as { error: string }).error, /already in that folder/);
});

test("a group has one Undo that knows every step", () => {
  const steps = [{ kind: "move" as const, path: "a" }, { kind: "folder-move" as const, path: "b" }];
  assert.deepEqual(groupUndo(steps), { kind: "group", path: "a", steps });
  assert.equal(groupUndoLabel(steps), "Undo move of 2 items");
  assert.equal(groupUndoLabel([{ kind: "delete", path: "a" }, { kind: "folder-delete", path: "b" }]), "Undo delete of 2 items");
  assert.equal(groupUndo([steps[0]]), steps[0]);
  assert.equal(groupUndo([]), null);
});

test("the message names what stayed", () => {
  assert.equal(groupMessage("delete", 2, []), "Moved 2 items to the Trash.");
  assert.match(groupMessage("move", 1, [{ path: "Work/B.md", message: "It changed." }], "Zoo"), /1 stayed where they were\. B\.md: It changed\./);
});

test("the folders to choose from leave out the hidden ones", () => {
  assert.deepEqual(foldersOf(["Work/Deep/a.md", ".trash/x/b.md"], ["Empty"]), ["Empty", "Work", "Work/Deep"]);
});

test("several picked rows have a menu of their own, without writes in a read-only vault", () => {
  assert.deepEqual(pickedMenuItems(3, { canWrite: true, hasRename: true, hasTrash: true }).map((item) => item.id), ["groupMove", "groupCopy", "groupClear", "groupDelete"]);
  assert.deepEqual(pickedMenuItems(3, { canWrite: false, hasRename: true, hasTrash: true }).map((item) => item.id), ["groupCopy", "groupClear"]);
});
