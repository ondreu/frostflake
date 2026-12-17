#!/usr/bin/env node
// Inspect the 2026-12-17 Settings/Hearth findings in a real Chromium renderer.
// Read-only: synthetic OPFS vault only, no real disk or user data.
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/web");
const require = createRequire(resolve(webRoot, "package.json"));
const { chromium } = require("playwright");
const { createServer } = require("vite");

const server = await createServer({ root: webRoot, configFile: resolve(webRoot, "vite.config.ts"),
  server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const url = `http://127.0.0.1:${server.httpServer.address().port}/?store=opfs`;
const browser = await chromium.launch({ headless: true });
const measure = (root, selector) => root.evaluate((node, sel) => [...node.querySelectorAll(sel)].map((el) => {
  const r = el.getBoundingClientRect();
  const p = el.parentElement.getBoundingClientRect();
  return { label: el.getAttribute("aria-label"), text: el.textContent?.trim().slice(0, 28), cls: el.className,
    w: Math.round(r.width), h: Math.round(r.height), parentW: Math.round(p.width),
    x: Math.round(r.x), y: Math.round(r.y), tabIndex: el.tabIndex,
    visible: r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden",
    cssWidth: getComputedStyle(el).width };
}), selector);
const out = {};
try {
  for (const [shell, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 412, height: 915 }]]) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
    await page.evaluate(() => window.pkmSpike.store.put("UI probe.md", new TextEncoder().encode("# UI probe\r\nText.\r\n")));
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
    if (shell === "phone") {
      await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
      await page.locator(".phone-list").waitFor();
    }
    out[shell] = {};
    if (shell === "desktop") {
      const collapse = page.getByRole("button", { name: "Collapse sidebar", exact: true });
      if (await collapse.count()) await collapse.click();
    }
    out[shell].homeIcons = [...await measure(page.locator("body"), ".side.rail .side-rail-actions button, .phone-home .phone-actions button")]
      .filter((b) => /Hearth|Quick access/i.test((b.label ?? "") + (b.text ?? "")));
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = shell === "phone" ? page.getByRole("dialog", { name: "Settings" }) : page.getByRole("region", { name: "Settings" });
    await settings.waitFor();
    out[shell].closeControls = (await measure(settings, "button"))
      .filter((b) => /close/i.test((b.label ?? "") + " " + (b.text ?? "")));
    out[shell].sections = await measure(settings, ".set-nav button").then((rows) => rows.map((r) => r.text));
    out[shell].sectionWidths = await measure(settings, ".set-nav button").then((rows) => rows.slice(0, 2));
    out[shell].sectionsDetail = {};
    for (const section of ["Appearance", "Workspace", "Vault", "Sync", "Safety", "About"]) {
      const button = settings.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: section, exact: true });
      if (!await button.count()) continue;
      await button.click();
      out[shell].sectionsDetail[section] = await measure(settings, ".set-scroll button, .set-scroll input, .set-scroll select")
        .then((rows) => rows.filter((r) => r.visible).slice(0, 18));
    }
    await page.screenshot({ path: `/tmp/ui-feedback-before-${shell}.png` });
    await context.close();
  }
  // Normal motion: measure real ember drift over time with reduced-motion off.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "no-preference" });
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
  await page.evaluate(() => window.pkmSpike.store.put("UI probe.md", new TextEncoder().encode("# UI probe\r\nText.\r\n")));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
  const collapse = page.getByRole("button", { name: "Collapse sidebar", exact: true });
  if (await collapse.count()) await collapse.click();
  await page.locator(".side.rail .side-rail-actions button[aria-label='Hearth']").click();
  await page.locator(".hearth").waitFor({ state: "visible", timeout: 15000 });
  out.embers = await page.evaluate(async () => {
    const motes = [...document.querySelectorAll(".hearth-light i")];
    if (!motes.length) return { count: 0 };
    const first = () => { const r = motes[0].getBoundingClientRect(); return { x: +r.x.toFixed(2), y: +r.y.toFixed(2), t: getComputedStyle(motes[0]).transform }; };
    const a = first();
    await new Promise((r) => setTimeout(r, 900));
    const b = first();
    const cs = getComputedStyle(motes[0]);
    return { count: motes.length, a, b, moved: Math.abs(a.y - b.y) + Math.abs(a.x - b.x),
      animation: cs.animationName + " " + cs.animationTimingFunction + " " + cs.animationDuration,
      opacity: cs.opacity };
  });
  await page.screenshot({ path: "/tmp/ui-feedback-before-hearth.png" });
  await context.close();
  console.log(JSON.stringify(out, null, 2));
} finally {
  await browser.close();
  await server.close();
}
