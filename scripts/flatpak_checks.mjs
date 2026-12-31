#!/usr/bin/env node
// Run by scripts/flatpak_checks.sh: what only the sandbox changes. The app has
// exactly the permissions it is published with.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

const [work, shots] = process.argv.slice(2);
const home = join(work, "home"), ID = "dev.frostflake.Frostflake";
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

async function webdriver(method, path, body) {
  const response = await fetch(`${driver}${path}`, {
    method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(60_000),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`);
  return value;
}
let session = null;
const call = (method, path, body) => webdriver(method, `/session/${session}${path}`, body);
const run = (script, ...args) => call("POST", "/execute/sync", { script, args });
async function invoke(command, args = {}) {
  const { ok, error } = await call("POST", "/execute/async", {
    script: `const done = arguments[arguments.length - 1];
      window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1]).then((ok) => done({ ok }), (error) => done({ error }));`, args: [command, args],
  });
  if (error) throw Object.assign(new Error(`${command}: ${JSON.stringify(error)}`), { code: error.code ?? error.kind });
  return ok;
}
async function until(what, check) {
  for (let i = 0; i < 300; i++) { const value = await check().catch(() => null); if (value) return value; await pause(100); }
  throw new Error(`timed out: ${what}`);
}
async function start() {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
  spawnSync("flatpak", ["kill", ID]);
  await until("the app before this one ends", async () => !execFileSync("flatpak", ["ps", "--columns=application"]).toString().includes(ID));
  const program = join(work, "start");
  await writeFile(program, `#!/bin/sh\nexec flatpak run ${ID} "$@" 2>>'${work}/log'\n`);
  await chmod(program, 0o755);
  session = (await webdriver("POST", "/session", { capabilities: { alwaysMatch: { "tauri:options": { application: program } } } })).sessionId;
  await until("the page", () => run("return document.readyState === 'complete' && !!window.__TAURI_INTERNALS__ && document.body.innerText.length > 20"));
}
const shot = async (name) => { if (shots) { await mkdir(shots, { recursive: true }); await writeFile(join(shots, `${name}.png`), Buffer.from(await call("GET", "/screenshot"), "base64")); } };
const step = (text) => console.log(`ok   ${text}`);
const refused = async (work, code) => { try { await work(); } catch (error) { assert.equal(error.code, code, error.message); return; } assert.fail(`should have been refused with ${code}`); };

/** Answers the system's file dialog, which is a window of the portal and not of the app. */
async function choose(folder) {
  const xdo = (...args) => spawnSync("xdotool", args).stdout.toString().trim();
  const dialog = await until("the system's file dialog", async () => xdo("search", "--onlyvisible", "--class", "xdg-desktop-portal").split("\n")[0]);
  await pause(1000);
  xdo("windowfocus", "--sync", dialog);
  // From the list of recent files, where nothing can be chosen, to a folder.
  xdo("key", "alt+Home");
  await pause(700);
  xdo("key", "ctrl+l");
  await pause(500);
  xdo("key", "ctrl+a");
  xdo("type", "--delay", "20", folder);
  await pause(700);
  if (shots) spawnSync("import", ["-window", "root", join(shots, "dialog.png")]);
  // What the field has added to the name by itself.
  xdo("key", "Delete");
  await pause(300);
  // The first Return may only close the list of suggestions, the next go into the folder.
  const open = () => xdo("search", "--onlyvisible", "--class", "xdg-desktop-portal").split("\n").includes(dialog);
  for (let i = 0; i < 4 && open(); i++) { xdo("key", "Return"); await pause(800); }
  if (open()) {
    if (shots) spawnSync("import", ["-window", "root", join(shots, "dialog-stuck.png")]);
    throw new Error("the system's file dialog did not take the folder");
  }
}

try {
  await start();
  // 1. New vaults go to a folder the user can see, under its name in their language.
  const own = await invoke("default_vault_folder");
  assert.equal(own, join(home, "Dokumenty", "Frostflake"));
  const made = await invoke("create_vault", { name: "Garden", folder: join(own, "Garden"), guide: false });
  assert.ok(made.writable);
  assert.ok((await readdir(join(own, "Garden"))).length > 0, "the vault is on the computer");
  step("a new vault is in Documents/Frostflake, outside the sandbox");
  // 2. A folder the sandbox would only pretend to have.
  for (const folder of [join(home, "Notes"), join(home, "Documents", "Frostflake", "Notes")]) {
    await refused(() => invoke("create_vault", { name: "Lost", folder }), "invalid_folder");
    assert.ok(!existsSync(folder));
  }
  step("no vault is made where it would be gone with the window");

  // The same for an import, which makes a notebook of its own, and for backups.
  const notes = join(own, "Garden"), lost = join(home, "Imported");
  const refusal = async (work) => { try { await work(); } catch (error) { assert.match(error.message, /may not write to that folder/); return; } assert.fail("should have been refused"); };
  await refusal(() => invoke("suggest_import", { source: notes, destination: lost }));
  await refusal(() => invoke("preview_import", { source: notes, destination: lost, choices: null }));
  await refusal(() => invoke("backup_configure", { settings: { enabled: true, folder: join(home, "Backups"), keep: 3, includeTrash: false } }));
  const kept = join(own, "Imported");
  await invoke("preview_import", { source: notes, destination: kept, choices: null });
  await invoke("run_import", { source: notes, destination: kept });
  assert.ok((await readdir(kept)).length > 0, "an import into the allowed folder is on the computer");
  // And when an AI app asks, which runs Frostflake by itself.
  const answers = spawnSync("flatpak", ["run", ID, "mcp", notes], {
    encoding: "utf8", timeout: 60_000,
    input: [
      { id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "1" } } },
      { method: "notifications/initialized" },
      { id: 2, method: "tools/call", params: { name: "preview_import", arguments: { source: notes, destination: lost } } },
    ].map((message) => `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`).join(""),
  });
  assert.match(answers.stdout, /invalid_folder/, `${answers.stdout.slice(-1500)}\n${answers.stderr.slice(-1500)}`);
  assert.ok(!existsSync(lost));
  step("nothing is imported or backed up to a folder that goes with the app");

  // 3. Somebody's own folder, through the system's dialog.
  const outside = join(home, "Obsidian notes");
  await mkdir(join(outside, "Sub"), { recursive: true });
  const before = "\ufeff# Plan\r\n\r\nFirst line.\r\n";
  await writeFile(join(outside, "Plan.md"), before);
  await writeFile(join(outside, "Sub", "Other.md"), "# Other\n\n[[Plan]]\n");
  await run("window.picked = undefined; window.__TAURI_INTERNALS__.invoke('pick_folder', { title: 'Open a folder of notes' }).then((path) => { window.picked = { path }; }, (error) => { window.picked = { error }; }); return true");
  await choose(outside);
  const { path } = await until("the chosen folder", () => run("return window.picked"));
  assert.ok(path && path !== outside && basename(path) === "Obsidian notes", `the folder comes through the portal: ${path}`);
  assert.equal((await invoke("open_vault", { folder: path, kind: "folder", name: "Obsidian notes" })).writable, false, "read-only until the person allows it");
  await invoke("set_vault_writable", { writable: true });
  const { revision } = await invoke("read_note", { path: "Plan.md" });
  const at = Buffer.from(before).indexOf("First");
  await invoke("edit_note", { path: "Plan.md", revision, patches: [{ startByte: at, endByte: at + 5, replacement: "Changed" }] });
  assert.equal(await readFile(join(outside, "Plan.md"), "utf8"), before.replace("First", "Changed"), "only the edited bytes changed");
  await refused(() => invoke("edit_note", { path: "Plan.md", revision, patches: [{ startByte: at, endByte: at + 5, replacement: "Stale" }] }), "conflict");
  step("a folder from the system's dialog is edited in place, byte for byte");
  await writeFile(join(outside, "Plan.md"), "# Plan\n\nFrom another program.\n");
  await until("a change from outside", async () => JSON.stringify(await invoke("read_note", { path: "Plan.md" })).includes("From another program"));
  step("a change from another program is seen");
  assert.deepEqual((await readdir(outside)).filter((name) => name.startsWith(".pkm-staging")), [], "no temporary file stays");

  // 4. Keys in the keyring, and the vault, after the next start.
  await invoke("mesh_new_kit");
  await run("window.picked = undefined; window.__TAURI_INTERNALS__.invoke('mesh_save_kit').then((saved) => { window.picked = { saved }; }, (error) => { window.picked = { error }; }); return true");
  const kit = join(home, "Recovery kit.txt");
  await choose(kit);
  assert.deepEqual(await until("the saved file", () => run("return window.picked")), { saved: true });
  assert.ok((await readFile(kit)).length > 100, "a file saved through the dialog is whole");
  step("a file is saved where the person says");
  await invoke("mesh_create_group", { name: "Sandbox", answers: null });
  await until("a key in the keyring", async () => execFileSync("gdbus", ["call", "--session", "--dest", "org.freedesktop.secrets", "--object-path", "/org/freedesktop/secrets/collection/login",
    "--method", "org.freedesktop.DBus.Properties.Get", "org.freedesktop.Secret.Collection", "Items"]).toString().includes("/login/"));
  step("a key for sync is in the system's keyring");
  await start();
  await until("the vault used last", async () => (await invoke("current_vault"))?.name === "Obsidian notes");
  assert.match(JSON.stringify(await invoke("read_note", { path: "Sub/Other.md" })), /Plan/);
  step("the folder and its keys are there after the next start");

  // 5. What the system does for the app.
  await invoke("open_url", { url: "https://example.org/from-the-sandbox" });
  await until("the browser", async () => (await readFile(join(work, "opened"), "utf8")).includes("https://example.org/from-the-sandbox"));
  step("a link opens in the user's browser");

  const view = await invoke("update_state");
  assert.equal(view.way, "flatpak");
  await until("Settings", () => run("const b = document.querySelector('.side-foot button[aria-label=\"Settings\"]'); b?.click(); return !!b"));
  await until("About", () => run("const b = [...document.querySelectorAll('nav[aria-label=\"Settings sections\"] button')].find((b) => b.textContent.trim() === 'About'); b?.click(); return !!b && document.querySelector('.settings').innerText.includes('Check for updates')"));
  await run("[...document.querySelectorAll('.settings *')].find((e) => !e.children.length && e.textContent.trim() === 'Check for updates')?.scrollIntoView({ block: 'center' })");
  await shot("settings-flatpak");
  step("Settings says where the updates come from");
  // The helper for agents runs outside: by a path that stays, with the folder's real name.
  const helper = await invoke("mcp_program", { folder: path });
  assert.ok(helper.keeps && helper.command.length === 1 && helper.command[0].endsWith(`/app/${ID}/current/active/files/bin/pkm-mcp`), JSON.stringify(helper));
  // An older portal does not tell the app; the helper then asks for itself.
  assert.ok([outside, path].includes(helper.folder), helper.folder);
  const said = execFileSync(helper.command[0], ["connect", "robot", helper.folder, "--", "/bin/cat"], { encoding: "utf8" });
  assert.match(said, /Connected: "robot"/);
  assert.ok(said.includes(helper.command[0]) && said.includes(`the vault ${outside}.`), said);
  step("the helper for agents runs outside the sandbox");
} catch (error) {
  console.error(error);
  console.error((await readFile(join(work, "log"), "utf8").catch(() => "")).slice(-3000));
  process.exitCode = 1;
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
  spawnSync("flatpak", ["kill", ID]);
}
