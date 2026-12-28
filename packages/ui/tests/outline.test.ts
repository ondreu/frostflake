import assert from "node:assert/strict";
import { test } from "node:test";
import { currentHeading, outlineOf, plainHeading } from "../src/outline.ts";

const bytes = (text: string) => new TextEncoder().encode(text).length;

test("outlineOf finds ATX headings with level, text and both offsets", () => {
  const source = "# Title\n\nText\n## Café\nMore\n### Deep ###\n";
  const items = outlineOf(source);
  assert.deepEqual(items.map(({ level, text }) => [level, text]), [[1, "Title"], [2, "Café"], [3, "Deep"]]);
  for (const item of items) {
    assert.equal(source.slice(item.offset).split("\n")[0].replace(/^#+ /, "").replace(/ #+$/, ""), item.text);
    assert.equal(item.byte, bytes(source.slice(0, item.offset)));
  }
  // The é before "### Deep" makes the byte offset one larger than the UTF-16 one.
  assert.equal(items[2].byte, items[2].offset + 1);
});

test("frontmatter, fenced code and non-headings are skipped", () => {
  const source = [
    "---", "title: # not a heading", "---",
    "# Real",
    "```md", "# in code", "~~~", "# still code", "```",
    "~~~~", "## tilde code", "~~~~",
    "#hashtag", "    # indented code", "#", "####### seven",
    "## After",
  ].join("\n");
  assert.deepEqual(outlineOf(source).map((item) => item.text), ["Real", "After"]);
});

test("a leading BOM and CRLF line endings keep the offsets right", () => {
  const source = "\uFEFF---\r\na: 1\r\n---\r\n# One\r\n## Two\r\n";
  const items = outlineOf(source);
  assert.deepEqual(items.map((item) => item.text), ["One", "Two"]);
  assert.equal(source.slice(items[1].offset, items[1].offset + 6), "## Two");
  assert.equal(items[1].byte, bytes(source.slice(0, items[1].offset)));
});

test("heading text loses markup but keeps link labels", () => {
  assert.equal(plainHeading("**Bold** and _it_ with `code`"), "Bold and it with code");
  assert.equal(plainHeading("See [[Note|the note]] and [[Other#Part]]"), "See the note and Other");
  assert.equal(plainHeading("A [link](https://example.org) ~~gone~~"), "A link gone");
});

test("currentHeading is the last heading at or before the position", () => {
  const items = outlineOf("intro\n# A\ntext\n## B\ntext\n");
  assert.equal(currentHeading(items, 0), -1);
  assert.equal(currentHeading(items, items[0].offset), 0);
  assert.equal(currentHeading(items, items[1].offset - 1), 0);
  assert.equal(currentHeading(items, 10_000), 1);
  assert.equal(currentHeading([], 5), -1);
});

test("list headings keep their line offsets and ignore code and ordinary items", () => {
  const source = "- ### Café\r\n  2) ## Next ##\n* [x] # Done\n- #tag\n-     # code\n~~~\n- # hidden\n~~~";
  assert.deepEqual(outlineOf(source).map(({ level, text, byte }) => [level, text, byte]), [
    [3, "Café", 0], [2, "Next", bytes("- ### Café\r\n")], [1, "Done", bytes("- ### Café\r\n  2) ## Next ##\n")],
  ]);
});
