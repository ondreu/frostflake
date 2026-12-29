#!/usr/bin/env node
// The automatic base's object-type views must show only notes of that type.
// Seeds a synthetic starter vault on the OPFS spike store, opens Bases
// (base === null), clicks the Person, Project and All notes tabs, and checks
// the visible rows change with the view. Run through scripts/run_heavy.sh
// --exclusive --wait after the web build. PROBE_DIST overrides the dist path.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = process.env.PROBE_DIST ?? join(root, "apps/web/dist");
const scratch = await mkdtemp(join(tmpdir(), "type-view-"));
const evidence = process.env.PROBE_EVIDENCE ?? join(scratch, "evidence");
await mkdir(evidence, { recursive: true });
const require = createRequire(join(root, "apps/web/package.json"));
const { chromium } = require("playwright");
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

// A synthetic starter notebook: the shared seed plan by default, or a small
// stand-alone fixture through PROBE_SEED (JSON object of path -> source).
const seed = process.env.PROBE_SEED
  ? JSON.parse(readFileSync(process.env.PROBE_SEED, "utf8"))
  : JSON.parse(readFileSync(join(root, "scripts", "type_view_seed.json"), "utf8"));
// The browser host skips hidden folders and the templates folder.
const visible = Object.keys(seed).filter((path) =>
  !path.split("/").some((part) => part.startsWith(".")) && !path.startsWith("Templates/") && /\.md$/i.test(path));
const PERSON = visible.filter((path) => /^type: Person$/m.test(seed[path]));
const PROJECT = visible.filter((path) => /^type: Project$/m.test(seed[path]));
const ALL = visible;

let activePage = null;
const paths = (page) => page.evaluate(() => window.pkmSpike.store.list());
const rowPaths = (page) => page.evaluate(() =>
  [...document.querySelectorAll("table.bv-table tbody tr[data-path]")].map((row) => row.getAttribute("data-path")));
const tabNames = (page) => page.evaluate(() =>
  [...document.querySelectorAll('[role="tablist"][aria-label="Views"] button[role="tab"]')].map((b) => b.textContent.trim()));
async function waitFor(page, what, fn) {
  try { return await fn(); }
  catch (error) {
    const state = await page.evaluate(() => ({
      status: document.querySelector(".status")?.textContent ?? "",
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
async function assertNoForeignRows(page, view, expected) {
  // Right after a tab switch the table must not show another view's rows.
  // An empty (loading) table is fine; a populated table must already match.
  const rows = (await rowPaths(page)).slice().sort();
  const wanted = expected.slice().sort();
  assert.ok(rows.length === 0 || JSON.stringify(rows) === JSON.stringify(wanted),
    `${view} briefly showed another view's rows: ${JSON.stringify(rows)}; expected ${JSON.stringify(wanted)} or none`);
}
async function clickView(page, name) {
  await page.locator('[role="tablist"][aria-label="Views"] button[role="tab"]', { hasText: name }).first().click();
  await page.locator("table.bv-table").first().waitFor();
}
async function openBases(page) {
  await page.keyboard.press("Control+K");
  const switcher = page.getByRole("dialog", { name: "Go to file" });
  await switcher.getByRole("combobox").fill("/open all notes view");
  await switcher.getByRole("option", { name: /^Open all notes view/ }).click();
  await page.locator("section.base-view").getByRole("tab").first().waitFor();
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
  activePage = page;
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error));
  await seedPage(page);
  await openBases(page);

  await check("automatic base lists an All notes, Person and Project view", async () => {
    const names = await waitFor(page, "view tabs", () => tabNames(page));
    assert.ok(names.includes("All notes"), `no All notes tab: ${JSON.stringify(names)}`);
    assert.ok(names.includes("Person"), `no Person tab: ${JSON.stringify(names)}`);
    assert.ok(names.includes("Project"), `no Project tab: ${JSON.stringify(names)}`);
  });

  await check("All notes shows every note", async () => {
    const names = await tabNames(page);
    const index = names.indexOf("All notes");
    if (index >= 0) await clickView(page, "All notes");
    await page.waitForTimeout(300);
    const rows = await waitFor(page, "all notes rows", () => rowPaths(page));
    assert.deepEqual(rows.slice().sort(), ALL.slice().sort());
  });

  await check("Person view shows only Person notes", async () => {
    await clickView(page, "Person");
    await assertNoForeignRows(page, "Person", PERSON);
    await page.waitForFunction((expected) => {
      const rows = [...document.querySelectorAll("table.bv-table tbody tr[data-path]")].map((r) => r.getAttribute("data-path")).sort();
      return JSON.stringify(rows) === JSON.stringify(expected);
    }, PERSON.slice().sort(), { timeout: 1500 }).catch(() => {});
    const rows = await waitFor(page, "person rows", () => rowPaths(page));
    assert.deepEqual(rows.slice().sort(), PERSON.slice().sort());
    const columns = await page.evaluate(() =>
      [...document.querySelectorAll("table.bv-table thead th[data-column]")].map((th) => th.dataset.column));
    assert.ok(columns.length > 0, "Person view has no columns");
    assert.ok(!columns.includes("note.status"), "Person view should not use Project-only columns");
  });

  await check("Project view shows only Project notes", async () => {
    await clickView(page, "Project");
    await assertNoForeignRows(page, "Project", PROJECT);
    await page.waitForFunction((expected) => {
      const rows = [...document.querySelectorAll("table.bv-table tbody tr[data-path]")].map((r) => r.getAttribute("data-path")).sort();
      return JSON.stringify(rows) === JSON.stringify(expected);
    }, PROJECT.slice().sort(), { timeout: 1500 }).catch(() => {});
    const rows = await waitFor(page, "project rows", () => rowPaths(page));
    assert.deepEqual(rows.slice().sort(), PROJECT.slice().sort());
    const columns = await page.evaluate(() =>
      [...document.querySelectorAll("table.bv-table thead th[data-column]")].map((th) => th.dataset.column));
    assert.ok(columns.includes("note.status"), "Project view should show its status column");
  });

  await check("All notes again shows every note", async () => {
    await clickView(page, "All notes");
    await assertNoForeignRows(page, "All notes", ALL);
    await page.waitForFunction((expected) => {
      const rows = [...document.querySelectorAll("table.bv-table tbody tr[data-path]")].map((r) => r.getAttribute("data-path")).sort();
      return JSON.stringify(rows) === JSON.stringify(expected);
    }, ALL.slice().sort(), { timeout: 1500 }).catch(() => {});
    const rows = await waitFor(page, "all notes rows again", () => rowPaths(page));
    assert.deepEqual(rows.slice().sort(), ALL.slice().sort());
  });

  assert.deepEqual(errors, [], `page errors: ${errors.join("; ")}`);
} catch (error) {
  failures.push(`harness: ${error.message ?? error}`);
  console.error(`FAIL harness: ${error.message ?? error}`);
} finally {
  await browser.close().catch(() => {});
  await new Promise((done) => server.close(done));
  await rm(scratch, { recursive: true, force: true }).catch(() => {});
}

if (failures.length) {
  console.error(`TYPE VIEW PROBE FAILED (${failures.length})`);
  process.exit(1);
}
console.log("TYPE VIEW PROBE PASSED");
