// The app's readers of a piece of a note over the real core: what an outline,
// a card, a backlink, a capture and an agent's file take from its text.
import assert from "node:assert/strict";
import { test } from "node:test";
import { realVault } from "./host.ts";

const ui = <T>(name: string): Promise<T> => import(`../../../../packages/ui/src/${name}.ts`) as Promise<T>;
type Parts = typeof import("../../../../packages/ui/src/note-parts.ts");
const { beginningOf, capturedOf, firstPicture, headingWords, partsOf, previewOf, snippetOf, titleHeading, unitsOf, wordsAround, propertiesOf } = await ui<Parts>("note-parts");
const { outlineOf } = await ui<typeof import("../../../../packages/ui/src/outline.ts")>("outline");
const { readTokens, movedTokens } = await ui<typeof import("../../../../packages/ui/src/markdown-source-highlight.ts")>("markdown-source-highlight");
const { csvFenceIndex } = await ui<typeof import("../../../../packages/ui/src/csv-fence.ts")>("csv-fence");
const { readingOf } = await ui<typeof import("../../../../packages/ui/src/note-reading.ts")>("note-reading");
const { host } = await realVault({});
const bytes = (text: string) => new TextEncoder().encode(text).length;
const outline = async (source: string) => outlineOf(await unitsOf(host, source), source);
const beginning = async (source: string, limit?: number) => beginningOf(await partsOf(host, source), source, limit);
const picture = async (source: string) => firstPicture(await partsOf(host, source), source);

test("the outline has each heading's level, words and both places", async () => {
  const source = "# Title\n\nText\n## Café\nMore\n### Deep ###\n";
  const items = await outline(source);
  assert.deepEqual(items.map(({ level, text }) => [level, text]), [[1, "Title"], [2, "Café"], [3, "Deep"]]);
  for (const item of items) assert.equal(item.byte, bytes(source.slice(0, item.offset)));
  // The é before "### Deep" makes the byte offset one larger than the UTF-16 one.
  assert.equal(items[2].byte, items[2].offset + 1);
});

test("the outline leaves out properties, code and what is no heading", async () => {
  const source = ["---", "title: \"# not a heading\"", "---", "# Real", "```md", "# in code", "~~~", "# still code", "```", "~~~~", "## tilde code", "~~~~",
    "#hashtag", "    # indented code", "#", "####### seven", "## After"].join("\n");
  assert.deepEqual((await outline(source)).map((item) => item.text), ["Real", "After"]);
});

test("with a BOM and CRLF the outline points into the Source field's text", async () => {
  const source = "\uFEFF---\r\na: 1\r\n---\r\n# One\r\n## Two\r\n", field = "---\na: 1\n---\n# One\n## Two\n";
  const items = await outline(source);
  assert.deepEqual(items.map((item) => field.slice(item.offset).split("\n")[0]), ["# One", "## Two"]);
  assert.equal(items[1].byte, bytes(source.slice(0, source.indexOf("## Two"))));
});

test("a heading's words lose their marks but keep what links say", async () => {
  const said = async (text: string) => headingWords((await unitsOf(host, `# ${text}\n`))[0]);
  assert.equal(await said("**Bold** and _it_ with `code`"), "Bold and it with code");
  assert.equal(await said("See [[Note|the note]] and [[Other#Part]]"), "See the note and Other › Part");
  assert.equal(await said("A [link](https://example.org) ~~gone~~"), "A link gone");
});

test("a heading in a list is in the outline, one in its code is not", async () => {
  const source = "- ### Café\r\n  2) ## Next ##\n* [x] # Done\n- #tag\n-     # code\n~~~\n- # hidden\n~~~";
  assert.deepEqual((await outline(source)).map(({ level, text, byte }) => [level, text, byte]), [
    [3, "Café", 0], [2, "Next", bytes("- ### Café\r\n")], [1, "Done", bytes("- ### Café\r\n  2) ## Next ##\n")],
  ]);
});

test("the title is a heading right after the properties, never one in them or in code", async () => {
  const title = async (source: string) => titleHeading(await unitsOf(host, source));
  assert.equal(await title("\uFEFF---\r\ntype: Note\r\n---\r\n\r\n# Café *sources* ##\r\n"), "Café sources");
  assert.equal(await title("---\ntype: Note\n--- \n# After\n"), "After");
  assert.equal(await title("Plan\n====\n"), "Plan");
  for (const none of ["Text\n# Later\n", "## Second\n", "```\n# code\n```\n", "---\nx: 1\n", "> # quoted\n", "- # in a list\n", ""]) assert.equal(await title(none), null, none);
});

test("what the window says of a note comes from its properties, not from its text", async () => {
  const read = (source: string) => readingOf(host, "A.md", source);
  assert.equal((await read("\uFEFF---\r\ntype: \"Book\"\r\n---\r\n")).type, "Book");
  assert.equal((await read("---\ntitle: x\ntype: Inbox item # own\n---\n")).type, "Inbox item");
  assert.equal((await read("# A\n---\ntype: Book\n---\n")).type, "");
  const tags = async (yaml: string) => (await read(`---\n${yaml}\n---\n\nText.\n`)).tags;
  assert.deepEqual(await tags("tags: [a, b]"), ["a", "b"]);
  assert.deepEqual(await tags("tags: a, b"), ["a", "b"]);
  assert.deepEqual(await tags("type: Task\ntags:\n  - family\n  - home\ndue: 2026-12-24"), ["family", "home"]);
  assert.deepEqual(await tags("tags:\n- family"), ["family"]);
  assert.deepEqual((await read("No properties.")).tags, []);
});

test("a card gets the words of a note as Markdown, without its properties, title and pictures", async () => {
  assert.equal(await beginning("---\ntype: Book\n---\n# Dune\n\nA *desert* planet.\n\n![[dune.jpg]]\n\n- [ ] read\n"), "A *desert* planet.\n\n- [ ] read");
  assert.equal(await beginning("\uFEFF---\r\ntype: File\r\nfile: \"[[a.png]]\"\r\n---\r\n"), "");
  assert.equal(await beginning("---\n---\nText"), "Text");
  assert.equal(await beginning("Before %%a note to self%%after<!-- x -->\n").then((text) => text.replace(/<!--.*-->/, "")), "Before after");
  // What only looks like a comment, a picture or a title stays what it is.
  assert.equal(await beginning("Text `![[a.png]] %%x%%`\n\n```md\n# no title\n%%kept%%\n```\n"), "Text `![[a.png]] %%x%%`\n\n```md\n# no title\n%%kept%%\n```");
});

test("live blocks are left out and a cut never leaves a fence open", async () => {
  assert.equal(await beginning("One\n```tasks\nnot done\n```\nTwo\n"), "One\n\nTwo");
  assert.equal(await beginning("```js\nlet a = 1;\nlet b = 2;\n```\n", 18), "```js\nlet a = 1;\n```");
  const long = await beginning(`${"word ".repeat(400)}\n`, 100);
  assert.ok(long.length <= 101 && long.endsWith("…"), long);
});

test("the first picture in the text is the card's, and one written in code is not", async () => {
  assert.equal(await picture("x\n\n![[a b.webp|300]]\n"), "[[a b.webp]]");
  assert.equal(await picture("![one](img/a.jpg \"A\")"), "![one](img/a.jpg \"A\")");
  assert.equal(await picture("> ![one](https://example.com/x)"), "![one](https://example.com/x)");
  assert.equal(await picture("![[Note]] ![[Table.csv]]"), null);
  assert.equal(await picture("````\n```\n![[a.png]]\n```\n````\n`![[b.png]]`"), null);
});

test("a card's words are short and plain, without properties and code", async () => {
  const source = "---\ntags: [daily]\ntitle: Café\n---\n\n# Today\n\nMet [[Ada]] at 10.\n\n```js\nconst x = 1;\n```\n\nDone.";
  assert.equal(await snippetOf(host, source), "Today Met Ada at 10. Done.");
  assert.equal(await snippetOf(host, source, { title: "today" }), "Met Ada at 10. Done.");
  assert.equal(await snippetOf(host, "Area:\r\n\r\n$$\r\na^2\r\n$$\r\n"), "Area: a^2");
  assert.ok((await snippetOf(host, "word ".repeat(80), { limit: 20 })).endsWith("…"));
});

test("an artifact's preview is plain text without properties, code, comments or marks", async () => {
  const source = "---\nsecret: 1\n---\n# Plan\n\n> [!note] Hello **there** and [[Folder/Page#Part|a page]], [[Folder/Other]]\n\n```js\nsecret()\n```\n<!-- hidden\nlines -->\n- [ ] Pack [due:: 2026-12-24]\n- [x] Done\n\n| a | b |\n|---|---|\n\n![[image.png]]\nsnake_case_name stays";
  assert.equal(await previewOf(host, source, "Plan"), "Hello there and a page, Other\n☐ Pack\n☑ Done\na · b\nsnake_case_name stays");
  assert.ok((await previewOf(host, "word ".repeat(400))).length <= 481);
  // A paragraph is one line, as in the note; a break of its own is one here.
  assert.equal(await previewOf(host, "one\ntwo  \nthree\n\nfour", "", 480, 2), "one two\nthree");
});

/** The words around the piece between the two § marks. */
const around = (marked: string) => {
  const start = bytes(marked.slice(0, marked.indexOf("§"))), end = bytes(marked.slice(0, marked.lastIndexOf("§")).replace("§", ""));
  return wordsAround(host, marked.replace(/§/g, ""), start, end);
};

test("a backlink's words are shown without their Markdown, and the link stays marked", async () => {
  assert.deepEqual(await around("- [ ] Ask **Žofie** about §[[People/Plan B#Part|the plan]]§ in `x_y`"), { before: "Ask Žofie about ", hit: "the plan", after: " in x_y" });
  assert.deepEqual(await around("## See §[[Plan]]§ and [the *site*](https://a.b/c_(d))"), { before: "See ", hit: "Plan", after: " and the site" });
  assert.deepEqual(await around("> [!note] Read §![[a/Plan|card: my plan]]§ ==now=="), { before: "Read ", hit: "card: my plan", after: " now" });
  assert.deepEqual(await around("Talk to §Ada§ soon"), { before: "Talk to ", hit: "Ada", after: " soon" });
  for (const text of ["a * b", "snake_case_name", "2 < 3", "5 | 6", "[note] (x)"]) assert.equal((await wordsAround(host, text, 99, 99)).before, text);
  assert.equal((await wordsAround(host, "\\*not bold\\*", 99, 99)).before, "*not bold*");
});

test("tokens join back to exactly the source, and each piece has its colour", async () => {
  const sample = "\uFEFF---\r\ntags: [a]\r\n---\r\n# Title\r\n\r\n> - [ ] a **b** `c` [[d]] #tag\r\n\r\n```js\r\nlet x = `y`;\r\n```\r\n$$\r\nx\r\n$$\r\n\r\n---\r\ntail";
  const tokens = await readTokens(host, sample);
  assert.equal(tokens.map((token) => token.text).join(""), sample);
  assert.equal((await readTokens(host, "")).length, 0);
  const kind = (text: string) => tokens.find((token) => token.text === text)?.kind;
  for (const [text, wanted] of [["# ", "heading-mark"], ["Title", "heading"], ["> ", "quote-mark"], ["- [ ] ", "list-mark"], ["**b**", "strong"], ["`c`", "code"], ["[[d]]", "link"],
    ["#tag", "tag"], ["```js", "fence"], ["let x = `y`;", "codeblock"], ["tags: [a]", "property"], ["x", "math"]]) assert.equal(kind(text), wanted, text);
  assert.deepEqual(tokens.filter((token) => token.text === "---").map((token) => token.kind), ["meta", "meta", "rule"].slice(tokens.some(({ text }) => text === "\uFEFF---") ? 1 : 0));
  // While a change is read, its text shows at once and all of it is there.
  for (const [from, to] of [["Title", "Titled"], ["**b**", ""], ["tail", "tail\r\nmore"], [sample, "x"]]) {
    const after = sample.replace(from, () => to);
    assert.equal(movedTokens(tokens, sample, after).map((token) => token.text).join(""), after);
  }
});

test("a CSV table is found by its bytes, and one shown inside other code is none", async () => {
  const index = async (source: string, needle: string) => csvFenceIndex(source, await unitsOf(host, source), bytes(source.slice(0, source.indexOf(needle))));
  const unicode = `${"🚰".repeat(10)}\n\`\`\`csv\nA,B\n1,2\n\`\`\`\n`;
  assert.equal(await index(unicode, "```"), 0);
  const two = "Příliš žluťoučký kůň 🚰\n```csv\nA,B\n1,2\n```\n\n```tsv\nX\tY\n3\t4\n```\n";
  assert.deepEqual([await index(two, "```csv"), await index(two, "```tsv")], [0, 1]);
  assert.equal(await index("Intro\r\n\r\n```csv\r\nA,B\r\n1,2\r\n```\r\n", "```"), 0);
  assert.equal(await index("````md\n```csv\na\n```\n````\n\n~~~csv\nb\n~~~\n", "~~~csv"), 0);
});

test("a capture is read by its first line", async () => {
  const { captureRest, captureText } = await ui<typeof import("../../../../packages/ui/src/inbox-finish.ts")>("inbox-finish");
  const rest = async (source: string, title: string) => captureRest(await capturedOf(host, source), title);
  assert.equal(await rest("---\ninbox: app\n---\n\n# Call Ada\n\nShe asked.\nTwice.\n\n", "Call Ada"), "She asked.\nTwice.");
  assert.equal(await rest("Call Ada about it\nShe asked.", "Call Ada"), "Call Ada about it\nShe asked.");
  assert.equal(await rest("Call Ada", "Call Ada"), "");
  const line = "Kniha: Duna od Franka Herberta";
  const text = async (body: string, title: string, chosen: string) => captureText(await capturedOf(host, `---\ninbox: capture\ntitle: x\n---\n${body}`), title, chosen);
  assert.equal(await text(`# ${line}\n\nMore\n`, line, line), "More");
  assert.equal(await text(`# ${line}\n\nMore\n`, line, "Duna"), `${line}\n\nMore`, "who wrote it would be lost");
  assert.equal(await text(`${line}\n`, line, "Duna"), line);
  assert.equal(await text("# Trip plan\nTrip plan for May\n", "Trip plan", "Holiday"), "Trip plan\n\nTrip plan for May", "the next line begins the same");
  assert.equal(await text("Trip plan for May\n", "Trip plan", "Holiday"), "Trip plan for May");
  assert.equal(await text("Only the text\n", line, "Duna"), `${line}\n\nOnly the text`);
  assert.equal(await text("A long first line that goes on and on\n", "A long first line…", "Long"), "A long first line that goes on and on");
  assert.equal((await capturedOf(host, "---\ntitle: Idea\ninbox: agent\n---\n\nIdea body.\n")).body, "Idea body.\n");
  assert.equal((await capturedOf(host, "# No properties\n")).body, "# No properties\n");
});

test("the Inbox shows what stands under a capture's title, in plain words", async () => {
  const { captureExcerpt, taskLineOf } = await ui<typeof import("../../../../packages/ui/src/inbox-model.ts")>("inbox-model");
  assert.equal(await captureExcerpt(host, "---\ninbox: app\n---\n\nCall Eva\n- [ ] about **the** [[Plan|plan]]\n\nand [the site](https://example.com)\n", "Call Eva"), "about the plan and the site");
  assert.equal(await captureExcerpt(host, "---\ninbox: app\n---\n\nOnly a title\n", "Only a title"), "");
  assert.equal(await captureExcerpt(host, "# Heading\n\nBody", "Other"), "Heading Body");
  assert.equal(await taskLineOf(host, "---\ninbox: mobile\n---\n\n# Phone capture\n\nPhotograph   the nameplate.\nMore.\n"), "Photograph the nameplate.");
  assert.equal(await taskLineOf(host, "---\ninbox: x\n---\n\n# Only a heading\n"), "");
});

test("a text under a task reads as plain words, without the tasks in it", async () => {
  const { plainDetail } = await ui<typeof import("../../../../packages/ui/src/tasks-model.ts")>("tasks-model");
  assert.equal(await plainDetail(host, "Use **grain 120**, see [[Notes/Plan|the plan]].\n\n- buy paper\n  - [ ] Ask Jan #task [priority:: high]\n1. sand"), "Use grain 120, see the plan. · buy paper · sand");
  assert.equal(await plainDetail(host, "- [x] Only a task"), "");
});

test("a fence owns a canvas card only when it is all the card holds", async () => {
  const { soleFence, TASKS_TEXT } = await ui<typeof import("../../../../packages/ui/src/canvas-embed.ts")>("canvas-embed");
  assert.deepEqual(await soleFence(host, TASKS_TEXT), { kind: "tasks", body: "not done\nsort by due" });
  assert.deepEqual(await soleFence(host, "\n```base\nviews: []\n```\n"), { kind: "base", body: "views: []" });
  for (const other of ["Words\n\n```tasks\nnot done\n```", "```tasks\na\n```\n\n```tasks\nb\n```", "```js\n1\n```"]) assert.equal(await soleFence(host, other), null, other);
  // Without an end it is a block up to the end, as in a note.
  assert.deepEqual(await soleFence(host, "```tasks\nnot done"), { kind: "tasks", body: "not done" });
});

test("a picture in a canvas card is found where the file writes it", async () => {
  const { embedsIn } = await ui<typeof import("../../../../packages/ui/src/embed-places.ts")>("embed-places");
  const canvas = JSON.stringify({ nodes: [{ id: "a", type: "text", text: "Ž \"q\"\n\n![[a b.png|80]] `![[no.png]]`\n\n![x](c.png)" }] }, null, 1).replace("Ž", "\\u017d");
  assert.deepEqual((await embedsIn(host, canvas, true)).map(({ start, end, target }) => [canvas.slice(start, end), target]), [["![[a b.png|80]]", "a b.png"], ["![x](c.png)", "c.png"]]);
});

test("what an agent or a skill is called is read as properties are", async () => {
  const files = new Map([[".frostflake/skills/Shorter.md", "---\nauthor: me\ndescription: 'It''s old'\n---\n\nCut it.\n"],
    [".frostflake/assistants/editor-1.md", "---\ncolor: blue\nname: 'It''s Ed'\n---\r\n\r\nBe strict.\n"]]);
  const trash: string[] = [];
  const revision = (text: string) => `r:${text}`;
  const aiFiles = {
    list: async (folder: string) => [...files.keys()].filter((path) => path.startsWith(`${folder}/`)).sort(),
    read: async (paths: string[]) => paths.map((path) => files.has(path) ? { text: files.get(path)!, revision: revision(files.get(path)!) } : null),
    write: async (path: string, text: string, expected: string | null) => {
      if ((files.has(path) ? revision(files.get(path)!) : null) !== expected) throw { kind: "conflict" };
      files.set(path, text);
      return revision(text);
    },
    trash: async (path: string) => { files.delete(path); trash.push(path); return `.trash/${path}`; },
  };
  const own = { ...host, aiFiles, blocks: host.blocks.bind(host), properties: host.properties.bind(host), planPropertyEdit: host.planPropertyEdit!.bind(host) } as unknown as typeof host;
  const { loadSkills, saveSkill, trashSkill } = await ui<typeof import("../../../../packages/ui/src/ai-skills.ts")>("ai-skills");
  const [skill] = await loadSkills(own);
  assert.deepEqual([skill.name, skill.description, skill.instruction], ["Shorter", "It's old", "Cut it."]);
  const saved = await saveSkill(own, { name: "Make it shorter", description: 'Half: "as" long', instruction: "Halve it.\n" }, skill);
  assert.match(files.get(saved.path)!, /^---\nauthor: me\ndescription: .*\n---\n\nHalve it\.\n$/);
  assert.deepEqual(trash, [".frostflake/skills/Shorter.md"], "the old file is recoverable");
  assert.equal((await loadSkills(own))[0].description, 'Half: "as" long');
  await assert.rejects(saveSkill(own, { name: "make it SHORTER", description: "", instruction: "x" }), /already has this name/);
  await assert.rejects(saveSkill(own, { name: "../x", description: "", instruction: "x" }), /name/);
  await trashSkill(own, saved);
  assert.equal((await loadSkills(own)).length, 0);

  const { loadAssistants, saveAssistant, saveMemory, trashAssistant } = await ui<typeof import("../../../../packages/ui/src/ai-assistants.ts")>("ai-assistants");
  const at = ".frostflake/assistants/editor-1.md";
  const editor = (await loadAssistants(own))[1];
  assert.deepEqual([editor.id, editor.name, editor.prompt], ["editor-1", "It's Ed", "Be strict."]);
  await assert.rejects(saveAssistant(own, { id: "other-1", name: "it's ed", prompt: "" }), /already has this name/);
  await assert.rejects(saveAssistant(own, { id: "other-1", name: " ", prompt: "" }), /name/);
  const kept = await saveAssistant(own, { id: editor.id, name: "Ed", prompt: "Be kind." }, editor);
  assert.match(files.get(at)!, /^---\ncolor: blue\nname: "?Ed"?\n---\n\nBe kind\.\n$/);
  await assert.rejects(saveAssistant(own, { id: editor.id, name: "Old", prompt: "stale" }, editor), { kind: "conflict" });
  const quoted = await saveAssistant(own, { id: editor.id, name: 'A "b"\nc', prompt: "P" }, kept);
  assert.equal((await loadAssistants(own))[1].name, 'A "b" c');
  await saveMemory(own, editor.id, "- One", null);
  trash.length = 0;
  await trashAssistant(own, quoted);
  assert.deepEqual(trash.sort(), [at, ".frostflake/memory/editor-1.md"]);
});

test("a template gets the title and the type the note says it has", async () => {
  const insert = async (target: string) => {
    const vault = await realVault({ "Notes/Plan B.md": target, "Templates/T.md": "{{title}}/{{type}}" });
    const note = await vault.host.readNote("Notes/Plan B.md");
    await vault.host.insertTemplate!({ path: note.path, revision: note.revision, templatePath: "Templates/T.md", atByte: bytes(target) });
    return (await vault.text(note.path)).slice(target.length).trim();
  };
  assert.equal(await insert("---\ntype: \"Trip\" # own\n---\n# *Winter* trip #\n\n"), "Winter trip/Trip");
  // Neither a heading in code nor a line of the text that looks like a property.
  assert.equal(await insert("Text\n\n```sh\n# comment\n```\n\ntype: no\n\n"), "Plan B/");
});

test("the properties of a note end where the core says", async () => {
  assert.equal(await propertiesOf(host, "---\na: 1\n...\nText\n"), "---\na: 1\n...\n");
  assert.equal(await propertiesOf(host, "---\na: 1\n--- \t\nText\n"), "---\na: 1\n--- \t\n");
  assert.equal(await propertiesOf(host, "---\na: 1\n\nText\n"), "");
});
