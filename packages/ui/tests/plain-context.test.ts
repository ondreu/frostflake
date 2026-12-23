import assert from "node:assert/strict";
import { test } from "node:test";
import { plainContext, plainWords } from "../src/plain-context.ts";

/** The context of the piece between the two § marks. */
const around = (marked: string) => {
  const start = marked.indexOf("§");
  const end = marked.lastIndexOf("§") - 1;
  return plainContext(marked.replace(/§/g, ""), start, end);
};

test("a backlink's words are shown without their Markdown, and the link stays marked", () => {
  assert.deepEqual(around("- [ ] Ask **Ada** about §[[People/Plan B#Part|the plan]]§ in `x_y` ^id1"),
    { before: "Ask Ada about ", hit: "the plan", after: " in x_y" });
  assert.deepEqual(around("## See [[§Plan§]] and [the *site*](https://a.b/c_(d))"),
    { before: "See ", hit: "Plan", after: " and the site" });
  assert.deepEqual(around("> [!note] Read ![[§a/Plan§|card: my plan]] ==now=="), { before: "Read ", hit: "my plan", after: " now" });
  assert.deepEqual(around("| Who | §[[Ada\\|A]]§ |\n| --- | --- |\n| x | y |"), { before: " Who · ", hit: "A", after: " \n x · y " });
});

test("what only looks like Markdown stays", () => {
  for (const text of ["a * b", "snake_case_name", "2 < 3", "5 | 6", "[note] (x)"]) assert.equal(plainWords(text), text);
  assert.equal(plainWords("\\*not bold\\*"), "*not bold*");
  assert.equal(plainWords("![[pic.png|300]] %%hidden%% end"), "pic.png  end");
});

test("a place in the middle of plain words cuts exactly there", () => {
  assert.deepEqual(around("Talk to §Ada§ soon"), { before: "Talk to ", hit: "Ada", after: " soon" });
});
