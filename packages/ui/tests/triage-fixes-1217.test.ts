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
  assert.match(welcome, /starter notes for your notebook/, "plain starter-content label");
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

test("R5-9: the phone Daily note has one big title and one quiet date", () => {
  const css = source("workspace.css");
  assert.match(css, /\.phone-shell \.daily-editor \.preview h1\.u-heading \{[^}]*font-size: var\(--type-ui\)/,
    "the raw ISO H1 must be quiet on the phone");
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

test("R5-13: the Hearth Notes card has one Notes heading", () => {
  const templates = source("hearth-templates.ts");
  assert.match(templates, /<label for="source">Show<\/label>/, "the select label must not repeat the card title");
  assert.match(templates, /notesSource\.replace\(/, "the override must be applied to the imported template source");
});

test("R5-14: the seven habit day chips form one balanced row", () => {
  const habit = source("hearth-habit-template.ts");
  assert.match(habit, /grid-template-columns: repeat\(7, minmax\(0, 1fr\)\)/, "seven equal columns, no orphan chip");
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
  const capture = between(bridge, 'name === "capture-inbox"', "options.host.planPropertyEdit(initial.source");
  assert.match(capture, /captureTitle\(/, "the title is derived from the captured text and a friendly date");
  assert.doesNotMatch(capture, /Capture \$\{createdAt/, "no timestamp-plus-random-id machine name");
  assert.match(capture, /randomToken\(\)/, "repeat captures get a distinct suffix, not a clashing path");
  assert.match(bridge, /Allow this card to open the note it just saved\?/, "plain open prompt");
  assert.doesNotMatch(bridge, /Allow this artifact to open “/, "no artifact wording and no long id in the note prompt");
});

test("R6-3: Quick capture waits for allowance and reports denial clearly", () => {
  const templates = source("hearth-templates.ts");
  assert.match(templates, /Waiting for you to allow this…/, "no Saving… while the prompt is open");
  assert.match(templates, /Not allowed — nothing was saved\./, "Cancel keeps the text and says it plainly");
  assert.doesNotMatch(templates, /: fail\(status, error\)/, "fail() returns undefined; it must not be assigned to textContent");
});

test("R6-4: full-screen grid filter selects show their full labels", () => {
  const css = source("workspace.css");
  const rule = between(css, ".grid-filter select {", "}");
  assert.match(rule, /min-width: 1[0-9]{2}px/, "wider than the old 88px clipping box");
  assert.doesNotMatch(rule, /max-width: 88px/, "the 88px cap is gone");
});

test("R7-1: the phone artifact-library sheet is tidy, content-sized and left-aligned", () => {
  const css = source("hearth-library.css");
  const phone = between(css, "@media (max-width: 680px)", "prefers-reduced-motion");
  assert.match(phone, /dialog\.hearth-library \{[^}]*height: auto/, "not a fixed full-height sheet");
  assert.match(phone, /\.hearth-library__tabs \{[^}]*justify-content: flex-start/, "tabs join the left grid");
  assert.match(phone, /\.hearth-library__tools button \{[^}]*flex: 1 1 0/, "equal tool buttons");
  assert.match(phone, /\.hearth-library__search \{[^}]*border-color:/, "calmer at-rest outline");
});

test("R7-2: the card actions menu is left-aligned, legible and separated", () => {
  const css = source("hearth-library.css");
  const rule = between(css, ".hearth-card-actions__menu button,", "}");
  assert.match(rule, /justify-content: flex-start/, "rows line up on the left");
  const planned = between(css, "\n.hearth-card-actions__planned {", "}");
  assert.match(planned, /color: var\(--text-secondary/, "the planned row is readable in dark");
  const danger = between(css, ".hearth-card-actions__danger {", "}");
  assert.match(danger, /border-top:/, "a divider precedes the destructive row");
});
