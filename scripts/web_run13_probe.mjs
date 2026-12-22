#!/usr/bin/env node
// Dana run 13 findings 3, 4, 11 and 12 against the real built web app on a
// synthetic OPFS vault. CDP touch events at 412x915, menus at 1440x900, both
// Glacier themes. Run through scripts/run_heavy.sh --exclusive --wait.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
const evidence = join(root, "test-results", "run13-menu-drag");
await mkdir(evidence, { recursive: true });
const require = createRequire(join(root, "apps/web/package.json"));
const { chromium } = require("playwright");
const scratch = await mkdtemp(join(tmpdir(), "run13-menu-drag-"));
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
async function check(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); }
  catch (error) { failures.push(`${name}: ${error.message ?? error}`); console.error(`FAIL ${name}: ${error.message ?? error}`); }
}

const seed = {
  "Inbox/Welcome capture.md": "# Welcome capture\r\nTouch body.\r\n",
  "People/Routine.md": "# Routine\r\nKeep me.\r\n",
  "Keep.md": "# Keep\r\nUntouched.\r\n",
};
const source = "Inbox/Welcome capture.md";
const target = "People/Welcome capture.md";
const bytes = (page, path) => page.evaluate(async (at) => {
  try {
    const found = await window.pkmSpike.store.read(at);
    return found ? Array.from(found.bytes) : null;
  } catch { return null; }
}, path);
const text = async (page, path) => {
  const value = await bytes(page, path);
  return value === null ? null : Buffer.from(value).toString("utf8");
};
const seedPage = async (page) => {
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
  await page.evaluate(async (files) => {
    await Promise.all(Object.entries(files).map(([path, value]) =>
      window.pkmSpike.store.put(path, new TextEncoder().encode(value))));
  }, seed);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
  await page.locator('nav[aria-label="Files"]').waitFor();
};
const expand = async (page, folder, child) => {
  const row = page.locator(`[data-explorer-folder="${folder}"]`);
  await row.waitFor();
  if (await row.getAttribute("aria-expanded") === "false") await row.click();
  if (child) await page.locator(`[data-explorer-note="${child}"]`).waitFor();
};
const contextMenuOn = async (page, selector, x = 120, y = 30) => {
  await page.evaluate(({ selector, x, y }) => {
    const element = document.querySelector(selector);
    if (!element) throw new Error(`no element for ${selector}`);
    element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y }));
  }, { selector, x, y });
  await page.locator(".app-context-menu").waitFor();
};
const menuRows = (page) => page.locator(".app-context-menu [data-menu-command]").evaluateAll((nodes) => nodes.map((node) => {
  const box = node.getBoundingClientRect();
  return { id: node.dataset.menuCommand, name: node.getAttribute("aria-label"),
    text: node.innerText.trim(), shortcut: node.querySelector("kbd")?.textContent ?? "",
    display: getComputedStyle(node).display, y: Math.round(box.y), height: Math.round(box.height) };
}));
const setTheme = async (page, theme) => {
  await page.evaluate((mode) => {
    const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
    localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, mode }));
  }, theme);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
  await page.locator('nav[aria-label="Files"]').waitFor();
};
const waitBytes = async (page, path, wanted, label) => {
  const deadline = Date.now() + 12_000;
  for (;;) {
    const actual = await text(page, path);
    if (actual === wanted) return;
    if (Date.now() >= deadline) throw new Error(`${label}: ${path} is ${JSON.stringify(actual)}, wanted ${JSON.stringify(wanted)}`);
    await new Promise((done) => setTimeout(done, 100));
  }
};

try {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await desktop.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error));
  await seedPage(page);
  await expand(page, "Inbox", source);
  await page.locator('[data-explorer-note="Inbox/Welcome capture.md"]').click();
  await page.locator(".workspace-new-tab").click();

  for (const theme of ["light", "dark"]) {
    await check(`R13-3/4: tab menu rows and shortcuts at 1440x900 ${theme}`, async () => {
      await setTheme(page, theme);
      await expand(page, "Inbox", source);
      await page.locator('[data-explorer-note="Inbox/Welcome capture.md"]').click();
      await page.locator(".workspace-new-tab").click();
      await contextMenuOn(page, '[data-workspace-tab="file:Inbox/Welcome capture.md"]');
      const rows = await menuRows(page);
      const close = rows.find((row) => row.id === "close");
      const trash = rows.find((row) => row.id === "delete");
      assert.equal(close.name, "Close", `Close accessible name: ${JSON.stringify(close)}`);
      assert.equal(trash.name, "Delete (to Trash)", `Trash accessible name: ${JSON.stringify(trash)}`);
      assert.equal(close.shortcut, "", "Close shows no shortcut");
      assert.equal(trash.shortcut, "", "Trash shows no shortcut on a tab");
      const deletes = rows.filter((row) => row.shortcut === "Delete");
      assert.equal(deletes.length, 0, "no key is advertised twice in one menu");
      assert.ok(rows.every((row) => row.display === "flex"), `menu buttons are rows: ${JSON.stringify(rows)}`);
      assert.equal(new Set(rows.map((row) => row.y)).size, rows.length, "each menu item owns its own row");
      const dividers = await page.locator(".app-context-menu [data-menu-divider]").evaluateAll((nodes) => nodes.map((node) => node.dataset.menuDivider));
      assert.ok(dividers.includes("app-editing") && dividers.includes("undo-cut"), `dividers: ${dividers}`);
      const inner = await page.locator(".app-context-menu").innerText();
      assert.ok(!/UndoRedo/.test(inner) && !/CutCopyPasteSelect all/.test(inner), `glued editing group: ${JSON.stringify(inner)}`);
      await page.screenshot({ path: join(evidence, `tab-menu-1440x900-${theme}.png`), animations: "disabled" });
      await page.keyboard.press("Escape");
    });
  }

  await check("R13-4: a note-row menu has one labelled Undo and a real Delete hint", async () => {
    await setTheme(page, "light");
    await expand(page, "Inbox", source);
    await expand(page, "People", "People/Routine.md");
    // Seed a real action: with nothing to undo the Undo entry must be hidden.
    await contextMenuOn(page, '[data-explorer-note="People/Routine.md"]', 140, 260);
    await page.locator('[data-menu-command="delete"]').click();
    await page.locator(".trash-undo").waitFor();
    await contextMenuOn(page, '[data-explorer-note="Inbox/Welcome capture.md"]', 140, 220);
    const rows = await menuRows(page);
    const trash = rows.find((row) => row.id === "delete");
    assert.equal(trash.shortcut, "Delete", "the Explorer row handles Delete");
    assert.equal(trash.name, "Delete (to Trash)");
    const undo = rows.find((row) => row.id === "explorerUndo");
    assert.equal(undo?.name, "Undo delete", `named Undo: ${JSON.stringify(undo)}`);
    const inner = await page.locator(".app-context-menu").innerText();
    assert.ok(/Undo delete\nRedo/.test(inner) && /Cut\nCopy\nPaste\nSelect all/.test(inner), `rows: ${JSON.stringify(inner)}`);
    await page.screenshot({ path: join(evidence, "note-menu-1440x900-light.png"), animations: "disabled" });
    await page.keyboard.press("Escape");
    await page.locator(".trash-undo").click();
    await page.locator('[data-explorer-note="People/Routine.md"]').waitFor();
  });

  await check("R13-12: a mouse move and F2 rename keep named, revision-checked Undo", async () => {
    // The desktop HTML5 drag path is already exercised by the Explorer
    // harness; here the point is that its named Undo still works. Dispatch
    // the same events that harness uses so CI load cannot swallow a drag.
    const dragged = await page.evaluate(({ path, folder }) => {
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
    }, { path: source, folder: "People" });
    assert.equal(dragged, source, "the Explorer drag carried the note path");
    await waitBytes(page, target, seed[source], "mouse move");
    assert.equal((await page.locator("[data-explorer-undo]").innerText()).trim(), "Undo move");
    await page.locator("[data-explorer-undo]").click();
    await waitBytes(page, source, seed[source], "mouse move undo");
    await page.locator('[data-explorer-note="Keep.md"]').focus();
    await page.keyboard.press("F2");
    await page.locator("[data-explorer-inline]").fill("Renamed note");
    await page.keyboard.press("Enter");
    await waitBytes(page, "Renamed note.md", seed["Keep.md"], "rename");
    assert.equal((await page.locator("[data-explorer-undo]").innerText()).trim(), "Undo rename");
    await page.locator("[data-explorer-undo]").click();
    await waitBytes(page, "Keep.md", seed["Keep.md"], "rename undo");
  });

  await check("R13-12: a created note can be undone to Trash", async () => {
    if (await page.locator("[data-explorer-undo]").count()) {
      await page.locator("[data-explorer-undo]").click();
      await page.locator("[data-explorer-undo]").waitFor({ state: "detached" });
    }
    const before = await page.evaluate(() => window.pkmSpike.store.list());
    await page.locator("[data-explorer-new]").click();
    await page.locator('[data-command="newNote"]').click();
    const deadline = Date.now() + 12_000;
    let made = "";
    while (!made && Date.now() < deadline) {
      const after = await page.evaluate(() => window.pkmSpike.store.list());
      made = after.find((path) => !before.includes(path) && !path.startsWith(".trash/")) ?? "";
      if (!made) await new Promise((done) => setTimeout(done, 100));
    }
    assert.ok(made, "New note created a file");
    await page.locator("[data-explorer-undo]").waitFor();
    assert.equal((await page.locator("[data-explorer-undo]").innerText()).trim(), "Undo create");
    await page.locator("[data-explorer-undo]").click();
    await page.waitForFunction((path) => window.pkmSpike.store.list().then((paths) => !paths.includes(path)), made);
  });

  await check("R13-12: Ctrl+Z restores a deleted note with its exact bytes and keeps other bytes", async () => {
    await contextMenuOn(page, '[data-explorer-note="People/Routine.md"]', 140, 260);
    await page.locator('[data-menu-command="delete"]').click();
    await page.locator(".trash-undo").waitFor();
    await page.locator('[data-explorer-empty="root"]').click();
    await page.keyboard.press("Control+z");
    await page.locator('[data-explorer-note="People/Routine.md"]').waitFor();
    assert.equal(await text(page, "People/Routine.md"), seed["People/Routine.md"], "restored bytes are exact");
    assert.equal(await text(page, "Keep.md"), seed["Keep.md"], "outside bytes untouched");
    assert.equal(await text(page, source), seed[source], "other note untouched");
    await page.screenshot({ path: join(evidence, "undo-ctrl-z-1440x900-light.png"), animations: "disabled" });
  });

  await check("R13-12: the empty-area menu names Undo delete and restores a second deletion", async () => {
    await contextMenuOn(page, '[data-explorer-note="People/Routine.md"]', 140, 260);
    await page.locator('[data-menu-command="delete"]').click();
    await page.locator(".trash-undo").waitFor();
    await contextMenuOn(page, '[data-explorer-empty="root"]', 120, 700);
    const rows = await menuRows(page);
    const undo = rows.find((row) => row.id === "explorerUndo");
    assert.equal(undo?.name, "Undo delete", `named Undo: ${JSON.stringify(undo)}`);
    await page.locator('[data-menu-command="explorerUndo"]').dispatchEvent("click");
    await page.locator('[data-explorer-note="People/Routine.md"]').waitFor();
    assert.equal(await text(page, "People/Routine.md"), seed["People/Routine.md"]);
  });
  await check("R13-12: inside a note editor Ctrl+Z stays text undo, not Explorer undo", async () => {
    // Leave an Explorer action pending, then edit a different note. The text
    // undo must consume only the typed text and leave the pending Trash undo.
    await contextMenuOn(page, '[data-explorer-note="People/Routine.md"]', 140, 260);
    await page.locator('[data-menu-command="delete"]').click();
    await page.locator(".trash-undo").waitFor();
    await page.locator('[data-explorer-note="Keep.md"]').click();
    await page.locator(".preview .unit").first().waitFor();
    const unit = page.locator(".preview .unit", { hasText: "Untouched" }).first();
    await unit.click();
    await unit.evaluate((element) => {
      const text = element.querySelector("p, h1, h2, h3, .u-text") ?? element;
      const range = document.createRange();
      range.selectNodeContents(text);
      range.collapse(false);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await page.keyboard.type("ZZUNDO");
    const waitText = async (wanted, present) => {
      const deadline = Date.now() + 12_000;
      for (;;) {
        const value = (await text(page, "Keep.md")) ?? "";
        if (value.includes(wanted) === present) return;
        if (Date.now() >= deadline) throw new Error(`${wanted} present=${present}: ${JSON.stringify(value)}`);
        await new Promise((done) => setTimeout(done, 100));
      }
    };
    await waitText("ZZUNDO", true);
    await page.keyboard.press("Control+z");
    await waitText("ZZUNDO", false);
    assert.equal(await page.locator(".trash-undo").count(), 1, "the Explorer undo is still pending");
    assert.equal(await page.locator('[data-explorer-note="People/Routine.md"]').count(), 0,
      "the text undo did not restore the deleted note");
    await page.locator(".trash-undo").click();
    await page.locator('[data-explorer-note="People/Routine.md"]').waitFor();
  });
  await desktop.close();

  for (const theme of ["light", "dark"]) {
    const phone = await browser.newContext({
      viewport: { width: 412, height: 915 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true,
      colorScheme: theme === "dark" ? "dark" : "light",
    });
    const mobile = await phone.newPage();
    mobile.setDefaultTimeout(10_000);
    const mobileErrors = [];
    mobile.on("pageerror", (error) => mobileErrors.push(error));
    await mobile.goto(url);
    await mobile.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
    await mobile.evaluate(async (files) => {
      await Promise.all(Object.entries(files).map(([path, value]) =>
        window.pkmSpike.store.put(path, new TextEncoder().encode(value))));
    }, seed);
    await mobile.reload();
    await mobile.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
    await mobile.evaluate((mode) => {
      const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
      localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, mode }));
    }, theme);
    await mobile.reload();
    await mobile.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
    await mobile.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
    await mobile.locator('nav[aria-label="Files"]').waitFor();
    await expand(mobile, "Inbox", source);
    await expand(mobile, "People", "People/Routine.md");
    const cdp = await phone.newCDPSession(mobile);
    const touch = async (type, x, y) => cdp.send("Input.dispatchTouchEvent", {
      type, touchPoints: type === "touchEnd" ? [] : [{ x, y }],
    });
    const centre = async (selector) => {
      const box = await mobile.locator(selector).boundingBox();
      assert.ok(box, `no box for ${selector}`);
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const ensureExplorer = async () => {
      if (await mobile.locator('nav[aria-label="Files"]').isVisible().catch(() => false)) return;
      if (await mobile.locator(".phone-doc").count()) {
        await mobile.locator('.phone-pill button[aria-label="Back"]').click();
      }
      await mobile.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
      await mobile.locator('nav[aria-label="Files"]').waitFor();
      await expand(mobile, "Inbox", source);
    };
    const drag = async (from, to, holdMs = 600, escape = false) => {
      await touch("touchStart", from.x, from.y);
      await new Promise((done) => setTimeout(done, holdMs));
      for (let step = 1; step <= 14; step += 1) {
        await touch("touchMove", from.x + ((to.x - from.x) * step) / 14, from.y + ((to.y - from.y) * step) / 14);
      }
      if (escape) await mobile.keyboard.press("Escape");
      await touch("touchEnd", to.x, to.y);
    };

    await check(`R13-11: real touch drag moves the note into a folder at 412x915 ${theme}`, async () => {
      const from = await centre('[data-explorer-note="Inbox/Welcome capture.md"]');
      const to = await centre('[data-explorer-folder="People"]');
      await touch("touchStart", from.x, from.y);
      await new Promise((done) => setTimeout(done, 600));
      assert.ok(await mobile.locator("[data-touch-drag-ghost]").isVisible(), "the long press shows a drag ghost");
      for (let step = 1; step <= 14; step += 1) {
        await touch("touchMove", from.x + ((to.x - from.x) * step) / 14, from.y + ((to.y - from.y) * step) / 14);
      }
      assert.ok(await mobile.locator('[data-explorer-folder="People"]').evaluate((node) => node.classList.contains("is-drop-target")),
        "the folder under the finger is highlighted");
      await mobile.screenshot({ path: join(evidence, `touch-drag-ghost-412x915-${theme}.png`), animations: "disabled" });
      await touch("touchEnd", to.x, to.y);
      await waitBytes(mobile, target, seed[source], "touch drag");
      assert.equal(await text(mobile, source), null, "the source note has moved");
      await mobile.locator('[data-explorer-note="People/Welcome capture.md"]').waitFor();
      await mobile.screenshot({ path: join(evidence, `touch-drag-moved-412x915-${theme}.png`), animations: "disabled" });
      // Undo through the same revision-checked path as a mouse move.
      await mobile.locator("[data-explorer-undo]").click();
      await waitBytes(mobile, source, seed[source], "touch drag undo");
      assert.equal(await text(mobile, target), null, "undo moved the note back");
    });

    await check(`R13-11: a tap, a quick scroll and Esc do not start a drag (${theme})`, async () => {
      await ensureExplorer();
      // A hold suppresses the tap that follows it for a short while.
      await new Promise((done) => setTimeout(done, 900));
      const from = await centre('[data-explorer-note="Inbox/Welcome capture.md"]');
      await touch("touchStart", from.x, from.y);
      await touch("touchEnd", from.x, from.y);
      await new Promise((done) => setTimeout(done, 300));
      await ensureExplorer();
      await drag(from, { x: from.x + 20, y: from.y + 200 }, 120);
      assert.equal(await text(mobile, source), seed[source], "a quick scroll leaves the note where it was");
      assert.equal(await mobile.locator("[data-touch-drag-ghost]").count(), 0, "no ghost for a scroll");
      const to = await centre('[data-explorer-folder="People"]');
      await drag(from, to, 600, true);
      assert.equal(await text(mobile, source), seed[source], "Escape cancels the drag");
      assert.equal(await text(mobile, target), null, "no note was moved");
    });

    await check(`R13-11: a long press released in place opens the menu, not a move (${theme})`, async () => {
      await ensureExplorer();
      const from = await centre('[data-explorer-note="Inbox/Welcome capture.md"]');
      await touch("touchStart", from.x, from.y);
      await new Promise((done) => setTimeout(done, 650));
      assert.ok(await mobile.locator("[data-touch-drag-ghost]").isVisible(), "the hold shows the ghost");
      await touch("touchEnd", from.x, from.y);
      const menu = mobile.getByRole("menu", { name: "Context menu" });
      await menu.waitFor();
      assert.equal(await mobile.locator("[data-touch-drag-ghost]").count(), 0,
        "releasing in place clears the drag ghost");
      assert.equal(await menu.locator('[data-sheet-item="delete"]').count(), 1, "the same row menu is open");
      assert.equal(await text(mobile, source), seed[source], "holding in place never moves the note");
      await mobile.screenshot({ path: join(evidence, `touch-longpress-menu-412x915-${theme}.png`), animations: "disabled" });
      await mobile.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      assert.deepEqual(mobileErrors, [], `page errors: ${mobileErrors.map((error) => error.message).join("; ")}`);
    });
    await phone.close();
  }
  assert.deepEqual(errors, [], `desktop page errors: ${errors.map((error) => error.message).join("; ")}`);
  console.log(JSON.stringify({ passed: failures.length === 0, failures, evidence }));
  if (failures.length) process.exitCode = 1;
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
  await rm(scratch, { recursive: true, force: true });
}