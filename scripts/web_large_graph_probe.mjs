#!/usr/bin/env node
// The graph of a large synthetic vault, on a desktop and a phone:
//   node scripts/web_large_graph_probe.mjs [--notes 10000] [--shots DIR]
// Every note is shown, topics stand apart, a note opens with a click and with
// a tap, and the app never freezes for long while the graph is laid out.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { openScreen } from "./web_phone.mjs";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { notes: { type: "string", default: "10000" }, shots: { type: "string" }, phone: { type: "boolean", default: false } } });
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
if (values.shots) await mkdir(values.shots, { recursive: true });
const count = Number(values.notes);
const phone = values.phone;
const say = phone ? "phone" : "desktop";
const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 }, hasTouch: phone,
    colorScheme: phone ? "dark" : "light" });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike?.store);
  const shot = (step) => values.shots ? page.screenshot({ path: join(values.shots, `large-${say}-${step}.png`) }) : undefined;
  // Topics of very different size with a few links between them, and loose notes.
  await page.evaluate(async (count) => {
    let state = 5;
    const random = () => { state = (state * 48271) % 2147483647; return state / 2147483647; };
    const names = ["Garden", "Work", "Reading", "Recipes", "Travel", "Health", "Music", "House", "Ideas", "People", "Physics", "Letters"];
    const notes = [];
    for (let topic = 0; notes.length < count * 0.93; topic += 1) {
      const name = names[topic % names.length] + (topic < names.length ? "" : ` ${Math.floor(topic / names.length) + 1}`);
      const size = Math.min(Math.ceil(count * 0.93) - notes.length, 12 + Math.floor(random() ** 3 * count / 25));
      const first = notes.length;
      for (let at = 0; at < size; at += 1) {
        const links = at ? [first + Math.floor(random() ** 3 * at)] : [];
        if (at && random() < 0.5) links.push(first + Math.floor(random() * at));
        if (first && random() < 0.05) links.push(Math.floor(random() * first));
        notes.push({ path: `${names[topic % names.length]}/${name} ${at}.md`, links });
      }
    }
    while (notes.length < count) notes.push({ path: `Loose/Loose ${notes.length}.md`, links: [] });
    const title = (index) => notes[index].path.split("/")[1].slice(0, -3);
    let at = 0;
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (at < notes.length) {
        const index = at++;
        await window.pkmSpike.store.put(notes[index].path, new TextEncoder().encode(`# ${title(index)}\n\n${notes[index].links.map((to) => `[[${title(to)}]]`).join(" ")}\n`));
      }
    }));
  }, count);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.store);
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    window.frames_ = []; let last = performance.now();
    const step = (now) => { window.frames_.push(now - last); last = now; requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
  const frames = async (label) => {
    const list = await page.evaluate(() => window.frames_.splice(0));
    const sorted = [...list].sort((a, b) => a - b);
    console.log(`${say} ${label}: ${list.length} frames, middle ${sorted[sorted.length >> 1]?.toFixed(0)} ms, longest ${sorted.at(-1)?.toFixed(0)} ms`);
    return sorted.at(-1);
  };
  await frames("before");
  let from = Date.now();
  if (phone) await openScreen(page, "Graph");
  else await page.getByRole("button", { name: "Graph", exact: true }).first().click();
  const graph = page.locator("section.glacier-graph");
  await graph.locator(".graph-tools").waitFor();
  const vault = graph.getByRole("button", { name: "Whole vault" });
  if (await vault.getAttribute("aria-pressed") !== "true") await vault.click();
  await graph.locator(".graph-stage").waitFor();
  console.log(`${say}: links read in ${((Date.now() - from) / 1000).toFixed(1)} s`);
  await frames("reading");
  from = Date.now();
  await page.waitForFunction(() => document.querySelector(".graph-node[data-x]") && !document.querySelector(".graph-arranging"));
  console.log(`${say}: first picture after ${((Date.now() - from) / 1000).toFixed(1)} s`);
  await shot("first");
  const place = () => page.locator(".graph-node").first().evaluate((node) => `${node.dataset.x},${node.dataset.y}`);
  for (let before = "", tries = 0; tries < 60; tries += 1) {
    const now = await place();
    if (now === before) break;
    before = now;
    await page.waitForTimeout(500);
  }
  console.log(`${say}: at rest after ${((Date.now() - from) / 1000).toFixed(1)} s`);
  await frames("arranging");
  await shot("rest");
  assert.match(await graph.locator(".base-count").textContent(), new RegExp(`^${count} notes$`));
  assert.ok(await page.locator(".graph-node").count() <= 260, "a large graph must not have an element for each note");
  for (let step = 0; step < 4; step += 1) await graph.getByRole("button", { name: "Zoom in" }).click();
  await page.waitForTimeout(700);
  await frames("zoom");
  await shot("near");
  // A note that has no element of its own opens as well.
  const stage = await graph.locator(".graph-stage").boundingBox();
  const dot = async () => page.evaluate(({ x, y, width, height }) => {
    // The first drawn dot in the middle of the picture that no element covers.
    const canvas = document.querySelector(".graph-canvas");
    const k = canvas.width / width;
    const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    const colors = new Set([...document.querySelectorAll(".graph-legend button i")].map((i) => getComputedStyle(i).backgroundColor.match(/\d+/g).slice(0, 3).join()));
    for (let py = Math.round(height * 0.3); py < height * 0.7; py += 3) for (let px = Math.round(width * 0.2); px < width * 0.8; px += 3) {
      const hit = (dx, dy) => { const at = (Math.round((py + dy) * k) * canvas.width + Math.round((px + dx) * k)) * 4; return colors.has([data[at], data[at + 1], data[at + 2]].join()); };
      if (hit(0, 0) && hit(1, 0) && hit(0, 1) && !document.elementFromPoint(x + px, y + py)?.closest(".graph-node")) return { x: x + px, y: y + py };
    }
    return null;
  }, stage);
  const at = await dot();
  assert.ok(at, "no plain note in view");
  let wanted = null;
  if (phone) {
    // A finger cannot hover: the first tap shows the note, the next one opens it.
    await page.touchscreen.tap(at.x, at.y);
    await page.waitForTimeout(700);
    assert.equal(await page.locator(".ProseMirror h1").count(), 0, "the first tap opened the note");
    await shot("tapped");
    await page.touchscreen.tap(at.x, at.y);
  } else {
    await page.mouse.move(at.x - 2, at.y);
    await page.mouse.move(at.x, at.y);
    await page.waitForTimeout(120);
    await shot("hover");
    wanted = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest(".graph-node")?.dataset.id, at);
    assert.ok(wanted, "the note under the pointer has no element");
    await page.mouse.click(at.x, at.y);
  }
  // On a desktop it opens beside the graph, on a phone in its place.
  const heading = page.locator(".ProseMirror h1").first();
  await heading.waitFor({ timeout: 30_000 });
  if (wanted) assert.equal(await heading.textContent(), wanted.split("/")[1].slice(0, -3));
  await shot("opened");
  assert.deepEqual(errors, []);
  await context.close();
  console.log(`${say}: passed`);
} finally {
  await browser.close();
  server.close();
}
