#!/usr/bin/env node
// Real-renderer geometry checks for the run-8 layout findings. Uses a focused
// fixture built from the shipped CSS (no app build, no vault, no real data):
// the wizard grid cell, the card-menu divider and the phone library sheet.
// Run through scripts/run_heavy.sh --exclusive --wait when a slot is available.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "packages/ui/src");
const require = createRequire(join(root, "apps/web/package.json"));

function browserDriver() {
  for (const candidate of ["playwright", "playwright-core"]) {
    try { return require(candidate).chromium; } catch { /* try the next resolvable package */ }
  }
  throw new Error("playwright or playwright-core is required to run this probe");
}

const chromium = browserDriver();
const launch = { headless: true };
if (process.env.RUN8_CHROME) launch.executablePath = process.env.RUN8_CHROME;
if (process.env.RUN8_NO_SANDBOX) launch.args = ["--no-sandbox"];

const cssFiles = ["tokens.css", "themes/glacier-light.css", "themes/glacier-dark.css",
  "ui.css", "workspace.css", "hearth-library.css"];
const css = cssFiles.map((file) => require("node:fs").readFileSync(join(src, file), "utf8")).join("\n");

const verdicts = [];
function check(name, fn) {
  try { fn(); verdicts.push({ name, ok: true }); console.log(`PASS ${name}`); }
  catch (error) { verdicts.push({ name, ok: false, detail: String(error.message ?? error) }); console.error(`FAIL ${name}: ${error.message ?? error}`); }
}

const browser = await chromium.launch(launch);
try {
  // Desktop: the import wizard opened from Settings must occupy the full grid,
  // not the 275px nav column that Dana measured on main.
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await desktop.setContent("<div id='stage'></div>");
  await desktop.addStyleTag({ content: css });
  const wizard = await desktop.evaluate(() => {
    const stage = document.getElementById("stage");
    const form = '<form class="welcome-card import-wizard"><h1>Import notes…</h1>'
      + '<p class="instruction">Preview before you write. The source is never changed; everything lands in one new folder.</p></form>';
    const cell = (markup) => {
      const box = document.createElement("div");
      box.className = "settings-box";
      box.style.width = "1144px";
      box.style.height = "833px";
      box.innerHTML = markup;
      stage.appendChild(box);
      const rect = box.querySelector("form").getBoundingClientRect();
      return Math.round(rect.width);
    };
    const before = cell(form + '<nav class="set-nav"></nav><section class="set-body"></section>');
    const after = cell(`<div class="settings-import-wrap">${form}</div>`);
    return { before, after };
  });
  check("R8 new#2: Settings wizard spans the grid instead of the 275px nav cell", () => {
    assert.ok(wizard.before <= 300, `expected the old cell to be narrow, measured ${wizard.before}`);
    assert.ok(wizard.after >= 500, `full-width wizard expected, measured ${wizard.after}`);
  });

  // Both Glacier themes: the divider above Remove card must paint.
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.setContent("<html><body></body></html>");
    await page.evaluate((mode) => { document.documentElement.dataset.theme = mode; }, theme);
    await page.addStyleTag({ content: css });
    const divider = await page.evaluate(() => {
      const nav = document.createElement("nav");
      nav.className = "hearth-card-actions__menu";
      nav.innerHTML = '<button>Export artifact</button><button class="hearth-card-actions__danger">Remove card</button>';
      document.body.appendChild(nav);
      const style = getComputedStyle(nav.querySelector(".hearth-card-actions__danger"));
      return { width: style.borderTopWidth, line: style.borderTopStyle, color: style.borderTopColor };
    });
    check(`R7-2: card-menu divider paints in ${theme}`, () => {
      assert.ok(parseFloat(divider.width) >= 1, `border-top-width ${divider.width}`);
      assert.equal(divider.line, "solid");
      assert.notEqual(divider.color, "rgba(0, 0, 0, 0)");
    });
    await page.close();
  }

  // The shipped themes do not define --border, but an inline/host value can
  // resolve to a non-colour; the divider must still paint from the semantic
  // line token. This is the condition behind Dana's 0px-none measurement.
  const hostile = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await hostile.setContent("<html><body></body></html>");
  await hostile.evaluate(() => { document.documentElement.dataset.theme = "dark"; document.documentElement.style.setProperty("--border", "none"); });
  await hostile.addStyleTag({ content: css });
  const hostileDivider = await hostile.evaluate(() => {
    const nav = document.createElement("nav");
    nav.className = "hearth-card-actions__menu";
    nav.innerHTML = '<button class="hearth-card-actions__danger">Remove card</button>';
    document.body.appendChild(nav);
    const style = getComputedStyle(nav.querySelector(".hearth-card-actions__danger"));
    return { width: style.borderTopWidth, line: style.borderTopStyle };
  });
  check("R7-2: divider paints even when --border resolves to a non-colour", () => {
    assert.ok(parseFloat(hostileDivider.width) >= 1, `border-top-width ${hostileDivider.width}`);
    assert.equal(hostileDivider.line, "solid");
  });
  await hostile.close();

  // Phone: a short My-artifacts sheet must not reserve the fixed 842px panel,
  // and must cap at a sensible maximum for a long Templates list.
  const phone = await browser.newPage({ viewport: { width: 412, height: 915 } });
  await phone.setContent("<body></body>");
  await phone.addStyleTag({ content: css });
  const sheet = await phone.evaluate(() => {
    const dialog = document.createElement("dialog");
    dialog.className = "hearth-library";
    dialog.innerHTML = '<header class="hearth-library__header"><p class="hearth-library__eyebrow">HEARTH LIBRARY</p><h2>Add artifact</h2></header>'
      + '<label class="hearth-library__search"><input></label>'
      + '<div class="hearth-library__toolbar"><div class="hearth-library__tabs"><button>My artifacts</button></div>'
      + '<div class="hearth-library__tools"><button>Import HTML</button><button>Create with AI · Planned</button></div></div>'
      + '<div class="hearth-library__list"></div><footer class="hearth-library__footer"><span>note</span></footer>';
    document.body.appendChild(dialog);
    dialog.showModal();
    const list = dialog.querySelector(".hearth-library__list");
    const empty = '<div class="hearth-library__empty"><p>No cards yet.</p></div>';
    list.innerHTML = empty;
    const emptyHeight = dialog.getBoundingClientRect().height;
    list.innerHTML = Array.from({ length: 10 }, (_, index) =>
      `<div class="hearth-library__item"><div class="hearth-library__item-icon"></div><div class="hearth-library__item-content"><h3>Template ${index}</h3><p>Description</p></div><button>Add</button></div>`).join("");
    const fullHeight = dialog.getBoundingClientRect().height;
    list.innerHTML = empty;
    const restoredHeight = dialog.getBoundingClientRect().height;
    return { emptyHeight, fullHeight, restoredHeight, cap: Math.round(innerHeight * 0.92) };
  });
  check("R7-1: phone library sheet sizes to content and shrinks back", () => {
    assert.ok(sheet.emptyHeight < 700, `empty sheet should be short, measured ${sheet.emptyHeight}`);
    assert.ok(sheet.fullHeight > sheet.emptyHeight, `long list should grow, ${sheet.fullHeight} vs ${sheet.emptyHeight}`);
    assert.ok(sheet.fullHeight <= sheet.cap + 2, `long list must stay under the cap, ${sheet.fullHeight} > ${sheet.cap}`);
    assert.ok(sheet.restoredHeight < 700, `sheet must shrink again, measured ${sheet.restoredHeight}`);
  });
  await phone.close();
} finally {
  await browser.close();
}

const failed = verdicts.filter((item) => !item.ok);
console.log(`\nrun8 probe: ${verdicts.length - failed.length}/${verdicts.length} passed`);
if (failed.length) process.exitCode = 1;
