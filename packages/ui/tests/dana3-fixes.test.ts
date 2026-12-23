import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const src = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const has = (text: string, re: RegExp, label: string) => assert.ok(re.test(text), `${label}: expected ${re}`);
const hasNot = (text: string, re: RegExp, label: string) => assert.ok(!re.test(text), `${label}: must not contain ${re}`);
const section = (text: string, start: string, end: string) => {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `missing section ${start}`);
  return text.slice(from, to);
};

test("N3 Escape in the cell bar cancels the edit without closing the grid", () => {
  // The bar and the cell share one field and its keys.
  const keys = section(src("markdown-grid.tsx"), "function fieldKey", "const field = (where");
  has(keys, /const take = \(\) => \{ event\.preventDefault\(\); event\.stopPropagation\(\); \};/, "the dialog must not see the cell's Escape");
  has(keys, /if \(event\.key === "Escape"\) \{\s*take\(\);\s*cancelDraft\(\);/, "Escape is consumed whenever the cell input has focus");
});

test("N5 Keep this order clears the view sort so the grid shows the saved order", () => {
  const keep = section(src("markdown-grid.tsx"), "data-keep-sort", ">{t(\"grid.keepOrder\"");
  has(keep, /setSort\(null\)/, "the view sort is cleared after the order is written");
});

test("N6 Filter rows keeps an all-column option", () => {
  has(src("markdown-grid.tsx"), /setFilterColumn\(filterDraft\.all \? -1 : columnMenu\.index\);/,
    "the header filter can search all columns");
});

test("N12 clearing a view sort clears its status line", () => {
  const grid = src("markdown-grid.tsx");
  const clear = section(grid, 'aria-pressed={sort?.column === columnMenu.index && sort.direction === "descending"}', 'data-keep-sort');
  has(clear, /setSort\(null\); setStatus\(""\);/, "the Clear sort action clears its status");
});

test("N4 a multi-cell paste is one undoable write", () => {
  const grid = src("markdown-grid.tsx");
  const paste = section(grid, "function pasteSelection", "setStatus(t(\"grid.pasted\"");
  const commit = section(grid, "function commitCells", "function writeStored");
  has(paste, /commitCells\(conditionalCells\(batch\)\)/, "the whole paste goes through one batch edit");
  has(commit, /editCells\(cells\)/, "the batch uses the undoable edit entry point");
  hasNot(paste, /for \(const at of cells\)/, "paste does not call edit once per cell");
});

test("N7 Recently deleted closes Settings and activates the Trash tab", () => {
  // The close call must reach the provider inside Shell: Editor sits above it,
  // where useSettings() only has the default no-op. The bridge is the fix.
  has(src("shell.tsx"), /settingsBridge\.current\.close\s*=\s*closeSettings/,
    "Shell publishes the live close callback");
  const handler = section(src("editor.tsx"), "openTrash: () => {", "},\n  };");
  has(handler, /settingsBridge\.current\.close\?\.\(\); selectView\(TRASH\);/,
    "the Trash link closes the live settings panel before selecting the tab");
});

test("N13 the vault permission prompt uses plain words, never capability ids", async () => {
  const view = src("artifact-view.tsx");
  hasNot(view, /read: info\.read\.join|write: info\.write\.join/, "raw declared keys are not in the question");
  has(view, /vaultPermissionCopy\(/, "the prompt uses the plain copy helper");
  const mod = await import("../src/artifact-grants.ts") as {
    vaultPermissionCopy?: (info: { kind: "daily" | "csv"; read: string[]; write: string[]; path?: string }) =>
      { read: string; write: string; target: string };
  };
  assert.equal(typeof mod.vaultPermissionCopy, "function", "a plain-copy helper must exist");
  const copy = mod.vaultPermissionCopy!({ kind: "daily", read: ["run:read"], write: ["run:write"] });
  hasNot(JSON.stringify(copy), /run:read|run:write/, "the copy never exposes raw ids");
  has(copy.read, /dates|notes/i, "read permission is in plain words");
  has(copy.write, /note|day/i, "write permission is in plain words");
});

test("N9 quick capture clears the box only after a successful save", () => {
  const capture = readFileSync(new URL("../../../crates/pkm-core/src/hearth_templates/quick-capture.html", import.meta.url), "utf8");
  const handler = section(capture, "async function capture() {", "} catch (error)");
  has(handler, /input\.value = ""/, "the textarea is cleared on success");
  hasNot(handler, /input\.value = ""[\s\S]*await frostflake\.action\.captureInbox/,
    "the textarea is not cleared before the write is confirmed");
});
