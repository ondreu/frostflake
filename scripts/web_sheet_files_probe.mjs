#!/usr/bin/env node
// Formulas and files as a first-time user meets them: a budget with $ and F4,
// a total from another table, an XLSX and a CSV export that say what they
// lose, and an XLSX file whose page makes a table of it. Synthetic vault.
import assert from "node:assert/strict";
import { createReadStream, readFileSync } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const playwright = require("playwright");
const { Workbook } = require("exceljs");
const JSZip = createRequire(require.resolve("exceljs"))("jszip");
const root = fileURLToPath(new URL("../", import.meta.url));
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const evidence = resolve(process.env.FROSTFLAKE_SHEETS_EVIDENCE ?? join(root, "test-results", "sheet-files"));
const arg = (name) => process.argv.find((one) => one.startsWith(`--${name}=`))?.slice(name.length + 3)
  ?? (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : undefined);
const browserName = arg("browser") ?? "chromium";
const only = arg("only");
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

const NOTE = "Trip.md";
const TRIP = "# Trip\n\nWho pays what.\n\n## Rates\n\n| Kind | Share |\n| --- | --- |\n| Tax | 20 % |\n\n## Costs\n\n```csv\nItem,Price,Tax,Due\nTrain,$120.00,,2026-03-08\nHotel,$340.50,,2026-03-10\nTotal,=SUM(B2:B3),,\n```\n\nAfter the table.\n";
const YEAR = "What,Value\nRent,='Costs'!B2*12\nDue,=\"Due \"&'Costs'!C2\n";
const COSTS = "Item,Price,From\nRent,$900.00,2026-01-01\n";

async function officeFile() {
  const book = new Workbook();
  const plan = book.addWorksheet("Plan");
  plan.addRows([["Task", "Hours", "Rate", "Cost"], ["Build", 12, 45.5], ["Test", 4, 40]]);
  plan.getRow(1).font = { bold: true };
  for (const row of [2, 3]) {
    plan.getCell(`C${row}`).numFmt = '"$"#,##0.00';
    plan.getCell(`D${row}`).value = { formula: `B${row}*$C${row}`, result: row === 2 ? 546 : 160 };
    plan.getCell(`D${row}`).numFmt = '"$"#,##0.00';
  }
  plan.getCell("A2").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFE08A" } };
  plan.getCell("A3").note = "Ask who tests.";
  const sum = book.addWorksheet("Summary");
  sum.addRows([["What", "Value"]]);
  sum.getCell("A2").value = "All";
  sum.getCell("B2").value = { formula: "SUM(Plan!D2:D3)", result: 706 };
  sum.getCell("A3").value = "First two";
  sum.getCell("B3").value = { formula: "SUM(OFFSET(Plan!B2,0,0,2,1))", result: 16 };
  return Buffer.from(await book.xlsx.writeBuffer());
}

/** One sheet with a merged range of every cell that Excel has. */
async function bombFile() {
  const book = new Workbook();
  book.addWorksheet("One").getCell("A1").value = "x";
  const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer());
  const page = await zip.file("xl/worksheets/sheet1.xml").async("string");
  zip.file("xl/worksheets/sheet1.xml", page.replace("</sheetData>", '</sheetData><mergeCells><mergeCell ref="A1:XFD1048576"/></mergeCells>'));
  return zip.generateAsync({ type: "nodebuffer" });
}

const failures = [];
const browser = await playwright[browserName].launch();

async function journey(device, theme) {
  const phone = device === "phone";
  const name = `${device}-${theme}`;
  const context = await browser.newContext({ viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 }, deviceScaleFactor: 2,
    acceptDownloads: true, ...(phone && browserName !== "firefox" ? { isMobile: true, hasTouch: true } : {}) });
  if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = (state) => page.screenshot({ path: join(evidence, `${name}-${state}.png`), animations: "disabled" });
  const text = (path) => page.evaluate((path) => window.pkmSpike.store.readBytes(path).then((bytes) => new TextDecoder().decode(bytes)), path);
  try {
    await page.addInitScript((mode) => {
      const settings = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
      localStorage.setItem("pkm-settings", JSON.stringify({ ...settings, mode }));
    }, theme);
    await page.goto(`${base}?store=opfs`);
    await page.waitForFunction(() => window.pkmSpike?.host?.readNote);
    const office = await officeFile();
    await page.evaluate(async ({ files, office, bomb }) => {
      for (const [path, content] of Object.entries(files)) await window.pkmSpike.store.put(path, new TextEncoder().encode(content));
      await window.pkmSpike.store.put("Office plan.xlsx", new Uint8Array(office));
      await window.pkmSpike.store.put("Bomb.xlsx", new Uint8Array(bomb));
    }, { bomb: [...await bombFile()], files: { [NOTE]: TRIP, "Money/Year.csv": YEAR, "Money/Costs.csv": COSTS, "Money/Moved.csv": "A,B,C\n1,=A2*2,\n3,,\n" }, office: [...office] });
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike?.host?.readNote);

    const open = async (path) => {
      const files = page.locator('nav[aria-label="Files"]');
      if (phone) await files.or(page.getByRole("button", { name: /^(Back|Explorer)$/ })).first().waitFor();
      else await files.waitFor();
      if (!await files.isVisible()) {
        let explorer = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
        if (!await explorer.count()) {
          await page.getByRole("button", { name: "Back", exact: true }).first().click();
          explorer = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
        }
        await explorer.click();
        await files.waitFor();
      }
      const at = files.locator(`button[title="${path}"]`);
      if (path.includes("/") && !await at.count()) await files.getByRole("button", { name: path.split("/")[0], exact: true }).first().click();
      await at.click();
    };
    const waitText = async (path, wanted) => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (wanted.test(await text(path))) return;
        await page.waitForTimeout(100);
      }
      assert.match(await text(path), wanted);
    };
    const menu = async (panel, label) => {
      const direct = panel.locator(`summary[aria-label="${label}"]`);
      if (await direct.isVisible()) return direct.click();
      await panel.locator('summary[aria-label="More"]').click();
      await panel.locator(".grid-menu-section > summary").getByText(label, { exact: true }).click();
    };
    const downloaded = async (click) => {
      const waiting = page.waitForEvent("download");
      await click();
      const file = await waiting;
      return { name: file.suggestedFilename(), bytes: readFileSync(await file.path()) };
    };

    // 1. A formula that another table's cell is held in, filled down.
    await open(NOTE);
    const table = page.locator(".csv-embed, .csv-table, .preview .csv-grid, .preview [data-csv-block]").first();
    await table.waitFor();
    await table.scrollIntoViewIfNeeded();
    await table.hover();
    await page.getByRole("button", { name: "Open in Grid", exact: true }).last().click();
    const panel = page.getByRole("region", { name: "Workbook", exact: true });
    const grid = panel.getByRole("grid");
    const cell = (at) => grid.locator(`[data-grid-cell="${at}"]`);
    await cell("B4").filter({ hasText: "$460.50" }).waitFor();
    await cell("C2").click();
    const field = panel.getByPlaceholder("Type a value or =formula");
    await field.fill("=B2*'Rates'!B2");
    await field.press("End");
    await field.press("F4");
    assert.equal(await field.inputValue(), "=B2*'Rates'!$B$2", "F4 holds the reference at the cursor");
    await shot("1-formula-held");
    await field.press("Enter");
    await cell("C2").filter({ hasText: "$24.00" }).waitFor();
    await cell("C2").click();
    // The clipboard may have the text long before the page hears of it; a paste in between still shifts the formula.
    await page.evaluate(() => {
      const write = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = async (text) => {
        await write(text);
        window.written = true;
        await new Promise((done) => setTimeout(done, 1500));
        navigator.clipboard.writeText = write;
      };
    });
    await page.keyboard.press("Control+c");
    await page.waitForFunction(() => window.written);
    await cell("C3").click();
    await page.keyboard.press("Control+v");
    await cell("C3").filter({ hasText: "$68.10" }).waitFor();
    await waitText(NOTE, /Hotel,\$340\.50,=B3\*'Rates'!\$B\$2,2026-03-10/);
    await shot("2-formulas");
    const now = await text(NOTE);
    assert.ok(now.startsWith(TRIP.slice(0, TRIP.indexOf("Train"))) && now.endsWith("Total,=SUM(B2:B3),,\n```\n\nAfter the table.\n"), "the rest of the note keeps its bytes");

    // 2. The whole note as XLSX; nothing is lost, so nothing is asked.
    await menu(panel, "Export");
    const book = await downloaded(() => panel.getByRole("button", { name: "Export workbook as XLSX", exact: true }).click());
    assert.equal(book.name, "Trip.xlsx");
    const excel = new Workbook();
    await excel.xlsx.load(book.bytes);
    const costs = excel.getWorksheet("Costs");
    assert.deepEqual(excel.worksheets.map((sheet) => sheet.name), ["Rates", "Costs"]);
    assert.deepEqual([costs.getCell("C3").formula, Math.round(costs.getCell("C3").result * 100) / 100, costs.getCell("B2").numFmt], ["B3*'Rates'!$B$2", 68.1, "[$$]0.00"]);
    assert.ok(costs.getCell("D2").value instanceof Date);

    // 3. CSV cannot hold both: the user picks.
    if (!await panel.getByRole("button", { name: "Export CSV", exact: true }).isVisible()) await menu(panel, "Export");
    await panel.getByRole("button", { name: "Export CSV", exact: true }).click();
    const asked = page.getByRole("dialog", { name: "Export as CSV" });
    await asked.waitFor();
    assert.match(await asked.innerText(), /C2, C3, B4|B4, C2|C2/);
    await shot("3-csv-question");
    const csv = await downloaded(() => asked.locator("[data-values]").click());
    assert.match(csv.bytes.toString("utf8"), /Hotel,\$340\.50,\$68\.10,2026-03-10\r?\nTotal,\$460\.50/);
    assert.equal(await text(NOTE), now, "an export does not touch the note");
    await page.keyboard.press("Escape");
    if (phone) {
      await page.evaluate(() => { window.gridStep = new Promise((done) => window.addEventListener("popstate", () => done(true), { once: true })); });
      await panel.getByRole("button", { name: "Close grid", exact: true }).click();
      await page.evaluate(() => window.gridStep);
    }

    // 4. A CSV file reads the file beside it, and says what its XLSX loses.
    await open("Money/Year.csv");
    const sheet = page.locator(".csv-grid").filter({ visible: true }).first();
    await sheet.locator('[data-grid-cell="B2"]').filter({ hasText: "$10800.00" }).waitFor();
    await sheet.locator('[data-grid-cell="B3"]').filter({ hasText: "Due 2026-01-01" }).waitFor();
    await menu(sheet, "Export");
    await sheet.getByRole("button", { name: "Export XLSX", exact: true }).click();
    const loses = page.getByRole("dialog", { name: "Export as XLSX" });
    assert.match(await loses.locator('[data-loss="joined"]').innerText(), /Year!B3/);
    await shot("4-export-loses");
    const year = await downloaded(() => loses.locator("[data-export]").click());
    const both = new Workbook();
    await both.xlsx.load(year.bytes);
    assert.deepEqual([year.name, ...both.worksheets.map((one) => one.name)], ["Year.xlsx", "Year", "Costs"]);
    await page.keyboard.press("Escape");

    // A row above the one that Year.csv reads: its formulas follow, and one Undo takes both files back.
    await open("Money/Costs.csv");
    const read = page.locator(".csv-grid").filter({ visible: true }).filter({ hasText: "From" }).first();
    const rent = read.locator('[data-grid-cell="B2"]').filter({ hasText: "$900.00" });
    await rent.waitFor();
    if (phone) await rent.tap();
    await rent.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Insert row above", exact: true }).click();
    await waitText("Money/Year.csv", /Rent,='Costs'!B3\*12\nDue,.*'Costs'!C3/);
    await waitText("Money/Costs.csv", /^Item,Price,From\n,,\nRent,/);
    await shot("4b-files-follow");
    await read.getByRole("button", { name: "Undo", exact: true }).click();
    await waitText("Money/Costs.csv", /^Item,Price,From\nRent,\$900/);
    await waitText("Money/Year.csv", /'Costs'!B2\*12/);
    assert.deepEqual([await text("Money/Costs.csv"), await text("Money/Year.csv")], [COSTS, YEAR]);
    if (!phone) {
      // The same by dragging the cell itself, by its edge.
      await rent.click();
      const [edge, goal] = [await rent.boundingBox(), await read.locator('[data-grid-cell="D5"]').boundingBox()];
      await page.mouse.move(edge.x + 2, edge.y + edge.height / 2);
      await page.mouse.down();
      await page.mouse.move(goal.x + 2, goal.y + goal.height / 2, { steps: 8 });
      await page.mouse.up();
      await waitText("Money/Year.csv", /Rent,='Costs'!D5\*12\nDue,.*'Costs'!C2/);
      await shot("4b-dragged");
      await read.getByRole("button", { name: "Undo", exact: true }).click();
      await waitText("Money/Costs.csv", /^Item,Price,From\nRent,\$900/);
      await waitText("Money/Year.csv", /'Costs'!B2\*12/);
      assert.deepEqual([await text("Money/Costs.csv"), await text("Money/Year.csv")], [COSTS, YEAR]);
    }

    // The clipboard refuses, is slow, or never answers.
    if (!phone) {
      await open("Money/Moved.csv");
      const moved = page.locator(".csv-grid").filter({ visible: true }).filter({ has: page.locator('[data-grid-cell="A1"]').filter({ hasText: /^A$/ }) }).first();
      const at = (name) => moved.locator(`[data-grid-cell="${name}"]`);
      const press = async (name, keys) => { await at(name).click(); await page.keyboard.press(keys); };
      await at("B2").waitFor();
      await press("B2", "Control+c");
      await page.waitForFunction(() => navigator.clipboard.readText().then((held) => held.trim() === "=A2*2"));
      await page.evaluate(() => {
        window.writeText = navigator.clipboard.writeText.bind(navigator.clipboard);
        navigator.clipboard.writeText = () => { window.refused = true; return Promise.reject(new DOMException("No", "NotAllowedError")); };
      });
      await press("A3", "Control+c");
      await page.waitForFunction(() => window.refused);
      await press("B3", "Control+v");
      await waitText("Money/Moved.csv", /^A,B,C\n1,=A2\*2,\n3,=A3\*2,\n$/);
      // Cut, and pasted before the clipboard has it: the cell moves, once.
      await page.evaluate(() => { navigator.clipboard.writeText = () => new Promise((done) => { window.answer = done; }); });
      await press("A2", "Control+x");
      await page.waitForFunction(() => window.answer);
      await press("C2", "Control+v");
      await waitText("Money/Moved.csv", /^A,B,C\n,=A2\*2,1\n3,=A3\*2,\n$/);
      await page.evaluate(() => window.answer());
      await page.waitForTimeout(300);
      assert.equal(await text("Money/Moved.csv"), "A,B,C\n,=A2*2,1\n3,=A3*2,\n");
      // No answer: after a while a paste takes what the clipboard has.
      await page.evaluate(() => { navigator.clipboard.writeText = () => { window.asked = true; return new Promise(() => {}); }; });
      await press("C2", "Control+c");
      await page.waitForFunction(() => window.asked);
      await page.evaluate(() => window.writeText("77"));
      await page.waitForTimeout(5_500);
      await press("C3", "Control+v");
      await waitText("Money/Moved.csv", /^A,B,C\n,=A2\*2,1\n3,=A3\*2,77\n$/);
      await page.evaluate(() => { navigator.clipboard.writeText = window.writeText; });
    }

    // A small file that would fill the memory is refused before it is opened.
    await open("Bomb.xlsx");
    await page.locator("[data-import-workbook]").click();
    await page.getByRole("alert").filter({ hasText: "too large to import safely" }).waitFor();
    await shot("4c-too-large");

    // 5. An XLSX file's page makes a note of its two sheets; the file stays.
    await open("Office plan.xlsx");
    const make = page.locator("[data-import-workbook]");
    await make.waitFor();
    await shot("5-workbook-page");
    await make.click();
    const differs = page.getByRole("dialog", { name: "Import workbook" });
    await differs.waitFor();
    const said = await differs.innerText();
    for (const words of [/Colors, borders/, /Comments \(Plan!A3\)/, /cannot work out.*\(Summary!B3\)/s]) assert.match(said, words);
    await shot("6-import-differs");
    await differs.locator("[data-import]").click();
    await page.locator('.note-header[data-path="Office plan.md"]').waitFor({ state: "attached" });
    await waitText("Office plan.md", /## Plan\n\n```csv\nTask,Hours,Rate,Cost\nBuild,12,\$45\.50,=B2\*\$C2\nTest,4,\$40\.00,=B3\*\$C3\n```\n\n## Summary\n\n```csv\nWhat,Value\nAll,=SUM\(Plan!D2:D3\)\nFirst two,16\n```/);
    await page.getByText("$706.00", { exact: true }).first().waitFor();
    await shot("7-imported");
    const kept = await page.evaluate(() => window.pkmSpike.store.readBytes("Office plan.xlsx").then((bytes) => [...bytes]));
    assert.deepEqual(Buffer.from(kept), office, "the workbook that was read keeps every byte");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 0, "nothing is wider than the screen");
    assert.deepEqual(errors, []);
    console.log(`PASS ${name}`);
  } catch (error) {
    failures.push(name);
    await shot("failed").catch(() => undefined);
    console.error(`FAIL ${name}: ${error.stack ?? error}`);
  } finally {
    await context.close();
  }
}

try {
  const runs = ["desktop", "phone"].flatMap((device) => ["light", "dark"].map((theme) => [device, theme]))
    .filter(([device, theme]) => !only || only === `${device}-${theme}`);
  for (let at = 0; at < runs.length; at += 2) await Promise.all(runs.slice(at, at + 2).map((run) => journey(...run)));
} finally {
  await browser.close();
  server.close();
}
if (failures.length) process.exit(1);
console.log("web_sheet_files_probe: formulas, exports and imports OK");
