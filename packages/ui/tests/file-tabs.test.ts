import assert from "node:assert/strict";
import { test } from "node:test";
import { activateTab, navigateTab, openerOf, replacePlace, type Tab, type Workspace } from "../src/workspace-navigation.ts";

const tab = (path: string): Tab => ({ id: `file:${path}`, label: path, icon: "file", path });

test("another file takes the place in the tab and in its history, and Back still leads to the note", () => {
  const before: Workspace = { tabs: [tab("N.md"), { ...tab("a.png"), history: { entries: [tab("N.md"), tab("a.png")], index: 1 } }], active: "file:a.png" };
  const after = replacePlace(before, "a.png", tab("b.png"));
  assert.equal(after.active, "file:b.png");
  assert.deepEqual(after.tabs[1].history?.entries.map(({ path }) => path), ["N.md", "b.png"]);
  assert.equal(replacePlace(before, "missing.png", tab("b.png")), before);
});

test("the tab that is open does not change when another one goes on with another file", () => {
  const before: Workspace = { tabs: [tab("N.md"), tab("a.png")], active: "file:N.md" };
  assert.equal(replacePlace(before, "a.png", tab("b.png")).active, "file:N.md");
});

test("closing returns to the tab the file was opened from, else to one with its note", () => {
  const file: Tab = { ...tab("a.png"), history: { entries: [tab("N.md"), tab("a.png")], index: 1 } };
  const tabs = [tab("Other.md"), tab("N.md"), file];
  assert.equal(openerOf(tabs, file, "file:Other.md")?.path, "Other.md");
  assert.equal(openerOf(tabs, file, null)?.path, "N.md");
  assert.equal(openerOf([tab("Other.md"), file], file, null), undefined);
});

test("a note opened from a view is not drawn as that view, whatever the other tabs were called", () => {
  const file = (path: string): Tab => ({ id: `file:${path}`, label: path, icon: "file", path });
  const flake: Tab = { id: "graph", label: "Flake", icon: "graph" };
  // Two tabs that were led to each other's notes: the first keeps the name of what it showed before.
  let workspace: Workspace = { tabs: [file("A.md"), file("B.md")], active: "file:A.md" };
  workspace = navigateTab(workspace, file("B.md"));
  workspace = navigateTab({ ...workspace, active: "file:B.md" }, file("C.md"));
  assert.deepEqual(workspace.tabs.map(({ id, path }) => [id, path]), [["file:A.md", "B.md"], ["file:C.md", "C.md"]]);
  workspace = navigateTab(activateTab(workspace, flake), file("A.md"));
  const open = workspace.tabs.find((tab) => tab.id === workspace.active)!;
  assert.equal(open.path, "A.md");
  assert.notEqual(open.id, "graph");
  assert.equal(new Set(workspace.tabs.map(({ id }) => id)).size, workspace.tabs.length, "each tab has a name of its own");
});
