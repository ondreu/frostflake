#!/usr/bin/env node
// December 20 data-loss regression: app.frostflake.dev served the server-mode
// page /signed-out.html with `Clear-Site-Data: "cache", "cookies", "storage"`,
// and sw-manifest.json listed it, so the service worker's background precache
// wiped the vault list (localStorage) and every notebook (OPFS) about 20 s
// after the page loaded. This drives the real public/sw.js in a real browser
// against a host that sends that header, with a synthetic notebook, and
// checks the notebook survives install and an update check, for a manifest
// built by the real filter and for a manifest that still lists the page.
// A control step navigates to the page and must see the wipe, so a pass is
// not vacuous. Usage: node scripts/web_clear_site_data.mjs [--browser chromium|firefox]
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { inOfflineShell } from "../apps/web/src/offline-shell.ts";

const root = new URL("..", import.meta.url).pathname;
const require = createRequire(join(root, "apps/web/package.json"));
const playwright = require("playwright");
const browserArg = process.argv.indexOf("--browser");
const browserName = browserArg >= 0 ? process.argv[browserArg + 1] : "chromium";

const VAULT_ID = "0123456789abcdef0123456789abcdef";
const LIST = JSON.stringify([{ id: VAULT_ID, name: "Synthetic", kind: "app", writable: true, last_opened: 1, location: `notes-${VAULT_ID}`, store: "opfs" }]);
const files = {
  "index.html": `<!doctype html><meta charset="utf-8"><title>fixture</title><script src="app.js"></script>`,
  "app.js": "/* fixture shell */",
  "icon.svg": "<svg xmlns='http://www.w3.org/2000/svg'/>",
  "signed-out.html": "<!doctype html><title>Session ended</title>",
};
const sw = await readFile(join(root, "apps/web/public/sw.js"), "utf8");
let manifest = null;
const served = [];
const server = createServer((request, response) => {
  const path = new URL(request.url, "http://localhost").pathname.replace(/^\//, "") || "index.html";
  served.push(path);
  const headers = { "cache-control": "no-store" };
  // The live misconfiguration: the session origin's header on the app origin.
  if (path === "signed-out.html") headers["clear-site-data"] = "\"cache\", \"cookies\", \"storage\"";
  if (path === "sw.js") return response.writeHead(200, { ...headers, "content-type": "text/javascript" }).end(sw);
  if (path === "sw-manifest.json") return response.writeHead(200, { ...headers, "content-type": "application/json" }).end(JSON.stringify(manifest));
  if (!(path in files)) return response.writeHead(404, headers).end();
  const type = path.endsWith(".html") ? "text/html" : path.endsWith(".svg") ? "image/svg+xml" : "text/javascript";
  response.writeHead(200, { ...headers, "content-type": type }).end(files[path]);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://localhost:${server.address().port}`;

const browser = await playwright[browserName].launch();
try {
  const context = await browser.newContext();
  const page = await context.newPage();

  const seed = () => page.evaluate(async ({ id, list }) => {
    localStorage.setItem("rust-pkm.vaults", list);
    const root = await navigator.storage.getDirectory();
    const notes = await root.getDirectoryHandle(`notes-${id}`, { create: true });
    const file = await (await notes.getFileHandle("Welcome.md", { create: true })).createWritable();
    await file.write("# Synthetic\n");
    await file.close();
  }, { id: VAULT_ID, list: LIST });
  const state = () => page.evaluate(async (id) => {
    let note = null;
    try {
      const root = await navigator.storage.getDirectory();
      const notes = await root.getDirectoryHandle(`notes-${id}`);
      note = await (await (await notes.getFileHandle("Welcome.md")).getFile()).text();
    } catch { /* gone */ }
    return { list: localStorage.getItem("rust-pkm.vaults"), note };
  }, VAULT_ID);
  const intact = async (when) => {
    const now = await state();
    assert.equal(now.list, LIST, `${when}: the vault list must survive`);
    assert.equal(now.note, "# Synthetic\n", `${when}: the notebook's OPFS files must survive`);
  };
  const installed = (version) => page.waitForFunction(async (wanted) => {
    const registration = await navigator.serviceWorker.getRegistration();
    if (registration?.active?.state !== "activated") return false;
    const marker = await (await caches.open("frostflake-app-active")).match("version");
    return marker ? (await marker.text()) === wanted : false;
  }, version, { timeout: 20_000, polling: 100 });

  // 1. A manifest built by the real filter: install, then reload.
  manifest = { version: "v1", urls: Object.keys(files).filter(inOfflineShell) };
  assert.ok(!manifest.urls.includes("signed-out.html"), "the build filter keeps the signed-out page out");
  await page.goto(`${origin}/index.html`);
  await seed();
  await intact("before the worker");
  await page.evaluate(() => navigator.serviceWorker.register("sw.js", { scope: "./" }));
  await installed("v1");
  await page.waitForTimeout(500);
  await intact("after install with the built manifest");

  // 2. The deployed build's manifest still listed the page: an update check
  // must not fetch it either.
  manifest = { version: "v2", urls: [...manifest.urls, "signed-out.html"] };
  await page.reload();
  await page.evaluate(() => navigator.serviceWorker.controller?.postMessage({ type: "FF_CHECK_UPDATE" }));
  await installed("v2");
  await page.waitForTimeout(500);
  await intact("after an update to a manifest that lists signed-out.html");
  assert.ok(!served.includes("signed-out.html"), "the worker fetched signed-out.html");

  // 3. Control: the header really wipes this origin in this browser. The
  // worker answers navigations with the cached shell, so remove it first.
  await page.evaluate(async () => { for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); });
  await page.goto(`${origin}/signed-out.html`);
  await page.goto(`${origin}/index.html`);
  await page.waitForTimeout(300);
  const wiped = await state();
  assert.equal(wiped.note, null, "control: Clear-Site-Data must wipe OPFS here, or this check proves nothing");
  assert.equal(wiped.list, null, "control: Clear-Site-Data must wipe localStorage here");
  console.log(`web clear-site-data (${browserName}): the worker never fetched signed-out.html; the notebook survived install and update; the control wipe was seen`);
} finally {
  await browser.close();
  server.close();
}
