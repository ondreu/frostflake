import assert from "node:assert/strict";
import { test } from "node:test";
import { SLASH_ITEMS } from "../src/slash-menu.ts";
import { PARAGRAPH, attrsFor, blockRule, enterRule, inlineRule, leadFor, linesRule, matchUnits, nextItem, pairRuns, pastedBlocks, placeTakers } from "../src/block-model.ts";

const item = (fields = {}) => ({ ...attrsFor("bulletList"), ...fields });

test("markers typed at the start of a paragraph become the block they stand for", () => {
  for (const [typed, kind] of [["# ", "heading"], ["### ", "heading"], ["- ", "list_item"], ["1. ", "list_item"], ["> ", "quote"]] as const) {
    assert.equal(blockRule(PARAGRAPH, typed)?.attrs.kind, kind, typed);
  }
  assert.equal(blockRule(PARAGRAPH, "a- "), null);
  assert.equal(blockRule(item(), "[ ] ")?.attrs.checked, false, "a box typed in a list item makes it a task");
});

test("a block's own marker reads back as the block", () => {
  assert.equal(leadFor(PARAGRAPH), "");
  assert.equal(leadFor(attrsFor({ heading: 3 })), "### ");
  assert.equal(leadFor(attrsFor("task")), "- [ ] ");
  assert.equal(leadFor(attrsFor("quote")), "> ");
});

test("Enter in a list goes on with the same list", () => {
  assert.equal(nextItem(item(), "* ").lead, "* ");
  assert.equal(nextItem(item({ ordered: true, marker: "3." }), "3. ").lead, "4. ");
  assert.equal(nextItem(item({ checked: true }), "- [x] ").lead, "- [ ] ", "a done task is followed by an open one");
  assert.equal(nextItem(item({ level: 2 }), "  - ").lead, "  - ");
});

test("a fence and a rule are made on Enter only", () => {
  assert.deepEqual(enterRule(PARAGRAPH, "```js"), { type: "code", info: "js" });
  assert.equal(enterRule(PARAGRAPH, "---")?.type, "rule");
  assert.equal(enterRule(PARAGRAPH, "text ---"), null);
});

test("a formula or a table typed line by line closes into one block", () => {
  assert.equal(linesRule(["text", "$$", "x^2", "$$"])?.from, 1);
  assert.equal(linesRule(["| a | b |", "| --- | --- |"])?.from, 0);
  assert.equal(linesRule(["| a | b |"]), null);
});

test("closed marks, links and note links are read as they are typed", () => {
  assert.equal(inlineRule("a **b**")?.spec?.type, "strong");
  assert.equal(inlineRule("a *b*")?.spec?.type, "em");
  assert.equal(inlineRule("5 * 3 *"), null, "loose stars stay stars");
  assert.equal(inlineRule("snake_case_"), null);
  assert.deepEqual(inlineRule("[w](https://a.cz)")?.spec, { type: "link", href: "https://a.cz" });
  assert.equal(inlineRule("see [[Note|label]]")?.atom?.raw, "[[Note|label]]");
});

test("pasted Markdown comes in as blocks", () => {
  const kinds = pastedBlocks("# T\n\ntext\n- a\n- b\n").map((block) => block.type === "text" ? block.attrs.kind : block.type);
  assert.deepEqual(kinds, ["heading", "paragraph", "list_item", "list_item"]);
});

test("what was written pairs with what the core read, whole runs where one became several", () => {
  const span = (start: number, end: number) => ({ start, end });
  const runs = pairRuns([span(0, 4), span(5, 20)], [span(0, 4), span(5, 10), span(11, 20)]);
  assert.deepEqual(runs.map((run) => [run.wrote.length, run.read.length]), [[1, 1], [1, 2]]);
});

const unit = (start: number, hash: string) => ({ start, end: start + 1, hash, kind: "paragraph" }) as never;

test("a block follows its own bytes when the note changes around it", () => {
  const [a, b, c, x] = [unit(0, "a"), unit(2, "b"), unit(4, "c"), unit(0, "x")];
  const [a2, b2, c2] = [unit(2, "a"), unit(4, "b2"), unit(6, "c")];
  const matched = matchUnits([a, b, c], [x, a2, b2, c2]);
  assert.equal(matched.get(a), a2);
  assert.equal(matched.get(c), c2);
  assert.equal(matched.get(b), undefined, "a changed block is not taken for the one that was there");
});

test("what stands in the place of a block that is gone", () => {
  const takers = (before: string[], after: string[]) => {
    const [was, now] = [before, after].map((each) => each.map((hash, i) => unit(i * 2, hash)));
    return Object.fromEntries([...placeTakers(was, now, matchUnits(was, now))].map(([old, next]) => [(old as { hash: string }).hash, (next as { hash: string }).hash]));
  };
  assert.deepEqual(takers(["a", "task", "c"], ["a", "link", "c"]), { task: "link" });
  assert.deepEqual(takers(["task", "c"], ["link", "c"]), { task: "link" });
  assert.deepEqual(takers(["a", "task"], ["a", "link", "more"]), { task: "more" }, "below all of it");
  assert.deepEqual(takers(["a", "one", "two", "c"], ["a", "1", "2", "c"]), { one: "1", two: "2" });
  assert.deepEqual(takers(["a", "one", "two", "c"], ["a", "1", "c"]), { one: "1", two: "1" });
  assert.deepEqual(takers(["a", "gone", "c"], ["a", "c"]), {});
});

test("everything the slash menu inserts as Markdown is a block, an empty quote too", () => {
  for (const item of SLASH_ITEMS) if (item.insert) assert.equal(pastedBlocks(item.insert).length, 1, item.label);
  assert.deepEqual(pastedBlocks("> "), [{ type: "text", attrs: { ...PARAGRAPH, kind: "quote" }, lead: "> ", text: "" }]);
  assert.equal(pastedBlocks("> a\n>\n> b").length, 2);
});

test("list headings keep their marker and Enter continues only the list", () => {
  const attrs = item({ marker: "7)", ordered: true, checked: false, level: 2 });
  const result = blockRule(attrs, "### ");
  assert.equal(result?.lead, "  7) [ ] ### ");
  assert.equal(result?.attrs.listHeading, 3);
  assert.deepEqual(nextItem(result!.attrs, result!.lead!), { attrs: { ...attrs, marker: "8)" }, lead: "  8) [ ] " });
});
