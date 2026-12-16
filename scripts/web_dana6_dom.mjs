#!/usr/bin/env node
// Real-browser DOM/geometry evidence for Dana run-6 findings 1 and 5.
// Everything is measured in Chromium on the built web app over a synthetic
// OPFS vault; no source-text assertion stands in for a rendered box or hit test.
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
const evidence = join(root, "test-results", "dana6-dom");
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
const placementSafe = (geo) => geo.menu.left >= 8 && geo.menu.right <= geo.viewport.width - 8;
async function setMode(page, mode) {
  await page.evaluate((selected) => {
    const prior = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
    localStorage.setItem("pkm-settings", JSON.stringify({ ...prior, mode: selected }));
  }, mode);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
  await openHearth(page);
}
async function openLastMenu(page, phone) {
  if (phone) {
    await page.locator(".hearth-scroll").evaluate((node) => { node.scrollTop = node.scrollHeight; });
  }
  const last = page.locator("article.hearth-card").last();
  await last.locator(".hearth-card-actions > summary").click();
  await page.locator(".hearth-card-actions[open] .hearth-card-actions__menu").waitFor();
  await page.waitForTimeout(300);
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
  if (await page.locator(".hearth").count()) { await page.locator(".hearth").waitFor(); return; }
  const button = page.getByRole("button", { name: "Hearth", exact: true });
  if (await button.count()) await button.click();
  else await page.locator('nav[aria-label="Main"] button').first().click();
  await page.locator(".hearth").waitFor();
}
async function defaults(page) {
  await page.getByLabel("Hearth settings", { exact: true }).click();
  await page.getByRole("button", { name: "Restore default layout", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Restore default layout" });
  await preview.getByRole("button", { name: "Restore default layout", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll("article.hearth-card").length === 4);
}
async function addHabit(page) {
  await page.getByLabel("Hearth settings", { exact: true }).click();
  await page.locator(".hearth").getByRole("button", { name: "Add artifact", exact: true }).click();
  const library = page.getByRole("dialog", { name: "Add artifact" });
  await library.locator("input[type=search]").fill("Habit tracker · Daily notes");
  await library.locator("article").filter({ hasText: "Habit tracker · Daily notes" }).first()
    .getByRole("button", { name: "Add", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll("article.hearth-card").length === 5
    || Boolean(document.querySelector(".hearth-library__alert")), null, { timeout: 15_000 });
  const alert = await library.locator('[role="alert"]').allTextContents();
  const visible = await library.isVisible();
  return { library, alert, added: !alert.length && !visible };
}
async function closeLibrary(page) {
  if (await page.locator("dialog.hearth-library").isVisible()) {
    await page.locator("dialog.hearth-library").getByRole("button", { name: "Close", exact: true }).click();
  }
}
async function state(page) {
  return page.evaluate(async () => {
    const snapshot = await window.pkmSpike.host.hearthRead();
    return {
      saved: (snapshot?.layout?.cards ?? []).map((card) => ({ id: card.id, title: card.title })),
      rendered: [...document.querySelectorAll("article.hearth-card")].map((node) => node.getAttribute("aria-label")),
      scrollable: Boolean(snapshot?.layout?.scrollable),
    };
  });
}
async function seedFiveCards(page) {
  // A deterministic five-card Hearth: clone the Daily note card source into a
  // fifth entry so the last card's menu geometry matches Dana's repro.
  await page.evaluate(async () => {
    const host = window.pkmSpike.host;
    let snap = null;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      snap = await host.hearthRead();
      if (snap?.layout?.cards?.length) break;
      await new Promise((done) => setTimeout(done, 100));
    }
    if (!snap?.layout?.cards?.length) throw new Error("no synthetic Hearth layout");
    const source = snap.layout.cards.find((card) => card.title === "Daily note");
    if (!source) throw new Error("no Daily note card to clone");
    const opened = await host.hearthCardRead(source.id);
    const id = "r6-habit-menu-card";
    await host.hearthCardWrite(id, opened.source, null);
    const clone = { ...source, id, title: "Habit tracker · Daily notes", phoneOrder: 4,
      grid: { wide: { x: 0, y: 8, w: 6, h: 4 }, medium: { x: 0, y: 8, w: 4, h: 4 } } };
    await host.hearthWrite({ ...snap.layout, cards: [...snap.layout.cards, clone] }, snap.revision);
  });
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
  await openHearth(page);
  await page.waitForFunction(() => document.querySelectorAll("article.hearth-card").length === 5);
}

try {
  await check("finding 1: the phone card menu stays above the dock and all actions are tappable", async () => {
    const context = await browser.newContext({ viewport: { width: 412, height: 915 }, reducedMotion: "reduce" });
    try {
      const page = await openApp(context);
      await openHearth(page);
      await defaults(page);
      await seedFiveCards(page);
      const scroller = page.locator(".hearth-scroll");
      await scroller.evaluate((node) => { node.scrollTop = node.scrollHeight; });
      const last = page.locator("article.hearth-card").last();
      await last.locator(".hearth-card-actions > summary").click();
      await page.locator(".hearth-card-actions[open] .hearth-card-actions__menu").waitFor();
      await page.waitForFunction(() => {
        const menu = document.querySelector(".hearth-card-actions[open] .hearth-card-actions__menu");
        return menu && getComputedStyle(menu).position === "fixed";
      }, null, { timeout: 4_000 }).catch(() => undefined);
      const geo = await page.evaluate(() => {
        const rect = (node) => { const r = node.getBoundingClientRect(); return { top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
        const menu = document.querySelector(".hearth-card-actions[open] .hearth-card-actions__menu");
        const dock = document.querySelector(".phone-dock");
        const item = (label) => [...menu.querySelectorAll("button")].find((node) => node.textContent.trim() === label);
        const hit = (node) => {
          const r = node.getBoundingClientRect();
          const target = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return node === target || node.contains(target);
        };
        const save = item("Save to My artifacts");
        const remove = item("Remove card");
        return {
          viewport: { width: innerWidth, height: innerHeight },
          menu: rect(menu), dock: rect(dock),
          save: save ? rect(save) : null, remove: remove ? rect(remove) : null,
          saveHit: save ? hit(save) : false, removeHit: remove ? hit(remove) : false,
          scrollable: getComputedStyle(menu).overflowY === "auto" || getComputedStyle(menu).overflowY === "scroll",
          maxScroll: menu.scrollHeight - menu.clientHeight,
          position: getComputedStyle(menu).position,
          inline: menu.getAttribute("style"),
          phone: matchMedia("(max-width: 680px)").matches,
        };
      });
      console.log(`  menu geometry: ${JSON.stringify(geo)}`);
      assert.ok(geo.save && geo.remove, "the menu must offer Save to My artifacts and Remove card");
      assert.ok(geo.menu.top >= 8 && geo.menu.bottom <= geo.dock.top - 8,
        `the menu [${geo.menu.top},${geo.menu.bottom}] is clipped or runs under the dock at ${geo.dock.top}`);
      assert.ok(placementSafe(geo), `the menu is outside the phone's safe area: ${JSON.stringify(geo)}`);
      assert.ok(geo.save.bottom <= geo.viewport.height - 8 && geo.remove.bottom <= geo.viewport.height - 8,
        "Save to My artifacts and Remove card must both be inside the phone viewport");
      assert.ok(geo.saveHit && geo.removeHit,
        `elementFromPoint hit the dock or another control (saveHit=${geo.saveHit}, removeHit=${geo.removeHit})`);
      assert.ok(geo.scrollable || geo.maxScroll <= 0,
        "a menu taller than the safe viewport must scroll to every item");
      await capture(page, "dana6-phone-menu");
    } finally { await context.close(); }
  });

  await check("finding 5: remove/re-add keeps the saved layout equal to the rendered cards", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    try {
      const page = await openApp(context);
      await openHearth(page);
      await defaults(page);
      const first = await addHabit(page);
      assert.deepEqual(first.alert, [], `the first add to four cards reported full: ${JSON.stringify(first.alert)}`);
      await closeLibrary(page);
      let current = await state(page);
      assert.equal(current.saved.length, 5, `after the first add: ${JSON.stringify(current)}`);

      const habit = page.locator(".hearth-card").last();
      await habit.locator(".hearth-card-actions > summary").click();
      await habit.getByRole("button", { name: "Remove card", exact: true }).click();
      await page.waitForFunction(() => document.querySelectorAll("article.hearth-card").length === 4);
      current = await state(page);
      assert.equal(current.saved.length, 4, `removal left a stale entry: ${JSON.stringify(current)}`);

      const again = await addHabit(page);
      assert.deepEqual(again.alert, [], `re-adding the removed card reported full: ${JSON.stringify(again.alert)}`);
      await closeLibrary(page);
      current = await state(page);
      assert.equal(current.saved.length, 5, `after re-add: ${JSON.stringify(current)}`);

      await page.reload();
      await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
      await openHearth(page);
      await page.waitForFunction(() => document.querySelectorAll("article.hearth-card").length === 5);
      const reloaded = await state(page);
      assert.deepEqual(reloaded.saved.map((card) => card.title).sort(), reloaded.rendered.slice().sort(),
        `saved layout does not match rendered cards after reload: ${JSON.stringify(reloaded)}`);
      assert.ok(reloaded.saved.some((card) => /Habit tracker/.test(card.title)),
        `the re-added card vanished after reload: ${JSON.stringify(reloaded)}`);
      await capture(page, "dana6-readd-after-reload");
    } finally { await context.close(); }
  });
  await check("visual matrix: phone and desktop menus render in both Glacier themes", async () => {
    for (const phone of [true, false]) {
      const context = await browser.newContext({ viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 }, reducedMotion: "reduce" });
      try {
        const page = await openApp(context);
        await openHearth(page);
        await defaults(page);
        await seedFiveCards(page);
        for (const mode of ["light", "dark"]) {
          await setMode(page, mode);
          await openLastMenu(page, phone);
          const open = await page.locator(".hearth-card-actions[open]").count();
          assert.equal(open, 1, `exactly one menu must be open (${phone ? "phone" : "desktop"} ${mode})`);
          await capture(page, `dana6-${phone ? "phone" : "desktop"}-menu-${mode}`);
          await page.locator(".hearth-card-actions[open] > summary").click();
        }
      } finally { await context.close(); }
    }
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
  console.log("\nAll Dana run-6 DOM/geometry scenarios passed.");
}
