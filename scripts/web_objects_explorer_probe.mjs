// Objects, Explorer and Inbox as a person uses them, in the built web app
// (apps/web/dist), at 1440x900 and 412x915, in light and dark:
//   - several files are picked with Ctrl, Shift and Ctrl+A (a hold and taps on
//     a phone), moved or trashed together, and one Undo brings all of it back;
//   - a move puts nothing into Recent;
//   - "More" of an Inbox item opens a menu;
//   - the New pill has no arrow, and its menu's shadow is not cut off;
//   - the object list is reordered by drag, keys and its menu, and keeps the
//     order; tables, canvases and the like have the menu and the look of a type;
//   - "@" shows the icon of each object and finds canvases and artifacts;
//   - ready-made types are added in one click, with views from their properties;
//   - a gallery shows pictures, a PDF and the first words of a note;
//   - the text under a task is shown and edited.
// Screenshots go to SHOTS (or a temporary folder).
//
//   node scripts/web_objects_explorer_probe.mjs [--phone-only|--desktop-only] [--theme=light|dark]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { exampleNotebook } from "./example_notes.mjs";
import { openCreate, openPhoneSettings, openScreen } from "./web_phone.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "apps/web/dist");
const require = createRequire(join(root, "apps/web/package.json"));
const { chromium } = require("playwright");
const args = process.argv.slice(2);
const viewports = [
  ...(args.includes("--phone-only") ? [] : [{ name: "desktop", width: 1440, height: 900, phone: false }]),
  ...(args.includes("--desktop-only") ? [] : [{ name: "phone", width: 412, height: 915, phone: true }]),
];
const wantedTheme = args.find((arg) => arg.startsWith("--theme="))?.slice(8);
const themes = wantedTheme ? [wantedTheme] : ["light", "dark"];
const shots = process.env.SHOTS ?? await mkdtemp(join(tmpdir(), "objects-explorer-"));
await mkdir(shots, { recursive: true });

const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".json": "application/json" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

/** A one-page PDF with a line of text and a coloured bar. */
function pdf() {
  const content = "0.1 0.4 0.6 rg 0 700 612 92 re f BT /F1 48 Tf 60 560 Td 0 g (Garden manual) Tj ET";
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${content.length}>>stream\n${content}\nendstream`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  let out = "%PDF-1.4\n";
  const at = objects.map((object, index) => { const offset = out.length; out += `${index + 1} 0 obj${object}endobj\n`; return offset; });
  const start = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${start}\n%%EOF`;
  return out;
}
const picture = (color, word) => `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="${color}"/><text x="320" y="220" font-size="64" text-anchor="middle" fill="white" font-family="sans-serif">${word}</text></svg>`;

const FOLDER_FILES = [
  { path: "Home.md", source: "# Home\n\nStart here. See [[Alpha]].\n" },
  { path: "Work/Alpha.md", source: "# Alpha\r\n\r\nLinks to [[Beta]].\r\n" },
  { path: "Work/Beta.md", source: "# Beta\n" },
  { path: "Work/Gamma.md", source: "# Gamma\n" },
  { path: "Work/Costs.csv", source: "Name,Price\nPaint,12\n" },
  { path: "Archive/Old.md", source: "# Old\n" },
  { path: "Trips/Rome.md", source: "# Rome\n" },
];
const OBJECT_FILES = [
  { path: "Files/cover-dune.svg", source: picture("#b4572b", "Dune") },
  { path: "Files/Garden map.canvas", source: JSON.stringify({ nodes: [{ id: "a", type: "text", text: "Beds", x: 0, y: 0, width: 200, height: 80 }, { id: "b", type: "text", text: "Pond", x: 260, y: 120, width: 200, height: 80 }], edges: [{ id: "e", fromNode: "a", toNode: "b" }] }) },
  { path: "Files/Step counter.artifact.html", source: "<!doctype html><title>Step counter</title><button>1</button>" },
  { path: "Files/Seeds.csv", source: "Name,Bags\nPeas,3\n" },
  { path: "Files/Garden manual.pdf", source: pdf() },
  { path: "Files/Manual.md", source: "---\ntype: File\nfile: \"[[Garden manual.pdf]]\"\n---\n# Manual\n" },
  { path: "Books/Dune.md", source: "---\ntype: Book\ncover: \"[[cover-dune.svg]]\"\nauthor:\nstatus: Reading\nrating: 5\nfinished: 2026-12-20\n---\n# Dune\n\nA desert planet.\n" },
  { path: "Books/Garden book.md", source: "---\ntype: Book\ncover: \"[[Garden manual.pdf]]\"\nauthor:\nstatus: To read\nrating:\nfinished:\n---\n# Garden book\n" },
  { path: "Books/Plain words.md", source: "---\ntype: Book\ncover:\nauthor:\nstatus: To read\nrating:\nfinished:\n---\n# Plain words\n\nNobody drew a cover for this one, so its card shows how it begins: with a quiet morning, a cup of tea and a letter that was not meant to be opened.\n" },
  { path: "Notes/Boat.md", source: "---\ntype: Note\nstatus: active\ntags: []\n---\n# Boat\n\n- [ ] Sand the hull #task\n    Use grain 120, then 240.\n    - buy paper\n- [ ] Paint the deck #task\n" },
];

const list = (page) => page.evaluate(() => window.pkmSpike.store.list());
const text = (page, path) => page.evaluate(async (at) => {
  const bytes = await window.pkmSpike.store.readBytes(at);
  return bytes === null ? null : new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
}, path);
async function until(what, check, timeout = 12_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 80));
  }
}

async function open(browser, viewport, theme, files) {
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, colorScheme: theme,
    hasTouch: viewport.phone, isMobile: viewport.phone, deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}/?store=indexeddb`);
  await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
  await page.evaluate(async (plan) => {
    const encoder = new TextEncoder();
    for (const file of plan) await window.pkmSpike.store.put(file.path, encoder.encode(file.source));
  }, files === "objects" ? [...await exampleNotebook(page, today), ...OBJECT_FILES] : FOLDER_FILES);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
  return { context, page, errors };
}

let label = "";
const shot = async (page, name) => { await page.waitForTimeout(250); await page.screenshot({ path: join(shots, `${label}-${name}.png`) }); };
const failures = [];
async function check(name, run, page) {
  try { await run(); console.log(`ok   ${label}: ${name}`); }
  catch (error) {
    failures.push(`${label}: ${name}`);
    console.error(`FAIL ${label}: ${name}\n     ${String(error?.message ?? error).split("\n").slice(0, 6).join("\n     ")}`);
    await page.screenshot({ path: join(shots, `${label}-FAIL-${name.replace(/\W+/g, "-").slice(0, 40)}.png`) }).catch(() => {});
    await page.keyboard.press("Escape").catch(() => {});
  }
}

const row = (page, path) => page.locator(`[data-explorer-note="${path}"], [data-explorer-folder="${path}"]`);
const pickedPaths = (page) => page.locator("[data-picked]").evaluateAll((rows) => rows.map((item) => item.dataset.explorerNote ?? item.dataset.explorerFolder));
const recentPaths = (page) => page.locator('[data-side-section="recent"] [data-open-path]').evaluateAll((rows) => rows.map((item) => item.dataset.openPath));

async function hold(page, target) {
  // A folder that was just opened still slides its rows down.
  let box = await target.boundingBox();
  await until("the row to stand still", async () => { const before = box; await page.waitForTimeout(120); box = await target.boundingBox(); return before.y === box.y; });
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const client = await page.context().newCDPSession(page);
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await page.waitForTimeout(600);
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function dragTo(page, from, to) {
  await page.evaluate(({ from, to }) => {
    const [source, target] = [document.querySelector(from), document.querySelector(to)];
    if (!source || !target) throw new Error(`no row to drag: ${from} -> ${to}`);
    const data = new DataTransfer();
    const fire = (node, type) => node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
    fire(source, "dragstart");
    window.dropSoon = () => { fire(target, "dragenter"); fire(target, "dragover"); fire(target, "drop"); fire(source, "dragend"); };
  }, { from, to });
  await page.waitForTimeout(60);
  await page.evaluate(() => window.dropSoon());
}

async function explorer(browser, viewport, theme) {
  const { context, page, errors } = await open(browser, viewport, theme, "folder");
  const { phone } = viewport;
  try {
    if (phone) await openScreen(page, "Explorer");
    await row(page, "Work").click();
    await row(page, "Work/Alpha.md").waitFor();
    const before = Object.fromEntries(await Promise.all(FOLDER_FILES.map(async ({ path }) => [path, await text(page, path)])));
    const unchanged = async () => {
      for (const [path, source] of Object.entries(before)) assert.equal(await text(page, path), source, `${path} is as it was, byte for byte`);
    };
    const gone = (...paths) => until(`${paths} to leave`, async () => { const all = await list(page); return paths.every((path) => !all.includes(path)); });

    if (!phone) {
      await check("Ctrl, Shift and Ctrl+A pick rows and open nothing", async () => {
        await row(page, "Work/Alpha.md").click();
        await until("Alpha to open", async () => (await recentPaths(page)).includes("Work/Alpha.md"));
        await row(page, "Work/Gamma.md").click({ modifiers: ["Control"] });
        assert.deepEqual(await pickedPaths(page), ["Work/Alpha.md", "Work/Gamma.md"]);
        await row(page, "Work/Alpha.md").click();
        assert.deepEqual(await pickedPaths(page), [], "a plain click picks nothing");
        await row(page, "Work/Costs.csv").click({ modifiers: ["Shift"] });
        assert.deepEqual((await pickedPaths(page)).sort(), ["Work/Alpha.md", "Work/Beta.md", "Work/Costs.csv"]);
        assert.ok(!(await recentPaths(page)).includes("Work/Costs.csv"), "nothing was opened");
        await shot(page, "explorer-picked");
        await page.keyboard.press("Control+a");
        assert.equal((await pickedPaths(page)).length, await page.locator("[data-explorer-note], [data-explorer-folder]").count());
        await page.keyboard.press("Escape");
        assert.deepEqual(await pickedPaths(page), []);
      }, page);

      await check("Ctrl+Enter opens a selected note beside, and the note in the editor stays", async () => {
        const main = () => page.evaluate(() => document.querySelector(".doc .note-header")?.dataset.path);
        await row(page, "Work/Alpha.md").click();
        await until("Alpha in the editor", async () => await main() === "Work/Alpha.md");
        await row(page, "Work/Gamma.md").click({ modifiers: ["Control"] });
        await row(page, "Work/Gamma.md").press("Control+Enter");
        await page.locator('.beside-editor h3[title="Work/Gamma.md"]').waitFor();
        await page.waitForTimeout(500);
        assert.equal(await main(), "Work/Alpha.md");
        await page.locator(".beside-head button[aria-label='Close second editor']").click();
        await page.locator(".beside-editor").waitFor({ state: "detached" });
        await row(page, "Work/Alpha.md").click();
        assert.deepEqual(await pickedPaths(page), []);
      }, page);

      await check("several files dragged into a folder move together, stay out of Recent, and one Undo brings them back", async () => {
        const recent = await recentPaths(page);
        await row(page, "Work/Beta.md").click({ modifiers: ["Control"] });
        await row(page, "Work/Gamma.md").click({ modifiers: ["Control"] });
        await row(page, "Work/Costs.csv").click({ modifiers: ["Control"] });
        await dragTo(page, '[data-explorer-note="Work/Beta.md"]', '[data-explorer-folder="Archive"]');
        await until("the files in Archive", async () => { const all = await list(page); return ["Beta.md", "Gamma.md", "Costs.csv"].every((name) => all.includes(`Archive/${name}`)); });
        const undo = page.locator("[data-explorer-undo]");
        await undo.waitFor();
        assert.match(await undo.textContent(), /Undo move of \d items/);
        assert.deepEqual((await recentPaths(page)).filter((path) => !recent.includes(path.replace("Archive/", "Work/"))), [], "a move opens nothing");
        await shot(page, "explorer-moved");
        await undo.click();
        await gone("Archive/Beta.md", "Archive/Gamma.md", "Archive/Costs.csv");
        await until("the Undo to be over", async () => !(await undo.count()));
        await unchanged();
      }, page);

      await check("moving a folder leaves Recent as it was", async () => {
        const recent = await recentPaths(page);
        await dragTo(page, '[data-explorer-folder="Trips"]', '[data-explorer-folder="Archive"]');
        await until("the folder in Archive", async () => (await list(page)).includes("Archive/Trips/Rome.md"));
        await page.waitForTimeout(300);
        assert.deepEqual(await recentPaths(page), recent);
        await page.locator("[data-explorer-undo]").click();
        await until("the folder back", async () => (await list(page)).includes("Trips/Rome.md"));
        await until("the Undo to be over", async () => !(await page.locator("[data-explorer-undo]").count()));
      }, page);

      await check("a folder and files go to the Trash together after a question, and one Undo restores them", async () => {
        await row(page, "Trips").click({ modifiers: ["Control"] });
        await row(page, "Work/Beta.md").click({ modifiers: ["Control"] });
        await row(page, "Work/Beta.md").click({ button: "right" });
        await shot(page, "explorer-picked-menu");
        await page.locator('[data-explorer-command="groupDelete"]').click();
        const question = page.locator("[data-folder-confirm]");
        await question.waitFor();
        await shot(page, "explorer-trash-question");
        await question.locator("[data-folder-confirm-apply]").click();
        await gone("Trips/Rome.md", "Work/Beta.md");
        await page.locator("[data-explorer-undo]").click();
        await until("both back", async () => { const all = await list(page); return all.includes("Trips/Rome.md") && all.includes("Work/Beta.md"); });
        await until("the Undo to be over", async () => !(await page.locator("[data-explorer-undo]").count()));
        await unchanged();
      }, page);

      await check("the keyboard picks a range and Move to… moves it", async () => {
        await row(page, "Work/Alpha.md").focus();
        await page.keyboard.press("Shift+ArrowDown");
        assert.equal((await pickedPaths(page)).length, 2);
        await page.locator(".picked-bar").getByRole("button", { name: "Move to…" }).click();
        const dialog = page.locator("dialog[open]", { has: page.locator(".move-to-list") });
        await dialog.waitFor();
        await shot(page, "explorer-move-to");
        await dialog.locator('[data-folder="Archive"]').click();
        await gone("Work/Alpha.md");
        await page.locator("[data-explorer-undo]").click();
        await until("Alpha back", async () => (await list(page)).includes("Work/Alpha.md"));
        await until("the Undo to be over", async () => !(await page.locator("[data-explorer-undo]").count()));
        await unchanged();
      }, page);

      await check("one file in the way stops the whole move", async () => {
        await page.evaluate(() => window.pkmSpike.store.put("Archive/Gamma.md", new TextEncoder().encode("# Another\n")));
        await row(page, "Work/Beta.md").click({ modifiers: ["Control"] });
        if (!(await pickedPaths(page)).includes("Work/Gamma.md")) await row(page, "Work/Gamma.md").click({ modifiers: ["Control"] });
        await dragTo(page, '[data-explorer-note="Work/Gamma.md"]', '[data-explorer-folder="Archive"]');
        await page.getByText("so nothing was moved").first().waitFor();
        await unchanged();
        assert.equal(await text(page, "Archive/Gamma.md"), "# Another\n");
      }, page);
    } else {
      await check("a hold and taps pick files, the bar moves them, and one Undo brings them back", async () => {
        await hold(page, row(page, "Work/Beta.md"));
        await page.getByRole("menuitem", { name: "Select" }).or(page.locator('[data-menu-command="select"]')).or(page.getByRole("button", { name: "Select", exact: true })).first().click();
        await page.locator(".picked-bar").waitFor();
        await row(page, "Work/Gamma.md").click();
        await until("both to be picked", async () => (await pickedPaths(page)).join() === "Work/Beta.md,Work/Gamma.md");
        await shot(page, "explorer-picked");
        await page.locator(".picked-bar").getByRole("button", { name: "Move to…" }).click();
        await page.locator('.move-to-list [data-folder="Archive"]').waitFor();
        await shot(page, "explorer-move-to");
        await page.locator('.move-to-list [data-folder="Archive"]').click();
        await gone("Work/Beta.md", "Work/Gamma.md");
        await page.locator("[data-explorer-undo]").click();
        await until("both back", async () => { const all = await list(page); return all.includes("Work/Beta.md") && all.includes("Work/Gamma.md"); });
        await until("the Undo to be over", async () => !(await page.locator("[data-explorer-undo]").count()));
        await unchanged();
      }, page);
    }
    assert.deepEqual(errors, [], "no page errors");
  } finally { await context.close(); }
}

async function objects(browser, viewport, theme) {
  const { context, page, errors } = await open(browser, viewport, theme, "objects");
  const { phone } = viewport;
  const panel = page.locator("[data-objects-panel]");
  const showObjects = async () => { if (phone) await openScreen(page, "Objects"); await panel.locator('[data-object-row="type:Book"]').waitFor(); };
  const order = () => panel.locator('[data-object-place]').evaluateAll((rows) => rows.map((item) => item.dataset.objectRow));
  const closeSettings = () => page.getByRole("button", { name: "Close settings" }).first().click();
  try {
    // The dock learns what kind of vault this is a moment after it is drawn.
    const ready = () => phone ? page.locator("nav.phone-dock").getByRole("button", { name: /^Objects/ }).waitFor() : panel.waitFor();
    await ready();
    await showObjects();
    await check("the New pill has no arrow, and its menu keeps its whole shadow", async () => {
      if (phone) { const menu = await openCreate(page); await shot(page, "new-menu"); await page.keyboard.press("Escape"); await menu.waitFor({ state: "detached" }).catch(() => {}); return; }
      const pill = page.locator(".create-row .new-obj, .new-object-row .new-obj").first();
      assert.equal(await pill.locator("svg").count(), 1, "only the plus");
      await pill.click();
      const menu = page.locator(".new-object-menu");
      await menu.waitFor();
      await shot(page, "new-menu");
      const cut = await menu.evaluate((node) => {
        const box = node.getBoundingClientRect();
        for (let at = node.parentElement; at; at = at.parentElement) {
          const style = getComputedStyle(at);
          if (!/auto|scroll|hidden|clip/.test(`${style.overflowX} ${style.overflowY}`)) continue;
          const room = at.getBoundingClientRect();
          if (room.left > box.left - 8 || room.right < box.right + 8) return `${at.className}`;
        }
        const panel = node.closest(".side").getBoundingClientRect();
        if (box.right > panel.right || box.left < panel.left) return "the panel it stands in";
        return Number(getComputedStyle(document.querySelector(".create-row .new-obj")).zIndex) > Number(getComputedStyle(node).zIndex) ? "" : "the pill lies under the shadow";
      });
      assert.equal(cut, "", "the menu stays in its panel, and nothing cuts its shadow");
      await page.keyboard.press("Escape");
    }, page);

    await check("the object list is reordered and keeps its order", async () => {
      const start = await order();
      assert.ok(start.includes("tables") && start.includes("type:Book"), start.join());
      if (!phone) {
        await dragTo(page, '.object-item:has([data-object-row="tables"])', `.object-item:has([data-object-row="${start[0]}"])`);
        await until("Tables first", async () => (await order())[0] === "tables");
        await panel.locator('[data-object-row="tables"]').focus();
        await page.keyboard.press("Alt+ArrowDown");
        await until("Tables second", async () => (await order())[1] === "tables");
        // Saved too: the last move ends where the first one did, and must not be taken for it.
        await until("Tables second in the vault", async () => JSON.parse(await text(page, ".frostflake/objects.json") ?? "{}").order?.[1] === "tables");
        assert.equal(await page.evaluate(() => document.activeElement?.dataset.objectRow), "tables", "the moved row keeps the focus");
        await page.keyboard.press("Alt+ArrowUp");
        await until("Tables first again", async () => (await order())[0] === "tables");
      } else {
        await panel.locator(`[data-object-row="${start[1]}"]`).click({ button: "right" });
        await shot(page, "object-menu");
        await page.getByText("Move up", { exact: true }).click();
        await until("the second row first", async () => (await order())[0] === start[1]);
      }
      const now = await order();
      const saved = async () => (JSON.parse(await text(page, ".frostflake/objects.json") ?? "{}").order ?? []).filter((id) => now.includes(id)).join();
      await until("the order in the vault", async () => (await saved()) === now.join());
      await page.reload();
      await ready();
      await showObjects();
      let after = [];
      await until("the order after a reload", async () => { after = await order(); return after.join() === now.join(); })
        .catch((error) => { throw new Error(`${error.message}: ${after.join()} instead of ${now.join()}`); });
      await shot(page, "object-order");
    }, page);

    await check("canvases have the menu of a type, and an icon and a colour in Settings", async () => {
      const commands = async (id) => {
        await panel.locator(`[data-object-row="${id}"]`).click({ button: "right" });
        const names = await page.locator(phone ? ".phone-sheet button" : ".app-context-menu [data-menu-command]").evaluateAll((items) => items.map((item) => item.textContent.replace(/Alt\+.|New .*|Settings of .*/g, (found) => found.split(" ")[0]).trim()));
        if (!phone && id === "canvases") await shot(page, "canvases-menu");
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
        return names;
      };
      const [book, canvases] = [await commands("type:Book"), await commands("canvases")];
      for (const name of ["Open", "New", "Settings"]) assert.ok(book.some((item) => item.startsWith(name)) && canvases.some((item) => item.startsWith(name)), `${name}: ${book} | ${canvases}`);
      await showObjects();
      await panel.locator('[data-object-row="canvases"]').click({ button: "right" });
      await page.getByText("Settings of Canvases").click();
      const look = page.locator('[data-kind-panel="canvases"]');
      await look.waitFor();
      await look.getByRole("button", { name: "Icon and colour" }).click();
      await shot(page, "kind-look");
      await page.locator('.type-colors [data-type-color="rose"]').click();
      await look.locator('.type-icon[data-type-color="rose"]').waitFor();
      await look.getByRole("button", { name: "Icon and colour" }).click();
      await page.locator('.type-icons button[aria-label="star"]').click();
      await until("the look in the vault", async () => { const { looks } = JSON.parse(await text(page, ".frostflake/objects.json")); return looks?.canvases?.color === "rose" && looks.canvases.icon === "star"; });
      await page.locator(".type-back").click();
      await shot(page, "settings-types");
    }, page);

    await check("a ready-made type is added in one click, with a gallery, a board and a calendar", async () => {
      const paths = await list(page);
      if (!(await page.locator("[data-add-ready]").count())) {
        if (phone) await openPhoneSettings(page); else await page.getByRole("button", { name: "Settings" }).first().click();
        await page.getByRole("button", { name: "Objects", exact: true }).last().click();
      }
      await page.locator("[data-add-ready]").click();
      const movie = page.locator('[data-ready-type="Movie"]');
      await movie.waitFor();
      await shot(page, "ready-types");
      await movie.getByRole("button", { name: "Add Movie" }).click();
      await movie.getByText("Added", { exact: true }).waitFor();
      const base = await until("the Movies view", () => text(page, "Views/Movies.base"));
      assert.deepEqual([...base.matchAll(/^ {4}name: (.+)$/gm)].map((match) => match[1]), ["Gallery", "All movies", "By status", "Calendar"]);
      const template = await text(page, "Templates/Movie.md");
      assert.match(template, /poster:/);
      assert.deepEqual((await list(page)).filter((path) => !paths.includes(path) && !/Movie|\.obsidian|\.frostflake/.test(path)), [], "nothing else was made");
      await page.locator("dialog[open]").getByRole("button", { name: "Done" }).first().click();
      await closeSettings();
    }, page);

    await check("a gallery shows a picture, a PDF page and the first words of a note", async () => {
      await showObjects();
      await panel.locator('[data-object-row="type:Book"]').click();
      const card = (name) => page.locator(`.bv-gallery .bv-card[data-path="Books/${name}.md"]`);
      await card("Dune").locator("img.bv-cover").waitFor();
      await card("Garden book").locator("canvas[data-pdf-cover]").waitFor();
      await card("Plain words").locator(".bv-page", { hasText: "Nobody drew a cover" }).waitFor();
      await shot(page, "gallery-books");
      await showObjects();
      await panel.locator('[data-object-row="files"]').click();
      await page.locator(".bv-card").first().waitFor();
      await shot(page, "gallery-files");
    }, page);

    await check("@ shows each object's own icon and links a canvas", async () => {
      const paths = await list(page);
      const canvas = paths.find((path) => path.endsWith(".canvas"));
      const artifact = paths.find((path) => path.endsWith(".artifact.html"));
      if (phone) { await page.goBack(); await showObjects(); }
      await panel.locator('[data-object-row="type:Note"]').click();
      await page.locator('[data-note-path="Notes/Boat.md"]').first().click();
      const editor = page.locator(".ProseMirror").first();
      await editor.waitFor();
      await editor.locator("h1, p, li").last().click();
      await page.keyboard.press("Control+End");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await page.keyboard.type("@gar");
      const menu = page.locator('.slash-menu[data-slash-kind="mentions"]');
      await menu.locator(`[data-slash-id="${canvas}"]`).waitFor();
      assert.equal(await menu.locator(`[data-slash-id="${canvas}"] [data-type-color="rose"]`).count(), 1, "the look that was just chosen");
      assert.equal(await menu.locator('[data-slash-id="Books/Garden book.md"] [data-type-color="amber"]').count(), 1, "a book has the book's colour");
      await shot(page, "mentions");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Backspace");
      await page.keyboard.type("count");
      await menu.locator(`[data-slash-id="${artifact}"]`).waitFor();
      for (let step = 0; step < 5; step += 1) await page.keyboard.press("Backspace");
      await page.keyboard.type("map");
      await page.keyboard.press("Enter");
      await until("the link in the note", async () => (await text(page, "Notes/Boat.md")).includes(`[[${canvas.split("/").pop()}]]`));
    }, page);

    await check("the text under a task is shown and edited", async () => {
      if (phone) await openScreen(page, "Tasks"); else await page.locator(".sidebar-shortcuts").getByRole("button", { name: /^Tasks/ }).click();
      const task = page.locator(".trow, .tcard", { hasText: "Sand the hull" }).first();
      await task.waitFor();
      await task.locator(".tdetail", { hasText: "Use grain 120" }).waitFor();
      await shot(page, "task-detail");
      await task.locator(".tdetail").click();
      const field = page.locator(".task-form-detail textarea, textarea.task-form-detail").first();
      await field.waitFor();
      assert.equal(await field.inputValue(), "Use grain 120, then 240.\n- buy paper");
      await field.fill("Use grain 180.\n\n- buy paper\n- wear a mask");
      await shot(page, "task-dialog");
      await page.locator("dialog[open]").getByRole("button", { name: /^Save/ }).click();
      await until("the text in the note", async () => (await text(page, "Notes/Boat.md")).includes("- [ ] Sand the hull #task\n    Use grain 180.\n\n    - buy paper\n    - wear a mask\n- [ ] Paint the deck #task\n"));
    }, page);

    await check("More of an Inbox item opens a menu that does what it says", async () => {
      if (phone) await openScreen(page, "Inbox"); else await page.locator(".sidebar-shortcuts .inbox-open").click();
      const first = page.locator(".inbox-row[data-path]").first();
      await first.waitFor();
      const path = await first.getAttribute("data-path");
      await first.locator("[data-inbox-more]").click();
      const menu = page.locator(".pop-menu");
      await menu.waitFor();
      await shot(page, "inbox-more");
      for (const id of ["open", "task", "make", "append", "process", "archive", "trash"]) assert.equal(await menu.locator(`[data-menu-item="${id}"]`).count(), 1, id);
      const source = await text(page, path);
      await menu.locator('[data-menu-item="trash"]').click();
      await until("the capture to leave", async () => !(await list(page)).includes(path));
      await page.locator("[data-inbox-undo]").click();
      await until("the capture back", async () => (await text(page, path)) === source);
    }, page);
    assert.deepEqual(errors, [], "no page errors");
  } finally { await context.close(); }
}

const browser = await chromium.launch();
try {
  for (const viewport of viewports) for (const theme of themes) for (const [name, run] of [["folder", explorer], ["objects", objects]]) {
    label = `${viewport.name}-${theme}`;
    await run(browser, viewport, theme).catch((error) => { failures.push(`${label} ${name}`); console.error(`FAIL ${label} ${name}: ${error.message}`); });
  }
} finally {
  await browser.close();
  server.close();
}
console.log(`screenshots: ${shots}`);
if (failures.length) { console.error(`${failures.length} failed:\n${failures.join("\n")}`); process.exit(1); }
console.log("objects, Explorer and Inbox: all checks passed");
