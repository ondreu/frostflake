#!/usr/bin/env node
// Real-browser DOM/geometry evidence for the Dana run-5 rework. Everything is
// measured in Chromium on the built web app with a synthetic OPFS vault; no
// source-text assertion stands in for a rendered box or a hit test.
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
const evidence = join(root, "test-results", "dana5-dom");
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
const WIDTH = 1440;
const HEIGHT = 900;

async function check(name, run) {
  try { await run(); console.log(`PASS ${name}`); }
  catch (error) { failures.push({ name, message: error?.message ?? String(error) }); console.log(`FAIL ${name}: ${error?.message ?? error}`); }
}
async function capture(page, name) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.screenshot({ path: join(evidence, `${name}.png`), animations: "disabled" });
}
async function openApp(context) {
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.on("dialog", (dialog) => void dialog.dismiss());
  await page.goto(base + "?store=opfs");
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
function card(page, title) {
  return page.locator(".hearth").getByRole("article", { name: title, exact: true });
}
async function setSettings(page, change) {
  await page.evaluate((change) => {
    const prior = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
    localStorage.setItem("pkm-settings", JSON.stringify({ ...prior, ...change }));
  }, change);
}
async function seed(page, path, text) {
  await page.evaluate(async ([path, bytes]) => {
    await window.pkmSpike.store.put(path, Uint8Array.from(bytes));
  }, [path, Array.from(new TextEncoder().encode(text))]);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.host?.readNote);
}
async function openNote(page, path) {
  const explorer = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" });
  if (await explorer.count()) await explorer.click();
  const files = page.locator('nav[aria-label="Files"]');
  const parts = path.split("/");
  for (let depth = 1; depth < parts.length; depth += 1) {
    const folder = files.locator(`button[title="${parts.slice(0, depth).join("/")}"]`);
    if (await folder.count() && (await folder.getAttribute("aria-expanded")) !== "true") await folder.click();
  }
  await files.locator(`button[title="${path}"]`).click();
  await page.waitForFunction(() => document.querySelector(".preview .ProseMirror") !== null);
}
async function fullGrid(page) {
  // The bar shows with the pointer over the table.
  await page.locator(".preview .note-table").first().hover();
  await page.getByRole("button", { name: "Open in Grid", exact: true }).click();
  const dialog = page.getByRole("region", { name: "Workbook" });
  await dialog.waitFor();
  return dialog;
}
async function addHabit(page, targetCount) {
  await setSettings(page, {
    dailyFolder: "Daily", dailyFormat: "YYYY-MM-DD", dailyTemplate: "Templates/Daily.md", dailyCarryOver: false,
  });
  await page.evaluate(async () => {
    await window.pkmSpike.store.put("Templates/Daily.md", new TextEncoder().encode("Daily {{date}}\n"));
  });
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
  await openHearth(page);
  await page.getByLabel("Hearth settings", { exact: true }).click();
  await page.locator(".hearth").getByRole("button", { name: "Add artifact", exact: true }).click();
  const library = page.getByRole("dialog", { name: "Add artifact" });
  await library.locator("input[type=search]").fill("Habit tracker · Daily notes");
  await library.locator("article").filter({ hasText: "Habit tracker · Daily notes" }).first()
    .getByRole("button", { name: "Add", exact: true }).click();
  // The layout write is async; the saved layout is the durable proof of the add.
  await page.waitForFunction(
    async () => (await window.pkmSpike.host.hearthRead())?.layout?.cards?.some((entry) => /Habit tracker/.test(entry.title)) === true,
    null, { timeout: 15_000 });
  // Clone that card's source until the dashboard has exactly `targetCount`
  // cards, all with the Habit tracker in first position. This keeps the card
  // count deterministic instead of depending on library animation timing.
  await page.evaluate(async (target) => {
    const host = window.pkmSpike.host;
    let snapshot = null;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      snapshot = await host.hearthRead();
      if (snapshot?.layout?.cards?.length) break;
      await new Promise((done) => setTimeout(done, 100));
    }
    if (!snapshot?.layout?.cards?.length) throw new Error("the Habit tracker layout is not readable");
    const original = snapshot.layout.cards.find((entry) => /Habit tracker/.test(entry.title));
    if (!original) throw new Error("the habit card was not saved");
    const opened = await host.hearthCardRead(original.id);
    const place = (entry, index) => ({
      ...entry, phoneOrder: index,
      grid: {
        ...entry.grid,
        wide: { ...entry.grid.wide, x: 0, y: index * 4 },
        medium: { ...entry.grid.medium, x: 0, y: index * 4 },
      },
    });
    const cards = [place(original, 0)];
    for (let index = 1; index < target; index += 1) {
      const id = `dana5-dom-habit-${index}`;
      await host.hearthCardWrite(id, opened.source, null);
      cards.push(place({ ...original, id, title: `Habit tracker ${index + 1}` }, index));
    }
    await host.hearthWrite({ ...snapshot.layout, cards }, snapshot.revision);
  }, targetCount);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
  await openHearth(page);
  await page.waitForFunction((count) => document.querySelectorAll("article.hearth-card").length === count,
    targetCount, { timeout: 15_000 });
  const habit = card(page, "Habit tracker · Daily notes");
  await habit.scrollIntoViewIfNeeded();
  // Leave the prompt open: adding the card asks for the daily-note scope, and
  // that is the exact state whose hit geometry finding 2 is about.
  return habit;
}
async function ensurePrompt(page, habit) {
  const prompt = page.locator("dialog.artifact-permission-dialog").first();
  await page.waitForFunction(
    () => Boolean(document.querySelector("dialog.artifact-permission-dialog")),
    null, { timeout: 6_000 }).catch(() => undefined);
  if (await prompt.count()) return;
  const today = await page.evaluate(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  });
  try {
    await habit.getByRole("button", { name: `Tick ${today}` }).click({ timeout: 15_000 });
  } catch (error) {
    if (!await prompt.count()) throw error;
  }
}
async function promptGeometry(page, label) {
  const prompt = page.locator("dialog.artifact-permission-dialog").first();
  await prompt.waitFor({ timeout: 12_000 });
  const geo = await page.evaluate(() => {
    const dialog = document.querySelector("dialog.artifact-permission-dialog");
    const allow = [...dialog.querySelectorAll("button")].find((node) => node.textContent.trim() === "Allow");
    if (!allow) return { error: "the prompt has no Allow button" };
    const box = (node) => {
      const rect = node.getBoundingClientRect();
      return { top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
    };
    const a = box(allow);
    const hit = document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2);
    const d = box(dialog);
    return {
      dialog: d, allow: a, z: getComputedStyle(dialog).zIndex, position: getComputedStyle(dialog).position,
      portalled: dialog.parentElement === document.body,
      hitIsAllow: hit === allow || allow.contains(hit),
      hit: hit ? `${hit.tagName}.${hit.className}` : null,
    };
  });
  assert.ok(!geo.error, `${label}: ${geo.error}`);
  assert.ok(geo.hitIsAllow, `${label}: elementFromPoint at the Allow centre hit ${geo.hit}, not Allow`);
  // The dialog shell is pointer-transparent so card actions stay clickable;
  // "on top" is proved by the portal, fixed positioning and stacking order.
  assert.ok(geo.portalled && geo.position === "fixed" && Number(geo.z) > 1000,
    `${label}: the prompt must be portalled, fixed and stacked above later cards (${JSON.stringify({ portalled: geo.portalled, position: geo.position, z: geo.z })})`);
  const inside = (name, r) => {
    assert.ok(r.top >= 0 && r.left >= 0 && r.bottom <= HEIGHT && r.right <= WIDTH,
      `${label}: ${name} rect ${JSON.stringify(r)} is outside the ${WIDTH}x${HEIGHT} viewport`);
    assert.ok(r.width > 0 && r.height > 0, `${label}: ${name} has no rendered area`);
  };
  inside("dialog", geo.dialog);
  inside("Allow", geo.allow);
  await capture(page, `dana5-${label}-allow`);
  await prompt.getByRole("button", { name: "Cancel", exact: true }).click();
}

try {
  await check("F6: Quick capture card actions stay clickable while its prompt is open", async () => {
    const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, reducedMotion: "reduce" });
    try {
      const page = await openApp(context);
      await openHearth(page);
      await defaults(page);
      const captureCard = card(page, "Quick capture");
      await captureCard.getByPlaceholder("Write a quick note").fill("Synthetic note: art project ideas");
      await captureCard.getByRole("button", { name: "Capture", exact: true }).click();
      const prompt = page.locator("dialog.artifact-permission-dialog");
      await prompt.waitFor({ timeout: 12_000 });
      // A real pointer click, not element.click(): the regression was a dialog
      // intercepting pointer events on this summary.
      await captureCard.locator(".hearth-card-actions > summary").click({ timeout: 6_000 });
      await capture(page, "dana5-F6-card-actions-clickable");
    } finally { await context.close(); }
  });

  await check("finding 2: the Allow button is hit at 5 Hearth cards including Habit tracker", async () => {
    const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, reducedMotion: "reduce" });
    try {
      const page = await openApp(context);
      const habit = await addHabit(page, 5);
      assert.equal(await page.locator(".hearth-card").count(), 5, "five cards including Habit tracker");
      await habit.scrollIntoViewIfNeeded();
      await ensurePrompt(page, habit);
      await promptGeometry(page, "5-cards");
    } finally { await context.close(); }
  });

  await check("finding 2: the Allow button is hit at 4 Hearth cards including Habit tracker", async () => {
    const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, reducedMotion: "reduce" });
    try {
      const page = await openApp(context);
      const habit = await addHabit(page, 4);
      assert.equal(await page.locator(".hearth-card").count(), 4, "four cards including Habit tracker");
      await habit.scrollIntoViewIfNeeded();
      await ensurePrompt(page, habit);
      await promptGeometry(page, "4-cards");
    } finally { await context.close(); }
  });

  await check("finding 3: fullscreen grid Average keeps the status in view", async () => {
    const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, reducedMotion: "reduce" });
    try {
      const page = await openApp(context);
      const note = [
        "# Dana grid", "", "| Item | Qty |", "| ---- | --- |", "| A | 2 |", "| B | 4 |", "| C | 6 |", "",
      ].join("\r\n");
      await seed(page, "Dana grid.md", note);
      await openNote(page, "Dana grid.md");
      const dialog = await fullGrid(page);
      await dialog.getByRole("gridcell", { name: "Qty 2" }).click().catch(async () => {
        await dialog.locator('[data-grid-cell="B2"]').click();
      });
      await page.keyboard.down("Shift");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.up("Shift");
      await dialog.locator('summary[aria-label="Calculate"]').click();
      await dialog.locator('button[data-stat="average"]').filter({ visible: true }).click();
      const geo = await page.evaluate(() => {
        const status = document.querySelector(".fullscreen .grid-status") ?? document.querySelector(".grid-status");
        const toolbar = document.querySelector(".fullscreen .grid-toolbar") ?? document.querySelector(".grid-toolbar");
        if (!status || !toolbar) return { error: `status=${Boolean(status)} toolbar=${Boolean(toolbar)}` };
        const rect = status.getBoundingClientRect();
        return {
          text: status.textContent, top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right,
          width: rect.width, height: rect.height, scrollTop: toolbar.scrollTop, scrollLeft: toolbar.scrollLeft,
        };
      });
      assert.ok(!geo.error, `grid status is missing: ${geo.error}`);
      assert.match(geo.text, /average:\s*4/i, `Average status reads ${JSON.stringify(geo.text)}`);
      assert.ok(geo.width > 0 && geo.height > 0, "the status summary must be rendered");
      assert.ok(geo.top >= 0 && geo.left >= 0 && geo.bottom <= HEIGHT && geo.right <= WIDTH,
        `the status summary is outside the viewport: ${JSON.stringify(geo)}`);
      assert.equal(geo.scrollTop, 0, `the toolbar scrolled the status away (scrollTop ${geo.scrollTop})`);
      assert.equal(geo.scrollLeft, 0, `the toolbar scrolled the status away (scrollLeft ${geo.scrollLeft})`);
      await capture(page, "dana5-grid-average-status");
    } finally { await context.close(); }
  });
} finally {
  await browser.close();
  server.close();
}

if (failures.length) {
  console.log(`\n${failures.length} scenario(s) failed:`);
  for (const failure of failures) console.log(`- ${failure.name}: ${failure.message}`);
  process.exitCode = 1;
} else {
  console.log("\nAll Dana run-5 DOM/geometry scenarios passed.");
}
