// Everyday things in a folder vault: what New offers, names that are kept by a
// click elsewhere, a file dragged into a note, one toolbar over the daily
// column, properties under the title, one menu for a task, icons in every menu
// and the light of the fire on the Hearth page in both modes.
//
//   node scripts/web_everyday_probe.mjs [--dist apps/web/dist] [--shots DIR] [--only WORDS]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const option = (name) => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
const dist = resolve(option("--dist") ?? process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const shots = option("--shots") && resolve(option("--shots"));
const only = option("--only");
if (shots) await mkdir(shots, { recursive: true });
const { chromium } = createRequire(join(root, "apps/web/package.json"))("playwright");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch(process.env.PKM_BROWSER_EXECUTABLE ? { executablePath: process.env.PKM_BROWSER_EXECUTABLE } : {});
const today = new Date(), iso = (back) => { const d = new Date(today); d.setDate(d.getDate() - back); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-"); };
const seed = {
  "Garden plan.md": "---\nseason: spring\n---\n# Garden plan\n\nSow the beans in early May.\n\nWater it in the evening.\n\n- [ ] Buy seeds #task 📅 " + iso(-2) + "\n- [ ] Mend the gate #task\n",
  "Projects/Greenhouse.md": "# Greenhouse\n\nGlass and frames.\n",
  "plan.pdf.md": "# Plan\n",
  "bed.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#2b6276"/></svg>',
  ...Object.fromEntries([0, 1, 2].map((back) => [`Daily/${iso(back)}.md`, `Notes of day ${back}.\n`])),
};
const failures = [];
let passed = 0;
async function open(settings = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
  context.setDefaultTimeout(5000);
  await context.addInitScript((values) => { if (!localStorage.getItem("pkm-settings")) localStorage.setItem("pkm-settings", JSON.stringify(values)); }, { home: "quick", ...settings });
  const page = await context.newPage();
  page.on("pageerror", (error) => { failures.push(`page error: ${error.message}`); console.error(`FAIL page error: ${error.message}`); });
  await page.goto(`${origin}/?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
  await page.evaluate(async (files) => { for (const [path, text] of Object.entries(files)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text)); }, seed);
  await page.reload();
  await page.locator('[data-explorer-note="Garden plan.md"]').waitFor({ timeout: 30000 });
  return page;
}
async function check(name, run, settings) {
  if (only && !name.includes(only)) return;
  let page;
  try { page = await open(settings); await run(page); passed += 1; console.log(`PASS ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL ${name}: ${String(error.message ?? error).split("\n").slice(0, 6).join(" | ")}`); if (shots) await page?.screenshot({ path: join(shots, `FAIL-${failures.length}.png`) }).catch(() => {}); }
  finally { await page?.context().close(); }
}
const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), animations: "disabled" }); };
const openNote = async (page, path) => { await page.locator(`[data-explorer-note="${path}"]`).click(); await page.locator(".ProseMirror:visible").first().waitFor(); };
const files = (page) => page.evaluate(() => window.pkmSpike.store.list());
const read = (page, path) => page.evaluate(async (at) => new TextDecoder().decode((await window.pkmSpike.store.read(at)).bytes), path);
const until = async (get, what) => { let last; for (let n = 0; n < 60; n++) { last = await get(); if (last) return last; await new Promise((done) => setTimeout(done, 80)); } assert.fail(what); };
/** Every row of a menu starts with a picture: an icon, a colour or a mark. */
const allPictured = (menu) => menu.locator('[role^="menuitem"]').evaluateAll((rows) => rows.filter((row) => !row.querySelector("svg, i, .canvas-swatch, .tcheck, .heading-sample")).map((row) => row.textContent));

await Promise.all([
  check("New offers a canvas, a table and a drawing in a folder vault", async (page) => {
    await page.locator(".create-row .new-obj-arrow").click();
    const menu = page.locator(".new-object-menu");
    assert.deepEqual(await menu.locator('[role="menuitem"]').allInnerTexts(), ["New note", "Table", "Drawing", "Canvas", "Artifact", "Record audio"]);
    assert.deepEqual(await allPictured(menu), []);
    await shot(page, "new-menu");
    await menu.locator('[data-new-entry="canvas"]').click();
    await page.locator(".canvas-view").waitFor();
    await until(async () => (await files(page)).includes("New canvas.canvas"), "the canvas stands beside the notes");
    assert.equal(await page.getByText(/fixture/i).count(), 0, "nothing about test data in the app");
  }),
  check("a click elsewhere keeps the new name of a folder and of a note; Escape does not", async (page) => {
    const field = page.locator("[data-explorer-inline]");
    // The tree is read again after a rename; a key pressed in that moment has no row to act on.
    const start = (row) => until(async () => {
      await page.locator(row).focus();
      await page.keyboard.press("F2");
      return field.waitFor({ timeout: 400 }).then(() => true, () => false);
    }, "F2 opens the name");
    const rename = async (row, name) => { await start(row); await field.fill(name); };
    await rename('[data-explorer-folder="Projects"]', "Building");
    await page.locator(".topbar, .workspace-tabs").first().click({ position: { x: 5, y: 5 } });
    const confirm = page.locator("[data-folder-confirm]");
    if (await confirm.waitFor({ timeout: 1500 }).then(() => true, () => false)) await confirm.locator('button[type="submit"]').click();
    await until(async () => (await files(page)).includes("Building/Greenhouse.md"), "the folder has the new name");
    await rename('[data-explorer-note="plan.pdf.md"]', "Unwanted");
    await page.keyboard.press("Escape");
    await field.waitFor({ state: "detached" });
    await rename('[data-explorer-note="plan.pdf.md"]', "Plan of beds");
    await page.locator(".topbar, .workspace-tabs").first().click({ position: { x: 5, y: 5 } });
    await until(async () => (await files(page)).includes("Plan of beds.md"), "the note has the new name");
    assert.ok(!(await files(page)).some((path) => /Unwanted/.test(path)));
    // Nothing typed: leaving is no rename.
    const before = await files(page);
    await start('[data-explorer-note="Plan of beds.md"]');
    await page.locator(".topbar, .workspace-tabs").first().click({ position: { x: 5, y: 5 } });
    await field.waitFor({ state: "detached" });
    assert.deepEqual(await files(page), before);
  }),
  check("a file dragged from the Explorer into a note is one embed, where it was let go", async (page) => {
    await openNote(page, "Garden plan.md");
    const words = page.locator(".ProseMirror p", { hasText: "Sow the beans" });
    await page.locator('[data-explorer-note="bed.svg"]').dragTo(words, { targetPosition: { x: 40, y: 8 } });
    const text = await until(async () => { const now = await read(page, "Garden plan.md"); return now.includes("bed.svg") && now; }, "the note shows the file");
    assert.equal(text.match(/bed\.svg/g).length, 1, text);
    assert.match(text, /early May\.\n\n!\[\[bed\.svg\]\]\n\nWater it/);
    await page.locator('[data-explorer-note="plan.pdf.md"]').dragTo(page.locator(".ProseMirror p", { hasText: "Water it" }), { targetPosition: { x: 40, y: 8 } });
    const both = await until(async () => { const now = await read(page, "Garden plan.md"); return now.includes("plan.pdf") && now; }, "a note is embedded too");
    assert.match(both, /evening\.\n\n!\[\[plan\.pdf\]\]\n\n- \[ \]/);
  }),
  check("properties stand below the title, also where the old default was kept; a later choice stays", async (page) => {
    await openNote(page, "Garden plan.md");
    await page.locator(".preview .props-fold").waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("pkm-settings")).propertyPlacement), "below");
    await shot(page, "properties");
    await page.evaluate(() => { const now = JSON.parse(localStorage.getItem("pkm-settings")); localStorage.setItem("pkm-settings", JSON.stringify({ ...now, propertyPlacement: "side" })); });
    await page.reload();
    await page.locator('[data-explorer-note="Garden plan.md"]').waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("pkm-settings")).propertyPlacement), "side");
  }, { propertyPlacement: "side" }),
  check("the daily column has one toolbar, for the day that is written in", async (page) => {
    await page.locator(".daily-open").click();
    await page.locator(".daily-outliner .ProseMirror").nth(2).waitFor();
    const bar = page.locator(".format-bar:visible");
    await bar.first().waitFor();
    assert.equal(await bar.count(), 1);
    await shot(page, "daily-column");
    const third = page.locator(".daily-day").nth(2);
    await third.locator(".ProseMirror p").first().dblclick({ position: { x: 12, y: 8 } });
    assert.equal(await bar.count(), 1);
    await bar.getByRole("button", { name: "Bold" }).click();
    await until(async () => (await read(page, `Daily/${iso(2)}.md`)).includes("**Notes**"), "the toolbar writes in the third day");
    assert.ok(!(await read(page, `Daily/${iso(0)}.md`)).includes("**"));
  }, { dailyOutliner: true }),
  check("right click on a task opens one menu, on its chips and in its list too", async (page) => {
    await page.locator(".tasks-open").click();
    const row = page.locator("[data-task]", { hasText: "Buy seeds" }).first();
    await row.waitFor();
    const box = await row.boundingBox();
    for (const x of [14, 90, box.width / 2, box.width - 120, box.width - 20]) {
      await page.mouse.click(box.x + x, box.y + box.height / 2, { button: "right" });
      await page.waitForTimeout(120);
      const open = await page.locator(".pop-menu:visible, .app-context-menu:visible, .bv-pop:visible, .ai-menu:visible").count();
      assert.equal(open, 1, `${open} menus at ${x}`);
      // A second click with the right button moves it, and does not add one.
      await page.mouse.click(box.x + x + 6, box.y + box.height / 2 + 4, { button: "right" });
      await page.waitForTimeout(120);
      assert.equal(await page.locator(".pop-menu:visible, .app-context-menu:visible, .bv-pop:visible").count(), 1, `again at ${x}`);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(60);
    }
  }),
  check("every row of every menu has its picture", async (page) => {
    await openNote(page, "Garden plan.md");
    const menu = page.locator(".app-context-menu");
    for (const [name, target] of [["text", page.locator(".ProseMirror p").first()], ["tab", page.locator("[data-workspace-tab]").first()],
      ["file", page.locator('[data-explorer-note="bed.svg"]')], ["folder", page.locator('[data-explorer-folder="Projects"]')]]) {
      await target.click({ button: "right" });
      await menu.waitFor();
      assert.deepEqual(await allPictured(menu), [], name);
      await shot(page, `menu-${name}`);
      await page.keyboard.press("Escape");
    }
    await page.locator(".ProseMirror p").first().hover();
    await page.locator(".block-grip").first().click({ force: true });
    const block = page.locator(".block-menu");
    await block.waitFor();
    assert.deepEqual(await allPictured(block), []);
    await shot(page, "menu-block");
    await block.getByRole("menuitem", { name: "Turn into" }).click();
    await block.getByRole("menuitem", { name: "Quote" }).waitFor();
    assert.deepEqual(await allPictured(block), []);
    await shot(page, "menu-turn");
  }),
  ...["dark", "light"].map((mode) => check(`Hearth has the light of the fire in ${mode} mode, not a coloured page`, async (page) => {
    await page.locator(".hearth").waitFor();
    await page.waitForTimeout(600);
    await shot(page, `hearth-${mode}`);
    const look = await page.locator(".hearth").evaluate((hearth) => {
      const probe = document.createElement("i");
      probe.style.background = "var(--color-canvas)";
      hearth.parentElement.append(probe);
      const canvas = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return { page: getComputedStyle(hearth).backgroundColor, canvas, light: getComputedStyle(hearth.querySelector(".hearth-light")).backgroundImage };
    });
    assert.equal(look.page, look.canvas, "the page has the app's own colour");
    assert.match(look.light, /radial-gradient/);
  }, { home: "hearth", mode })),
]);
await browser.close();
server.close();
console.log(`${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
