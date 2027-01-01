import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CODE_LANGUAGES, SLASH_GROUPS, SLASH_ITEMS, baseChoices, baseEmbed, filterItems, filterLanguages, languageName, withLanguage, firstMention, insertFor, itemDay, linkQuery, linkable, mentionRows, moveIndex, slashQuery,
} from "../src/slash-menu.ts";

/** The ids of the items a query offers, in menu order. */
const ids = (query) => filterItems(query).map((item) => item.id);

test("every item belongs to a declared group and carries an icon and description", () => {
  assert.deepEqual(SLASH_GROUPS, ["Variables", "Text", "Lists", "Blocks", "Dates", "Templates", "Agents"]);
  assert.equal(SLASH_ITEMS.length, 33);
  for (const item of SLASH_ITEMS) {
    assert.ok(SLASH_GROUPS.includes(item.group), `${item.id} group`);
    assert.ok(item.icon.length > 0, `${item.id} icon`);
    assert.ok(item.description.length > 0, `${item.id} description`);
    assert.ok(item.label.length > 0, `${item.id} label`);
  }
});

test("items are ordered by group, then by their place in the group", () => {
  assert.deepEqual(SLASH_ITEMS.map((item) => item.id), [
    "h1", "h2", "h3", "h4", "quote", "divider",
    "bulleted", "numbered", "task", "task-list", "checkbox",
    "callout", "code", "table", "mermaid", "math", "symbol", "drawing", "canvas", "base", "upload", "record",
    "today", "tomorrow", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "date", "template",
  ]);
});

test("filtering is case-insensitive and keeps the menu order", () => {
  assert.deepEqual(ids(""), SLASH_ITEMS.filter((item) => !item.named).map((item) => item.id));
  assert.deepEqual(ids("HEAD"), ["h1", "h2", "h3", "h4"]);
  assert.deepEqual(ids("ta"), ["task", "task-list", "table"]);
  assert.deepEqual(ids("co"), ["code", "table", "record"]);
  assert.deepEqual(ids("zzz"), []);
});

test("filtering matches the label, the id and the keywords of an item", () => {
  assert.deepEqual(ids("h2"), ["h2"]);
  assert.deepEqual(ids("heading"), ["h1", "h2", "h3", "h4"]);
  assert.deepEqual(ids("check"), ["checkbox"]);
  assert.deepEqual(ids("diagram"), ["mermaid", "drawing"]);
  assert.deepEqual(ids("formula"), ["math"]);
});

test("every item inserts exactly its Markdown, and code takes its language", () => {
  const expected = new Map([
    ["h1", "# "], ["h2", "## "], ["h3", "### "], ["h4", "#### "],
    ["quote", "> "], ["divider", "---"],
    ["bulleted", "- "], ["numbered", "1. "], ["task", ""], ["checkbox", "- [ ] "],
    ["callout", "> [!note]\n>"], ["table", "|  |  |  |\n| --- | --- | --- |\n|  |  |  |"],
    ["mermaid", "```mermaid\nflowchart TD\n  A[Start] --> B[Finish]\n```"], [ "math", "$$\n$$" ],
    ["upload", ""], ["record", ""], ["base", ""], ["symbol", ""], ["task-list", ""],
  ]);
  for (const item of SLASH_ITEMS) {
    if (item.group === "Dates") { assert.equal(insertFor(item), "", "a date is written when it is chosen"); continue; }
    if (item.id === "code" || item.id === "template" || item.id === "drawing" || item.id === "canvas") continue;
    assert.equal(insertFor(item), expected.get(item.id), `${item.id} Markdown`);
  }
  const code = SLASH_ITEMS.find((item) => item.id === "code");
  assert.ok(code);
  assert.equal(insertFor(code, "js"), "```js\n\n```");
  assert.equal(insertFor(code, "python"), "```python\n\n```");
  assert.equal(insertFor(code), "```\n\n```");
  const template = SLASH_ITEMS.find((item) => item.id === "template");
  assert.ok(template);
  assert.equal(template.group, "Templates");
  assert.equal(insertFor(template), "", "the template item has no static Markdown");
  assert.deepEqual(ids("template"), ["template"]);
});

test("the drawing and canvas items create a file and embed it", () => {
  const drawing = SLASH_ITEMS.find((item) => item.id === "drawing");
  const canvas = SLASH_ITEMS.find((item) => item.id === "canvas");
  if (!drawing || !canvas) throw new Error("Insert block must offer a drawing and a Canvas");
  assert.equal(drawing.label, "Excalidraw drawing");
  assert.equal(canvas.label, "Canvas");
  assert.equal(drawing.group, "Blocks");
  assert.equal(canvas.group, "Blocks");
  assert.deepEqual(drawing.keywords.includes("excalidraw"), true);
  assert.deepEqual(canvas.keywords.includes("whiteboard"), true);
  assert.deepEqual(ids("drawing"), ["drawing"]);
  assert.deepEqual(ids("canvas"), ["canvas"]);
  // Their Markdown is dynamic: the host creates the file and returns its path.
  assert.equal(insertFor(drawing), "");
  assert.equal(insertFor(canvas), "");
});

test("languages are a common, filterable list with a stable order", () => {
  assert.ok(CODE_LANGUAGES.length >= 12);
  assert.equal(CODE_LANGUAGES.length, new Set(CODE_LANGUAGES).size);
  assert.deepEqual(filterLanguages(""), CODE_LANGUAGES);
  assert.deepEqual(filterLanguages("PY"), ["python", "PY"]);
  assert.deepEqual(filterLanguages("script"), ["javascript", "typescript", "script"]);
  assert.deepEqual(filterLanguages("zzz"), ["zzz"], "any name is a language");
  assert.deepEqual(filterLanguages("rust"), ["rust"]);
  assert.equal(languageName(" My `own` {x} lang\n"), "My-own-x-lang");
  assert.equal(withLanguage("```js {a=1}\r\nx\r\n```", "rust"), "```rust {a=1}\r\nx\r\n```");
  assert.equal(withLanguage("~~~~\n```js\n~~~~", "md"), "~~~~md\n```js\n~~~~");
  assert.equal(withLanguage("``` js\nx\n```", ""), "```\nx\n```");
});

test("slashQuery opens at the start or after whitespace, and follows the typed filter", () => {
  assert.deepEqual(slashQuery(""), null);
  assert.deepEqual(slashQuery("hello"), null);
  assert.deepEqual(slashQuery("hello/ta"), null);
  assert.deepEqual(slashQuery("/"), { from: 0, query: "" });
  assert.deepEqual(slashQuery("/ta"), { from: 0, query: "ta" });
  assert.deepEqual(slashQuery("Some text /tas"), { from: 10, query: "tas" });
  assert.deepEqual(slashQuery("a\n/task"), { from: 2, query: "task" });
  assert.deepEqual(slashQuery("word/ta"), null);
});

test("moveIndex wraps and keeps the selection inside the list", () => {
  assert.equal(moveIndex(0, -1, 3), 2);
  assert.equal(moveIndex(2, 1, 3), 0);
  assert.equal(moveIndex(1, 1, 3), 2);
  assert.equal(moveIndex(0, 1, 1), 0);
  assert.equal(moveIndex(0, 1, 0), 0);
});

test("Base sits with the other embeds and opens a picker with New base first (editor polish, finding 7)", () => {
  assert.deepEqual(ids("base"), ["base"]);
  const base = SLASH_ITEMS.find((item) => item.id === "base");
  assert.equal(base?.group, "Blocks");
  assert.equal(insertFor(base!), "");
  const choices = baseChoices(["Notes/a.md", "Views/Tasks.base", "All.base", "Views/Books.BASE"], "");
  assert.deepEqual(choices.map((choice) => choice.path), [null, "All.base", "Views/Books.BASE", "Views/Tasks.base"]);
  assert.equal(choices[0].name, "New base");
  assert.deepEqual(baseChoices(["Views/Tasks.base", "All.base"], "task").map((choice) => choice.path), [null, "Views/Tasks.base"]);
  assert.equal(baseEmbed("Views/Tasks.base"), "![[Views/Tasks.base]]");
});

test("the checkbox and the code block have icons of their own, and every item one that is drawn", async () => {
  const { readFileSync } = await import("node:fs");
  const drawn = readFileSync(new URL("../src/icons.tsx", import.meta.url), "utf8");
  const icon = (id) => SLASH_ITEMS.find((item) => item.id === id)?.icon;
  assert.equal(icon("code"), "code");
  assert.equal(icon("checkbox"), "checkbox");
  assert.notEqual(icon("checkbox"), icon("task"));
  for (const item of SLASH_ITEMS) assert.match(drawn, new RegExp(`^  "?${item.icon}"?: "`, "m"), `${item.id} has a drawn icon`);
});

test("a new math block has no blank line in it, which would end it", () => {
  assert.doesNotMatch(insertFor(SLASH_ITEMS.find((item) => item.id === "math")!), /\n\s*\n/);
});

test("today, tomorrow and a weekday name one day each; a weekday is the next one, never today", () => {
  const saturday = new Date(2026, 11, 26, 23, 30);
  assert.deepEqual(["today", "tomorrow", "sunday", "monday", "friday", "saturday"].map((id) => itemDay(id, saturday)),
    ["2026-12-26", "2026-12-27", "2026-12-27", "2026-12-28", "2027-01-01", "2027-01-02"]);
  assert.equal(itemDay("date", saturday), null, "a chosen date is asked for");
  assert.equal(itemDay("h1", saturday), null);
  assert.deepEqual(ids("mon"), ["monday"]);
  assert.deepEqual(ids("tom"), ["tomorrow"]);
  assert.ok(ids("date").includes("date"));
});

test("@ offers a new object first, @+ only that, and Enter still takes the note that was typed for", () => {
  const paths = ["Alpha.md", "Work/Beta.md", "photo.png"];
  assert.deepEqual(mentionRows(paths, "", true), [{ path: null, name: "" }, { path: "Alpha.md" }, { path: "Work/Beta.md" }]);
  assert.deepEqual(mentionRows(paths, "+Gam", true), [{ path: null, name: "Gam" }]);
  assert.deepEqual(mentionRows(paths, "bet", true), [{ path: null, name: "bet" }, { path: "Work/Beta.md" }]);
  assert.deepEqual(mentionRows(paths, "bet", false), [{ path: "Work/Beta.md" }]);
  const first = (query) => firstMention(mentionRows(paths, query, true), query);
  assert.deepEqual([first(""), first("bet"), first("zzz"), first("+bet")], [0, 1, 0, 0]);
});

test("the words of an entry's name can be typed with their spaces; other words end the menu", () => {
  assert.deepEqual(slashQuery("See /task list"), { from: 4, query: "task list" });
  assert.deepEqual(slashQuery("/Heading "), { from: 0, query: "Heading " });
  assert.deepEqual(ids("task list"), ["task-list"]);
  assert.equal(slashQuery("/task for Ada"), null);
  assert.equal(slashQuery("/today "), null);
  assert.equal(slashQuery("and/or more"), null);
});

test("linkQuery follows @ and [[, and leaves embeds, shell tests and finished links alone", () => {
  assert.deepEqual(linkQuery("With @Ad"), { from: 5, query: "Ad", closing: 0 });
  assert.equal(linkQuery("me@home"), null);
  assert.equal(linkQuery("@Ada L"), null);
  assert.deepEqual(linkQuery("See [["), { from: 4, query: "", closing: 0 });
  assert.deepEqual(linkQuery("See [[Winter in"), { from: 4, query: "Winter in", closing: 0 });
  assert.deepEqual(linkQuery("[[Win", "]] and more"), { from: 0, query: "Win", closing: 2 });
  assert.equal(linkQuery("[[Win", "ter]] and more"), null);
  assert.deepEqual(linkQuery("[[Win", " then [[Other]]"), { from: 0, query: "Win", closing: 0 });
  for (const text of ["![[Pic", "[[Done]] and", "[[Note|la", "[[Note#He", "if [[ -f x", "[Win"]) assert.equal(linkQuery(text), null, text);
});

test("@ finds artifacts and canvases beside notes, beside the notes", () => {
  const paths = ["Files/Garden.canvas", "Files/Garden counter.artifact.html", "Notes/Garden.md", "Files/garden.png", "Files/page.html", ".trash/Garden.canvas"];
  assert.deepEqual(mentionRows(paths, "garden", false), paths.slice(0, 3).map((path) => ({ path })));
});

test("@ offers notes and files, not the vault's templates", () => {
  const paths = ["Alpha.md", "Templates/Person.md", "Work/Templates/Plan.md", "Board.canvas", "photo.png"];
  assert.deepEqual(linkable(paths, new Set(["Templates/Person.md"])), ["Alpha.md", "Work/Templates/Plan.md", "Board.canvas"]);
});
