import assert from "node:assert/strict";
import { test } from "node:test";
import { cardOf, changedEmbed, clock, pageOf } from "../src/embed-edit.ts";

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

test("a link, an embed and a card turn into each other and keep the link's own words", () => {
  const to = (token: string, shape: "link" | "embed" | "card", inCell = false) => changedEmbed(token, shape, inCell);
  assert.equal(to("[[Plan]]", "embed"), "![[Plan]]");
  assert.equal(to("[[Plan]]", "card"), "![[Plan|card]]");
  assert.equal(to("![[Plan|card]]", "link"), "[[Plan]]");
  assert.equal(to("![[Plan|card]]", "embed"), "![[Plan]]");
  assert.equal(to("[[a/Plan#Part|my plan]]", "card"), "![[a/Plan#Part|card: my plan]]");
  assert.equal(to("![[a/Plan#Part|card: my plan]]", "link"), "[[a/Plan#Part|my plan]]");
  assert.equal(to("![[a/Plan#Part|card: my plan]]", "card"), "![[a/Plan#Part|card: my plan]]");
  assert.equal(to("[[Plan|card]]", "card"), "![[Plan|card: card]]", "a link that says card is not one yet");
  assert.equal(to("![[a.png|300]]", "card"), "![[a.png|card]]");
  assert.equal(to("[[Plan\\|my plan]]", "card", true), "![[Plan\\|card: my plan]]");
  assert.equal(to("![[Plan\\|card: my plan]]", "link", true), "[[Plan\\|my plan]]");
  assert.equal(to("![Words](a.png)", "card"), null, "a Markdown image has no card");
  assert.equal(changedEmbed("[[Plan]]", { width: 300 }), null);
});

test("an embed's words that ask for a card, with the words it had as a link", () => {
  assert.deepEqual(cardOf("card", "Plan"), { words: null });
  assert.deepEqual(cardOf("card: my plan", "Plan"), { words: "my plan" });
  assert.equal(cardOf("card", "card"), null, "![[card]] is a note of that name");
  assert.equal(cardOf("cards", "Plan"), null);
});

test("a checkbox's mark changes alone", () => {
  assert.equal(changedEmbed("[ ]", { mark: "/" }), "[/]");
  assert.equal(changedEmbed("[link]", { mark: "/" }), null);
});

test("another file takes the place of the embed's own, and its words, size and title stay", () => {
  const to = (token: string, target: string, inCell = false) => changedEmbed(token, { target }, inCell);
  assert.equal(to("![[Files/photo.jpg|300]]", "Files/photo (edited).jpg"), "![[Files/photo (edited).jpg|300]]");
  assert.equal(to("![[photo.jpg]]", "photo (edited).jpg"), "![[photo (edited).jpg]]");
  assert.equal(to("![[photo.jpg\\|300]]", "photo (edited).jpg", true), "![[photo (edited).jpg\\|300]]");
  assert.equal(to("![The $& door|300](img/a(1).png \"a (title)\")", "img/a%20%28edited%29.png"), "![The $& door|300](img/a%20%28edited%29.png \"a (title)\")");
  assert.equal(to("![x](<my photo.png>)", "my%20photo%20%28edited%29.png"), "![x](my%20photo%20%28edited%29.png)");
  assert.equal(to("![x](a.png)", "b c.png"), null, "an address with a space would no longer be an image");
  assert.equal(to("![[a.png]]", "b|c.png"), null);
});
