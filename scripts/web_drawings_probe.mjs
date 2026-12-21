#!/usr/bin/env node
// Drawings on a synthetic vault in the built web app: /drawing in a note makes
// a drawing named after the note and opens it in its own tab with the pen in
// hand; the way back shows the hand-drawn picture in the note, up to date; an
// empty drawing says so; the library is in the menu; a drawing is saved as PNG
// and SVG; the name renames it and the note follows; drawing changes only the
// drawing data, never the words around it or the note; a save that fails is
// said and can be tried again. On a phone the tools are at the bottom.
// Desktop 1440x900 and phone 412x915, light and dark; screenshots go to test-results/drawings-probe/. Synthetic files only.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_drawings_probe.mjs [--store indexeddb]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: { browser: { type: "string", default: "chromium" }, store: { type: "string", default: "opfs" } },
});
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const evidence = join(root, "test-results", "drawings-probe");
await mkdir(evidence, { recursive: true });
const browserType = createRequire(join(root, "apps/web/package.json"))("playwright")[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=${options.store}`;
// Without a UTF-8 locale the browser itself drops accents from a download's name.
const browser = await browserType.launch({ headless: true, env: { ...process.env, LC_ALL: "C.UTF-8" } });
const failures = [];
async function check(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); }
  catch (error) { failures.push(`${name}: ${error.message ?? error}`); console.error(`FAIL ${name}: ${error.stack ?? error}`); }
}

const NOTE = "# Čerpadlo 🚰\n\nŘádek.\n\nZa: žluťoučký.\n";
const DRAWING = "Excalidraw/Pumpa – drawing.excalidraw.md";
const read = (page, path) => page.evaluate(async (at) => {
  const found = await window.pkmSpike.store.read(at).catch(() => null);
  return found ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(found.bytes) : null;
}, path);
async function until(what, accept) {
  const deadline = Date.now() + 10000;
  for (;;) {
    const value = await what();
    if (accept(value) || Date.now() >= deadline) return value;
    await new Promise((done) => setTimeout(done, 100));
  }
}
const parts = async (page, path) => JSON.parse((await page.evaluate(async (at) => {
  const text = new TextDecoder().decode((await window.pkmSpike.store.read(at)).bytes);
  return window.pkmSpike.core.drawingRead(at, text);
}, path)).scene).elements.filter((element) => !element.isDeleted).map((element) => element.type);

async function start(name, phone, dark) {
  const page = await browser.newPage({
    viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 },
    colorScheme: dark ? "dark" : "light", hasTouch: phone, acceptDownloads: true,
  });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => failures.push(`${name}: page error: ${error.message}`));
  await page.route((address) => !address.href.startsWith("http://127.0.0.1"), (route) => route.abort());
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  await page.evaluate((text) => window.pkmSpike.store.put("Pumpa.md", new TextEncoder().encode(text)), NOTE);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 60000 });
  return page;
}
async function openNote(page, path, phone) {
  const dock = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
  if (phone && await dock.count()) await dock.click();
  await page.locator(`[data-explorer-note="${path}"]`).click();
}
async function insertDrawing(page) {
  await page.getByText("Řádek.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/drawing", { delay: 40 });
  await page.waitForTimeout(400);
  await page.keyboard.press("Enter");
}
const canvas = (page) => page.locator(".drawing-canvas canvas.interactive");
async function stroke(page, from, to) {
  const box = await canvas(page).boundingBox();
  await page.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1]);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * to[0], box.y + box.height * to[1], { steps: 8 });
  await page.mouse.up();
}
const back = (page, phone) => (phone ? page.getByRole("button", { name: "Back" }).first() : page.locator("[data-drawing-back]")).click();
const menu = (page) => page.locator(".drawing-canvas .main-menu-trigger").click();

async function run(phone, dark) {
  const name = `${phone ? "phone" : "desktop"}-${dark ? "dark" : "light"}`;
  const page = await start(name, phone, dark);
  const shot = (what) => page.screenshot({ path: join(evidence, `${name}-${what}.png`) });
  let broken = false;
  // Each step stands on the one before.
  const step = (what, fn) => broken ? undefined : check(`${name}: ${what}`, async () => { try { await fn(); } catch (error) { broken = true; await shot("failed"); throw error; } });
  const embedded = NOTE.replace("Řádek.\n", `Řádek.\n\n![[${DRAWING}]]\n`);

  await step("a drawing made in a note is named after it and opens at once", async () => {
    await openNote(page, "Pumpa.md", phone);
    await insertDrawing(page);
    await page.locator(`.drawing-editor[data-path="${DRAWING}"]`).waitFor();
    await canvas(page).waitFor();
    assert.equal(await read(page, "Pumpa.md"), embedded);
    if (phone) return;
    const tabs = (await page.getByRole("tab").allTextContents()).map((text) => text.trim());
    assert.ok(tabs.includes("Pumpa") && tabs.includes("Pumpa – drawing"), `both have a tab: ${tabs}`);
    assert.match(await page.locator("[data-drawing-back]").innerText(), /Pumpa/);
    const bar = await page.locator(".drawing-bar").boundingBox();
    assert.ok(bar.height <= 60, `one line above the drawing, not ${bar.height}px`);
  });

  await step("the first stroke is ink, without picking a tool, and saves itself", async () => {
    await page.locator(".drawing-start").waitFor();
    await shot("empty");
    await stroke(page, [0.45, 0.35], [0.6, 0.45]);
    assert.equal(await page.locator(".drawing-start").count(), 0);
    await until(() => parts(page, DRAWING), (found) => found.length > 0);
    assert.deepEqual(await parts(page, DRAWING), ["freedraw"]);
    await page.locator('[data-drawing-saved="saved"]').waitFor();
  });

  await step("the tools are where the hand is, and a shape takes words", async () => {
    await page.locator('.drawing-canvas [data-testid="toolbar-rectangle"]').locator("..").click();
    await stroke(page, [0.62, 0.5], [0.85, 0.62]);
    await page.keyboard.press("Enter");
    await page.keyboard.type("Motor");
    await page.keyboard.press("Escape");
    assert.deepEqual((await until(() => parts(page, DRAWING), (found) => found.length === 3)).sort(), ["freedraw", "rectangle", "text"]);
    const box = await canvas(page).boundingBox();
    const tools = await page.locator('.drawing-canvas [data-testid="toolbar-rectangle"]').locator("..").boundingBox();
    const place = (tools.y - box.y) / box.height;
    assert.ok(phone ? place > 0.75 : place < 0.25, `the tools stand at ${Math.round(place * 100)}%`);
    await shot("drawn");
  });

  await step("the menu holds the library, and saves the picture as PNG and SVG", async () => {
    assert.ok(!await page.locator(".default-sidebar-trigger").first().isVisible().catch(() => false), "no library button on the sheet");
    for (const [type, starts] of [["png", "\x89PNG"], ["svg", "<svg"]]) {
      await menu(page);
      if (type === "png") await shot("menu");
      const [file] = await Promise.all([page.waitForEvent("download"), page.locator(`[data-drawing-save="${type}"]`).click()]);
      assert.equal(file.suggestedFilename(), `Pumpa – drawing.${type}`);
      const bytes = await readFile(await file.path());
      assert.ok(bytes.toString("latin1").startsWith(starts), bytes.subarray(0, 20).toString());
      if (type === "svg") assert.match(bytes.toString(), /@font-face[\s\S]*Motor/);
    }
    await menu(page);
    await page.locator("[data-drawing-library]").click();
    await page.locator(".layer-ui__library, .library-menu-items-container").first().waitFor();
    await page.locator(".sidebar__close, [data-testid=sidebar-close]").first().click();
  });

  await step("back in the note, the picture is hand-drawn, current and without a notice", async () => {
    await back(page, phone);
    const embed = page.locator(".drawing-embed");
    await embed.locator(".drawing-picture svg").waitFor();
    assert.match(await embed.locator(".drawing-picture").innerHTML(), /Motor/);
    assert.equal(await page.locator(".drawing-embed .notice").count(), 0);
    await embed.hover();
    await page.waitForTimeout(200);
    await shot("note");
    assert.equal(await read(page, "Pumpa.md"), embedded, "the note's bytes stay");
    if (!phone) assert.equal(await page.getByRole("tab", { name: "Pumpa", exact: true }).count(), 1, "the note is not opened twice");
  });

  await step("drawing changes only the drawing's data in its file", async () => {
    const mine = (await read(page, DRAWING)).replace("# Excalidraw Data", "Moje slova 🚰: žluťoučký.\n\n# Excalidraw Data");
    await page.evaluate(([path, text]) => window.pkmSpike.store.put(path, new TextEncoder().encode(text)), [DRAWING, mine]);
    await page.locator(".drawing-embed").click();
    await canvas(page).waitFor();
    await page.waitForTimeout(500);
    assert.equal(await read(page, DRAWING), mine, "opening writes nothing");
    await page.locator('.drawing-canvas [data-testid="toolbar-ellipse"]').locator("..").click();
    await stroke(page, [0.45, 0.6], [0.55, 0.7]);
    const after = await until(() => read(page, DRAWING), (text) => text !== mine);
    const fence = /```(?:compressed-json|json)\n[\s\S]*?\n```/;
    assert.equal(after.replace(fence, ""), mine.replace(fence, ""));
    assert.equal((await parts(page, DRAWING)).length, 4);
  });

  await step("a save that fails is said, and the next try keeps the drawing", async () => {
    await page.evaluate(() => {
      const { host } = window.pkmSpike;
      window.kept = host.editNote;
      host.editNote = () => Promise.reject({ kind: "failed", code: "storage_failed", message: "full" });
    });
    await page.locator('.drawing-canvas [data-testid="toolbar-diamond"]').locator("..").click();
    await stroke(page, [0.6, 0.2], [0.75, 0.3]);
    const again = page.locator('[data-drawing-saved="failed"] button');
    await again.waitFor();
    assert.equal((await parts(page, DRAWING)).length, 4);
    await page.evaluate(() => { window.pkmSpike.host.editNote = window.kept; });
    await again.click();
    await page.locator('[data-drawing-saved="saved"]').waitFor();
    assert.equal((await parts(page, DRAWING)).length, 5);
  });

  if (!phone) await step("its name in the bar renames it, and the note's picture follows", async () => {
    await page.locator(".drawing-bar [data-document-title]").click();
    await page.locator(".drawing-bar input").fill("Schéma");
    await page.keyboard.press("Enter");
    await page.locator('.drawing-editor[data-path="Excalidraw/Schéma.excalidraw.md"]').waitFor();
    assert.equal(await until(() => read(page, "Pumpa.md"), (text) => text.includes("Schéma")), embedded.replace("Pumpa – drawing", "Schéma"));
    await back(page, phone);
    await page.locator(".drawing-embed .drawing-picture svg").waitFor();
  });
  else await back(page, phone);

  await step("a second drawing gets a free name; left empty, the note says how to begin", async () => {
    await insertDrawing(page);
    await canvas(page).waitFor();
    const path = await page.locator(".drawing-editor").getAttribute("data-path");
    assert.equal(path, phone ? DRAWING.replace("drawing.", "drawing 2.") : DRAWING);
    await back(page, phone);
    const empty = page.locator(".drawing-embed.empty");
    await empty.waitFor();
    assert.match(await empty.innerText(), /Empty drawing – click to draw/);
    await shot("two");
    await empty.click();
    await page.locator(`.drawing-editor[data-path="${path}"]`).waitFor();
  });
  await page.close();
}

await Promise.all([run(false, false), run(false, true), run(true, false), run(true, true)]);
await browser.close();
server.close();
if (failures.length) {
  console.error(`${failures.length} failed:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("Drawings probe passed.");
