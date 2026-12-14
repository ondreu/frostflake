import assert from "node:assert/strict";
import { test } from "node:test";
import { filterGraph, folderOf, isAttachment } from "../src/graph-filters.ts";

const nodes = [
  { id: "Projects/A.md", name: "A", ghost: false, tags: ["work"], degree: 2 },
  { id: "Projects/B.md", name: "B", ghost: false, tags: ["home"], degree: 1 },
  { id: "Inbox/C.md", name: "C", ghost: false, tags: ["work", "home"], degree: 0 },
  { id: "Inbox/Missing.md", name: "Missing", ghost: true, tags: [], degree: 1 },
  { id: "Assets/picture.png", name: "picture", ghost: false, tags: [], degree: 1 },
];
const edges = [
  { source: 0, target: 1 }, { source: 0, target: 3 }, { source: 3, target: 4 },
];
const graph = { nodes, edges, total: nodes.length };
// The default graph shows ghost nodes, so the baseline keeps them.
const none = { tags: [], folders: [], orphans: false, attachments: false, ghosts: true };

test("folder and attachment classification follows the note path", () => {
  assert.equal(folderOf("Projects/A.md"), "Projects");
  assert.equal(folderOf("A.md"), "");
  assert.equal(isAttachment("Assets/picture.png"), true);
  assert.equal(isAttachment("Projects/A.md"), false);
});

test("filters hide nodes and remap surviving edges", () => {
  const result = filterGraph(graph, { ...none, folders: ["Projects"] });
  assert.deepEqual(result.nodes.map((node) => node.id), ["Projects/A.md", "Projects/B.md"]);
  assert.deepEqual(result.edges, [{ source: 0, target: 1 }]);
  const tagged = filterGraph(graph, { ...none, tags: ["home"] });
  assert.deepEqual(tagged.nodes.map((node) => node.id), ["Projects/B.md", "Inbox/C.md"]);
  assert.deepEqual(tagged.edges, []);
});

test("orphan, attachment and ghost filters remove only their own nodes", () => {
  assert.deepEqual(filterGraph(graph, { ...none, orphans: true }).nodes.map((node) => node.id),
    ["Projects/A.md", "Projects/B.md", "Inbox/Missing.md", "Assets/picture.png"]);
  assert.deepEqual(filterGraph(graph, { ...none, attachments: true }).nodes.map((node) => node.id),
    ["Projects/A.md", "Projects/B.md", "Inbox/C.md", "Inbox/Missing.md"]);
  assert.deepEqual(filterGraph(graph, { ...none, ghosts: false }).nodes.map((node) => node.id),
    ["Projects/A.md", "Projects/B.md", "Inbox/C.md", "Assets/picture.png"]);
});
