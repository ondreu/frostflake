#!/usr/bin/env node
// The first view of Hearth: sandboxes are made while its layout is still read,
// the interpreter is fetched once for all of them, each serves one card, and a
// card that opens again shows at once what it last showed, without taking input
// until its own code has drawn. By order and count, not by time, so that a busy
// machine says the same. Synthetic files only.
//
//   node scripts/web_hearth_first_view_probe.mjs [--dist DIR]
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({ options: { dist: { type: "string" } } });
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(options.dist ?? process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
let engines = 0;
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://x").pathname;
  if (/emscripten-module.*\.wasm$/.test(path)) engines += 1;
  try {
    const bytes = await readFile(join(dist, path === "/" ? "index.html" : path.replaceAll("..", "")));
    response.writeHead(200, { "content-type": types[extname(path)] ?? (path === "/" ? "text/html" : "application/octet-stream") }).end(bytes);
  } catch { response.writeHead(404).end(); }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch();
const failures = [];
async function check(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL ${name}: ${error.message ?? error}`); }
}

const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
await context.addInitScript(() => {
  const Real = window.Worker;
  const seen = window.sandboxes = { made: [], beforeCards: 0, startedBeforeCards: 0, hold: false, held: [] };
  window.Worker = class extends Real {
    constructor(address, how) {
      super(address, how);
      if (!String(address).includes("artifact-vm")) return;
      const sandbox = { starts: 0 };
      seen.made.push(sandbox);
      const cards = () => document.querySelector("article[data-card]");
      if (!cards()) seen.beforeCards += 1;
      const post = this.postMessage.bind(this);
      this.postMessage = (message, ...rest) => {
        if (message.type !== "start") { post(message, ...rest); return; }
        sandbox.starts += 1;
        if (!cards()) seen.startedBeforeCards += 1;
        if (seen.hold) seen.held.push(() => post(message, ...rest)); else post(message, ...rest);
      };
    }
  };
});
const page = await context.newPage();
page.setDefaultTimeout(30_000);
page.on("pageerror", (error) => { failures.push(`page error: ${error.message}`); console.error("page error", error.message); });
const host = () => page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
const go = (name) => page.getByRole("button", { name, exact: true }).first().click();
const live = () => page.waitForFunction(() => document.querySelectorAll('article[data-card] .artefact-frame:not([inert]) > main[aria-busy="false"]').length === 4);
await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
await host();
await page.evaluate(async () => {
  const day = new Date().toISOString().slice(0, 10);
  for (let at = 0; at < 5; at += 1) await window.pkmSpike.store.put(`Notes/Note ${at}.md`, new TextEncoder().encode(`# Note ${at}\n\n- [ ] Task ${at} [due:: ${day}] #task\n`));
});
await page.reload();
await host();
await go("Hearth");
await page.getByRole("button", { name: "Start with four cards" }).click();
await live();

await check("at a start the sandboxes are made before there is a card, hold no page, and share one interpreter", async () => {
  engines = 0;
  await page.reload();
  await live();
  const seen = await page.evaluate(() => { const { made, beforeCards, startedBeforeCards } = window.sandboxes; return { starts: made.map(({ starts }) => starts), beforeCards, startedBeforeCards }; });
  assert.equal(seen.beforeCards, 4, `${seen.beforeCards} sandboxes were made ahead`);
  assert.equal(seen.startedBeforeCards, 0);
  assert.ok(seen.starts.every((starts) => starts <= 1), `each sandbox serves one card: ${seen.starts}`);
  assert.equal(engines, 1, `the interpreter was fetched ${engines} times`);
});

await check("a card that opens again shows its last picture without taking input, until its own code has drawn", async () => {
  await go("Daily");
  await page.locator(".hearth").waitFor({ state: "detached" });
  // From here no card's code gets to run.
  await page.evaluate(() => { window.sandboxes.hold = true; });
  await go("Hearth");
  await page.locator("article[data-card]").nth(3).waitFor();
  await page.waitForTimeout(500);
  const cards = await page.evaluate(() => [...document.querySelectorAll("article[data-card]")].map((card) => {
    const frame = card.querySelector(".artefact-frame");
    return { name: card.dataset.card, words: frame?.textContent.trim().length ?? 0, inert: !!frame?.inert };
  }));
  for (const { name, words, inert } of cards) { assert.ok(words > 0, `${name} is empty`); assert.ok(inert, `${name} takes input`); }
  await page.evaluate(() => { window.sandboxes.hold = false; for (const start of window.sandboxes.held.splice(0)) start(); });
  await live();
});

await check("a change of what cards may do forgets every last picture", async () => {
  await go("Daily");
  await page.locator(".hearth").waitFor({ state: "detached" });
  // As the browser tells it when another tab took a permission back.
  await page.evaluate(() => { window.sandboxes.hold = true; window.dispatchEvent(new StorageEvent("storage", { key: "another tab" })); });
  await go("Hearth");
  await page.locator("article[data-card]").nth(3).waitFor();
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll("article[data-card] .artefact-frame > main")].filter((main) => main.textContent.trim()).length), 0);
  await page.evaluate(() => { window.sandboxes.hold = false; for (const start of window.sandboxes.held.splice(0)) start(); });
  await live();
});

await browser.close();
server.close();
if (failures.length) { console.error(`${failures.length} failed`); process.exit(1); }
console.log("hearth first view: ok");
