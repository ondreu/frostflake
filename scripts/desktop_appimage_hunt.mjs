#!/usr/bin/env node
// Exploratory bug hunt driven against the released Linux AppImage payload.
// Every vault, config and log directory is synthetic and private. The app is
// launched through tauri-driver with a wrapper that can close or discard
// stderr, reproducing the launcher case where panic text is unreachable.
//
//   node scripts/desktop_appimage_hunt.mjs PKM_APP_BINARY [OUT_DIR]
import { ARRIVE } from "./desktop_still.mjs";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const [appBinary, outArg] = process.argv.slice(2).map((value) => resolve(value));
assert.ok(appBinary, "usage: desktop_appimage_hunt.mjs PKM_APP_BINARY [OUT_DIR]");
const outDir = outArg ?? join(tmpdir(), "pkm-appimage-hunt-out");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";

async function webdriver(method, path, body) {
  const response = await fetch(`${driver}${path}`, {
    method, headers: { "content-type": "application/json" },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`);
  return value;
}

class Window {
  constructor(id) { this.id = id; }
  call(method, path, body) { return webdriver(method, `/session/${this.id}${path}`, body); }
  async find(using, value) {
    for (let attempt = 0; ; attempt++) {
      try {
        const found = await this.call("POST", "/element", { using, value });
        if (found?.[ELEMENT]) return found[ELEMENT];
      } catch (error) {
        if (!/no such element|no such frame|before the unload event/.test(String(error))) throw error;
      }
      if (attempt >= 120) throw new Error(`missing element ${value}`);
      await new Promise((done) => setTimeout(done, 100));
    }
  }
  css(selector) { return this.find("css selector", selector); }
  button(text) { return this.find("xpath", `//button[normalize-space()='${text}']`); }
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); }
  invoke(command, args = {}) {
    return this.call("POST", "/execute/async", {
      script: `const done = arguments[arguments.length - 1];
        window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1])
          .then((ok) => done({ ok }), (error) => done({ error }));`,
      args: [command, args],
    });
  }
  async click(element) {
    await this.call("POST", "/execute/sync", {
      script: `${ARRIVE} arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' });`,
      args: [{ [ELEMENT]: element }],
    });
    await this.call("POST", `/element/${element}/click`, {});
  }
  async type(element, text) { return this.call("POST", `/element/${element}/value`, { text }); }
  async until(script, ...args) {
    for (let attempt = 0; attempt < 300; attempt++) {
      let value;
      try { value = await this.run(script, ...args); } catch (error) {
        if (!/no such frame|before the unload event|stale element/.test(String(error))) throw error;
      }
      if (value) return value;
      await new Promise((done) => setTimeout(done, 100));
    }
    const text = await this.run("return document.body.innerText");
    throw new Error(`timed out waiting for ${script} ${JSON.stringify(args)}; page: ${String(text).slice(0, 400)}`);
  }
  async goTo(path) {
    await this.run("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));");
    await this.until("return !!document.querySelector(\"dialog.switcher[open] input[aria-label='Find a note']\")");
    await this.type(await this.css("dialog.switcher input[aria-label='Find a note']"), `${path}\uE007`);
    // Enter opens what the search answers; until then the dialog stays.
    await this.until("return !document.querySelector('dialog.switcher[open]')");
    await this.until("return document.querySelector('.doc .note-header')?.dataset.path === arguments[0]", path);
  }
}

async function files(directory) {
  const result = {};
  try {
    for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      if (entry.isFile()) result[relative(directory, path)] = (await readFile(path)).toString("hex");
    }
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  return result;
}

async function findPanicLogs(root) {
  const found = [];
  async function walk(dir) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name === "panic.log") found.push(path);
    }
  }
  await walk(root);
  return found;
}

let session;
async function launch(space, { vault, stderr = "inherit", extraEnv = [] } = {}) {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
  const wrapper = join(space, `pkm-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const redirect = stderr === "closed" ? "2>&-" : stderr === "dead" ? "2>/dev/null" : "";
  await writeFile(wrapper, `#!/bin/sh
export PKM_CONFIG_DIR='${join(space, "config")}'
export XDG_CONFIG_HOME='${join(space, "xdg-config")}'
export XDG_DATA_HOME='${join(space, "xdg-data")}'
export XDG_CACHE_HOME='${join(space, "xdg-cache")}'
export PKM_TEST_RECOVERY_STATE='${join(space, "recovery")}'
${extraEnv.map(([key, value]) => `export ${key}='${value}'\n`).join("")}
exec '${appBinary}' ${vault ? `'${vault}' --allow-write` : ""} ${redirect}
`);
  await chmod(wrapper, 0o755);
  for (const dir of ["xdg-data", "xdg-config", "xdg-cache", "recovery"]) await mkdir(join(space, dir), { recursive: true });
  await chmod(join(space, "recovery"), 0o700);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  return new Window(session);
}

const results = [];
async function scenario(name, fn) {
  const space = await mkdtemp(join(tmpdir(), `pkm-appimage-${name}-`));
  const started = Date.now();
  let status = "PASS", detail = "";
  try {
    await fn(space);
  } catch (error) {
    status = "FAIL";
    detail = String(error?.stack ?? error);
  } finally {
    if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
    session = undefined;
  }
  // After every scenario, read the app-data panic log through an independent
  // reader; stderr was closed or discarded in two of them.
  let logs = [];
  try {
    logs = await findPanicLogs(join(space, "xdg-data"));
    const text = logs.length ? await readFile(logs[0], "utf8") : "";
    results.push({ name, status, detail, ms: Date.now() - started, panicLog: text.trim().slice(0, 600) });
  } catch (error) {
    results.push({ name, status, detail, ms: Date.now() - started, panicError: String(error) });
  }
  console.log(`SCENARIO ${name}: ${status} (${Date.now() - started} ms) ${detail ? "\n" + detail : ""}`);
  // The app can still be flushing its shader cache after the WebDriver
  // session closes; retry once instead of failing the whole run on ENOTEMPTY.
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(space, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      break;
    } catch (error) {
      if (attempt >= 4 || error.code !== "ENOTEMPTY") throw error;
      await new Promise((done) => setTimeout(done, 500));
    }
  }
  await writeFile(join(outDir, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
}

async function panicProbe(space, stderr) {
  const window = await launch(space, { stderr });
  const result = await window.invoke("panic_worker", { step: "create_seed" });
  assert.equal(result.ok, undefined, JSON.stringify(result));
  assert.equal(result.error?.code, "worker_failed", JSON.stringify(result.error));
  assert.doesNotMatch(result.error?.message ?? "", /panicked|JoinError/i, "no runtime dump in the UI");
  // A release AppImage disables the synthetic panic behind debug_assertions,
  // so it answers with the generic worker_failed and writes no log. Accept
  // that documented release posture; a debug build must carry the step.
  if (result.error?.step === undefined) {
    assert.match(result.error?.message ?? "", /try again/i, "generic release answer");
    console.log("  note: release build has no synthetic panic; panic.log path not exercised here");
    return;
  }
  assert.equal(result.error.step, "create_seed", JSON.stringify(result.error));
  assert.match(result.error?.message ?? "", /log/i, "UI points at the private log");
  const logs = await findPanicLogs(join(space, "xdg-data"));
  assert.ok(logs.length > 0, "a panic log exists under app data even with stderr unavailable");
  const text = await readFile(logs[0], "utf8");
  assert.match(text, /synthetic worker panic for create_seed/, text);
  assert.match(text, /create_seed/, "step reaches the log");
  const mode = (await stat(logs[0])).mode & 0o777;
  assert.equal(mode, 0o600, "panic log is private");
}

async function typingBurst(space) {
  const vault = join(space, "vault");
  const note = join(vault, "Data", "Typing burst.md");
  await mkdir(dirname(note), { recursive: true });
  await writeFile(note, "");
  const window = await launch(space, { vault });
  await window.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
  const lines = Array.from({ length: 24 }, (_, i) => `line${String(i).padStart(2, "0")}`);
  await window.goTo("Data/Typing burst.md");
  await window.until("return document.querySelector('.preview .ProseMirror') !== null");
  for (const [i, line] of lines.entries()) {
    for (const char of [...line]) {
      await window.type(await window.css(".preview .ProseMirror"), char);
      await new Promise((done) => setTimeout(done, 5 + (i + char.charCodeAt(0)) % 6 * 5));
    }
    await window.type(await window.css(".preview .ProseMirror"), "\uE007");
  }
  await new Promise((done) => setTimeout(done, 5_000));
  const verify = async (phase) => {
    const editor = await window.run("return document.querySelector('.preview').innerText");
    const disk = await readFile(note, "utf8");
    for (const line of lines) {
      assert.ok(String(editor).includes(line), `${phase}: editor lost ${line}`);
      assert.ok(disk.includes(line), `${phase}: file lost ${line}`);
    }
  };
  await verify("after settling");
  await window.run("window.location.reload()");
  await window.until("return !!document.querySelector('button.quick-open')");
  await window.goTo("Data/Typing burst.md");
  await verify("after restart");
}

async function mermaidUndo(space) {
  const source = "# Flow\n\n```mermaid\nflowchart LR\n  A[Order] --> B([Ship])\n```\n";
  const vault = join(space, "vault");
  const note = join(vault, "Data", "Visual mermaid.md");
  await mkdir(dirname(note), { recursive: true });
  await writeFile(note, source);
  const window = await launch(space, { vault });
  await window.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
  await window.goTo("Data/Visual mermaid.md");
  await window.until("return document.querySelector('.preview figure.mermaid .mermaid-frame svg') !== null");
  await window.click(await window.css(".preview figure.mermaid .diagram-options summary"));
  await window.until("return document.querySelector('[data-mermaid-visual]') !== null");
  await window.click(await window.css("[data-mermaid-visual]"));
  await window.until("return document.querySelector('.mermaid-editor [data-mermaid-add]') !== null");
  await window.until("return document.querySelectorAll('.mermaid-editor [data-mermaid-node]').length > 0");
  assert.deepEqual(await window.run("return [...document.querySelectorAll('.mermaid-editor [data-mermaid-node]')].map((n) => n.dataset.mermaidNode)"), ["A", "B"]);
  await window.click(await window.css(".mermaid-editor [data-mermaid-add]"));
  const deadline = Date.now() + 10_000;
  while (!(await readFile(note, "utf8")).includes("New box")) {
    if (Date.now() >= deadline) throw new Error("visual edit did not save a node");
    await new Promise((done) => setTimeout(done, 100));
  }
  const added = await readFile(note, "utf8");
  const inserted = added.match(/^[ \t]*n\d+\[New box\][^\n]*\n/m);
  assert.ok(inserted, "a node line was inserted");
  assert.equal(added.replace(inserted[0], ""), source, "only the inserted line changed");
  await window.click(await window.css(".mermaid-editor [data-mermaid-undo]"));
  const until = Date.now() + 10_000;
  while ((await readFile(note, "utf8")) !== source) {
    if (Date.now() >= until) throw new Error("undo did not restore the diagram");
    await new Promise((done) => setTimeout(done, 100));
  }
  const outside = source.replace("A[Order]", "A[Captured]");
  await writeFile(note, outside);
  await window.click(await window.css(".mermaid-editor [data-mermaid-reload]"));
  await window.until("return [...document.querySelectorAll('.mermaid-editor [data-mermaid-node]')].some((t) => t.textContent.trim() === 'Captured')");
  assert.equal(await readFile(note, "utf8"), outside, "reload adopted the external bytes without overwriting them");
}

async function tasksScenario(space) {
  const vault = join(space, "vault");
  const tasksNote = join(vault, "Tasks.md");
  const queryNote = join(vault, "Query.md");
  await mkdir(vault, { recursive: true });
  await writeFile(tasksNote, "---\ntags: [task]\n---\n- [ ] Hunt task #task\n- [ ] Keep task #task\n");
  await writeFile(queryNote, "```tasks\nnot done\n```\n");
  const window = await launch(space, { vault });
  await window.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
  const before = await readFile(tasksNote, "utf8");
  const add = await window.invoke("add_task", { request: { text: "Added task", target: "Tasks.md" } });
  assert.ok(add.ok, `add_task: ${JSON.stringify(add)}`);
  const withAdded = await readFile(tasksNote, "utf8");
  assert.ok(withAdded.includes("- [ ] Added task #task"), "the added task is on disk");
  assert.equal(withAdded.replace("- [ ] Added task #task\n", ""), before, "add_task changed only the new line");
  console.log(`  after add: ${JSON.stringify(withAdded)}`);
  await window.click(await window.css("button.tasks-open"));
  await window.until("return document.querySelector('button.tasks-open')?.getAttribute('aria-current') === 'true'");
  await window.until("return document.body.innerText.includes('Hunt task')");
  console.log(`  listed: ${JSON.stringify((await window.invoke("list_tasks", {})).ok?.map((t) => [t.path, t.text, t.revision]))}`);
  const tick = await window.find("xpath", "//button[@role='checkbox'][contains(@aria-label,'Hunt task')]");
  await window.click(tick);
  await window.until("return document.querySelector('.tasks-view')?.innerText.includes('Hunt task') !== null");
  await new Promise((done) => setTimeout(done, 1000));
  const done = await readFile(tasksNote, "utf8");
  console.log(`  after tick: ${JSON.stringify(done)}`);
  assert.ok(done.includes("Added task"), "ticking a task in the Tasks view keeps the just-added task");
  assert.ok(done.includes("[completion::"), "the tick writes the completion field");
  assert.equal(done.replace(" [completion:: 2026-12-13]", "").replace("- [x] Hunt task #task", "- [ ] Hunt task #task")
    .replace("- [ ] Added task #task\n", ""), before, "only the ticked checkbox, its completion and the added line differ");
  const query = await window.invoke("query_tasks", { source: "not done\npath includes Tasks.md", today: "2026-12-13" });
  assert.ok(query.ok, JSON.stringify(query.error));
  assert.ok(!query.ok.tasks.some((task) => task.text.includes("Hunt task")), "the ```tasks result excludes the ticked task");
  assert.ok(query.ok.tasks.some((task) => task.text.includes("Added task")), "the ```tasks result includes the open task");
}

async function conventionsScenario(space) {
  // An Obsidian-style folder opened from the picker: the ConventionsPanel is
  // only rendered for a picked directory, and the vault stays read-only until
  // editing is confirmed.
  const vault = join(space, "Obsidian vault");
  await mkdir(join(vault, ".obsidian"), { recursive: true });
  await mkdir(join(vault, "Diary"), { recursive: true });
  await writeFile(join(vault, "Plan.md"), "\ufeff# Plan\r\n\r\nCheck the pump.\r\n");
  await writeFile(join(vault, ".obsidian", "daily-notes.json"), JSON.stringify({ folder: "Diary", format: "DD.MM.YYYY", template: "" }));
  const before = await files(vault);
  const window = await launch(space, { extraEnv: [["PKM_TEST_PICK_FOLDER", vault]] });
  await window.until("return document.querySelector('.welcome h1')?.textContent === 'Frostflake'");
  await window.click(await window.css('button.welcome-choice[aria-label="Open a folder"]'));
  await window.until("return document.querySelector('dialog.folder-question[open]') !== null");
  await window.click(await window.css("dialog.folder-question .welcome-choice:nth-of-type(2)"));
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Obsidian vault' && document.querySelector('.brand small')?.textContent === 'Read-only'");
  const initial = await window.invoke("current_vault");
  assert.equal(initial.ok?.writable, false, JSON.stringify(initial));
  const refused = await window.invoke("edit_note", { path: "Plan.md", revision: (await window.invoke("read_note", { path: "Plan.md" })).ok.revision,
    patches: [{ startByte: 0, endByte: 0, replacement: "!" }] });
  assert.equal(refused.error?.code, "read_only", JSON.stringify(refused));
  assert.deepEqual(await files(vault), before, "a read-only refusal writes nothing");
  const detected = await window.invoke("detect_conventions");
  assert.ok(detected.ok, JSON.stringify(detected.error));
  assert.equal(detected.ok.daily.folder, "Diary", JSON.stringify(detected.ok.daily));
  assert.equal(detected.ok.daily.date_format, "DD.MM.YYYY", JSON.stringify(detected.ok.daily));
  assert.deepEqual(await files(vault), before, "detection is read-only");
  await window.click(await window.css(".side-foot button[aria-label='Settings']"));
  await window.click(await window.find("xpath", "//nav[@aria-label='Settings sections']//button[normalize-space()='Vault']"));
  await window.until("return !!document.querySelector('.vault-conventions')");
  assert.match(await window.run("return document.querySelector('.vault-conventions').textContent"), /Confirm editing to apply these conventions/);
  await window.click(await window.button("Allow editing"));
  await window.until("return document.querySelector('dialog.vault-permission[open]') !== null");
  await window.click(await window.find("xpath", "//dialog[contains(@class,'vault-permission')]//button[normalize-space()='Allow editing']"));
  await window.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
  // The confirmation closes the settings panel; reopen it before applying.
  await window.click(await window.css(".side-foot button[aria-label='Settings']"));
  await window.click(await window.find("xpath", "//nav[@aria-label='Settings sections']//button[normalize-space()='Vault']"));
  await window.until("return !!document.querySelector('.vault-conventions button')");
  await window.click(await window.button("Apply detected conventions"));
  await window.until("return document.querySelector('dialog.vault-permission[open]') !== null");
  assert.match(await window.run("return document.querySelector('.convention-preview').textContent"), /Diary\/ · DD.MM.YYYY/);
  await window.click(await window.find("xpath", "//dialog[contains(@class,'vault-permission')]//button[normalize-space()='Apply detected conventions']"));
  await window.until("return !!document.querySelector('.vault-conventions .status')");
  const after = await files(vault);
  assert.equal(after["Plan.md"], before["Plan.md"], "existing note is byte-identical after Apply");
  assert.equal(after[".obsidian/daily-notes.json"], before[".obsidian/daily-notes.json"], "Obsidian config is byte-identical after Apply");
  const adopted = JSON.parse(Buffer.from(after[".frostflake/conventions.json"], "hex").toString("utf8"));
  assert.deepEqual([adopted.daily_folder, adopted.daily_format], ["Diary", "DD.MM.YYYY"], JSON.stringify(adopted));
}

async function externalEditPanel(space) {
  const vault = join(space, "vault");
  const note = join(vault, "External.md");
  await mkdir(vault, { recursive: true });
  const original = "# Original\n\nKeep this byte exact.\n";
  await writeFile(note, original);
  const window = await launch(space, { vault });
  await window.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
  await window.goTo("External.md");
  await window.until("return document.querySelector('.preview .ProseMirror') !== null");
  const external = original.replace("Keep this byte exact.", "Changed outside while the panel is open.");
  await writeFile(note, external);
  await window.click(await window.css(".editor-options summary"));
  await window.click(await window.find("xpath", "//div[@aria-label='View']/button[normalize-space()='Source']"));
  // The Source field is editable since December 20, 2026; this check writes
  // through the host directly, so nothing is typed into the field.
  await window.until("return document.querySelector('.editor textarea.source-input') !== null");
  const saved = await window.invoke("edit_note", {
    path: "External.md",
    revision: (await window.invoke("read_note", { path: "External.md" })).ok.revision,
    patches: [{ startByte: 0, endByte: 0, replacement: "Z" }],
  });
  assert.ok(saved.ok, `edit against fresh revision: ${JSON.stringify(saved)}`);
  const after = await readFile(note, "utf8");
  assert.equal(after.replace("Z", ""), external, "external bytes are preserved outside the one-byte edit");
}

await mkdir(outDir, { recursive: true });
const selected = (process.env.PKM_SCENARIOS ?? "").split(",").filter(Boolean);
const runScenario = (name, fn) => (selected.length === 0 || selected.includes(name)) ? scenario(name, fn) : Promise.resolve();
await runScenario("stderr_closed", (space) => panicProbe(space, "closed"));
await runScenario("stderr_dead_reader", (space) => panicProbe(space, "dead"));
await runScenario("typing_burst", typingBurst);
await runScenario("mermaid_undo", mermaidUndo);
await runScenario("tasks_add_tick", tasksScenario);
await runScenario("conventions_apply", conventionsScenario);
await runScenario("external_edit_panel", externalEditPanel);
await writeFile(join(outDir, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
const failed = results.filter((result) => result.status === "FAIL");
console.log(`AppImage hunt: ${results.length - failed.length}/${results.length} scenarios passed; results in ${outDir}`);
if (failed.length) process.exitCode = 1;