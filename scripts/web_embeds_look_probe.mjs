#!/usr/bin/env node
// Tables, images, files and embeds inside a note, on a synthetic vault in the
// built web app: one bar and one menu for everything, a click does the
// commonest thing, a changed width or "Show as a link" rewrites only that
// embed, a CSV is a calm table with the Grid one click away, and a PDF is
// drawn by the app itself. Every write is checked byte for byte.
// Desktop 1440x900 and phone 412x915, light and dark; screenshots go to test-results/embeds-look/. Synthetic files only.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_embeds_look_probe.mjs [--store indexeddb]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { deflateSync } from "node:zlib";

const { values: options } = parseArgs({
  options: { browser: { type: "string", default: "chromium" }, store: { type: "string", default: "opfs" }, only: { type: "string" } },
});
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const evidence = resolve(process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results", "embeds-look"));
await mkdir(evidence, { recursive: true });
const browserType = createRequire(join(root, "apps/web/package.json"))("playwright")[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=${options.store}`;
const browser = await browserType.launch({ headless: true, env: { ...process.env, LC_ALL: "C.UTF-8" } });
const failures = [];

// --- synthetic files
function crc(bytes) {
  let value = ~0;
  for (const byte of bytes) { value ^= byte; for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0); }
  return ~value >>> 0;
}
function png(width, height, color) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const ring = Math.hypot(x - width / 2, y - height / 2) < height * 0.36;
    rows.set(ring ? color : [185, 213, 224], y * (width * 3 + 1) + 1 + x * 3);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
function pdf(pages) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  for (let i = 0; i < pages; i += 1) {
    const text = `BT /F1 40 Tf 70 740 Td (Pump manual, page ${i + 1}) Tj /F1 16 Tf 0 -50 Td (Close the inlet and wait until the pressure drops.) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
      `<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  }
  let out = "%PDF-1.4\n";
  const at = objects.map((object, i) => { const start = out.length; out += `${i + 1} 0 obj\n${object}\nendobj\n`; return start; });
  const table = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((start) => `${String(start).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
function wav(seconds) {
  const rate = 8000, size = rate * seconds, out = Buffer.alloc(44 + size, 128);
  out.write("RIFF"); out.writeUInt32LE(36 + size, 4); out.write("WAVEfmt ", 8); out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate, 28);
  out.writeUInt16LE(1, 32); out.writeUInt16LE(8, 34); out.write("data", 36); out.writeUInt32LE(size, 40);
  return out;
}

const PICTURES = "# Čerpadlo 🚰\r\n\r\nTěsnění `![[pump.png]]` drží.\r\n\r\nPrvní ![[pump.png|300]] a **druhé ![[pump.png|300]]** za 1 € konec.\r\n\r\n![Ventil $1](valve.png)\r\n\r\n![[není.png]]\r\n";
const TABLE = "# Tlak\n\nPřed 🚰.\n\n| Datum | Tlak | Stav |\n| --- | ---: | --- |\n| 1. 12. | 2,4 | v pořádku |\n| 8. 12. | 2,1 | dotáhnout |\n\nZa: žluťoučký.\n";
const CSV = "Měsíc,Materiál,Celkem\r\n" + Array.from({ length: 24 }, (_, i) => `M${i + 1},${100 + i},=B${i + 2}*2`).join("\r\n") + "\r\n";
const SHEETS = "# Výdaje\n\n![[Attachments/costs.csv]]\n\n```csv\nDíl,Kusů\nTěsnění,2\nŠroub,4\n```\n\nZa 🚰.\n";
const FILES = "# Soubory\n\n![[Attachments/manual.pdf#page=2]]\n\n![[Attachments/meeting.wav]]\n\n![[Attachments/contract.docx]]\n\n![[Attachments/broken.pdf]]\n\n![[Long note]]\n\nKonec 🚰.\n";
const LONG = "# Long note\n\n" + Array.from({ length: 40 }, (_, i) => `Step ${i + 1}: close the inlet.`).join("\n\n") + "\n";
const PLACES = "# Místa 🚰\r\n\r\n> [!note] Čerpadlo\r\n> Žluť ![[pump.png|300]] tady.\r\n>\r\n> > [!tip]\r\n> > **![Ventil](valve.png)**\r\n>\r\n> ![[Attachments/contract.docx]]\r\n>\r\n> ![[není.png]]\r\n\r\n| Díl | Obrázek |\r\n| --- | --- |\r\n| Těsnění | ![[pump.png\\|200]] |\r\n| Ventil | ![V\\|180](valve.png) a ![[pump.png\\|90]] |\r\n| Smlouva | ![[Attachments/contract.docx]] |\r\n\r\nKonec.\r\n";
const BLOCKS = "# Bloky\n\n```csv\nDíl,Kusů\nTěsnění,2\nŠroub,4\n```\n\nZa 🚰.\n";
const TYPED = "# Psaní\n\nPrvní řádek ![[pump.png|300]] konec.\n\n![Tlak\\|300](valve.png)\n";
const MIXED = "Before\n\n> A quote\n\n| Part | Count |\n| --- | ---: |\n| **seal** | 2 |\n\n```js\nconst a = 1;\n```\n\n---\n\n$$\nx^2\n$$\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\n![[pump.png]]\n\n> [!note]- Folded\n> Inside\n";
const vault = {
  "Mixed.md": MIXED, "Holder.md": "![[Mixed]]\n",
  "Places.md": PLACES, "Blocks.md": BLOCKS, "Typed.md": TYPED, "Parts.md": "![[parts.csv]]\n", "parts.csv": "part,count\nseal,2\nbolt,4\n",
  "Pictures.md": PICTURES, "Table.md": TABLE, "Sheets.md": SHEETS, "Files.md": FILES, "Long note.md": LONG,
  "pump.png": png(640, 360, [50, 110, 131]), "valve.png": png(500, 300, [153, 61, 77]),
  "Attachments/costs.csv": CSV, "Attachments/manual.pdf": pdf(3), "Attachments/broken.pdf": "%PDF-1.7 broken\n",
  "Attachments/meeting.wav": wav(5), "Attachments/contract.docx": Buffer.from([80, 75, 3, 4, ...Array(3000).fill(7)]),
};
const read = (page, path) => page.evaluate(async (at) => {
  const found = await window.pkmSpike.store.read(at).catch(() => null);
  return found ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(found.bytes) : null;
}, path);
async function same(page, path, expected, what) {
  const deadline = Date.now() + 8000;
  let found;
  do {
    found = await read(page, path);
    if (found === expected) return;
    await new Promise((done) => setTimeout(done, 80));
  } while (Date.now() < deadline);
  assert.equal(found, expected, what);
}

async function start(name, phone, dark, readOnly = false) {
  const context = await browser.newContext({
    viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 },
    colorScheme: dark ? "dark" : "light", hasTouch: phone, isMobile: phone && options.browser === "chromium", acceptDownloads: true,
  });
  const page = await context.newPage();
  // A vault opened read-only: the app learns it from its host, before it draws.
  if (readOnly) await page.addInitScript(() => {
    let spike;
    Object.defineProperty(window, "pkmSpike", { configurable: true, get: () => spike, set: (value) => {
      const real = value.host.capabilities.bind(value.host);
      value.host.capabilities = async () => ({ ...await real(), write: false });
      spike = value;
    } });
  });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => failures.push(`${name}: page error: ${error.message}`));
  await page.route((address) => address.protocol.startsWith("http") && address.hostname !== "127.0.0.1", (route) => route.abort());
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  await page.evaluate(async (files) => {
    for (const [path, base64] of files) await window.pkmSpike.store.put(path, Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
  }, Object.entries(vault).map(([path, bytes]) => [path, Buffer.from(bytes).toString("base64")]));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  return page;
}
/** From a picture or PDF back to its note: its tab closes, or Back on a phone. */
async function leaveFile(page, phone) {
  if (phone) await page.evaluate(() => history.back());
  else await page.locator('.workspace-tab[data-active="true"] .workspace-tab-close').click();
  await page.locator(".file-page").waitFor({ state: "detached" });
}
async function openNote(page, path, phone) {
  if (phone) {
    // Back goes through the notes seen before it leaves them.
    const explorer = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
    for (let i = 0; i < 8 && !(await explorer.isVisible()); i += 1) {
      await page.getByRole("button", { name: "Back", exact: true }).first().click();
      await page.waitForTimeout(200);
    }
    await explorer.click();
  }
  await page.locator(`[data-explorer-note="${path}"]`).click();
  await page.locator(`.note-header[data-path="${path}"]`).waitFor({ state: "attached" });
  await page.locator(".preview .ProseMirror").waitFor();
}

async function run(phone, dark) {
  const name = `${phone ? "phone" : "desktop"}-${dark ? "dark" : "light"}`;
  if (options.only && options.only !== name) return;
  const page = await start(name, phone, dark);
  const shot = async (what) => { await page.waitForTimeout(250); await page.screenshot({ path: join(evidence, `${name}-${what}.png`) }); };
  const check = async (what, fn) => {
    try { await fn(); console.log(`PASS ${name}: ${what}`); }
    catch (error) {
      failures.push(`${name}: ${what}: ${error.message ?? error}`);
      console.error(`FAIL ${name}: ${what}: ${error.stack ?? error}`);
      await page.screenshot({ path: join(evidence, `${name}-failed-${failures.length}.png`) });
      for (let i = 0; i < 2; i += 1) await page.keyboard.press("Escape");
    }
  };
  const item = (label) => page.locator(".pop-menu").getByRole("menuitem", { name: label, exact: true })
    .or(page.locator(".pop-menu").getByRole("menuitemradio", { name: label, exact: true }));
  const frames = page.locator(".media-resize");
  const more = async (frame) => { if (!phone) await frame.hover(); await frame.locator(".embed-more").click(); };
  let pictures = PICTURES;
  const step = async (from, to, what) => { const at = pictures.lastIndexOf(from); assert.ok(at >= 0); pictures = pictures.slice(0, at) + to + pictures.slice(at + from.length); await same(page, "Pictures.md", pictures, what); };

  await check("an embedded note draws tables, code, lines, formulas, diagrams and pictures", async () => {
    await openNote(page, "Holder.md", phone);
    const inside = page.locator('[data-embed-path="Mixed.md"]');
    await inside.locator(".embed-table td", { hasText: "seal" }).waitFor();
    assert.equal(await inside.locator(".embed-table td").nth(1).evaluate((cell) => getComputedStyle(cell).textAlign), "right");
    for (const part of [".embed-table strong", "blockquote", "hr", ".u-math-display", ".u-code code"]) await inside.locator(part).first().waitFor({ state: "attached" });
    assert.ok(!(await inside.textContent()).includes("```"), "no fence shows as text");
    const showAll = inside.getByRole("button", { name: "Show all" });
    if (await showAll.isVisible()) await showAll.click();
    await inside.locator(".mermaid-frame svg").first().waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('[data-embed-path="Mixed.md"] img')].some((image) => image.naturalWidth > 0));
    // A folded callout says that it is folded, and turns its arrow when it opens.
    const fold = inside.locator(".callout-fold");
    await shot("embedded-note");
    assert.equal(await fold.evaluate((arrow) => getComputedStyle(arrow).transform), "none");
    await inside.locator("details.glacier-callout > summary").click();
    await page.waitForFunction(() => getComputedStyle(document.querySelector(".callout-fold")).transform !== "none");
    assert.equal(await read(page, "Mixed.md"), MIXED, "looking changes nothing");
  });
  await check("a picture is bare at rest and its bar is one place", async () => {
    await openNote(page, "Pictures.md", phone);
    await page.waitForFunction(() => [...document.querySelectorAll(".media-resize img")].filter((image) => image.naturalWidth > 0).length === 3);
    if (!phone) {
      await page.mouse.move(5, 5);
      await page.waitForTimeout(300);
      assert.deepEqual(await page.locator(".media-resize > .embed-bar").evaluateAll((bars) => bars.map((bar) => getComputedStyle(bar).opacity)), ["0", "0", "0"]);
      await frames.last().hover();
    }
    await shot("pictures");
  });
  await check("a click opens a picture in its own tab, with the others beside it", async () => {
    await frames.first().locator("img").click();
    const viewer = page.locator(".file-page:visible");
    await viewer.waitFor();
    // The note shows one of the two files twice.
    assert.equal(await viewer.locator("[data-viewer-count]").innerText(), "1 of 2");
    const count = (text) => page.waitForFunction((want) => document.querySelector("[data-viewer-count]")?.textContent === want, text);
    await viewer.getByRole("button", { name: "Next", exact: true }).click();
    await count("2 of 2");
    await page.keyboard.press("ArrowLeft");
    await count("1 of 2");
    await page.keyboard.press("ArrowRight");
    await count("2 of 2");
    // A key that comes as soon as the other picture shows is not lost.
    const quick = (key, want) => page.evaluate(([key, want]) => new Promise((done) => {
      const press = (key) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      const now = () => document.querySelector(".file-page [data-viewer-count]")?.textContent;
      const watch = new MutationObserver(() => {
        if (now() !== want) return;
        watch.disconnect();
        press(key === "ArrowLeft" ? "ArrowRight" : "ArrowLeft");
        setTimeout(() => done(now()), 600);
      });
      watch.observe(document.body, { subtree: true, childList: true, characterData: true });
      press(key);
    }), [key, want]);
    assert.equal(await quick("ArrowLeft", "1 of 2"), "2 of 2", "the second of two quick keys");
    assert.equal(await viewer.getAttribute("aria-label"), "valve.png");
    // Until the new picture is loaded the box still has the size of the one before.
    await viewer.locator("img").evaluate((image) => image.decode());
    const before = (await viewer.locator("img").boundingBox()).width;
    await shot("viewer");
    // The keys zoom as the buttons do; a narrow page has no room for those.
    await page.keyboard.press("+");
    assert.ok((await viewer.locator("img").boundingBox()).width > before * 1.3, "zoom enlarges it");
    await leaveFile(page, phone);
    await viewer.waitFor({ state: "detached" });
    assert.equal(await read(page, "Pictures.md"), PICTURES);
    assert.equal(await page.locator(".note-header[data-path='Pictures.md']").count(), 1, "the note is still open");
  });
  if (!phone) await check("the grip on the right edge writes the width of that picture only", async () => {
    const frame = frames.nth(1);
    await frame.hover();
    const box = await frame.locator(".media-handle").boundingBox();
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y, { steps: 4 });
    assert.equal(await page.locator(".media-width").innerText(), "360 px");
    await shot("resize");
    await page.mouse.up();
    await step("![[pump.png|300]]", "![[pump.png|360]]", "the second of two alike changes");
    await frame.locator(".media-handle").dblclick();
    await step("![[pump.png|360]]", "![[pump.png]]", "double-click takes the width away");
  });
  await check("the menu sets a size, a Markdown picture included", async () => {
    await more(frames.last());
    await item("Medium").waitFor();
    await shot("picture-menu");
    await item("Medium").click();
    await step("![Ventil $1](valve.png)", "![Ventil $1|480](valve.png)", "only its size is added");
  });
  await check("a picture becomes a link and nothing else changes", async () => {
    await more(frames.last());
    await item("Show as a link").click();
    await step("![Ventil $1|480](valve.png)", "[Ventil $1](valve.png)", "the embed is a link");
    assert.equal(await frames.count(), 2);
  });
  await check("a missing file says so and its link can be edited", async () => {
    const row = page.locator(".file-row.att-missing");
    assert.match(await row.innerText(), /není\.png[\s\S]*not in the vault/);
    await row.getByRole("button", { name: "Edit link" }).click();
    const source = page.locator(".block-source textarea, .block-source [contenteditable=true]").first();
    await source.waitFor();
    assert.match(await source.evaluate((node) => node.value ?? node.textContent), /!\[\[není\.png\]\]/);
    await page.keyboard.press("Escape");
  });

  const table = page.locator(".note-table").first();
  let text = TABLE;
  await check("a table's cell is edited in place and Tab goes on into a new row", async () => {
    await openNote(page, "Table.md", phone);
    assert.equal(await table.locator("thead th").count(), 3, "no empty column at the edge");
    if (!phone) {
      // The hidden bar lies over the line above; that line still takes the click.
      await page.mouse.move(5, 5);
      const box = await table.locator(".embed-bar").boundingBox();
      assert.equal(await page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest(".embed-bar")), [box.x + 20, box.y + 12]), false);
      await table.locator("[data-cell='1:1']").hover();
    }
    await shot("table");
    await table.locator("[data-cell='2:2']").click();
    const cell = page.locator(".note-table [contenteditable=true]").first();
    await cell.waitFor();
    if (phone) await page.locator(".table-dock").waitFor();
    await shot("table-edit");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("hotovo");
    await page.keyboard.press("Tab");
    await page.waitForFunction(() => document.querySelectorAll(".note-table tbody tr").length === 3);
    await page.waitForFunction(() => document.activeElement?.closest(".note-table tbody tr:last-child"));
    await page.keyboard.type("15. 12.");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    text = TABLE.replace("dotáhnout", "hotovo");
    const deadline = Date.now() + 8000;
    let now;
    do { now = await read(page, "Table.md"); } while (!now.includes("15. 12.") && Date.now() < deadline);
    assert.ok(now.startsWith(text.slice(0, text.indexOf("hotovo") + 6)), "everything before stays");
    assert.ok(now.endsWith("\n\nZa: žluťoučký.\n"), "everything after stays");
    text = now;
  });
  await check("one menu moves, aligns and deletes", async () => {
    if (phone) {
      await table.locator("[data-cell='1:1']").click();
      await page.locator('[data-table-dock="column"]').click();
    } else {
      await table.locator("thead th").nth(1).hover();
      await table.getByRole("button", { name: "Column 2", exact: true }).click();
    }
    await item("Insert column left").waitFor();
    await shot("table-menu");
    await item("Move column left").click();
    await page.waitForFunction(() => document.querySelector(".note-table thead th").textContent.trim() === "Tlak");
    if (phone) return;
    await table.locator("[data-cell='1:0']").click({ button: "right" });
    assert.equal(await page.locator(".pop-menu, .app-context-menu").count(), 1, "one menu, not two");
    await item("Delete row").click();
    await page.waitForFunction(() => !document.querySelector(".note-table").textContent.includes("1. 12."));
    await table.locator("tbody tr").first().hover();
    await table.getByRole("button", { name: "Row 2", exact: true }).dragTo(table.locator("[data-cell='1:1']"));
    await page.waitForFunction(() => document.querySelector(".note-table tbody tr").textContent.includes("15. 12."));
  });
  const workbook = page.getByRole("region", { name: "Workbook", exact: true });
  const closeWorkbook = () => (phone ? workbook.getByRole("button", { name: "Close grid", exact: true })
    : page.getByRole("button", { name: /^Close Grid:/ })).click();
  await check("the Grid is one click away, in its own tab", async () => {
    if (!phone) await table.hover();
    await table.getByRole("button", { name: "Open in Grid", exact: true }).click();
    await workbook.getByRole("grid").waitFor();
    await shot("workbook");
    await closeWorkbook();
    await table.waitFor();
    if (!phone) { await table.hover(); }
    await more(table);
    await item("Add formula").click();
    await page.getByRole("dialog", { name: "Convert table" }).getByRole("button", { name: "Cancel" }).click();
  });

  const sheet = page.locator('[data-csv-table="costs.csv"]');
  const fence = page.locator('[data-csv-table="0"]');
  let csv = CSV;
  let sheets = SHEETS;
  await check("a CSV is a calm table: ten rows, values of formulas, no toolbars", async () => {
    await openNote(page, "Sheets.md", phone);
    await sheet.locator("[data-csv-cell='1:2']").waitFor();
    await page.waitForFunction(() => document.querySelector("[data-csv-cell='1:2']")?.textContent === "200");
    assert.equal(await page.locator(".preview .grid-tools, .preview .formula").count(), 0);
    assert.equal(await sheet.locator("tbody tr").count(), 10);
    if (!phone) await sheet.locator("[data-csv-cell='1:0']").hover();
    await shot("csv");
    await sheet.getByRole("button", { name: "Show all 24 rows" }).click();
    assert.equal(await sheet.locator("tbody tr").count(), 24);
  });
  await check("its cells are edited in place, one cell in the file each, and taken back", async () => {
    await sheet.locator("[data-csv-cell='1:0']").click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Leden, 1");
    await page.keyboard.press("Tab");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("150");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    csv = CSV.replace("M1,100,", '"Leden, 1",150,');
    await same(page, "Attachments/costs.csv", csv);
    await page.waitForFunction(() => document.querySelector("[data-csv-cell='1:2']")?.textContent === "300");
    await sheet.locator("[data-csv-cell='3:0']").focus();
    await page.keyboard.press("ControlOrMeta+z");
    csv = CSV.replace("M1,", '"Leden, 1",');
    await same(page, "Attachments/costs.csv", csv);
    assert.equal(await read(page, "Sheets.md"), SHEETS, "the note itself is untouched");
  });
  await check("a CSV block in the note works the same, and only its cell changes", async () => {
    await fence.locator("[data-csv-cell='2:1']").click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("6");
    await page.keyboard.press("Tab");
    await page.keyboard.type("Hadice");
    await page.keyboard.press("Tab");
    await page.keyboard.type("1");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    sheets = SHEETS.replace("Šroub,4\n", "Šroub,6\nHadice,1\n");
    await same(page, "Sheets.md", sheets);
  });
  await check("the Grid of a CSV block opens in its own tab with what was typed just before", async () => {
    await fence.locator("[data-csv-cell='2:1']").click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("7");
    if (!phone) await fence.hover();
    await fence.getByRole("button", { name: "Open in Grid", exact: true }).click();
    await workbook.getByRole("grid").waitFor();
    await workbook.locator('[data-grid-cell="B3"]').filter({ hasText: "7" }).waitFor();
    sheets = sheets.replace("Šroub,6\n", "Šroub,7\n");
    await same(page, "Sheets.md", sheets);
    await closeWorkbook();
    await sheet.waitFor();
  });
  await check("the Grid of a CSV opens over the note and shows what was typed", async () => {
    if (!phone) await sheet.hover();
    await sheet.getByRole("button", { name: "Open in Grid", exact: true }).click();
    const grid = page.locator("dialog[open] .markdown-grid");
    await grid.waitFor();
    assert.match(await grid.innerText(), /Leden, 1/);
    await shot("csv-grid");
    await page.getByRole("button", { name: "Close", exact: true }).click();
  });

  await check("a PDF is a page drawn by the app, at the page asked for", async () => {
    await openNote(page, "Files.md", phone);
    const embed = page.locator('[data-pdf-embed="Attachments/manual.pdf"]');
    await embed.locator('canvas[data-pdf-page="2"]').waitFor({ timeout: 20000 });
    assert.equal(await page.locator(".preview iframe").count(), 0, "no browser viewer");
    assert.equal(await embed.locator("[data-pdf-count]").innerText(), "2 of 3");
    await embed.getByRole("button", { name: "Next page" }).click();
    await embed.locator('canvas[data-pdf-page="3"]').waitFor();
    await shot("pdf");
    await embed.locator(".pdf-stage").click();
    await page.locator('.file-page .annotate-page[data-page="3"] canvas').waitFor();
    assert.equal(await page.locator(".annotate-at input").inputValue(), "3");
    await shot("pdf-large");
    await page.keyboard.press("ArrowLeft");
    await page.waitForFunction(() => document.querySelector(".annotate-at input").value === "2");
    await leaveFile(page, phone);
  });
  await check("sound plays in its row, and other files are the same kind of row", async () => {
    const sound = page.locator('[data-sound="Attachments/meeting.wav"]');
    await sound.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector(".sound-time")?.textContent.endsWith("0:05"));
    await sound.locator(".embed-more").click();
    await item("Speed").click();
    await item("2×").click();
    assert.equal(await sound.locator("audio").evaluate((audio) => audio.playbackRate), 2);
    await sound.getByRole("button", { name: "Play meeting.wav" }).click();
    await page.waitForFunction(() => document.querySelector("[data-sound] audio").currentTime > 0.1);
    await sound.getByRole("button", { name: "Pause meeting.wav" }).click();
    const row = page.locator('[data-file-row="Attachments/contract.docx"]');
    assert.match(await row.innerText(), /contract\.docx[\s\S]*KB/);
    const [file] = await Promise.all([page.waitForEvent("download"), row.getByRole("button", { name: "Download: contract.docx" }).click()]);
    assert.equal(file.suggestedFilename(), "contract.docx");
    const broken = page.locator('[data-file-row="Attachments/broken.pdf"]');
    await broken.scrollIntoViewIfNeeded();
    await broken.getByText("could not be shown").waitFor();
    await shot("files");
  });
  await check("a long embedded note starts folded, under its name", async () => {
    const embed = page.locator('[data-embed-path="Long note.md"]');
    await embed.scrollIntoViewIfNeeded();
    assert.equal((await embed.locator(".embed-open").innerText()).trim(), "Long note");
    const all = embed.getByRole("button", { name: "Show all", exact: true });
    await all.waitFor();
    const folded = (await embed.boundingBox()).height;
    await shot("note");
    await all.click();
    assert.ok((await embed.boundingBox()).height > folded * 2);
    assert.equal(await read(page, "Files.md"), FILES, "looking changed nothing");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "nothing widens the page");
  });
  await page.context().close();
}

/** Nothing here may write over a change that came from elsewhere, hide a failed write, or miss an embed in a callout or a cell. */
async function safety(phone, dark) {
  const name = `safety-${phone ? "phone" : "desktop"}${dark ? "-dark" : ""}`;
  if (options.only && options.only !== name) return;
  const page = await start(name, phone, dark);
  const check = async (what, fn) => {
    try { await fn(); console.log(`PASS ${name}: ${what}`); }
    catch (error) {
      failures.push(`${name}: ${what}: ${error.message ?? error}`);
      console.error(`FAIL ${name}: ${what}: ${error.message ?? error}`);
      await page.screenshot({ path: join(evidence, `${name}-failed-${failures.length}.png`) });
      for (let i = 0; i < 2; i += 1) await page.keyboard.press("Escape");
    }
  };
  /** Another program writes the file; the app has not looked yet. */
  const elsewhere = (path, text) => page.evaluate(([at, bytes]) => window.pkmSpike.store.put(at, new TextEncoder().encode(bytes)), [path, text]);
  const settle = () => page.waitForTimeout(700);
  const type = async (cell, text) => { await cell.click(); await page.keyboard.press("ControlOrMeta+a"); await page.keyboard.type(text); };
  const item = (label) => page.locator(".pop-menu").getByRole("menuitem", { name: label, exact: true })
    .or(page.locator(".pop-menu").getByRole("menuitemradio", { name: label, exact: true }));
  const more = async (box) => { await box.scrollIntoViewIfNeeded(); if (!phone) await box.hover(); await box.locator(".embed-more").click(); };
  const csv = page.locator(".csv-table");
  const cell = (at) => csv.locator(`[data-csv-cell="${at}"]`);

  if (!phone && !dark) {
    await check("Undo in a CSV does not write over a change from elsewhere", async () => {
      await openNote(page, "Parts.md", phone);
      await type(cell("1:1"), "6");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      await same(page, "parts.csv", "part,count\nseal,6\nbolt,4\n");
      await elsewhere("parts.csv", "part,count\nseal,9\nbolt,4\n");
      await cell("2:0").focus();
      await page.keyboard.press("ControlOrMeta+z");
      await settle();
      assert.equal(await read(page, "parts.csv"), "part,count\nseal,9\nbolt,4\n");
      assert.equal(await cell("1:1").innerText(), "9", "the change from elsewhere shows");
      assert.match(await csv.getByRole("alert").innerText(), /changed elsewhere/);
      await page.screenshot({ path: join(evidence, "undo-refused.png") });
      await csv.getByRole("button", { name: "Dismiss" }).click();
    });
    await check("a failed write goes back to the stored value and stays said", async () => {
      await page.evaluate(() => {
        const { host } = window.pkmSpike;
        const real = host.editNote.bind(host);
        host.editNote = async () => { host.editNote = real; throw { kind: "failed", code: "storage_full", message: "full" }; };
      });
      await type(cell("1:0"), "ring");
      await page.keyboard.press("Tab");
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("7");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      await same(page, "parts.csv", "part,count\nseal,7\nbolt,4\n");
      await settle();
      assert.equal(await cell("1:0").innerText(), "seal");
      assert.match(await csv.getByRole("alert").innerText(), /ring[\s\S]*disk is full/);
      await type(cell("1:0"), "ring");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      await same(page, "parts.csv", "part,count\nring,7\nbolt,4\n");
      await csv.getByRole("alert").waitFor({ state: "detached" });
    });
    await check("a CSV block is found by its content when another came above it", async () => {
      await openNote(page, "Blocks.md", phone);
      await type(cell("1:1"), "6");
      const above = BLOCKS.replace("```csv", "```csv\nJméno,Kusů\nVěra,2\n```\n\n```csv");
      await elsewhere("Blocks.md", above);
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      await same(page, "Blocks.md", above.replace("Těsnění,2", "Těsnění,6"));
    });
    await check("a cell changed elsewhere while it is typed in is not written over", async () => {
      await elsewhere("Blocks.md", BLOCKS);
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike);
      await openNote(page, "Blocks.md", phone);
      await type(cell("1:1"), "6");
      const theirs = BLOCKS.replace("Těsnění,2", "Těsnění,3");
      await elsewhere("Blocks.md", theirs);
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      await settle();
      assert.equal(await read(page, "Blocks.md"), theirs);
      assert.match(await csv.getByRole("alert").innerText(), /“6” was not saved/);
    });
    await check("a size is set in a line that is still being typed", async () => {
      await openNote(page, "Typed.md", phone);
      await page.waitForFunction(() => document.querySelectorAll(".media-resize img").length === 2);
      // A slow disk, so that the typed text is still on its way.
      await page.evaluate(() => {
        const { host } = window.pkmSpike;
        const real = host.editNote.bind(host);
        host.editNote = async (request) => { await new Promise((done) => setTimeout(done, 300)); return real(request); };
      });
      await page.locator(".preview .ProseMirror p").first().click({ position: { x: 4, y: 10 } });
      await page.keyboard.press("Home");
      await page.keyboard.type("Nový ");
      await more(page.locator(".media-resize").first());
      await item("Medium").click();
      await same(page, "Typed.md", TYPED.replace("První řádek ![[pump.png|300]]", "Nový První řádek ![[pump.png|480]]"));
    });
    await check("an escaped | stays in the words of a picture", async () => {
      await more(page.locator(".media-resize").last());
      await item("Medium").click();
      await same(page, "Typed.md", TYPED.replace("První řádek ![[pump.png|300]]", "Nový První řádek ![[pump.png|480]]").replace("Tlak\\|300", "Tlak\\|300|480"));
    });
  }

  let places = PLACES;
  const step = async (from, to) => { assert.ok(places.includes(from), from); places = places.replace(from, () => to); await same(page, "Places.md", places); };
  const callout = page.locator(".preview .glacier-callout").first();
  const table = page.locator(".preview .note-table");
  await check("pictures and files in a callout have the grip and the menu", async () => {
    await openNote(page, "Places.md", phone);
    await page.waitForFunction(() => [...document.querySelectorAll(".media-resize img")].filter((image) => image.naturalWidth > 0).length === 5);
    const frame = callout.locator(".media-resize").first();
    if (!phone) await frame.hover();
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(evidence, `${name}-callout.png`) });
    assert.equal(await callout.locator(".media-handle").count(), 2);
    if (phone) { await more(frame); await item("Small").click(); await step("![[pump.png|300]]", "![[pump.png|240]]"); }
    else {
      const box = await frame.locator(".media-handle").boundingBox();
      await page.mouse.move(box.x + 6, box.y + 20);
      await page.mouse.down();
      await page.mouse.move(box.x + 66, box.y + 20, { steps: 4 });
      await page.mouse.up();
      await step("![[pump.png|300]]", "![[pump.png|360]]");
    }
    await more(callout.locator(".glacier-callout .media-resize"));
    await item("Small").click();
    await step("![Ventil](valve.png)", "![Ventil|240](valve.png)");
    await more(callout.locator('[data-file-row="Attachments/contract.docx"]'));
    await item("Show as a link").click();
    await step("> ![[Attachments/contract.docx]]", "> [[Attachments/contract.docx]]");
    await callout.getByRole("button", { name: "Edit link" }).click();
    await page.locator(".block-source").waitFor();
    await page.keyboard.press("Escape");
  });
  await check("pictures and files in a table's cells have them too, and the cell stays one cell", async () => {
    await table.scrollIntoViewIfNeeded();
    if (!phone) await table.locator("[data-cell='1:1'] .media-resize").hover();
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(evidence, `${name}-cells.png`) });
    await more(table.locator("[data-cell='1:1'] .media-resize"));
    await item("Medium").waitFor();
    await page.screenshot({ path: join(evidence, `${name}-cell-menu.png`) });
    await item("Small").click();
    await step("| ![[pump.png\\|200]] |", "| ![[pump.png\\|240]] |");
    await more(table.locator("[data-cell='2:1'] .media-resize").first());
    await item("Original size").click();
    await step("![V\\|180](valve.png)", "![V](valve.png)");
    await more(table.locator("[data-cell='2:1'] .media-resize").last());
    await item("Show as a link").click();
    await step("a ![[pump.png\\|90]]", "a [[pump.png]]");
    await more(table.locator('[data-cell="3:1"] [data-file-row]'));
    await item("Show as a link").click();
    await step("| ![[Attachments/contract.docx]]", "| [[Attachments/contract.docx]]");
    assert.equal(await table.locator("tbody tr").count(), 3);
    assert.equal(await table.locator("thead th").count(), 2);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "nothing widens the page");
  });
  if (!phone && !dark) await check("the grip in a cell works by keyboard and right after another cell was typed in", async () => {
    await table.locator("[data-cell='1:0']").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" nové");
    // Leaving the cell saves it; the size follows at once.
    await table.locator("[data-cell='1:1'] .embed-more").focus();
    await page.keyboard.press("Enter");
    await item("Medium").click();
    places = places.replace("| Těsnění |", "| Těsnění nové |");
    await step("![[pump.png\\|240]]", "![[pump.png\\|480]]");
    await table.locator("[data-cell='1:1'] .embed-more").focus();
    await page.keyboard.press("Enter");
    await item("Small").waitFor();
    assert.equal(await table.locator("[contenteditable=true]").count(), 0, "Enter opened the menu, not the cell");
    await page.keyboard.press("Escape");
    await table.locator("[data-cell='1:1'] .media-handle").press("ArrowLeft");
    await step("![[pump.png\\|480]]", "![[pump.png\\|464]]");
  });
  await page.context().close();
}

/** Read-only: everything can be looked at and nothing offers a change. And a wide table, and a tiny picture. */
async function looks() {
  if (options.only && options.only !== "looks") return;
  const page = await start("read-only", false, false, true);
  const check = async (what, fn) => {
    try { await fn(); console.log(`PASS read-only: ${what}`); }
    catch (error) { failures.push(`read-only: ${what}: ${error.message ?? error}`); await page.screenshot({ path: join(evidence, `read-only-failed-${failures.length}.png`) }); }
  };
  await check("a picture enlarges but has no grip, sizes or link entry", async () => {
    await openNote(page, "Pictures.md", false);
    await page.waitForFunction(() => document.querySelectorAll(".media-resize img").length === 3);
    assert.equal(await page.locator(".media-handle").count(), 0);
    await page.locator(".media-resize").last().hover();
    await page.locator(".media-resize").last().locator(".embed-more").click();
    await page.locator('[data-menu-item="open"]').waitFor();
    assert.equal(await page.locator('[data-menu-item="link"], [data-menu-item="small"]').count(), 0);
    await page.keyboard.press("Escape");
    assert.equal(await page.getByRole("button", { name: "Edit link" }).count(), 0);
    await page.locator(".media-resize img").last().click();
    await page.locator(".file-page").waitFor();
    assert.equal(await page.locator('[data-annotate="start"]').count(), 0, "nothing is marked in a read-only vault");
    await leaveFile(page, false);
  });
  await check("a table opens in the Grid but cannot be edited", async () => {
    for (const [path, cell] of [["Table.md", "[data-cell='1:1']"], ["Sheets.md", "[data-csv-cell='1:1']"]]) {
      await openNote(page, path, false);
      await page.locator(cell).first().click();
      assert.equal(await page.locator(".note-table [contenteditable=true], .table-handle, .table-edge-add").count(), 0, path);
      await page.locator(".note-table").first().getByRole("button", { name: "Open in Grid", exact: true }).waitFor();
    }
  });
  await page.context().close();

  const wide = await start("wide", true, false);
  const small = "![[tiny.png]]\n\n| " + Array.from({ length: 12 }, (_, i) => `Column ${i + 1}`).join(" | ") + " |\n|" + " --- |".repeat(12) + "\n| " + Array.from({ length: 12 }, (_, i) => `value ${i + 1}`).join(" | ") + " |\n";
  await wide.evaluate(async ([text, image]) => {
    await window.pkmSpike.store.put("tiny.png", Uint8Array.from(atob(image), (c) => c.charCodeAt(0)));
    await window.pkmSpike.store.put("Wide.md", new TextEncoder().encode(text));
  }, [small, png(12, 12, [50, 110, 131]).toString("base64")]);
  await wide.reload();
  await wide.waitForFunction(() => window.pkmSpike);
  await openNote(wide, "Wide.md", true);
  try {
    const room = wide.locator(".note-table .u-table");
    await room.waitFor();
    assert.ok(await room.evaluate((node) => node.scrollWidth > node.clientWidth), "a wide table scrolls in its own place");
    assert.ok((await room.locator("th").first().boundingBox()).height < 60, "words are not broken into letters");
    // Only a loaded picture is known to be tiny.
    await wide.locator(".media-resize[data-small]").waitFor();
    assert.ok((await wide.locator(".media-resize .embed-more").boundingBox()).x > 14, "a tiny picture's dots stand beside it");
    assert.equal(await wide.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "the page does not");
    await wide.screenshot({ path: join(evidence, "phone-wide.png") });
    console.log("PASS phone: a wide table scrolls sideways in its place");
  } catch (error) { failures.push(`wide: ${error.message}`); }
  await wide.context().close();
}

try {
  await Promise.all([run(false, false), run(false, true), looks()]);
  await Promise.all([run(true, false), run(true, true), safety(false, false)]);
  await Promise.all([safety(true, false), safety(false, true), safety(true, true)]);
} finally {
  await browser.close();
  server.close();
}
if (failures.length) { console.error(`\n${failures.length} failed:\n${failures.join("\n")}`); process.exit(1); }
console.log("embeds in a note: all checks passed");
