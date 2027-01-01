#!/usr/bin/env node
// Drives the native desktop window through tauri-driver and WebKitWebDriver on
// Linux, against a synthetic vault shared with pkm-mcp and test recovery.
//
// Example, from the repository root, inside a disposable graphical session:
//   npm --prefix apps/desktop run build
//   cargo build --locked --features custom-protocol --manifest-path apps/desktop/src-tauri/Cargo.toml
//   cargo build --locked -p pkm-mcp
//   tauri-driver &   # listens on 127.0.0.1:4444
//   node scripts/desktop_window.mjs apps/desktop/src-tauri/target/debug/pkm-desktop target/debug/pkm-mcp
import { ARRIVE } from "./desktop_still.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { waitForSavedDraft } from "./draft_restart_wait.mjs";
import { openSwitcher, reloadDocument } from "./desktop_goto.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [desktopBinary, mcpBinary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary && mcpBinary, "usage: desktop_window.mjs PKM_DESKTOP PKM_MCP");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
// The inbox captures belong to the web Inbox check, the tasks note is written
// into the vault only for the tasks step below, and the object type with its
// template belongs to the Objects check below (which starts without types.json
// and adds the type through Settings); this window check keeps its four notes
// and the three Markdown drawings (the drawing check below opens Pump).
const TEMPLATE = "Templates/Person.md";
const INBOX_CAPTURES = new Set(["Inbox/Agent capture one.md", "Inbox/Agent capture two.md",
  "Inbox/Mobile capture.md", "Inbox/Already handled.md", "Tasks fixture.md", TEMPLATE]);
// The empty-note step below (in the LAST window's vault) opens this file:
// written before that app starts, so the switcher lists it.
const EMPTY_DESKTOP = "Data/Empty desktop.md";
// TYP-01: fast short bursts separated by Enter, checked after autosaves and a
// window restart. Written before the app starts so the switcher lists it.
const BURST_DESKTOP = "Data/Typing burst.md";
// The visual Mermaid editor scenario opens this note in the same writable window.
const MERMAID_DESKTOP = "Data/Visual mermaid.md";
const MERMAID_SOURCE = "# Flow\n\n```mermaid\nflowchart LR\n  A[Order] --> B([Ship])\n```\n";
const personTemplate = JSON.parse(await readFile(join(root, "scripts/fixtures/web_fixture.json"), "utf8")).files[TEMPLATE];
const fixture = Object.fromEntries(Object.entries(
  JSON.parse(await readFile(join(root, "scripts/fixtures/web_fixture.json"), "utf8")).files)
  .filter(([path]) => !INBOX_CAPTURES.has(path)));
const DAILY = "Daily/2026-12-05.md";
const DESKTOP_QUERY = "Queries/Desktop query.md";
const DESKTOP_TASKS = "Queries/Desktop tasks.md";
const DESKTOP_QUERY_SOURCE = "```tasks\nnot done\npath includes Desktop tasks\n```\n";
const DESKTOP_TASKS_SOURCE = "- [ ] Desktop query task [due:: 2026-12-11] [repeat:: every week] #task\n- [ ] Other desktop task #task\n";
const ARCHIVED = "Archive/Old survey.md";
const SOURCES = "Research/Café sources.md";
const RENAMED = "Research/Survey sources.md";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const encode = (text) => Buffer.from(text, "utf8");
// The planner advances a weekly due to the first occurrence strictly after
// today. Derive the expected spawn from the browser's local date (the app
// resolves its own local date) so this fixture holds on any calendar day.
const nextWeeklyDue = (due, todayIso) => {
  const dayMs = 24 * 60 * 60 * 1000;
  let next = Date.parse(`${due}T00:00:00Z`);
  const today = Date.parse(`${todayIso}T00:00:00Z`);
  while (next <= today) next += 7 * dayMs;
  return new Date(next).toISOString().slice(0, 10);
};
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const SHIFT = "";

async function webdriver(method, path, body) {
  const response = await fetch(`${driver}${path}`, {
    method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`);
  return value;
}

/** Keeps the last changes of focus and the menus and fields taken off the page, to be told when a step fails. */
const TRACE = `if (!window.__trace) {
  const log = window.__trace = [];
  const name = (node) => !node?.tagName ? '-' : node.tagName.toLowerCase() + '.' + String(node.getAttribute('class') ?? '').slice(0, 40)
    + (node.getAttribute('aria-label') ? '[' + node.getAttribute('aria-label').slice(0, 30) + ']' : '');
  const note = (text) => { log.push(Math.round(performance.now()) + ' ' + text); if (log.length > 40) log.shift(); };
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (...options) {
    note('focus() ' + name(this) + ' by ' + String(new Error().stack ?? '').split('\\n').slice(1, 5).map((line) => line.replace(/@.*\\//, '@')).join(' < '));
    return focus.apply(this, options);
  };
  document.addEventListener('focusout', (event) => note('focus left ' + name(event.target) + ' for ' + name(event.relatedTarget)), true);
  window.addEventListener('blur', () => note('window blur'));
  window.addEventListener('focus', (event) => { if (event.target === window) note('window focus'); });
  const parts = '.editor-options, .grid-cell-input, [role=grid], dialog';
  new MutationObserver((changes) => { for (const change of changes) {
    for (const node of change.removedNodes) if (node.matches?.(parts) || node.querySelector?.(parts)) note('removed ' + name(node));
    if (change.type === 'attributes') note((change.target.open ? 'opened ' : 'closed ') + name(change.target));
  } }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });
}`;

class Window {
  constructor(id) {
    this.id = id;
  }
  call(method, path, body) {
    return webdriver(method, `/session/${this.id}${path}`, body);
  }
  async find(using, value) {
    const found = await this.call("POST", "/element", { using, value });
    if (!found?.[ELEMENT]) throw new Error(`Unexpected element for ${value}: ${JSON.stringify(found)}`);
    return found[ELEMENT];
  }
  css(selector) {
    return this.find("css selector", selector);
  }
  button(text) {
    return this.find("xpath", `//button[normalize-space()='${text}']`);
  }
  run(script, ...args) {
    return this.call("POST", "/execute/sync", { script, args });
  }
  /** The error of a failed step, with what happened in the window before it. */
  async told(error) {
    const trace = await this.run("return (window.__trace ?? []).slice(-25).concat('focus is on ' + document.activeElement?.outerHTML.slice(0, 160))").catch(() => []);
    return new Error(`${error.message}\n  before it:\n    ${trace.join("\n    ")}`);
  }
  /** Calls a Tauri command the way the app does: `{ok}` or `{error}`. */
  invoke(command, args = {}) {
    return this.call("POST", "/execute/async", {
      script: `const done = arguments[arguments.length - 1];
        window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1])
          .then((ok) => done({ ok }), (error) => done({ error }));`,
      args: [command, args],
    });
  }
  async click(element) {
    // WebKitWebDriver does not scroll nested scroll areas (the context panel)
    // before its interactability check, so bring the element into view first.
    await this.call("POST", "/execute/sync", {
      script: `${ARRIVE} arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' });`,
      args: [{ [ELEMENT]: element }],
    });
    try { await this.call("POST", `/element/${element}/click`, {}); } catch (error) { throw await this.told(error); }
  }
  async type(element, text) {
    try { await this.call("POST", `/element/${element}/value`, { text }); } catch (error) { throw await this.told(error); }
  }
  async clear(element) {
    await this.call("POST", `/element/${element}/clear`, {});
  }
  /** Opens a file through the quick switcher (the exact path ranks first). */
  async goTo(path) {
    // React attaches the shortcut listener on window in an effect after the
    // first paint; the button can exist before that. Retry until the dialog
    // is really open instead of dispatching once into a not-yet-ready page.
    await openSwitcher(this);
    await this.run(TRACE);
    await this.type(await this.css("dialog.switcher input[aria-label='Find a note']"), `${path}\uE007`);
    // Enter opens what the search answers; until then the dialog stays.
    await this.until("return !document.querySelector('dialog.switcher[open]')");
  }
  async until(script, ...args) {
    for (let attempt = 0; attempt < 100; attempt++) {
      // A click can reload the page while we poll; those errors mean "not yet".
      let value;
      try { value = await this.run(script, ...args); } catch (error) {
        if (!/no such frame|before the unload event|stale element/.test(String(error))) throw error;
      }
      if (value) return value;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw await this.told(new Error(`Timed out waiting for ${script}`));
  }
  status() {
    return this.run("return document.querySelector('p.status').textContent");
  }
}

class Mcp {
  constructor(vault, state) {
    this.process = spawn(mcpBinary, [vault, "--allow-write"], {
      stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, PKM_TEST_RECOVERY_STATE: state, XDG_DATA_HOME: join(workspace, "agent-data") },
    });
    this.lines = createInterface({ input: this.process.stdout })[Symbol.asyncIterator]();
    this.nextId = 1;
  }
  send(message) {
    this.process.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }
  async call(method, params) {
    const id = this.nextId++;
    this.send({ id, method, params });
    const response = JSON.parse((await this.lines.next()).value);
    assert.ok(response.result, JSON.stringify(response));
    return response.result;
  }
  async init() {
    await this.call("initialize", {
      protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "desktop-window", version: "0.1.0" },
    });
    this.send({ method: "notifications/initialized" });
    return this;
  }
  async tool(name, args) {
    return (await this.call("tools/call", { name, arguments: args })).structuredContent;
  }
  async close() {
    this.process.stdin.end();
    await new Promise((done) => this.process.on("exit", done));
  }
}

async function files(directory) {
  const result = {};
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    // An MCP client is on the list of agents, and its card says when it was here.
    if (entry.isFile() && !entry.parentPath.endsWith("/.frostflake/agents")) {
      const path = join(entry.parentPath, entry.name);
      result[relative(directory, path)] = sha256(await readFile(path));
    }
  }
  return result;
}

const ESCAPE = "\uE00C";

/** Shows the source view: the raw Markdown, directly editable (user decision, December 20, 2026). */
async function sourceView(window) {
  await window.click(await window.css(".editor-options summary"));
  await window.click(await window.find("xpath", "//div[@aria-label='View']/button[normalize-space()='Source']"));
  await window.until("return document.querySelector('.editor textarea.source-input:not([readonly])') !== null");
}

/** Shows the live preview (the mirror of sourceView above). */
async function previewView(window) {
  await window.run(`
    const toggle = [...document.querySelectorAll('[aria-label="View"] button')]
      .find((button) => button.textContent.trim() === 'Preview');
    if (toggle && toggle.getAttribute('aria-pressed') !== 'true') toggle.click();
    return true`);
  await window.until("return document.querySelector('.preview .ProseMirror') !== null");
}

/** Selects text in the Source field (or puts the caret at its start), ready for typing over it. */
async function select(window, text, length = text.length) {
  const field = await window.css(".editor textarea.source-input");
  await window.run(`
    const field = arguments[0];
    const start = field.value.indexOf(arguments[1]);
    if (start < 0) throw new Error("Missing " + arguments[1]);
    field.focus();
    field.setSelectionRange(start, start + arguments[2]);
  `, { [ELEMENT]: field }, text, length);
  await window.type(field, SHIFT);
  return field;
}

/** Leaves the Source field (it saves on blur) and waits until it is clean or failed. */
async function save(window) {
  await window.run("document.querySelector('.editor textarea.source-input').blur(); return true");
  return window.until(`
    const state = document.querySelector('.editor textarea.source-input')?.dataset.state;
    return (state === 'clean' || state === 'error') && document.querySelector('p.status').textContent;
  `);
}

/** Waits until the note in the vault folder has exactly these characters. */
async function fileHolds(text) {
  const wanted = encode(text);
  for (let attempt = 0; attempt < 100 && !(await readFile(join(vault, DAILY))).equals(wanted); attempt += 1) {
    await new Promise((done) => setTimeout(done, 50));
  }
  assert.deepEqual(await readFile(join(vault, DAILY)), wanted);
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-window-"));
const vault = join(workspace, "vault");
const state = join(workspace, "recovery");
let session;
try {
  for (const [path, text] of Object.entries(fixture)) {
    await mkdir(dirname(join(vault, path)), { recursive: true });
    await writeFile(join(vault, path), encode(text));
  }

  await mkdir(state, { mode: 0o700 });
  await chmod(state, 0o700);
  const wrapper = join(workspace, "pkm-desktop-test");
  await writeFile(wrapper, `#!/bin/sh\nexport PKM_TEST_RECOVERY_STATE='${state}'\nexec '${desktopBinary}' '${vault}' --allow-write\n`);
  await chmod(wrapper, 0o755);
  const original = await files(vault);

  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  const window = new Window(session);
  await window.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
  // The citation search moved into Deep search. Batch and recovery stay in a note's context.
  await window.click(await window.css(".deep-open"));
  await window.click(await window.css(".search-extra summary"));
  await window.until("return document.querySelector('.search-extra[open] input') !== null");
  await window.until("return document.body.innerText.toLowerCase().includes('search the vault')");
  await window.goTo(DAILY);
  await window.until("return document.querySelector('.doc .note-header')?.dataset.path === arguments[0]", DAILY);
  // The context panel is the note's: backlinks, links, similar notes and comments.
  // Batch and recovery are no longer permanent panels there.
  await window.until("return document.querySelector('.ctx .ctx-section') !== null");

  // Conventions: the shared read-only detection reports an Obsidian config the
  // fixture does not have by default. The call writes nothing; after removing
  // the extra config every vault byte must still match the original snapshot.
  const dailyConfig = join(vault, ".obsidian", "daily-notes.json");
  await mkdir(dirname(dailyConfig), { recursive: true });
  await writeFile(dailyConfig, encode('{"folder":"Daily","format":"YYYY-MM-DD"}\n'));
  const { ok: conventions, error: conventionsError } = await window.invoke("detect_conventions");
  assert.equal(conventionsError, undefined, JSON.stringify(conventionsError));
  assert.equal(conventions.daily.folder, "Daily");
  assert.equal(conventions.daily.confidence, "configured");
  assert.equal(conventions.daily.date_format, "YYYY-MM-DD");
  assert.ok(conventions.tasks.checkboxes > 0, "task counts come from the sampled notes");
  assert.ok(conventions.read_files.includes(".obsidian/daily-notes.json"));
  assert.ok(conventions.read_files.includes("Daily/2026-12-05.md"));
  await rm(dailyConfig);
  assert.deepEqual(await files(vault), original, "convention detection must not write to the vault");

  // The explorer mode is kept in the app's storage between runs (the Objects
  // check below leaves Objects); start on Files whatever an earlier run chose.
  await window.click(await window.find("xpath", "//div[@aria-label='Explorer mode']/button[normalize-space()='Files']"));
  // The file explorer lists the vault's folders from the core's listing.
  await window.until(`return [...document.querySelectorAll('nav[aria-label="Files"] button')]
    .some((button) => button.title === 'Daily' && button.getAttribute('aria-expanded') !== null)`);

  const chrome = await window.run(`return [...document.querySelectorAll('.native-titlebar button')]
    .map((button) => button.getAttribute('aria-label'))`);
  assert.deepEqual(chrome, ["Minimize window", "Maximize or restore window", "Close window"]);
  await window.goTo(DAILY);
  await window.until("return document.querySelector('.doc .note-header')?.dataset.path === arguments[0]", DAILY);
  await window.run(`const folder = document.querySelector('nav[aria-label="Files"] button[title="Research"]');
    if (folder.getAttribute('aria-expanded') === 'false') folder.click()`);
  await window.until("return [...document.querySelectorAll('nav[aria-label=Files] button')].some((button) => button.title === arguments[0])", SOURCES);
  await window.run(`const row = [...document.querySelectorAll('nav[aria-label=Files] button')].find((button) => button.title === arguments[0]);
    row.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));`, SOURCES);
  // Ctrl+click selects and opens nothing; Ctrl+Enter opens the note beside.
  await window.until("return [...document.querySelectorAll('nav[aria-label=Files] button[data-picked]')].some((button) => button.title === arguments[0])", SOURCES);
  assert.equal(await window.run("return !!document.querySelector('.beside-editor')"), false);
  await window.run(`const row = [...document.querySelectorAll('nav[aria-label=Files] button')].find((button) => button.title === arguments[0]);
    row.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    row.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter', ctrlKey: true }));`, SOURCES);
  await window.until("return document.querySelector('.beside-editor h3')?.title === arguments[0] && !!document.querySelector('.beside-editor .preview')", SOURCES);
  assert.equal(await window.run("return document.querySelector('.doc .note-header')?.dataset.path"), DAILY);
  await window.click(await window.css(".beside-head button[aria-label='Close second editor']"));
  await window.until("return !document.querySelector('.beside-editor')");
  assert.deepEqual(await files(vault), original, "opening a second editor must preserve the vault bytes");

  // Safety net: two writes through the core leave local snapshots outside
  // the vault. The bytes return to the original, so the byte snapshot below
  // still holds; the history is additive and survives the round trip. The
  // second one follows at once, and is a version because it takes out a
  // sentence that no version holds yet.
  const sentence = "A sentence that goes again.\n";
  const dailySnap = await window.invoke("read_note", { path: DAILY });
  assert.equal(dailySnap.error, undefined, JSON.stringify(dailySnap.error));
  const source = dailySnap.ok.source;
  const end = Buffer.byteLength(source, "utf8");
  const added = await window.invoke("edit_note", {
    path: DAILY, revision: dailySnap.ok.revision,
    patches: [{ startByte: end, endByte: end, replacement: sentence }],
  });
  assert.equal(added.error, undefined, JSON.stringify(added.error));
  const last = Buffer.byteLength(added.ok.source, "utf8");
  const removed = await window.invoke("edit_note", {
    path: DAILY, revision: added.ok.revision,
    patches: [{ startByte: last - sentence.length, endByte: last, replacement: "" }],
  });
  assert.equal(removed.error, undefined, JSON.stringify(removed.error));
  // The first edit wrote the day into the daily note, and that stays; from here on it is part of it.
  fixture[DAILY] = fixture[DAILY].replace("\r\n---\r\n", "\r\ndate: 2026-12-05\r\n---\r\n");
  original[DAILY] = sha256(encode(fixture[DAILY]));
  assert.deepEqual(await files(vault), original, "safety-net history writes leave the bytes intact");
  const localRows = await window.invoke("note_local_versions", { path: DAILY });
  assert.equal(localRows.error, undefined, JSON.stringify(localRows.error));
  assert.ok(localRows.ok.length >= 2, "the desktop host keeps local versions: " + JSON.stringify(localRows));

  // The note's More menu opens one timeline. Local snapshots and sync
  // versions are merged there, and the selected local version has a preview.
  await window.goTo(DAILY);
  await window.until("return document.querySelector('.doc .note-header')?.dataset.path === arguments[0]", DAILY);
  // The note was open, so its path says nothing about the second opening. When
  // that one ends it takes the focus, and a menu opened before it closes.
  await window.until("return document.querySelector('.reload-action')?.disabled === false");
  try {
    await window.click(await window.css("[aria-label='View options']"));
    await window.until("return !!document.querySelector('.editor-options[open]')");
    await window.click(await window.find("xpath", "//button[normalize-space()='Version history']"));
    await window.until("return !!document.querySelector('[role=dialog][aria-label=\"Version history\"] [data-version-source=\"local\"]')");
  } catch (error) {
    throw new Error(`${error.message}; on the screen: ${JSON.stringify(await window.run(`return {
      menu: !!document.querySelector('.editor-options[open]'), focus: document.activeElement?.outerHTML.slice(0, 200),
      dialogs: [...document.querySelectorAll('dialog[open]')].map((dialog) => dialog.innerText.slice(0, 200)),
      status: document.querySelector('p.status')?.textContent }`))}`);
  }
  const localVersions = await window.run(
    "return document.querySelectorAll('[role=dialog][aria-label=\"Version history\"] [data-version-source=\"local\"]').length");
  assert.ok(localVersions > 0, "local snapshots appear in the shared timeline");
  await window.click(await window.css('[role=dialog][aria-label="Version history"] [data-version-source="local"]'));
  await window.until("return document.querySelector('[role=dialog][aria-label=\"Version history\"] .history-preview .preview') !== null");
  await window.type(await window.css('[role=dialog][aria-label="Version history"]'), ESCAPE);
  await window.until("return document.querySelector('[role=dialog][aria-label=\"Version history\"]') === null");

  // Bases: the automatic view, evaluated by the core's ask_base command,
  // lists every note; reading it writes nothing.
  await openSwitcher(window);
  await window.type(await window.css("dialog.switcher input[aria-label='Find a note']"), "/open all notes view");
  await window.click(await window.find("xpath", "//dialog[@aria-label='Go to file']//*[@role='option'][.//span[normalize-space()='Open all notes view']]"));
  // The window's vault: the four notes, and the three Markdown drawings (Pump, Agent, Drawing embeds).
  await window.until("return document.querySelectorAll('table.bv-table tbody tr[data-path]').length === 7");
  assert.deepEqual(await window.run("return [...document.querySelectorAll('table.bv-table tbody tr[data-path]')].map((row) => row.dataset.path)"),
    [DAILY, "Drawings/Agent.excalidraw.md", "Research/Café sources.md", "Inbox/Decomposed accents.md",
      "Drawings/Drawing embeds.md", "Archive/Old survey.md", "Drawings/Pump.excalidraw.md"]);
  const { ok: saved } = await window.invoke("ask_base", { question: { base: null, source: null, thisPath: null, ask: { rows: 10 }, nowMs: Date.now(), utcOffsetMinutes: 0, changed: null, id: "check" } });
  assert.equal(saved.total, 7);
  assert.deepEqual(saved.columns.map((column) => column.name), ["Name", "tags", "aliases", "excalidraw-plugin", "date", "status", "updated"]);
  assert.deepEqual(await files(vault), original);

  // A CSV file opens as a grid (the core's sheet_grid command); a cell edit
  // through the keyboard is one patch (plan_cell_edit), every other byte kept.
  const sheetPath = "Data/Parts.csv";
  const sheetText = "\ufeffItem;Qty;Note\r\nValve;2;\"Use \"\"new\"\" seals\"\r\nPump;1;\r\n";
  await mkdir(join(vault, "Data"));
  await writeFile(join(vault, sheetPath), encode(sheetText));
  await window.goTo(sheetPath);
  await window.until("return document.querySelector('[role=grid][aria-label=Sheet]') !== null");
  assert.equal(await window.run("return document.querySelector('[data-row=\"1\"][data-column=\"2\"]').textContent"), 'Use "new" seals');
  const target = await window.css('[data-row="2"][data-column="2"]');
  await window.click(target);
  await window.type(target, "\uE032");
  const field = await window.css("[data-grid-cell='C3'] input, [data-grid-cell='C3'] textarea");
  await window.type(field, "Spare; check\uE007");
  await window.until("return document.querySelector('p.status').textContent === 'Saved.'");
  assert.equal(await readFile(join(vault, sheetPath), "utf8"), sheetText.replace("Pump;1;\r\n", "Pump;1;\"Spare; check\"\r\n"));
  // CSV tables through the desktop host commands: a fenced block is read as
  // a grid, a formula edit is one revision-checked byte patch, and both
  // conversion choices write the expected file bytes.
  {
    const blockPath = "Data/CSV block.md";
    const blockSource = "# Parts\n\n```csv\nname,qty\nPump,2\n```\n\nEnd.\n";
    await writeFile(join(vault, blockPath), encode(blockSource));
    const readBlock = await window.invoke("read_note", { path: blockPath });
    const block = JSON.parse((await window.invoke("csv_block", {
      source: readBlock.ok.source, index: 0,
    })).ok);
    assert.deepEqual(block.grid.rows, [["name", "qty"], ["Pump", "2"]], JSON.stringify(block));
    const patch = JSON.parse((await window.invoke("plan_csv_block_edit", {
      source: readBlock.ok.source,
      request: JSON.stringify({ index: 0, edit: { op: "set_cell", row: 1, column: 1, value: "=2*3" } }),
    })).ok);
    const saved = await window.invoke("edit_note", {
      path: blockPath, revision: readBlock.ok.revision,
      patches: [{ startByte: patch.start_byte, endByte: patch.end_byte, replacement: patch.replacement }],
    });
    assert.equal(saved.error, undefined, JSON.stringify(saved));
    const after = await readFile(join(vault, blockPath), "utf8");
    assert.equal(after, blockSource.replace("Pump,2", "Pump,=2*3"), after);
    const shown = JSON.parse((await window.invoke("csv_block", { source: after, index: 0 })).ok);
    assert.equal(shown.values[1][1], "6", "the formula value is shown, not written");

    const tableSource = "| Name | Qty |\n| --- | --- |\n| Pump | 6 |\n";
    const tablePath = "Data/CSV convert block.md";
    await writeFile(join(vault, tablePath), encode(tableSource));
    const tableSnap = await window.invoke("read_note", { path: tablePath });
    const wrapped = JSON.parse((await window.invoke("table_to_csv_block", {
      source: tableSnap.ok.source, start: 0, end: tableSource.length, info: "csv",
    })).ok);
    await window.invoke("edit_note", {
      path: tablePath, revision: tableSnap.ok.revision,
      patches: [{ startByte: wrapped.start_byte, endByte: wrapped.end_byte, replacement: wrapped.replacement }],
    });
    assert.equal(await readFile(join(vault, tablePath), "utf8"), "```csv\nName,Qty\nPump,6\n```\n");

    // The file choice writes into the attachments folder and embeds the CSV.
    const fileNote = "Data/CSV convert file.md";
    await writeFile(join(vault, fileNote), encode(tableSource));
    const fileSnap = await window.invoke("read_note", { path: fileNote });
    const imported = await window.invoke("import_attachment", {
      request: { name: "CSV convert file.csv", bytesBase64: Buffer.from("Name,Qty\nPump,6", "utf8").toString("base64") },
    });
    assert.equal(imported.error, undefined, JSON.stringify(imported));
    assert.equal(imported.ok.path, "Attachments/CSV convert file.csv");
    await window.invoke("edit_note", {
      path: fileNote, revision: fileSnap.ok.revision,
      patches: [{ startByte: 0, endByte: tableSource.length, replacement: "![[CSV convert file.csv]]\n" }],
    });
    assert.match(await readFile(join(vault, fileNote), "utf8"), /!\[\[CSV convert file\.csv\]\]/);
    assert.equal(await readFile(join(vault, imported.ok.path), "utf8"), "Name,Qty\nPump,6");

    // A CSV attachment embed reads back as the same grid.
    const embeddedNote = "Data/CSV embedded.md";
    await writeFile(join(vault, embeddedNote), encode("See:\n\n![[Parts data.csv]]\n"));
    await writeFile(join(vault, "Attachments/Parts data.csv"), encode("Qty,Total\n2,=A2*3\n"));
    const embeddedSnap = await window.invoke("read_note", { path: "Attachments/Parts data.csv" });
    const fileGrid = JSON.parse((await window.invoke("csv_to_markdown_table", {
      csv: embeddedSnap.ok.source, delimiter: null,
    })).ok);
    assert.match(fileGrid.markdown, /\| 6 \|/, JSON.stringify(fileGrid));

    for (const path of [blockPath, tablePath, fileNote, embeddedNote,
      "Attachments/CSV convert file.csv", "Attachments/Parts data.csv"]) {
      await rm(join(vault, path), { force: true });
    }
  }

  // Read-only tasks: the vault is external and must not be writable; the Tasks
  // view still lists the fixture's #task lines (whole-vault scan, not just the
  // daily folder or the open note).
  {
    // Written as an external change, so the base grid above keeps its seven
    // notes; removed again at the end of the step.
    const tasksNote = JSON.parse(await readFile(join(root, "scripts/fixtures/web_fixture.json"), "utf8")).files["Tasks fixture.md"];
    await writeFile(join(vault, "Tasks fixture.md"), encode(tasksNote));
    const cmd = await window.invoke("list_tasks", { globalFilter: "#task" });
    assert.equal(cmd.error, undefined, JSON.stringify(cmd.error));
    const list = cmd.ok;
    const paths = list.map((task) => task.path);
    const texts = list.map((task) => task.text);
    assert.ok(paths.includes("Tasks fixture.md"), `read-only list_tasks: ${JSON.stringify(list)}`);
    assert.ok(texts.includes("Call Ada"), `read-only list_tasks: ${JSON.stringify(list)}`);
    assert.ok(texts.includes("Write the spike note"), `read-only list_tasks: ${JSON.stringify(list)}`);
    await window.click(await window.css("button.tasks-open"));
    await window.until("return document.querySelector('button.tasks-open')?.getAttribute('aria-current') === 'true'");
    await window.until(`return document.querySelector('.tasks-view')?.textContent?.includes('Call Ada')`);
    const queried = await window.invoke("query_tasks", {
      source: "not done\nsort by due", today: "2026-12-11",
    });
    assert.equal(queried.error, undefined, JSON.stringify(queried.error));
    const queryTexts = queried.ok.tasks.map((task) => task.text);
    assert.ok(queryTexts.includes("Call Ada"), `query_tasks over the vault: ${JSON.stringify(queryTexts)}`);
    assert.ok(!queryTexts.includes("Import the fixture"), `query_tasks excludes done tasks by filter: ${JSON.stringify(queryTexts)}`);
    const badQuery = await window.invoke("query_tasks", {
      source: "frobnicate everything", today: "2026-12-11",
    });
    assert.equal(badQuery.ok, undefined, JSON.stringify(badQuery));
    assert.ok(JSON.stringify(badQuery.error).includes("frobnicate everything"), JSON.stringify(badQuery.error));
    await rm(join(vault, "Tasks fixture.md"));
  }
  // Comments through the Tauri command layer, the way the host calls it:
  // note_comments reads, plan_comment_* plans, edit_note writes. Removing
  // the comment restores the note byte for byte; a bad text is refused with
  // the core's code and writes nothing.
  {
    const notePath = "Comments/Range.md";
    const original = "# Note\n\nSecond and third word of this sentence.\n";
    const vaultBefore = await files(vault);
    await mkdir(join(vault, "Comments"), { recursive: true });
    await writeFile(join(vault, notePath), encode(original));
    const start = Buffer.byteLength(original.slice(0, original.indexOf("third")));
    const end = start + "third word".length;
    const plan = async (command, args) => {
      const { ok, error } = await window.invoke(command, args);
      assert.equal(error, undefined, `${command}: ${JSON.stringify(error)}`);
      return JSON.parse(ok);
    };
    const listed = await plan("note_comments", { source: original });
    assert.deepEqual(listed, []);
    const add = await plan("plan_comment_add", { source: original, start, end, text: "check this" });
    const added = original.slice(0, add.start_byte) + add.replacement + original.slice(add.end_byte);
    assert.equal(added, original.replace("third word", "%%>%%third word%%check this%%"));
    await writeFile(join(vault, notePath), encode(added));
    const afterAdd = await plan("note_comments", { source: added });
    assert.equal(afterAdd.length, 1);
    assert.equal(afterAdd[0].text, "check this");
    assert.equal(afterAdd[0].kind, "range");
    const edit = await plan("plan_comment_edit", { source: added, comment: afterAdd[0], text: "pump checked" });
    const edited = added.slice(0, edit.start_byte) + edit.replacement + added.slice(edit.end_byte);
    assert.equal(edited, added.replace("%%check this%%", "%%pump checked%%"));
    await writeFile(join(vault, notePath), encode(edited));
    const afterEdit = await plan("note_comments", { source: edited });
    assert.equal(afterEdit[0].text, "pump checked");
    const remove = await plan("plan_comment_remove", { source: edited, comment: afterEdit[0] });
    const removed = edited.slice(0, remove.start_byte) + remove.replacement + edited.slice(remove.end_byte);
    assert.equal(removed, original, "bytes outside the comment marker are unchanged");
    await writeFile(join(vault, notePath), encode(removed));
    assert.deepEqual(await plan("note_comments", { source: removed }), []);
    const bad = await window.invoke("plan_comment_add", { source: original, start, end, text: "bad %% text" });
    const badReply = typeof bad.ok === "string" ? JSON.parse(bad.ok) : bad.ok;
    assert.equal(badReply?.error ?? bad.error?.code, "comment_invalid_text", JSON.stringify(bad));
    await rm(join(vault, "Comments"), { recursive: true });
    assert.deepEqual(await files(vault), vaultBefore, "no comment byte survives outside the note");
  }
  const { ok: plan } = await window.invoke("plan_cell_edit", { source: "a,b\n", row: 0, column: 1, value: "x,y" });
  assert.deepEqual(JSON.parse(plan), { start_byte: 2, end_byte: 3, replacement: '"x,y"' });
  const tableNote = "| a | b |\n|---|---|\n| x |  |\n";
  const { ok: tablePlan } = await window.invoke("plan_table_cell_edit",
    { source: tableNote, start: 0, end: tableNote.length, row: 1, column: 1, value: "c|d" });
  assert.deepEqual(JSON.parse(tablePlan), { start_byte: 25, end_byte: 27, replacement: " c\\|d " });
  // A canvas card move: only the position values change.
  const canvasSource = '{"nodes":[{"id":"a","type":"text","text":"t","x":0,"y":5,"width":9,"height":9}]}';
  const { ok: canvasPlan } = await window.invoke("plan_canvas_edit", { source: canvasSource, id: "a", x: 40, y: -2 });
  assert.deepEqual(JSON.parse(canvasPlan), { start_byte: 49, end_byte: 56, replacement: '40,"y":-2' });
  const { ok: noCard } = await window.invoke("plan_canvas_edit", { source: canvasSource, id: "zz", x: 1 });
  assert.equal(JSON.parse(noCard).error, "node_not_found");
  // A list of canvas changes: the same core plan as one patch.
  const { ok: changesPlan } = await window.invoke("plan_canvas_changes",
    { source: canvasSource, request: JSON.stringify({ ops: [{ op: "move", ids: ["a"], dx: 40, dy: -7 }] }) });
  assert.deepEqual(JSON.parse(changesPlan), { start_byte: 49, end_byte: 56, replacement: '40,"y":-2' });
  const { ok: noEdge } = await window.invoke("plan_canvas_changes",
    { source: canvasSource, request: JSON.stringify({ ops: [{ op: "disconnect", id: "e" }] }) });
  assert.equal(JSON.parse(noEdge).error, "edge_not_found");
  // Wikilinks resolve over IPC among the files this window may read.
  const { ok: linked } = await window.invoke("resolve_link", { source: DAILY, target: "Café sources#Notes" });
  assert.deepEqual(linked, { path: "Research/Café sources.md", heading: "Notes" });
  const { ok: nowhere } = await window.invoke("resolve_link", { source: DAILY, target: "Nope" });
  assert.equal(nowhere, null);
  // The note graph from the core over IPC: the daily note links to its sources.
  const { ok: graph } = await window.invoke("note_graph", { center: DAILY, depth: 1, id: "graph" });
  assert.deepEqual(graph.nodes.map((node) => node.id).sort(), [DAILY, "Research/Café sources.md"]);
  assert.equal(graph.edges.length, 1);
  await rm(join(vault, "Data"), { recursive: true });
  assert.deepEqual(await files(vault), original);

  // Excalidraw shows a pasted picture from its `files` entry as a data: URL, so the
  // desktop's policy (tauri.conf.json img-src) must allow data: images, as the web app does.
  const dataImage = await window.call("POST", "/execute/async", {
    script: `const done = arguments[arguments.length - 1];
      const image = new Image();
      image.onload = () => done(image.naturalWidth);
      image.onerror = () => done("blocked");
      image.src = "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="3" height="2"/>');`,
    args: [],
  });
  assert.equal(dataImage, 3, "a data: image (an Excalidraw pasted picture) loads under the desktop policy");

  // HTML embeds and table full screen, under the desktop's own CSP (tauri.conf.json).
  // The synthetic note sits in its own folder, removed again below.
  const FRAMES = "Embeds/Frames.md";
  const framesText = "# Frames\n\n```artefact\n<p id=\"x\">Hello embed</p><style>#x{color:rgb(1,2,3)}</style><p id=\"y\" style=\"color:rgb(4,5,6)\">Styled</p><script>document.body.dataset.ran='yes'</script>\n```\n\n"
    + "| Part | Qty |\n|---|---|\n| Valve | 2 |\n| Pump | 1 |\n";
  await mkdir(join(vault, "Embeds"));
  await writeFile(join(vault, FRAMES), encode(framesText));
  await window.goTo(FRAMES);
  await window.until("return document.querySelector('.preview .ProseMirror') !== null || document.querySelector('.note-header') !== null");
  await window.until("return document.querySelector('.preview iframe[title=\"HTML embed\"]') !== null");
  const frame = await window.css('.preview iframe[title="HTML embed"]');
  assert.equal(await window.call("GET", `/element/${frame}/attribute/sandbox`), "", "the frame has an empty sandbox");
  // Inside the frame: the HTML shows, and its script did not run.
  await window.call("POST", "/frame", { id: { [ELEMENT]: frame } });
  await window.until("return document.querySelector('#x')?.textContent === 'Hello embed'");
  // The embed's own <style> element and style attribute apply inside the frame:
  // the desktop's policy (tauri.conf.json) must not block them.
  const styleColor = await window.run("return getComputedStyle(document.querySelector('#x')).color");
  const attributeColor = await window.run("return getComputedStyle(document.querySelector('#y')).color");
  assert.equal(styleColor, "rgb(1, 2, 3)", "a <style> element applies in the frame");
  assert.equal(attributeColor, "rgb(4, 5, 6)", "a style attribute applies in the frame");
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(await window.run("return document.body.hasAttribute('data-ran')"), false, "the frame's script did not run");
  await window.call("POST", "/frame", { id: null });
  // Full screen opens the frame as a dialog; Escape closes it.
  await window.click(await window.find("xpath", "//figure[contains(@class, 'artefact')]//button[normalize-space()='Full screen']"));
  await window.until("return document.querySelector('dialog[open][aria-label=\"HTML embed\"]') !== null");
  await window.type(await window.find("xpath", "//dialog[@aria-label='HTML embed']//button[normalize-space()='Close']"), ESCAPE);
  await window.until("return document.querySelector('dialog[open][aria-label=\"HTML embed\"]') === null");
  // The workbook tab exposes the same cells and an editable cell bar.
  await window.run(`document.querySelector('.note-table button[aria-label="Open in Grid"]').click()`);
  await window.until("return document.querySelector('.workbook-view table[role=grid][aria-label=Table]') !== null");
  // Slice the populated cells: the flat grid shows empty cells past the table.
  assert.deepEqual(await window.run("return [...document.querySelectorAll('table[role=grid][aria-label=Table] tbody tr')].slice(0, 3).map((row) => [...row.querySelectorAll('td')].slice(0, 2).map((cell) => cell.textContent))"),
    [["Part", "Qty"], ["Valve", "2"], ["Pump", "1"]]);
  assert.deepEqual(await window.run("return [...document.querySelectorAll('.workbook-view .sheet-letter')].slice(0, 2).map((cell) => cell.textContent)"),
    ["A", "B"]);
  await window.until("return document.querySelector('.workbook-view .cell-bar input[aria-label=\"Cell contents\"]')?.readOnly === false");
  // WebKitWebDriver does not count a button in the scrolled tab strip as interactable.
  await window.run(`document.querySelector('button[aria-label^="Close Grid:"]').click()`);
  await window.until("return document.querySelector('.workbook-view') === null");
  await rm(join(vault, "Embeds"), { recursive: true });
  assert.deepEqual(await files(vault), original);

  // A drawing opens in Excalidraw's editor (the desktop's CSP allows the app's own fonts),
  // and the drawing file on disk stays byte for byte.
  const PUMP_DRAWING = "Drawings/Pump.excalidraw.md";
  const drawingsBefore = await files(vault);
  // The explorer's rows arrive from the core's listing, so each one is waited for.
  const row = (title) => `return [...document.querySelectorAll("nav[aria-label='Files'] button")].some((button) => button.title === '${title}')`;
  await window.until(row("Drawings"));
  const drawingsExpanded = await window.run("return document.querySelector(\"nav[aria-label='Files'] button[title='Drawings']\").getAttribute('aria-expanded')");
  if (drawingsExpanded !== "true") await window.click(await window.find("xpath", "//nav[@aria-label='Files']//button[@title='Drawings']"));
  await window.until(row(PUMP_DRAWING));
  await window.click(await window.find("xpath", `//nav[@aria-label='Files']//button[@title='${PUMP_DRAWING}']`));
  await window.until(`const editor = document.querySelector('.drawing-editor .excalidraw');
    return editor !== null && editor.offsetHeight > 0`);
  await new Promise((done) => setTimeout(done, 1500));
  assert.deepEqual(await readFile(join(vault, PUMP_DRAWING)), encode(fixture[PUMP_DRAWING]), "opening the drawing writes nothing");
  assert.deepEqual(await files(vault), drawingsBefore);

  // Open the BOM and CRLF note and replace a selected range with typed English text.
  await window.goTo(DAILY);
  await window.until("return document.querySelector('.note-header')?.dataset.path === arguments[0] && document.querySelector('.preview .ProseMirror') !== null && document.querySelector('p.status')?.textContent !== 'Opening note…'", DAILY);
  // The live preview opens first; rendering it writes nothing.
  // The pending caret may add a paragraph beside the four persisted body units.
  await window.until("document.querySelector('.preview .props-fold:not([open]) > summary')?.click(); return document.querySelectorAll('.doc .preview [data-unit]').length >= 4 && document.querySelectorAll('.preview .props-fold [data-unit=frontmatter]').length === 1");
  // The rendered units can precede the editor document sync; clicking and
  // typing before the sync lands loses the edit on the next sync pass.
  await window.until("return document.querySelector('.preview .ProseMirror')?.textContent.includes('plan the review')");
  assert.deepEqual(await files(vault), original);

  // Typing in the live preview (units from the core's note_blocks command)
  // writes one byte patch: the BOM, CRLF, and every other byte stay.
  await window.click(await window.find("xpath", "//div[@data-unit='paragraph']"));
  // The Tiptap editor: caret at the end of the paragraph's text, then type.
  await window.run(`
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(".preview .unit[data-unit='paragraph'] p"));
    range.collapse(false);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    return true`);
  await window.until("return document.activeElement?.closest(\"[aria-label='Note text']\") != null");
  const unitField = await window.css(".preview .ProseMirror");
  await window.type(unitField, " Then lunch.");
  // Slice 5 latency: keystroke -> rendered in the desktop window, measured
  // in-page (WebDriver transport excluded). WebKitGTK's /execute/sync does
  // NOT await a returned Promise (it came back null there), so the loop
  // runs synchronously in-page with no rAF wait: 30 insertText calls, each
  // timed. One rAF costs a frame of render time the CPU loop cannot see;
  // the web spike records the rAF-inclusive numbers, this step records the
  // in-page dispatch cost. Percentiles are computed in-page; only the two
  // numbers (and the sample count) cross the WebDriver boundary, as a
  // string, so no returned shape can break the harness.
  {
    // Keep the sample in the paragraph that was edited. Escape commits and
    // blurs the rich editor, and the next pending block can take that caret.
    await window.until(`
      const paragraph = document.querySelector(".preview .unit[data-unit='paragraph'] p");
      const selection = getSelection();
      if (!paragraph?.textContent.endsWith(" Then lunch.") || !selection) return false;
      selection.collapse(paragraph, paragraph.childNodes.length);
      return paragraph.contains(selection.anchorNode);
    `);
    const statsText = await window.run(`
      return (() => {
        const out = [];
        for (let i = 0; i < 30; i += 1) {
          const t0 = performance.now();
          document.execCommand("insertText", false, "x");
          out.push(performance.now() - t0);
        }
        const paragraph = document.querySelector(".preview .unit[data-unit='paragraph'] p");
        if (!paragraph?.textContent.endsWith(" Then lunch." + "x".repeat(30))) {
          throw new Error("The latency sample left the edited paragraph.");
        }
        // Remove the 30 x's in the same synchronous script, at the caret
        // the loop left: no focus change or editor re-render can move the
        // caret in between (a separate cleanup call left the x's in place
        // on CI, December 11-12).
        for (let i = 0; i < 30; i += 1) document.execCommand("delete", false, null);
        out.sort((a, b) => a - b);
        return out[Math.floor(out.length * 0.5)].toFixed(2) + "," + out[Math.floor(out.length * 0.95)].toFixed(2) + "," + out.length;
      })()`);
    assert.equal(typeof statsText, "string", `desktop latency stats are a string (got ${JSON.stringify(statsText)})`);
    const [p50Text, p95Text, nText] = statsText.split(",");
    const p50 = Number.parseFloat(p50Text);
    const p95 = Number.parseFloat(p95Text);
    const n = Number.parseInt(nText, 10);
    assert.ok(Number.isFinite(p50) && Number.isFinite(p95) && n === 30,
      `desktop latency stats present (p50=${p50Text}, p95=${p95Text}, n=${nText})`);
    console.log(`slice5 desktop keystroke->rendered p50 ${p50.toFixed(2)} ms p95 ${p95.toFixed(2)} ms (n=${n})`);
    assert.ok(p95 < 16, `desktop DOM echo p95 ${p95} ms`);

    await window.until("return !document.querySelector('.preview .ProseMirror')?.textContent.includes('xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx')");
  }
  await window.type(unitField, ESCAPE);
  let daily = fixture[DAILY].replace("plan the review.\r\n", "plan the review. Then lunch.\r\n");
  await window.until("return document.querySelector('p.status').textContent === 'Saved.' && [...document.querySelectorAll('.preview .unit p')].some((el) => el.textContent.endsWith(' Then lunch.'))");
  // The status can still be that of an autosave during the typing above; the
  // file is what counts, and it stays so: no deleted letter comes back.
  await fileHolds(daily);
  await new Promise((done) => setTimeout(done, 2500));
  await fileHolds(daily);

  await sourceView(window);
  await window.type(await select(window, "plan the review"), "outline the weekly review with Zoë");
  assert.equal(await save(window), "Saved.");
  daily = daily.replace("plan the review", "outline the weekly review with Zoë");
  assert.deepEqual(await readFile(join(vault, DAILY)), encode(daily));
  const afterSave = await files(vault);
  for (const path of Object.keys(original).filter((path) => path !== DAILY)) assert.equal(afterSave[path], original[path]);
  assert.ok(await window.run("return [...document.querySelectorAll('a')].some((a) => a.textContent === 'Review recovery record')"));

  // MCP reads the desktop revision, then edits the place an unsaved Source
  // edit also added to: both additions are in the file, and nobody is asked.
  const mcp = await new Mcp(vault, state).init();
  const read = await mcp.tool("read_note", { path: DAILY });
  assert.equal(read.revision, sha256(encode(daily)));
  await window.type(await select(window, "- [x]", 0), "Mine ");
  const at = encode(daily).indexOf(encode("- [x]"));
  const agent = await mcp.tool("edit_note", {
    path: DAILY, expected_revision: read.revision, start_byte: at, end_byte: at,
    replacement: "- [ ] Agent task [due:: 2026-12-07]\r\n",
  });
  daily = daily.replace("- [x]", "- [ ] Agent task [due:: 2026-12-07]\r\n- [x]");
  assert.equal(agent.revision, sha256(encode(daily)));
  await save(window);
  await fileHolds(daily.replace("- [x] Draft", "Mine - [x] Draft"));
  assert.equal(await window.run("return document.querySelector('.draft-conflict')"), null, "two additions are no conflict");
  await window.type(await select(window, "Mine - [x]"), "- [x]");
  await save(window);
  await fileHolds(daily);
  // The same word changed two ways cannot merge: the banner holds both
  // versions and the file keeps the agent's bytes until the user chooses.
  await window.type(await select(window, "Agent"), "My");
  const word = encode(daily).indexOf(encode("Agent task"));
  await mcp.tool("edit_note", {
    path: DAILY, expected_revision: sha256(encode(daily)), start_byte: word, end_byte: word + 5, replacement: "Robot",
  });
  daily = daily.replace("Agent task", "Robot task");
  await save(window);
  await window.until("return document.querySelector('.draft-conflict') !== null");
  assert.deepEqual(await readFile(join(vault, DAILY)), encode(daily));
  await window.click(await window.button("Keep theirs"));
  await window.until("return document.querySelector('.draft-conflict') === null && document.querySelector('.editor textarea.source-input:not([readonly])') !== null");
  assert.deepEqual(await readFile(join(vault, DAILY)), encode(daily));

  // Edit again on top of the agent's change.
  await window.type(await select(window, "Draft the outline"), "Draft the outline and the summary");
  assert.equal(await save(window), "Saved.");
  daily = daily.replace("Draft the outline", "Draft the outline and the summary");
  assert.deepEqual(await readFile(join(vault, DAILY)), encode(daily));
  assert.equal((await mcp.tool("read_note", { path: DAILY })).revision, sha256(encode(daily)));
  const recoveries = await mcp.tool("list_recoveries", {});
  await mcp.close();

  // Cleanup lists records first; nothing in a fresh run is old enough, so
  // nothing is offered for removal and the recovery state is unchanged.
  // The panel disables its buttons while the list/detail refresh triggered
  // by the save above is still running, and WebKitWebDriver accepts a click
  // on a disabled button without firing it, so wait until the button is
  // enabled before clicking.
  const beforeCleanup = await files(state);
  await window.until(`return [...document.querySelectorAll('#recovery button')]
    .some((button) => button.textContent.trim() === 'Find old records' && !button.disabled)`);
  await window.click(await window.find("xpath", "//button[normalize-space()='Find old records']"));
  await window.until(`return [...document.querySelectorAll('#recovery p[role=status]')]
    .some((p) => p.textContent === 'No old records to remove.')`);
  assert.equal(await window.run("return document.querySelector('#recovery .cleanup')"), null);
  assert.deepEqual(await files(state), beforeCleanup, "listing old records changed the recovery state");

  // Search shows the ranking and each hit's title, headings, date, and archive flag.
  const beforeSearch = await files(vault);
  await window.click(await window.css(".deep-open"));
  await window.until("return document.querySelector('.search-extra')?.getClientRects().length > 0");
  if (!(await window.run("return document.querySelector('.search-extra').open"))) {
    await window.click(await window.css(".search-extra summary"));
  }
  await window.until("return document.querySelector('.search-extra[open] input')?.getClientRects().length > 0");
  await window.type(await window.css(".search-extra input"), "survey interviews");
  await window.click(await window.css(".search-extra form button"));
  const results = await window.until(`
    const items = [...document.querySelectorAll('.search-results li')];
    return items.length > 0 && {
      ranking: document.querySelector('.search-ranking').textContent,
      hits: items.map((item) => ({
        path: item.querySelector('button').textContent,
        context: item.querySelector('.search-context').textContent,
      })),
    };
  `);
  assert.match(results.ranking, /^Ranking: (Keyword and meaning \(local model\)|Keyword only)$/);
  const archived = results.hits.find((hit) => hit.path === ARCHIVED);
  assert.ok(archived, JSON.stringify(results));
  assert.equal(archived.context, "Old survey › Method · Note updated 2025-03-14 · Archived");
  assert.deepEqual(await files(vault), beforeSearch, "searching changed the vault");

  // T4: one filtered search through the desktop command (folder + property).
  const filtered = await window.invoke("search", {
    query: "survey",
    criteria: { folder: "Archive", properties: [{ key: "status", value: "archived" }], mode: "bm25" },
    cursor: null,
  });
  assert.ok(filtered.ok, JSON.stringify(filtered));
  const filteredPaths = [...new Set(filtered.ok.hits.map((hit) => hit.citation.path))].sort();
  assert.deepEqual(filteredPaths, [ARCHIVED], JSON.stringify(filtered.ok));
  const badRange = await window.invoke("search", {
    query: "survey",
    criteria: { updatedFrom: "2026-02-01", updatedTo: "2026-01-01" },
    cursor: null,
  });
  assert.ok(badRange.error, JSON.stringify(badRange));
  assert.match(JSON.stringify(badRange.error), /invalid_search_criteria/, JSON.stringify(badRange));

  // Record which browser storage APIs this WebView offers to a future shared web store.
  const webview = await window.run(`return {
    user_agent: navigator.userAgent,
    secure_context: isSecureContext,
    opfs: typeof navigator.storage?.getDirectory === "function",
    writable_streams: typeof FileSystemFileHandle !== "undefined" && "createWritable" in FileSystemFileHandle.prototype,
    web_locks: "locks" in navigator,
    indexeddb: typeof indexedDB !== "undefined",
  }`);

  const finalFiles = await files(vault);
  assert.deepEqual(Object.keys(finalFiles).sort(), Object.keys(original).sort());

  // WEX-02 (desktop): type in the live preview without Escape, kill the
  // app, relaunch on the same vault, and the draft is restored and saved.
  // The draft store lives in the app data folder, so it survives the
  // process; the vault bytes gain exactly the typed text. The note joins
  // the vault after the file-set snapshot above, so it is removed again
  // before the unchanged-files accounting at the end.
  {
    const draftPath = "Data/Draft restart.md";
    await mkdir(join(vault, "Data"), { recursive: true });
    await writeFile(join(vault, draftPath), encode("Restart draft base.\n\nSecond paragraph stays.\n"));
    await window.goTo(draftPath);
    await window.until("return document.querySelector('.preview .ProseMirror') !== null || document.querySelector('.note-header') !== null");
    // The shell may still show Source from an earlier step; the other
    // steps' live-preview typing goes through previewView + a unit-count
    // wait after the loaded status (>=, not ===: the fresh-load trailing
    // pending paragraph is also a rendered unit now).
    await previewView(window);
    await window.until("return document.querySelectorAll('.preview [data-unit]').length >= 2");
    await window.click(await window.find("xpath", "//div[@data-unit='paragraph']"));
    await window.run(`
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(".preview .unit[data-unit='paragraph'] p"));
      range.collapse(false);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      return true`);
    const field = await window.css(".preview .ProseMirror");
    await window.type(field, " RESTART_DRAFT");
    // Wait until the FULL text is durable before killing the session: it
    // may be in the draft store or already saved into the vault by the
    // editor's 1 s autosave (which clears the draft on success). Both are
    // the exact text the restart must find; a kill mid-queue could only
    // keep what was written, so the test must not race an in-flight put.
    const wantedDraft = "Restart draft base. RESTART_DRAFT\n\nSecond paragraph stays.\n";
    let landed = null;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const result = await window.invoke("get_draft", { path: draftPath });
      if (result.ok?.text === wantedDraft) { landed = result.ok; break; }
      if (await readFile(join(vault, draftPath), "utf8") === wantedDraft) {
        landed = { text: wantedDraft };
        break;
      }
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.equal(landed?.text, wantedDraft, "the full draft was durable before the app was killed");
    await webdriver("DELETE", `/session/${session}`);
    session = undefined;
    session = (await webdriver("POST", "/session", {
      capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
    })).sessionId;
    const restarted = new Window(session);
    // Same readiness check as the first launch (V9 renders the vault
    // kind in the brand subtitle, not the old "Test writes enabled").
    await restarted.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
    await restarted.goTo(draftPath);
    await restarted.until("return document.querySelector('.preview .ProseMirror') !== null || document.querySelector('.note-header') !== null");
    await previewView(restarted);
    await restarted.until("return document.querySelectorAll('.preview [data-unit]').length >= 2");
    // openDraft() applies the stored draft with an async editNote AFTER
    // these units render. Waiting for the saved bytes is the observable
    // signal; a single read here saw the old file on CI run 49420295947.
    const stored = await waitForSavedDraft({
      read: () => readFile(join(vault, draftPath), "utf8"),
      expected: wantedDraft,
      what: "the draft survived the app restart and was saved",
    });
    assert.equal(stored, wantedDraft,
      "the draft survived the app restart and was saved");
    await restarted.until(`return document.querySelector('.preview')?.textContent.includes('RESTART_DRAFT')`).catch(async (error) => {
      // Seen once in CI: the file had the draft and the window did not. Say what it showed.
      console.log("restart draft, window:", await restarted.run("return JSON.stringify({ text: document.querySelector('.preview')?.textContent, status: document.querySelector('[role=status]')?.textContent, path: document.querySelector('.note-header')?.textContent })"));
      throw error;
    });
    console.log("wex02 desktop restart: draft restored and saved");
    await rm(join(vault, draftPath));
  }

  // Moves need batch state (test-recovery mode refuses them): a second
  // session on a fresh copy previews a rename, lists the link update, and
  // applies exactly that plan.
  await webdriver("DELETE", `/session/${session}`);
  session = undefined;
  const moveVault = join(workspace, "move-vault");
  const batchState = join(workspace, "batch");
  for (const [path, text] of Object.entries(fixture)) {
    await mkdir(dirname(join(moveVault, path)), { recursive: true });
    await writeFile(join(moveVault, path), encode(text));
  }

  await mkdir(batchState, { mode: 0o700 });
  const moveWrapper = join(workspace, "pkm-desktop-move");
  // A vault profile outside the vault, for the typed-note check below.
  const profile = join(workspace, "profile.json");
  await writeFile(profile, JSON.stringify({
    preset: "kepano", nesting: 0, structure: 0,
    custom_types: [{
      name: "Meeting", folder: "Meetings/{{year}}", file_name: "{{date}} {{title}}",
      metadata: [["date", "{{date}}"], ["attendees", []]], required: ["attendees"],
    }],
  }));
  await writeFile(moveWrapper, `#!/bin/sh\nexport PKM_BATCH_STATE='${batchState}'\nexec '${desktopBinary}' '${moveVault}' --allow-write --profile '${profile}'\n`);
  await chmod(moveWrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: moveWrapper } } },
  })).sessionId;
  const mover = new Window(session);
  await mover.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
  await mover.goTo(SOURCES);
  await mover.until("return document.querySelector('.note-header')?.dataset.path === arguments[0] && document.querySelector('.preview .ProseMirror') !== null && document.querySelector('p.status')?.textContent !== 'Opening note…'", SOURCES);
  await sourceView(mover);
  await mover.until("return document.body.innerText.toLowerCase().includes('batch changes')");
  await mover.type(await mover.find("xpath", "//form[contains(@class, 'move-note')]//input"), RENAMED);
  await mover.click(await mover.button("Preview move"));
  const planned = await mover.until(`
    const items = [...document.querySelectorAll('[aria-label="Link updates"] li')];
    return items.length > 0 && items.map((item) => item.textContent);
  `);
  assert.deepEqual(planned, ["Daily/2026-12-05.md → Research/Survey sources"]);
  const beforeMove = await files(moveVault);
  await mover.click(await mover.button("Confirm move"));
  await mover.until("return document.body.innerText.includes('Moved to Research/Survey sources.md.')");
  const moved = await files(moveVault);
  const expectedMove = { ...beforeMove };
  delete expectedMove[SOURCES];
  expectedMove[RENAMED] = beforeMove[SOURCES];
  expectedMove[DAILY] = sha256(encode(fixture[DAILY].replace("[[Research/Café sources|", "[[Research/Survey sources|")));
  assert.deepEqual(moved, expectedMove);

  // Typed notes through the app's own commands and the shared core.
  const types = await mover.invoke("note_types");
  const meeting = types.ok?.types.find((kind) => kind.name === "Meeting");
  assert.ok(meeting?.available && meeting.required[0] === "attendees", JSON.stringify(types));
  const typed = (metadata, batch_id) => mover.invoke("apply_batch", { request: {
    batch_id, now: "2026-03-07T09:05:00+01:00",
    items: [{ item_id: "meeting", operation: {
      kind: "create_note", note_type: "Meeting", title: "Standup", metadata } }],
  } });
  const missing = await typed({}, "typed-0");
  assert.equal(missing.error?.code, "missing_required", JSON.stringify(missing));
  const created = await typed({ attendees: ["Ada"] }, "typed-1");
  const meetingPath = "Meetings/2026/2026-03-07 Standup.md";
  assert.equal(created.ok?.items[0].status, "applied", JSON.stringify(created));
  assert.equal(created.ok.items[0].path, meetingPath);
  const afterTyped = await files(moveVault);
  assert.ok(afterTyped[meetingPath], JSON.stringify(Object.keys(afterTyped)));
  delete afterTyped[meetingPath];
  assert.deepEqual(afterTyped, moved, "a typed create changes no other file");

  // Settings → Vault: the at-rest line is permanent and read-only. Wait for
  // the native answer, not for the "checking" placeholder.
  await mover.click(await mover.css("button[aria-label='Settings']"));
  await mover.until("return document.querySelector('.settings-workspace') !== null");
  await mover.click(await mover.find("xpath",
    "//section[contains(@class,'settings-workspace')]//button[normalize-space()='Vault']"));
  await mover.until("return document.querySelector('.at-rest-state') !== null && document.querySelector('.at-rest-state').dataset.atRestMethod !== 'checking'");
  const atRest = await mover.run("return { ...document.querySelector('.at-rest-state').dataset }");
  assert.ok(["encrypted", "not_encrypted", "unknown"].includes(atRest.atRestState), JSON.stringify(atRest));
  const atRestText = await mover.run("return document.querySelector('.at-rest-state').textContent");
  assert.match(atRestText, /Encrypted by this device|Not encrypted on this device|Cannot be determined/);

  // Settings → Sync: still in the same settings workspace, switch section.
  await mover.click(await mover.find("xpath",
    "//section[contains(@class,'settings-workspace')]//button[normalize-space()='Sync']"));
  await mover.until("return document.querySelector('.set-ways') !== null"); // The choices wait for the sync state.
  await mover.click(await mover.button("Self-hosted"));
  const trashToggle = await mover.find("xpath", "//button[@role='switch' and @aria-label='Sync trash']");
  assert.equal(await mover.run("return arguments[0].getAttribute('aria-checked')", { [ELEMENT]: trashToggle }), "true");
  await mover.click(trashToggle);
  let configText = null;
  for (let attempt = 0; attempt < 50 && configText === null; attempt++) {
    const read = await mover.invoke("read_text", { path: ".frostflake/sync.json" });
    if (read.ok !== undefined) configText = read.ok;
    else await new Promise((done) => setTimeout(done, 100));
  }
  assert.equal(configText, '{\n  "sync_trash": false\n}\n', "the config is written byte for byte");
  assert.deepEqual(await readFile(join(moveVault, ".frostflake/sync.json")), encode(configText));
  const afterConfig = await files(moveVault);
  assert.equal(afterConfig[".frostflake/sync.json"], sha256(encode(configText)));
  delete afterConfig[".frostflake/sync.json"];
  delete afterConfig[meetingPath];
  assert.deepEqual(afterConfig, moved, "a settings change touches no note");

  // An empty note opened and typed into at once: the first keystroke must
  // land (the deferred empty-caret focus dropped it on web, run 48896262800;
  // the desktop host shares the same RichEditor). Its own window and vault:
  // the file exists before the app starts, so the switcher lists it, and no
  // other step's counts or file sets change. No click, no wait for focus:
  // open, wait only for the loaded status, type.
  const emptyVault = join(workspace, "empty-vault");
  const emptyState = join(workspace, "empty-recovery");
  for (const [path, text] of Object.entries(fixture)) {
    await mkdir(dirname(join(emptyVault, path)), { recursive: true });
    await writeFile(join(emptyVault, path), encode(text));
  }
  await mkdir(join(emptyVault, "Data"), { recursive: true });
  await writeFile(join(emptyVault, EMPTY_DESKTOP), encode(""));
  await writeFile(join(emptyVault, BURST_DESKTOP), encode(""));
  await writeFile(join(emptyVault, MERMAID_DESKTOP), encode(MERMAID_SOURCE));
  await mkdir(emptyState, { mode: 0o700 });
  await chmod(emptyState, 0o700);
  const emptyWrapper = join(workspace, "pkm-desktop-empty");
  await writeFile(emptyWrapper, `#!/bin/sh
export PKM_TEST_RECOVERY_STATE='${emptyState}'
exec '${desktopBinary}' '${emptyVault}' --allow-write
`);
  await chmod(emptyWrapper, 0o755);
  // Free the previous window's slot first: tauri-driver allows one active
  // session, and the move window above is still open at this point.
  await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  session = undefined;
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: emptyWrapper } } },
  })).sessionId;
  const emptyWindow = new Window(session);
  await emptyWindow.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
  await emptyWindow.until("return document.querySelector('button.quick-open') !== null");
  await emptyWindow.until("return [...document.querySelectorAll(\"nav[aria-label='Files'] button\")].some((button) => button.title === 'Data')");
  // Open through the keyboard switcher, then type immediately once the
  // loaded editor is available.
  await emptyWindow.goTo(EMPTY_DESKTOP);
  await emptyWindow.until("return document.querySelector('.preview .ProseMirror') !== null || document.querySelector('.note-header') !== null");
  await emptyWindow.until("return document.querySelector('.preview .ProseMirror') !== null");
  const emptyField = await emptyWindow.css(".preview .ProseMirror");
  await emptyWindow.type(emptyField, "desktop first line");
  await emptyWindow.type(emptyField, ESCAPE);
  {
    const deadline = Date.now() + 10000;
    for (;;) {
      if ((await readFile(join(emptyVault, EMPTY_DESKTOP), "utf8")) === "desktop first line\n") break;
      if (Date.now() >= deadline) {
        throw new Error(`${EMPTY_DESKTOP} has ${JSON.stringify(await readFile(join(emptyVault, EMPTY_DESKTOP), "utf8"))}, wanted "desktop first line\\n"`);
      }
      await new Promise((done) => setTimeout(done, 100));
    }
  }
  await emptyWindow.until("return !document.body.innerText.includes('Your text was not saved:')");

  // TYP-01: 24 short bursts separated by Enter, typed fast against the slower
  // desktop IPC. Wait past the autosaves, then assert the editor AND the file;
  // reload the window and assert both again. An older snapshot applied over
  // newer local text shows up here as missing lines.
  const burstLines = Array.from({ length: 24 }, (_, i) => `line${String(i).padStart(2, "0")}`);
  await emptyWindow.goTo(BURST_DESKTOP);
  await emptyWindow.until("return document.querySelector('.preview .ProseMirror') !== null || document.querySelector('.note-header') !== null");
  await emptyWindow.until("return document.querySelector('.preview .ProseMirror') !== null");
  for (const [i, line] of burstLines.entries()) {
    for (const [j, char] of [...line].entries()) {
      await emptyWindow.type(await emptyWindow.css(".preview .ProseMirror"), char);
      await new Promise((done) => setTimeout(done, 5 + ((i + j) % 6) * 5));
    }
    await emptyWindow.type(await emptyWindow.css(".preview .ProseMirror"), "\uE007");
    await new Promise((done) => setTimeout(done, 10));
  }
  await new Promise((done) => setTimeout(done, 5_000));
  const assertAllLines = async (what) => {
    const editor = await emptyWindow.run("return document.querySelector('.preview').innerText");
    const disk = await readFile(join(emptyVault, BURST_DESKTOP), "utf8");
    const status = await emptyWindow.status();
    const missing = burstLines.filter((line) => !editor?.includes(line) || !disk.includes(line));
    if (missing.length > 0) {
      console.log(`TYP-01 ${what}: missing ${missing.join(",")}; status=${status}; editor tail=${JSON.stringify(String(editor).slice(-600))}; disk tail=${JSON.stringify(disk.slice(-600))}`);
    }
    for (const line of burstLines) {
      assert.ok(editor?.includes(line), `${what}: editor lost ${line}`);
      assert.ok(disk.includes(line), `${what}: file lost ${line}`);
    }
    return { editor: editor.length, disk: disk.length };
  };
  const settled = await assertAllLines("after settling");
  await reloadDocument(emptyWindow);
  await emptyWindow.goTo(BURST_DESKTOP);
  // Its text is read next, and the header is there before it.
  await emptyWindow.until("return document.querySelector('.preview .ProseMirror') !== null");
  const restarted = await assertAllLines("after restart");
  // Visual Mermaid editor on desktop: the same shared core patch path as web.
  await emptyWindow.goTo(MERMAID_DESKTOP);
  await emptyWindow.until("return document.querySelector('.preview .ProseMirror') !== null || document.querySelector('.note-header') !== null");
  await emptyWindow.until("return document.querySelector('.preview figure.mermaid .mermaid-frame svg') !== null");
  await emptyWindow.click(await emptyWindow.css(".preview figure.mermaid .diagram-options summary"));
  await emptyWindow.until("return document.querySelector('[data-mermaid-visual]') !== null");
  await emptyWindow.click(await emptyWindow.css("[data-mermaid-visual]"));
  await emptyWindow.until("return document.querySelector('.mermaid-editor [data-mermaid-add]') !== null");
  // The node list renders after the add button, once the core model arrives: wait for it, then check it.
  await emptyWindow.until("return document.querySelectorAll('.mermaid-editor [data-mermaid-node]').length > 0");
  assert.deepEqual(await emptyWindow.run("return [...document.querySelectorAll('.mermaid-editor [data-mermaid-node]')].map((node) => node.dataset.mermaidNode)"), ["A", "B"]);
  await emptyWindow.click(await emptyWindow.css(".mermaid-editor [data-mermaid-add]"));
  {
    const deadline = Date.now() + 10000;
    for (;;) {
      if ((await readFile(join(emptyVault, MERMAID_DESKTOP), "utf8")).includes("New box")) break;
      if (Date.now() >= deadline) throw new Error("the desktop visual editor did not save a node");
      await new Promise((done) => setTimeout(done, 100));
    }
  }
  let mermaidText = await readFile(join(emptyVault, MERMAID_DESKTOP), "utf8");
  const inserted = mermaidText.match(/^[ \t]*n\d+\[New box\][^\n]*\n/m);
  assert.ok(inserted, "a node line was inserted");
  assert.equal(mermaidText.replace(inserted[0], ""), MERMAID_SOURCE, "only the node line changed");
  await emptyWindow.click(await emptyWindow.css(".mermaid-editor [data-mermaid-undo]"));
  {
    const deadline = Date.now() + 10000;
    for (;;) {
      if ((await readFile(join(emptyVault, MERMAID_DESKTOP), "utf8")) === MERMAID_SOURCE) break;
      if (Date.now() >= deadline) throw new Error("desktop undo did not restore the diagram");
      await new Promise((done) => setTimeout(done, 100));
    }
  }
  // An outside write is adopted by Reload, never overwritten by it.
  const outsideMermaid = MERMAID_SOURCE.replace("A[Order]", "A[Captured]");
  await writeFile(join(emptyVault, MERMAID_DESKTOP), encode(outsideMermaid));
  await emptyWindow.click(await emptyWindow.css(".mermaid-editor [data-mermaid-reload]"));
  await emptyWindow.until("return [...document.querySelectorAll('.mermaid-editor [data-mermaid-node]')].some((title) => title.textContent.trim() === 'Captured')");
  assert.equal(await readFile(join(emptyVault, MERMAID_DESKTOP), "utf8"), outsideMermaid, "reload is read-only");
  await emptyWindow.click(await emptyWindow.css(".fullscreen-bar button"));
  await emptyWindow.until("return document.querySelector('.mermaid-editor') === null");
  await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  session = undefined;

  // Daily: opening it from the sidebar creates today's note in the vault through
  // the core's `daily_note` command, once; previous / Today / next move between
  // days (the day before is created when it is opened); the outliner lists the
  // days newest first. A fresh copy of the fixture keeps the checks above intact.
  await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  session = undefined;
  const dailyVault = join(workspace, "daily-vault");
  const dailyState = join(workspace, "daily-recovery");
  for (const [path, text] of Object.entries({
    ...fixture, [DESKTOP_QUERY]: DESKTOP_QUERY_SOURCE, [DESKTOP_TASKS]: DESKTOP_TASKS_SOURCE,
  })) {
    await mkdir(dirname(join(dailyVault, path)), { recursive: true });
    await writeFile(join(dailyVault, path), encode(text));
  }

  await mkdir(dailyState, { mode: 0o700 });
  await chmod(dailyState, 0o700);
  const dailyWrapper = join(workspace, "pkm-desktop-daily");
  await writeFile(dailyWrapper, `#!/bin/sh\nexport PKM_TEST_RECOVERY_STATE='${dailyState}'\nexec '${desktopBinary}' '${dailyVault}' --allow-write\n`);
  await chmod(dailyWrapper, 0o755);
  const dailyOriginal = await files(dailyVault);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: dailyWrapper } } },
  })).sessionId;
  const calendar = new Window(session);
  await calendar.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
  const [today, yesterday] = await calendar.run(`
    const pad = (value) => String(value).padStart(2, "0");
    const iso = (date) => date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
    const before = new Date();
    before.setDate(before.getDate() - 1);
    return [iso(new Date()), iso(before)];
  `);
  const dailyDay = (day) => `return document.querySelector('.daily-editor')?.dataset.date === '${day}'`;
  const dailyFiles = async () => Object.keys(await files(dailyVault)).filter((path) => /^Daily\/\d{4}-\d{2}-\d{2}\.md$/.test(path)).sort();
  assert.deepEqual(await dailyFiles(), [DAILY], "the fixture has one daily note");
  await calendar.until("return document.querySelector('button.daily-open') !== null");
  await calendar.click(await calendar.css("button.daily-open"));
  await calendar.until(dailyDay(today));
  assert.equal(await readFile(join(dailyVault, `Daily/${today}.md`), "utf8"), `---\ndate: ${today}\n---\n`, "today's note holds its date and nothing else");
  assert.deepEqual(await dailyFiles(), [DAILY, `Daily/${today}.md`].sort(), "today's note is one new file");
  // Data safety: opening Daily creates exactly that one note — nothing else,
  // and in particular nothing under a convention this vault detects.
  assert.deepEqual(Object.keys(await files(dailyVault)).filter((path) => path.startsWith("Diary/")), [],
    "no note is created under a detected convention the user did not choose");
  const afterToday = await files(dailyVault);
  delete afterToday[`Daily/${today}.md`];
  assert.deepEqual(afterToday, dailyOriginal, "opening Daily changes no other file");
  // Browsing to a day with no note offers to create it; nothing is minted.
  // The date strip is the approved day navigation; a native Enter in the
  // jump form is not reliable in WebKit.
  await calendar.click(await calendar.css(`.date-strip-day[data-date="${yesterday}"]`));
  await calendar.until("return document.body.innerText.includes('no note for')");
  assert.deepEqual(await dailyFiles(), [DAILY, `Daily/${today}.md`].sort(), "browsing yesterday created nothing");
  await calendar.click(await calendar.button("Today"));
  await calendar.until(dailyDay(today));
  assert.equal((await dailyFiles()).length, 2, "going back to today does not make another note");
  // The explicit choice creates yesterday's note, once (the outliner below lists it).
  // The date strip is the approved day navigation; a native Enter in the
  // jump form is not reliable in WebKit.
  await calendar.click(await calendar.css(`.date-strip-day[data-date="${yesterday}"]`));
  await calendar.until("return document.body.innerText.includes('no note for')");
  await calendar.click(await calendar.find("xpath", "//button[contains(normalize-space(), \"Create\") and contains(normalize-space(), \"'s note\")]"));
  await calendar.until(dailyDay(yesterday));
  assert.deepEqual(await dailyFiles(), [DAILY, `Daily/${yesterday}.md`, `Daily/${today}.md`].sort());
  await calendar.click(await calendar.button("Today"));
  await calendar.until(dailyDay(today));
  assert.equal((await dailyFiles()).length, 3, "going back to today does not make another note");
  await calendar.click(await calendar.button("Timeline"));
  await calendar.until("return document.querySelectorAll('.daily-outliner .daily-day').length === 3");
  assert.deepEqual(
    await calendar.run("return [...document.querySelectorAll('.daily-outliner .daily-day')].map((section) => section.dataset.date)"),
    [today, yesterday, "2026-12-05"].sort().reverse());
  // The view choice is kept on the device; leave it as found.
  await calendar.click(await calendar.button("Editor"));
  await calendar.until(dailyDay(today));

  // WEB-02 desktop: typing into today's empty day saves exactly once, however
  // many save cycles run, and never reports the text as lost. The empty note
  // is one empty paragraph with the caret; there is no Add text button.
  {
    const todayPath = `Daily/${today}.md`;
    assert.equal(await calendar.run("return document.querySelectorAll('button').length > 0 && ![...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Add text')"), true,
      "no Add text button on desktop either (COMPONENTS: click anywhere and type)");
    await calendar.until("return document.activeElement?.closest(\"[aria-label='Note text']\") != null || document.querySelector('.preview .ProseMirror') !== null");
    const field = await calendar.css(".preview .ProseMirror");
    await calendar.type(field, "Plan the day with Zoë");
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await calendar.type(field, ESCAPE);
      await calendar.until("return document.querySelector('p.status')?.textContent === 'Saved.'").catch(async (error) => {
        // Seen once in CI (December 23): say what the window and the file held.
        const seen = await calendar.run("return JSON.stringify({ status: document.querySelector('p.status')?.textContent, alerts: [...document.querySelectorAll('[role=alert]')].map((one) => one.textContent), text: document.querySelector('.preview .ProseMirror')?.textContent, focus: document.activeElement?.className })");
        throw new Error(`${error.message} (save ${cycle + 1}): ${seen}, file ${JSON.stringify(await readFile(join(dailyVault, todayPath), "utf8"))}`);
      });
    }
    assert.equal(await readFile(join(dailyVault, todayPath), "utf8"), `---\ndate: ${today}\n---\nPlan the day with Zoë\n`,
      "the typed pending text reaches the file exactly once");
    assert.equal(await calendar.run("return document.querySelector('[role=alert]')?.textContent?.includes('Your text was not saved') ?? false"), false,
      "saved text is never reported as lost");
  }

  // A rendered tasks block lists matches in the native rich editor and
  // ticking one completes through the shared planner (mark, completion
  // stamp, and the recurring task's next occurrence); the query source
  // is untouched and remains editable.
  {
    await calendar.goTo(DESKTOP_QUERY);
    await calendar.until(`return document.querySelector('.note-header[data-path="${DESKTOP_QUERY}"]') !== null`);
    await calendar.until("return document.querySelector('.preview .ProseMirror') !== null || document.querySelector('.note-header') !== null");
    await previewView(calendar);
    await calendar.until("return document.querySelector('.task-query') !== null");
    let rows = 0;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      rows = await calendar.run("return document.querySelectorAll('.task-query .trow').length");
      if (rows) break;
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.ok(rows, `rendered query: ${await calendar.run("return document.querySelector('.task-query')?.textContent")}`);
    assert.deepEqual(
      await calendar.run("return [...document.querySelectorAll('.task-query .ttl')].map((node) => node.textContent)"),
      ["Desktop query task", "Other desktop task"]);
    assert.equal(await calendar.run("return document.querySelector('.task-query [role=checkbox]')?.getAttribute('aria-label')"),
      "Desktop query task: To do");
    const todayIso = await calendar.run(`
      const now = new Date();
      return now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0") + "-" + String(now.getDate()).padStart(2, "0");
    `);
    await calendar.click(await calendar.css(".task-query [role=checkbox]"));
    const nextDue = nextWeeklyDue("2026-12-11", todayIso);
    const expected =
      "- [x] Desktop query task [due:: 2026-12-11] [repeat:: every week] #task [completion:: " + todayIso + "]\n" +
      "- [ ] Desktop query task [due:: " + nextDue + "] [repeat:: every week] #task\n" +
      "- [ ] Other desktop task #task\n";
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (await readFile(join(dailyVault, DESKTOP_TASKS), "utf8") === expected) break;
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.equal(await readFile(join(dailyVault, DESKTOP_TASKS), "utf8"), expected,
      "ticking a query result completes through the planner and spawns the next occurrence");
    assert.equal(await readFile(join(dailyVault, DESKTOP_QUERY), "utf8"), DESKTOP_QUERY_SOURCE);
  }

  // Objects (December 13): a vault with no definitions. Settings -> Objects
  // defines Person by name, plural and fields; the core derives the folder,
  // writes the generated template definition and the base beside People/,
  // New object applies the template, editing the definition adds a field to
  // template and base in step, and renaming updates type:, the folder and
  // the base filter. Every other file stays as it was.
  await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  session = undefined;
  const objectsVault = join(workspace, "objects-vault");
  const objectsState = join(workspace, "objects-recovery");
  for (const [path, text] of Object.entries(fixture)) {
    await mkdir(dirname(join(objectsVault, path)), { recursive: true });
    await writeFile(join(objectsVault, path), encode(text));
  }
  await mkdir(objectsState, { mode: 0o700 });
  await chmod(objectsState, 0o700);
  const objectsWrapper = join(workspace, "pkm-desktop-objects");
  await writeFile(objectsWrapper, `#!/bin/sh\nexport PKM_TEST_RECOVERY_STATE='${objectsState}'\nexec '${desktopBinary}' '${objectsVault}' --allow-write\n`);
  await chmod(objectsWrapper, 0o755);
  const objectsOriginal = await files(objectsVault);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: objectsWrapper } } },
  })).sessionId;
  const objectsWindow = new Window(session);
  await objectsWindow.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
  await objectsWindow.until("return document.querySelector('.explorer-head .seg') !== null");
  assert.equal(await objectsWindow.run("return document.querySelector('.side button.new-obj-arrow') !== null"), true, "without types the arrow offers the files a notebook can hold");
  await objectsWindow.until("return document.querySelector('.side button.new-obj[aria-label=\"New note\"]') !== null");
  const inDialog = (name, text) => `//*[@aria-label='${name}' and (self::dialog or self::section)]//button[normalize-space()='${text}']`;
  const typeCommand = async (command, request) => {
    const answer = await objectsWindow.invoke(command, { request });
    assert.equal(answer.error, undefined, JSON.stringify(answer));
    return answer.ok;
  };
  const revisionOf = async (path) => (await objectsWindow.invoke("object_template_file", { path })).ok.revision;
  const propertiesOf = async (name) => (await objectsWindow.invoke("object_types")).ok.types.find((type) => type.name === name).properties;
  // Types are edited in object notebooks; a folder vault has no page for them.
  await objectsWindow.click(await objectsWindow.css("button[aria-label='Settings']"));
  await objectsWindow.find("xpath", inDialog("Settings", "Daily notes"));
  assert.equal(await objectsWindow.run("return [...document.querySelectorAll('.settings-workspace nav button')].some((one) => one.textContent.trim() === 'Objects')"), false);
  await objectsWindow.click(await objectsWindow.css("button[aria-label='Close settings']"));
  const properties = [
    { key: "company", kind: "text" }, { key: "met", kind: "date" },
    { key: "active", kind: "checkbox", default: true },
  ];
  await typeCommand("create_object_type", { name: "Person", plural: "People", icon: "user", properties });
  const templatePath = join(objectsVault, TEMPLATE);
  const templateText = await readFile(templatePath, "utf8");
  assert.match(templateText, /frostflake:\n  plural: People\n/);
  assert.match(templateText, /\nactive: true\n/);
  assert.match(await readFile(join(objectsVault, "People/Person.base"), "utf8"), /type == "Person"/);
  const templateBytes = await readFile(templatePath);
  // The core refuses a key with a space, in words, and writes nothing.
  const refused = await objectsWindow.invoke("update_object_type", { request: { type: "Person", name: "Person", plural: "People", icon: "user",
    properties: [...await propertiesOf("Person"), { key: "bad key", kind: "text" }], expected_revision: await revisionOf(TEMPLATE) } });
  assert.match(JSON.stringify(refused.error ?? ""), /bad key/);
  assert.ok((await readFile(templatePath)).equals(templateBytes), "a refused edit writes nothing");

  // A conditional section in the type template renders through the same Knap
  // engine as the web and MCP hosts.
  const knapTemplate = templateText + "\n{% if active %}Active: yes{% endif %}\n";
  await writeFile(templatePath, knapTemplate);
  // The window starts again with the type there.
  await objectsWindow.run("location.reload()");
  await objectsWindow.until("return document.querySelector('.explorer-head .seg') !== null");

  // New object: from the sidebar button, the note is made from the template
  // as soon as a type is picked; no title/frontmatter form appears first.
  await objectsWindow.until("return document.querySelector('.side button.new-obj-arrow') !== null");
  await objectsWindow.click(await objectsWindow.css('.side button.new-obj-arrow'));
  await objectsWindow.until("return document.querySelectorAll('.new-object-menu button').length > 0");
  await objectsWindow.run("document.querySelector('.new-object-menu button')?.focus()");
  await objectsWindow.click(await objectsWindow.find("xpath", "//*[@role='menu']//button[normalize-space()='Person']"));
  const ada = "People/Untitled person.md";
  await objectsWindow.until(`return document.querySelector('.note-header[data-path="${ada}"]') !== null`);
  assert.equal(await objectsWindow.run("return document.querySelector('dialog.new-object[open]') !== null"), false,
    "choosing a type creates at once, with no form");
  await objectsWindow.until("return window.getSelection()?.toString() === 'Untitled person'");
  const adaText = await readFile(join(objectsVault, ada), "utf8");
  assert.match(adaText, /Active: yes/, "a conditional section renders through Knap on desktop");
  assert.match(adaText, /type: Person\n/);
  assert.match(adaText, /company:\n/, "empty keys stay for the properties card");
  assert.match(adaText, /met:\n/);
  assert.match(adaText, /active: true\n/);
  assert.ok(!adaText.includes("frostflake:"), "definition keys never leak into objects");
  const afterObject = await files(objectsVault);
  // First define records the vault-wide property types in Obsidian's file.
  const registry = await readFile(join(objectsVault, ".obsidian/types.json"), "utf8");
  assert.match(registry, /"met": "date"/);
  assert.match(registry, /"active": "checkbox"/);
  for (const path of [TEMPLATE, ada, "People/Person.base", ".obsidian/types.json"]) {
    assert.ok(afterObject[path], `${path} was written`);
    delete afterObject[path];
  }
  assert.deepEqual(afterObject, objectsOriginal, "the definition, the object, its base, and the property registry are the only changes");
  // A second pick of the same type gets a unique title instead of a refusal
  // form; the explorer's Objects list still opens the base.
  await objectsWindow.click(await objectsWindow.css('.side button.new-obj-arrow'));
  await objectsWindow.until("return document.querySelectorAll('.new-object-menu button').length > 0");
  await objectsWindow.click(await objectsWindow.find("xpath", "//*[@role='menu']//button[normalize-space()='Person']"));
  const second = "People/Untitled person 2.md";
  await objectsWindow.until(`return document.querySelector('.note-header[data-path="${second}"]') !== null`);
  assert.match(await readFile(join(objectsVault, second), "utf8"), /type: Person\n/);
  await objectsWindow.click(await objectsWindow.find("xpath", "//div[@aria-label='Explorer mode']/button[normalize-space()='Databases']"));
  // The Databases list is a lazy chunk: wait for its row before clicking it.
  await objectsWindow.until("return document.querySelector(\"nav[aria-label='Databases'] button[data-base='People/Person.base']\") !== null");
  await objectsWindow.click(await objectsWindow.css("nav[aria-label='Databases'] button[data-base='People/Person.base']"));
  await objectsWindow.until(`return [...document.querySelectorAll('table.bv-table tbody tr[data-path]')].map((row) => row.dataset.path).includes('${ada}')`);

  // Add a field: the template gains its line and the base its column.
  await typeCommand("update_object_type", { type: "Person", name: "Person", plural: "People", icon: "user",
    properties: [...await propertiesOf("Person"), { key: "rating", kind: "number" }], expected_revision: await revisionOf(TEMPLATE) });
  assert.match(await readFile(templatePath, "utf8"), /\nrating:\n/);
  assert.match(await readFile(join(objectsVault, "People/Person.base"), "utf8"), /- rating\n/);

  // Rename the type: her type line changes, her folder moves, and the base filter follows.
  await typeCommand("rename_object_type", { type: "Person", new_name: "Contact", expected_revision: await revisionOf(TEMPLATE) });
  const movedAda = "Contacts/Untitled person.md";
  const movedText = await readFile(join(objectsVault, movedAda), "utf8");
  assert.match(movedText, /type: Contact\n/);
  assert.match(movedText, /company:\n/);
  assert.match(await readFile(join(objectsVault, "Contacts/Contact.base"), "utf8"), /type == "Contact"/);
  assert.match(await readFile(join(objectsVault, "Templates/Contact.md"), "utf8"), /frostflake:\n  plural: Contacts\n/);
  await objectsWindow.click(await objectsWindow.find("xpath", "//div[@aria-label='Explorer mode']/button[normalize-space()='Files']"));

  // Rename and delete on a synthetic vault through the app's own commands
  // (the NoteHost renameNote/deleteNote/planDelete path), then the same
  // writes refused while the vault is read-only.
  await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  session = undefined;
  const renameVault = join(workspace, "rename-vault");
  const renameState = join(workspace, "rename-batch");
  await mkdir(join(renameVault, "Links"), { recursive: true });
  await mkdir(renameState, { mode: 0o700 });
  const renameTargetText = "# Target note\n";
  const renameLinkerText = "See [[Target note]] and [md](Target%20note.md).\n";
  await writeFile(join(renameVault, "Links/Target note.md"), encode(renameTargetText));
  await writeFile(join(renameVault, "Links/Linker.md"), encode(renameLinkerText));
  const renameWrapper = join(workspace, "pkm-desktop-rename");
  await writeFile(renameWrapper, `#!/bin/sh\nexport PKM_BATCH_STATE='${renameState}'\nexec '${desktopBinary}' '${renameVault}' --allow-write\n`);
  await chmod(renameWrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: renameWrapper } } },
  })).sessionId;
  const renamer = new Window(session);
  await renamer.until("return document.querySelector('.brand small')?.textContent.length > 0");
  // Rename within the folder: the inbound links follow, byte-exactly.
  const renamedSnap = await renamer.invoke("read_note", { path: "Links/Target note.md" });
  assert.ok(renamedSnap.ok, JSON.stringify(renamedSnap));
  const renamed = await (async () => {
    const preview = await renamer.invoke("preview_batch", { request: {
      batch_id: "rename-preview",
      items: [{ item_id: "move", path: "Links/Target note.md", operation: {
        kind: "move", expected_revision: renamedSnap.ok.revision,
        new_path: "Links/Renamed note.md", link_updates: [] } }],
    } });
    assert.equal(preview.ok?.items[0].status, "would_apply", JSON.stringify(preview));
    return renamer.invoke("apply_batch", { request: {
      batch_id: "rename-apply",
      items: [{ item_id: "move", path: "Links/Target note.md", operation: {
        kind: "move", expected_revision: renamedSnap.ok.revision,
        new_path: "Links/Renamed note.md", link_updates: preview.ok.items[0].link_updates ?? [] } }],
    } });
  })();
  assert.equal(renamed.ok?.items[0].status, "applied", JSON.stringify(renamed));
  assert.equal(await readFile(join(renameVault, "Links/Renamed note.md"), "utf8"), renameTargetText);
  assert.equal(await readFile(join(renameVault, "Links/Linker.md"), "utf8"),
    "See [[Renamed note]] and [md](Renamed%20note.md).\n", "inbound links rewritten on rename");
  // Delete: the preview lists the broken link and writes nothing; the
  // apply removes only at the expected revision and reports it.
  const deleteSnap = await renamer.invoke("read_note", { path: "Links/Renamed note.md" });
  assert.ok(deleteSnap.ok, JSON.stringify(deleteSnap));
  const deletePreview = await renamer.invoke("preview_batch", { request: {
    batch_id: "delete-preview",
    items: [{ item_id: "delete", path: "Links/Renamed note.md", operation: {
      kind: "delete", expected_revision: deleteSnap.ok.revision } }],
  } });
  assert.equal(deletePreview.ok?.items[0].status, "would_apply", JSON.stringify(deletePreview));
  assert.equal(deletePreview.ok.items[0].broken_links?.length, 2, JSON.stringify(deletePreview));
  assert.ok((await readFile(join(renameVault, "Links/Renamed note.md"), "utf8")) === renameTargetText,
    "the delete preview wrote nothing");
  const deleted = await renamer.invoke("apply_batch", { request: {
    batch_id: "delete-apply",
    items: [{ item_id: "delete", path: "Links/Renamed note.md", operation: {
      kind: "delete", expected_revision: deleteSnap.ok.revision } }],
  } });
  assert.equal(deleted.ok?.items[0].status, "applied", JSON.stringify(deleted));
  assert.equal(deleted.ok.items[0].broken_links?.length, 2, JSON.stringify(deleted));
  assert.ok(!(await readFile(join(renameVault, "Links/Renamed note.md"), "utf8").catch(() => null)),
    "the note left its path");
  // The delete moved it to the trash; list, restore, byte-identical.
  assert.equal(deleted.ok.items[0].trash_path, ".trash/Links/Renamed note.md", JSON.stringify(deleted));
  assert.equal(await readFile(join(renameVault, ".trash/Links/Renamed note.md"), "utf8"), renameTargetText,
    "the trashed bytes are identical");
  const trashList = await renamer.invoke("list_trash");
  assert.equal(trashList.ok.length, 1, JSON.stringify(trashList));
  assert.equal(trashList.ok[0].original_path, "Links/Renamed note.md", JSON.stringify(trashList));
  const restored = await renamer.invoke("restore_from_trash", { trashPath: ".trash/Links/Renamed note.md" });
  assert.equal(restored.ok.path, "Links/Renamed note.md", JSON.stringify(restored));
  assert.equal(await readFile(join(renameVault, "Links/Renamed note.md"), "utf8"), renameTargetText,
    "restore is byte-identical");
  // Delete forever removes the entry for good (after a fresh delete).
  const reSnap = await renamer.invoke("read_note", { path: "Links/Renamed note.md" });
  assert.ok(reSnap.ok, JSON.stringify(reSnap));
  const reDeleted = await renamer.invoke("apply_batch", { request: {
    batch_id: "delete-again", items: [{ item_id: "delete", path: "Links/Renamed note.md", operation: {
      kind: "delete", expected_revision: reSnap.ok.revision } }], } });
  assert.equal(reDeleted.ok?.items[0].status, "applied", JSON.stringify(reDeleted));
  const forever = await renamer.invoke("delete_forever", { trashPath: ".trash/Links/Renamed note.md" });
  assert.equal(forever.error, undefined, JSON.stringify(forever));
  assert.ok(!(await readFile(join(renameVault, ".trash/Links/Renamed note.md"), "utf8").catch(() => null)),
    "deleted forever");
  assert.equal(await readFile(join(renameVault, "Links/Linker.md"), "utf8"),
    "See [[Renamed note]] and [md](Renamed%20note.md).\n", "the linking note is untouched");
  // Pinned notes through the desktop commands: pin, list, a duplicate
  // refused, and the entry following a batch rename and delete.
  const pinnedList = await renamer.invoke("list_pinned");
  assert.deepEqual(pinnedList.ok.pinned, [], JSON.stringify(pinnedList));
  const pinLinker = await renamer.invoke("pin_note", {
    path: "Links/Linker.md", position: null, revision: pinnedList.ok.revision });
  assert.equal(pinLinker.error, undefined, JSON.stringify(pinLinker));
  assert.deepEqual(pinLinker.ok.pinned, [{ path: "Links/Linker.md", missing: false }]);
  assert.equal(await readFile(join(renameVault, ".frostflake/pinned.json"), "utf8"),
    '{\n  "pinned": [\n    "Links/Linker.md"\n  ]\n}\n');
  const pinDuplicate = await renamer.invoke("pin_note", {
    path: "Links/Linker.md", position: null, revision: pinLinker.ok.revision });
  assert.equal(pinDuplicate.error?.code, "already_pinned", JSON.stringify(pinDuplicate));
  const linkerSnap = await renamer.invoke("read_note", { path: "Links/Linker.md" });
  assert.ok(linkerSnap.ok, JSON.stringify(linkerSnap));
  const linkerPreview = await renamer.invoke("preview_batch", { request: {
    batch_id: "pinned-rename-preview",
    items: [{ item_id: "move", path: "Links/Linker.md", operation: {
      kind: "move", expected_revision: linkerSnap.ok.revision,
      new_path: "Links/Edited linker.md", link_updates: [] } }],
  } });
  assert.equal(linkerPreview.ok?.items[0].status, "would_apply", JSON.stringify(linkerPreview));
  const linkerRenamed = await renamer.invoke("apply_batch", { request: {
    batch_id: "pinned-rename-apply",
    items: [{ item_id: "move", path: "Links/Linker.md", operation: {
      kind: "move", expected_revision: linkerSnap.ok.revision,
      new_path: "Links/Edited linker.md", link_updates: linkerPreview.ok.items[0].link_updates ?? [] } }],
  } });
  assert.equal(linkerRenamed.ok?.items[0].status, "applied", JSON.stringify(linkerRenamed));
  const afterPinRename = await renamer.invoke("list_pinned");
  assert.deepEqual(afterPinRename.ok.pinned, [{ path: "Links/Edited linker.md", missing: false }],
    JSON.stringify(afterPinRename));
  const editedSnap = await renamer.invoke("read_note", { path: "Links/Edited linker.md" });
  assert.ok(editedSnap.ok, JSON.stringify(editedSnap));
  const editedDeleted = await renamer.invoke("apply_batch", { request: {
    batch_id: "pinned-delete",
    items: [{ item_id: "delete", path: "Links/Edited linker.md", operation: {
      kind: "delete", expected_revision: editedSnap.ok.revision } }],
  } });
  assert.equal(editedDeleted.ok?.items[0].status, "applied", JSON.stringify(editedDeleted));
  const afterPinDelete = await renamer.invoke("list_pinned");
  assert.deepEqual(afterPinDelete.ok.pinned, [], JSON.stringify(afterPinDelete));
  assert.equal(await readFile(join(renameVault, ".frostflake/pinned.json"), "utf8"),
    '{"pinned": []}\n');
  // Read-only: the same delete is refused and the file's bytes stay.
  await writeFile(join(renameVault, "Links/Keep me.md"), encode("# Keep me\n"));
  await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  session = undefined;
  const renameRoWrapper = join(workspace, "pkm-desktop-rename-ro");
  await writeFile(renameRoWrapper, `#!/bin/sh\nexport PKM_BATCH_STATE='${renameState}'\nexec '${desktopBinary}' '${renameVault}'\n`);
  await chmod(renameRoWrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: renameRoWrapper } } },
  })).sessionId;
  const roWindow = new Window(session);
  await roWindow.until("return document.querySelector('.brand small')?.textContent.length > 0");
  // The pin writes refuse read-only and the pin file stays byte-identical.
  const roPinList = await roWindow.invoke("list_pinned");
  assert.deepEqual(roPinList.ok.pinned, [], JSON.stringify(roPinList));
  const roPin = await roWindow.invoke("pin_note", {
    path: "Links/Keep me.md", position: null, revision: roPinList.ok.revision });
  assert.equal(roPin.error?.code, "read_only", JSON.stringify(roPin));
  assert.equal(await readFile(join(renameVault, ".frostflake/pinned.json"), "utf8"),
    '{"pinned": []}\n', "a read-only pin changes nothing");
  const roSnap = await roWindow.invoke("read_note", { path: "Links/Keep me.md" });
  assert.ok(roSnap.ok, JSON.stringify(roSnap));
  const roDelete = await roWindow.invoke("apply_batch", { request: {
    batch_id: "delete-readonly",
    items: [{ item_id: "delete", path: "Links/Keep me.md", operation: {
      kind: "delete", expected_revision: roSnap.ok.revision } }],
  } });
  // The Tauri command itself refuses while read-only (the batch outcome
  // never lands); either refusal proves the file stays untouched.
  assert.ok(roDelete.error?.code === "read_only"
    || (roDelete.ok?.items[0].status === "rejected" && roDelete.ok.items[0].reason === "read_only"),
    JSON.stringify(roDelete));
  assert.equal(await readFile(join(renameVault, "Links/Keep me.md"), "utf8"),
    "# Keep me\n", "a read-only delete changes nothing");
  // T5/T5b: plain-note creation and attachment import through the app's
  // own commands, on a fresh copy. create_note plans in the core and
  // writes through the batch path; a second create is `exists`; import
  // picks the folder and a unique name, never overwriting, and refuses
  // while read-only (a vault opened without --allow-write below).
  await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  session = undefined;
  const t5Vault = join(workspace, "t5-vault");
  const t5State = join(workspace, "t5-recovery");
  for (const [path, text] of Object.entries(fixture)) {
    await mkdir(dirname(join(t5Vault, path)), { recursive: true });
    await writeFile(join(t5Vault, path), encode(text));
  }
  await mkdir(t5State, { mode: 0o700 });
  await chmod(t5State, 0o700);
  const t5Wrapper = join(workspace, "pkm-desktop-t5");
  await writeFile(t5Wrapper, `#!/bin/sh\nexport PKM_TEST_RECOVERY_STATE='${t5State}'\nexec '${desktopBinary}' '${t5Vault}' --allow-write\n`);
  await chmod(t5Wrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: t5Wrapper } } },
  })).sessionId;
  const t5 = new Window(session);
  await t5.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
  const t5Original = await files(t5Vault);

  // create_note: bytes equal MCP create_note for the same request (the
  // profile is the plain default here: `# <title>` plus the body).
  const createdNote = await t5.invoke("create_note", {
    request: { title: "T5 plain note", body: "Hello body.\n" },
  });
  assert.equal(createdNote.error, undefined, JSON.stringify(createdNote));
  assert.equal(createdNote.ok.path, "T5 plain note.md");
  assert.equal(await readFile(join(t5Vault, "T5 plain note.md"), "utf8"), "# T5 plain note\n\nHello body.\n");
  const again = await t5.invoke("create_note", {
    request: { title: "T5 plain note", body: "Hello body.\n" },
  });
  assert.equal(again.error?.code, "exists", JSON.stringify(again));

  // import_attachment: a synthetic PNG and PDF land in Attachments/ with
  // exact bytes; a second import of the same name gets ` 1`, never an overwrite.
  const pngBytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), encode(" synthetic png")]);
  const pdfBytes = encode("%PDF-1.7 synthetic pdf\n");
  const b64 = (bytes) => bytes.toString("base64");
  const imp1 = await t5.invoke("import_attachment", {
    request: { name: "pixel.png", bytesBase64: b64(pngBytes) },
  });
  assert.equal(imp1.error, undefined, JSON.stringify(imp1));
  assert.equal(imp1.ok.path, "Attachments/pixel.png");
  assert.equal(imp1.ok.embed, "![[Attachments/pixel.png]]");
  assert.ok((await readFile(join(t5Vault, "Attachments/pixel.png"))).equals(pngBytes));
  const imp2 = await t5.invoke("import_attachment", {
    request: { name: "pixel.png", bytesBase64: b64(pngBytes) },
  });
  assert.equal(imp2.ok.path, "Attachments/pixel 1.png");
  const impPdf = await t5.invoke("import_attachment", {
    request: { name: "doc.pdf", folder: "Research", bytesBase64: b64(pdfBytes) },
  });
  assert.equal(impPdf.ok.path, "Research/doc.pdf");
  assert.ok((await readFile(join(t5Vault, "Research/doc.pdf"))).equals(pdfBytes));
  // Traversal names are refused.
  const bad = await t5.invoke("import_attachment", {
    request: { name: "../evil.png", bytesBase64: b64(pngBytes) },
  });
  assert.equal(bad.error?.code, "invalid_attachment_name", JSON.stringify(bad));

  // import_paths (system drop): bytes exact, a second drop gets a new name,
  // and a symlinked file is refused.
  const dropDir = join(workspace, "drop-src");
  await mkdir(dropDir, { recursive: true });
  await writeFile(join(dropDir, "drop.png"), pngBytes);
  await writeFile(join(dropDir, "report.pdf"), pdfBytes);
  const dropped1 = await t5.invoke("import_paths", {
    request: { paths: [join(dropDir, "drop.png")], folder: "Research" },
  });
  assert.equal(dropped1.error, undefined, JSON.stringify(dropped1));
  assert.equal(dropped1.ok[0].path, "Research/drop.png");
  assert.ok((await readFile(join(t5Vault, "Research/drop.png"))).equals(pngBytes));
  const dropped2 = await t5.invoke("import_paths", {
    request: { paths: [join(dropDir, "drop.png")], folder: "Research" },
  });
  assert.equal(dropped2.ok[0].path, "Research/drop 1.png");
  const droppedPdf = await t5.invoke("import_paths", {
    request: { paths: [join(dropDir, "report.pdf")], folder: "Research" },
  });
  assert.equal(droppedPdf.ok[0].path, "Research/report.pdf");
  // A file too long for one message comes piece by piece; a cut-off one leaves nothing.
  const upload = async (name, size, pieces) => {
    const { ok: id, error } = await t5.invoke("upload_start", { request: { name, size, folder: "Research", notePath: null }, deviceSetting: null });
    assert.equal(error, undefined, JSON.stringify(error));
    for (const piece of pieces) assert.equal((await t5.invoke("upload_piece", { id, bytesBase64: Buffer.from(piece).toString("base64") })).ok, true);
    return t5.invoke("upload_finish", { id });
  };
  assert.equal((await upload("cut.bin", 9, ["abc"])).error.code, "copy_incomplete");
  assert.equal((await upload("long.bin", 6, ["abc", "def"])).ok.path, "Research/long.bin");
  assert.equal(await readFile(join(t5Vault, "Research/long.bin"), "utf8"), "abcdef");
  // Only the T5 files changed.
  const t5After = await files(t5Vault);
  for (const path of Object.keys(t5Original)) assert.equal(t5After[path], t5Original[path], path);
  const t5New = Object.keys(t5After).filter((path) => !(path in t5Original)).sort();
  assert.deepEqual(t5New, [
    "Attachments/pixel 1.png", "Attachments/pixel.png", "Research/doc.pdf",
    "Research/drop 1.png", "Research/drop.png", "Research/long.bin", "Research/report.pdf", "T5 plain note.md",
  ].sort());

  // A native drop over the second editor imports once and leaves the main note byte-identical.
  const sideImage = join(dropDir, "side.png");
  await writeFile(sideImage, pngBytes);
  // The host commands above write outside the workspace's explorer callbacks.
  await t5.run("window.location.reload()");
  await t5.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
  await t5.goTo(DAILY);
  await t5.until("return document.querySelector('.doc .note-header')?.dataset.path === arguments[0]", DAILY);
  await t5.until("return document.querySelector('nav[aria-label=\"Files\"] button[data-open-path=\"T5 plain note.md\"]') !== null");
  const secondNote = await t5.css('nav[aria-label="Files"] button[data-open-path="T5 plain note.md"]');
  await t5.run("arguments[0].dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter', ctrlKey: true }));", { [ELEMENT]: secondNote });
  // The panel slides in with the paragraph already in it: a place measured on the way is another one a moment later.
  await t5.until(`const box = document.querySelector('.beside-editor .preview [data-unit=paragraph]')?.getBoundingClientRect();
    const place = box && [box.left, box.top, box.width].join();
    const still = !!place && window.dropPlace?.place === place && performance.now() - window.dropPlace.since > 250;
    if (window.dropPlace?.place !== place) window.dropPlace = { place, since: performance.now() };
    return still`);
  await t5.run(`const preview = document.querySelector('.beside-editor .preview');
    const paragraph = preview.querySelector('[data-unit=paragraph]');
    paragraph.scrollIntoView({ block: 'center' });
    const box = paragraph.getBoundingClientRect();
    window.dispatchEvent(new CustomEvent('pkm-import-paths', { detail: {
      paths: [arguments[0]], x: box.left + 2, y: box.top + box.height / 2, preview,
    } }));`, sideImage);
  let afterDrop = "";
  for (let attempt = 0; attempt < 100; attempt++) {
    afterDrop = await readFile(join(t5Vault, "T5 plain note.md"), "utf8");
    if (afterDrop.includes("Attachments/side.png")) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.equal(afterDrop.replace("![[Attachments/side.png]]", ""), "# T5 plain note\n\nHello body.\n");
  assert.deepEqual(await readFile(join(t5Vault, DAILY)), encode(fixture[DAILY]));
  assert.deepEqual(await readFile(join(t5Vault, "Attachments/side.png")), pngBytes);
  assert.deepEqual((await readdir(join(t5Vault, "Attachments"))).sort(), ["pixel 1.png", "pixel.png", "side.png"]);

  // A file let go under the last line goes to the end of the note.
  const noteText = async (wanted) => {
    let text = "";
    for (let attempt = 0; attempt < 100; attempt++) {
      text = await readFile(join(t5Vault, "T5 plain note.md"), "utf8");
      if (wanted.test(text)) return text;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`The note never got ${wanted}: ${JSON.stringify(text)}; ${await t5.status()}`);
  };
  const endImage = join(dropDir, "end.png");
  await writeFile(endImage, pngBytes);
  await t5.run(`const preview = document.querySelector('.beside-editor .preview');
    const box = preview.querySelector('.ProseMirror').getBoundingClientRect();
    window.dispatchEvent(new CustomEvent('pkm-import-paths', { detail: {
      paths: [arguments[0]], x: box.left + 40, y: box.bottom + 200, preview,
    } }));`, endImage);
  assert.match(await noteText(/end\.png/), /Hello body\.\n\n!\[\[Attachments\/end\.png\]\]\n$/);

  // Two let go one right after the other: the note changes while the second is still copied, and both land.
  const pair = ["one.png", "two.png"].map((name) => join(dropDir, name));
  for (const image of pair) await writeFile(image, pngBytes);
  await t5.run(`const preview = document.querySelector('.beside-editor .preview');
    const box = preview.querySelector('.ProseMirror').getBoundingClientRect();
    for (const path of arguments[0]) window.dispatchEvent(new CustomEvent('pkm-import-paths', { detail: {
      paths: [path], x: box.left + 40, y: box.bottom + 200, preview,
    } }));`, pair);
  await noteText(/!\[\[Attachments\/one\.png\]\]/);
  await noteText(/!\[\[Attachments\/two\.png\]\]/);

  // A picture on the system clipboard, pasted with the keyboard, lands in the note.
  await t5.run(`const copy = document.createElement('button');
    copy.id = 'copy-picture';
    copy.style.cssText = 'position:fixed;left:40%;top:40%;width:80px;height:40px;z-index:99999';
    copy.onclick = () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 8;
      canvas.getContext('2d').fillRect(0, 0, 8, 8);
      const blob = new Promise((done) => canvas.toBlob(done, 'image/png'));
      // As a browser copies one: the picture and the page's words for it.
      const html = new Blob(['<img src="https://example.org/a.png" alt="A">'], { type: 'text/html' });
      navigator.clipboard.write([new ClipboardItem({ 'image/png': blob, 'text/html': html })])
        .then(() => { copy.dataset.done = 'yes'; }, (error) => { copy.dataset.done = String(error); });
    };
    document.body.append(copy);`);
  await t5.click(await t5.css("#copy-picture"));
  assert.equal(await t5.until("return document.querySelector('#copy-picture').dataset.done"), "yes");
  await t5.run("document.querySelector('#copy-picture').remove()");
  const native = await t5.call("POST", "/execute/async", {
    script: `const done = arguments[arguments.length - 1];
      window.__TAURI_INTERNALS__.invoke('clipboard_picture')
        .then((bytes) => done([...new Uint8Array(bytes).slice(1, 4)]), (error) => done(String(error)));`, args: [],
  });
  assert.deepEqual(native, [0x50, 0x4e, 0x47], "the app reads the clipboard's picture as PNG");
  await t5.click(await t5.css(".beside-editor .preview [data-unit=paragraph]"));
  await t5.type(await t5.css(".beside-editor .preview .ProseMirror"), "\uE009v\uE000");
  await noteText(/!\[\[Attachments\/(?!side|end|one|two)[^\]]+\.png\]\]/);
  // WebKitGTK names a JPEG it cannot read as a file of no bytes; the app then reads the clipboard itself.
  await t5.run(`const clip = new DataTransfer();
    clip.items.add(new File([], 'empty.png', { type: 'image/png' }));
    document.querySelector('.beside-editor .preview .ProseMirror')
      .dispatchEvent(new ClipboardEvent('paste', { clipboardData: clip, bubbles: true, cancelable: true }));`);
  await noteText(/!\[\[Attachments\/Pasted image\.png\]\]/);
  assert.deepEqual([...(await readFile(join(t5Vault, "Attachments/Pasted image.png"))).subarray(1, 4)], [0x50, 0x4e, 0x47]);

  // Read-only: a vault opened without --allow-write refuses both creates.
  await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  session = undefined;
  const roVault = join(workspace, "ro-vault");
  for (const [path, text] of Object.entries(fixture)) {
    await mkdir(dirname(join(roVault, path)), { recursive: true });
    await writeFile(join(roVault, path), encode(text));
  }
  const roWrapper = join(workspace, "pkm-desktop-ro");
  await writeFile(roWrapper, `#!/bin/sh\nexec '${desktopBinary}' '${roVault}'\n`);
  await chmod(roWrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: roWrapper } } },
  })).sessionId;
  const ro = new Window(session);
  await ro.until("return document.querySelector('.brand small')?.textContent === 'Read-only'");
  const roCreate = await ro.invoke("create_note", { request: { title: "Nope" } });
  assert.equal(roCreate.error?.code, "read_only", JSON.stringify(roCreate));
  const roImport = await ro.invoke("import_attachment", {
    request: { name: "pixel.png", bytesBase64: b64(pngBytes) },
  });
  assert.equal(roImport.error?.code, "read_only", JSON.stringify(roImport));
  assert.deepEqual(await files(roVault), t5Original, "read-only creates write nothing");

  // Sheets follow-up, in a fresh vault so the byte snapshots above stay exact:
  // formula values are shown without rewriting the CSV, the XLSX export is
  // written outside the vault through the save override, a view-definition
  // edit changes only that key, and a template is generated from the fields
  // of the Base's type through the shared core.
  await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  session = undefined;
  const sheetsVault = join(workspace, "sheets-vault");
  const sheetsState = join(workspace, "sheets-recovery");
  const budgetPath = "Budget.csv";
  const budgetText = "Qty,Price,Total\r\n2,3,=A2*B2\r\n";
  const basePath = "Definitions.base";
  const baseText = 'filters:\n  and:\n    - \'type == "Project"\'\nviews:\n  - type: table\n    name: Projects\n    order:\n      - file.name\n    groupOrder:\n      - status\n';
  await mkdir(sheetsVault, { recursive: true });
  for (const [path, text] of Object.entries({ [budgetPath]: budgetText, [basePath]: baseText })) {
    await mkdir(dirname(join(sheetsVault, path)), { recursive: true });
    await writeFile(join(sheetsVault, path), encode(text));
  }
  await mkdir(sheetsState, { mode: 0o700 });
  await chmod(sheetsState, 0o700);
  const exportPath = join(workspace, "sheet-export.xlsx");
  const sheetsWrapper = join(workspace, "pkm-desktop-sheets");
  await writeFile(sheetsWrapper, "#!/bin/sh\n"
    + `export PKM_TEST_RECOVERY_STATE='${sheetsState}'\n`
    + `export PKM_TEST_SAVE_FILE='${exportPath}'\n`
    + `exec '${desktopBinary}' '${sheetsVault}' --allow-write\n`);
  await chmod(sheetsWrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: sheetsWrapper } } },
  })).sessionId;
  const sheets = new Window(session);
  await sheets.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");

  // 1. The computed value is displayed; the CSV still holds the formula text.
  // The Explorer shows once the host has said which kind of notebook this is.
  await sheets.until(`return document.querySelector("nav[aria-label='Files'] button[title='${budgetPath}']") !== null`);
  await sheets.click(await sheets.css(`nav[aria-label='Files'] button[title='${budgetPath}']`));
  await sheets.until("return document.querySelector('table.sheet-grid') !== null");
  await sheets.until(`return document.querySelector('.sheet-formula-cell[title="=A2*B2"]') !== null`);
  assert.equal(await sheets.run(`return document.querySelector('.sheet-formula-cell[title="=A2*B2"]').textContent`), "6");
  assert.equal(await readFile(join(sheetsVault, budgetPath), "utf8"), budgetText);

  // 2. The XLSX export writes values and formulas outside the vault.
  // Beside the panels the Grid is narrow, and Export is a section of its More menu.
  if (await sheets.run(`return document.querySelector("summary[aria-label='Export']").getClientRects().length > 0`)) {
    await sheets.click(await sheets.css("summary[aria-label='Export']"));
  } else {
    await sheets.click(await sheets.css("summary[aria-label='More']"));
    await sheets.click(await sheets.find("xpath", "//details[@open]//summary[normalize-space()='Export']"));
  }
  await sheets.click(await sheets.find("xpath", "//details[@open]//button[normalize-space()='Export XLSX']"));
  let xlsx = null;
  for (let attempt = 0; attempt < 100 && !xlsx; attempt++) {
    xlsx = await readFile(exportPath).catch(() => null);
    if (!xlsx) await new Promise((done) => setTimeout(done, 100));
  }
  assert.ok(xlsx, "the XLSX export wrote a file outside the vault");
  assert.equal(xlsx.subarray(0, 2).toString(), "PK");
  // Read without a library: this job of the CI has no node modules.
  const sheetXml = execFileSync("python3", ["-c",
    "import sys, zipfile; sys.stdout.write(zipfile.ZipFile(sys.argv[1]).read('xl/worksheets/sheet1.xml').decode())", exportPath], { encoding: "utf8" });
  assert.match(sheetXml, /<c r="C2"[^>]*><f>A2\*B2<\/f><v>6<\/v>/, "the export keeps values and formulas");
  assert.deepEqual(await files(sheetsVault), {
    [budgetPath]: sha256(encode(budgetText)), [basePath]: sha256(encode(baseText)),
  }, "the export never writes into the vault");

  // 3. A view-definition edit patches only the changed key, byte for byte.
  await sheets.click(await sheets.css(`nav[aria-label='Files'] button[title='${basePath}']`));
  await sheets.until("return document.querySelector('.base-view') !== null");
  const openView = async () => {
    await sheets.click(await sheets.css(".bv-tabs [role='tab'][aria-selected='true']"));
    await sheets.until("return document.querySelector('.bv-pop .bv-item') !== null");
  };
  const savedAs = async (wanted) => {
    for (let attempt = 0; attempt < 100 && (await readFile(join(sheetsVault, basePath), "utf8")) !== wanted; attempt += 1) {
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.equal(await readFile(join(sheetsVault, basePath), "utf8"), wanted);
    assert.equal(await readFile(join(sheetsVault, budgetPath), "utf8"), budgetText);
  };
  await openView();
  await sheets.click(await sheets.find("xpath", "//dialog[contains(@class,'bv-pop')]//button[.//*[normalize-space()='Layout and its settings']]"));
  await sheets.until("return document.querySelector('[data-panel=layout]') !== null");
  await sheets.click(await sheets.find("xpath", "//*[@data-panel='layout']//button[normalize-space()='Cards']"));
  const patched = baseText.replace("type: table", "type: cards");
  await savedAs(patched);
  await sheets.type(await sheets.css(".bv-pop"), ESCAPE);
  await sheets.until("return document.querySelector('.bv-pop') === null");

  // 3b. The view's name goes through the same byte-exact patch path.
  await openView();
  await sheets.run(`const field = document.querySelector(".bv-pop input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'Work');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    field.form?.requestSubmit();`);
  await savedAs(patched.replace("name: Projects", "name: Work"));

  // 4. Generate a template from the fields of the Base's type.
  const made = await sheets.invoke("create_object_type", { request: { name: "Project", plural: "Projects", icon: "folder", properties: [{ key: "status", kind: "text" }] } });
  assert.equal(made.error, undefined, JSON.stringify(made));
  const generated = await sheets.invoke("template_from_fields", {
    typeName: "Project", properties: [["status", "text"]],
  });
  assert.equal(generated.error, undefined, JSON.stringify(generated));
  const sheetsTemplatePath = join(sheetsVault, "Templates", "Project.md");
  const sheetsTemplate = await readFile(sheetsTemplatePath, "utf8");
  assert.ok(sheetsTemplate.includes("frostflake:"), "saving the type generates its template definition");
  assert.match(sheetsTemplate, /status:\n/);

  // Templates journey on the native window: list_templates, create_note
  // from a template (full variables + cursor receipt), and insert_template
  // merging frontmatter in one write — all byte-exact against the vault.
  {
    const vaultForTemplates = sheetsVault;
    await mkdir(join(vaultForTemplates, "Templates"), { recursive: true });
    await writeFile(join(vaultForTemplates, "Templates", "Full.md"),
      "---\ncompany: Acme\n---\n\n# {{title}} [{{type}}] {{year}}\n\n{{cursor}}Body {{date}}.\n");
    await writeFile(join(vaultForTemplates, "Target.md"), "---\ntags: [work]\n---\n\n# Target\n\nTail.\n");
    const listed = await sheets.invoke("list_templates", {});
    assert.equal(listed.error, undefined, JSON.stringify(listed));
    // The folder also holds Templates/Project.md from the generate step
    // above, so Full just has to be listed (sorted by path).
    assert.ok(listed.ok.templates.some((entry) => entry.path === "Templates/Full.md"), JSON.stringify(listed.ok));
    const created = await sheets.invoke("create_note", {
      request: { title: "Desktop full", folder: null, body: "", template_path: "Templates/Full.md" },
    });
    assert.equal(created.error, undefined, JSON.stringify(created));
    assert.equal(created.ok.path, "Desktop full.md");
    const createdText = await readFile(join(vaultForTemplates, "Desktop full.md"), "utf8");
    assert.match(createdText, /^---\ncompany: Acme\n---\n\n# Desktop full \[\] \d{4}\n\nBody \d{4}-\d{2}-\d{2}\.\n$/);
    assert.equal(createdText.slice(created.ok.cursor_byte, created.ok.cursor_byte + 4), "Body");
    const targetBefore = await readFile(join(vaultForTemplates, "Target.md"), "utf8");
    const rev = createHash("sha256").update(encode(targetBefore)).digest("hex");
    const atByte = encode(targetBefore.slice(0, targetBefore.indexOf("Tail."))).length;
    const inserted = await sheets.invoke("insert_template", {
      request: {
        path: "Target.md", revision: rev, at_byte: atByte, replaceLen: 0,
        template_path: "Templates/Full.md",
      },
    });
    assert.equal(inserted.error, undefined, JSON.stringify(inserted));
    const targetAfter = await readFile(join(vaultForTemplates, "Target.md"), "utf8");
    assert.match(targetAfter, /^---\ntags: \[work\]\ncompany: Acme\n---\n\n# Target\n\n\n# Target \[\] \d{4}\n\nBody \d{4}-\d{2}-\d{2}\.\nTail\.\n$/);
    assert.equal(targetAfter.slice(inserted.ok.cursor_byte, inserted.ok.cursor_byte + 4), "Body");
  }

  // Habits through the Tauri host: both places for ticks, exact daily-note
  // and CSV bytes, streaks, and no permission question for a built-in card.
  // The web journeys cover the prompt an imported copy gets.
  await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  const iso = (date) => date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
  const days = { today: iso(new Date()), yesterday: iso(new Date(Date.now() - 86_400_000)) };
  const habitVault = join(workspace, "habit-vault");
  await mkdir(join(habitVault, "Daily"), { recursive: true });
  await mkdir(join(habitVault, "Attachments"), { recursive: true });
  // Known bytes let this step assert byte preservation exactly. Template
  // creation of a missing daily note is covered by the web journeys.
  for (const day of [days.today, days.yesterday]) {
    await writeFile(join(habitVault, "Daily", `${day}.md`), encode(`Habit day ${day}\n`));
  }
  const habitWrapper = join(workspace, "pkm-desktop-habit");
  await writeFile(habitWrapper, `#!/bin/sh\nexport PKM_TEST_RECOVERY_STATE='${state}'\nexec '${desktopBinary}' '${habitVault}' --allow-write\n`);
  await chmod(habitWrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: habitWrapper } } },
  })).sessionId;
  const habits = new Window(session);
  await habits.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
  // Never let a native confirm stall the card watchdog. Prompt text is
  // recorded if a grant is ever missing.
  await habits.run(`window.__vaultPrompts = [];
    window.confirm = (message) => { window.__vaultPrompts.push(message); return true; };`);
  // The sole home button is icon-only; open Hearth through its stable class.
  await habits.click(await habits.css("button.quick-open[aria-label='Hearth']"));
  await habits.until("return document.querySelector('.hearth')?.dataset.empty === 'true'");
  async function addHabits(file) {
    await habits.click(await habits.css("summary[aria-label='Hearth settings']"));
    await habits.click(await habits.find("xpath", "//div[contains(@class,'hearth-options')]//button[normalize-space()='Add a card']"));
    await habits.until(`return !!document.querySelector("dialog[aria-label='Add a card'] button[aria-label='Add Habits']")`);
    await habits.click(await habits.css("dialog[aria-label='Add a card'] button[aria-label='Add Habits']"));
    await habits.until(`return !!document.querySelector("dialog[aria-label='Habits'] input[aria-label='Habit 1']")`);
    await habits.type(await habits.css("dialog[aria-label='Habits'] input[aria-label='Habit 1']"), "Read");
    if (file) await habits.click(await habits.find("xpath", "//dialog[@aria-label='Habits']//label[contains(., 'In one table file')]"));
    await habits.click(await habits.find("xpath", "//dialog[@aria-label='Habits']//button[normalize-space()='Add habits']"));
    await habits.until(`return !!document.querySelector("article.hearth-card[data-card='${file ? "habit-csv" : "habit"}']")`);
  }
  await addHabits(false);
  await addHabits(true);
  // Leave Hearth and come back: the cards must start again by themselves.
  // Closing the Hearth tab reopens the exclusive home; switch to another
  // view to unmount the cards, then reopen from the home button.
  await habits.click(await habits.css("button[aria-label='Deep search']"));
  await habits.until("return document.querySelectorAll('article.hearth-card').length === 0");
  await habits.click(await habits.css("button.quick-open[aria-label='Hearth']"));
  await habits.until("return document.querySelectorAll('article.hearth-card').length === 2");
  async function inHabitCard(title, action) {
    await habits.run(`document.querySelector("article.hearth-card[data-card='${title}']")
      ?.scrollIntoView({ block: 'center' });`);
    try {
      // Until its own code has drawn, a card shows its last picture, which takes no input.
      await habits.until(`return [...document.querySelectorAll("article.hearth-card[data-card='${title}'] .hearth-card-body button")]
        .some((button) => !button.closest("[inert]"))`);
    } catch (error) {
      const state = await habits.run(`return document.querySelector("article.hearth-card[data-card='${title}']")?.textContent || 'card missing'`);
      throw new Error(`Habit card ${title} did not start: ${state}`, { cause: error });
    }
    return action();
  }
  for (const title of ["habit", "habit-csv"]) {
    for (const day of [days.today, days.yesterday]) {
      await inHabitCard(title, async () => {
        // The card draws itself again after a tick; a button found just before
        // that is gone, and nothing was clicked.
        for (let attempt = 1; ; attempt += 1) {
          try {
            await habits.click(await habits.find("xpath",
              `//article[@data-card='${title}']//button[@aria-label='Tick Read, ${day}']`));
            break;
          } catch (error) {
            if (attempt === 5 || !/stale element/.test(String(error))) throw error;
          }
        }
        await habits.until(`return !!document.querySelector("article.hearth-card[data-card='${title}'] button[aria-label='Untick Read, ${day}']")`);
      });
    }
  }
  for (const title of ["habit", "habit-csv"]) {
    await habits.until(`return [...document.querySelectorAll("article.hearth-card[data-card='${title}'] [data-ui=streak]")]
      .some((node) => node.textContent.includes('Streak: 2 days'))`);
  }
  assert.equal(await readFile(join(habitVault, "Daily", `${days.today}.md`), "utf8"),
    `---\nread: true\ndate: ${days.today}\n---\nHabit day ${days.today}\n`);
  assert.equal(await readFile(join(habitVault, "Daily", `${days.yesterday}.md`), "utf8"),
    `---\nread: true\ndate: ${days.yesterday}\n---\nHabit day ${days.yesterday}\n`);
  assert.equal(await readFile(join(habitVault, "Attachments/habits.csv"), "utf8"),
    `date,read\n${days.today},true\n${days.yesterday},true\n`);
  const desktopPrompts = await habits.run("return [...(window.__vaultPrompts || []), ...[...document.querySelectorAll('.artifact-permission-dialog')].map((node) => node.textContent)]");
  assert.deepEqual(desktopPrompts, [], "a built-in card never asks for permission");
  console.log("vault API habits: daily notes and CSV bytes and streaks verified");

  // Conflict resolver ships in the same shared UI bundle on desktop: its
  // responsive compare-view rules must be present in the running window.
  const resolverStyles = await habits.run(`return (() => {
    const all = [];
    const walk = (sheet) => {
      try {
        for (const rule of sheet.cssRules) {
          all.push(rule.cssText);
          if (rule.cssRules) [...rule.cssRules].forEach((child) => all.push(child.cssText));
        }
      } catch { /* a blocked sheet cannot be inspected */ }
    };
    for (const sheet of document.styleSheets) walk(sheet);
    return { found: all.some((text) => text.includes("conflict-threeway")),
      sheets: document.styleSheets.length, rules: all.length };
  })()`);
  assert.equal(resolverStyles.found, true, `the conflict resolver styles are in the desktop window: ${JSON.stringify(resolverStyles)}`);
  console.log("conflict resolver: shared compare view is present in the desktop window");

  console.log(JSON.stringify({
    sheets_followup: {
      formula: "6", xlsx_bytes: xlsx.length, definition: "type: cards",
      template: "Templates/Project.md",
    },
    objects: { type: "Contact", note: ada, base: "Contacts/Contact.base" },
    moved_link_updates: planned,
    sync_config: configText,
    typed_note: meetingPath,
    typing_burst: { settled, restarted },
    daily_revision: sha256(encode(daily)),
    unchanged_files: Object.keys(original).filter((path) => finalFiles[path] === original[path]).length,
    recovery_records: recoveries.records?.length ?? recoveries,
    search: results,
    webview,
    t5: { note: "T5 plain note.md", imported: t5New },
  }, null, 2));
  console.log("Desktop window checks passed.");
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
