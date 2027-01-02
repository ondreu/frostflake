#!/usr/bin/env node
// Slice 2 conventional UI on a synthetic OPFS vault: tab and link context
// menus, their shortcuts, the Explorer handover for rename/trash/reveal, and
// pointer-anchored placement on desktop and phone. Real built UI, no real disk.
// Run through scripts/run_heavy.sh --exclusive --wait.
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
const evidence = join(root, "test-results", "ui-slice2");
await mkdir(evidence, { recursive: true });
const require = createRequire(join(root, "apps/web/package.json"));
const { chromium } = require("playwright");
const scratch = await mkdtemp(join(tmpdir(), "ui-slice2-"));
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
  "Inbox/Target.md": "# Target\r\nBody of the target.\r\n",
  "Projects/Plan.md": "# Plan\r\nSee [[Target]] for the target.\r\n",
  "Keep.md": "# Keep\r\nLink: [[Plan]]\r\n",
  "Untouched.md": "# Untouched\r\nLine one.\r\nLine two.\r\n",
};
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
const openNote = async (page, path) => {
  const folderName = path.includes("/") ? path.split("/")[0] : null;
  if (folderName) await expandFolder(page, folderName);
  await page.locator(`[data-explorer-note="${path}"]`).click();
  // A root note with a heading in its body has no visible DocHeader title;
  // the settled contract is the active file tab.
  await page.locator(`[data-workspace-tab="file:${path}"][data-active="true"]`).waitFor();
  await page.locator(".doc-scroll:visible").waitFor();
};
const expandFolder = async (page, folderName) => {
  const folder = page.locator(`[data-explorer-folder="${folderName}"]`);
  await folder.waitFor();
  if (await folder.getAttribute("aria-expanded") === "false") await folder.click();
};
const newTab = async (page) => {
  const before = await page.locator("[data-workspace-tab]").count();
  await page.locator(".workspace-new-tab").click();
  await page.waitForFunction((count) => document.querySelectorAll("[data-workspace-tab]").length === count + 1, before);
};
const contextMenuOn = async (page, selector, x, y) => {
  await page.evaluate(({ selector, x, y }) => {
    const element = document.querySelector(selector);
    if (!element) throw new Error(`no element for ${selector}`);
    element.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, clientX: x, clientY: y,
    }));
  }, { selector, x, y });
  await page.locator(".app-context-menu").waitFor();
};
const contextMenuVisible = async (page, selector, x, y) => {
  await page.evaluate(({ selector, x, y }) => {
    const element = Array.from(document.querySelectorAll(selector)).find((candidate) => {
      const rect = candidate.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    if (!element) throw new Error(`no visible element for ${selector}`);
    element.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, clientX: x, clientY: y,
    }));
  }, { selector, x, y });
  await page.locator(".app-context-menu").waitFor();
};
const diag = (page) => page.evaluate(() => ({
  tabs: Array.from(document.querySelectorAll("[data-workspace-tab]"), (element) => ({
    id: element.dataset.workspaceTab, active: element.dataset.active,
  })),
  headers: Array.from(document.querySelectorAll(".note-header"), (element) => {
    const rect = element.getBoundingClientRect();
    return { path: element.dataset.path, height: rect.height, y: rect.y };
  }),
  menu: (() => {
    const element = document.querySelector(".app-context-menu");
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return { style: element.getAttribute("style"), x: rect.x, y: rect.y, width: rect.width, height: rect.height,
      scrollTop: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight,
      items: Array.from(element.querySelectorAll("[data-menu-command]"), (item) => {
        const box = item.getBoundingClientRect();
        return { id: item.dataset.menuCommand, x: box.x, y: box.y, width: box.width, height: box.height };
      }) };
  })(),
  tail: document.body.innerText.slice(-200),
  header: (() => {
    const heading = document.querySelector(".note-header");
    if (!heading) return null;
    const style = getComputedStyle(heading);
    const chain = [];
    let parent = heading.parentElement;
    while (parent && chain.length < 6) {
      chain.push({ cls: String(parent.className).slice(0, 60), display: getComputedStyle(parent).display,
        height: parent.getBoundingClientRect().height });
      parent = parent.parentElement;
    }
    return { display: style.display, visibility: style.visibility, height: heading.getBoundingClientRect().height, chain };
  })(),
}));
// The generic editing group shares the menu with app entries; assertions
// about an app's own entries filter those six generic rows out.
const EDITING_IDS = new Set(["undo", "explorerUndo", "redo", "cut", "copy", "paste", "selectAll"]);
const appIds = async (page) => (await menuCommands(page)).map((entry) => entry.id)
  .filter((id) => !EDITING_IDS.has(id));
const menuCommands = (page) => page.locator(".app-context-menu [data-menu-command]")
  .evaluateAll((nodes) => nodes.map((node) => ({
    id: node.dataset.menuCommand,
    label: node.innerText.trim(),
    disabled: node.disabled,
    app: node.hasAttribute("data-explorer-command"),
    shortcut: node.querySelector("kbd")?.textContent ?? "",
  })));

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.addInitScript(() => {
    window.__copied = "";
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async (value) => { window.__copied = value; },
      readText: async () => "",
    } });
  });
  await seedPage(page);
  await openNote(page, "Projects/Plan.md");
  // Navigation replaces the active tab; + adds a view tab beside the note.
  await newTab(page);

  await check("tab menu has the conventional actions, with only real shortcuts", async () => {
    const tab = '[data-workspace-tab="file:Projects/Plan.md"]';
    await contextMenuOn(page, tab, 120, 30);
    const entries = await menuCommands(page);
    const ids = entries.map((entry) => entry.id);
    for (const id of ["close", "closeOthers", "closeToRight", "copyPath", "reveal", "rename", "delete"]) {
      assert.ok(ids.includes(id), `missing ${id}: ${ids.join(",")}`);
    }
    assert.equal(entries.find((entry) => entry.id === "pin"), undefined, "no pin without tab pin support");
    assert.equal(entries.find((entry) => entry.id === "close").shortcut, "",
      "Close shows no shortcut: the app does not handle Ctrl+W");
    assert.equal(entries.find((entry) => entry.id === "rename").shortcut, "", "F2 renames a row of the Explorer, not a tab");
    assert.equal(entries.find((entry) => entry.id === "delete").shortcut, "",
      "Delete on a tab closes it, so Trash cannot advertise that key");
    assert.ok(!entries.some((entry) => /Ctrl\+W|Cmd\+W/i.test(entry.shortcut)), "no browser-conflicting Ctrl+W");
    await page.screenshot({ path: join(evidence, "tab-menu-desktop-light-comfortable.png"), animations: "disabled" });
    await page.keyboard.press("Escape");
  });

  await check("R12 finding 2: a two-tab menu shrinks to its longest row on desktop", async () => {
    assert.equal(await page.locator("[data-workspace-tab]").count(), 2, "two tabs are open");
    await contextMenuOn(page, '[data-workspace-tab="file:Projects/Plan.md"]', 120, 30);
    const box = await page.locator(".app-context-menu").boundingBox();
    assert.ok(box, "the menu is visible");
    assert.ok(box.width >= 190 && box.width < 340,
      `the two-tab menu is ${box.width}px wide, expected 190-340: ${JSON.stringify(box)}`);
    await page.screenshot({ path: join(evidence, "r12-tab-menu-width-1440x900-light.png"), animations: "disabled" });
    await page.keyboard.press("Escape");
  });

  await check("copy path and Reveal in Explorer hand over to the existing row", async () => {
    await contextMenuOn(page, '[data-workspace-tab="file:Projects/Plan.md"]', 120, 30);
    await page.locator('[data-menu-command="copyPath"]').click();
    assert.equal(await page.evaluate(() => window.__copied), "Projects/Plan.md");
    await contextMenuOn(page, '[data-workspace-tab="file:Projects/Plan.md"]', 120, 30);
    await page.locator('[data-menu-command="reveal"]').click();
    await page.locator('[data-explorer-note="Projects/Plan.md"][aria-current="true"]').waitFor();
    assert.equal(await page.locator('[data-explorer-note="Projects/Plan.md"].is-selected').count(), 1);
  });

  await check("view tabs only offer the actions that apply to a view", async () => {
    await contextMenuOn(page, '[data-workspace-tab^="hearth"]', 120, 30);
    const ids = await appIds(page);
    assert.deepEqual(ids, ["close", "closeOthers"], "a last view tab has no tab to its right");
    await page.keyboard.press("Escape");
  });

  await check("close others and close to the right keep the chosen tab", async () => {
    assert.equal(await page.locator("[data-workspace-tab]").count(), 2);
    await page.locator('[data-workspace-tab="file:Projects/Plan.md"] [role="tab"]').click();
    await contextMenuOn(page, '[data-workspace-tab="file:Projects/Plan.md"]', 120, 30);
    await page.locator('[data-menu-command="closeOthers"]').click();
    await page.waitForFunction(() => document.querySelectorAll("[data-workspace-tab]").length === 1);
    await page.locator('.note-header[data-path="Projects/Plan.md"]:visible').waitFor();
    assert.equal(await page.locator('[data-workspace-tab="file:Projects/Plan.md"]').count(), 1, "the chosen tab stays");
    await newTab(page);
    try { await openNote(page, "Keep.md"); }
    catch (error) { throw new Error(`Keep.md did not open: ${JSON.stringify(await diag(page))}`, { cause: error }); }
    assert.equal(await page.locator('[data-workspace-tab="file:Keep.md"]').count(), 1, "Keep tab is open");
    await page.locator('[data-workspace-tab="file:Projects/Plan.md"] [role="tab"]').click();
    await contextMenuOn(page, '[data-workspace-tab="file:Projects/Plan.md"]', 120, 30);
    await page.locator('[data-menu-command="closeToRight"]').click();
    await page.waitForFunction(() => document.querySelectorAll("[data-workspace-tab]").length === 1);
    await page.locator('.note-header[data-path="Projects/Plan.md"]:visible').waitFor();
    assert.equal(await page.locator('[data-workspace-tab="file:Projects/Plan.md"]').count(), 1, "the left tab stays");
  });

  const untouchedBefore = await Promise.all(["Inbox/Target.md", "Projects/Plan.md", "Untouched.md"]
    .map((path) => text(page, path)));
  await check("Rename in the tab menu uses the Explorer inline row and preserves other bytes", async () => {
    await newTab(page);
    try { await openNote(page, "Keep.md"); }
    catch (error) { throw new Error(`Keep.md did not open for rename: ${JSON.stringify(await diag(page))}`, { cause: error }); }
    await contextMenuOn(page, '[data-workspace-tab="file:Keep.md"]', 120, 30);
    await page.locator('[data-menu-command="rename"]').click();
    const input = page.locator("[data-explorer-inline]");
    await input.waitFor();
    await input.fill("Kept");
    await input.press("Enter");
    await page.locator('[data-explorer-note="Kept.md"]').waitFor();
    assert.equal(await text(page, "Keep.md"), null, "old path is gone");
    assert.ok((await text(page, "Kept.md")).includes("# Keep"), "the note bytes moved with the name");
    const after = await Promise.all(["Inbox/Target.md", "Projects/Plan.md", "Untouched.md"]
      .map((path) => text(page, path)));
    assert.deepEqual(after, untouchedBefore, "notes outside the rename kept their exact bytes");
  });

  await check("Trash in the tab menu is undoable and keeps other notes byte-exact", async () => {
    await contextMenuOn(page, '[data-workspace-tab="file:Kept.md"]', 120, 30);
    await page.locator('[data-menu-command="delete"]').click();
    await page.locator("[data-trash-undo]").waitFor();
    assert.equal(await text(page, "Kept.md"), null, "the note is in Trash, not gone");
    const after = await Promise.all(["Inbox/Target.md", "Projects/Plan.md", "Untouched.md"]
      .map((path) => text(page, path)));
    assert.deepEqual(after, untouchedBefore, "notes outside the trash kept their exact bytes");
    await page.locator("[data-trash-undo]").click();
    let restored = null;
    for (let attempt = 0; attempt < 40 && !restored; attempt += 1) {
      restored = await text(page, "Kept.md");
      if (!restored) await new Promise((done) => setTimeout(done, 100));
    }
    assert.ok(restored && restored.includes("# Keep"), "Undo restored the exact note");
  });

  await check("link menu opens a wikilink through the renderer's own handler", async () => {
    await openNote(page, "Projects/Plan.md");
    const link = page.locator("button.wikilink:visible").first();
    await link.waitFor();
    const box = await link.boundingBox();
    assert.ok(box && box.y >= 0 && box.y < 900, `the wikilink is outside the viewport: ${JSON.stringify(box)}`);
    await contextMenuVisible(page, "button.wikilink", box.x + 10, box.y + 10);
    await page.locator(".app-context-menu").waitFor();
    const menuBox = await page.locator(".app-context-menu").boundingBox();
    const style = await page.locator(".app-context-menu").getAttribute("style");
    assert.ok(menuBox && menuBox.y >= 0 && menuBox.y + menuBox.height <= 900 && menuBox.x >= 0 && menuBox.x + menuBox.width <= 1440,
      `the link menu is outside the viewport: ${JSON.stringify({ menuBox, box, style })}`);
    const ids = await appIds(page);
    assert.deepEqual(ids, ["openLink", "openLinkBeside", "copyLink", "embed", "card"]);
    await page.locator('[data-menu-command="copyLink"]').click().catch(async (error) => {
      throw new Error(`copyLink unreachable: ${JSON.stringify(await diag(page))}`, { cause: error });
    });
    assert.equal(await page.evaluate(() => window.__copied), "Target");
    await contextMenuVisible(page, "button.wikilink", box.x + 10, box.y + 10);
    await page.locator('[data-menu-command="openLink"]').click();
    await page.locator('.note-header[data-path="Inbox/Target.md"]').waitFor();
  });

  await check("a menu opened near the bottom flips above the pointer", async () => {
    await page.evaluate(() => document.body.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, clientX: 700, clientY: 872,
    })));
    const menu = page.locator(".app-context-menu");
    await menu.waitFor();
    const box = await menu.boundingBox();
    assert.ok(box, "the menu is visible");
    assert.ok(box.y > 100, `the menu jumped to the window top: ${JSON.stringify(box)}`);
    assert.ok(box.y + box.height <= 873, `the menu did not flip above the pointer: ${JSON.stringify(box)}`);
  });

  for (const theme of ["light", "dark"]) {
    for (const density of ["comfortable", "compact"]) {
      await check(`tab menu renders at 1440x900 ${theme}/${density}`, async () => {
        await page.evaluate(({ theme, density }) => {
          const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
          localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, mode: theme, density }));
        }, { theme, density });
        await page.reload();
        await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
        await page.locator('nav[aria-label="Files"]').waitFor();
        await openNote(page, "Projects/Plan.md");
        await contextMenuOn(page, '[data-workspace-tab="file:Projects/Plan.md"]', 120, 30);
        await page.screenshot({ path: join(evidence, `tab-menu-1440x900-${theme}-${density}.png`), animations: "disabled" });
        await page.keyboard.press("Escape");
      });
    }
  }

  const phone = await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });
  const mobile = await phone.newPage();
  mobile.setDefaultTimeout(30_000);
  await seedPage(mobile, true);
  /** The menu opens from the bottom edge, inside the screen, with rows a thumb can hit. */
  const sheetFits = async (page) => {
    const menu = page.getByRole("menu", { name: "Context menu" });
    await menu.waitFor();
    await page.waitForTimeout(400);
    const screen = page.viewportSize();
    const sheet = await page.locator(".phone-sheet").boundingBox();
    const last = await menu.getByRole("menuitem").last().boundingBox();
    assert.ok(sheet.y >= 8 && Math.abs(sheet.y + sheet.height - screen.height) <= 1 && sheet.width === screen.width,
      `the sheet is not at the bottom edge: ${JSON.stringify(sheet)}`);
    assert.ok(last.height >= 44 && last.y + last.height <= screen.height, `the last row is off screen: ${JSON.stringify(last)}`);
  };
  await check("the phone menu is a bottom sheet with every entry on screen", async () => {
    await mobile.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
    await expandFolder(mobile, "Inbox");
    await mobile.locator('[data-explorer-note="Inbox/Target.md"]').waitFor();
    await mobile.evaluate(() => {
      const row = document.querySelector('[data-explorer-note="Inbox/Target.md"]');
      row.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, clientX: 320, clientY: window.innerHeight - 40,
      }));
    });
    await sheetFits(mobile);
    await mobile.screenshot({ path: join(evidence, "context-menu-phone-412x915-light.png"), animations: "disabled" });
  });
  await check("the phone menu fits in the dark theme too", async () => {
    await mobile.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
      localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, mode: "dark" }));
    });
    await mobile.reload();
    await mobile.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
    await mobile.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
    await expandFolder(mobile, "Inbox");
    await mobile.locator('[data-explorer-note="Inbox/Target.md"]').waitFor();
    await mobile.evaluate(() => {
      const row = document.querySelector('[data-explorer-note="Inbox/Target.md"]');
      row.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, clientX: 320, clientY: window.innerHeight - 40,
      }));
    });
    await sheetFits(mobile);
    await mobile.screenshot({ path: join(evidence, "context-menu-phone-412x915-dark.png"), animations: "disabled" });
  });

  await check("R12 finding 3: Back from a note created in Explorer returns to Explorer", async () => {
    await mobile.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
      localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, mode: "light" }));
    });
    await mobile.reload();
    await mobile.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
    await mobile.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
    await mobile.locator('nav[aria-label="Files"]').waitFor();
    // Every screen has an entry of its own, so what lies under the note is the
    // Explorer it was opened from, also after going round by another tab.
    await mobile.getByRole("navigation", { name: "Main" }).getByRole("button", { name: /^Tasks/ }).click();
    await mobile.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
    await mobile.locator('nav[aria-label="Files"]').waitFor();
    await mobile.getByRole("button", { name: "Add", exact: true }).click();
    await mobile.locator(".phone-capture").getByRole("button", { name: "New note", exact: true }).click();
    const noteDialog = mobile.getByRole("dialog", { name: "New note" });
    await noteDialog.waitFor();
    await noteDialog.locator("input").fill("R12 Back Note");
    await noteDialog.getByRole("button", { name: "Create note" }).click();
    await mobile.locator(".phone-doc").waitFor();
    await mobile.screenshot({ path: join(evidence, "r12-phone-note-from-explorer-light.png"), animations: "disabled" });
    // The new note is being written, so its bar is hidden: the system's back.
    await mobile.goBack();
    await mobile.locator('nav[aria-label="Files"]').waitFor();
    await mobile.locator('[data-explorer-note]').first().waitFor();
    const current = await mobile.locator('.phone-dock button[aria-current="page"]').innerText();
    assert.match(current, /Explorer/, `Back landed on ${current}, expected Explorer`);
    await mobile.screenshot({ path: join(evidence, "r12-phone-back-explorer-light.png"), animations: "disabled" });
  });

  await phone.close();
  assert.deepEqual(errors, [], `page errors: ${errors.map((error) => error.message).join("; ")}`);
  console.log(JSON.stringify({ passed: failures.length === 0, failures, evidence }));
  if (failures.length) process.exitCode = 1;
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
  await rm(scratch, { recursive: true, force: true });
}