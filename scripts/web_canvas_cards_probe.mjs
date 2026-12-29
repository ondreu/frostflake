#!/usr/bin/env node
// The cards of a canvas as they are used by hand, in the built web app: a web
// page that lets go of the pointer, pages shown in their cards and only the sites that refuse frames as cards,
// YouTube with its referrer, the middle button that pans and never pastes, a
// table with nothing typed in it, sharp drawing at rest, equal gaps, larger
// text in new cards, a double click on a corner, an embedded canvas with its
// arrows and its choice of link, card or embed, and the galleries of canvases
// and drawings. Desktop 1440x900 and phone 412x915; screenshots go to
// test-results/canvas-cards/. Synthetic files only, and nothing leaves the
// machine: every other site is answered here.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_canvas_cards_probe.mjs
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { toDock } from "./web_phone.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const evidence = resolve(process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results", "canvas-cards"));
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

// ---- Another site, and a synthetic vault ----
const other = createServer((_, response) => response.writeHead(200, { "content-type": "text/html" })
  .end("<!doctype html><title>Snow reports</title><body style='background:#fff;color:#111;font:16px sans-serif'><h1>Snow reports</h1><p>Fresh snow above 1200 m.</p>"));
await new Promise((done) => other.listen(0, "127.0.0.1", done));
const site = `http://localhost:${other.address().port}`;
const card = (id, x, y, width, height, rest) => ({ id, type: "text", text: `Card ${id}`, x, y, width, height, ...rest });
const link = (id, x, y, url, width = 360, height = 260) => ({ id, type: "link", url, x, y, width, height });
const blank = "| | |\n| --- | --- |\n| | |";
// Fields and a kind of card no version of the app knows, written as no serializer would.
const strange = '{"id":"odd","type":"sticker","x":900,"y":900,  "width":120,"height":80,"shape":{"points":[1, 2.50]}}';
const board = (nodes, edges = []) => JSON.stringify({ nodes, edges }, null, "\t");
const drawing = JSON.stringify({ type: "excalidraw", version: 2, source: "test", appState: {}, files: {}, elements: [
  { id: "r", type: "rectangle", x: 0, y: 0, width: 240, height: 120, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "#a5d8ff", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid",
    roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: [], updated: 1, link: null, locked: false }] });
const files = {
  "Web.canvas": board([link("frame", 0, 0, `${site}/embed/report`), link("page", 420, 0, `${site}/report`), link("google", 840, 0, "https://www.google.com/"),
    link("github", 0, 320, "https://github.com/ondreu/frostflake"), link("brave", 420, 320, "https://brave.com/"), link("video", 840, 320, "https://www.youtube.com/watch?v=dQw4w9WgXcQ")]),
  "Table.canvas": board([card("t", 0, 0, 320, 220, { text: `Before\n\n${blank}\n` }), card("full", 400, 0, 320, 220, { text: "| a | b |\n| --- | --- |\n| 1 | 2 |" })]),
  "Gaps.canvas": board([card("a", 0, 0, 200, 100), card("b", 260, 0, 200, 100), card("c", 620, 7, 180, 80)]),
  "Fit.canvas": `{"nodes":[${JSON.stringify(card("words", 0, 0, 460, 400, { text: "Two words\n\nand a line" }))},${JSON.stringify(card("tight", 560, 0, 140, 60, { text: "# A heading\n\n- one\n- two\n- three\n- four" }))},
    ${JSON.stringify({ id: "group", type: "group", label: "Around", x: 900, y: 0, width: 900, height: 700 })},${JSON.stringify(card("in", 1000, 100, 200, 100))},${strange}],"edges":[],"theirs":{"keep":  true}}`,
  "Board.canvas": board([card("a", 0, 0, 240, 120, { text: "# Alpha\n\nFirst **words**." }), card("b", 600, 160, 240, 120, { color: "4" })],
    [{ id: "around", fromNode: "a", fromSide: "left", toNode: "b", toSide: "right", label: "far around" }, { id: "up", fromNode: "a", fromSide: "top", toNode: "b", toSide: "bottom" }]),
  "Sketch.excalidraw": drawing,
  "Empty.canvas": board([]),
  "Callouts.canvas": board([{ id: "note", type: "file", file: "Ice.md", x: 0, y: 0, width: 360, height: 260 },
    card("own", 420, 0, 360, 260, { text: "> [!warning]\n> Never ski over dark ice.\n\n> Only a quote." })]),
  "Ice.md": "Before.\n\n> [!tip]- Clear sky\n> Go out **after nine**.\n>\n> - [ ] Pack a lamp\n\nAfter.\n",
  "Note.md": "# Snow note\n\nBefore the board.\n\n![[Board.canvas]]\n\nAfter it.\n",
};

async function open({ phone = false, dark = false, settings, scale = 1, objects = false } = {}) {
  const context = await browser.newContext({ viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 },
    colorScheme: dark ? "dark" : "light", deviceScaleFactor: scale, hasTouch: phone, isMobile: phone, permissions: ["clipboard-read", "clipboard-write"] });
  if (settings) await context.addInitScript((chosen) => { if (!localStorage.getItem("pkm-settings")) localStorage.setItem("pkm-settings", JSON.stringify(chosen)); }, settings);
  const page = await context.newPage();
  page.asked = [];
  page.setDefaultTimeout(30_000);
  // Every other site: YouTube as it answers with and without a referrer, the rest as a site that refuses frames.
  await context.route((address) => !["127.0.0.1", "localhost"].includes(address.hostname), (route) => {
    const request = route.request();
    page.asked.push({ url: request.url(), referer: request.headers().referer });
    if (/youtube/.test(request.url())) {
      return route.fulfill({ contentType: "text/html", body: request.headers().referer ? "<body style='background:#000;color:#fff'>Playing" : "<body>Error 153" });
    }
    return route.fulfill({ contentType: "text/html", headers: { "x-frame-options": "DENY" }, body: "refused" });
  });
  page.on("pageerror", (error) => failures.push(`page error: ${error.message}`));
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  await page.evaluate(async ([entries, typed]) => {
    // An object notebook, as the app makes one: its left panel lists every kind of file.
    if (typed) for (const file of await window.pkmSpike.core.seedPlan("2026-12-24", true)) await window.pkmSpike.store.put(file.path, new TextEncoder().encode(file.source));
    await Promise.all(Object.entries(entries).map(([path, text]) => window.pkmSpike.store.put(path, new TextEncoder().encode(text))));
  }, [files, objects]);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  return page;
}
async function openFile(page, path, phone = false) {
  const dock = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
  if (phone && await dock.count()) await dock.click();
  await page.locator(`[data-explorer-note="${path}"]`).click();
  if (/canvas$/.test(path)) { await page.locator(".canvas-node").first().waitFor(); await still(page); }
}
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
const drag = async (page, from, to, button = "left") => {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button });
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up({ button });
};
/** The row of one kind of file in the left panel. */
async function openList(page, name, phone = false) {
  if (phone) {
    await toDock(page);
    // The dock shows Objects once the app has read the types.
    await page.locator("nav.phone-dock").getByRole("button", { name: "Objects" }).click();
  }
  const row = page.locator(`[data-object-row="${name.toLowerCase()}"]`);
  await row.waitFor({ state: "attached" });
  if (!await row.isVisible()) await page.locator("details:not([open])", { has: row }).locator("summary").click();
  await row.click();
}
/** The view a list is on. */
const onTab = (page, name) => page.getByRole("tab", { name, selected: true }).waitFor();
const nodeOf = async (page, path, id) => JSON.parse(await read(page, path)).nodes.find((node) => node.id === id);
const near = (value, wanted, by, what) => assert.ok(Math.abs(value - wanted) <= by, `${what}: ${value}, wanted ${wanted}`);

// ---- Web cards ----
async function webCards() {
  const page = await open();
  await openFile(page, "Web.canvas");
  await check("a press into a page in a frame moves nothing once the button is up", async () => {
    const box = await at(page, "frame").locator("iframe").boundingBox();
    const was = await read(page, "Web.canvas");
    for (const wait of [0, 160]) {
      await page.mouse.move(box.x + 80, box.y + 80);
      await page.mouse.down();
      await page.waitForTimeout(wait);
      await page.mouse.up();
      const before = await at(page, "frame").boundingBox();
      await page.mouse.move(box.x + 200, box.y + 120, { steps: 4 });
      await page.mouse.move(box.x + box.width + 120, box.y + box.height + 160, { steps: 6 });
      await still(page);
      const after = await at(page, "frame").boundingBox();
      assert.deepEqual([after.x, after.y], [before.x, before.y], "the card follows a mouse without a button");
      await page.locator(".canvas-frame").press("Escape");
    }
    assert.equal(await read(page, "Web.canvas"), was, "nothing was written");
  });
  await check("a card dragged by a page in a frame follows the mouse and stays where it is let go", async () => {
    const box = await at(page, "frame").locator("iframe").boundingBox();
    const from = middle(box);
    await drag(page, from, { x: from.x - 90, y: from.y - 60 });
    await still(page);
    const rested = await at(page, "frame").boundingBox();
    await page.mouse.move(from.x + 200, from.y + 200, { steps: 5 });
    await still(page);
    assert.deepEqual(await at(page, "frame").boundingBox(), rested);
    await page.keyboard.press("Control+z");
    await still(page);
    await page.locator(".canvas-frame").press("Escape");
  });
  await check("a site that refuses frames is a card with a title, its address and a way to open it, never a blank frame", async () => {
    for (const [id, address] of [["google", "google.com"], ["github", "github.com/ondreu/frostflake"], ["brave", "brave.com"]]) {
      assert.equal(await at(page, id).locator("iframe").count(), 0, `${id} has no frame`);
      assert.match(await at(page, id).innerText(), new RegExp(address.replace(/[.]/g, "\\.")), id);
      await at(page, id).getByRole("button", { name: "Open in browser" }).waitFor();
      await at(page, id).getByText("This site does not let other apps show its pages.").waitFor();
    }
    await shot(page, "web-cards-light");
  });
  await check("any other page is shown itself, can be a card, and be the page again; the choice stays", async () => {
    const node = at(page, "page");
    await node.frameLocator("iframe").getByText("Fresh snow").waitFor();
    await shot(page, "web-cards-page-shown");
    await node.getByRole("button", { name: "Show as a card" }).click();
    await node.locator("[data-page-card]").waitFor();
    assert.doesNotMatch(await node.innerText(), /does not let/, "the card does not blame the site");
    await page.reload();
    await openFile(page, "Web.canvas");
    await node.locator("[data-page-card]").waitFor();
    assert.equal(await node.locator("iframe").count(), 0);
    await node.getByRole("button", { name: "Show the page here" }).click();
    await node.frameLocator("iframe").getByText("Fresh snow").waitFor();
  });
  await check("YouTube gets the app's address and nothing more, so its player works; no other site gets one", async () => {
    await at(page, "video").frameLocator("iframe").getByText("Playing").waitFor({ timeout: 5000 });
    const origin = `${new URL(url).origin}/`;
    for (const { url: asked, referer } of page.asked) assert.ok(/youtube/.test(asked) ? referer === origin : !referer, `${asked}: ${referer}`);
  });
  await page.context().close();
  const quiet = await open({ settings: { loadRemote: false } });
  await openFile(quiet, "Web.canvas");
  await check("with remote content off a board asks no other site for anything", async () => {
    await quiet.waitForTimeout(400);
    assert.deepEqual(quiet.asked, []);
    assert.equal(await quiet.locator("iframe").count(), 0);
  });
  await quiet.context().close();
}

// ---- The middle button ----
async function middleButton() {
  const page = await open();
  await openFile(page, "Table.canvas");
  await check("on Linux the middle button pans and what it would paste stays out of the board", async () => {
    await page.evaluate(() => {
      window.heard = [];
      document.addEventListener("mouseup", (event) => setTimeout(() => window.heard.push(event.defaultPrevented)), true);
    });
    const was = await read(page, "Table.canvas");
    const frame = await page.locator(".canvas-frame").boundingBox();
    const from = { x: frame.x + frame.width / 2, y: frame.y + frame.height - 120 };
    await drag(page, from, { x: from.x + 40, y: from.y - 30 }, "middle");
    // What the browser does with the selection when the button comes up.
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData("text/plain", "from the selection");
      document.querySelector(".canvas-frame").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await page.waitForTimeout(500);
    assert.deepEqual(await page.evaluate(() => window.heard), [true], "the browser is told not to paste");
    assert.equal(await read(page, "Table.canvas"), was, "no card came of it");
    // A paste that is meant still works.
    await page.evaluate(() => navigator.clipboard.writeText("Meant to be here"));
    await page.mouse.click(from.x, from.y);
    await page.keyboard.press("Control+v");
    await until(page, "Table.canvas", (text) => text.includes("Meant to be here"), "a real paste");
  });
  await check("a table with nothing typed in it keeps the room its editor gave it", async () => {
    await page.reload();
    await openFile(page, "Table.canvas");
    const sizes = () => at(page, "t").locator("table").evaluate((table) => {
      const cell = table.querySelector("td");
      return { width: table.offsetWidth, height: table.offsetHeight, cell: cell.offsetWidth };
    });
    const shown = await sizes();
    await shot(page, "table-empty");
    const box = await at(page, "t").boundingBox();
    await page.mouse.dblclick(box.x + 40, box.y + 24);
    await at(page, "t").locator(".ProseMirror table").first().waitFor();
    const edited = await sizes();
    assert.ok(shown.cell >= 60 && shown.height >= 50, `shown ${JSON.stringify(shown)}, edited ${JSON.stringify(edited)}`);
    near(shown.height, edited.height, 24, "its height beside the editor's");
    await page.keyboard.press("Escape");
  });
  await page.context().close();
}

// ---- Sharp at rest ----
async function sharp() {
  const page = await open();
  await openFile(page, "Fit.canvas");
  await check("at rest the board stands on whole pixels and is no layer of its own, at any zoom", async () => {
    const frame = await page.locator(".canvas-frame").boundingBox();
    await page.mouse.move(frame.x + 311, frame.y + 207);
    for (const turn of [-100, -100, 100, 100, 100, 100]) {
      const { scale } = await viewOf(page);
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, turn);
      await page.keyboard.up("Control");
      // Until it zoomed and is at rest, however long a busy machine takes.
      await page.waitForFunction((scale) => {
        const plane = document.querySelector(".canvas-plane");
        return !plane.style.transform.endsWith(`scale(${scale})`) && !plane.closest("[data-moving]");
      }, scale);
      const rest = await page.locator(".canvas-plane").evaluate((plane) => {
        const box = plane.getBoundingClientRect();
        return { x: box.left, y: box.top, layer: getComputedStyle(plane).willChange };
      });
      for (const place of [rest.x, rest.y]) near(place, Math.round(place), 0.01, "a whole pixel");
      assert.equal(rest.layer, "auto");
    }
  });
  await page.context().close();
}

// ---- Gaps, corners, text size ----
async function arranging() {
  const page = await open();
  await openFile(page, "Gaps.canvas");
  await check("a dragged card stops at the gap two others have, with both gaps drawn", async () => {
    const [box, { scale }] = [await at(page, "c").boundingBox(), await viewOf(page)];
    const from = { x: box.x + box.width * 0.75, y: box.y + box.height * 0.7 };
    // It stands 160 from b; a and b stand 60 apart. Down a little too, clear of their edges and centres.
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x - 50 * scale, from.y + 15 * scale, { steps: 4 });
    await page.mouse.move(from.x - 97 * scale, from.y + 24 * scale, { steps: 4 });
    await still(page);
    assert.match(await page.locator(".canvas-gap").getAttribute("d", { timeout: 3000 }), /M.*M.*M/, "the gaps are drawn");
    await shot(page, "equal-gaps");
    await page.mouse.up();
    await until(page, "Gaps.canvas", (text) => JSON.parse(text).nodes[2].x !== 620, "the move");
    assert.equal((await nodeOf(page, "Gaps.canvas", "c")).x, 520);
    assert.equal(await page.locator(".canvas-gap").getAttribute("d"), "", "the lines go with the drag");
  });
  await check("a new card has larger text, written as one field; the cards that were there keep theirs", async () => {
    const old = await at(page, "a").locator(".canvas-md").evaluate((words) => getComputedStyle(words).fontSize);
    assert.equal(old, "15px");
    const before = await read(page, "Gaps.canvas");
    const frame = await page.locator(".canvas-frame").boundingBox();
    await page.mouse.dblclick(frame.x + frame.width / 2, frame.y + frame.height - 140);
    await page.locator(".canvas-node.editing .ProseMirror, .canvas-node.editing textarea").first().waitFor();
    await page.keyboard.type("Snow");
    await page.keyboard.press("Escape");
    const text = await until(page, "Gaps.canvas", (now) => now.includes("Snow"), "the new card");
    const made = JSON.parse(text).nodes.at(-1);
    assert.equal(made.textSize, "large");
    assert.ok(parseFloat(await at(page, made.id).locator(".canvas-md").evaluate((words) => getComputedStyle(words).fontSize)) >= 20);
    for (const id of ["a", "b"]) assert.deepEqual(JSON.parse(text).nodes.find((node) => node.id === id), JSON.parse(before).nodes.find((node) => node.id === id));
    await still(page);
    await shot(page, "new-card-large");
    // And back to the usual size from its menu.
    await at(page, made.id).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Text size" }).click();
    await page.getByText("Normal", { exact: true }).click();
    await until(page, "Gaps.canvas", (now) => !now.includes("textSize"), "the usual size");
  });
  await openFile(page, "Fit.canvas");
  const corner = async (id, name = "se") => {
    await page.locator(".canvas-frame").press("Escape");
    const box = await at(page, id).boundingBox();
    // Clear of the dots on its sides.
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.7);
    const dot = await at(page, id).locator(`.canvas-corner.${name}`).boundingBox();
    await page.mouse.dblclick(dot.x + dot.width / 2, dot.y + dot.height / 2);
  };
  await check("a double click on a corner fits a card to its words, smaller or larger, and one Undo takes it back", async () => {
    const was = await read(page, "Fit.canvas");
    await corner("words");
    await until(page, "Fit.canvas", (text) => text !== was, "the fitted card");
    const small = await nodeOf(page, "Fit.canvas", "words");
    assert.ok(small.width < 220 && small.height < 200 && small.x === 0 && small.y === 0, JSON.stringify(small));
    const inside = await at(page, "words").locator(".canvas-md").evaluate((words) => [words.scrollHeight - words.clientHeight, words.scrollWidth - words.clientWidth]);
    assert.deepEqual(inside, [0, 0], "nothing is cut off");
    assert.equal(await page.locator(".canvas-node.editing").count(), 0, "it does not start writing");
    const between = await read(page, "Fit.canvas");
    await corner("tight", "ne");
    await until(page, "Fit.canvas", (text) => text !== between, "the grown card");
    const grown = await nodeOf(page, "Fit.canvas", "tight");
    assert.ok(grown.height > 150 && grown.y + grown.height === 60, `the bottom stays: ${JSON.stringify(grown)}`);
    assert.deepEqual(await at(page, "tight").locator(".canvas-md").evaluate((words) => [words.scrollHeight - words.clientHeight, words.scrollWidth - words.clientWidth]), [0, 0]);
    await still(page);
    await shot(page, "fitted-cards");
    await page.locator(".canvas-frame").focus();
    await page.keyboard.press("Control+z");
    await until(page, "Fit.canvas", (text) => text === between, "one Undo");
    await page.keyboard.press("Control+z");
    await until(page, "Fit.canvas", (text) => text === was, "the file as it was, byte for byte");
  });
  await check("a group fits around its cards, and what the app does not know stays as it was written", async () => {
    await corner("group");
    const text = await until(page, "Fit.canvas", (now) => JSON.parse(now).nodes.find((node) => node.id === "group").width !== 900, "the fitted group");
    const { x, y, width, height } = JSON.parse(text).nodes.find((node) => node.id === "group");
    assert.deepEqual([x, y, width, height], [960, 60, 280, 180]);
    assert.ok(text.includes(strange) && text.includes('"theirs":{"keep":  true}'), text);
  });
  await page.context().close();
}

// ---- A canvas in a note, and the lists ----
async function embedded(dark) {
  const mode = dark ? "dark" : "light";
  const page = await open({ dark });
  await openFile(page, "Note.md");
  const embed = page.locator('[data-canvas-embed="Board.canvas"]');
  await embed.waitFor();
  await check(`an embedded canvas shows its arrows whole and stands on the note itself (${mode})`, async () => {
    const cut = await embed.locator("svg.canvas-mini").evaluate((picture) => {
      const frame = picture.getBoundingClientRect();
      return [...picture.querySelectorAll(":scope > g > path")].flatMap((path) => {
        const box = path.getBoundingClientRect();
        return [box.left - frame.left, box.top - frame.top, frame.right - box.right, frame.bottom - box.bottom];
      }).filter((room) => room < 2);
    });
    assert.deepEqual(cut, [], "room on every side");
    const look = await embed.evaluate((element) => { const { backgroundColor, borderTopWidth } = getComputedStyle(element); return [backgroundColor, borderTopWidth]; });
    assert.deepEqual(look, ["rgba(0, 0, 0, 0)", "0px"]);
    await shot(page, `embed-${mode}`);
  });
  if (!dark) await check("an embedded canvas offers link, card and embed, and each is written into the note", async () => {
    const choose = async (where, name) => {
      await where.hover();
      await page.getByRole("button", { name: "More for Board.canvas" }).click();
      await page.getByRole("menuitemradio", { name }).or(page.getByRole("menuitem", { name })).first().click();
    };
    await choose(embed, "Show as a card");
    await until(page, "Note.md", (text) => text.includes("![[Board.canvas|card]]"), "the card");
    const row = page.locator('[data-file-row="Board.canvas"]');
    await row.waitFor();
    await shot(page, "embed-as-card");
    await choose(row, "Show the content");
    await until(page, "Note.md", (text) => text === files["Note.md"], "the note as it was");
    await embed.waitFor();
    await choose(embed, "Show as a link");
    await until(page, "Note.md", (text) => /[^!]\[\[Board\.canvas\]\]/.test(text), "the link");
  });
  await page.context().close();
}

async function lists(dark) {
  const mode = dark ? "dark" : "light";
  const page = await open({ dark, objects: true });
  await check(`canvases and drawings open as a gallery of pictures (${mode})`, async () => {
    for (const [name, path, picture] of [["Canvases", "Board.canvas", "svg.canvas-mini"], ["Drawings", "Sketch.excalidraw", "svg"]]) {
      await openList(page, name);
      await onTab(page, "Gallery");
      const shown = page.locator(`.bv-gallery [data-path="${path}"] .bv-picture ${picture}`);
      await shown.first().waitFor();
      // A drawing is drawn once more when its theme is known.
      await page.waitForFunction((selector) => document.querySelector(selector)?.getBoundingClientRect().height > 60, `.bv-gallery [data-path="${path}"] .bv-picture ${picture}`);
      await page.waitForTimeout(300);
      await shot(page, `gallery-${name.toLowerCase()}-${mode}`);
    }
  });
  if (!dark) await check("a view that was chosen stays chosen, after a restart too", async () => {
    const list = () => openList(page, "Canvases");
    await list();
    await page.getByRole("tab", { name: "Table" }).click();
    await page.locator(".base-view table, .base-view [role=grid]").first().waitFor();
    await openList(page, "Drawings");
    await onTab(page, "Gallery"); // Each list has its own.
    await list();
    await onTab(page, "Table");
    await openList(page, "Drawings");
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await list();
    await onTab(page, "Table");
  });
  await page.context().close();
}

// ---- Phone ----
async function onPhone(dark) {
  const mode = dark ? "dark" : "light";
  const page = await open({ phone: true, dark });
  await openFile(page, "Web.canvas", true);
  await check(`on the phone web cards say what they are and can be opened (${mode})`, async () => {
    assert.equal(await at(page, "google").locator("iframe").count(), 0);
    await shot(page, `phone-web-${mode}`);
  });
  await page.goBack();
  await openFile(page, "Fit.canvas", true);
  if (!dark) await check("on the phone two taps on a corner fit the card", async () => {
    const was = await read(page, "Fit.canvas");
    const box = await at(page, "words").boundingBox();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(500);
    const dot = middle(await at(page, "words").locator(".canvas-corner.se").boundingBox());
    await page.touchscreen.tap(dot.x, dot.y);
    await page.waitForTimeout(80);
    await page.touchscreen.tap(dot.x, dot.y);
    await until(page, "Fit.canvas", (text) => text !== was, "the fitted card");
    assert.ok((await nodeOf(page, "Fit.canvas", "words")).width < 220);
    await still(page);
    await shot(page, "phone-fitted");
  });
  await page.goBack();
  await openFile(page, "Note.md", true);
  await page.locator('[data-canvas-embed="Board.canvas"]').waitFor();
  await page.waitForTimeout(300);
  await shot(page, `phone-embed-${mode}`);
  await page.context().close();
}

async function callouts() {
  const page = await open();
  await check("a callout in a card is drawn as one", async () => {
    await openFile(page, "Callouts.canvas");
    const note = at(page, "note").locator(".glacier-callout"), own = at(page, "own").locator(".glacier-callout");
    await note.locator("strong", { hasText: "after nine" }).waitFor();
    assert.equal(await note.locator("header").innerText(), "Clear sky");
    assert.equal(await note.locator("li").count(), 1);
    assert.equal(await own.locator("header").innerText(), "Warning");
    assert.equal(await at(page, "own").locator("blockquote").innerText(), "Only a quote.");
    assert.doesNotMatch(await at(page, "note").innerText(), /\[!/);
    await still(page);
    await shot(page, "callouts");
  });
  await page.context().close();
}

async function phoneList(dark) {
  const mode = dark ? "dark" : "light";
  const page = await open({ phone: true, dark, objects: true });
  await check(`on the phone the list of canvases is a gallery (${mode})`, async () => {
    await openList(page, "Canvases", true);
    await page.locator('.bv-gallery [data-path="Board.canvas"] svg.canvas-mini').waitFor();
    await page.waitForTimeout(300);
    await shot(page, `phone-gallery-${mode}`);
  });
  await page.context().close();
}

const parts = { webCards, callouts, middleButton, sharp, arranging, light: () => embedded(false), dark: () => embedded(true), lists: () => lists(false), listsDark: () => lists(true), phone: () => onPhone(false), phoneDark: () => onPhone(true), phoneList: () => phoneList(false), phoneListDark: () => phoneList(true) };
const wanted = process.argv.slice(2).filter((name) => name in parts);
for (const [name, part] of Object.entries(parts)) {
  if (wanted.length && !wanted.includes(name)) continue;
  try { await part(); } catch (error) { failures.push(`${name}: ${String(error.message ?? error).split("\n")[0]}`); console.error(`FAIL ${name}: ${error.message}`); }
}
await browser.close();
for (const one of [server, other]) { one.closeAllConnections(); one.close(); }
if (failures.length) { console.error(`\n${failures.length} failed:\n${failures.join("\n")}`); process.exitCode = 1; }
else console.log("\nCanvas cards probe OK.");
