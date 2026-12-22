import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SLASH_ITEMS, insertFor } from "../src/slash-menu.ts";

const source = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");

test("finding 2: the artifact permission prompt overlays every Hearth card in the viewport", () => {
  const view = source("artifact-view.tsx");
  assert.match(view, /createPortal\(permissionDialog, document\.body\)/,
    "the prompt must leave the card's stacking context instead of sitting behind a later card");
  assert.equal((view.match(/\{permissionDialog\}/g) ?? []).length, 0,
    "the dialog must be portalled once, not also rendered inside the card");
  const css = source("ui.css");
  const rule = /\.artifact-permission-dialog\s*\{[^}]*\}/.exec(css)?.[0] ?? "";
  assert.match(rule, /position:\s*fixed/);
  assert.doesNotMatch(rule, /position:\s*absolute/);
  const zIndex = /z-index:\s*(\d+)/.exec(rule);
  assert.ok(zIndex && Number(zIndex[1]) > 1000, "the prompt must stack above the fullscreen overlay");
  assert.match(rule, /translate\(-50%,\s*-50%\)/, "the prompt is centred inside the viewport");
});

test("finding 3: the workbook toolbar keeps its Calculate result in view", () => {
  const css = source("workspace.css");
  const rule = /\.markdown-grid \.workbook-toolbar\s*\{[^}]*\}/.exec(css)?.[0] ?? "";
  assert.ok(rule, "the workbook toolbar needs its own non-scrolling layout");
  assert.match(rule, /flex-wrap:\s*nowrap/);
  assert.match(rule, /overflow:\s*visible/, "the Calculate popup and status must not be clipped by a scroll container");
  assert.doesNotMatch(rule, /overflow-x:\s*auto/);
  assert.match(rule, /flex-wrap:\s*nowrap[^}]*overflow:\s*visible|overflow:\s*visible[^}]*flex-wrap:\s*nowrap/);
});

test("finding 4: an inserted table has empty headers so typed names are not concatenated", () => {
  const table = SLASH_ITEMS.find((item) => item.id === "table");
  assert.ok(table);
  const insert = insertFor(table);
  assert.equal(insert, "|  |  |  |\n| --- | --- | --- |\n|  |  |  |");
  assert.doesNotMatch(insert, /Column\s*\d/, "no placeholder text may be saved into a header cell");
});
