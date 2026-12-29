#!/usr/bin/env node
// Pictures, groups, web pages and the ground of a canvas, the bar of an embed,
// and the glow of the graph, as they are used by hand in the built web app:
// a picture card that is dragged and not its image, a picture pasted onto a
// board, a group that is named on its label and in its menu, dots that stay
// with the cards at every zoom, one row of buttons on an embed, a page shown
// in its card, and a ground for every note in the colour of its type.
// Desktop 1440x900 and phone 412x915, light and dark; screenshots go to
// test-results/canvas-graph/. Synthetic files only, and nothing leaves the
// machine: every other site is answered here.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_canvas_graph_probe.mjs [--only NAME]
import assert from "node:assert/strict";
import { createReadStream, readFileSync } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { openScreen } from "./web_phone.mjs";

const { values: options } = parseArgs({ options: { only: { type: "string" } } });
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const evidence = resolve(process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "test-results", "canvas-graph"));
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
  catch (error) { failures.push(`${name}: ${String(error.message ?? error).split("\n")[0]}`); console.error(`FAIL ${name}: ${String(error.message ?? error).replace(/\s+/g, " ").slice(0, 400)}`); }
}

// ---- A synthetic vault ----
const asset = (name) => readFileSync(join(root, "scripts/fixtures/snowbox/vault", name)).toString("base64");
const text = (value) => Buffer.from(value).toString("base64");
const board = (nodes) => text(JSON.stringify({ nodes, edges: [] }, null, "\t"));
const picture = asset("Assets/ice-core.png");
const files = {
  "Assets/ice-core.png": picture,
  "Drawings/Crystal.excalidraw": asset("Drawings/Crystal.excalidraw"),
  "Pictures.canvas": board([
    { id: "picture", type: "file", file: "Assets/ice-core.png", x: 0, y: 0, width: 360, height: 240 },
    { id: "words", type: "text", text: "![[ice-core.png]]", x: 460, y: 0, width: 360, height: 240 },
    { id: "note", type: "text", text: "Drag the picture, not its image.", x: 0, y: 320, width: 360, height: 120 }]),
  "Groups.canvas": board([
    { id: "named", type: "group", label: "North shelf", x: 0, y: 0, width: 420, height: 300, theirs: { keep: 1 } },
    { id: "plain", type: "group", x: 520, y: 0, width: 420, height: 300 },
    { id: "small", type: "group", label: "Ice", x: 0, y: 420, width: 120, height: 80 },
    { id: "in", type: "text", text: "Survey first", x: 60, y: 80, width: 240, height: 120 }]),
  "Dots.canvas": board([{ id: "a", type: "text", text: "Zero", x: 0, y: 0, width: 200, height: 100 }, { id: "b", type: "text", text: "Far", x: 1400, y: 800, width: 200, height: 100 }]),
  "Web.canvas": board([
    { id: "page", type: "link", url: "https://snow.example/report", x: 0, y: 0, width: 440, height: 320 },
    { id: "refuser", type: "link", url: "https://github.com/ondreu/frostflake", x: 500, y: 0, width: 440, height: 320 }]),
  "Embeds.md": text("# Embeds\n\n![[Crystal.excalidraw]]\n\nBetween.\n\n![[Pictures.canvas]]\n\nThen a page.\n\n![[Page.html]]\n\n```mermaid\ngraph LR\n  A --> B\n```\n\n![[Table.csv]]\n\n![[Other.md]]\n\nEnd.\n"),
  "Page.html": text("<!doctype html><title>Page</title><p>A small page.</p>"),
  "Table.csv": text("place,depth\nshelf,12\nridge,8\n"),
  "Other.md": text("# Other\n\nA few words.\n"),
};
// Objects of three types that every object notebook has, and one of each that links to nothing.
const notebook = {};
for (const [folder, names] of Object.entries({ Projects: ["Aurora", "Borealis", "Cirque"], People: ["Ada", "Bo", "Cy"], Meetings: ["Kickoff", "Review"] })) {
  names.forEach((name, at) => { notebook[`${folder}/${name}.md`] = `# ${name}\n\n[[${names[(at + 1) % names.length]}]] [[Aurora]]\n`; });
}
Object.assign(notebook, { "Projects/Alone project.md": "# Alone project\n\nNothing links here.\n", "People/Alone person.md": "# Alone person\n" });

async function open({ phone = false, dark = false, objects = false, scale = 2, seed = {}, look } = {}) {
  const context = await browser.newContext({ viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 },
    colorScheme: dark ? "dark" : "light", deviceScaleFactor: scale, hasTouch: phone, isMobile: phone, permissions: ["clipboard-read", "clipboard-write"] });
  if (look) await context.addInitScript((saved) => { if (!localStorage.getItem("pkm-graph")) localStorage.setItem("pkm-graph", saved); }, look);
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  await context.route((address) => address.hostname !== "127.0.0.1", (route) => (/snow\.example/.test(route.request().url())
    ? route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Snow reports</title><body style='background:#eef6ff;color:#123;font:18px sans-serif;padding:20px'><h1>Snow reports</h1><p>Fresh snow above 1200 m.</p>" })
    : route.fulfill({ contentType: "text/html", headers: { "x-frame-options": "DENY" }, body: "refused" })));
  page.on("pageerror", (error) => failures.push(`page error: ${error.message}`));
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  await page.evaluate(async ([entries, words, typed]) => {
    const { store, core } = window.pkmSpike;
    if (typed) for (const file of await core.seedPlan("2026-12-24", true)) await store.put(file.path, new TextEncoder().encode(file.source));
    for (const [path, body] of Object.entries(entries)) await store.put(path, Uint8Array.from(atob(body), (at) => at.charCodeAt(0)));
    for (const [path, body] of Object.entries(words)) await store.put(path, new TextEncoder().encode(body));
  }, [objects ? {} : files, seed, objects]);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  return page;
}
async function openFile(page, path, phone = false) {
  const dock = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
  if (phone && await dock.count()) await dock.click();
  await page.locator(`[data-explorer-note="${path}"]`).click();
  if (!/canvas$/.test(path)) return;
  try { await page.locator(".canvas-node").first().waitFor(); } catch (error) {
    // Seen once in CI and never repeated: what stands there instead of the board tells why.
    await shot(page, `not-opened-${path}`);
    error.message += `\nThe page showed: ${(await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 900)}`;
    throw error;
  }
  await still(page);
}
const read = (page, path) => page.evaluate(async (name) => new TextDecoder().decode((await window.pkmSpike.store.read(name)).bytes), path);
async function until(page, path, predicate, what) {
  let source = "";
  for (const end = Date.now() + 6000; Date.now() < end; await page.waitForTimeout(80)) {
    source = await read(page, path);
    if (predicate(JSON.parse(source).nodes)) return source;
  }
  throw new Error(`timed out waiting for ${what}: ${source.replace(/\s+/g, " ").slice(0, 400)}`);
}
const at = (page, id) => page.locator(`.canvas-node[data-id="${id}"]`);
const middle = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const shot = (page, name) => page.screenshot({ path: join(evidence, `${name}.png`) });
const still = (page) => page.evaluate(async () => {
  const look = () => [...document.querySelectorAll(".canvas-plane, .canvas-node")].map((element) => element.getAttribute("style")).join();
  for (let last = look(), same = 0; same < 12;) { await new Promise(requestAnimationFrame); const now = look(); same = now === last ? same + 1 : 0; last = now; }
});

// ---- Pictures ----
async function pictures(dark) {
  const page = await open({ dark });
  const name = dark ? "dark" : "light";
  await openFile(page, "Pictures.canvas");
  await at(page, "picture").locator("img").waitFor();
  for (const id of ["picture", "words"]) await check(`${name}: a drag that starts on the image of "${id}" moves its card, the first time and again`, async () => {
    await at(page, id).locator("img").waitFor();
    await page.evaluate(() => { window.taken = 0; document.addEventListener("dragstart", (event) => { if (!event.defaultPrevented) window.taken += 1; }); });
    for (const turn of [1, 2]) {
      const was = JSON.parse(await read(page, "Pictures.canvas")).nodes.find((node) => node.id === id);
      const from = middle(await at(page, id).locator("img").boundingBox());
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + 40, from.y + 50, { steps: 6 });
      await page.mouse.move(from.x + 80, from.y + 110, { steps: 6 });
      if (turn === 1) await shot(page, `picture-drag-${id}-${name}`);
      await page.mouse.up();
      await until(page, "Pictures.canvas", (nodes) => nodes.find((node) => node.id === id).y > was.y + 40, `the card to move (turn ${turn})`);
      await still(page);
    }
    assert.equal(await page.evaluate(() => window.taken), 0, "the browser drags no image");
    await page.locator(".canvas-frame").press("Escape");
  });
  await check(`${name}: a picture on the clipboard becomes a picture card where the pointer is, and Undo takes the card away`, async () => {
    const before = JSON.parse(await read(page, "Pictures.canvas")).nodes.length;
    await page.evaluate(async (body) => {
      const bytes = Uint8Array.from(atob(body), (letter) => letter.charCodeAt(0));
      await navigator.clipboard.write([new ClipboardItem({ "image/png": new Blob([bytes], { type: "image/png" }) })]);
    }, picture);
    const frame = await page.locator(".canvas-frame").boundingBox();
    const place = { x: frame.x + frame.width - 180, y: frame.y + frame.height - 260 };
    await page.mouse.click(place.x, place.y);
    await page.keyboard.press("Control+v");
    const nodes = JSON.parse(await until(page, "Pictures.canvas", (found) => found.length === before + 1, "a new card")).nodes;
    const added = nodes.at(-1);
    assert.equal(added.type, "file");
    assert.match(added.file, /\.png$/);
    await at(page, added.id).locator("img").waitFor();
    await still(page);
    await page.waitForTimeout(400);
    await shot(page, `picture-pasted-${name}`);
    const [box, natural] = [await at(page, added.id).boundingBox(), await at(page, added.id).locator("img").evaluate((image) => image.naturalWidth / image.naturalHeight)];
    assert.ok(Math.hypot(middle(box).x - place.x, middle(box).y - place.y) < 40, `the card is at the pointer: ${JSON.stringify([box, place])}`);
    assert.ok(Math.abs(added.width / added.height - natural) < 0.05, `the card has the picture's shape: ${added.width}x${added.height}, ${natural}`);
    await page.keyboard.press("Control+z");
    await until(page, "Pictures.canvas", (found) => found.length === before, "Undo");
  });
  await check(`${name}: Paste in the board's menu takes a picture too, and so does a board nobody has clicked`, async () => {
    const before = JSON.parse(await read(page, "Pictures.canvas")).nodes.length;
    const frame = await page.locator(".canvas-frame").boundingBox();
    await page.mouse.click(frame.x + frame.width - 120, frame.y + 120, { button: "right" });
    await page.getByRole("menuitem", { name: "Paste" }).click();
    await until(page, "Pictures.canvas", (found) => found.length === before + 1, "a card from the menu");
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    if (!await at(page, "picture").isVisible().catch(() => false)) await openFile(page, "Pictures.canvas");
    await at(page, "picture").waitFor();
    await still(page);
    await page.evaluate(() => document.activeElement?.blur());
    await page.mouse.move(frame.x + frame.width - 300, frame.y + 160);
    await page.keyboard.press("Control+v");
    await until(page, "Pictures.canvas", (found) => found.length === before + 2, "a card on a board that has no focus");
  });
  await page.context().close();
}

// ---- Groups ----
async function groups(dark, phone = false) {
  const page = await open({ dark, phone });
  const name = `${phone ? "phone" : "desktop"}-${dark ? "dark" : "light"}`;
  const labelOf = (nodes, id) => nodes.find((node) => node.id === id).label;
  await openFile(page, "Groups.canvas", phone);
  const field = page.getByRole("textbox", { name: "Group name" });
  if (!phone) await check(`${name}: a double click on a group's label renames it there`, async () => {
    await at(page, "named").locator(".canvas-group-label").dblclick();
    await field.waitFor();
    assert.equal(await field.inputValue(), "North shelf");
    await page.keyboard.type("South shelf");
    await shot(page, `group-rename-${name}`);
    await page.keyboard.press("Enter");
    const source = await until(page, "Groups.canvas", (nodes) => labelOf(nodes, "named") === "South shelf", "the new name");
    assert.ok(source.includes('"theirs": {\n\t\t\t\t"keep": 1'), "what other programs wrote stays as it was");
    await field.waitFor({ state: "detached" });
    // Escape leaves the name.
    await at(page, "named").locator(".canvas-group-label").dblclick();
    await field.fill("Never kept");
    await page.keyboard.press("Escape");
    await field.waitFor({ state: "detached" });
    await page.waitForTimeout(300);
    assert.equal(await read(page, "Groups.canvas"), source);
  });
  await check(`${name}: the label of a small group stays free once the group is selected`, async () => {
    const label = at(page, "small").locator(".canvas-group-label");
    const place = middle(await label.boundingBox());
    if (phone) await page.touchscreen.tap(place.x, place.y); else await page.mouse.click(place.x, place.y);
    await page.locator(".canvas-selbar").waitFor();
    await still(page);
    assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className, place), "canvas-group-label", "nothing covers it");
    if (!phone) {
      await label.dblclick();
      await field.fill("Thin ice");
      await page.keyboard.press("Enter");
      await until(page, "Groups.canvas", (nodes) => labelOf(nodes, "small") === "Thin ice", "the name of the small group");
    }
    await page.locator(".canvas-frame").press("Escape");
  });
  await check(`${name}: the group's menu names one without a name`, async () => {
    const box = await at(page, "plain").boundingBox();
    if (phone) {
      // A long press, as Android reports it.
      await at(page, "plain").evaluate((element, place) => element.dispatchEvent(new PointerEvent("contextmenu", { bubbles: true, cancelable: true, clientX: place.x, clientY: place.y, pointerType: "touch" })), { x: box.x + box.width / 2, y: box.y + box.height - 12 });
    } else await page.mouse.click(box.x + box.width / 2, box.y + box.height - 30, { button: "right" });
    const entry = page.getByRole("menuitem", { name: "Name the group" });
    await entry.waitFor();
    await page.waitForTimeout(250);
    await shot(page, `group-menu-${name}`);
    await entry.click();
    await field.waitFor();
    assert.equal(await field.evaluate((input) => input === document.activeElement), true, "the field has the keys");
    await page.keyboard.type("West ridge");
    if (phone) await shot(page, `group-rename-${name}`);
    await page.keyboard.press("Enter");
    await until(page, "Groups.canvas", (nodes) => labelOf(nodes, "plain") === "West ridge", "the name");
    await at(page, "plain").getByText("West ridge").waitFor();
    await shot(page, `group-named-${name}`);
  });
  if (!phone) {
    await check(`${name}: a new group can be named where its label goes, F2 renames it, and an empty name takes the label away`, async () => {
      await page.getByRole("button", { name: "Add group", exact: true }).click();
      const offer = page.locator(".canvas-node.selected").getByRole("button", { name: "Name the group" });
      await offer.waitFor();
      await still(page);
      await shot(page, `group-new-${name}`);
      await offer.click();
      await page.keyboard.type("Fresh");
      // A press on the board keeps what was written.
      const frame = await page.locator(".canvas-frame").boundingBox();
      await page.mouse.click(frame.x + 12, frame.y + frame.height - 12);
      await until(page, "Groups.canvas", (nodes) => nodes.some((node) => node.label === "Fresh"), "the name of the new group");
      await at(page, "plain").focus();
      await page.keyboard.press("F2");
      await field.fill("");
      await page.keyboard.press("Enter");
      await until(page, "Groups.canvas", (nodes) => !("label" in nodes.find((node) => node.id === "plain")), "no name");
    });
  }
  await page.context().close();
}

// ---- The dots ----
/** Where the dots are on the screen, to a fraction of a pixel, in the empty part of the board. */
async function dotsOf(page, area) {
  const shown = (await page.screenshot({ clip: area })).toString("base64");
  return page.evaluate(async ([body, width]) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(body), (letter) => letter.charCodeAt(0))]));
    const canvas = new OffscreenCanvas(image.width, image.height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, image.width, image.height);
    const light = (x, y) => data[(y * image.width + x) * 4 + 1];
    const counts = new Map();
    for (let at = 1; at < data.length; at += 4) counts.set(data[at], (counts.get(data[at]) ?? 0) + 1);
    const ground = [...counts].sort((a, b) => b[1] - a[1])[0][0];
    const seen = new Uint8Array(image.width * image.height);
    const found = [];
    const ratio = image.width / width;
    for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) {
      if (seen[y * image.width + x] || Math.abs(light(x, y) - ground) < 3) continue;
      const todo = [[x, y]]; let sum = 0; let sx = 0; let sy = 0; let edge = false;
      seen[y * image.width + x] = 1;
      while (todo.length) {
        const [px, py] = todo.pop();
        const weight = Math.abs(light(px, py) - ground);
        sum += weight; sx += weight * (px + 0.5); sy += weight * (py + 0.5);
        if (!px || !py || px === image.width - 1 || py === image.height - 1) edge = true;
        for (const [nx, ny] of [[px + 1, py], [px - 1, py], [px, py + 1], [px, py - 1], [px + 1, py + 1], [px - 1, py - 1], [px + 1, py - 1], [px - 1, py + 1]]) {
          if (nx < 0 || ny < 0 || nx >= image.width || ny >= image.height || seen[ny * image.width + nx] || Math.abs(light(nx, ny) - ground) < 3) continue;
          seen[ny * image.width + nx] = 1; todo.push([nx, ny]);
        }
      }
      if (!edge) found.push({ x: sx / sum / ratio, y: sy / sum / ratio });
    }
    return found;
  }, [shown, area.width]);
}
const viewOf = (page) => page.evaluate(() => {
  const [, x, y, scale] = /translate\(([\d.e-]+)px, ([\d.e-]+)px\) scale\(([\d.e-]+)\)/.exec(document.querySelector(".canvas-plane").style.transform).map(Number);
  const frame = document.querySelector(".canvas-frame").getBoundingClientRect();
  return { x: x + frame.x, y: y + frame.y, scale };
});
async function dots(dark) {
  const page = await open({ dark });
  const name = dark ? "dark" : "light";
  await openFile(page, "Dots.canvas");
  await check(`${name}: the dots stay where they are on the board at every zoom and after a pan`, async () => {
    const frame = await page.locator(".canvas-frame").boundingBox();
    // The middle of the board, where no card and no control is.
    const area = { x: Math.round(frame.x + 330), y: Math.round(frame.y + 200), width: 700, height: 420 };
    const worst = [];
    const look = async (step) => {
      await page.mouse.move(frame.x + 4, frame.y + 4);
      await still(page);
      await page.waitForTimeout(200);
      const [view, found] = [await viewOf(page), await dotsOf(page, area)];
      const onBoard = (await page.locator(".canvas-node").evaluateAll((cards) => cards.map((card) => { const box = card.getBoundingClientRect(); return [box.x - 12, box.y - 12, box.right + 12, box.bottom + 12]; })));
      const clear = found.map(({ x, y }) => ({ x: x + area.x, y: y + area.y })).filter(({ x, y }) => !onBoard.some(([left, top, right, bottom]) => x > left && x < right && y > top && y < bottom));
      assert.ok(clear.length > 200, `${clear.length} dots at ${view.scale}`);
      // Every dot is on the grid the cards snap to: how far off is it on the screen?
      const off = Math.max(...clear.flatMap(({ x, y }) => [(x - view.x) / view.scale, (y - view.y) / view.scale].map((value) => Math.abs(value - Math.round(value / 20) * 20) * view.scale)));
      worst.push({ step, scale: Number(view.scale.toFixed(3)), off: Number(off.toFixed(2)) });
    };
    await page.getByRole("button", { name: "Reset zoom" }).click();
    await look("at rest");
    await shot(page, `dots-100-${name}`);
    for (let turn = 0; turn < 3; turn += 1) { await page.getByRole("button", { name: "Zoom in", exact: true }).click(); await look("zoomed in"); }
    await shot(page, `dots-in-${name}`);
    await page.mouse.move(frame.x + 600, frame.y + 300);
    await page.mouse.down({ button: "middle" });
    await page.mouse.move(frame.x + 653, frame.y + 337, { steps: 4 });
    await page.mouse.up({ button: "middle" });
    await look("panned");
    for (let turn = 0; turn < 12; turn += 1) { await page.getByRole("button", { name: "Zoom out", exact: true }).click(); if (turn % 2) await look("zoomed out"); }
    await shot(page, `dots-out-${name}`);
    console.log(`${name}: dots off the grid, in pixels: ${worst.map(({ scale, off }) => `${scale}: ${off}`).join(", ")}`);
    assert.ok(worst.every(({ off }) => off < 0.8), `a dot is ${Math.max(...worst.map(({ off }) => off))} px from its place on the board`);
  });
  await page.context().close();
}

// ---- The bar of an embed ----
async function embeds(dark, phone = false) {
  const page = await open({ dark, phone });
  const name = `${phone ? "phone" : "desktop"}-${dark ? "dark" : "light"}`;
  await openFile(page, "Embeds.md", phone);
  await page.locator(".drawing-embed").waitFor({ timeout: 20000 });
  await page.waitForTimeout(1500);
  await check(`${name}: no button of an embed stands on another`, async () => {
    const bars = page.locator(".embed-bar");
    const many = await bars.count();
    assert.ok(many >= 5, `${many} embeds with a bar`);
    for (let index = 0; index < many; index += 1) {
      const holder = bars.nth(index).locator("xpath=..");
      await holder.scrollIntoViewIfNeeded();
      if (!phone) await holder.hover({ position: { x: 12, y: 12 } });
      await page.waitForTimeout(250);
      for (const kind of ["drawing-embed", "embed-window"]) if (await holder.locator(`.${kind}`).count()) await shot(page, `embed-${kind.split("-")[kind[0] === "d" ? 0 : 1]}-${name}`);
      const clash = await holder.evaluate((element) => {
        const shownBox = (part) => { for (let at = part; at; at = at.parentElement) if (Number(getComputedStyle(at).opacity) < 0.1) return null; const box = part.getBoundingClientRect(); return box.width && box.height ? box : null; };
        const bar = shownBox(element.querySelector(":scope > .embed-bar"));
        if (!bar) return null;
        return [...element.querySelectorAll("button, summary, .drawing-edit, select, input")].filter((part) => !part.closest(".embed-bar")).flatMap((part) => {
          const box = shownBox(part);
          return box && box.left < bar.right - 1 && box.right > bar.left + 1 && box.top < bar.bottom - 1 && box.bottom > bar.top + 1 ? [`${element.className}: ${part.className || part.tagName} ${part.textContent.slice(0, 20)}`] : [];
        });
      });
      assert.deepEqual(clash ?? [], []);
    }
  });
  await check(`${name}: a drawing's bar has Edit, and it opens the drawing`, async () => {
    const holder = page.locator(".embed-framed", { has: page.locator(".drawing-embed") });
    await holder.scrollIntoViewIfNeeded();
    if (!phone) await holder.hover();
    await holder.getByRole("button", { name: "Edit", exact: true }).click();
    await page.locator(".drawing-editor").waitFor({ timeout: 20000 });
  });
  await page.context().close();
}

// ---- Web pages ----
async function web(dark, phone = false) {
  const page = await open({ dark, phone });
  const name = `${phone ? "phone" : "desktop"}-${dark ? "dark" : "light"}`;
  await openFile(page, "Web.canvas", phone);
  await check(`${name}: a web card shows the page itself`, async () => {
    await at(page, "page").frameLocator("iframe").getByText("Fresh snow").waitFor();
    await page.waitForTimeout(300);
    await shot(page, `web-${name}`);
  });
  await check(`${name}: a site that refuses frames is a card that says so and opens in the browser`, async () => {
    const card = at(page, "refuser");
    await card.getByText("This site does not let other apps show its pages.").waitFor();
    await card.getByRole("button", { name: "Open in browser" }).waitFor();
    assert.equal(await card.locator("iframe").count(), 0);
  });
  await page.context().close();
}

// ---- The graph ----
async function graph(dark, phone = false) {
  const page = await open({ dark, phone, objects: true, seed: notebook, look: JSON.stringify({ shape: "flake" }) });
  const name = `${phone ? "phone" : "desktop"}-${dark ? "dark" : "light"}`;
  if (phone) await openScreen(page, "Flake");
  else await page.getByRole("button", { name: "Flake", exact: true }).first().click();
  await page.locator(".graph-node[cx]").first().waitFor({ timeout: 20000 });
  const all = page.getByRole("button", { name: "Whole vault" });
  if (await all.getAttribute("aria-pressed") !== "true") await all.click();
  await page.waitForTimeout(6000);
  await shot(page, `graph-${name}`);
  await check(`${name}: a saved snowflake is the usual layout, and nothing offers one`, async () => {
    await page.getByRole("button", { name: "Customize" }).click();
    const panel = page.getByRole("region", { name: "Customize Flake" });
    await panel.getByRole("slider", { name: "Repulsion" }).waitFor({ timeout: 3000 });
    assert.equal(await panel.getByText("Snowflake").count(), 0);
    assert.equal(await panel.getByRole("group", { name: "Shape" }).count(), 0);
    if (!phone) await shot(page, `graph-customize-${name}`);
    await panel.getByRole("button", { name: "Close" }).click();
    await page.waitForTimeout(2500);
  });
  await check(`${name}: every note glows in the colour of its type, one without links too`, async () => {
    const found = await page.evaluate(async () => {
      const canvas = document.querySelector(".graph-canvas");
      const box = canvas.getBoundingClientRect();
      const ratio = canvas.width / box.width;
      const ctx = canvas.getContext("2d");
      const style = getComputedStyle(canvas);
      const probe = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
      const rgb = (color) => { probe.clearRect(0, 0, 1, 1); probe.fillStyle = color; probe.fillRect(0, 0, 1, 1); return [...probe.getImageData(0, 0, 1, 1).data]; };
      const tokens = Object.fromEntries(["--graph-1", "--graph-2", "--graph-3", "--graph-4", "--graph-5", "--graph-6", "--graph-7", "--graph-8", "--graph-plain"].map((token) => [token, rgb(style.getPropertyValue(token).trim())]));
      const notes = [...document.querySelectorAll(".graph-node")].map((node) => { const at = node.getBoundingClientRect(); return { id: node.dataset.id, x: at.x + at.width / 2, y: at.y + at.height / 2 }; });
      const pixel = (x, y) => [...ctx.getImageData(Math.round((x - box.x) * ratio), Math.round((y - box.y) * ratio), 1, 1).data];
      return notes.map(({ id, x, y }) => {
        // Beside the note, over nothing else: the faintest of what is around it is its ground.
        const around = Array.from({ length: 24 }, (_, at) => pixel(x + Math.cos(at * Math.PI / 12) * 11, y + Math.sin(at * Math.PI / 12) * 11)).filter((one) => one[3] < 60 && one[3] > 6);
        if (!around.length) return { id, glow: null };
        const one = around.sort((a, b) => a[3] - b[3])[Math.floor(around.length / 2)];
        const nearest = Object.entries(tokens).map(([token, color]) => [token, Math.hypot(color[0] - one[0], color[1] - one[1], color[2] - one[2])]).sort((a, b) => a[1] - b[1])[0];
        return { id, glow: nearest[0], pixel: one };
      });
    });
    const glow = Object.fromEntries(found.map((note) => [note.id, note.glow]));
    console.log(`${name}: ${JSON.stringify(glow)}`);
    assert.deepEqual(found.filter((note) => !note.glow).map((note) => note.id), [], "notes without a glow");
    // Blue for a project, violet for a person: the colours their icons have everywhere else.
    for (const id of Object.keys(notebook)) {
      const wanted = { Projects: "--graph-1", People: "--graph-4", Meetings: "--graph-5" }[id.split("/")[0]];
      assert.equal(glow[id], wanted, id);
    }
  });
  await page.context().close();
}

const jobs = {
  pictures: () => pictures(false), picturesDark: () => pictures(true),
  groups: () => groups(false), groupsDark: () => groups(true), groupsPhone: () => groups(false, true), groupsPhoneDark: () => groups(true, true),
  dots: () => dots(false), dotsDark: () => dots(true),
  embeds: () => embeds(false), embedsDark: () => embeds(true), embedsPhone: () => embeds(false, true), embedsPhoneDark: () => embeds(true, true),
  web: () => web(false), webDark: () => web(true), webPhone: () => web(false, true), webPhoneDark: () => web(true, true),
  graph: () => graph(false), graphDark: () => graph(true), graphPhone: () => graph(false, true), graphPhoneDark: () => graph(true, true),
};
try {
  const wanted = Object.entries(jobs).filter(([name]) => !options.only || name.startsWith(options.only));
  // Three pages at once: enough to be quick, few enough that nothing waits on the machine.
  await Promise.all([0, 1, 2].map(async (lane) => {
    for (const [name, job] of wanted.filter((_, index) => index % 3 === lane)) {
      try { await job(); } catch (error) { failures.push(`${name}: ${error.message}`); console.error(`FAIL ${name}: ${error.stack ?? error}`); }
    }
  }));
} finally {
  await browser.close();
  server.close();
}
if (failures.length) { console.error(`\n${failures.length} failed:\n${failures.map((line) => `- ${line}`).join("\n")}`); process.exit(1); }
console.log("canvas and graph: all checks passed");
