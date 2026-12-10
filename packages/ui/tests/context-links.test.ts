import assert from "node:assert/strict";
import { test } from "node:test";
import { contextLinks } from "../src/context-links.ts";
import type { GraphData } from "../src/host.ts";

const node = (id: string, ghost = false) => ({ id, name: id.replace(/^.*\//, "").replace(/\.md$/, ""), ghost, tags: [], degree: 0 });

const graph: GraphData = {
  nodes: [
    node("Research/Grid.md"), node("Zeta.md"), node("Projects/alpha.md"),
    node("Research/Reserve.md"), node("Missing note", true),
  ],
  edges: [
    { source: 1, target: 0 }, { source: 1, target: 0 }, { source: 2, target: 0 },
    { source: 0, target: 0 }, { source: 0, target: 3 }, { source: 0, target: 3 },
    { source: 0, target: 4 }, { source: 3, target: 2 },
  ],
  total: 5,
};

test("backlinks are collected, deduplicated, and sorted by name", () => {
  const { backlinks } = contextLinks(graph, "Research/Grid.md");
  assert.deepEqual(backlinks.map((l) => [l.name, l.folder]), [["alpha", "Projects"], ["Zeta", ""]]);
});

test("self links and links between other notes are excluded", () => {
  const { backlinks, outgoing } = contextLinks(graph, "Research/Grid.md");
  assert.ok(![...backlinks, ...outgoing].some((l) => l.path === "Research/Grid.md"));
  assert.ok(!outgoing.some((l) => l.path === "Projects/alpha.md"));
});

test("outgoing links collapse duplicates and mark unresolved targets", () => {
  const { outgoing } = contextLinks(graph, "Research/Grid.md");
  assert.deepEqual(outgoing.map((l) => [l.name, l.missing]), [["Missing note", true], ["Reserve", false]]);
});

test("a note missing from the graph has no links", () => {
  assert.deepEqual(contextLinks(graph, "Nowhere.md"), { backlinks: [], outgoing: [] });
});
