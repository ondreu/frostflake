// The cases of web_note_editor_probe.mjs. Each opens its own synthetic vault.
import assert from "node:assert/strict";

const MERMAID = "```mermaid\nflowchart TD\n  A[Start] --> B[Finish]\n```";
const TABLE = "| A | B | C |\n| --- | --- | --- |\n| 1 | b1 | c1 |\n| 2 | b2 | c2 |\n| 3 | b3 | c3 |\n";

const box = (locator) => locator.boundingBox();

/** Picks up `handle` and carries it to a point, step by step; `release` drops it there. */
async function carry(r, handle, x, y) {
  const at = await box(handle);
  await r.page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await r.page.mouse.down();
  await r.page.mouse.move(at.x + at.width / 2 + 12, at.y + at.height / 2 + 12, { steps: 3 });
  await r.page.mouse.move(x, y, { steps: 8 });
  await r.wait(80);
}
const release = async (r) => { await r.page.mouse.up(); await r.wait(300); };

async function grip(r, index) {
  await r.block(index).hover();
  return r.block(index).locator(".block-grip");
}

/** The blocks by their first words, for reading an order. */
const order = async (r) => (await r.look()).filter((block) => block.type !== "paragraph" || block.text)
  .map((block) => block.type === "fence" ? "diagram" : block.text);

const dropLine = (r) => r.page.locator(".block-drop-indicator");

/** Where the edge a table cell wears as the drop line is, in the page. */
const tableLine = (r, scope, kind) => r.page.locator(scope).evaluate((node, kind) => {
  const cell = node.querySelector(`[data-drop^="${kind}"]`);
  if (!cell) return null;
  const { left, right, top, bottom } = cell.getBoundingClientRect();
  const after = cell.dataset.drop.endsWith("after");
  return kind === "row" ? (after ? bottom : top) : after ? right : left;
}, kind);

const drag = [
  {
    name: "drag: the handle stays while a slow hand goes to it, over the gap or from the margin",
    notes: { "H.md": "First words.\n\nSecond words.\n\nThird words.\n" },
    async run(r) {
      await r.note("H.md");
      const shown = () => r.page.locator(".block-tools").evaluateAll((all) => all.flatMap((each, index) => getComputedStyle(each).display === "none" ? [] : [index]));
      const text = await r.block(1).boundingBox();
      const middle = text.y + text.height / 2;
      await r.page.mouse.move(text.x + 40, middle);
      await r.wait(60);
      for (let x = text.x + 10; x > text.x - 20; x -= 2) {
        await r.page.mouse.move(x, middle);
        await r.wait(20);
        assert.deepEqual(await shown(), [1], `${Math.round(x - text.x)} px from the text`);
      }
      assert.ok(await r.page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest(".block-grip"), [text.x - 2, middle]), "a press beside the text takes the handle");
      const last = await r.block(2).boundingBox();
      // Down the margin, between the blocks too, there is always exactly one.
      for (let y = text.y + 4; y < last.y + 8; y += 3) {
        await r.page.mouse.move(text.x - 24, y);
        await r.wait(20);
        assert.equal((await shown()).length, 1, `${Math.round(y - text.y)} px under the block's top`);
      }
      assert.deepEqual(await shown(), [2]);
      await r.page.mouse.move(text.x + text.width + 200, last.y + 300);
      await r.wait(60);
      await r.page.mouse.move(text.x - 24, middle);
      await r.wait(60);
      assert.deepEqual(await shown(), [1], "from the margin");
    },
  },
  {
    name: "drag: a table row lands on the line, down and up",
    notes: { "T.md": `Intro.\n\n${TABLE}` },
    async run(r) {
      await r.note("T.md");
      const table = r.page.locator(".note-table").first();
      const row = (n) => table.locator("tr").nth(n);
      // Down: just past the middle of row 2, so the line stands under it.
      await row(1).hover();
      let under = await box(row(2));
      await carry(r, table.getByRole("button", { name: "Row 1", exact: true }), under.x + 40, under.y + under.height * 0.7);
      assert.ok(Math.abs(await tableLine(r, ".note-table", "row") - (under.y + under.height)) < 3, "the line is under the row");
      await r.shot("table-row-drop");
      await release(r);
      await r.saved("Intro.\n\n| A | B | C |\n| --- | --- | --- |\n| 2 | b2 | c2 |\n| 1 | b1 | c1 |\n| 3 | b3 | c3 |\n");
      // The upper half of the next row is where it already is: no line, and nothing moves.
      await row(1).hover();
      under = await box(row(2));
      await carry(r, table.getByRole("button", { name: "Row 1", exact: true }), under.x + 40, under.y + under.height * 0.3);
      assert.equal(await tableLine(r, ".note-table", "row"), null, "no line where nothing moves");
      await release(r);
      // Up: the last row to the top of the body.
      await row(3).hover();
      const first = await box(row(1));
      await carry(r, table.getByRole("button", { name: "Row 3", exact: true }), first.x + 40, first.y + first.height * 0.3);
      assert.ok(Math.abs(await tableLine(r, ".note-table", "row") - first.y) < 3, "the line is above the row");
      await release(r);
      await r.saved("Intro.\n\n| A | B | C |\n| --- | --- | --- |\n| 3 | b3 | c3 |\n| 2 | b2 | c2 |\n| 1 | b1 | c1 |\n");
    },
  },
  {
    name: "drag: a table column lands on the line, also after the last",
    notes: { "T.md": `Intro.\n\n${TABLE}` },
    async run(r) {
      await r.note("T.md");
      const table = r.page.locator(".note-table").first();
      const cell = (n) => table.locator("tr").first().locator("th, td").nth(n);
      await cell(0).hover();
      const over = await box(cell(1));
      await carry(r, table.getByRole("button", { name: "Column 1", exact: true }), over.x + over.width * 0.7, over.y + 10);
      assert.ok(Math.abs(await tableLine(r, ".note-table", "column") - (over.x + over.width)) < 3, "the line is right of the column");
      await release(r);
      await r.saved("Intro.\n\n| B | A | C |\n| --- | --- | --- |\n| b1 | 1 | c1 |\n| b2 | 2 | c2 |\n| b3 | 3 | c3 |\n");
      await cell(0).hover();
      const last = await box(cell(2));
      await carry(r, table.getByRole("button", { name: "Column 1", exact: true }), last.x + last.width * 0.8, last.y + 10);
      await release(r);
      await r.saved("Intro.\n\n| A | C | B |\n| --- | --- | --- |\n| 1 | c1 | b1 |\n| 2 | c2 | b2 |\n| 3 | c3 | b3 |\n");
    },
  },
  {
    name: "drag: a block follows a pointer left of the note, with one line between two blocks",
    notes: { "B.md": "One.\n\nTwo.\n\nThree.\n\nFour.\n" },
    async run(r) {
      await r.note("B.md");
      const pane = await box(r.page.locator(".doc-scroll").first());
      const [two, three] = [await box(r.block(1)), await box(r.block(2))];
      await carry(r, await grip(r, 0), pane.x + 6, two.y + two.height - 3);
      assert.equal(await dropLine(r).count(), 1, "one line");
      const below = await box(dropLine(r));
      await r.shot("block-drop-left");
      await r.page.mouse.move(pane.x + 6, three.y + 3, { steps: 3 });
      await r.wait(60);
      const above = await box(dropLine(r));
      assert.deepEqual([above.x, above.y], [below.x, below.y], "under one block and above the next is the same place");
      assert.ok(above.y >= two.y + two.height - 2 && above.y <= three.y + 2, "and it is between them");
      await release(r);
      await r.saved("Two.\n\nOne.\n\nThree.\n\nFour.\n");
      assert.equal(await dropLine(r).count(), 0, "the line is gone");
    },
  },
  {
    name: "drag: a Mermaid block moves by its handle, past the text and into the margin",
    notes: { "M.md": `One.\n\n${MERMAID}\n\nTwo.\n\nThree.\n` },
    async run(r) {
      await r.note("M.md");
      await r.block(1).locator("svg").first().waitFor();
      await r.wait(200);
      const pane = await box(r.page.locator(".doc-scroll").first());
      let to = await box(r.block(3));
      await carry(r, await grip(r, 1), pane.x + 20, to.y + to.height + 60);
      await release(r);
      await r.saved(`One.\n\nTwo.\n\nThree.\n\n${MERMAID}\n`);
      await r.block(3).locator("svg").first().waitFor();
      await r.wait(200);
      to = await box(r.block(0));
      await carry(r, await grip(r, 3), pane.x + 20, to.y - 10);
      await release(r);
      await r.saved(`${MERMAID}\n\nOne.\n\nTwo.\n\nThree.\n`);
      assert.deepEqual(await order(r), ["diagram", "One.", "Two.", "Three."]);
    },
  },
];

const title = [
  {
    name: "title: it has no handle, and Ctrl+A takes the text below it",
    notes: { "Plan.md": "---\nstatus: draft\n---\n# Plan\n\nOne.\n\nTwo.\n" },
    async run(r) {
      await r.note("Plan.md");
      await r.block(0).hover();
      assert.equal(await r.block(0).locator(".block-grip").count(), 0, "the title has no handle");
      assert.equal(await r.block(1).locator(".block-grip").count(), 1, "a paragraph has one");
      await r.click(1);
      await r.press("ControlOrMeta+a", "ControlOrMeta+a");
      assert.equal(await r.block(0).evaluate((node) => !!node.closest(".block-selected") || !!node.querySelector(".block-selected")), false, "the title is not selected");
      await r.shot("select-all");
      await r.press("ControlOrMeta+c");
      assert.equal(await r.clipboard(), "One.\n\nTwo.", "copied without the title and the properties");
      await r.press("Delete");
      await r.type("New.");
      await r.saved("---\nstatus: draft\n---\n# Plan\n\nNew.\n");
    },
  },
  {
    name: "title: nothing is dropped above it and it stays a title",
    notes: { "Plan.md": "# Plan\n\nOne.\n\nTwo.\n" },
    async run(r) {
      await r.note("Plan.md");
      const head = await box(r.block(0));
      await carry(r, await grip(r, 2), head.x + 60, head.y + 2);
      await release(r);
      await r.saved("# Plan\n\nTwo.\n\nOne.\n");
      await r.click(0, 0);
      await r.press("Backspace");
      await r.press("Alt+Shift+ArrowDown");
      await r.wait(300);
      await r.saved("# Plan\n\nTwo.\n\nOne.\n");
    },
  },
  {
    name: "title: the file's name, or the heading that says the same, and never both",
    notes: { "Meeting notes.md": "# Meeting: notes\n\nBody.\n", "2026-12-05.md": "# Saturday\n\nBody.\n", "Bare.md": "Body.\n" },
    async run(r) {
      const big = () => r.page.locator(".note-header h1, .preview h1").allInnerTexts();
      await r.note("Meeting notes.md");
      assert.deepEqual(await big(), ["Meeting: notes"]);
      await r.note("2026-12-05.md");
      assert.deepEqual(await big(), ["2026-12-05", "Saturday"], "another name is the title, and the heading one of the text");
      const [name, tags, heading] = await Promise.all([".note-header h1", ".note-tags", ".preview h1"].map((part) => r.page.locator(part).first().boundingBox()));
      assert.ok(name.y < tags.y && tags.y < heading.y, "the tags belong to the title");
      await r.shot("title-other-file-name");
      await r.note("Bare.md");
      assert.deepEqual(await big(), ["Bare"]);
    },
  },
];

const properties = [
  ...[false, true].map((phone) => ({
    name: `properties: an item of a list is written anew in its place (${phone ? "phone" : "desktop"})`, phone,
    notes: { "List.md": "---\nplaces:\n  - Brno\n  - Prag\n  - Ostrava\n---\nText.\n" },
    async run(r) {
      await r.note("List.md");
      const item = (name) => r.page.getByRole("button", { name: `Edit ${name}`, exact: true });
      // Folded under the title until they are wanted.
      if (!await item("Prag").isVisible()) await r.page.getByText(/^Properties · 1$/).click();
      await item("Prag").click();
      const field = r.page.getByRole("textbox", { name: "Edit Prag", exact: true });
      await field.fill("Praha");
      await field.press("Enter");
      await r.saved("---\nplaces: [Brno, Praha, Ostrava]\n---\nText.\n");
      await item("Brno").click();
      await r.page.getByRole("textbox", { name: "Edit Brno", exact: true }).fill("Nowhere");
      await r.page.keyboard.press("Escape");
      await item("Brno").waitFor();
      await r.saved("---\nplaces: [Brno, Praha, Ostrava]\n---\nText.\n");
    },
  })),
];

const code = [
  ...[false, true].map((phone) => ({
    name: `code: a press anywhere in an empty block writes into it (${phone ? "phone" : "desktop"})`, phone,
    notes: { "Code.md": "Before.\n\n```\n```\n\n```js\n\n```\n\nAfter.\n" },
    async run(r) {
      await r.note("Code.md");
      for (const [index, part] of [[0, .12], [1, .9]]) {
        const box = await r.page.locator(".k-fence .u-code").nth(index).boundingBox();
        const at = [box.x + box.width * .8, box.y + box.height * part];
        await (phone ? r.page.touchscreen.tap(...at) : r.page.mouse.click(...at));
        await r.wait(150);
        await r.page.keyboard.type(`line ${index}`);
      }
      await r.saved("Before.\n\n```\nline 0\n```\n\n```js\nline 1\n```\n\nAfter.\n");
    },
  })),
];

const menu = (r) => r.page.locator(".slash-menu");
const chosen = (r) => menu(r).locator('[aria-selected="true"]');
/** A local calendar day `ahead` of today, as the browser on this machine counts it. */
const dayAhead = (r, ahead) => r.page.evaluate((ahead) => {
  const now = new Date();
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}, ahead);

const slash = [
  ...[false, true].map((phone) => ({
    name: `slash: the arrow keys keep the chosen row in sight (${phone ? "phone" : "desktop"})`,
    phone,
    notes: { "S.md": "One.\n" },
    async run(r) {
      await r.note("S.md");
      await r.click(0);
      await r.type(" /");
      await menu(r).waitFor();
      // The pointer rests on the card: rows that scroll under it must not take over.
      const card = await box(menu(r));
      if (!phone) { await r.page.mouse.move(card.x + 60, card.y + 80); await r.page.mouse.move(card.x + 61, card.y + 81); }
      await r.press("ArrowDown");
      let last = await chosen(r).getAttribute("data-slash-id");
      for (let i = 0; i < 22; i += 1) {
        await r.press("ArrowDown");
        await r.wait(30);
        const id = await chosen(r).getAttribute("data-slash-id");
        // Measured together: on a phone the card still moves while the keyboard's bar comes in.
        const [row, card] = await chosen(r).evaluate((node) => [node, node.closest('[role="listbox"], .slash-menu')].map((each) => {
          const { y, height } = each.getBoundingClientRect();
          return { y, height };
        }));
        assert.notEqual(id, last, "the choice moves");
        assert.ok(row.y >= card.y - 1 && row.y + row.height <= card.y + card.height + 1, `${id} is in the card`);
        last = id;
      }
      await r.shot(`slash-scrolled-${phone ? "phone" : "desktop"}`);
    },
  })),
  {
    name: "slash: a template takes the place of what was typed",
    notes: { "S.md": "Before.\n\nX\n\nAfter.\n", "Templates/Call.md": "Called them.\n" },
    async run(r) {
      await r.note("S.md");
      await r.click(1);
      await r.press("Backspace");
      await r.type("/template");
      await r.press("Enter");
      await r.page.locator('.slash-menu[data-slash-kind="templates"] .slash-item').first().waitFor();
      await r.press("Enter");
      for (let i = 0; i < 40 && !(await r.source()).includes("Called"); i += 1) await r.wait(80);
      const text = await r.source();
      assert.doesNotMatch(text, /\/template/, "nothing of the query is left");
      assert.ok(text.startsWith("Before.\n\n") && text.trimEnd().endsWith("After."), "the text around it stays");
    },
  },
  ...[["template", "templates", "Called them."], ["code", "languages", "```"]].flatMap(([word, kind, made]) => ["ArrowRight", "End", "Control+End"].map((key) => ({
    name: `slash: ${key} while choosing from /${word} takes nothing after it`,
    notes: { "S.md": "Before.\n\nX After it.\n\nLast.\n", "Templates/Call.md": "Called them.\n" },
    async run(r) {
      await r.note("S.md");
      await r.click(1);
      await r.press("Home");
      await r.press("Delete");
      await r.type(`/${word}`);
      await r.press("Enter");
      await r.page.locator(`.slash-menu[data-slash-kind="${kind}"]`).waitFor();
      await r.press(key);
      await r.page.locator(".slash-menu").waitFor({ state: "detached" });
      await r.press("Enter");
      await r.wait(900);
      const text = await r.source();
      assert.ok(!text.includes(made), "nothing is put in once the caret left the query");
      assert.equal(text.replace(/\s+/g, " ").trim(), `Before. /${word} After it. Last.`, "every word stays");
    },
  }))),
  {
    name: "slash: heading 4, by the menu and by Turn into",
    notes: { "S.md": "One.\n\nTwo.\n" },
    async run(r) {
      await r.note("S.md");
      await r.click(0);
      await r.press("Enter");
      await r.type("/h4");
      await r.press("Enter");
      await r.type("Small");
      await r.saved("One.\n\n#### Small\n\nTwo.\n");
      await (await grip(r, 2)).click();
      await r.page.getByRole("menuitem", { name: /Turn into/ }).first().click().catch(() => {});
      await r.page.getByRole("menuitem", { name: "Heading 4" }).or(r.page.getByRole("menuitemradio", { name: "Heading 4" })).first().click();
      await r.saved("One.\n\n#### Small\n\n#### Two.\n");
    },
  },
  ...[false, true].map((phone) => ({
    name: `slash: a math block is written and drawn (${phone ? "phone" : "desktop"})`,
    phone,
    notes: { "S.md": "One.\n\nTwo.\n" },
    async run(r) {
      await r.note("S.md");
      await r.click(0);
      await r.press("Enter");
      await r.type("/math");
      await r.press("Enter");
      const field = r.page.getByRole("textbox", { name: "Formula in LaTeX" });
      await field.waitFor();
      await r.type("E = mc^2");
      await r.page.locator(".block-source > :first-child .katex").first().waitFor();
      await r.shot(`math-writing-${phone ? "phone" : "desktop"}`);
      await r.page.locator(".block-source").getByRole("button", { name: "Done" }).click();
      await r.saved("One.\n\n$$\nE = mc^2\n$$\n\nTwo.\n");
      await r.page.locator(".k-math_block .katex").first().waitFor();
      // A click moves nothing; a double click opens the formula again, and the drawing follows the change.
      await r.page.locator(".k-math_block .u-math-display").first().click();
      await r.wait(600);
      assert.equal(await field.count(), 0);
      await r.page.locator(".k-math_block .u-math-display").first().dblclick();
      await field.waitFor();
      assert.equal(await field.inputValue(), "E = mc^2");
      await field.fill("a^2 + b^2");
      await r.press("Escape");
      await r.saved("One.\n\n$$\na^2 + b^2\n$$\n\nTwo.\n");
      await r.page.waitForFunction(() => document.querySelector(".k-math_block > .u-math-display .katex")?.textContent.includes("b"));
    },
  })),
  {
    name: "slash: a math block typed or pasted is drawn at once",
    notes: { "S.md": "One.\n" },
    async run(r) {
      await r.note("S.md");
      await r.click(0);
      await r.press("Enter");
      await r.paste("$$\nx + y\n$$\n\nAfter.");
      await r.page.locator(".k-math_block .katex").first().waitFor({ timeout: 3000 });
      await r.saved("One.\n\n$$\nx + y\n$$\n\nAfter.\n");
    },
  },
];

const dates = [
  ...[false, true].map((phone) => ({
    name: `dates: /today, /tomorrow, a weekday and /date insert a date link (${phone ? "phone" : "desktop"})`,
    phone,
    notes: { "D.md": "Due\n" },
    async run(r) {
      await r.note("D.md");
      await r.click(0);
      const [today, tomorrow, later] = await Promise.all([0, 1, 10].map((ahead) => dayAhead(r, ahead)));
      await r.type(" /today");
      await r.press("Enter");
      await r.type(" /tom");
      await r.press("Enter");
      await r.saved(`Due [[${today}]] [[${tomorrow}]]\n`);
      await r.type(" /mon");
      await r.press("Enter");
      const next = (await r.page.evaluate(() => (1 - new Date().getDay() + 6) % 7 + 1));
      const monday = await dayAhead(r, next);
      await r.saved(`Due [[${today}]] [[${tomorrow}]] [[${monday}]]\n`);
      await r.type(" /date");
      // "Date…" is the row of that name, whatever else mentions dates.
      await menu(r).locator('[data-slash-id="date"]').waitFor();
      while (await chosen(r).getAttribute("data-slash-id") !== "date") await r.press("ArrowDown");
      await r.press("Enter");
      const picker = r.page.getByRole("dialog", { name: "Choose a date" });
      await picker.waitFor();
      await r.shot(`date-picker-${phone ? "phone" : "desktop"}`);
      if (!await picker.locator(`[data-day="${later}"]`).count()) await picker.getByRole("button", { name: "Next month" }).click();
      await picker.locator(`[data-day="${later}"]`).click();
      await r.wait(100);
      await r.type(" end");
      await r.saved(`Due [[${today}]] [[${tomorrow}]] [[${monday}]] [[${later}]] end\n`);
    },
  })),
  {
    name: "dates: a picker closed without a date leaves the line as it was",
    notes: { "D.md": "Due\n" },
    async run(r) {
      await r.note("D.md");
      await r.click(0);
      await r.type(" /date…");
      await r.press("Enter");
      await r.page.getByRole("dialog", { name: "Choose a date" }).waitFor();
      await r.press("Escape");
      await r.wait(100);
      await r.type("soon");
      await r.saved("Due soon\n");
    },
  },
  {
    name: "dates: following a day without a note opens that day's note",
    notes: { "D.md": "See [[2031-02-03]].\n" },
    async run(r) {
      await r.note("D.md");
      await r.page.locator(".preview .ProseMirror .wikilink").first().click();
      await r.page.waitForFunction(() => /2031-02-03/.test(document.querySelector(".note-header")?.getAttribute("data-path") ?? ""));
      assert.equal(await r.source("D.md"), "See [[2031-02-03]].\n");
    },
  },
];

const mentions = [
  ...[false, true].map((phone) => ({
    name: `mention: @ makes a new object and links it (${phone ? "phone" : "desktop"})`,
    phone,
    notes: {
      "N.md": "With\n", "Beta.md": "Beta.\n",
      "Templates/Person.md": "---\ntype: Person\nfrostflake:\n  plural: People\ncompany:\n---\n\n# {{title}}\n",
    },
    async run(r) {
      await r.note("N.md");
      await r.click(0);
      await r.type(" @");
      await menu(r).waitFor();
      assert.equal(await menu(r).locator(".slash-item").first().getAttribute("data-slash-id"), "new-object", "it is the first entry");
      await r.shot(`mention-${phone ? "phone" : "desktop"}`);
      await r.type("+Ada");
      assert.equal(await menu(r).locator(".slash-item").count(), 1, "@+ asks for a new object alone");
      await r.press("Enter");
      const card = r.page.locator("dialog.bv-pop");
      await card.locator('[data-new-type="Person"]').waitFor();
      await r.shot(`new-object-type-${phone ? "phone" : "desktop"}`);
      await card.locator('[data-new-type="Person"]').click();
      // The typed name is the object's name; nothing is asked again.
      await r.saved("With [[Ada]]\n");
      assert.match(await r.source("People/Ada.md"), /type: Person/);
      // The caret comes back once the card has closed; under load the note is saved sooner.
      await r.page.waitForFunction(() => document.activeElement?.closest(".ProseMirror"));
      await r.type(" @Bet");
      await menu(r).locator(".slash-item", { hasText: "Beta" }).first().waitFor();
      await r.press("Enter");
      await r.saved("With [[Ada]] [[Beta]]\n");
    },
  })),
];

mentions.push(...[false, true].map((phone) => ({
  name: `mention: [[ offers the notes, with spaces in the name, beside the line (${phone ? "phone" : "desktop"})`,
  phone,
  notes: { "N.md": `${"Line.\n\n".repeat(phone ? 9 : 12)}With\n`, "Trips/Winter in Abisko.md": "Snow.\n", "Winter coat.md": "Warm.\n" },
  async run(r) {
    await r.note("N.md");
    await r.click(phone ? 9 : 12);
    await r.type(" [[Winter in");
    await menu(r).waitFor();
    await r.page.locator('.slash-item.selected[data-slash-id="Trips/Winter in Abisko.md"]').waitFor();
    const line = await r.page.evaluate(() => { const { top, bottom } = getSelection().getRangeAt(0).getBoundingClientRect(); return { top, bottom }; });
    const card = await box(menu(r));
    assert.ok(card.y >= line.bottom || (card.y + card.height <= line.top + 1 && line.top - card.y - card.height < 12), "the menu stands next to the line and never on it");
    await r.shot(`mention-brackets-${phone ? "phone" : "desktop"}`);
    await r.press("Enter");
    await r.type(" soon");
    await r.saved(`${"Line.\n\n".repeat(phone ? 9 : 12)}With [[Winter in Abisko]] soon\n`);
    // A link typed to its end is left as it was typed.
    await r.type(" [[Winter coat]] too");
    assert.equal(await menu(r).count(), 0);
    await r.saved(`${"Line.\n\n".repeat(phone ? 9 : 12)}With [[Winter in Abisko]] soon [[Winter coat]] too\n`);
  },
})), {
  name: "slash: a callout is written in a form and keeps the line under it",
  notes: { "S.md": "One.\n\nTwo.\n" },
  async run(r) {
    await r.note("S.md");
    await r.click(0);
    await r.press("Enter");
    await r.type("/call");
    await r.press("Enter");
    // It opens for writing at once, without its marks.
    const form = r.page.locator(".callout-form");
    await form.waitFor();
    await r.type("Never ski over dark ice.");
    await form.getByLabel("Kind").selectOption("warning");
    await form.getByLabel("Title").pressSequentially("Thin ice");
    await r.shot("callout-new");
    await r.page.locator(".block-source").getByRole("button", { name: "Done" }).click();
    // The empty line under it stays: without it the next paragraph would join the callout.
    await r.saved("One.\n\n> [!warning] Thin ice\n> Never ski over dark ice.\n\nTwo.\n");
    await r.page.locator(".glacier-callout").getByText("Never ski over dark ice.").dblclick();
    await form.getByLabel("Text").fill("Never.\n\nAsk first.");
    await r.press("Escape");
    await r.saved("One.\n\n> [!warning] Thin ice\n> Never.\n>\n> Ask first.\n\nTwo.\n");
    await r.shot("callout-done");
  },
});

drag.push({
  name: "drag: a row and a column of the Grid land on the line",
  notes: { "T.md": `Intro.\n\n${TABLE}` },
  async run(r) {
    await r.note("T.md");
    await r.page.locator(".note-table").first().hover();
    await r.page.locator(".note-table").getByRole("button", { name: "Grid" }).first().click();
    const row = (n) => r.page.locator(`.sheet-grid [data-row-header="${n}"]`);
    const column = (n) => r.page.locator(`.sheet-grid [data-column-header="${n}"]`);
    await row(1).waitFor();
    // Row 0 holds the names; it stays first wherever a row is dropped.
    let at = await box(row(2));
    // As in Excel: a click selects the row, dragging it again moves it.
    await row(1).click();
    await carry(r, row(1), at.x + at.width / 2, at.y + at.height * 0.75);
    assert.ok(Math.abs(await tableLine(r, ".sheet-grid", "row") - (at.y + at.height)) < 3, "the line is under the row");
    await release(r);
    await r.saved("Intro.\n\n| A | B | C |\n| --- | --- | --- |\n| 2 | b2 | c2 |\n| 1 | b1 | c1 |\n| 3 | b3 | c3 |\n");
    at = await box(column(2));
    await column(0).click();
    await carry(r, column(0), at.x + at.width * 0.75, at.y + at.height / 2);
    assert.ok(Math.abs(await tableLine(r, ".sheet-grid", "column") - (at.x + at.width)) < 3, "the line is after the last column");
    await release(r);
    await r.saved("Intro.\n\n| B | C | A |\n| --- | --- | --- |\n| b2 | c2 | 2 |\n| b1 | c1 | 1 |\n| b3 | c3 | 3 |\n");
  },
});

/** One entry of the open menu of an embed, a link or a status. */
const entry = (r, id) => r.page.locator(`[data-menu-item="${id}"]`);
/** A choice of the app's link menu; a sheet on a phone. */
const linkEntry = (r, name) => r.page.locator(".app-context-menu, .phone-sheet-layer").getByRole("menuitem", { name, exact: true });
/** Opens a status box's or a link's menu as the device does: the right button, or a held finger. */
async function statuses(r, target, phone) {
  if (!phone) return target.click({ button: "right" });
  await target.scrollIntoViewIfNeeded();
  const at = await box(target);
  const touch = await r.page.context().newCDPSession(r.page);
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x + at.width / 2, y: at.y + at.height / 2 }] });
  await r.wait(600);
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/** Waits until another note than the open one has these bytes. */
async function savedIn(r, path, wanted) {
  for (let tries = 0; tries < 60 && await r.source(path) !== wanted; tries += 1) await r.wait(60);
  assert.equal(await r.source(path), wanted, path);
}

const embeds = [
  ...[false, true].map((phone) => ({
    name: `embeds: a link becomes an embed, a card and a link again (${phone ? "phone" : "desktop"})`,
    phone,
    notes: { "L.md": "Before\r\n\r\nSee [[Sub/Plan|my plan]] here\r\n\r\nAfter\r\n", "Sub/Plan.md": "# Plan\n\nThe first **words** of the plan.\n" },
    async run(r) {
      const text = (link) => `Before\r\n\r\nSee ${link} here\r\n\r\nAfter\r\n`;
      const page = r.page.locator(".preview .ProseMirror");
      const more = page.locator(".embed-more");
      await r.note("L.md");
      await statuses(r, page.locator(".wikilink"), phone);
      await linkEntry(r, "Show as a card").waitFor();
      assert.equal(await linkEntry(r, "Copy link").count(), 1, "the link's other actions stay");
      await r.shot(`link-menu-${phone ? "phone" : "desktop"}`);
      await linkEntry(r, "Show the content").click();
      await r.saved(text("![[Sub/Plan|my plan]]"));
      await page.locator(".embed-note").waitFor();
      await page.locator(".embed-note").hover();
      await more.click();
      await entry(r, "card").click();
      await r.saved(text("![[Sub/Plan|card: my plan]]"));
      const card = page.locator(".file-row");
      await card.getByText("The first words of the plan.").waitFor();
      assert.equal(await card.locator(".file-name").innerText(), "my plan");
      await r.shot(`card-${phone ? "phone" : "desktop"}`);
      await more.click();
      await entry(r, "link").click();
      await r.saved(text("[[Sub/Plan|my plan]]"));
      assert.equal(await r.source("Sub/Plan.md"), "# Plan\n\nThe first **words** of the plan.\n");
    },
  })),
  {
    name: "embeds: a link in a table cell and one in a callout switch too",
    notes: { "L.md": "| A | B |\n| --- | --- |\n| [[Plan\\|p]] | b |\n\n> [!note] Box\n> Read [[Plan]] first\n", "Plan.md": "Text.\n" },
    async run(r) {
      const page = r.page.locator(".preview .ProseMirror");
      await r.note("L.md");
      assert.equal(await page.locator("td .wikilink").innerText(), "p");
      await page.locator("td .wikilink").click({ button: "right" });
      await linkEntry(r, "Show as a card").click();
      await r.saved("| A | B |\n| --- | --- |\n| ![[Plan\\|card: p]] | b |\n\n> [!note] Box\n> Read [[Plan]] first\n");
      await page.locator(".glacier-callout .wikilink").click({ button: "right" });
      await linkEntry(r, "Show the content").click();
      await r.saved("| A | B |\n| --- | --- |\n| ![[Plan\\|card: p]] | b |\n\n> [!note] Box\n> Read ![[Plan]] first\n");
    },
  },
];

const tasks = [
  ...[false, true].map((phone) => ({
    name: `tasks: an ordinary checkbox takes any status and shows it (${phone ? "phone" : "desktop"})`,
    phone,
    notes: { "C.md": "- [ ] one\r\n- [/] two\r\n  - [x] three\r\n" },
    async run(r) {
      await r.note("C.md");
      const boxes = r.page.locator('.preview .u-item input[type="checkbox"]');
      assert.equal(await boxes.count(), 3, "a status mark does not make the item a bullet");
      assert.equal(await r.block(1).locator(".u-text").innerText(), "two");
      await statuses(r, boxes.nth(0), phone);
      await entry(r, "status-in_progress").waitFor();
      if (!phone) {
        const [menu, box] = [await r.page.locator(".pop-menu").boundingBox(), await boxes.nth(0).boundingBox()];
        assert.ok(Math.abs(menu.x - box.x) <= 8, "the menu starts at its checkbox");
      }
      await r.shot(`checkbox-menu-${phone ? "phone" : "desktop"}`);
      await entry(r, "status-in_progress").click();
      await r.saved("- [/] one\r\n- [/] two\r\n  - [x] three\r\n");
      await statuses(r, boxes.nth(2), phone);
      await entry(r, "status-cancelled").click();
      await r.saved("- [/] one\r\n- [/] two\r\n  - [-] three\r\n");
      await r.shot(`checkbox-status-${phone ? "phone" : "desktop"}`);
      await boxes.nth(1).click();
      await r.saved("- [/] one\r\n- [x] two\r\n  - [-] three\r\n");
    },
  })),
  {
    name: "tasks: typing in an item with a status keeps its mark",
    notes: { "C.md": "- [/] half\n\nEnd\n" },
    async run(r) {
      await r.note("C.md");
      await r.click(0);
      await r.press("End");
      await r.type(" way");
      await r.saved("- [/] half way\n\nEnd\n");
      await r.press("Enter");
      await r.type("next");
      await r.saved("- [/] half way\n- [ ] next\n\nEnd\n");
    },
  },
  ...[false, true].map((phone) => ({
    name: `tasks: a task and a checkbox in an embedded note take any status (${phone ? "phone" : "desktop"})`,
    phone,
    notes: { "E.md": "![[Work]]\n", "Work.md": "Intro\r\n\r\n- [ ] ship it #task\r\n- [ ] plain **box**\r\n" },
    async run(r) {
      await r.note("E.md");
      const embed = r.page.locator(".preview .embed-note");
      await embed.locator("button.tstatus").nth(1).waitFor();
      await statuses(r, embed.locator("button.tstatus").nth(0), phone);
      await entry(r, "status-in_progress").click();
      await savedIn(r, "Work.md", "Intro\r\n\r\n- [/] ship it #task\r\n- [ ] plain **box**\r\n");
      await embed.locator("button.tstatus .tcheck.progress").waitFor();
      await statuses(r, embed.locator("button.tstatus").nth(1), phone);
      await entry(r, "status-cancelled").click();
      await savedIn(r, "Work.md", "Intro\r\n\r\n- [/] ship it #task\r\n- [-] plain **box**\r\n");
      await embed.locator("button.tstatus .tcheck.cancelled").waitFor();
      await r.shot(`embedded-tasks-${phone ? "phone" : "desktop"}`);
      assert.equal(await r.source("E.md"), "![[Work]]\n");
    },
  })),
  {
    name: "tasks: a checkbox in a callout takes any status",
    notes: { "K.md": "> [!todo] List\r\n> - [ ] in a box\r\n> - [x] done\r\n" },
    async run(r) {
      await r.note("K.md");
      const boxes = r.page.locator(".glacier-callout button.tstatus");
      await boxes.nth(1).waitFor();
      await boxes.nth(0).click({ button: "right" });
      await entry(r, "status-in_progress").click();
      await r.saved("> [!todo] List\r\n> - [/] in a box\r\n> - [x] done\r\n");
      await r.wait(300);
      await boxes.nth(1).click();
      await r.saved("> [!todo] List\r\n> - [/] in a box\r\n> - [ ] done\r\n");
    },
  },
];

/** The words painted as matches, and as the one the bar stands at. */
const painted = (r) => r.page.evaluate(() => {
  const words = (name) => Array.from(CSS.highlights.get(name) ?? [], String);
  return { all: words("frostflake-find"), current: words("frostflake-find-current") };
});
/** The middle of an element and of its text's first line, in the page. */
const middles = (r, box, words) => r.page.evaluate(([box, words]) => {
  const range = document.createRange();
  range.selectNodeContents(document.querySelector(words));
  const line = range.getClientRects()[0];
  const own = document.querySelector(box).getBoundingClientRect();
  return { box: own.top + own.height / 2, text: line.top + line.height / 2 };
}, [box, words]);
/** Keeps settings as the Settings page does, and reads the note again. */
async function withSettings(r, path, settings) {
  await r.page.evaluate((settings) => localStorage.setItem("pkm-settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("pkm-settings") ?? "{}"), ...settings })), settings);
  await r.page.reload();
  await r.page.waitForFunction(() => window.pkmSpike, null, { timeout: 30_000 });
  r.path = null;
  await r.note(path);
}

const LONG = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the note.`).join("\n\n");
title.push({
  name: "title: Backspace at its start leaves it a title; any other heading becomes text",
  notes: { "B.md": "# Title\n\n## Part\n\nText.\n" },
  async run(r) {
    await r.note("B.md");
    await r.click(0, 0);
    await r.press("Backspace");
    await r.click(1, 0);
    await r.press("Backspace");
    await r.saved("# Title\n\nPart\n\nText.\n");
  },
});
title.push({
  name: "title: Backspace held down in the text stops before it, and the first line never joins it",
  notes: { "H.md": "# Title\n\nab\n\nEnd.\n", "J.md": "# Title\n\nWords.\n" },
  async run(r) {
    await r.note("H.md");
    await r.click(1, 2);
    for (let i = 0; i < 12; i += 1) await r.press("Backspace");
    await r.wait(1500);
    assert.match(await r.source(), /^# Title\n\s*\nEnd\.\n$/);
    await r.press("Backspace");
    await r.saved("# Title\n\nEnd.\n");
    await r.note("J.md");
    await r.click(1, 0);
    await r.press("Backspace");
    await r.click(0, 5);
    await r.press("Delete");
    await r.wait(1500);
    assert.equal(await r.source(), "# Title\n\nWords.\n");
  },
});
title.push({
  name: "toolbar: scrolled down it stands at the edge, with no text above it",
  notes: { "L.md": `# Long\n\n${LONG}\n` },
  async run(r) {
    await r.note("L.md");
    const room = () => r.page.evaluate(() => document.querySelector(".format-stack").getBoundingClientRect().top - document.querySelector(".doc-scroll").getBoundingClientRect().top);
    assert.ok(await room() > 10, "it has room above it at the top of the note");
    await r.page.mouse.move(700, 500);
    await r.page.mouse.wheel(0, 900);
    await r.wait(400);
    assert.ok(Math.abs(await room()) < 1, `${await room()}`);
    await r.shot("toolbar-scrolled");
  },
});

const find = [
  ...[false, true].map((phone) => ({
    name: `find: Ctrl+F finds in the text, a table, a callout and an embed (${phone ? "phone" : "desktop"})`,
    phone,
    notes: { "F.md": `A Pump here, and a pu**mp** there.\n\n| A |\n| --- |\n| pump in a cell |\n\n> [!note]- Folded\n> The pump inside\n\n${LONG}\n\nThe last PUMP.\n\n![[Other]]\n`, "Other.md": "An embedded pump.\n" },
    async run(r) {
      await r.note("F.md");
      const before = await r.source();
      await r.page.locator(".embed-note").getByText("An embedded pump.").waitFor();
      if (phone) {
        await r.page.locator(".phone-bar").getByRole("button", { name: "More", exact: true }).click();
        await r.page.getByRole("menuitem", { name: "Find in note" }).or(r.page.getByRole("button", { name: "Find in note" })).first().click();
      } else {
        await r.click(0);
        await r.press("Control+f");
      }
      const bar = r.page.getByRole("search", { name: "Find in note" });
      const field = bar.getByRole("textbox");
      await field.fill("pump");
      await bar.getByText("1 of 6").waitFor();
      assert.deepEqual(await painted(r), { all: ["Pump", "pump", "pump", "pump", "PUMP", "pump"], current: ["Pump"] });
      await r.shot(`find-${phone ? "phone" : "desktop"}`);
      for (let i = 0; i < 4; i += 1) await field.press("Enter");
      await bar.getByText("5 of 6").waitFor();
      assert.ok(await r.page.locator(".glacier-callout").evaluate((node) => node.open), "a match in a folded callout opens it");
      assert.ok(await r.page.evaluate(() => {
        const [range] = CSS.highlights.get("frostflake-find-current");
        const { top, bottom } = range.getBoundingClientRect();
        const pane = document.querySelector(".doc-scroll").getBoundingClientRect();
        return top > pane.top && bottom < pane.bottom;
      }), "the match is brought into view");
      await field.press("Shift+Enter");
      await bar.getByText("4 of 6").waitFor();
      await field.press("Enter");
      await field.fill("nowhere");
      await bar.getByText("No matches").waitFor();
      await field.fill("last pump");
      await bar.getByText("1 of 1").waitFor();
      await field.press("Escape");
      await bar.waitFor({ state: "detached" });
      assert.deepEqual(await painted(r), { all: [], current: [] });
      assert.equal(await r.source(), before, "looking writes nothing");
      if (!phone) {
        await r.type("one");
        await r.saved(before.replace("last PUMP", "one"));
      }
    },
  })),
  {
    name: "find: Ctrl+F finds in the Markdown of the Source view",
    notes: { "F.md": "# One\n\nA **pump**.\n\nPump two.\n" },
    async run(r) {
      await r.note("F.md");
      await r.page.locator('summary[aria-label="View options"]').click();
      await r.page.getByRole("button", { name: "Source", exact: true }).click();
      const area = r.page.locator("textarea[data-markdown-source]");
      await area.click();
      await r.press("Control+f");
      const bar = r.page.getByRole("search", { name: "Find in note" });
      await bar.getByRole("textbox").fill("pump");
      await bar.getByText("of 2").waitFor();
      await bar.getByRole("textbox").fill("pump**");
      await bar.getByText("1 of 1").waitFor();
      await r.press("Escape");
      assert.deepEqual(await area.evaluate((node) => [node.value.slice(node.selectionStart, node.selectionEnd), document.activeElement === node]), ["pump**", true]);
    },
  },
];

const looks = [
  {
    name: "code: bold, italic and strikethrough go around it, and never into it",
    notes: { "M.md": "one `two` three\n\nall `code` **kept `here`**\n\n`x y`\n" },
    async run(r) {
      await r.note("M.md");
      await r.click(0);
      // The browser drops a key that comes within some 30 ms of a click, faster than any hand.
      await r.wait(300);
      await r.press("Home");
      await r.press("Shift+End");
      await r.press("Control+b");
      await r.saved("**one** `two` **three**\n\nall `code` **kept `here`**\n\n`x y`\n");
      assert.equal(await r.page.locator('.preview button[aria-label^="Bold"], button[aria-label="Bold"]').first().getAttribute("aria-pressed"), "true");
      await r.press("Control+b");
      await r.saved("one `two` three\n\nall `code` **kept `here`**\n\n`x y`\n");
      await r.block(2).locator("code").dblclick();
      for (const key of ["Control+b", "Control+i", "Control+Shift+x"]) await r.press(key);
      await r.wait(400);
      await r.saved("one `two` three\n\nall `code` **kept `here`**\n\n`x y`\n");
    },
  },
  ...["tight", "normal", "loose"].map((lineSpacing) => ({
    name: `look: a checkbox stands in the middle of its first line (${lineSpacing})`,
    notes: { "B.md": "- [ ] one\n- [/] two\n" },
    async run(r) {
      await r.note("B.md");
      for (const bodySize of [14, 18]) {
        await withSettings(r, "B.md", { lineSpacing, bodySize });
        const { box, text } = await middles(r, '.u-item input[type="checkbox"]', ".u-item .u-text");
        assert.ok(Math.abs(box - text) <= 1, `${bodySize}px: the box is at ${box}, its words at ${text}`);
      }
      const drawn = await r.page.locator('.u-item input[data-mark="/"]').evaluate((node) => getComputedStyle(node).backgroundImage);
      assert.match(drawn, /gradient/, "a started task's box is half full");
    },
  })),
  {
    name: "look: line spacing and block spacing are two settings",
    notes: { "S.md": "First paragraph.\n\nSecond paragraph.\n" },
    async run(r) {
      await r.note("S.md");
      const read = () => r.page.evaluate(() => {
        const [a, b] = Array.from(document.querySelectorAll(".preview .unit"), (node) => node.getBoundingClientRect());
        return { line: a.height, gap: b.top - a.bottom };
      });
      const start = await read();
      await withSettings(r, "S.md", { blockSpacing: "loose" });
      const wide = await read();
      assert.equal(wide.line, start.line);
      assert.ok(wide.gap > start.gap + 4, `${wide.gap} > ${start.gap}`);
      await withSettings(r, "S.md", { blockSpacing: "tight", lineSpacing: "loose" });
      const close = await read();
      assert.ok(close.line > start.line && close.gap < start.gap);
    },
  },
  {
    name: "look: the caret blinks softly, stays lit while it moves, and follows its settings",
    notes: { "S.md": "Some words here.\n" },
    async run(r) {
      await r.note("S.md");
      await r.click(0);
      const caret = r.page.locator(".smooth-caret").first();
      const style = () => caret.evaluate((node) => { const { animationName, transitionDuration } = getComputedStyle(node); return [animationName.replace("-odd", ""), transitionDuration.split(",")[0]]; });
      for (let i = 0; i < 8; i += 1) {
        await r.press("ArrowLeft");
        await r.wait(250);
        assert.equal(await caret.evaluate((node) => getComputedStyle(node).opacity), "1", "it stays lit while it moves");
      }
      await r.wait(700);
      assert.deepEqual(await style(), ["smooth-caret-soft", "0.1s"]);
      let faintest = 1;
      for (let i = 0; i < 34; i += 1) { faintest = Math.min(faintest, await caret.evaluate((node) => Number(getComputedStyle(node).opacity))); await r.wait(50); }
      assert.ok(faintest > 0.2 && faintest < 0.6, `it never goes out: ${faintest}`);
      for (const [caretBlink, caretMotion, wanted] of [["off", "instant", ["none", "0s"]], ["sharp", "slow", ["smooth-caret-blink", "0.18s"]]]) {
        await withSettings(r, "S.md", { caretBlink, caretMotion });
        await r.click(0);
        await r.wait(700);
        assert.deepEqual(await style(), wanted);
      }
    },
  },
  {
    name: "look: Settings offer the spacing and the caret, and View options show Full width",
    notes: { "S.md": "Text.\n" },
    async run(r) {
      await r.note("S.md");
      const options = r.page.locator('summary[aria-label="View options"]');
      const full = r.page.getByRole("button", { name: "Full width", exact: true });
      await options.click();
      assert.match(await full.innerText(), /Off/);
      await full.click();
      assert.match(await full.innerText(), /On/);
      assert.equal(await full.getAttribute("aria-pressed"), "true");
      await r.shot("full-width");
      await full.click();
      await options.click();
      await r.page.getByRole("button", { name: "Settings" }).first().click();
      const root = r.page.locator(".settings-view, [data-settings], .settings").first();
      await r.page.getByRole("button", { name: "Editor", exact: true }).or(r.page.getByRole("tab", { name: "Editor" })).or(r.page.getByRole("link", { name: "Editor" })).first().click();
      for (const [group, value, attribute, set] of [["Caret blink", "Off", "caretBlink", "off"], ["Caret movement", "Slow", "caretMotion", "slow"]]) {
        await r.page.getByRole("group", { name: group }).getByRole("button", { name: value }).click();
        assert.equal(await r.page.evaluate((key) => document.documentElement.dataset[key], attribute), set);
      }
      await r.page.getByRole("group", { name: "Block spacing" }).getByRole("button", { name: "Loose" }).click();
      assert.notEqual(await r.page.evaluate(() => document.documentElement.style.getPropertyValue("--block-gap")), "");
      await r.shot("settings-editor");
      void root;
    },
  },
  {
    name: "look: backlinks show text, not Markdown",
    notes: { "T.md": "Target.\n", "From.md": "- [ ] Ask **Ada** about [[T|the plan]] in `x_y`\n" },
    async run(r) {
      await r.note("T.md");
      const row = r.page.locator(".ctx-snippet").first();
      await row.waitFor();
      assert.equal((await row.innerText()).trim(), "Ask Ada about the plan in x_y");
      assert.equal(await row.locator("mark").innerText(), "the plan");
      await r.shot("backlinks");
    },
  },
  {
    name: "look: choosing a comment marks only its words",
    notes: { "K.md": "Some long words %%>%%right here%%check it%% and more of them.\n\nNext.\n" },
    async run(r) {
      await r.note("K.md");
      const card = r.page.locator(".comment-jump");
      await card.waitFor();
      await card.click();
      await r.wait(100);
      assert.deepEqual(await r.page.locator(".comment-range.focused").allInnerTexts(), ["right here"]);
      assert.equal(await r.page.locator(".unit.anchored").count(), 0, "the block is not marked");
      await r.shot("comment-chosen");
      await r.click(1);
      await r.wait(100);
      assert.equal(await r.page.locator(".comment-range.focused").count(), 0, "a click in the text ends it");
      assert.equal(await r.page.locator(".comment-range").count(), 1);
    },
  },
];

export const cases = [...drag, ...title, ...properties, ...code, ...slash, ...dates, ...mentions, ...embeds, ...tasks, ...find, ...looks];
