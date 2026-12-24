// The phone's open notes are the workspace's tabs. scripts/web_phone_touch.mjs uses them with a finger.
import assert from "node:assert/strict";
import { test } from "node:test";
import { blankTab, nextOpen, openTabs } from "../src/phone-tabs-model.ts";
import { navigateTab, type Tab, type Workspace } from "../src/workspace-navigation.ts";

const home: Tab = { id: "quick", label: "Quick access", icon: "spark" };
const note = (name: string): Tab => ({ id: `file:${name}.md`, label: name, icon: "file", path: `${name}.md` });
const of = (active: string, ...tabs: Tab[]): Workspace => ({ tabs, active });
const names = (workspace: Workspace) => openTabs(workspace).map(({ label }) => label);

test("the home pages, the chat and a table on the whole screen are no open notes", () => {
  const table: Tab = { ...note("Table"), id: "grid:Table.md", workbook: { start: 0, hash: "" } };
  assert.deepEqual(names(of("quick", home, { ...home, id: "hearth:2" }, { ...home, id: "ai" }, note("A"), table)), ["A"]);
});

test("one more note opens beside the others, not in the place of the open one", () => {
  const next = navigateTab(blankTab(of("file:A.md", note("A")), home), note("B"));
  assert.deepEqual(names(next), ["A", "B"]);
  assert.equal(next.active, "file:B.md");
});

test("a note that is open already is not opened twice", () => {
  const next = navigateTab(blankTab(of("file:B.md", note("A"), note("B")), home), note("A"));
  assert.deepEqual(names(next), ["A", "B"]);
  assert.equal(next.active, "file:A.md");
});

test("empty tabs do not pile up", () => {
  const twice = blankTab(blankTab(of("file:A.md", home, note("A")), home), { ...home, id: "quick:2" });
  assert.equal(twice.tabs.length, 2);
  assert.equal(twice.active, "quick");
});

test("closing goes to the note beside it, never to a home page", () => {
  const workspace = of("file:B.md", note("A"), note("B"), home);
  assert.equal(nextOpen(workspace, "file:B.md")?.label, "A");
  assert.equal(nextOpen(workspace, "file:A.md")?.label, "B");
  assert.equal(nextOpen(of("file:A.md", note("A"), home), "file:A.md"), null);
});
