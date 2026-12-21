#!/usr/bin/env node
// Reviewer NO-GO 2: an outside change to the card being edited must not be
// overwritten by the editor's debounced save. Chromium and Firefox, desktop
// and phone, against the same built web app. Synthetic OPFS vault only.
import assert from "node:assert/strict";
import { createReadStream, readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
const require = createRequire(join(root, "apps/web/package.json"));
const { chromium, firefox } = require("playwright");
const equals = process.argv.find((arg) => arg.startsWith("--browser="))?.slice("--browser=".length);
const spaced = process.argv[process.argv.indexOf("--browser") + 1];
const browserName = (equals ?? (process.argv.includes("--browser") ? spaced : undefined)) === "firefox" ? "firefox" : "chromium";
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[path.slice(path.lastIndexOf("."))] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;
const browser = browserName === "firefox" ? await firefox.launch({ headless: true }) : await chromium.launch({ headless: true });
const BOARD = "Board.canvas";
const GOALS = "0f1e2d3c4b5a6978";
const source = readFileSync(join(root, "crates/pkm-core/tests/fixtures/canvas/project-board.canvas"), "utf8");
const failures = [];
async function check(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL ${name}: ${error.message ?? error}`); }
}
const read = (page, path) => page.evaluate(async (at) => {
  const found = await window.pkmSpike.store.read(at);
  return found ? new TextDecoder().decode(found.bytes) : null;
}, path);
const until = async (page, predicate, what, ms = 6000) => {
  const deadline = Date.now() + ms;
  let text = null;
  while (Date.now() < deadline) {
    text = await read(page, BOARD);
    if (text !== null && predicate(text)) return text;
    await page.waitForTimeout(80);
  }
  throw new Error(`timed out waiting for ${what}; file is ${text}`);
};
const nodeText = (text) => JSON.parse(text).nodes.find((node) => node.id === GOALS).text;

for (const phone of [false, true]) {
  const page = await browser.newPage({
    viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 },
    colorScheme: "light", deviceScaleFactor: 1,
  });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await check(`${browserName} ${phone ? "phone" : "desktop"}: a card's outside change survives the editor's save`, async () => {
    await page.goto(url);
    await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
    await page.evaluate(async (files) => {
      for (const [path, bytes] of Object.entries(files)) await window.pkmSpike.store.put(path, new TextEncoder().encode(bytes));
    }, { [BOARD]: source });
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
    if (phone) {
      const dock = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
      if (await dock.count()) await dock.click();
    }
    await page.locator(`[data-explorer-note="${BOARD}"]`).click();
    await page.locator(".canvas-frame .canvas-node").first().waitFor({ timeout: 20000 });
    const card = page.locator(`.canvas-node[data-id="${GOALS}"]`);
    const original = nodeText(await read(page, BOARD));
    await card.dblclick({ position: { x: 20, y: 20 } });
    const editor = page.locator(".canvas-card-editor .ProseMirror");
    await editor.waitFor({ timeout: 15000 });
    await editor.focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" TYPED HERE");
    // Another writer changes this same card while the editor is open.
    const external = "EXTERNAL EDIT";
    const before = await read(page, BOARD);
    const changed = before.replace(`"text":${JSON.stringify(original)}`, `"text":${JSON.stringify(external)}`);
    assert.notEqual(changed, before, "fixture edit landed");
    await page.evaluate(async ([path, bytes]) => { await window.pkmSpike.store.put(path, new TextEncoder().encode(bytes)); }, [BOARD, changed]);
    // The editor saves 1 s after the keystroke and the canvas writes 400 ms
    // later; wait past both and check whose text reached the file.
    await page.waitForTimeout(2200);
    const saved = nodeText(await read(page, BOARD));
    assert.equal(saved, external, `outside text overwritten by the editor: ${JSON.stringify(saved)}`);
    assert.match(await editor.innerText(), /TYPED HERE/, "the typed text stays in the editor");
    const status = await page.locator("p.status").textContent();
    assert.match(status, /changed|conflict/i, `no conflict status: ${status}`);
  });
  // Typed words must survive every way of closing the card after a refusal:
  // the outside text stays in its card, the typed text goes into a new one.
  const openBoard = async (files) => {
    await page.evaluate(async (entries) => {
      for (const [path, bytes] of Object.entries(entries)) await window.pkmSpike.store.put(path, new TextEncoder().encode(bytes));
    }, files);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
    if (phone) {
      const dock = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
      if (await dock.count()) await dock.click();
    }
    await page.locator(`[data-explorer-note="${BOARD}"]`).click();
    await page.locator(".canvas-frame .canvas-node").first().waitFor({ timeout: 20000 });
    await page.locator(`.canvas-node[data-id="${GOALS}"]`).dblclick({ position: { x: 20, y: 20 } });
    const editor = page.locator(".canvas-card-editor .ProseMirror");
    await editor.waitFor({ timeout: 15000 });
    await editor.focus();
    await page.keyboard.press("Control+End");
    return editor;
  };
  const outside = async (text) => {
    const board = JSON.parse(await read(page, BOARD));
    board.nodes.find((node) => node.id === GOALS).text = text;
    await page.evaluate(async ([path, bytes]) => { await window.pkmSpike.store.put(path, new TextEncoder().encode(bytes)); },
      [BOARD, JSON.stringify(board)]);
  };
  const holding = (text, words) => JSON.parse(text).nodes.filter((node) => node.type === "text" && node.text.includes(words));
  const closes = {
    "Ctrl+Enter": () => page.keyboard.press("Control+Enter"),
    Escape: () => page.keyboard.press("Escape"),
    "a press elsewhere": async () => {
      const box = await page.locator(".canvas-frame").boundingBox();
      const spot = await page.evaluate(({ x, y, width, height }) => {
        for (let top = y + 8; top < y + height - 8; top += 12) for (let left = x + 8; left < x + width - 8; left += 12) {
          const hit = document.elementFromPoint(left, top);
          if (hit?.closest(".canvas-frame") && !hit.closest(".canvas-node, .canvas-toolbar, .canvas-zoombar, .canvas-selbar, .canvas-popover, button")) return { left, top };
        }
        return null;
      }, box);
      assert.ok(spot, "an empty spot on the canvas");
      await page.mouse.click(spot.left, spot.top);
    },
  };
  for (const [how, close] of Object.entries(closes)) {
    // A press right after typing (no pause) and one after the refusal was shown.
    for (const pause of [0, 2200]) {
      await check(`${browserName} ${phone ? "phone" : "desktop"}: ${how} ${pause ? "after the refusal" : "right after typing"} keeps both texts`, async () => {
        const editor = await openBoard({ [BOARD]: source });
        await page.keyboard.type(" TYPED HERE");
        await outside("EXTERNAL EDIT");
        if (pause) {
          await page.waitForTimeout(pause);
          assert.match(await editor.innerText(), /TYPED HERE/, "the refused text stays in the open editor");
        }
        await close();
        await page.locator(".canvas-card-editor").waitFor({ state: "detached", timeout: 8000 });
        const after = await until(page, (text) => holding(text, "TYPED HERE").length > 0, "the typed text in the file");
        assert.equal(nodeText(after), "EXTERNAL EDIT");
        await page.waitForTimeout(2000);
        assert.equal(holding(await read(page, BOARD), "TYPED HERE").length, 1, "exactly one new card");
        assert.match(await page.locator("p.status").textContent(), /new card/i);
      });
    }
  }
  await check(`${browserName} ${phone ? "phone" : "desktop"}: an outside change after a first save is not overwritten either`, async () => {
    await openBoard({ [BOARD]: source });
    await page.keyboard.type(" FIRST WORDS");
    await until(page, (text) => nodeText(text).includes("FIRST WORDS"), "the first save");
    await outside("EXTERNAL EDIT");
    await page.keyboard.type(" SECOND WORDS");
    await page.waitForTimeout(2200);
    assert.equal(nodeText(await read(page, BOARD)), "EXTERNAL EDIT");
    // A double-click in the open editor selects a word; it must not accept the outside text.
    await page.locator(".canvas-card-editor .ProseMirror").dblclick();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" THIRD");
    await page.waitForTimeout(2200);
    assert.equal(nodeText(await read(page, BOARD)), "EXTERNAL EDIT");
    await page.keyboard.press("Control+Enter");
    const after = await until(page, (text) => holding(text, "THIRD").length > 0, "the typed text in the file");
    assert.equal(nodeText(after), "EXTERNAL EDIT");
    assert.match(holding(after, "THIRD")[0].text, /FIRST WORDS SECOND WORDS/);
  });
  await check(`${browserName} ${phone ? "phone" : "desktop"}: a card hides slash commands that would write another file`, async () => {
    await openBoard({ [BOARD]: source });
    await page.keyboard.press("Enter");
    await page.keyboard.type("/base");
    await page.locator(".slash-menu").waitFor({ timeout: 8000 });
    const labels = await page.locator(".slash-menu .slash-item").allTextContents();
    assert.ok(!labels.some((label) => /\bBase\b/i.test(label)), `file-creating Base entry shown: ${JSON.stringify(labels)}`);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+Enter");
    await page.locator(".canvas-card-editor").waitFor({ state: "detached", timeout: 8000 });
    const paths = await page.evaluate(async () => window.pkmSpike.store.list());
    assert.ok(!paths.some((path) => /\.base$/i.test(path)), `a base file was created: ${JSON.stringify(paths)}`);
  });
  if (pageErrors.length) failures.push(`${browserName} ${phone ? "phone" : "desktop"}: page errors ${pageErrors.join("; ")}`);
  await page.close();
}
await browser.close();
server.close();
if (failures.length) { console.error(`FAILED: ${failures.join(" | ")}`); process.exitCode = 1; }
