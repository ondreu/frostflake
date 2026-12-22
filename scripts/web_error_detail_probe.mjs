#!/usr/bin/env node
// Long-session reliability: a browser failure is diagnosable and a stale OPFS
// handle is re-acquired. Serves the built app; the Detail scenario patches one
// store read to throw a named DOMException and checks the in-app Details, and
// the Handle scenario swaps the cached root for a handle that rejects with a
// stale-handle name before asking the store to list and read.
//
//   node scripts/web_error_detail_probe.mjs [--only=detail|handle] [--screenshots DIR]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "apps/web/dist");
if (!(await stat(join(dist, "index.html")).catch(() => null))?.isFile()) throw new Error(`no bundle at ${dist}`);
const require = createRequire(join(root, "apps/web/package.json"));
const { chromium } = require("playwright");
const args = process.argv.slice(2);
const only = args.find((arg) => arg.startsWith("--only="))?.slice(7);
const shots = args.find((arg) => arg.startsWith("--screenshots="))?.slice(14) ?? await mkdtemp(join(tmpdir(), "error-detail-"));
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
const note = "Notes/Probe note.md";
const source = "---\ntype: Note\n---\n# Probe note\nBody for the reliability probe.\n";
const browser = await chromium.launch(process.env.PKM_BROWSER_EXECUTABLE ? { executablePath: process.env.PKM_BROWSER_EXECUTABLE } : {});
const failures = [];

async function seeded(context) {
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  await page.goto(`${origin}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
  await page.evaluate(async ({ path, text }) => {
    await window.pkmSpike.store.put(path, new TextEncoder().encode(text));
  }, { path: note, text: source });
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
  await page.waitForFunction(() => document.body?.innerText?.includes("OBJECTS"), null, { timeout: 15_000 }).catch(() => undefined);
  return page;
}

async function handleScenario() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await seeded(context);
    const stale = await page.evaluate(() => {
      const store = window.pkmSpike.store;
      const bad = {
        kind: "directory", name: "stale-root",
        async *entries() { throw new DOMException("invalid", "InvalidStateError"); },
        async getDirectoryHandle() { throw new DOMException("invalid", "InvalidStateError"); },
        async getFileHandle() { throw new DOMException("invalid", "InvalidStateError"); },
      };
      store.root = bad;
      return store.root === bad;
    });
    assert.equal(stale, true);
    const listed = await page.evaluate(async () => window.pkmSpike.store.list());
    assert.ok(listed.includes("Notes/Probe note.md"), `stale root re-acquired for listing (${listed.slice(0, 5)})`);
    const read = await page.evaluate(async (path) => new TextDecoder().decode((await window.pkmSpike.store.read(path)).bytes), note);
    assert.equal(read, source);
    const fresh = await page.evaluate(() => window.pkmSpike.store.root.name);
    assert.notEqual(fresh, "stale-root", "the cached root handle was replaced");
    console.log("PASS handle: a stale OPFS root was re-acquired and the note still read");
  } finally { await context.close(); }
}

async function detailScenario() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await seeded(context);
    await page.evaluate((path) => {
      const store = window.pkmSpike.store;
      const original = store.read.bind(store);
      // Set just before the note is opened: the search reads it too, and must not use the failure up.
      window.__failNext = false;
      store.read = async (at) => {
        if (window.__failNext && at === path) { window.__failNext = false; throw new DOMException("busy", "NotReadableError"); }
        return original(at);
      };
      window.__copied = "";
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { window.__copied = text; } } });
    }, note);
    await page.keyboard.press("Control+k");
    const box = page.getByRole("combobox").last();
    await box.fill("Probe note");
    const option = page.getByRole("option", { name: /Probe note/ }).first();
    await option.click({ trial: true });
    await page.waitForTimeout(500);
    await page.evaluate(() => { window.__failNext = true; });
    await option.click();
    await page.waitForFunction(() => document.body?.innerText?.includes("A browser file is temporarily unavailable"), null, { timeout: 15_000 });
    const notices = (await page.locator('[role="status"]').allTextContents()).join(" | ");
    assert.doesNotMatch(notices, /NotReadableError|at host\./, `plain status shows no browser name: "${notices}"`);
    const details = page.locator("details").filter({ has: page.getByText("Error details", { exact: true }) }).first();
    await details.waitFor({ timeout: 5000 });
    await details.locator("summary").click();
    const text = await details.locator("code").textContent();
    assert.match(text, /NotReadableError/, `detail names the browser error: "${text}"`);
    assert.match(text, /host\.readNote/, `detail names the operation: "${text}"`);
    assert.match(text, /\d+(m \d+s|s)/, `detail shows elapsed session time: "${text}"`);
    await details.getByRole("button", { name: "Copy" }).click();
    assert.equal(await page.evaluate(() => window.__copied), text, "the detail is copyable");
    await page.screenshot({ path: join(shots, "detail-open.png") });
    console.log(`PASS detail: plain sentence plus copyable "${text}"`);
  } finally { await context.close(); }
}

try {
  if (only !== "handle") await detailScenario();
  if (only !== "detail") await handleScenario();
} catch (error) {
  failures.push(String(error?.message ?? error));
  console.error(`FAIL ${error?.stack ?? error}`);
} finally {
  await browser.close();
  server.close();
}
if (failures.length) process.exit(1);
console.log("web error detail probe: OK");
