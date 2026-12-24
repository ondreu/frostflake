import assert from "node:assert/strict";
import { test } from "node:test";
import { artifactFence } from "../src/fence-info.ts";
import { blockMenu, infoWithHeight, type BlockFacts } from "../src/block-menu-model.ts";

const base: BlockFacts = { unitKind: "paragraph", entryKind: "text", hasUp: true, hasDown: true, linkTarget: null };
const ids = (facts: Partial<BlockFacts>) => blockMenu({ ...base, ...facts }).map((entry) => entry.id);

test("a paragraph gets turn into, duplicate, move and delete, and no source", () => {
  assert.deepEqual(ids({}), ["turnInto", "addLine", "duplicate", "moveUp", "moveDown", "delete"]);
});

test("headings add Copy link; dividers, quotes and lists never offer source", () => {
  assert.deepEqual(ids({ unitKind: "heading", linkTarget: "Note#Title" }),
    ["turnInto", "addLine", "duplicate", "moveUp", "moveDown", "copyLink", "delete"]);
  for (const unitKind of ["rule", "quote", "list_item", "heading", "paragraph"]) {
    assert.ok(!ids({ unitKind, entryKind: unitKind === "rule" ? "atom" : "text" }).includes("editSource"), unitKind);
  }
});

test("a divider cannot be turned into anything", () => {
  assert.ok(!ids({ unitKind: "rule", entryKind: "atom" }).includes("turnInto"));
});

test("source is offered for code, math, tables, html, mermaid, callouts and embeds", () => {
  const cases: Partial<BlockFacts>[] = [
    { unitKind: "fence", entryKind: "code", info: "js" },
    { unitKind: "paragraph", entryKind: "atom" },
    { unitKind: "table", entryKind: "atom" },
    { unitKind: "html", entryKind: "atom" },
    { unitKind: "fence", entryKind: "atom", info: "mermaid" },
    { unitKind: "quote", entryKind: "atom", callout: true },
    { unitKind: "fence", entryKind: "atom", info: "artifact html" },
  ];
  for (const facts of cases) assert.ok(ids(facts).includes("editSource"), JSON.stringify(facts));
});

test("a callout has no turn into; a code fence does", () => {
  assert.ok(!ids({ unitKind: "quote", entryKind: "atom", callout: true }).includes("turnInto"));
  assert.ok(ids({ unitKind: "fence", entryKind: "code" }).includes("turnInto"));
});

test("artifact blocks list heights between source and delete", () => {
  const entries = blockMenu({ ...base, unitKind: "fence", entryKind: "atom", info: "artifact html title=x" });
  assert.deepEqual(entries.map((e) => e.id), ["addLine", "duplicate", "moveUp", "moveDown", "editSource", "height", "height", "height", "height", "delete"]);
});

test("the first block cannot move up and the last cannot move down", () => {
  const entries = blockMenu({ ...base, hasUp: false, hasDown: false });
  assert.equal(entries.find((e) => e.id === "moveUp")?.["disabled" as never], true);
  assert.equal(entries.find((e) => e.id === "moveDown")?.["disabled" as never], true);
});

test("infoWithHeight sets, replaces and upgrades legacy fences", () => {
  assert.equal(infoWithHeight("artifact html title=Cal", 560), "artifact html title=Cal height=560");
  assert.equal(infoWithHeight("artifact html height=200 title=Cal", 360), "artifact html title=Cal height=360");
  assert.equal(infoWithHeight("artefact", 200), "artifact html height=200");
  assert.equal(infoWithHeight("js", 200), "js");
  assert.equal(infoWithHeight("artifact html height=200 title=Cal", "full"), "artifact html title=Cal height=full");
  assert.equal(infoWithHeight("artifact html title=Cal height=full", 200), "artifact html title=Cal height=200");
  assert.equal(artifactFence("artifact html height=full")?.height, "full");
});

test("text with inline marks offers Clear formatting (removes inline code too)", () => {
  assert.deepEqual(ids({ marked: true }), ["turnInto", "addLine", "duplicate", "moveUp", "moveDown", "clearFormatting", "delete"]);
  assert.ok(!ids({ marked: true, unitKind: "table", entryKind: "atom" }).includes("clearFormatting"));
});
