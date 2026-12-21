#!/usr/bin/env node
// Synthetic OPFS journeys for in-note tables, Markdown grid tabs and CSV formulas.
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
const evidence = join(root, "test-results", "tables-grid");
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
const failures = [];
const notePath = "Tables grid fixture.md";
const csvPath = "Tables formulas.csv";
const original = "\uFEFF# Tables\r\n\r\n| Fruit | Qty |\r\n| --- | --- |\r\n| Pear | 2 |\r\n\r\nBetween.\r\n\r\n| Tool | Count |\r\n| --- | --- |\r\n| Pump | 3 |\r\n\r\nEnd.\r\n";
const csv = "Qty,Price,Total\r\n2,3,=A2*B2\r\n";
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
  await page.locator(`.note-header[data-path="${path}"]`).waitFor({ state: "attached" });
  await page.waitForFunction(() => document.querySelector(".preview .ProseMirror") !== null || document.querySelector(".sheet-grid") !== null);
  await page.locator(".preview .unit, .sheet-grid").first().waitFor();
}
async function source(page, path) {
  return page.evaluate((name) => window.pkmSpike.host.readNote(name).then((note) => note.source), path);
}
async function waitSource(page, path, expected) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (await source(page, path) === expected) return;
    await page.waitForTimeout(100);
  }
  assert.equal(await source(page, path), expected, "the note must contain the expected bytes");
}

try {
  for (const [device, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 412, height: 915 }]]) {
    for (const theme of ["light", "dark"]) {
      const name = `${device}-${theme}`;
      if (only && name !== only) continue;
      const context = await browser.newContext({ viewport, ...(device === "phone" && browserName === "chromium" ? { isMobile: true, hasTouch: true } : {}) });
      let page;
      try {
        page = await context.newPage();
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("dialog", (dialog) => void dialog.dismiss());
        page.setDefaultTimeout(10_000);
        await page.addInitScript((mode) => {
          const settings = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
          localStorage.setItem("pkm-settings", JSON.stringify({ ...settings, mode, density: "comfortable" }));
        }, theme);
        await page.goto(`${base}?store=opfs`);
        await page.waitForFunction(() => window.pkmSpike?.host?.readNote);
        await page.evaluate(async ({ notePath, original, csvPath, csv, polishPath, polishOriginal }) => {
          const bytes = (text) => new TextEncoder().encode(text);
          await window.pkmSpike.store.put(notePath, bytes(original));
          await window.pkmSpike.store.put(csvPath, bytes(csv));
          await window.pkmSpike.store.put(polishPath, bytes(polishOriginal));
        }, { notePath, original, csvPath, csv, polishPath, polishOriginal });
        await page.reload();
        await page.waitForFunction(() => window.pkmSpike?.host?.readNote);
        await page.locator(`html[data-theme="${theme}"]`).waitFor();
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
        await page.screenshot({ path: join(evidence, `${name}-note.png`), animations: "disabled" });

        // The bar shows with the pointer over the table.
        await first.hover();
        await first.getByRole("button", { name: "Open in Grid", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "Table", exact: true });
        const grid = dialog.getByRole("grid", { name: "Table" });
        await grid.waitFor();
        if (device === "phone") {
          const ribbon = dialog.getByRole("toolbar", { name: "Grid formatting" });
          const ribbonBox = await ribbon.boundingBox();
          assert.ok(ribbonBox && ribbonBox.height <= 68, "phone grid tools fit one scrollable row");
          const actions = dialog.getByRole("toolbar", { name: "Grid actions" });
          for (const label of ["Edit", "Range", "Undo", "Redo", "Copy", "Paste", "Add row", "More"]) {
            const box = await actions.getByRole("button", { name: label, exact: true }).boundingBox();
            assert.ok(box && box.width >= 44 && box.height >= 44, `${label} needs a touch-sized target`);
          }
          await actions.getByRole("button", { name: "More", exact: true }).click();
          await actions.getByRole("button", { name: "Fill down", exact: true }).waitFor();
          await actions.getByRole("button", { name: "Widen column", exact: true }).waitFor();
          await actions.getByRole("button", { name: "More", exact: true }).click();
          await grid.locator('[data-grid-cell="B2"]').click();
          await actions.getByRole("button", { name: "Range", exact: true }).click();
          await grid.locator('[data-grid-cell="A2"]').click();
          assert.equal(await grid.locator('[data-grid-cell="A2"]').getAttribute("aria-selected"), "true");
          assert.equal(await grid.locator('[data-grid-cell="B2"]').getAttribute("aria-selected"), "true");
          await actions.getByRole("button", { name: "Range", exact: true }).click();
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
        await tabs.getByRole("tab", { name: "Tool · Count" }).click();
        await tabs.locator('[role="tab"][aria-selected="true"]', { hasText: "Tool · Count" }).waitFor();
        await grid.locator('[data-grid-cell="B2"]').click();
        const secondBar = dialog.getByRole("textbox", { name: "Cell contents" });
        await secondBar.fill("8");
        await secondBar.press("Enter");
        const finalNote = literal.replace("| Pump | 3 |", "| Pump | 8 |");
        await waitSource(page, notePath, finalNote);
        await page.screenshot({ path: join(evidence, `${name}-grid.png`), animations: "disabled" });
        await dialog.getByRole("button", { name: "Close", exact: true }).click();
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
        const polishDialog = page.getByRole("dialog", { name: "Table", exact: true });
        const polishGrid = polishDialog.getByRole("grid", { name: "Table" });
        await polishGrid.waitFor();
        await polishGrid.locator('[data-grid-cell="B2"]').click();
        await page.keyboard.press("Shift+ArrowDown");
        await page.keyboard.press("Shift+ArrowDown");
        await polishDialog.locator('summary[aria-label="Cell actions"]').click();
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
        await polishGrid.locator('[data-grid-cell="A2"]').click();
        if (device === "phone") {
          await polishDialog.getByRole("toolbar", { name: "Grid actions" })
            .getByRole("button", { name: "Edit", exact: true }).click();
        } else {
          await page.keyboard.press("F2");
        }
        const popout = polishDialog.getByRole("dialog", { name: "Edit cell A2", exact: true });
        await popout.waitFor();
        const popoutText = popout.getByLabel("Cell text", { exact: true });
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
        await polishDialog.getByRole("button", { name: "Close", exact: true }).click();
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
        console.error(`FAIL ${name}: ${error?.message ?? error}`);
        if (page) {
          await page.screenshot({ path: join(evidence, `${name}-failure.png`), animations: "disabled" }).catch(() => {});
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
