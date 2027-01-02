#!/usr/bin/env node
// Flake drawn by the graphics card shows the picture the page paints without one,
// and when the card goes away, the page takes over:
//   node scripts/web_graph_card_probe.mjs [--shots DIR]
// A program stands in for the card, so this runs anywhere. Synthetic notes only.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { shots: { type: "string" } } });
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
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
if (values.shots) await mkdir(values.shots, { recursive: true });
const errors = [];

async function open(card) {
  const context = await browser.newContext({ viewport: { width: 1100, height: 800 }, reducedMotion: "reduce" });
  await context.addInitScript((card) => {
    globalThis.frostflakeGraphGl = card;
    if (card) return;
    const usual = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { return kind === "webgl2" ? null : usual.call(this, kind, ...rest); };
  }, card);
  const page = await context.newPage();
  page.setDefaultTimeout(40_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike?.store);
  await page.evaluate(async () => {
    const folders = ["Garden", "Work", "Reading"];
    for (let index = 0; index < 260; index += 1) {
      const links = [index && `[[Note ${Math.floor(index / 3)}]]`, index % 20 === 7 && `[[Not there ${index}]]`].filter(Boolean).join(" ");
      await window.pkmSpike.store.put(`${folders[index % 3]}/Note ${index}.md`, new TextEncoder().encode(`# Note ${index}\n\n${links}\n`));
    }
  });
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.store);
  await page.getByRole("button", { name: "Flake", exact: true }).first().click();
  const graph = page.locator("section.glacier-graph");
  const vault = graph.getByRole("button", { name: "Whole vault" });
  await vault.waitFor();
  if (await vault.getAttribute("aria-pressed") !== "true") await vault.click();
  const place = () => page.locator(".graph-node").first().evaluate((node) => `${node.dataset.x},${node.dataset.y}`);
  await page.locator(".graph-node[data-x]").first().waitFor();
  for (let before = ""; ;) { const now = await place(); if (now === before) break; before = now; await page.waitForTimeout(500); }
  await page.waitForTimeout(800);
  return { page, stage: graph.locator(".graph-stage") };
}

/** How far two pictures are apart: the mean of all points, and the part of those that differ clearly. */
const apart = (page, a, b) => page.evaluate(async ([a, b]) => {
  const read = async (text) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0))]));
    const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
    ctx.drawImage(image, 0, 0);
    return ctx.getImageData(0, 0, image.width, image.height);
  };
  const [one, two] = [await read(a), await read(b)];
  if (one.width !== two.width || one.height !== two.height) return { mean: 255, far: 1 };
  let sum = 0; let far = 0;
  for (let at = 0; at < one.data.length; at += 4) {
    const gap = Math.max(...[0, 1, 2].map((part) => Math.abs(one.data[at + part] - two.data[at + part])));
    sum += gap; if (gap > 90) far += 1;
  }
  return { mean: sum / (one.data.length / 4), far: far / (one.data.length / 4) };
}, [a.toString("base64"), b.toString("base64")]);

try {
  const [card, paint] = await Promise.all([open(true), open(false)]);
  assert.equal(await card.page.locator("canvas.graph-canvas").count(), 2, "the card has a canvas of its own");
  assert.equal(await paint.page.locator("canvas.graph-canvas").count(), 1);
  const look = async (name) => {
    const shots = [await card.stage.screenshot(), await paint.stage.screenshot()];
    if (values.shots) await Promise.all(shots.map((shot, index) => writeFile(join(values.shots, `${name}-${index ? "painted" : "card"}.png`), shot)));
    const { mean, far } = await apart(paint.page, ...shots);
    console.log(`${name}: ${mean.toFixed(2)} of 255 apart, ${(far * 100).toFixed(2)} % clearly`);
    assert.ok(mean < 2 && far < 0.006, `${name}: the two pictures differ`);
  };
  await look("rest");
  for (const { page, stage } of [card, paint]) {
    const box = await stage.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let turn = 0; turn < 10; turn += 1) { await page.mouse.wheel(0, -60); await page.waitForTimeout(30); }
    await page.waitForTimeout(900);
  }
  await look("near");
  for (const { page } of [card, paint]) {
    const [x, y] = await page.locator('.graph-node[data-id$="Note 5.md"]').evaluate((node) => { const at = node.getBoundingClientRect(); return [at.x + at.width / 2, at.y + at.height / 2]; });
    await page.mouse.move(x, y);
    await page.waitForTimeout(1200);
  }
  await look("lit");
  // The card is lost: the page paints, and nothing of the graph is gone.
  await card.page.evaluate(() => document.querySelector("canvas.graph-canvas").getContext("webgl2").getExtension("WEBGL_lose_context").loseContext());
  await card.page.waitForFunction(() => document.querySelectorAll("canvas.graph-canvas").length === 1);
  await card.page.waitForTimeout(1500);
  await look("without the card");
  assert.deepEqual(errors, []);
  console.log("graph card: passed");
} finally { await browser.close(); server.close(); }
