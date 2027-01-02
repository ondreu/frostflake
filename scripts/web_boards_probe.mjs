#!/usr/bin/env node
// Canvas, graph, diagrams and drawings as they are used by hand, in the built
// web app: what each mouse button and the wheel do on a canvas, its own menu,
// copy and paste, right-angled arrows, nested groups, writing in a zoomed
// card, a canvas embedded in a note; a graph of hundreds of notes under the
// pointer and under a finger, its switches and the note beside it; the diagram
// window; the defaults of a new drawing. Desktop 1440x900 and phone 412x915;
// screenshots go to test-results/boards/. Synthetic files only.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_boards_probe.mjs
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openScreen } from "./web_phone.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const evidence = resolve(process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results", "boards"));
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
const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;
const browser = await chromium.launch({ headless: true });
const failures = [];
async function check(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); }
  catch (error) { failures.push(`${name}: ${String(error.message ?? error).split("\n")[0]}`); console.error(`FAIL ${name}: ${String(error.message ?? error).split("\n").slice(0, 3).join(" ")}`); }
}

// ---- A synthetic vault ----
const card = (id, x, y, width, height, rest) => ({ id, type: "text", text: `Card ${id}`, x, y, width, height, ...rest });
const long = Array.from({ length: 30 }, (_, index) => `Line ${index + 1} of a long card, with words enough to wrap onto a second row.`).join("\n\n");
const board = {
  nodes: [
    // The small group stands in the large one, which comes later in the file.
    { id: "small", type: "group", label: "Small", x: 40, y: 340, width: 300, height: 200 },
    { id: "large", type: "group", label: "Large", x: 0, y: 0, width: 1000, height: 600 },
    card("a", 60, 60, 240, 120, { text: "# Alpha\n\nFirst **words**." }),
    card("b", 600, 300, 240, 120, { color: "4" }),
    // Under the middle of the large group's left side, where its connection dot is.
    card("edge", -100, 240, 200, 120),
    card("long", 1100, 0, 340, 400, { text: long }),
  ],
  edges: [{ id: "e1", fromNode: "a", fromSide: "right", toNode: "b", toSide: "left", label: "leads to" }],
};
const files = {
  "Board.canvas": JSON.stringify(board, null, "\t"),
  "Folder/Inner.canvas": JSON.stringify(board),
  "Shows a board.md": "# Shows a board\n\n![[Board.canvas]]\n\nAfter it.\n",
  "Folder/Shows inner.md": "# Shows inner\n\n![[Inner.canvas|320]]\n",
  "Diagram.md": "# Diagram\n\n```mermaid\nflowchart TD\n  A[Start] --> B[End]\n```\n",
  "Panel note.md": "---\nstatus: open\n---\n## Second level first\n\nWords under it.\n\n[[Hub]]\n",
  "Hub.md": `# Hub\n\n[[Panel note]] [[Note 001]]\n`,
};
for (let index = 0; index < 320; index += 1) {
  const name = (at) => `Note ${String(at).padStart(3, "0")}`;
  files[`Many/${name(index)}.md`] = `# ${name(index)}\n\nSnow survey of the north shelf, sample ${index % 20}.\n\n[[${name(Math.floor(index / 5))}]] [[${name((index * 7 + 3) % 320)}]]\n`;
}

// Alike, and without a link to each other; the second pair is linked.
for (const [topic, words, linked] of [["Kiln", "Raku kiln glaze firing schedule with copper oxide and slow cooling", false], ["Sail", "Mainsail luff tension with the halyard cunningham and outhaul trimmed", true]]) {
  for (const [side, other] of [["one", "two"], ["two", "one"]]) files[`Many/${topic} ${side}.md`] = `# ${topic} ${side}\n\n${words}.\n${linked ? `\n[[${topic} ${other}]]\n` : ""}`;
}

async function open({ phone = false, dark = false, settings, seed = files, scale = 1 } = {}) {
  const context = await browser.newContext({ viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 },
    colorScheme: dark ? "dark" : "light", deviceScaleFactor: scale, hasTouch: phone, isMobile: phone, permissions: ["clipboard-read", "clipboard-write"] });
  await context.addInitScript(() => {
    // Which names the graph draws, frame by frame.
    window.names = [];
    const { fillText, clearRect } = CanvasRenderingContext2D.prototype;
    CanvasRenderingContext2D.prototype.clearRect = function (...args) { if (this.canvas.className === "graph-canvas") window.names = []; return clearRect.apply(this, args); };
    // A name of a note is drawn once on a sheet, and comes from there as a piece of it.
    const sheets = new WeakMap();
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...args) {
      if (this.canvas.className === "graph-canvas") { if (this.globalAlpha > 0.05) window.names.push(text); }
      else if (!this.canvas.isConnected) sheets.set(this.canvas, [...(sheets.get(this.canvas) ?? []), { text, x, y }]);
      return fillText.call(this, text, x, y, ...args);
    };
    const { drawImage } = CanvasRenderingContext2D.prototype;
    CanvasRenderingContext2D.prototype.drawImage = function (image, sx, sy, sw, sh, ...args) {
      if (this.canvas.className === "graph-canvas" && this.globalAlpha > 0.05) {
        const found = sheets.get(image)?.findLast(({ x, y }) => x > sx && x < sx + sw && y >= sy && y < sy + sh);
        if (found) window.names.push(found.text);
      }
      return drawImage.call(this, image, sx, sy, sw, sh, ...args);
    };
  });
  // Before the app starts: written later, its own first save may replace them.
  if (settings) await context.addInitScript((chosen) => localStorage.setItem("pkm-settings", JSON.stringify(chosen)), settings);
  const page = await context.newPage();
  page.on("pageerror", (error) => failures.push(`page error: ${error.message}`));
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  await page.evaluate(async (entries) => {
    await Promise.all(Object.entries(entries).map(([path, text]) => window.pkmSpike.store.put(path, new TextEncoder().encode(text))));
  }, seed);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  return page;
}
const few = Object.fromEntries(Object.entries(files).filter(([path]) => !path.startsWith("Many/")));
async function openFile(page, path, phone = false) {
  const dock = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
  if (phone && await dock.count()) await dock.click();
  const folder = path.includes("/") ? path.split("/")[0] : null;
  if (folder && !await page.locator(`[data-explorer-note="${path}"]`).count()) await page.locator(`[data-explorer-folder="${folder}"]`).click();
  await page.locator(`[data-explorer-note="${path}"]`).click();
}
const openBoard = async (page, phone) => { await openFile(page, "Board.canvas", phone); await at(page, "a").waitFor(); await still(page); };
const read = (page, path) => page.evaluate(async (name) => {
  const found = await window.pkmSpike.store.read(name);
  return new TextDecoder().decode(found?.bytes ?? found);
}, path);
async function until(page, path, predicate, what) {
  let text = "";
  for (const end = Date.now() + 8000; Date.now() < end; await page.waitForTimeout(80)) {
    text = await read(page, path);
    if (predicate(text)) return text;
  }
  throw new Error(`timed out waiting for ${what}: ${text.slice(0, 300)}`);
}
const at = (page, id) => page.locator(`.canvas-node[data-id="${id}"]`);
const middle = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const shot = (page, name) => page.screenshot({ path: join(evidence, `${name}.png`) });
const still = (page) => page.evaluate(async () => {
  const look = () => [...document.querySelectorAll(".canvas-plane, .canvas-node")].map((element) => element.getAttribute("style")).join();
  for (let last = look(), same = 0; same < 4;) { await new Promise(requestAnimationFrame); const now = look(); same = now === last ? same + 1 : 0; last = now; }
});
const viewOf = (page) => page.evaluate(() => {
  const [, x, y, scale] = /translate\(([\d.e-]+)px, ([\d.e-]+)px\) scale\(([\d.e-]+)\)/.exec(document.querySelector(".canvas-plane").style.transform).map(Number);
  return { x, y, scale };
});
const picked = (page) => page.locator(".canvas-node.selected").evaluateAll((nodes) => nodes.map((node) => node.dataset.id).sort());
const drag = async (page, from, to, button = "left") => {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button });
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up({ button });
};
/** A place on the board with nothing on it. */
const empty = async (page) => { const box = await at(page, "large").boundingBox(); return { x: box.x + box.width * 0.5, y: box.y + box.height + 60 }; };

// ---- Canvas, desktop ----
async function canvasDesktop() {
  const page = await open({ seed: few });
  await openBoard(page);
  await shot(page, "canvas-desktop-light");
  await check("the left button draws a selection rectangle and leaves the view", async () => {
    const before = await viewOf(page);
    const box = await at(page, "b").boundingBox();
    const from = await empty(page);
    await page.mouse.move(from.x + 80, from.y);
    await page.mouse.down();
    await page.mouse.move(box.x + 10, box.y + 10, { steps: 6 });
    assert.equal(await page.locator(".canvas-marquee").count(), 1, "the rectangle shows");
    await shot(page, "canvas-box-select");
    await page.mouse.up();
    assert.deepEqual(await picked(page), ["b"]);
    assert.deepEqual(await viewOf(page), before);
  });
  await check("the middle and the right button pan, over a card too, and open no menu", async () => {
    for (const button of ["middle", "right"]) for (const from of [await empty(page), middle(await at(page, "a").boundingBox())]) {
      const [before, was] = [await viewOf(page), await read(page, "Board.canvas")];
      await drag(page, from, { x: from.x + 60, y: from.y - 30 }, button);
      const after = await viewOf(page);
      assert.deepEqual([Math.round(after.x - before.x), Math.round(after.y - before.y)], [60, -30], button);
      assert.equal(await page.locator(".pop-menu, .app-context-menu").count(), 0, "no menu after a drag");
      assert.equal(await read(page, "Board.canvas"), was, "no card moved");
    }
  });
  await check("a notch of the wheel with Ctrl zooms by about a tenth, and without it scrolls", async () => {
    const spot = await empty(page);
    await page.mouse.move(spot.x, spot.y);
    const before = await viewOf(page);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, 100);
    await page.keyboard.up("Control");
    await still(page);
    const zoomed = await viewOf(page);
    assert.ok(zoomed.scale / before.scale > 0.85 && zoomed.scale / before.scale < 0.95, `${zoomed.scale / before.scale}`);
    await page.mouse.wheel(0, 100);
    await still(page);
    const scrolled = await viewOf(page);
    assert.equal(scrolled.scale, zoomed.scale);
    assert.equal(Math.round(scrolled.y - zoomed.y), -100);
    await page.mouse.wheel(0, -100);
    await page.getByRole("button", { name: "Zoom to fit" }).click();
    await still(page);
  });
  await check("every arrow turns at right angles", async () => {
    const path = await page.locator('.canvas-edge[data-id="e1"] .canvas-edge-line').getAttribute("d");
    assert.doesNotMatch(path, /C/);
    const lines = [...path.matchAll(/([ML]) ([\d.-]+) ([\d.-]+)|Q [\d.-]+ [\d.-]+ ([\d.-]+) ([\d.-]+)/g)].map((found) => ({ to: found[1] === "L", x: Number(found[2] ?? found[4]), y: Number(found[3] ?? found[5]) }));
    lines.forEach((point, index) => { if (point.to) assert.ok(Math.abs(point.x - lines[index - 1].x) < 0.1 || Math.abs(point.y - lines[index - 1].y) < 0.1, path); });
  });
  await check("a group in a larger group that comes later in the file is selected by a click", async () => {
    const box = await at(page, "small").boundingBox();
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.7);
    assert.deepEqual(await picked(page), ["small"]);
  });
  await check("a card under the group's connection dot is selected, not connected", async () => {
    // The group is in use, so its dots show.
    const large = await at(page, "large").boundingBox();
    await page.mouse.click(large.x + large.width * 0.75, large.y + 14);
    assert.deepEqual(await picked(page), ["large"]);
    await page.mouse.click(large.x + 1, large.y + large.height / 2);
    assert.deepEqual(await picked(page), ["edge"]);
  });
  await check("an arrow dropped on the dot of a card in a group ends at the card", async () => {
    const [was, a, b] = [await read(page, "Board.canvas"), await at(page, "edge").boundingBox(), await at(page, "b").boundingBox()];
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    // Four pixels under the card: on its dot, outside its box, in the group.
    await drag(page, { x: a.x + a.width / 2, y: a.y + a.height }, { x: b.x + b.width / 2, y: b.y + b.height + 4 });
    const text = await until(page, "Board.canvas", (now) => now !== was, "the connection");
    assert.deepEqual([JSON.parse(text).edges.at(-1).fromNode, JSON.parse(text).edges.at(-1).toNode, JSON.parse(text).edges.at(-1).toSide], ["edge", "b", "bottom"]);
    await shot(page, "canvas-connected");
    await page.locator(".canvas-frame").focus();
    await page.keyboard.press("Control+z");
    await until(page, "Board.canvas", (now) => now === was, "Undo to the exact bytes");
  });
  await check("Ctrl+C and Ctrl+V copy cards with their connection; one Undo takes them back", async () => {
    const was = await read(page, "Board.canvas");
    await page.keyboard.press("Escape");
    const [a, b] = [await at(page, "a").boundingBox(), await at(page, "b").boundingBox()];
    await page.mouse.click(a.x + a.width * 0.25, a.y + a.height * 0.75);
    await page.keyboard.down("Shift");
    await page.mouse.click(b.x + b.width * 0.25, b.y + b.height * 0.75);
    await page.keyboard.up("Shift");
    await page.keyboard.press("Control+c");
    const spot = await empty(page);
    await page.mouse.move(spot.x, spot.y);
    await page.keyboard.press("Control+v");
    const text = await until(page, "Board.canvas", (now) => now !== was, "the paste");
    const [before, after] = [JSON.parse(was), JSON.parse(text)];
    assert.deepEqual([after.nodes.length - before.nodes.length, after.edges.length - before.edges.length], [2, 1]);
    assert.deepEqual(after.nodes.slice(-2).map((node) => node.text), ["# Alpha\n\nFirst **words**.", "Card b"]);
    assert.equal(after.edges.at(-1).label, "leads to");
    assert.deepEqual(await picked(page), after.nodes.slice(-2).map((node) => node.id).sort(), "the new ones are selected");
    await still(page);
    await shot(page, "canvas-pasted");
    await page.keyboard.press("Control+z");
    await until(page, "Board.canvas", (now) => now === was, "one Undo to the exact bytes");
  });
  await check("Cut from the menu keeps the card when the clipboard refuses, and takes it when it does not", async () => {
    const was = await read(page, "Board.canvas");
    const cut = async () => {
      const box = await at(page, "b").boundingBox();
      await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.75, { button: "right" });
      await page.getByRole("menu", { name: "Canvas menu" }).getByText("Cut", { exact: true }).click();
    };
    await page.evaluate(() => { Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async () => { throw new Error("refused"); } }); });
    await cut();
    await page.getByText("The clipboard is not available.").first().waitFor({ timeout: 3000 });
    await page.waitForTimeout(500);
    assert.equal(await read(page, "Board.canvas"), was, "the card is still there");
    await page.evaluate(() => { delete navigator.clipboard.writeText; });
    await cut();
    await until(page, "Board.canvas", (now) => !JSON.parse(now).nodes.some((node) => node.id === "b"), "the cut");
    await page.locator(".canvas-frame").focus();
    await page.keyboard.press("Control+z");
    await until(page, "Board.canvas", (now) => now === was, "Undo to the exact bytes");
  });
  await check("words from elsewhere become a card", async () => {
    const was = await read(page, "Board.canvas");
    await page.evaluate(() => navigator.clipboard.writeText("Buy crampons"));
    await page.locator(".canvas-frame").focus();
    await page.keyboard.press("Control+v");
    const text = await until(page, "Board.canvas", (now) => now !== was, "the card");
    assert.equal(JSON.parse(text).nodes.at(-1).text, "Buy crampons");
    await page.keyboard.press("Control+z");
    await until(page, "Board.canvas", (now) => now === was, "Undo");
  });
  await check("the right button opens the canvas's own menu: a card goes where it was opened", async () => {
    const was = await read(page, "Board.canvas");
    const spot = await empty(page);
    await page.mouse.click(spot.x, spot.y, { button: "right" });
    const menu = page.getByRole("menu", { name: "Canvas menu" });
    await menu.waitFor({ timeout: 3000 });
    assert.equal(await page.locator(".app-context-menu").count(), 0, "not the app's menu as well");
    await shot(page, "canvas-menu-board");
    const view = await viewOf(page);
    const frame = await page.locator(".canvas-frame").boundingBox();
    await menu.getByRole("menuitem", { name: "Add group" }).click();
    const text = await until(page, "Board.canvas", (now) => now !== was, "the group");
    const added = JSON.parse(text).nodes.at(-1);
    assert.ok(Math.abs(added.x + added.width / 2 - (spot.x - frame.x - view.x) / view.scale) <= 10, "under the pointer");
    await page.locator(".canvas-frame").focus();
    await page.keyboard.press("Control+z");
    await until(page, "Board.canvas", (now) => now === was, "Undo");
  });
  await check("a card's menu copies, colors and deletes it", async () => {
    const was = await read(page, "Board.canvas");
    const menu = page.getByRole("menu", { name: "Canvas menu" });
    const onCard = async () => { const box = await at(page, "b").boundingBox(); await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" }); await menu.waitFor({ timeout: 3000 }); };
    await onCard();
    await shot(page, "canvas-menu-card");
    assert.deepEqual(await picked(page), ["b"]);
    await menu.getByRole("menuitem", { name: "Color" }).click();
    await shot(page, "canvas-menu-color");
    const marks = await menu.locator(".canvas-swatch").evaluateAll((list) => list.map((mark) => Math.round(mark.getBoundingClientRect().x)));
    assert.equal(new Set(marks).size, 1, `the colors stand in one column: ${marks}`);
    await menu.getByRole("menuitemradio", { name: "Red" }).click();
    const red = await until(page, "Board.canvas", (now) => now !== was, "the color");
    assert.equal(JSON.parse(red).nodes.find((node) => node.id === "b").color, "1");
    await onCard();
    await menu.getByRole("menuitem", { name: "Copy" }).click();
    const spot = await empty(page);
    await page.waitForTimeout(100);
    await page.mouse.click(spot.x, spot.y, { button: "right" });
    await menu.getByRole("menuitem", { name: "Paste" }).click();
    const pasted = await until(page, "Board.canvas", (now) => now !== red, "the paste");
    assert.equal(JSON.parse(pasted).nodes.at(-1).text, "Card b");
    await onCard();
    await menu.getByRole("menuitem", { name: "Delete" }).click();
    await until(page, "Board.canvas", (now) => !JSON.parse(now).nodes.some((node) => node.id === "b"), "the deletion");
    await page.locator(".canvas-frame").focus();
    for (let step = 0; step < 3; step += 1) await page.keyboard.press("Control+z");
    await until(page, "Board.canvas", (now) => now === was, "three Undos to the exact bytes");
  });
  await check("a text card in use shows no Properties", async () => {
    await page.keyboard.press("Escape");
    await at(page, "long").dblclick({ position: { x: 60, y: 60 } });
    await page.locator(".canvas-node.editing .ProseMirror").waitFor();
    await page.waitForTimeout(400);
    assert.equal(await page.locator(".canvas-node.editing").getByText("Properties").count(), 0, "a text card has no properties");
  });
  await check("in a long card on a zoomed board the caret stands where the text is written", async () => {
    for (const key of ["Control+Home", "Control+End"]) {
      await page.keyboard.press(key);
      // Within a line: at a soft wrap a place in the text has two places on the screen.
      for (let step = 0; step < 4; step += 1) await page.keyboard.press(key === "Control+Home" ? "ArrowRight" : "ArrowLeft");
      await page.waitForTimeout(500);
      const { caret, text, scale } = await page.evaluate(() => {
        const at = window.getSelection().getRangeAt(0);
        if (at.startContainer.nodeType !== 3) throw new Error(`the caret is not in the text: ${at.startContainer.outerHTML?.slice(0, 200)} ${at.startOffset}`);
        const range = document.createRange();
        range.setStart(at.startContainer, Math.max(0, at.startOffset - 1)); range.setEnd(at.startContainer, at.startOffset);
        const [text, caret] = [range.getClientRects()[0], document.querySelector(".canvas-node.editing .smooth-caret").getBoundingClientRect()];
        return { text: { x: text.right, y: text.top, height: text.height }, caret: { x: caret.x, y: caret.y, height: caret.height }, scale: Number(/scale\(([\d.]+)\)/.exec(document.querySelector(".canvas-plane").style.transform)[1]) };
      });
      assert.ok(scale < 0.95, `the board is zoomed out: ${scale}`);
      assert.ok(Math.abs(caret.x - text.x) < 3 && Math.abs(caret.y - text.y) < 4 && Math.abs(caret.height - text.height) < 4, `${key}: ${JSON.stringify({ caret, text })}`);
    }
    await shot(page, "canvas-caret");
    await page.keyboard.press("Control+Enter");
  });
  await page.context().close();
}
async function canvasWheel() {
  const page = await open({ seed: few, settings: { canvasWheel: "zoom" } });
  await openBoard(page);
  await check("set to zoom, the wheel zooms by itself, and with Shift it scrolls sideways", async () => {
    const spot = await empty(page);
    await page.mouse.move(spot.x, spot.y);
    const before = await viewOf(page);
    await page.mouse.wheel(0, -100);
    // The browser may deliver the wheel some frames later.
    await page.waitForFunction((scale) => Number(/scale\(([\d.e-]+)\)/.exec(document.querySelector(".canvas-plane").style.transform)[1]) !== scale, before.scale, { timeout: 3000 }).catch(() => {});
    await still(page);
    const zoomed = await viewOf(page);
    assert.ok(zoomed.scale / before.scale > 1.05 && zoomed.scale / before.scale < 1.15, `${zoomed.scale / before.scale}`);
    await page.keyboard.down("Shift");
    await page.mouse.wheel(0, 100);
    await page.keyboard.up("Shift");
    await still(page);
    assert.equal((await viewOf(page)).scale, zoomed.scale);
  });
  await check("the setting is under Editor", async () => {
    await page.getByRole("button", { name: "Settings" }).first().click();
    await page.getByRole("dialog").or(page.locator(".settings")).first().getByText("Editor", { exact: true }).first().click();
    const choice = page.getByRole("group", { name: "Mouse wheel on a canvas" }).or(page.getByRole("radiogroup", { name: "Mouse wheel on a canvas" }));
    await choice.scrollIntoViewIfNeeded({ timeout: 3000 });
    await shot(page, "canvas-setting");
  });
  await page.context().close();
}

// ---- A canvas in a note ----
async function embeds(phone, dark) {
  const name = `${phone ? "phone" : "desktop"}-${dark ? "dark" : "light"}`;
  const page = await open({ phone, dark, seed: few });
  await check(`${name}: a canvas embedded in a note is drawn, and a press opens it`, async () => {
    await openFile(page, "Shows a board.md", phone);
    const embed = page.locator('[data-canvas-embed="Board.canvas"]');
    await embed.locator("svg rect").first().waitFor({ timeout: 6000 });
    assert.equal(await embed.locator("svg rect").count(), 6);
    assert.match(await embed.textContent(), /Alpha/);
    const box = await embed.boundingBox();
    assert.ok(box.height > 100 && box.width <= (phone ? 412 : 1440), JSON.stringify(box));
    await page.waitForTimeout(300);
    await shot(page, `embed-${name}`);
    await embed.click();
    await at(page, "a").waitFor();
  });
  if (!phone && !dark) await check("a canvas beside its note, by its bare name and with a width", async () => {
    await openFile(page, "Folder/Shows inner.md");
    const embed = page.locator('[data-canvas-embed="Folder/Inner.canvas"]');
    await embed.locator("svg rect").first().waitFor({ timeout: 6000 });
    assert.equal(Math.round((await embed.boundingBox()).width), 320);
  });
  await page.context().close();
}

// ---- Canvas, phone ----
async function canvasPhone(dark) {
  const name = `phone-${dark ? "dark" : "light"}`;
  const page = await open({ phone: true, dark, seed: few });
  await openBoard(page, true);
  await check(`${name}: the color circles are round, large enough and on the screen`, async () => {
    const box = await at(page, "b").boundingBox();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await page.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "Color" }).tap();
    await page.waitForTimeout(300);
    await shot(page, `canvas-${name}-colors`);
    const swatches = await page.locator(".canvas-swatches .canvas-swatch").evaluateAll((list) => list.map((item) => {
      const [own, circle] = [item.getBoundingClientRect(), getComputedStyle(item, "::before")];
      const drawn = circle.content === "none" ? [own.width, own.height] : [parseFloat(circle.width), parseFloat(circle.height)];
      return { drawn, x: own.x, right: own.right, height: own.height, width: own.width };
    }));
    assert.equal(swatches.length, 7);
    for (const { drawn, x, right, height, width } of swatches) {
      assert.ok(Math.abs(drawn[0] - drawn[1]) < 1, `round: ${drawn}`);
      assert.ok(width >= 40 && height >= 40 && x >= 0 && right <= 412, JSON.stringify({ x, right, width, height }));
    }
  });
  if (!dark) await check(`${name}: a finger still pans, and a long press opens the menu as a sheet`, async () => {
    const session = await page.context().newCDPSession(page);
    const touch = (type, x, y) => session.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    const before = await viewOf(page);
    await touch("touchStart", 60, 200);
    for (let step = 1; step <= 6; step += 1) await touch("touchMove", 60 + step * 8, 200 + step * 5);
    await touch("touchEnd");
    const after = await viewOf(page);
    assert.ok(after.x - before.x > 35 && after.y - before.y > 20, JSON.stringify([before, after]));
    assert.equal(await page.locator(".canvas-marquee").count(), 0);
    const box = await at(page, "a").boundingBox();
    await at(page, "a").dispatchEvent("contextmenu", { clientX: box.x + 20, clientY: box.y + 20, pointerType: "touch", bubbles: true, cancelable: true });
    const menu = page.getByRole("menu", { name: "Canvas menu" });
    await menu.waitFor({ timeout: 3000 });
    await page.waitForTimeout(400);
    const place = await menu.boundingBox();
    assert.ok(place.width > 400 && place.y + place.height > 900, JSON.stringify(place));
    await shot(page, `canvas-${name}-menu`);
  });
  await page.context().close();
}

// ---- Graph ----
const notesOnScreen = (page) => page.evaluate(() => {
  const stage = document.querySelector(".graph-stage").getBoundingClientRect();
  return [...document.querySelectorAll(".graph-node")].map((node) => { const box = node.getBoundingClientRect(); return { id: node.dataset.id, x: box.x + box.width / 2, y: box.y + box.height / 2, r: box.width / 2 }; })
    .filter(({ x, y }) => x > stage.x + 30 && x < stage.right - 30 && y > stage.y + 30 && y < stage.bottom - 60);
});
async function openGraph(page, phone) {
  if (phone) await openScreen(page, "Flake");
  else await page.getByRole("button", { name: "Flake", exact: true }).first().click();
  await page.locator(".graph-node[cx]").first().waitFor({ timeout: 20000 });
  const vault = page.getByRole("button", { name: "Whole vault" });
  if (await vault.getAttribute("aria-pressed") !== "true") await vault.click();
  let last = "";
  for (let tries = 0; tries < 30; tries += 1) {
    await page.waitForTimeout(400);
    const now = JSON.stringify((await notesOnScreen(page)).slice(0, 20).map(({ x, y }) => [Math.round(x), Math.round(y)]));
    if (now === last) break;
    last = now;
  }
}
const lit = (page) => page.evaluate(() => { const all = document.querySelectorAll(".graph-node").length, dim = document.querySelectorAll(".graph-node.dim").length; return dim ? all - dim : 0; });
async function graphDesktop(dark) {
  const page = await open({ dark });
  const name = `desktop-${dark ? "dark" : "light"}`;
  await openGraph(page, false);
  await shot(page, `graph-${name}`);
  if (!dark) {
    await check("among hundreds of notes the pointer picks a note only when it is on it", async () => {
      const notes = await notesOnScreen(page);
      assert.ok(notes.length > 300, `${notes.length} notes`);
      // A place 14 pixels from the nearest note, whichever that is.
      const nearest = (x, y) => Math.min(...notes.map((note) => Math.hypot(note.x - x, note.y - y)));
      let gap = null;
      for (const note of notes) for (let turn = 0; turn < 16 && !gap; turn += 1) {
        const [x, y] = [note.x + 14 * Math.cos(turn * Math.PI / 8), note.y + 14 * Math.sin(turn * Math.PI / 8)];
        if (note.r < 13 && nearest(x, y) > 13.9 && x > 300 && x < 1300) gap = { x, y };
      }
      assert.ok(gap, "there is such a place");
      await page.mouse.move(gap.x, gap.y);
      await page.waitForTimeout(150);
      assert.equal(await lit(page), 0, "nothing lights up beside a note");
      const target = notes.find((note) => note.id === "Many/Note 010.md");
      await page.mouse.move(target.x, target.y);
      await page.waitForTimeout(400);
      assert.ok(await lit(page) > 1, "a note and its links light up on it");
      await shot(page, "graph-hover");
      await page.mouse.move(5, 5);
    });
    await check("names appear once the graph is zoomed in", async () => {
      await page.waitForTimeout(1200);
      const groups = await page.locator(".graph-legend button").allTextContents();
      assert.deepEqual((await page.evaluate(() => window.names)).filter((name) => !groups.includes(name)), [], "from far only the groups have names");
      for (let step = 0; step < 7; step += 1) await page.getByRole("button", { name: "Zoom in", exact: true }).click();
      await page.waitForTimeout(800);
      assert.ok((await page.evaluate(() => window.names)).length > 3, "from near");
      await shot(page, "graph-names");
      await page.getByRole("button", { name: "Fit graph" }).click();
    });
    await check("switches for links, similar notes, and similar but not linked", async () => {
      await page.getByRole("button", { name: "Customize" }).click();
      const panel = page.getByRole("region", { name: "Customize Flake" });
      await panel.getByRole("checkbox", { name: "Links between notes" }).waitFor({ timeout: 3000 });
      const label = () => page.locator("svg.graph-hits").getAttribute("aria-label");
      assert.doesNotMatch(await label(), / 0 links/);
      await panel.getByRole("checkbox", { name: "Only similar but not linked" }).check();
      await panel.getByRole("checkbox", { name: "Links between notes" }).uncheck();
      assert.match(await label(), / 0 links/);
      // Many similar notes here link each other, the sails too; the kilns do not.
      await page.waitForTimeout(3000);
      const pairs = Number(await page.locator(".graph-summary dd").nth(2).textContent());
      assert.ok(pairs >= 1 && pairs < 20, `${pairs} pairs that are alike and not linked`);
      await shot(page, "graph-unlinked");
      await panel.getByRole("checkbox", { name: "Similar notes" }).uncheck();
      assert.equal(await panel.getByRole("checkbox", { name: "Only similar but not linked" }).isChecked(), false);
      // It needs the similar notes, so it brings them back.
      await panel.getByRole("checkbox", { name: "Only similar but not linked" }).check();
      assert.equal(await panel.getByRole("checkbox", { name: "Similar notes" }).isChecked(), true);
      await panel.getByRole("button", { name: "Back to the usual look" }).click();
      await panel.getByRole("button", { name: "Close" }).click();
      await page.waitForTimeout(1200);
    });
  }
  await check(`${name}: the note open in the side panel is marked, and reads as a note there`, async () => {
    const target = (await notesOnScreen(page)).find((note) => note.id === "Panel note.md");
    await page.mouse.click(target.x, target.y);
    const panel = page.locator(".beside-editor");
    await panel.locator("h2").waitFor({ timeout: 8000 });
    await page.waitForTimeout(1500);
    await shot(page, `graph-beside-${name}`);
    const { size, caps, top, tags, text, properties } = await panel.evaluate((element) => {
      const heading = element.querySelector(".preview h2"), style = getComputedStyle(heading);
      const card = element.querySelector(".preview .k-frontmatter, .preview .props-fold, .preview details");
      const at = (selector) => element.querySelector(selector)?.getBoundingClientRect().top ?? null;
      return { tags: at(".note-tags"), text: at(".preview .ProseMirror p"), size: parseFloat(style.fontSize), caps: style.textTransform, top: heading.getBoundingClientRect().top, properties: card?.getBoundingClientRect().top ?? null };
    });
    assert.ok(size >= 17 && caps === "none", `${size}px ${caps}`);
    assert.ok(properties !== null && properties > top, `the heading (${top}) is above the properties (${properties})`);
    assert.ok(tags > top && tags < properties && (text === null || text > properties), `title, tags, properties, text: ${top}, ${tags}, ${properties}, ${text}`);
    assert.equal(await page.locator('.graph-node.beside[data-id="Panel note.md"]').count(), 1);
  });
  await page.context().close();
}
async function graphPhone(dark) {
  const page = await open({ phone: true, dark });
  const name = `phone-${dark ? "dark" : "light"}`;
  await openGraph(page, true);
  await shot(page, `graph-${name}`);
  await check(`${name}: the first tap shows a note and its links, the second opens it`, async () => {
    const notes = await notesOnScreen(page);
    // A note with room around it, so that the finger can only mean this one.
    const target = notes.filter((note) => note.id.startsWith("Many/")).map((note) => ({ ...note, room: Math.min(...notes.filter((other) => other !== note).map((other) => Math.hypot(other.x - note.x, other.y - note.y))) }))
      .sort((a, b) => b.room - a.room)[0];
    await page.touchscreen.tap(target.x, target.y);
    await page.waitForTimeout(500);
    assert.equal(await page.locator(".graph-stage").isVisible(), true, "the graph is still there");
    assert.ok(await lit(page) > 1, "the note and its links are lit");
    await shot(page, `graph-${name}-tapped`);
    const now = (await notesOnScreen(page)).find((note) => note.id === target.id);
    await page.touchscreen.tap(now.x, now.y);
    await page.locator(".phone-doc .preview").getByText(target.id.slice(5, -3), { exact: true }).first().waitFor({ timeout: 8000 });
  });
  await page.context().close();
}

// ---- Diagrams and drawings ----
async function diagram(phone, dark) {
  const name = `${phone ? "phone" : "desktop"}-${dark ? "dark" : "light"}`;
  const page = await open({ phone, dark, seed: few });
  await check(`${name}: the diagram editor is a window with its details open`, async () => {
    await openFile(page, "Diagram.md", phone);
    const figure = page.locator(".preview figure.mermaid");
    await figure.locator(".diagram-options summary").click();
    await figure.getByRole("button", { name: "Edit diagram" }).click();
    await page.locator(".mermaid-editor [data-mermaid-node]").first().waitFor({ timeout: 8000 });
    await page.waitForTimeout(500);
    await shot(page, `diagram-${name}`);
    const box = await page.getByRole("dialog", { name: "Diagram" }).boundingBox();
    if (!phone) assert.ok(box.x > 40 && box.y > 30 && box.width < 1380 && box.height < 850, `the note stays around it: ${JSON.stringify(box)}`);
    assert.ok(box.x + box.width <= (phone ? 412 : 1440));
    if (!phone) { await page.mouse.click(8, 450); await page.locator(".mermaid-editor").waitFor({ state: "detached", timeout: 3000 }); }
  });
  await page.context().close();
}
async function drawing(phone) {
  const name = phone ? "phone" : "desktop";
  const page = await open({ phone, seed: few });
  await check(`${name}: a new shape is architect, solid, bold, with round edges`, async () => {
    const path = "Drawing test.excalidraw.md";
    await page.evaluate((file) => window.pkmSpike.host.createDrawing(file), path);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await openFile(page, path, phone);
    await page.locator(".excalidraw canvas.interactive").waitFor({ timeout: 20000 });
    await page.waitForTimeout(800);
    await page.locator('[data-testid="toolbar-rectangle"]').first().evaluate((input) => input.click());
    const box = await page.locator(".excalidraw canvas.interactive").boundingBox();
    await drag(page, { x: box.x + box.width * 0.6, y: box.y + 300 }, { x: box.x + box.width * 0.8, y: box.y + 420 });
    let shape;
    for (let tries = 0; tries < 60 && !shape; tries += 1) {
      await page.waitForTimeout(150);
      shape = await page.evaluate(async (file) => {
        const { host } = window.pkmSpike;
        const note = await host.readNote(file);
        return JSON.parse((await host.readDrawing(note.path, note.source)).scene).elements.find((element) => element.type === "rectangle");
      }, path);
    }
    await shot(page, `drawing-${name}`);
    assert.deepEqual([shape?.roughness, shape?.fillStyle, shape?.strokeStyle, shape?.strokeWidth, !!shape?.roundness], [0, "solid", "solid", 2, true]);
  });
  await page.context().close();
}

const jobs = { canvasDesktop, canvasWheel, canvasPhone: () => canvasPhone(false), canvasPhoneDark: () => canvasPhone(true),
  embedDesktop: () => embeds(false, false), embedDesktopDark: () => embeds(false, true), embedPhone: () => embeds(true, false), embedPhoneDark: () => embeds(true, true),
  graphDesktop: () => graphDesktop(false), graphDesktopDark: () => graphDesktop(true), graphPhone: () => graphPhone(false), graphPhoneDark: () => graphPhone(true),
  diagram: () => diagram(false, false), diagramDark: () => diagram(false, true), diagramPhone: () => diagram(true, false), diagramPhoneDark: () => diagram(true, true),
  drawing: () => drawing(false), drawingPhone: () => drawing(true) };
const wanted = process.argv.slice(2);
const queue = Object.entries(jobs).filter(([name]) => !wanted.length || wanted.includes(name));
// Three at a time; each has a page and a vault of its own.
await Promise.all(Array.from({ length: 3 }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [name, run] = next;
    await run().catch((error) => { failures.push(`${name}: ${error.message}`); console.error(`FAIL ${name}: ${error.stack}`); });
  }
}));

await browser.close();
server.close();
if (failures.length) {
  console.error(`boards probe: ${failures.length} failure(s)\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("boards probe: canvas buttons, wheel, menu, clipboard, arrows, groups, caret and colors, embeds, graph, diagrams and drawings passed");
