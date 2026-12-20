#!/usr/bin/env node
// New base on a synthetic OPFS vault: the Bases screen button and the
// Explorer + New menu both write a core-readable .base file, open it in
// rename mode, keep other notes byte-identical, and survive a reload.
// Run through scripts/run_heavy.sh --exclusive --wait after `web build`.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
const evidence = join(root, "test-results", "new-base");
await mkdir(evidence, { recursive: true });
const require = createRequire(join(root, "apps/web/package.json"));
const { chromium } = require("playwright");
const scratch = await mkdtemp(join(tmpdir(), "new-base-"));
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;
const browser = await chromium.launch({ headless: true });
const failures = [];

const seed = {
  "Keep.md": "# Keep\r\nLine one.\r\nLine two.\r\n",
  "Projects/Plan.md": "# Plan\r\nSee [[Keep]].\r\n",
  "Inbox/Note.md": "# Note\r\nBody.\r\n",
};
let activePage = null;
const bytes = async (page, path) => {
  activePage = page;
  const found = await page.evaluate(async (at) => {
    const value = await window.pkmSpike.store.readBytes(at);
    return value ? Array.from(value) : null;
  }, path);
  assert.ok(found, `${path} is missing from the store: ${JSON.stringify(await paths(page))}`);
  return found;
};
const text = async (page, path) => Buffer.from(await bytes(page, path)).toString("utf8");
const paths = (page) => page.evaluate(() => window.pkmSpike.store.list());
const waitForPath = async (page, path) => {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const ready = await page.evaluate(async (wanted) => {
      const value = await window.pkmSpike.store.readBytes(wanted);
      return value !== null && value.length > 0;
    }, path);
    if (ready) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`timed out waiting for stored ${path}; store=${JSON.stringify(await paths(page))}`);
};
/** A create's real path, read from the store: the name may be numbered. */
const waitForNewBase = async (page, before, folder = "") => {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const added = (await paths(page)).filter((path) => !before.includes(path)
      && path.endsWith(".base") && (!folder || path.startsWith(`${folder}/`)));
    for (const path of added) {
      const ready = await page.evaluate(async (wanted) =>
        (await window.pkmSpike.store.readBytes(wanted)) !== null, path);
      if (ready) return path;
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`no new base in ${folder || "root"}; store=${JSON.stringify(await paths(page))}`);
};
async function waitFor(page, what, fn) {
  try { return await fn(); }
  catch (error) {
    const state = await page.evaluate(() => ({
      status: document.querySelector(".status")?.textContent ?? "",
      rename: document.querySelector("[data-rename-status]")?.textContent ?? "",
      body: document.body.innerText.slice(-400),
    })).catch(() => ({}));
    throw new Error(`${what}: ${error.message ?? error}; app=${JSON.stringify(state)}`, { cause: error });
  }
}
async function check(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); }
  catch (error) {
    const store = activePage ? await activePage.evaluate(async () => ({
      kind: window.pkmSpike.store.kind,
      paths: await window.pkmSpike.store.list(),
    })).catch(() => null) : null;
    const detail = store ? `; store=${JSON.stringify(store)}` : "";
    failures.push(`${name}: ${error.message ?? error}${detail}`);
    console.error(`FAIL ${name}: ${error.message ?? error}${detail}`);
  }
}
async function openBases(page) {
  // pkmSpike is published during render, before the editor's shortcut effect
  // attaches; wait for a durable shell control after every reload.
  await page.locator('nav[aria-label="Files"]').waitFor();
  await page.keyboard.press("Control+K");
  const switcher = page.getByRole("dialog", { name: "Go to file" });
  await switcher.getByRole("combobox").fill("/open all notes view");
  await switcher.getByRole("option", { name: /^Open all notes view/ }).click();
  await page.locator("section.base-view").waitFor();
}
async function seedPage(page) {
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
  await page.evaluate(async (files) => {
    await Promise.all(Object.entries(files).map(([path, source]) =>
      window.pkmSpike.store.put(path, new TextEncoder().encode(source))));
  }, seed);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
  await page.locator('nav[aria-label="Files"]').waitFor();
}

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error));
  await seedPage(page);
  const noteBefore = await bytes(page, "Keep.md");
  const planBefore = await bytes(page, "Projects/Plan.md");

  await check("Bases screen and Explorer + New both offer New base", async () => {
    await openBases(page);
    const button = page.locator("[data-new-base]");
    await button.waitFor();
    assert.equal(await button.getAttribute("aria-label"), "New base");
    assert.equal(await button.isVisible(), true);
    await page.locator("[data-explorer-new]").click();
    const entry = page.locator('.explorer-new-menu [data-command="newBase"]');
    await entry.waitFor();
    assert.equal(await entry.isEnabled(), true);
    assert.match(await entry.innerText(), /New base/);
    await page.screenshot({ path: join(evidence, "desktop-light-new-base.png"), animations: "disabled" });
    await page.keyboard.press("Escape");
  });

  let firstBase;
  let folderBase;
  await check("+ New creates a core-readable base in the vault root and opens it for rename", async () => {
    await page.locator("[data-explorer-new]").click();
    await page.locator('[data-command="newBase"]').click();
    await waitForPath(page, "New base.base");
    firstBase = await text(page, "New base.base");
    assert.match(firstBase, /views:\r?\n\s*- type: table/m, "the host writes the core's base source");
    assert.match(firstBase, /filters:\r?\n\s*- .*file\.ext/m, "the core's automatic view filter is preserved");
    await waitFor(page, "the new base view", () => page.waitForFunction(() =>
      document.querySelector(".base-title")?.textContent === "New base"));
    const input = page.locator("[data-explorer-inline]");
    await waitFor(page, "the rename row", () => input.waitFor());
    assert.equal(await input.inputValue(), "New base");
    const parsed = await page.evaluate(() => window.pkmSpike.host.queryBase("New base.base", 0));
    assert.ok(parsed.views.length > 0, "the core parses the new file as a base");
    assert.ok(parsed.total >= 3, `the empty base lists the vault's notes (got ${parsed.total})`);
    assert.ok(parsed.columns.some((column) => column.id === "file.name"));
  });

  await check("the placeholder name renames to a chosen name without changing bytes", async () => {
    const input = page.locator("[data-explorer-inline]");
    await input.fill("My Base");
    await input.press("Enter");
    await waitForPath(page, "My Base.base");
    assert.equal(await page.evaluate(async () =>
      (await window.pkmSpike.store.readBytes("New base.base")) === null), true, "the placeholder is gone");
    assert.equal(await text(page, "My Base.base"), firstBase);
  });

  await check("the Bases screen button creates another base, and a selected folder gets its own", async () => {
    await openBases(page);
    await page.locator("[data-new-base]").click();
    await waitForPath(page, "New base.base");
    const input = page.locator("[data-explorer-inline]");
    await waitFor(page, "the second rename row", () => input.waitFor());
    assert.equal(await input.inputValue(), "New base");
    await input.press("Escape");
    const beforeFolder = await paths(page);
    await page.locator('[data-explorer-folder="Projects"]').click();
    await page.locator("[data-explorer-new]").click();
    await page.locator('[data-command="newBase"]').click();
    folderBase = await waitForNewBase(page, beforeFolder, "Projects");
    assert.match(folderBase, /^Projects\/New base( \d+)?\.base$/, "the placeholder is numbered vault-wide");
    assert.equal(await text(page, folderBase), firstBase);
    const folderInput = page.locator("[data-explorer-inline]");
    await waitFor(page, "the folder rename row", () => folderInput.waitFor());
    assert.equal(await folderInput.inputValue(), folderBase.slice(folderBase.lastIndexOf("/") + 1).replace(/\.base$/i, ""));
    await folderInput.press("Escape");
  });

  await check("reload keeps every base, other notes stay byte-identical, and the name stays unique", async () => {
    const before = {
      root: await bytes(page, "New base.base"),
      folder: await bytes(page, folderBase),
      mine: await bytes(page, "My Base.base"),
      all: await paths(page),
    };
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
    await openBases(page);
    const after = await paths(page);
    for (const path of ["New base.base", folderBase, "My Base.base", "Keep.md", "Projects/Plan.md", "Inbox/Note.md"]) {
      assert.ok(after.includes(path), `${path} survived the reload`);
    }
    assert.deepEqual(await bytes(page, "New base.base"), before.root);
    assert.deepEqual(await bytes(page, folderBase), before.folder);
    assert.deepEqual(await bytes(page, "My Base.base"), before.mine);
    assert.deepEqual(await bytes(page, "Keep.md"), noteBefore);
    assert.deepEqual(await bytes(page, "Projects/Plan.md"), planBefore);
    assert.deepEqual(after.filter((path) => before.all.includes(path)).sort(), before.all.slice().sort());
    for (const path of ["New base.base", folderBase, "My Base.base"]) {
      const parsed = await page.evaluate((wanted) => window.pkmSpike.host.queryBase(wanted, 0), path);
      assert.ok(parsed.views.length > 0, `${path} still parses as a base`);
    }
    const beforeUnique = await paths(page);
    await page.locator("[data-new-base]").click();
    const unique = await waitForNewBase(page, beforeUnique, "");
    assert.match(unique, /^New base( \d+)?\.base$/, "a new placeholder avoids every vault name and stays in the root");
    assert.ok(!unique.includes("/"), "the automatic base creates in the vault root");
    assert.equal(await text(page, unique), firstBase);
    await page.locator("[data-explorer-inline]").press("Escape");
  });

  await check("dark desktop keeps both entries visible", async () => {
    await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
      localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, mode: "dark" }));
    });
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
    await openBases(page);
    const button = page.locator("[data-new-base]");
    await button.waitFor();
    assert.equal(await button.isVisible(), true);
    await page.locator("[data-explorer-new]").click();
    assert.equal(await page.locator('[data-command="newBase"]').isVisible(), true);
    await page.screenshot({ path: join(evidence, "desktop-dark-new-base.png"), animations: "disabled" });
    await page.keyboard.press("Escape");
  });

  await check("phone width keeps the New base entry reachable above the dock", async () => {
    await page.setViewportSize({ width: 412, height: 915 });
    await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
    await page.locator("[data-explorer-new]").waitFor();
    await page.locator("[data-explorer-new]").click();
    const entry = page.locator('[data-command="newBase"]');
    await entry.waitFor();
    assert.equal(await entry.isVisible(), true);
    const [box, dock] = [await entry.boundingBox(), await page.locator(".phone-dock").boundingBox()];
    assert.ok(box && dock && box.y + box.height <= dock.y + 2,
      `New base entry is hidden by the phone dock: ${JSON.stringify({ box, dock })}`);
    await page.screenshot({ path: join(evidence, "phone-dark-new-base.png"), animations: "disabled" });
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
      localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, mode: "light" }));
    });
  });

  assert.deepEqual(errors, [], `page errors: ${errors.map(String).join("; ")}`);
  console.log(JSON.stringify({ passed: failures.length === 0, failures, evidence }));
  if (failures.length) process.exitCode = 1;
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
  await rm(scratch, { recursive: true, force: true });
}
