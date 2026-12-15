// Side-by-side captures of the offline design draft and the live web app.
// Playwright resolves from this repo (apps/web/package.json), so run it on the
// Bazzite desktop through run_heavy.sh, which exports NODE_PATH for the pinned
// Playwright install:
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/ui_compare.mjs OUT
// Defaults assume ui_live.sh is already serving both ports on the desktop.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { chromium } = require("playwright");

const args = process.argv.slice(2);
const positional = args.filter((arg) => !arg.startsWith("--"));
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const outDir = positional[0];
assert.ok(outDir, "usage: node scripts/ui_compare.mjs <output-folder> [--draft-url URL] [--app-url URL]");
const draftRoot = flag("draft-url", "http://127.0.0.1:5174/").replace(/\/$/, "");
const appRoot = flag("app-url", "http://127.0.0.1:5173/").replace(/\/$/, "");
await mkdir(outDir, { recursive: true });

// The synthetic vault resembles the draft's sample content: a "Knowledge
// systems" note with tags, a quote, a list and a table, plus four folders.
const FILES = {
  "Research/Knowledge systems.md": [
    "---",
    "tags: [pkm, systems, reference]",
    "---",
    "",
    "# Knowledge systems",
    "",
    "> A note is a unit of thought, not a folder of files.",
    "",
    "A **knowledge system** keeps links and structure in the open. See #pkm and #systems.",
    "",
    "## Reading list",
    "- [[Sources/Zettelkasten]] — the original method #pkm",
    "- [[Projects/Frostflake]] — applying it to a real vault #systems",
    "- [ ] Review the inbox [due:: 2026-12-20]",
    "",
    "| Method | Strength | Reference |",
    "| --- | --- | --- |",
    "| Zettelkasten | Links | [[Sources/Zettelkasten]] |",
    "| PARA | Folders | Projects and areas |",
    "| Kepano | Note-first | Tags over hierarchy |",
    "",
  ].join("\n"),
  "Sources/Zettelkasten.md": [
    "# Zettelkasten",
    "",
    "Small notes, dense links, and a slip-box that grows by writing.",
    "",
    "Back to [[Research/Knowledge systems]].",
    "",
  ].join("\n"),
  "Projects/Frostflake.md": [
    "# Frostflake",
    "",
    "- [ ] Refine the reading view #pkm",
    "- [ ] Compare the draft and the live app #systems",
    "",
  ].join("\n"),
  "Daily/2026-12-12.md": [
    "# Friday",
    "",
    "Compared the V9 draft with the app in Glacier light and dark.",
    "",
    "- [[Research/Knowledge systems]]",
    "",
  ].join("\n"),
};

const SCREENS = [
  { id: "workspace-note", width: 1440, height: 900, draft: { page: "desktop" }, app: "note" },
  { id: "welcome", width: 1440, height: 900, draft: { page: "welcome" }, app: "welcome" },
  { id: "settings", width: 1440, height: 900, draft: { page: "desktop", settings: true }, app: "settings" },
  { id: "mobile-412x915", width: 412, height: 915, draft: { page: "mobile" }, app: "note" },
];
const THEMES = ["light", "dark"];
const escapeHtml = (value) => String(value).replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

async function captureDraft(browser, screen, theme) {
  const context = await browser.newContext({
    viewport: { width: screen.width, height: screen.height },
    deviceScaleFactor: 1, colorScheme: theme, reducedMotion: "reduce",
  });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const params = new URLSearchParams({ page: screen.draft.page, theme, density: "comfortable" });
    await page.goto(`${draftRoot}/standalone.html?${params}`, { waitUntil: "load" });
    await page.locator("#ref-theme").selectOption(theme);
    if (screen.draft.settings) {
      const settings = page.getByText("Settings", { exact: true }).first();
      if (await settings.count()) await settings.click();
    }
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(250);
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    const png = await page.screenshot({ animations: "disabled" });
    const state = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      density: document.documentElement.dataset.density,
      overflow: document.documentElement.scrollWidth > innerWidth,
    }));
    return { png, errors, state };
  } finally {
    await context.close();
  }
}

async function seedVault(page) {
  await page.waitForFunction(() => window.pkmSpike && window.pkmSpike.store, null, { timeout: 20000 });
  await page.evaluate(async (files) => {
    for (const [path, text] of Object.entries(files)) {
      await window.pkmSpike.store.writeIf(path, new TextEncoder().encode(text), null);
    }
  }, FILES);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike && window.pkmSpike.store, null, { timeout: 20000 });
}

async function captureApp(browser, screen, theme) {
  const context = await browser.newContext({
    viewport: { width: screen.width, height: screen.height },
    deviceScaleFactor: 1, colorScheme: theme, reducedMotion: "reduce",
  });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    if (screen.app === "welcome") {
      await page.goto(`${appRoot}/`, { waitUntil: "load" });
      await page.getByRole("button", { name: "Create a notebook" }).waitFor({ timeout: 20000 });
    } else {
      await page.goto(`${appRoot}/?store=opfs`, { waitUntil: "load" });
      await seedVault(page);
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      if (screen.app === "settings") {
        const settings = page.getByRole("button", { name: "Settings" });
        if (await settings.count()) await settings.click();
      } else if (screen.app === "note") {
        // The explorer collapses its folders. Expand Research first; the note
        // row only exists after that, and clicking it opens the document.
        try {
          await page.getByText("Research", { exact: true }).first().click();
          await page.getByText("Knowledge systems", { exact: true }).first().click();
        } catch (error) {
          console.log(`note navigation fallback: ${error.message}`);
        }
      }
      await page.waitForTimeout(350);
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    }
    const png = await page.screenshot({ animations: "disabled" });
    return { png, errors };
  } finally {
    await context.close();
  }
}

async function compose(browser, draftPng, appPng, screen, title, outPath) {
  const page = await browser.newPage({
    viewport: { width: screen.width * 2 + 24, height: screen.height + 56 },
    deviceScaleFactor: 1,
  });
  try {
    const width = screen.width;
    const height = screen.height;
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
      *{box-sizing:border-box}body{margin:0;background:#111820;color:#e6f0f4;font:13px system-ui,sans-serif}
      header{height:40px;display:flex;align-items:center;gap:28px;padding:0 12px}
      main{display:flex;gap:24px;padding:0 12px}
      figure{margin:0;width:${width}px}figcaption{padding:4px 0;font-weight:600}
      img{display:block;width:${width}px;height:${height}px;object-fit:top left;background:#fff}
    </style></head><body><header><b>${escapeHtml(title)}</b>
      <span>Draft (V9 reference)</span><span>Live app (Frostflake)</span></header>
      <main><figure><figcaption>Draft — ${escapeHtml(title)}</figcaption>
        <img src="data:image/png;base64,${draftPng.toString("base64")}"></figure>
      <figure><figcaption>Live app — ${escapeHtml(title)}</figcaption>
        <img src="data:image/png;base64,${appPng.toString("base64")}"></figure></main></body></html>`);
    await page.screenshot({ path: outPath });
  } finally {
    await page.close();
  }
}

const browser = await chromium.launch();
const manifest = [];
try {
  for (const screen of SCREENS) {
    for (const theme of THEMES) {
      const draft = await captureDraft(browser, screen, theme);
      const app = await captureApp(browser, screen, theme);
      const name = `${screen.id}-${theme}.png`;
      const path = join(outDir, name);
      const title = `${screen.id} / Glacier ${theme}`;
      await compose(browser, draft.png, app.png, screen, title, path);
      const errors = [...draft.errors, ...app.errors];
      manifest.push({ name, screen: screen.id, theme,
        viewport: { width: screen.width, height: screen.height, deviceScaleFactor: 1 },
        draft: draft.state, errors });
      console.log(`wrote ${path}${errors.length ? ` (${errors.length} page errors)` : ""}`);
    }
  }
} finally {
  await browser.close();
  await writeFile(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
}
console.log(`captured ${manifest.length} comparisons in ${outDir}`);