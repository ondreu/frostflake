#!/usr/bin/env node
// Dana run 2 browser re-check: the six FIX items plus the editor re-checks.
// Real Chromium against a freshly built apps/web/dist; evidence in test-results.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const dist = resolve(root, "apps/web/dist");
const evidence = join(root, "test-results", "dana2-recheck");
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  if (!file.startsWith(`${dist}${sep}`) || !(await stat(file).catch(() => null))?.isFile()) return response.writeHead(404).end();
  response.writeHead(200, { "content-type": mime[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${server.address().port}/`;
await mkdir(evidence, { recursive: true });
const browser = await playwright.chromium.launch();
const failures = [];

async function check(name, run) {
  try { await run(); console.log(`PASS ${name}`); }
  catch (error) { failures.push({ name, message: error?.message ?? String(error) }); console.log(`FAIL ${name}: ${error?.message ?? error}`); }
}
async function capture(page, name) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.screenshot({ path: join(evidence, `${name}.png`), animations: "disabled" });
}
async function openApp(context, search = "?store=opfs") {
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.on("dialog", (dialog) => void dialog.dismiss());
  await page.goto(base + search);
  await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
  return page;
}
async function openHearth(page) {
  await page.getByRole("button", { name: "Hearth", exact: true }).click();
  await page.locator(".hearth").waitFor();
}
async function defaults(page) {
  await page.getByLabel("Hearth settings", { exact: true }).click();
  await page.getByRole("button", { name: "Restore default layout", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Restore default layout" });
  await preview.getByRole("button", { name: "Restore default layout", exact: true }).click();
  await page.locator(".hearth-card").first().waitFor();
}
function card(page, title) { return page.locator(".hearth").getByRole("article", { name: title, exact: true }); }
async function createNotebook(page) {
  await page.goto(base);
  await page.getByRole("button", { name: "Create a notebook" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Dana's Classroom");
  await page.getByRole("button", { name: "Create vault", exact: true }).click();
  await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
}
async function openNote(page, path) {
  const files = page.locator('nav[aria-label="Files"]');
  const parts = path.split("/");
  for (let index = 1; index < parts.length; index += 1) {
    const folder = parts.slice(0, index).join("/");
    const trigger = files.locator(`button[title="${folder}"]`).first();
    if (await trigger.count()) await trigger.click();
  }
  await files.locator(`button[data-open-path="${path}"]`).first().click();
  await page.locator(`.note-header[data-path="${path}"]`).waitFor({ state: "attached" });
}

try {
  await check("F24: cards stay alive for 30 s while the shell re-renders", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    try {
      const page = await openApp(context);
      await openHearth(page);
      await defaults(page);
      assert.equal(await page.locator(".hearth-card-status").count(), 0, "cards start healthy");
      for (let tick = 0; tick < 30; tick += 1) {
        await page.setViewportSize(tick % 2 ? { width: 1440, height: 900 } : { width: 1439, height: 899 });
        await page.waitForTimeout(1000);
        const stopped = await page.locator(".hearth-card-status").count();
        assert.equal(stopped, 0, `card stopped at ${tick + 1}s: ${await page.locator(".hearth-card-status").allTextContents()}`);
      }
      assert.equal(await page.locator(".hearth-card").count(), 4);
      await capture(page, "F24_cards_alive_30s");
    } finally { await context.close(); }
  });

  await check("F6: quick capture saves to Inbox and says Saved to Inbox", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    try {
      const page = await openApp(context);
      await openHearth(page);
      await defaults(page);
      const captureCard = card(page, "Quick capture");
      await captureCard.locator(".hearth-card-actions > summary").click();
      await captureCard.getByRole("button", { name: "Permissions", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Artifact permissions" });
      await dialog.getByRole("button", { name: /Allow.*Inbox/i }).click();
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await captureCard.getByPlaceholder("Write a quick note").fill("My first note: art project ideas for class");
      await captureCard.getByRole("button", { name: "Capture", exact: true }).click();
      await captureCard.getByText("Saved to Inbox.", { exact: true }).waitFor({ timeout: 15_000 });
      const paths = await page.evaluate(async () => await window.pkmSpike.host.listPaths());
      const captured = paths.find((path) => /^Inbox\/Capture /.test(path));
      assert.ok(captured, `Inbox must hold the note: ${JSON.stringify(paths)}`);
      const source = await page.evaluate(async (path) => (await window.pkmSpike.host.readNote(path)).source, captured);
      assert.match(source, /art project ideas for class/);
      await capture(page, "F6_saved_to_inbox");
    } finally { await context.close(); }
  });

  await check("F10: Habit tracker asks plainly and works after Allow", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    try {
      const page = await openApp(context);
      await page.evaluate(() => {
        const prior = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
        localStorage.setItem("pkm-settings", JSON.stringify({ ...prior,
          dailyFolder: "Daily", dailyFormat: "YYYY-MM-DD", dailyTemplate: "Templates/Daily.md", dailyCarryOver: false }));
      });
      await page.evaluate(async () => { await window.pkmSpike.store.put("Templates/Daily.md", new TextEncoder().encode("Daily {{date}}\n")); });
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
      await openHearth(page);
      await page.getByLabel("Hearth settings", { exact: true }).click();
      await page.locator(".hearth").getByRole("button", { name: "Add artifact", exact: true }).click();
      const library = page.getByRole("dialog", { name: "Add artifact" });
      await library.locator("input[type=search]").fill("Habit tracker · Daily notes");
      await library.locator("article").filter({ hasText: "Habit tracker · Daily notes" }).first()
        .getByRole("button", { name: "Add", exact: true }).click();
      const habit = card(page, "Habit tracker · Daily notes");
      await habit.scrollIntoViewIfNeeded();
      const today = await page.evaluate(() => {
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      });
      // Adding the card asks plainly before it touches daily notes.
      const prompt = page.locator("dialog.artifact-permission-dialog");
      await prompt.waitFor({ timeout: 12_000 });
      assert.match(await prompt.innerText(), /Allow/i, "the question must be plain and offer Allow");
      await capture(page, "F10_permission_allow");
      await prompt.getByRole("button", { name: "Allow", exact: true }).click();
      const tick = habit.getByRole("button", { name: `Tick ${today}` });
      await tick.waitFor({ timeout: 12_000 });
      await tick.click();
      await page.waitForFunction(async (day) => {
        try { const note = await window.pkmSpike.host.readNote(`Daily/${day}.md`); return note.source.includes("run:read"); }
        catch { return false; }
      }, today, { timeout: 15_000 });
      await capture(page, "F10_after_allow");
    } finally { await context.close(); }
  });

  await check("F12: starter note words are separated", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      await createNotebook(page);
      const paths = await page.evaluate(async () => await window.pkmSpike.host.listPaths());
      const start = paths.find((path) => /Start here\.md$/i.test(path));
      assert.ok(start, `starter note exists: ${JSON.stringify(paths)}`);
      await openNote(page, start);
      await page.locator(".preview").first().waitFor();
      const first = await page.locator('.preview .unit[data-unit="paragraph"]', { hasText: "Welcome to your new vault" }).first().innerText();
      const second = await page.locator('.preview .unit[data-unit="paragraph"]', { hasText: "New objects start from the templates" }).first().innerText();
      const text = `${first}\n${second}`;
      assert.doesNotMatch(text, /edit\s*ordelete/i, "the words must not run together");
      assert.doesNotMatch(text, /Person,Project/i, "the list must have a space after the comma");
      assert.match(text, /edit or delete/);
      assert.match(text, /Person, Project/);
      await capture(page, "F12_starter_words");
    } finally { await context.close(); }
  });

  await check("Slash/insert: one-line rows, Excalidraw, Canvas and Mermaid editor", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      await createNotebook(page);
      await page.evaluate(async () => {
        await window.pkmSpike.store.put("Slash.md", new TextEncoder().encode("Slash probe paragraph.\n"));
      });
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike);
      await openNote(page, "Slash.md");
      const para = page.locator('.preview .unit[data-unit="paragraph"]', { hasText: "Slash probe paragraph." }).first();
      await para.click();
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.type("/");
      const items = page.locator('[data-slash-kind="items"]');
      await items.waitFor();
      const ids = await items.locator(".slash-item").evaluateAll((nodes) => nodes.map((node) => node.dataset.slashId));
      assert.ok(ids.includes("drawing"), `Excalidraw in Insert block: ${JSON.stringify(ids)}`);
      assert.ok(ids.includes("canvas"), `Canvas in Insert block: ${JSON.stringify(ids)}`);
      const row = items.locator('.slash-item[data-slash-id="drawing"]');
      const geometry = await row.evaluate((node) => {
        const label = node.querySelector("strong");
        const box = node.getBoundingClientRect();
        return { height: box.height, label: label?.textContent, tooltip: node.getAttribute("title"), small: node.querySelectorAll("small").length };
      });
      assert.ok(geometry.height <= 46, `row height ${geometry.height}`);
      assert.ok(geometry.tooltip && geometry.tooltip.length > 8, "the description stays as a tooltip");
      assert.equal(geometry.small, 0, "the description is not a second visible line");
      await capture(page, "slash_one_line_rows");
      await page.keyboard.type("mermaid");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(1500);
      const diagrams = await page.locator("figure.mermaid").count();
      if (!diagrams) {
        const preview = await page.locator(".preview").innerText();
        const fences = await page.locator(".unit.k-fence").evaluateAll((nodes) => nodes.map((node) => node.innerHTML.slice(0, 300)));
        const dialogs = await page.locator("dialog").count();
        throw new Error(`the inserted Mermaid block did not render: fences=${JSON.stringify(fences)} dialogs=${dialogs} preview=${preview.slice(-260)}`);
      }
      await page.locator("figure.mermaid").first().waitFor({ state: "attached" });
      await page.locator('summary[aria-label="Diagram options"]').first().click();
      await page.locator("[data-mermaid-visual]").first().click();
      await page.getByRole("heading", { name: "Visual diagram editor" }).waitFor({ timeout: 12_000 });
      await capture(page, "mermaid_visual_editor");
    } finally { await context.close(); }
  });

  await check("F22/F25: Explorer delete notice and plain stale-tab copy", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      await createNotebook(page);
      await page.evaluate(async () => { await window.pkmSpike.store.put("Deleted probe.md", new TextEncoder().encode("# Deleted probe\n")); });
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike);
      await openNote(page, "Deleted probe.md");
      const files = page.locator('nav[aria-label="Files"]');
      await files.getByRole("button", { name: "Delete Deleted probe.md" }).click();
      const notice = page.locator(".explorer-trash-notice");
      await notice.waitFor();
      assert.match(await notice.innerText(), /Moved to trash\./);
      assert.equal(await notice.getByRole("button", { name: "Moved to Trash · Undo" }).count(), 1);
      await capture(page, "F22_explorer_undo");
      // Simulate a delete made elsewhere: the tab is still open, so the
      // reload reads a path that is now in the trash.
      await page.evaluate(async () => {
        await window.pkmSpike.store.put("Stale probe.md", new TextEncoder().encode("# Stale probe\n"));
      });
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike);
      await openNote(page, "Stale probe.md");
      await page.evaluate(async () => { await window.pkmSpike.store.remove("Stale probe.md"); });
      await page.locator('button[title="Reload latest version"]').click();
      await page.waitForFunction(() => {
        const status = document.querySelector(".status");
        return status && /moved to Trash|no longer exists/.test(status.textContent ?? "");
      }, null, { timeout: 10_000 });
      const text = await page.locator(".status").innerText();
      assert.doesNotMatch(text, /NotFoundError|could not be read/);
      assert.ok(/This note was moved to Trash\.|This note no longer exists\./.test(text), `plain copy: ${text}`);
      if (text.includes("moved to Trash")) assert.equal(await page.getByRole("button", { name: "Restore", exact: true }).count(), 1);
      await capture(page, "F25_stale_tab_copy");
    } finally { await context.close(); }
  });

  await check("F26: a template note is not a card in People.base", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      await createNotebook(page);
      await page.evaluate(async () => {
        const put = window.pkmSpike.store.put.bind(window.pkmSpike.store);
        await put("People/Ada Example.md", new TextEncoder().encode("---\ntype: person\n---\n# Ada Example\nAda teaches art.\n"));
        await put("Templates/Person.md", new TextEncoder().encode("---\ntype: person\n---\n# {{title}}\nNotes\n"));
        await put("People.base", new TextEncoder().encode("filters: 'type == \"person\"'\nviews:\n  - type: cards\n    name: Cards\n    order: [file.name]\n"));
      });
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike);
      await page.locator('nav[aria-label="Files"] button[data-open-path="People.base"]').click();
      await page.getByRole("tab", { name: "Cards", exact: true }).waitFor();
      await page.getByRole("tab", { name: "Cards", exact: true }).click();
      const cardsText = await page.locator(".base-cards").innerText();
      assert.doesNotMatch(cardsText, /\{\{title\}\}/);
      assert.match(cardsText, /Ada Example/);
      await capture(page, "F26_no_template_card");
    } finally { await context.close(); }
  });

  await check("Verify: Add task and slash New task open the same modal", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await openApp(context);
      await createNotebook(page);
      await page.locator("button.tasks-open").click();
      await page.getByRole("button", { name: "Add task", exact: true }).click();
      const first = page.locator("dialog.new-object.task-dialog");
      await first.waitFor();
      const firstTitle = await first.locator("h2, h3").first().innerText();
      await first.getByRole("button", { name: "Cancel", exact: true }).click();
      const paths = await page.evaluate(async () => await window.pkmSpike.host.listPaths());
      const start = paths.find((path) => /Start here\.md$/i.test(path));
      await openNote(page, start);
      const para = page.locator('.preview .unit[data-unit="paragraph"]').first();
      await para.click();
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.type("/new-task");
      await page.keyboard.press("Enter");
      const second = page.locator("dialog.new-object.task-dialog");
      await second.waitFor();
      assert.equal(await second.locator("h2, h3").first().innerText(), firstTitle);
      await capture(page, "verify_shared_task_modal");
    } finally { await context.close(); }
  });
} finally {
  await browser.close();
  server.close();
}

if (failures.length) {
  console.log(`\n${failures.length} scenario(s) failed:\n${failures.map(({ name, message }) => `- ${name}: ${message}`).join("\n")}`);
  process.exitCode = 1;
} else console.log("All Dana run 2 browser re-checks passed.");