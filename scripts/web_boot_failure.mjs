#!/usr/bin/env node
// A failed module or WASM load at start must show a readable error with a way
// to try again, never a "Loading Frostflake…" shell that stays forever.
// Runs on the built app (apps/web/dist); blocks requests with Playwright.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
assert.ok((await stat(join(dist, "index.html")).catch(() => null))?.isFile(), `no built app in ${dist}`);
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm",
  ".woff2": "font/woff2", ".svg": "image/svg+xml", ".json": "application/json", ".webmanifest": "application/manifest+json" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
const failures = [];

const cases = [
  { name: "server mode, WASM blocked", path: "/?mode=server", block: (url) => url.pathname.endsWith(".wasm") },
  { name: "local, app module blocked", path: "/", block: (url) => /\/assets\/main-[^/]*\.js$/.test(url.pathname) },
];

try {
  for (const scenario of cases) {
    const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    let blocked = 0;
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (scenario.block(url)) { blocked += 1; return route.abort("failed"); }
      return route.continue();
    });
    try {
      await page.goto(origin + scenario.path);
      const shell = page.locator("#boot-shell");
      await shell.and(page.locator("[data-stage=error]")).waitFor({ state: "visible", timeout: 15000 });
      const label = (await shell.locator("[data-boot-label]").textContent())?.trim() ?? "";
      assert.ok(blocked > 0, "the request to block was never made");
      assert.match(label, /Could not open Frostflake/, `shell label: ${label}`);
      assert.doesNotMatch(label, /Loading/, "the shell still says Loading");
      assert.equal(await shell.getAttribute("role"), "alert");
      const retry = shell.getByRole("button", { name: "Try again" });
      assert.ok(await retry.isVisible(), "no Try again button");
      console.log(`PASS ${scenario.name}: "${label}" with Try again (${blocked} request(s) blocked)`);
    } catch (error) {
      failures.push(`${scenario.name}: ${error.message}`);
      console.log(`FAIL ${scenario.name}: ${error.message}`);
    } finally {
      await context.close();
    }
  }
  // Control: nothing blocked, the shell goes away and no error stage appears.
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  await page.goto(origin + "/");
  await page.locator("#boot-shell").waitFor({ state: "hidden", timeout: 15000 });
  assert.notEqual(await page.locator("#boot-shell").getAttribute("data-stage"), "error");
  console.log("PASS control: the shell hides on a normal start");
  await context.close();
} finally {
  await browser.close();
  server.close();
}
assert.deepEqual(failures, [], "web boot failure probe failed");
console.log("web boot failure: OK");
