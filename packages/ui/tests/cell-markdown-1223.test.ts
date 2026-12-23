import assert from "node:assert/strict";
import test from "node:test";
import { markdownCells, markdownTable } from "../src/cell-markdown-model.ts";

test("only cells that hold Markdown are read, each once, and never a formula", () => {
  const found = markdownCells([["Item", "**Note**"], ["**Pump**", "=\"**2**\""], ["**Pump**", "plain"]]);
  assert.ok(found.includes("**Pump**") && found.includes("**Note**"));
  assert.equal(found.filter((text) => text === "**Pump**").length, 1);
  assert.ok(!found.some((text) => text.startsWith("=")), "a formula's text is not Markdown");
});

test("a cell cannot leave its row in the table the core reads", () => {
  const texts = markdownCells([["a | **b**", "**two**\nlines"]]);
  assert.deepEqual(texts, ["a | **b**"], "a text with a line break stays plain");
  const lines = markdownTable(texts).trimEnd().split("\n");
  assert.equal(lines.length, 2 + texts.length, "one row for each text");
  assert.doesNotMatch(lines[2].replace(/^\|/, "").replace(/\|\s*$/, ""), /(?<!\\)\|/, "a pipe is escaped");
});
