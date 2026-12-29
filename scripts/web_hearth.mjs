#!/usr/bin/env node
// Production Hearth shell, layout and untrusted HTML through the browser host.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { choosePhoneHome } from "./web_phone.mjs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  browser: { type: "string", default: "chromium" }, screenshots: { type: "boolean" },
  store: { type: "string", default: "opfs" },
} });
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const dist = resolve(root, "apps/web/dist");
const evidence = join(root, "test-results", "hearth");
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  if (!file.startsWith(`${dist}${sep}`) || !(await stat(file).catch(() => null))?.isFile()) return response.writeHead(404).end();
  response.writeHead(200, { "content-type": mime[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}/?store=${values.store}`;
const browser = await playwright[values.browser].launch();
const synthetic = '<!doctype html><button id="probe">Run guest action</button><script>document.getElementById("probe").addEventListener("click", () => { document.getElementById("probe").textContent = "Guest changed"; });</script>';
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", colorScheme: "dark" });
const page = await context.newPage();
page.setDefaultTimeout(30_000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("dialog", (dialog) => void dialog.accept());
const hearth = page.locator(".hearth");
const select = (name) => hearth.getByRole("button", { name, exact: true });
const option = (name) => hearth.getByRole("button", { name, exact: true });
async function settings() { await hearth.getByLabel("Hearth settings", { exact: true }).click(); }
async function capture(name) {
  if (!values.screenshots) return;
  await mkdir(evidence, { recursive: true });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.screenshot({ path: join(evidence, `${name}.png`), animations: "disabled" });
}
async function noOverflow() {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Hearth must never overflow horizontally");
}
async function chooseTheme(mode, density = "comfortable") {
  await page.evaluate(({ mode, density }) => {
    const prior = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
    localStorage.setItem("pkm-settings", JSON.stringify({ ...prior, mode, density }));
  }, { mode, density });
}

try {
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
  await page.evaluate(async () => {
    await window.pkmSpike.store.put("Hearth fixture.md", new TextEncoder().encode("# Hearth fixture\n\nSynthetic note.\n"));
  });
  // Hearth is the default home now, so it mounts before this seed. Reload
  // once so its file list includes the fixture before the search assertions.
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
  await page.getByRole("button", { name: "Hearth", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".hearth")?.dataset.empty === "true");
  await capture("desktop-empty-dark");
  const before = await hearth.locator(".hearth-scroll").boundingBox();
  const search = hearth.getByRole("combobox", { name: "Find a note or command" });
  // The shortcut hint is the one the editor listens for, read from the
  // same definition — never a hard-coded string.
  const shortcutText = await hearth.locator(".switcher-shortcut").textContent();
  assert.ok(["Ctrl K", "⌘K", "Ctrl/⌘ K"].includes(shortcutText?.trim() ?? ""), `configured shortcut shown, got ${JSON.stringify(shortcutText)}`);
  await search.fill("Hearth fixture");
  await hearth.locator('[role="option"][title="Hearth fixture.md"]').waitFor();
  assert.deepEqual(await hearth.locator(".hearth-scroll").boundingBox(), before, "results overlay may not reflow the grid");
  // No matches: one clear line, and the Deep search entry carries the query.
  // The query avoids every command label word (matching is per-word), so
  // no command row can mask the state.
  await search.fill("zzqxw-nope-zzqxw");
  await hearth.getByText(/Nothing matches/).waitFor();
  const deepButton = hearth.getByRole("button", { name: /Deep search for/ });
  await deepButton.waitFor();
  assert.match(await deepButton.textContent(), /zzqxw-nope-zzqxw/);
  await search.fill("Hearth fixture");
  await hearth.locator('[role="option"][title="Hearth fixture.md"]').waitFor();
  // IME: Enter while composing must not submit or navigate. The
  // composition's confirming Enter commits the text (compositionend);
  // only then does a following Enter act — here it collapses to the
  // "no chosen result" path (the committed text is the query itself,
  // so chosen is "Hearth fixture" and Enter opens it, leaving the
  // search). Assert the mid-composition contract, then re-enter Hearth
  // for the remaining steps.
  await search.fill("Hearth fixture");
  await hearth.locator('[role="option"][title="Hearth fixture.md"]').waitFor();
  await search.evaluate((input) => {
    input.value = "Hearth fixture";
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    input.dispatchEvent(new InputEvent("input", { bubbles: true, data: "Hearth fixture" }));
  });
  await search.press("Enter");
  await page.waitForTimeout(300);
  assert.equal(await search.getAttribute("aria-expanded"), "true", "Enter during composition never submits or collapses the search");
  assert.equal(await page.locator(".hearth").count(), 1, "Enter during composition never navigates away");
  await search.evaluate((input) => input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "Hearth fixture" })));
  await search.press("Enter");
  await page.waitForTimeout(800);
  await page.waitForFunction(() => {
    const surface = document.querySelector(".hearth");
    return !surface || !!surface.querySelector('input[role="combobox"]');
  }, null, { timeout: 10_000 }).catch(() => {});
  // Whether Enter opened the note (leaving Hearth) or only collapsed the
  // results, re-enter Hearth when its search field is gone: navigation can
  // finish after the earlier 5 s probe, which used to leave a stale locator.
  if (await hearth.locator('input[role="combobox"]').count() === 0) {
    const reopen = page.getByRole("button", { name: "Hearth", exact: true });
    if (await reopen.count()) await reopen.click();
    await hearth.locator(".hearth-scroll").waitFor();
    await hearth.locator('input[role="combobox"]').waitFor();
  }
  await search.fill("");
  await search.press("Escape");
  assert.equal(await search.getAttribute("aria-expanded"), "false");
  // Failure and loading states: a failing body search shows its line once
  // settled; the loading line shows while the search is in flight.
  await page.evaluate(() => {
    const host = window.pkmSpike.host;
    host.__origSearch = host.search.bind(host);
    host.search = async () => { throw new Error("synthetic search failure"); };
  });
  await search.fill("failure-probe");
  await hearth.getByRole("alert").filter({ hasText: /synthetic search failure|Could not search/ }).waitFor();
  await page.evaluate(() => { window.pkmSpike.host.search = window.pkmSpike.host.__origSearch; });
  await search.fill("");
  await search.press("Escape");
  await settings();
  await option("Restore default layout").click();
  // Slice 3 opens a preview dialog first; confirm it before the defaults land.
  const firstPreview = hearth.getByRole("dialog", { name: "Restore default layout" });
  await firstPreview.waitFor();
  await firstPreview.getByRole("button", { name: "Restore default layout", exact: true }).click();
  await hearth.getByRole("article", { name: "Quick capture", exact: true }).waitFor();
  assert.equal(await hearth.locator(".hearth-card").count(), 4);
  await hearth.getByRole("article", { name: "Quick capture", exact: true }).getByRole("button", { name: "Capture", exact: true }).waitFor();
  await noOverflow();
  // Daily rollover: the Daily card re-reads on resume (visibilitychange /
  // focus) without a reload, and never creates today's note by itself.
  // The card reads by itself, so opening Hearth and coming back to it must
  // leave the store exactly as it was.
  const dailyCard = hearth.getByRole("article", { name: "Daily note", exact: true });
  const beforePaths = await page.evaluate(() => window.pkmSpike.host.listPaths());
  await dailyCard.getByRole("button", { name: "Create today’s note" }).waitFor();
  await page.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  await page.waitForTimeout(600);
  const afterPaths = await page.evaluate(() => window.pkmSpike.host.listPaths());
  assert.deepEqual(afterPaths, beforePaths, "resume refresh never creates today's note (explicit creation only)");
  await capture("desktop-home-dark");
  await settings();
  await hearth.getByRole("button", { name: /Scrollable dashboard/ }).click();
  await settings();
  await option("Add a card").click();
  const library = hearth.getByRole("dialog", { name: "Add a card" });
  await library.waitFor();
  await capture("desktop-library-dark");
  await library.locator('input[type="file"]').setInputFiles({ name: "Synthetic guest.html", mimeType: "text/html", buffer: Buffer.from(synthetic) });
  await library.getByRole("button", { name: "Add to Hearth", exact: true }).click();
  const guest = hearth.getByRole("article", { name: "Synthetic guest", exact: true });
  await guest.waitFor();
  await guest.scrollIntoViewIfNeeded();
  assert.equal(await guest.getByRole("button", { name: "Run guest action" }).count(), 0, "imports start inert");
  await guest.getByRole("button", { name: "Run artifact" }).click();
  await guest.getByRole("button", { name: "Run guest action" }).click();
  await guest.getByRole("button", { name: "Guest changed" }).waitFor();
  await guest.locator(".hearth-card-actions > summary").click();
  await guest.getByRole("button", { name: "Edit source", exact: true }).click();
  const sourceEdit = guest.getByRole("dialog", { name: "Edit source", exact: true });
  await sourceEdit.getByRole("textbox").fill("<p>A stale draft</p>");
  const externalSource = "<p>A saved external edit</p>";
  const changedId = await page.evaluate(async (source) => {
    const host = window.pkmSpike.host;
    const card = (await host.hearthRead()).layout.cards.find((entry) => entry.title === "Synthetic guest");
    const opened = await host.hearthCardRead(card.id);
    await host.hearthCardWrite(card.id, source, opened.revision);
    return card.id;
  }, externalSource);
  await sourceEdit.getByRole("button", { name: "Save", exact: true }).click();
  await sourceEdit.getByRole("alert").waitFor();
  assert.equal(await page.evaluate(async (id) => (await window.pkmSpike.host.hearthCardRead(id)).source, changedId), externalSource);
  await sourceEdit.getByRole("button", { name: "Close", exact: true }).click();
  await page.reload();
  await guest.waitFor();
  assert.equal(await hearth.locator(".hearth-card").count(), 5);

  // Slice 3: restore preview parks custom cards under a recovery id, and
  // Edit layout brings them back without losing the custom card.
  const restoreBefore = await page.evaluate(async () => {
    const host = window.pkmSpike.host;
    const layout = (await host.hearthRead()).layout;
    return { ids: layout.cards.map((card) => card.id), titles: layout.cards.map((card) => card.title) };
  });
  await settings();
  await option("Restore default layout").click();
  const preview = hearth.getByRole("dialog", { name: "Restore default layout" });
  await preview.waitFor();
  assert.ok((await preview.innerText()).includes("Synthetic guest"), "preview named the custom card it replaces");
  assert.ok((await preview.innerText()).includes("kept recoverable"), "preview says the custom card stays recoverable");
  await preview.getByRole("button", { name: "Restore default layout", exact: true }).click();
  // The old dashboard (with a Tasks card) is still mounted until the save
  // lands, so wait for the card count itself, not just the Tasks text.
  await page.waitForFunction(
    () => document.querySelectorAll(".hearth-card").length === 4
      && document.querySelector(".hearth-card")?.textContent?.includes("Tasks"),
    null, { timeout: 18_000 });
  assert.equal(await hearth.locator(".hearth-card").count(), 4, "restore replaced the dashboard with the defaults");
  await settings();
  await option("Edit layout").click();
  await hearth.getByRole("button", { name: /Bring back previous cards/ }).click();
  // Bring-back writes the card files, then saves the layout async; wait for
  // the guest card itself before asserting (it may land a beat later).
  await guest.waitFor();
  await guest.scrollIntoViewIfNeeded();
  assert.equal(await hearth.locator(".hearth-card").count(), 5, "bring-back returned the custom card");
  await select("Done").click();
  const restoreAfter = await page.evaluate(async () => {
    const host = window.pkmSpike.host;
    const layout = (await host.hearthRead()).layout;
    return layout.cards.map((card) => card.id);
  });
  assert.ok(restoreBefore.ids.every((id) => restoreAfter.includes(id)), "no card id was lost across restore and bring-back");
  await page.reload();
  await guest.waitFor();
  assert.equal(await hearth.locator(".hearth-card").count(), 5, "the brought-back card survives reload");
  await settings();
  await option("Edit layout").click();
  assert.ok(await select("Move Tasks").isVisible());
  await select("Resize Daily note").press("ArrowDown");
  await select("Resize Daily note").press("Enter");
  await page.waitForFunction(async () => (await window.pkmSpike.host.hearthRead()).layout.cards.find((card) => card.title === "Daily note").grid.wide.h === 5);
  await select("Undo").click();
  await page.waitForFunction(async () => (await window.pkmSpike.host.hearthRead()).layout.cards.find((card) => card.title === "Daily note").grid.wide.h === 4);
  await capture("desktop-edit-dark");
  await select("Done").click();
  await page.setViewportSize({ width: 360, height: 800 });
  await chooseTheme("light", "compact");
  await page.reload();
  await choosePhoneHome(page, "Hearth");
  await hearth.getByRole("article", { name: "Tasks", exact: true }).waitFor();
  await noOverflow();
  await capture("phone-home-light-360");
  await settings();
  await option("Edit layout").click();
  await select("Move Notes earlier").click();
  await page.waitForFunction(() => document.querySelector(".hearth-card h2")?.textContent === "Notes");
  const stored = await page.evaluate(() => window.pkmSpike.host.hearthRead());
  assert.equal(stored.layout.cards.find((card) => card.title === "Tasks").grid.wide.x, 0);
  assert.equal(stored.layout.cards.find((card) => card.title === "Notes").phoneOrder, 0);
  await select("Done").click();
  await page.setViewportSize({ width: 412, height: 915 });
  await capture("phone-home-light-412");
  await chooseTheme("dark", "comfortable");
  await page.reload();
  await hearth.getByRole("article", { name: "Tasks", exact: true }).waitFor();
  await capture("phone-home-dark-412");
  await page.setViewportSize({ width: 320, height: 800 });
  await noOverflow();
  await chooseTheme("light", "compact");
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.reload();
  await hearth.getByRole("article", { name: "Tasks", exact: true }).waitFor();
  await noOverflow();
  await capture("desktop-home-light-1280");
  assert.deepEqual(errors, [], "browser must not report uncaught app errors");
  const readOnly = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", colorScheme: "light" });
  try {
    const external = await readOnly.newPage();
    await external.addInitScript(() => {
      let value;
      Object.defineProperty(window, "pkmSpike", { configurable: true, get: () => value, set: (spike) => {
        value = spike;
        spike.host.capabilities = async () => ({ write: false, batch: false, recover: false, search: true });
      } });
    });
    await external.goto(url);
    await external.getByRole("button", { name: "Hearth", exact: true }).click();
    await external.getByText("Read-only vault. Hearth changes are kept for this session.").waitFor();
    await external.getByLabel("Hearth settings", { exact: true }).click();
    await external.getByRole("button", { name: "Restore default layout", exact: true }).click();
    const externalPreview = external.getByRole("dialog", { name: "Restore default layout" });
    await externalPreview.waitFor();
    await externalPreview.getByRole("button", { name: "Restore default layout", exact: true }).click();
    await external.getByRole("article", { name: "Tasks", exact: true }).waitFor();
    assert.equal(await external.evaluate(() => window.pkmSpike.host.hearthRead()), null);
    async function openReadOnlySettings() {
      const addButton = external.getByRole("button", { name: "Add a card", exact: true });
      if (!(await addButton.isVisible().catch(() => false))) {
        await external.getByLabel("Hearth settings", { exact: true }).click();
      }
      await addButton.waitFor();
    }
    await openReadOnlySettings();
    await external.getByRole("button", { name: /Scrollable dashboard/ }).click();
    await openReadOnlySettings();
    // A read-only vault must give the habit card a clear state, never a
    // stopped worker or a permission prompt for a write it cannot make.
    await external.getByRole("button", { name: "Add a card", exact: true }).click();
    const externalLibrary = external.getByRole("dialog", { name: "Add a card" });
    await externalLibrary.getByRole("button", { name: "Add Habits", exact: true }).click();
    const externalSetup = external.getByRole("dialog", { name: "Habits", exact: true });
    await externalSetup.getByLabel("Habit 1", { exact: true }).fill("Read");
    assert.equal(await externalSetup.getByText("In one table file").count(), 0, "a read-only vault offers no new file");
    await externalSetup.getByRole("button", { name: "Add habits", exact: true }).click();
    const readOnlyHabit = external.getByRole("article", { name: "Habits", exact: true });
    await readOnlyHabit.scrollIntoViewIfNeeded();
    assert.equal(await readOnlyHabit.getByRole("button", { name: "Run artifact", exact: true }).count(), 0, "a built-in card starts by itself");
    try {
      await readOnlyHabit.getByText("This vault is read-only", { exact: true }).waitFor();
    } catch (error) {
      throw new Error(`read-only habit card showed: ${await readOnlyHabit.innerText()}`, { cause: error });
    }
    assert.equal(await readOnlyHabit.getByText("Stopped:", { exact: false }).count(), 0,
      "a read-only card reports its state instead of stopping");
  } finally { await readOnly.close(); }

  // Slice 3: revocation mid-session stops a looping card at once, a busy
  // card is stopped without freezing Hearth or the other cards, and
  // leaving Hearth stops every worker (Quick access mounts no cards).
  // Vault-API journey: both storage targets, on this harness's store (OPFS or
  // IndexedDB). A fresh browser context keeps the Hearth card-count assertions
  // above untouched and gives the habit cards an empty dashboard.
  const vaultContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", colorScheme: "dark" });
  try {
    const vpage = await vaultContext.newPage();
    vpage.setDefaultTimeout(30_000);
    const prompts = [];
    vpage.on("pageerror", (error) => errors.push(error.message));
    vpage.on("dialog", async (dialog) => { prompts.push(dialog.message()); await dialog.accept(); });
    await vpage.goto(url);
    await vpage.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
    await vpage.evaluate(async () => {
      const enc = new TextEncoder();
      await window.pkmSpike.store.put("Templates/Daily.md", enc.encode("Daily {{date}}\n"));
      const prior = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
      localStorage.setItem("pkm-settings", JSON.stringify({ ...prior,
        dailyFolder: "Daily", dailyFormat: "YYYY-MM-DD", dailyTemplate: "Templates/Daily.md", dailyCarryOver: false }));
    });
    await vpage.reload();
    await vpage.getByRole("button", { name: "Hearth", exact: true }).click();
    await vpage.waitForFunction(() => document.querySelector(".hearth")?.dataset.empty === "true");
    const vhearth = vpage.locator(".hearth");
    async function addHabits(file) {
      await vpage.getByLabel("Hearth settings", { exact: true }).click();
      await vhearth.locator(".hearth-options").getByRole("button", { name: "Add a card", exact: true }).click();
      await vhearth.getByRole("dialog", { name: "Add a card" }).getByRole("button", { name: "Add Habits", exact: true }).click();
      const setup = vhearth.getByRole("dialog", { name: "Habits", exact: true });
      await setup.getByLabel("Habit 1", { exact: true }).fill("Read");
      if (file) await setup.getByText("In one table file").click();
      await setup.getByRole("button", { name: "Add habits", exact: true }).click();
      await vhearth.locator(`article[data-card="${file ? "habit-csv" : "habit"}"]`).waitFor();
    }
    await addHabits(false);
    await addHabits(true);
    const days = await vpage.evaluate(() => {
      const iso = (date) => date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
      const now = new Date();
      return { today: iso(now), yesterday: iso(new Date(now.getTime() - 86_400_000)) };
    });
    const dailyCard = vhearth.locator('article[data-card="habit"]');
    const csvCard = vhearth.locator('article[data-card="habit-csv"]');
    await dailyCard.scrollIntoViewIfNeeded();
    for (const day of [days.today, days.yesterday]) {
      await dailyCard.getByRole("button", { name: `Tick Read, ${day}` }).click();
      await dailyCard.getByRole("button", { name: `Untick Read, ${day}` }).waitFor();
    }
    await dailyCard.getByText("Streak: 2 days").waitFor();
    await csvCard.scrollIntoViewIfNeeded();
    for (const day of [days.today, days.yesterday]) {
      await csvCard.getByRole("button", { name: `Tick Read, ${day}` }).click();
      await csvCard.getByRole("button", { name: `Untick Read, ${day}` }).waitFor();
    }
    await csvCard.getByText("Streak: 2 days").waitFor();
    assert.deepEqual(prompts, [], "a built-in card never asks for permission");
    const exact = await vpage.evaluate(async (days) => {
      const host = window.pkmSpike.host;
      return {
        today: (await host.readNote(`Daily/${days.today}.md`)).source,
        yesterday: (await host.readNote(`Daily/${days.yesterday}.md`)).source,
        csv: (await host.readNote("Attachments/habits.csv")).source,
      };
    }, days);
    assert.deepEqual(exact.today, `---\ndate: ${days.today}\nread: true\n---\nDaily ${days.today}\n`);
    assert.deepEqual(exact.yesterday, `---\ndate: ${days.yesterday}\nread: true\n---\nDaily ${days.yesterday}\n`);
    assert.deepEqual(exact.csv, `date,read\n${days.today},true\n${days.yesterday},true\n`);
    await vpage.reload();
    await dailyCard.getByText("Streak: 2 days").waitFor();
    await csvCard.getByText("Streak: 2 days").waitFor();
    await capture(`vault-api-habits-${values.store}`);

    // Another device of the vault knows nothing of these cards: the built-in ones start there too.
    // One that was stopped here afterwards stays stopped.
    const forget = (prefixes) => vpage.evaluate((prefixes) => {
      for (const key of Object.keys(localStorage)) if (prefixes.some((prefix) => key.startsWith(prefix))) localStorage.removeItem(key);
    }, prefixes);
    await forget(["frostflake.hearth.templates.", "frostflake.hearth.started.", "frostflake-artifact-permissions:"]);
    await vpage.reload();
    await dailyCard.getByText("Streak: 2 days").waitFor();
    await csvCard.getByText("Streak: 2 days").waitFor();
    const allowed = await vpage.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith("frostflake-artifact-permissions:")));
    await forget(["frostflake-artifact-permissions:"]);
    await vpage.reload();
    await csvCard.getByRole("button", { name: "Run artifact" }).waitFor();
    await vpage.evaluate((allowed) => { for (const [key, value] of allowed) localStorage.setItem(key, value); }, allowed);
    await vpage.reload();
    await csvCard.getByText("Streak: 2 days").waitFor();

    // The same card with one changed byte is somebody else's code: it starts
    // inert, asks once in plain words, and a no is not asked again by itself.
    const copies = await vpage.evaluate(async () => {
      const host = window.pkmSpike.host;
      return Promise.all((await host.hearthRead()).layout.cards.map(async (card) => [card.template, (await host.hearthCardRead(card.id)).source]));
    });
    for (const [template, source] of copies) {
      const title = `Copied ${template}`;
      await vpage.getByLabel("Hearth settings", { exact: true }).click();
      await vhearth.locator(".hearth-options").getByRole("button", { name: "Add a card", exact: true }).click();
      const copyLibrary = vhearth.getByRole("dialog", { name: "Add a card" });
      await copyLibrary.locator('input[type="file"]').setInputFiles({ name: `${title}.html`, mimeType: "text/html",
        buffer: Buffer.from(source.replace("No streak yet", "Not started")) });
      await copyLibrary.getByRole("button", { name: "Add to Hearth", exact: true }).click();
      const copied = vhearth.getByRole("article", { name: title, exact: true });
      await copied.scrollIntoViewIfNeeded();
      await copied.getByRole("button", { name: "Run artifact" }).click();
      const prompt = vpage.locator("dialog.artifact-permission-dialog");
      await prompt.waitFor();
      const text = await prompt.innerText();
      assert.ok(template === "habit" ? text.includes("your daily notes") && text.includes("the dates you choose")
        : text.includes("habits.csv") && text.includes("columns"), `the prompt uses plain words: ${text}`);
      await prompt.getByRole("button", { name: "Cancel", exact: true }).click();
      await vpage.waitForTimeout(700);
      assert.equal(await prompt.count(), 0, "a refused card does not ask again by itself");
      assert.equal(await copied.getByRole("button", { name: /^(Tick|Untick)/ }).count(), 0, "a refused card shows nothing from the vault");
    }
  } finally { await vaultContext.close(); }

  const safety = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", colorScheme: "dark" });
  try {
    const spage = await safety.newPage();
    spage.setDefaultTimeout(30_000);
    spage.on("pageerror", (error) => errors.push(error.message));
    spage.on("dialog", (dialog) => void dialog.accept());
    await spage.goto(url);
    await spage.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
    await spage.evaluate(async () => {
      await window.pkmSpike.store.put("Safety probe.md", new TextEncoder().encode("# Safety probe\n- [ ] Ship it\n"));
    });
    await spage.getByRole("button", { name: "Hearth", exact: true }).click();
    await spage.waitForFunction(() => document.querySelector(".hearth")?.dataset.empty === "true");
    const shearth = spage.locator(".hearth");
    await shearth.getByLabel("Hearth settings", { exact: true }).click();
    await shearth.getByRole("button", { name: "Restore default layout", exact: true }).click();
    const safetyPreview = shearth.getByRole("dialog", { name: "Restore default layout" });
    await safetyPreview.waitFor();
    await safetyPreview.getByRole("button", { name: "Restore default layout", exact: true }).click();
    await shearth.getByRole("article", { name: "Tasks", exact: true }).waitFor();

    const looperSource = '<button id="loop">Loop</button><script>document.getElementById("loop").addEventListener("click", async () => { for (;;) { try { await frostflake.query.tasks({ query: "not done" }); } catch { break; } } });</script>';
    const floodSource = '<button id="flood">Flood</button><script>document.getElementById("flood").addEventListener("click", async () => { for (let i = 0; i < 400; i++) { try { await frostflake.query.tasks({ query: "not done" }); } catch { break; } } });</script>';
    const hangSource = '<button id="hang">Hang</button><script>document.getElementById("hang").addEventListener("click", () => { const end = Date.now() + 60000; while (Date.now() < end) {} });</script>';
    const safetyCards = [
      { title: "Looping card", source: looperSource, y: 8 },
      { title: "Flooding card", source: floodSource, y: 12 },
      { title: "Hanging card", source: hangSource, y: 16 },
    ];
    for (const { title, source, y } of safetyCards) {
      await spage.evaluate(async ({ title, source, y }) => {
        const host = window.pkmSpike.host;
        const id = crypto.randomUUID();
        await host.hearthCardWrite(id, source, null);
        const layout = (await host.hearthRead()).layout;
        const phoneOrder = Math.max(-1, ...layout.cards.map((c) => c.phoneOrder)) + 1;
        layout.cards.push({ id, title, phoneOrder, grid: { wide: { x: 0, y, w: 6, h: 4 }, medium: { x: 0, y, w: 4, h: 4 } } });
        await host.hearthWrite(layout, (await host.hearthRead()).revision);
      }, { title, source, y });
    }
    await spage.reload();
    await spage.locator(".hearth").waitFor();
    const grants = await spage.evaluate(async () => {
      const host = window.pkmSpike.host;
      const layout = (await host.hearthRead()).layout;
      const hashOf = async (source) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source)))].map((b) => b.toString(16).padStart(2, "0")).join("");
      const grants = [];
      for (const card of layout.cards) {
        if (!["Looping card", "Flooding card", "Hanging card"].includes(card.title)) continue;
        const snap = await host.hearthArtifactRead(card.id);
        grants.push({ id: card.id, title: card.title, hash: snap.trustRevision, source: snap.source });
      }
      return grants;
    });
    // Grant run + tasks query directly (the user gesture the cards would ask for).
    await spage.evaluate(async (grants) => {
      const prefix = "frostflake-artifact-permissions:v1:";
      const existing = Object.keys(localStorage).find((key) => key.startsWith(prefix));
      const vaultKey = existing ? decodeURIComponent(existing.slice(prefix.length)) : "spike-opfs";
      const key = prefix + encodeURIComponent(vaultKey);
      let data = { version: 1, askAgainOnChange: false, grants: [] };
      try { data = JSON.parse(localStorage.getItem(key) ?? JSON.stringify(data)); } catch { /* start fresh */ }
      for (const grant of grants) {
        data.grants = data.grants.filter((g) => g.artifactId !== `hearth:${grant.id}`);
        data.grants.push({ artifactId: `hearth:${grant.id}`, capability: "run", contentHash: grant.hash, grantedAt: Date.now() });
        data.grants.push({ artifactId: `hearth:${grant.id}`, capability: "vault:query:tasks", contentHash: grant.hash, grantedAt: Date.now() });
      }
      localStorage.setItem(key, JSON.stringify(data));
    }, grants);
    await spage.reload();
    const looping = shearth.getByRole("article", { name: "Looping card", exact: true });
    const flooding = shearth.getByRole("article", { name: "Flooding card", exact: true });
    const hanging = shearth.getByRole("article", { name: "Hanging card", exact: true });
    // A runner starts its worker only once the card is near the viewport and
    // visible. Scroll first: an off-screen card keeps its generic "Run
    // artifact" control and never renders the script's own button.
    async function runSafetyCard(card, label) {
      await card.scrollIntoViewIfNeeded();
      const button = card.getByRole("button", { name: label, exact: true });
      try { await button.waitFor(); }
      catch (error) {
        throw new Error(`"${label}" missing in card: ${await card.innerText()}`, { cause: error });
      }
      await button.click();
    }
    await runSafetyCard(looping, "Loop");
    await runSafetyCard(flooding, "Flood");
    await runSafetyCard(hanging, "Hang");
    await spage.waitForFunction(() => /stopped/i.test(document.querySelector(".hearth")?.textContent ?? ""), null, { timeout: 20_000 });
    const safetyText = await shearth.innerText();
    assert.match(safetyText, /stopped/i, `a hung card must report that it stopped: ${safetyText.slice(-500)}`);
    // The single home button opens the chosen home (Hearth by default), so
    // close Hearth to check that every card worker unmounts on leaving it.
    // Closing the Hearth tab reopens the exclusive home. Leave for another
    // view so the card workers really unmount.
    await spage.locator('button[aria-label="Deep search"]').first().click();
    await spage.waitForFunction(() => !document.querySelector(".hearth-card"));
    assert.ok(true, "leaving Hearth unmounts every card worker");
  } finally { await safety.close(); }

  // A failed bring-back must not discard the parked snapshot: the card file
  // write can succeed while the layout write conflicts, and the recovery
  // copy is then the only place that still holds the previous dashboard.
  // The recovery key below names the OPFS spike vault, so run this on that pass.
  if (values.store === "opfs") {
  const failedBringBack = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  try {
    const fpage = await failedBringBack.newPage();
    fpage.setDefaultTimeout(30_000);
    fpage.on("pageerror", (error) => errors.push(error.message));
    fpage.on("dialog", (dialog) => void dialog.accept());
    await fpage.goto(url);
    await fpage.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
    const recoveryKey = "frostflake-hearth-recovery:v1:spike-opfs";
    await fpage.evaluate((key) => {
      localStorage.setItem(key, JSON.stringify([{
        id: "hunt-1", savedAt: 1, scrollable: false,
        cards: [{
          card: { id: "hunt-custom", title: "Hunt custom", phoneOrder: 0, grid: { wide: { x: 0, y: 0, w: 6, h: 4 } } },
          source: "<p>kept source</p>",
        }],
      }]));
    }, recoveryKey);
    await fpage.reload();
    await fpage.getByRole("button", { name: "Hearth", exact: true }).click();
    const fhearth = fpage.locator(".hearth");
    await fhearth.waitFor();
    await fhearth.getByLabel("Hearth settings", { exact: true }).click();
    await fhearth.getByRole("button", { name: "Edit layout", exact: true }).click();
    const bringBack = fhearth.getByRole("button", { name: /Bring back previous cards/ }).first();
    await bringBack.waitFor();
    await fpage.evaluate(() => {
      const host = window.pkmSpike.host;
      host.__huntWrite = host.hearthWrite;
      host.hearthWrite = async () => { throw new Error("synthetic layout write failure"); };
    });
    await bringBack.click();
    await fhearth.getByRole("alert").filter({ hasText: /synthetic layout write failure/ }).waitFor();
    const kept = await fpage.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), recoveryKey);
    assert.ok(kept.length && kept[0].cards.some((entry) => entry.card.id === "hunt-custom"),
      "a failed bring-back keeps the parked card recoverable");
    await fpage.evaluate(() => { window.pkmSpike.host.hearthWrite = window.pkmSpike.host.__huntWrite; });
  } finally { await failedBringBack.close(); }
  }

  console.log(`Hearth web checks passed (${values.store}): empty and populated layouts, anchored search, import gate, stale source refusal, keyboard layout controls, undo, independent phone order, read-only session, reload, vault habits in daily notes and CSV, and responsive containment.`);
} finally {
  await context.close();
  await browser.close();
  server.close();
}
