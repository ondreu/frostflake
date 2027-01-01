#!/usr/bin/env node
// Synthetic OPFS journeys for in-note tables, Markdown grid tabs and CSV formulas.
import assert from "node:assert/strict";
import { createReadStream, readFileSync } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const before = process.argv.includes("--before");
const evidence = resolve(process.env.FROSTFLAKE_GRID_EVIDENCE ?? join(root, "test-results", "tables-grid"));
const phase = before ? "before" : "after";
const browserArg = process.argv.indexOf("--browser");
const browserName = browserArg >= 0 ? process.argv[browserArg + 1]
  : process.argv.find((arg) => arg.startsWith("--browser="))?.slice("--browser=".length) ?? "chromium";
const only = process.argv.find((arg) => arg.startsWith("--only="))?.slice("--only=".length);
assert.ok(playwright[browserName], `Unknown browser ${browserName}`);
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
const browser = await playwright[browserName].launch();
const evidenceDir = join(evidence, phase, browserName);
await mkdir(evidenceDir, { recursive: true });
const failures = [];
const notePath = "Tables grid fixture.md";
const csvPath = "Tables formulas.csv";
const original = "\uFEFF# Tables\r\n\r\n| Fruit | Qty |\r\n| --- | --- |\r\n| Pear | 2 |\r\n\r\nBetween.\r\n\r\n| Tool | Count |\r\n| --- | --- |\r\n| Pump | 3 |\r\n\r\nEnd.\r\n";
const csv = "Qty,Price,Total\r\n2,3,=A2*B2\r\n";
const workbookPath = "Workbook example.md";
const workbookSource = "# Workbook example\r\n\r\nKeep this paragraph.\r\n\r\n## Costs\r\n\r\n| Item | Amount |\r\n| --- | --- |\r\n| Pear | 2 |\r\n| Apple | 3 |\r\n\r\n## Empty\r\n\r\n|  |  |\r\n| --- | --- |\r\n|  |  |\r\n\r\n## Totals\r\n\r\n```csv\r\nLabel,Total\r\n**Combined**,=SUM('Costs'!B2:B3)\r\n```\r\n";
const polishPath = "Grid polish fixture.md";
const polishOriginal = "# Gradebook\r\n\r\n| Student | Score |\r\n| --- | --- |\r\n| Ada | 900 |\r\n| Bob | 1200 |\r\n| Cleo | 1500 |\r\n\r\nEnd.\r\n";

async function openNote(page, path) {
  let explorer = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
  if (!await page.locator('nav[aria-label="Files"]').isVisible() && !await explorer.count()) {
    const back = page.getByRole("button", { name: "Back", exact: true });
    if (await back.count()) await back.first().click();
    explorer = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
  }
  if (!await page.locator('nav[aria-label="Files"]').isVisible() && await explorer.count()) await explorer.click();
  await page.locator(`nav[aria-label="Files"] button[title="${path}"]`).click();
  // Missing once in CI (December 25), right after a reload, and not again in 150 tries: it says what the page got and held.
  await page.locator(`.note-header[data-path="${path}"]`).waitFor({ state: "attached" }).catch(async (error) => {
    const held = await page.evaluate((path) => {
      const row = document.querySelector(`nav[aria-label="Files"] button[title="${path}"]`);
      return { presses: window.pressesSeen, now: Math.round(performance.now()), header: document.querySelector(".note-header")?.dataset.path,
        tabs: [...document.querySelectorAll("[role=tab]")].map((tab) => `${tab.textContent} ${tab.getAttribute("aria-selected")}`),
        row: row && { disabled: row.disabled, picked: row.dataset.picked, current: row.getAttribute("aria-current"), classes: row.className },
        says: [...document.querySelectorAll("[role=status], [role=alert]")].map((each) => each.innerText).filter(Boolean),
        reloadedForUpdate: sessionStorage.getItem("ff-update-reload") };
    }, path);
    throw new Error(`${path} did not open: ${JSON.stringify(held)}`, { cause: error });
  });
  await page.waitForFunction(() => document.querySelector(".preview .ProseMirror") !== null || document.querySelector(".sheet-grid") !== null);
  await page.locator(".preview .unit, .sheet-grid").first().waitFor();
}
async function source(page, path) {
  return page.evaluate((name) => window.pkmSpike.host.readNote(name).then((note) => note.source), path);
}
async function waitSource(page, path, expected) {
  const matches = typeof expected === "function" ? expected : (text) => text === expected;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const text = await source(page, path);
    if (matches(text)) return text;
    await page.waitForTimeout(100);
  }
  const text = await source(page, path);
  if (typeof expected === "function") assert.ok(matches(text), `Unexpected note source: ${JSON.stringify(text)}`);
  else assert.equal(text, expected, "the note must contain the expected bytes");
}

const workbook = (page) => page.getByRole("region", { name: "Workbook", exact: true });
async function closeGrid(page, device, title) {
  if (device !== "phone") return page.getByRole("button", { name: `Close Grid: ${title}`, exact: true }).click();
  // On the phone the grid has a history entry, and closing it steps back; a reload before that step is done is aborted.
  await page.evaluate(() => { window.gridStep = new Promise((done) => window.addEventListener("popstate", () => done(true), { once: true })); });
  await workbook(page).getByRole("button", { name: "Close grid", exact: true }).click();
  await page.evaluate(() => window.gridStep);
}

async function capture(page, name, state) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(evidenceDir, `${name}-${state}.png`), animations: "disabled" });
}

async function openToolbarMenu(panel, label) {
  const trigger = panel.locator(`summary[aria-label="${label}"]`);
  if (await trigger.isVisible()) {
    await trigger.click();
    return () => trigger.click();
  }
  const more = panel.locator('summary[aria-label="More"]');
  await more.click();
  const section = panel.locator(".grid-menu-section > summary").getByText(label, { exact: true });
  await section.click();
  return async () => { await section.click(); await more.click(); };
}

async function evidenceJourney(page, name, device, excelRequests) {
  await openNote(page, workbookPath);
  const openLabel = before ? "Full screen" : "Open in Grid";
  const first = page.locator(".preview .note-table").first();
  await first.hover();
  await first.getByRole("button", { name: openLabel, exact: true }).click();
  const panel = before ? page.getByRole("dialog", { name: "Table", exact: true }) : workbook(page);
  await panel.getByRole("grid").waitFor();
  await capture(page, name, "filled-and-sheet-tabs");
  if (!before) {
    const toolbar = panel.getByRole("toolbar", { name: "Grid formatting" });
    const toolbarBox = await toolbar.boundingBox();
    assert.ok(toolbarBox, "the toolbar is visible");
    for (const label of ["Copy selection as TSV", "Paste from clipboard"]) {
      const box = await toolbar.getByRole("button", { name: label, exact: true }).boundingBox();
      assert.ok(box && box.x >= toolbarBox.x && box.x + box.width <= toolbarBox.x + toolbarBox.width,
        `${label} is directly available in the toolbar`);
      if (device === "phone") assert.ok(box.width >= 44 && box.height >= 44, `${label} has a touch-sized target`);
    }
    if (device === "desktop") {
      for (const label of ["Calculate", "Export"]) {
        assert.ok(await toolbar.locator(`summary[aria-label="${label}"]`).isVisible(), `${label} is directly available on desktop`);
      }
      const scroller = panel.locator(".fullscreen-table");
      const openWidth = await scroller.evaluate((element) => element.clientWidth);
      const columns = panel.locator("[data-column-header]");
      const openColumns = await columns.count();
      const sheetSource = await source(page, workbookPath);
      await page.getByRole("button", { name: "Collapse sidebar", exact: true }).click();
      await page.getByRole("button", { name: "Close context", exact: true }).click();
      const expanded = await scroller.evaluate((element) => ({ width: element.clientWidth }));
      assert.ok(expanded.width > openWidth, "collapsing both panels makes the grid viewport wider");
      await page.waitForFunction((previous) => {
        const grid = document.querySelector(".workbook-view .fullscreen-table");
        return grid.querySelectorAll("[data-column-header]").length > previous &&
          grid.querySelector("table").getBoundingClientRect().width >= grid.clientWidth - 1;
      }, openColumns);
      assert.equal(await source(page, workbookPath), sheetSource, "viewport columns do not change the stored sheet");
      assert.ok(await toolbar.evaluate((element) => element.scrollWidth <= element.clientWidth), "the expanded toolbar fits");
      // The panels glide away, and the last tools come once they are gone.
      const shown = (tool) => tool.waitFor({ timeout: 5000 }).then(() => true, () => false);
      for (const label of ["Clipboard formats", "Cells"]) {
        assert.ok(await shown(toolbar.locator(`summary[aria-label="${label}"]`)), `${label} moves onto the wider toolbar`);
      }
      for (const label of ["Freeze above and left", "Range", "Conditional formatting…", "Import CSV or XLSX…"]) {
        assert.ok(await shown(toolbar.getByRole("button", { name: label, exact: true })), `${label} is a direct toolbar action`);
      }
      assert.equal(await toolbar.getByRole("button", { name: "Edit", exact: true }).count(), 0, "a cell is edited by typing in it");
      // A click on a cell that a panel still glides over is tried again with the grid scrolled sideways, and a scrolled grid keeps more columns.
      await page.waitForFunction(() => {
        const cell = document.querySelector('.workbook-view [data-grid-cell="B2"]');
        const box = cell.getBoundingClientRect();
        const gliding = document.getAnimations().some((motion) => motion.playState === "running" && motion.effect?.target?.closest?.(".glacier-shell"));
        return !gliding && cell.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      });
      await panel.locator('[data-grid-cell="B2"]').click();
      assert.equal(await scroller.evaluate((element) => element.scrollLeft), 0, "a click on a visible cell does not scroll the grid");
      const freeze = toolbar.getByRole("button", { name: /^(Freeze above and left|Unfreeze)$/ });
      await freeze.click();
      assert.equal(await freeze.getAttribute("aria-pressed"), "true");
      await freeze.click();
      assert.equal(await freeze.getAttribute("aria-pressed"), "false");
      await capture(page, name, "panels-collapsed");
      const closeClipboard = await openToolbarMenu(panel, "Clipboard formats");
      await panel.getByRole("button", { name: "Copy as HTML", exact: true }).waitFor();
      await capture(page, name, "panels-collapsed-clipboard");
      await closeClipboard();
      await page.getByRole("button", { name: "Expand sidebar", exact: true }).first().click();
      await page.getByRole("button", { name: "Show context", exact: true, expanded: false }).click();
      await page.waitForFunction((count) => document.querySelectorAll(".workbook-view [data-column-header]").length === count, openColumns);
      assert.ok(await toolbar.locator('summary[aria-label="More"]').isVisible(), "the narrower toolbar restores More");
      const rows = await panel.locator("[data-row-header]").count();
      const desktopViewport = page.viewportSize();
      await page.setViewportSize({ width: desktopViewport.width, height: 1600 });
      await page.waitForFunction((previous) => {
        const grid = document.querySelector(".workbook-view .fullscreen-table");
        return grid.querySelectorAll("[data-row-header]").length > previous &&
          grid.querySelector("table").getBoundingClientRect().height >= grid.clientHeight;
      }, rows);
      await page.setViewportSize(desktopViewport);
      await page.waitForFunction((count) => document.querySelectorAll(".workbook-view [data-row-header]").length === count, rows);
      await scroller.evaluate((element) => element.scrollTo(element.scrollWidth, element.scrollHeight));
      await page.waitForFunction(({ columns, rows }) => {
        const grid = document.querySelector(".workbook-view .fullscreen-table");
        return grid.querySelectorAll("[data-column-header]").length > columns && grid.querySelectorAll("[data-row-header]").length > rows;
      }, { columns: openColumns, rows });
      assert.equal(await source(page, workbookPath), sheetSource, "scroll growth does not change the stored sheet");
      await panel.getByRole("tab", { name: "Empty", exact: true }).click();
      await panel.getByRole("tab", { name: "Empty", exact: true, selected: true }).waitFor();
      await panel.getByRole("tab", { name: "Costs", exact: true }).click();
      await panel.getByRole("tab", { name: "Costs", exact: true, selected: true }).waitFor();
      await panel.getByRole("grid").locator('[data-grid-cell="A1"]', { hasText: "Item" }).waitFor();
    } else {
      const viewport = page.viewportSize();
      await page.setViewportSize({ width: 360, height: 800 });
      assert.ok(await toolbar.evaluate((el) => el.scrollWidth <= el.clientWidth), "the narrow phone toolbar fits");
      await page.setViewportSize(viewport);
    }
  }
  if (before) {
    for (const [label, state] of [["Cell actions", "insert"], ["Delete row or column", "delete"], ["Export", "more"]]) {
      const menu = panel.locator(`summary[aria-label="${label}"]`).first();
      if (device === "phone" && label === "Export") continue;
      await menu.click();
      await capture(page, name, state);
      await menu.click();
    }
    if (device === "phone") {
      const touchMore = panel.getByRole("toolbar", { name: "Grid actions" }).getByRole("button", { name: "More", exact: true });
      await touchMore.click();
      await capture(page, name, "more");
      await touchMore.click();
    }
    await panel.getByRole("button", { name: "Sort column ascending (view only)" }).click();
    await capture(page, name, "sort");
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await page.locator(".preview .note-table").nth(1).getByRole("button", { name: openLabel, exact: true }).click();
  } else {
    for (const label of ["Insert", "Delete", "Calculate", "Export", "More"]) {
      const close = await openToolbarMenu(panel, label);
      await capture(page, name, label.toLowerCase());
      await close();
    }
    const options = panel.getByRole("button", { name: "Sort and filter column A", exact: true });
    await options.click();
    await panel.getByRole("dialog", { name: "Sort and filter column A" }).waitFor();
    await capture(page, name, "column-menu");
    await page.keyboard.press("Escape");
    await panel.getByRole("tab", { name: "Empty" }).click();
    await panel.getByText("Click a cell and type.", { exact: false }).waitFor();
  }
  await panel.getByRole("grid").waitFor();
  await capture(page, name, "empty");
  if (before) {
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    return;
  }
  const grid = panel.getByRole("grid");
  const bar = panel.getByPlaceholder("Type a value", { exact: true });
  await grid.locator('[data-grid-cell="A1"]').click();
  await bar.fill("Item");
  await bar.press("Tab");
  assert.equal(await panel.getByLabel("Cell reference").textContent(), "B1");
  await bar.fill("Price");
  await bar.press("Enter");
  assert.equal(await panel.getByLabel("Cell reference").textContent(), "B2");
  await grid.locator('[data-grid-cell="A2"]').click();
  await page.evaluate(() => {
    let text = "Carrot";
    let items = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      readText: async () => text,
      writeText: async (value) => { text = value; },
      write: async (value) => { items = value; },
      read: async () => items.length ? items : [new ClipboardItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
      })],
    } });
  });
  const paste = panel.getByRole("button", { name: "Paste from clipboard", exact: true });
  await paste.click();
  await grid.locator('[data-grid-cell="A2"]', { hasText: "Carrot" }).click();
  await page.evaluate(() => navigator.clipboard.writeText("Sentinel"));
  await panel.getByRole("button", { name: "Copy selection as TSV", exact: true }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "Carrot");
  assert.match(await panel.locator(".markdown-grid > .grid-status").innerText(), /Copied 1 cells/);

  const beforeRichPaste = await waitSource(page, workbookPath, (text) => text.includes("| Carrot |"));
  const firstCell = grid.locator('[data-grid-cell="A2"]');
  const carrotCell = grid.locator('[data-grid-cell="A2"]', { hasText: /^Carrot$/ });
  await firstCell.click();
  await firstCell.evaluate((cell) => {
    const data = new DataTransfer();
    data.setData("text/plain", "Plain\tFallback");
    data.setData("text/html", '<table><tr><td><strong>Carrot | pea</strong></td><td><span style="font-style: italic">Fresh</span> <del>old</del> <code>label</code><template>Ignored</template></td></tr></table>');
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
    // Firefox drops the transfer data on untrusted paste events.
    if (!event.clipboardData?.types.length) Object.defineProperty(event, "clipboardData", { value: data });
    cell.dispatchEvent(event);
  });
  const richRow = "| **Carrot \\| pea** | *Fresh* ~~old~~ `label` |";
  const richSource = await waitSource(page, workbookPath, (text) => text.includes(richRow));
  await firstCell.click();
  await page.keyboard.press("Shift+ArrowRight");
  async function copyAs(label, evidenceState) {
    const more = panel.locator('summary[aria-label="More"]');
    await more.click();
    const menu = panel.locator(".grid-menu-section > summary").getByText("Clipboard formats", { exact: true });
    const action = panel.getByRole("button", { name: label, exact: true });
    if (!await action.isVisible()) await menu.click();
    if (evidenceState) await capture(page, name, evidenceState);
    await action.click();
  }
  await copyAs("Copy as Markdown", "clipboard-formats");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), richRow + "\n| --- | --- |");
  await copyAs("Copy as HTML");
  const htmlClipboard = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return {
      html: await (await item.getType("text/html")).text(),
      plain: await (await item.getType("text/plain")).text(),
    };
  });
  assert.ok(htmlClipboard.html.includes("<strong>Carrot | pea</strong></td><td><em>Fresh</em> <del>old</del> <code>label</code>"));
  assert.equal(htmlClipboard.plain, "**Carrot | pea**\t*Fresh* ~~old~~ `label`");
  await panel.getByRole("button", { name: "Undo", exact: true }).click();
  await waitSource(page, workbookPath, beforeRichPaste);

  await carrotCell.click();
  await page.evaluate(async () => { await navigator.clipboard.write([]); });
  await paste.click();
  await waitSource(page, workbookPath, richSource);
  await panel.getByRole("button", { name: "Undo", exact: true }).click();
  await waitSource(page, workbookPath, beforeRichPaste);

  await carrotCell.click();
  await page.evaluate(() => { delete navigator.clipboard; });
  await panel.locator('summary[aria-label="Insert"]').click();
  await panel.getByRole("button", { name: "Insert row below", exact: true }).click();
  await waitSource(page, workbookPath, (text) => /\| Carrot \|[^\n]*\n\|[^\n]*\n\r?\n## Totals/.test(text));
  await carrotCell.click();
  await panel.locator('summary[aria-label="Insert"]').click();
  await panel.getByRole("button", { name: "Insert column right", exact: true }).click();
  await grid.locator('[data-grid-cell="C1"]', { hasText: "Price" }).waitFor();


  await panel.getByRole("tab", { name: "Costs" }).click();
  await grid.locator('[data-grid-cell="A2"]', { hasText: "Pear" }).waitFor();
  const beforeView = await source(page, workbookPath);
  await grid.locator('[data-grid-cell="B2"]').click();
  const closeCalculate = await openToolbarMenu(panel, "Calculate");
  await panel.getByRole("button", { name: "sum", exact: true }).click();
  assert.match(await panel.locator(".markdown-grid > .grid-status").innerText(), /sum: 5/);
  await closeCalculate();
  const options = grid.locator('[data-grid-cell="A1"]').getByRole("button", { name: "Sort and filter column A", exact: true });
  const columnMenu = panel.getByRole("dialog", { name: "Sort and filter column A" });
  assert.equal(await panel.getByRole("toolbar").getByRole("button", { name: "Filter", exact: true }).count(), 0);
  await options.click();
  const ascending = columnMenu.getByRole("button", { name: "A → Z", exact: true });
  assert.equal(await ascending.locator("svg").count(), 1);
  await ascending.click();
  assert.match(await grid.locator("tbody tr").nth(1).innerText(), /Apple/);
  assert.equal(await options.getAttribute("data-sorted"), "true");
  await options.click();
  await columnMenu.getByRole("searchbox", { name: "Filter rows" }).fill("Pear");
  await columnMenu.getByRole("button", { name: "Apply filter", exact: true }).click();
  assert.equal(await grid.locator("tbody tr").count(), 2);
  assert.equal(await options.getAttribute("data-filtered"), "true");
  assert.equal(await source(page, workbookPath), beforeView, "sort and filter do not write to the note");
  await options.click();
  await columnMenu.getByRole("button", { name: "Clear filter", exact: true }).click();

  await panel.getByRole("tab", { name: "Totals" }).click();
  await grid.locator('[data-grid-cell="B2"]', { hasText: /^5$/ }).waitFor();
  assert.ok(await panel.getByPlaceholder("Type a value or =formula").isVisible());
  await capture(page, name, "csv-formula");
  await panel.getByRole("button", { name: "+ Sheet", exact: true }).click();
  await panel.getByRole("tab", { name: "Sheet 4", exact: true }).waitFor();
  await panel.getByRole("tab", { name: "Totals" }).click();
  await grid.locator('[data-grid-cell="B2"]', { hasText: /^5$/ }).waitFor();

  async function download(label, choice) {
    const close = await openToolbarMenu(panel, "Export");
    const response = page.waitForEvent("download");
    await panel.getByRole("button", { name: label, exact: true }).click();
    if (choice) await page.getByRole("dialog").locator(`[data-${choice}]`).click();
    const result = await response;
    const bytes = readFileSync(await result.path());
    await close();
    return bytes;
  }

  assert.match((await download("Export CSV", "values")).toString("utf8"), /\*\*Combined\*\*,5\r?\n/, "a CSV file for other programs has the values");
  const csvBytes = await download("Export CSV", "formulas");
  assert.match(csvBytes.toString("utf8"), /\*\*Combined\*\*,=SUM\('Costs'!B2:B3\)/);
  await panel.locator('input[type="file"]').setInputFiles({ name: "Csv round trip.csv", mimeType: "text/csv", buffer: csvBytes });
  await panel.getByRole("tab", { name: "Csv round trip", exact: true }).waitFor();
  const csvRoundTrip = await source(page, workbookPath);
  assert.ok(csvRoundTrip.startsWith(beforeView.split("## Empty")[0]), "imports leave earlier Markdown bytes intact");
  assert.match(csvRoundTrip, /## Csv round trip\r\n\r\n```csv\r\nLabel,Total\r\n\*\*Combined\*\*,=SUM/);

  assert.deepEqual(excelRequests, [], "opening the workbook and using CSV must not fetch Excel");
  const xlsx = await download("Export workbook as XLSX");
  assert.ok(excelRequests.some((url) => url.includes("exceljs.min-")), "the first XLSX action fetches Excel");
  assert.equal(xlsx.subarray(0, 2).toString(), "PK");
  const { Workbook } = createRequire(new URL("../apps/web/package.json", import.meta.url))("exceljs");
  const excel = new Workbook();
  await excel.xlsx.load(xlsx);
  assert.equal(excel.worksheets.length, 5);
  const totalSheet = excel.getWorksheet("Totals");
  assert.equal(totalSheet.getCell("A2").value.richText[0].font.bold, true);
  assert.equal(totalSheet.getCell("A2").text, "Combined");
  assert.equal(totalSheet.getCell("B2").formula, "SUM('Costs'!B2:B3)");
  await panel.locator('input[type="file"]').setInputFiles({ name: "Workbook round trip.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: xlsx });
  await panel.getByRole("tab", { name: "Totals (2)", exact: true }).waitFor();
  const after = await source(page, workbookPath);
  assert.ok(after.startsWith(csvRoundTrip), "XLSX import appends all worksheets in one edit");
  assert.match(after.slice(csvRoundTrip.length), /\*\*Combined\*\*,=SUM\('Costs \(2\)'!B2:B3\)/);

  await panel.getByRole("tab", { name: "Totals (2)", exact: true }).click();
  await grid.locator('[data-grid-cell="B2"]', { hasText: /^5$/ }).waitFor();
  const dateWorkbook = new Workbook();
  const dates = dateWorkbook.addWorksheet("Dates");
  dates.addRow(["Date", "Timestamp", "Fraction"]);
  dates.addRow([new Date("2026-03-08T00:00:00Z"), new Date("2026-03-08T13:04:05Z"), new Date("2026-03-08T13:04:05.125Z")]);
  dates.getCell("A2").numFmt = "yyyy-mm-dd";
  dates.getCell("B2").numFmt = "yyyy-mm-dd hh:mm:ss";
  dates.getCell("C2").numFmt = "yyyy-mm-dd hh:mm:ss.000";
  await panel.locator('input[type="file"]').setInputFiles({
    name: "Dates.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(await dateWorkbook.xlsx.writeBuffer()),
  });
  // A fraction of a second is lost, and said so first.
  const lost = page.getByRole("dialog", { name: "Import workbook" });
  assert.match(await lost.locator('[data-loss="look"]').innerText(), /C2/);
  await lost.locator("[data-import]").click();
  await panel.getByRole("tab", { name: "Dates", exact: true }).waitFor();
  assert.match(await source(page, workbookPath), /Date,Timestamp,Fraction\r\n2026-03-08,2026-03-08 13:04:05,2026-03-08 13:04:05/);
  await panel.getByRole("tab", { name: "Totals", exact: true }).click();
  await grid.locator('[data-grid-cell="A2"]').click();
  await panel.getByPlaceholder("Type a value or =formula").fill("Saved on close");
  await closeGrid(page, device, "Workbook example");
  await panel.waitFor({ state: "detached" });
  assert.match(await source(page, workbookPath), /Saved on close,=SUM/);
}


try {
  for (const [device, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 412, height: 915 }]]) {
    for (const theme of ["light", "dark"]) {
      const name = `${device}-${theme}`;
      if (only && name !== only) continue;
      const context = await browser.newContext({ viewport, ...(device === "phone" && browserName === "chromium" ? { isMobile: true, hasTouch: true } : {}) });
      let page;
      try {
        const excelRequests = [];
        context.on("request", (request) => {
          if (/\/assets\/(?:exceljs\.min|grid-excel)-[\w-]+\.js(?:\?|$)/.test(request.url())) excelRequests.push(request.url());
        });
        page = await context.newPage();
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("dialog", (dialog) => void dialog.dismiss());
        page.setDefaultTimeout(30_000);
        await page.addInitScript((mode) => {
          window.pressesSeen = [];
          for (const kind of ["pointerdown", "click"]) window.addEventListener(kind, (event) => {
            window.pressesSeen.push(`${Math.round(performance.now())} ${kind} ${event.target.closest?.("button")?.title || event.target.className}`);
          }, true);
          const settings = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
          localStorage.setItem("pkm-settings", JSON.stringify({ ...settings, mode, density: mode === "dark" ? "compact" : "comfortable" }));
        }, theme);
        await page.goto(`${base}?store=opfs`);
        await page.waitForFunction(() => window.pkmSpike?.host?.readNote);
        await page.evaluate(async ({ notePath, original, csvPath, csv, polishPath, polishOriginal, workbookPath, workbookSource }) => {
          const bytes = (text) => new TextEncoder().encode(text);
          await window.pkmSpike.store.put(notePath, bytes(original));
          await window.pkmSpike.store.put(csvPath, bytes(csv));
          await window.pkmSpike.store.put(polishPath, bytes(polishOriginal));
          await window.pkmSpike.store.put(workbookPath, bytes(workbookSource));
        }, { notePath, original, csvPath, csv, polishPath, polishOriginal, workbookPath, workbookSource });
        await page.reload();
        await page.waitForFunction(() => window.pkmSpike?.host?.readNote);
        await page.locator(`html[data-theme="${theme}"]`).waitFor();
        await evidenceJourney(page, name, device, excelRequests);
        if (before) {
          console.log(`PASS ${name}: baseline screenshots`);
          continue;
        }
        await openNote(page, notePath);
        const first = page.locator(".preview .note-table").first();
        await first.locator('[data-cell="1:0"]').click();
        const inNote = first.getByRole("textbox", { name: "Row 1, column 1", exact: true });
        await inNote.fill("Pear fresh");
        await inNote.press("Tab");
        const next = first.getByRole("textbox", { name: "Row 1, column 2", exact: true });
        assert.equal(await next.textContent(), "2", "Tab keeps the next cell's value");
        await next.press("Escape");
        const inlineEdited = original.replace("| Pear | 2 |", "| Pear fresh | 2 |");
        await waitSource(page, notePath, inlineEdited);
        assert.equal(await first.locator(".table-tools, .table-context-actions").count(), 0);
        await page.screenshot({ path: join(evidenceDir, `${name}-note.png`), animations: "disabled" });

        // The bar shows with the pointer over the table.
        await first.hover();
        await first.getByRole("button", { name: "Open in Grid", exact: true }).click();
        const dialog = workbook(page);
        const grid = dialog.getByRole("grid", { name: "Table" });
        await grid.waitFor();
        await grid.locator('[data-grid-cell="A1"]').click();
        const destination = await grid.locator('[data-grid-cell="B2"]').boundingBox();
        assert.ok(destination, "the destination cell is visible");
        await page.mouse.move(destination.x + destination.width / 2, destination.y + destination.height / 2);
        await page.mouse.down();
        try {
          assert.deepEqual(await grid.locator('[aria-selected="true"]').evaluateAll((cells) =>
            cells.map((cell) => cell.getAttribute("data-grid-cell"))), ["B2"],
          "moving focus must not select the intervening range before click");
        } finally {
          await page.mouse.up();
        }
        if (device === "phone") {
          const ribbon = dialog.getByRole("toolbar", { name: "Grid formatting" });
          const ribbonBox = await ribbon.boundingBox();
          assert.ok(ribbonBox && ribbonBox.height <= 68, "phone grid tools fit one row");
          for (const label of ["Undo", "Redo"]) {
            const box = await ribbon.getByRole("button", { name: label, exact: true }).boundingBox();
            assert.ok(box && box.width >= 44 && box.height >= 44, `${label} has a touch-sized target`);
          }
          await grid.locator('[data-grid-cell="B2"]').click();
          await dialog.locator('summary[aria-label="More"]').click();
          await dialog.getByRole("button", { name: "Range", exact: true }).click();
          await grid.locator('[data-grid-cell="A2"]').click();
          assert.equal(await grid.locator('[data-grid-cell="A2"]').getAttribute("aria-selected"), "true");
          assert.equal(await grid.locator('[data-grid-cell="B2"]').getAttribute("aria-selected"), "true");
          await dialog.locator('summary[aria-label="More"]').click();
          await dialog.getByRole("button", { name: "Range", exact: true }).click();
        }
        assert.equal((await grid.locator('[data-grid-cell="A2"]').textContent())?.trim(), "Pear fresh");
        await grid.locator('[data-grid-cell="B2"]').click();
        await page.keyboard.type("=2+2");
        const bar = dialog.getByRole("textbox", { name: "Cell contents" });
        assert.equal(await bar.inputValue(), "=2+2");
        await dialog.getByText("Markdown tables store this as text. Formulas work in CSV.").waitFor();
        await bar.press("Enter");
        const literal = inlineEdited.replace("| Pear fresh | 2 |", "| Pear fresh | =2+2 |");
        await waitSource(page, notePath, literal);
        await grid.locator('[data-grid-cell="B2"]', { hasText: "=2+2" }).waitFor();
        const tabs = dialog.getByRole("tablist", { name: "Tables in this note" });
        assert.equal(await tabs.getByRole("tab").count(), 2);
        await tabs.getByRole("tab", { name: "Table 2" }).click();
        await tabs.locator('[role="tab"][aria-selected="true"]', { hasText: "Table 2" }).waitFor();
        await grid.locator('[data-grid-cell="B2"]').click();
        const secondBar = dialog.getByRole("textbox", { name: "Cell contents" });
        await secondBar.fill("8");
        await secondBar.press("Enter");
        const finalNote = literal.replace("| Pump | 3 |", "| Pump | 8 |");
        await waitSource(page, notePath, finalNote);
        await page.screenshot({ path: join(evidenceDir, `${name}-grid.png`), animations: "disabled" });
        await closeGrid(page, device, "Tables grid fixture");
        await dialog.waitFor({ state: "detached" });

        // Grid polish: a %%cf comment formats matching cells in plain Markdown,
        // and a long cell opens in the pop-out editor without breaking the row.
        await page.goto(`${base}?store=opfs`);
        await page.waitForFunction(() => window.pkmSpike?.host?.readNote);
        await page.waitForFunction(() => document.querySelector("nav"));
        await page.waitForTimeout(500);
        await openNote(page, polishPath);
        // The bar shows with the pointer over the table.
        await page.locator(".preview .note-table").first().hover();
        await page.locator(".preview .note-table").first().getByRole("button", { name: "Open in Grid", exact: true }).click();
        const polishDialog = workbook(page);
        const polishGrid = polishDialog.getByRole("grid", { name: "Table" });
        await polishGrid.waitFor();
        await polishGrid.locator('[data-grid-cell="B2"]').click();
        await page.keyboard.press("Shift+ArrowDown");
        await page.keyboard.press("Shift+ArrowDown");
        await polishDialog.locator('summary[aria-label="More"]').click();
        await polishDialog.getByRole("button", { name: "Conditional formatting…", exact: true }).click();
        const cf = polishDialog.getByRole("form", { name: "Conditional formatting", exact: true });
        await cf.waitFor();
        await cf.getByLabel("Value", { exact: true }).fill("1000");
        await cf.getByRole("button", { name: "Apply rule", exact: true }).click();
        // The rule records each cell it marked with a fingerprint of what it wrote
        // (FNV-1a, base 36, as grid-conditional.ts fingerprint()).
        const fp = (text) => {
          let hash = 0x811c9dc5;
          for (const byte of new TextEncoder().encode(text)) { hash ^= byte; hash = Math.imul(hash, 0x01000193) >>> 0; }
          return hash.toString(36).padStart(7, "0").slice(-6);
        };
        const b3 = `B3~${fp("**1200**")}`;
        const ruled = polishOriginal.replace("| Ada | 900 |", `| Ada | 900 %%cf B2:B4 > 1000 bold @${b3},B4~${fp("**1500**")}%% |`)
          .replace("| Bob | 1200 |", "| Bob | **1200** |").replace("| Cleo | 1500 |", "| Cleo | **1500** |");
        await waitSource(page, polishPath, ruled);
        // Editing a governed cell re-runs the rule: 500 loses the bold, 1200 gets it back.
        await polishGrid.locator('[data-grid-cell="B3"]').click();
        let polishBar = polishDialog.getByRole("textbox", { name: "Cell contents" });
        await polishBar.fill("500");
        await polishBar.press("Enter");
        await waitSource(page, polishPath, ruled.replace("**1200**", "500").replace(`${b3},`, ""));
        await polishGrid.locator('[data-grid-cell="B3"]').click();
        polishBar = polishDialog.getByRole("textbox", { name: "Cell contents" });
        await polishBar.fill("1200");
        await polishBar.press("Enter");
        await waitSource(page, polishPath, ruled);
        // A cell longer than the column opens in the pop-out editor; Enter in
        // the textarea becomes a space so the saved note stays a valid row.
        const longText = "Ada Lovelace computes the first algorithm and writes extensive notes";
        await polishGrid.locator('[data-grid-cell="A2"]').click();
        polishBar = polishDialog.getByRole("textbox", { name: "Cell contents" });
        await polishBar.fill(longText);
        await polishBar.press("Enter");
        await waitSource(page, polishPath, ruled.replace("| Ada |", "| " + longText + " |"));
        const defaultWidth = await polishGrid.locator('th[data-column-header="0"]').boundingBox();
        if (device !== "phone") {
          // All the columns that are selected fit what is in them, by one double click.
          const head = (index) => polishGrid.locator(`th[data-column-header="${index}"]`);
          const wide = async () => Promise.all([0, 1].map(async (index) => Math.round((await head(index).boundingBox()).width)));
          const was = await wide();
          await head(0).click({ position: { x: 20, y: 8 } });
          await head(1).click({ position: { x: 20, y: 8 }, modifiers: ["Shift"] });
          await head(1).locator(".grid-column-resizer").dblclick();
          const now = await wide();
          assert.ok(now[0] !== was[0] && now[1] !== was[1], `both columns fit: ${was} → ${now}`);
          await head(1).locator(".grid-column-resizer").focus();
        }
        assert.ok(defaultWidth && defaultWidth.width >= 115 && defaultWidth.width <= 125,
          `a long value keeps the default column width (got ${defaultWidth?.width})`);
        await polishGrid.locator('[data-grid-cell="A2"]').click();
        if (device === "phone") {
          await polishDialog.getByRole("button", { name: "Open in pop-out editor", exact: true }).click();
        } else {
          await page.keyboard.press("F2");
        }
        const popout = polishDialog.getByRole("dialog", { name: "Edit cell A2", exact: true });
        await popout.waitFor();
        const popoutText = popout.getByLabel("Cell text", { exact: true });
        if (device === "phone") {
          await page.getByRole("toolbar", { name: "Markdown actions", exact: true }).waitFor({ state: "hidden" });
        }
        await popoutText.fill("long line one\nline two");
        await popoutText.press("Escape");
        assert.equal(await popout.count(), 0, "Escape closes the pop-out editor");
        assert.equal(await source(page, polishPath), ruled.replace("| Ada |", "| " + longText + " |"));
        await polishGrid.locator('[data-grid-cell="A2"]').click();
        await polishDialog.getByRole("button", { name: "Open in pop-out editor", exact: true }).click();
        const popout2 = polishDialog.getByRole("dialog", { name: "Edit cell A2", exact: true });
        await popout2.getByLabel("Cell text", { exact: true }).fill("Ada line one\nAda line two");
        await popout2.getByRole("button", { name: "Save cell", exact: true }).click();
        await popout2.waitFor({ state: "detached" });
        const polished = ruled.replace("| Ada |", "| Ada line one Ada line two |");
        await waitSource(page, polishPath, polished);
        await polishGrid.locator('[data-grid-cell="A2"]').waitFor();
        assert.equal((await polishGrid.locator('[data-grid-cell="A2"]').textContent())?.trim(), "Ada line one Ada line two");
        await closeGrid(page, device, "Grid polish fixture");
        await polishDialog.waitFor({ state: "detached" });
        await page.goto(`${base}?store=opfs`);
        await page.waitForFunction(() => window.pkmSpike?.host?.readNote);
        await page.waitForFunction(() => document.querySelector("nav"));
        await page.waitForTimeout(500);
        await openNote(page, csvPath);
        const sheet = page.getByRole("grid", { name: "Sheet" });
        await sheet.waitFor();
        await sheet.locator('td.sheet-formula-cell', { hasText: "6" }).waitFor();
        assert.equal(await source(page, csvPath), csv, "formula evaluation must not rewrite the CSV");

        assert.deepEqual(errors, []);
        console.log(`PASS ${name}: in-note editing, literal Markdown, tabs and CSV formula`);
      } catch (error) {
        failures.push({ name, message: error?.message ?? String(error) });
        console.error(`FAIL ${name}: ${error?.stack ?? error}`);
        if (page) {
          await page.screenshot({ path: join(evidenceDir, `${name}-failure.png`), animations: "disabled" }).catch(() => {});
          console.error("Grid:", await page.evaluate(() => [...document.querySelectorAll(".fullscreen-table")].map((grid) => ({
            width: grid.clientWidth, height: grid.clientHeight, table: grid.scrollWidth, left: grid.scrollLeft, top: grid.scrollTop,
            columns: grid.querySelectorAll("[data-column-header]").length, rows: grid.querySelectorAll("[data-row-header]").length,
            panels: [...document.querySelectorAll('button[aria-expanded]')].map((button) => button.getAttribute("aria-label")).filter((label) => /sidebar|context/i.test(label ?? "")),
          }))).catch(() => []));
          console.error("Visible navigation:", await page.locator("nav").evaluateAll((nodes) => nodes.map((node) => ({
            label: node.getAttribute("aria-label"), text: node.textContent?.slice(0, 400), visible: !!node.getClientRects().length,
          }))).catch(() => []));
        }
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
if (failures.length) {
  console.error(`${failures.length} table/grid scenario(s) failed.`);
  process.exitCode = 1;
} else console.log(`All OPFS table/grid scenarios passed. Screenshots: ${evidence}`);
