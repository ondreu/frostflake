#!/usr/bin/env node
// The left panel of a folder notebook, and the phone's Explorer: files stand
// under their folder, nothing empty takes room, one New control, tags in line.
//
//   node scripts/web_left_panel_probe.mjs [--shots DIR]
import { openScreen } from "./web_phone.mjs";
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { shots: { type: "string" } } });
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(new URL("../", import.meta.url).pathname);
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
if (values.shots) await mkdir(values.shots, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  if (!file.startsWith(`${dist}/`) || !(await stat(file).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;

const files = {
  "Projects/Garden.md": "# Garden\n#garden/plan\n", "Projects/2026/Plan.md": "# Plan\n#home\n", "Projects/2026/Budget.csv": "a,b\n1,2\n",
  "Projects/Kitchen renovation with a rather long name.md": "# Kitchen\n", "People/Ada.md": "# Ada\n#people\n", "Welcome.md": "# Welcome\n",
};
const browser = await playwright.chromium.launch();
let checks = 0;
const ok = (value, message) => { assert.ok(value, message); checks += 1; };

async function run({ name, width, height, dark = false }) {
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? "dark" : "light", hasTouch: phone, isMobile: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = async (step) => { if (values.shots) { await page.waitForTimeout(250); await page.screenshot({ path: join(values.shots, `${name}-${step}.png`) }); } };
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike);
  await page.evaluate(async (all) => { for (const [path, text] of Object.entries(all)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text)); }, files);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  if (phone) await openScreen(page, "Explorer");
  const tree = page.locator('nav[aria-label="Files"]');
  const row = (path) => tree.locator(`button[title="${path}"]`);
  await row("Projects").click();
  await row("Projects/2026").click();
  await row("Projects/2026/Plan.md").waitFor();
  const icon = async (path, which = "last") => (await row(path).locator("svg.icon")[which]().boundingBox()).x;
  const folder = await icon("Projects");
  const near = (a, b) => Math.abs(a - b) < 1.5;
  ok(near(await icon("Welcome.md"), folder), `${name}: a file stands in line with the folders beside it`);
  ok(near(await icon("Projects/Garden.md"), await icon("Projects/2026")), `${name}: also inside a folder`);
  ok(await icon("Projects/Garden.md") > folder + 8, `${name}: a file inside a folder is set in`);
  ok(await icon("Projects/2026/Plan.md") > await icon("Projects/Garden.md") + 8, `${name}: and further in a folder in it`);
  ok(await tree.evaluate((node) => node.scrollWidth <= node.clientWidth), `${name}: a long name does not widen the tree`);
  if (phone) {
    ok(await row("Projects/2026").evaluate((node) => getComputedStyle(node).boxShadow === "none"), `${name}: a folder just opened is not marked like an open note`);
  } else {
    const gap = await page.evaluate(() => document.querySelector(".explorer-title").getBoundingClientRect().top - document.querySelector(".sidebar-shortcuts").getBoundingClientRect().bottom);
    ok(gap < 20, `${name}: Explorer starts right below the shortcuts (${gap}px)`);
    ok(await page.locator(".side-bottom").evaluate((node) => getComputedStyle(node, "::before").backgroundImage.includes("gradient")), `${name}: the list fades out above Graph`);
  }
  await shot("files");

  ok(await page.getByRole("button", { name: "Import a folder", exact: true }).count() === 0, `${name}: importing has no row of its own`);
  // The phone makes new things with its own round button.
  if (!phone) {
    // One New control, and importing is one of its choices.
    await page.locator("[data-explorer-new]").click();
    const menu = page.getByRole("menu", { name: "New", exact: true });
    await menu.waitFor();
    const box = await menu.boundingBox();
    ok(await menu.evaluate((node) => { const { left, right, top } = node.getBoundingClientRect(); return [left + 3, right - 3].every((x) => node.contains(document.elementFromPoint(x, top + 12))); })
      && box.x >= 0 && box.x + box.width <= width, `${name}: the New menu is whole`);
    const starts = await menu.locator("svg.icon").evaluateAll((all) => all.map((node) => node.getBoundingClientRect().left));
    ok(starts.length === 7 && Math.max(...starts) - Math.min(...starts) < 1.5, `${name}: its choices are in line`);
    await shot("new");
    const chooser = page.waitForEvent("filechooser");
    await menu.getByRole("menuitem", { name: "Import a folder…" }).click();
    await chooser;
    ok(true, `${name}: Import a folder opens the picker`);
    // With an open note there is a heading below, which stays on top of the list.
    await row("Welcome.md").click();
    await page.getByRole("button", { name: "Recent", exact: true }).waitFor();
    await row("Projects").click();
    await page.locator("[data-explorer-new]").click();
    await menu.waitFor();
    const covered = await menu.getByRole("menuitem").evaluateAll((all) => all.filter((node) => { const { left, top, width, height } = node.getBoundingClientRect(); return ![3, height / 2, height - 3].every((y) => node.contains(document.elementFromPoint(left + width / 2, top + y))); }).map((node) => node.textContent));
    await shot("new-over-recent");
    ok(covered.length === 0, `${name}: no heading covers the New menu (${covered})`);
    await page.keyboard.press("Escape");
    await row("Projects").click();
  }

  if (!phone) {
    const side = page.getByRole("navigation", { name: "Vault" });
    ok(await side.getByRole("region", { name: "Pinned" }).count() === 0, `${name}: no empty Pinned`);
    ok(await side.locator(".sidebar-shortcuts .count").count() === 0, `${name}: no zeros`);
    ok(await side.locator(".daily-open").innerText() === "Daily", `${name}: Daily says its name`);
    const tops = await side.locator(".sidebar-shortcuts .row > span").evaluateAll((all) => all.map((node) => node.getBoundingClientRect().top));
    ok(Math.max(...tops) - Math.min(...tops) < 1.5, `${name}: the shortcuts' names are on one line (${tops})`);
    const middle = (node) => { const { top, height } = node.getBoundingClientRect(); return top + height / 2; };
    ok(near(await side.locator(".explorer-title h2").evaluate(middle), await side.locator("[data-explorer-new]").evaluate(middle)), `${name}: New is on the heading's line`);
  }
  await page.locator('[data-explorer-mode="tags"]').click();
  const text = (tag) => page.locator(`[data-tag-link="${tag}"]`).evaluate((node) => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect().left; });
  await page.locator('[data-tag-link="people"]').waitFor();
  ok(near(await text("people"), await text("garden")), `${name}: tags are in line, with and without tags inside`);
  await shot("tags");
  ok(errors.length === 0, `${name}: no page errors: ${errors.join("; ")}`);
  await context.close();
}

try {
  await Promise.all([
    run({ name: "desktop-light", width: 1440, height: 900 }),
    run({ name: "desktop-dark", width: 1100, height: 700, dark: true }),
    run({ name: "phone-light", width: 412, height: 915 }),
    run({ name: "phone-dark", width: 360, height: 740, dark: true }),
  ]);
  console.log(`left panel: ${checks} checks passed`);
} finally {
  await browser.close();
  server.close();
}
