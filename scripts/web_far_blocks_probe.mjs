#!/usr/bin/env node
// A long note leaves the blocks out of sight to the browser to skip
// (packages/ui/src/far-blocks.ts). Nobody may see that: the note is as tall as
// with all of it drawn, nothing moves while it is scrolled, every block in
// sight is drawn in full, and the keys, a selection, a narrower window and
// other letters go as ever. Desktop and phone:
//   FROSTFLAKE_TEST_DIST=... node scripts/web_far_blocks_probe.mjs
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { longNote } from "./long_note.mjs";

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

const text = longNote(1500);
const browser = await chromium.launch();
try {
  for (const phone of [false, true]) {
    const context = await browser.newContext({ viewport: phone ? { width: 412, height: 915 } : { width: 1280, height: 800 }, isMobile: phone, hasTouch: phone, serviceWorkers: "block", reducedMotion: "reduce" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
    await page.waitForFunction(() => window.pkmSpike?.store);
    await page.evaluate((text) => window.pkmSpike.store.put("Long.md", new TextEncoder().encode(text)), text);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike?.store);
    if (phone) await page.getByRole("button", { name: "Explorer", exact: true }).locator("visible=true").first().click();
    await page.locator(phone ? '[data-explorer-note="Long.md"]' : '[data-open-path="Long.md"]:visible').first().click();
    await page.waitForFunction(() => [...document.querySelectorAll(".ProseMirror p")].some((each) => each.textContent.startsWith("The last line")));
    const marked = () => page.waitForFunction(() => document.querySelectorAll(".ProseMirror > .far").length > 200);
    await marked();
    /** Where every block stands in the note, as it is and with everything drawn. */
    const standing = (all) => page.evaluate((all) => {
      const sheet = document.createElement("style");
      sheet.textContent = ".ProseMirror > .far { content-visibility: visible !important; }";
      if (all) document.head.append(sheet);
      const editor = document.querySelector(".ProseMirror"), from = editor.getBoundingClientRect().top;
      const places = [...editor.children].map((block) => Math.round((block.getBoundingClientRect().top - from) * 10) / 10);
      sheet.remove();
      return [...places, Math.round(editor.getBoundingClientRect().height)];
    }, all);
    const same = async (when) => assert.deepEqual(await standing(false), await standing(true), `${phone ? "phone" : "desktop"}, ${when}: every block stands where it does with all of them drawn`);
    /** Nothing in the window is left out, and the surroundings are ready. */
    const inSight = (when) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done([...document.querySelectorAll(".ProseMirror > .far")].filter((block) => {
      const { top, bottom } = block.getBoundingClientRect();
      return bottom > -200 && top < innerHeight + 200;
    }).length))))).then((left) => assert.equal(left, 0, `${when}: no block in sight is marked as far`));
    await same("opened");
    await inSight("opened");

    // All the way down in steps, then a jump back: the note keeps its height, and nothing slips.
    const heights = await page.evaluate(async () => {
      const pane = document.querySelector(".doc-scroll"), seen = new Set();
      for (let at = 0; at < pane.scrollHeight; at += pane.clientHeight * 0.8) {
        pane.scrollTop = at;
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        seen.add(pane.scrollHeight);
      }
      return [...seen];
    });
    assert.equal(heights.length, 1, `the note keeps its height while it is scrolled: ${heights}`);
    await same("scrolled");
    await page.evaluate(() => { const pane = document.querySelector(".doc-scroll"); pane.scrollTop = pane.scrollHeight / 2; });
    await inSight("a jump to the middle");

    // Typing, with a block split and joined, and every other byte as it was.
    const middle = page.locator(".ProseMirror > .unit.k-paragraph p").nth(await page.evaluate(() => [...document.querySelectorAll(".ProseMirror > .unit.k-paragraph p")].findIndex((each) => each.getBoundingClientRect().top > 250)));
    const words = await middle.textContent();
    // At the last letter: End alone goes to the end of a line on the screen, and this paragraph has more than one.
    const last = await middle.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const line = [...range.getClientRects()].at(-1);
      return { x: line.right - 2, y: line.top + line.height / 2 };
    });
    if (phone) await page.touchscreen.tap(last.x, last.y); else await page.mouse.click(last.x, last.y);
    await page.keyboard.press("End");
    await page.keyboard.type(" typed");
    await page.keyboard.press("Enter");
    await page.keyboard.type("A line of its own");
    await page.waitForTimeout(900);
    await same("typed in");
    for (let at = 0; at < "A line of its own".length + 1; at += 1) await page.keyboard.press("Backspace");
    const read = () => page.evaluate(async () => new TextDecoder().decode((await window.pkmSpike.store.read("Long.md")).bytes));
    const settled = async (wanted, what) => {
      const end = Date.now() + 15_000;
      while (await read() !== wanted && Date.now() < end) await page.waitForTimeout(100);
      const now = (await read()).split("\n"), due = wanted.split("\n"), at = due.findIndex((line, index) => line !== now[index]);
      assert.deepEqual(now.slice(Math.max(0, at - 1), at + 3), due.slice(Math.max(0, at - 1), at + 3), `${what}; line ${at + 1}`);
      assert.equal(now.length, due.length, what);
    };
    const typed = text.split("\n").map((line) => line.startsWith(`${words.split(" ").slice(0, 2).join(" ")} `) ? `${line} typed` : line).join("\n");
    assert.equal(typed.split(" typed").length, 2, "one line was typed in");
    await settled(typed, `only the letters typed after "${words.slice(0, 30)}" are new`);

    if (!phone) {
      // To the ends of the note, and a selection over all that is left out.
      await page.keyboard.press("Control+End");
      await page.keyboard.type("!");
      await inSight("Ctrl+End");
      await page.keyboard.press("Control+Home");
      await page.keyboard.press("Control+Shift+End");
      assert.equal(await page.evaluate(() => document.querySelector(".ProseMirror").editor.state.selection.to - document.querySelector(".ProseMirror").editor.state.selection.from > 20_000), true, "the whole note is selected");
      await page.keyboard.press("Control+Home");
      // A page at a time, and line by line out of the surroundings of the window.
      for (let at = 0; at < 6; at += 1) { await page.keyboard.press("PageDown"); await page.waitForTimeout(30); }
      await inSight("PageDown");
      const caret = () => page.evaluate(() => document.querySelector(".ProseMirror").editor.state.selection.from);
      let last = await caret();
      assert.ok(last > 500, "PageDown takes the caret along");
      for (let at = 0; at < 90; at += 1) { await page.keyboard.press("ArrowDown");
        // The browser moves the caret itself and tells the editor a moment later.
        for (let wait = 0; wait < 50 && await caret() === last; wait += 1) await page.waitForTimeout(10);
        const next = await caret(); assert.ok(next > last && next - last < 600, `each press goes down one line: from ${last} to ${next}`); last = next; }
      await inSight("ArrowDown");
      await settled(`${typed}\n!\n`, "the sign typed after Ctrl+End is in the empty line at the end");
      // Another width and other letters.
      await page.setViewportSize({ width: 820, height: 800 });
      await page.waitForTimeout(300);
      await marked();
      await same("in a narrow window");
      await page.evaluate(() => { document.documentElement.style.setProperty("--block-gap", "28px"); });
      await page.waitForTimeout(300);
      await marked();
      await same("with more space between blocks");
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log("web_far_blocks_probe: OK");
} finally {
  await browser.close();
  server.close();
}
