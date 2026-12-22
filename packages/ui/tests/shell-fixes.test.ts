import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");

test("compact is the default and stored spacing still takes precedence", () => {
  const settings = source("settings.tsx");
  assert.match(settings, /density: "compact", uiSize/);
  assert.match(settings, /\.\.\.base, \.\.\.preferences/);
});

test("one home choice drives every new tab, and the phone keeps its own", () => {
  const settings = source("settings.tsx");
  assert.equal((settings.match(/"Home page"/g) ?? []).length, 1);
  const editor = source("editor.tsx");
  assert.match(editor, /selectView\(\{ \.\.\.homeTab, id: /);
  assert.match(editor, /resolveHomeView\(mobile \? phoneHome : homePreference, hearthAvailable\)/);
});

test("the shell leaves base discovery to Objects and links", () => {
  assert.doesNotMatch(source("editor.tsx"), /<BasesNav\b/);
});

test("navigation walks the active tab and truncates its forward stack", async () => {
  const { navigateTab, historyTarget } = await import("../src/workspace-navigation.ts");
  const file = (path: string) => ({ id: `file:${path}`, path, label: path, icon: "file" as const });
  const a = file("A.md");
  const b = file("B.md");
  const c = file("C.md");
  const other = file("Already open.md");
  let workspace = { tabs: [a, other], active: a.id };
  workspace = navigateTab(workspace, b);
  assert.equal(historyTarget(workspace.tabs[0], -1)?.path, a.path);
  workspace = navigateTab(workspace, a, 0);
  assert.equal(historyTarget(workspace.tabs[0], 1)?.path, b.path);
  workspace = navigateTab(workspace, c);
  assert.equal(historyTarget(workspace.tabs[0], 1), undefined);
  workspace = navigateTab(workspace, other);
  assert.equal(historyTarget(workspace.tabs[0], -1)?.path, c.path);
  assert.equal(workspace.tabs[1], other);
});

test("the editable title commits on Enter or blur and cancels on Escape", () => {
  const editor = source("editor.tsx");
  assert.match(editor, /data-document-title/);
  assert.match(editor, /onBlur=\{commit\}/);
  assert.match(editor, /event.key === "Escape"/);
  assert.match(editor, /withDrawingSaved\(path,[\s\S]*?host\.moveNote!\(path, [^\n]*\.revision, target\)/);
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

test("desktop object-notebook harness retries WebKit's shader-cache cleanup", () => {
  const harness = readFileSync(new URL("../../../apps/desktop/src-tauri/tests/object-notebook.mjs", import.meta.url), "utf8");
  assert.match(harness, /rm\(workspace, \{[^}]*maxRetries: [1-9]/, "WebKit can still be writing its shader cache when the session closes");
});
