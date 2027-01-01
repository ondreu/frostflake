#!/usr/bin/env node
// Version history as a person uses it, on a desktop and a phone: a note, a
// table, a canvas and a drawing written over several days say what changed in
// words, a version is compared with the text now as the file is drawn and
// never in Markdown, one press restores it, and Undo brings back every byte.
//   node scripts/web_version_history_probe.mjs [--shots DIR]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { browser: { type: "string", default: "chromium" }, shots: { type: "string" }, dist: { type: "string" },
  /** Only pictures, of a build from before the redesign. */ before: { type: "boolean", default: false } } });
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const dist = resolve(values.dist ?? fileURLToPath(new URL("../apps/web/dist", import.meta.url)));
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm",
  ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const name = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  const path = resolve(dist, `.${name === "/" ? "/index.html" : name}`);
  if (!path.startsWith(dist + sep) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
if (values.shots) await mkdir(values.shots, { recursive: true });

const front = (status) => `---\ntype: Note\nstatus: ${status}\n---\n\n`;
const NOTE = [
  `${front("Idea")}# Weekend at the lake\n\nTwo days by the water with **Eva** and *Tom*.\n\n## Packing\n\n- [ ] Tent\n- [ ] Stove\n\n## Food\n\nWe buy it on the way.\n`,
  `${front("Idea")}# Weekend at the lake\n\nTwo days by the water with **Eva** and *Tom*.\n\n## Packing\n\n- [x] Tent\n- [ ] Stove\n- [ ] Warm blanket for the evening\n\n## Food\n\nWe buy it on the way.\n`,
  `${front("Planned")}# Weekend at the lake\n\nTwo days by the water with **Eva** and *Tom*. The train leaves at nine.\n\n## Packing\n\n- [x] Tent\n- [ ] Stove\n- [ ] Warm blanket for the evening\n\n## Food\n\nWe buy it on the way.\n\n| Meal | Who |\n| --- | --- |\n| Friday dinner | Eva |\n| Saturday lunch | Tom |\n`,
  `${front("Planned")}# Weekend at the lake\n\nThree days by the water with **Eva** and *Tom*. The train leaves at ten.\n\n## Packing\n\n- [x] Tent\n- [x] Stove\n- [ ] Warm blanket for the evening\n- [ ] [Map of the shore](https://example.com/map)\n\n## Food\n\n| Meal | Who |\n| --- | --- |\n| Friday dinner | Eva |\n| Saturday lunch | Anna |\n\n> [!tip] Bring cash\n> The boat house takes no cards.\n`,
];
const SHEET = ["Item,Price,Paid\nTent,80,no\nStove,35,no\nRope,12,yes\n", "Item,Price,Paid\nTent,80,yes\nStove,35,no\nRope,12,yes\nTotal,=SUM(B2:B4),\n",
  "Item,Price,Paid\nTent,95,yes\nStove,35,yes\nRope,12,yes\nLamp,**20**,no\nTotal,=SUM(B2:B5),\n"];
const card = (id, text, x, y, color) => ({ id, type: "text", text, x, y, width: 220, height: 90, ...(color ? { color } : {}) });
const canvas = (nodes, edges) => `${JSON.stringify({ nodes, edges }, null, 2)}\n`;
const CANVAS = [canvas([card("a", "# Lake", 0, 0), card("b", "Book the train", 300, 0)], []),
  canvas([card("a", "# Lake", 0, 0), card("b", "Book the train", 300, 0), card("c", "Ask Eva about **the boat**", 300, 140, "4")], [{ id: "e", fromNode: "a", toNode: "b" }]),
  canvas([card("a", "# Lake", 0, 60), card("c", "Ask Eva about **the boat**", 300, 140, "4"), card("d", "Buy food on Friday", 300, 0)], [{ id: "e", fromNode: "a", toNode: "d" }, { id: "f", fromNode: "a", toNode: "c" }])];
const shape = (id, type, x, y, more = {}) => ({ id, type, x, y, width: 160, height: 90, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2,
  strokeStyle: "solid", roughness: 0, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, ...more });
const scene = (elements) => JSON.stringify({ type: "excalidraw", version: 2, source: "https://excalidraw.com", elements, appState: { viewBackgroundColor: "#ffffff" }, files: {} });
const SCENE = [scene([shape("a", "rectangle", 0, 0)]), scene([shape("a", "rectangle", 0, 0), shape("b", "ellipse", 240, 0)]),
  scene([shape("a", "rectangle", 0, 0, { backgroundColor: "#a5d8ff" }), shape("b", "ellipse", 240, 60), shape("c", "diamond", 480, 0)])];

/** Writes the files as if over several days: every save keeps what it replaced. */
async function seed(page) {
  await page.goto(`${origin}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike?.store.kind === "opfs");
  const day = 86_400_000, now = Date.now();
  const times = [now - 9 * day, now - 3 * day, now - day - 3_600_000, now - 5 * 60_000];
  const sketch = await page.evaluate(async ({ note, sheet, canvas, scene, times }) => {
    const { core, store, host } = window.pkmSpike;
    const Real = Date;
    const at = (time) => { window.Date = class extends Real { constructor(...args) { super(...(args.length ? args : [time])); } static now() { return time; } }; };
    try {
      at(times[0]);
      for (const { path, source } of await core.seedPlan("2026-12-20", true, false)) await store.put(path, new TextEncoder().encode(source));
      const put = (path, text) => store.put(path, new TextEncoder().encode(text));
      await put("Weekend.md", note[0]); await put("Budget.csv", sheet[0]); await put("Board.canvas", canvas[0]);
      let drawing = await host.createDrawing("Sketch.excalidraw.md", scene[0]);
      const write = async (path, source) => {
        const now = await host.readNote(path);
        await host.editNote({ path, revision: now.revision, patches: [{ startByte: 0, endByte: new TextEncoder().encode(now.source).length, replacement: source }] });
      };
      const texts = { "Weekend.md": note, "Budget.csv": sheet, "Board.canvas": canvas };
      for (let step = 1; step < 4; step += 1) {
        at(times[step]);
        for (const [path, all] of Object.entries(texts)) if (all[step]) await write(path, all[step]);
        if (scene[step]) {
          drawing = await host.readNote(drawing.path);
          const patch = await host.planDrawingSave(drawing.path, drawing.source, scene[step]);
          await host.editNote({ path: drawing.path, revision: drawing.revision, patches: [patch] });
        }
      }
      return drawing.path;
    } catch (problem) {
      throw problem instanceof Error ? problem : new Error(JSON.stringify(problem));
    } finally { window.Date = Real; }
  }, { note: NOTE, sheet: SHEET, canvas: CANVAS, scene: SCENE, times });
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.store.kind === "opfs");
  // The vault's drawings may have a folder of their own.
  return sketch;
}

const read = (page, path) => page.evaluate(async (path) => (await window.pkmSpike.host.readNote(path)).source, path);
const dialogOf = (page) => page.getByRole("dialog", { name: "Version history" });

async function open(page, phone, title, path) {
  const go = page.getByRole("dialog", { name: "Go to file" });
  // The first press can come before the app listens.
  for (let tries = 0; tries < 20 && !(await go.isVisible()); tries += 1) { await page.keyboard.press("Control+K"); await page.waitForTimeout(300); }
  await go.getByRole("combobox").fill(title);
  await go.locator(`[role="option"][title="${path}"]`).click();
  await page.locator(`.note-header[data-path="${path}"]`).waitFor({ state: "attached" });
  await history(page, phone);
}
async function history(page, phone) {
  if (phone) await page.locator(".phone-pill").getByRole("button", { name: "More", exact: true }).click();
  else await page.getByLabel("View options", { exact: true }).click();
  await page.getByRole(phone ? "menuitem" : "button", { name: "Version history", exact: true }).click();
  await dialogOf(page).locator(".history-revision").first().waitFor();
}
/** What a person reads, without the marks of a checkbox or a bullet. */
async function noMarkdown(place, what) {
  const text = await place.innerText();
  assert.doesNotMatch(text, /\*\*|^#{1,6} |\[\[|\]\(|- \[|\| ?---|"nodes"|excalidraw-plugin|^---$/m, `${what} shows Markdown: ${text.slice(0, 400)}`);
}

const FILES = [["Weekend", "Weekend.md", "note"], ["Budget", "Budget.csv", "table"], ["Board", "Board.canvas", "canvas"], ["Sketch", null, "drawing"]];
const problems = [];

async function run(browser, phone, dark) {
  const name = `${phone ? "phone" : "desktop"}-${dark ? "dark" : "light"}`;
  const context = await browser.newContext({ viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 }, deviceScaleFactor: values.shots ? 2 : 1,
    colorScheme: dark ? "dark" : "light", ...(phone ? { isMobile: values.browser !== "firefox", hasTouch: true } : {}) });
  const page = await context.newPage();
  page.on("pageerror", (error) => problems.push(`${name}: ${error.message}`));
  const shot = async (what) => { if (values.shots) { await page.waitForTimeout(350); await page.screenshot({ path: join(values.shots, `${what}-${name}.png`) }); } };
  const sketch = await seed(page);
  for (const [title, at, kind] of FILES) {
    const path = at ?? sketch;
    await open(page, phone, title, path);
    const dialog = dialogOf(page), rows = dialog.locator(".history-revision"), body = dialog.locator(".history-body");
    if (!phone) {
      // In the middle panel only: the tabs and both side panels stay in reach.
      const [pane, middle] = [await dialog.boundingBox(), await page.locator("main.doc").boundingBox()];
      assert.ok(pane.x >= middle.x && pane.x + pane.width <= middle.x + middle.width && pane.y > middle.y + 20, JSON.stringify([pane, middle]));
      await page.locator(".side .deep-open").click({ trial: true });
      await page.getByRole("button", { name: "New tab" }).click({ trial: true });
    }
    if (values.before) {
      await rows.first().click();
      await dialog.locator(".history-preview > :nth-child(2)").waitFor();
      await shot(`history-${kind}`);
      if (kind === "note") { await dialog.getByRole("button", { name: "Show differences" }).click(); await shot("history-note-differences"); }
      await page.keyboard.press("Escape");
      continue;
    }
    // The list says when and what, in words.
    const words = async () => (await dialog.locator(".history-now > span, .history-words").allInnerTexts()).map((text) => text.trim());
    await page.waitForFunction(() => [...document.querySelectorAll(".history-words")].every((one) => one.textContent.trim()) && document.querySelector(".history-now > span"));
    const told = await words();
    const wanted = { note: ["Changed “Three days by the water with Eva and Tom…” and 5 more changes", "Changed “Two days by the water with Eva and Tom…” and 2 more changes", "Ticked off “Tent” and 1 more change", "Oldest kept version"],
      table: ["Added row “Lamp”, changed 3 cells", "Added row “Total”, changed 1 cell", "Oldest kept version"],
      canvas: ["Added card “Buy food on Friday”, removed card “Book the train”, moved card “Lake”, changed 2 connections", "Added card “Ask Eva about the boat”, changed 1 connection", "Oldest kept version"],
      drawing: ["Added 1 shape, changed 1 shape, moved 1 shape", "Added 1 shape", "Oldest kept version"] }[kind];
    assert.deepEqual(told, wanted, `${name} ${kind}: what changed`);
    if (kind === "note") assert.match((await dialog.locator(".history-timeline h3").allInnerTexts()).join(), /^Today,Yesterday,/);
    await noMarkdown(dialog, `${name} ${kind} list`);
    if (phone) {
      assert.equal(await dialog.locator(".history-preview").isVisible(), false, "a phone shows the list first");
      if (kind === "note") await shot("history-list");
    }
    await rows.last().click();
    if (phone) assert.equal(await dialog.locator(".history-timeline").isVisible(), false, "a chosen version takes the list's place");
    const what = { note: ".history-passages li[data-side=then]", table: ".history-table td", canvas: ".canvas-mini", drawing: ".drawing-picture svg, .drawing-view svg" }[kind];
    await body.locator(what).first().waitFor();
    if (kind === "drawing") await page.waitForFunction(() => document.querySelectorAll(".history-pictures .drawing-picture:not([hidden]) svg").length === 2);
    await noMarkdown(dialog, `${name} ${kind} comparison`);
    if (kind === "table") assert.match(await body.innerText(), /95/, "the price now stands beside the one then");
    await shot(`history-${kind}`);
    if (kind === "note") {
      assert.equal(await page.evaluate(() => CSS.highlights?.get("frostflake-now")?.size > 0), true, "the words that differ are marked");
      await dialog.getByRole("button", { name: "Whole version" }).click();
      await body.getByRole("heading", { name: "Weekend at the lake" }).waitFor();
      assert.equal(await body.locator('[contenteditable="true"]').count(), 0);
      await noMarkdown(dialog, `${name} whole version`);
      await shot("history-note-whole");
      await dialog.getByRole("button", { name: "Compared with now" }).click();
    }
    for (const overflow of [".fullscreen-body", ".history-body", ".history-timeline"]) {
      const [wide, room] = await dialog.locator(overflow).evaluate((one) => [one.scrollWidth, one.clientWidth]);
      assert.ok(wide <= room + 1, `${name} ${kind}: ${overflow} is wider than its place (${wide} in ${room})`);
    }
    if (phone) for (const button of await dialog.getByRole("button").all()) {
      if (!(await button.isVisible())) continue;
      const box = await button.boundingBox();
      assert.ok(box.height >= 40, `${name}: "${(await button.innerText()).slice(0, 30)}" is ${box.height} high`);
    }

    // One press restores; Undo brings back every byte.
    const before = await read(page, path);
    const old = { note: NOTE, table: SHEET, canvas: CANVAS }[kind]?.[0];
    assert.match(await dialog.locator(".history-restore").innerText(), /goes back to this version from .*stays in this list, and you can undo it/);
    await dialog.getByRole("button", { name: "Restore this version" }).click();
    await dialog.waitFor({ state: "hidden" });
    const restored = await read(page, path);
    if (old) assert.equal(restored, old, `${name} ${kind}: the version is back byte for byte`); else assert.notEqual(restored, before);
    const toast = page.locator(".said-floating");
    await toast.getByText(/^Restored the version from /).waitFor();
    if (kind === "note") await shot("history-restored");
    await toast.getByRole("button", { name: "Undo" }).click();
    await toast.getByText("Undone. Everything is as it was before.").waitFor();
    assert.equal(await read(page, path), before, `${name} ${kind}: Undo brought back every byte`);
    // What the restore wrote over is a version as well.
    await history(page, phone);
    // Every version opens, and on a phone leads back to the list. The one that holds the text now says so and offers nothing.
    await rows.first().waitFor();
    let now = 0;
    for (const row of await rows.all()) {
      await (phone ? row.tap({ timeout: 5000 }) : row.click({ timeout: 5000 }));
      const says = dialog.locator(".history-restore p");
      await says.filter({ hasText: /./ }).waitFor();
      const same = /This is how it is now/.test(await says.innerText());
      now += same;
      assert.equal(await dialog.getByRole("button", { name: "Restore this version" }).count(), same ? 0 : 1, `${name} ${kind}: Restore where there is something to restore`);
      assert.equal(await dialog.getByRole("button", { name: "Whole version" }).count(), same ? 0 : 1, `${name} ${kind}: two ways to look where they differ`);
      assert.ok(await body.isVisible());
      if (same && kind === "note") await shot("history-same");
      if (phone) { await dialog.getByRole("button", { name: "All versions" }).tap(); await dialog.locator(".history-timeline").waitFor(); }
    }
    assert.equal(now, 1, `${name} ${kind}: one version is the text now`);
    // A click beside everything leaves the keys with the history.
    if (!phone) await dialogOf(page).locator(".fullscreen-bar h2").click();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  }

  if (!values.before && !phone && !dark) {
    // With the keyboard: the arrows go through the versions, Enter chooses one.
    await open(page, phone, "Budget", "Budget.csv");
    const dialog = dialogOf(page), chosen = () => dialog.locator('.history-revision[aria-pressed="true"]').getAttribute("data-revision");
    const first = await chosen();
    await page.keyboard.press("Tab");
    await page.keyboard.press("ArrowDown");
    const ring = await page.evaluate(() => { const at = document.activeElement; return { row: at.className, outline: getComputedStyle(at).outlineStyle }; });
    assert.equal(ring.row, "history-revision");
    assert.notEqual(ring.outline, "none", "the row with the focus has a ring");
    await shot("history-focus");
    assert.equal(await chosen(), first, "an arrow alone chooses nothing");
    for (let more = await dialog.locator(".history-revision").count(); more > 2; more -= 1) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    assert.notEqual(await chosen(), first);
    // A change made after a restore is never written over by its Undo.
    await dialog.getByRole("button", { name: "Restore this version" }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.evaluate(async () => {
      const { host } = window.pkmSpike, note = await host.readNote("Budget.csv");
      await host.editNote({ path: note.path, revision: note.revision, patches: [{ startByte: 0, endByte: 0, replacement: "Mine\n" }] });
    });
    await page.locator(".said-floating").getByRole("button", { name: "Undo" }).click();
    await page.locator(".said-floating").getByText(/nothing was undone/).waitFor();
    assert.match(await read(page, "Budget.csv"), /^Mine\n/);
  }
  await context.close();
  console.log(`ok ${name}`);
}

const browser = await playwright[values.browser].launch();
try {
  // Two at a time: each has its own storage.
  for (const dark of [false, true]) await Promise.all([run(browser, false, dark), run(browser, true, dark)]);
  assert.deepEqual(problems, []);
  console.log("version history: a note, a table, a canvas and a drawing, on a desktop and a phone, light and dark");
} finally {
  await browser.close();
  server.close();
}
