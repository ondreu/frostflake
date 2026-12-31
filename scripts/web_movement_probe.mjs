#!/usr/bin/env node
// Every movement is drawn by the compositor alone: only what can be moved
// without the page is animated (place, size as a scale, opacity, colours), the
// text of a long note is laid out at most once, and its style is worked out at
// most once. A panel that animated its width broke the lines of the note in
// each frame, which a fast computer hides and a small laptop does not.
// The browser's own trace counts; no time is measured. Synthetic files only.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_movement_probe.mjs
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist");
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({ headless: true });
const failures = [];

/** What may change while something moves: none of it lays anything out. */
const FREE = /^(transform|translate|rotate|scale|opacity|visibility|color|fill|stroke|filter|(background|border|outline|text-decoration|caret|(border-(top|right|bottom|left|(block|inline)(-(start|end))?)))-color|box-shadow|text-shadow|--card-fade)$/;
const PARTS = 60;
const words = "snow winter lantern cloud harbour copper stone river amber quiet meadow paper ".repeat(5);
const long = `---\nstatus: open\n---\n\n# Long\n\n<details>\n<summary>Fold</summary>\n\n${words}\n\n</details>\n\n${Array.from({ length: PARTS }, (_, part) => `## Part ${part}\n\n${words}\n\n${words}\n\n- one\n- two\n\n${words}\n`).join("\n")}`;
const card = (id, x, y) => ({ id, type: "text", text: `# ${id}`, x, y, width: 200, height: 100 });
const files = {
  "Long.md": long, "Folder/One.md": "# One\n\n[[Long]]\n", "Folder/Two.md": "# Two\n", "Short.md": "# Short\n",
  "Table.base": "views:\n  - type: table\n    name: Table\n    order:\n      - file.name\n",
  "Board.canvas": JSON.stringify({ nodes: [card("a", 0, 0), card("b", 400, 200)], edges: [] }),
};

async function open(options) {
  const page = await browser.newPage({ reducedMotion: "no-preference", ...options });
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (error) => failures.push(`page error: ${error.message}`));
  // A model that is set up shows the AI dock. Nothing is asked of it.
  await page.addInitScript(() => localStorage.setItem("pkm-ai", JSON.stringify({ provider: "openai", baseUrl: "http://localhost:9/v1", model: "none" })));
  await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 60_000 });
  await page.evaluate(async (seed) => {
    for (const [path, source] of Object.entries(seed)) await window.pkmSpike.store.put(path, new TextEncoder().encode(source));
  }, files);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 60_000 });
  // Notes what is animated: by the page's own call, and in each frame by the style sheets.
  await page.evaluate(() => {
    window.animated = new Set();
    // Each width a paragraph of the note gets is one more time that its lines are broken.
    let last, width;
    window.broken = 0;
    const lines = new ResizeObserver(([entry]) => {
      const now = Math.round(entry.contentRect.width * 10);
      if (now && width && now !== width) window.broken += 1;
      if (now) width = now;
    });
    const note = (animation) => {
      const effect = animation.effect, on = effect?.target;
      if (!on || on.closest?.(".hearth-embers, .snow")) return;
      const names = animation.transitionProperty ? [animation.transitionProperty]
        : effect.getKeyframes().flatMap((frame) => Object.keys(frame).filter((key) => !["offset", "computedOffset", "easing", "composite"].includes(key)));
      const where = `${on.localName}.${(on.getAttribute("class") ?? "").split(" ")[0]}`;
      for (const name of names) window.animated.add(`${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)} on ${where}`);
    };
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...how) { const animation = animate.apply(this, how); note(animation); return animation; };
    const look = () => {
      const paragraph = document.querySelector(".doc-scroll:not([hidden]) .ProseMirror p");
      if (paragraph !== last) { lines.disconnect(); last = paragraph; width = 0; if (paragraph) lines.observe(paragraph); }
      document.getAnimations().forEach(note); requestAnimationFrame(look); };
    look();
  });
  return page;
}

/** Does it, waits for its end, and tells how often the lines of the note were broken and the style of the page worked out. */
async function movement(page, name, act, { relaid = 1, restyled = 1, moves = true } = {}) {
  const size = await page.evaluate(() => { window.animated.clear(); window.broken = 0; return document.querySelectorAll("*").length; });
  if (process.env.PROBE_SPOIL) await page.addStyleTag({ content: process.env.PROBE_SPOIL });
  await browser.startTracing(page, { categories: ["devtools.timeline"] });
  await act();
  await page.waitForTimeout(700);
  const trace = JSON.parse((await browser.stopTracing()).toString()).traceEvents;
  const animated = await page.evaluate(() => [...window.animated]);
  const layouts = await page.evaluate(() => window.broken);
  const styles = trace.filter((event) => event.name === "UpdateLayoutTree" && (event.args.elementCount ?? 0) > size / 2).length;
  const wrong = animated.filter((what) => !FREE.test(what.split(" on ")[0]));
  const line = `${name}: the note laid out ${layouts}×, styled ${styles}×; ${animated.length} things animated`;
  const faults = [
    wrong.length && `it animates what lays the page out: ${wrong.join(", ")}`,
    layouts > relaid && `the lines of the note were broken ${layouts} times`,
    styles > restyled && `the style of the whole page was worked out ${styles} times`,
    moves && !animated.length && "nothing moved",
    typeof moves === "string" && !animated.some((what) => what.startsWith(moves)) && `nothing moved by ${moves}`,
  ].filter(Boolean);
  if (faults.length) { failures.push(`${name}: ${faults.join("; ")}`); console.error(`FAIL ${failures.at(-1)}`); } else console.log(`PASS ${line}`);
}

const button = (page, name) => page.getByRole("button", { name, exact: true }).locator("visible=true").first();
const drag = async (page, from, by) => {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let step = 1; step <= 12; step += 1) { await page.mouse.move(from.x + by.x * step / 12, from.y + by.y * step / 12); await page.waitForTimeout(16); }
  await page.mouse.up();
};
const middle = async (locator) => { const box = await locator.boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };

// ---- Desktop: everything beside a long note that is open.
{
  const page = await open({ viewport: { width: 1440, height: 900 } });
  const row = (path) => page.locator(`[data-explorer-note="${path}"]`).first();
  await row("Long.md").click();
  await page.locator(".ProseMirror").first().waitFor();
  await page.waitForTimeout(1500);
  for (const [name, label] of [["the sidebar closes", "Collapse sidebar"], ["the sidebar opens", "Expand sidebar"], ["the context closes", "Close context"], ["the context opens", "Show context"]]) {
    // What a panel shows keeps its width on the way: it fades, and is never squeezed.
    const inside = page.locator(label.endsWith("sidebar") ? ".side-open" : ".ctx .ctx-scroll"), before = await inside.evaluate((element) => element.clientWidth);
    let on = before;
    await movement(page, name, async () => { await button(page, label).click(); on = await inside.evaluate((element) => element.closest("[data-moving]") ? element.clientWidth : -1); });
    if (on !== -1 && Math.abs(on - before) > 2) { failures.push(`${name}: what is in the panel got ${on} px instead of ${before}`); console.error(`FAIL ${failures.at(-1)}`); }
  }
  const edge = (panel) => page.locator(`${panel} > .panel-grip`);
  await movement(page, "the sidebar's edge is dragged", async () => drag(page, await middle(edge(".side")), { x: 60, y: 0 }), { moves: false });
  await movement(page, "the context's edge is dragged", async () => drag(page, await middle(edge(".right-col")), { x: -60, y: 0 }), { moves: false });
  await page.locator(".agent-toggle").click();
  await page.locator(".ai-empty").waitFor();
  // Its heights: the most it can have while it is held, and the one it is let go with.
  await page.evaluate(() => {
    window.heights = -1;
    new ResizeObserver(() => { window.heights += 1; }).observe(document.querySelector(".agent-dock"));
  });
  await page.waitForTimeout(400);
  await movement(page, "the AI dock's edge is dragged", async () => drag(page, await middle(page.locator(".ai-grip")), { x: 0, y: -90 }), { moves: false, relaid: 0 });
  const heights = await page.evaluate(() => window.heights);
  if (heights > 2) { failures.push(`the AI dock's edge: it was laid out in ${heights} heights`); console.error(`FAIL ${failures.at(-1)}`); }
  await page.locator(".agent-toggle").click();
  await page.waitForTimeout(400);
  await movement(page, "a folder opens", () => page.locator(".tree-row", { hasText: "Folder" }).first().click(), { relaid: 0, restyled: 0 });
  await movement(page, "the menu of New opens", () => button(page, "Choose what to create").click(), { relaid: 0, restyled: 0 });
  await page.keyboard.press("Escape");
  await movement(page, "the view options open", () => page.locator('summary[aria-label="View options"]').click(), { relaid: 0, restyled: 0 });
  await page.keyboard.press("Escape");
  await movement(page, "the Insert menu opens", () => button(page, "Insert").click(), { relaid: 0, restyled: 0 });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  // A modal dialog makes all that is behind it inert, and the browser has to tell each element once.
  await movement(page, "the command menu opens", () => page.keyboard.press("Control+k"), { relaid: 0, restyled: 2 });
  await movement(page, "the command menu closes", () => page.keyboard.press("Escape"), { relaid: 0, restyled: 2, moves: false });
  await movement(page, "the properties unfold", () => page.locator(".props-fold > summary").first().click(), { moves: "translate" });
  await movement(page, "the properties fold", () => page.locator(".props-fold > summary").first().click(), { moves: "translate" });
  await movement(page, "the note is scrolled", async () => {
    await page.mouse.move(700, 500);
    for (let notch = 0; notch < 6; notch += 1) { await page.mouse.wheel(0, 120); await page.waitForTimeout(80); }
  }, { relaid: 0, restyled: 0, moves: false });
  await movement(page, "a tab opens", () => button(page, "New tab").click(), { relaid: 2, restyled: 2 });
  await row("Table.base").click();
  await button(page, "Filter").waitFor();
  await page.waitForTimeout(800);
  await movement(page, "a base's filter opens", () => button(page, "Filter").click());
  await page.keyboard.press("Escape");
  await row("Board.canvas").click();
  await page.locator('.canvas-node[data-id="b"]').waitFor();
  await page.waitForTimeout(800);
  await movement(page, "the canvas zooms", () => button(page, "Zoom in").click(), { moves: false });
  await movement(page, "Settings open", () => button(page, "Settings").click(), { relaid: 2, restyled: 2, moves: false });
  await page.close();
}

// ---- Phone: pages, lists and sheets.
{
  const page = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await page.waitForTimeout(1500);
  // Another page: its parts come one after another, each with its own style.
  for (const name of ["Explorer", "Tasks", "Daily", "Home"]) {
    await movement(page, `phone: ${name}`, () => button(page, name).click(), { relaid: 0, restyled: 8, moves: false });
  }
  for (const name of ["Add", "More"]) {
    await movement(page, `phone: the sheet of ${name} opens`, () => button(page, name).click(), { relaid: 0 });
    await movement(page, `phone: the sheet of ${name} closes`, () => page.keyboard.press("Escape"), { relaid: 0, moves: false });
  }
  await button(page, "Explorer").click();
  await page.locator('[data-explorer-note="Long.md"]').first().click();
  await page.locator(".ProseMirror p").first().waitFor();
  await page.waitForTimeout(1200);
  await movement(page, "phone: the note is scrolled", async () => {
    for (let step = 0; step < 6; step += 1) { await page.mouse.wheel(0, 120); await page.waitForTimeout(80); }
  }, { relaid: 0, restyled: 0, moves: false });
  // Once when the tools come and once when the bar has gone (`:has()` in phone.css), both before they move.
  await movement(page, "phone: a tap in the note", () => page.locator(".ProseMirror p:visible").nth(1).click(), { relaid: 0, restyled: 2, moves: false });
  await page.close();
}
await browser.close();
server.close();
if (failures.length) { console.error(`movement probe: ${failures.length} failure(s)\n${failures.join("\n")}`); process.exit(1); }
console.log("movement probe: nothing lays the note out while it moves");
