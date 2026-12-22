#!/usr/bin/env node
// Settings in the real web app: settings saved by an earlier version survive
// opening every page, moved settings are where search says, the phone and the
// desktop show the same pages, and the added settings take effect.
//   node scripts/web_settings_probe.mjs [--browser chromium|firefox|webkit] [--shots DIR]
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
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
const PAGES = ["Appearance", "Workspace", "Editor", "Daily notes", "Tasks", "Inbox", "Objects", "Files", "Vault", "Sync", "Safety", "AI", "Privacy"];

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
      if (phone) await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      const root = page.getByRole(phone ? "dialog" : "region", { name: "Settings", exact: true });
      await root.waitFor();
      return root;
    };
    const nav = (root) => root.getByRole("navigation", { name: "Settings sections" });
    const back = async (root) => { if (phone) await root.getByRole("button", { name: "Back to settings sections" }).click(); };

    let root = await open(OLD);
    const names = await nav(root).getByRole("button").evaluateAll((all) => all.map((one) => one.textContent.trim()).filter(Boolean));
    assert.deepEqual(names, [...PAGES, ...(phone ? [] : ["Keyboard"]), "About"], `${shell}: pages in order`);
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
    await page.waitForFunction(() => window.pkmSpike);
    // The app applies its settings just after it starts; the checks below say what is missing if it does not.
    await page.waitForFunction(() => document.documentElement.dataset.motion === "reduce", null, { timeout: 10000 }).catch(() => {});
    const changed = await look();
    assert.match(changed.font, /Georgia/, `${shell}: note font`);
    assert.deepEqual([changed.leading, changed.motion, changed.spelling], ["1.95", "reduce", "false"], `${shell}: remembered`);
    assert.deepEqual(errors, [], `${shell}: no page errors`);
    console.log(`web ${shell}: search and the added settings work`);

    // Room for many color schemes: the same page with 36 more, added on the way to the browser.
    const crowd = `\nfor (let at = 0; at < 36; at += 1) { const hue = at * 10, hex = (s, l) => "#" + [0, 8, 4].map((n) => { const k = (n + hue / 30) % 12;
      return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, "0"); }).join("");
      THEMES.push({ id: "crowd-" + at, name: at % 7 === 3 ? "A Rather Long Scheme Name " + at : "Scheme " + at,
        light: { accent: hex(.6, .4), canvas: hex(.3, .88), panel: hex(.4, .97), ink: hex(.3, .2) },
        dark: { accent: hex(.6, .7), canvas: hex(.3, .08), panel: hex(.25, .15), ink: hex(.2, .88) } }); }`;
    await page.route(/\/src\/theme\.ts(\?|$)/, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()) + crowd });
    });
    root = await open({ mode: "dark", theme: "crowd-30", accent: "theme", canvas: "theme" });
    await nav(root).getByRole("button", { name: "Appearance", exact: true }).click();
    const schemes = root.getByRole("group", { name: "Color scheme" });
    const shoot = async (name) => { if (shots) { await page.waitForTimeout(400); await page.screenshot({ path: join(shots, `${shell}-schemes-${name}.png`) }); } };
    const inView = (name) => schemes.getByRole("button", { name, exact: true }).evaluate((one) => {
      const row = one.parentElement.getBoundingClientRect(), box = one.getBoundingClientRect();
      return box.left >= row.left - 1 && box.right <= row.right + 1;
    });
    const measure = () => schemes.evaluate((row) => ({ sideways: row.scrollWidth > row.clientWidth, rows: new Set([...row.children].map((one) => one.offsetTop)).size,
      left: row.scrollLeft, page: document.querySelector(".set-scroll").scrollWidth - document.querySelector(".set-scroll").clientWidth }));
    const first = await measure();
    assert.deepEqual([first.sideways, first.rows, first.page], [true, 1, 0], `${shell}: many schemes stay in one row that scrolls on its own`);
    assert.ok(await inView("Scheme 30"), `${shell}: the row opens at the chosen scheme`);
    await shoot("chosen");
    await root.getByRole("button", { name: "Previous color schemes" }).click();
    await page.waitForFunction((left) => document.querySelector(".schemes").scrollLeft < left - 100, first.left);
    await schemes.getByRole("button", { name: "Scheme 22", exact: true }).click();
    assert.equal((await saved()).theme, "crowd-22", `${shell}: a scheme can be chosen`);
    await schemes.evaluate((row) => { row.scrollLeft = 0; });
    await root.getByRole("button", { name: "Previous color schemes" }).waitFor({ state: "detached" });
    await shoot("start");
    await schemes.evaluate((row) => { row.scrollLeft = row.scrollWidth; });
    await root.getByRole("button", { name: "More color schemes" }).waitFor({ state: "detached" });
    assert.deepEqual(errors, [], `${shell}: no page errors with many schemes`);
    console.log(`web ${shell}: the scheme picker holds many schemes`);
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
}
