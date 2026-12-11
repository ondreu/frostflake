import assert from "node:assert/strict";
import { test } from "node:test";
import { contextLinks } from "../src/context-links.ts";
import type { GraphData } from "../src/host.ts";

const node = (id: string, ghost = false) => ({ id, name: id.replace(/^.*\//, "").replace(/\.md$/, ""), ghost, tags: [], degree: 0 });

const context = (text: string, link: string) => {
  const at = text.indexOf(link);
  return {
    context: text,
    highlight: { utf16_start: at, utf16_end: at + link.length, byte_start: at, byte_end: at + link.length },
    block_start_byte: 0, block_end_byte: text.length,
  };
};

const graph: GraphData = {
  nodes: [
    node("Research/Grid.md"), node("Zeta.md"), node("Projects/alpha.md"),
    node("Research/Reserve.md"), node("Missing note", true),
  ],
  edges: [
    { source: 1, target: 0, context: context("Zeta on the grid. [[Research/Grid]] explained.", "[[Research/Grid]]") },
    { source: 1, target: 0, context: context("Again [[Research/Grid]] from Zeta.", "[[Research/Grid]]") },
    { source: 2, target: 0, context: context("Alpha links [[Grid]] twice? once.", "[[Grid]]") },
    { source: 0, target: 0, context: context("Self [[Grid]].", "[[Grid]]") },
    { source: 0, target: 3, context: context("Out to [[Reserve]] one.", "[[Reserve]]") },
    { source: 0, target: 3, context: context("Out to [[Reserve]] two.", "[[Reserve]]") },
    { source: 0, target: 4, context: context("Ghost [[Missing note]].", "[[Missing note]]") },
    { source: 3, target: 2, context: context("Reserve to [[Alpha]] elsewhere.", "[[Alpha]]") },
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

test("backlink rows keep every link's context, one row per link", () => {
  const { backlinks } = contextLinks(graph, "Research/Grid.md");
  const zeta = backlinks.find((l) => l.name === "Zeta");
  assert.ok(zeta, "Zeta backlink present");
  assert.equal(zeta.contexts.length, 2, "two links from Zeta, two rows of context");
  assert.deepEqual(
    zeta.contexts.map((c) => c.context.slice(c.highlight.utf16_start, c.highlight.utf16_end)),
    ["[[Research/Grid]]", "[[Research/Grid]]"],
  );
  const alpha = backlinks.find((l) => l.name === "alpha");
  assert.ok(alpha);
  assert.equal(alpha.contexts.length, 1);
  assert.equal(
    alpha.contexts[0].context.slice(alpha.contexts[0].highlight.utf16_start, alpha.contexts[0].highlight.utf16_end),
    "[[Grid]]",
  );
});
