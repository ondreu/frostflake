// Lists and tables that work like a sheet, against the built web app
// (apps/web/dist): Snowbox and an empty new notebook from the welcome
// screen, cells of a base copied, pasted, filled and cleared with one Undo, a
// property renamed and given another kind in every note, the default template
// of a type, the list of every kind of file, and the same cell selection in a
// Markdown and a CSV table of a note. Notes are compared byte for byte.
//
//   node scripts/web_cells_probe.mjs [--phone-only|--desktop-only]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { toDock } from "./web_phone.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "apps/web/dist");
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const args = process.argv.slice(2);
const views = [
  ...(args.includes("--phone-only") ? [] : [{ name: "desktop-light", width: 1440, height: 900, theme: "light" }, { name: "desktop-dark", width: 1440, height: 900, theme: "dark" }]),
  ...(args.includes("--desktop-only") ? [] : [{ name: "phone-light", width: 412, height: 915, theme: "light", phone: true }, { name: "phone-dark", width: 360, height: 800, theme: "dark", phone: true }]),
];
const shots = process.env.SHOTS ?? await mkdtemp(join(tmpdir(), "cells-"));
await mkdir(shots, { recursive: true });

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".json": "application/json" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

const book = (title, status, rating, extra = "") => ({ path: `Books/${title}.md`,
  source: `---\ntype: Book\nstatus: ${status}\nrating: ${rating}\n${extra}---\n# ${title}\n\nWords of ${title}.\n` });
const sheet = "Item,Count,Price\r\nPots,4,2\r\nSeeds,10,3\r\n\"Twine\", 1 ,\"5\"\r\n";
const page0 = "---\ntype: Note\n---\n# Tables\n\nBefore.\n\n| Item | Count | Place |\n| --- | ---: | --- |\n| Pots | 4 | Shed |\n| Seeds | 10 | House |\n| Twine | 1 | Shed |\n\nBetween.\n\n![[Stock.csv]]\n\nAfter.\n";
const files = [
  book("Alder", "Read", 4), book("Birch", "Reading", ""), book("Cedar", "To read", "about four"),
  // From another app: BOM, CRLF, a comment and a property the type does not know.
  { path: "Books/Dogwood.md", source: "\uFEFF---\r\ntype: Book\r\nstatus: Read # mine\r\nshelf: 'B 12'   # keep\r\nrating: 3\r\n---\r\n# Dogwood\r\n\r\nCafé.\r\n" },
  { path: "Views/Shelf.base", source: "views:\n  - type: table\n    name: Shelf\n    filters: 'file.folder == \"Books\"'\n    order:\n      - file.name\n      - status\n      - rating\n" },
  { path: "Notes/Tables.md", source: page0 },
  { path: "Books/Elm.md", source: "---\ntype: Book\nstatus: To read\nrating: 1\n---\n# Elm\n\nBeside it:\n\n![[Shelf.base]]\n\nEnd.\n" },
  { path: "Tables/Stock.csv", source: sheet },
  { path: "Lists/A.md", source: "---\npeople:\n  - Smith, J\n---\n" },
  { path: "Lists/B.md", source: "---\npeople:\n  - Smith\n  - J\n---\n" },
  { path: "Lists/C.md", source: "---\npeople:\n  - x\n---\n" },
  { path: "Lists/D.md", source: "---\npeople:\n  - y\n---\n" },
  { path: "Views/Lists.base", source: "views:\n  - type: table\n    name: Lists\n    filters: 'file.folder == \"Lists\"'\n    order:\n      - file.name\n      - people\n    sort:\n      - property: file.name\n        direction: ASC\n" },
  { path: "Canvases/Map.canvas", source: JSON.stringify({ nodes: [{ id: "a", type: "text", text: "# Beds", x: 0, y: 0, width: 240, height: 120 }, { id: "b", type: "text", text: "Path", x: 340, y: 60, width: 200, height: 100, color: "4" }], edges: [{ id: "e", fromNode: "a", toNode: "b" }] }) },
];

async function until(what, check) {
  for (const end = Date.now() + 12_000; ;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 80));
  }
}

/** The welcome screen: an empty notebook, and Snowbox with one press. */
async function welcome(browser, view) {
  const context = await browser.newContext({ viewport: { width: view.width, height: view.height }, colorScheme: view.theme, hasTouch: !!view.phone, isMobile: !!view.phone, deviceScaleFactor: 2 });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await page.goto(origin);
    const guide = page.locator(".welcome-choice", { hasText: "Snowbox" });
    await guide.waitFor();
    await page.screenshot({ path: join(shots, `${view.name}-welcome.png`), animations: "disabled" });
    await page.getByRole("button", { name: "New notebook" }).click();
    assert.equal(await page.getByRole("checkbox").count(), 0, "no example files are offered");
    await page.getByLabel("Name").fill("Mine");
    await page.getByRole("button", { name: "Create notebook" }).click();
    await page.waitForFunction(() => window.pkmSpike?.store);
    await page.waitForTimeout(500);
    const own = await page.evaluate(() => window.pkmSpike.store.list());
    assert.deepEqual(own.filter((path) => !/^(\.frostflake|\.obsidian|Templates|Views|Hearth)\//.test(path)), [], "a new notebook holds nothing but its own shapes");
    await page.goto(`${origin}/?welcome=1`);
    await guide.click();
    await page.waitForFunction(() => window.pkmSpike?.store);
    const list = await page.evaluate(() => window.pkmSpike.store.list());
    for (const kind of [/^Notes\/Start here\.md$/, /^Books\//, /^People\//, /\.csv$/, /\.canvas$/, /\.excalidraw\.md$/, /\.artifact\.html$/, /^Daily\//]) assert.ok(list.some((path) => kind.test(path)), `Snowbox has ${kind}`);
    assert.equal(await page.title(), "Snowbox – Frostflake");
    if (!view.phone) await page.locator('[data-pinned-path="Notes/Start here.md"] ,[aria-label="Pinned"] .pin-row button').first().waitFor();
    await page.waitForTimeout(1200);
    await page.screenshot({ path: join(shots, `${view.name}-guide.png`), animations: "disabled" });
    // The second time it opens the one that is there.
    await page.goto(`${origin}/?welcome=1`);
    await guide.click();
    await page.waitForFunction(() => window.pkmSpike?.store);
    const vaults = await page.evaluate(() => JSON.stringify({ ...localStorage }));
    assert.ok(!/Snowbox 2/.test(vaults));
  } finally { await context.close(); }
}

async function walk(browser, view) {
  const { name: label, phone = false } = view;
  const context = await browser.newContext({ viewport: { width: view.width, height: view.height }, colorScheme: view.theme, hasTouch: phone, isMobile: phone, deviceScaleFactor: 2 });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  let page;
  let step = 0;
  const shot = async (name) => {
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(shots, `${label}-${String(++step).padStart(2, "0")}-${name}.png`), animations: "disabled" });
  };
  try {
    page = await context.newPage();
    page.setDefaultTimeout(12_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${origin}/?store=opfs`);
    await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
    await page.evaluate(async (extra) => {
      const encoder = new TextEncoder();
      for (const file of [...await window.pkmSpike.core.seedPlan("2026-12-22", true), ...extra]) await window.pkmSpike.store.put(file.path, encoder.encode(file.source));
    }, files);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
    const text = (path) => page.evaluate(async (at) => {
      const bytes = await window.pkmSpike.store.readBytes(at);
      return bytes && new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    }, path);
    // Every save writes the date into "updated".
    const noteText = async () => (await text("Notes/Tables.md")).replace(/\nupdated: .*/, "");
    const snapshot = () => page.evaluate(async () => {
      const out = {};
      for (const path of (await window.pkmSpike.store.list()).sort()) if (/^(Books|Notes|Tables|Templates|Views|\.obsidian)\//.test(path)) {
        // Every save writes the date into "updated"; Undo is a save too.
        const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await window.pkmSpike.store.readBytes(path));
        out[path] = path.startsWith("Books/") ? text.replace(/(^|\n)updated: .*\r?\n/, "$1") : text;
      }
      return out;
    });
    const nav = page.getByRole("navigation", { name: "Objects" });
    const objects = async () => {
      if (phone) { await toDock(page); await page.locator("nav.phone-dock").getByRole("button", { name: "Objects" }).click(); }
      await nav.locator('[data-object-row="type:Person"]').waitFor({ state: "attached" });
    };
    const openRow = async (id) => {
      await objects();
      const target = nav.locator(`[data-object-row="${id}"]`);
      if (!await target.isVisible()) await nav.locator("details:not([open])", { has: page.locator(`[data-object-row="${id}"]`) }).locator("summary").click();
      await target.click();
      await page.locator(".bv-tile").waitFor();
      if (phone) {
        // Back leads to the list of objects, and the same row opens again.
        await page.goBack();
        await target.click();
        await page.locator(".bv-tile").waitFor();
      }
      // Books open as a gallery; this check is about their table.
      if (id === "type:Book") await page.locator('.bv-tabs [role="tab"]', { hasText: "All books" }).click();
    };
    const popover = () => page.locator("dialog.bv-pop[open]").last();
    const all = await snapshot();
    const undone = async (what) => {
      await until(`Undo of ${what}`, async () => JSON.stringify(await snapshot()) === JSON.stringify(all)).catch(async (error) => {
        const now = await snapshot();
        for (const path of new Set([...Object.keys(all), ...Object.keys(now)])) if (all[path] !== now[path]) error.message += `\n${path}: ${JSON.stringify(await text(path))}`;
        throw error;
      });
    };
    const toast = page.locator(".bv-toast");
    const tool = (id) => page.locator(`.cell-tools [data-cells="${id}"]`);
    const middle = async (cell) => { const box = await cell.boundingBox(); return [box.x + Math.min(box.width - 12, box.width * 0.7), box.y + box.height / 2]; };
    /** From one cell to another: a drag, or on a phone a long press and a tap. */
    const select = async (from, to) => {
      // Both in view: a drag that ends at the edge scrolls the table on.
      await to.scrollIntoViewIfNeeded();
      await from.scrollIntoViewIfNeeded();
      // A view that was just opened slides in, and its columns settle.
      for (let before = "", now = "?"; before !== now;) { before = now; await page.waitForTimeout(150); now = JSON.stringify([await from.boundingBox(), await to.boundingBox()]); }
      if (phone) {
        await from.dispatchEvent("contextmenu", { bubbles: true, cancelable: true, clientX: (await middle(from))[0], clientY: (await middle(from))[1] });
        await page.getByRole("menuitem", { name: "Select cells" }).click();
        await to.tap();
      } else {
        await page.mouse.move(...await middle(from));
        await page.mouse.down();
        await page.mouse.move(...await middle(to), { steps: 6 });
        await page.mouse.up();
      }
      await tool("copy").waitFor();
    };

    // 1. A base: the table of all books.
    await openRow("type:Book");
    const cell = (title, column) => page.locator(`.bv-table tr[data-path="Books/${title}.md"] [data-column-cell="${column}"]`);
    if (!phone) {
      await page.locator('.bv-table tr[data-path="Books/Alder.md"]').waitFor();
      await select(cell("Alder", "status"), cell("Alder", "rating"));
      assert.equal(await page.locator(".bv-table [data-picked]").count(), await page.evaluate(() => {
        const ids = [...document.querySelectorAll(".bv-table thead th")].map((th) => th.dataset.column);
        return Math.abs(ids.findIndex((id) => /status/.test(id)) - ids.findIndex((id) => /rating/.test(id))) + 1;
      }), `${label}: the drag selects the cells between`);
      assert.equal(await page.locator("dialog[open]").count(), 0, `${label}: a drag opens no editor`);
      await page.keyboard.press("Control+c");
      await page.locator(".cell-tools", { hasText: /Copied/ }).waitFor();
      await shot("base-selected");
      // One row pasted over three: it repeats, and one Undo takes all of it back.
      await select(cell("Birch", "status"), cell("Dogwood", "rating"));
      await page.keyboard.press("Control+v");
      await toast.locator("[data-undo]").waitFor();
      await shot("base-pasted");
      for (const title of ["Birch", "Cedar"]) assert.match(await text(`Books/${title}.md`), /\nstatus: Read\nrating: 4\n/, `${label}: ${title}`);
      const outside = await text("Books/Dogwood.md");
      assert.ok(outside.includes("status: Read # mine\r\nshelf: 'B 12'   # keep\r\nrating: 4\r\n") && outside.endsWith("---\r\n# Dogwood\r\n\r\nCafé.\r\n"), `${label}: every other byte stays: ${JSON.stringify(outside)}`);
      await toast.locator("[data-undo]").click();
      await undone("a paste");
      // Fill down with the key, and clear with Delete; Ctrl+Z takes each back.
      await select(cell("Alder", "rating"), cell("Cedar", "rating"));
      await page.keyboard.press("Control+d");
      await until("the fill", async () => /\nrating: 4\n/.test(await text("Books/Birch.md")) && /\nrating: 4\n/.test(await text("Books/Cedar.md")));
      await toast.locator("[data-undo]").waitFor();
      await page.keyboard.press("Control+z");
      await undone("a fill");
      await select(cell("Alder", "status"), cell("Birch", "status"));
      await page.keyboard.press("Delete");
      await until("the clear", async () => !/status: Read/.test(await text("Books/Alder.md")) && !/status: Read/.test(await text("Books/Birch.md")));
      await toast.locator("[data-undo]").click();
      await undone("a clear");
      // What does not fit is said and not written.
      await page.evaluate(() => navigator.clipboard.writeText("many"));
      await select(cell("Alder", "rating"), cell("Birch", "rating"));
      await tool("paste").click();
      await toast.getByText(/do not fit/).waitFor();
      await undone("nothing");
      await page.keyboard.press("Escape");
      await page.locator(".bv-top").click({ position: { x: 4, y: 4 } });
      await page.locator(".cell-tools").waitFor({ state: "detached" });
      // A click still opens the cell.
      await cell("Birch", "rating").click();
      await popover().waitFor();
      await page.keyboard.press("Escape");

      // 2. A property in every note.
      await page.locator('.bv-table thead th[data-column$="rating"] .bv-head').click();
      await popover().getByText("Rename in all notes…").click();
      await page.locator("[data-rename-property]").fill("Stars");
      await page.locator('[data-bulk-plan="5"]').waitFor();
      await shot("rename-property");
      await page.locator("[data-bulk-confirm]:enabled").click();
      await toast.getByText(/is now Stars/).waitFor();
      assert.match(await text("Books/Dogwood.md"), /\r\nstars: 3\r\n/);
      assert.match(await text("Templates/Book.md"), /stars/);
      await page.locator('.bv-table thead th[data-column$="stars"]').waitFor();
      await toast.locator("[data-undo]").click();
      await undone("a rename");
      await page.locator('.bv-table thead th[data-column$="rating"] .bv-head').click();
      await popover().getByText("Change kind in all notes…").click();
      await page.locator('[data-kind="text"]').click();
      await page.locator("[data-bulk-plan]").waitFor();
      await page.locator('[data-kind="number"]').click();
      await popover().getByText(/do not fit and stay as they are written: Cedar \(about four\)/).waitFor();
      await shot("change-kind");
      await page.locator('[data-kind="text"]').click();
      await page.locator("[data-bulk-confirm]:enabled").click();
      await toast.getByText(/is now Text/i).waitFor();
      await toast.locator("[data-undo]").click();
      await undone("a changed kind");
    }

    if (phone) {
      // The same cells with a finger: the status of one book for the two under it. A type's own list has no cells on a phone.
      await openRow("views");
      await page.locator('.base-view [data-path="Views/Shelf.base"]').getByText("Shelf", { exact: true }).first().click();
      await page.locator('.bv-table tr[data-path="Books/Alder.md"]').waitFor();
      await select(cell("Alder", "status"), cell("Alder", "status"));
      await tool("copy").click();
      await page.locator(".cell-tools", { hasText: "Copied 1 cell" }).waitFor();
      await tool("close").click();
      await select(cell("Birch", "status"), cell("Cedar", "status"));
      const dot = await page.locator("[data-cell-fill]").boundingBox();
      assert.ok(Math.abs(dot.width - dot.height) < 1, `${label}: the handle is round (${JSON.stringify(dot)})`);
      await tool("paste").click();
      await until("the paste on the phone", async () => /status: Read\n/.test(await text("Books/Birch.md")) && /status: Read\n/.test(await text("Books/Cedar.md")));
      await toast.locator("[data-undo]").waitFor();
      await shot("base-pasted");
      await toast.locator("[data-undo]").click();
      await undone("a paste on the phone");
      await tool("close").click();
    }

    // 3. A second template becomes the default one.
    await page.evaluate(async () => { await window.pkmSpike.host.createTypeTemplate("Book", "Novel"); });
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
    await openRow("type:Book");
    const panel = page.locator('[data-type-panel="Book"]');
    await page.locator("[data-edit-type]").click();
    await panel.locator('[data-make-default="Templates/Novel.md"]').scrollIntoViewIfNeeded();
    await shot("templates");
    await panel.locator('[data-make-default="Templates/Novel.md"]').click();
    await panel.locator('[data-make-default="Templates/Book.md"]').waitFor();
    const made = async (name) => page.evaluate(async (title) => (await window.pkmSpike.host.objectTypes()).types.find((type) => type.name === title).default_template, name);
    assert.equal(await made("Book"), "Templates/Novel.md");
    await panel.locator("[data-schema-undo]").click();
    await panel.locator('[data-make-default="Templates/Novel.md"]').waitFor();
    await panel.locator('[data-make-default="Templates/Novel.md"]').click();
    await panel.locator('[data-make-default="Templates/Book.md"]').waitFor();
    if (phone) { await page.keyboard.press("Escape"); await panel.waitFor({ state: "detached" }); } else {
      await page.locator("[data-edit-type]").click();
      await page.getByRole("button", { name: "New book", exact: true }).click();
      assert.equal(await page.locator("[data-new-template]").inputValue(), "Templates/Novel.md", `${label}: the default one comes first`);
      assert.equal(await page.locator("[data-new-template] option").count(), 2);
      await shot("new-from-template");
      await page.keyboard.press("Escape");
    }

    // 4. Every kind of file has its list; opening it writes nothing.
    const before = JSON.stringify(await snapshot());
    for (const [id, name] of [["canvases", "Canvases"], ["tables", "Tables"], ["drawings", "Drawings"], ["artifacts", "Artifacts"], ["views", "Views"]]) {
      await openRow(id);
      await page.locator(phone ? ".phone-line .phone-title" : ".bv-top h1", { hasText: name }).waitFor();
      if (id === "canvases") { await page.locator('.bv-card[data-path="Canvases/Map.canvas"] svg.canvas-mini').waitFor(); await shot("canvases"); }
      if (id === "drawings") await page.getByText("Nothing here yet.").waitFor();
      if (id === "tables") await page.locator('.bv-card[data-path="Tables/Stock.csv"]').waitFor();
    }
    assert.equal(JSON.stringify(await snapshot()), before, `${label}: opening a list writes nothing`);
    if (!phone) {
      assert.equal(await page.locator(".workspace-tab-label").count(), 1, `${label}: the lists share one tab`);
      await openRow("canvases");
      // Back from a canvas leads to the list it was opened from.
      await page.locator('.bv-card[data-path="Canvases/Map.canvas"] .base-open').click();
      await page.locator(".bv-top h1").waitFor({ state: "detached" });
      await page.keyboard.press("Alt+ArrowLeft");
      await page.locator(".bv-top h1", { hasText: "Canvases" }).waitFor();
      await page.locator('[data-tool="sort"]').click();
      await popover().waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".base-view").getByRole("tab", { name: "Table", exact: true }).click();
      await page.locator('.bv-table tr[data-path="Canvases/Map.canvas"]').waitFor();
      await page.locator('.bv-table thead th[data-column$="folder"] .bv-head').click();
      await popover().getByText("Hide", { exact: true }).click();
      await page.locator("[data-save-files]").click();
      await until("the saved list", async () => (await text("Views/Canvases.base")) !== null);
      assert.doesNotMatch(await text("Views/Canvases.base"), /folder/);
      await openRow("type:Book");
      await openRow("canvases");
      assert.equal(await page.locator('.bv-table thead th[data-column$="folder"]').count(), 0);
      await until("the saved list in the panel", async () => (await nav.locator('[data-object-row="canvases"]').getAttribute("aria-current")) === "true");
    }
    // A type without properties worth a column starts as cards, one with pictures as a gallery.
    const layouts = await page.evaluate(async () => {
      const { host } = window.pkmSpike;
      const { types } = await host.objectTypes();
      const out = {};
      for (const type of types) out[type.name] = (await host.queryBase(type.base, 0)).views[0].layout;
      return out;
    });
    assert.deepEqual([layouts.Daily, layouts.File, layouts.Book], ["cards", "gallery", "gallery"], JSON.stringify(layouts));

    // 5. The tables of a note: Markdown, then CSV.
    await page.evaluate(() => window.pkmSpike.openNote?.("Notes/Tables.md"));
    if (!await page.locator(".note-table").first().isVisible().catch(() => false)) {
      await openRow("type:Note");
      await page.locator('.base-view [data-path="Notes/Tables.md"]').getByText("Tables", { exact: true }).first().click();
    }
    const table = page.locator(".note-table:not(.csv-table)").first();
    const grid = page.locator(".csv-table").first();
    await table.waitFor();
    await grid.locator("[data-at]").first().waitFor();
    const at = (within, row, column) => within.locator(`[data-at="${row}:${column}"]`);
    const source = page0;
    await select(at(table, 1, 1), at(table, 2, 2));
    assert.equal(await table.locator("[data-picked]").count(), 4, `${label}: two by two`);
    assert.match(await page.locator(".cell-tools").innerText(), /4 cells/);
    await tool("copy").click();
    await page.locator(".cell-tools", { hasText: "Copied 4 cells" }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "4\tShed\r\n10\tHouse");
    await shot("note-table");
    await tool("clear").click();
    await until("the cleared cells", async () => /\| Pots \| +\| +\|\n\| Seeds \| +\| +\|\n\| Twine \| 1 \| Shed \|/.test(await noteText()));
    assert.ok((await noteText()).startsWith("---\ntype: Note\n---\n# Tables\n\nBefore.\n\n| Item | Count | Place |\n| --- | ---: | --- |\n") && (await noteText()).endsWith("\n\nBetween.\n\n![[Stock.csv]]\n\nAfter.\n"), `${label}: the note around the table stays`);
    await tool("undo").click();
    await until("Undo of the cleared cells", async () => (await noteText()) === source);
    // The same cells go into the sheet, past nothing but the cells chosen.
    await tool("close").click();
    await select(at(grid, 1, 1), at(grid, 2, 2));
    await tool("paste").click();
    await until("the pasted cells", async () => (await text("Tables/Stock.csv")) === "Item,Count,Price\r\nPots,4,Shed\r\nSeeds,10,House\r\n\"Twine\", 1 ,\"5\"\r\n");
    await shot("csv-table");
    await tool("undo").click();
    await until("Undo in the sheet", async () => (await text("Tables/Stock.csv")) === sheet);
    if (!phone) {
      await tool("close").click();
      // Shift goes on from the last cell, Ctrl adds one, and the handle fills.
      await at(table, 1, 0).click();
      await page.keyboard.press("Escape");
      await at(table, 3, 1).click({ modifiers: ["Shift"] });
      assert.equal(await table.locator("[data-picked]").count(), 6, `${label}: Shift`);
      await page.keyboard.press("Escape");
      await at(table, 1, 0).click({ modifiers: ["Control"] });
      await at(table, 3, 2).click({ modifiers: ["Control"] });
      assert.equal(await table.locator("[data-active-cell]").count(), 1);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await select(at(table, 1, 2), at(table, 1, 1));
      await page.locator("[data-cell-fill]").hover();
      await page.mouse.down();
      await page.mouse.move(...await middle(at(table, 3, 1)), { steps: 6 });
      await page.mouse.up();
      await until("the fill in the note", async () => /\| Seeds \| .*\| Shed \|\n\| Twine/.test(await noteText()));
      await tool("undo").click();
      await until("Undo of the fill in the note", async () => (await noteText()) === source);
      await tool("close").click();

      // 6. A base in a note, and the open note is one of its rows: still one paste and one Undo.
      await openRow("type:Book");
      await page.locator('.base-view [data-path="Books/Elm.md"]').getByText("Elm", { exact: true }).first().click();
      const shelf = page.locator(".preview .bv-table, .doc-scroll .bv-table").first();
      const inNote = (title, column) => shelf.locator(`tr[data-path="Books/${title}.md"] [data-column-cell="${column}"]`);
      const rest = await snapshot();
      await select(inNote("Alder", "status"), inNote("Alder", "rating"));
      await page.keyboard.press("Control+c");
      await page.locator(".cell-tools", { hasText: /Copied/ }).waitFor();
      await select(inNote("Dogwood", "status"), inNote("Elm", "rating"));
      await page.keyboard.press("Control+v");
      await until("the paste into the open note", async () => /status: Read\nrating: 4\n/.test(await text("Books/Elm.md")) && /rating: 4\r\n/.test(await text("Books/Dogwood.md")));
      await shot("base-in-note");
      await toast.locator("[data-undo]").click();
      await until("Undo in the note and beside it", async () => JSON.stringify(await snapshot()) === JSON.stringify(rest));

      // 7. A comma in a list entry stays in it, also beside the two entries it reads like.
      await openRow("views");
      await page.locator('.base-view [data-path="Views/Lists.base"]').getByText("Lists", { exact: true }).first().click();
      const people = (title) => page.locator(`.bv-table tr[data-path="Lists/${title}.md"] [data-column-cell="people"]`);
      await select(people("A"), people("B"));
      await page.keyboard.press("Control+c");
      await page.locator(".cell-tools", { hasText: /Copied/ }).waitFor();
      await select(people("C"), people("D"));
      await page.keyboard.press("Control+v");
      await until("the two lists", async () => (await text("Lists/C.md")).includes('\npeople: ["Smith, J"]\n') && (await text("Lists/D.md")).includes("\npeople: [Smith, J]\n")).catch(async (error) => {
        // Seen once in CI on December 24, 2026 and not repeated in 75 pastes: say what was there.
        const shown = (selector) => page.locator(selector).allInnerTexts();
        error.message += `\n${JSON.stringify({ c: await text("Lists/C.md"), d: await text("Lists/D.md"), clipboard: await page.evaluate(() => navigator.clipboard.readText()),
          tools: await shown(".cell-tools"), toast: await shown(".bv-toast"), picked: await shown("[data-picked]"), focus: await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 160)) })}`;
        throw error;
      });
    }
    assert.deepEqual(errors, [], `${label}: no errors`);
    console.log(`${label}: passed`);
  } catch (error) {
    await page?.screenshot({ path: join(shots, `${label}-failed.png`) }).catch(() => {});
    // A list did not open again after Back, once in CI on December 25, 2026, and not in 96 tries since: say what was there.
    const shown = await page?.evaluate(() => JSON.stringify({ view: document.querySelector(".phone-shell")?.dataset.view, history: history.state,
      text: document.body.innerText.replace(/\s+/g, " ").slice(0, 300) })).catch(() => "");
    error.message = `${label}: ${error.message}\n${shown ?? ""}`;
    throw error;
  } finally { await context.close(); }
}

// Windows of one browser share its clipboard, and each walk here copies and pastes.
const own = async (run, view) => { const browser = await chromium.launch(); try { return await run(browser, view); } finally { await browser.close(); } };
try {
  // Four windows at once are enough for a small machine; the welcome screen comes after them.
  const runs = await Promise.allSettled(views.map((view) => own(walk, view)));
  runs.push(...await Promise.allSettled(views.filter((view) => view.theme === "light").map((view) => own(welcome, view))));
  const failed = runs.filter((run) => run.status === "rejected").map((run) => run.reason);
  for (const failure of failed) console.error(failure);
  if (failed.length) process.exitCode = 1;
  else console.log(`Cells of bases and note tables passed on ${views.map((view) => view.name).join(", ")}: copy, paste, fill, clear and one Undo; a property renamed and changed in every note; templates; a list for every kind of file; Snowbox and an empty notebook. Screenshots: ${shots}`);
} finally { server.close(); }
