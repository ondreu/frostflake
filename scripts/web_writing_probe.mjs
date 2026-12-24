#!/usr/bin/env node
// Small things of writing, as a user meets them on a desktop and a phone: a
// link to a note that holds a task, the lines under a task, how tall an
// artifact stands, and a new table across a full-width page.
//
//   node scripts/web_writing_probe.mjs [--shots DIR]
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

const tall = `<div id="tall" style="height:700px;background:linear-gradient(#9cf,#fc9)">Top</div><p>The last line</p>`;
const NOTE = "Writing.md";
const files = {
  "Daily/2026-12-20.md": "# Sunday\n\n- [ ] Water the plants #task\n",
  "Tasks/Plan the party.md": "---\ntype: Task\nstatus: open\n---\n\nGuests.\n",
  "Card.artifact.html": tall,
  [NOTE]: ["# Writing", "", "See [[2026-12-20]] for that day.", "", "[[2026-12-20]]", "", "[[Plan the party]]", "",
    "- [ ] Call Ada #task", "    Her number is **new**.", "    Ask about tea.", "",
    "|  |  |  |", "| --- | --- | --- |", "|  |  |  |", "",
    "| Name | What it says |", "| --- | --- |", `| Long | ${"many words in one cell ".repeat(14).trim()} |`, "",
    "```artifact html title=Tall height=560", tall, "```", "", "```artifact html title=Full height=full", tall, "```", "",
    "![[Card.artifact.html]]", "", "The end.", ""].join("\n"),
};

const browser = await playwright.chromium.launch();
let checks = 0;
async function run({ name, width, height, dark = false }) {
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? "dark" : "light", hasTouch: phone, isMobile: phone, deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = async (step) => { if (values.shots) { await page.waitForTimeout(250); await page.screenshot({ path: join(values.shots, `${name}-${step}.png`) }); } };
  const same = (seen, wanted, what) => { assert.deepEqual(seen, wanted, `${name}: ${what}`); checks += 1; };
  const read = () => page.evaluate((at) => window.pkmSpike.store.readBytes(at).then((bytes) => new TextDecoder().decode(bytes)), NOTE);
  const saved = async (wanted, what) => {
    let now;
    for (let tries = 0; tries < 60; tries += 1) { now = await read(); if (now === wanted) break; await page.waitForTimeout(100); }
    same(now, wanted, what);
  };
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.pkmSpike?.store);
    await page.evaluate(async (all) => { for (const [path, text] of Object.entries(all)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text)); }, files);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike?.host?.readNote);
    await OPEN(page, phone);
    const preview = page.locator(".preview").first();

    // A link to a day that has a task in it is a link; one to a task's own note is that task.
    await preview.locator('.task-panel[data-object]').first().waitFor();
    same(await preview.locator('.wikilink[title="2026-12-20"]').count(), 2, "links to a note that holds a task stay links");
    same(await preview.locator(".task-panel[data-object]").count(), 1, "a link to a task's own note is the task");

    // The lines under a task are edited in place.
    const task = preview.locator(".task-panel", { hasText: "Call Ada" });
    await shot("task");
    await task.locator(".task-panel-extra").click();
    const about = task.getByRole("textbox", { name: "Description" });
    same(await about.inputValue(), "Her number is **new**.\nAsk about tea.", "the description opens as its Markdown");
    await about.fill("Her number is **new**.\n\nAsk about cake.");
    await shot("task-edit");
    await about.press("Control+Enter");
    let text = files[NOTE].replace("Ask about tea.", "Ask about cake.");
    await saved(text, "the description is saved under the task");
    await task.locator(".task-panel-extra").click();
    await about.fill("");
    await about.press("Escape");
    await page.waitForTimeout(300);
    await saved(text, "Escape changes nothing");
    await task.locator(".task-panel-extra").click();
    await about.fill("");
    await about.press("Control+Enter");
    text = text.replace("\n    Her number is **new**.\n    Ask about cake.", "");
    await saved(text, "an emptied description is gone");
    await task.getByRole("button", { name: "Options for Call Ada" }).click();
    await page.getByRole("menuitem", { name: "Edit the description" }).click();
    await about.fill("Back again");
    await about.press("Control+Enter");
    text = text.replace("- [ ] Call Ada #task", "- [ ] Call Ada #task\n  Back again");
    await saved(text, "a description is added from the menu");

    // Artifacts stand as tall as asked, and "full" shows the whole of one.
    const frames = preview.locator(".embed-window");
    for (let at = 0; at < await frames.count(); at += 1) {
      const start = frames.nth(at).getByRole("button", { name: "Run artifact" });
      if (await start.isVisible()) await start.click();
    }
    await page.waitForFunction(() => document.querySelectorAll(".preview .embed-window #tall, .preview .embed-window [style*='700px']").length === 3);
    const heights = await frames.evaluateAll((all) => all.map((figure) => {
      const frame = figure.querySelector(".artefact-frame");
      return { shown: Math.round(frame.getBoundingClientRect().height), cut: frame.scrollHeight - frame.clientHeight > 2 };
    }));
    same(heights[0].shown, 560, "Tall is 560 pixels");
    same([heights[1].cut, heights[2].cut], [false, false], "Full and an embedded file show the whole artifact");
    await frames.nth(1).scrollIntoViewIfNeeded();
    await shot("artifact");

    if (!phone) {
      // Across a full-width page an empty table is no wider than a column of text.
      await page.evaluate(() => { document.documentElement.dataset.lineMode = "full"; });
      const tables = await preview.locator(".table-body").evaluateAll((all) => all.map((body) => body.getBoundingClientRect().width));
      const page_ = await preview.locator(".ProseMirror").evaluate((body) => body.getBoundingClientRect().width);
      assert.ok(tables[0] >= 480 && tables[0] < page_ * .75, `${name}: an empty table is ${tables[0]} of ${page_}`);
      assert.ok(tables[1] > tables[0] && tables[1] <= page_ + 1, `${name}: a full table is ${tables[1]} of ${page_}`);
      checks += 2;
      await preview.locator(".table-body").first().scrollIntoViewIfNeeded();
      await shot("tables");
    }
    same(errors, [], "no page errors");
  } catch (error) {
    if (values.shots) await page.screenshot({ path: join(values.shots, `${name}-failed.png`) }).catch(() => {});
    throw error;
  } finally { await context.close(); }
}
const OPEN = async (page, phone) => {
  if (phone) { const { openScreen } = await import("./web_phone.mjs"); await openScreen(page, "Explorer"); await page.locator(`[data-open-path="${NOTE}"]`).first().click(); }
  else {
    // The host is there before the page listens for keys, so a first press can go nowhere.
    const field = page.locator("dialog[open]").getByRole("combobox");
    for (let tries = 0; tries < 20 && !await field.isVisible(); tries += 1) {
      await page.keyboard.press("Control+k");
      await field.waitFor({ timeout: 1_000 }).catch(() => {});
    }
    await field.fill("Writing");
    await page.locator(`dialog[open] li[role="option"][title="${NOTE}"]`).waitFor();
    await page.keyboard.press("Enter");
  }
  await page.locator(`.note-header[data-path="${NOTE}"]`).waitFor({ state: "attached" });
};
try {
  const runs = await Promise.allSettled([{ name: "desktop", width: 1700, height: 950 }, { name: "phone", width: 390, height: 844, dark: true }].map(run));
  const failed = runs.filter((each) => each.status === "rejected");
  for (const { reason } of failed) console.error(reason);
  if (failed.length) process.exitCode = 1; else console.log(`Writing: ${checks} checks passed.`);
} finally { await browser.close(); server.close(); }
