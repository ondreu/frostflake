#!/usr/bin/env node
// Settings, About: the recorder of movements, as a person uses it who never saw
// it. It records panels, a menu and a scroll, tells how long it still runs, and
// gives a file of times that holds no word, name or path of the vault.
// Synthetic files only.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_movement_recorder_probe.mjs [--shots DIR]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist");
const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
if (shots) await mkdir(shots, { recursive: true });
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({ headless: true });

const SECRETS = ["Marmalade", "Quicksilver", "Zanzibar", "juniper"];
const files = {
  "Zanzibar/Marmalade.md": `---\ncssclasses: juniper\n---\n\n# Quicksilver\n\n<p class="juniper">juniper</p>\n\n${"Quicksilver juniper walks. ".repeat(20).concat("\n\n").repeat(40)}`,
};

for (const [name, mode, options] of [
  ["desktop", "light", { viewport: { width: 1440, height: 900 } }],
  ["phone", "dark", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }],
]) {
  const phone = name === "phone";
  const page = await browser.newPage({ acceptDownloads: true, ...options });
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript((mode) => { if (!localStorage.getItem("pkm-settings")) localStorage.setItem("pkm-settings", JSON.stringify({ mode })); }, mode);
  await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 60_000 });
  await page.evaluate(async (seed) => { for (const [path, source] of Object.entries(seed)) await window.pkmSpike.store.put(path, new TextEncoder().encode(source)); }, files);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 60_000 });
  const button = (label) => page.getByRole("button", { name: label, exact: true }).locator("visible=true").first();
  const shot = async (what) => { if (shots) await page.screenshot({ path: join(shots, `recorder-${name}-${mode}-${what}.png`) }); };

  if (phone) { await button("More").click(); await page.getByText("Settings", { exact: true }).locator("visible=true").first().click(); } else await button("Settings").click();
  await page.getByRole("button", { name: "About" }).or(page.getByRole("tab", { name: "About" })).locator("visible=true").first().click();
  const fold = page.getByText("Does something move unevenly?");
  await fold.scrollIntoViewIfNeeded();
  assert.equal(await page.getByRole("button", { name: "Record", exact: true }).isVisible(), false, "it is closed until it is asked for");
  await fold.click();
  await page.getByRole("button", { name: "Record", exact: true }).scrollIntoViewIfNeeded();
  await shot("asked");
  await page.getByRole("button", { name: "Record", exact: true }).click();
  const bar = page.locator(".movement-bar");
  await bar.waitFor();
  const left = async () => Number((await bar.textContent()).match(/(\d+) s left/)[1]);
  const first = await left();
  assert.ok(first > 25 && first <= 30, `it tells how long it still runs (${first})`);

  // Used as always: the bar stays while the page under it changes.
  if (phone) {
    // Out of Settings the way a person goes.
    // In the open dialog the bar can be pressed as well, and it stays when that closes.
    await bar.getByRole("button", { name: "Stop" }).click({ trial: true });
    for (let step = 0; step < 4 && await page.locator("dialog[open]").count(); step += 1) { await page.keyboard.press("Escape"); await page.waitForTimeout(500); }
    await button("Explorer").click();
    await page.getByText("Zanzibar").locator("visible=true").first().click();
    await page.getByText("Marmalade").locator("visible=true").first().click();
  } else {
    await page.locator(".tree-row", { hasText: "Zanzibar" }).first().click();
    await page.locator('[data-explorer-note="Zanzibar/Marmalade.md"]').first().click();
  }
  await page.locator(".ProseMirror p").first().waitFor();
  await page.waitForTimeout(800);
  if (!phone) for (const label of ["Collapse sidebar", "Expand sidebar", "Insert"]) { await button(label).click(); await page.waitForTimeout(500); }
  await page.keyboard.press("Escape");
  const text = await page.locator(".doc-scroll").first().boundingBox();
  await page.mouse.move(text.x + text.width / 2, text.y + text.height / 2);
  for (let notch = 0; notch < 5; notch += 1) { await page.mouse.wheel(0, 150); await page.waitForTimeout(60); }
  await page.waitForTimeout(400);
  assert.ok(await left() < first, "the time runs down");
  await shot("recording");
  await bar.getByRole("button", { name: "Stop" }).click();
  await bar.getByText("The recording is ready.").waitFor();
  await shot("ready");
  const [download] = await Promise.all([page.waitForEvent("download"), bar.getByRole("button", { name: "Save the file" }).click()]);
  assert.equal(download.suggestedFilename(), "frostflake-movements.txt");
  const said = await readFile(await download.path(), "utf8");
  if (process.env.PROBE_SAY) console.log(said);
  for (const secret of SECRETS) assert.ok(!said.toLowerCase().includes(secret.toLowerCase()), `the file holds "${secret}" of the vault`);
  for (const line of [/^Version: /m, /^Renderer/m, /^Window: \d+ x \d+, scale [\d.]+$/m, /^One frame: [\d.]+ ms/m, /^Page busy for over 50 ms: \d+$/m, /scrolling: note/, ...phone ? [] : [/side panel/, /menu/]]) assert.match(said, line);
  await bar.waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log(`PASS ${name}, ${mode}: a file of times, and nothing of the vault in it`);
  await page.close();
}
await browser.close();
server.close();
