#!/usr/bin/env node
// How long a click, a letter, a selection and a deletion take in a note of
// thousands of lines with everything in it:
//   node scripts/web_long_note_speed_probe.mjs [--lines 6000] [--slow 1,4] [--report] [--profile FILE]
// A key is timed from the event to the frame that shows it. The same is done in
// a short note: what a key costs must not grow with the note. `--report` only
// tells the numbers.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { longNote } from "./long_note.mjs";

const { values } = parseArgs({ options: { lines: { type: "string", default: "6000" }, slow: { type: "string", default: "1" },
  report: { type: "boolean", default: false }, places: { type: "string", default: "top,middle,end" }, profile: { type: "string" }, short: { type: "string", default: "300" } } });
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

const middle = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
const high = (list) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * 0.95))];
const browser = await chromium.launch();
const results = [];
try {
  for (const lines of [Number(values.short), ...values.lines.split(",").map(Number)]) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(120_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
    await page.waitForFunction(() => window.pkmSpike?.store);
    const text = longNote(lines);
    await page.evaluate((text) => window.pkmSpike.store.put("Long.md", new TextEncoder().encode(text)), text);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike?.store);
    const opening = Date.now();
    await page.locator('[data-open-path="Long.md"]').first().click();
    await page.waitForFunction(() => [...document.querySelectorAll(".ProseMirror p")].some((each) => each.textContent.startsWith("The last line")));
    console.log(`${lines} lines: open after ${Date.now() - opening} ms, ${await page.evaluate(() => document.getElementsByTagName("*").length)} elements`);
    await page.waitForTimeout(2000);
    await page.evaluate(() => {
      window.took = [];
      for (const kind of ["keydown", "mousedown"]) window.addEventListener(kind, (event) => {
        const from = event.timeStamp;
        requestAnimationFrame(() => { const { port1, port2 } = new MessageChannel(); port1.onmessage = () => window.took.push(performance.now() - from); port2.postMessage(0); });
      }, true);
    });
    const session = await context.newCDPSession(page);
    /** Does `act` and tells how long each event in it took. */
    const timed = async (act, times, pause = 60) => {
      await page.evaluate(() => { window.took = []; });
      for (let at = 0; at < times; at += 1) { await act(at); await page.waitForFunction((count) => window.took.length >= count, at + 1, { polling: 5 }); if (pause) await page.waitForTimeout(pause); }
      return page.evaluate(() => window.took);
    };
    const paragraphs = page.locator(".ProseMirror > .unit.k-paragraph p");
    for (const slow of values.slow.split(",").map(Number)) {
      for (const place of lines === Number(values.short) ? ["middle"] : values.places.split(",")) {
        const count = await paragraphs.count();
        // The two paragraphs a part starts with stand together; the next ones are a screen away.
        const first = (place === "top" ? 0 : place === "end" ? count - 3 : count >> 1) & ~1;
        await paragraphs.nth(first).evaluate((each) => each.scrollIntoView({ block: "center" }));
        await page.waitForTimeout(600);
        // Words of two blocks in sight, pressed in turn.
        const spots = [];
        for (const at of [first, first + 1]) { const box = await paragraphs.nth(at).boundingBox(); spots.push({ x: box.x + 60, y: box.y + 10 }); }
        for (const { x, y } of spots) assert.ok(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest(".ProseMirror p"), [x, y]), `words at ${x}, ${y}`);
        await session.send("Emulation.setCPUThrottlingRate", { rate: slow });
        if (values.profile && place === "middle" && lines !== Number(values.short)) { await session.send("Profiler.enable"); await session.send("Profiler.start"); }
        const took = {};
        took.click = await timed((at) => page.mouse.click(spots[at % 2].x, spots[at % 2].y, { delay: 0 }), 10, 600);
        // Times of keys that went nowhere would look very good.
        const written = (words) => page.evaluate((words) => { const at = getSelection().anchorNode; const text = (at?.nodeType === 3 ? at.parentElement : at)?.closest?.(".ProseMirror > .unit")?.textContent ?? ""; return text.includes(words) || `"${text}", the focus on ${document.activeElement?.tagName}.${document.activeElement?.className}`; }, words);
        took.letter = await timed((at) => page.keyboard.press("abcdefghij"[at % 10]), 40, 50);
        assert.equal(await written("abcdefghij".repeat(4)), true, "the letters are in the block that was clicked");
        took.select = await timed(() => page.keyboard.press("Shift+ArrowLeft"), 9, 50);
        took["delete selected"] = await timed(() => page.keyboard.press("Backspace"), 1, 100);
        took.backspace = await timed(() => page.keyboard.press("Backspace"), 20, 50);
        took.enter = await timed(() => page.keyboard.press("Enter"), 5, 100);
        took["join"] = await timed(() => page.keyboard.press("Backspace"), 5, 100);
        if (values.profile && place === "middle" && lines !== Number(values.short)) {
          const { profile } = await session.send("Profiler.stop");
          await writeFile(`${values.profile}-${slow}x.cpuprofile`, JSON.stringify(profile));
        }
        await session.send("Emulation.setCPUThrottlingRate", { rate: 1 });
        // And they are kept: the file has them once the last save is over.
        // (`waitForFunction` does not wait for an async answer.)
        const kept = () => page.evaluate(async () => new TextDecoder().decode((await window.pkmSpike.store.read("Long.md")).bytes).includes("abcdefghij"));
        for (let tries = 0; !await kept(); tries++) { assert.ok(tries < 60, "the letters are in the file"); await page.waitForTimeout(250); }
        for (const [name, list] of Object.entries(took)) results.push({ lines, slow, place, name, middle: middle(list), high: high(list), most: Math.max(...list) });
        console.log(`${lines} lines, ${slow}x, ${place}: ${Object.entries(took).map(([name, list]) => `${name} ${middle(list).toFixed(0)}/${high(list).toFixed(0)}/${Math.max(...list).toFixed(0)}`).join(", ")}  (middle/95%/longest ms)`);
        await page.waitForTimeout(1500);
      }
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
  if (!values.report) {
    // Twice what it takes here, as other machines are slower. A block that comes or goes takes the browser longer than a letter.
    const most = (name, slow) => (/enter|join/.test(name) ? 150 : 70) * (slow > 1 ? slow * 0.75 : 1);
    for (const { lines, slow, place, name, middle: typical } of results) {
      assert.ok(typical <= most(name, slow), `${name} at the ${place} of ${lines} lines took ${typical.toFixed(0)} ms at ${slow}x, more than ${most(name, slow)}`);
      const short = results.find((each) => each.lines === Number(values.short) && each.slow === slow && each.name === name);
      if (name === "letter") assert.ok(typical <= short.middle + 40 * slow, `a letter at the ${place} of ${lines} lines took ${typical.toFixed(0)} ms, in ${short.lines} lines ${short.middle.toFixed(0)}`);
    }
  }
  console.log("web_long_note_speed_probe: OK");
} finally {
  await browser.close();
  server.close();
}
