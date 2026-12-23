#!/usr/bin/env node
// Full-tab Markdown grid parity journey on the real web build. Covers keyboard
// ranges, TSV clipboard, undo/redo, view-only sort/filter, Keep this order,
// one-time calculations, and the unchanged CSV-formula grid. Screenshots are
// evidence, not committed fixtures, and use synthetic notes only.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const evidence = join(root, "test-results", "grid-parity");
const notePath = "Grid parity.md";
const csvPath = "Grid formulas.csv";
const note = [
  "# Grid parity", "",
  "| Item | Qty | Price |", "| ---- | --- | ----- |",
  "| Řepa | 2 | 2,5 |", "| Desk | 10 | 12 |", "| Book | 3 | 3 |", "",
].join("\r\n");
const csv = ["Item,Qty,Price,Total", "Řepa,2,3,=B2*C2", "Desk,10,2,=B3*C3", ""].join("\r\n");
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  if (!file.startsWith(`${dist}${sep}`) || !(await stat(file).catch(() => null))?.isFile()) return response.writeHead(404).end();
  response.writeHead(200, { "content-type": mime[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${server.address().port}/`;
await mkdir(evidence, { recursive: true });
const browser = await playwright.chromium.launch();
const failures = [];
const only = process.argv.find((arg) => arg.startsWith("--only="))?.slice("--only=".length);

async function check(name, run) {
  if (only && !name.includes(only)) return;
  try { await run(); console.log(`PASS ${name}`); }
  catch (error) { failures.push({ name, message: error?.message ?? String(error) }); console.log(`FAIL ${name}: ${error?.message ?? error}`); }
}
async function openApp(context) {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("dialog", (dialog) => void dialog.dismiss());
  await page.goto(base + "?store=opfs");
  await page.waitForFunction(() => window.pkmSpike?.host?.readNote);
  return page;
}
async function overwrite(page, path, text) {
  await page.evaluate(async ([path, bytes]) => {
    await window.pkmSpike.store.put(path, Uint8Array.from(bytes));
  }, [path, Array.from(new TextEncoder().encode(text))]);
}
async function seed(page, path, text) {
  await overwrite(page, path, text);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.host?.readNote);
}
async function openNote(page, path, wanted = "Preview") {
  const explorer = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
  if (await explorer.count()) await explorer.click();
  const files = page.locator('nav[aria-label="Files"]');
  const parts = path.split("/");
  for (let depth = 1; depth < parts.length; depth += 1) {
    const folder = files.locator(`button[title="${parts.slice(0, depth).join("/")}"]`);
    if (await folder.count() && (await folder.getAttribute("aria-expanded")) !== "true") await folder.click();
  }
  await page.locator(`nav[aria-label="Files"] button[title="${path}"]`).click();
  await page.locator(`.note-header[data-path="${path}"]`).waitFor({ state: "attached" });
  await page.waitForFunction(() => document.querySelector(".preview .ProseMirror") !== null || document.querySelector(".sheet-grid") !== null);
  const selected = page.locator('.editor-options .seg button[aria-pressed="true"]');
  if (await selected.count() && (await selected.textContent()) !== wanted) {
    await page.getByLabel("View options", { exact: true }).click();
    await page.getByRole("group", { name: "View" }).getByRole("button", { name: wanted }).click();
  }
  await page.locator(".preview .unit, .sheet-grid").first().waitFor();
}
async function source(page, path) {
  return page.evaluate((path) => window.pkmSpike.host.readNote(path).then((note) => note.source), path);
}
async function waitSource(page, path, test) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const text = await source(page, path);
    if (test(text)) return text;
    await page.waitForTimeout(100);
  }
  throw new Error(`the note never reached the expected bytes: ${JSON.stringify((await source(page, path)).slice(0, 180))}`);
}
async function fullGrid(page) {
  // The bar shows with the pointer over the table.
  await page.locator(".preview .note-table").first().hover();
  await page.getByRole("button", { name: "Open in Grid", exact: true }).first().click();
  const dialog = page.getByRole("region", { name: "Workbook" });
  await dialog.waitFor();
  return { dialog, grid: dialog.getByRole("grid", { name: "Table" }) };
}
async function capture(page, name) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.screenshot({ path: join(evidence, `${name}.png`), animations: "disabled" });
}
async function settings(page, change) {
  await page.evaluate((change) => {
    const prior = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
    localStorage.setItem("pkm-settings", JSON.stringify({ ...prior, ...change }));
  }, change);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.host?.readNote);
}

try {
  await check("shift range, TSV copy/paste and undo/redo work in the full Markdown grid", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      await seed(page, notePath, note);
      await openNote(page, notePath);
      const { dialog, grid } = await fullGrid(page);
      await grid.locator('[data-grid-cell="B2"]').click();
      await page.keyboard.down("Shift");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.up("Shift");
      assert.equal(await grid.locator('td[aria-selected="true"]').count(), 2, "Shift+Arrow extends a range");
      const before = await source(page, notePath);

      await dialog.getByRole("button", { name: "Copy selection as TSV" }).click();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      assert.equal(copied, "2\r\n10", `TSV copy of a column: ${JSON.stringify(copied)}`);

      await page.evaluate(() => navigator.clipboard.writeText("9\t7\r\n8\t6"));
      await dialog.getByRole("button", { name: "Paste from clipboard" }).click();
      await waitSource(page, notePath, (text) => text.includes("| Řepa | 9 | 7 |") && text.includes("| Desk | 8 | 6 |"));
      const pasted = await source(page, notePath);
      assert.equal(pasted.replace(/\| Řepa \| 9 \| 7 \||\| Desk \| 8 \| 6 \|/g, ""),
        before.replace(/\| Řepa \| 2 \| 2,5 \||\| Desk \| 10 \| 12 \|/g, ""), "paste rewrites only the pasted cells");

      // One undo step reverses the whole four-cell paste, from either the
      // toolbar button or the keyboard. One redo puts all four cells back.
      await grid.locator('[data-grid-cell="A2"]').click();
      await dialog.getByRole("button", { name: "Undo", exact: true }).click();
      await waitSource(page, notePath, (text) => text === before);
      await dialog.getByRole("button", { name: "Redo", exact: true }).click();
      await waitSource(page, notePath, (text) => text === pasted);

      // Escape keeps the full grid open, whether the cell bar is editing or
      // a cell is merely focused (N3). Close with the dialog's own button.
      await grid.locator('[data-grid-cell="B2"]').click();
      await page.keyboard.press("F2");
      await dialog.locator(".cell-bar input").fill("99");
      await page.keyboard.press("Escape");
      assert.equal(await source(page, notePath), pasted, "Escape did not commit the cell");
      assert.equal(await dialog.count(), 1, "Escape in a cell keeps the grid open");
      await grid.locator('[data-grid-cell="B2"]').click();
      await page.keyboard.press("Escape");
      assert.equal(await dialog.count(), 1, "Escape on a focused cell keeps the grid open");
      await page.getByRole("button", { name: /^Close Grid:/ }).click();
      await dialog.waitFor({ state: "detached" });
      await capture(page, "full-grid-desktop-light-comfortable");
    } finally { await context.close(); }
  });

  await check("spreadsheet keys, mouse drag, Shift+click and headers select cells and write nothing", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      await seed(page, notePath, note);
      await openNote(page, notePath);
      const { dialog, grid } = await fullGrid(page);
      const cell = (address) => grid.locator(`[data-grid-cell="${address}"]`);
      const selected = () => grid.locator('td[aria-selected="true"]').evaluateAll((cells) => cells.map((item) => item.dataset.gridCell).join(" "));
      const active = () => dialog.getByLabel("Cell reference").textContent();
      for (const [start, keys, at, range] of [
        ["B1", "Control+ArrowDown", "B4", "B4"], ["A2", "Control+ArrowRight", "C2", "C2"],
        ["B2", "Control+Shift+ArrowDown", "B2", "B2 B3 B4"], ["A2", "End", "C2", "C2"],
        ["A1", "Control+End", "C4", "C4"], ["C4", "Control+Home", "A1", "A1"],
        ["B3", "Shift+Space", "A3", "A3 B3 C3"], ["B3", "Control+Space", "B1", "B1 B2 B3 B4"],
        ["B2", "Control+a", "A1", "A1 B1 C1 A2 B2 C2 A3 B3 C3 A4 B4 C4"],
      ]) {
        await cell(start).click();
        await page.keyboard.press(keys);
        assert.equal((await active()).trim(), at, `${keys} from ${start}`);
        assert.equal(await selected(), range, `${keys} from ${start} selects`);
      }
      const from = await cell("B2").boundingBox();
      const to = await cell("C4").boundingBox();
      await page.mouse.move(from.x + 12, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(to.x + 12, to.y + to.height / 2, { steps: 8 });
      await page.mouse.up();
      assert.equal(await selected(), "B2 C2 B3 C3 B4 C4", "a mouse drag selects the range");
      await page.keyboard.press("Shift+ArrowUp");
      assert.equal(await selected(), "B2 C2 B3 C3", "keys go on from the drag");
      await cell("A2").click();
      await cell("B3").click({ modifiers: ["Shift"] });
      assert.equal(await selected(), "A2 B2 A3 B3", "Shift+click extends the range");
      await grid.locator('[data-column-header="1"]').click();
      assert.equal(await selected(), "B1 B2 B3 B4", "a column letter selects the column");
      await grid.locator('[data-row-header="2"]').click();
      assert.equal(await selected(), "A3 B3 C3", "a row number selects the row");
      assert.equal(await source(page, notePath), note, "selecting writes nothing");

      // In a sorted view a range stays in one row, so Delete cannot reach rows between.
      await grid.getByRole("button", { name: "Sort and filter column B", exact: true }).click();
      await dialog.getByRole("dialog", { name: "Sort and filter column B" }).getByRole("button", { name: "Z → A", exact: true }).click();
      await cell("B4").click();
      await page.keyboard.press("ArrowDown");
      assert.equal((await active()).trim(), "B2", "arrows follow the shown order: 10, 3, 2");
      await cell("B2").click();
      await cell("C4").click({ modifiers: ["Shift"] });
      assert.equal(await selected(), "C4", "a sorted view selects no range over rows");

      // A filter that hides the active row moves on to a row that is shown; Paste and Fill leave hidden rows alone.
      await page.evaluate(() => navigator.clipboard.writeText("71\r\n72\r\n73"));
      await cell("B2").click();
      await grid.getByRole("button", { name: "Sort and filter column B", exact: true }).click();
      const filter = dialog.getByRole("dialog", { name: "Sort and filter column B" });
      await filter.getByRole("searchbox").or(filter.getByRole("textbox")).first().fill("0");
      await filter.getByRole("button", { name: "Apply filter", exact: true }).click();
      await cell("B2").waitFor({ state: "detached" });
      assert.equal(await selected(), "B3", "the only row left is active");
      await dialog.getByRole("button", { name: "Paste from clipboard" }).click();
      await waitSource(page, notePath, (text) => text === note.replace("| Desk | 10 |", "| Desk | 71 |"));
      await dialog.getByRole("button", { name: "Undo", exact: true }).click();
      await waitSource(page, notePath, (text) => text === note);
    } finally { await context.close(); }
  });

  await check("what was typed in a cell stays with that cell when a filter hides it", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      await seed(page, notePath, note);
      await openNote(page, notePath);
      const { dialog, grid } = await fullGrid(page);
      const cell = (address) => grid.locator(`[data-grid-cell="${address}"]`);
      const typed = note.replace("| Řepa | 2 |", "| Řepa | 95 |");
      const setFilter = async (value) => {
        await grid.getByRole("button", { name: "Sort and filter column B", exact: true }).click();
        const filter = dialog.getByRole("dialog", { name: "Sort and filter column B" });
        await filter.getByRole("searchbox").first().fill(value);
        await filter.getByRole("button", { name: "Apply filter", exact: true }).click();
      };
      await cell("B2").click();
      await page.keyboard.press("9");
      await page.keyboard.type("5");
      await setFilter("0");
      await cell("B2").waitFor({ state: "detached" });
      await waitSource(page, notePath, (text) => text === typed);
      const bar = dialog.locator(".cell-bar input").first();
      assert.equal(await bar.inputValue(), "10", "the bar shows the cell that is now active");
      await bar.focus();
      await page.keyboard.press("Enter");
      await setFilter("");
      await cell("B2").waitFor();
      await bar.focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(600);
      assert.equal(await source(page, notePath), typed, "no other cell was written");
    } finally { await context.close(); }
  });

  await check("the tab of a newly opened Grid is in sight in a narrow window", async () => {
    const context = await browser.newContext({ viewport: { width: 960, height: 700 } });
    try {
      const page = await openApp(context);
      const path = "Grid with a long name for its tab.md";
      await seed(page, path, note);
      await openNote(page, path);
      await fullGrid(page);
      const close = await page.getByRole("button", { name: /^Close Grid:/ }).boundingBox();
      const strip = await page.getByRole("tablist", { name: "Document tabs" }).boundingBox();
      assert.ok(close.x >= strip.x && close.x + close.width <= strip.x + strip.width + 1,
        `the close button is cut off: ${JSON.stringify({ close, strip })}`);
    } finally { await context.close(); }
  });

  await check("sort and filter are view-only; Keep this order writes one undoable edit", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      await seed(page, notePath, note);
      await openNote(page, notePath);
      const { dialog, grid } = await fullGrid(page);
      const before = await source(page, notePath);
      await grid.locator('[data-grid-cell="A2"]').click();
      const options = grid.getByRole("button", { name: "Sort and filter column B", exact: true });
      const columnMenu = dialog.getByRole("dialog", { name: "Sort and filter column B" });
      await options.click();
      await columnMenu.getByRole("button", { name: "Z → A", exact: true }).click();
      assert.equal((await grid.locator("tbody tr").nth(1).innerText()).includes("Desk"), true, "column B sorts even when the selection is in A");
      assert.equal(await source(page, notePath), before, "view sort writes nothing");
      assert.match(await dialog.locator(".grid-status").innerText(), /Sorted in the view/);
      await options.click();
      await columnMenu.getByRole("button", { name: "Clear sort", exact: true }).click();
      assert.equal(await dialog.locator(".grid-status").count(), 0, "clearing the sort clears its status");
      await options.click();
      await columnMenu.getByRole("button", { name: "Z → A", exact: true }).click();

      await options.click();
      await columnMenu.getByRole("checkbox", { name: "All columns" }).check();
      await columnMenu.getByLabel("Filter rows").fill("Řepa");
      await columnMenu.getByRole("button", { name: "Apply filter" }).click();
      assert.equal(await grid.locator("tbody tr").count(), 2, "all columns can still be searched from column B");
      await options.click();
      await columnMenu.getByRole("checkbox", { name: "All columns" }).uncheck();
      await columnMenu.getByLabel("Filter rows").fill("10");
      await columnMenu.getByRole("button", { name: "Apply filter" }).click();
      assert.equal(await grid.locator("tbody tr").count(), 2, "the header and one matching row stay");
      assert.equal(await source(page, notePath), before, "view filter writes nothing");
      assert.match(await dialog.locator(".grid-status").innerText(), /Showing 1 of 3 rows/);
      await options.click();
      await columnMenu.getByRole("button", { name: "Clear filter" }).click();
      await options.click();
      await columnMenu.getByRole("button", { name: "Keep this order" }).click();
      const kept = await waitSource(page, notePath, (text) => text.indexOf("| Desk") < text.indexOf("| Řepa"));
      assert.notEqual(kept, before);
      assert.ok((await grid.locator("tbody tr").nth(1).innerText()).includes("Desk"),
        "the grid shows the saved order, not a second view sort");
      assert.doesNotMatch(await dialog.locator(".grid-status").innerText(), /Sorted in the view/);
      await grid.locator('[data-grid-cell="A2"]').click();
      await page.keyboard.press("Control+z");
      await waitSource(page, notePath, (text) => text === before);
    } finally { await context.close(); }
  });

  await check("fill handle extends a numeric series inside existing Markdown cells", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      await seed(page, notePath, note);
      await openNote(page, notePath);
      const { grid } = await fullGrid(page);
      await grid.locator('[data-grid-cell="B2"]').click();
      await page.keyboard.press("Shift+ArrowDown");
      await grid.getByRole("button", { name: "Fill selection" }).dragTo(grid.locator('[data-grid-cell="B4"]'));
      const after = await waitSource(page, notePath, (text) => text.includes("| Book | 18 | 3 |"));
      assert.equal(after, note.replace("| Book | 3 | 3 |", "| Book | 18 | 3 |"));
    } finally { await context.close(); }
  });

  await check("Ctrl+Enter fills a selection and Ctrl+D copies the row above", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      await seed(page, notePath, note);
      await openNote(page, notePath);
      const { dialog, grid } = await fullGrid(page);
      await grid.locator('[data-grid-cell="B2"]').click();
      await page.keyboard.press("Shift+ArrowDown");
      const input = dialog.getByRole("textbox", { name: "Cell contents" });
      await input.fill("7");
      await input.press("Control+Enter");
      await waitSource(page, notePath, (text) => text.includes("| Řepa | 7 | 2,5 |") && text.includes("| Desk | 7 | 12 |"));
      await grid.locator('[data-grid-cell="B4"]').click();
      await page.keyboard.press("Control+d");
      const after = await waitSource(page, notePath, (text) => text.includes("| Book | 7 | 3 |"));
      assert.equal(after, note.replace("| Řepa | 2 | 2,5 |", "| Řepa | 7 | 2,5 |")
        .replace("| Desk | 10 | 12 |", "| Desk | 7 | 12 |")
        .replace("| Book | 3 | 3 |", "| Book | 7 | 3 |"));
    } finally { await context.close(); }
  });

  await check("column widths can be changed without writing the note", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      await seed(page, notePath, note);
      await openNote(page, notePath);
      const { grid } = await fullGrid(page);
      const header = grid.locator("thead th.sheet-letter").first();
      const before = await header.boundingBox();
      const handle = grid.getByRole("separator", { name: "Resize column A" });
      const box = await handle.boundingBox();
      assert.ok(before && box);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2, { steps: 4 });
      await page.mouse.up();
      const after = await header.boundingBox();
      assert.ok(after && after.width >= before.width + 60, `column width changed from ${before.width} to ${after?.width}`);
      assert.equal(await source(page, notePath), note);
    } finally { await context.close(); }
  });

  await check("column letters and Markdown header stay visible while scrolling", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      const path = "Long table.md";
      const text = "| Item | Qty |\n| --- | --- |\n" + Array.from({ length: 60 }, (_, i) => `| Item ${i} | ${i} |\n`).join("");
      await seed(page, path, text);
      await openNote(page, path);
      const { dialog, grid } = await fullGrid(page);
      const header = grid.locator('[data-grid-cell="B1"]');
      const letters = grid.locator("thead th.sheet-letter").first();
      const before = await header.boundingBox();
      assert.ok(before);
      await dialog.locator(".fullscreen-table").evaluate((element) => { element.scrollTop = 500; });
      await page.waitForTimeout(100);
      const after = await header.boundingBox();
      const letter = await letters.boundingBox();
      assert.ok(after && letter && Math.abs(after.y - before.y) < 3, "the Markdown header stays pinned");
      assert.ok(after.y >= letter.y + letter.height - 2, "the header stays below column letters");
      assert.equal(await source(page, path), text);
    } finally { await context.close(); }
  });

  await check("sheet tabs switch between tables and edit only the chosen table", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      const path = "Two tables.md";
      const sourceText = "# Tables\r\n\r\n| Fruit | Qty |\r\n| --- | --- |\r\n| Pear | 2 |\r\n\r\nBetween.\r\n\r\n| Tool | Count |\r\n| --- | --- |\r\n| Pump | 3 |\r\n\r\nEnd.\r\n";
      await seed(page, path, sourceText);
      await openNote(page, path);
      const { dialog, grid } = await fullGrid(page);
      await grid.waitFor();
      const tabs = dialog.getByRole("tablist", { name: "Tables in this note" });
      assert.equal(await tabs.getByRole("tab").count(), 2);
      await tabs.getByRole("tab", { name: "Table 2" }).click();
      await tabs.locator('[role="tab"][aria-selected="true"]', { hasText: "Table 2" }).waitFor();
      await grid.locator('[data-grid-cell="B2"]').click();
      await dialog.getByRole("textbox", { name: "Cell contents" }).fill("8");
      await dialog.getByRole("textbox", { name: "Cell contents" }).press("Enter");
      const after = await waitSource(page, path, (text) => text.includes("| Pump | 8 |"));
      assert.equal(after, sourceText.replace("| Pump | 3 |", "| Pump | 8 |"));
      await tabs.getByRole("tab", { name: "Table 1" }).click();
      await tabs.locator('[role="tab"][aria-selected="true"]', { hasText: "Table 1" }).waitFor();
      assert.equal((await grid.locator('[data-grid-cell="B2"]').textContent())?.trim(), "2");
      await page.evaluate(() => {
        const store = window.pkmSpike.store;
        const edit = store.edit.bind(store);
        const held = new Promise((resolve) => { window.releaseTabEdit = resolve; });
        store.edit = async (request) => { window.tabEditStarted = true; await held; return edit(request); };
      });
      await grid.locator('[data-grid-cell="B2"]').click();
      await dialog.getByRole("textbox", { name: "Cell contents" }).fill("7");
      await tabs.getByRole("tab", { name: "Table 2" }).click();
      await page.waitForFunction(() => window.tabEditStarted);
      assert.equal(await tabs.getByRole("tab", { name: "Table 1" }).getAttribute("aria-selected"), "true");
      await page.evaluate(() => window.releaseTabEdit());
      await tabs.locator('[role="tab"][aria-selected="true"]', { hasText: "Table 2" }).waitFor();
      const saved = sourceText.replace("| Pump | 3 |", "| Pump | 8 |").replace("| Pear | 2 |", "| Pear | 7 |");
      assert.equal(await source(page, path), saved);
      // Editing an unchanged sheet preserves external bytes elsewhere in the note.
      const external = "External change.\r\n\r\n" + saved;
      await page.evaluate(async ([name, bytes]) => {
        delete window.pkmSpike.store.edit;
        await window.pkmSpike.store.put(name, Uint8Array.from(bytes));
      }, [path, Array.from(new TextEncoder().encode(external))]);
      await grid.locator('[data-grid-cell="B2"]').click();
      await dialog.getByRole("textbox", { name: "Cell contents" }).fill("99");
      await dialog.getByRole("textbox", { name: "Cell contents" }).press("Enter");
      assert.equal(await waitSource(page, path, (text) => text.includes("| Pump | 99 |")),
        external.replace("| Pump | 8 |", "| Pump | 99 |"));
    } finally { await context.close(); }
  });

  await check("workbook drafts follow a moved sheet and cannot overwrite a replacement", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      const path = "External workbook edits.md";
      const target = "| Tool | Count |\r\n| --- | --- |\r\n| Pump | 3 |\r\n";
      const original = "\uFEFF# Workbook\r\n\r\n## Tools\r\n\r\n" + target;
      await seed(page, path, original);
      await openNote(page, path);
      const { dialog, grid } = await fullGrid(page);
      await grid.locator('[data-grid-cell="B2"]').click();
      const field = dialog.getByRole("textbox", { name: "Cell contents" });
      await field.fill("8");
      const inserted = "## Inventory\r\n\r\n| Item | Qty |\r\n| --- | --- |\r\n| Pear | 2 |\r\n\r\n";
      const moved = original.replace("## Tools", inserted + "## Tools");
      await overwrite(page, path, moved);
      await field.press("Enter");
      const saved = moved.replace("| Pump | 3 |", "| Pump | 8 |");
      assert.equal(await waitSource(page, path, (text) => text.includes("| Pump | 8 |")), saved);
      await dialog.getByRole("tab", { name: "Tools", selected: true }).waitFor();
      await grid.locator('[data-grid-cell="B2"]', { hasText: /^8$/ }).click();
      await field.fill("9");
      const replacement = saved.replace(target.replace("| Pump | 3 |", "| Pump | 8 |"),
        "| Tool | Count |\r\n| --- | --- |\r\n| Wrench | 5 |\r\n");
      await overwrite(page, path, replacement);
      await field.press("Enter");
      await dialog.getByText(/B2 changed elsewhere and now holds “5”/).waitFor();
      await page.waitForFunction(() => document.querySelector(".workbook-view .cell-bar input")?.value === "9");
      await page.getByRole("button", { name: /^Close Grid:/ }).click();
      await dialog.getByText(/Could not save your edit/).waitFor();
      assert.equal(await field.inputValue(), "9");
      assert.equal(await source(page, path), replacement);
    } finally { await context.close(); }
  });

  await check("sheet switching waits for a pending structure edit", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      const path = "Tables with pending row.md";
      const text = "| Fruit | Qty |\n| --- | --- |\n| Pear | 2 |\n\nBetween.\n\n| Tool | Count |\n| --- | --- |\n| Pump | 3 |\n";
      await seed(page, path, text);
      await openNote(page, path);
      await page.evaluate(() => {
        const store = window.pkmSpike.store;
        const edit = store.edit.bind(store);
        const held = new Promise((resolve) => { window.releaseStructure = resolve; });
        store.edit = async (request) => { window.structureStarted = true; await held; return edit(request); };
      });
      const { dialog, grid } = await fullGrid(page);
      await grid.locator('[data-grid-cell="A2"]').click();
      await dialog.locator('summary[aria-label="Insert"]').click();
      await dialog.getByRole("button", { name: "Insert row below", exact: true }).click();
      await page.waitForFunction(() => window.structureStarted);
      const tabs = dialog.getByRole("tablist", { name: "Tables in this note" });
      await tabs.getByRole("tab", { name: "Table 2" }).click();
      await page.waitForTimeout(200);
      const selected = await tabs.getByRole("tab", { name: "Table 1" }).getAttribute("aria-selected");
      await page.evaluate(() => window.releaseStructure());
      assert.equal(selected, "true", "the first table remains selected while its row is saving");
      await tabs.locator('[role="tab"][aria-selected="true"]', { hasText: "Table 2" }).waitFor();
      const after = await source(page, path);
      assert.ok(after.startsWith("| Fruit | Qty |\n| --- | --- |\n| Pear | 2 |\n"));
      assert.ok(after.endsWith("\nBetween.\n\n| Tool | Count |\n| --- | --- |\n| Pump | 3 |\n"));
    } finally { await context.close(); }
  });

  await check("conversion waits for the current Markdown cell edit to be saved", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      await seed(page, notePath, note);
      await openNote(page, notePath);
      await page.evaluate(() => {
        const store = window.pkmSpike.store;
        const edit = store.edit.bind(store);
        const held = new Promise((resolve) => { window.releaseGridEdit = resolve; });
        store.edit = async (request) => { await held; return edit(request); };
      });
      const { dialog, grid } = await fullGrid(page);
      await grid.locator('[data-grid-cell="B2"]').click();
      await dialog.getByRole("textbox", { name: "Cell contents" }).fill("=2+2");
      await dialog.getByRole("button", { name: "Convert to CSV", exact: true }).click();
      await page.waitForTimeout(200);
      const beforeSave = await page.getByRole("dialog", { name: "Convert table" }).count();
      await page.evaluate(() => window.releaseGridEdit());
      assert.equal(beforeSave, 0, "conversion must wait for the pending edit");
      await page.getByRole("dialog", { name: "Convert table" }).waitFor();
      await waitSource(page, notePath, (text) => text.includes("| Řepa | =2+2 | 2,5 |"));
    } finally { await context.close(); }
  });

  await check("a failed cell save keeps the draft and prevents conversion", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      await seed(page, notePath, note);
      await openNote(page, notePath);
      await page.evaluate(() => {
        window.pkmSpike.store.edit = async () => { throw new Error("Synthetic write failure"); };
      });
      const { dialog, grid } = await fullGrid(page);
      await grid.locator('[data-grid-cell="B2"]').click();
      await dialog.getByRole("textbox", { name: "Cell contents" }).fill("=2+2");
      await dialog.getByRole("button", { name: "Convert to CSV", exact: true }).click();
      await dialog.getByText("Could not save your edit. Review it before leaving this sheet.").waitFor();
      assert.equal(await dialog.getByRole("textbox", { name: "Cell contents" }).inputValue(), "=2+2");
      assert.equal(await page.getByRole("dialog", { name: "Convert table" }).count(), 0);
      assert.equal(await source(page, notePath), note);
    } finally { await context.close(); }
  });

  await check("conversion waits for a pending pasted range", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      await seed(page, notePath, note);
      await openNote(page, notePath);
      await page.evaluate(() => {
        const store = window.pkmSpike.store;
        const edit = store.edit.bind(store);
        const held = new Promise((resolve) => { window.releaseGridPaste = resolve; });
        store.edit = async (request) => { window.gridPasteStarted = true; await held; return edit(request); };
      });
      const { dialog, grid } = await fullGrid(page);
      await grid.locator('[data-grid-cell="B2"]').click();
      await page.evaluate(() => navigator.clipboard.writeText("7\t8"));
      await page.keyboard.press("Control+v");
      await page.waitForFunction(() => window.gridPasteStarted);
      await dialog.locator('summary[aria-label="More"]').click();
      await dialog.getByRole("button", { name: "Convert to CSV", exact: true }).click();
      await page.waitForTimeout(200);
      const beforeSave = await page.getByRole("dialog", { name: "Convert table" }).count();
      await page.evaluate(() => window.releaseGridPaste());
      assert.equal(beforeSave, 0, "conversion must wait for the pasted cells");
      await page.getByRole("dialog", { name: "Convert table" }).waitFor();
      await waitSource(page, notePath, (text) => text.includes("| Řepa | 7 | 8 |"));
    } finally { await context.close(); }
  });

  await check("one-time calculation writes a plain value, never a live formula", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    try {
      const page = await openApp(context);
      await seed(page, notePath, note);
      await openNote(page, notePath);
      const { dialog, grid } = await fullGrid(page);
      await grid.locator('[data-grid-cell="B2"]').click();
      await page.keyboard.down("Shift");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.up("Shift");
      const calculate = dialog.locator('summary[aria-label="Calculate"]');
      if (await calculate.isVisible()) await calculate.click();
      else {
        await dialog.locator('summary[aria-label="More"]').click();
        await dialog.locator(".grid-menu-section[data-calculate] > summary").click();
      }
      await dialog.getByRole("button", { name: "sum", exact: true }).click();
      assert.match(await dialog.locator(".grid-status").innerText(), /sum: 15/);
      // The numbers added up stay: the total goes into the empty cell the user picks.
      await dialog.getByRole("button", { name: "Insert total…" }).filter({ visible: true }).click();
      await dialog.getByText(/^Total 15: choose an empty cell/).waitFor();
      await grid.locator('[data-grid-cell="B5"]').click();
      const after = await waitSource(page, notePath, (text) => text.includes("15"));
      assert.ok(!after.includes("="), "a one-time calculation is a plain value in the note");
      await grid.locator('[data-grid-cell="A2"]').click();
      await page.keyboard.press("Control+z");
      await waitSource(page, notePath, (text) => text === note);
    } finally { await context.close(); }
  });

  await check("CSV sheet formulas still evaluate in the full grid", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      await seed(page, csvPath, csv);
      await openNote(page, csvPath, "Grid");
      const grid = page.getByRole("grid", { name: "Sheet" });
      await grid.waitFor();
      const cells = await grid.locator("td.sheet-formula-cell").allTextContents();
      assert.deepEqual(cells, ["6", "20"], `CSV formula display values: ${JSON.stringify(cells)}`);
      assert.equal(await source(page, csvPath), csv, "evaluation never rewrote the CSV");
      await capture(page, "csv-formulas-full-grid");
    } finally { await context.close(); }
  });

  for (const [name, viewport, change] of [
    ["desktop-dark-compact", { width: 1440, height: 900 }, { mode: "dark", density: "compact" }],
    ["phone-light", { width: 412, height: 915 }, { mode: "light", density: "comfortable" }],
    ["phone-dark", { width: 412, height: 915 }, { mode: "dark", density: "compact" }],
  ]) {
    await check(`screenshot ${name}`, async () => {
      const context = await browser.newContext({ viewport, isMobile: viewport.width < 500, hasTouch: viewport.width < 500 });
      try {
        const page = await openApp(context);
        await settings(page, change);
        await seed(page, notePath, note);
        await openNote(page, notePath);
        const { dialog } = await fullGrid(page);
        await dialog.locator('[data-grid-cell="B2"]').click();
        await capture(page, `full-grid-${name}`);
        assert.equal(await dialog.getByRole("grid", { name: "Table" }).isVisible(), true);
      } finally { await context.close(); }
    });
  }
} finally {
  await browser.close();
  server.close();
}

if (failures.length) {
  console.log(`\n${failures.length} scenario(s) failed:\n${failures.map(({ name, message }) => `- ${name}: ${message}`).join("\n")}`);
  process.exitCode = 1;
} else {
  console.log(`${only ? `Grid parity scenarios matching ${only}` : "All grid parity web scenarios"} passed. Screenshots: ${evidence}`);
}
