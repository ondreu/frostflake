#!/usr/bin/env node
// Typing in a note with thousands of links: node scripts/web_long_note_probe.mjs
// A letter must not draw every link and every block menu again. Times differ between
// machines, so this counts what was drawn: React hands an element new props each time.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const { chromium } = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  const info = await stat(file).catch(() => null);
  if (!file.startsWith(`${dist}/`) || !info?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));


const LINKS = 2500;
const LETTERS = "abcdefghij";
const browser = await chromium.launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  page.setDefaultTimeout(60000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike?.store);
  await page.evaluate((count) => {
    let text = "# Long\n\n";
    for (let i = 0; i < count; i += 1) text += `Paragraph ${i} with **bold** and [[Link ${i}]].\n\n`;
    return window.pkmSpike.store.put("Long.md", new TextEncoder().encode(text));
  }, LINKS);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.store);
  await page.locator('[data-open-path="Long.md"]').first().click();
  await page.waitForFunction((count) => document.querySelectorAll(".ProseMirror .wikilink").length === count
    && document.querySelectorAll(".ProseMirror .block-controls:not(.tags-after-title) button").length === count, LINKS); // the title has no handle
  await page.locator(".ProseMirror p").first().click();
  await page.keyboard.press("End");
  await page.waitForTimeout(500);

  await page.evaluate(() => {
    const held = new Map();
    const props = (element) => element[Object.keys(element).find((key) => key.startsWith("__reactProps$"))];
    /** How many of these were drawn since the last call. */
    window.drawnAgain = (selector) => {
      let count = 0;
      for (const element of document.querySelectorAll(selector)) {
        const now = props(element);
        if (!now) throw new Error(`no React props on ${selector}`);
        if (held.has(element) && held.get(element) !== now) count += 1;
        held.set(element, now);
      }
      return count;
    };
  });
  const drawn = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() =>
    done({ links: window.drawnAgain(".ProseMirror .wikilink"), grips: window.drawnAgain(".ProseMirror .block-controls:not(.tags-after-title) button") })))));
  await drawn();
  const letters = [];
  for (const letter of LETTERS) {
    await page.keyboard.type(letter);
    letters.push(await drawn());
  }
  assert.ok(await page.locator(".ProseMirror p").first().innerText().then((text) => text.includes(LETTERS)), "the letters are in the note");
  await page.waitForFunction(async (letters) => new TextDecoder().decode((await window.pkmSpike.store.read("Long.md")).bytes).includes(`]].${letters}`), LETTERS);
  const saved = await drawn();
  // What a save sets off (the lists, the tasks) falls between the next letters.
  for (let i = 0; i < 12; i += 1) { await page.waitForTimeout(250); saved.links = Math.max(saved.links, (await drawn()).links); }
  const links = Math.max(saved.links, ...letters.map((each) => each.links));
  // A save in between gives every later block its new place, so the quietest letter counts.
  const grips = Math.min(...letters.map((each) => each.grips));
  console.log(`of ${LINKS} links a letter drew ${links} again, of the block menus ${grips}`);
  assert.ok(links < 10, `${links} links were drawn again`);
  assert.ok(grips < 10, `${grips} block menus were drawn again`);
  assert.deepEqual(errors, []);
  console.log("web_long_note_probe: OK");
} finally {
  await browser.close();
  server.close();
}
