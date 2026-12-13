#!/usr/bin/env node
// Loops the exact context-panel resize sequence from web_shell.mjs checkDesktop.
// The harness ordering is identical in both modes; --mode only labels which
// app build is under test (old = origin/main, fixed = patched app).
//
//   node scripts/web_shell_checkdesktop_loop.mjs [--runs 50] [--store opfs|indexeddb]
//     [--browser chromium] [--throttle 6] [--timeout 30000] [--mode old|fixed]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  browser: { type: "string", default: "chromium" },
  store: { type: "string", default: "opfs" },
  runs: { type: "string", default: "50" },
  throttle: { type: "string", default: "6" },
  timeout: { type: "string", default: "30000" },
  mode: { type: "string", default: "old" },
} });
const runs = Number(values.runs);
const timeout = Number(values.timeout);
const rate = Number(values.throttle);
assert.ok(runs > 0 && (values.store === "opfs" || values.store === "indexeddb"), "bad options");
assert.ok(values.mode === "old" || values.mode === "fixed", "bad mode");
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const dist = resolve(root, "apps/web/dist");
const temp = await mkdtemp(join(tmpdir(), "snowbox-checkdesktop-loop-"));
const files = [];

async function collect(folder, prefix = "") {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (entry.isDirectory()) await collect(join(folder, entry.name), `${path}/`);
    else files.push([path, Array.from(await readFile(join(folder, entry.name)))]);
  }
}
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  const info = await stat(file).catch(() => null);
  if (!file.startsWith(`${dist}${sep}`) || !info?.isFile()) { response.writeHead(404).end(); return; }
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
  response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await playwright[values.browser].launch();
let passed = 0;
let failed = 0;
try {
  await cp(join(root, "scripts/fixtures/snowbox/vault"), temp, { recursive: true });
  await collect(temp);
  for (let run = 1; run <= runs; run++) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const started = Date.now();
    let error = null;
    try {
      await page.goto(`${url}?store=${values.store}`);
      await page.waitForFunction(() => window.pkmSpike);
      await page.evaluate(async (entries) => {
        for (const [path, bytes] of entries) await window.pkmSpike.store.put(path, Uint8Array.from(bytes));
      }, files);
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike);
      await page.getByRole("navigation", { name: "Files", exact: true }).getByRole("button", { name: "Start here", exact: true }).waitFor();
      await page.getByRole("navigation", { name: "Files", exact: true }).getByRole("button", { name: "Knowledge", exact: true }).click();
      const knowledge = page.getByRole("tab", { name: "Knowledge" });
      await knowledge.waitFor();
      await knowledge.focus();
      const navigation = page.getByRole("navigation", { name: "Vault", exact: true });
      const sidebarResize = page.getByRole("separator", { name: "Resize sidebar" });
      await sidebarResize.focus();
      await sidebarResize.press("ArrowRight");
      assert.equal(await sidebarResize.getAttribute("aria-valuenow"), "280");
      const sidebarBox = await sidebarResize.boundingBox();
      await page.mouse.move(sidebarBox.x + 4, sidebarBox.y + 80);
      await page.mouse.down();
      await page.mouse.move(sidebarBox.x + 24, sidebarBox.y + 80);
      await page.mouse.up();
      assert.equal(await sidebarResize.getAttribute("aria-valuenow"), "300");
      await page.getByRole("button", { name: "Collapse sidebar" }).click();
      assert.equal(await navigation.evaluate((nav) => nav.getBoundingClientRect().width), 64);
      await navigation.locator(".rail-space").click();
      assert.equal(await sidebarResize.getAttribute("aria-valuenow"), "300");
      const ctx = page.getByRole("separator", { name: "Resize context panel" });
      await ctx.press("ArrowLeft");
      await page.waitForFunction(() => document.querySelector('[aria-label="Resize context panel"]')?.getAttribute("aria-valuenow") === "310", null, { timeout });
      assert.equal(await ctx.getAttribute("aria-valuenow"), "310");
    } catch (caught) {
      error = caught;
    }
    if (error) {
      failed++;
      console.log(`FAIL run=${run} mode=${values.mode} store=${values.store} ms=${Date.now() - started} err=${error.message}`);
      console.log(`  debug=${JSON.stringify(await page.evaluate(() => ({
        ctx: document.querySelector('[aria-label="Resize context panel"]')?.getAttribute("aria-valuenow"),
        side: document.querySelector('[aria-label="Resize sidebar"]')?.getAttribute("aria-valuenow"),
        active: document.activeElement?.outerHTML?.slice(0, 200),
        layout: localStorage.getItem("pkm-layout"),
      })).catch((e) => String(e)))} errors=${JSON.stringify(errors)}`);
      await page.close();
      break;
    }
    passed++;
    console.log(`PASS run=${run} mode=${values.mode} store=${values.store} ms=${Date.now() - started}`);
    await page.close();
  }
  console.log(JSON.stringify({ store: values.store, throttle: rate, mode: values.mode, runs, passed, failed }));
  if (failed) process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
  await rm(temp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
