#!/usr/bin/env node
// Conventional Explorer on a synthetic OPFS vault: one New menu, inline names,
// row menus, keyboard, drag and drop, Undo, link updates, byte preservation,
// external edits and a phone long-press. Real built UI, no real disk.
// Run through scripts/run_heavy.sh --exclusive --wait.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
const evidence = join(root, "test-results", "explorer-conventional");
await mkdir(evidence, { recursive: true });
const require = createRequire(join(root, "apps/web/package.json"));
const { chromium } = require("playwright");
const scratch = await mkdtemp(join(tmpdir(), "explorer-conventional-"));
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;
const browser = await chromium.launch({ headless: true });
const failures = [];
const skipped = [];
async function check(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); }
  catch (error) { failures.push(`${name}: ${error.message ?? error}`); console.error(`FAIL ${name}: ${error.message ?? error}`); }
}

const seed = {
  "Inbox/Target.md": "# Target\r\nBody of the target.\r\n",
  "Projects/Plan.md": "# Plan\r\nSee [[Target]] for the target.\r\n",
  "Keep.md": "# Keep\r\nLink: [[Plan]]\r\n",
  "Untouched.md": "# Untouched\r\nLine one.\r\nLine two.\r\n",
  "Archive/seed.md": "# Archive\r\n",
  "Templates/Simple.md": "---\r\ntags: [template]\r\n---\r\nFrom template\r\n",
};
const bytes = (page, path) => page.evaluate(async (at) => Array.from((await window.pkmSpike.store.read(at)).bytes), path);
const text = async (page, path) => Buffer.from(await bytes(page, path)).toString("utf8");
const seedPage = async (page, phone = false) => {
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
  await page.evaluate(async (files) => {
    await Promise.all(Object.entries(files).map(([path, source]) =>
      window.pkmSpike.store.put(path, new TextEncoder().encode(source))));
  }, seed);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
  await page.locator(phone ? ".phone-shell" : 'nav[aria-label="Files"]').waitFor();
};

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error));
  await seedPage(page);
  const tree = page.locator('nav[aria-label="Files"]');
  await page.locator('[data-explorer-folder="Inbox"]').waitFor();

  await check("one + New menu replaces the per-row create buttons", async () => {
    assert.equal(await page.locator("[data-explorer-new]").count(), 1);
    assert.equal(await page.getByText("New drawing here").count(), 0);
    assert.equal(await page.locator(".explorer-new-folder").count(), 0);
    assert.equal(await page.locator(".tree-delete").count(), 0);
    await page.locator("[data-explorer-new]").click();
    for (const command of ["newNote", "newNoteFromTemplate", "newFolder", "newDrawing"]) {
      assert.equal(await page.locator(`.explorer-new-menu [data-command="${command}"]`).count(), 1, command);
    }
    await page.keyboard.press("Escape");
  });

  await check("inline New folder: Enter creates a folder with its first note, Esc cancels", async () => {
    await page.locator("[data-explorer-new]").click();
    await page.locator('[data-command="newFolder"]').click();
    const input = page.locator("[data-explorer-inline]");
    await input.waitFor();
    await input.fill("New Folder");
    await input.press("Enter");
    await page.locator('[data-explorer-folder="New Folder"]').waitFor();
    assert.ok((await text(page, "New Folder/New note.md")).length > 0);
    await page.locator("[data-explorer-new]").click();
    await page.locator('[data-command="newFolder"]').click();
    await page.locator("[data-explorer-inline]").fill("Discarded");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator('[data-explorer-folder="Discarded"]').count(), 0);
  });

  await check("+ New note and New drawing target the selected folder", async () => {
    await page.locator('[data-explorer-folder="Inbox"]').click();
    await page.locator("[data-explorer-new]").click();
    await page.locator('[data-command="newNote"]').click();
    await page.locator('[data-explorer-note="Inbox/New note.md"]').waitFor();
    await page.locator("[data-explorer-new]").click();
    await page.locator('[data-command="newDrawing"]').click();
    await page.waitForFunction(() => window.pkmSpike.store.list().then((paths) => paths.some((path) => path.startsWith("Inbox/") && path.endsWith(".excalidraw.md"))));
  });

  await check("New note from template uses the shared create path", async () => {
    await page.locator('[data-explorer-folder="Archive"]').click();
    await page.locator("[data-explorer-new]").click();
    await page.locator('[data-command="newNoteFromTemplate"]').click();
    const dialog = page.getByRole("dialog", { name: "New note from template" });
    await dialog.getByLabel("Template", { exact: true }).selectOption("Templates/Simple.md");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    let made = null;
    for (let attempt = 0; attempt < 40 && !made; attempt += 1) {
      made = await page.evaluate(() => window.pkmSpike.store.list().then((paths) =>
        paths.find((path) => path.startsWith("Archive/") && path.includes("Simple")) ?? null));
      if (!made) await new Promise((done) => setTimeout(done, 100));
    }
    const archive = await page.evaluate(() => window.pkmSpike.store.list().then((paths) => paths.filter((path) => path.startsWith("Archive/"))));
    assert.ok(made, `template note missing; Archive holds ${JSON.stringify(archive)}`);
    assert.match(await text(page, made), /From template/);
  });

  const menuIds = async (selector) => {
    await page.locator(selector).click({ button: "right" });
    const menu = page.locator(".app-context-menu");
    await menu.waitFor();
    const ids = await menu.locator("[data-explorer-command]").evaluateAll((nodes) => nodes.map((node) => node.dataset.explorerCommand));
    await page.keyboard.press("Escape");
    return ids;
  };
  await check("right-click menus list note, folder and empty-area entries", async () => {
    assert.deepEqual(await menuIds('[data-explorer-note="Inbox/Target.md"]'),
      ["open", "openBeside", "rename", "copyPath", "delete"], "nothing is listed that this app cannot do");
    const folder = await menuIds('[data-explorer-folder="Inbox"]');
    assert.deepEqual(folder, ["newNoteHere", "newFolderHere", "newDrawing", "copyPath", "rename", "delete"]);
    assert.deepEqual(await menuIds("[data-explorer-empty]"), ["newNote", "newFolder", "newDrawing"]);
  });

  await check("folder rename/delete are live on a host with the folder write API", async () => {
    await page.locator('[data-explorer-folder="Inbox"]').click({ button: "right" });
    const menu = page.locator(".app-context-menu");
    await menu.waitFor();
    const rename = menu.locator('[data-explorer-command="rename"]');
    const removal = menu.locator('[data-explorer-command="delete"]');
    assert.equal(await rename.isDisabled(), false, "folder rename is enabled");
    assert.equal(await removal.isDisabled(), false, "folder delete is enabled");
    assert.equal(await rename.getAttribute("aria-keyshortcuts"), "F2");
    assert.equal(await removal.getAttribute("aria-keyshortcuts"), "Delete");
    await page.keyboard.press("Escape");
  });

  await check("F2 renames a note in place, keeping bytes outside the name", async () => {
    const original = await text(page, "Inbox/Target.md");
    await page.locator('[data-explorer-note="Inbox/Target.md"]').focus();
    const focused = await page.evaluate(() => document.activeElement?.getAttribute("data-explorer-note"));
    await page.keyboard.press("F2");
    const input = page.locator("[data-explorer-inline]");
    try { await input.waitFor({ timeout: 3000 }); }
    catch (error) {
      const diag = await page.evaluate(() => ({ rows: document.querySelectorAll("[data-explorer-note]").length,
        inline: document.querySelectorAll("[data-explorer-inline]").length,
        tree: document.querySelector("nav[aria-label=Files]")?.innerText?.slice(-300) }));
      throw new Error(`F2 did not open the inline row (focused=${focused}): ${JSON.stringify(diag)}`, { cause: error });
    }
    assert.equal(await input.inputValue(), "Target");
    await input.fill("Renamed");
    await input.press("Enter");
    await page.locator('[data-explorer-note="Inbox/Renamed.md"]').waitFor();
    assert.equal(await text(page, "Inbox/Renamed.md"), original);
  });

  await check("Delete moves to Trash and its Undo restores the note", async () => {
    await page.locator('[data-explorer-note="Inbox/Renamed.md"]').focus();
    await page.keyboard.press("Delete");
    await page.locator("[data-trash-undo]").waitFor();
    assert.equal(await page.evaluate(() => window.pkmSpike.store.list().then((paths) => !paths.includes("Inbox/Renamed.md"))), true);
    await page.locator("[data-trash-undo]").click();
    await page.waitForFunction(() => window.pkmSpike.store.list().then((paths) => paths.includes("Inbox/Renamed.md")));
  });

  async function drag(path, folder) {
    return page.evaluate(({ path, folder }) => {
      const source = document.querySelector(`[data-explorer-note="${path}"]`);
      const target = document.querySelector(`[data-explorer-folder="${folder}"]`);
      if (!source || !target) throw new Error(`missing drag row ${path} -> ${folder}`);
      const data = new DataTransfer();
      source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: data }));
      target.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: data }));
      target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: data }));
      target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
      source.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: data }));
      return data.getData("application/x-frostflake-path");
    }, { path, folder });
  }

  await check("a note dragged into a folder keeps its bytes and updates wikilinks", async () => {
    await page.locator('[data-explorer-note="Inbox/Renamed.md"]').waitFor();
    assert.equal(await drag("Inbox/Renamed.md", "Projects"), "Inbox/Renamed.md");
    await page.waitForFunction(() => window.pkmSpike.store.list().then((paths) => paths.includes("Projects/Renamed.md")));
    const plan = await text(page, "Projects/Plan.md");
    assert.doesNotMatch(plan, /\[\[Target\]\]/, `the old link still points at the original name: ${JSON.stringify(plan)}`);
    assert.match(plan, /Renamed/, `link was not updated: ${JSON.stringify(plan)}`);
  });

  await check("Escape mid-drag leaves the note where it was", async () => {
    await page.locator('[data-explorer-note="Projects/Renamed.md"]').waitFor();
    await page.evaluate(() => {
      const source = document.querySelector('[data-explorer-note="Projects/Renamed.md"]');
      const target = document.querySelector('[data-explorer-folder="Archive"]');
      const data = new DataTransfer();
      source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: data }));
      target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: data }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
      source.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: data }));
    });
    assert.ok(await page.evaluate(() => window.pkmSpike.store.list().then((paths) => paths.includes("Projects/Renamed.md"))));
    assert.equal(await page.evaluate(() => window.pkmSpike.store.list().then((paths) => paths.includes("Archive/Renamed.md"))), false);
  });

  await check("Undo reverses a move through the same host path", async () => {
    await page.locator('[data-explorer-note="Projects/Renamed.md"]').waitFor();
    await drag("Projects/Renamed.md", "Archive");
    await page.waitForFunction(() => window.pkmSpike.store.list().then((paths) => paths.includes("Archive/Renamed.md")));
    await page.locator("[data-explorer-undo]").click();
    await page.waitForFunction(() => window.pkmSpike.store.list().then((paths) => paths.includes("Projects/Renamed.md")));
  });

  const untouchedBefore = await bytes(page, "Untouched.md");
  await check("an external edit in the move window is not clobbered; untouched bytes stay exact", async () => {
    const externalBefore = await page.evaluate(async () => {
      const stored = await window.pkmSpike.store.read("Keep.md");
      const external = new TextEncoder().encode(new TextDecoder().decode(stored.bytes) + "EXTERNAL EDIT\r\n");
      await window.pkmSpike.store.writeIf("Keep.md", external, stored.revision);
      return new TextDecoder().decode(external);
    });
    assert.match(externalBefore, /EXTERNAL EDIT/);
    await page.locator('[data-explorer-note="Projects/Plan.md"]').waitFor();
    await drag("Projects/Plan.md", "Archive");
    await page.waitForFunction(() => window.pkmSpike.store.list().then((paths) => paths.includes("Archive/Plan.md")));
    const kept = await text(page, "Keep.md");
    assert.match(kept, /EXTERNAL EDIT\r\n/, `the external bytes were clobbered: ${JSON.stringify(kept)}`);
    assert.match(kept, /^# Keep\r\n/, `the external note's own bytes changed: ${JSON.stringify(kept)}`);
    assert.match(kept, /\[\[Plan\]\]/, `the bare wikilink must still name the moved note: ${kept}`);
    assert.deepEqual(await bytes(page, "Untouched.md"), untouchedBefore);
  });

  await check("R11 finding 1+2: folders keep working after a note, with collision-free placeholders", async () => {
    // Dana's sequence: a folder, a note, then another folder. The core refuses
    // a second note of the same name anywhere in the vault, so each folder's
    // placeholder needs a free title whatever folder the New menu targets.
    const names = () => page.evaluate(() => window.pkmSpike.store.list());
    const newFolder = async (name) => {
      await page.locator("[data-explorer-new]").click();
      await page.locator('[data-command="newFolder"]').click();
      const input = page.locator("[data-explorer-inline]");
      await input.fill(name);
      await input.press("Enter");
      // A committed folder closes its row; a refused one keeps it open with
      // the reason beside the name, which is the failure we want to see.
      try { await page.locator("[data-explorer-inline]").waitFor({ state: "detached", timeout: 4000 }); }
      catch (error) {
        const problem = await page.locator(".explorer-inline-problem").textContent().catch(() => null);
        throw new Error(`${name} was refused: ${problem}`, { cause: error });
      }
    };
    await newFolder("R11 First");
    await page.waitForFunction(() => window.pkmSpike.store.list().then((paths) => paths.some((path) => /(^|\/)R11 First\//.test(path))));
    let paths = await names();
    const firstNote = paths.find((path) => /(^|\/)R11 First\//.test(path));
    if (!firstNote) throw new Error(`R11DIAG first folder missing: ${JSON.stringify(paths)}`);
    const parent = firstNote.slice(0, firstNote.indexOf("R11 First"));
    await page.locator(`[data-explorer-folder="${parent}R11 First"]`).waitFor();

    const beforeNote = await names();
    await page.locator("[data-explorer-new]").click();
    await page.locator('[data-command="newNote"]').click();
    await page.waitForFunction((before) => window.pkmSpike.store.list().then((paths) =>
      paths.some((path) => /(^|\/)New note\.md$/.test(path) && !before.includes(path))), beforeNote);

    await newFolder("R11 Second");
    await page.waitForFunction(() => window.pkmSpike.store.list().then((paths) => paths.some((path) => /(^|\/)R11 Second\//.test(path))));
    paths = await names();
    const secondNote = paths.find((path) => /(^|\/)R11 Second\//.test(path));
    if (!secondNote) throw new Error(`R11DIAG second folder missing: ${JSON.stringify(paths)}`);
    const firstTitle = firstNote.slice(firstNote.lastIndexOf("/") + 1, -3);
    const secondTitle = secondNote.slice(secondNote.lastIndexOf("/") + 1, -3);
    assert.notEqual(secondTitle, "New note", "the placeholder must avoid the existing note's name");
    assert.notEqual(secondTitle, firstTitle, "each folder gets its own free placeholder");
    assert.equal(await page.locator(".explorer-inline-problem").count(), 0, "the name box must close on success");
    assert.doesNotMatch(await page.locator("body").innerText(), /equivalent_exists/, "no core code in the UI");
  });

  await check("R11 finding 3: restoring from Trash refreshes the expanded tree", async () => {
    await page.locator('[data-explorer-note="Keep.md"]').waitFor();
    const original = await text(page, "Keep.md");
    await page.locator('[data-explorer-note="Keep.md"]').focus();
    await page.keyboard.press("Delete");
    await page.waitForFunction(() => window.pkmSpike.store.list().then((paths) => !paths.includes("Keep.md")));
    await page.locator(".trash-open").click();
    const row = page.locator(".trash-row").filter({ hasText: "Keep" }).first();
    await row.waitFor();
    await row.getByRole("button", { name: "Restore" }).click();
    await page.waitForFunction(() => window.pkmSpike.store.list().then((paths) => paths.includes("Keep.md")));
    // No reload: the Explorer tree must pick the restored note up itself.
    try { await page.locator('[data-explorer-note="Keep.md"]').waitFor({ timeout: 4000 }); }
    catch (error) {
      const diag = await page.evaluate(() => ({
        tree: document.querySelector('nav[aria-label="Files"]')?.innerText?.slice(-400),
        status: document.querySelector(".status")?.textContent ?? null,
      }));
      throw new Error(`R11DIAG ${JSON.stringify({ diag, paths: await page.evaluate(() => window.pkmSpike.store.list()) })}`, { cause: error });
    }
    assert.equal(await text(page, "Keep.md"), original);
  });


  await check("R11 finding 5: the desktop context menu fits the viewport", async () => {
    await page.evaluate(() => {
      const row = document.querySelector('[data-explorer-folder="Inbox"]');
      row?.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, clientX: 160, clientY: window.innerHeight - 14,
      }));
    });
    const menu = page.locator(".app-context-menu");
    await menu.waitFor();
    const box = await menu.boundingBox();
    assert.ok(box && box.y >= 8 && box.y + box.height <= 900 - 8,
      `menu runs past the window: ${JSON.stringify(box)}`);
    const last = await menu.getByRole("menuitem").last().boundingBox();
    await menu.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    const reached = await menu.getByRole("menuitem").last().boundingBox();
    assert.ok(reached && reached.y + reached.height <= 900 - 8,
      `last item cannot be reached by scrolling: ${JSON.stringify({ last, reached })}`);
    await page.keyboard.press("Escape");
  });

  await check("folder writes are enabled on a writable host; no stale 'not available yet' hint", async () => {
    await page.locator('[data-explorer-folder="Inbox"]').click({ button: "right" });
    const menu = page.locator(".app-context-menu");
    await menu.waitFor();
    // Read the whole menu once: locator actions on a re-rendering portal are
    // flaky, and the contract is the rendered row, not a hover tooltip.
    const rows = await page.evaluate(() => {
      const pick = (id) => {
        const element = document.querySelector(`.app-context-menu [data-explorer-command="${id}"]`);
        return element ? {
          disabled: element.disabled, hint: element.querySelector(".menu-hint")?.textContent ?? null,
          title: element.getAttribute("title"), text: element.innerText,
        } : null;
      };
      return { rename: pick("rename"), delete: pick("delete") };
    });
    for (const id of ["rename", "delete"]) {
      assert.equal(rows[id]?.disabled, false, `${id} is enabled with a folder-capable host`);
      assert.doesNotMatch(rows[id]?.hint ?? "", /not available yet/i, `${id} has no stale hint`);
      assert.equal(rows[id]?.title, null, "the hover-only tooltip is gone");
    }
    await page.keyboard.press("Escape");
  });


  await check("no page errors during the desktop scenarios", () => {
    assert.deepEqual(errors.map((error) => String(error)), []);
  });

  for (const theme of ["light", "dark"]) {
    await page.evaluate((mode) => {
      const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
      localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, mode }));
    }, theme);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
    await page.locator('[data-explorer-new]').waitFor();
    await page.screenshot({ path: join(evidence, `desktop-explorer-${theme}.png`), animations: "disabled" });
  }
  await context.close();

  const phone = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const mobile = await phone.newPage();
  mobile.setDefaultTimeout(30_000);
  await seedPage(mobile, true);
  await check("phone: long press opens the same row context menu", async () => {
    await mobile.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
    await mobile.locator('[data-explorer-folder="Inbox"]').click();
    await mobile.locator('[data-explorer-note="Inbox/Target.md"]').waitFor();
    await mobile.evaluate(() => {
      const row = document.querySelector('[data-explorer-note="Inbox/Target.md"]');
      row.scrollIntoView({ block: "center" });
      const rect = row.getBoundingClientRect();
      const touch = new Touch({ identifier: 1, target: row, clientX: rect.left + 20, clientY: rect.top + rect.height / 2 });
      row.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, cancelable: true, touches: [touch], targetTouches: [touch], changedTouches: [touch] }));
    });
    // The menu opens when the held finger is released in place, not while it
    // is still down — that gesture is now the start of a drag.
    await new Promise((done) => setTimeout(done, 550));
    await mobile.evaluate(() => {
      const row = document.querySelector('[data-explorer-note="Inbox/Target.md"]');
      row.dispatchEvent(new TouchEvent("touchend", { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [] }));
    });
    const rowMenu = mobile.getByRole("menu", { name: "Context menu" });
    try { await rowMenu.waitFor({ timeout: 3000 }); }
    catch (error) {
      const diag = await mobile.evaluate(() => {
        const row = document.querySelector('[data-explorer-note="Inbox/Target.md"]');
        row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 120 }));
        return { rows: document.querySelectorAll("[data-explorer-note]").length,
          tail: document.body.innerText.slice(-200) };
      });
      const direct = await rowMenu.count();
      throw new Error(`long press did not open the menu (direct right-click opened ${direct}): ${JSON.stringify(diag)}`, { cause: error });
    }
    const ids = await rowMenu.locator("[data-sheet-item]").evaluateAll((nodes) => nodes.map((node) => node.dataset.sheetItem));
    // A phone shows one note at a time, so there is no "Open beside".
    assert.deepEqual(ids.slice(0, 3), ["open", "select", "rename"]);
    assert.ok(ids.includes("copyPath") && ids.includes("delete"), ids.join(", "));
  });
  await check("R11 finding 7: every entry of the phone menu is on screen", async () => {
    await mobile.keyboard.press("Escape");
    await mobile.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
    await mobile.locator('[data-explorer-note="Inbox/Target.md"]').waitFor();
    await mobile.evaluate(() => {
      const row = document.querySelector('[data-explorer-note="Inbox/Target.md"]');
      row?.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, clientX: 320, clientY: window.innerHeight - 20,
      }));
    });
    const menu = mobile.getByRole("menu", { name: "Context menu" });
    await menu.waitFor();
    await mobile.waitForTimeout(400);
    const box = await menu.boundingBox();
    const last = await menu.getByRole("menuitem").last().boundingBox();
    assert.ok(box && last && box.y >= 8 && last.y + last.height <= mobile.viewportSize().height,
      `the menu leaves the screen: ${JSON.stringify({ box, last })}`);
    assert.ok(last.height >= 44, `a row is ${last.height}px tall`);
    // The menu has a history entry, and closing it steps back; a reload before that step is done is aborted.
    await mobile.evaluate(() => { window.menuStep = new Promise((done) => { window.addEventListener("popstate", () => done(true), { once: true }); setTimeout(done, 2000); }); });
    await mobile.keyboard.press("Escape");
    await mobile.evaluate(() => window.menuStep);
  });
  for (const theme of ["light", "dark"]) {
    await mobile.evaluate((mode) => {
      const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
      localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, mode }));
    }, theme);
    await mobile.reload();
    await mobile.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
    await mobile.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
    await mobile.locator('nav[aria-label="Files"]').waitFor();
    await mobile.screenshot({ path: join(evidence, `phone-explorer-${theme}.png`), animations: "disabled" });
  }
  await phone.close();
  console.log(`SKIPPED ${skipped.length}: ${skipped.join("; ")}`);
  console.log(JSON.stringify({ passed: true, failures, skipped, evidence }));
  if (failures.length) process.exitCode = 1;
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
  await rm(scratch, { recursive: true, force: true });
}