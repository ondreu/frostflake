#!/usr/bin/env node
// Stress harness for the two timing steps in web_new_object_direct.mjs:
//   theme:   document.documentElement.dataset.theme after a settings reload
//   menu:    the phone New object FAB opening the "Object types" menu
// --mode old runs the exact original ordering (one-shot read, immediate FAB
// click); --mode fixed waits on the durable condition. Both arms keep the
// original assertions. Synthetic OPFS/IndexedDB vault only.
//
//   node scripts/web_new_object_direct_flake_loop.mjs --runs 20 --throttle 6 --mode old
// Run through scripts/run_heavy.sh --exclusive --wait (serves apps/web/dist).
import assert from "node:assert/strict";
import { createReadStream, mkdirSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    runs: { type: "string", default: "20" },
    throttle: { type: "string", default: "0" },
    store: { type: "string", default: "opfs" },
    timeout: { type: "string", default: "5000" },
    mode: { type: "string", default: "old" },
    browser: { type: "string", default: "chromium" },
  },
});
const runs = Number(options.runs);
const throttle = Number(options.throttle);
const timeout = Number(options.timeout);
assert.ok(Number.isInteger(runs) && runs > 0, "--runs must be a positive integer");
assert.ok(["old", "fixed"].includes(options.mode), "--mode must be old or fixed");
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const browserType = playwright[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://localhost:${server.address().port}/`;
mkdirSync(join(root, "evidence", "new-object-direct"), { recursive: true });

const seed = {
  "Templates/Person.md": "---\ntype: Person\nfrostflake:\n  plural: People\ncompany:\nmet:\n---\n\n# {{title}}\nMet on {{date}}.\n",
  "Templates/Book.md": "---\ntype: Book\nfrostflake:\n  plural: Books\nauthor:\nstatus: to-read\n---\n\n# {{title}}\nAdded {{date}}.\n",
  "Templates/Meeting.md": "---\ntype: Meeting\nfrostflake:\n  plural: Meetings\nattendees:\n---\n\n# {{title}}\nHeld on {{date}}.\n",
  "Other/Keep one.md": "---\r\nkeep: exact\r\n---\r\n\r\n# Keep one\r\n\r\nUntouched bytes.\r\n",
};
const fixed = options.mode === "fixed";
const summary = { runs: 0, mode: options.mode, store: options.store, throttle, passed: 0, failed: 0, theme_failed: 0, menu_failed: 0 };
const executablePath = process.env.PKM_CHROMIUM_PATH || undefined;
const browser = await browserType.launch(executablePath ? { executablePath } : {});
try {
  for (let i = 1; i <= runs; i++) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    if (throttle > 0) {
      const cdp = await context.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
    }
    let failure = "";
    let stage = "boot";
    try {
      stage = "initial-boot";
      await page.goto(`${url}?store=${options.store}`);
      await page.waitForFunction(() => window.pkmSpike, null, { timeout });
      await page.evaluate(async (files) => {
        for (const [path, text] of Object.entries(files)) {
          await window.pkmSpike.store.put(path, new TextEncoder().encode(text));
        }
      }, seed);
      stage = "seed-reload";
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike, null, { timeout });

      // Theme step: the probe toggled the setting, reloaded, waited only for
      // the spike object, then read the attribute once. The fixed arm waits
      // for the old page to finish its settings-save effect before writing,
      // so the external write cannot be overwritten before the reload.
      if (fixed) await page.waitForFunction(() => !!document.documentElement.dataset.theme, null, { timeout });
      await page.evaluate(() => localStorage.setItem("pkm-settings", JSON.stringify({ mode: "dark" })));
      stage = "theme-reload";
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike, null, { timeout });
      stage = "theme-attribute";
      if (fixed) await page.waitForFunction(() => document.documentElement.dataset.theme === "dark", null, { timeout });
      const theme = await page.evaluate(() => document.documentElement.dataset.theme);
      assert.equal(theme, "dark", `theme attribute was ${JSON.stringify(theme)}, expected 'dark'`);

      // Phone FAB step: same reload + Explorer navigation as the probe.
      if (fixed) await page.waitForFunction(() => !!document.documentElement.dataset.theme, null, { timeout });
      await page.evaluate(() => localStorage.setItem("pkm-settings", JSON.stringify({ mode: "light" })));
      await page.setViewportSize({ width: 412, height: 915 });
      stage = "phone-reload";
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike, null, { timeout });
      stage = "phone-explorer";
      await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
      await page.locator('nav[aria-label="Files"]').waitFor({ timeout });
      const fab = page.locator(".object-picker-floating button.fab");
      await fab.waitFor({ state: "visible", timeout });
      if (fixed) {
        // Wait for the real condition: types have loaded, so the FAB is the
        // type picker and its handler is mounted, then for the settled menu.
        await page.locator('.object-picker-floating button.fab[aria-haspopup="menu"]').waitFor({ state: "visible", timeout });
        await fab.click();
        await page.getByRole("menu", { name: "Object types" }).waitFor({ state: "visible", timeout });
      } else {
        await fab.click();
      }
      await page.getByRole("menu", { name: "Object types" }).getByRole("menuitem", { name: "Meeting", exact: true }).click({ timeout });
    } catch (error) {
      const line = String(error?.message ?? error).split("\n")[0];
      if (line.includes("theme attribute")) failure = `theme: ${line}`;
      else {
        const state = await page.evaluate(() => ({
          dialogs: Array.from(document.querySelectorAll("dialog[open]")).map((d) => d.getAttribute("aria-label")),
          fabPopup: document.querySelector(".object-picker-floating button.fab")?.getAttribute("aria-haspopup") ?? null,
          menus: document.querySelectorAll('[role="menu"]').length,
        })).catch(() => null);
        failure = `${stage}: ${line} state=${JSON.stringify(state)}`;
        summary.menu_failed++;
      }
      if (failure.startsWith("theme")) summary.theme_failed++;
    }
    summary.runs++;
    if (failure) { summary.failed++; console.log(`run ${i}: FAIL ${failure}`); }
    else { summary.passed++; console.log(`run ${i}: ok`); }
    await Promise.race([context.close().catch(() => {}), new Promise((done) => setTimeout(done, 5000))]);
  }
} finally {
  await Promise.race([browser.close().catch(() => {}), new Promise((done) => setTimeout(done, 5000))]);
  server.close();
}
console.log(`SUMMARY ${JSON.stringify(summary)}`);
process.exit(summary.failed > 0 ? 1 : 0);
