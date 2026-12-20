import assert from "node:assert/strict";
import { test } from "node:test";
import { highlightMarkdownSource } from "../src/markdown-source-highlight.ts";

const sample = "\uFEFF---\r\ntags: [a]\r\n---\r\n# Title\r\n\r\n> - [ ] a **b** `c` [[d]] #tag\r\n\r\n```js\r\nlet x = `y`;\r\n```\r\n$$\r\nx\r\n$$\r\n---\r\ntail";

test("tokens join back to exactly the source", () => {
  assert.equal(highlightMarkdownSource(sample).map((token) => token.text).join(""), sample);
  assert.equal(highlightMarkdownSource("").length, 0);
});

test("headings, markers, marks, links, tags and fences get their kinds", () => {
  const tokens = highlightMarkdownSource(sample);
  const kind = (text: string) => tokens.find((token) => token.text === text)?.kind;
  assert.equal(kind("#"), "heading-mark");
  assert.equal(kind(" Title"), "heading");
  assert.equal(kind("> "), "quote-mark");
  assert.equal(kind("- [ ] "), "list-mark");
  assert.equal(kind("**b**"), "strong");
  assert.equal(kind("`c`"), "code");
  assert.equal(kind("[[d]]"), "link");
  assert.equal(kind("#tag"), "tag");
  assert.equal(kind("```js"), "fence");
  assert.equal(kind("let x = `y`;"), "codeblock");
  assert.equal(kind("tags: [a]"), "property");
  assert.equal(kind("x"), "math");
});

test("a rule after the front matter is a rule, not front matter", () => {
  const tokens = highlightMarkdownSource(sample);
  const rules = tokens.filter((token) => token.text === "---");
  assert.deepEqual(rules.map((token) => token.kind), ["meta", "rule"]);
});
