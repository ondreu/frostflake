#!/usr/bin/env node
// A plain .html file in the built web app: it is shown as the page it is, with
// a switch to its source; nothing in it runs, loads or leads anywhere; its
// scripts run only after the user allows it, in the artifact sandbox, and ask
// for what they want from the vault. Desktop 1440x900 and phone 412x915;
// screenshots go to test-results/html-page/. Synthetic files only.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_html_page_probe.mjs [--only desktop|phone]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({ options: { only: { type: "string" } } });
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const evidence = resolve(process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results", "html-page"));
await mkdir(evidence, { recursive: true });
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
// Another site: whoever asks it for anything was led out of the page.
const asked = [];
const outside = createServer((request, response) => { asked.push(request.url); response.writeHead(200, { "content-type": "text/html" }).end("outside"); });
await new Promise((done) => outside.listen(0, "127.0.0.1", done));
const out = `http://127.0.0.1:${outside.address().port}`;

const PLAIN = "Report.html", COUNTER = "Counter.html";
const files = {
  "Secret.md": "# Secret\n\nThe words of the vault.\n",
  [PLAIN]: `<!doctype html>
<html lang="en"><head><title>Report</title><meta http-equiv="refresh" content="1;url=${out}/refresh"><base href="${out}/base/">
<link rel="stylesheet" href="${out}/style.css"><style>body{font:16px sans-serif;margin:32px;max-width:640px;color:rgb(20,40,90)} h1{color:rgb(200,30,60)} table{border-collapse:collapse} td{border:1px solid #888;padding:8px} .tall{height:1800px}</style></head>
<body><h1 id="top">Ice report</h1><p><a id="in" href="#end">To the end</a> · <a id="away" href="${out}/link">Away</a></p>
<table><tr><td>North</td><td>12 cm</td></tr></table><img src="${out}/picture.png" alt="A picture">
<iframe src="${out}/frame"></iframe><form action="${out}/form"><button id="send">Send</button></form>
<svg width="60" height="20"><a id="drawn" href="${out}/svg"><rect width="60" height="20" fill="teal"/></a></svg>
<div class="tall"></div><h2 id="end">The end</h2></body></html>\n`,
  [COUNTER]: `<!doctype html>
<html><head><style>body{font:16px sans-serif;margin:32px} h1{color:rgb(200,30,60)}</style></head>
<body><h1>Counter</h1><p id="count">Not started</p><button id="more">More</button><p id="vault"></p>
<script>
let count = 0; const show = () => { document.getElementById("count").textContent = "Count " + count; }; show();
document.getElementById("more").addEventListener("click", async () => {
  count += 1; show();
  try { const found = await frostflake.query.search({ text: "Secret" }); document.getElementById("vault").textContent = "Found " + found.length; }
  catch (error) { document.getElementById("vault").textContent = "No: " + (error.code || error.message); }
});
</script></body></html>\n`,
};

const browser = await chromium.launch({ headless: true });
const failures = [];
async function check(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL ${name}: ${error.stack ?? error}`); }
}
async function run(phone) {
  const kind = phone ? "phone" : "desktop";
  const page = await browser.newPage({ viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 },
    ...(phone ? { hasTouch: true, isMobile: true } : {}), deviceScaleFactor: 2 });
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (error) => { failures.push(`page error: ${error.message}`); console.error("page error", error.message); });
  await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  await page.evaluate(async (all) => { for (const [path, text] of Object.entries(all)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text)); }, files);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  const read = (path) => page.evaluate(async (at) => new TextDecoder().decode((await window.pkmSpike.store.read(at)).bytes), path);
  const open = async (path) => {
    const back = page.getByRole("button", { name: "Back", exact: true });
    // Like a browser's: a jump inside the page is a step back first.
    for (let press = 0; phone && press < 3 && await page.locator(".html-page").count(); press += 1) { await back.click(); await page.waitForTimeout(500); }
    const dock = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
    if (phone && await dock.count()) await dock.click();
    await page.locator(`[data-explorer-note="${path}"], [data-explorer-file="${path}"], [title="${path}"]`).first().click();
  };
  const shot = (name) => page.screenshot({ path: join(evidence, `${kind}-${name}.png`) });
  const frame = page.frameLocator(".html-page-frame");

  await check(`${kind}: a plain HTML file opens as the page, with its own styles`, async () => {
    await open(PLAIN);
    await frame.getByRole("heading", { name: "Ice report" }).waitFor();
    assert.equal(await frame.locator("h1").evaluate((element) => getComputedStyle(element).color), "rgb(200, 30, 60)");
    assert.equal(await page.locator(".html-page-frame").getAttribute("sandbox"), "", "a frame that may do nothing");
    assert.equal(await page.getByRole("button", { name: "Run scripts" }).count(), 0, "nothing to allow in a page without scripts");
    await shot("page");
  });
  await check(`${kind}: a link inside the page goes there; nothing goes anywhere else`, async () => {
    const top = () => frame.locator("#end").evaluate((element) => element.getBoundingClientRect().top);
    const before = await top();
    await frame.locator("#in").click();
    await page.waitForTimeout(300);
    assert.ok(await top() < before - 500, `the end is in sight: ${before} -> ${await top()}`);
    for (const id of ["#away", "#send", "#drawn"]) await frame.locator(id).click({ force: true });
    await page.waitForTimeout(1500);
    assert.equal(await frame.locator("h1").textContent(), "Ice report", "still the page");
    assert.deepEqual(asked, [], "no other site was asked for anything");
  });
  await check(`${kind}: Source shows the file as it is, and Page comes back`, async () => {
    await frame.locator("#in").click();
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "Source", exact: true }).click();
    assert.equal(await page.locator(".att-text").textContent(), files[PLAIN]);
    await shot("source");
    await page.getByRole("button", { name: "Page", exact: true }).click();
    await frame.getByRole("heading", { name: "Ice report" }).waitFor();
    assert.ok(await frame.locator("#end").evaluate((element) => element.getBoundingClientRect().top < innerHeight), "where it was scrolled to");
  });
  await check(`${kind}: scripts wait for the user, then run in the artifact sandbox`, async () => {
    await open(COUNTER);
    await frame.getByText("Not started").waitFor();
    await page.waitForTimeout(400);
    assert.equal(await frame.locator("#count").textContent(), "Not started", "nothing ran by itself");
    const [panel, room] = await Promise.all([".html-page", ".html-page-frame"].map((name) => page.locator(name).boundingBox()));
    assert.ok(room.height > panel.height * .6, `the page has the panel: ${room.height} of ${panel.height}`);
    await shot("scripts-wait");
    await page.emulateMedia({ colorScheme: "dark" });
    await shot("scripts-wait-dark");
    await page.emulateMedia({ colorScheme: "light" });
    await page.getByRole("button", { name: "Run scripts" }).click();
    const runner = page.locator(".html-page .artefact-frame");
    await runner.getByText("Count 0").waitFor();
    assert.equal(await page.locator(".html-page-frame").count(), 0);
    await runner.getByRole("button", { name: "More" }).click();
    await runner.getByText("Count 1").waitFor();
  });
  await check(`${kind}: the page has to ask for the vault, and No means no`, async () => {
    const question = page.locator(".artifact-permission-dialog");
    await question.waitFor();
    await shot("asks");
    await question.getByRole("button", { name: "Cancel" }).click();
    await page.locator(".html-page .artefact-frame").getByText("No: ").waitFor();
    await shot("runs");
  });
  await check(`${kind}: Stop scripts brings the still page back, and it stays allowed only until then`, async () => {
    await open(PLAIN);
    await frame.getByRole("heading", { name: "Ice report" }).waitFor();
    await open(COUNTER);
    await page.locator(".html-page .artefact-frame").getByText("Count 0").waitFor();
    await page.getByRole("button", { name: "Stop scripts" }).click();
    await frame.getByText("Not started").waitFor();
    await page.getByRole("button", { name: "Run scripts" }).waitFor();
  });
  await check(`${kind}: no byte of a file was changed`, async () => {
    for (const [path, text] of Object.entries(files)) assert.equal(await read(path), text, path);
    assert.deepEqual(asked, []);
  });
  await page.close();
}
await Promise.all([options.only !== "phone" && run(false), options.only !== "desktop" && run(true)]);
await browser.close();
server.close();
outside.close();
if (failures.length) { console.error(`${failures.length} failed`); process.exit(1); }
console.log("html page: ok");
