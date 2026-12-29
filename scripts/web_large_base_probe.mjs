#!/usr/bin/env node
// A base over more notes than a window can draw, on a synthetic OPFS vault, as
// a first-time user meets it on a desktop and a phone: the count is of all
// notes, only the rows in sight are here, the last one is reached by
// scrolling, finding and sorting look at every note, and a bulk change
// reaches every note and is undone to the byte.
//   node scripts/web_large_base_probe.mjs [--notes 1500] [--on "phone dark"]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { notes: { type: "string", default: "1500" }, on: { type: "string", default: "desktop light,desktop dark,phone light,phone dark" } }, strict: false });
const NOTES = Number(values.notes);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const evidence = join(root, "test-results", "large-base");
await mkdir(evidence, { recursive: true });
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch();
const VIEWS = ["Table", "Board", "Gallery", "Cards", "List", "Calendar", "Timeline"];
const BASE = `filters: 'file.inFolder("Notes")'
views:
${VIEWS.map((name) => `  - type: ${name === "Board" ? "kanban" : name.toLowerCase()}\n    name: ${name}\n    order: [file.name, status, due, size]\n${name === "Board" ? "    groupBy: status\n" : ""}${name === "Calendar" || name === "Timeline" ? "    frostflake:\n      dateField: note.due\n" : ""}${name === "Table" ? "    sort:\n      - property: size\n        direction: DESC\n" : ""}`).join("")}`;
const IDEAS = `filters: 'file.inFolder("Notes")'
views:
  - type: table
    name: Ideas
    filters: 'status == "Idea"'
    order: [file.name, status]
`;
/** What a window may hold of a view, whatever the vault has. */
const MOST_DRAWN = 400;

const failures = [];
async function check(page, name, run) {
  const began = Date.now();
  try { await run(); console.log(`PASS ${name} (${Date.now() - began} ms)`); }
  catch (error) {
    failures.push(name);
    console.error(`FAIL ${name}: ${error.message?.split("\n").slice(0, 10).join("\n")}`);
    await page.screenshot({ path: join(evidence, `FAIL-${name.replace(/\W+/g, "-").slice(0, 60)}.png`) }).catch(() => {});
    for (let closing = 0; closing < 3 && await page.locator("dialog[open]").count(); closing += 1) await page.keyboard.press("Escape");
  }
}
const bytes = (page) => page.evaluate(async () => {
  const { store } = window.pkmSpike;
  const out = {};
  for (const path of await store.list()) out[path] = new TextDecoder().decode(await store.readBytes(path));
  return out;
});

for (const phone of [false, true]) for (const mode of ["light", "dark"]) {
  const label = `${phone ? "phone" : "desktop"} ${mode}`;
  if (!values.on.split(",").includes(label)) continue;
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, locale: "en-GB" }
    : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: "en-GB" });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript((wanted) => {
    const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
    localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, mode: wanted }));
  }, mode);
  await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike?.store);
  await page.evaluate(async ({ count, base, ideas }) => {
    const { store } = window.pkmSpike;
    const encoder = new TextEncoder(), now = new Date();
    // Every day of this month has notes, today included: a phone's calendar shows today's.
    const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const files = Array.from({ length: count }, (_, at) => {
      const due = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(at % days + 1).padStart(2, "0")}`;
      return [`Notes/Report ${String(at).padStart(5, "0")}.md`, `---\nstatus: ${["Idea", "In progress", "Done"][at % 3]}\ndue: ${due}\nsize: ${(at * 7919) % count}\n---\nWhat was measured on day ${at}.\n`];
    });
    files.push(["All reports.base", base], ["Ideas.base", ideas]);
    await Promise.all(Array.from({ length: 8 }, async () => { for (let file = files.pop(); file; file = files.pop()) await store.put(file[0], encoder.encode(file[1])); }));
  }, { count: NOTES, base: BASE, ideas: IDEAS });
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  const drawn = () => page.locator(".base-view [data-path]").count();
  const shot = (name) => page.screenshot({ path: join(evidence, `${phone ? "phone" : "desktop"}-${mode}-${name}.png`), animations: "disabled" });
  const table = page.locator(".base-view");

  await check(page, `${label}: the view counts every note and holds only those in sight`, async () => {
    if (phone) await page.locator(".phone-dock").getByRole("button", { name: "Explorer" }).click();
    await page.locator('[data-explorer-note="All reports.base"], [data-open-path="All reports.base"]').first().click();
    await page.locator(".bv-table tbody tr[data-path]").first().waitFor();
    assert.match((await page.locator(".bv-total").first().innerText()).replace(/\D/g, ""), new RegExp(`^${NOTES}`));
    assert.ok(await drawn() < MOST_DRAWN, `${await drawn()} rows are drawn`);
    assert.match(await page.locator("tr[data-path]").first().innerText(), new RegExp(`${NOTES - 1}`), "the largest of all notes is first");
    await page.waitForTimeout(300);
    await shot("table");
  });

  await check(page, `${label}: the last row is reached by scrolling`, async () => {
    const last = page.locator("tr[data-path]").filter({ hasText: /Report 00000/ });
    for (let turn = 0; turn < 200 && !await last.count(); turn += 1) {
      await page.evaluate(() => {
        for (let node = document.querySelector(".bv-table"); node; node = node.parentElement) if (node.scrollHeight > node.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(node).overflowY)) node.scrollTop = node.scrollHeight;
        document.scrollingElement.scrollTop = document.scrollingElement.scrollHeight;
      });
      await page.waitForTimeout(100);
    }
    assert.equal(await last.count(), 1);
    assert.ok(await drawn() < MOST_DRAWN);
    await shot("table-end");
  });

  await check(page, `${label}: words are found in every note's row`, async () => {
    await page.getByRole("button", { name: "Find in this view" }).first().click();
    await page.getByRole("textbox", { name: "Find in this view" }).fill("Report 00777");
    await page.waitForFunction(() => document.querySelectorAll(".base-view [data-path]").length === 1);
    assert.match(await page.locator("[data-path^='Notes/']").first().innerText(), /Report 00777/);
    await shot("find");
    await page.getByRole("textbox", { name: "Find in this view" }).press("Escape");
    await page.waitForFunction(() => document.querySelectorAll(".base-view [data-path]").length > 1);
  });

  // The menu is open and the click comes before the answer to what was just typed or opened.
  await check(page, `${label}: "Select every note here" takes the notes of the search, not those still on the screen`, async () => {
    const find = page.getByRole("textbox", { name: "Find in this view" });
    const overtake = async (search, late = false) => {
      await page.getByRole("button", { name: "Base options" }).first().click();
      await page.locator("[data-select-all] button").waitFor();
      return page.evaluate(async ({ search, late }) => {
        const select = document.querySelector("[data-select-all] button");
        const field = document.querySelector('.base-view input[aria-label="Find in this view"]');
        const type = () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, search); field.dispatchEvent(new Event("input", { bubbles: true })); };
        if (late) { select.click(); await null; type(); }
        else if (search !== null) { type(); await null; select.click(); }
        else { select.click(); await null; document.querySelectorAll('.base-view [role="tab"]')[1].click(); }
        return document.querySelectorAll(".base-view tr[data-path]").length;
      }, { search, late });
    };
    await page.getByRole("button", { name: "Find in this view" }).first().click();
    await find.waitFor();
    const bar = page.locator(".bv-bar");
    await overtake("Report 00777", true);
    await page.waitForFunction(() => document.querySelectorAll(".base-view [data-path]").length === 1);
    await page.waitForTimeout(1000);
    assert.equal(await bar.count(), 0, "the notes from before a search are not selected once it is typed");
    await find.fill("");
    await page.waitForFunction(() => document.querySelectorAll(".base-view [data-path]").length > 1);
    assert.ok(await overtake("Report 00777") > 1, "the rows of the old answer are still there");
    await bar.waitFor();
    assert.match(await bar.innerText(), /^1 selected/);
    await find.fill("");
    await page.waitForFunction(() => document.querySelectorAll(".base-view [data-path]").length > 1);
    assert.equal(await bar.count(), 0, "a new search starts with nothing selected");
    await find.press("Escape");
    await overtake(null);
    await page.waitForTimeout(1500);
    assert.equal(await bar.count(), 0, "the notes of a view that was left are not selected in the next");
    await page.getByRole("tab", { name: VIEWS[0] }).click();
    await page.locator(".bv-table tbody tr[data-path]").first().waitFor();
  });

  // A phone has no chips to take a filter away with one click.
  if (!phone) await check(page, `${label}: "Select every note here" waits for the filter that was just taken away`, async () => {
    const open = async (name) => {
      await page.locator(`[data-explorer-note="${name}"], [data-open-path="${name}"]`).first().click();
    };
    await open("Ideas.base");
    const ideas = Math.ceil(NOTES / 3);
    await page.waitForFunction((count) => document.querySelector(".bv-total")?.textContent.replace(/\D/g, "") === String(count), ideas);
    await page.getByRole("button", { name: "Base options" }).first().click();
    await page.locator("[data-select-all] button").waitFor();
    await page.evaluate(async () => {
      const select = document.querySelector("[data-select-all] button");
      document.querySelector(".base-view .bv-x").click();
      await null;
      select.click();
    });
    await page.locator(".bv-bar").waitFor();
    const bar = page.locator(".bv-bar");
    const selected = async () => Number((await bar.innerText()).replace(/[\s,.]/g, "").match(/^\d+/)[0]);
    const shown = (count) => page.waitForFunction((count) => document.querySelector(".bv-total")?.textContent.replace(/\D/g, "") === String(count), count, { timeout: 40_000 });
    assert.equal(await selected(), NOTES);
    // A selection is of the notes on the screen: another filter starts with none, and so does taking that back.
    await page.locator(".bv-toast [data-undo]").click();
    await shown(ideas);
    assert.equal(await bar.count(), 0, "nothing is selected once the filter is back");
    await page.getByRole("button", { name: "Base options" }).first().click();
    await page.locator("[data-select-all] button").click();
    await bar.waitFor();
    assert.equal(await selected(), ideas);
    // Files that change keep it, without the note that left the view. The view looks for what others did 15 seconds after its own change.
    const put = (from, to) => page.evaluate(async ({ from, to }) => {
      const { store } = window.pkmSpike, path = "Notes/Report 00003.md";
      await store.put(path, new TextEncoder().encode(new TextDecoder().decode(await store.readBytes(path)).replace(from, to)));
    }, { from, to });
    await put("status: Idea", "status: Done");
    await shown(ideas - 1);
    await page.waitForFunction((count) => document.querySelector(".bv-bar")?.textContent.replace(/[\s,.]/g, "").startsWith(`${count}selected`), ideas - 1);
    await page.locator(".base-view .bv-x").first().click();
    await shown(NOTES);
    assert.equal(await bar.count(), 0, "nothing is selected once the filter is gone");
    await put("status: Done", "status: Idea");
    await open("All reports.base");
    await page.locator(".bv-table tbody tr[data-path]").first().waitFor();
  });

  for (const view of VIEWS.slice(1)) await check(page, `${label}: ${view} holds only what is in sight`, async () => {
    await page.getByRole("tab", { name: view }).click();
    await page.waitForFunction((name) => document.querySelector('.bv-tablist [aria-selected="true"]')?.textContent.includes(name) && document.querySelector(".base-view [data-path]"), view);
    await page.waitForTimeout(400);
    const count = await drawn();
    assert.ok(count > 0 && count < MOST_DRAWN, `${count} notes are drawn`);
    assert.equal(await page.locator(".bv-wait").count() < 40, true);
    await shot(view.toLowerCase());
  });

  if (!phone && mode === "light") {
    await check(page, `${label}: a bulk change reaches every note that was found, and Undo gives the exact bytes back`, async () => {
      await page.getByRole("tab", { name: "Table" }).click();
      await page.locator(".bv-table").waitFor();
      const before = await bytes(page);
      const wanted = Object.keys(before).filter((path) => before[path].includes("status: Idea"));
      await page.getByRole("button", { name: "Find in this view" }).first().click();
      await page.getByRole("textbox", { name: "Find in this view" }).fill("Idea");
      await page.locator(".bv-total").filter({ hasText: String(wanted.length) }).waitFor();
      await page.getByRole("button", { name: "Base options" }).click();
      await page.locator("[data-select-all] button").click();
      await page.getByText(`${wanted.length} selected`, { exact: true }).waitFor();
      await shot("all-selected");
      await page.getByRole("button", { name: "Set a property…" }).click();
      const dialog = page.locator("dialog[open]");
      await dialog.getByRole("combobox", { name: "Property" }).selectOption({ label: "size" });
      const field = dialog.locator("input:not([type=checkbox])").last();
      await field.fill("4242");
      await field.press("Enter");
      await page.locator(".bv-toast [data-undo]").waitFor({ timeout: 90_000 });
      const after = await bytes(page);
      for (const [path, text] of Object.entries(before)) assert.equal(after[path], wanted.includes(path) ? text.replace(/size: \d+/, "size: 4242") : text, path);
      await page.locator(".bv-toast [data-undo]").click();
      const end = Date.now() + 90_000;
      for (;;) {
        const now = await bytes(page);
        const wrong = Object.keys(before).filter((path) => now[path] !== before[path]);
        if (!wrong.length) break;
        assert.ok(Date.now() < end, `${wrong.length} notes are not as they were`);
        await page.waitForTimeout(1000);
      }
    });
    await check(page, `${label}: a changed note shows in its place`, async () => {
      // The words from the step before would leave this note out.
      await page.getByRole("textbox", { name: "Find in this view" }).fill("");
      await page.locator(".bv-total").filter({ hasText: String(values.notes) }).waitFor();
      await page.evaluate(async () => {
        const { store } = window.pkmSpike;
        await store.put("Notes/Report 00005.md", new TextEncoder().encode("---\nstatus: Done\nsize: 999999\n---\nChanged elsewhere.\n"));
        window.dispatchEvent(new Event("focus"));
      });
      await page.getByRole("tab", { name: "List" }).click();
      await page.getByRole("tab", { name: "Table" }).click();
      await page.waitForFunction(() => document.querySelector("tr[data-path]")?.dataset.path === "Notes/Report 00005.md");
    });
    // With more than 5,000 files the view believes what it is told of changes, and looks for others later.
    await check(page, `${label}: with many files a change from elsewhere shows without a question`, async () => {
      const put = (name, size) => page.evaluate(([path, text]) => window.pkmSpike.store.put(path, new TextEncoder().encode(text)), [`Notes/${name}.md`, `---\nstatus: Done\nsize: ${size}\n---\n`]);
      const other = async () => { await page.getByRole("tab", { name: "List" }).click(); await page.getByRole("tab", { name: "Table" }).click(); };
      await page.evaluate(async () => {
        for (let from = 0; from < 3700; from += 50) await Promise.all(Array.from({ length: 50 }, (_, at) => window.pkmSpike.store.put(`More/Note ${from + at}.md`, new TextEncoder().encode("More.\n"))));
      });
      await put("First", 1_000_000);
      await other();
      await page.waitForFunction(() => document.querySelector("tr[data-path]")?.dataset.path === "Notes/First.md");
      await put("Second", 2_000_000);
      await other();
      await page.waitForFunction(() => document.querySelector("tr[data-path]")?.dataset.path === "Notes/Second.md", null, { timeout: 40_000 });
    });
  }
  await check(page, `${label}: nothing is wider than the screen, and no script failed`, async () => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 0);
    assert.ok(await table.isVisible());
    assert.deepEqual(errors, []);
  });
  await context.close();
}
await browser.close();
server.close();
console.log(failures.length ? `${failures.length} failed` : "all passed");
process.exitCode = failures.length ? 1 : 0;
