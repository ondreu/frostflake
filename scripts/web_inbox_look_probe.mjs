#!/usr/bin/env node
// The Inbox as a first-time user meets it, in a folder notebook and in an
// object notebook, on a desktop and a phone: the box, the days, the check
// with its Undo (exact bytes), and the other choices.
//
//   node scripts/web_inbox_look_probe.mjs [--shots DIR] [--walk]
//
// --walk only takes pictures, so an older bundle can be looked at too.
import { openScreen } from "./web_phone.mjs";
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { shots: { type: "string" }, walk: { type: "boolean", default: false } } });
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

const day = (back) => { const date = new Date(); date.setDate(date.getDate() - back); return date.toLocaleDateString("en-CA"); };
const captures = [
  ["Call the framer", "app", 0, "Ask about the **oak** frame for the [[Lisbon]] print, and whether they\ncan do it before Christmas."],
  ["Idea for the garden", "mobile", 0, "Move the herbs closer to the kitchen door."],
  ["Interesting article on soil", "webclip", 1, "Healthy soil holds more water than any mulch, says the author, and it takes three seasons to get there. The numbers are in the second half."],
  ["Meeting summary", "agent", 4, "- [ ] send the budget\n- [ ] book a room"],
  ["Old thought", "true", 40, ""],
];
const browser = await playwright.chromium.launch();
let checks = 0;
const ok = (value, message) => { assert.ok(value, message); checks += 1; };

async function run({ name, width, height, dark = false, objects = false }) {
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? "dark" : "light", hasTouch: phone, isMobile: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = async (step) => { if (values.shots) { await page.waitForTimeout(200); await page.screenshot({ path: join(values.shots, `${name}-${step}.png`) }); } };
  const read = (path) => page.evaluate(async (at) => {
    const bytes = await window.pkmSpike.store.readBytes(at);
    return bytes === null ? null : new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  }, path);
  const until = async (what, check) => {
    for (let tries = 0; tries < 150; tries += 1) { const value = await check(); if (value) return value; await page.waitForTimeout(100); }
    throw new Error(`${name}: timed out waiting for ${what}`);
  };
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
    const files = captures.map(([title, source, back, body]) => [`Inbox/${title}.md`, objects
      ? `---\ntype: Inbox item\nprocessed: false\nsource: ${source}\ncreated: ${day(back)}\n---\n\n${title}\n${body}\n`
      : `---\ninbox: ${source}\ncreated: ${day(back)}\n---\n\n# ${title}\n\n${body}\n`]);
    files.push(["Projects/Garden.md", "# Garden\n\nPlans.\n"]);
    await page.evaluate(async ({ files, objects, today }) => {
      const encoder = new TextEncoder();
      const plan = objects ? await window.pkmSpike.core.seedPlan(today, true, false) : [];
      for (const file of plan) if (!file.path.startsWith("Inbox/")) await window.pkmSpike.store.put(file.path, encoder.encode(file.source));
      for (const [path, source] of files) await window.pkmSpike.store.put(path, encoder.encode(source));
    }, { files, objects, today: day(0) });
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
    if (phone) await openScreen(page, "Inbox");
    else await page.locator(".inbox-open").first().click();
    const inbox = page.locator("section.inbox-view:visible");
    await inbox.locator(".inbox-row").first().waitFor();
    await shot("list");
    if (values.walk) return;

    // The days, and what stands under each title: words, no Markdown.
    assert.deepEqual(await inbox.locator(".inbox-day h3").allTextContents(), ["Today", "Yesterday", "Last 7 days", "Earlier"]); checks += 1;
    assert.equal(await inbox.locator(".inbox-row").count(), captures.length); checks += 1;
    assert.deepEqual(await inbox.locator(".inbox-chip").allTextContents(), ["From the phone", "From the web", "From an agent"], `${name}: only a source that says something`); checks += 1;
    const words = await inbox.innerText();
    ok(!/\*\*|\[\[|\[ \]|---/.test(words), `${name}: no Markdown is visible`);
    ok(!/\bwebclip\b|\bmobile\b/.test(words), `${name}: sources are named in words`);
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: nothing scrolls sideways`);

    const shapes = await inbox.locator("button.inbox-done").evaluateAll((all) => all.map((node) => { const box = node.getBoundingClientRect(); return [box.width, box.height]; }));
    ok(shapes.every(([wide, high]) => Math.abs(wide - high) < 1 && wide < 30), `${name}: the checks are round: ${JSON.stringify(shapes[0])}`);

    // The box is there without a click; the text stays over a look elsewhere.
    const box = inbox.getByRole("textbox", { name: "Capture something" });
    await box.fill("Buy bulbs");
    if (!phone) {
      await page.locator(".tasks-open").first().click();
      await page.locator(".tasks-view").first().waitFor();
      await page.locator(".inbox-open").first().click();
      assert.equal(await box.inputValue(), "Buy bulbs", `${name}: unsaved text stays`); checks += 1;
      await box.press("End");
      await box.press("Shift+Enter");
      await box.pressSequentially("Tulips and crocuses");
      await box.press("Enter");
    } else {
      await box.press("End");
      await box.press("Enter");
      await box.pressSequentially("Tulips and crocuses");
      await inbox.getByRole("button", { name: "Save to Inbox" }).tap();
    }
    const fresh = inbox.locator(".inbox-row", { hasText: "Buy bulbs" });
    await fresh.waitFor({ timeout: 8000 }).catch(async (error) => { throw new Error(`${name}: ${await inbox.locator(".inbox-status").innerText()} ${JSON.stringify(await page.evaluate(() => window.pkmSpike.store.list()))}`, { cause: error }); });
    ok((await fresh.innerText()).includes("Tulips and crocuses"), `${name}: the second line is shown under the title`);
    assert.equal(await box.inputValue(), "", `${name}: the box is empty again`); checks += 1;

    // The check processes, says so, and Undo brings back the exact text.
    const path = "Inbox/Idea for the garden.md";
    const before = await read(path);
    const row = inbox.locator(`ul[aria-label^="To process"] .inbox-row[data-path="${path}"]`);
    await row.getByRole("button", { name: "Process Idea for the garden" }).click();
    await until("the processed mark", async () => /processed: true/.test(await read(path) ?? ""));
    await inbox.locator("[data-inbox-undo]").waitFor();
    await row.waitFor({ state: "detached" });
    await shot("processed");
    // Writing something down in between keeps that Undo, and it says what it undoes.
    await box.fill("In between");
    await inbox.getByRole("button", { name: "Save to Inbox" }).click();
    await inbox.locator(".inbox-row", { hasText: "In between" }).waitFor();
    ok(/^Undo process/.test(await inbox.locator("[data-inbox-undo]").innerText()), `${name}: a new capture keeps the Undo before it`);
    await inbox.locator("[data-inbox-undo]").click();
    await inbox.getByText("Undone.").waitFor();
    assert.equal(await read(path), before, `${name}: Undo restores the exact text`); checks += 1;
    await row.waitFor();

    // Undo never takes back what somebody else wrote in the meantime.
    await row.locator("button.inbox-done").click();
    await inbox.locator("[data-inbox-undo]").waitFor();
    const theirs = `${await read(path)}\nWritten elsewhere.\n`;
    await page.evaluate(async ([at, source]) => window.pkmSpike.store.put(at, new TextEncoder().encode(source)), [path, theirs]);
    const said = await inbox.locator(".inbox-status p").innerText();
    await inbox.locator("[data-inbox-undo]").click();
    await until("the refusal", async () => ![said, ""].includes((await inbox.locator(".inbox-status p").innerText()).trim()));
    ok(await read(path) === theirs, `${name}: Undo keeps a change made elsewhere`);
    ok(!(await inbox.locator(".inbox-status p").innerText()).includes("Undone"), `${name}: and does not say it was undone`);
    await page.evaluate(async ([at, source]) => window.pkmSpike.store.put(at, new TextEncoder().encode(source)), [path, before]);
    await inbox.getByRole("textbox", { name: "Capture something" }).fill("Refresh");
    await inbox.getByRole("button", { name: "Save to Inbox" }).click();
    await row.waitFor();

    // Everything else stands in one row: Convert to, Append to, and More.
    await inbox.locator(".inbox-row", { hasText: "Refresh" }).waitFor();
    if (!phone) {
      // Pressed while the list still comes to rest: that scroll does not close the menu, a later one does.
      const scroll = (press, glide = false) => row.evaluate(async (node, { press, glide }) => {
        // As when a capture arrives above: the rows glide to their new place.
        // Already on their way, so the next frame has them somewhere else.
        if (glide) node.animate([{ transform: "translateY(-90px)" }, { transform: "none" }], { duration: 180 }).startTime = document.timeline.currentTime - 40;
        const page = node.closest(".doc-scroll");
        node.closest(".inbox-view").style.minHeight = "3000px";
        page.scrollTop += page.scrollTop > 40 ? -20 : 20;
        const more = node.querySelector("[data-inbox-more]");
        if (press) { more.focus({ preventScroll: true }); more.click(); }
        for (let frame = 0; frame < 6; frame += 1) await new Promise(requestAnimationFrame);
        return document.querySelectorAll('[data-menu-item="details"]').length;
      }, { press, glide });
      assert.equal(await scroll(true), 1, `${name}: More stays open after a scroll that came before it`); checks += 1;
      assert.equal(await scroll(false), 0, `${name}: and closes when the page moves away under it`); checks += 1;
      assert.equal(await scroll(true, true), 1, `${name}: More stays open when pressed while the rows glide`); checks += 1;
      await page.waitForTimeout(250);
      assert.equal(await scroll(false), 0, `${name}: and still closes when the page moves away`); checks += 1;
      await row.evaluate((node) => { node.closest(".inbox-view").style.minHeight = ""; });
    }
    await row.getByRole("button", { name: "More for Idea for the garden" }).click();
    await page.locator('[data-menu-item="details"]').click();
    await page.getByRole("group", { name: "Capture details" }).waitFor();
    checks += 1;
    if (phone) await page.keyboard.press("Escape");
    const target = "Projects/Garden.md";
    const earlier = await read(target);
    await row.getByRole("button", { name: "Append Idea for the garden to a note" }).click();
    const append = page.getByRole("dialog", { name: "Append to…" });
    await append.getByRole("searchbox").fill("Nowhere");
    await append.getByText("No note has this name.").waitFor();
    await append.getByRole("searchbox").fill(target.slice(9, -3));
    await shot("append");
    await append.locator(`[data-pick-path="${target}"]`).click();
    await until("the text in the note", async () => (await read(target)).includes("Move the herbs closer"));
    ok((await read(target)).includes(earlier.split("\n---\n").at(-1)), `${name}: the note keeps its text`);
    await row.waitFor({ state: "detached" });
    ok(await read(path) === null, `${name}: the capture is in Trash`);

    // Everything dealt with: a calm page.
    for (;;) {
      const next = inbox.locator('ul[aria-label^="To process"] button.inbox-done:enabled').first();
      if (await inbox.locator('ul[aria-label^="To process"] .inbox-row').count() === 0) break;
      const left = await inbox.locator('ul[aria-label^="To process"] .inbox-row').count();
      await next.click();
      await until("the row to leave", async () => await inbox.locator('ul[aria-label^="To process"] .inbox-row').count() < left);
    }
    await inbox.getByText("Nothing to process", { exact: true }).waitFor();
    await shot("empty");
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

try {
  await Promise.all([
    run({ name: "folder-desktop-light", width: 1440, height: 900 }),
    run({ name: "folder-phone-dark", width: 412, height: 915, dark: true }),
    run({ name: "objects-desktop-dark", width: 1440, height: 900, dark: true, objects: true }),
    run({ name: "objects-phone-light", width: 360, height: 740, objects: true }),
  ]);
  console.log(`inbox look: ${checks} checks passed`);
} finally {
  await browser.close();
  server.close();
}
