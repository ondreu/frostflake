#!/usr/bin/env node
// The winter landscape behind the welcome screen and in Settings -> About, in
// the real web app: in windows of every shape the words stand clear of the
// mountains, the snow falls from above the edge down to the ground, nothing
// but transform and opacity moves, and it stops with its setting, with reduced
// motion and while the window is hidden. Synthetic notes only.
//
//   node scripts/web_scene_probe.mjs [--shots DIR]
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { openPhoneSettings } from "./web_phone.mjs";

const { values: options } = parseArgs({ options: { shots: { type: "string" }, browser: { type: "string", default: "chromium" } } });
const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/web");
const require = createRequire(resolve(webRoot, "package.json"));
const browserType = require("playwright")[options.browser];
const { createServer } = require("vite");
if (options.shots) await mkdir(options.shots, { recursive: true });

const server = await createServer({ root: webRoot, configFile: resolve(webRoot, "vite.config.ts"), server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const base = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await browserType.launch();
const settle = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

/** What must hold wherever the landscape stands. `words` is what it may not reach. */
async function check(page, name, words) {
  await page.locator(".land-high").waitFor();
  const seen = await page.evaluate((words) => {
    const box = (element) => element.getBoundingClientRect();
    const scene = document.querySelector(".welcome-scene"), snow = document.querySelector(".welcome-snow"), place = box(scene);
    const shown = [...document.querySelectorAll(words)].filter((element) => box(element).height);
    // The snow in front covers a mountain's foot; its deepest dip is 9 of its 24 high.
    const ground = box(document.querySelector(".land-ground")), foot = ground.top + ground.height * 9 / 24;
    const peaks = [...document.querySelectorAll(".land-peak")].filter((peak) => box(peak).height);
    const planes = peaks.flatMap((peak) => [...peak.querySelectorAll("path")]).map((path) => ({ path, back: path.getScreenCTM().inverse() }));
    const behind = (x, y) => y < foot && planes.some(({ path, back }) => path.isPointInFill(new DOMPoint(x, y).matrixTransform(back)));
    const lines = (word) => { const range = document.createRange(); range.selectNodeContents(word); return word.textContent.trim() ? [...range.getClientRects()].filter((line) => line.width) : [box(word)]; };
    const covered = ({ left, top, width, height }) => Array.from({ length: 80 }, (_, at) => behind(left + width * (at % 16) / 15, top + height * Math.floor(at / 16) / 4)).some(Boolean);
    const over = shown.filter((word) => lines(word).some(covered)).map((word) => word.textContent);
    const flakes = [...snow.children].filter((flake) => getComputedStyle(flake).display !== "none");
    const ways = flakes.map((flake) => {
      const [move] = flake.getAnimations(), { duration: length, delay } = move.effect.getComputedTiming();
      const at = (part) => { move.pause(); move.currentTime = delay + part * length; return { ...box(flake).toJSON(), opacity: Number(getComputedStyle(flake).opacity) }; };
      const way = { start: at(0).bottom - place.top, end: at(.9999), begun: delay <= 0, moves: move.effect.getKeyframes().flatMap((frame) => Object.keys(frame)) };
      way.end = { gap: way.end.bottom - place.bottom, opacity: way.end.opacity };
      move.play();
      return way;
    });
    return {
      over, words: shown.length, summit: Math.min(...peaks.map((peak) => box(peak).top)), top: place.top, ways,
      hidden: [scene, snow].every((part) => part.getAttribute("aria-hidden") === "true" && getComputedStyle(part).pointerEvents === "none"),
      reach: [...scene.querySelectorAll("a, button, input, [tabindex]")].length, wide: document.documentElement.scrollWidth > innerWidth,
    };
  }, words);
  assert.ok(seen.words, `${name}: the words are there`);
  assert.deepEqual(seen.over, [], `${name}: no mountain stands behind the words`);
  assert.ok(seen.summit > seen.top, `${name}: the summit is in the picture`);
  assert.ok(seen.hidden && seen.reach === 0, `${name}: hidden from a screen reader, never in the way of a press or the focus`);
  assert.equal(seen.wide, false, `${name}: nothing is wider than the window`);
  assert.ok(seen.ways.length >= 20, `${name}: it snows`);
  for (const way of seen.ways) {
    assert.ok(way.begun, `${name}: the snow has been falling when the screen opens`);
    assert.ok(way.start <= 0, `${name}: a flake comes from above the edge, not ${way.start}px under it`);
    assert.ok(way.end.gap >= -1 && way.end.opacity < .01, `${name}: a flake falls to the ground: ${JSON.stringify(way.end)}`);
    assert.deepEqual([...new Set(way.moves)].filter((key) => !["offset", "computedOffset", "easing", "composite", "transform", "opacity"].includes(key)), [], `${name}: only transform and opacity move`);
  }
}

const states = (page) => page.locator(".welcome-snow i").first().evaluate((flake) => getComputedStyle(flake).animationPlayState);
const snowing = (page) => page.locator(".welcome-snow").evaluate((snow) => getComputedStyle(snow).display !== "none");
/** Hidden and shown again, the setting off, and less motion asked for. */
async function stops(page, name, open) {
  assert.equal(await states(page), "running", name);
  for (const [hidden, state] of [[true, "paused"], [false, "running"]]) {
    await page.evaluate((hidden) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
    assert.equal(await states(page), state, `${name}: ${hidden ? "rests while hidden" : "goes on when seen again"}`);
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await snowing(page), false, `${name}: reduced motion shows a still scene`);
  assert.equal(await page.evaluate(() => document.querySelector(".welcome-scene").getAnimations({ subtree: true }).length), 0, `${name}: nothing in it moves`);
  assert.ok(await page.locator(".land-high").isVisible(), `${name}: the mountains stay`);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() => localStorage.setItem("pkm-settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("pkm-settings") ?? "{}"), welcomeSnow: false })));
  await open();
  await page.locator(".land-high").waitFor();
  assert.equal(await snowing(page), false, `${name}: the setting turns the snow off`);
  assert.ok(await page.locator(".land-high").isVisible(), `${name}: and leaves the mountains`);
}
const shot = async (page, name) => { if (options.shots) { await settle(page); await page.screenshot({ path: join(options.shots, `${name}.png`) }); } };

async function visit(name, [width, height], mode, notebooks, work, userAgent) {
  const context = await browser.newContext({ userAgent, viewport: { width, height }, deviceScaleFactor: options.shots ? 2 : 1 });
  const page = await context.newPage(), errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(({ mode, notebooks }) => {
    if (localStorage.getItem("pkm-settings")) return;
    localStorage.setItem("pkm-settings", JSON.stringify({ mode }));
    if (notebooks) localStorage.setItem("rust-pkm.vaults", JSON.stringify(["Field notes", "Reading", "Garden"].map((name, index) => {
      const id = String(index + 1).repeat(32);
      return { id, name, location: `notes-${id}`, store: "opfs", last_opened: Math.floor(Date.now() / 1000) - index * 86400 };
    })));
  }, { mode, notebooks });
  await work(page);
  assert.deepEqual(errors, [], `${name}: no page errors`);
  await context.close();
}

async function welcome(shape, size, mode, notebooks) {
  const name = `welcome-${shape}-${mode}${notebooks ? "-notebooks" : ""}`;
  await visit(name, size, mode, notebooks, async (page) => {
    const open = async () => { await page.goto(`${base}?welcome=1`); await page.locator(".welcome-choices").waitFor(); if (notebooks) await page.locator(".welcome-last").waitFor(); };
    await open();
    await page.waitForTimeout(700);
    await shot(page, name);
    await check(page, name, ".welcome-head > *, .welcome-choice :is(b, small, .icon), .welcome-page h2");
    if (shape === "desktop" && mode === "dark" && !notebooks) await stops(page, name, open);
  });
}

/** The Linux app's engine draws the whole window for each step, so there a clock takes few of them. */
async function clock() {
  await visit("clock", [1280, 800], "dark", false, async (page) => {
    await page.goto(`${base}?welcome=1`);
    await page.locator(".welcome-choices").waitFor();
    const taken = () => page.evaluate(async () => {
      const flake = document.querySelector(".welcome-snow i"), [fall] = flake.getAnimations(), seen = new Set(), from = Number(fall.currentTime), start = performance.now();
      while (performance.now() - start < 1000) { seen.add(fall.currentTime); await new Promise((done) => setTimeout(done, 4)); }
      return { steps: seen.size - 1, fallen: Number(fall.currentTime) - from, own: fall.playState };
    });
    const awake = await taken();
    assert.equal(awake.own, "paused", "the engine moves nothing by itself");
    assert.ok(awake.steps >= 10 && awake.steps <= 22, `about 20 steps a second, not ${awake.steps}`);
    assert.ok(Math.abs(awake.fallen - 1000) < 150, `the snow falls as fast as elsewhere: ${awake.fallen} ms in a second`);
    await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
    assert.equal((await taken()).steps, 0, "and no step while hidden");
  }, "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15");
}

async function about(shape, size, mode) {
  const name = `about-${shape}-${mode}`;
  await visit(name, size, mode, false, async (page) => {
    const open = async () => {
      await page.goto(`${base}?store=opfs`);
      await page.waitForFunction(() => window.pkmSpike);
      if (shape !== "desktop") { await page.locator(".phone-shell").waitFor(); await openPhoneSettings(page); }
      else await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "About", exact: true }).click();
      await page.locator(".about-hero").waitFor();
    };
    await open();
    await page.waitForTimeout(400);
    await shot(page, name);
    await check(page, name, ".about-hero > :is(h3, p, .about-mark), .set-head h2");
    if (mode === "light") await stops(page, name, open);
  });
}

try {
  const jobs = [clock];
  for (const mode of ["light", "dark"]) {
    for (const [shape, size] of Object.entries({ desktop: [1440, 900], wide: [1920, 1080], low: [1280, 720], tall: [1080, 1920], phone: [390, 844], "phone-side": [844, 390], "small-phone-side": [667, 375] }))
      jobs.push(() => welcome(shape, size, mode, false));
    for (const [shape, size] of Object.entries({ desktop: [1280, 800], low: [1280, 720], phone: [390, 844], "phone-side": [844, 390] })) jobs.push(() => welcome(shape, size, mode, true));
    for (const [shape, size] of Object.entries({ desktop: [1440, 900], phone: [390, 844] })) jobs.push(() => about(shape, size, mode));
  }
  const count = jobs.length;
  // The first page makes the server prepare its modules; then three at a time.
  await jobs.shift()();
  await Promise.all(Array.from({ length: 3 }, async () => { for (let job; (job = jobs.shift());) await job(); }));
  console.log(`web scene: ${count - 1} windows, words clear of the mountains, snow from edge to ground, still when it should be`);
} finally {
  await browser.close();
  await server.close();
}
