#!/usr/bin/env node
// Real-renderer geometry + computed-contrast evidence for Dana run 8 new #3
// and run 9 new #1. Focused fixture built from the shipped CSS (no app build,
// no vault, no real data), measured at desktop and phone widths in both
// Glacier themes. Run through scripts/run_heavy.sh --exclusive --wait.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "packages/ui/src");
const require = createRequire(join(root, "apps/web/package.json"));
const cssFiles = ["tokens.css", "themes/glacier-light.css", "themes/glacier-dark.css",
  "ui.css", "workspace.css", "hearth-library.css"];
const css = cssFiles.map((file) => readFileSync(join(src, file), "utf8")).join("\n");
const evidence = join(root, "evidence", "ui-polish-1218");
mkdirSync(evidence, { recursive: true });

function browserDriver() {
  for (const candidate of ["playwright", "playwright-core"]) {
    try { return require(candidate).chromium; } catch { /* try the next resolvable package */ }
  }
  throw new Error("playwright or playwright-core is required to run this probe");
}
function srgb(channel) {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
}
function luminance(color) {
  const channels = color.match(/[\d.]+/g)?.slice(0, 3).map(Number);
  assert.equal(channels?.length, 3, `not an rgb colour: ${color}`);
  return 0.2126 * srgb(channels[0]) + 0.7152 * srgb(channels[1]) + 0.0722 * srgb(channels[2]);
}
function contrast(foreground, background) {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

const verdicts = [];
function check(name, fn) {
  try { fn(); verdicts.push({ name, ok: true }); console.log(`PASS ${name}`); }
  catch (error) { verdicts.push({ name, ok: false, detail: String(error.message ?? error) }); console.error(`FAIL ${name}: ${error.message ?? error}`); }
}

const browser = await browserDriver().launch();
try {
  for (const [label, width, height] of [["desktop", 1440, 900], ["phone", 412, 915]]) {
    for (const theme of ["light", "dark"]) {
      const page = await browser.newPage({ viewport: { width, height } });
      await page.setContent("<html><head></head><body></body></html>");
      await page.evaluate((mode) => { document.documentElement.dataset.theme = mode; document.body.style.margin = "0"; }, theme);
      await page.addStyleTag({ content: css });
      const measured = await page.evaluate((available) => {
        const longTitle = "A note with a deliberately very long title that must ellipsize rather than clip";
        const shell = document.createElement("div");
        shell.className = "glacier-shell";
        shell.style.cssText = "display:flex;height:100dvh;padding:8px;gap:8px;overflow:hidden";
        shell.innerHTML = `<aside class="side panel" style="flex:0 0 ${available}px;width:${available}px">
          <div class="side-scroll"><section class="explorer" aria-label="Explorer">
          <div class="explorer-head"><h2 class="cap">Explorer</h2></div>
          <nav aria-label="Files"><ul class="tree"><li class="tree-file">
          <button type="button" class="row tree-row" title="${longTitle}">
          <svg class="icon" width="15" height="15" aria-hidden="true"></svg>
          <span class="long-title">${longTitle}</span></button></li></ul></nav></section></div></aside>`;
        document.body.appendChild(shell);
        const span = shell.querySelector(".long-title");
        const row = span.closest("button");
        const tree = span.closest("ul");
        const nav = span.closest("nav");
        const side = span.closest("aside");
        const style = getComputedStyle(span);
        const box = (el) => el.getBoundingClientRect();
        const card = document.createElement("details");
        card.className = "hearth-card-actions";
        card.open = true;
        card.innerHTML = `<summary>&#8943;</summary><nav class="hearth-card-actions__menu">
          <button type="button">Export artifact</button>
          <button type="button" class="hearth-card-actions__danger">Remove card</button></nav>`;
        shell.appendChild(card);
        return {
          title: row.getAttribute("title"),
          longTitle,
          textOverflow: style.textOverflow,
          overflow: style.overflow,
          whiteSpace: style.whiteSpace,
          spanWidth: span.clientWidth,
          spanScroll: span.scrollWidth,
          rowRight: box(row).right,
          treeRight: box(tree).right,
          navRight: box(nav).right,
          sideRight: box(side).right,
          rowScroll: row.scrollWidth,
          rowClient: row.clientWidth,
          divider: getComputedStyle(card.querySelector(".hearth-card-actions__danger")).borderTopColor,
          surface: getComputedStyle(card.querySelector(".hearth-card-actions__menu")).backgroundColor,
        };
      }, width <= 500 ? width - 16 : 248);
      const ratio = contrast(measured.divider, measured.surface);
      check(`run8 #3: ${label} ${theme} ellipsizes the long title inside the sidebar`, () => {
        assert.equal(measured.title, measured.longTitle, "the full title must stay in the tooltip");
        assert.equal(measured.textOverflow, "ellipsis", "the label must paint an ellipsis");
        assert.equal(measured.overflow, "hidden");
        assert.equal(measured.whiteSpace, "nowrap");
        assert.ok(measured.spanScroll > measured.spanWidth,
          `the label is not truncated: client ${measured.spanWidth}, scroll ${measured.spanScroll}`);
        assert.ok(measured.rowRight <= measured.sideRight + 1,
          `the row overflows the sidebar: ${measured.rowRight} > ${measured.sideRight}`);
        assert.ok(measured.treeRight <= measured.sideRight + 1 && measured.navRight <= measured.sideRight + 1,
          `the tree/nav overflow the sidebar: tree ${measured.treeRight}, nav ${measured.navRight}, side ${measured.sideRight}`);
        assert.ok(measured.rowScroll <= measured.rowClient + 1,
          `the row scrolls horizontally: ${measured.rowScroll} > ${measured.rowClient}`);
      });
      check(`run9 #1: ${label} ${theme} divider contrast is at least 3:1`, () => {
        assert.ok(ratio >= 3, `divider ${measured.divider} on ${measured.surface} is ${ratio.toFixed(2)}:1`);
      });
      await page.screenshot({ path: join(evidence, `explorer-${label}-${theme}.png`), animations: "disabled" });
      await page.locator(".hearth-card-actions__menu").screenshot({ path: join(evidence, `card-menu-${label}-${theme}.png`), animations: "disabled" });
      console.log(`      divider contrast ${ratio.toFixed(2)}:1, label ${measured.spanWidth}/${measured.spanScroll}px, row right ${measured.rowRight.toFixed(1)} vs sidebar ${measured.sideRight.toFixed(1)}`);
      await page.close();
    }
  }
} finally {
  await browser.close();
}
const failed = verdicts.filter((item) => !item.ok);
console.log(`\nui-polish-1218 probe: ${verdicts.length - failed.length}/${verdicts.length} passed; evidence in ${evidence}`);
if (failed.length) process.exitCode = 1;
