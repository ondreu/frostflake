#!/usr/bin/env node
// Nothing in the app jumps: while something changes, the place of the things
// around it is read in every frame, and it has to be seen on its way, not only
// at the start and the end. Then the same with reduced motion, where nothing
// glides. Synthetic files only.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_motion_probe.mjs
import assert from "node:assert/strict";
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

const card = (id, x, y) => ({ id, type: "text", text: `# ${id}`, x, y, width: 200, height: 100 });
const capture = (n) => `---\ninbox: app\ncreated: 2026-01-0${n}\n---\n\n# Capture ${n}\n\nCapture ${n}\n`;
const files = {
  "Board.canvas": JSON.stringify({ nodes: [card("a", 0, 0), card("b", 400, 200)], edges: [{ id: "e", fromNode: "a", toNode: "b" }] }),
  "Folder/One.md": "# One\n\n[[Two]]\n", "Folder/Two.md": "# Two\n", "Folder/Three.md": "# Three\n\n[[One]]\n",
  "Zebra.md": "# Zebra\n\n[[One]]\n", "Yak.md": "# Yak\n",
  "Inbox/Capture 1.md": capture(1), "Inbox/Capture 2.md": capture(2), "Inbox/Capture 3.md": capture(3),
};

/** Reads a place in every frame from now on; the last call returns what was seen. */
const watch = (page, what, selector) => page.evaluate(([kind, at]) => {
  const seen = window.seen = [];
  window.watching = true;
  const read = () => {
    const element = document.querySelector(at);
    if (element && kind === "path") seen.push([0, 0.25, 0.5, 0.75, 1].flatMap((part) => {
      // Places along it: how many numbers describe the line depends on its bends.
      const point = element.getPointAtLength(element.getTotalLength() * part);
      return [point.x, point.y];
    }));
    else if (element) { const box = element.getBoundingClientRect(); seen.push([box.left, box.top]); }
    if (window.watching) requestAnimationFrame(read);
  };
  read();
}, [what, selector]);
async function track(page, name, what, selector, act, { least = 8, still = false } = {}) {
  await watch(page, what, selector);
  await act();
  await page.waitForTimeout(700);
  const seen = await page.evaluate(() => { window.watching = false; return window.seen; });
  const far = (a, b) => Math.max(...a.map((value, at) => Math.abs(value - b[at])));
  const way = Math.max(...seen.map((place) => far(place, seen[0])));
  const step = Math.max(...seen.slice(1).map((place, at) => far(place, seen[at])));
  // Places that are neither the first nor the last: how much of the way was shown.
  const between = seen.filter((place) => far(place, seen[0]) > 1 && far(place, seen.at(-1)) > 1).length;
  const line = `${name}: ${Math.round(way)} px in all, at most ${Math.round(step)} px in one frame, ${between} places on the way`;
  try {
    assert.ok(way >= least, `nothing moved (${line})`);
    // Opening a folder may show "Loading…" for a moment, which is one place on the way.
    if (still) assert.ok(step >= way * 0.6, `glided with reduced motion (${line})`);
    else assert.ok(between >= 2 && step < way * 0.8, `jumped (${line})`);
    console.log(`PASS ${line}`);
  } catch (error) { failures.push(error.message); console.error(`FAIL ${error.message}`); }
}

for (const still of [false, true]) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: still ? "reduce" : "no-preference" });
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (error) => failures.push(`page error: ${error.message}`));
  await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 60000 });
  await page.evaluate(async (seed) => {
    for (const [path, source] of Object.entries(seed)) await window.pkmSpike.store.put(path, new TextEncoder().encode(source));
  }, files);
  await page.reload();
  const say = (name) => still ? `${name}, reduced motion` : name;
  const row = (path) => page.locator(`[data-explorer-note="${path}"]`);
  await row("Zebra.md").waitFor({ timeout: 60000 });
  await page.waitForTimeout(500);

  // The editor is fetched ahead, so the first note is drawn at once and never says that it is being read: React would
  // keep those words for 300 ms.
  await page.waitForFunction(() => performance.getEntriesByType("resource").some(({ name, responseEnd }) => /\/rich-editor-/.test(name) && responseEnd), null, { timeout: 20000 });
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    window.waited = false;
    new MutationObserver(() => { window.waited ||= document.querySelector("[data-loading=editor]") !== null; })
      .observe(document.body, { childList: true, subtree: true });
  });
  await row("Zebra.md").click();
  await page.locator(".ProseMirror").first().waitFor();
  if (await page.evaluate(() => window.waited)) failures.push(say("the first note waited for the editor"));
  await page.waitForTimeout(500);

  await track(page, say("rows under a folder that opens"), "box", '[data-explorer-note="Zebra.md"]',
    () => page.locator(".tree-row", { hasText: "Folder" }).first().click(), { still });
  await track(page, say("rows under a folder that closes"), "box", '[data-explorer-note="Zebra.md"]',
    () => page.locator(".tree-row", { hasText: "Folder" }).first().click(), { still });

  // The first note takes the place of Hearth's tab, which moves the button too: that is over before the watch begins.
  await row("Yak.md").click();
  await page.locator('.workspace-tab[data-tab-path="Yak.md"]').waitFor();
  await page.waitForTimeout(700);
  await track(page, say("the New tab button when a second tab opens"), "box", ".workspace-new-tab",
    () => page.getByRole("button", { name: "New tab", exact: true }).click(), { still });
  await row("Zebra.md").click();
  await page.waitForTimeout(500);
  await track(page, say("the file list when a note is pinned"), "box", '[data-explorer-note="Zebra.md"]',
    () => page.getByRole("button", { name: "Pin note", exact: true }).first().click(), { still });
  // A panel that opens or closes: the text goes along, and the page is laid out once, not in every frame.
  for (const [name, button] of [["the sidebar closes", "Collapse sidebar"], ["the sidebar opens", "Expand sidebar"], ["the context closes", "Close context"], ["the context opens", "Show context"]]) {
    await page.evaluate(() => {
      window.widthWatch?.disconnect();
      const widths = window.widths = [];
      window.widthWatch = new ResizeObserver(([entry]) => widths.push(Math.round(entry.contentRect.width)));
      window.widthWatch.observe(document.querySelector(".doc-inner"));
      // The page and the panels keep their distance in every picture: nothing jumps ahead and leaves a hole.
      const gaps = window.gaps = [];
      const until = performance.now() + 600;
      const look = () => {
        const [side, doc, right] = [".side", "main.doc", ".right-col"].map((part) => document.querySelector(part).getBoundingClientRect());
        // While a panel moves, the page lies under it and its edge is drawn by itself (motion.ts).
        const seam = (edge) => [...document.querySelectorAll(`.panel-seam[data-edge="${edge}"]`)].at(-1);
        const gap = parseFloat(getComputedStyle(document.querySelector(".app")).getPropertyValue("--panel-gap"));
        const [start, end] = [seam("start"), seam("end")];
        gaps.push(Math.round((start ? start.getBoundingClientRect().left + gap : doc.left) - side.right), Math.round(right.left - (end ? end.getBoundingClientRect().right - gap : doc.right)));
        if (performance.now() < until) requestAnimationFrame(look);
      };
      look();
    });
    await track(page, say(`the text when ${name}`), "box", ".doc-inner", () => page.getByRole("button", { name: button, exact: true }).first().click(), { still });
    const widths = await page.evaluate(() => window.widths);
    const gaps = await page.evaluate(() => window.gaps);
    if (Math.max(...gaps) - Math.min(...gaps) > 2) failures.push(say(`a hole between the page and a panel when ${name}: ${Math.min(...gaps)} to ${Math.max(...gaps)}`));
    if (widths.length > 2) failures.push(say(`the lines were broken again and again when ${name}: ${widths}`));
  }
  await row("Board.canvas").click();
  const b = page.locator('.canvas-node[data-id="b"]');
  await b.waitFor();
  await page.waitForTimeout(600);
  const EDGE = ".canvas-edge-line";
  const box = await b.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 6, box.y + box.height / 2);
  await page.waitForTimeout(300);
  // Straight below the other card: the arrow leaves by another side.
  await track(page, say("the arrow of a card dragged to another side"), "path", EDGE,
    () => page.mouse.move(box.x - box.width * 1.3, box.y + box.height), { still, least: 60 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  await track(page, say("a card on undo"), "box", '.canvas-node[data-id="b"]',
    () => page.getByRole("button", { name: "Undo", exact: true }).last().click(), { still });
  await track(page, say("the canvas on Zoom in"), "box", '.canvas-node[data-id="b"]',
    () => page.getByRole("button", { name: "Zoom in" }).click(), { still });
  // A card out of sight that gets the focus: the board moves there, the browser scrolls nothing.
  const board = page.locator(".canvas-frame");
  const frame = await board.boundingBox();
  await page.mouse.move(frame.x + 20, frame.y + 20);
  await page.mouse.wheel(0, -1500);
  await page.waitForTimeout(300);
  await b.evaluate((element) => element.focus());
  await page.waitForTimeout(500);
  const there = await b.boundingBox();
  if (await board.evaluate((element) => element.scrollTop + element.scrollLeft)) failures.push(say("the browser scrolled the board under its own view"));
  if (there.y < frame.y || there.y + there.height > frame.y + frame.height) failures.push(say("a card that got the focus is still out of sight"));

  await page.locator(".inbox-open").first().click();
  await page.locator(".inbox-row").nth(2).waitFor();
  await page.waitForTimeout(300);
  await track(page, say("the rows under a checked-off capture"), "box", '[data-path="Inbox/Capture 1.md"]',
    () => page.locator('[data-path="Inbox/Capture 3.md"] .inbox-process').click(), { still });

  await page.getByRole("button", { name: "Flake", exact: true }).first().click();
  await page.getByRole("button", { name: "Whole vault" }).click();
  await page.locator(".graph-node").first().waitFor();
  await page.waitForTimeout(3500);
  await track(page, say("a note in the graph when Customize opens"), "box", '.graph-node[data-id="Zebra.md"]',
    () => page.getByRole("button", { name: "Customize" }).click(), { still });
  await track(page, say("a note in the graph on Zoom in"), "box", '.graph-node[data-id="Folder/Two.md"]',
    () => page.getByRole("group", { name: "Graph zoom" }).getByRole("button", { name: "Zoom in" }).click(), { still, least: 4 });
  await page.close();
}
await browser.close();
server.close();
if (failures.length) { console.error(`motion probe: ${failures.length} failure(s)\n${failures.join("\n")}`); process.exit(1); }
console.log("motion probe: nothing jumps");
