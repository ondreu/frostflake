#!/usr/bin/env node
// Settings in the real web app: settings saved by an earlier version survive
// opening every page, moved settings are where search says, the phone and the
// desktop show the same pages, and the added settings take effect.
//   node scripts/web_settings_probe.mjs [--browser chromium|firefox|webkit] [--shots DIR]
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { openPhoneSettings } from "./web_phone.mjs";
import { fileURLToPath } from "node:url";

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/web");
const require = createRequire(resolve(webRoot, "package.json"));
const playwright = require("playwright");
const { createServer } = require("vite");
const option = (name) => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
const shots = option("--shots");
if (shots) mkdirSync(shots, { recursive: true });

// Every setting an earlier version stored, none at its default, plus one it does not know.
const OLD = {
  mode: "dark", theme: "solarized", accent: "#aa3355", canvas: "gray", shadows: false, relativeDates: true, bodySize: 18, lineWidth: 640,
  density: "comfortable", uiSize: 15, welcomeSnow: false, propertyPlacement: "below", home: "quick", hearthAmbient: false, loadRemote: false,
  inboxEnabled: false, inboxProcessing: "move", inboxFolder: "Done", attachmentFolder: "Files", dailyFolder: "Journal", dailyFormat: "YYYY/MM-DD",
  dailyTemplate: "Templates/Day.md", dailyOutliner: true, dailyCarryOver: true, excalidrawFolder: "Sketches", tasksView: "board",
  tasksCompletedInList: true, tasksUrgencyDays: 7, fromAnotherVersion: { kept: true },
};
const PAGES = ["Appearance", "Workspace", "Editor", "Daily notes", "Tasks", "Inbox", "Files", "Search", "Vault", "Sync", "Safety", "AI", "Privacy"];

const server = await createServer({ root: webRoot, configFile: resolve(webRoot, "vite.config.ts"),
  server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const url = `http://127.0.0.1:${server.httpServer.address().port}/?store=opfs`;
const browser = await playwright[option("--browser") ?? "chromium"].launch();
try {
  for (const [shell, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
    const phone = shell === "phone";
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(url);
    await page.waitForFunction(() => window.pkmSpike);
    await page.evaluate(() => window.pkmSpike.store.put("Probe.md", new TextEncoder().encode("# Probe\nText.\n")));
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("pkm-settings")));
    const open = async (settings) => {
      await page.evaluate((value) => localStorage.setItem("pkm-settings", JSON.stringify(value)), settings);
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike);
      if (phone) await openPhoneSettings(page);
      else await page.getByRole("button", { name: "Settings", exact: true }).click();
      const root = page.getByRole(phone ? "dialog" : "region", { name: "Settings", exact: true });
      await root.waitFor();
      return root;
    };
    const nav = (root) => root.getByRole("navigation", { name: "Settings sections" });
    const back = async (root) => { if (phone) await root.getByRole("button", { name: "Back to settings sections" }).click(); };

    let root = await open(OLD);
    const names = await nav(root).getByRole("button").evaluateAll((all) => all.map((one) => one.textContent.trim()).filter(Boolean));
    assert.deepEqual(names, [...PAGES, ...(phone ? [] : ["Keyboard"]), "About"], `${shell}: pages in order`);
    await nav(root).getByRole("button", { name: "About" }).click();
    assert.match(await root.locator(".about-version").textContent(), /^Version \d+\.\d+\.\d+/, `${shell}: About says which build this is`);
    await back(root);
    for (const name of names) {
      await nav(root).getByRole("button", { name, exact: true }).click();
      await root.getByRole("heading", { name, exact: true, level: 2 }).waitFor();
      await page.waitForTimeout(150);
      const wide = await page.evaluate(() => { const body = document.querySelector(".set-scroll"); return body.scrollWidth - body.clientWidth; });
      assert.ok(wide <= 0, `${shell}: ${name} scrolls sideways by ${wide}px`);
      const wrong = await page.evaluate(() => [...document.querySelectorAll(".set-scroll input[type=checkbox]")].flatMap((box) => {
        const { width, height } = box.getBoundingClientRect();
        const text = box.closest("label")?.querySelector("span")?.getBoundingClientRect().width;
        return width > 24 || height > 24 || text === 0 ? [`${width}x${height}, label ${text}`] : [];
      }));
      assert.deepEqual(wrong, [], `${shell}: ${name} has a stretched checkbox or a hidden label`);
      if (shots) await page.screenshot({ path: join(shots, `${shell}-${name.replace(/\W/g, "")}.png`) });
      await back(root);
    }
    const after = await saved();
    for (const [key, value] of Object.entries(OLD)) assert.deepEqual(after[key], value, `${shell}: ${key} kept`);
    console.log(`web ${shell}: ${names.length} pages opened, all ${Object.keys(OLD).length} saved settings unchanged`);

    // Search opens the page, marks the row and focuses its control.
    const search = nav(root).getByRole("searchbox", { name: "Search settings" });
    for (const [query, title, label] of [["youtube", "Privacy", "Load remote content (images and web embeds)"], ["paste", "Files", "Attachment folder"], ["night", "Appearance", "Theme"]]) {
      await search.fill(query);
      await nav(root).getByRole("button", { name: label }).waitFor();
      await search.press("Enter");
      await root.getByRole("heading", { name: title, exact: true, level: 2 }).waitFor();
      await page.waitForFunction((wanted) => {
        const row = document.querySelector("[data-setting][data-found]");
        return row?.dataset.setting === wanted && row.contains(document.activeElement);
      }, label);
      await back(root);
    }
    await search.fill("zzzz");
    await nav(root).getByText("No setting matches “zzzz”.").waitFor();
    await search.press("Escape");
    assert.equal(await search.inputValue(), "", `${shell}: Escape clears the search`);
    assert.ok(await root.isVisible(), `${shell}: and Settings stays open`);

    // Folders belong to the notebook: the one saved for the whole device stays for the others.
    await nav(root).getByRole("button", { name: "Files", exact: true }).click();
    await root.getByRole("textbox", { name: "Attachment folder" }).fill("Pictures");
    const folders = await page.evaluate(() => Object.keys(localStorage).filter((name) => name.startsWith("pkm-notebook-settings:")).map((name) => JSON.parse(localStorage[name]).attachmentFolder));
    assert.deepEqual([folders, (await saved()).attachmentFolder], [["Pictures"], "Files"], `${shell}: the folder is this notebook's`);
    assert.equal(await root.getByText("On this device, for this vault").count(), 1, `${shell}: and says so`);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike && document.documentElement.dataset.lineMode);
    assert.equal(await page.evaluate(async () => (await window.pkmSpike.host.importAttachment({ name: "dot.png", bytes: new Uint8Array([1, 2, 3]) })).path), "Pictures/dot.png", `${shell}: a file goes there`);

    // The added settings change the app and are remembered.
    root = await open({});
    const look = () => page.evaluate(() => {
      const html = document.documentElement, style = getComputedStyle(html);
      return { font: style.getPropertyValue("--font-editor"), leading: style.getPropertyValue("--leading-editor").trim(),
        motion: html.dataset.motion ?? "", spelling: html.getAttribute("spellcheck") };
    });
    const before = await look();
    assert.deepEqual([before.leading, before.motion, before.spelling], ["1.7", "", null], `${shell}: defaults leave the app as it was`);
    await nav(root).getByRole("button", { name: "Editor", exact: true }).click();
    await root.getByRole("group", { name: "Note font" }).getByRole("button", { name: "Serif" }).click();
    await root.getByRole("group", { name: "Line spacing" }).getByRole("button", { name: "Loose" }).click();
    await root.getByRole("switch", { name: "Check spelling" }).click();
    await back(root);
    await nav(root).getByRole("button", { name: "Appearance", exact: true }).click();
    await root.getByRole("switch", { name: "Reduce motion" }).click();
    await page.reload();
    // The host is there before the app has drawn and applied the settings.
    await page.waitForFunction(() => window.pkmSpike && document.documentElement.dataset.lineMode);
    const changed = await look();
    assert.match(changed.font, /Georgia/, `${shell}: note font`);
    assert.deepEqual([changed.leading, changed.motion, changed.spelling], ["1.95", "reduce", "false"], `${shell}: remembered`);
    assert.deepEqual(errors, [], `${shell}: no page errors`);
    console.log(`web ${shell}: search and the added settings work`);

    // Color schemes: light and dark apart, only those with that side, found by name, seen at once.
    root = await open({ mode: "dark", theme: "catppuccin", accent: "theme", canvas: "theme" });
    await nav(root).getByRole("button", { name: "Appearance", exact: true }).click();
    const schemes = root.getByRole("group", { name: "Color scheme", exact: true });
    const scheme = (name) => schemes.getByRole("button", { name, exact: true });
    const side = (name) => root.getByRole("group", { name: "Color scheme for" }).getByRole("button", { name }).click();
    const find = root.getByRole("searchbox", { name: "Search color schemes" });
    const color = (name) => page.evaluate((name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim(), name);
    const shoot = async (name) => { if (shots) { await page.waitForTimeout(400); await page.screenshot({ path: join(shots, `${shell}-schemes-${name}.png`) }); } };
    assert.equal(await scheme("Catppuccin Mocha").getAttribute("aria-pressed"), "true", `${shell}: a scheme saved before is still chosen`);
    assert.equal(await color("--color-surface"), "#1E1E2E", `${shell}: and applied`);
    assert.equal(await scheme("GitHub Light").count(), 0, `${shell}: dark offers no light scheme`);
    await shoot("chosen");
    await find.fill("drac");
    assert.equal(await schemes.getByRole("button").count(), 1, `${shell}: search narrows the list`);
    await scheme("Dracula").click();
    await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--color-surface").trim() === "#282A36");
    await shoot("search");
    await find.fill("zzzz");
    await schemes.getByText("No color scheme matches.").waitFor();
    await find.press("Escape");
    assert.equal(await find.inputValue(), "", `${shell}: Escape clears the search`);
    await side("Light");
    await root.getByText("You will see this scheme when it turns light.").waitFor();
    assert.equal(await scheme("Dracula").count() + await scheme("Nord").count(), 0, `${shell}: light offers no dark scheme`);
    assert.equal(await scheme("Catppuccin Latte").getAttribute("aria-pressed"), "true", `${shell}: light keeps its own`);
    await scheme("GitHub Light").click();
    assert.equal(await color("--color-surface"), "#282A36", `${shell}: the dark scheme stays while dark`);
    await root.getByRole("group", { name: "Theme", exact: true }).getByRole("button", { name: "Light" }).click();
    await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--color-surface").trim() === "#FFFFFF");
    await shoot("light");
    const kept = await saved();
    assert.deepEqual([kept.lightTheme, kept.darkTheme], ["github", "dracula"], `${shell}: both are remembered`);
    const wideBy = await page.evaluate(() => { const body = document.querySelector(".set-scroll"); return body.scrollWidth - body.clientWidth; });
    assert.ok(wideBy <= 0, `${shell}: the schemes do not scroll sideways`);
    const squeezed = await schemes.getByRole("button").evaluateAll((all) => all.filter((one) => one.scrollHeight > one.clientHeight + 1).length);
    assert.equal(squeezed, 0, `${shell}: no scheme is squeezed over the next one`);
    const low = await schemes.getByRole("button").evaluateAll((all) => Math.min(...all.map((one) => one.getBoundingClientRect().height)));
    assert.ok(low >= 44, `${shell}: a scheme is easy to press (${low}px)`);
    await root.getByRole("button", { name: "Reset colors" }).click();
    await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--color-surface").trim() === "#F7FBFD");
    assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue("--color-text") + document.documentElement.style.getPropertyValue("--hue-red")), "", `${shell}: Glacier sets nothing over its own colors`);
    assert.deepEqual(errors, [], `${shell}: no page errors with the schemes`);
    console.log(`web ${shell}: color schemes are found, chosen apart and applied at once`);
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
}
