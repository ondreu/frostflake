#!/usr/bin/env node
// Flake stays smooth with many notes:
//   node scripts/web_graph_speed_probe.mjs [--notes 600,1200] [--times]
// It counts what the page itself draws on each frame while the notes settle,
// on a pan, a zoom, a hover and a drag, and not how long that takes, so a slow
// machine gives the same answer. One picture of the graph is some circles and
// lines for each note; the page may not draw that on every frame.
// --times also prints how long the frames were. Synthetic notes only.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { notes: { type: "string", default: "600,1200" }, times: { type: "boolean", default: false } } });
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
const browser = await chromium.launch();
const failures = [];

async function run(count) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // Every circle and line the page draws or puts into a path, by frame; what a worker draws is not the page's.
  await context.addInitScript(() => {
    window.work = { now: 0, frames: [], times: [] };
    for (const type of [CanvasRenderingContext2D, Path2D]) for (const name of ["arc", "lineTo"]) {
      const usual = type.prototype[name];
      type.prototype[name] = function (...args) { window.work.now += 1; return usual.apply(this, args); };
    }
    let last = performance.now();
    const step = (at) => { const { work } = window; work.frames.push(work.now); work.times.push(at - last); work.now = 0; last = at; requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike?.store);
  await page.evaluate(async (count) => {
    let state = 5;
    const random = () => { state = (state * 48271) % 2147483647; return state / 2147483647; };
    const folders = ["Garden", "Work", "Reading", "Recipes", "Travel", "Health"];
    const name = (index) => `${folders[index % 6]} ${index}`;
    let next = 0;
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (next < count) {
        const index = next++;
        // Links go to notes of the same folder, and now and then to any other.
        const links = index < 6 ? [] : [index - 6 * (1 + Math.floor(random() ** 2 * Math.floor(index / 6))), ...random() < 0.1 ? [Math.floor(random() * index)] : []];
        await window.pkmSpike.store.put(`${folders[index % 6]}/${name(index)}.md`, new TextEncoder().encode(`# ${name(index)}\n\n${links.map((to) => `[[${name(to)}]]`).join(" ")}\n`));
      }
    }));
  }, count);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.store);
  await page.getByRole("button", { name: "Flake", exact: true }).first().click();
  const graph = page.locator("section.glacier-graph");
  const vault = graph.getByRole("button", { name: "Whole vault" });
  await vault.waitFor();
  if (await vault.getAttribute("aria-pressed") !== "true") await vault.click();
  await page.waitForFunction(() => document.querySelector(".graph-node[data-x]") && !document.querySelector(".graph-arranging"));
  // The first picture of a smaller graph is drawn by the page itself, before the painter has started.
  await page.waitForTimeout(700);

  const during = async (label, act) => {
    await page.evaluate(() => { window.work.frames.length = window.work.times.length = 0; });
    await act();
    const { frames, times } = await page.evaluate(() => window.work);
    const middle = (list, part = 0.5) => [...list].sort((a, b) => a - b)[Math.floor(list.length * part)];
    const many = middle(frames, 0.9);
    console.log(`${count} notes, ${label}: ${frames.length} frames, ${middle(frames)} circles and lines on the middle one, ${many} on one of ten${values.times ? `; ${middle(times).toFixed(0)} ms, p95 ${middle(times, 0.95).toFixed(0)} ms` : ""}`);
    // A picture of the graph has more than one circle for each note. What is lit and in the hand is some tens.
    if (many > count / 3) failures.push(`${count} notes, ${label}: the page draws ${many} circles and lines on a frame`);
  };
  const box = await graph.locator(".graph-stage").boundingBox();
  const x = box.x + box.width / 2; const y = box.y + box.height / 2;
  const circle = async (cx, cy, reach, turns = 40) => {
    for (let at = 0; at < turns; at += 1) { await page.mouse.move(cx + Math.sin(at / 6) * reach, cy + Math.sin(at / 8) * reach * 0.7); await page.waitForTimeout(16); }
  };
  await during("settling", () => page.waitForTimeout(1200));
  const place = () => page.locator(".graph-node").first().evaluate((node) => `${node.dataset.x},${node.dataset.y}`);
  const rest = async () => { for (let before = "", tries = 0; tries < 60; tries += 1) { const now = await place(); if (now === before) return; before = now; await page.waitForTimeout(500); } throw new Error("the graph never rests"); };
  await rest();
  await page.waitForTimeout(700);
  await page.mouse.move(box.x + 30, box.y + 30); await page.mouse.down();
  await during("pan", () => circle(box.x + 200, box.y + 200, 150));
  await page.mouse.up();
  await graph.getByRole("button", { name: "Fit graph" }).click();
  await page.waitForTimeout(700);
  await page.mouse.move(x, y);
  await during("zoom", async () => { for (let turn = 0; turn < 12; turn += 1) { await page.mouse.wheel(0, turn < 6 ? -60 : 60); await page.waitForTimeout(60); } });
  await page.waitForTimeout(700);
  // From note to note, resting on each until its links light up.
  const spots = await page.evaluate(() => [...document.querySelectorAll(".graph-node")].slice(0, 60).map((node) => { const at = node.getBoundingClientRect(); return [at.x + at.width / 2, at.y + at.height / 2]; }));
  await during("hover", async () => { for (const [px, py] of spots.slice(0, 6)) { await page.mouse.move(px, py, { steps: 4 }); await page.waitForTimeout(250); } });
  assert.ok(await page.locator(".graph-node.dim").count() > 0, "no note was lit by the pointer");
  const [nx, ny] = spots.find(([px, py]) => Math.hypot(px - x, py - y) < 250) ?? spots[0];
  const id = await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest(".graph-node")?.dataset.id, [nx, ny]);
  await page.mouse.move(nx, ny); await page.mouse.down();
  await during("drag", () => circle(nx + 20, ny, 90));
  await page.mouse.move(nx + 60, ny + 40);
  await page.waitForTimeout(300);
  // The note is in the hand, also where its element is asked.
  const held = await page.evaluate(([px, py]) => { const all = [...document.querySelectorAll(".graph-node")].map((node) => { const at = node.getBoundingClientRect(); return Math.hypot(at.x + at.width / 2 - px, at.y + at.height / 2 - py); }); return Math.min(...all); }, [nx + 60, ny + 40]);
  assert.ok(id && held < 6, `no note is under the pointer that holds ${id} (${held})`);
  await page.mouse.up();
  await rest();
  await page.waitForTimeout(2500);
  const still = await page.evaluate(async () => { window.work.frames.length = 0; await new Promise((done) => setTimeout(done, 700)); return Math.max(...window.work.frames); });
  if (still > 0) failures.push(`${count} notes: a graph at rest is drawn again (${still})`);
  assert.deepEqual(errors, []);
  await context.close();
}
try {
  await Promise.all(values.notes.split(",").map((count) => run(Number(count))));
  if (failures.length) { console.error(failures.join("\n")); process.exitCode = 1; } else console.log("graph speed: passed");
} finally { await browser.close(); server.close(); }
