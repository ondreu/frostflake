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
  const found = await window.pkmSpike.store.read(at);
  return found ? Array.from(found.bytes) : null;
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
  await page.locator('[data-explorer-folder="Projects"]').click().catch(() => {});
  await page.locator('[data-explorer-folder="Inbox"]').click().catch(() => {});
  await page.locator(`[data-explorer-note="${path}"]`).click();
  await page.locator(`.note-header[data-path="${path}"]`).waitFor();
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
const menuCommands = (page) => page.locator(".app-context-menu [data-menu-command]")
  .evaluateAll((nodes) => nodes.map((node) => ({
    id: node.dataset.menuCommand,
    label: node.innerText.trim(),
    disabled: node.disabled,
    shortcut: node.querySelector("kbd")?.textContent ?? "",
  })));

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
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

  await check("tab menu has the conventional actions, with only real shortcuts", async () => {
    const tab = '[data-workspace-tab="file:Projects/Plan.md"]';
    await contextMenuOn(page, tab, 120, 30);
    const entries = await menuCommands(page);
    const ids = entries.map((entry) => entry.id);
    for (const id of ["close", "closeOthers", "closeToRight", "copyPath", "reveal", "rename", "delete"]) {
      assert.ok(ids.includes(id), `missing ${id}: ${ids.join(",")}`);
    }
    assert.equal(entries.find((entry) => entry.id === "pin"), undefined, "no pin without tab pin support");
    assert.equal(entries.find((entry) => entry.id === "close").shortcut, "Delete");
    assert.equal(entries.find((entry) => entry.id === "rename").shortcut, "F2");
    assert.equal(entries.find((entry) => entry.id === "delete").shortcut, "Delete");
    assert.ok(!entries.some((entry) => /Ctrl\+W|Cmd\+W/i.test(entry.shortcut)), "no browser-conflicting Ctrl+W");
    await page.screenshot({ path: join(evidence, "tab-menu-desktop-light-comfortable.png"), animations: "disabled" });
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
    await contextMenuOn(page, '[data-workspace-tab="quick"]', 120, 30);
    const ids = (await menuCommands(page)).map((entry) => entry.id);
    assert.deepEqual(ids, ["close", "closeOthers", "closeToRight"]);
    await page.keyboard.press("Escape");
  });

  await check("close others and close to the right keep the chosen tab", async () => {
    await openNote(page, "Keep.md");
    assert.equal(await page.locator("[data-workspace-tab]").count(), 3);
    await contextMenuOn(page, '[data-workspace-tab="file:Projects/Plan.md"]', 120, 30);
    await page.locator('[data-menu-command="closeOthers"]').click();
    await page.waitForFunction(() => document.querySelectorAll("[data-workspace-tab]").length === 2);
    assert.equal(await page.locator('[data-workspace-tab="file:Keep.md"]').count(), 1);
    await openNote(page, "Projects/Plan.md");
    await contextMenuOn(page, '[data-workspace-tab="file:Keep.md"]', 120, 30);
    await page.locator('[data-menu-command="closeToRight"]').click();
    await page.waitForFunction(() => document.querySelectorAll("[data-workspace-tab]").length === 2);
    assert.equal(await page.locator('[data-workspace-tab="file:Projects/Plan.md"]').count(), 1);
  });

  const untouchedBefore = await Promise.all(["Inbox/Target.md", "Projects/Plan.md", "Untouched.md"]
    .map((path) => text(page, path)));
  await check("Rename in the tab menu uses the Explorer inline row and preserves other bytes", async () => {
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
    await page.locator(".trash-undo").waitFor();
    assert.equal(await text(page, "Kept.md"), null, "the note is in Trash, not gone");
    const after = await Promise.all(["Inbox/Target.md", "Projects/Plan.md", "Untouched.md"]
      .map((path) => text(page, path)));
    assert.deepEqual(after, untouchedBefore, "notes outside the trash kept their exact bytes");
    await page.locator(".trash-undo").click();
    await page.waitForFunction(() => window.pkmSpike.store.list().then((paths) => paths.includes("Kept.md")));
    assert.ok((await text(page, "Kept.md")).includes("# Keep"), "Undo restored the exact note");
  });

  await check("link menu opens a wikilink through the renderer's own handler", async () => {
    await openNote(page, "Projects/Plan.md");
    const link = page.locator("button.wikilink").first();
    await link.waitFor();
    const box = await link.boundingBox();
    await link.dispatchEvent("contextmenu", { clientX: box.x + 10, clientY: box.y + 10 });
    await page.locator(".app-context-menu").waitFor();
    const ids = (await menuCommands(page)).map((entry) => entry.id);
    assert.deepEqual(ids, ["openLink", "openLinkBeside", "copyLink"]);
    await page.locator('[data-menu-command="copyLink"]').click();
    assert.equal(await page.evaluate(() => window.__copied), "Target");
    await link.dispatchEvent("contextmenu", { clientX: box.x + 10, clientY: box.y + 10 });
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
  mobile.setDefaultTimeout(8000);
  await seedPage(mobile, true);
  await check("phone menu stays above the dock near the bottom edge", async () => {
    await mobile.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
    await mobile.locator('[data-explorer-note="Inbox/Target.md"]').waitFor();
    await mobile.evaluate(() => {
      const row = document.querySelector('[data-explorer-note="Inbox/Target.md"]');
      row.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, clientX: 320, clientY: window.innerHeight - 40,
      }));
    });
    const menu = mobile.locator(".app-context-menu");
    await menu.waitFor();
    const box = await menu.boundingBox();
    const dock = await mobile.locator(".phone-dock").boundingBox();
    assert.ok(box && dock && box.y >= 8 && box.y + box.height <= dock.y - 4,
      `the phone menu covers the dock: ${JSON.stringify({ box, dock })}`);
    await mobile.screenshot({ path: join(evidence, "context-menu-phone-412x915-light.png"), animations: "disabled" });
  });
  await check("phone dark theme keeps the menu above the dock", async () => {
    await mobile.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
      localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, mode: "dark" }));
    });
    await mobile.reload();
    await mobile.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
    await mobile.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
    await mobile.locator('[data-explorer-note="Inbox/Target.md"]').waitFor();
    await mobile.evaluate(() => {
      const row = document.querySelector('[data-explorer-note="Inbox/Target.md"]');
      row.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, clientX: 320, clientY: window.innerHeight - 40,
      }));
    });
    await mobile.locator(".app-context-menu").waitFor();
    const box = await mobile.locator(".app-context-menu").boundingBox();
    const dock = await mobile.locator(".phone-dock").boundingBox();
    assert.ok(box && dock && box.y + box.height <= dock.y - 4, "dark phone menu fits");
    await mobile.screenshot({ path: join(evidence, "context-menu-phone-412x915-dark.png"), animations: "disabled" });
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
