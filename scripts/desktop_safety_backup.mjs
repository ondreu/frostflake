#!/usr/bin/env node
// The daily backup and the way back from it, on a synthetic vault: a backup is
// made while no settings are open; Settings → Safety says when there is none
// and sets one up; a backup becomes a new notebook from there and from the
// start screen, byte for byte, and the vault itself never changes.
import { ARRIVE } from "./desktop_still.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [desktopBinary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary, "usage: desktop_safety_backup.mjs PKM_DESKTOP");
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
    const found = await this.call("POST", "/element", { using, value });
    if (!found?.[ELEMENT]) throw new Error(`Missing element ${value}`);
    return found[ELEMENT];
  }
  css(selector) { return this.find("css selector", selector); }
  button(text) { return this.find("xpath", `//button[normalize-space()='${text}']`); }
  async click(element) {
    await this.call("POST", "/execute/sync", { script: ARRIVE, args: [] });
    return this.call("POST", `/element/${element}/click`, {});
  }
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); }
  async until(script, ...args) {
    const until = Date.now() + 30_000;
    while (Date.now() < until) {
      if (await this.run(`return Boolean(${script})`, ...args)) return;
      await new Promise((done) => setTimeout(done, 200));
    }
    throw new Error(`timed out waiting for ${script}`);
  }
  invoke(command, args = {}) {
    return this.call("POST", "/execute/async", {
      script: `const done = arguments[arguments.length - 1];
        window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1])
          .then((ok) => done({ ok }), (error) => done({ error }));`,
      args: [command, args],
    });
  }
  async screenshot(path) {
    // What moves in has arrived.
    await new Promise((done) => setTimeout(done, 900));
    const png = await this.call("GET", "/screenshot");
    await writeFile(path, Buffer.from(png, "base64"));
  }
}

async function files(folder, prefix = "") {
  const result = {};
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    const name = prefix + entry.name;
    if (entry.isDirectory()) Object.assign(result, await files(path, `${name}/`));
    else result[name] = createHash("sha256").update(await readFile(path)).digest("hex");
  }
  return result;
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-safety-backup-"));
const vault = join(workspace, "vault");
const backups = join(workspace, "backups");
const config = join(workspace, "config");
await mkdir(vault);
await mkdir(backups);
await mkdir(config, { mode: 0o700 });
await mkdir(join(vault, ".frostflake"), { recursive: true });
await mkdir(join(vault, ".git"), { recursive: true });
await mkdir(join(vault, ".trash"), { recursive: true });
await writeFile(join(vault, "Poznámka — červenec.md"), "první řádek\r\ndruhý řádek\r\n");
await writeFile(join(vault, "Attachments/obrázek.txt"), "binary-ish\n").catch(async () => {
  await mkdir(join(vault, "Attachments"), { recursive: true });
  await writeFile(join(vault, "Attachments/obrázek.txt"), "binary-ish\n");
});
await writeFile(join(vault, "Board.base"), "{}\n");
await writeFile(join(vault, ".frostflake/settings.json"), '{"theme":"dark"}\n');
await writeFile(join(vault, ".git/config"), "remote origin\n");
await writeFile(join(vault, ".trash/deleted.md"), "deleted\n");
const before = await files(vault);

const evidence = join(root, "test-results");
await mkdir(evidence, { recursive: true });
const zips = async () => (await readdir(backups)).filter((name) => name.endsWith(".zip")).sort();
const kept = (all, trash = false) => Object.fromEntries(Object.entries(all)
  .filter(([path]) => !path.startsWith(".git/") && (trash || !path.startsWith(".trash/"))));
/** What the user has: the app may add its own marker to a notebook it opens. */
const written = (all) => Object.fromEntries(Object.entries(all).filter(([path]) => path in before));

let session;
async function launch(name, { open = "", file = "" } = {}) {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
  const wrapper = join(workspace, `pkm-desktop-${name}`);
  await writeFile(wrapper, `#!/bin/sh\nexport PKM_CONFIG_DIR='${config}' XDG_DATA_HOME='${join(workspace, "data")}'\n`
    + `export PKM_TEST_PICK_FOLDER='${backups}' PKM_TEST_OPEN_FILE='${file}' PKM_TEST_BACKUP_AFTER=1\nexec '${desktopBinary}' ${open}\n`);
  await chmod(wrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  return new Window(session);
}
async function safety(window) {
  await window.until("document.querySelector('[aria-label=\"Settings\"]') !== null");
  await window.click(await window.css('[aria-label="Settings"]'));
  await window.until("document.querySelector('.set-group') !== null");
}
/** From the found backup to the open notebook. */
async function restore(window, name) {
  await window.until("document.querySelector('[data-restore-found]')?.textContent.includes('1 note, 4 files in all')");
  await window.click(await window.button("Choose another folder…").catch(() => window.button("Choose a folder…")));
  await window.until("document.querySelector('[data-restore] .welcome-location')?.textContent === arguments[0]", join(backups, name));
  await window.click(await window.button("Restore"));
  await window.until("document.querySelector('[data-restore-done]')?.textContent.includes('4 files are back and checked.')");
}

try {
  // One choice for all notebooks, as older versions kept it. Nobody opens Settings.
  const settings = join(config, "backup-settings.json");
  await writeFile(settings, JSON.stringify({ enabled: true, folder: backups, keep: 7, includeTrash: false, lastAt: "2026-12-15T12:00:00Z", lastResult: "Verified" }));
  let window = await launch("quiet", { open: `'${vault}' --allow-write` });
  for (let end = Date.now() + 30_000; !(await zips()).length || (await window.invoke("backup_status")).ok?.lastResult !== "Verified";) {
    assert.ok(Date.now() < end, "a backup is made without anyone opening Settings");
    await new Promise((done) => setTimeout(done, 200));
  }
  const [daily] = await zips();
  assert.match(daily, /^frostflake-backup-vault-[0-9a-f]{8}-\d{4}-\d\d-\d\d\.zip$/);
  await rm(settings);
  await rm(join(backups, daily));

  // None is set up: Settings say so, and one press is enough.
  window = await launch("settings", { open: `'${vault}' --allow-write` });
  const inside = await window.invoke("backup_configure", { settings: { enabled: true, folder: join(vault, "backups"), keep: 7, includeTrash: false } });
  assert.equal(inside.error?.code, "invalid_backup_folder", "a backup inside the vault is refused");
  await safety(window);
  await window.until("document.querySelector('.set-dot') !== null");
  await window.click(await window.find("xpath", "//nav//button[starts-with(normalize-space(), 'Safety')]"));
  await window.until("document.querySelector('[data-backup-notice=off]')?.textContent.includes('This notebook has no backup.')");
  await window.screenshot(join(evidence, "backup-none.png"));
  await window.click(await window.button("Set up"));
  await window.until("document.querySelector('.safety-status')?.textContent.startsWith('Last backup: Today')");
  await window.until("!document.querySelector('[data-backup-notice]') && !document.querySelector('.set-dot')");
  assert.match(await window.run("return document.body.innerText"), /Older versions/);
  const trimmed = await window.invoke("trim_snapshots", { retention: { recentDays: 7, dailyDays: 90, monthly: true, maxBytes: 2 ** 31, deletedDays: 30 } });
  assert.equal(typeof trimmed.ok?.removed, "number", JSON.stringify(trimmed.error));
  await window.click(await window.button("Back up now"));
  for (let end = Date.now() + 20_000; (await zips()).length < 2;) {
    assert.ok(Date.now() < end, "a second one the same day is another file");
    await new Promise((done) => setTimeout(done, 200));
  }
  await window.until("document.querySelector('.safety-status')?.textContent.includes('2 backups')");
  await window.screenshot(join(evidence, "backup-on.png"));

  // Back from Settings, out of the list of this notebook's own.
  await window.click(await window.css("[data-restore-open]"));
  await window.until("document.querySelectorAll('.restore-files button').length === 2");
  await window.screenshot(join(evidence, "restore-own.png"));
  await window.click(await window.css(".restore-files button"));
  await restore(window, "Vault");
  assert.deepEqual(await files(join(backups, "Vault")), kept(before), "the restored notebook is byte-exact");
  await window.screenshot(join(evidence, "restore-done.png"));
  await window.click(await window.button("Stay here"));
  await window.until("document.querySelector('[data-restore-open]') !== null");
  assert.deepEqual(written(await files(vault)), before, "the vault itself never changed");

  // And from the start screen, with a file; a damaged one is refused.
  const good = join(backups, (await zips())[0]);
  const bad = join(workspace, "damaged.zip");
  await writeFile(bad, (await readFile(good)).subarray(0, -40));
  window = await launch("damaged", { file: bad });
  await window.until("document.querySelector('.welcome-choices') !== null");
  await window.screenshot(join(evidence, "restore-welcome.png"));
  await window.click(await window.css('[aria-label="Restore a backup"]'));
  await window.click(await window.button("Choose a file…"));
  await window.until("document.querySelector('[data-restore] [role=alert]')?.textContent.includes('damaged')");
  window = await launch("start", { file: good });
  await window.until("document.querySelector('.welcome-choices') !== null");
  await window.click(await window.css('[aria-label="Restore a backup"]'));
  await window.click(await window.button("Choose a file…"));
  await restore(window, "Vault");
  await window.click(await window.button("Open the notebook"));
  await window.until("document.querySelector('.brand small') !== null && !document.querySelector('.welcome')");
  const opened = await window.invoke("current_vault");
  assert.equal(opened.ok?.path, join(backups, "Vault 2"), "the name was taken, so it got a number");
  assert.equal(opened.ok.writable, true);
  assert.deepEqual(written(await files(join(backups, "Vault 2"))), kept(before));
  assert.equal((await window.invoke("backup_status")).ok.notice, "off", "a restored notebook has no backup of its own yet");
  console.log("desktop backups: made in the background, set up in Settings, restored from there and from the start screen");
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
}
