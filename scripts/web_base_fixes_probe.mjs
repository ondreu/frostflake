#!/usr/bin/env node
// Bases in everyday use, on a synthetic OPFS vault, desktop and phone, both
// themes: files of other apps open, a short table does not scroll, a base
// written in a note, Delete on a row, a property renamed in every listed note,
// a deep Undo, and a column copied with its empty rows.
// Run through scripts/run_heavy.sh --exclusive --wait after `web build`.
// BASE_FIXES_DIST names another build, BASE_FIXES_ONLY the parts to run.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.BASE_FIXES_DIST ?? join(root, "apps/web/dist"));
const evidence = join(root, "test-results", "base-fixes");
await mkdir(evidence, { recursive: true });
const { chromium, devices } = createRequire(join(root, "apps/web/package.json"))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;
const browser = await chromium.launch();

const book = (rating, extra = "") => `---\nshelf: Books\n${rating === null ? "" : `rating: ${rating}\n`}${extra}---\n# Text\n\nBody.\n`;
const BLOCK = "filters:\n  and:\n    - file.inFolder(\"Books\")\n    - file.name != this.file.name\nformulas:\n  twice: rating * 2\nviews:\n  - type: table\n    name: Best books\n    filters: rating > 3\n    order:\n      - file.name\n      - rating\n      - formula.twice\n    sort:\n      - property: rating\n        direction: DESC";
const seed = {
  "Books/Almanac.md": book(5), "Books/Bestiary.md": book(null), "Books/Cookbook.md": book(4), "Books/Dictionary.md": book(null, "copy: 9\n"), "Books/Essays.md": book(2),
  "Books/Books.base": "# shelves\nfilters:\n  and:\n    - file.inFolder(\"Books\")\n    - file.ext == \"md\"\nformulas:\n  twice: rating * 2\nviews:\n  - type: table\n    name: All\n    order:\n      - file.name\n      - rating\n      - copy\n      - formula.twice\n    sort:\n      - property: file.name\n        direction: ASC\n  - type: list\n    name: Good\n    filters: rating > 3\n",
  "Books/Short.base": "filters:\n  and:\n    - file.inFolder(\"Books\")\n    - rating > 3\nviews:\n  - type: table\n    name: Two\n    order:\n      - file.name\n      - rating\n",
  "Files/plan.zip": "PK not really", "Files/letter.docx": "PK neither", "Files/Note.md": "In files.\n",
  "Files/Files.base": "filters:\n  and:\n    - file.inFolder(\"Files\")\n    - file.ext != \"base\"\nviews:\n  - type: table\n    name: Files\n    order:\n      - file.name\n      - file.size\n",
  "Two.md": "# Two\n\n![[Short.base]]\n\nText under it.\n",
  "Shelf.md": `# Shelf\n\nMy best ones:\n\n\`\`\`base\n${BLOCK}\n\`\`\`\n\nText under it.\n`,
  "Broken.md": "# Broken\n\n```base\nfilters: [file.inFolder(\"Books\"\nviews: 3\n```\n\nText under it.\n",
  "Board.canvas": JSON.stringify({ nodes: [{ id: "a", type: "text", x: 0, y: 0, width: 620, height: 320, text: `\`\`\`base\n${BLOCK}\n\`\`\`` }], edges: [] }),
  "Elsewhere.md": "---\nrating: 1\n---\nNot in the base.\n",
};
const store = {
  text: (page, path) => page.evaluate(async (at) => { const bytes = await window.pkmSpike.store.readBytes(at).catch(() => null); return bytes && new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); }, path),
  all: (page) => page.evaluate(async () => {
    const out = {};
    for (const path of await window.pkmSpike.store.list()) out[path] = new TextDecoder().decode(await window.pkmSpike.store.readBytes(path));
    return out;
  }),
  put: (page, path, text) => page.evaluate(([at, source]) => window.pkmSpike.store.put(at, new TextEncoder().encode(source)), [path, text]),
};
async function until(what, check, ms = 6000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await check(); if (last) return last; await new Promise((done) => setTimeout(done, 60)); }
  throw new Error(`timed out: ${what}`);
}
const failures = [];
const only = process.env.BASE_FIXES_ONLY?.split(",");
async function check(page, name, run) {
  if (only && !only.some((part) => name.includes(part))) return;
  try { await run(); console.log(`PASS ${name}`); }
  catch (error) {
    failures.push(name);
    console.error(`FAIL ${name}: ${error.message?.split("\n").slice(0, 12).join("\n")}`);
    await page.screenshot({ path: join(evidence, `FAIL-${name.replace(/\W+/g, "-").slice(0, 60)}.png`) }).catch(() => {});
    for (let closing = 0; closing < 3 && await page.locator("dialog[open]").count(); closing += 1) await page.keyboard.press("Escape");
  }
}
async function start(options, mode) {
  const context = await browser.newContext({ ...options, locale: "en-GB", permissions: ["clipboard-read", "clipboard-write"], acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript((wanted) => {
    const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
    localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, mode: wanted }));
  }, mode);
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike);
  await page.evaluate(async (files) => {
    for (const [path, source] of Object.entries(files)) await window.pkmSpike.store.put(path, new TextEncoder().encode(source));
  }, seed);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  return { page, errors, context };
}
async function open(page, name) {
  if (page.viewportSize().width < 700) {
    const explorer = page.locator(".phone-dock").getByRole("button", { name: "Explorer" });
    for (let back = 0; back < 4 && !await explorer.isVisible(); back += 1) { await page.goBack(); await page.waitForTimeout(300); }
    await explorer.click();
  }
  const row = page.locator(`[data-explorer-note="${name}"], [data-open-path="${name}"]`).first();
  const folder = name.includes("/") ? page.locator(`[data-explorer-folder="${name.split("/")[0]}"]`).first() : null;
  await (folder ?? row).waitFor();
  if (folder && !await row.isVisible()) await folder.click();
  await row.click();
}
const shot = (page, name) => page.screenshot({ path: join(evidence, `${name}.png`), animations: "disabled" });
const row = (page, path) => page.locator(`.base-view [data-path="${path}"]`).first();
const COLUMNS = ["name", "rating", "copy", "twice"];
const cell = (page, name, column) => row(page, `Books/${name}.md`).locator("td, th").nth(COLUMNS.indexOf(column));
const toast = (page) => page.locator(".bv-toast");
const pop = (page) => page.locator("dialog[open]");
/** Selects cells without opening an editor. */
async function select(page, from, to) {
  const [a, b] = [await from.boundingBox(), await to.boundingBox()];
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 });
  await page.mouse.up();
}
/** From the end of a base in a note to the text after it. */
const gap = async (page) => {
  const last = await page.locator("[data-base-embed]").evaluate((block) => Math.max(...[...block.querySelectorAll("p, table, .bv-faint")].map((part) => part.getBoundingClientRect().bottom)));
  return (await page.getByText("Text under it.").boundingBox()).y - last;
};
const fits = (page) => page.locator(".bv-scroll").first().evaluate((element) => ({ up: element.scrollHeight - element.clientHeight, along: element.scrollWidth - element.clientWidth,
  bars: element.offsetHeight - element.clientHeight, y: getComputedStyle(element).overflowY }));
async function rename(page, from, to) {
  await page.locator(".bv-table thead").getByRole("button", { name: new RegExp(`^${from}`) }).first().click();
  const name = pop(page).getByRole("textbox").first();
  await name.fill(to);
  await name.press("Enter");
  await page.locator("[data-bulk=rename_property] [data-bulk-plan]").waitFor();
}

async function desktop(mode) {
  const { page, errors, context } = await start({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 }, mode);
  const before = await store.all(page);

  await check(page, `${mode} open: a click on a file of another app gives it to the system`, async () => {
    await open(page, "Files/Files.base");
    await row(page, "Files/plan.zip").waitFor();
    await shot(page, `${mode}-files`);
    const [download] = await Promise.all([page.waitForEvent("download"), row(page, "Files/plan.zip").locator(".bv-title").click()]);
    assert.equal(download.suggestedFilename(), "plan.zip");
    assert.equal(await readFile(await download.path(), "utf8"), seed["Files/plan.zip"]);
    await toast(page).filter({ hasText: "plan.zip" }).waitFor();
    await row(page, "Files/Note.md").locator(".bv-title").click();
    await page.getByText("In files.").waitFor();
    assert.deepEqual(await store.all(page), before, "opening writes nothing");
  });

  await check(page, `${mode} scroll: an embedded table of two rows does not scroll`, async () => {
    await open(page, "Two.md");
    await page.locator(".bv-table tbody tr[data-path]").nth(1).waitFor();
    assert.equal(await page.locator(".bv-table tbody tr[data-path]").count(), 2);
    await page.waitForTimeout(300);
    await shot(page, `${mode}-two-rows`);
    const still = async (when) => {
      const size = await fits(page);
      assert.ok(size.up <= 0, `${when}: it scrolls by ${size.up} px`);
      assert.ok(size.along <= 0, `${when}: it scrolls sideways by ${size.along} px`);
    };
    await still("as it opens");
    // The handle of the selection stood out under the last row.
    await row(page, "Books/Cookbook.md").locator("td").first().click();
    await pop(page).waitFor();
    await page.keyboard.press("Escape");
    await pop(page).waitFor({ state: "detached" });
    await page.keyboard.press("Shift+ArrowUp");
    await page.locator(".cell-fill").waitFor();
    await shot(page, `${mode}-two-rows-selected`);
    await still("with cells selected");
    await page.keyboard.press("Escape");
  });

  await check(page, `${mode} block: a base written in a note is a base, and changes in it are written there`, async () => {
    await open(page, "Shelf.md");
    const block = page.locator("[data-base-block]");
    await block.locator(".bv-table tbody tr[data-path]").nth(1).waitFor();
    assert.deepEqual(await block.locator("tr[data-path]").evaluateAll((rows) => rows.map((item) => item.dataset.path)), ["Books/Almanac.md", "Books/Cookbook.md"]);
    assert.match(await block.innerText(), /10[\s\S]*8/, "the formula");
    const text = await page.locator(".note-page, main").first().innerText();
    assert.ok(!text.includes("file.inFolder") && !text.includes("No file named"), text);
    await shot(page, `${mode}-block`);
    assert.deepEqual(await store.all(page), before, "showing it writes nothing");
    if (mode === "dark") return;
    await block.locator(`[data-path="Books/Cookbook.md"] td`).first().click();
    await pop(page).locator("input").fill("7");
    await page.keyboard.press("Enter");
    await until("the cell", async () => (await store.text(page, "Books/Cookbook.md")).includes("rating: 7"));
    await toast(page).locator("[data-undo]").click();
    await until("the cell back", async () => await store.text(page, "Books/Cookbook.md") === before["Books/Cookbook.md"]);
    // A change of the view goes into the block.
    await block.getByRole("button", { name: "View settings" }).click();
    await pop(page).waitFor();
    await shot(page, "light-block-settings");
    await pop(page).getByRole("button", { name: /^Sort/ }).first().click();
    await pop(page).getByLabel("Order").selectOption("up");
    await until("the sort in the block", async () => await store.text(page, "Shelf.md") === before["Shelf.md"].replace("direction: DESC", "direction: ASC"));
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await until("the new order", async () => await block.locator("tr[data-path]").first().getAttribute("data-path") === "Books/Cookbook.md");
    await shot(page, "light-block-sorted");
    await toast(page).locator("[data-undo]").click();
    await until("the block back", async () => await store.text(page, "Shelf.md") === before["Shelf.md"]);
    await until("the old order", async () => await block.locator("tr[data-path]").first().getAttribute("data-path") === "Books/Almanac.md");
    // A property is renamed from here too, in the block and in what it lists.
    await block.getByRole("button", { name: "View settings" }).click();
    await pop(page).getByRole("button", { name: /^Properties/ }).first().click();
    await pop(page).getByRole("button", { name: "Settings of rating" }).click();
    const name = pop(page).getByRole("textbox").first();
    await name.fill("stars");
    await name.press("Enter");
    const plan = page.locator("[data-bulk=rename_property]");
    await plan.locator("[data-bulk-plan]").waitFor();
    await shot(page, "light-block-rename");
    await plan.getByRole("button", { name: /^Rename in/ }).click();
    await until("the block renamed", async () => (await store.text(page, "Shelf.md")).includes("twice: stars * 2"));
    const now = await store.text(page, "Shelf.md");
    assert.ok(now.includes("filters: stars > 3") && now.includes("property: stars") && !now.includes("rating"), now);
    assert.ok((await store.text(page, "Books/Almanac.md")).includes("stars: 5"));
    await until("both rows still there", async () => await block.locator("tr[data-path]").count() === 2);
    await toast(page).locator("[data-undo]").click();
    await until("all of it back", async () => JSON.stringify(await store.all(page)) === JSON.stringify(before));
  });

  await check(page, `${mode} block: broken text says so in words, and a canvas card shows the base`, async () => {
    await open(page, "Broken.md");
    await page.locator("[data-base-block]").waitFor();
    await page.waitForTimeout(500);
    await shot(page, `${mode}-block-broken`);
    const text = await page.locator("[data-base-block]").innerText();
    assert.ok(text.includes("Edit source") && !text.includes("inFolder") && !text.includes("filters"), text);
    assert.ok(await gap(page) < 40, "the note goes on right under it");
    await open(page, "Board.canvas");
    await page.locator("[data-base-block] tr[data-path]").nth(1).waitFor();
    await shot(page, `${mode}-block-canvas`);
    assert.deepEqual(await store.all(page), before, "showing them writes nothing");
  });

  await check(page, `${mode} source: the block's text can be edited`, async () => {
    await open(page, "Shelf.md");
    const block = page.locator("[data-base-block]");
    await block.waitFor();
    await block.hover();
    await page.locator(".ProseMirror").getByRole("button", { name: "Block options" }).filter({ visible: true }).first().click();
    await page.getByRole("menuitem", { name: "Edit source" }).click();
    const area = page.locator(".ProseMirror textarea");
    await area.waitFor();
    await shot(page, `${mode}-block-source`);
    assert.ok((await area.inputValue()).includes("rating > 3"), "its text");
    await area.fill((await area.inputValue()).replace("rating > 3", "rating > 4"));
    await page.getByText("Text under it.").click();
    await until("the block's text", async () => await store.text(page, "Shelf.md") === before["Shelf.md"].replace("rating > 3", "rating > 4"));
    await until("one row", async () => await block.locator("tr[data-path]").count() === 1);
    await page.getByRole("button", { name: "Undo", exact: true }).first().click();
    await until("the text back", async () => await store.text(page, "Shelf.md") === before["Shelf.md"]);
  });

  await check(page, `${mode} paste: a column with empty rows lands row for row`, async () => {
    await open(page, "Books/Books.base");
    await cell(page, "Almanac", "rating").waitFor();
    await select(page, cell(page, "Almanac", "rating"), cell(page, "Essays", "rating"));
    await page.keyboard.press("Control+c");
    assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r/g, ""), "5\n\n4\n\n2");
    await select(page, cell(page, "Almanac", "copy"), cell(page, "Bestiary", "copy"));
    await cell(page, "Almanac", "copy").evaluate((element) => element.focus());
    await page.keyboard.press("Control+v");
    const copies = async () => Promise.all(["Almanac", "Bestiary", "Cookbook", "Dictionary", "Essays"].map(async (name) => /^copy: *(.*)$/m.exec(await store.text(page, `Books/${name}.md`))?.[1] ?? ""));
    await until("pasted", async () => (await copies())[4] !== "" || (await copies())[2] !== "");
    await page.waitForTimeout(300);
    await shot(page, `${mode}-pasted`);
    assert.deepEqual(await copies(), ["5", "", "4", "", "2"]);
    await page.keyboard.press("Control+z");
    await until("one step back", async () => JSON.stringify(await store.all(page)) === JSON.stringify(before));
  });

  if (mode === "light") await check(page, "light undo: more than a hundred changes go back one by one", async () => {
    await open(page, "Books/Books.base");
    const box = cell(page, "Almanac", "rating");
    for (let step = 1; step <= 102; step += 1) {
      await box.click();
      await pop(page).locator("input").fill(String(20 + step));
      await page.keyboard.press("Enter");
      await until(`step ${step}`, async () => (await store.text(page, "Books/Almanac.md")).includes(`rating: ${20 + step}\n`));
    }
    // It outlives leaving the base.
    await open(page, "Two.md");
    await open(page, "Books/Books.base");
    await box.waitFor();
    await page.evaluate(() => document.activeElement?.blur());
    for (let step = 101; step >= 0; step -= 1) {
      await page.keyboard.press("Control+z");
      await until(`back to ${step}`, async () => (await store.text(page, "Books/Almanac.md")).includes(`rating: ${step ? 20 + step : 5}\n`));
    }
    assert.deepEqual(await store.all(page), before);
  });

  await check(page, `${mode} delete: a row's menu moves its note to Trash, and Undo brings it back`, async () => {
    await open(page, "Books/Books.base");
    await cell(page, "Bestiary", "rating").click({ button: "right" });
    const entry = page.getByRole("menuitem", { name: /Delete/ });
    await entry.last().waitFor();
    await shot(page, `${mode}-row-menu`);
    await entry.last().click();
    await until("in Trash", async () => await store.text(page, "Books/Bestiary.md") === null);
    await toast(page).locator("[data-undo]").waitFor();
    await shot(page, `${mode}-deleted`);
    await toast(page).locator("[data-undo]").click();
    await until("back", async () => await store.text(page, "Books/Bestiary.md") === before["Books/Bestiary.md"]);
    await row(page, "Books/Bestiary.md").waitFor();
    // On its name the other entries stay.
    await row(page, "Books/Bestiary.md").locator(".bv-title").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Copy path" }).waitFor();
    assert.equal(await page.getByRole("menuitem", { name: /Delete/ }).count(), 1);
    await shot(page, `${mode}-name-menu`);
    await page.keyboard.press("Escape");
    // Several.
    for (const name of ["Cookbook", "Essays"]) { await row(page, `Books/${name}.md`).hover(); await row(page, `Books/${name}.md`).locator(".bv-pick input, input[type=checkbox]").first().click(); }
    await cell(page, "Essays", "rating").click({ button: "right" });
    await page.getByRole("menuitem", { name: /Delete 2/ }).click();
    await until("both in Trash", async () => await store.text(page, "Books/Cookbook.md") === null && await store.text(page, "Books/Essays.md") === null);
    assert.ok(await store.text(page, "Books/Almanac.md"));
    await toast(page).locator("[data-undo]").click();
    await until("both back", async () => await store.text(page, "Books/Cookbook.md") === before["Books/Cookbook.md"] && await store.text(page, "Books/Essays.md") === before["Books/Essays.md"]);
  });

  await check(page, `${mode} rename: a property is renamed in the notes the base lists, with one Undo`, async () => {
    await open(page, "Books/Books.base");
    await cell(page, "Almanac", "rating").waitFor();
    const start = await store.all(page);
    // Every count that was ever shown: it must be the one that is agreed to.
    await page.evaluate(() => {
      window.counts = 0;
      let shown = false;
      new MutationObserver(() => {
        const now = !!document.querySelector("[data-bulk-plan]");
        if (now && !shown) window.counts += 1;
        shown = now;
      }).observe(document.body, { subtree: true, childList: true, attributes: true });
    });
    await rename(page, "rating", "stars");
    await until("the count", async () => /Changes 3 notes/.test(await pop(page).innerText()));
    await page.waitForTimeout(1200);
    assert.equal(await page.evaluate(() => window.counts), 1, "a count is shown once everything was looked at");
    await shot(page, `${mode}-rename`);
    // One of them changes before it is agreed to.
    const mine = start["Books/Cookbook.md"].replace("Body.", "Body, and more.");
    if (mode === "light") await store.put(page, "Books/Cookbook.md", mine);
    await page.locator("[data-bulk-confirm]").click();
    await until("renamed", async () => (await store.text(page, "Books/Almanac.md")).includes("stars: 5"));
    await page.waitForTimeout(400);
    await shot(page, `${mode}-renamed`);
    const after = await store.all(page);
    assert.equal(after["Books/Almanac.md"], start["Books/Almanac.md"].replace("rating:", "stars:"));
    assert.equal(after["Elsewhere.md"], start["Elsewhere.md"], "not in the base");
    assert.ok(!after["Books/Books.base"].includes("rating"), after["Books/Books.base"]);
    if (mode === "light") {
      assert.equal(after["Books/Cookbook.md"], mine, "the changed note is left as it is");
      assert.match(await toast(page).innerText(), /Skipped[^\n]*Cookbook/);
    } else assert.match(await cell(page, "Almanac", "twice").innerText(), /10/, "the formula still counts");
    await toast(page).locator("[data-undo]").click();
    await until("undone", async () => await store.text(page, "Books/Almanac.md") === start["Books/Almanac.md"]);
    await page.waitForTimeout(300);
    assert.deepEqual(await store.all(page), mode === "light" ? { ...start, "Books/Cookbook.md": mine } : start);
  });
  await check(page, `${mode} errors: none`, async () => assert.deepEqual(errors, []));
  await context.close();
}

async function phone(mode) {
  const { page, errors, context } = await start({ ...devices["Pixel 7"] }, mode);
  const before = await store.all(page);
  await check(page, `phone ${mode} block: a base in a note`, async () => {
    await open(page, "Shelf.md");
    await page.locator("[data-base-block] [data-path]").nth(1).waitFor();
    await shot(page, `phone-${mode}-block`);
    assert.ok(await gap(page) < 40, "no empty room under it");
    assert.ok(!(await page.locator("[data-base-block]").innerText()).includes("filters"));
  });
  await check(page, `phone ${mode} open: a file of another app is downloaded`, async () => {
    await open(page, "Files/Files.base");
    const [download] = await Promise.all([page.waitForEvent("download"), row(page, "Files/letter.docx").locator(".bv-title").tap()]);
    assert.equal(download.suggestedFilename(), "letter.docx");
    await shot(page, `phone-${mode}-files`);
  });
  await check(page, `phone ${mode} rename and undo from the menu`, async () => {
    await open(page, "Books/Books.base");
    await row(page, "Books/Almanac.md").waitFor();
    await shot(page, `phone-${mode}-table`);
    await rename(page, "rating", "stars");
    await until("the count", async () => /Changes 3 notes/.test(await pop(page).innerText()));
    await shot(page, `phone-${mode}-rename`);
    await page.locator("[data-bulk-confirm]").tap();
    await until("renamed", async () => (await store.text(page, "Books/Almanac.md")).includes("stars: 5"));
    await toast(page).getByRole("button", { name: /Close|Dismiss/ }).first().tap().catch(() => {});
    await page.getByRole("button", { name: "Base options" }).tap();
    await page.locator("[data-undo-last]").waitFor();
    await shot(page, `phone-${mode}-options`);
    await page.locator("[data-undo-last] button").tap();
    await until("undone", async () => JSON.stringify(await store.all(page)) === JSON.stringify(before));
  });
  await check(page, `phone ${mode} delete: from the menu of a row`, async () => {
    await open(page, "Books/Books.base");
    await row(page, "Books/Bestiary.md").locator(".bv-title").dispatchEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 400, button: 2 });
    const entry = page.getByRole("menuitem", { name: /Delete/ });
    await entry.waitFor();
    await shot(page, `phone-${mode}-row-menu`);
    await entry.tap();
    await until("in Trash", async () => await store.text(page, "Books/Bestiary.md") === null);
    await toast(page).locator("[data-undo]").tap();
    await until("back", async () => await store.text(page, "Books/Bestiary.md") === before["Books/Bestiary.md"]);
  });
  await check(page, `phone ${mode} errors: none`, async () => assert.deepEqual(errors, []));
  await context.close();
}
try {
  await Promise.all([desktop("light"), desktop("dark")]);
  await Promise.all([phone("light"), phone("dark")]);
} finally {
  await browser.close();
  server.close();
}
if (failures.length) { console.error(`${failures.length} failed:\n${failures.join("\n")}`); process.exit(1); }
console.log("Bases in everyday use: all checks passed.");
