import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { mergeDeleted } from "../src/deleted-model.ts";

const source = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");

test("R3: hearth cards fit their body content and show a visible scroll affordance", () => {
  const css = source("hearth.css");
  assert.match(css, /\.hearth-card-body\s*\{[^}]*scrollbar-width:\s*thin/s, "card body must show its scrollbar");
  assert.match(css, /\.hearth-card-body \.artefact-frame\s*\{[^}]*height:\s*auto/s, "card frame must not reserve a fixed 320px");
  assert.match(css, /\.hearth-card-body \.artefact-frame textarea\s*\{[^}]*height:\s*60px/s, "capture textarea must fit a short card");
  assert.match(source("hearth-grid.ts"), /HEARTH_ROW = 52/);
  const view = source("artifact-view.tsx");
  assert.match(view, /embedded\s*\?\s*undefined\s*:\s*fence\?\.height/, "embedded cards must not get an inline 360px max height");
});

test("R4: the anchored Hearth search hint fits next to the shortcut badge", () => {
  const switcher = source("switcher.tsx");
  assert.match(switcher, /anchored\s*\?\s*t\("hearth\.search\.placeholder",\s*"Find a note…"\)/);
});

test("R5: a hearth card shows one title, not header plus artifact heading", () => {
  const css = source("hearth.css");
  assert.match(css, /\.hearth-card-body[^{}]*main > h2:first-child\s*\{\s*display:\s*none/);
});

test("R6: on a phone the note reads first and properties sit behind a control after it", () => {
  const editor = source("rich-editor.tsx");
  const phoneCard = editor.indexOf("phone && propertyCard");
  const editorContent = editor.indexOf("<EditorContent editor={controller.editor} />");
  assert.ok(phoneCard >= 0, "phone property card must be wrapped in a disclosure");
  assert.ok(editorContent >= 0);
  assert.ok(phoneCard < editorContent && phoneCard + 200 < editorContent,
    "phone disclosure is defined, but it must render after the editor content");
  assert.match(source("workspace.css"), /\.phone-shell \.preview \.phone-properties[^}]*margin-block/);
});

test("R10: internal snapshot sidecars never appear in Recently deleted", () => {
  const rows = mergeDeleted(
    [
      { id: "sha-meta", path: ".trash-meta/Start here.md.json", time: "2026-12-15T10:00:00Z", size: 20, source: "snapshot" },
      { id: "sha-trash", path: ".trash/Start here.md", time: "2026-12-15T10:09:00Z", size: 30, source: "snapshot" },
      { id: "sha-real", path: "Gone.md", time: "2026-12-14T10:00:00Z", size: 6, source: "snapshot" },
    ],
    [],
  );
  assert.deepEqual(rows.map((row) => row.path), ["Gone.md"], "internal trash paths and .json sidecars are hidden");
});

test("R10: trash rows never expose raw internal folder or sidecar names", () => {
  const view = source("trash-view.tsx");
  assert.match(view, /displayDeletedRow/, "rows must use a sanitized display name/folder");
  assert.match(source("deleted-model.ts"), /export function displayDeletedRow/);
});

test("R10: a successful restore re-reads the list after removing the row", () => {
  const view = source("trash-view.tsx");
  assert.match(view, /setRows\([\s\S]{0,600}onRestored\?\.\(restored\.path\)[\s\S]{0,160}loadRows\(\)/);
});

test("R12: lower phone cards start before they scroll into view, with plain copy", () => {
  const runner = source("artifact-runner.tsx");
  const margin = /rootMargin:\s*"(\d+)px"/.exec(runner);
  assert.ok(margin, "runner must declare an intersection margin");
  assert.ok(Number(margin[1]) >= 600, `rootMargin ${margin?.[1]}px is too small for a 320px card`);
  assert.match(runner, /t\("artifact\.starting",\s*"Loading card…"\)/);
});

test("F20 harness scrolls the phone card list fully before measuring the dock", () => {
  const harness = readFileSync(new URL("../../../scripts/web_fix_hearth_1214.mjs", import.meta.url), "utf8");
  const block = harness.slice(harness.indexOf("item 6/F20"), harness.indexOf("item 6/F3"));
  assert.match(block, /\.hearth-scroll/, "must scroll the card container to its end, not rely on scrollIntoViewIfNeeded");
  assert.match(block, /waitForFunction/, "must wait for card frames before measuring");
});

test("R13: section caps use the semantic label type token", () => {
  const css = source("ui.css");
  const cap = /\.cap\s*\{[^}]*\}/.exec(css)?.[0] ?? "";
  assert.match(cap, /font-size:\s*var\(--type-label\)/, "cap must scale from the design token");
  assert.doesNotMatch(cap, /font-size:\s*9\.5px/);
  const sectionTitle = /\.ctx section h2, \.side section h2 \{[^}]*\}/.exec(css)?.[0] ?? "";
  assert.match(sectionTitle, /font-size:\s*var\(--type-label\)/, "specific section-title rule also overrides .cap");
});
