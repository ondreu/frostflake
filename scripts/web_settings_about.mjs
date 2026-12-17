#!/usr/bin/env node
// Settings -> About in the real web app: the Source link and the AGPL notice
// on both the desktop and phone shells, in light/comfortable and dark/compact.
// Uses the default synthetic OPFS spike store; writes no real vault.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/web");
const require = createRequire(resolve(webRoot, "package.json"));
const { chromium } = require("playwright");
const { createServer } = require("vite");

const SOURCE = "https://github.com/ondreu/frostflake";
const LICENSE = "AGPL-3.0-or-later";

const server = await createServer({ root: webRoot, configFile: resolve(webRoot, "vite.config.ts"),
  server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const url = `http://127.0.0.1:${server.httpServer.address().port}/?store=opfs`;
const browser = await chromium.launch();
try {
  for (const [shell, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(url);
    await page.waitForFunction(() => window.pkmSpike);
    // A synthetic note gives the harness a vault; no disk or user data is used.
    await page.evaluate(() => window.pkmSpike.store.put("About probe.md",
      new TextEncoder().encode("# About\r\nFrostflake notes.\r\n")));
    for (const [mode, density] of [["light", "comfortable"], ["dark", "compact"]]) {
      await page.evaluate(({ mode, density }) => {
        const saved = JSON.parse(localStorage.getItem("pkm-settings") ?? "{}");
        localStorage.setItem("pkm-settings", JSON.stringify({ ...saved, mode, density }));
      }, { mode, density });
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike);
      if (shell === "phone") {
        await page.locator(".phone-shell").waitFor();
        await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
        await page.locator(".phone-list").waitFor();
      }
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      const settings = shell === "phone"
        ? page.getByRole("dialog", { name: "Settings" })
        : page.getByRole("region", { name: "Settings" });
      await settings.waitFor();
      await settings.getByRole("navigation", { name: "Settings sections" })
        .getByRole("button", { name: "About", exact: true }).click();
      const link = settings.getByRole("link", { name: "Source code", exact: true });
      await link.waitFor();
      assert.equal(await link.getAttribute("href"), SOURCE, `${shell}: exact source href`);
      assert.equal(await link.getAttribute("target"), "_blank", `${shell}: opens outside the app`);
      const rel = await link.getAttribute("rel");
      assert.ok(rel?.split(/\s+/).includes("noopener"), `${shell}: rel includes noopener`);
      assert.match(await settings.locator(".about-license").innerText(), new RegExp(LICENSE),
        `${shell}: license name visible`);
      await link.focus();
      assert.equal(await link.evaluate((element) => element === document.activeElement), true,
        `${shell}: link is keyboard focusable`);
      const style = await link.evaluate((element) => {
        const computed = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return {
          color: computed.color, background: computed.backgroundColor,
          fontSize: parseFloat(computed.fontSize), tabIndex: element.tabIndex,
          shown: computed.visibility !== "hidden" && computed.display !== "none" && Number(computed.opacity) > 0,
          width: rect.width, height: rect.height,
          theme: document.documentElement.dataset.theme, density: document.documentElement.dataset.density,
          noOverflow: document.documentElement.scrollWidth <= window.innerWidth,
        };
      });
      assert.equal(style.theme, mode, `${shell}: theme applied`);
      assert.equal(style.density, density, `${shell}: density applied`);
      assert.equal(style.shown, true, `${shell}: link visible`);
      assert.equal(style.tabIndex, 0, `${shell}: plain anchor is in the tab order`);
      assert.ok(style.width > 0 && style.height > 0 && style.fontSize >= 11, `${shell}: link has readable size`);
      assert.equal(style.noOverflow, true, `${shell}: no horizontal overflow`);
      assert.notEqual(style.color, style.background, `${shell}: link color differs from its background`);
      console.log(`web ${shell} ${mode}/${density}: Settings About shows ${SOURCE} and ${LICENSE}`);
    }
    assert.deepEqual(errors, [], `${shell}: no page errors`);
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
}
