#!/usr/bin/env node
// Startup and notebook-creation timing on the production bundle, served with
// the app's production headers and brotli. Uses performance marks/entries and
// observable DOM state, not estimates.
//
//   node scripts/web_startup_perf.mjs [--out=FILE] [--budget] [--shots=DIR]
//     [--runs=N] [--only=load|create] [--vault=empty|500|5000]
//     [--net=fast|slow4g] [--cpu=1|4] [--cache=cold|warm]
//
// --budget asserts generous CI budgets and exits 1 when they fail.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    out: { type: "string", default: "" }, budget: { type: "boolean", default: false },
    shots: { type: "string", default: "" }, runs: { type: "string", default: "1" },
    only: { type: "string", default: "all" }, vault: { type: "string", default: "all" },
    net: { type: "string", default: "all" }, cpu: { type: "string", default: "all" },
    cache: { type: "string", default: "all" }, dist: { type: "string", default: "" },
  },
});
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(options.dist || join(root, "apps/web/dist"));
assert.ok((await stat(join(dist, "index.html")).catch(() => null))?.isFile(), `no built app in ${dist}`);

const types = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png",
  ".json": "application/json", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2",
};
const compressed = new Map();
const server = createServer(async (request, response) => {
  const url = new URL(request.url, "http://localhost");
  const route = url.pathname;
  if (route === "/__seed") {
    const id = url.searchParams.get("id") ?? "";
    const count = Number(url.searchParams.get("count") ?? "0");
    const store = url.searchParams.get("store") ?? "opfs";
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    response.end(`<!doctype html><html data-count="${count}" data-id="${id}"><meta charset="utf-8"><title>seed</title>` +
      `<body data-store="${store}"><script src="/__seed.js"></script></body></html>`);
    return;
  }
  if (route === "/__seed.js") {
    response.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" });
    response.end(String.raw`(async () => {
  const count = Number(document.documentElement.dataset.count), id = document.documentElement.dataset.id;
  const store = document.body.dataset.store || "opfs";
  const name = "notes-" + id;
  const noteText = (i) => "# Note " + String(i).padStart(5, "0") + "\n\nSynthetic fixture note " + i + " for startup timing.\n";
  const notePath = (i) => "Note " + String(i).padStart(5, "0") + ".md";
  const registry = (kind) => [{ id, name: "Measured vault", kind: "app", writable: true,
    last_opened: Math.floor(Date.now() / 1000), location: name, store: kind,
    profile: { preset: "folders", nesting: 1, structure: 2 } }];
  try {
    if (count > 0 && store === "indexeddb") {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = () => request.result.createObjectStore("notes");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction("notes", "readwrite");
        const notes = tx.objectStore("notes");
        for (let i = 0; i < count; i += 1) notes.put(new TextEncoder().encode(noteText(i)).buffer, notePath(i));
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      db.close();
      localStorage.setItem("rust-pkm.vaults", JSON.stringify(registry("indexeddb")));
    } else if (count > 0) {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(name, { create: true });
      const writeOne = async (i) => {
        const handle = await dir.getFileHandle(notePath(i), { create: true });
        const write = await handle.createWritable();
        await write.write(noteText(i));
        await write.close();
      };
      for (let base = 0; base < count; base += 50) {
        await Promise.all(Array.from({ length: Math.min(50, count - base) }, (_, offset) => writeOne(base + offset)));
        window.__seedProgress = Math.min(count, base + 50);
      }
      localStorage.setItem("rust-pkm.vaults", JSON.stringify(registry("opfs")));
    }
    window.__seedDone = true;
  } catch (error) { window.__seedError = String(error); }
})();`);
    return;
  }
  const path = join(dist, route === "/" ? "index.html" : route.replace(/^\//, ""));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) {
    response.writeHead(404).end();
    return;
  }
  const ext = extname(path);
  const immutable = /^[a-zA-Z0-9_-]+-[a-zA-Z0-9_-]{8,}\./.test(path.split("/").pop());
  const headers = {
    "content-type": types[ext] ?? "application/octet-stream",
    "cache-control": route === "/index.html" || route === "/" ? "no-cache" : immutable ? "public, max-age=31536000, immutable" : "public, max-age=3600",
    "Content-Security-Policy": "frame-ancestors 'none'",
    "cross-origin-opener-policy": "same-origin",
    "x-content-type-options": "nosniff",
  };
  if (/\.(js|css|wasm|html|json|svg|webmanifest|woff2)$/.test(path)) {
    if (!compressed.has(path)) compressed.set(path, brotliCompressSync(await (await import("node:fs/promises")).readFile(path), {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 },
    }));
    headers["content-encoding"] = "br";
    headers.vary = "Accept-Encoding";
    const body = compressed.get(path);
    headers["content-length"] = String(body.length);
    response.writeHead(200, headers).end(body);
    return;
  }
  const body = await (await import("node:fs/promises")).readFile(path);
  headers["content-length"] = String(body.length);
  response.writeHead(200, headers).end(body);
  void createReadStream;
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://localhost:${server.address().port}/`;

const NETWORKS = {
  fast: { offline: false, latency: 5, downloadThroughput: 100 * 1024 * 1024 / 8, uploadThroughput: 20 * 1024 * 1024 / 8 },
  slow4g: { offline: false, latency: 150, downloadThroughput: 1.6 * 1024 * 1024 / 8, uploadThroughput: 750 * 1024 / 8 },
};
const pick = (name, all) => options[name] === "all" ? all : [options[name]];
const vaults = pick("vault", ["empty", "500", "idb5000"]);
const nets = pick("net", ["fast", "slow4g"]);
const cpus = pick("cpu", [1, 4]).map(Number);
const caches = pick("cache", ["cold", "warm"]);
const runs = Math.max(1, Number(options.runs));

const probeScript = `(() => {
  const p = { paints: {}, hits: {}, resources: [], longtasks: 0, createClickedAt: Number(sessionStorage.getItem('ff:createClickedAt') || 0) };
  window.__ffProbe = p;
  try {
    new PerformanceObserver((list) => { for (const e of list.getEntries()) p.paints[e.name] = e.startTime; })
      .observe({ type: 'paint', buffered: true });
    new PerformanceObserver((list) => { for (const e of list.getEntries()) {
      if (/pkm_web\\.wasm|\\.js$|\\.css$/.test(e.name)) p.resources.push([e.name.split('/').pop(), Math.round(e.startTime), Math.round(e.duration), e.encodedBodySize, e.decodedBodySize]);
    } }).observe({ type: 'resource', buffered: true });
    new PerformanceObserver((list) => { p.longtasks += list.getEntries().length; }).observe({ type: 'longtask', buffered: true });
  } catch {}
  const targets = {
    shell: '[data-boot-shell]',
    welcome: 'button[aria-label^="New notebook"]',
    form: '#create-heading',
    progress: '[data-create-stage="creating"], [data-create-stage="starters"], [data-create-stage="ready"]',
    // Load fixtures have root notes. A new object notebook's starter notes
    // are inside collapsed type folders, so its Notes row is the ready signal.
    // A Welcome-created object notebook has no Files tree: its first Objects row is.
    explorer: 'nav[aria-label="Files"] button[title$=".md"], nav[aria-label="Files"] button[data-explorer-folder="Notes"], nav[data-objects-panel] button[data-object-row]',
    editor: '.doc-scroll',
    failure: '[role="alert"]',
  };
  const scan = () => {
    for (const [key, selector] of Object.entries(targets)) {
      if (p.hits[key] === undefined && document.querySelector(selector)) p.hits[key] = { ms: Math.round(performance.now()), at: Date.now(), text: (document.querySelector(selector).textContent || '').trim().slice(0, 80) };
    }
  };
  new MutationObserver(scan).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  document.addEventListener('DOMContentLoaded', scan);
  setInterval(scan, 20);
})();`;

let cdp;
const profile = join(root, ".perf-profile");
const browser = await playwright.chromium.launchPersistentContext(profile, {
  viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", serviceWorkers: "allow",
});
const results = [];
const consoleRows = [];
try {
  await browser.addInitScript(probeScript);
  const page = browser.pages()[0] ?? await browser.newPage();
  page.on("pageerror", (error) => console.error("pageerror:", error.message.slice(0, 200)));
  cdp = await browser.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Page.enable");

  const seeded = new Set();
  async function seed(vaultName) {
    const count = vaultName === "empty" ? 0 : Number(vaultName.replace("idb", ""));
    const id = "a".repeat(32);
    if (seeded.has(count)) return id;
    const store = vaultName.startsWith("idb") ? "indexeddb" : "opfs";
    // The app's service worker answers every navigation with the cached
    // shell; unregister it so the seed page is really served from disk.
    await cdp.send("ServiceWorker.enable").catch(() => {});
    await cdp.send("ServiceWorker.unregister", { scopeURL: base }).catch(() => {});
    await cdp.send("Network.setBypassServiceWorker", { bypass: true }).catch(() => {});
    console.log(`seeding ${vaultName} (${store})`);
    await page.goto(`${base}__seed?id=${id}&count=${count}&store=${store}`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__seedDone || window.__seedError, null, { timeout: 300000 });
    const error = await page.evaluate(() => window.__seedError ?? null);
    await cdp.send("Network.setBypassServiceWorker", { bypass: false }).catch(() => {});
    assert.ok(!error, `fixture failed: ${error}`);
    seeded.add(count);
    return id;
  }

  async function measureLoad(vaultName, net, cpu, cache) {
    await seed(vaultName);
    const id = "a".repeat(32);
    let row;
    for (let run = 0; run < runs; run += 1) {
      await cdp.send("Network.emulateNetworkConditions", NETWORKS[net]);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
      if (cache === "cold") await cdp.send("Network.clearBrowserCache");
      const target = `${base}?vault=${id}`;
      await page.goto(target, { waitUntil: "domcontentloaded", timeout: 90000 });
      if (options.shots && run === 0 && net === "fast" && cpu === 1) {
        await mkdir(options.shots, { recursive: true });
        await page.screenshot({ path: join(options.shots, `boot-${vaultName}-1440x900.png`) });
      }
      const ready = vaultName === "empty" ? "welcome" : "explorer";
      await page.waitForFunction((key) => window.__ffProbe?.hits?.[key], ready, { timeout: 90000 });
      // The first Explorer listing can mount a frame after the file button.
      await page.waitForTimeout(150);
      const data = await page.evaluate(() => window.__ffProbe);
      row = {
        scenario: "load", vault: vaultName, net, cpu, cache, run,
        fcp: data.paints["first-contentful-paint"] ?? null,
        fp: data.paints["first-paint"] ?? null,
        shell: data.hits.shell?.ms ?? null,
        welcome: data.hits.welcome?.ms ?? null,
        explorer: data.hits.explorer?.ms ?? null,
        editor: data.hits.editor?.ms ?? null,
        wasm: data.resources.filter((r) => r[0].includes("wasm")).map((r) => ({ name: r[0], start: r[1], duration: r[2] })),
        js: data.resources.filter((r) => r[0].endsWith(".js")).sort((a, b) => b[3] - a[3]).slice(0, 4).map((r) => ({ name: r[0], start: r[1], duration: r[2], encoded: r[3] })),
        longtasks: data.longtasks,
      };
      results.push(row);
      console.log(`load ${vaultName.padEnd(5)} ${net.padEnd(6)} ${cpu}x ${cache.padEnd(4)} fp=${row.fp} fcp=${row.fcp} shell=${row.shell} welcome=${row.welcome} explorer=${row.explorer} wasm=${row.wasm.map((w) => w.duration).join(",")} longtasks=${row.longtasks}`);
      if (options.shots && net === "fast" && cpu === 1 && cache === "warm" && run === 0) {
        await mkdir(options.shots, { recursive: true });
        for (const mode of ["light", "dark"]) {
          await page.evaluate((theme) => {
            const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
            localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, mode: theme }));
          }, mode);
          await page.reload({ waitUntil: "domcontentloaded" });
          await page.waitForFunction((key) => window.__ffProbe?.hits?.[key], ready, { timeout: 90000 });
          await page.waitForTimeout(150);
          await page.screenshot({ path: join(options.shots, `load-${vaultName}-${mode}-1440x900.png`) });
          await page.setViewportSize({ width: 412, height: 915 });
          await page.waitForTimeout(200);
          await page.screenshot({ path: join(options.shots, `load-${vaultName}-${mode}-412x915.png`) });
          await page.setViewportSize({ width: 1440, height: 900 });
        }
      }
    }
  }

  async function measureCreate(net, cpu) {
    await seed("empty");
    await cdp.send("Network.emulateNetworkConditions", NETWORKS[net]);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
    await page.goto(`${base}?welcome=1`, { waitUntil: "domcontentloaded", timeout: 90000 });
    await page.waitForFunction(() => window.__ffProbe?.hits?.welcome, null, { timeout: 90000 });
    await page.getByRole("button", { name: "New notebook" }).click();
    await page.getByLabel("Name").fill(`Perf ${Date.now() % 100000}`);
    await page.getByRole("button", { name: "Create notebook" }).waitFor({ state: "visible", timeout: 30000 });
    assert.equal(await page.getByRole("button", { name: "Create notebook" }).isEnabled(), true);
    await page.evaluate(() => {
      const clickedAt = Date.now();
      sessionStorage.setItem("ff:createClickedAt", String(clickedAt));
      // The fixed flow stays in one document; a full reload reads the
      // sessionStorage value in the init script instead.
      if (window.__ffProbe) window.__ffProbe.createClickedAt = clickedAt;
      document.querySelector("form.welcome-card button[type=submit]").click();
    });
    await page.waitForFunction(() => location.search.includes("vault=") && window.__ffProbe?.hits?.explorer,
      null, { timeout: 120000 });
    const data = await page.evaluate(() => window.__ffProbe);
    const clicked = data.createClickedAt;
    const row = {
      scenario: "create", net, cpu,
      form: data.hits.form?.ms ?? null,
      progressMs: data.hits.progress ? data.hits.progress.at - clicked : null,
      progressText: data.hits.progress?.text ?? null,
      usableMs: data.hits.explorer ? data.hits.explorer.at - clicked : null,
      explorer: data.hits.explorer?.ms ?? null,
      progressMarks: await page.evaluate(() => performance.getEntriesByType("mark").filter((m) => m.name.startsWith("ff:")).map((m) => [m.name, Math.round(m.startTime)])),
    };
    results.push(row);
    console.log(`create ${net.padEnd(6)} ${cpu}x progress=${row.progressMs} (${row.progressText ?? "none"}) usable=${row.usableMs} marks=${JSON.stringify(row.progressMarks)}`);
  }

  if (options.only !== "create") {
    for (const vaultName of vaults) for (const net of nets) for (const cpu of cpus) for (const cache of caches) {
      await measureLoad(vaultName, net, cpu, cache);
    }
  }
  if (options.only !== "load") {
    for (const net of nets) for (const cpu of cpus) await measureCreate(net, cpu);
  }
} finally {
  await cdp.detach?.().catch(() => {});
  await browser.close();
  await rm(profile, { recursive: true, force: true });
  server.close();
}

if (options.out) {
  await mkdir(dirname(options.out), { recursive: true });
  await writeFile(options.out, JSON.stringify(results, null, 2) + "\n");
  console.log(`wrote ${results.length} rows to ${options.out}`);
}
if (options.budget) {
  // Generous CI budgets: fast network, 1x CPU, empty vault. Each invocation
  // checks only the scenarios it was asked to run.
  if (options.only !== "create") {
    const fast = results.filter((r) => r.scenario === "load" && r.net === "fast" && r.cpu === 1 && r.vault === "empty");
    assert.ok(fast.length, "no fast/1x empty-vault load sample");
    for (const row of fast) {
      assert.ok(row.shell !== null && row.shell < 1500, `static shell ${row.shell}ms missing or >= 1500ms`);
      const paint = row.shell ?? row.fcp;
      assert.ok(paint !== null && paint < 1500, `first paint ${paint}ms >= 1500ms`);
    }
  }
  if (options.only !== "load") {
    const creates = results.filter((r) => r.scenario === "create" && r.net === "fast" && r.cpu === 1);
    assert.ok(creates.length, "no fast/1x create sample");
    for (const row of creates) {
      assert.ok(row.progressMs !== null && row.progressMs >= 0 && row.progressMs < 300, `create progress ${row.progressMs}ms missing or >= 300ms`);
      assert.ok(row.usableMs !== null && row.usableMs < 12000, `usable notebook ${row.usableMs}ms >= 12000ms`);
    }
  }
  console.log("web startup budgets: OK");
}