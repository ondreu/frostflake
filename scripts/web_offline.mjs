// WEB-07: the built app must reopen offline from a service-worker cache and
// announce a new build without reloading a note behind the user's back.
// Drives Chromium over OPFS and IndexedDB against a static build in dist/.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const require = createRequire(join(root, "apps/web/package.json"));
const { chromium } = require("playwright");
const dist = join(root, "apps/web/dist");
const manifestPath = join(dist, "sw-manifest.json");
const enc = (s) => new TextEncoder().encode(s);
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf" };
const server = createServer(async (request, response) => {
  const path = join(dist, decodeURIComponent(new URL(request.url, "http://localhost").pathname).replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://localhost:${server.address().port}/`;

async function waitForOfflineReady(page) {
  const end = Date.now() + 20000;
  for (;;) {
    const ready = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration?.active || registration.active.state !== "activated") return false;
      const keys = await caches.keys();
      return keys.some((key) => key.startsWith("frostflake-app-") && key !== "frostflake-app-active");
    });
    if (ready) return;
    if (Date.now() > end) throw new Error("the offline shell did not finish installing in time");
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function openNote(page, path) {
  const files = page.locator('nav[aria-label="Files"]');
  const parts = path.split("/");
  for (let d = 1; d < parts.length; d += 1) {
    const folder = files.locator(`button[title="${parts.slice(0, d).join("/")}"]`);
    if ((await folder.getAttribute("aria-expanded")) !== "true") await folder.click();
  }
  await files.locator(`button[title="${path}"]`).click();
  await page.waitForFunction((wanted) => document.querySelector(".note-header")?.dataset.path === wanted
    && document.querySelector("p.status")?.textContent !== "Opening note…", path);
  const selected = page.locator('.editor-options .seg button[aria-pressed="true"]');
  if ((await selected.textContent()) !== "Preview") {
    await page.getByLabel("View options", { exact: true }).click();
    await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Preview" }).click();
  }
  await page.locator(".preview .ProseMirror").waitFor();
}
async function typeAndSave(page, text) {
  await page.locator(".preview .ProseMirror").click();
  await page.keyboard.type(text);
  await page.keyboard.press("Escape");
}
async function stored(page, path) {
  return (await page.evaluate(async (p) => {
    const bytes = (await window.pkmSpike.store.read(p)).bytes;
    return new TextDecoder().decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  }, path));
}
async function untilStored(page, path, want, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    const text = await stored(page, path);
    if (text === want) return text;
    if (Date.now() > end) throw new Error(`${path}: got ${Buffer.from(text).toString("hex")} ${JSON.stringify(text)}, wanted ${Buffer.from(want).toString("hex")} ${JSON.stringify(want)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const originalManifest = await readFile(manifestPath, "utf8").catch(() => null);
const browser = await chromium.launch();
try {
  const swStat = await stat(join(dist, "sw.js")).catch(() => null);
  assert.ok(swStat && swStat.size < 12_000, "a small separate service worker file is missing from the build");
  for (const store of ["opfs", "indexeddb"]) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.errors = [];
    page.on("pageerror", (e) => page.errors.push(String(e)));
    try {
      await page.goto(`${url}?store=${store}`);
      await page.waitForFunction(() => window.pkmSpike, null, { timeout: 20000 });
      // The app must register a worker scoped to the app path on an online load.
      const scope = await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        return registration ? registration.scope : null;
      });
      assert.ok(scope && scope.startsWith(url), `offline service worker not registered (scope=${scope})`);
      assert.ok(originalManifest !== null, "sw-manifest.json missing from the build");
      await waitForOfflineReady(page);

      const path = "Offline note.md";
      await page.evaluate(async ([p, bytes]) => {
        await window.pkmSpike.store.put(p, new Uint8Array(bytes));
      }, [path, Array.from(enc("Offline base.\n"))]);
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike, null, { timeout: 20000 });

      // Go offline and reload: the page itself must come back from the cache.
      await context.setOffline(true);
      await page.reload({ timeout: 20000 });
      await page.waitForFunction(() => window.pkmSpike, null, { timeout: 20000 });
      await openNote(page, path);
      await typeAndSave(page, "offline edit");
      await untilStored(page, path, "Offline base.\n\noffline edit\n");

      // Back online, a changed build is fetched in the background and announced.
      await context.setOffline(false);
      await page.evaluate(() => { window.__offlineProbe = 42; });
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      await writeFile(manifestPath, JSON.stringify({ ...manifest, version: `probe-${Date.now()}` }));
      await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        (registration.active ?? registration.installing)?.postMessage({ type: "FF_CHECK_UPDATE" });
      });
      const reloadButton = page.getByRole("button", { name: "Reload", exact: true });
      await reloadButton.waitFor({ timeout: 20000 });
      await page.getByText(/New version available/).waitFor();
      // No silent reload while a note is open.
      await new Promise((r) => setTimeout(r, 1000));
      assert.equal(await page.evaluate(() => window.__offlineProbe), 42, "the app reloaded itself while a note was open");

      // The cache holds only app files: no vault data, sync traffic or cross-origin responses.
      const cached = await page.evaluate(async () => {
        const out = [];
        for (const name of await caches.keys()) {
          const cache = await caches.open(name);
          for (const request of await cache.keys()) out.push(request.url);
        }
        return out;
      });
      assert.ok(cached.length > 0, "no precached app files");
      const manifestSnapshot = JSON.parse(originalManifest);
      const allowed = new Set([
        ...manifestSnapshot.urls.map((path) => new URL(path, url).href),
        new URL("version", url).href, // the worker's committed-version marker
        new URL("sw-manifest.json", url).href, // the worker's own list of optional app scripts, checked below
      ]);
      for (const cachedUrl of cached) {
        assert.equal(new URL(cachedUrl).origin, new URL(url).origin, `cross-origin request cached: ${cachedUrl}`);
        assert.ok(allowed.has(cachedUrl), `a non-build response was cached: ${cachedUrl}`);
      }
      const optional = await page.evaluate(async (manifest) => {
        const lists = [];
        for (const name of await caches.keys()) {
          const hit = await (await caches.open(name)).match(manifest);
          if (hit) lists.push(...await hit.json());
        }
        return lists;
      }, new URL("sw-manifest.json", url).href);
      const built = new Set(manifestSnapshot.onDemand.map((path) => new URL(path, url).href));
      assert.ok(optional.length > 0 && optional.every((entry) => built.has(entry)),
        `the worker's list names only optional app scripts: ${JSON.stringify(optional)}`);
      // A window nobody has touched yet starts again as the new build by itself, once.
      const release = async () => {
        await page.evaluate(() => { window.__offlineProbe = 43; });
        await writeFile(manifestPath, JSON.stringify({ ...manifest, version: `probe-${Date.now()}` }));
        await page.evaluate(async () => {
          (await navigator.serviceWorker.getRegistration()).active.postMessage({ type: "FF_CHECK_UPDATE" });
        });
      };
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike, null, { timeout: 20000 });
      await release();
      await page.waitForFunction(() => window.__offlineProbe === undefined && window.pkmSpike, null, { timeout: 20000 });
      assert.equal(await page.locator("[data-update-notice]").count(), 0);
      await release();
      await page.getByText(/New version available/).waitFor({ timeout: 20000 });
      assert.equal(await page.evaluate(() => window.__offlineProbe), 43, "a second build in one session waits for the user");
      // Settings → About looks on request, says what it found, and starts the new build.
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike, null, { timeout: 20000 });
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "About", exact: true }).click();
      const updates = page.locator("[data-setting='Updates']");
      const look = updates.getByRole("button", { name: "Check for updates" });
      await look.click();
      await updates.getByText("You have the newest version.").waitFor({ timeout: 20000 });
      await context.setOffline(true);
      await look.click();
      await updates.getByText(/Could not look for a new version/).waitFor({ timeout: 20000 });
      await context.setOffline(false);
      await writeFile(manifestPath, JSON.stringify({ ...manifest, version: `probe-${Date.now()}` }));
      await page.evaluate(() => { window.__offlineProbe = 44; });
      await look.click();
      await updates.getByRole("button", { name: "Reload" }).click({ timeout: 20000 });
      await page.waitForFunction(() => window.__offlineProbe === undefined && window.pkmSpike, null, { timeout: 20000 });
      assert.deepEqual(page.errors, []);
      console.log(`web offline ${store}: offline reload + edit, update by itself and by notice, cache audit passed`);
    } finally {
      if (originalManifest !== null) await writeFile(manifestPath, originalManifest);
      await context.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
console.log("Web offline checks passed.");
