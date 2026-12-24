#!/usr/bin/env node
// RED/GREEN evidence for iris/fix-hearth-1214: ten reported Frostflake
// regressions in the real web build. Each scenario reports independently so
// one CI run names every failing behavior. Screenshots go to test-results.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { choosePhoneHome } from "./web_phone.mjs";
import { fileURLToPath } from "node:url";

const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const dist = resolve(root, "apps/web/dist");
const evidence = join(root, "test-results", "fix-hearth-1214");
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
  page.setDefaultTimeout(10_000);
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
function card(page, title) {
  return page.locator(".hearth").getByRole("article", { name: title, exact: true });
}
/** The built-in card with changed code: from then on it is an imported card. */
async function importCopy(page, template, title, from, to) {
  const source = await page.evaluate(async (template) => {
    const host = window.pkmSpike.host;
    const card = (await host.hearthRead()).layout.cards.find((entry) => entry.template === template);
    return (await host.hearthCardRead(card.id)).source;
  }, template);
  assert.ok(source.includes(from), `the ${template} card no longer contains ${from}`);
  await page.getByLabel("Hearth settings", { exact: true }).click();
  await page.locator(".hearth-options").getByRole("button", { name: "Add a card", exact: true }).click();
  const library = page.getByRole("dialog", { name: "Add a card" });
  await library.locator('input[type="file"]').setInputFiles({ name: `${title}.html`, mimeType: "text/html", buffer: Buffer.from(source.replace(from, to)) });
  await library.getByRole("button", { name: "Add to Hearth", exact: true }).click();
  const copied = card(page, title);
  await copied.scrollIntoViewIfNeeded();
  await copied.getByRole("button", { name: "Run artifact" }).click();
  return copied;
}
async function setSettings(page, change) {
  // The settings provider writes the settings it loaded once it mounts, which
  // is after window.pkmSpike appears; a write before that would be replaced.
  // Its first effects also set the root's density, so wait for that.
  await page.waitForFunction(() => !!document.documentElement.dataset.density);
  await page.evaluate((change) => {
    const prior = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
    localStorage.setItem("pkm-settings", JSON.stringify({ ...prior, ...change }));
  }, change);
}

try {
  await check("item 1: Quick access snow reaches the workspace edges and the right panes stay visible", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "no-preference" });
    try {
      const page = await openApp(context);
      await setSettings(page, { home: "quick" });
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
      await page.locator(".quick-access").waitFor();
      const snow = page.locator(".quick-access .graph-snow");
      await snow.waitFor();
      const geometry = await page.evaluate(() => {
        const box = document.querySelector(".quick-access .graph-snow").getBoundingClientRect();
        const scroll = document.querySelector(".doc-scroll").getBoundingClientRect();
        return { snow: { x: box.x, width: box.width, height: box.height }, scroll: { x: scroll.x, width: scroll.width, height: scroll.height } };
      });
      assert.ok(Math.abs(geometry.snow.x - geometry.scroll.x) <= 2, `snow starts at ${geometry.snow.x}, workspace at ${geometry.scroll.x}`);
      assert.ok(geometry.snow.width >= geometry.scroll.width - 2, `snow ${geometry.snow.width}px vs workspace ${geometry.scroll.width}px`);
      assert.ok(geometry.snow.height >= geometry.scroll.height - 2, `snow ${geometry.snow.height}px vs workspace ${geometry.scroll.height}px`);
      assert.equal(await page.locator(".right-col").isVisible(), true, "Quick access must keep the right panes");
      await capture(page, "quick-access-edge-to-edge");
    } finally { await context.close(); }
  });

  await check("item 2: Hearth embers stay visible in both themes and stop decoration under reduced motion", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "no-preference", colorScheme: "dark" });
    try {
      const page = await openApp(context);
      await openHearth(page);
      await defaults(page);
      const embers = page.locator(".hearth-light i");
      assert.ok(await embers.count() >= 8, "the Hearth draft calls for sparse embers");
      const style = await embers.first().evaluate((node) => {
        const computed = getComputedStyle(node);
        return {
          peak: Number(computed.getPropertyValue("--ember-opacity")),
          shadow: computed.boxShadow, display: computed.display,
          name: computed.animationName, duration: parseFloat(computed.animationDuration),
        };
      });
      // Instantaneous opacity varies through the fade-in/out; pin its peak.
      assert.ok(style.peak >= 0.3, `embers are invisible (peak opacity ${style.peak})`);
      assert.notEqual(style.shadow, "none", "embers carry a warm glow");
      assert.notEqual(style.display, "none");
      assert.equal(style.name, "hearth-ember", "embers use the composited rise");
      assert.ok(style.duration >= 8 && style.duration <= 14, `a crossing takes 8-14 s, got ${style.duration}s`);
      await capture(page, "hearth-embers-dark");
      await page.evaluate(() => {
        const prior = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
        localStorage.setItem("pkm-settings", JSON.stringify({ ...prior, mode: "light", density: "compact" }));
      });
      await page.reload();
      await openHearth(page);
      const light = await page.locator(".hearth-light i").first().evaluate((node) => {
        const computed = getComputedStyle(node);
        return {
          peak: Number(computed.getPropertyValue("--ember-opacity")),
          scale: Number(computed.getPropertyValue("--ember-opacity-scale")),
        };
      });
      assert.ok(light.peak >= 0.3 && light.scale > 0 && light.scale <= 1,
        `light-theme embers are invisible (peak ${light.peak}, scale ${light.scale})`);
      await capture(page, "hearth-embers-light-compact");
    } finally { await context.close(); }
    const reduced = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    try {
      const page = await openApp(reduced);
      await openHearth(page);
      const reducedStyle = await page.locator(".hearth-light i").first().evaluate((node) => {
        const computed = getComputedStyle(node);
        return {
          display: computed.display, name: computed.animationName,
          opacity: Number(computed.opacity), transform: computed.transform,
          top: computed.top,
        };
      });
      assert.notEqual(reducedStyle.display, "none", "reduced motion must not hide the ember layer");
      assert.equal(reducedStyle.name, "none", "reduced motion stops decoration, it does not drift");
      assert.ok(reducedStyle.opacity > 0, "the static motes stay visible");
      assert.equal(reducedStyle.transform, "none", "static motes have no transform change");
      assert.notEqual(reducedStyle.top, "auto", "motes park at fixed positions");
    } finally { await reduced.close(); }
  });

  await check("item 3: one home choice, Hearth by default, Quick access when chosen (rail and phone)", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const page = await openApp(context);
      const collapse = page.getByRole("button", { name: "Collapse sidebar", exact: true });
      if (await collapse.count()) await collapse.click();
      else {
        throw new Error(`no collapse control: side-control=${await page.locator(".side-control").getAttribute("aria-label")}; body=${(await page.locator("body").innerText()).slice(0, 240)}`);
      }
      const rail = page.locator(".side.rail .side-rail-actions");
      const railLabels = await rail.locator("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));
      assert.equal(railLabels.filter((label) => label === "Hearth").length, 1, `default rail icon is Hearth: ${JSON.stringify(railLabels)}`);
      assert.ok(!railLabels.includes("Quick access"), "the two homes are mutually exclusive");
      await setSettings(page, { home: "quick" });
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
      if (await page.locator(".side.rail").count() === 0) await page.locator(".side-control").click();
      const quickLabels = await page.locator(".side.rail .side-rail-actions button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));
      assert.ok(quickLabels.includes("Quick access"), `Quick access rail icon after the choice: ${JSON.stringify(quickLabels)}`);
      assert.ok(!quickLabels.includes("Hearth"), "Hearth icon is replaced by the Quick access choice");
      await capture(page, "rail-quick-access-choice");
    } finally { await context.close(); }
    const phone = await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });
    try {
      const page = await openApp(phone);
      // The phone's own choice (user, December 22, 2026): Quick access first, Hearth when chosen.
      await page.locator(".phone-quick").waitFor();
      assert.equal(await page.locator(".hearth").count(), 0, "phone home defaults to Quick access");
      await capture(page, "phone-home-default-icon");
      await choosePhoneHome(page, "Hearth");
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
      await page.locator(".hearth").waitFor();
      assert.equal(await page.locator(".phone-quick").count(), 0, "the Hearth choice replaces Quick access on the phone");
    } finally { await phone.close(); }
  });

  await check("item 6/F6: Quick capture can be granted and never silently drops a note", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    try {
      const page = await openApp(context);
      await openHearth(page);
      await defaults(page);
      const builtIn = card(page, "Quick capture");
      await builtIn.getByPlaceholder("Write a quick note").fill("Straight to Inbox");
      await builtIn.getByRole("button", { name: "Capture", exact: true }).click();
      await builtIn.getByText("Saved to Inbox.", { exact: true }).waitFor();
      assert.equal(await page.locator("dialog.artifact-permission-dialog").count(), 0, "the app's own card does not ask");
      assert.equal(await builtIn.getByPlaceholder("Write a quick note").inputValue(), "", "a saved draft is cleared");

      const captureCard = await importCopy(page, "quick-capture", "Copied capture", "Write something first.", "Write something.");
      const prompt = page.locator("dialog.artifact-permission-dialog");
      const captured = () => page.evaluate(async () => (await window.pkmSpike.host.listInbox()).flatMap((group) => group.notes).filter((note) => note.title.includes("art project")));
      await captureCard.getByPlaceholder("Write a quick note").fill("My first note: art project ideas for class");
      await captureCard.getByRole("button", { name: "Capture", exact: true }).click();
      await prompt.getByRole("button", { name: "Cancel", exact: true }).click();
      await captureCard.getByText("Not allowed — nothing was saved.", { exact: true }).waitFor();
      assert.deepEqual(await captured(), [], "a refused capture must not create a note");
      assert.equal(await captureCard.getByPlaceholder("Write a quick note").inputValue(), "My first note: art project ideas for class", "the draft survives a refusal");
      await captureCard.getByRole("button", { name: "Capture", exact: true }).click();
      await prompt.getByRole("button", { name: "Allow", exact: true }).click();
      await captureCard.getByText("Saved to Inbox.", { exact: true }).waitFor();
      assert.equal((await captured()).length, 1);
    } finally { await context.close(); }
  });

  await check("item 6/F10: a copied Habits card can be granted under Permissions instead of a bare denial", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    try {
      const page = await openApp(context);
      await page.evaluate(() => {
        const prior = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
        localStorage.setItem("pkm-settings", JSON.stringify({ ...prior,
          dailyFolder: "Daily", dailyFormat: "YYYY-MM-DD", dailyTemplate: "Templates/Daily.md", dailyCarryOver: false }));
      });
      await page.evaluate(async () => {
        await window.pkmSpike.store.put("Templates/Daily.md", new TextEncoder().encode("Daily {{date}}\n"));
      });
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
      await openHearth(page);
      await page.getByRole("button", { name: "Choose cards", exact: true }).click();
      await page.getByRole("dialog", { name: "Add a card" }).getByRole("button", { name: "Add Habits", exact: true }).click();
      await page.getByLabel("Habit 1", { exact: true }).fill("Read");
      await page.getByRole("button", { name: "Add habits", exact: true }).click();
      await card(page, "Habits").waitFor();
      const habitCard = await importCopy(page, "habit", "Copied habits", "No streak yet", "Not started");
      await page.locator("dialog.artifact-permission-dialog").getByRole("button", { name: "Cancel", exact: true }).click();
      await habitCard.scrollIntoViewIfNeeded();
      await habitCard.locator(".hearth-card-actions > summary").click();
      await habitCard.getByRole("button", { name: "Permissions", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Artifact permissions" });
      await dialog.waitFor();
      await capture(page, "habit-grant-ui");
      const allow = dialog.getByRole("button", { name: /Allow.*daily notes/i });
      assert.equal(await allow.count(), 1, "Settings must offer a grant for the declared daily-note scope");
      await allow.click();
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      const today = await page.evaluate(() => {
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      });
      const grantsNow = await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((key) => key.startsWith("frostflake-artifact-permissions:v1:")).map((key) => [key, localStorage.getItem(key)])));
      await habitCard.getByRole("button", { name: `Tick Read, ${today}` }).click();
      await page.waitForTimeout(700);
      await page.waitForFunction(async (day) => {
        const source = (await window.pkmSpike.host.readNote(`Daily/${day}.md`)).source;
        return source.includes("read: true");
      }, today, { timeout: 10_000 });
    } finally { await context.close(); }
  });

  await check("item 6/F20: phone home has no stray box and no card hidden under the dock", async () => {
    const context = await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });
    try {
      const page = await openApp(context);
      await choosePhoneHome(page, "Hearth");
      await defaults(page);
      // Bring the last card fully into the scroll viewport before measuring;
      // the card list grows with the saved layout, so a fixed scrollTop is
      // not a reliable way to reach the bottom.
      await page.locator(".hearth-card").last().scrollIntoViewIfNeeded();
      // Cards now load as soon as the view mounts, so the list can grow after
      // scrollIntoViewIfNeeded; scroll to the container's real end, where its
      // bottom padding keeps the last card clear of the fixed phone dock.
      await page.waitForFunction(() => {
        const frames = [...document.querySelectorAll(".hearth-card .artefact-frame")];
        return frames.length > 0 && frames.every((frame) => frame.getBoundingClientRect().height > 0);
      }, null, { timeout: 10_000 });
      await page.evaluate(() => {
        const scroll = document.querySelector(".hearth-scroll");
        if (scroll) scroll.scrollTop = scroll.scrollHeight;
      });
      await page.waitForTimeout(300);
      // A late snapshot can still grow the list; pin to its real end again.
      await page.evaluate(() => {
        const scroll = document.querySelector(".hearth-scroll");
        if (scroll) scroll.scrollTop = scroll.scrollHeight;
      });
      const boxes = await page.locator(".hearth-card input[type=checkbox]").evaluateAll((items) =>
        items.map((item) => ({ width: item.getBoundingClientRect().width, height: item.getBoundingClientRect().height })));
      for (const box of boxes) assert.ok(box.width <= 24 && box.height <= 24, `stray checkbox box ${JSON.stringify(box)}`);
      const geometry = await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll(".hearth-card"));
        const last = cards[cards.length - 1].getBoundingClientRect();
        const dock = document.querySelector(".phone-dock").getBoundingClientRect();
        return { cardBottom: last.bottom, dockTop: dock.top };
      });
      assert.ok(geometry.cardBottom <= geometry.dockTop + 2, `last card bottom ${geometry.cardBottom} is under dock top ${geometry.dockTop}`);
      // One surface: Hearth's canvas reaches the bottom edge, under a clear foot.
      const surface = await page.evaluate(() => ({ bottom: document.querySelector(".hearth").getBoundingClientRect().bottom,
        light: document.querySelector(".hearth-light").getBoundingClientRect().bottom, screen: window.innerHeight,
        find: document.querySelector(".phone-find").getBoundingClientRect().top, cards: document.querySelector(".hearth-scroll").getBoundingClientRect().bottom,
        foot: getComputedStyle(document.querySelector(".phone-foot")).backgroundColor }));
      assert.ok(Math.abs(surface.bottom - surface.screen) <= 1 && Math.abs(surface.light - surface.screen) <= 1, `Hearth ends above the bottom edge: ${JSON.stringify(surface)}`);
      assert.equal(surface.foot, "rgba(0, 0, 0, 0)", "the search field and dock have no band of their own");
      assert.ok(surface.cards <= surface.find, `cards run under the search field: ${JSON.stringify(surface)}`);
      await capture(page, "phone-home-clear-of-dock");
    } finally { await context.close(); }
  });

  await check("item 6/F3: the notebook name is visible in the sidebar header", async () => {
    const id = "0123456789abcdef0123456789abcdef";
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      await context.addInitScript((vaultId) => {
        localStorage.setItem("rust-pkm.vaults", JSON.stringify([{
          id: vaultId, name: "Dana's Classroom", kind: "app", writable: true,
          last_opened: Date.now(), location: `notes-${vaultId}`, store: "opfs", profile: "object",
        }]));
      }, id);
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      await page.goto(base + `?vault=${id}`);
      await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
      const name = page.locator(".vault-trigger b.subtitle");
      await name.waitFor();
      assert.equal((await name.textContent())?.trim(), "Dana's Classroom");
      const box = await name.boundingBox();
      assert.ok(box && box.width > 60 && box.height > 8, `notebook name is clipped: ${JSON.stringify(box)}`);
      const color = await name.evaluate((node) => getComputedStyle(node).color);
      assert.notEqual(color, "rgb(255, 255, 255)", "notebook name must not be white-on-light in Glacier light");
      await capture(page, "notebook-name-header");
    } finally { await context.close(); }
  });

  await check("item 5: adding an artifact works without crypto.randomUUID", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    try {
      await context.addInitScript(() => {
        Object.defineProperty(Crypto.prototype, "randomUUID", { configurable: true, value: undefined });
      });
      const page = await openApp(context);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await openHearth(page);
      await page.getByLabel("Hearth settings", { exact: true }).click();
      await page.locator(".hearth").getByRole("button", { name: "Add a card", exact: true }).click();
      const library = page.getByRole("dialog", { name: "Add a card" });
      await library.locator('input[type="file"]').setInputFiles({ name: "No random UUID.html", mimeType: "text/html",
        buffer: Buffer.from('<!doctype html><button id="probe">Probe</button><script>document.getElementById("probe").addEventListener("click", () => { document.getElementById("probe").textContent = "Changed"; });</script>') });
      await library.getByRole("button", { name: "Add to Hearth", exact: true }).click();
      const guest = card(page, "No random UUID");
      await guest.waitFor();
      assert.deepEqual(errors, [], `no randomUUID must not break artifact creation: ${JSON.stringify(errors)}`);
      await capture(page, "artifact-without-randomuuid");
    } finally { await context.close(); }
  });
} finally {
  await browser.close();
  server.close();
}

if (failures.length) {
  console.log(`\n${failures.length} scenario(s) failed:\n${failures.map(({ name, message }) => `- ${name}: ${message}`).join("\n")}`);
  process.exitCode = 1;
} else {
  console.log("All fix-hearth-1214 web scenarios passed.");
}
