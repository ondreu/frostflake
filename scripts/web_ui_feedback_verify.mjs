#!/usr/bin/env node
// Verify the 2026-12-17 UI findings in Chromium: desktop 1440x900 and phone
// 412x915, light/dark, both densities, normal motion, plus the built meta CSP.
// Synthetic OPFS vault only; no real disk or user data is touched.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/web");
const require = createRequire(resolve(webRoot, "package.json"));
const { chromium } = require("playwright");
const { createServer, preview } = require("vite");
const dev = await createServer({ root: webRoot, configFile: resolve(webRoot, "vite.config.ts"),
  server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await dev.listen();
const devUrl = `http://127.0.0.1:${dev.httpServer.address().port}/?store=opfs`;
const browser = await chromium.launch({ headless: true });
const results = [];
const shot = (page, name) => page.screenshot({ path: `/tmp/ui-feedback-after-${name}.png` });
const setPrefs = async (page, extra) => page.evaluate((change) => {
  const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
  localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, ...change }));
}, extra);
try {
  for (const [shell, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 412, height: 915 }]]) {
    const context = await browser.newContext({ viewport, reducedMotion: "no-preference" });
    const page = await context.newPage();
    await page.goto(devUrl);
    await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
    await page.evaluate(() => window.pkmSpike.store.put("UI verify.md", new TextEncoder().encode("# UI verify\r\nText.\r\n")));
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
    if (shell === "phone") {
      await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
      await page.locator(".phone-list").waitFor();
    } else {
      const collapse = page.getByRole("button", { name: "Collapse sidebar", exact: true });
      if (await collapse.count()) await collapse.click();
    }
    for (const [mode, density] of [["light", "comfortable"], ["light", "compact"], ["dark", "comfortable"], ["dark", "compact"]]) {
      await setPrefs(page, { mode, density });
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
      if (shell === "phone") {
        await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
        await page.locator(".phone-list").waitFor();
      }
      const tag = `${shell}-${mode}-${density}`;
      // One home icon, Hearth by default.
      const homeLabels = await page.evaluate(() => [...document.querySelectorAll(".side.rail .side-rail-actions button, .phone-home .phone-actions button")]
        .map((el) => el.getAttribute("aria-label")).filter((l) => l === "Hearth" || l === "Quick access"));
      assert.deepEqual(homeLabels, ["Hearth"], `${tag}: default home icon must be Hearth only`);
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      const settings = shell === "phone" ? page.getByRole("dialog", { name: "Settings" }) : page.getByRole("region", { name: "Settings" });
      await settings.waitFor();
      const sections = await settings.getByRole("navigation", { name: "Settings sections" })
        .getByRole("button").evaluateAll((els) => els.map((el) => el.textContent.trim()).filter(Boolean));
      assert.equal(sections.at(-1), "About", `${tag}: About must be last; got ${sections.join(", ")}`);
      if (shell === "desktop") {
        const tabClose = page.locator('.workspace-tabs button[aria-label="Close tab: Settings"]');
        await tabClose.waitFor();
        assert.equal(await tabClose.getAttribute("tabindex"), "0", `${tag}: tab close must be keyboard reachable`);
        assert.ok((await tabClose.boundingBox()).width > 0, `${tag}: tab close must be visible`);
      } else {
        const navClose = settings.locator(".set-nav .set-close");
        await navClose.waitFor();
        const box = await navClose.boundingBox();
        assert.equal(await navClose.getAttribute("aria-label"), "Close settings");
        assert.ok(box.y < 100 && box.width <= 60, `${tag}: close X must be at the top and icon-sized, got ${JSON.stringify(box)}`);
      }
      await settings.getByRole("navigation", { name: "Settings sections" })
        .getByRole("button", { name: "Sync", exact: true }).click();
      await settings.getByRole("button", { name: "Self-hosted", exact: true }).click();
      await settings.getByText("Enter the values by hand (advanced)").click();
      const start = settings.getByRole("button", { name: "Start sync", exact: true });
      await start.waitFor();
      const size = await start.evaluate((el) => ({ w: el.getBoundingClientRect().width, parent: el.parentElement.getBoundingClientRect().width }));
      assert.ok(size.w < size.parent * 0.7, `${tag}: Start sync must be intrinsic, got ${size.w}/${size.parent}`);
      await shot(page, tag);
      results.push({ tag, sections: sections.length, close: shell, startSync: Math.round(size.w), home: homeLabels });
      await settings.getByRole("button", { name: "Close settings" }).first().click();
      await settings.waitFor({ state: "detached" });
    }
    // Quick access replaces Hearth when the preference is quick.
    await setPrefs(page, { home: "quick" });
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
    if (shell === "phone") {
      await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
      await page.locator(".phone-list").waitFor();
    }
    const quickLabels = await page.evaluate(() => [...document.querySelectorAll(".side.rail .side-rail-actions button, .phone-home .phone-actions button")]
      .map((el) => el.getAttribute("aria-label")).filter((l) => l === "Hearth" || l === "Quick access"));
    assert.deepEqual(quickLabels, ["Quick access"], `${shell}: quick preference must show Quick access only`);
    await setPrefs(page, { home: "hearth", mode: "light", density: "comfortable" });
    await context.close();
  }
  // Normal motion: real ember drift, no reduced-motion emulation.
  for (const [shell, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 412, height: 915 }]]) {
    const context = await browser.newContext({ viewport, reducedMotion: "no-preference" });
    const page = await context.newPage();
    await page.goto(devUrl);
    await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
    await page.evaluate(() => window.pkmSpike.store.put("UI verify.md", new TextEncoder().encode("# UI verify\r\nText.\r\n")));
    for (const mode of ["light", "dark"]) {
      await setPrefs(page, { mode, density: "comfortable", home: "hearth" });
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike, null, { timeout: 30000 });
      if (shell === "phone") {
        await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
        await page.locator(".phone-list").waitFor();
        await page.locator(".phone-home button[aria-label='Hearth']").click();
      } else {
        const collapse = page.getByRole("button", { name: "Collapse sidebar", exact: true });
        if (await collapse.count()) await collapse.click();
        await page.locator(".side.rail .side-rail-actions button[aria-label='Hearth']").click();
      }
      await page.locator(".hearth").waitFor({ state: "visible", timeout: 15000 });
      const motion = await page.evaluate(async () => {
        const mote = document.querySelector(".hearth-light i");
        if (!mote) return { count: 0 };
        const at = () => { const r = mote.getBoundingClientRect(); return { x: +r.x.toFixed(2), y: +r.y.toFixed(2) }; };
        const a = at();
        await new Promise((r) => setTimeout(r, 1200));
        const b = at();
        const cs = getComputedStyle(mote);
        return { count: document.querySelectorAll(".hearth-light i").length, a, b,
          moved: +(Math.abs(a.y - b.y) + Math.abs(a.x - b.x)).toFixed(2),
          timing: cs.animationTimingFunction };
      });
      assert.ok(motion.count >= 10, `${shell}-${mode}: embers must be present with normal motion`);
      assert.ok(motion.moved > 0.5, `${shell}-${mode}: embers must actually drift, moved ${motion.moved}`);
      assert.match(motion.timing, /cubic-bezier|ease/, "ember drift must ease");
      await shot(page, `hearth-${shell}-${mode}-normal-motion`);
      results.push({ tag: `hearth-${shell}-${mode}-normal-motion`, ...motion });
    }
    await context.close();
  }

  // Built app: the meta CSP must allow the manifest link with no console violation.
  const built = await preview({ root: webRoot, preview: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
  const builtUrl = `http://127.0.0.1:${built.httpServer.address().port}/`;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await ctx.newPage();
  const violations = [];
  p.on("console", (msg) => { if (/Content Security Policy|manifest/i.test(msg.text())) violations.push(msg.text()); });
  await p.goto(builtUrl, { waitUntil: "networkidle" });
  const meta = await p.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content");
  assert.match(meta ?? "", /manifest-src 'self'/, `built meta CSP must allow the manifest: ${meta}`);
  assert.equal(await p.locator('link[rel="manifest"]').count(), 1, "built page links the manifest");
  assert.deepEqual(violations, [], `no CSP console violation: ${violations.join(" | ")}`);
  results.push({ tag: "built-csp", meta: meta, violations: violations.length });
  await ctx.close();
  await built.httpServer.close();
  console.log(JSON.stringify(results, null, 2));
} finally {
  await browser.close();
  await dev.close();
}
