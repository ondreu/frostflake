import assert from "node:assert/strict";
import { test } from "node:test";
import { activateTab, historyTarget, leaveGone, navigateTab, openerOf, replacePlace, type Tab, type Workspace } from "../src/workspace-navigation.ts";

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

const view = (id: string): Tab => ({ id, label: id, icon: "tasks" });
const shown = (workspace: Workspace) => workspace.tabs.find((each) => each.id === workspace.active)!;

test("Back from a note leads to the view it was opened from, and forward to the note again", () => {
  const start: Workspace = { tabs: [view("hearth"), view("tasks")], active: "tasks" };
  const opened = navigateTab(start, tab("N.md"));
  assert.equal(historyTarget(shown(opened), -1)?.id, "tasks");
  const back = navigateTab(opened, historyTarget(shown(opened), -1)!, 0);
  assert.deepEqual(back.tabs.map(({ id }) => id), ["hearth", "tasks"]);
  assert.equal(historyTarget(shown(back), 1)?.path, "N.md");
  // Tasks was opened again meanwhile: there is one such tab.
  const twice = activateTab(opened, view("tasks"));
  const once = navigateTab({ ...twice, active: "file:N.md" }, view("tasks"), 0);
  assert.equal(once.active, "tasks");
  assert.equal(once.tabs.filter(({ id }) => id === "tasks").length, 1);
});

test("a deleted file gives its tab back to what came before it", () => {
  const list: Tab = { ...tab("Projects.base"), baseView: 0 };
  let workspace = navigateTab(navigateTab({ tabs: [view("hearth"), list], active: list.id }, tab("A.md")), tab("B.md"));
  workspace = leaveGone(workspace, "B.md")!;
  assert.equal(shown(workspace).path, "A.md");
  workspace = leaveGone(workspace, "A.md")!;
  assert.equal(shown(workspace).path, "Projects.base");
  assert.equal(workspace.tabs.length, 2);
  assert.equal(leaveGone({ tabs: [view("hearth"), tab("C.md")], active: "file:C.md" }, "C.md"), null);
  // What came before is open beside it: no second tab of it.
  const both = leaveGone({ tabs: [tab("A.md"), { ...tab("B.md"), history: { entries: [tab("A.md"), tab("B.md")], index: 1 } }], active: "file:B.md" }, "B.md")!;
  assert.deepEqual(both, { tabs: [tab("A.md")], active: "file:A.md" });
});
