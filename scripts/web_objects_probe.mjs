// Objects as a person uses them, against the built web app (apps/web/dist):
// the overview of a type, an object's page with its properties edited in
// place, what links to it, editing the type with the warning before a
// property goes, a template, a new type, and many objects at once. Every
// change is undone and the notes are compared byte for byte. Desktop
// (1440x900 and 1280x720) and phone (412x915 and 360x800), light and dark.
// Screenshots go to SHOTS (or a temporary folder).
//
//   node scripts/web_objects_probe.mjs [--phone-only|--desktop-only]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { exampleNotebook } from "./example_notes.mjs";
import { openCreate, toDock } from "./web_phone.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "apps/web/dist");
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const args = process.argv.slice(2);
const views = [
  ...(args.includes("--phone-only") ? [] : [{ name: "desktop-light", width: 1440, height: 900, theme: "light" }, { name: "desktop-small-dark", width: 1280, height: 720, theme: "dark" }]),
  ...(args.includes("--desktop-only") ? [] : [{ name: "phone-light", width: 412, height: 915, theme: "light", phone: true }, { name: "phone-small-dark", width: 360, height: 800, theme: "dark", phone: true }]),
];
const shots = process.env.SHOTS ?? await mkdtemp(join(tmpdir(), "objects-"));
await mkdir(shots, { recursive: true });

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".json": "application/json" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

const book = (title, author, status, rating, finished) => ({ path: `Books/${title}.md`,
  source: `---\ntype: Book\nauthor: "[[People/${author}]]"\nstatus: ${status}\nrating: ${rating}\nfinished: ${finished}\n---\n# ${title}\n\n## Notes\n\n` });
const files = [
  { path: "People/Karel Example.md", source: "---\ntype: Person\norganization:\nroles: []\nmet:\nactive: true\n---\n# Karel Example\n" },
  book("Newts", "Karel Example", "Reading", "", ""), book("Lamps", "Ada Example", "Read", 4, "2026-06-30"), book("Valet", "Ada Example", "Read", 5, "2026-08-19"),
  // From another app: BOM, CRLF, a comment, and a property the type does not know.
  { path: "Books/Outside.md", source: "\uFEFF---\r\ntype: Book\r\nstatus: Read # mine\r\nshelf: 'B 12'   # keep\r\nrating: 3\r\n---\r\n# Outside\r\n\r\nCafé.\r\n" },
];

async function walk(browser, view) {
  const { name: label, phone = false } = view;
  const context = await browser.newContext({ viewport: { width: view.width, height: view.height }, colorScheme: view.theme, hasTouch: phone, isMobile: phone });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${origin}/?store=opfs`);
    await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
    await page.evaluate(async (extra) => {
      const encoder = new TextEncoder();
      for (const file of extra) await window.pkmSpike.store.put(file.path, encoder.encode(file.source));
    }, [...await exampleNotebook(page, "2026-12-22"), ...files]);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
    const snapshot = () => page.evaluate(async () => {
      const { store } = window.pkmSpike;
      const out = {};
      for (const path of (await store.list()).sort()) if (/^(Books|Tomes|Ideas|People|Templates|Views|\.obsidian)\//.test(path)) out[path] = [...await store.readBytes(path)].join();
      return out;
    });
    const text = (path) => page.evaluate(async (at) => {
      const bytes = await window.pkmSpike.store.readBytes(at);
      return bytes && new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    }, path);
    const until = async (what, check) => {
      for (const end = Date.now() + 12_000; ;) {
        if (await check()) return;
        if (Date.now() > end) throw new Error(`${label}: timed out waiting for ${what}`);
        await page.waitForTimeout(80);
      }
    };
    let step = 0;
    const shot = async (name) => {
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(shots, `${label}-${String(++step).padStart(2, "0")}-${name}.png`), animations: "disabled" });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label}: ${name} is not wider than the screen`);
    };
    const nav = page.getByRole("navigation", { name: "Objects" });
    const objects = async () => {
      if (phone) { await toDock(page); await page.locator("nav.phone-dock").getByRole("button", { name: "Objects" }).click(); }
      await nav.locator('[data-object-row="type:Person"]').waitFor();
    };
    const overview = async (type) => { await objects(); await nav.locator(`[data-object-row="type:${type}"]`).click(); await page.locator(".bv-tile").waitFor();
      // Books open as a gallery; this check is about their table.
      if (type === "Book") await page.locator('.bv-tabs [role="tab"]', { hasText: "All books" }).click(); };
    const row = (title) => page.locator(`.base-view [data-path="Books/${title}.md"]`).first();
    const property = (key) => page.locator(`.obj-row[data-key="${key}"]`);
    const popover = () => page.locator("dialog.bv-pop[open]").last();
    const panel = (type) => page.locator(`[data-type-panel="${type}"]`);
    const undoType = async (type) => { await panel(type).locator("[data-schema-undo]").click(); await panel(type).getByText("Undone. Everything is as it was before.").waitFor(); };

    // 0. Files stand in the one list with what a person makes; what is empty waits in one fold.
    await objects();
    const section = (id) => nav.locator(`details[data-fold="${id}"]`);
    const ids = (within) => within.locator("[data-object-row]").evaluateAll((items) => items.map((item) => item.dataset.objectRow));
    await section("empty").locator('[data-object-row="files"]').waitFor({ state: "attached" });
    const inEmpty = await ids(section("empty"));
    assert.equal(await section("empty").locator("summary").textContent(), `Empty · ${inEmpty.length}`);
    for (const id of ["tables", "drawings", "canvases", "files"]) assert.ok(inEmpty.includes(id), `${label}: ${id} waits under Empty`);
    const listed = (await ids(nav)).filter((id) => !inEmpty.includes(id));
    assert.ok(listed.includes("views") && listed.some((id) => id.startsWith("type:")), `${label}: ${listed}`);
    assert.equal(await nav.locator("details").count(), 1, `${label}: only what is empty is folded away`);
    const drawn = await nav.locator('[data-object-row^="type:"]').evaluateAll((items) => items.map((item) => [item.dataset.objectRow, item.querySelector(".icon").innerHTML]));
    const icons = ["Book", "Idea", "Note"].map((type) => drawn.find(([id]) => id === `type:${type}`)[1]);
    assert.equal(new Set(icons).size, 3, `${label}: Book, Idea and Note have their own icons`);
    await shot("list");

    // The Tasks button counts open tasks in all notes, this list counts pages: both say so.
    await overview("Task");
    assert.match(await nav.locator('[data-object-row="type:Task"]').textContent().catch(() => "Task pages"), /^Task pages/);
    assert.equal(await page.locator("button:visible", { hasText: /^New task$/i }).count(), 1, `${label}: one New task`);
    // Two checkboxes and the task page; the template of the type is no task.
    assert.match(await page.locator(".bv-total").textContent(), /^1 page · 3 open tasks in all notes$/);
    const overlap = await page.evaluate(() => {
      const words = document.querySelector(".bv-total").getBoundingClientRect();
      return [...document.querySelectorAll(".bv-top button:not([data-elsewhere])")].some((button) => {
        const box = button.getBoundingClientRect();
        return box.width > 0 && box.left < words.right && box.right > words.left && box.top < words.bottom && box.bottom > words.top;
      });
    });
    assert.equal(overlap, false, `${label}: the count stays clear of the buttons`);
    await shot("task-pages");
    await page.locator("[data-elsewhere]").click();
    await page.getByRole("region", { name: "Tasks" }).or(page.locator(".tasks-view")).first().waitFor();

    // 1. A type's overview reads as a list of books from the start.
    await overview("Book");
    await row("Newts").waitFor();
    assert.match(await page.locator(".bv-total").textContent(), /^4 books$/);
    assert.equal(await page.getByRole("button", { name: "New book", exact: true }).count(), 1, `${label}: one New book`);
    assert.equal(await row("Lamps").locator(".bv-stars").count(), 1, `${label}: a rating shows as stars`);
    assert.equal(await page.getByText("Show more").count(), 0);
    await shot("overview");
    if (!phone) {
      // One more here is one more in the left panel, at once.
      const count = async () => Number(await nav.locator('[data-object-row="type:Book"] .count').textContent());
      const had = await count();
      await page.getByRole("button", { name: "New book", exact: true }).click();
      await popover().getByRole("textbox", { name: "Name" }).fill("One more");
      await popover().getByRole("button", { name: "Create", exact: true }).click();
      await until("the new book in the count", async () => await count() === had + 1);
      await page.evaluate(() => window.pkmSpike.store.remove("Books/One more.md"));
      await page.reload();
      await overview("Book");
    }

    // 2. An object's page: each property with its own control, in place.
    await row("Newts").getByText("Newts").click();
    await property("status").waitFor();
    assert.equal(await page.locator("[data-type-chip]").textContent(), "Book");
    const newts = "Books/Newts.md";
    const before = await text(newts);
    await shot("object");
    await property("status").locator(".obj-value").click();
    await popover().getByText("Read", { exact: true }).click();
    await until("the choice", async () => (await text(newts)).includes("status: Read\n"));
    await property("finished").locator(".obj-value").click();
    await popover().locator('input[type="date"]').first().fill("2026-12-20");
    await page.keyboard.press("Enter");
    await until("the date", async () => (await text(newts)).includes("finished: 2026-12-20\n"));
    await page.keyboard.press("Escape");
    const edited = await text(newts);
    assert.equal(edited.match(/^updated: 20.*\n/gm)?.length, 1, `${label}: the edit wrote when it was made, once`);
    assert.equal(edited.replace(/^updated: 20.*\n/m, "").replace("status: Read\n", "status: Reading\n").replace("finished: 2026-12-20\n", "finished: \n"), before, `${label}: only the two values and the date changed`);
    // Folded, they take one line, and stay folded for the next object.
    const fold = page.locator(".obj-fold > button").first();
    await fold.click();
    await property("status").waitFor({ state: "detached" });
    await shot("properties-folded");
    await fold.click();

    // 3. Both ways: the author, and from there everything they wrote.
    await property("author").locator(".bv-link").click();
    await page.locator('.note-header[data-path="People/Karel Example.md"]').waitFor({ state: "attached" });
    const relation = page.locator('[data-relation="Book:author"]');
    await relation.locator(`[data-linked="${newts}"]`).waitFor();
    assert.equal(await relation.locator("li").count(), 1);
    await relation.scrollIntoViewIfNeeded();
    await shot("relations");
    await relation.locator(`[data-linked="${newts}"]`).click();
    await property("status").waitFor();

    // 4. Edit the type beside its objects. A property that holds something
    // names every book that loses it; the Undo brings back every byte.
    await overview("Book");
    const all = await snapshot();
    await page.locator("[data-edit-type]").click();
    await panel("Book").waitFor();
    await shot("edit-type");
    await panel("Book").locator('[data-property="rating"] > button').last().click();
    await popover().locator("[data-property-remove]").click();
    const lost = popover();
    await lost.locator('[data-lost="3"]').waitFor();
    assert.deepEqual(await lost.locator("[data-lost-path]").evaluateAll((items) => items.map((item) => item.dataset.lostPath).sort()),
      ["Books/Lamps.md", "Books/Outside.md", "Books/Valet.md"]);
    await shot("remove-property");
    await lost.locator("[data-remove-confirm]").click();
    await panel("Book").locator("[data-schema-undo]").waitFor();
    for (const path of ["Books/Lamps.md", "Books/Outside.md", "Templates/Book.md"]) assert.doesNotMatch(await text(path), /\nrating:/, `${label}: ${path} lost the property`);
    assert.ok((await text("Books/Outside.md")).includes("status: Read # mine\r\nshelf: 'B 12'   # keep\r\n---\r\n# Outside\r\n\r\nCafé.\r\n"), `${label}: every other byte stays`);
    await undoType("Book");
    assert.deepEqual(await snapshot(), all, `${label}: Undo brought back every byte`);

    // An option renamed is renamed where it is used.
    await panel("Book").locator('[data-property="status"] > button').last().click();
    await popover().locator(".type-options input").nth(2).fill("Finished");
    await shot("options");
    await popover().locator("[data-property-save]").click();
    await panel("Book").locator("[data-schema-undo]").waitFor();
    assert.match(await text("Books/Lamps.md"), /\nstatus: Finished\n/);
    assert.match(await text("Books/Outside.md"), /\r\nstatus: Finished # mine\r\n/);
    await undoType("Book");
    assert.deepEqual(await snapshot(), all, `${label}: Undo of a renamed option`);

    // Two options trade names in one step, and new books still start with the same option.
    const startsWith = (/\nstatus: *([^#\r\n]*)/.exec(await text("Templates/Book.md"))?.[1] ?? "").trim();
    assert.equal(startsWith, "To read", `${label}: a new book starts as To read`);
    await panel("Book").locator('[data-property="status"] > button').last().click();
    await popover().locator(".type-options input").nth(0).fill("Read");
    await popover().locator(".type-options input").nth(2).fill("To read");
    assert.match(await popover().locator(".type-preset").textContent(), /^Read$/, `${label}: the starting value follows its option`);
    await popover().locator("[data-property-save]").click();
    await panel("Book").locator("[data-schema-undo]").waitFor();
    assert.match(await text("Templates/Book.md"), /\nstatus: *Read\b/, `${label}: new books start with the same option`);
    assert.match(await text("Books/Outside.md"), /\r\nstatus: To read # mine\r\n/);
    await undoType("Book");
    assert.deepEqual(await snapshot(), all, `${label}: Undo of two options that traded names`);

    // The type gets another name: its objects, templates and overview follow.
    await panel("Book").locator("[data-type-name]").fill("Tome");
    await panel("Book").locator("[data-type-plural]").fill("Tomes");
    await panel("Book").locator("[data-type-rename]").click();
    await panel("Tome").locator("[data-schema-undo]").waitFor();
    assert.match(await text("Books/Lamps.md"), /^---\ntype: Tome\n/);
    await until("the renamed overview", async () => (await page.locator(".bv-total").textContent()) === "4 tomes");
    await shot("type-renamed");
    await panel("Tome").locator("[data-schema-undo]").click();
    await panel("Book").waitFor();
    await until("the old overview", async () => (await page.locator(".bv-total").textContent()) === "4 books");
    assert.deepEqual(await snapshot(), all, `${label}: Undo of a renamed type`);
    if (phone) { await page.keyboard.press("Escape"); await panel("Book").waitFor({ state: "detached" }); }
    else await page.locator("[data-edit-type]").click();

    // A template of your own: it gets the type's properties and starts a new book.
    await page.locator("[data-edit-type]").click();
    await panel("Book").locator("[data-add-template]").click();
    await popover().locator("input").first().fill("Novel");
    await page.keyboard.press("Enter");
    await until("the template", async () => (await text("Templates/Novel.md")) !== null);
    assert.match(await text("Templates/Novel.md"), /\nstatus: To read\n/);
    await page.locator("[data-type-chip]").getByText("Book template · Novel").waitFor();
    assert.equal(await page.locator(".note-header h1").count(), 0, `${label}: a template has one title`);
    const blank = page.locator(".template-blank");
    await blank.first().waitFor();
    assert.equal(await blank.first().evaluate((node) => getComputedStyle(node, "::before").content), '"The name of the new book goes here"');
    assert.match(await text("Templates/Novel.md"), /\n# \{\{title\}\}\n/, `${label}: only the look of the title changed`);
    await shot("template");
    await overview("Book");
    if (!phone && await panel("Book").count()) await page.locator("[data-edit-type]").click();
    all["Templates/Novel.md"] = (await snapshot())["Templates/Novel.md"];

    // 5. Many at once: they become ideas, keep what an idea does not know, and come back.
    if (phone) { await page.getByRole("button", { name: "Base options" }).click(); await page.getByText("Select every").click(); }
    else for (const title of ["Outside", "Valet"]) { await row(title).hover(); await row(title).locator(".bv-select").check(); }
    await page.locator("[data-bulk-type]").click();
    const change = page.locator("[data-type-change]");
    await change.locator("[data-mapping-type]").selectOption("Idea");
    await change.locator('[data-mapping-row="shelf"]').waitFor();
    await change.getByText("Nothing is lost.").waitFor();
    await shot("change-type-of-many");
    await change.locator("[data-mapping-confirm]").click();
    await page.locator(".bv-toast [data-undo]").waitFor({ timeout: 20_000 });
    const moved = await text("Ideas/Outside.md");
    assert.match(moved, /^\uFEFF---\r\ntype: Idea\r\n/);
    assert.ok(moved.includes("shelf: 'B 12'   # keep\r\n") && moved.includes("rating: 3\r\n") && moved.endsWith("# Outside\r\n\r\nCafé.\r\n"), `${label}: nothing dropped: ${JSON.stringify(moved)}`);
    await page.locator(".bv-toast [data-undo]").click();
    await page.locator(".bv-toast").getByText("Undone.").waitFor();
    assert.deepEqual(await snapshot(), all, `${label}: Undo of a type change of many`);
    // And to the trash and back.
    if (phone) { await page.getByRole("button", { name: "Base options" }).click(); await page.getByText("Select every").click(); }
    else for (const title of ["Outside", "Valet"]) { await row(title).hover(); await row(title).locator(".bv-select").check(); }
    await page.locator("[data-bulk-trash]").click();
    await page.locator(".bv-toast [data-undo]").waitFor();
    assert.equal(await text("Books/Outside.md"), null);
    await shot("trashed");
    await page.locator(".bv-toast [data-undo]").click();
    await page.locator(".bv-toast").getByText("Undone.").waitFor();
    assert.deepEqual(await snapshot(), all, `${label}: back from the trash`);

    // 6. A type split in two, one type merged into another, and two books made
    // one: each says what will happen, and one Undo brings back every byte.
    const same = async (what) => {
      const now = await snapshot();
      assert.deepEqual(now, all, `${label}: Undo of ${what}`);
    };
    const apply = async () => { await page.locator("[data-bulk-confirm]:enabled").click(); await page.locator("[data-bulk-confirm]").waitFor({ state: "detached" }); };
    await page.locator("[data-edit-type]").click();
    await panel("Book").locator("details summary").filter({ hasText: "More" }).click();
    await panel("Book").locator("[data-split-type]").click();
    await page.locator("[data-split-by]").selectOption("property");
    await page.locator("[data-split-key]").selectOption("author");
    await page.locator("[data-split-value]").selectOption("[[People/Karel Example]]");
    // A template has that name already.
    await page.locator("[data-split-name]").fill("Novel");
    await popover().getByText("This name is already taken. Nothing was changed.").waitFor();
    await page.locator("[data-split-name]").fill("Story");
    await popover().getByText(/^1 of 4/).waitFor();
    await shot("split-type");
    await apply();
    await until("the split", async () => (await text("Stories/Newts.md"))?.includes("type: Story\n"));
    assert.equal(await text("Books/Newts.md"), null, `${label}: the object moved with its type`);
    await undoType("Book");
    await same("a split type");
    await panel("Book").locator("[data-merge-type]").click();
    await page.locator("[data-merge-into]").selectOption("Idea");
    await shot("merge-types");
    await apply();
    await until("the merge", async () => (await text("Ideas/Outside.md"))?.includes("shelf: 'B 12'   # keep\r\n"));
    assert.equal(await text("Books/Outside.md"), null);
    await page.locator("[data-schema-undo], .bv-toast [data-undo]").first().click();
    await until("the undone merge", async () => (await text("Books/Outside.md")) !== null && (await text("Ideas/Outside.md")) === null);
    await same("a merge of types");
    await overview("Book");
    await row("Lamps").getByText("Lamps").click();
    await property("status").waitFor();
    if (phone) await page.getByRole("button", { name: "More" }).last().click();
    else await page.locator("details:has([data-merge-object]) > summary").click();
    await page.locator(phone ? "dialog[open], [role=dialog]" : "details[open]").getByText("Merge with another object…").first().click();
    await page.locator('[data-merge-with="Books/Valet.md"]').click();
    await page.locator("[data-difference]").first().waitFor();
    assert.equal(await page.locator("[data-bulk-confirm]:enabled").count(), 0, `${label}: nothing is chosen for the person`);
    for (const difference of await page.locator("[data-difference]").all()) await difference.locator("[data-pick=other]").check();
    const dates = await page.locator('[data-difference="finished"]').innerText();
    assert.match(dates, /\b([A-Z][a-z]{2} \d{1,2}|\d{1,2} [A-Z][a-z]{2})\b/, `${label}: dates read as elsewhere`);
    assert.doesNotMatch(dates, /\d{4}-\d{2}-\d{2}/, `${label}: ${dates}`);
    await shot("merge-objects");
    await apply();
    await until("one book", async () => (await text("Books/Valet.md")) === null && (await text("Books/Lamps.md")).includes("rating: 5\n"));
    assert.match(await text("Books/Lamps.md"), /# Lamps\n[\s\S]*# Valet\n/, `${label}: both texts are there`);
    await shot("merged-object");
    await page.locator(".said-floating").getByRole("button", { name: "Undo", exact: true }).click();
    await until("two books again", async () => (await text("Books/Valet.md")) !== null);
    await same("a merge of objects");

    // 7. A new type in one step, from the New menu; then its first object.
    if (phone) { await toDock(page); await openCreate(page); } else await page.locator(".side button.new-obj").click();
    const newType = page.locator(phone ? '[data-sheet-item="newType"]' : '[data-new-entry="newType"]');
    await newType.waitFor();
    await shot("new-menu");
    // Whole, and nothing over it, without scrolling.
    assert.ok(await newType.evaluate((node) => {
      const box = node.getBoundingClientRect();
      return box.bottom <= innerHeight && [box.top + 3, box.bottom - 3].every((y) => node.contains(document.elementFromPoint(box.left + box.width / 2, y)));
    }), `${label}: New type is in view in a long New menu`);
    await newType.click();
    await page.locator("[data-new-type-name]").fill("Tea");
    await shot("new-type");
    await page.locator("[data-new-type-create]").click();
    await page.getByText("No teas yet").waitFor();
    await shot("new-type-empty");
    await page.getByRole("button", { name: "New tea", exact: true }).first().click();
    if (!phone) { await popover().getByLabel("Name", { exact: true }).fill("Sencha"); await page.keyboard.press("Enter"); }
    await until("the tea", async () => (await page.evaluate(() => window.pkmSpike.store.list())).some((path) => /^Teas\/.+\.md$/.test(path)));
    assert.deepEqual(errors, [], `${label}: no page errors`);
    console.log(`PASS ${label}`);
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch(process.env.PKM_BROWSER_EXECUTABLE ? { executablePath: process.env.PKM_BROWSER_EXECUTABLE } : {});
const failures = (await Promise.all(views.map((view) => walk(browser, view).catch((error) => {
  console.error(`FAIL ${view.name}: ${error.stack ?? error.message}`);
  return view.name;
})))).filter(Boolean);
await browser.close();
server.close();
console.log(`screenshots: ${shots}`);
if (failures.length) process.exit(1);
console.log("web objects probe: OK");
