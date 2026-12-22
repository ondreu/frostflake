import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { matchPending, pendingSeparator } from "../src/edit-map.ts";
import { SLASH_ITEMS, insertFor } from "../src/slash-menu.ts";

type UnitLike = Parameters<typeof matchPending>[1][number];

const source = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
const bytesOf = (text: string) => new TextEncoder().encode(text);

/** A saved unit over `text` (with an optional raw Markdown prefix before it). */
function savedUnit(kind: string, text: string, start: number, prefix = "", hash = text): UnitLike {
  const contentStart = start + prefix.length;
  const contentEnd = contentStart + text.length;
  return {
    kind, start, end: contentEnd, content_start: contentStart, content_end: contentEnd,
    hash, ordered: false, task: kind === "list_item" ? { offset: start + 2, checked: false } : null,
    inline: [{ t: "text", text, start: contentStart, end: contentEnd }],
  } as UnitLike;
}

/**
 * A rapid key stream: Enter adds a pending paragraph, and the save debounce
 * has not fired, so the three lines are captured as one append. The saved
 * bytes then parse into a paragraph and two task list items.
 */
function fastTypedChecklist() {
  const lines = ["Intro line", "- [ ] A", "- [ ] B"];
  let typed = "";
  for (const line of lines) typed += (typed ? pendingSeparator(null, typed) : "") + line;
  const saved = "Intro line\n\n- [ ] A\n\n- [ ] B\n";
  const units = [
    savedUnit("paragraph", "Intro line", 0, "", "intro"),
    savedUnit("list_item", "A", 12, "- [ ] ", "a"),
    savedUnit("list_item", "B", 21, "- [ ] ", "b"),
  ];
  return { typed, saved, units };
}

test("finding 1: a fast-typed checklist rebase covers the intro and both saved task items", () => {
  const { typed, saved, units } = fastTypedChecklist();
  assert.equal(typed, "Intro line\n\n- [ ] A\n\n- [ ] B", "the rapid key stream is captured as one append");
  const match = matchPending(bytesOf(saved), units, typed, 0);
  assert.ok(match, "the appended text must rebase onto the saved units, not be discarded and appended again");
  assert.ok("units" in match, "the three lines became three saved units");
  assert.deepEqual(match.units.map((unit) => unit.hash), ["intro", "a", "b"]);
  assert.equal(match.map.text, "Intro line\nA\nB", "the rebased map must cover every saved unit, not only the first");
  const editor = source("rich-editor.tsx");
  assert.match(editor, /options\.rebased\?\.has\(entry\) && text === entry\.baseText[\s\S]{0,160}buildUnit\(bytes, unit\)\.map\.text/,
    "a rebased node holding raw Markdown must be rebuilt from the saved units");
});

test("finding 1: slow typing still matches each line on its own", () => {
  const { saved, units } = fastTypedChecklist();
  for (const line of ["Intro line", "- [ ] A", "- [ ] B"]) {
    assert.ok(matchPending(bytesOf(saved), units, line, 0), `slow line ${line} must match`);
  }
});

/**
 * A unit as core `blocks_json` emits it: `end` includes the unit's last line
 * ending, while `content_end` stops at the last content byte. Fixtures whose
 * `end` equals `content_end` hide the trailing newline from the matcher.
 */
function coreUnit(kind: string, text: string, start: number, prefix: string, hash: string): UnitLike {
  const contentStart = start + prefix.length;
  const contentEnd = contentStart + text.length;
  return {
    kind, start, end: contentEnd + 1, content_start: contentStart, content_end: contentEnd,
    hash, ordered: false, task: kind === "list_item" ? { offset: start + 2, checked: false } : null,
    inline: [{ t: "text", text, start: contentStart, end: contentEnd }],
  } as UnitLike;
}

function blankUnit(start: number, hash: string): UnitLike {
  return { kind: "blank", start, end: start + 1, content_start: start, content_end: start, hash, inline: [] } as UnitLike;
}

function fastTypedChecklistCore() {
  const saved = "Intro line\n\n- [ ] A\n\n- [ ] B\n";
  const units = [
    coreUnit("paragraph", "Intro line", 0, "", "intro"),
    blankUnit(11, "b1"),
    coreUnit("list_item", "A", 12, "- [ ] ", "a"),
    blankUnit(20, "b2"),
    coreUnit("list_item", "B", 21, "- [ ] ", "b"),
  ];
  return { saved, units, typed: "Intro line\n\n- [ ] A\n\n- [ ] B" };
}

test("finding 1 (core ranges): a fast-typed checklist rebases onto units that include their line endings", () => {
  const { saved, units, typed } = fastTypedChecklistCore();
  const match = matchPending(bytesOf(saved), units, typed, 0);
  if (!match) assert.fail("real core-style ranges must match the fast-typed checklist, not return null");
  assert.ok("units" in match, "the three lines became three shown saved units");
  assert.deepEqual(match.units.map((unit) => unit.hash), ["intro", "a", "b"]);
  assert.equal(match.map.text, "Intro line\nA\nB", "the rebased map must cover every saved unit");
});

function singleFollowingCore() {
  const saved = "- one\n- two\n";
  const units = [
    coreUnit("list_item", "one", 0, "- ", "one"),
    coreUnit("list_item", "two", 6, "- ", "two"),
  ];
  return { saved, units, typed: "- one\n- two" };
}

test("finding 1 (core ranges): a single following unit with raw markdown stays in a multi-line match", () => {
  const { saved, units, typed } = singleFollowingCore();
  const match = matchPending(bytesOf(saved), units, typed, 0);
  if (!match) assert.fail("one list item plus its single following unit must match with real ranges");
  assert.ok("units" in match);
  assert.deepEqual(match.units.map((unit) => unit.hash), ["one", "two"]);
  assert.equal(match.map.text, "one\ntwo", "both units must be covered by one map");
});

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
