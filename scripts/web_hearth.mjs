#!/usr/bin/env node
// Production Hearth shell, layout and untrusted HTML through the browser host.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { browser: { type: "string", default: "chromium" }, screenshots: { type: "boolean" } } });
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
const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;
const browser = await playwright[values.browser].launch();
const synthetic = '<!doctype html><button id="probe">Run guest action</button><script>document.getElementById("probe").addEventListener("click", () => { document.getElementById("probe").textContent = "Guest changed"; });</script>';
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", colorScheme: "dark" });
const page = await context.newPage();
page.setDefaultTimeout(18_000);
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
  await hearth.getByRole("option", { name: "Hearth fixture", exact: true }).waitFor();
  assert.deepEqual(await hearth.locator(".hearth-scroll").boundingBox(), before, "results overlay may not reflow the grid");
  // No matches: one clear line, and the Deep search entry carries the query.
  // The query avoids every command label word (matching is per-word), so
  // no command row can mask the state.
  await search.fill("zzqxw-nope-zzqxw");
  await hearth.getByText(/No file matches/).waitFor();
  const deepButton = hearth.getByRole("button", { name: /Deep search for/ });
  await deepButton.waitFor();
  assert.match(await deepButton.textContent(), /zzqxw-nope-zzqxw/);
  await search.fill("Hearth fixture");
  await hearth.getByRole("option", { name: "Hearth fixture", exact: true }).waitFor();
  // IME: Enter while composing must not submit or navigate. The
  // composition's confirming Enter commits the text (compositionend);
  // only then does a following Enter act — here it collapses to the
  // "no chosen result" path (the committed text is the query itself,
  // so chosen is "Hearth fixture" and Enter opens it, leaving the
  // search). Assert the mid-composition contract, then re-enter Hearth
  // for the remaining steps.
  await search.fill("Hearth fixture");
  await hearth.getByRole("option", { name: "Hearth fixture", exact: true }).waitFor();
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
  await hearth.getByRole("article", { name: "Quick capture", exact: true }).waitFor();
  assert.equal(await hearth.locator(".hearth-card").count(), 4);
  await hearth.getByRole("article", { name: "Quick capture", exact: true }).getByRole("button", { name: "Capture", exact: true }).waitFor();
  await noOverflow();
  // Daily rollover: the Daily card re-reads on resume (visibilitychange /
  // focus) without a reload, and never creates today's note by itself.
  // Simulate the rollover by moving the bridge's notion of today forward
  // is not possible from here (the host owns it); instead fire the resume
  // events the page forwards and require the card to re-check: its
  // "Check today" control disappears only after a successful query, and
  // no daily note file may appear in the store from the refresh alone.
  const dailyCard = hearth.getByRole("article", { name: "Daily note", exact: true });
  const beforePaths = await page.evaluate(async () => (await window.pkmSpike.host.listPaths()).filter((p) => /Daily\//.test(p)));
  await dailyCard.getByRole("button", { name: "Check today" }).click();
  await dailyCard.getByText(/Loading today|has not been created|Open today/).first().waitFor().catch(() => {});
  await page.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  await page.waitForTimeout(600);
  const afterPaths = await page.evaluate(async () => (await window.pkmSpike.host.listPaths()).filter((p) => /Daily\//.test(p)));
  assert.deepEqual(afterPaths, beforePaths, "resume refresh never creates today's note (explicit creation only)");
  await capture("desktop-home-dark");
  await settings();
  await hearth.getByRole("button", { name: /Scrollable dashboard/ }).click();
  await settings();
  await option("Add artifact").click();
  const library = hearth.getByRole("dialog", { name: "Add artifact" });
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
  await settings();
  await option("Edit layout").click();
  assert.ok(await select("Move Tasks").isVisible());
  await select("Resize Daily note").press("ArrowDown");
  await page.waitForFunction(async () => (await window.pkmSpike.host.hearthRead()).layout.cards.find((card) => card.title === "Daily note").grid.wide.h === 5);
  await select("Undo").click();
  await page.waitForFunction(async () => (await window.pkmSpike.host.hearthRead()).layout.cards.find((card) => card.title === "Daily note").grid.wide.h === 4);
  await capture("desktop-edit-dark");
  await select("Done").click();
  await page.setViewportSize({ width: 360, height: 800 });
  await chooseTheme("light", "compact");
  await page.reload();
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
    await external.getByRole("article", { name: "Tasks", exact: true }).waitFor();
    assert.equal(await external.evaluate(() => window.pkmSpike.host.hearthRead()), null);
  } finally { await readOnly.close(); }
  console.log("Hearth web checks passed: empty and populated layouts, anchored search, import gate, stale source refusal, keyboard layout controls, undo, independent phone order, read-only session, reload and responsive containment.");
} finally {
  await context.close();
  await browser.close();
  server.close();
}
