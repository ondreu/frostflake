#!/usr/bin/env node
// Typing in a note with thousands of links: node scripts/web_long_note_probe.mjs
// A letter must not draw every link and every block menu again. Times differ between
// machines, so the work of typing is held against that of opening the same note.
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
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const work = async () => (await cdp.send("Performance.getMetrics")).metrics.find((metric) => metric.name === "ScriptDuration").value;
  const spent = async (run) => { const before = await work(); await run(); return (await work()) - before; };

  const opening = await spent(async () => {
    await page.locator('[data-open-path="Long.md"]').first().click();
    await page.waitForFunction((count) => document.querySelectorAll(".ProseMirror .wikilink").length === count
      && document.querySelectorAll(".ProseMirror .block-controls").length > count, LINKS);
  });
  await page.locator(".ProseMirror p").first().click();
  await page.keyboard.press("End");
  await page.waitForTimeout(500);
  const typing = await spent(() => page.keyboard.type(LETTERS, { delay: 60 }));
  assert.ok(await page.locator(".ProseMirror p").first().innerText().then((text) => text.includes(LETTERS)), "the letters are in the note");
  await page.waitForFunction(async (letters) => new TextDecoder().decode((await window.pkmSpike.store.read("Long.md")).bytes).includes(`]].${letters}`), LETTERS);
  console.log(`open ${opening.toFixed(2)} s, ten letters ${typing.toFixed(2)} s of script`);
  assert.ok(typing < opening * 0.8, `ten letters cost ${(typing / opening).toFixed(2)} of opening the note`);
  assert.deepEqual(errors, []);
  console.log("web_long_note_probe: OK");
} finally {
  await browser.close();
  server.close();
}
