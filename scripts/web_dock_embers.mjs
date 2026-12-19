#!/usr/bin/env node
// Frostflake dock/home-button + Hearth embers probe. Synthetic OPFS vault only.
// Run through scripts/run_heavy.sh --exclusive (Playwright/Vite are heavy).
// SHOTS_DIR selects where the timestamped PNGs are written.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/web");
const require = createRequire(resolve(webRoot, "package.json"));
const { chromium } = require("playwright");
const { createServer } = require("vite");
const shots = process.env.SHOTS_DIR ?? "/tmp/dock-embers-shots";
mkdirSync(shots, { recursive: true });

const dev = await createServer({ root: webRoot, configFile: resolve(webRoot, "vite.config.ts"),
  server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await dev.listen();
const appUrl = `http://127.0.0.1:${dev.httpServer.address().port}/?store=opfs`;
const browser = await chromium.launch({ headless: true });
const notes = [];

const setPrefs = (page, change) => page.evaluate((next) => {
  const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
  localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, ...next }));
}, change);

async function seed(page) {
  await page.goto(appUrl);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
  await page.evaluate(() => window.pkmSpike.store.put("UI embers.md",
    new TextEncoder().encode("# UI embers\r\nA synthetic note.\r\n")));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
}

async function phoneExplorer(page) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
  await page.locator(".phone-list").waitFor();
}

async function homeLabels(page, mobile) {
  const selector = mobile
    ? ".phone-home .phone-actions button, .phone-dock button"
    : ".side.rail .side-rail-actions button, .create-row button, .sidebar-shortcuts button";
  return page.evaluate((query) => [...document.querySelectorAll(query)]
    .map((el) => el.getAttribute("aria-label") ?? el.textContent.trim())
    .filter((label) => label === "Hearth" || label === "Quick access"), selector);
}

async function openHearth(page, mobile) {
  if (await page.locator(".hearth-light i").count()) return;
  if (mobile) {
    await phoneExplorer(page);
    await page.locator(".phone-home button[aria-label='Hearth']:visible").click();
  } else {
    const button = page.locator('button[aria-label="Hearth"]:visible').first();
    if (!await button.count()) {
      const labels = await page.evaluate(() => [...document.querySelectorAll("button[aria-label]")]
        .map((el) => el.getAttribute("aria-label")).filter(Boolean));
      throw new Error(`no visible Hearth button; labels=${JSON.stringify(labels)}`);
    }
    await button.click();
  }
  await page.locator(".hearth-light i").first().waitFor({ timeout: 15000 });
  await page.locator(".hearth").waitFor();
}

function emberContract(page) {
  return page.evaluate(() => {
    const mote = document.querySelector(".hearth-light i");
    const animations = mote.getAnimations();
    const frameProps = [...new Set(animations.flatMap((animation) =>
      animation.effect.getKeyframes().flatMap((frame) => Object.keys(frame)
        .filter((key) => !["offset", "easing", "computedTiming", "composite", "pseudoElement", "computedOffset", "linearEasing"].includes(key)))))];
    const before = { left: mote.style.left, top: mote.style.top, width: getComputedStyle(mote).width,
      height: getComputedStyle(mote).height };
    return { name: getComputedStyle(mote).animationName, frameProps, before,
      times: animations.map((animation) => Number(animation.currentTime)) };
  });
}

try {
  for (const [shell, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 412, height: 915 }]]) {
    const mobile = shell === "phone";
    if (process.env.PROBE_STAGE !== "embers") for (const choice of ["hearth", "quick"]) {
      const context = await browser.newContext({ viewport, reducedMotion: "no-preference" });
      try {
        const page = await context.newPage();
        await seed(page);
        await setPrefs(page, { desktopHome: choice, phoneHome: choice, mode: "light", density: "comfortable" });
        await page.reload();
        await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
        if (mobile) await phoneExplorer(page);
        const labels = await homeLabels(page, mobile);
        assert.deepEqual([...new Set(labels)], [choice === "hearth" ? "Hearth" : "Quick access"],
          `${shell}/${choice}: one home kind beside Search, no duplicate of the other`);
        const expected = choice === "hearth" ? "Hearth" : "Quick access";
        if (mobile) await page.locator(`.phone-home button[aria-label='${expected}']:visible`).click();
        else {
          const button = page.locator(`button[aria-label='${expected}']:visible`).first();
          if (await button.count()) await button.click();
        }
        const surface = await page.evaluate(() => ({ hearth: document.querySelectorAll(".hearth").length,
          quick: document.querySelectorAll(".quick-access").length }));
        if (choice === "hearth") assert.ok(surface.hearth >= 1, `${shell}: Hearth home screen remains reachable`);
        else assert.ok(surface.quick >= 1, `${shell}: Quick access panel remains reachable`);
        notes.push({ shell, choice, labels });
      } finally { await context.close(); }
    }

    if (process.env.PROBE_STAGE !== "home") for (const [mode, density] of [["light", "comfortable"], ["light", "compact"], ["dark", "comfortable"], ["dark", "compact"]]) {
      const context = await browser.newContext({ viewport, reducedMotion: "no-preference" });
      try {
        const page = await context.newPage();
        await seed(page);
        await setPrefs(page, { desktopHome: "hearth", phoneHome: "hearth", mode, density });
        await page.reload();
        await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
        await openHearth(page, mobile);
        const contract = await emberContract(page);
        assert.equal(contract.name, "hearth-ember", `${shell}/${mode}: embers use the CSS animation`);
        assert.ok(contract.frameProps.length > 0, "the animation has keyframes");
        for (const property of contract.frameProps) {
          assert.ok(["transform", "opacity"].includes(property),
            `${shell}/${mode}: keyframes animate ${property}, not a compositor-only property`);
        }
        // A re-render (ResizeObserver updates Hearth's box state) must not
        // restart the animation.
        const before = contract.times[0];
        await page.setViewportSize({ width: viewport.width - 1, height: viewport.height });
        await page.waitForTimeout(120);
        await page.setViewportSize(viewport);
        await page.waitForTimeout(120);
        const after = (await emberContract(page)).times[0];
        assert.ok(after > before + 100 && after < before + 2000,
          `${shell}/${mode}: ember animation restarted on re-render (${before} -> ${after})`);
        const still = await page.evaluate(() => {
          const mote = document.querySelector(".hearth-light i");
          const style = getComputedStyle(mote);
          return { left: mote.style.left, top: mote.style.top, width: style.width, height: style.height };
        });
        assert.deepEqual(still, contract.before, `${shell}/${mode}: animation changed layout geometry`);
        for (const [index, delay] of [400, 1200, 2500, 4000].entries()) {
          if (index > 0) await page.waitForTimeout(delay - [400, 1200, 2500, 4000][index - 1]);
          const name = `${shell}-${mode}-${density}-t${delay}.png`;
          await page.locator(".hearth").screenshot({ path: resolve(shots, name) });
        }
        notes.push({ shell, mode, density, embers: contract.frameProps, restarted: false });
      } finally { await context.close(); }
    }

    if (process.env.PROBE_STAGE === "home") continue;
    const reduced = await browser.newContext({ viewport, reducedMotion: "reduce" });
    try {
      const page = await reduced.newPage();
      await seed(page);
      await setPrefs(page, { desktopHome: "hearth", phoneHome: "hearth", mode: "light", density: "comfortable" });
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
      await openHearth(page, mobile);
      const reducedStyle = await page.evaluate(() => {
        const style = getComputedStyle(document.querySelector(".hearth-light i"));
        return { display: style.display, name: style.animationName, opacity: Number(style.opacity) };
      });
      assert.notEqual(reducedStyle.display, "none", `${shell}: reduced motion must not hide the ember layer`);
      assert.equal(reducedStyle.name, "none", `${shell}: reduced motion stops decoration`);
      assert.ok(reducedStyle.opacity > 0, `${shell}: the static motes stay visible`);
      notes.push({ shell, reducedMotion: reducedStyle });
    } finally { await reduced.close(); }
  }
  console.log(JSON.stringify(notes));
  console.log(`Dock/home button and ember probe passed; screenshots in ${shots}`);
} finally {
  await browser.close();
  await dev.close();
}
