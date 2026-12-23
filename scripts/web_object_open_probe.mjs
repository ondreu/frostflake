#!/usr/bin/env node
// Every row kind of an object notebook opens in its own view even when the
// vault holds binary File attachments (red/green proof for the
// "The note is not valid UTF-8." report). Serves the built app, seeds the
// app's own starter plan plus a PNG and PDF File object on OPFS and
// IndexedDB, then clicks every type, Views base, table, drawing, canvas and
// File wrapper and watches the app's own status text.
//
//   node scripts/web_object_open_probe.mjs [--only=opfs|indexeddb] [--screenshots DIR]
// Run through scripts/run_heavy.sh --exclusive --wait.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { exampleNotebook } from "./example_notes.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "apps/web/dist");
if (!(await stat(join(dist, "index.html")).catch(() => null))?.isFile()) {
  throw new Error(`no built bundle at ${dist}; run npm --prefix apps/web run build first`);
}
const require = createRequire(join(root, "apps/web/package.json"));
const { chromium } = require("playwright");
const args = process.argv.slice(2);
const only = args.find((arg) => arg.startsWith("--only="))?.slice(7);
const stores = only ? [only] : ["opfs", "indexeddb"];
const shotFlag = args.find((arg) => arg.startsWith("--screenshots="));
const shots = shotFlag ? shotFlag.slice(14) : await mkdtemp(join(tmpdir(), "object-open-"));
await mkdir(shots, { recursive: true });

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

const today = (() => {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
})();
const wrapper = (name, link) => `---\ntype: File\nfile: "[[${link}]]"\n---\n# ${name}\n`;
const bytesOf = (text) => Array.from(new TextEncoder().encode(text));
// Real binary bytes: a PNG signature and a PDF header followed by invalid
// UTF-8, exactly what the app stores when a file is dropped on Objects.
const png = [137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 255, 254, 128, 64, 0, 0];
const pdf = [...bytesOf("%PDF-1.4\n"), 0, 255, 254, 128, ...bytesOf("%%EOF\n")];
const extra = [
  { path: "Attachments/pixel.png", bytes: png },
  { path: "Files/pixel.png.md", bytes: bytesOf(wrapper("pixel.png", "Attachments/pixel.png")) },
  { path: "Attachments/manual.pdf", bytes: pdf },
  { path: "Files/manual.pdf.md", bytes: bytesOf(wrapper("manual.pdf", "Attachments/manual.pdf")) },
  { path: "Tables/Data.csv", bytes: bytesOf("Name,Count\nApples,12\n") },
  { path: "Drawings/Sketch.excalidraw.md", bytes: bytesOf("---\ntype: Drawing\n---\n{\"type\":\"excalidraw\",\"elements\":[],\"appState\":{}}\n") },
  { path: "Canvases/Map.canvas", bytes: bytesOf('{"nodes":[],"edges":[]}\n') },
];

async function run(browser, kind) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const pageErrors = [];
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.goto(`${origin}/?store=${kind}`);
    await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
    await page.evaluate(async ({ plan, extra, day }) => {
      for (const file of plan) await window.pkmSpike.store.put(file.path, new TextEncoder().encode(file.source));
      for (const file of extra) await window.pkmSpike.store.put(file.path, new Uint8Array(file.bytes));
      void day;
    }, { plan: await exampleNotebook(page, today), extra, day: today });
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
    const stored = await page.evaluate(() => window.pkmSpike.store.list());
    for (const file of extra) assert.ok(stored.includes(file.path), `${kind}: seeded ${file.path}`);
    const nav = page.getByRole("navigation", { name: "Objects" });
    await nav.locator('[data-object-row="type:Task"] .count').waitFor();

    const opened = [];
    const check = async (label, expected) => {
      // Base views render a table, an empty-state sentence, or an error. Wait
      // for any of those before reading status, so the assertion sees the
      // settled state rather than the boot shell.
      await page.waitForFunction((selector) => {
        const body = document.body?.innerText ?? "";
        return Boolean(document.querySelector(`${selector}, .bv-scroll, .bv-empty, .notice[role="alert"]`))
          || /Not valid UTF-8|not valid UTF-8|No notes match this view/.test(body);
      }, expected ?? ".doc-scroll", { timeout: 15_000 }).catch(() => undefined);
      const messages = [
        ...await page.locator('[role="status"]').allTextContents(),
        ...await page.locator('[role="alert"]').allTextContents(),
      ].join(" | ");
      assert.doesNotMatch(messages, /not valid UTF-8/i, `${kind} ${label}: status was "${messages}"`);
      assert.doesNotMatch(messages, /temporarily unavailable|could not be read/i, `${kind} ${label}: status was "${messages}"`);
      if (expected) {
        const body = await page.locator("body").innerText();
        const shown = await page.locator(expected).count() > 0 || /No notes match the filters|No notes here yet|No [\w ]+ yet/.test(body);
        assert.ok(shown, `${kind} ${label}: expected ${expected} or the empty-state sentence; body "${body.slice(0, 400)}"`);
      }
      opened.push(`${label} -> ${expected ?? "opened"}`);
      await page.screenshot({ path: join(shots, `${kind}-${opened.length}-${label.replace(/[^\w.-]+/g, "_")}.png`) });
    };

    // A type with important properties starts as a table, any other as cards.
    const view = "table.bv-table, .bv-cards";

    // 1. Every object type opens its base view; its rows open the objects.
    const typeRows = await nav.locator("[data-object-row^='type:']").evaluateAll((items) => items.map((item) => item.dataset.objectRow));
    for (const row of typeRows) {
      const target = nav.locator(`[data-object-row="${row}"]`);
      // A type without an object yet waits in a fold.
      if (!await target.isVisible()) await nav.locator('details[data-fold]', { has: page.locator(`[data-object-row="${row}"]`) }).locator("summary").click();
      await target.click();
      await check(`type ${row}`, view);
      await page.waitForFunction(() => document.querySelectorAll("button.base-open").length > 0, null, { timeout: 5000 }).catch(() => undefined);
      const titles = page.locator("button.base-open");
      if (await titles.count()) {
        await titles.first().click();
        await check(`type ${row} item`, ".doc-scroll, .note-header, [data-file-object]");
      }
    }

    // 2. Tables, drawings, canvases and Views open a list in the main area. The
    // built-in File type is the Files row: it opens the File base view, whose
    // rows are the File wrappers around binary attachments.
    for (const kindRow of ["tables", "drawings", "canvases", "views"]) {
      const kindTarget = nav.locator(`[data-object-row="${kindRow}"]`);
      if (!await kindTarget.isVisible()) await nav.locator('details[data-fold]', { has: page.locator(`[data-object-row="${kindRow}"]`) }).locator("summary").click();
      await nav.locator(`[data-object-row="${kindRow}"]`).click();
      const names = page.locator(".base-view button.base-open");
      await check(kindRow, view);
      try { await names.first().waitFor({ timeout: 6000 }); }
      catch { throw new Error(`${kind} ${kindRow}: no rows; body="${(await page.locator("body").innerText()).slice(0, 600)}"`); }
      const paths = await names.evaluateAll((items) => items.map((item) => item.getAttribute("title")));
      assert.ok(paths.length > 0, `${kind} ${kindRow}: files listed`);
      for (const path of paths) {
        await page.locator(`.base-view button.base-open[title="${path}"]`).click();
        await check(`${kindRow} ${path}`, kindRow === "views" ? view : ".doc-scroll, .note-header");
        await nav.locator(`[data-object-row="${kindRow}"]`).click();
        await names.first().waitFor({ timeout: 6000 });
      }
    }
    await nav.locator('[data-object-row="files"]').click();
    await check("files base", view);
    await page.locator('[data-path="Files/pixel.png.md"] button.base-open').first().waitFor({ timeout: 8000 });
    const wrappers = await page.locator('[data-path^="Files/"] button.base-open').evaluateAll((items) => items.map((item) => item.getAttribute("title")));
    assert.ok(wrappers.length >= 2, `${kind}: expected both File wrappers in the Files base, got ${JSON.stringify(wrappers)}`);
    for (const wrapper of wrappers) {
      await page.locator(`button.base-open[title="${wrapper}"]`).click();
      await page.locator("section.file-object-preview").first().waitFor({ timeout: 8000 });
      await check(`File wrapper ${wrapper}`, `[data-file-object]`);
      await nav.locator('[data-object-row="files"]').click();
      await page.locator(`button.base-open[title="${wrapper}"]`).waitFor({ timeout: 8000 });
    }

    assert.deepEqual(pageErrors, [], `${kind}: no page errors`);
    console.log(`PASS ${kind}: ${opened.length} row opens, no UTF-8 error; screenshots ${shots}`);
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch(process.env.PKM_BROWSER_EXECUTABLE ? { executablePath: process.env.PKM_BROWSER_EXECUTABLE } : {});
const failures = [];
try {
  for (const kind of stores) {
    try { await run(browser, kind); }
    catch (error) { failures.push(`${kind}: ${error.message}`); console.error(`FAIL ${kind}: ${error.stack ?? error.message}`); }
  }
} finally {
  await browser.close();
  server.close();
}
if (failures.length) { console.error(failures.join("\n")); process.exit(1); }
console.log("web object open probe: OK");
