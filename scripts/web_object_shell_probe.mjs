// The object notebook shell in a real browser, against the built web app
// (apps/web/dist): an object notebook on OPFS and IndexedDB, at 1440x900 and
// 412x915, in light and dark. It checks that there is no file explorer, that
// New creates a typed object, that Settings -> Objects adds a property to
// every Task and the Task template (count shown, bytes outside the
// properties unchanged) and that Undo restores the exact bytes, and that the
// Inbox converts, appends and marks items processed while keeping each item
// as its processed record. A folder notebook keeps the Explorer and lists
// its .base files under Databases. Screenshots of every state go to SHOTS
// (or a temporary folder).
//
//   node scripts/web_object_shell_probe.mjs [--only=opfs|indexeddb] [--phone-only|--desktop-only] [--buttons-only]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { exampleNotebook } from "./example_notes.mjs";
import { openCreate, openPhoneSettings, openScreen, toDock } from "./web_phone.mjs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "apps/web/dist");
const require = createRequire(join(root, "apps/web/package.json"));
const { chromium } = require("playwright");
const args = process.argv.slice(2);
const only = args.find((arg) => arg.startsWith("--only="))?.slice(7);
const stores = only ? [only] : ["opfs", "indexeddb"];
const viewports = [
  ...(args.includes("--phone-only") ? [] : [{ name: "desktop", width: 1440, height: 900, phone: false }]),
  ...(args.includes("--desktop-only") ? [] : [{ name: "phone", width: 412, height: 915, phone: true }]),
];
const themes = ["light", "dark"];
const shots = process.env.SHOTS ?? await mkdtemp(join(tmpdir(), "object-shell-"));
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

const date = () => {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};
const today = date();
// A Task written by another app: BOM, CRLF, a comment and a body that must keep its bytes.
const BYTE_CHECK = "Tasks/Byte check.md";
const BYTE_SOURCE = "\uFEFF---\r\ntype: Task\r\nstatus: Todo # kept as typed\r\ndue:\r\npriority: low\r\ndone: false\r\nproject:\r\n---\r\n# Byte check\r\n\r\nCafé — keep these bytes.\r\n";

const text = (page, path) => page.evaluate(async (at) => {
  const bytes = await window.pkmSpike.store.readBytes(at);
  return bytes === null ? null : new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
}, path);
const list = (page) => page.evaluate(() => window.pkmSpike.store.list());
const until = async (what, check, timeout = 15_000) => {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 100));
  }
};

async function open(context, kind, files) {
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}/?store=${kind}`);
  await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
  await page.evaluate(async (plan) => {
    const encoder = new TextEncoder();
    for (const file of plan) await window.pkmSpike.store.put(file.path, encoder.encode(file.source));
  }, [...files.objects ? await exampleNotebook(page, today) : [], ...files.extra]);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
  return { page, errors };
}

async function shot(page, name) {
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** On the phone, leave a note or panel for the lists, where the dock is. */
async function toList(page) {
  await toDock(page);
}

async function showObjects(page, phone) {
  if (phone) {
    await toList(page);
    await page.locator("nav.phone-dock").getByRole("button", { name: "Objects" }).click();
  }
  const nav = page.getByRole("navigation", { name: "Objects" });
  await nav.locator('[data-object-row="type:Task"] .count').waitFor();
  return nav;
}

/** Settings -> Objects lists the types; picking one opens the same editor as its overview. */
async function openTypeSettings(page, phone, type) {
  if (phone) await openPhoneSettings(page);
  else await page.getByRole("button", { name: "Settings" }).first().click();
  // A region beside the workspace on desktop, a full-screen dialog on the phone.
  const settings = page.getByRole(phone ? "dialog" : "region", { name: "Settings" });
  await settings.getByRole("button", { name: "Objects", exact: true }).click();
  // Each type keeps its colour here, the same as in the sidebar; a menu draws its other icons gray.
  await settings.locator(".bv-item svg.icon[data-type-color]").first().waitFor();
  const gray = await settings.locator(".bv-item svg.icon[data-type-color]:not([data-type-color=gray])").evaluateAll((icons) => icons.filter((icon) => {
    const probe = icon.ownerDocument.createElement("i");
    probe.style.color = getComputedStyle(icon).getPropertyValue("--type-color");
    icon.ownerDocument.body.append(probe);
    const wanted = getComputedStyle(probe).color;
    probe.remove();
    return getComputedStyle(icon).color !== wanted;
  }).map((icon) => icon.closest("button").textContent));
  assert.deepEqual(gray, [], "these types lost the colour of their icon");
  await settings.locator(".type-settings .bv-menu").getByRole("button", { name: new RegExp(`^${type}`) }).click();
  const editor = settings.locator(`[data-type-panel="${type}"]`);
  await editor.waitFor();
  return editor;
}

async function closeSettings(page) {
  await page.getByRole("button", { name: "Close settings" }).first().click();
}

async function openInbox(page, phone) {
  if (phone) {
    await toList(page);
    await openScreen(page, "Inbox");
  }
  else await page.locator(".sidebar-shortcuts .inbox-open").click();
  const inbox = page.locator("section.object-inbox");
  await inbox.waitFor();
  return inbox;
}

async function capture(page, inbox, body) {
  await inbox.locator(".inbox-capture textarea").fill(body);
  await inbox.getByRole("button", { name: "Save to Inbox" }).click();
  const title = body.split("\n")[0];
  // The file is named by its time; the row by its title.
  const found = inbox.locator('ul[aria-label^="To process"] li[data-path]', { hasText: title }).first();
  await found.waitFor();
  const path = await found.getAttribute("data-path");
  assert.match(path, /^Inbox\/\d{12}( \d+)?\.md$/, "a capture's file is named by its time");
  return { row: inbox.locator(`ul[aria-label^="To process"] li[data-path="${path}"]`), path };
}

async function objectNotebook(browser, kind, viewport, theme) {
  const label = `${kind}-${viewport.name}-${theme}`;
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height },
    colorScheme: theme, hasTouch: viewport.phone, isMobile: viewport.phone });
  try {
    const { page, errors } = await open(context, kind, { objects: true, extra: [{ path: BYTE_CHECK, source: BYTE_SOURCE }] });
    const phone = viewport.phone;
    // The app sets the theme attribute once its settings are read.
    await page.waitForFunction((wanted) => document.documentElement.dataset.theme === wanted, theme, { timeout: 10_000 })
      .catch(() => undefined);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme, `${label}: theme`);

    // 1. No Files and no Tags mode: Objects is the only left panel.
    const nav = await showObjects(page, phone);
    assert.equal(await page.getByRole("group", { name: "Explorer mode" }).count(), 0, `${label}: no Explorer mode switch`);
    assert.equal(await page.locator('nav[aria-label="Files"]').count(), 0, `${label}: no file tree`);
    await page.locator('[data-side-section="tags"] .tag-tree').waitFor();
    const rows = await nav.locator("[data-object-row]").evaluateAll((items) => items.map((item) => item.dataset.objectRow));
    for (const row of ["type:Note", "type:Task", "type:Person", "type:Book", "views", "files"]) {
      assert.ok(rows.includes(row), `${label}: Objects lists ${row} (${rows.join(", ")})`);
    }
    assert.ok(!rows.includes("type:File"), `${label}: the File type is the Files row`);
    const taskPaths = () => list(page).then((paths) => paths.filter((path) => /^Tasks\/[^/]+\.md$/.test(path)));
    assert.equal(await nav.locator('[data-object-row="type:Task"] .count').textContent(), String((await taskPaths()).length));
    assert.ok(!(await nav.textContent()).includes("Templates"), `${label}: no Templates folder`);
    if (phone) assert.equal(await page.locator("nav.phone-dock").getByRole("button", { name: "Explorer" }).count(), 0);
    await shot(page, `${label}-1-objects`);

    // Types and kinds of file are equals: rows of one size.
    const sizes = await nav.locator("[data-object-row]:visible").evaluateAll((items) => items.map((item) => `${Math.round(item.offsetWidth)}x${Math.round(item.offsetHeight)}`));
    assert.equal(new Set(sizes).size, 1, `${label}: rows of one size (${[...new Set(sizes)].join(", ")})`);

    // A type row opens its view; on the phone Back returns to the type list.
    await nav.locator('[data-object-row="type:Task"]').click();
    await page.locator(".base-view [data-path]").first().waitFor();
    await shot(page, `${label}-2-task-view`);
    if (phone) {
      await page.locator(".phone-doc .phone-pill").getByRole("button", { name: "Back" }).click();
      await page.getByRole("navigation", { name: "Objects" }).locator('[data-object-row="type:Task"]').waitFor();
    }
    // A kind of file opens its list like a type does.
    await showObjects(page, phone);
    await page.getByRole("navigation", { name: "Objects" }).locator('[data-object-row="views"]').click();
    await page.locator('.base-view [data-path="Views/Tasks.base"]').first().waitFor();
    await showObjects(page, phone);

    // 2. New is a list of types, each with a line about it: create a Task.
    const before = new Set(await taskPaths());
    if (!phone) await page.locator(".side button.new-obj").first().click();
    const menu = phone ? await openCreate(page) : page.getByRole("menu", { name: "Object types" });
    const entries = await menu.getByRole("menuitem").evaluateAll((items) => items.map((item) => [item.querySelector("span").firstChild.textContent, item.querySelector("small")?.textContent ?? ""]));
    const names = entries.map(([name]) => name);
    assert.equal(names[0], "Note", `${label}: Note first (${names.join(", ")})`);
    for (const name of ["Book", "Person", "Task", "Table", "Drawing", "Canvas", "New type"]) assert.ok(names.includes(name), `${label}: New offers ${name}`);
    assert.ok(entries.filter(([name]) => !["Table", "Drawing", "Canvas"].includes(name)).every(([, hint]) => hint), `${label}: each type says what it holds`);
    assert.ok(!names.some((entry) => /folder/i.test(entry)), `${label}: no folder`);
    await shot(page, `${label}-3-new-menu`);
    await menu.locator(phone ? '[data-sheet-item="type:Task"]' : '[data-new-entry="Task"]').click();
    const created = await until("a new Task", async () => (await taskPaths()).find((path) => !before.has(path)));
    assert.match(await text(page, created), /^---\ntype: Task\n/);
    await page.locator(`.note-header[data-path="${created}"]`).waitFor();
    await shot(page, `${label}-4-new-task`);

    // 3. Settings -> Objects: add a property to every Task and the template.
    const tasks = await taskPaths();
    const originals = new Map();
    for (const path of [...tasks, "Templates/Task.md"]) originals.set(path, await text(page, path));
    const editor = await openTypeSettings(page, phone, "Task");
    await editor.locator("[data-add-property]").click();
    const dialog = page.getByRole("dialog", { name: "Add a property" });
    await dialog.locator("[data-property-name]").fill("estimate");
    await dialog.locator('.kind-tiles [data-kind="number"]').click();
    await dialog.getByText(`the ${tasks.length} tasks you have too`).waitFor();
    await shot(page, `${label}-5-schema-preview`);
    await dialog.locator("[data-property-save]").click();
    await editor.locator("[data-schema-undo]").waitFor();
    for (const [path, earlier] of originals) {
      const now = await text(page, path);
      assert.match(now, /(^|\n)estimate:/, `${label}: ${path} gained estimate`);
      const eol = earlier.includes("\r\n") ? "\r\n" : "\n";
      const without = now.replace(new RegExp(`estimate:[^\\r\\n]*${eol}`), "");
      assert.equal(without, earlier, `${label}: ${path} changed only by the new line`);
    }
    await shot(page, `${label}-6-schema-applied`);
    await editor.locator("[data-schema-undo]").click();
    await editor.getByText("Undone. Everything is as it was before.").waitFor();
    for (const [path, earlier] of originals) assert.equal(await text(page, path), earlier, `${label}: Undo restored ${path}`);
    await shot(page, `${label}-7-schema-undone`);
    await closeSettings(page);

    // 4. Inbox: Convert to a Person, Append to, the check. What was a capture is in Trash.
    const trashed = (path) => until(`${path} in Trash`, async () => !(await list(page)).includes(path));
    const inbox = await openInbox(page, phone);
    const grace = await capture(page, inbox, "Grace Hopper\nMet at the compiler conference.");
    const graceBefore = await text(page, grace.path);
    assert.match(graceBefore, /type: Inbox item\nprocessed: false\n/);
    await grace.row.locator("[data-inbox-convert]").click();
    await page.getByRole("dialog", { name: "Convert “Grace Hopper”" }).getByRole("button", { name: /^Object/ }).click();
    const convert = page.getByRole("dialog", { name: "Convert to an object" });
    await convert.getByRole("radio", { name: "Person" }).click();
    // The same editor as in a note.
    const organization = convert.locator('.obj-row[data-key="organization"] .obj-value');
    await organization.click();
    await page.locator("dialog.bv-pop[open]").locator("input, textarea").first().fill("Navy");
    await page.keyboard.press("Enter");
    await until("the value on its row", async () => /Navy/.test(await organization.innerText()));
    await shot(page, `${label}-8-convert`);
    await convert.locator("button[type=submit]").click();
    await inbox.locator("[data-inbox-made]").waitFor();
    const personText = await text(page, "People/Grace Hopper.md");
    assert.match(personText, /type: Person\n/);
    assert.match(personText, /organization: Navy\n/);
    assert.match(personText, /Met at the compiler conference\.\n$/);
    await trashed(grace.path);
    await shot(page, `${label}-9-converted`);

    const follow = await capture(page, inbox, "Follow up\nCall the vendor about Atlas.");
    const atlasBefore = await text(page, "Projects/Atlas.md");
    const followBefore = await text(page, follow.path);
    // Midnight may pass during the run, or between the click and the write.
    const days = [date()];
    await follow.row.locator("[data-inbox-append]").click();
    const picker = page.getByRole("dialog", { name: "Append to…" });
    await picker.getByRole("searchbox").fill("Atlas");
    await picker.locator('[data-pick-path="Projects/Atlas.md"]').click();
    await inbox.getByText("Added Follow up to Atlas. The capture is in Trash.").waitFor();
    // Adding to Atlas is an edit of it, so its Updated is written with it.
    const dated = await text(page, "Projects/Atlas.md");
    assert.equal(dated.match(/^updated: 20.*\n/gm)?.length, 1, `${label}: Atlas says when it was changed`);
    const atlasAfter = dated.replace(/^updated: 20.*\n/m, atlasBefore.match(/^updated:.*\n/m)?.[0] ?? "");
    assert.ok(atlasAfter.startsWith(atlasBefore), `${label}: Atlas kept its bytes`);
    days.push(date());
    const added = atlasAfter.slice(atlasBefore.length);
    assert.ok(days.some((day) => added === `\n## ${day}\n\nFollow up\nCall the vendor about Atlas.\n`), `${label}: ${JSON.stringify(added)} on ${days[1]}`);
    await trashed(follow.path);
    await shot(page, `${label}-10-appended`);
    // Undo the append: both files return to their exact bytes.
    await inbox.locator("[data-inbox-undo]").click();
    await inbox.getByText("Undone.").waitFor();
    assert.equal(await text(page, "Projects/Atlas.md"), atlasBefore, `${label}: Undo append restored Atlas`);
    assert.equal(await text(page, follow.path), followBefore, `${label}: and the capture`);

    const later = await capture(page, inbox, "Read later");
    const laterBefore = await text(page, later.path);
    await later.row.locator("button.inbox-done").click();
    await inbox.locator("[data-inbox-undo]").waitFor();
    assert.match(await text(page, "Inbox/Read later.md"), /processed: true\n/);
    await shot(page, `${label}-11-marked`);
    await inbox.locator("[data-inbox-undo]").click();
    await inbox.getByText("Undone.").waitFor();
    assert.equal(await text(page, later.path), laterBefore, `${label}: Undo mark processed restored the bytes`);

    if (!phone) {
      // 5. The switcher names each object's type and leaves templates out.
      await page.keyboard.press("Control+k");
      const switcher = page.locator("dialog.switcher, .switcher").filter({ has: page.getByRole("combobox") }).first();
      await page.getByRole("combobox").last().fill("Byte check");
      const option = page.getByRole("option", { name: /Byte check/ }).first();
      await option.waitFor();
      assert.equal(await option.locator(".found-where").textContent(), "Task", `${label}: switcher shows the type`);
      await page.getByRole("combobox").last().fill("Task");
      await page.waitForTimeout(300);
      assert.equal(await page.locator('li[role="option"][title^="Templates/"]').count(), 0, `${label}: no templates in the switcher`);
      await page.getByRole("combobox").last().fill("Byte check");
      await option.click();
      void switcher;

      // 6. Change type…: the mapping dialog, the core's preview, one Undo with the exact bytes.
      await page.locator(`.note-header[data-path="${BYTE_CHECK}"]`).waitFor();
      await page.locator('summary[aria-label="View options"]').click();
      await page.locator("[data-change-type]").click();
      const change = page.getByRole("dialog", { name: "Change type" });
      await change.locator("[data-mapping-type]").selectOption("Project");
      assert.equal(await change.locator("[data-mapping-preview]").textContent(), "Nothing is lost. The text stays as it is.");
      await shot(page, `${label}-12-change-type`);
      await change.locator("[data-mapping-confirm]").click();
      const moved = "Projects/Byte check.md";
      await until("the moved note", async () => (await list(page)).includes(moved));
      const movedText = await text(page, moved);
      assert.match(movedText, /^\uFEFF---\r\ntype: Project\r\n/);
      assert.ok(movedText.endsWith("---\r\n# Byte check\r\n\r\nCafé — keep these bytes.\r\n"), `${label}: body bytes kept`);
      await page.locator(".said-floating [data-schema-undo]").click();
      await until("the Undo", async () => (await list(page)).includes(BYTE_CHECK));
      assert.equal(await text(page, BYTE_CHECK), BYTE_SOURCE, `${label}: Undo type change restored the exact bytes`);
      assert.ok(!(await list(page)).includes(moved));

      // 7. A file dropped on Objects becomes a File object: bytes in Attachments/, wrapper in Files/.
      await showObjects(page, phone);
      await page.getByRole("navigation", { name: "Objects" }).evaluate((nav) => {
        const transfer = new DataTransfer();
        transfer.items.add(new File(["report body"], "report.txt", { type: "text/plain" }));
        nav.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }));
        nav.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
      });
      await until("the File object", async () => (await list(page)).includes("Files/report.txt.md"));
      assert.equal(await text(page, "Attachments/report.txt"), "report body");
      assert.match(await text(page, "Files/report.txt.md"), /type: File\nfile: "\[\[Attachments\/report\.txt\]\]"\n/);
      await page.locator('.note-header[data-path="Files/report.txt.md"]').waitFor();
      await page.locator('[data-file-object="Attachments/report.txt"]').waitFor();
      await shot(page, `${label}-13-file-object`);
    }

    assert.deepEqual(errors, [], `${label}: no page errors`);
    console.log(`PASS ${label}: object shell, typed New, schema add/undo, Inbox convert/append/mark${phone ? "" : ", switcher type, Change type, File drop"}`);
  } finally {
    await context.close();
  }
}

async function folderNotebook(browser, kind, viewport, theme) {
  const label = `${kind}-${viewport.name}-${theme}-folder`;
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height },
    colorScheme: theme, hasTouch: viewport.phone, isMobile: viewport.phone });
  try {
    const base = "filters: 'file.ext == \"md\"'\nviews:\n  - type: table\n    name: All\n";
    const { page, errors } = await open(context, kind, { objects: false, extra: [
      { path: "Notes/One.md", source: "# One\n#tag\n" },
      { path: "Board.base", source: base },
      { path: "Projects/Board.base", source: base },
      { path: "Reading/Books.base", source: base },
    ] });
    if (viewport.phone) await page.locator("nav.phone-dock").getByRole("button", { name: "Explorer" }).click();
    const modes = page.getByRole("group", { name: "Explorer mode" });
    await page.locator('nav[aria-label="Files"]').waitFor();
    assert.deepEqual(await modes.getByRole("button").allTextContents(), ["Files", "Tags", "Databases"], `${label}: modes`);
    await shot(page, `${label}-files`);
    await modes.getByRole("button", { name: "Databases" }).click();
    const databases = page.getByRole("navigation", { name: "Databases" });
    await databases.locator('button[data-open-path="Reading/Books.base"]').waitFor();
    const shown = await databases.locator("button[data-open-path]").evaluateAll((items) =>
      items.map((item) => [item.dataset.openPath, item.querySelector("small")?.textContent ?? ""]));
    assert.deepEqual(shown, [["Board.base", "/"], ["Projects/Board.base", "Projects"], ["Reading/Books.base", ""]], `${label}: each base once`);
    await shot(page, `${label}-databases`);
    await databases.locator('button[data-open-path="Reading/Books.base"]').click();
    await page.locator("table.bv-table").first().waitFor();
    await modes.getByRole("button", { name: "Files" }).click().catch(() => undefined);
    assert.deepEqual(errors, [], `${label}: no page errors`);
    console.log(`PASS ${label}: Explorer kept, Databases lists every .base once`);
  } finally {
    await context.close();
  }
}

async function objectButtons(browser, kind, viewport, theme, template) {
  const { phone, width, height } = viewport;
  const label = `${kind}-${viewport.name}-${theme}`;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, hasTouch: phone, isMobile: phone });
  try {
    if (theme === "light") await context.addInitScript(() => localStorage.setItem("pkm-settings", JSON.stringify({ density: "comfortable" })));
    const { page, errors } = await open(context, kind, { objects: true, extra: [{ path: BYTE_CHECK, source: BYTE_SOURCE }] });
    const nav = await showObjects(page, phone);
    const settings = theme === "light";
    if (!template) {
      // The page of all views makes one, as the page of a type makes an object.
      await nav.locator('[data-object-row="views"]').click();
      const fresh = phone ? page.getByRole("button", { name: "New view", exact: true }).last() : page.locator('[data-new-file="views"]');
      await fresh.waitFor({ timeout: 5000 });
      await shot(page, label + "-views");
      await fresh.click();
      const form = page.getByRole("dialog", { name: "New view" });
      await form.getByRole("textbox", { name: "Name" }).fill("My plants");
      await shot(page, label + "-new");
      await form.getByRole("button", { name: "Create", exact: true }).click();
      await (phone ? page.getByText("My plants", { exact: true }) : page.getByRole("heading", { name: "My plants" })).first().waitFor();
      await page.locator(".bv-tabs").waitFor();
      assert.ok(await page.evaluate(async () => (await window.pkmSpike.store.list()).some((file) => (file.path ?? file).endsWith("My plants.base"))));
      await (await showObjects(page, phone)).locator('[data-object-row="type:Task"]').click();
    } else if (!settings) await nav.locator('[data-object-row="type:Task"]').click();
    if (template) {
      if (settings) await openTypeSettings(page, phone, "Task");
      else await page.locator("[data-edit-type]").click();
      const entry = page.locator('[data-type-panel="Task"] [data-template]').first();
      const path = await entry.getAttribute("data-template");
      const before = await text(page, path);
      await entry.click();
      const body = page.locator(".ProseMirror[contenteditable=true]").first();
      await body.waitFor();
      const save = page.getByRole("button", { name: "Save template" });
      await save.waitFor({ timeout: 3000 });
      await shot(page, label + "-template");
      if (settings) await page.evaluate((path) => {
        const { store } = window.pkmSpike;
        const edit = store.edit.bind(store);
        store.edit = (request) => request.path === path ? Promise.reject(new Error("Write refused")) : edit(request);
        window.restoreEdit = () => { store.edit = edit; };
      }, path);
      await body.focus();
      await page.keyboard.press("Control+End");
      await page.keyboard.insertText("Extra instructions");
      if (settings) {
        await save.click();
        await page.getByRole("alert").filter({ hasText: /could not save/ }).first().waitFor();
        assert.equal(await text(page, path), before);
        assert.ok(await save.isVisible());
        await page.evaluate(() => window.restoreEdit());
      }
      await save.click();
      await page.locator(settings ? '.type-settings [data-type-panel="Task"]' : ".base-view [data-edit-type]").waitFor();
      const saved = await text(page, path);
      assert.ok(saved.includes("Extra instructions"));
      assert.equal(saved.split("---")[1], before.split("---")[1]);
      if (!settings && !phone) {
        // The panel of one type does not stay beside the template of another.
        const panel = page.locator('[data-type-panel="Task"]');
        if (!await panel.count()) await page.locator("[data-edit-type]").click();
        await panel.waitFor();
        await openTypeSettings(page, phone, "Project");
        await page.locator('[data-type-panel="Project"] [data-template]').first().click();
        await save.waitFor();
        await panel.waitFor({ state: "detached" });
      }
    } else {
      const path = "Views/Tasks.base";
      await page.locator(".bv-tabs").waitFor();
      const add = page.getByRole("button", { name: "New view", exact: true });
      await add.waitFor({ timeout: 3000 });
      await shot(page, label + "-tabs");
      await add.click();
      await page.getByRole("textbox", { name: "Name of the view" }).fill("Task cards");
      await page.locator('[data-layout="cards"]').click();
      await shot(page, label + "-form");
      // An outside edit after the form opened adds a view and an unrelated key.
      const before = "# External change\n" + (await text(page, path)).trimEnd() + "\n  - type: list\n    name: Outside\n";
      const tail = "custom: kept # untouched\n";
      await page.evaluate(({ path, before }) => window.pkmSpike.store.put(path, new TextEncoder().encode(before)), { path, before: before + tail });
      await page.getByRole("button", { name: "Create", exact: true }).click();
      await page.getByRole("tab", { name: "Task cards", selected: true }).waitFor();
      await page.locator(".bv-cards").first().waitFor();
      const saved = await text(page, path);
      assert.ok(saved.startsWith(before));
      assert.ok(saved.endsWith(tail));
      await shot(page, label + "-created");
    }
    assert.deepEqual(errors, []);
    console.log("PASS", label, template ? "Save template" : "New view");
  } finally {
    await context.close();
  }
}

const saveTemplate = (...args) => objectButtons(...args, true);
const newView = (...args) => objectButtons(...args, false);
const browser = await chromium.launch(process.env.PKM_BROWSER_EXECUTABLE ? { executablePath: process.env.PKM_BROWSER_EXECUTABLE } : {});
const failures = [];
try {
  for (const kind of stores) {
    for (const viewport of viewports) {
      for (const theme of themes) {
        const runs = args.includes("--buttons-only") ? [saveTemplate, newView] : [objectNotebook, folderNotebook, saveTemplate, newView];
        for (const run of runs) {
          try { await run(browser, kind, viewport, theme); }
          catch (error) {
            failures.push(`${kind}-${viewport.name}-${theme} ${run.name}: ${error.message}`);
            console.error(`FAIL ${kind}-${viewport.name}-${theme} ${run.name}: ${error.stack ?? error.message}`);
          }
        }
      }
    }
  }
} finally {
  await browser.close();
  server.close();
}
console.log(`screenshots: ${shots}`);
if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log("web object shell probe: OK");
