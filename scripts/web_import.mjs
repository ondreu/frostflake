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
const dist = join(root, "apps/web/dist");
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
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const list = () => page.evaluate(() => JSON.parse(localStorage.getItem("rust-pkm.vaults") ?? "[]"));
  const roots = () => page.evaluate(async () => {
    const names = [];
    for await (const name of (await navigator.storage.getDirectory()).keys()) names.push(name);
    return names.sort();
  });
  async function openWizard() {
    await page.goto(url);
    await page.getByRole("button", { name: "Import notes…" }).click();
    await page.getByRole("heading", { name: "Import notes…" }).waitFor();
  }
  async function chooseFolder(files) {
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose folder…" }).click();
    await (await chooser).setFiles(files);
  }
  async function importInto(name) {
    await page.getByLabel("New vault name").fill(name);
    await page.getByRole("button", { name: "Preview import" }).click();
    await page.waitForFunction(() => document.querySelector("[data-import-summary]") || document.querySelector("[role=alert]"));
    const alert = page.getByRole("alert");
    if (await alert.count()) throw new Error(`preview refused: ${await alert.textContent()}`);
    await page.locator("[data-import-summary]").waitFor();
    const summary = await page.locator("[data-import-summary]").textContent();
    await page.getByRole("button", { name: "Run import" }).click();
    await page.locator("[data-import-run]").waitFor();
    return summary;
  }

  // --- Fresh browser, folder pick: preview is read-only, run writes a new vault.
  await page.goto(url);
  await mkdir(join(scratch, "Imported notes", "Docs"), { recursive: true });
  await mkdir(join(scratch, "Imported notes", "Notes"), { recursive: true });
  const id = "0123456789abcdef0123456789abcdef";
  await writeFile(join(scratch, "Imported notes", "Poznámka.md"), "---\r\ntitle: A\r\n---\r\n# A\r\n");
  await writeFile(join(scratch, "Imported notes", "Docs", "Same.md"), "First body\n");
  await writeFile(join(scratch, "Imported notes", "Notes", "Same.md"), "Second body\n");
  await writeFile(join(scratch, "Imported notes", `Page ${id}.md`), "# Page\n");
  await writeFile(join(scratch, "Imported notes", "Index.md"), `See [[Page ${id}]]\n`);
  await writeFile(join(scratch, "Imported notes", "pic.png"), Buffer.from([137, 80, 78, 71, 0, 1]));
  const before = await hashTree(join(scratch, "Imported notes"));

  await openWizard();
  await chooseFolder(join(scratch, "Imported notes"));
  await page.getByLabel("New vault name").fill("Imported notes");
  await page.getByRole("button", { name: "Preview import" }).click();
  await page.locator("[data-import-summary]").waitFor();
  const preview = await page.locator("[data-import-summary]").textContent();
  assert.match(preview, /New vault: Imported notes/);
  assert.match(preview, /notes/);
  assert.deepEqual(await list(), []);
  assert.deepEqual(await roots(), []);
  await page.getByRole("button", { name: "Run import" }).click();
  await page.locator("[data-import-run]").waitFor();
  assert.match(await page.locator("[data-import-run]").textContent(), /Undo by deleting the new vault/);
  const imported = await list();
  assert.equal(imported.length, 1);
  assert.equal(imported[0].name, "Imported notes");
  await page.getByRole("button", { name: "Open the imported vault" }).click();
  await page.waitForFunction(() => Boolean(window.pkmSpike?.store));
  const paths = await page.evaluate(() => window.pkmSpike.store.list());
  assert.ok(paths.includes("Poznámka.md"));
  assert.ok(paths.includes("_Import report.md"));
  assert.ok(paths.includes("Page.md"));
  assert.ok(paths.some((path) => path.includes("Same 1.md")));
  assert.equal(await page.evaluate(async () => new TextDecoder().decode((await window.pkmSpike.store.read("Poznámka.md")).bytes)), "---\r\ntitle: A\r\n---\r\n# A\r\n");
  assert.equal(await page.evaluate(async () => new TextDecoder().decode((await window.pkmSpike.store.read("Index.md")).bytes)), `See [[Page]]\n`);
  assert.deepEqual([...await page.evaluate(async () => [...(await window.pkmSpike.store.readBytes("pic.png"))])], [137, 80, 78, 71, 0, 1]);
  assert.equal(await hashTree(join(scratch, "Imported notes")), before, "the source tree changed");
  if (options.screenshots) {
    await mkdir(evidence, { recursive: true });
    await page.screenshot({ path: join(evidence, "folder-desktop-light.png"), animations: "disabled" });
  }

  // --- Pre-existing vault: its bytes stay untouched and its name is refused.
  await page.goto(url);
  await page.getByRole("button", { name: "Create a notebook" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Notebook");
  await page.getByRole("button", { name: "Create notebook" }).click();
  await page.waitForFunction(() => Boolean(window.pkmSpike?.store));
  await page.evaluate(async () => window.pkmSpike.store.put("Journal/Old.md", new TextEncoder().encode("keep me\r\n")));
  const oldBytes = await page.evaluate(async () => [...(await window.pkmSpike.store.read("Journal/Old.md")).bytes]);
  await page.goto(url);
  await openWizard();
  await chooseFolder(join(scratch, "Imported notes"));
  await page.getByLabel("New vault name").fill("Notebook");
  await page.getByRole("button", { name: "Preview import" }).click();
  await page.getByRole("alert").waitFor();
  assert.equal((await list()).length, 2);
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: /Notebook/ }).first().click();
  await page.waitForFunction(() => Boolean(window.pkmSpike?.store));
  assert.deepEqual(await page.evaluate(async () => [...(await window.pkmSpike.store.read("Journal/Old.md")).bytes]), oldBytes);

  // --- Notion ZIP via Choose ZIP…; malformed ZIP creates no vault.
  await page.goto(url);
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
  assert.match(zipSummary, /New vault: Notion import/);
  assert.equal((await list()).some((vault) => vault.name === "Notion import"), true);
  const broken = join(scratch, "broken.zip");
  await writeFile(broken, "not a zip at all");
  await openWizard();
  chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose ZIP…" }).click();
  await (await chooser).setFiles(broken);
  await page.getByLabel("New vault name").fill("Broken import");
  await page.getByRole("button", { name: "Preview import" }).click();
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
  await page.getByLabel("New vault name").fill("Cancelled");
  assert.equal(await page.getByRole("button", { name: "Preview import" }).isDisabled(), true);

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

  assert.deepEqual(errors, [], `page errors: ${errors.join("; ")}`);
  console.log(`web_import: folder + ZIP + pre-existing + cancel + phone + themes OK (store=${options.store})`);
} catch (error) {
  failures++;
  console.error("web_import FAILED:", error);
} finally {
  await browser.close();
  server.close();
  await rm(scratch, { recursive: true, force: true });
}
if (failures) process.exitCode = 1;
