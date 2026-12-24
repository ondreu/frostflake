// Small findings of December 24, 2026.
import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutNodes } from "../src/graph-filters.ts";
import { highlightTokens } from "../src/highlight.ts";
import { linkName } from "../src/link-name.ts";
import { CODE_LANGUAGES } from "../src/slash-menu.ts";
import { reopenTab, type Tab } from "../src/workspace-navigation.ts";

test("a link without its own words shows the note's name, with the heading it leads to", () => {
  assert.equal(linkName("Notes/Start here"), "Start here");
  assert.equal(linkName("Notes/Deep/Plan#Costs/Year"), "Plan#Costs/Year");
  assert.equal(linkName("Start here"), "Start here");
  assert.equal(linkName("#A/B"), "#A/B");
  assert.equal(linkName("Notes/"), "Notes/");
});

const tab = (id: string, path?: string): Tab => ({ id, label: id, icon: "file", ...(path ? { path } : {}) });
test("closed tabs come back in turn, where they were; one that is open again is passed over", () => {
  const closed = [{ tab: tab("a", "a.md"), index: 0 }, { tab: tab("c", "c.md"), index: 1 }, { tab: tab("d", "d.md"), index: 1 }];
  const now = { tabs: [tab("b", "b.md"), tab("again", "d.md")], active: "b" };
  const first = reopenTab(now, closed)!;
  assert.deepEqual([first.workspace.tabs.map(({ id }) => id), first.workspace.active], [["b", "c", "again"], "c"]);
  const second = reopenTab(first.workspace, closed)!;
  assert.deepEqual(second.workspace.tabs.map(({ id }) => id), ["a", "b", "c", "again"]);
  assert.equal(reopenTab(second.workspace, closed), null);
});

test("the graph without templates keeps the links between the other notes", () => {
  const node = (id: string) => ({ id, tags: [], ghost: false, degree: 1 });
  const { nodes, edges, total } = withoutNodes({ total: 5, nodes: [node("Templates/T.md"), node("a.md"), node("b.md")],
    edges: [{ source: 0, target: 1 }, { source: 1, target: 2 }] }, new Set(["Templates/T.md"]));
  assert.deepEqual([nodes.map(({ id }) => id), edges, total], [["a.md", "b.md"], [{ source: 0, target: 1 }], 4]);
});

// The package belongs to the web app; from here it has to be named by its place.
const lowlight = () => import(new URL("../../../apps/web/node_modules/lowlight/index.js", import.meta.url).href);
test("the languages the code picker offers are coloured", async () => {
  const code = 'package main\n\nfunc main() { return "x" } // done\n# x: 1\n<a href="b">';
  // Not in the highlighter the app loads.
  const plain = new Set(["plaintext", "powershell", "tex"]);
  for (const lang of CODE_LANGUAGES.filter((each) => !plain.has(each))) assert.ok((await highlightTokens(code, lang, lowlight)).length, lang);
});
