import assert from "node:assert/strict";
import { test } from "node:test";
import { beginningOf, firstPicture } from "../src/note-beginning.ts";

test("a card gets the words of a note as Markdown, without its properties, title and pictures", () => {
  assert.equal(beginningOf("---\ntype: Book\n---\n# Dune\n\nA *desert* planet.\n\n![[dune.jpg]]\n\n- [ ] read ^a1\n"), "A *desert* planet.\n\n\n\n- [ ] read");
  assert.equal(beginningOf("\uFEFF---\r\ntype: File\r\nfile: \"[[a.png]]\"\r\n---\r\n"), "");
  assert.equal(beginningOf("---\n---\nText"), "Text");
  assert.equal(beginningOf("Before %%a note to self%%after<!-- x -->\n"), "Before after");
});

test("live blocks are left out and a cut never leaves a fence open", () => {
  assert.equal(beginningOf("One\n```tasks\nnot done\n```\nTwo\n"), "One\nTwo");
  assert.equal(beginningOf("```js\nlet a = 1;\nlet b = 2;\n```\n", 12), "```js\nlet a = 1;\n```");
  const long = beginningOf(`${"word ".repeat(400)}\n`, 100);
  assert.ok(long.length <= 101 && long.endsWith("…"), long);
});

test("the first picture in the text is the card's, and one written in code is not", () => {
  assert.equal(firstPicture("x\n\n![[a b.webp|300]]\n"), "[[a b.webp|300]]");
  assert.equal(firstPicture("![one](img/a.jpg \"A\")"), "![one](img/a.jpg \"A\")");
  assert.equal(firstPicture("![one](https://example.com/x)"), "![one](https://example.com/x)");
  assert.equal(firstPicture("![[Note]] ![[Table.csv]]"), null);
  assert.equal(firstPicture("```\n![[a.png]]\n```\n"), null);
});
