#!/usr/bin/env node
// How updates look, in every state an app can be in: the notice and Settings,
// About, desktop and phone, light and dark. The states are made up in the page;
// real updates are in desktop_update.mjs, windows_update.mjs, android_update.mjs
// and web_offline.mjs. Checks that nothing overflows, is cut off or covered.
//
//   node scripts/web_updates_look.mjs [SHOTS]
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openPhoneSettings } from "./web_phone.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), ".."), webRoot = join(root, "apps/web");
const shots = process.argv[2];
const require = createRequire(join(webRoot, "package.json"));
const { chromium } = require("playwright");
const { createServer } = require("vite");
if (shots) await mkdir(shots, { recursive: true });

const base = { way: "itself", version: "0.1.3733", channel: "nightly", automatic: true, phase: "idle", ready: null, coming: null, percent: null, newest: null, trouble: null, changes: null };
const ready = { version: "0.1.3750", notes: "- Tables sort by date (#7)\n- Pictures in a note can be turned and cropped, and the original file stays as it was (#9)" };
const changes = "- Deleting a folder says how many notes are in it (#5)\n- A phone goes on where the computer is (#6)";
/** Name → state, and what the notice then says (null: no notice). */
const states = {
  newest: [{ newest: "0.1.3733", changes }, null],
  downloading: [{ phase: "downloading", coming: "0.1.3750", percent: 42 }, null],
  ready: [{ ready, changes }, "Update ready"],
  install: [{ way: "system", ready }, "Update ready"],
  no_access: [{ trouble: "no_access" }, "may not write"],
  signature: [{ trouble: "signature" }, "not a genuine"],
  offline: [{ trouble: "unreachable" }, null],
  flatpak: [{ way: "flatpak", channel: "beta", newest: "0.1.3733", changes }, null],
  flatpak_ready: [{ way: "flatpak", channel: "beta", ready }, "Update ready"],
};

const server = await createServer({ root: webRoot, configFile: join(webRoot, "vite.config.ts"), server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const url = `http://127.0.0.1:${server.httpServer.address().port}/?store=opfs`;
const browser = await chromium.launch();
try {
  await Promise.all([["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]].map(async ([shell, viewport]) => {
    const phone = shell === "phone";
    const context = await browser.newContext({ viewport, deviceScaleFactor: 2, hasTouch: phone });
    const page = await context.newPage(), errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(url);
    await page.waitForFunction(() => window.pkmSpike);
    await page.evaluate(() => window.pkmSpike.store.put("Plan.md", new TextEncoder().encode("# Plan\n\nA synthetic note.\n")));
    for (const mode of ["light", "dark"]) {
      await page.evaluate((mode) => localStorage.setItem("pkm-settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("pkm-settings") ?? "{}"), mode })), mode);
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike);
      await page.evaluate(async ([ui, first]) => {
        const [updates, notice] = await Promise.all(["app-update.ts", "update-notice.ts"].map((file) => import(/* @vite-ignore */ `/@fs${ui}/${file}`)));
        const watching = new Set();
        let view = first;
        updates.setUpdateHost({ view: () => view, watch: (changed) => { watching.add(changed); return () => watching.delete(changed); }, look: async () => {}, choose: async () => {}, restart: async () => {} });
        window.updatesAre = (next) => { sessionStorage.removeItem("ff-update-later"); view = next; for (const changed of [...watching]) changed(); };
        notice.watchUpdateNotice();
      }, [join(root, "packages/ui/src"), base]);
      const notice = page.locator(".update-notice");
      const shot = (name) => shots && page.screenshot({ path: join(shots, `${name}-${shell}-${mode}.png`) });
      await page.evaluate((view) => window.updatesAre(view), { ...base, ready });
      await notice.waitFor();
      await page.waitForTimeout(400);
      const placed = async (where) => {
        const free = await notice.evaluate((element) => {
        const box = element.getBoundingClientRect(), bar = document.querySelector(".phone-foot, .phone-bar")?.getBoundingClientRect();
        return { inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight, clear: !bar || box.bottom <= bar.top || box.top >= bar.bottom,
          onTop: [...element.querySelectorAll("button")].every((one) => { const b = one.getBoundingClientRect(); return one.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)); }) };
      });
        await shot(where);
        assert.deepEqual(free, { inside: true, clear: true, onTop: true }, `${shell} ${mode}: ${where}`);
      };
      await placed("notice");
      if (phone) {
        await page.locator(".phone-find").click();
        await page.locator(".mobile-search input").fill("Plan");
        await page.locator(".mobile-search button", { hasText: "Plan" }).first().click();
        await page.locator(".phone-bar").waitFor();
        await page.waitForTimeout(500);
        await placed("notice-note");
      }
      await notice.getByRole("button", { name: "Later" }).click();
      assert.equal(await notice.count(), 0, "Later puts it away");
      if (phone) await openPhoneSettings(page); else await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "About", exact: true }).click();
      const card = page.locator("[data-setting='Updates']");
      for (const [name, [state, says]] of Object.entries(states)) {
        await page.evaluate((view) => window.updatesAre(view), { ...base, ...state });
        await card.waitFor();
        await card.scrollIntoViewIfNeeded();
        await page.waitForTimeout(150);
        assert.equal(await notice.count(), says ? 1 : 0, `${name}: notice`);
        if (says) assert.ok((await notice.textContent()).includes(says), `${name}: ${await notice.textContent()}`);
        const wide = await page.evaluate(() => [...document.querySelectorAll(".settings *, .update-notice, .update-notice *")]
          .filter((e) => e.getClientRects().length && !e.closest("svg") && !["hidden", "clip", "auto", "scroll"].includes(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline").map((e) => `${e.tagName}.${e.className}`));
        assert.deepEqual(wide.filter((one) => /update|settings-row|about/.test(one)), [], `${shell} ${mode} ${name}: text overflows`);
        await shot(`settings-${name}`);
      }
    }
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`updates on ${shell}: the notice and ${Object.keys(states).length} states of Settings, light and dark`);
  }));
} finally {
  await browser.close();
  await server.close();
}
