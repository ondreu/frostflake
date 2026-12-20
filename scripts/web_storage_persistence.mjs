#!/usr/bin/env node
// Web storage persistence + journal-loss probe (Firefox by default).
// Opens a fresh browser profile, checks the unpersisted warning on Welcome,
// asserts that creating a notebook asks for persistent storage, and then
// removes the pending journal handle once to prove reads still work.
//
//   node scripts/web_storage_persistence.mjs [--browser=firefox|chromium]
import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "apps/web/dist");
const require = createRequire(join(root, "apps/web/package.json"));
const { chromium, firefox } = require("playwright");
const args = process.argv.slice(2);
const kind = args.find((a) => a.startsWith("--browser="))?.slice(10) ?? "firefox";
const engine = kind === "chromium" ? chromium : firefox;

if (!(await stat(join(dist, "index.html")).catch(() => null))?.isFile()) {
  throw new Error(`no bundle at ${dist}; build apps/web first`);
}
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "Content-Type": types[path.slice(path.lastIndexOf("."))] ?? "application/octet-stream" });
  response.end(await (await import("node:fs/promises")).readFile(path));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
const profile = join(root, ".test-results", `storage-persistence-${kind}-${Date.now()}`);
const context = await engine.launchPersistentContext(profile, { headless: true, viewport: { width: 1440, height: 900 } });
const page = context.pages()[0] || await context.newPage();

try {
  await page.addInitScript(() => {
    window.__persistCalls = 0;
    window.__pendingGone = false;
    const storage = navigator.storage;
    if (storage && typeof storage.persist === "function") {
      const proto = Object.getPrototypeOf(storage);
      const persist = proto.persist;
      proto.persist = function (...args) { window.__persistCalls += 1; return persist.apply(this, args); };
    }
    if (window.FileSystemFileHandle) {
      const getFile = FileSystemFileHandle.prototype.getFile;
      FileSystemFileHandle.prototype.getFile = function (...args) {
        if (this.name === "pending" && !window.__pendingGone) {
          window.__pendingGone = true;
          return Promise.reject(new DOMException("gone", "NotFoundError"));
        }
        return getFile.apply(this, args);
      };
    }
  });
  await page.goto(base, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForFunction(() => document.body.innerText.includes("New notebook"), null, { timeout: 60000 });
  const warning = await page.locator(".welcome-storage-warning").textContent().catch(() => "");
  assert.match(warning ?? "", /may clear|persistent/i, `Welcome must warn on an unpersisted origin, got ${warning}`);
  console.log("PASS welcome: an unpersisted origin carries a plain warning");

  await page.getByRole("button", { name: "New notebook" }).click();
  await page.locator("input").first().fill("Persistence probe");
  await page.getByRole("button", { name: "Create notebook" }).click();
  await page.waitForFunction(() => location.search.includes("vault="), null, { timeout: 90000 });
  await page.waitForFunction(() => document.body.innerText.includes("Objects"), null, { timeout: 60000 });
  const calls = await page.evaluate(() => window.__persistCalls);
  assert.ok(calls >= 1, `creating a notebook must ask for persistent storage (calls=${calls})`);
  console.log(`PASS persist: requested ${calls} time(s)`);

  await page.locator("nav button", { hasText: "Objects" }).first().click();
  await page.waitForTimeout(500);
  await page.locator('[data-object-row="type:Note"]').click();
  await page.waitForTimeout(500);
  await page.locator("button.base-open").first().click();
  await page.waitForTimeout(2000);
  const body = await page.evaluate(() => document.body.innerText);
  assert.doesNotMatch(body, /temporarily unavailable|NotFoundError/, "a missing journal must not fail a note read");
  assert.match(body, /Start here/, "the note still opens with its content");
  const gone = await page.evaluate(() => window.__pendingGone);
  assert.equal(gone, true, "the journal loss must actually have been injected");
  console.log("PASS handle: a vanished pending journal no longer fails a note read");
} finally {
  await context.close();
  const { rm } = await import("node:fs/promises");
  await rm(profile, { recursive: true, force: true });
  server.close();
}
