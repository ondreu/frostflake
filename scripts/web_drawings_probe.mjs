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
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_drawings_probe.mjs [--store indexeddb] [--only moves]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: { browser: { type: "string", default: "chromium" }, store: { type: "string", default: "opfs" }, only: { type: "string" } },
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

function watch(page, name) {
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (error) => failures.push(`${name}: page error: ${error.message}`));
}
async function start(name, phone, dark) {
  const context = await browser.newContext({
    viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 },
    colorScheme: dark ? "dark" : "light", hasTouch: phone, acceptDownloads: true,
  });
  await context.route((address) => !address.href.startsWith("http://127.0.0.1"), (route) => route.abort());
  const page = await context.newPage();
  watch(page, name);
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
const back = (page, phone) => (phone ? page.getByRole("button", { name: "Back", exact: true }).first() : page.locator("[data-drawing-back]")).click();
const menu = (page) => page.locator(".drawing-canvas .main-menu-trigger").click();

async function run(phone, dark) {
  const name = `${phone ? "phone" : "desktop"}-${dark ? "dark" : "light"}`;
  let page = await start(name, phone, dark);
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

  if (!phone && !dark) await leaving(page, step, (next) => { page = next; });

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

/** What was drawn a moment ago stays, however the drawing is left; and what a file says cannot leave its picture. */
async function leaving(page, step, onPage) {
  const context = page.context();
  const path = "Excalidraw/Schéma.excalidraw.md";
  const open = async (target = page) => {
    await target.locator(`[data-drawing-saved]`).waitFor({ state: "detached" });
    await target.locator(".drawing-embed").click();
    await canvas(target).waitFor();
    await target.waitForTimeout(500);
  };
  const line = async (target, at) => {
    await target.locator('.drawing-canvas [data-testid="toolbar-line"]').locator("..").click();
    await stroke(target, [0.3, at], [0.4, at]);
  };
  let count = (await parts(page, path)).length;
  const holds = async (target, at, what) => {
    count += 1;
    assert.equal((await until(() => parts(target, at), (found) => found.length === count)).length, count, what);
  };

  await step("a stroke just before a new name, and one while the file moves, are kept", async () => {
    await open();
    // The file moves slowly, so that there is time to draw meanwhile.
    await page.evaluate(() => {
      const { host } = window.pkmSpike;
      const move = host.moveNote;
      host.moveNote = async (...all) => { window.moving = true; await new Promise((done) => setTimeout(done, 700)); host.moveNote = move; return move.apply(host, all); };
    });
    await page.locator('.drawing-canvas [data-testid="toolbar-line"]').locator("..").click();
    await stroke(page, [0.3, 0.3], [0.4, 0.3]);
    await page.evaluate(() => document.querySelector(".drawing-bar [data-document-title]").click());
    await page.locator(".drawing-bar input").fill("Plán");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.moving);
    await line(page, 0.35);
    await page.locator('.drawing-editor[data-path="Excalidraw/Plán.excalidraw.md"]').waitFor();
    count += 1;
    await holds(page, "Excalidraw/Plán.excalidraw.md", "both strokes");
    assert.equal(await read(page, path), null);
  });
  const now = "Excalidraw/Plán.excalidraw.md";
  await step("a stroke just before a new name is still there to draw on", async () => {
    await page.locator('[data-drawing-saved="saved"]').waitFor();
    await line(page, 0.4);
    await holds(page, now, "no conflict with the file after its move");
    assert.equal(await page.locator(".drawing-conflict").count(), 0);
  });
  await step("a drawing that cannot be saved keeps its name until it can", async () => {
    await page.evaluate(() => {
      const { host } = window.pkmSpike;
      window.kept = host.editNote;
      host.editNote = () => Promise.reject({ kind: "failed", code: "storage_failed", message: "full" });
    });
    await line(page, 0.45);
    await page.locator('[data-drawing-saved="failed"]').waitFor();
    await page.locator(".drawing-bar [data-document-title]").click();
    await page.locator(".drawing-bar input").fill("Jinak");
    await page.keyboard.press("Enter");
    await page.getByText("The drawing is not saved yet").first().waitFor();
    await page.evaluate(() => { window.pkmSpike.host.editNote = window.kept; });
    await page.keyboard.press("Escape");
    await page.locator('[data-drawing-saved="failed"] button').click();
    await holds(page, now, "saved once it can be");
  });
  await step("a stroke just before the app's tab closes is kept", async () => {
    await line(page, 0.5);
    await page.getByRole("tab", { name: "Plán" }).click({ button: "middle" });
    await holds(page, now, "the app's tab");
  });
  const close = async () => {
    let asked = 0;
    page.once("dialog", (seen) => { asked += 1; void seen.accept(); });
    await line(page, 0.55);
    const closed = page.waitForEvent("close");
    await page.close({ runBeforeUnload: true });
    await closed;
    assert.equal(asked, 0, "the stroke is safe, so the browser does not ask");
    page = await context.newPage();
    onPage(page);
    watch(page, "desktop-light");
    await page.goto(url);
    await page.waitForFunction(() => window.pkmSpike);
    await canvas(page).waitFor();
  };
  await step("a stroke just before the browser's tab closes is kept", async () => {
    await page.locator('[data-explorer-note="Pumpa.md"]').click();
    await open();
    await close();
    await holds(page, now, "the browser's tab");
    await page.locator('[data-drawing-saved="saved"]').waitFor();
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("pkm.drawing."))), [], "nothing stays behind on the device");
  });
  await step("when the file changed meanwhile, the person chooses", async () => {
    await page.waitForTimeout(500);
    // The file changes after the page is gone and before the drawing opens again.
    const before = await read(page, now);
    await line(page, 0.6);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    const key = await page.evaluate(() => { const name = Object.keys(localStorage).find((item) => item.startsWith("pkm.drawing.")); return [name, localStorage.getItem(name)]; });
    count += 1;
    await until(() => parts(page, now), (found) => found.length === count);
    await page.locator('[data-drawing-saved="saved"]').waitFor();
    const theirs = before.replace("# Excalidraw Data", "Jinde.\n\n# Excalidraw Data");
    await page.evaluate(async ([at, text, [name, value]]) => {
      await window.pkmSpike.store.put(at, new TextEncoder().encode(text));
      localStorage.setItem(name, value);
    }, [now, theirs, key]);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await page.locator(".drawing-conflict").waitFor();
    assert.equal(await read(page, now), theirs, "nothing is written before the choice");
    await page.getByRole("button", { name: "Keep my drawing" }).click();
    assert.equal((await until(() => parts(page, now), (found) => found.length === count)).length, count);
    assert.match(await read(page, now), /Jinde\./);
    await page.locator('[data-drawing-saved="saved"]').waitFor();
  });
  await step("colours from the file stay out of the picture and the saved file unless they are plain", async () => {
    const bad = "url(https://example.invalid/leak)";
    await page.evaluate(async ([at, colour]) => {
      const { store, core } = window.pkmSpike;
      const text = new TextDecoder().decode((await store.read(at)).bytes);
      const scene = JSON.parse(core.drawingRead(at, text).scene);
      for (const element of scene.elements) { element.strokeColor = colour; element.backgroundColor = colour; }
      scene.appState.viewBackgroundColor = colour;
      await store.put(at, new TextEncoder().encode(text.replace(/```(?:compressed-json|json)\n[\s\S]*?\n```/, () => "```json\n" + JSON.stringify(scene) + "\n```")));
    }, [now, bad]);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await page.locator('[data-explorer-note="Pumpa.md"]').click();
    await page.locator(".drawing-embed .drawing-picture svg").waitFor();
    assert.ok(!(await page.locator(".drawing-embed").innerHTML()).includes("example.invalid"), "the note's picture");
    await open();
    await menu(page);
    const [file] = await Promise.all([page.waitForEvent("download"), page.locator('[data-drawing-save="svg"]').click()]);
    assert.ok(!(await readFile(await file.path(), "utf8")).includes("example.invalid"), "the saved SVG");
    await back(page, false);
  });
}

/** The file is moved, processed or deleted from outside the drawing, right after a stroke. */
async function moving() {
  const name = "moves";
  const page = await start(name, false, false);
  let broken = false;
  const step = (what, fn) => broken ? undefined : check(`${name}: ${what}`, async () => {
    try { await fn(); } catch (error) { broken = true; await page.screenshot({ path: join(evidence, `${name}-failed.png`) }); throw error; }
  });
  const row = (path) => page.locator(`button[data-explorer-note="${path}"]`);
  const folder = (path) => page.locator(`button[data-explorer-folder="${path}"]`);
  const expand = async (path) => { if (await folder(path).getAttribute("aria-expanded") !== "true") await folder(path).click(); };
  const undo = () => page.locator("[data-explorer-undo]").click();
  const command = async (at, id) => {
    await at.click({ button: "right" });
    await page.locator(`.app-context-menu [data-explorer-command="${id}"]`).click();
  };
  const kept = () => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("pkm.drawing.")).map((key) => key.replace(/^pkm\.drawing\.[^.]*\./, "")));
  const file = "Tah.excalidraw.md";
  let path = file;
  let count = 0;
  let at = 0.2;
  const line = async () => {
    await page.locator('.drawing-canvas [data-testid="toolbar-line"]').locator("..").click();
    at += 0.04;
    await stroke(page, [0.3, at], [0.45, at]);
    count += 1;
  };
  const editor = async () => {
    await page.locator(`.drawing-editor[data-path="${path}"]`).waitFor();
    await canvas(page).waitFor();
    await page.waitForTimeout(500);
  };
  const holds = async () => {
    assert.equal((await until(() => parts(page, path).catch(() => []), (found) => found.length === count)).length, count, `the stroke is in ${path}`);
    assert.deepEqual(await until(kept, (found) => found.length === 0), [], "no copy stays on the device");
  };

  await step("a drawing to move about", async () => {
    await page.evaluate(async (to) => {
      const { host, store } = window.pkmSpike;
      await store.put("Sklad/x.md", new TextEncoder().encode("# x\n"));
      await store.put("Archiv/y.md", new TextEncoder().encode("# y\n"));
      await host.createDrawing(to);
    }, path);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    // Saves take a while, so that each change comes while one is due or running.
    await page.evaluate(() => {
      const { host } = window.pkmSpike;
      const edit = host.editNote;
      host.editNote = async (...all) => { await new Promise((done) => setTimeout(done, 600)); return edit.apply(host, all); };
    });
    await row(path).click();
    await editor();
    await line();
    await holds();
  });
  await step("dragged to a folder in the Explorer, with a copy kept on the way", async () => {
    await line();
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    assert.deepEqual(await kept(), [file]);
    await row(path).dragTo(folder("Sklad"));
    path = `Sklad/${file}`;
    await editor();
    await holds();
  });
  await step("the move undone", async () => {
    await line();
    await undo();
    path = file;
    await editor();
    await holds();
  });
  await step("renamed in the Explorer, and that undone", async () => {
    await line();
    await command(row(path), "rename");
    await page.locator("[data-explorer-inline]").fill("Nový.excalidraw");
    await page.keyboard.press("Enter");
    path = "Nový.excalidraw.md";
    await editor();
    await holds();
    await line();
    await undo();
    path = file;
    await editor();
    await holds();
  });
  await step("its folder moved", async () => {
    await row(path).dragTo(folder("Sklad"));
    path = `Sklad/${file}`;
    await editor();
    await line();
    await folder("Sklad").dragTo(folder("Archiv"));
    path = `Archiv/Sklad/${file}`;
    await editor();
    await holds();
  });
  await step("its folder's move undone: refused after a stroke, which stays", async () => {
    await line();
    await undo();
    await page.getByText(/changed/).first().waitFor();
    await holds();
  });
  await step("its folder renamed, and that undone at once", async () => {
    await expand("Archiv");
    await line();
    await command(folder("Archiv/Sklad"), "rename");
    await page.locator("[data-explorer-inline]").fill("Dům");
    await page.keyboard.press("Enter");
    path = `Archiv/Dům/${file}`;
    await editor();
    await holds();
    await undo();
    path = `Archiv/Sklad/${file}`;
    await editor();
    await holds();
  });
  await step("filed from the Inbox while its last save still runs", async () => {
    const text = (await read(page, path)).replace(/^---\n/, "---\ninbox: capture\n");
    await page.evaluate(([to, value]) => window.pkmSpike.store.put(to, new TextEncoder().encode(value)), [path, text]);
    await row("Pumpa.md").click();
    await expand("Archiv/Sklad");
    await row(path).click();
    await editor();
    await page.evaluate(() => {
      const { host } = window.pkmSpike;
      const edit = host.editNote;
      host.editNote = async (...all) => { window.saving = true; await new Promise((done) => setTimeout(done, 3000)); host.editNote = edit; return edit.apply(host, all); };
    });
    await line();
    await page.getByRole("button", { name: /^Inbox/ }).first().click();
    await page.getByText(/Switch to EXCALIDRAW/).click();
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    path = `Inbox/Processed/${file}`;
    await holds();
    await page.evaluate(async ([from, to]) => { const { host } = window.pkmSpike; await host.moveNote(from, (await host.readNote(from)).revision, to); }, [path, `Hotovo/${file}`]);
    path = `Hotovo/${file}`;
    await holds();
    await page.reload();
  });
  await step("a copy of a drawing that is not open follows it, and goes when it is deleted", async () => {
    const vault = await page.evaluate(() => Object.keys(localStorage).find((key) => key.startsWith("frostflake.workspace.")).slice("frostflake.workspace.".length));
    const keep = (to) => page.evaluate(([key, value]) => localStorage.setItem(key, value), [`pkm.drawing.${vault}.${to}`, JSON.stringify({ revision: "x", scene: '{"elements":[]}' })]);
    await row("Pumpa.md").click();
    await expand("Hotovo");
    await keep(path);
    await row(path).dragTo(folder("Archiv"));
    path = `Archiv/${file}`;
    assert.deepEqual(await until(kept, (found) => found[0] === path), [path]);
    await row(path).waitFor();
    await command(row(path), "delete");
    await until(() => read(page, path), (text) => text === null);
    assert.deepEqual(await until(kept, (found) => found.length === 0), []);
  });
  await step("deleted while it is open, right after a stroke", async () => {
    path = "Pryč.excalidraw.md";
    await page.evaluate((to) => window.pkmSpike.host.createDrawing(to), path);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await row(path).click();
    await editor();
    await line();
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    assert.deepEqual(await kept(), [path]);
    await command(row(path), "delete");
    await page.locator(`.drawing-editor[data-path="${path}"]`).waitFor({ state: "detached" });
    await page.waitForTimeout(1200);
    assert.equal(await read(page, path), null, "it stays deleted");
    assert.deepEqual(await kept(), []);
  });
  await page.close();
}

// `--only moves` runs that part alone.
await Promise.all(options.only === "moves" ? [moving()] : [moving(), run(false, false), run(false, true), run(true, false), run(true, true)]);
await browser.close();
server.close();
if (failures.length) {
  console.error(`${failures.length} failed:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("Drawings probe passed.");
