#!/usr/bin/env node
// The canvas editor on a synthetic OPFS vault in the built web app: full
// panel, icon toolbar, connection dots, resize corners, snap guides,
// selection and Delete, stored edge sides, Markdown on cards, a background
// that pans and zooms, no instructional text, and byte-preserving writes of
// Obsidian-shaped files. Desktop 1440x900 and phone 412x915, light and dark;
// screenshots go to test-results/canvas-probe/. Synthetic files only.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_canvas_probe.mjs
import assert from "node:assert/strict";
import { createReadStream, readFileSync } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
const evidence = join(root, "test-results", "canvas-probe");
await mkdir(evidence, { recursive: true });
const require = createRequire(join(root, "apps/web/package.json"));
const { chromium } = require("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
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
  catch (error) { failures.push(`${name}: ${error.message ?? error}`); console.error(`FAIL ${name}: ${error.stack ?? error}`); }
}

const fixture = (name) => readFileSync(join(root, "crates/pkm-core/tests/fixtures/canvas", name), "utf8");
const BOARD = "Board.canvas";
const PLAIN = "Plain.canvas";
const seed = {
  [BOARD]: fixture("project-board.canvas"),
  [PLAIN]: fixture("pretty-printed.canvas"),
  "Projects/Canvas editor.md": "# Canvas editor\n\nThe **plan**:\n\n- dots\n- corners\n",
  "Notes/Second.md": "# Second\n\nA second note.\n",
};
const GOALS = "0f1e2d3c4b5a6978";
const NOTE = "98a7b6c5d4e3f201";
const LINK = "1122334455667788";
const BLOCKED = "aabbccddeeff0011";

const read = (page, path) => page.evaluate(async (at) => {
  const found = await window.pkmSpike.store.read(at);
  return found ? new TextDecoder().decode(found.bytes) : null;
}, path);
/** Waits until the file satisfies `predicate`, and returns its text. */
async function until(page, path, predicate, what) {
  const deadline = Date.now() + 10000;
  let text = null;
  while (Date.now() < deadline) {
    text = await read(page, path);
    if (text !== null && predicate(text)) return text;
    await page.waitForTimeout(100);
  }
  throw new Error(`timed out waiting for ${what}; file is ${text}`);
}
const nodeIn = (text, id) => JSON.parse(text).nodes.find((node) => node.id === id);
/** The changed middle between two texts, as [start, endBefore, endAfter]. */
function changed(before, after) {
  let start = 0;
  while (start < before.length && before[start] === after[start]) start += 1;
  let [a, b] = [before.length, after.length];
  while (a > start && b > start && before[a - 1] === after[b - 1]) { a -= 1; b -= 1; }
  return [start, a, b];
}
/** The line of the file that holds `"id":"<id>"`, start and end offsets. */
function lineOf(text, id) {
  const at = text.indexOf(`"id":"${id}"`) >= 0 ? text.indexOf(`"id":"${id}"`) : text.indexOf(`"id": "${id}"`);
  const start = text.lastIndexOf("\n", at) + 1;
  const end = text.indexOf("\n", at);
  return [start, end < 0 ? text.length : end];
}

async function openCanvas(page, path, phone) {
  const dock = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
  if (phone && await dock.count()) await dock.click();
  await page.locator(`[data-explorer-note="${path}"]`).click();
  await page.locator(".canvas-frame .canvas-node").first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(400);
}
async function newPage({ phone, dark }) {
  const page = await browser.newPage({
    viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 },
    colorScheme: dark ? "dark" : "light",
    deviceScaleFactor: 1,
  });
  page.on("pageerror", (error) => failures.push(`page error: ${error.message}`));
  // Link cards point at web pages; the probe never leaves this machine.
  await page.route((address) => !address.href.startsWith("http://127.0.0.1"), (route) => route.abort());
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  await page.evaluate(async (files) => {
    for (const [path, source] of Object.entries(files)) await window.pkmSpike.store.put(path, new TextEncoder().encode(source));
  }, seed);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  return page;
}
const card = (page, id) => page.locator(`.canvas-node[data-id="${id}"]`);
/** A text card is edited by the lazily loaded note editor, not by a textarea. */
const cardEditor = (scope) => scope.getByLabel("Card text").locator(".ProseMirror");
const center = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const shot = (page, name) => page.screenshot({ path: join(evidence, `${name}.png`) });
async function drag(page, from, to, { steps = 8, before, during, button = "left" } = {}) {
  await page.mouse.move(from.x, from.y);
  if (before) await before();
  await page.mouse.down({ button });
  await page.mouse.move(to.x, to.y, { steps });
  if (during) await during();
  await page.mouse.up({ button });
}
/** Waits until nothing on the canvas glides any more. */
const still = (page) => page.evaluate(async () => {
  const look = () => [...document.querySelectorAll(".canvas-plane, .canvas-node")].map((element) => element.getAttribute("style")).join();
  let same = 0;
  for (let last = look(); same < 4;) {
    await new Promise(requestAnimationFrame);
    const now = look();
    same = now === last ? same + 1 : 0;
    last = now;
  }
});
const scaleOf = (page) => page.evaluate(() =>
  Number(/scale\(([\d.e-]+)\)/.exec(document.querySelector(".canvas-plane").style.transform)?.[1] ?? 1));

// ---- Layout on desktop and phone, light and dark (findings 1, 2, 9, 10) ----
for (const phone of [false, true]) {
  for (const dark of [false, true]) {
    const name = `${phone ? "phone" : "desktop"}-${dark ? "dark" : "light"}`;
    const page = await newPage({ phone, dark });
    await openCanvas(page, BOARD, phone);
    await check(`${name}: the canvas fills the panel to its bottom (1)`, async () => {
      const geometry = await page.evaluate(() => {
        const box = (selector) => document.querySelector(selector)?.getBoundingClientRect();
        const frame = box(".canvas-frame");
        const scroll = box(".doc-scroll") ?? box(".phone-doc");
        return { frame: frame && [frame.top, frame.bottom, frame.width], scroll: scroll && [scroll.bottom, scroll.width], height: innerHeight };
      });
      assert.ok(geometry.frame, "a frame");
      assert.ok(Math.abs(geometry.frame[1] - Math.min(geometry.scroll?.[0] ?? geometry.height, geometry.height)) <= 2,
        `frame bottom ${geometry.frame[1]} vs panel ${geometry.scroll?.[0]} / window ${geometry.height}`);
      assert.ok(geometry.frame[1] - geometry.frame[0] > (phone ? 700 : 600), `tall: ${geometry.frame[1] - geometry.frame[0]}`);
      if (geometry.scroll) assert.ok(Math.abs(geometry.frame[2] - geometry.scroll[1]) <= 2, "full width");
    });
    await check(`${name}: an icon toolbar and zoom controls, no labels (2)`, async () => {
      const toolbar = page.getByRole("toolbar", { name: "Canvas tools" });
      for (const label of ["Add text card", "Add note card", "Add media or file card", "Add tasks or a Hearth card", "Add group", "Add link card", "Undo", "Redo"]) {
        const button = toolbar.getByRole("button", { name: label, exact: true });
        assert.equal(await button.count(), 1, label);
        assert.equal((await button.textContent()).trim(), "", `${label} has no text`);
        assert.ok((await button.getAttribute("title")).startsWith(label), `${label} has a tooltip`);
      }
      const zoom = page.getByRole("group", { name: "Zoom" });
      for (const label of ["Zoom in", "Zoom out", "Zoom to fit", "Reset zoom"]) {
        assert.equal(await zoom.getByRole("button", { name: label, exact: true }).count(), 1, label);
      }
      const frame = await page.locator(".canvas-frame").boundingBox();
      const bar = await toolbar.boundingBox();
      assert.ok(bar.y + bar.height <= frame.y + frame.height && bar.x >= frame.x && bar.x + bar.width <= frame.x + frame.width, "inside the frame");
      if (phone) assert.ok(bar.height >= 44, "touch-sized");
    });
    await check(`${name}: no instructional text; counts only in the zoom tooltip (10)`, async () => {
      const textShown = await page.locator(".canvas-view").evaluate((element) => element.innerText);
      assert.doesNotMatch(textShown, /Drag a card|double-click|connections|cards,/i, textShown);
      assert.equal(await page.locator(".canvas-hint, .base-count, .canvas-view .instruction").count(), 0);
      assert.match(await page.getByRole("button", { name: "Zoom to fit" }).getAttribute("title"), /5 cards, 3 connections/);
    });
    await check(`${name}: a faint dot grid that moves with panning and zoom (9)`, async () => {
      const background = () => page.locator(".canvas-texture").evaluate((element) => {
        const style = getComputedStyle(element);
        const place = new DOMMatrix(style.transform);
        return { image: style.backgroundImage, position: `${place.e} ${place.f}`, size: place.a };
      });
      const start = await background();
      assert.match(start.image, /radial-gradient/);
      const frame = await page.locator(".canvas-frame").boundingBox();
      const empty = { x: frame.x + 30, y: frame.y + frame.height * 0.7 };
      await drag(page, empty, { x: empty.x + 37, y: empty.y - 23 }, { button: "middle" });
      const panned = await background();
      assert.notEqual(panned.position, start.position, "panning moves the grid");
      await page.getByRole("button", { name: "Zoom in" }).click();
      await still(page);
      const zoomed = await background();
      assert.notEqual(zoomed.size, panned.size, "zoom scales the grid");
      await page.getByRole("button", { name: "Zoom to fit" }).click();
      await still(page);
    });
    await check(`${name}: Markdown on text and note cards (8)`, async () => {
      const goals = card(page, GOALS);
      assert.equal(await goals.locator("h1").textContent(), "Goals");
      assert.equal(await goals.locator("li").count(), 3);
      assert.equal(await goals.locator("strong").textContent(), "canvas");
      assert.equal(await goals.locator('input[type="checkbox"]').count(), 2);
      assert.equal(await card(page, BLOCKED).locator("code").textContent(), "planner");
      await card(page, NOTE).locator("h1").waitFor();
      assert.equal(await card(page, NOTE).locator("h1").textContent(), "Canvas editor");
      assert.equal(await card(page, NOTE).locator("li").count(), 2);
    });
    await shot(page, `${name}-open`);
    await check(`${name}: a selected card shows an accent outline, dots and corners (3, 4, 6)`, async () => {
      const blocked = card(page, BLOCKED);
      const box = await blocked.boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForFunction((id) => document.querySelector(`.canvas-node[data-id="${id}"]`)?.classList.contains("selected"), BLOCKED);
      const outline = await blocked.locator(".canvas-card").evaluate((element) => getComputedStyle(element).boxShadow);
      assert.match(outline, /rgb/, outline);
      assert.equal(await blocked.locator(".canvas-corner").count(), 4);
      await page.waitForFunction((id) => getComputedStyle(document.querySelector(`.canvas-node[data-id="${id}"] .canvas-dot.right`)).opacity === "1", BLOCKED);
      assert.equal(await page.getByRole("toolbar", { name: "Selection" }).count(), 1);
    });
    await shot(page, `${name}-selected`);
    await page.close();
  }
}

// ---- Editing on desktop (findings 3-8, 11) ----
{
  const page = await newPage({ phone: false, dark: false });
  await openCanvas(page, BOARD, false);
  const original = await read(page, BOARD);
  let current = original;

  await check("a card moves and snaps to another card's edge, with a guide; only its x and y change (5, 11)", async () => {
    const scale = await scaleOf(page);
    const box = await card(page, BLOCKED).boundingBox();
    const from = center(box);
    let guides = 0;
    // 3 px right of the Goals card's left edge (both start at x -480): it snaps back.
    await drag(page, from, { x: from.x + 3, y: from.y + 120 * scale }, {
      during: async () => {
        guides = await page.locator(".canvas-guide:not([d=''])").count();
        await shot(page, "desktop-light-snap-guide");
      },
    });
    assert.ok(guides > 0, "a guide shows while dragging");
    current = await until(page, BOARD, (text) => nodeIn(text, BLOCKED).y !== -60, "the move");
    const moved = nodeIn(current, BLOCKED);
    assert.equal(moved.x, -480, "snapped to the Goals card's left edge");
    assert.equal(await page.locator(".canvas-guide:not([d=''])").count(), 0, "guides go when the drag ends");
    const [start, endBefore] = changed(original, current);
    const [lineStart, lineEnd] = lineOf(original, BLOCKED);
    assert.ok(start >= lineStart && endBefore <= lineEnd, "only the card's own line changed");
    assert.equal(original.replace(`"y":-60,`, `"y":${moved.y},`), current, "only y changed, in place");
  });

  await check("Alt turns snapping off (5)", async () => {
    const before = current;
    const scale = await scaleOf(page);
    const from = center(await card(page, BLOCKED).boundingBox());
    let guides = -1;
    await drag(page, from, { x: from.x + 7 * scale, y: from.y + 13 * scale }, {
      before: () => page.keyboard.down("Alt"),
      during: async () => { guides = await page.locator(".canvas-guide:not([d=''])").count(); },
    });
    await page.keyboard.up("Alt");
    assert.equal(guides, 0, "no guides with Alt");
    current = await until(page, BOARD, (text) => text !== before, "the Alt move");
    const moved = nodeIn(current, BLOCKED);
    assert.ok(moved.x % 20 !== 0 || moved.y % 20 !== 0, `not on the grid: ${moved.x}, ${moved.y}`);
  });

  await check("a selected card resizes from a corner, never below the minimum (4)", async () => {
    const blocked = card(page, BLOCKED);
    await blocked.click({ position: { x: 10, y: 10 } });
    const corner = await blocked.locator(".canvas-corner.se").boundingBox();
    const before = nodeIn(current, BLOCKED);
    await drag(page, center(corner), { x: center(corner).x + 60, y: center(corner).y + 40 });
    current = await until(page, BOARD, (text) => nodeIn(text, BLOCKED).width !== before.width, "the resize");
    const grown = nodeIn(current, BLOCKED);
    assert.ok(grown.width > before.width && grown.height > before.height, JSON.stringify(grown));
    assert.equal([grown.x, grown.y].join(), [before.x, before.y].join(), "the top-left corner stays");
    const corner2 = await blocked.locator(".canvas-corner.se").boundingBox();
    await drag(page, center(corner2), { x: center(corner2).x - 900, y: center(corner2).y - 900 });
    current = await until(page, BOARD, (text) => nodeIn(text, BLOCKED).width !== grown.width, "the shrink");
    const small = nodeIn(current, BLOCKED);
    assert.deepEqual([small.width, small.height], [60, 40], "the minimum size");
  });

  await check("dragging from a connection dot to a card's side stores both sides (3, 7)", async () => {
    const goals = card(page, GOALS);
    const goalsBox = await goals.boundingBox();
    await page.mouse.move(goalsBox.x + goalsBox.width / 2, goalsBox.y + goalsBox.height / 2);
    const dot = goals.locator(".canvas-dot.bottom");
    await page.waitForFunction((id) => getComputedStyle(document.querySelector(`.canvas-node[data-id="${id}"] .canvas-dot.bottom`)).opacity === "1", GOALS);
    const target = await card(page, LINK).boundingBox();
    const edgesBefore = JSON.parse(current).edges.length;
    await drag(page, center(await dot.boundingBox()), { x: target.x + target.width / 2, y: target.y + 4 }, {
      steps: 12,
      during: async () => {
        assert.equal(await page.locator(".canvas-edge-pending").count(), 1, "the edge follows the pointer");
        await shot(page, "desktop-light-connecting");
      },
    });
    current = await until(page, BOARD, (text) => JSON.parse(text).edges.length === edgesBefore + 1, "the new edge");
    const edge = JSON.parse(current).edges.at(-1);
    assert.deepEqual([edge.fromNode, edge.fromSide, edge.toNode, edge.toSide], [GOALS, "bottom", LINK, "top"]);
    assert.match(edge.id, /^[0-9a-f]{16}$/);
  });

  await check("Shift and a drag rectangle on the background select the cards it touches (6)", async () => {
    const frame = await page.locator(".canvas-frame").boundingBox();
    const note = center(await card(page, NOTE).boundingBox());
    await drag(page, { x: frame.x + 24, y: frame.y + 24 }, note, {
      before: () => page.keyboard.down("Shift"),
      during: async () => assert.equal(await page.locator(".canvas-marquee").count(), 1, "the rectangle shows"),
    });
    await page.keyboard.up("Shift");
    const picked = await page.locator(".canvas-node.selected").evaluateAll((nodes) => nodes.map((node) => node.dataset.id));
    assert.ok(picked.includes(GOALS) && picked.includes(NOTE), picked.join());
    assert.equal(picked.includes("a1b2c3d4e5f60718"), false, "the group is not wholly inside");
    assert.equal(await page.locator(".canvas-marquee").count(), 0);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".canvas-node.selected").count(), 0, "Escape clears the selection");
  });

  await check("Shift-click selects several; Delete removes them; Undo and Redo restore the bytes (6)", async () => {
    const beforeDelete = current;
    await card(page, BLOCKED).click({ position: { x: 10, y: 10 } });
    await page.keyboard.down("Shift");
    await card(page, LINK).click({ position: { x: 10, y: 30 } });
    await page.keyboard.up("Shift");
    assert.equal(await page.locator(".canvas-node.selected").count(), 2);
    await page.keyboard.press("Delete");
    current = await until(page, BOARD, (text) => !nodeIn(text, BLOCKED) && !nodeIn(text, LINK), "the deletion");
    const afterDelete = current;
    assert.equal(JSON.parse(current).edges.some((edge) => [BLOCKED, LINK].includes(edge.fromNode) || [BLOCKED, LINK].includes(edge.toNode)), false);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    current = await until(page, BOARD, (text) => text === beforeDelete, "undo to the exact bytes");
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    current = await until(page, BOARD, (text) => text === afterDelete, "redo to the exact bytes");
    await page.locator(".canvas-frame").focus();
    await page.keyboard.press("Control+z");
    current = await until(page, BOARD, (text) => text === beforeDelete, "Ctrl+Z");
  });

  await check("an edge selected by click shows the accent and gets a color (6)", async () => {
    const edge = page.locator(`.canvas-edge[data-id="e1e2e3e4e5e6e7e8"] .canvas-edge-hit`);
    const box = await edge.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.locator('.canvas-edge.selected[data-id="e1e2e3e4e5e6e7e8"]').waitFor();
    const stroke = await page.locator('.canvas-edge.selected .canvas-edge-line').evaluate((element) => getComputedStyle(element).stroke);
    assert.notEqual(stroke, "none");
    const bar = page.getByRole("toolbar", { name: "Selection" });
    await bar.getByRole("button", { name: "Color" }).click();
    await bar.getByRole("button", { name: "Green" }).click();
    current = await until(page, BOARD, (text) => JSON.parse(text).edges.find((item) => item.id === "e1e2e3e4e5e6e7e8").color === "4", "the edge color");
  });

  await check("double-click edits a text card in the note editor; Ctrl+Enter commits it (8)", async () => {
    const goals = card(page, GOALS);
    await goals.dblclick({ position: { x: 20, y: 20 } });
    // A card is edited with the note editor, not a textarea: what is shown
    // is the rendered Markdown, and the saved bytes are the card's text.
    const editor = cardEditor(goals);
    await editor.waitFor();
    assert.match(await editor.innerText(), /Ship the canvas editor/, "WYSIWYG text");
    assert.doesNotMatch(await editor.innerText(), /\*\*|^#/m, "no Markdown syntax");
    await editor.focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" Now *with* a [link](https://example.org/)");
    await page.keyboard.press("Control+Enter");
    current = await until(page, BOARD, (text) => nodeIn(text, GOALS).text.includes("*with*"), "the text edit");
    assert.match(nodeIn(current, GOALS).text, /Now \*with\* a \[link\]\(https:\/\/example\.org\/\)\n$/, "the saved .canvas text");
    await goals.locator("em").waitFor();
    assert.equal(await goals.locator("a").last().getAttribute("href"), "https://example.org/");
  });

  await check("the toolbar adds text, note, group and link cards (2)", async () => {
    const tools = page.getByRole("toolbar", { name: "Canvas tools" });
    let count = JSON.parse(current).nodes.length;
    await tools.getByRole("button", { name: "Add text card" }).click();
    const editor = cardEditor(page.getByRole("region", { name: "Canvas" }));
    await editor.waitFor();
    await editor.focus();
    await page.keyboard.type("Fresh card");
    await page.keyboard.press("Control+Enter");
    current = await until(page, BOARD, (text) => JSON.parse(text).nodes.some((node) => node.text?.trim() === "Fresh card"), "the new text card");
    assert.match(JSON.parse(current).nodes.find((node) => node.text?.trim() === "Fresh card").text, /^Fresh card\n$/, "the saved .canvas text");
    count += 1;
    await tools.getByRole("button", { name: "Add note card" }).click();
    const find = page.getByRole("dialog", { name: "Add note card" }).getByRole("searchbox");
    await find.fill("Second");
    await page.getByRole("option", { name: /Second/ }).waitFor();
    await find.press("Enter");
    current = await until(page, BOARD, (text) => JSON.parse(text).nodes.some((node) => node.file === "Notes/Second.md"), "the note card");
    const added = JSON.parse(current).nodes.find((node) => node.file === "Notes/Second.md");
    await card(page, added.id).locator("h1").waitFor();
    assert.equal(await card(page, added.id).locator("h1").textContent(), "Second");
    await tools.getByRole("button", { name: "Add group" }).click();
    current = await until(page, BOARD, (text) => JSON.parse(text).nodes.length === count + 2, "the group");
    assert.equal(JSON.parse(current).nodes.at(-1).type, "group");
    await tools.getByRole("button", { name: "Add link card" }).click();
    const address = page.getByLabel("Web address");
    await address.fill("https://example.org/page");
    await address.press("Enter");
    current = await until(page, BOARD, (text) => JSON.parse(text).nodes.some((node) => node.url === "https://example.org/page"), "the link card");
    assert.equal(await read(page, BOARD), current);
    assert.ok(current.startsWith("{\n\t\"nodes\":[\n\t\t{\"id\""), "Obsidian's layout stays");
  });
  await shot(page, "desktop-light-edited");
  await page.close();
}

// The editor's own menus must be usable inside a transformed canvas card (12).
{
  const page = await newPage({ phone: false, dark: false });
  await openCanvas(page, BOARD, false);
  await check("the card editor's format bar does not cover its text (12)", async () => {
    const goals = card(page, GOALS);
    await goals.dblclick({ position: { x: 20, y: 20 } });
    const editor = cardEditor(goals);
    await editor.waitFor();
    await editor.focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" More words so the card is full of text to read");
    await page.waitForTimeout(500);
    const overlap = await page.evaluate(() => {
      const bar = document.querySelector(".canvas-formatbar .format-bar")?.getBoundingClientRect();
      const unit = document.querySelector(".canvas-card-editor")?.getBoundingClientRect();
      return bar && unit ? Math.max(0, Math.min(bar.bottom, unit.bottom) - Math.max(bar.top, unit.top)) : null;
    });
    assert.equal(overlap, 0, `the format bar covers ${overlap}px of the card`);
  });
  await check("the card editor's slash menu stays on screen (12)", async () => {
    const editor = cardEditor(page.getByRole("region", { name: "Canvas" }));
    await editor.focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/");
    await page.locator(".slash-menu").waitFor();
    const menu = await page.evaluate(() => {
      const rect = document.querySelector(".slash-menu").getBoundingClientRect();
      return { bottom: rect.bottom, right: rect.right, height: innerHeight, width: innerWidth };
    });
    assert.ok(menu.bottom <= menu.height - 4 && menu.right <= menu.width - 4, JSON.stringify(menu));
    await page.keyboard.press("Escape");
  });
  await page.close();
}

// ---- An edge without sides stays without sides (7) ----
{
  const page = await newPage({ phone: false, dark: true });
  await openCanvas(page, PLAIN, false);
  await check("moving a card leaves an edge without stored sides untouched (7)", async () => {
    const before = await read(page, PLAIN);
    const edgeText = (text) => text.slice(text.indexOf('"id": "x1"') - 10, text.indexOf('"id": "x2"'));
    const scale = await scaleOf(page);
    const from = center(await card(page, "n2").boundingBox());
    await drag(page, from, { x: from.x + 200 * scale, y: from.y + 220 * scale });
    const after = await until(page, PLAIN, (text) => text !== before, "the move");
    assert.equal(edgeText(after), edgeText(before), "the edge bytes");
    assert.equal(JSON.parse(after).edges[0].fromSide, undefined);
    // Unknown keys stay byte for byte.
    assert.ok(after.includes('"custom": [\n        1,\n        2,\n        {\n          "deep": true\n        }\n      ]'));
  });
  await shot(page, "desktop-dark-plain");
  await page.close();
}

// ---- Phone: a tap selects; a drag moves (3, 4, 6) ----
{
  const page = await newPage({ phone: true, dark: false });
  await openCanvas(page, BOARD, true);
  await check("phone: a tap selects a card and shows its handles; a drag moves it", async () => {
    const before = await read(page, BOARD);
    const box = await card(page, NOTE).boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.locator(`.canvas-node.selected[data-id="${NOTE}"]`).waitFor();
    assert.equal(await card(page, NOTE).locator(".canvas-corner").count(), 4);
    await shot(page, "phone-light-selected");
    const from = center(box);
    await drag(page, from, { x: from.x + 40, y: from.y + 60 });
    const after = await until(page, BOARD, (text) => text !== before, "the phone move");
    assert.notDeepEqual([nodeIn(after, NOTE).x, nodeIn(after, NOTE).y], [nodeIn(before, NOTE).x, nodeIn(before, NOTE).y]);
  });
  await page.close();
}

await browser.close();
server.close();
if (failures.length) {
  console.error(`canvas probe: ${failures.length} failure(s)\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("canvas probe: full panel, toolbar, dots, corners, snapping, selection, edge sides, Markdown, grid, no hints, bytes passed");
