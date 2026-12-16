#!/usr/bin/env node
// Throwaway reproduction probe for Dana run-6 finding 5. Reads the real app's
// saved Hearth layout from a synthetic OPFS vault after remove/re-add/reload.
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const dist = resolve(root, "apps/web/dist");
const evidence = join(root, "test-results", "dana6-probe");
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  if (!file.startsWith(`${dist}${sep}`) || !(await stat(file).catch(() => null))?.isFile()) return response.writeHead(404).end();
  response.writeHead(200, { "content-type": mime[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${server.address().port}/`;
await mkdir(evidence, { recursive: true });
const browser = await playwright.chromium.launch();
const W = 1440, H = 900;

async function openHearth(page) {
  await page.getByRole("button", { name: "Hearth", exact: true }).click();
  await page.locator(".hearth").waitFor();
}
async function defaults(page) {
  await page.getByLabel("Hearth settings", { exact: true }).click();
  await page.getByRole("button", { name: "Restore default layout", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Restore default layout" });
  await preview.getByRole("button", { name: "Restore default layout", exact: true }).click();
  await page.locator(".hearth-card").first().waitFor();
}
async function addHabit(page, label) {
  await page.getByLabel("Hearth settings", { exact: true }).click();
  await page.locator(".hearth").getByRole("button", { name: "Add artifact", exact: true }).click();
  const library = page.getByRole("dialog", { name: "Add artifact" });
  await library.locator("input[type=search]").fill("Habit tracker · Daily notes");
  await library.locator("article").filter({ hasText: "Habit tracker · Daily notes" }).first()
    .getByRole("button", { name: "Add", exact: true }).click();
  await page.waitForTimeout(1200);
  const alert = await library.locator('[role="alert"]').allTextContents();
  const state = await page.evaluate(async () => {
    const snap = await window.pkmSpike.host.hearthRead();
    return { saved: snap?.layout?.cards?.map((c) => ({ id: c.id, title: c.title, grid: c.grid?.wide })), rendered: [...document.querySelectorAll("article.hearth-card")].map((n) => n.getAttribute("aria-label")) };
  });
  console.log(`${label}: library alert=${JSON.stringify(alert)} saved count=${state.saved?.length} rendered count=${state.rendered.length}`);
  console.log(`${label}: saved titles=${JSON.stringify(state.saved?.map((c) => c.title))}`);
  console.log(`${label}: rendered titles=${JSON.stringify(state.rendered)}`);
  console.log(`${label}: saved grids=${JSON.stringify(state.saved?.map((c) => c.grid))}`);
  if (await library.isVisible()) await page.getByRole("button", { name: "Close", exact: true }).last().click().catch(() => {});
  return state;
}
async function removeHabit(page) {
  const habit = page.locator(".hearth").getByRole("article", { name: "Habit tracker · Daily notes", exact: true }).last();
  await habit.scrollIntoViewIfNeeded();
  await habit.locator(".hearth-card-actions > summary").click();
  await habit.getByRole("button", { name: "Remove card", exact: true }).click();
  await page.waitForTimeout(1200);
  const state = await page.evaluate(async () => {
    const snap = await window.pkmSpike.host.hearthRead();
    return { saved: snap?.layout?.cards?.map((c) => c.title), rendered: [...document.querySelectorAll("article.hearth-card")].map((n) => n.getAttribute("aria-label")) };
  });
  console.log(`after remove: saved=${JSON.stringify(state.saved)} rendered=${JSON.stringify(state.rendered)}`);
}
async function snapshot(page, label) {
  const state = await page.evaluate(async () => {
    const snap = await window.pkmSpike.host.hearthRead();
    return { saved: snap?.layout?.cards?.map((c) => c.title), rendered: [...document.querySelectorAll("article.hearth-card")].map((n) => n.getAttribute("aria-label")), scrollable: snap?.layout?.scrollable, box: { h: document.querySelector(".hearth-scroll")?.clientHeight } };
  });
  console.log(`${label}: ${JSON.stringify(state)}`);
}

try {
  const context = await browser.newContext({ viewport: { width: W, height: H }, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.on("dialog", (dialog) => void dialog.dismiss());
  page.on("pageerror", (error) => console.log(`pageerror: ${error.message}`));
  await page.goto(base + "?store=opfs");
  await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
  await openHearth(page);
  await defaults(page);
  await snapshot(page, "fresh defaults");
  await addHabit(page, "first add");
  await removeHabit(page);
  await addHabit(page, "second add");
  await page.screenshot({ path: join(evidence, "after-readd.png") });
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
  await openHearth(page);
  await snapshot(page, "after reload");
  await page.screenshot({ path: join(evidence, "after-reload.png") });
  await context.close();
} finally {
  await browser.close();
  server.close();
}
