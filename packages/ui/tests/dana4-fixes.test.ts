import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const src = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const expectMatch = (text: string, re: RegExp, label: string) =>
  assert.ok(re.test(text), `${label}: expected ${re}`);
const expectNoMatch = (text: string, re: RegExp, label: string) =>
  assert.ok(!re.test(text), `${label}: must not contain ${re}`);
const capture = (text: string, re: RegExp, label: string): RegExpExecArray => {
  const found = re.exec(text);
  assert.ok(found, `${label}: expected ${re}`);
  return found;
};

test("N3: Escape on a grid cell cannot close the full-screen table", () => {
  const grid = src("markdown-grid.tsx");
  const escape = capture(grid.slice(grid.indexOf("function key(event")), /if \(event\.key === "Escape"\) \{([^{}]*)\}/, "cell Escape branch");
  expectMatch(escape[1], /stopPropagation\(\)/, "the cell consumes Escape before the dialog");
  // The CellBar already protects Escape; its behaviour must stay.
  expectMatch(grid, /function fieldKey[\s\S]*?if \(event\.key === "Escape"\) \{\s*take\(\);\s*cancelDraft\(\)/, "Cell bar Escape stays protected");
});

test("N7: Recently deleted closes the live Settings panel before showing Trash", () => {
  expectMatch(src("shell.tsx"), /settingsBridge\.current\.leave\s*=\s*leave/,
    "Shell publishes the provider's real close callback");
  const handler = capture(src("editor.tsx"), /openTrash:\s*\(\)\s*=>\s*\{([\s\S]*?)\},/, "openTrash handler");
  expectMatch(handler[1], /settingsBridge\.current\.leave\?\.\(\)/, "the click closes Settings");
  expectMatch(handler[1], /selectView\(TRASH\)/, "the click selects Trash");
});

test("N9: a cleared artifact snapshot value reaches a mounted input", () => {
  const bind = capture(src("artifact-dom.tsx"),
    /if \(\["input", "select", "textarea"\]\.includes\(tag\)\) ([^\n]+)/, "form value binding");
  expectMatch(bind[1], /props\.value\s*=/, "the snapshot value controls the mounted element");
  expectNoMatch(bind[1], /defaultValue/, "no uncontrolled default can keep the old sentence");
});

test("R1: a typed duplicate task marker is rebuilt from the saved bytes", async () => {
  const units = await import("../src/units.ts") as {
    rebuildFromBytes?: (o: { rebased: boolean; liveText: string; baseText: string; taskPrefix: string | null }) => boolean;
  };
  assert.equal(typeof units.rebuildFromBytes, "function", "units.ts must expose the keep/rebuild decision");
  const rebuild = units.rebuildFromBytes!;
  assert.equal(rebuild({ rebased: true, liveText: "- [ ] B", baseText: "B", taskPrefix: "- [ ] " }), true,
    "the raw marker in the live node must be rebuilt from the clean stored text");
  assert.equal(rebuild({ rebased: true, liveText: "Bread", baseText: "Bread\nMore", taskPrefix: null }), true,
    "TYP-01 head-node rebuild stays");
  assert.equal(rebuild({ rebased: true, liveText: "Extra", baseText: "Bread\nMore", taskPrefix: null }), false,
    "a real mid-save edit stays dirty");
  assert.equal(rebuild({ rebased: false, liveText: "- [ ] B", baseText: "B", taskPrefix: "- [ ] " }), false,
    "only a rebased save rebuilds");
});

test("R2: a wikilink-shaped link value matches the note title", async () => {
  const objects = await import("../src/objects-model.ts") as {
    linkValueTitle?: (value: string) => string;
  };
  assert.equal(typeof objects.linkValueTitle, "function", "objects-model.ts must expose link title matching");
  const title = objects.linkValueTitle!;
  assert.equal(title("[[People/Ada Example]]"), "Ada Example");
  assert.equal(title("Ada Example"), "Ada Example");
  assert.equal(title("[[People/Ada Example|Ada]]"), "Ada Example");
  assert.equal(title("[[People/Ada Example#Ada]]"), "Ada Example");
  const card = src("properties.tsx");
  expectMatch(card, /suggestions\.includes\(linkValueTitle\(value\)\)/, "the warning compares titles, not raw wikilinks");
});

test("R7: the artifact library uses plain capability copy", async () => {
  const grants = await import("../src/artifact-grants.ts") as {
    plainArtifactDescription?: (text: string) => string;
  };
  assert.equal(typeof grants.plainArtifactDescription, "function", "artifact-grants.ts must expose plain copy");
  const plain = grants.plainArtifactDescription!(
    "Setup choice: keep ticks in Attachments/habits.csv (create the file with a date,run:read header first).");
  assert.doesNotMatch(plain, /run:(?:read|write)/, "no raw capability key in the library");
  assert.match(plain, /date column and a tick column/, "the key becomes plain words");
  const library = src("hearth-library.tsx");
  expectMatch(library, /plainArtifactDescription\(item\.description\)/, "the library renders plain copy");
  expectNoMatch(library, /Preview source · not executed/, "no technical source hint");
});

test("R8: converting a CSV block back adopts the saved snapshot", () => {
  const sheet = src("sheet.tsx");
  const fence = sheet.slice(sheet.indexOf("export function CsvFenceView("));
  expectMatch(fence, /onConverted\?\.\(next\)/, "convert-back adopts the saved snapshot");
  expectMatch(src("preview-parts.tsx"), /<CsvFenceView[\s\S]{0,200}onConverted=\{ctx\.onConverted\}/, "preview wires adoption");
  expectMatch(src("rich-editor.tsx"), /<CsvFenceView[\s\S]{0,200}onConverted=\{view\.onConverted\}/, "editor atom wires adoption");
});

test("R9: the grid shows only the current status message", async () => {
  const tools = await import("../src/grid-tools.ts") as {
    gridStatusMessage?: (o: { query: string; count: number; total: number; status: string; label: (count: number, total: number) => string }) => string;
  };
  assert.equal(typeof tools.gridStatusMessage, "function", "grid-tools.ts must expose the one-message rule");
  const message = tools.gridStatusMessage!;
  const label = (count: number, total: number) => `Showing ${count} of ${total} rows.`;
  assert.equal(message({ query: "Pear", count: 1, total: 3, status: "Writing this order to the note.", label }),
    "Showing 1 of 3 rows.", "the filter replaces the old status instead of appending to it");
  assert.equal(message({ query: "", count: 0, total: 3, status: "Writing this order to the note.", label }),
    "Writing this order to the note.", "without a filter the action status shows");
  const grid = src("markdown-grid.tsx");
  expectMatch(grid, /function actUndo\(\)\s*\{\s*(?:setHelper\(null\);\s*)?setStatus\(""\);\s*undo\?\.\(\);\s*\}/, "Undo clears the old status");
  expectMatch(grid, /function actRedo\(\)\s*\{\s*(?:setHelper\(null\);\s*)?setStatus\(""\);\s*redo\?\.\(\);\s*\}/, "Redo clears the old status");
});

test("R11: restoring a deleted note replaces the stale editor status", () => {
  const editor = src("editor.tsx");
  expectMatch(editor, /function afterTrashRestore\(path: string[\s\S]{0,400}setStatus\(t\("trash\.restored"/,
    "restore replaces the moved-to-trash message");
  const mounts = editor.match(/onRestored=\{\(path\) => [^}]*\}/g) ?? [];
  assert.equal(mounts.length, 2, "both desktop and phone trash views stay mounted");
  for (const mount of mounts) expectMatch(mount, /afterTrashRestore\(path(?:, showNote)?\)/, "both views use the restore handler");
});
