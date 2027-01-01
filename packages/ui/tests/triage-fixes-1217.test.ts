import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/**
 * Failing-first contract for the 17 minor findings the user triaged as FIX
 * on 2026-12-17 (runs 5-7, including R5-8). Every assertion reads the real
 * source of the shared UI, so it fails on unfixed main and pins the exact
 * measured behaviour from Dana's reports.
 */
const source = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
const between = (text: string, start: string, end: string) => {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `missing start marker ${start}`);
  const to = text.indexOf(end, from);
  assert.ok(to > from, `missing end marker ${end}`);
  return text.slice(from, to);
};

test("R5-5: a table formula is filtered out of the Comments panel", () => {
  const editor = source("rich-editor.tsx");
  const load = between(editor, "listComments(note.source)", "setComments(");
  assert.match(load, /\.filter\(/, "listComments results must be filtered before they reach Comments");
  assert.match(editor, /isTableFormula|tableFormula/, "the filter must be a named, testable formula predicate");
});

test("R5-6: the create-notebook form uses notebook words only", () => {
  const welcome = source("welcome.tsx");
  assert.doesNotMatch(welcome, /Start with a folder for your Markdown files/, "no Markdown-files helper");
  assert.doesNotMatch(welcome, /The vault is kept in/, "no vault-storage sentence");
  assert.match(welcome, /t\("welcome\.createSubmit", "Create notebook"\)/, "plain Create notebook button");
  assert.doesNotMatch(welcome, /starter notes/, "no example files are offered");
});

test("R5-7: the New note Template dropdown shows plain names, not paths", () => {
  const templates = source("templates.tsx");
  assert.doesNotMatch(templates, /\{template\.path\}<\/option>/, "option text must not be the file path");
  assert.match(templates, /templateLabel\(/, "a label helper must produce the plain name");
});

test("R5-8 (superseded by the conventional-UI slice): one New menu, inline names", () => {
  const explorer = source("explorer.tsx");
  assert.doesNotMatch(explorer, /folder-new-here|New drawing here/, "no permanent per-folder row");
  assert.doesNotMatch(explorer, /explorer-new-folder/, "the Create in form is retired");
  assert.match(source("explorer-controls.tsx"), /data-explorer-new/, "one New control lives in the header");
  assert.match(explorer, /ExplorerInlineRow/, "folder creation and rename use the inline row");
  assert.match(source("context-menu-model.ts"), /t\("files\.newFolder", "New folder"\)/,
    "New folder stays reachable from the row and empty-area menus");
});

test("R5-9 (superseded): a daily note has one title; its own is hidden where it is only the date", () => {
  assert.doesNotMatch(source("workspace.css"), /\.daily-editor \.preview h1\.u-heading/, "a title the person wrote is not made small");
  assert.match(source("ui.css"), /\.day-title-said \{ display: none; \}/);
});

test("R5-10: the phone formatting bar fits or clearly affords more", () => {
  const css = source("workspace.css");
  const rule = between(css, ".phone-shell .format-bar {", "}");
  assert.doesNotMatch(rule, /overflow-x: auto/, "a bare clipped scroller has no cue");
  assert.match(rule, /flex-wrap: wrap/, "buttons wrap into view instead of being sliced");
});

test("R5-11: the phone Properties summary shows a chevron", () => {
  const css = source("workspace.css");
  assert.match(css, /\.phone-shell \.preview \.phone-properties > summary::after \{[^}]*content:/,
    "a visible marker must replace the marker flex suppresses");
  assert.match(css, /phone-properties\[open\] > summary::after/, "the marker must turn when opened");
});

test("R5-12: no Ctrl K hint on the phone search bar", () => {
  assert.match(source("hearth.tsx"), /\{!phone && <QuickSwitcher anchored[^>]*shortcutLabel=\{props\.shortcutLabel\}/,
    "the phone Hearth has no search bar of its own, so no desktop shortcut on one");
  assert.doesNotMatch(source("phone-search.tsx"), /shortcut/i);
});

test("R5-15: the Trash undo notice does not repeat Moved to trash", () => {
  const explorer = source("explorer.tsx");
  const notice = between(explorer, 'className="explorer-trash-notice"', "</p>");
  assert.doesNotMatch(notice.toLowerCase(), /moved to trash/, "the global status already says it once");
  assert.match(notice, /trash-undo/, "the Undo action stays");
  const copy = between(source("display-copy.ts"), "export function explorerDeleteNotice", "\n}");
  assert.doesNotMatch(copy.toLowerCase(), /moved to trash/, "the visible control text must not repeat the status");
});

test("R5-16: the recovery-kit form is one grouped, reachable set of boxes", () => {
  const sync = source("sync-setup.tsx");
  const form = between(sync, 'className="sync-setup restore-kit"', "sync.restore.submit");
  assert.match(form, /kit-group-title/, "the boxes are grouped under visible headings");
  assert.equal((form.match(/kit-group-title/g) ?? []).length, 2, "two groups: where to restore and the recovery kit");
  assert.ok(form.indexOf("sync.restore.address") < form.indexOf("sync.restore.words"),
    "the native field order that harnesses address is preserved");
  assert.doesNotMatch(form, /className="kit-words">\s*\{t\("sync\.restore\.words"/,
    "the Recovery words label must not inherit the four-column word grid");
  const css = source("ui.css");
  assert.match(css, /\.restore-kit \.kit-group-title \{[^}]*border-block-start:/, "a divider makes the group visible");
});

test("R6-2: a captured note has a recognisable name and a plain open prompt", () => {
  const bridge = source("artifact-bridge.ts");
  const capture = between(bridge, 'name === "capture-inbox"', "options.host.captureNote(");
  assert.match(capture, /captureTitle\(/, "the title is what the captured text says");
  assert.doesNotMatch(capture, /Capture \$\{createdAt/, "no timestamp-plus-random-id machine name");
  assert.doesNotMatch(capture, /randomToken\(\)/, "the file is told apart by its number, so the title stays as it was written");
  assert.match(bridge, /Allow this card to open the note you choose\?/, "plain open prompt");
  assert.doesNotMatch(bridge, /Allow this artifact to open “/, "no artifact wording and no long id in the note prompt");
});

test("R6-4: full-screen grid filter selects show their full labels", () => {
  // The filter is a form in the column's menu now, each field on its own line.
  assert.match(source("workspace.css"), /\.grid-column-filter \{ display: grid;/);
  assert.doesNotMatch(source("workspace.css"), /\.grid-column-filter select[^}]*max-width: 88px/, "the 88px cap is gone");
});

test("R7-1: the phone artifact-library sheet is tidy, content-sized and left-aligned", () => {
  const css = source("hearth-library.css");
  const phone = between(css, "@media (max-width: 820px)", "prefers-reduced-motion");
  assert.match(phone, /dialog\.hearth-library \{[^}]*height: auto/, "not a fixed full-height sheet");
  assert.match(phone, /\.hearth-library__tabs \{[^}]*justify-content: flex-start/, "tabs join the left grid");
  assert.match(phone, /\.hearth-library__tools button \{[^}]*flex: 1 1 0/, "equal tool buttons");
  assert.match(phone, /\.hearth-library__search \{[^}]*border-color:/, "calmer at-rest outline");
});

test("R7-2: the card actions menu is one of the app's menus: left-aligned, legible and with what deletes set apart", () => {
  const css = source("workspace.css");
  const row = css.slice(css.indexOf(":is(.app-context-menu button,"));
  assert.match(row.slice(0, row.indexOf("{")), /\.hearth-card-actions__menu button/);
  assert.match(row.slice(0, row.indexOf("\n}")), /justify-content: flex-start/, "rows line up on the left");
  assert.match(row, /\.danger \.icon \{ color: var\(--color-danger\)/, "its words and its icon are red");
  assert.match(row, /\+ \.danger::before \{[^}]*border-block-start: 1px solid var\(--color-border\)/, "a divider precedes the destructive row");
  const planned = between(source("hearth-library.css"), "\n.hearth-card-actions__planned {", "}");
  assert.match(planned, /color: var\(--text-secondary/, "the planned row is readable in dark");
});
