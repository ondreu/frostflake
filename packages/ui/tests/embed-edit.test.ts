import assert from "node:assert/strict";
import { test } from "node:test";
import { changedEmbed, clock, pageOf } from "../src/embed-edit.ts";

test("a width changes only the width", () => {
  assert.equal(changedEmbed("![[a $1.png]]", { width: 300 }), "![[a $1.png|300]]");
  assert.equal(changedEmbed("![[a.png|300x200]]", { width: 480 }), "![[a.png|480]]");
  assert.equal(changedEmbed("![[a.png| 300 ]]", { width: null }), "![[a.png]]");
  assert.equal(changedEmbed('![Words $&](a%20b.png "title")', { width: 300 }), '![Words $&|300](a%20b.png "title")');
  assert.equal(changedEmbed("![Words|300](a.png)", { width: null }), "![Words](a.png)");
  assert.equal(changedEmbed("![A\\]B|x](a.png)", { width: 90 }), "![A\\]B|x|90](a.png)");
});

test("a wiki embed with its own words keeps them: it has no room for a size", () => {
  assert.equal(changedEmbed("![[a.png|Words]]", { width: 300 }), null);
  assert.equal(changedEmbed("![[a.png|Words]]", "link"), "[[a.png|Words]]");
});

test("an escaped \\| belongs to the words, not to the size", () => {
  assert.equal(changedEmbed("![Pump\\|300](a.png)", { width: 480 }), "![Pump\\|300|480](a.png)");
  assert.equal(changedEmbed("![Pump\\|300](a.png)", { width: null }), "![Pump\\|300](a.png)");
  assert.equal(changedEmbed("![Pump\\|300](a.png)", "link"), "[Pump\\|300](a.png)");
  assert.equal(changedEmbed("![Pump\\|300|90](a.png)", { width: 480 }), "![Pump\\|300|480](a.png)");
  assert.equal(changedEmbed("![[a\\|300]]", { width: 480 }), "![[a\\|300|480]]");
  assert.equal(changedEmbed("![[a\\|300]]", "link"), "[[a\\|300]]");
  // Two backslashes are one written backslash; the | after them is a separator again.
  assert.equal(changedEmbed("![Pump\\\\|300](a.png)", { width: null }), "![Pump\\\\](a.png)");
});

test("in a table's cell the embed's own | is written \\|", () => {
  assert.equal(changedEmbed("![[a.png]]", { width: 240 }, true), "![[a.png\\|240]]");
  assert.equal(changedEmbed("![[a.png\\|300]]", { width: 240 }, true), "![[a.png\\|240]]");
  assert.equal(changedEmbed("![[a.png\\|300]]", { width: null }, true), "![[a.png]]");
  assert.equal(changedEmbed("![[a.png\\|Words]]", { width: 240 }, true), null);
  assert.equal(changedEmbed("![[a.png\\|Words]]", "link", true), "[[a.png\\|Words]]");
  assert.equal(changedEmbed("![Pump\\|300](a.png)", { width: 240 }, true), "![Pump\\|240](a.png)");
  // An escaped | in a cell takes two backslashes, and keeps them.
  assert.equal(changedEmbed("![A\\\\|300](a.png)", { width: 240 }, true), "![A\\\\|300\\|240](a.png)");
});

test("an embed becomes a link to the same file", () => {
  assert.equal(changedEmbed("![[dir/a.pdf#page=3|300]]", "link"), "[[dir/a.pdf#page=3]]");
  assert.equal(changedEmbed("![Words|300](a.png)", "link"), "[Words](a.png)");
  assert.equal(changedEmbed('![](dir/a%20[b].png "t")', "link"), '[a \\[b\\].png](dir/a%20[b].png "t")');
});

test("anything else is left alone", () => {
  for (const text of ["[[a.png]]", "[a](a.png)", "text ![[a.png]]", ""]) assert.equal(changedEmbed(text, { width: 300 }), null);
});

test("the page a PDF embed asks for", () => {
  assert.deepEqual(["a.pdf", "a.pdf#page=3", "a.pdf#zoom=2&page=12", "a.pdf#page=0", "a.pdf#page=x"].map(pageOf), [1, 3, 12, 1, 1]);
});

test("a time in a player", () => {
  assert.deepEqual([0, 75.9, 3661, NaN].map(clock), ["0:00", "1:15", "1:01:01", "–:––"]);
});
