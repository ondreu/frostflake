import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");

test("compact is the default and stored spacing still takes precedence", () => {
  const settings = source("settings-store.ts");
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

test("welcome presents seven other ways in without button hints: a new notebook, a folder, a synced one, a private session, an import, a backup and Snowbox", () => {
  const view = source("welcome.tsx");
  assert.equal((view.match(/<WelcomeChoice\b/g) ?? []).length, 7);
  assert.doesNotMatch(view, /welcome-hint|welcome.slogan|WELCOME_COPY.footer/);
});

test("dropdown options and popovers use the active theme surface", () => {
  assert.match(source("ui.css"), /:is\(select option, select optgroup, \[popover\], \[role="menu"\], \[role="listbox"\]\)/);
});

test("in-progress checkboxes are mixed and drawn half full", () => {
  const view = source("task-parts.tsx");
  assert.match(view, /aria-checked=\{kind === "progress" \? "mixed"/);
  assert.match(source("tasks.css"), /\.tcheck\.progress \{[^}]*50%, transparent 50%/);
});

test("a picture, a PDF, a sound and a video open inside the app, as a file and in a File object", () => {
  const attachment = source("attachments.tsx");
  // One player for a note, a canvas card and a file's own tab.
  assert.match(attachment, /<MediaPage \{\.\.\.props\}/);
  assert.doesNotMatch(attachment, /<(audio|video)\b/);
  const player = source("sound-embed.tsx");
  assert.equal((player.match(/= usePlayer\(/g) ?? []).length, 2);
  assert.equal((player.match(/<(audio|video)\b/g) ?? []).length, 2);
  assert.match(source("file-tab.tsx"), /lazy\(\(\) => import\("\.\/pdf-page"\)\)/);
  assert.equal((source("editor.tsx").match(/<MediaAttachment\b/g) ?? []).length, 2);
  assert.equal((source("editor.tsx").match(/<File(?:Page|Preview)\b/g) ?? []).length, 2);
});

test("desktop object-notebook harness retries WebKit's shader-cache cleanup", () => {
  const harness = readFileSync(new URL("../../../apps/desktop/src-tauri/tests/object-notebook.mjs", import.meta.url), "utf8");
  assert.match(harness, /rm\(workspace, \{[^}]*maxRetries: [1-9]/, "WebKit can still be writing its shader cache when the session closes");
});

test("a list of files is a place Back returns to", async () => {
  const { navigateTab, historyTarget } = await import("../src/workspace-navigation.ts");
  const file = (path: string) => ({ id: `file:${path}`, path, label: path, icon: "file" as const });
  const list = (files: "canvases" | "tables") => ({ id: `files:${files}`, files, label: files, icon: "table" as const });
  const inbox = { id: "inbox", label: "Inbox", icon: "inbox" as const };
  let workspace = navigateTab({ tabs: [inbox, file("A.md")], active: "file:A.md" }, list("canvases"));
  assert.deepEqual(workspace.tabs.map((tab) => tab.id), ["inbox", "files:canvases"], "the list opens in the tab, not in the Inbox beside it");
  workspace = navigateTab(workspace, file("Map.canvas"));
  assert.equal(historyTarget(workspace.tabs[1], -1)?.files, "canvases");
  workspace = navigateTab(workspace, historyTarget(workspace.tabs[1], -1)!, 1);
  assert.equal(workspace.tabs[1].files, "canvases");
  assert.equal(historyTarget(workspace.tabs[1], -1)?.path, "A.md");
  // One list after another: each is its own step.
  workspace = navigateTab(workspace, list("tables"));
  assert.equal(historyTarget(workspace.tabs[1], -1)?.files, "canvases");
  // The same list again, in another view, is no new step.
  workspace = navigateTab(workspace, { ...list("tables"), baseView: 1 });
  assert.equal(historyTarget(workspace.tabs[1], -1)?.files, "canvases");
  assert.equal(workspace.tabs[1].baseView, 1);
  // From a start page with no place of its own, an open list is shown instead of opened twice.
  assert.equal(navigateTab({ tabs: [inbox, list("tables")], active: "inbox" }, list("tables")).active, "files:tables");
});
