#!/usr/bin/env node
// Drives the desktop's welcome screen (no vault on the command line)
// through tauri-driver, with a private app configuration folder
// (`PKM_CONFIG_DIR`) and the folder picker answered by
// `PKM_TEST_PICK_FOLDER`, on synthetic folders.
//
// Example, from the repository root, inside a graphical session (Xvfb works):
//   npm --prefix apps/desktop run build
//   cargo build --locked --features custom-protocol --manifest-path apps/desktop/src-tauri/Cargo.toml
//   tauri-driver &   # listens on 127.0.0.1:4444
//   node scripts/desktop_welcome.mjs apps/desktop/src-tauri/target/debug/pkm-desktop
//
// Checks: creating a notebook puts its marker in the chosen folder and
// saves the vault in the list as
// writable, and opens the editor on it; after a restart the vault is under
// Recent vaults and opens from there; a folder from another app opens
// read-only and stays byte for byte as it was; a non-empty folder is
// refused for a new vault, with nothing written in it.
import { ARRIVE } from "./desktop_still.mjs";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

const [desktopBinary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary, "usage: desktop_welcome.mjs PKM_DESKTOP");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";

async function webdriver(method, path, body) {
  const response = await fetch(`${driver}${path}`, {
    method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`);
  return value;
}

class Window {
  constructor(id) { this.id = id; }
  call(method, path, body) { return webdriver(method, `/session/${this.id}${path}`, body); }
  async find(using, value) {
    // Wait up to 10 s for the element: React may not have rendered it yet.
    for (let attempt = 0; ; attempt++) {
      try { return (await this.call("POST", "/element", { using, value }))[ELEMENT]; } catch (error) {
        if (attempt >= 100 || !/no such element|no such frame|before the unload event/.test(String(error))) throw error;
      }
      await new Promise((done) => setTimeout(done, 100));
    }
  }
  css(selector) { return this.find("css selector", selector); }
  button(text) { return this.find("xpath", `//button[normalize-space()='${text}']`); }
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); }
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
    await this.call("POST", "/execute/sync", { script: ARRIVE, args: [] });
    return this.call("POST", `/element/${element}/click`, {});
  }
  type(element, text) { return this.call("POST", `/element/${element}/value`, { text }); }
  clear(element) { return this.call("POST", `/element/${element}/clear`, {}); }
  async until(script, ...args) {
    for (let attempt = 0; attempt < 300; attempt++) {
      // A click can reload the page while we poll; those errors mean "not yet".
      let value;
      try { value = await this.run(script, ...args); } catch (error) {
        if (!/no such frame|before the unload event|stale element/.test(String(error))) throw error;
      }
      if (value) return value;
      await new Promise((done) => setTimeout(done, 100));
    }
    const text = await this.run("return document.body.innerText");
    throw new Error(`Timed out waiting for ${script} ${JSON.stringify(args)}; page: ${text.slice(0, 400)}`);
  }
}

/** With `PKM_SCREENSHOT_DIR`, saves what the window shows (for a look). */
async function snap(window, name) {
  if (!process.env.PKM_SCREENSHOT_DIR) return;
  const png = await window.call("GET", "/screenshot");
  await writeFile(join(process.env.PKM_SCREENSHOT_DIR, `${name}.png`), Buffer.from(png, "base64"));
}

async function files(directory) {
  const result = {};
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile()) result[relative(directory, path)] = (await readFile(path)).toString("hex");
  }
  return result;
}

/** Every entry, including empty folders: opening a folder must not add any. */
async function tree(directory) {
  const result = [];
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    result.push([relative(directory, join(entry.parentPath, entry.name)).replaceAll("\\", "/"),
      entry.isDirectory() ? "dir" : "file"]);
  }
  return result.sort(([a], [b]) => a.localeCompare(b));
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-welcome-"));
let session;
async function launch(pick) {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
  const wrapper = join(workspace, `pkm-desktop-${Date.now()}`);
  await writeFile(wrapper, `#!/bin/sh\nexport PKM_CONFIG_DIR='${join(workspace, "config")}'\n`
    + `export PKM_TEST_PICK_FOLDER='${pick}' XDG_DATA_HOME='${join(workspace, "data")}'\n`
    + `export PKM_TEST_MESH_HOST=127.0.0.1 PKM_TEST_MESH_DISCOVERY=off PKM_TEST_PAIR_SEARCH=2\nexec '${desktopBinary}'\n`);
  await chmod(wrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  return new Window(session);
}

try {
  const places = join(workspace, "Documents");
  await mkdir(places);
  // A folder with notes already in it, as another app would leave it.
  const obsidian = join(workspace, "Obsidian vault");
  await mkdir(join(obsidian, ".obsidian"), { recursive: true });
  await writeFile(join(obsidian, "Plan.md"), "﻿# Plan\r\n\r\nCheck the pump.\r\n");
  await writeFile(join(obsidian, ".obsidian", "app.json"), "{}");
  await writeFile(join(obsidian, ".obsidian", "daily-notes.json"),
    JSON.stringify({ folder: "Diary", format: "DD.MM.YYYY", template: "" }));
  const before = await files(obsidian);
  const beforeTree = await tree(obsidian);

  // 1. Create an object notebook at the chosen location.
  let window = await launch(places);
  await window.until("return document.querySelector('.welcome h1')?.textContent === 'Frostflake'");
  // The choices come once the known notebooks are read, after the heading.
  await window.until("return !!document.querySelector('button.welcome-choice[data-primary=true]')");
  assert.equal(await window.run("return document.querySelector('button.welcome-choice[data-primary=true]')?.getAttribute('aria-label')"),
    "New notebook with objects", "a notebook of objects is the primary way in");
  assert.match(await window.run("return document.querySelector('button.welcome-choice[data-primary=true]')?.textContent"),
    /People, projects, books, each with its own list\./, "the primary choice says what a notebook is");
  assert.equal(await window.run("return !!document.querySelector('button.welcome-choice[aria-label=\"Open a folder\"]')"), true,
    "Open a folder is the secondary way in");
  await window.click(await window.css('button.welcome-choice[aria-label^="New notebook"]'));
  const name = await window.css("form.welcome-card input:not([type])");
  await window.clear(name);
  await window.type(name, "Field notes");
  // New vaults default to a folder in Documents, shown before any picker.
  // The short Welcome no longer explains the default folder in a sentence;
  // it shows the joined path itself before any picker.
  await window.until("return document.querySelector('.welcome-location')?.textContent.includes('Frostflake') === true");
  await window.click(await window.button("Choose a folder…"));
  const target = join(places, "Field notes");
  await window.until("return document.querySelector('.welcome-location')?.textContent === arguments[0]", target);
  assert.equal(await window.run("return !!document.querySelector('.welcome-profile, .welcome-slider')"), false);
  await snap(window, "desktop-create-vault");
  await window.click(await window.button("Create notebook"));
  // The page starts over on the new vault.
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Field notes'");
  await window.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
  // The new vault is seeded from the shared core plan (T6): every file the
  // plan names is on disk with the plan's bytes. The plan itself is checked
  // byte for byte in the Rust tests.
  {
    const seeded = await files(target);
    const expectedPaths = [
      ".frostflake/notebook.json", ".frostflake/tasks.json", ".obsidian/types.json",
      ".frostflake/home/layout.json",
      ".frostflake/home/cards/tasks.html", ".frostflake/home/cards/notes.html",
      ".frostflake/home/cards/quick-capture.html", ".frostflake/home/cards/daily-note.html",
      "Templates/Note.md", "Templates/Person.md", "Templates/Project.md",
      "Templates/Meeting.md", "Templates/Book.md", "Templates/Idea.md",
      "Templates/Task.md", "Templates/Daily.md", "Templates/Inbox item.md", "Templates/File.md",
      "Templates/Recipe.md", "Templates/Place.md", "Templates/Bookmark.md",
      "Views/Notes.base", "Views/People.base", "Views/Projects.base", "Views/Meetings.base",
      "Views/Books.base", "Views/Ideas.base", "Views/Tasks.base",
      "Views/Inbox.base", "Views/Daily.base", "Views/Files.base",
      "Views/Recipes.base", "Views/Places.base", "Views/Bookmarks.base",
    ];
    assert.deepEqual(
      Object.keys(seeded).sort(),
      expectedPaths.sort(),
    );
    assert.ok(!seeded[".frostflake/types.json"], "definitions live in templates now");
    for (const name of ["Note", "Person", "Project", "Meeting", "Book", "Idea", "Task", "Recipe", "Place", "Bookmark"]) {
      const template = Buffer.from(seeded[`Templates/${name}.md`], "hex").toString("utf8");
      assert.ok(template.includes("frostflake:"), `${name} definition seeded`);
    }
  }
  const marker = JSON.parse(await readFile(join(target, ".frostflake", "notebook.json"), "utf8"));
  assert.deepEqual(marker, { version: 1, kind: "objects" });
  let known = JSON.parse(await readFile(join(workspace, "config", "vaults.json"), "utf8"));
  assert.deepEqual(known.map((vault) => [vault.name, vault.kind, vault.writable, vault.location]),
    [["Field notes", "app", true, target]]);
  assert.match(known[0].id, /^[0-9a-f]{32}$/);

  // 2. A known vault opens at launch; Settings → Vault → Switch vault… returns
  // to the welcome screen. A non-empty folder is refused for a new vault, and
  // nothing is written there.
  window = await launch(join(workspace));
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Field notes'");
  await window.click(await window.css(".side-foot button[aria-label='Settings']"));
  await window.click(await window.find("xpath", "//nav[@aria-label='Settings sections']//button[normalize-space()='Vault']"));
  await window.click(await window.button("Switch vault…"));
  await window.until("return document.querySelector('.welcome-vaults')?.textContent.includes('Field notes')");
  await snap(window, "desktop-welcome");
  await window.click(await window.css('button.welcome-choice[aria-label^="New notebook"]'));
  const again = await window.css("form.welcome-card input:not([type])");
  await window.clear(again);
  await window.type(again, "Obsidian vault");
  await window.click(await window.button("Choose a folder…"));
  await window.until("return document.querySelector('.welcome-location') !== null");
  await window.click(await window.button("Create notebook"));
  await window.until("return document.querySelector('[role=alert]')?.textContent.includes('this folder is not empty')");
  assert.deepEqual(await files(obsidian), before);
  await window.click(await window.button("Back"));

  // 3. The created vault reopens from Recent vaults.
  await window.click(await window.find("xpath", "//li[.//small[text()=$1]]//button[contains(@class,'welcome-vault')]".replace("$1", `'${target}'`)));
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Field notes'");

  // 3b. The open vault gets another name, and its folder too; a name that is
  // taken changes nothing. Then it gets its old name from the welcome screen.
  {
    const notes = await files(target);
    const id = known[0].id;
    const meadow = join(places, "Meadow");
    await mkdir(join(places, "Taken"));
    await window.click(await window.css(".side-foot button[aria-label='Settings']"));
    await window.click(await window.find("xpath", "//nav[@aria-label='Settings sections']//button[normalize-space()='Vault']"));
    await window.click(await window.css("[data-vault-rename]"));
    let field = await window.css(".vault-rename input");
    await snap(window, "desktop-rename-first");
    await window.clear(field);
    await window.type(field, "Taken");
    await window.click(await window.button("Rename"));
    await window.until("return document.querySelector('.vault-rename [role=alert]')?.textContent.includes('already a file or folder')");
    assert.deepEqual(await files(target), notes, "a taken name changes nothing");
    await snap(window, "desktop-rename-refused");
    await window.clear(field);
    await window.type(field, "Meadow");
    await snap(window, "desktop-rename-open");
    await window.click(await window.button("Rename"));
    await window.until("return document.querySelector('header .subtitle')?.textContent === 'Meadow'");
    assert.deepEqual(await files(meadow), notes, "every file is as it was");
    assert.equal(await stat(target).then(() => true, () => false), false, "the folder has the new name");
    let now = JSON.parse(await readFile(join(workspace, "config", "vaults.json"), "utf8"));
    assert.deepEqual(now.map((vault) => [vault.id, vault.name, vault.writable, vault.location]), [[id, "Meadow", true, meadow]]);
    assert.equal((await window.invoke("can_write")).ok, true, "it can still be written");
    await window.click(await window.css(".side-foot button[aria-label='Settings']"));
    await window.click(await window.find("xpath", "//nav[@aria-label='Settings sections']//button[normalize-space()='Vault']"));
    await window.click(await window.button("Switch vault…"));
    await window.click(await window.css("button[aria-label='More for Meadow']"));
    await window.click(await window.find("xpath", "//*[@role='menuitem'][normalize-space()='Rename…']"));
    field = await window.css(".vault-rename input");
    await window.clear(field);
    await window.type(field, "Field notes");
    await snap(window, "desktop-rename-welcome");
    await window.click(await window.button("Rename"));
    await window.until("return document.querySelector('.welcome-vaults')?.textContent.includes('Field notes')");
    assert.deepEqual(await files(target), notes);
    now = JSON.parse(await readFile(join(workspace, "config", "vaults.json"), "utf8"));
    assert.deepEqual(now.map((vault) => [vault.id, vault.name, vault.location]), [[id, "Field notes", target]]);
  }

  // 4. A folder from another app opens read-only and stays as it was.
  window = await launch(obsidian);
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Field notes'");
  await window.click(await window.css(".side-foot button[aria-label='Settings']"));
  await window.click(await window.find("xpath", "//nav[@aria-label='Settings sections']//button[normalize-space()='Vault']"));
  await window.click(await window.button("Switch vault…"));
  await window.until("return document.querySelector('.welcome h1') !== null");
  await window.click(await window.css('button.welcome-choice[aria-label="Open a folder"]'));
  await window.until("return document.querySelector('dialog.folder-question[open]') !== null");
  await window.click(await window.css("dialog.folder-question .welcome-choice:nth-of-type(2)"));
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Obsidian vault' && document.querySelector('.brand small')?.textContent === 'Read-only'");
  await window.until("return document.querySelector('.brand small')?.textContent === 'Read-only'");
  assert.deepEqual(await files(obsidian), before);
  assert.deepEqual(await tree(obsidian), beforeTree, "opening a folder adds no file or folder");
  assert.equal(await stat(join(obsidian, ".frostflake", "notebook.json")).then(() => true, () => false), false,
    "an opened folder gets no notebook marker");
  known = JSON.parse(await readFile(join(workspace, "config", "vaults.json"), "utf8"));
  assert.deepEqual(known.map((vault) => [vault.name, vault.kind, vault.writable]).sort(),
    [["Field notes", "app", true], ["Obsidian vault", "external", false]]);

  // 5. An external vault refuses every write until editing is confirmed,
  // and after confirmation writes in place; revoking refuses again. The
  // bytes on disk are checked after each refusal.
  const readonlyNote = join(obsidian, "Plan.md");
  const readonlySource = await readFile(readonlyNote, "utf8");
  const shaOf = async (path) => (await readFile(path)).toString("hex");
  const planNow = await shaOf(readonlyNote);
  const invoke = async (command, args = {}) => window.invoke(command, args);
  assert.equal((await invoke("can_write")).ok, false);
  // read_note + edit_note: a one-byte append at the end, refused.
  const read = (await invoke("read_note", { path: "Plan.md" })).ok;
  assert.ok(read, "Plan.md must read in the external vault");
  const refused = await invoke("edit_note", {
    path: "Plan.md", revision: read.revision,
    patches: [{ startByte: read.source.length, endByte: read.source.length, replacement: "!" }],
  });
  assert.equal(refused.error?.code, "read_only", `edit_note must refuse read-only: ${JSON.stringify(refused)}`);
  assert.equal(await shaOf(readonlyNote), planNow, "a refused edit must not change a byte");
  // add_task, write_config, save_object_types, apply_batch (create), daily_note (create).
  const refusedAdd = await invoke("add_task", { request: { text: "- [ ] probe", target: "Plan.md" } });
  assert.equal(refusedAdd.error?.code, "read_only", `add_task must refuse: ${JSON.stringify(refusedAdd)}`);
  const refusedCfg = await invoke("write_config", { path: ".frostflake/tasks.json", text: "{}" });
  assert.equal(refusedCfg.error?.code, "read_only", `write_config must refuse: ${JSON.stringify(refusedCfg)}`);
  const refusedTypes = await invoke("create_object_type", { request: { name: "Probe" } });
  assert.equal(refusedTypes.error?.code, "read_only", `create_object_type must refuse: ${JSON.stringify(refusedTypes)}`);
  const batch = {
    batch_id: "ext-edit-probe", reason: "external edit probe",
    items: [{ item_id: "probe", path: "Probe.md", operation: { kind: "create", source: "# Probe\n" } }],
  };
  const refusedBatch = await invoke("apply_batch", { request: batch });
  assert.equal(refusedBatch.error?.code, "read_only", `apply_batch must refuse: ${JSON.stringify(refusedBatch)}`);
  const refusedDaily = await invoke("daily_note", { date: "2026-12-10" });
  assert.equal(refusedDaily.error?.code, "read_only", `daily_note must refuse: ${JSON.stringify(refusedDaily)}`);
  assert.deepEqual(await files(obsidian), before, "read-only refusals must write nothing anywhere");
  assert.equal((await invoke("can_batch")).ok, false);

  // The confirmation is explicit. Cancelling leaves the vault read-only and byte-identical.
  await window.click(await window.css(".side-foot button[aria-label='Settings']"));
  await window.click(await window.find("xpath", "//nav[@aria-label='Settings sections']//button[normalize-space()='Vault']"));
  await window.click(await window.button("Allow editing"));
  await window.until("return document.querySelector('dialog.vault-permission[open]') !== null");
  await window.click(await window.find("xpath", "//dialog[contains(@class,'vault-permission')]//button[normalize-space()='Cancel']"));
  await window.until("return document.querySelector('dialog.vault-permission') === null");
  assert.equal((await invoke("can_write")).ok, false);
  assert.deepEqual(await files(obsidian), before);
  await window.click(await window.button("Allow editing"));
  await window.click(await window.find("xpath", "//dialog[contains(@class,'vault-permission')]//button[normalize-space()='Allow editing']"));
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Obsidian vault' && document.querySelector('.brand small')?.textContent === 'Local vault'");
  const confirmed = await invoke("current_vault");
  assert.ok(confirmed.ok, JSON.stringify(confirmed));
  assert.equal(confirmed.ok.writable, true);
  assert.equal(confirmed.ok.kind, "external");
  assert.deepEqual(await files(obsidian), before, "allowing edits must not change existing files");
  assert.equal((await invoke("can_write")).ok, true);
  assert.equal((await invoke("can_batch")).ok, true);
  // The edit now works in place, in the vault's own structure.
  const edited = await invoke("edit_note", {
    path: "Plan.md", revision: read.revision,
    patches: [{ startByte: read.source.length, endByte: read.source.length, replacement: "!" }],
  });
  assert.ok(edited.ok, `edit_note must write after confirmation: ${JSON.stringify(edited)}`);
  // Appended at the last text byte: the file's trailing CRLF stays after it.
  assert.equal(await readFile(readonlyNote, "utf8"),
    `${readonlySource.slice(0, -2)}!${readonlySource.slice(-2)}`);
  // A batch create lands in the vault root, with no Frostflake folder made.
  const applied = await invoke("apply_batch", { request: batch });
  assert.ok(applied.ok, `apply_batch must write after confirmation: ${JSON.stringify(applied)}`);
  assert.equal(await readFile(join(obsidian, "Probe.md"), "utf8"), "# Probe\n");
  const afterEdit = await files(obsidian);
  assert.ok(!Object.keys(afterEdit).some((path) => path.startsWith(".frostflake/")),
    "no .frostflake/ may be created by an edit or a batch");
  known = JSON.parse(await readFile(join(workspace, "config", "vaults.json"), "utf8"));
  assert.deepEqual(known.filter((vault) => vault.name === "Obsidian vault").map((vault) => [vault.kind, vault.writable]),
    [["external", true]]);

  // 5b. Applying detected conventions writes only config, and new notes
  // follow the external vault's own daily format. Existing notes stay intact.
  await window.click(await window.css(".side-foot button[aria-label='Settings']"));
  await window.click(await window.find("xpath", "//nav[@aria-label='Settings sections']//button[normalize-space()='Vault']"));
  await window.until("return !!document.querySelector('.vault-conventions button')");
  const beforeApply = await files(obsidian);
  assert.ok(beforeApply[".obsidian/daily-notes.json"]);
  await window.click(await window.button("Apply detected conventions"));
  await window.until("return document.querySelector('dialog.vault-permission[open]') !== null");
  assert.match(await window.run("return document.querySelector('.convention-preview').textContent"), /Diary\/ · DD.MM.YYYY/);
  await window.click(await window.find("xpath", "//dialog[contains(@class,'vault-permission')]//button[normalize-space()='Apply detected conventions']"));
  await window.until("return !!document.querySelector('.vault-conventions .status')");
  const afterApply = await files(obsidian);
  assert.deepEqual(afterApply["Plan.md"], beforeApply["Plan.md"], "applying changes no existing note");
  assert.deepEqual(afterApply[".obsidian/daily-notes.json"], beforeApply[".obsidian/daily-notes.json"]);
  const adopted = JSON.parse(Buffer.from(afterApply[".frostflake/conventions.json"], "hex").toString("utf8"));
  assert.deepEqual(
    [adopted.daily_folder, adopted.daily_format, adopted.templates_folder, adopted.version],
    ["Diary", "DD.MM.YYYY", null, 1],
  );
  // Folders are kept for each notebook.
  const appSettings = await window.run("return JSON.parse(localStorage.getItem(Object.keys(localStorage).find((name) => name.startsWith('pkm-notebook-settings:'))))");
  assert.equal(appSettings.dailyFolder, "Diary");
  assert.equal(appSettings.dailyFormat, "DD.MM.YYYY");
  const daily = await invoke("daily_note", { date: "2026-12-11", settings: {
    folder: "Diary", format: "DD.MM.YYYY", template: null, carryOver: false,
  } });
  assert.ok(daily.ok, JSON.stringify(daily));
  const withDaily = await files(obsidian);
  assert.ok("Diary/11.12.2026.md" in withDaily, "a new daily note follows the vault's own format");

  // Restart: the decision survived, and the vault opens writable with no
  // confirmation. Revoking makes it read-only again, byte for byte.
  window = await launch(obsidian);
  // The plain "Open a folder" label is asserted in the welcome
  // flow above; after a restart this vault opens directly, so use the
  // Settings → Switch vault path.
  await window.until("return document.querySelector('header .subtitle') !== null");
  await window.click(await window.css(".side-foot button[aria-label='Settings']"));
  await window.click(await window.find("xpath", "//nav[@aria-label='Settings sections']//button[normalize-space()='Vault']"));
  await window.click(await window.button("Switch vault…"));
  await window.until("return document.querySelector('.welcome-vaults') !== null");
  await window.run(`[...document.querySelectorAll('button.welcome-vault')]
    .find((button) => button.textContent.includes('Obsidian vault'))?.click()`);
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Obsidian vault'");
  assert.equal((await invoke("can_write")).ok, true, "the confirmation must survive a restart");
  const revoked = await invoke("set_vault_writable", { writable: false });
  assert.ok(revoked.ok, `set_vault_writable must revoke: ${JSON.stringify(revoked)}`);
  assert.equal(revoked.ok.writable, false);
  await window.run("window.location.reload()");
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Obsidian vault' && document.querySelector('.brand small')?.textContent === 'Read-only'");
  assert.equal((await invoke("can_write")).ok, false);
  assert.equal((await invoke("can_batch")).ok, false);
  const beforeRevoke = await files(obsidian);
  const readAgain = (await invoke("read_note", { path: "Plan.md" })).ok;
  const refusedAgain = await invoke("edit_note", {
    path: "Plan.md", revision: readAgain.revision,
    patches: [{ startByte: readAgain.source.length, endByte: readAgain.source.length, replacement: "?" }],
  });
  assert.equal(refusedAgain.error?.code, "read_only");
  assert.deepEqual(await files(obsidian), beforeRevoke, "a revoked vault must not be written");
  known = JSON.parse(await readFile(join(workspace, "config", "vaults.json"), "utf8"));
  assert.deepEqual(known.filter((vault) => vault.name === "Obsidian vault").map((vault) => [vault.kind, vault.writable]),
    [["external", false]]);

  // 5b. Import: preview is read-only, the run writes only into the exact
  // new destination, and the source stays byte for byte as it was.
  const importSource = join(workspace, "import-source");
  await mkdir(join(importSource, "Sub"), { recursive: true });
  await writeFile(join(importSource, "Poznámka.md"), "---\r\ntitle: A\r\n---\r\n# A\r\n");
  await writeFile(join(importSource, "Sub", "Page 0123456789abcdef0123456789abcdef.md"), "# Page\n");
  await writeFile(join(importSource, "photo.png"), Buffer.from([1, 2, 3]));
  const sourceBefore = await files(importSource);
  const importDestination = join(places, "Imported notes");
  const previewAnswer = await window.invoke("preview_import", { source: importSource, destination: importDestination });
  assert.ok(previewAnswer.ok, `preview_import: ${JSON.stringify(previewAnswer.error)}`);
  assert.equal(previewAnswer.ok.plan.destination, importDestination);
  assert.equal(previewAnswer.ok.probe.counts.notes, 2);
  assert.equal(await stat(importDestination).then(() => true, () => false), false, "a preview never writes");
  window = await launch(importSource);
  // The most recent vault opens at launch; use the same Switch vault path as
  // the other welcome steps before opening the import wizard.
  await window.until("return document.querySelector('header .subtitle') !== null");
  await window.click(await window.css(".side-foot button[aria-label='Settings']"));
  await window.click(await window.find("xpath", "//nav[@aria-label='Settings sections']//button[normalize-space()='Vault']"));
  await window.click(await window.button("Switch vault…"));
  await window.until("return document.querySelector('.welcome h1')?.textContent === 'Frostflake'");
  await window.click(await window.css('button.welcome-choice[aria-label="Import notes…"]'));
  await window.until("return document.querySelector('[data-import-wizard]') !== null");
  await window.click(await window.button("Choose folder…"));
  await window.until("return document.querySelectorAll('[data-import-wizard] input')[1]?.value.endsWith('import-source')");
  assert.equal(await window.run("return document.querySelector('[data-import-wizard] input').value"), importSource, "the chosen folder is taken");
  assert.equal(await window.run("return document.querySelector('[data-import-wizard] [role=alert]')?.textContent ?? ''"), "");
  await window.run(`const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const inputs = document.querySelectorAll('[data-import-wizard] input');
    set.call(inputs[1], ${JSON.stringify(importDestination)}); inputs[1].dispatchEvent(new Event('input', { bubbles: true }));`);
  await window.until("return document.querySelector('[data-import-wizard] button[type=submit]')?.disabled === false");
  await window.click(await window.css('[data-import-wizard] input[type=radio][value=keep]'));
  await window.click(await window.button("Continue"));
  await window.until("return document.querySelector('[data-import-counts]') !== null");
  assert.match(await window.run("return document.querySelector('[data-import-destination]').textContent"), /Imported notes/);
  await snap(window, "desktop-import-preview");
  const runAnswer = await window.invoke("run_import", { source: importSource, destination: importDestination });
  assert.ok(runAnswer.ok, `run_import: ${JSON.stringify(runAnswer.error)}`);
  assert.deepEqual(await files(importSource), sourceBefore, "the source was never changed");
  const written = await files(importDestination);
  assert.equal(Buffer.from(written["Poznámka.md"], "hex").toString(), Buffer.from(sourceBefore["Poznámka.md"], "hex").toString(),
    "a note that needs no change is copied byte for byte");
  assert.ok(written["Sub/Page.md"], "the Notion ID suffix was stripped");
  assert.ok(written["photo.png"], "the attachment was copied");
  const report = Buffer.from(written["_Import report.md"], "hex").toString();
  assert.match(report, /Poznámka\.md/);
  assert.match(report, /Sub\/Page\.md/);

  // 5c. What search keeps is in the app's own data, shown in Settings, made
  // again on request, and deleted with the vault, whose files stay.
  window = await launch(places);
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Obsidian vault'");
  const { id: vaultId } = JSON.parse(await readFile(join(workspace, "config", "vaults.json"), "utf8")).find((vault) => vault.name === "Obsidian vault");
  const [appData] = await readdir(join(workspace, "data"));
  const indexes = join(workspace, "data", appData, "index");
  const readForSearch = async () => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const { ok } = await window.invoke("search_index_status");
      if (ok?.bytes > 0 && ok.reading === null) return ok;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error("the notes were never read for search");
  };
  await readForSearch();
  const kept = (await readdir(join(indexes, vaultId))).filter((name) => name.endsWith(".db"));
  assert.equal(kept.length, 1, `one index for the vault: ${kept}`);
  assert.equal((await stat(join(indexes, vaultId, kept[0]))).mode & 0o777, 0o600, "only its owner may read it");
  const beforeRebuild = await files(obsidian);
  await window.click(await window.css(".side-foot button[aria-label='Settings']"));
  await window.click(await window.find("xpath", "//nav[@aria-label='Settings sections']//button[normalize-space()='Search']"));
  await window.until("return /^1 MB for this vault/.test(document.querySelector('[data-setting=\"Saved for search\"] .txt span')?.textContent ?? '')");
  await snap(window, "desktop-search-index");
  await window.click(await window.button("Rebuild"));
  await window.until("return !document.querySelector('[data-setting=\"Saved for search\"] button').disabled");
  await readForSearch();
  const rebuilt = (await readdir(join(indexes, vaultId))).filter((name) => name.endsWith(".db"));
  assert.ok(rebuilt.length === 1 && rebuilt[0] !== kept[0], `a new index in place of the old: ${rebuilt}`);
  await window.click(await window.find("xpath", "//nav[@aria-label='Settings sections']//button[normalize-space()='Vault']"));
  await window.click(await window.button("Switch vault…"));
  await window.click(await window.css("button[aria-label='More for Obsidian vault']"));
  await window.click(await window.css("[role=menuitem][aria-label='Remove from this list']"));
  await window.until("return document.querySelector('.welcome') !== null && document.querySelector('button[aria-label=\"More for Obsidian vault\"]') === null");
  assert.equal((await readdir(indexes)).includes(vaultId), false, "removing the vault deletes its index");
  assert.deepEqual(await files(obsidian), beforeRebuild, "and none of its files");
  assert.ok((await window.invoke("open_vault", { folder: obsidian })).ok, "it opens again");

  // 6. Joining needs no notebook: the start screen itself asks for a code,
  // and a search that finds nobody ends with what to do.
  window = await launch(places);
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Obsidian vault'");
  await window.click(await window.css(".side-foot button[aria-label='Settings']"));
  await window.click(await window.find("xpath", "//nav[@aria-label='Settings sections']//button[normalize-space()='Vault']"));
  await window.click(await window.button("Switch vault…"));
  await window.until("return document.querySelector('.welcome h1')?.textContent === 'Frostflake'");
  const placesBefore = await readdir(places);
  await window.click(await window.css('button.welcome-choice[aria-label="Join a synced notebook"]'));
  const joinForm = "form[aria-label='Join a synced notebook']";
  await window.until(`return document.querySelector("${joinForm} input[required]")?.value`);
  await window.type(await window.css(`${joinForm} .pair-input`), "000000000");
  await window.click(await window.button("Continue"));
  await window.until("return document.querySelector('.pair-failure p')?.textContent === 'Your other device was not found.'");
  assert.ok(await window.run("return document.querySelectorAll('.pair-failure li').length") >= 2, "it says what to do");
  assert.deepEqual(await readdir(places), placesBefore, "a failed join leaves no folder");
  await window.click(await window.button("Back"));
  // The other ways in are under the code; a sync server's needs a folder.
  await window.click(await window.css('button.welcome-choice[aria-label="Join a synced notebook"]'));
  await window.run("window.__TAURI_INTERNALS__.invoke('set_default_vault_folder', { folder: arguments[0] })", places);
  await window.click(await window.button("Restore from recovery kit"));
  await window.until("return document.querySelector(\"form[aria-label='Restore from recovery kit']\") !== null");

  console.log("Desktop welcome checks passed: an object notebook created in the chosen folder (marker, "
    + "writable entry), reopened from Recent vaults after a restart; the search index kept, rebuilt and deleted with its vault; a non-empty folder refused with nothing written; "
    + "a folder from another app opened read-only and left byte for byte.");
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}