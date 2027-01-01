#!/usr/bin/env node
// A cell opened right after something was typed above its table: the save moves
// every byte under the table, and the table is drawn again only a little later.
//   node scripts/web_table_after_typing_probe.mjs
// In between the cells must show what they hold, and what is typed in one must
// change that cell and nothing else.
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

// Many blocks that are drawn again with each save, so that the table waits for its turn.
const rest = Array.from({ length: 150 }, (_, at) => `> [!note] Callout ${at}\n> With a [[Link ${at}]] and **bold** words.\n\n| A${at} | B${at} |\n| --- | --- |\n| one | two |\n`).join("\n");
const text = `First words.\n\n| Item | Price |\n| --- | --- |\n| Rent | 1200 |\n| Food | 345 |\n\n${rest}`;
const browser = await chromium.launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" })).newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike?.store);
  await page.evaluate((text) => window.pkmSpike.store.put("Table.md", new TextEncoder().encode(text)), text);
  await page.reload();
  await page.getByText("Table", { exact: true }).first().click();
  const cells = page.locator(".ProseMirror .unit.k-table").first();
  await cells.locator("td").first().waitFor();
  const file = () => page.evaluate(async () => new TextDecoder().decode((await window.pkmSpike.store.read("Table.md")).bytes));
  let typed = "";
  for (let round = 0; round < 3; round++) {
    await page.locator(".ProseMirror p", { hasText: "First words" }).first().click({ position: { x: 20, y: 8 }, timeout: 8000 });
    await page.keyboard.press("End");
    await page.keyboard.type("abcdefg");
    typed += "abcdefg";
    // A cell is clicked at every turn of the page until well after the save, and read each time.
    const turns = await page.evaluate(() => new Promise((done) => {
      const table = document.querySelector(".ProseMirror .unit.k-table"), until = performance.now() + 2500, channel = new MessageChannel(), seen = new Set(), opened = new Set();
      let turn = 0;
      channel.port1.onmessage = () => {
        const all = [...table.querySelectorAll("td")], cell = all[turn++ % all.length];
        for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) cell.dispatchEvent(new (type.startsWith("p") ? PointerEvent : MouseEvent)(type, { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" }));
        const words = [...table.querySelectorAll("td")].map((each) => each.innerText.trim()).filter(Boolean).join(" | ");
        seen.add(words);
        for (const open of table.querySelectorAll("[data-editing]")) opened.add(open.dataset.cell);
        if (performance.now() < until) channel.port2.postMessage(0); else done({ seen: [...seen], opened: opened.size });
      };
      channel.port2.postMessage(0);
    }));
    assert.equal(turns.opened, 4, "each cell was opened");
    assert.deepEqual(turns.seen, ["Rent | 1200 | Food | 345"], "the cells show what they hold, also while the table waits to be drawn again");
  }
  // And what is typed in a cell right after words above it goes to that cell only.
  await page.locator(".ProseMirror p", { hasText: "First words" }).first().click({ position: { x: 20, y: 8 }, timeout: 8000 });
  await page.keyboard.press("End");
  await page.keyboard.type("hij");
  typed += "hij";
  await cells.locator("td", { hasText: "1200" }).dblclick();
  await page.keyboard.press("End");
  await page.keyboard.type("5");
  await page.keyboard.press("Enter");
  const wanted = text.replace("First words.", `First words.${typed}`).replace("1200", "12005");
  // (`waitForFunction` does not wait for an async answer.)
  for (let tries = 0; tries < 60 && await file() !== wanted; tries++) await page.waitForTimeout(250);
  assert.equal(await file(), wanted, "every other byte is as it was");
  assert.deepEqual(errors, []);
  console.log("web_table_after_typing_probe: OK");
} finally {
  await browser.close();
  server.close();
}
