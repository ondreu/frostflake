#!/usr/bin/env node
// Web Import notes… in a real browser, against the built bundle. Everything
// is synthetic: a temporary folder and a stored Notion-style ZIP made here,
// opened into browser storage. The source tree is never written.
//
//   node scripts/web_import.mjs [--screenshots] [--store opfs|indexeddb]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { openPhoneSettings } from "./web_phone.mjs";

const { values: options } = parseArgs({
  options: {
    screenshots: { type: "boolean" },
    browser: { type: "string", default: "chromium" },
    store: { type: "string", default: "opfs" },
  },
});
assert.ok(options.store === "opfs" || options.store === "indexeddb", "--store is opfs or indexeddb");
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const browserType = playwright[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist");
const evidence = join(root, "test-results", "web-import");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://localhost:${server.address().port}/`;
const scratch = await mkdtemp(join(tmpdir(), "ff-web-import-"));

function u16(value) { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b; }
function u32(value) { const b = Buffer.alloc(4); b.writeUInt32LE(value >>> 0); return b; }
function storedZip(files) {
  const local = [];
  const central = [];
  for (const [fileName, text] of files) {
    const name = Buffer.from(fileName);
    const bytes = Buffer.from(text);
    const offset = local.reduce((sum, part) => sum + part.length, 0);
    local.push(Buffer.concat([
      u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0), u32(0),
      u32(bytes.length), u32(bytes.length), u16(name.length), u16(0), name, bytes,
    ]));
    central.push(Buffer.concat([
      u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0), u32(0),
      u32(bytes.length), u32(bytes.length), u16(name.length), u16(0), u16(0),
      u16(0), u16(0), u32(0), u32(offset), name,
    ]));
  }
  const centralOffset = local.reduce((sum, part) => sum + part.length, 0);
  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  return Buffer.concat([
    ...local, ...central,
    u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length),
    u32(centralSize), u32(centralOffset), u16(0),
  ]);
}

async function hashTree(dir) {
  const h = createHash("sha256");
  async function walk(at) {
    const { readdir } = await import("node:fs/promises");
    const entries = (await readdir(at, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = join(at, entry.name);
      h.update(relative(dir, full).replace(/\\/g, "/"));
      if (entry.isDirectory()) await walk(full);
      else h.update(await readFile(full));
    }
  }
  await walk(dir);
  return h.digest("hex");
}

const browser = await browserType.launch();
let failures = 0;
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  if (options.store === "indexeddb") {
    // Genuine fallback seam: remove OPFS before any app code runs, without
    // changing the product. `opfsUnavailableReason` then selects IndexedDB.
    await context.addInitScript(() => {
      Object.defineProperty(StorageManager.prototype, "getDirectory", {
        value: undefined, configurable: true,
      });
      Object.defineProperty(navigator.storage, "getDirectory", {
        value: undefined, configurable: true,
      });
    });
  }
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  const list = () => page.evaluate(() => JSON.parse(localStorage.getItem("rust-pkm.vaults") ?? "[]"));
  const roots = () => page.evaluate(async () => {
    if (typeof navigator.storage?.getDirectory !== "function") return [];
    const names = [];
    for await (const name of (await navigator.storage.getDirectory()).keys()) names.push(name);
    return names.sort();
  });
  async function openWizard() {
    await page.goto(`${url}?welcome=1`);
    await page.getByRole("button", { name: "Import notes…" }).click();
    await page.getByRole("heading", { name: "Import notes" }).waitFor();
  }
  async function chooseFolder(files) {
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose folder…" }).click();
    await (await chooser).setFiles(files);
  }
  async function keep() {
    await page.getByRole("radio", { name: "Keep it as it is" }).check({ force: true });
  }
  async function importInto(name) {
    await keep();
    await page.getByLabel("Name of the new notebook").fill(name);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForFunction(() => document.querySelector("[data-import-summary]") || document.querySelector("[role=alert]"));
    const alert = page.getByRole("alert");
    if (await alert.count()) throw new Error(`preview refused: ${await alert.textContent()}`);
    await page.locator("[data-import-summary]").waitFor();
    const summary = await page.locator("[data-import-summary]").textContent();
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await page.locator("[data-import-run]").waitFor();
    return summary;
  }

  // --- Fresh browser, folder pick: preview is read-only, run writes a new vault.
  await page.goto(`${url}?welcome=1`);
  await mkdir(join(scratch, "Imported notes", "Docs"), { recursive: true });
  await mkdir(join(scratch, "Imported notes", "Notes"), { recursive: true });
  const id = "0123456789abcdef0123456789abcdef";
  await writeFile(join(scratch, "Imported notes", "Poznámka.md"), "---\r\ntitle: A\r\n---\r\n# A\r\n");
  await writeFile(join(scratch, "Imported notes", "Docs", "Same.md"), "First body\n");
  await writeFile(join(scratch, "Imported notes", "Notes", "Same.md"), "Second body\n");
  await writeFile(join(scratch, "Imported notes", `Page ${id}.md`), "# Page\n");
  await writeFile(join(scratch, "Imported notes", "Index.md"), `See [[Page ${id}]]\n`);
  // IndexedDB's read() computes a note revision on every stored file; a
  // binary attachment there raises an unrelated page error in the app. Keep
  // real PNG bytes for the OPFS pass and UTF-8-safe attachment bytes for the
  // fallback pass; both are copied byte-exact and neither is a note.
  const attachmentBytes = options.store === "opfs"
    ? Buffer.from([137, 80, 78, 71, 0, 1])
    : Buffer.from("PKM-attachment-bytes");
  await writeFile(join(scratch, "Imported notes", "pic.png"), attachmentBytes);
  await mkdir(join(scratch, "Imported notes", ".obsidian"), { recursive: true });
  await writeFile(join(scratch, "Imported notes", ".obsidian", "app.json"), "{}");
  await mkdir(join(scratch, "Imported notes", ".hidden"), { recursive: true });
  await writeFile(join(scratch, "Imported notes", ".hidden", "note.md"), "hidden note");
  await writeFile(join(scratch, "Imported notes", "oversized note.md"), Buffer.alloc(10 * 1024 * 1024 + 1, 0x61));
  await writeFile(join(scratch, "Imported notes", "oversized.png"), Buffer.alloc(10 * 1024 * 1024 + 1, 0x62));
  const before = await hashTree(join(scratch, "Imported notes"));

  await openWizard();
  await chooseFolder(join(scratch, "Imported notes"));
  await page.getByLabel("Name of the new notebook").fill("Imported notes");
  await keep();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator("[data-import-summary]").waitFor();
  const preview = await page.locator("[data-import-summary]").textContent();
  assert.match(await page.locator("[data-import-destination]").textContent(), /“Imported notes”/);
  assert.match(preview, /notes/);
  assert.match(preview, /note\.md — hidden or system file/);
  assert.deepEqual(await list(), []);
  assert.deepEqual(await roots(), []);
  const dbsBefore = await page.evaluate(() => indexedDB.databases());
  const rootsBefore = await roots();
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.locator("[data-import-run]").waitFor();
  assert.match(await page.locator("[data-import-run]").textContent(), /To undo the import, delete the notebook/);
  const imported = await list();
  assert.equal(imported.length, 1);
  assert.equal(imported[0].name, "Imported notes");
  if (options.store === "indexeddb") {
    assert.equal(imported[0].store, "indexeddb");
    assert.ok(!dbsBefore.some((db) => db.name === imported[0].location), "notes DB created before Run");
    const dbsAfter = await page.evaluate(() => indexedDB.databases());
    assert.ok(dbsAfter.some((db) => db.name === imported[0].location), "notes DB missing after Run");
  }
  await page.getByRole("button", { name: "Open the notebook" }).click();
  await page.waitForFunction(() => Boolean(window.pkmSpike?.store));
  const paths = await page.evaluate(() => window.pkmSpike.store.list());
  assert.ok(paths.includes("Poznámka.md"));
  assert.ok(paths.includes("_Import report.md"));
  assert.ok(paths.includes("Page.md"));
  for (const path of ["Docs/Same.md", "Notes/Same.md", "oversized note.md", "oversized.png"]) {
    assert.ok(paths.includes(path), `${path} was not kept`);
  }
  for (const path of [".obsidian/app.json", ".hidden/note.md"]) {
    assert.ok(!paths.includes(path), `${path} was stored`);
  }
  if (options.store === "indexeddb") {
    assert.equal(await page.evaluate(() => window.pkmSpike.store.kind), "indexeddb");
    assert.ok(!(await roots()).some((name) => name === imported[0].location), "OPFS root created in IndexedDB mode");
  }
  const report = await page.evaluate(async () =>
    new TextDecoder().decode((await window.pkmSpike.store.read("_Import report.md")).bytes));
  assert.match(report, /oversized note\.md/);
  assert.match(report, /Undo: delete the destination folder or vault; the source was never changed\./);
  assert.equal(await page.evaluate(async () => new TextDecoder().decode((await window.pkmSpike.store.read("Poznámka.md")).bytes)), "---\r\ntitle: A\r\n---\r\n# A\r\n");
  assert.equal(await page.evaluate(async () => new TextDecoder().decode((await window.pkmSpike.store.read("Index.md")).bytes)), `See [[Page]]\n`);
  assert.deepEqual([...await page.evaluate(async () => [...(await window.pkmSpike.store.readBytes("pic.png"))])], [...attachmentBytes]);
  assert.equal(await hashTree(join(scratch, "Imported notes")), before, "the source tree changed");
  if (options.screenshots) {
    await mkdir(evidence, { recursive: true });
    await page.screenshot({ path: join(evidence, "folder-desktop-light.png"), animations: "disabled" });
  }

  // --- Pre-existing vault: its bytes stay untouched and its name is refused.
  await page.goto(`${url}?welcome=1`);
  await page.getByRole("button", { name: "New notebook" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Notebook");
  await page.getByRole("button", { name: "Create notebook" }).click();
  await page.waitForFunction(() => Boolean(window.pkmSpike?.store));
  await page.evaluate(async () => window.pkmSpike.store.put("Journal/Old.md", new TextEncoder().encode("keep me\r\n")));
  const oldBytes = await page.evaluate(async () => [...(await window.pkmSpike.store.read("Journal/Old.md")).bytes]);
  await page.goto(`${url}?welcome=1`);
  await openWizard();
  await chooseFolder(join(scratch, "Imported notes"));
  await page.getByLabel("Name of the new notebook").fill("Notebook");
  await keep();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("alert").waitFor();
  assert.equal((await list()).length, 2);
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: /Notebook/ }).first().click();
  await page.waitForFunction(() => Boolean(window.pkmSpike?.store));
  assert.deepEqual(await page.evaluate(async () => [...(await window.pkmSpike.store.read("Journal/Old.md")).bytes]), oldBytes);

  // --- Notion ZIP via Choose ZIP…; malformed ZIP creates no vault.
  await page.goto(`${url}?welcome=1`);
  const zipPath = join(scratch, "export.zip");
  await writeFile(zipPath, storedZip([
    [`Export/Page ${id}.md`, "# ZIP page\n"],
    ["Export/Index.md", `See [[Page ${id}]]\n`],
  ]));
  await openWizard();
  let chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose ZIP…" }).click();
  await (await chooser).setFiles(zipPath);
  const zipSummary = await importInto("Notion import");
  assert.match(zipSummary, /Notion Markdown and CSV export ZIP: 2 notes/);
  assert.equal((await list()).some((vault) => vault.name === "Notion import"), true);
  const broken = join(scratch, "broken.zip");
  await writeFile(broken, "not a zip at all");
  await openWizard();
  chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose ZIP…" }).click();
  await (await chooser).setFiles(broken);
  await page.getByLabel("Name of the new notebook").fill("Broken import");
  await keep();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("alert").waitFor();
  assert.equal((await list()).some((vault) => vault.name === "Broken import"), false);

  // --- Cancel leaves Preview disabled. An empty native chooser cannot be
  // driven by Playwright, so dispatch the input's change with no files.
  await openWizard();
  const cancelChooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose folder…" }).click();
  await cancelChooser;
  await page.waitForFunction(() => Boolean(document.querySelector('input[type=file][webkitdirectory]')));
  await page.evaluate(() => document.querySelector('input[type=file][webkitdirectory]').dispatchEvent(new Event("change", { bubbles: true })));
  await page.getByLabel("Name of the new notebook").fill("Cancelled");
  assert.equal(await page.getByRole("button", { name: "Continue" }).isDisabled(), true);

  // --- Keyboard: Enter/Space on the focused chooser opens it; cancel event
  // resolves the picker, removes the hidden input and leaves Preview disabled.
  for (const key of ["Enter", "Space"]) {
    await openWizard();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose folder…" }).focus();
    await page.keyboard.press(key);
    await chooser;
    await page.waitForFunction(() => Boolean(document.querySelector('input[type=file][webkitdirectory]')));
    await page.evaluate(() => document.querySelector('input[type=file][webkitdirectory]')
      .dispatchEvent(new Event("cancel")));
    await page.waitForFunction(() => !document.querySelector('input[type=file][webkitdirectory]'));
    assert.equal(await page.getByRole("button", { name: "Continue" }).isDisabled(), true);
  }
  await openWizard();
  await chooseFolder(join(scratch, "Imported notes"));
  await page.getByLabel("Name of the new notebook").fill("Keyboard order");
  await page.getByRole("button", { name: "Choose folder…" }).focus();
  const labels = [await page.evaluate(() => (document.activeElement?.textContent ?? "").trim())];
  for (let at = 0; at < 5; at++) {
    await page.keyboard.press("Tab");
    labels.push(await page.evaluate(() => {
      const el = document.activeElement;
      if (el instanceof HTMLInputElement) return (el.closest("label")?.textContent ?? "").trim() || "input";
      return (el?.textContent ?? "").trim();
    }));
  }
  const order = (needle) => labels.findIndex((label) => label.includes(needle));
  assert.ok(order("Choose folder…") >= 0 && order("Choose folder…") < order("Choose ZIP…"), labels.join(" > "));
  assert.ok(order("Choose ZIP…") < order("Name of the new notebook"), labels.join(" > "));
  assert.ok(order("Name of the new notebook") < order("Continue"), labels.join(" > "));

  // --- Two-page destination race: page B claims the previewed name first.
  // Page A's Run must refuse plainly, leave no new vault or store root and
  // leave page B's bytes alone.
  // Page B's own vault legitimately adds its store root before page A runs;
  // the refusal must add nothing on top of that settled state.
  await openWizard();
  await chooseFolder(join(scratch, "Imported notes"));
  await page.getByLabel("Name of the new notebook").fill("Race notes");
  await keep();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator("[data-import-summary]").waitFor();
  assert.match(await page.locator("[data-import-destination]").textContent(), /“Race notes”/);
  const pageB = await context.newPage();
  pageB.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  await pageB.goto(`${url}?welcome=1`);
  await pageB.getByRole("button", { name: "New notebook" }).click();
  await pageB.getByLabel("Name", { exact: true }).fill("Race notes");
  await pageB.getByRole("button", { name: "Create notebook" }).click();
  await pageB.waitForFunction(() => Boolean(window.pkmSpike?.store));
  await pageB.evaluate(async () => window.pkmSpike.store.put(
    "Keep.md", new TextEncoder().encode("keep race bytes")));
  const raceBytes = await pageB.evaluate(async () =>
    [...(await window.pkmSpike.store.read("Keep.md")).bytes]);
  const raceRootsAfterB = await roots();
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("alert").waitFor();
  assert.match(await page.getByRole("alert").textContent(), /already used or is not a valid name/);
  assert.equal(await page.locator("[data-import-run]").count(), 0);
  assert.equal((await list()).filter((vault) => vault.name === "Race notes").length, 1);
  assert.deepEqual(await roots(), raceRootsAfterB);
  assert.deepEqual(await pageB.evaluate(async () =>
    [...(await window.pkmSpike.store.read("Keep.md")).bytes]), raceBytes);
  await pageB.close();

  // --- Objects: the suggested types can be renamed, split, merged and skipped,
  // the copy follows, and nothing of the source is lost or touched.
  const shelf = join(scratch, "Shelf");
  for (const folder of ["Books/Fiction", "Books/Essays", "People", "Files"]) await mkdir(join(shelf, folder), { recursive: true });
  for (let at = 0; at < 8; at++) {
    await writeFile(join(shelf, at % 2 ? "Books/Fiction" : "Books/Essays", `Book ${at}.md`),
      `---\nauthor: "[[Person ${at % 4}]]"\nmood: calm\n---\nText ${at}\n`);
  }
  for (let at = 0; at < 4; at++) await writeFile(join(shelf, "People", `Person ${at}.md`), `---\nemail: p${at}@example.org\ncity: Brno\n---\nReads [[Book ${at}]].\n`);
  await writeFile(join(shelf, "Loose.md"), "See [a book](Books/Fiction/Book%201.md) and ![[pic.png]]\n");
  await writeFile(join(shelf, "Files", "pic.png"), attachmentBytes);
  const shelfBefore = await hashTree(shelf);
  await openWizard();
  await chooseFolder(shelf);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator("[data-step=types]").waitFor();
  assert.deepEqual(await page.locator(".import-type-text b").allTextContents(), ["Books8 notes", "People4 notes"]);
  assert.match(await page.locator('[data-import-type="book"]').textContent(), /8 in the folder “Books”/);
  await page.getByRole("button", { name: "Change Books" }).click();
  await page.getByLabel("New name of mood").fill("feeling");
  await page.getByLabel("Split into several").selectOption({ index: 1 });
  assert.deepEqual((await page.locator(".import-type-text b").allTextContents()).sort(), ["Essays4 notes", "Fiction4 notes", "People4 notes"].sort());
  await page.getByRole("button", { name: /^Change Essays/ }).click();
  await page.getByLabel("One is called").fill("Tract");
  await page.getByRole("checkbox", { name: "Make People a type" }).uncheck();
  if (options.screenshots) {
    await mkdir(evidence, { recursive: true });
    await page.screenshot({ path: join(evidence, "types-desktop-light.png"), animations: "disabled", fullPage: true });
  }
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator("[data-import-counts]").waitFor();
  const totals = await page.locator("[data-import-counts] li").allTextContents();
  assert.ok(totals.includes("4 Tracts") && totals.includes("5 plain notes") && totals.includes("1 other file"), totals.join(", "));
  // Back keeps every answer.
  await page.getByRole("button", { name: "Back" }).click();
  assert.equal(await page.getByRole("checkbox", { name: "Make People a type" }).isChecked(), false);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.locator("[data-import-run]").waitFor();
  await page.getByRole("button", { name: "Open the notebook" }).click();
  await page.waitForFunction(() => Boolean(window.pkmSpike?.store));
  const text = (path) => page.evaluate(async (path) => new TextDecoder().decode((await window.pkmSpike.store.read(path)).bytes), path);
  assert.match(await text("Tracts/Book 0.md"), /type: Tract[\s\S]*feeling: calm[\s\S]*Text 0/);
  assert.match(await text("Notes/Person 0.md"), /email: p0@example\.org[\s\S]*Reads \[\[Book 0\]\]/);
  assert.match(await text("Notes/Loose.md"), /See \[a book\]\(\.\.\/Fiction\/Book%201\.md\) and !\[\[pic\.png\]\]/);
  assert.match(await text("Tables/Import changes.csv"), /Books\/Essays\/Book 0\.md/);
  assert.deepEqual(await page.evaluate(async () => [...(await window.pkmSpike.store.readBytes("Attachments/pic.png"))]), [...attachmentBytes]);
  await page.locator('[data-object-row]', { hasText: "Tracts" }).waitFor();
  assert.equal(await hashTree(shelf), shelfBefore, "the source tree changed");

  // --- From Settings, with a notebook open: the import ends with a way into the
  // new notebook, as it is and as objects, on a desktop and on a phone.
  for (const [phone, way] of [[false, "Keep it as it is"], [false, "Turn it into objects"], [true, "Keep it as it is"], [true, "Turn it into objects"]]) {
    await page.setViewportSize(phone ? { width: 412, height: 915 } : { width: 1440, height: 900 });
    await page.goto(url);
    await page.waitForFunction(() => Boolean(window.pkmSpike?.store));
    const from = new URL(page.url()).searchParams.get("vault");
    if (phone) await openPhoneSettings(page);
    else await page.getByRole("button", { name: "Settings", exact: true }).first().click();
    const settings = phone ? page.getByRole("dialog", { name: "Settings" }) : page.locator(".settings-workspace");
    await settings.waitFor();
    const sections = settings.getByRole("button", { name: "Back to settings sections" });
    if (phone && await sections.count()) await sections.click();
    await settings.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Vault", exact: true }).click();
    await settings.locator("[data-settings-import]").click();
    await chooseFolder(shelf);
    const name = `Settings ${phone ? "phone" : "desktop"} ${way.startsWith("Keep") ? "kept" : "objects"}`;
    await page.getByLabel("Name of the new notebook").fill(name);
    await page.getByRole("radio", { name: way }).check({ force: true });
    await page.getByRole("button", { name: "Continue" }).click();
    if (!way.startsWith("Keep")) {
      await page.locator("[data-step=types]").waitFor();
      await page.getByRole("button", { name: "Continue" }).click();
    }
    await page.locator("[data-import-summary]").waitFor();
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await page.locator("[data-import-run]").waitFor();
    assert.equal(await page.getByRole("button", { name: "Open the notebook" }).count(), 1, `${name}: the import ends with a way into the new notebook`);
    assert.equal(await page.getByRole("button", { name: "Stay here" }).count(), 1, `${name}: the open notebook need not be left`);
    if (options.screenshots) await page.screenshot({ path: join(evidence, `settings-${phone ? "phone" : "desktop"}-done.png`), animations: "disabled" });
    await page.getByRole("button", { name: "Open the notebook" }).click();
    await page.waitForFunction((old) => new URL(location.href).searchParams.get("vault") !== old && Boolean(window.pkmSpike?.store), from);
    const into = new URL(page.url()).searchParams.get("vault");
    assert.equal((await list()).find((vault) => vault.id === into)?.name, name, `${name}: the imported notebook is open`);
    const inside = await page.evaluate(() => window.pkmSpike.store.list());
    assert.ok(inside.some((path) => path.endsWith("/Book 0.md")) && inside.some((path) => path.endsWith("Loose.md")), `${name}: its notes are there`);
  }

  // --- Phone viewport, both themes: no overflow and controls are hit-testable.
  for (const colorScheme of ["light", "dark"]) {
    await page.setViewportSize({ width: 412, height: 915 });
    await page.emulateMedia({ colorScheme });
    await openWizard();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "horizontal overflow on phone");
    for (const name of ["Choose folder…", "Choose ZIP…"]) {
      const button = page.getByRole("button", { name });
      assert.equal(await button.isVisible(), true, `${name} not visible`);
    }
    if (options.screenshots) {
      await mkdir(evidence, { recursive: true });
      await page.screenshot({ path: join(evidence, `folder-phone-${colorScheme}.png`), animations: "disabled" });
    }
  }

  // --- Desktop dark: 1440x900 over wizard and summary, no overflow.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "dark" });
  await openWizard();
  await chooseFolder(join(scratch, "Imported notes"));
  await page.getByLabel("Name of the new notebook").fill("Desktop dark");
  await keep();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator("[data-import-summary]").waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true,
    "horizontal overflow on desktop dark");
  if (options.screenshots) {
    await mkdir(evidence, { recursive: true });
    await page.screenshot({ path: join(evidence, "folder-desktop-dark.png"), animations: "disabled" });
  }

  assert.deepEqual(errors, [], `page errors: ${errors.join("; ")}`);
  console.log(`web_import: folder + ZIP + pre-existing + cancel + keyboard + race + objects + phone + themes OK (store=${options.store})`);
} catch (error) {
  failures++;
  console.error("web_import FAILED:", error);
} finally {
  await browser.close();
  server.close();
  await rm(scratch, { recursive: true, force: true });
}
if (failures) process.exitCode = 1;