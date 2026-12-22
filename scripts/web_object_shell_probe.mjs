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
//   node scripts/web_object_shell_probe.mjs [--only=opfs|indexeddb] [--phone-only|--desktop-only]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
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

const today = (() => {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
})();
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
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}/?store=${kind}`);
  await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
  await page.evaluate(async ({ files, objects, day }) => {
    const encoder = new TextEncoder();
    const plan = objects ? await window.pkmSpike.core.seedPlan(day, true, true) : [];
    for (const file of [...plan, ...files]) await window.pkmSpike.store.put(file.path, encoder.encode(file.source));
  }, { files: files.extra, objects: files.objects, day: today });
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
  for (let step = 0; step < 3 && !(await page.locator("nav.phone-dock").isVisible()); step += 1) {
    await page.locator(".phone-shell").getByRole("button", { name: "Back" }).first().click();
  }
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

async function openSettingsObjects(page, phone) {
  if (phone) {
    await showObjects(page, phone);
    await page.locator(".phone-home").getByRole("button", { name: "Settings" }).click();
  } else {
    await page.getByRole("button", { name: "Settings" }).first().click();
  }
  // A region beside the workspace on desktop, a full-screen dialog on the phone.
  const settings = page.getByRole(phone ? "dialog" : "region", { name: "Settings" });
  await settings.getByRole("button", { name: "Objects", exact: true }).click();
  const editor = settings.getByRole("region", { name: "Properties of a type" });
  await editor.waitFor();
  return { settings, editor };
}

async function closeSettings(page) {
  await page.getByRole("button", { name: "Close settings" }).first().click();
}

async function openInbox(page, phone) {
  if (phone) {
    await toList(page);
    await page.locator("nav.phone-dock").getByRole("button", { name: /^Inbox/ }).click();
  }
  else await page.locator(".sidebar-shortcuts .inbox-open").click();
  const inbox = page.locator("section.object-inbox");
  await inbox.waitFor();
  return inbox;
}

async function capture(page, inbox, body) {
  await inbox.getByRole("button", { name: "Capture", exact: true }).click();
  await inbox.locator(".inbox-capture textarea").fill(body);
  await inbox.getByRole("button", { name: "Save to inbox" }).click();
  const title = body.split("\n")[0];
  const row = inbox.locator(`ul[aria-label="To process"] li[data-path="Inbox/${title}.md"]`);
  await row.waitFor();
  return { row, path: `Inbox/${title}.md` };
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
    assert.equal(await page.locator('nav[aria-label="Tags"]').count(), 0, `${label}: no tag tree`);
    const rows = await nav.locator("[data-object-row]").evaluateAll((items) => items.map((item) => item.dataset.objectRow));
    for (const row of ["type:Note", "type:Task", "type:Person", "tables", "drawings", "canvases", "views", "files"]) {
      assert.ok(rows.includes(row), `${label}: Objects lists ${row} (${rows.join(", ")})`);
    }
    assert.ok(!rows.includes("type:File"), `${label}: the File type is the Files row`);
    const taskPaths = () => list(page).then((paths) => paths.filter((path) => /^Tasks\/[^/]+\.md$/.test(path)));
    assert.equal(await nav.locator('[data-object-row="type:Task"] .count').textContent(), String((await taskPaths()).length));
    assert.ok(!(await nav.textContent()).includes("Templates"), `${label}: no Templates folder`);
    if (phone) assert.equal(await page.locator("nav.phone-dock").getByRole("button", { name: "Explorer" }).count(), 0);
    await shot(page, `${label}-1-objects`);

    // A type row opens its view; on the phone Back returns to the type list.
    await nav.locator('[data-object-row="type:Task"]').click();
    await page.locator("table.base-grid tbody tr[data-path]").first().waitFor();
    await shot(page, `${label}-2-task-view`);
    if (phone) {
      await page.locator(".phone-doc .phone-pill").getByRole("button", { name: "Back" }).click();
      await page.getByRole("navigation", { name: "Objects" }).locator('[data-object-row="type:Task"]').waitFor();
    }
    // A file kind lists its files in the panel, with a way back.
    await showObjects(page, phone);
    await page.getByRole("navigation", { name: "Objects" }).locator('[data-object-row="views"]').click();
    await page.getByRole("navigation", { name: "Objects" }).locator('button[data-open-path="Views/Tasks.base"]').waitFor();
    await page.getByRole("navigation", { name: "Objects" }).getByRole("button", { name: "All objects" }).click();

    // 2. New is always "New <type>": create a Task.
    const before = new Set(await taskPaths());
    const newButton = phone ? page.locator(".phone-shell button.fab") : page.locator(".side button.new-obj-arrow").first();
    await newButton.click();
    const menu = page.getByRole("menu", { name: "Object types" });
    const entries = await menu.getByRole("menuitem").allTextContents();
    assert.ok(entries.length > 3 && entries.every((entry) => /^New /.test(entry)), `${label}: typed entries only (${entries.join(", ")})`);
    assert.ok(!entries.includes("New note") && !entries.some((entry) => /folder/i.test(entry)), `${label}: no untyped note or folder`);
    assert.ok(entries.includes("New table") && entries.includes("New drawing") && entries.includes("New canvas"));
    await shot(page, `${label}-3-new-menu`);
    await menu.locator('[data-new-entry="Task"]').click();
    const created = await until("a new Task", async () => (await taskPaths()).find((path) => !before.has(path)));
    assert.match(await text(page, created), /^---\ntype: Task\n/);
    await page.locator(`.note-header[data-path="${created}"]`).waitFor();
    await shot(page, `${label}-4-new-task`);
    // The properties card edits values; keys are added only in Settings.
    if (!phone) assert.equal(await page.locator(".add-prop").count(), 0, `${label}: no Add property on an object`);

    // 3. Settings -> Objects: add a property to every Task and the template.
    const tasks = await taskPaths();
    const originals = new Map();
    for (const path of [...tasks, "Templates/Task.md"]) originals.set(path, await text(page, path));
    const { editor } = await openSettingsObjects(page, phone);
    await editor.getByLabel("Type", { exact: true }).selectOption("Task");
    await editor.getByLabel("New property name").fill("estimate");
    await editor.getByLabel("New property kind").selectOption("number");
    await editor.getByRole("button", { name: "Add property" }).click();
    const dialog = page.getByRole("dialog", { name: "Add a property to Task" });
    const sentence = await dialog.locator("[data-schema-sentence]").textContent();
    assert.equal(sentence, `Adds estimate to ${tasks.length} Tasks and the Task template.`, `${label}: count shown`);
    await shot(page, `${label}-5-schema-preview`);
    await dialog.locator("[data-schema-apply]").click();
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
    await editor.getByText("Undone. Every note is as it was before.").waitFor();
    for (const [path, earlier] of originals) assert.equal(await text(page, path), earlier, `${label}: Undo restored ${path}`);
    await shot(page, `${label}-7-schema-undone`);
    await closeSettings(page);

    // 4. Inbox: Convert to Person with a mapping, Append to, Mark processed.
    const inbox = await openInbox(page, phone);
    const grace = await capture(page, inbox, "Grace Hopper\nMet at the compiler conference.");
    const graceBefore = await text(page, grace.path);
    assert.match(graceBefore, /type: Inbox item\nprocessed: false\n/);
    await grace.row.locator("[data-inbox-convert]").click();
    const convert = page.getByRole("dialog", { name: "Convert Grace Hopper" });
    await convert.locator("[data-mapping-type]").selectOption("Person");
    await convert.getByLabel("Where title goes").selectOption("organization");
    await shot(page, `${label}-8-convert-mapping`);
    await convert.locator("[data-mapping-confirm]").click();
    await inbox.getByText("Converted Grace Hopper to a Person.").waitFor();
    const person = await until("the new Person", async () => (await list(page)).find((path) => path === "People/Grace Hopper.md"));
    const personText = await text(page, person);
    assert.match(personText, /type: Person\n/);
    assert.match(personText, /organization: Grace Hopper\n/);
    assert.match(personText, /Met at the compiler conference\.\n$/);
    const graceAfter = await text(page, grace.path);
    assert.match(graceAfter, /processed: true\n/);
    assert.match(graceAfter, /processed_to: "?\[\[People\/Grace Hopper\]\]"?\n/);
    assert.equal(graceAfter.split("---").slice(2).join("---"), graceBefore.split("---").slice(2).join("---"), `${label}: the item's text stays`);
    await inbox.locator("details.inbox-processed summary").click();
    await inbox.locator('details.inbox-processed [data-processed-to="People/Grace Hopper"]').waitFor();
    await shot(page, `${label}-9-converted`);

    const follow = await capture(page, inbox, "Follow up\nCall the vendor about Atlas.");
    const atlasBefore = await text(page, "Projects/Atlas.md");
    await follow.row.locator("[data-inbox-append]").click();
    const picker = page.getByRole("dialog", { name: "Append to…" });
    await picker.getByRole("searchbox").fill("Atlas");
    await picker.locator('[data-pick-path="Projects/Atlas.md"]').click();
    await inbox.getByText("Added Follow up to Atlas.").waitFor();
    const atlasAfter = await text(page, "Projects/Atlas.md");
    assert.ok(atlasAfter.startsWith(atlasBefore), `${label}: Atlas kept its bytes`);
    assert.equal(atlasAfter.slice(atlasBefore.length), `\n## ${today}\n\nFollow up\nCall the vendor about Atlas.\n`);
    assert.match(await text(page, follow.path), /processed_to: "?\[\[Projects\/Atlas\]\]"?\n/);
    await shot(page, `${label}-10-appended`);
    // Undo the append: both files return to their exact bytes.
    const followBefore = await text(page, follow.path);
    void followBefore;
    await inbox.locator("[data-inbox-undo]").click();
    await inbox.getByText("Undone.").waitFor();
    assert.equal(await text(page, "Projects/Atlas.md"), atlasBefore, `${label}: Undo append restored Atlas`);
    assert.match(await text(page, follow.path), /processed: false\n/);

    const later = await capture(page, inbox, "Read later");
    const laterBefore = await text(page, later.path);
    await later.row.locator("[data-inbox-processed]").click();
    await inbox.getByText("Marked Read later as processed.").waitFor();
    assert.match(await text(page, later.path), /processed: true\n/);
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
      assert.equal(await option.locator("[data-object-type]").textContent(), "Task", `${label}: switcher shows the type`);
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
      await change.locator("[data-mapping-confirm]").click();
      await change.locator("[data-mapping-preview]").waitFor();
      assert.match(await change.locator("[data-mapping-preview]").textContent(), /^It becomes a Project\. /);
      await shot(page, `${label}-12-change-type`);
      await change.locator("[data-mapping-confirm]").click();
      const moved = "Projects/Byte check.md";
      await until("the moved note", async () => (await list(page)).includes(moved));
      const movedText = await text(page, moved);
      assert.match(movedText, /^\uFEFF---\r\ntype: Project\r\n/);
      assert.ok(movedText.endsWith("---\r\n# Byte check\r\n\r\nCafé — keep these bytes.\r\n"), `${label}: body bytes kept`);
      await page.locator("[data-type-undo]").click();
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
    await page.locator("table.base-grid").first().waitFor();
    await modes.getByRole("button", { name: "Files" }).click().catch(() => undefined);
    assert.deepEqual(errors, [], `${label}: no page errors`);
    console.log(`PASS ${label}: Explorer kept, Databases lists every .base once`);
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch(process.env.PKM_BROWSER_EXECUTABLE ? { executablePath: process.env.PKM_BROWSER_EXECUTABLE } : {});
const failures = [];
try {
  for (const kind of stores) {
    for (const viewport of viewports) {
      for (const theme of themes) {
        for (const run of [objectNotebook, folderNotebook]) {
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
