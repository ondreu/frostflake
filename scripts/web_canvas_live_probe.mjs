#!/usr/bin/env node
// What stands and moves on the canvas, on a synthetic vault in the built web
// app: the formatting toolbar floats beside the card and nothing moves when
// editing starts; either end of an edge goes to another card or side, or back;
// a base, a note, a CSV table, a drawing, a PDF, sound, tasks, a Hearth card
// and another canvas are live in their cards once they are in sight.
// Desktop 1440x900 and phone 412x915; screenshots go to
// test-results/canvas-live/. Synthetic files only.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_canvas_live_probe.mjs [--only desktop|phone]
import assert from "node:assert/strict";
import { createReadStream, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({ options: { only: { type: "string" } } });
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const evidence = resolve(process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results", "canvas-live"));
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
  catch (error) { failures.push(`${name}: ${error.message ?? error}`); console.error(`FAIL ${name}: ${error.stack ?? error}`); }
}

// The Snowbox vault, with one board that holds a card of every kind.
const vault = join(root, "scripts/fixtures/snowbox/vault");
const seed = {};
const walk = (folder) => {
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) walk(path);
    else seed[relative(vault, path)] = readFileSync(path).toString("base64");
  }
};
walk(vault);
const card = (id, type, x, y, width, height, rest) => ({ id, type, x, y, width, height, ...rest });
const LIVE = "Live.canvas";
const board = {
  nodes: [
    card("words", "text", 0, 0, 320, 240, { text: "# Season plan\n\nSurvey the **north shelf** first.\n\n- drill two cores\n- read the station\n\n> Wind before noon.", keep: { deep: 1 } }),
    card("note", "file", 400, 0, 360, 240, { file: "Projects/Aurora.md" }),
    card("base", "file", 840, 0, 640, 340, { file: "Projects/Projects.base" }),
    card("sheet", "file", 0, 320, 480, 320, { file: "Assets/measurements.csv" }),
    card("drawing", "file", 560, 420, 360, 240, { file: "Drawings/Crystal.excalidraw" }),
    card("pdf", "file", 1000, 420, 400, 460, { file: "Assets/ice-core-log.pdf" }),
    card("sound", "file", 0, 720, 400, 120, { file: "Assets/wind-reading.wav" }),
    card("picture", "file", 480, 740, 360, 240, { file: "Assets/ice-core.png" }),
    card("tasks", "text", 0, 920, 420, 300, { text: "```tasks\nnot done\n```" }),
    card("board", "file", 480, 1060, 400, 260, { file: "Research.canvas" }),
    card("marked", "text", 0, 1300, 420, 260, { text: "\uFEFFBefore\n\n```tasks\nnot done\n```\n\nAfter" }),
    card("far", "file", 9000, 9000, 640, 400, { file: "Projects/Projects.base" }),
  ],
  edges: [
    { id: "e1", fromNode: "words", fromSide: "right", toNode: "note", toSide: "left", label: "first", styleAttributes: { path: "dotted" } },
    { id: "e2", fromNode: "note", toNode: "base", toEnd: "none", color: "4" },
  ],
  metadata: { version: "1.0-1.0" },
};
seed[LIVE] = Buffer.from(JSON.stringify(board, null, "\t")).toString("base64");

const read = (page, path) => page.evaluate(async (at) => {
  const found = await window.pkmSpike.store.read(at);
  return found ? new TextDecoder().decode(found.bytes) : null;
}, path);
async function until(page, path, predicate, what) {
  const deadline = Date.now() + 10000;
  let text = null;
  while (Date.now() < deadline) {
    text = await read(page, path);
    if (text !== null && predicate(text)) return text;
    await page.waitForTimeout(80);
  }
  throw new Error(`timed out waiting for ${what}; file is ${text}`);
}
const edgeIn = (text, id) => JSON.parse(text).edges.find((edge) => edge.id === id);
const nodeIn = (text, id) => JSON.parse(text).nodes.find((node) => node.id === id);
const at = (page, id) => page.locator(`.canvas-node[data-id="${id}"]`);
const center = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const shot = (page, name) => page.screenshot({ path: join(evidence, `${name}.png`) });
const still = (page) => page.evaluate(async () => {
  const look = () => [...document.querySelectorAll(".canvas-plane, .canvas-node, .canvas-edge path, .canvas-grip")]
    .map((element) => `${element.getAttribute("style")}${element.getAttribute("d")}${element.getAttribute("transform")}`).join();
  let same = 0;
  for (let last = look(); same < 6;) {
    await new Promise(requestAnimationFrame);
    const now = look();
    same = now === last ? same + 1 : 0;
    last = now;
  }
});
/** The board zoomed on one card, or on everything but the far one. */
async function focusOn(page, id) {
  await at(page, id).evaluate((element) => element.focus());
  await page.getByRole("button", { name: "Zoom to selection" }).click();
  await still(page);
  await page.waitForTimeout(250);
}
async function newPage({ phone = false, dark = false, scale = 2 } = {}) {
  const page = await browser.newPage({
    viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 },
    ...(phone ? { hasTouch: true, isMobile: true } : {}),
    colorScheme: dark ? "dark" : "light", deviceScaleFactor: scale,
  });
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (error) => failures.push(`page error: ${error.message}`));
  await page.route((address) => !address.href.startsWith("http://127.0.0.1"), (route) => route.abort());
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  await page.evaluate(async (files) => {
    for (const [path, body] of Object.entries(files)) await window.pkmSpike.store.put(path, Uint8Array.from(atob(body), (at) => at.charCodeAt(0)));
  }, seed);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  return page;
}
async function openBoard(page, phone) {
  const dock = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
  if (phone && await dock.count()) await dock.click();
  await page.locator(`[data-explorer-note="${LIVE}"]`).click();
  await at(page, "words").waitFor({ timeout: 20000 });
  await still(page);
}
/** Where each line of a card's words stands on the screen. */
const lines = (page, id) => at(page, id).evaluate((element) => {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const found = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    if (box.height) found.push({ text: node.textContent.trim(), x: Math.round(box.x * 10) / 10, y: Math.round(box.y * 10) / 10 });
  }
  return found;
});
const placeOf = (page) => page.evaluate(() => {
  const box = (selector) => { const found = document.querySelector(selector)?.getBoundingClientRect(); return found && { x: found.x, y: found.y, right: found.right, bottom: found.bottom, width: found.width, height: found.height }; };
  return { bar: box(".canvas-formatbar"), card: box(".canvas-node.editing"), frame: box(".canvas-frame"), zoom: box(".canvas-zoombar") };
});
const apart = (a, b) => a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y;

if (options.only !== "phone") {
  const page = await newPage();
  // Hearth makes its cards the first time it is shown.
  await page.getByRole("button", { name: "Hearth", exact: true }).first().click();
  await page.getByRole("button", { name: "Start with four cards" }).click();
  let cards = [];
  for (let tries = 0; tries < 60 && !cards.length; tries += 1) {
    cards = await page.evaluate(async () => ((await window.pkmSpike.host.hearthRead())?.layout.cards ?? []).map(({ id, title }) => ({ id, title })));
    await page.waitForTimeout(200);
  }
  assert.ok(cards.length, "Hearth has cards");
  await openBoard(page, false);
  const original = await read(page, LIVE);

  await check("only what is in sight is loaded", async () => {
    assert.equal(await at(page, "far").locator(".base-view").count(), 0, "the far base waits");
    assert.equal(await at(page, "far").locator(".canvas-file").textContent(), "Projects.base", "its name is there");
  });

  // Everything but the far card in the frame.
  await page.evaluate(() => {});
  await focusOn(page, "drawing");
  for (let step = 0; step < 12; step += 1) await page.getByRole("button", { name: "Zoom out" }).click();
  await still(page);

  await check("every kind of card shows what it holds", async () => {
    await at(page, "base").locator(".base-view").waitFor();
    await at(page, "base").getByText("Aurora").first().waitFor();
    await at(page, "sheet").locator("table").waitFor();
    await at(page, "drawing").locator("svg").first().waitFor();
    await at(page, "pdf").locator("canvas").waitFor();
    await at(page, "sound").locator(".sound-row").waitFor();
    await at(page, "picture").locator("img").waitFor();
    await at(page, "tasks").locator(".trow").first().waitFor();
    await at(page, "board").locator(".canvas-mini rect").first().waitFor();
    await at(page, "note").locator(".canvas-md").waitFor();
    assert.equal(await read(page, LIVE), original, "showing writes nothing");
  });
  await page.waitForTimeout(600);
  await shot(page, "desktop-light-every-kind");

  await focusOn(page, "words");
  await page.getByRole("button", { name: "Reset zoom" }).click();
  await still(page);
  await page.keyboard.press("Escape");
  await check("the toolbar floats outside the card, and no line of its text moves", async () => {
    const before = await lines(page, "words");
    const size = await at(page, "words").boundingBox();
    await shot(page, "desktop-light-before-edit");
    await at(page, "words").dblclick({ position: { x: 200, y: 20 } });
    await page.locator(".canvas-formatbar .format-bar").waitFor();
    await still(page);
    await page.waitForTimeout(300);
    await shot(page, "desktop-light-edit");
    const { bar, card: box, frame, zoom } = await placeOf(page);
    assert.ok(apart(bar, box), `clear of the card: ${JSON.stringify({ bar, box })}`);
    assert.ok(apart(bar, zoom), "clear of the zoom buttons");
    assert.ok(bar.x >= frame.x && bar.right <= frame.right && bar.y >= frame.y && bar.bottom <= frame.bottom, "inside the frame");
    assert.ok(bar.height < 60, `one row: ${bar.height}`);
    assert.ok(await page.locator(".canvas-formatbar").getByRole("button", { name: "Bold" }).isVisible(), "its tools are on it, not all under More");
    assert.deepEqual(await at(page, "words").boundingBox(), size, "the card keeps its place");
    const after = await lines(page, "words");
    for (const line of before) {
      const same = after.find((item) => item.text === line.text);
      assert.ok(same, `${line.text} is there`);
      assert.ok(Math.abs(same.x - line.x) <= 1.5 && Math.abs(same.y - line.y) <= 1.5, `${line.text} moved from ${line.x},${line.y} to ${same.x},${same.y}`);
    }
  });
  await check("the toolbar works on the card's text and follows the board", async () => {
    const shown = page.locator(".canvas-formatbar");
    await page.keyboard.press("Control+Home");
    await page.keyboard.press("End");
    await page.keyboard.press("Shift+Home");
    await shown.getByRole("button", { name: "Italic" }).click();
    await until(page, LIVE, (text) => /# \*Season plan\*/.test(nodeIn(text, "words").text), "the italic title");
    assert.equal(await page.locator(".canvas-node.editing").count(), 1, "still editing");
    const before = await placeOf(page);
    await page.getByRole("button", { name: "Zoom out" }).click();
    await still(page);
    const after = await placeOf(page);
    assert.ok(Math.abs((after.bar.x + after.bar.width / 2) - (after.card.x + after.card.width / 2)) < 2 || after.bar.x <= after.frame.x + 9, "centred on the card");
    assert.notDeepEqual(after.card, before.card);
    assert.ok(apart(after.bar, after.card));
    await shown.getByRole("button", { name: "Block style" }).or(shown.locator(".format-trigger").first()).first().click();
    const menu = await page.locator(".format-menu").boundingBox();
    assert.ok(menu.x >= 0 && menu.y >= 0 && menu.y + menu.height <= 900, "its menu is on the screen");
    await page.keyboard.press("Escape");
    await page.mouse.click(before.frame.x + 30, before.frame.bottom - 30);
    await page.waitForFunction(() => !document.querySelector(".canvas-node.editing"));
    assert.equal(await page.locator(".canvas-formatbar").count(), 0);
    const text = await read(page, LIVE);
    assert.deepEqual(nodeIn(text, "words").keep, { deep: 1 }, "unknown fields stay");
  });

  // ---- An end of an edge ----
  await focusOn(page, "note");
  for (let step = 0; step < 9; step += 1) await page.getByRole("button", { name: "Zoom out" }).click();
  await still(page);
  await page.keyboard.press("Escape");
  const grip = (id, end) => page.locator(`[data-glide-grip="${id}"][data-end="${end}"]`);
  const pick = async (id) => {
    const point = await page.locator(`.canvas-edge[data-id="${id}"] .canvas-edge-line`).evaluate((path) => {
      const middle = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM());
      return { x: middle.x, y: middle.y };
    });
    await page.mouse.click(point.x, point.y);
    await page.locator(`.canvas-edge.selected[data-id="${id}"]`).waitFor();
    await still(page);
  };
  const start = await read(page, LIVE);
  await check("an end dropped on nothing goes back, and Escape lets go of it; nothing is written", async () => {
    await pick("e1");
    const path = () => page.locator('.canvas-edge[data-id="e1"] .canvas-edge-line').getAttribute("d");
    const was = await path();
    const from = center(await grip("e1", "to").boundingBox());
    const frame = await page.locator(".canvas-frame").boundingBox();
    for (const how of ["drop", "escape"]) {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(frame.x + 60, frame.y + 60, { steps: 6 });
      await still(page);
      assert.notEqual(await path(), was, "it follows the pointer");
      if (how === "drop") await shot(page, "desktop-light-rewire-free");
      if (how === "escape") await page.keyboard.press("Escape");
      await page.mouse.up();
      const middle = await path();
      await still(page);
      assert.equal(await path(), was, `${how}: back where it was`);
      if (how === "drop") assert.notEqual(middle, was, "it glides there");
    }
    await page.waitForTimeout(300);
    assert.equal(await read(page, LIVE), start);
  });
  await check("an end dropped on another card's side moves there: one change, one Undo, every other field kept", async () => {
    await page.keyboard.press("Escape");
    await pick("e1");
    const target = await at(page, "sheet").boundingBox();
    const from = center(await grip("e1", "to").boundingBox());
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(target.x + target.width / 2, target.y + 6, { steps: 10 });
    await page.waitForTimeout(150);
    assert.equal(await page.locator('.canvas-node.link-target[data-id="sheet"]').count(), 1);
    await shot(page, "desktop-light-rewire-card");
    await page.mouse.up();
    const after = await until(page, LIVE, (text) => text !== start, "the new end");
    assert.deepEqual(edgeIn(after, "e1"), { ...edgeIn(start, "e1"), toNode: "sheet", toSide: "top" });
    assert.deepEqual(Object.keys(edgeIn(after, "e1")), Object.keys(edgeIn(start, "e1")), "in the same order");
    assert.equal(after.length - start.length, "sheet".length - "note".length + "top".length - "left".length, "nothing else changed");
    await page.getByRole("toolbar", { name: "Canvas tools" }).getByRole("button", { name: "Undo", exact: true }).click();
    await until(page, LIVE, (text) => text === start, "one Undo to the exact bytes");
    await still(page);
  });
  await check("the same card's other side takes an end, by the edge itself; a side nobody chose is not written", async () => {
    await page.keyboard.press("Escape");
    // Near its end, the edge can be taken without its handle.
    const near = await page.locator('.canvas-edge[data-id="e2"] .canvas-edge-line').evaluate((path) => {
      const point = path.getPointAtLength(path.getTotalLength() * 0.75).matrixTransform(path.getScreenCTM());
      return { x: point.x, y: point.y };
    });
    const target = await at(page, "base").boundingBox();
    await page.mouse.move(near.x, near.y);
    await page.mouse.down();
    await page.mouse.move(target.x + target.width / 2, target.y + target.height - 5, { steps: 10 });
    await page.mouse.up();
    const after = await until(page, LIVE, (text) => text !== start, "the new side");
    assert.deepEqual(edgeIn(after, "e2"), { ...edgeIn(start, "e2"), toSide: "bottom" });
    await page.locator(".canvas-frame").focus();
    await page.keyboard.press("Control+z");
    await until(page, LIVE, (text) => text === start, "Undo");
    await page.keyboard.press("Escape");
  });

  // ---- Using what stands in a card ----
  await focusOn(page, "base");
  await check("a base in a card is live: its cell writes the note, and a drag by its name still moves the card", async () => {
    await shot(page, "desktop-light-base");
    const before = await read(page, "Projects/Aurora.md");
    const live = at(page, "base").locator(".canvas-live").first();
    assert.equal(await live.evaluate((element) => element.inert), false, "in use while its card is selected");
    await live.getByRole("checkbox").first().click();
    const after = await until(page, "Projects/Aurora.md", (text) => text !== before, "the property");
    assert.match(before, /completed: true/);
    assert.equal(after, before.replace("completed: true", "completed: false"), "only that property");
    assert.equal(await page.locator('.canvas-node.selected[data-id="base"]').count(), 1, "the card is still in hand");
    const head = await at(page, "base").locator(".canvas-file-head").boundingBox();
    const [canvas, from] = [await read(page, LIVE), { x: head.x + head.width - 60, y: head.y + head.height / 2 }];
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 5, from.y + 60, { steps: 6 });
    await page.mouse.up();
    await until(page, LIVE, (text) => nodeIn(text, "base").y !== nodeIn(canvas, "base").y, "the move");
    await page.getByRole("toolbar", { name: "Canvas tools" }).getByRole("button", { name: "Undo", exact: true }).click();
    await until(page, LIVE, (text) => text === canvas, "Undo of the move");
    await page.locator(".canvas-frame").focus();
    await page.keyboard.press("Escape");
    assert.equal(await live.evaluate((element) => element.inert), true, "at rest it takes no pointer");
  });
  await focusOn(page, "note");
  await check("a note is edited in its card and saved in its own file", async () => {
    const [canvas, before] = [await read(page, LIVE), await read(page, "Projects/Aurora.md")];
    const box = await at(page, "note").locator(".canvas-file-body").boundingBox();
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height - 20);
    await page.locator(".canvas-node.editing .ProseMirror").waitFor();
    await page.locator(".canvas-formatbar .format-bar").waitFor();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" Written on the board.");
    await page.waitForTimeout(300);
    await shot(page, "desktop-light-note-edit");
    await page.keyboard.press("Control+Enter");
    const after = await until(page, "Projects/Aurora.md", (text) => text.includes("Written on the board."), "the note");
    assert.equal(after.replace(/\s*Written on the board\./, "").trimEnd(), before.trimEnd(), "only the new words");
    await at(page, "note").locator(".canvas-md").getByText("Written on the board.").waitFor({ state: "attached" });
    assert.equal(await read(page, LIVE), canvas, "the canvas is not touched");
  });
  await focusOn(page, "sheet");
  await check("a CSV cell is written in its card; Escape throws away what was typed, a press elsewhere keeps it", async () => {
    const file = "Assets/measurements.csv", before = await read(page, file);
    const cell = at(page, "sheet").locator("tbody tr").nth(1).locator("td").first();
    await cell.click();
    await page.keyboard.type("Drop");
    await page.keyboard.press("Escape");
    assert.equal(await cell.textContent(), "Snow");
    await cell.click();
    await page.keyboard.type("fall");
    const frame = await page.locator(".canvas-frame").boundingBox();
    await page.mouse.click(frame.x + 20, frame.y + 20);
    const after = await until(page, file, (text) => text !== before, "the cell");
    assert.equal(after, before.replace("Snow,", "Snowfall,"));
  });
  await focusOn(page, "tasks");
  await check("a task is ticked on the board", async () => {
    await shot(page, "desktop-light-tasks");
    const count = await at(page, "tasks").locator(".trow").count();
    await at(page, "tasks").locator(".trow .tstatus").first().click();
    await page.waitForFunction((was) => document.querySelectorAll('.canvas-node[data-id="tasks"] .trow').length === was - 1, count);
  });

  // Another writer changes a file while a cell of it is open, and the cards read it again.
  const elsewhere = async (path, change) => {
    const text = change(await read(page, path));
    await page.evaluate(async ([at, words, event]) => {
      await window.pkmSpike.store.put(at, new TextEncoder().encode(words));
      window.dispatchEvent(new Event(event));
    }, [path, text, "frostflake:tasks-changed"]);
    await page.waitForTimeout(600);
    return text;
  };
  const SHEET = "Assets/measurements.csv";
  await focusOn(page, "sheet");
  await check("a CSV cell open while a row is put above it writes over nothing", async () => {
    const cell = at(page, "sheet").locator("tbody tr").nth(1).locator("td").nth(1);
    await cell.click();
    await page.keyboard.type("99");
    const text = await elsewhere(SHEET, (was) => was.replace("\n", "\nSlush,8\n"));
    assert.match(await cell.textContent(), /99/, "what is typed stays");
    await page.keyboard.press("Enter");
    await at(page, "sheet").getByText(/changed elsewhere, so/).first().waitFor();
    assert.equal(await read(page, SHEET), text);
  });
  await check("the same in the Grid", async () => {
    await at(page, "sheet").getByRole("button", { name: "Open in Grid" }).click();
    const grid = page.getByRole("dialog").last();
    await grid.locator('[data-row="1"][data-column="1"]').click();
    await page.keyboard.type("99");
    const text = await elsewhere(SHEET, (was) => was.replace("\n", "\nSleet,3\n"));
    assert.equal(await grid.getByRole("textbox", { name: "Formula bar" }).inputValue(), "99", "what is typed stays");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(800);
    await shot(page, "desktop-light-grid-elsewhere");
    assert.equal(await read(page, SHEET), text);
    // Escape on a cell keeps the Grid open, as with a Markdown table.
    await grid.getByRole("button", { name: "Close", exact: true }).click();
    await grid.waitFor({ state: "detached" });
  });
  await focusOn(page, "base");
  await check("a property changed elsewhere while its editor is open stays, and the user is told", async () => {
    const file = "Projects/Glacier.md";
    const edit = async () => at(page, "base").getByText("120", { exact: true }).click();
    await edit();
    await page.getByRole("dialog").getByRole("textbox").fill("130");
    const text = await elsewhere(file, (was) => was.replace("budget: 120", "budget: 200"));
    await page.keyboard.press("Enter");
    await page.getByText(/changed elsewhere, so “130” was not saved/).first().waitFor();
    assert.equal(await read(page, file), text);
  });
  await check("a property is not written over when its row left the view meanwhile", async () => {
    const file = "Projects/Rime.md";
    await at(page, "base").getByText("80", { exact: true }).click();
    await page.getByRole("dialog").getByRole("textbox").fill("90");
    const text = await elsewhere(file, (was) => was.replace("type: Project", "type: Closed").replace("budget: 80", "budget: 85"));
    await page.keyboard.press("Enter");
    await page.getByText(/changed elsewhere, so “90” was not saved/).first().waitFor();
    assert.equal(await read(page, file), text);
  });
  await focusOn(page, "marked");
  await check("editing an overview changes its fence alone, a hidden mark before the text included", async () => {
    await at(page, "marked").getByRole("button", { name: "Edit overview" }).click();
    const builder = page.getByRole("dialog", { name: "Which tasks to show" });
    await builder.getByLabel("At most").fill("2");
    await builder.getByRole("button", { name: "Save" }).click();
    const after = await until(page, LIVE, (text) => /limit 2/.test(nodeIn(text, "marked").text), "the overview");
    assert.equal(nodeIn(after, "marked").text, "\uFEFFBefore\n\n```tasks\nnot done\nlimit 2\n```\n\nAfter");
  });
  await focusOn(page, "tasks");
  await check("a tasks card that changed elsewhere keeps that text when its overview is edited", async () => {
    const outside = "```tasks\ndone\n```\n\nWritten elsewhere.";
    await at(page, "tasks").getByRole("button", { name: "Edit overview" }).click();
    const builder = page.getByRole("dialog", { name: "Which tasks to show" });
    await builder.getByLabel("At most").fill("2");
    const board = JSON.parse(await read(page, LIVE));
    board.nodes.find((node) => node.id === "tasks").text = outside;
    await page.evaluate(async ([path, text]) => { await window.pkmSpike.store.put(path, new TextEncoder().encode(text)); }, [LIVE, JSON.stringify(board, null, "\t")]);
    await builder.getByRole("button", { name: "Save" }).click();
    // The card shows what the file holds now, and nothing was written over it.
    await at(page, "tasks").getByText("Written elsewhere.").waitFor();
    await page.waitForTimeout(500);
    assert.equal(nodeIn(await read(page, LIVE), "tasks").text, outside);
    await builder.waitFor({ state: "detached" });
  });

  // ---- Adding ----
  await check("tasks and Hearth cards are added from the toolbar", async () => {
    const tools = page.getByRole("toolbar", { name: "Canvas tools" });
    await tools.getByRole("button", { name: "Add tasks or a Hearth card" }).click();
    const list = page.getByRole("dialog", { name: "Add tasks or a Hearth card" });
    await list.getByRole("button", { name: cards[0].title }).first().waitFor();
    await shot(page, "desktop-light-add-live");
    await list.locator("li").nth(1).getByRole("button").click();
    const after = await until(page, LIVE, (text) => text.includes("```hearth"), "the Hearth card");
    const added = JSON.parse(after).nodes.at(-1);
    assert.equal(added.type, "text");
    assert.equal(added.text, `\`\`\`hearth\n${cards[0].id}\n${cards[0].title}\n\`\`\``);
    await at(page, added.id).locator(".hearth-card-body").waitFor({ state: "attached" });
    await focusOn(page, added.id);
    await page.waitForTimeout(1500);
    assert.ok((await at(page, added.id).locator(".hearth-card-body").innerText()).length > 3, "it shows something");
    await shot(page, "desktop-light-hearth");
  });
  await page.close();
}

if (options.only !== "desktop") {
  for (const dark of [false, true]) {
    const name = dark ? "dark" : "light";
    const page = await newPage({ phone: true, dark });
    await openBoard(page, true);
    const tap = async (id, dx = 0.5, dy = 0.5) => { const box = await at(page, id).boundingBox(); await page.touchscreen.tap(box.x + box.width * dx, box.y + box.height * dy); };
    await focusOn(page, "words");
    await check(`phone ${name}: the tools stand under the card's text, not in it`, async () => {
      const before = await lines(page, "words");
      await page.getByRole("button", { name: "Edit text" }).tap();
      await page.locator(".phone-tools").waitFor();
      await page.waitForTimeout(400);
      await shot(page, `phone-${name}-edit`);
      const tools = await page.locator(".phone-tools").boundingBox();
      const box = await at(page, "words").boundingBox();
      assert.ok(tools.y >= box.y + box.height || tools.y + tools.height <= box.y, JSON.stringify({ tools, box }));
      assert.ok(tools.y + tools.height > 850, "at the foot of the screen");
      const after = await lines(page, "words");
      for (const line of before) {
        const same = after.find((item) => item.text === line.text);
        assert.ok(same && Math.abs(same.y - line.y) <= 2, `${line.text} moved: ${JSON.stringify([line, same])}`);
      }
      const frame = await page.locator(".canvas-frame").boundingBox();
      await page.touchscreen.tap(frame.x + 20, frame.y + 20);
      await page.waitForFunction(() => !document.querySelector(".canvas-node.editing"));
    });
    await focusOn(page, "base");
    await at(page, "base").locator(".base-view").waitFor();
    await page.waitForTimeout(400);
    await shot(page, `phone-${name}-base`);
    await focusOn(page, "tasks");
    await at(page, "tasks").locator(".trow").first().waitFor();
    await shot(page, `phone-${name}-tasks`);
    if (!dark) {
      await check("phone: a finger takes an end of an edge to another card", async () => {
        await focusOn(page, "note");
        for (let step = 0; step < 9; step += 1) await page.getByRole("button", { name: "Zoom out" }).tap();
        await still(page);
        const before = await read(page, LIVE);
        await page.locator('.canvas-edge[data-id="e1"]').evaluate((edge) => edge.focus());
        const from = center(await page.locator('[data-glide-grip="e1"][data-end="to"] .canvas-grip-dot').boundingBox());
        const target = await at(page, "sheet").boundingBox();
        const session = await page.context().newCDPSession(page);
        const touch = (type, x, y) => session.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
        const to = { x: target.x + target.width / 2, y: target.y + 6 };
        await touch("touchStart", from.x, from.y);
        for (let step = 1; step <= 8; step += 1) await touch("touchMove", from.x + (to.x - from.x) * step / 8, from.y + (to.y - from.y) * step / 8);
        await page.waitForTimeout(200);
        await shot(page, "phone-light-rewire");
        await touch("touchEnd");
        const after = await until(page, LIVE, (text) => text !== before, "the new end");
        assert.equal(edgeIn(after, "e1").toNode, "sheet");
      });
      await check("phone: the picker for tasks is whole and on the screen", async () => {
        await page.getByRole("button", { name: "Add tasks or a Hearth card" }).tap();
        const box = await page.getByRole("dialog", { name: "Add tasks or a Hearth card" }).boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= 412 && box.height > 40, JSON.stringify(box));
        await shot(page, "phone-light-add-live");
      });
    }
    void tap;
    await page.close();
  }
}

await browser.close();
server.close();
if (failures.length) {
  console.error(`canvas live probe: ${failures.length} failure(s)\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("canvas live probe: toolbar, edge ends, live cards passed");
