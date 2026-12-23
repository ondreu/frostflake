#!/usr/bin/env node
// Real-renderer geometry evidence for Dana run 10 findings #1 and #2.
//
// A synthetic vault of deliberately long folder/file names is rendered with
// the production classes from MobileSearch, the phone Hearth, Daily, Explorer
// and Settings surfaces, using the shipped Glacier CSS in Chromium. No app
// build, no vault files and no real user data are involved. Measurements are
// getBoundingClientRect()/scrollWidth only; screenshots are CSS/DOM harness
// renders, not full-app screenshots.
//
//   scripts/run_heavy.sh --exclusive --wait -- node scripts/web_phone_layout_1218.mjs
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "packages/ui/src");
const css = ["tokens.css", "themes/glacier-light.css", "themes/glacier-dark.css",
  "ui.css", "workspace.css", "phone.css", "hearth.css", "hearth-library.css"]
  .map((file) => readFileSync(join(src, file), "utf8")).join("\n");
const evidence = join(root, "evidence", "phone-layout-1218");
mkdirSync(evidence, { recursive: true });

function browserDriver() {
  const require = createRequire(join(root, "apps/web/package.json"));
  for (const candidate of ["playwright", "playwright-core"]) {
    try { return require(candidate).chromium; } catch { /* try the next resolvable package */ }
  }
  throw new Error("playwright or playwright-core is required to run this probe");
}

// Synthetic vault: path lengths exceed a phone row so the labels must ellipsize.
const vault = [
  "Projects/Autumn Term 2026/Ms Ramirez Language Arts/Unit 4 Reading/Start here — complete classroom plan and review notes.md",
  "Daily/2026-12/2026-12-18-review-and-planning-for-the-new-term-with-linked-reading-and-all-classroom-resources.md",
  "People/Ada Example/Notes/Start here — a person with a deliberately long name and a very long note title.md",
  "Tasks/Plan the week/Start here — weekly planning checklist and linked reading material.md",
  "Templates/Note with a deliberately very long file name that must never push the row past the viewport.md",
];
const excerpt = "New objects start from the templates in Templates: Note, Person, Project, Task, Meeting, Book and Idea, each with a longer description than the row can show.";

function dock() {
  return `<div class="phone-foot"><nav class="phone-dock" aria-label="Main">${["Home", "Explorer", "", "Tasks", "Daily"]
    .map((label) => label ? `<button type="button"><svg class="icon"></svg><span>${label}</span></button>`
      : '<span class="phone-add-slot"><button type="button" class="phone-add"><svg class="icon"></svg></button></span>').join("")}</nav></div>`;
}
function phone(inner, withDock = true) {
  return `<div class="app phone-shell"><div class="phone-main">${inner}</div>${withDock ? dock() : ""}</div>`;
}
function searchFixture(withDock = true) {
  const hits = vault.map((path) => `<li><button type="button" class="mobile-search-hit">
    <span class="found-note"><span class="found-head"><svg class="icon"></svg><span class="found-name">Start here</span>
      <small class="found-where" title="${path}">${path}</small></span>
      <span class="found-text">${excerpt}</span></span>
  </button></li>`).join("");
  return phone(`<section class="phone-panel phone-search" aria-label="Search"><div class="mobile-search">
    <div class="phone-hits"><div class="phone-hits-list"><ul class="mobile-search-hits">${hits}</ul></div></div>
    <form class="phone-find-field"><input value="Start" aria-label="Search notes"></form>
  </div></section>`, withDock);
}
function hearthFixture() {
  const cards = ["Tasks", "Notes", "Quick capture", "Daily note"].map((title, index) => `<article class="hearth-card">
    <div class="hearth-card-head"><h2>${title}</h2><button type="button" aria-label="More ${title}">&#8943;</button></div>
    <div class="hearth-card-body"><p>Choose a view and load what you need.</p>
      <button type="button" class="primary">Control ${index}</button>
      <p>Helper text long enough to make each card occupy a realistic part of the phone screen.</p></div>
  </article>`).join("");
  return `<div class="app phone-shell"><div class="phone-main"><section class="phone-tab" aria-label="Home">
    <div class="hearth" data-phone="true" data-glacier="true" data-dark="false">
      <header class="hearth-header"><div class="hearth-brand"><h1>Hearth</h1></div></header>
      <div class="hearth-notices"></div>
      <div class="hearth-scroll"><div class="hearth-grid">${cards}</div></div>
    </div></section></div>${dock()}</div>`;
}
function dailyFixture() {
  const days = Array.from({ length: 12 }, (_, index) => `<section class="daily-day day-block" data-date="2026-12-${18 - index}">
    <header class="day-head"><h2 class="day-date">Dec ${18 - index}</h2></header>
    <p>Review Start here and the linked project notes.</p>
    <button type="button" class="secondary">Open note ${index}</button>
  </section>`).join("");
  return phone(`<section class="phone-tab" aria-label="Daily"><div class="daily-view">
    <header class="daily-top"><div class="daily-title"><h2>Daily notes</h2></div></header>
    <div class="daily-body">${days}</div></div></section>`);
}
function explorerFixture() {
  const rows = vault.concat(vault.map((path) => `Inbox/${path}`)).map((path, index) =>
    `<li><button type="button" class="row" data-open-path="p${index}"><svg class="icon"></svg><span>${path}</span></button></li>`).join("");
  return phone(`<nav class="phone-list" aria-label="Notes"><header class="phone-home"><h1>Explorer</h1></header><ul class="tree">${rows}</ul></nav>`);
}
function settingsFixture() {
  const rows = Array.from({ length: 16 }, (_, index) =>
    `<button type="button" class="set-row">Setting ${index}</button>`).join("");
  return phone(`<section class="phone-panel" aria-label="Settings"><div class="set-scroll">${rows}</div></section>`);
}

const screens = [
  ["search", searchFixture], ["hearth", hearthFixture], ["daily", dailyFixture],
  ["explorer", explorerFixture], ["settings", settingsFixture],
];
const viewports = [[412, 915], [360, 740]];
const verdicts = [];
function check(name, fn) {
  try { fn(); verdicts.push({ name, ok: true }); console.log(`PASS ${name}`); }
  catch (error) { verdicts.push({ name, ok: false, detail: String(error.message ?? error) }); console.error(`FAIL ${name}: ${error.message ?? error}`); }
}
async function measure(page, markup) {
  return page.evaluate((html) => {
    document.body.innerHTML = html;
    const dockEl = document.querySelector(".phone-dock");
    const dockTop = dockEl ? dockEl.getBoundingClientRect().top : Number.POSITIVE_INFINITY;
    for (const el of document.querySelectorAll(".phone-list, .phone-tab, .phone-panel, .hearth-scroll")) {
      if (el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight;
    }
    const controls = [...document.querySelectorAll("button, input, select, textarea, a[href]")]
      .filter((el) => !el.closest(".phone-dock") && el.getBoundingClientRect().height > 0);
    const last = controls[controls.length - 1];
    last?.scrollIntoView({ block: "end", inline: "nearest" });
    const lastBox = last?.getBoundingClientRect() ?? null;
    const search = document.querySelector(".mobile-search");
    const labels = [...document.querySelectorAll(".mobile-search-hit small")];
    const rows = [...document.querySelectorAll(".mobile-search-hit")];
    return {
      innerWidth: window.innerWidth,
      bodyScrollWidth: document.documentElement.scrollWidth,
      dockTop,
      lastBottom: lastBox?.bottom ?? null,
      lastLabel: last?.textContent?.trim().slice(0, 30) ?? null,
      searchScrollWidth: search?.scrollWidth ?? null,
      searchClientWidth: search?.clientWidth ?? null,
      rowRight: rows.length ? Math.max(...rows.map((row) => row.getBoundingClientRect().right)) : null,
      labels: labels.map((el) => ({
        text: el.textContent, title: el.title,
        scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
        textOverflow: getComputedStyle(el).textOverflow,
        whiteSpace: getComputedStyle(el).whiteSpace,
      })),
    };
  }, markup);
}

const chromium = browserDriver();
const launch = process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {};
const browser = await chromium.launch(launch);
try {
  for (const [width, height] of viewports) {
    for (const theme of ["light", "dark"]) {
      const page = await browser.newPage({ viewport: { width, height } });
      await page.setContent("<html><head></head><body></body></html>");
      await page.evaluate((mode) => {
        document.documentElement.dataset.theme = mode;
        document.body.style.margin = "0";
      }, theme);
      await page.addStyleTag({ content: css });
      for (const [name, fixture] of screens) {
        const m = await measure(page, fixture());
        const tag = `${name} ${width}x${height} ${theme}`;
        if (name === "search") {
          check(`run10 #1: ${tag} results fit the viewport with no horizontal scroll`, () => {
            assert.equal(m.searchScrollWidth, m.searchClientWidth,
              `results scroll ${m.searchScrollWidth}px in a ${m.searchClientWidth}px box`);
            assert.ok(m.searchScrollWidth <= m.innerWidth,
              `results ${m.searchScrollWidth}px exceed the ${m.innerWidth}px screen`);
            assert.ok(m.rowRight <= m.innerWidth + 1, `a row ends at ${m.rowRight}px`);
            assert.equal(m.bodyScrollWidth, m.innerWidth, "the document scrolls horizontally");
          });
          check(`run10 #1: ${tag} long paths ellipsize and keep the full path in title`, () => {
            assert.ok(m.labels.length >= 5, `expected five synthetic hits, got ${m.labels.length}`);
            for (const label of m.labels) {
              assert.equal(label.title, label.text, "the full path is missing from the title attribute");
              assert.equal(label.textOverflow, "ellipsis", "the path label does not declare ellipsis");
              assert.equal(label.whiteSpace, "nowrap", "the path label wraps instead of ellipsizing");
              assert.ok(label.scrollWidth > label.clientWidth,
                `the path is not truncated: client ${label.clientWidth}, scroll ${label.scrollWidth}`);
            }
          });
        } else {
          check(`run10 #2: ${tag} last control clears the dock when scrolled into view`, () => {
            assert.ok(m.lastBottom !== null, "no interactive control was rendered");
            assert.ok(m.lastBottom <= m.dockTop + 1,
              `${m.lastLabel} ends at ${m.lastBottom?.toFixed(1)}px, dock starts at ${m.dockTop.toFixed(1)}px`);
          });
        }
        await page.screenshot({ path: join(evidence, `${name}-${width}x${height}-${theme}.png`), animations: "disabled" });
      }
      await page.close();
    }
  }
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.setContent("<html><head></head><body></body></html>");
    await page.evaluate((mode) => {
      document.documentElement.dataset.theme = mode;
      document.body.style.margin = "0";
    }, theme);
    await page.addStyleTag({ content: css });
    const m = await measure(page, searchFixture(false));
    check(`desktop geometry unchanged: 1440x900 ${theme} search fits without a dock`, () => {
      assert.equal(m.dockTop, Number.POSITIVE_INFINITY, "the desktop shell must not show the phone dock");
      assert.equal(m.bodyScrollWidth, m.innerWidth, "the desktop document scrolls horizontally");
      assert.ok(m.rowRight <= m.innerWidth + 1, `a desktop row ends at ${m.rowRight}px`);
    });
    await page.screenshot({ path: join(evidence, `desktop-search-1440x900-${theme}.png`), animations: "disabled" });
    await page.close();
  }
} finally {
  await browser.close();
}
const failed = verdicts.filter((item) => !item.ok);
console.log(`\nphone-layout-1218 probe: ${verdicts.length - failed.length}/${verdicts.length} passed; evidence in ${evidence}`);
if (failed.length) process.exitCode = 1;
