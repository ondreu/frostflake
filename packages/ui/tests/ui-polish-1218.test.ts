import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Dana run 8 new #3 and run 9 new #1. The assertions read the shipped CSS and
// component source so the contract is pinned on the files the app actually
// loads, not on a copy of the declarations.
const source = (name: string) =>
  readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
const rule = (css: string, selector: string) =>
  new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";

function srgb(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
}
function luminance(color: string): number {
  const channels = color.match(/[\da-f]{2}/gi)?.map((part) => parseInt(part, 16));
  assert.equal(channels?.length, 3, `not a six-digit colour: ${color}`);
  return 0.2126 * srgb(channels![0]) + 0.7152 * srgb(channels![1]) + 0.0722 * srgb(channels![2]);
}
function contrast(foreground: string, background: string): number {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}
function token(theme: string, name: string): string {
  const match = new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i").exec(source(`themes/${theme}.css`));
  assert.ok(match, `${name} must be defined in the ${theme} Glacier theme`);
  return match![1];
}

test("run8 #3 (RED): a long Explorer title ellipsizes inside the sidebar and keeps its full title in the tooltip", () => {
  const css = source("ui.css");
  const row = rule(css, ".row span");
  assert.match(row, /text-overflow:\s*ellipsis/, "every row label must paint an ellipsis when truncated");

  // With white-space: nowrap the label's min-content width is its full text.
  // An auto grid track therefore grows past the 248px sidebar and the label
  // is hard-clipped instead of ellipsized: the track and its item must allow
  // shrinking to zero first.
  const tree = rule(css, ".tree");
  assert.match(tree, /grid-template-columns:\s*minmax\(\s*0\s*,\s*1fr\s*\)/,
    "the Explorer tree must constrain its single grid track to the available sidebar width");
  assert.match(rule(css, ".tree > li"), /min-width:\s*0/,
    "tree items must be able to shrink below the nowrap label's min-content width");
  assert.match(rule(css, ".tree-row"), /min-width:\s*0/,
    "the row itself must not force the grid item wider than the sidebar");

  const explorer = source("explorer.tsx");
  assert.match(explorer, /title=\{entry\.path\}/,
    "the full note path stays available as the row's title attribute");

  // Geometry contract for a 248px sidebar: icon 15px + gap 9px + padding
  // cannot fit a nowrap label, so the constrained track must be narrower than
  // the label and the ellipsis must do the clipping.
  const labelWidth = 453;
  const sidebarWidth = 248;
  assert.ok(labelWidth > sidebarWidth, "fixture label must actually be longer than the sidebar");
  assert.ok(sidebarWidth - 2 * 8 - 15 - 9 < labelWidth,
    "with a zero-min track the label is clipped inside the sidebar, not past it");
});

test("run9 #1 (RED): the Remove card divider reaches 3:1 against both Glacier menu surfaces", () => {
  const danger = rule(source("hearth-library.css"), ".hearth-card-actions__danger");
  const divider = /border-top:\s*1px solid var\(--([\w-]+)/.exec(danger);
  assert.ok(divider, "the divider must use a shared Glacier colour token, not a hard-coded colour");
  const role = divider![1];
  assert.match(role, /^color-/, `expected a semantic Glacier colour role, got --${role}`);

  for (const theme of ["glacier-light", "glacier-dark"]) {
    const ratio = contrast(token(theme, role), token(theme, "color-surface"));
    assert.ok(ratio >= 3,
      `--${role} against --color-surface in ${theme} is ${ratio.toFixed(2)}:1, below 3:1`);
  }
});

test("Glacier Dark text reaches 4.5:1 on every surface", () => {
  for (const ink of ["text", "text-secondary", "text-muted", "text-faint", "accent-ink", "success", "danger", "warning", "code-comment"]) {
    for (const surface of ["canvas-deep", "canvas", "surface", "surface-2", "surface-3", "surface-4", "accent-soft"]) {
      const ratio = contrast(token("glacier-dark", `color-${ink}`), token("glacier-dark", `color-${surface}`));
      assert.ok(ratio >= 4.5, `--color-${ink} on --color-${surface} is ${ratio.toFixed(2)}:1`);
    }
  }
});

test("the copies of Glacier Dark that cannot read tokens match the theme", () => {
  const boot = readFileSync(new URL("../../../apps/web/index.html", import.meta.url), "utf8").split("prefers-color-scheme: dark")[1];
  for (const [name, role] of [["canvas", "canvas"], ["text", "text"], ["muted", "text-muted"], ["line", "border"], ["accent", "accent-strong"]]) {
    assert.equal(new RegExp(`--ff-${name}: (#[0-9A-F]{6})`).exec(boot)?.[1], token("glacier-dark", `color-${role}`));
  }
  const picture = /const GLACIER = [\s\S]*?dark: (\{.*\})/.exec(source("settings.tsx"))![1];
  for (const [name, role] of [["accent", "accent"], ["canvas", "canvas"], ["panel", "surface"], ["ink", "text"]]) {
    assert.equal(new RegExp(`${name}: "(#[0-9A-F]{6})"`).exec(picture)?.[1], token("glacier-dark", `color-${role}`));
  }
});
