import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");

test("compact is the default and stored spacing still takes precedence", () => {
  const settings = source("settings.tsx");
  assert.match(settings, /density: "compact", uiSize/);
  assert.match(settings, /\.\.\.base, \.\.\.preferences/);
});

test("one home choice drives every new tab and the phone home", () => {
  const settings = source("settings.tsx");
  assert.equal((settings.match(/"Home page"/g) ?? []).length, 1);
  const editor = source("editor.tsx");
  assert.match(editor, /selectView\(\{ \.\.\.homeTab, id: /);
  assert.match(editor, /mobileHomeView=\{homeView\}/);
});

test("the shell leaves base discovery to Objects and links", () => {
  assert.doesNotMatch(source("editor.tsx"), /<BasesNav\b/);
});

test("navigation stores a history on the tab and commits the cursor only on open", () => {
  const tabs = source("workspace-tabs.tsx");
  assert.match(tabs, /export function historyTarget/);
  assert.match(tabs, /slice\(0, history.index \+ 1\)/);
  assert.match(source("editor.tsx"), /openPath\(target.path, undefined, index\)/);
});

test("the editable title commits on Enter or blur and cancels on Escape", () => {
  const editor = source("editor.tsx");
  assert.match(editor, /data-document-title/);
  assert.match(editor, /onBlur=\{commit\}/);
  assert.match(editor, /event.key === "Escape"/);
  assert.match(editor, /host.moveNote\(path, revision, target\)/);
});

test("welcome presents two choices without button hints", () => {
  const view = source("welcome.tsx");
  assert.equal((view.match(/<WelcomeChoice\b/g) ?? []).length, 2);
  assert.doesNotMatch(view, /welcome-hint|welcome.slogan|WELCOME_COPY.footer/);
});

test("dropdown options and popovers use the active theme surface", () => {
  assert.match(source("ui.css"), /:is\(select option, select optgroup, \[popover\], \[role="menu"\], \[role="listbox"\]\)/);
});

test("in-progress checkboxes are mixed and board cards have no status switcher", () => {
  const view = source("tasks-view.tsx");
  assert.match(view, /aria-checked=\{kind === "progress" \? "mixed"/);
  assert.match(view, /onStatus=\{mode === "matrix" \?/);
  assert.match(source("ui.css"), /\.tcheck\.progress::after/);
});

test("PDF and audio share the in-app attachment renderer", () => {
  const attachment = source("attachments.tsx");
  assert.match(attachment, /lazy\(\(\) => import\("\.\/pdf-view"\)\)/);
  assert.match(attachment, /<audio controls/);
  assert.equal((source("editor.tsx").match(/<MediaAttachment\b/g) ?? []).length, 2);
});
