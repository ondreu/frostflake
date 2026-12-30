#!/usr/bin/env node
// Native Safety backup journey on a synthetic vault: configure a folder
// outside the vault, back up through Settings → Safety, preview and restore
// into a new folder, and prove the source vault never changed.
import { ARRIVE } from "./desktop_still.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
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

const wrapper = join(workspace, "pkm-desktop-safety");
await writeFile(wrapper, `#!/bin/sh\nexport PKM_CONFIG_DIR='${config}'\nexport PKM_TEST_PICK_FOLDER='${backups}'\nexec '${desktopBinary}' '${vault}' --allow-write\n`);
await chmod(wrapper, 0o755);
let session;
try {
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  const window = new Window(session);
  await window.until("document.querySelector('.brand small')?.textContent === 'Local vault'");

  const configured = await window.invoke("backup_configure", {
    settings: { enabled: true, folder: backups, keep: 7, includeTrash: false, lastAt: "", lastResult: "" },
  });
  assert.equal(configured.error, undefined, JSON.stringify(configured.error));
  assert.equal(configured.ok.enabled, true);
  assert.equal(configured.ok.keep, 7);
  const refused = await window.invoke("backup_configure", {
    settings: { enabled: true, folder: join(vault, "backups"), keep: 7, includeTrash: false, lastAt: "", lastResult: "" },
  });
  assert.equal(refused.error?.code, "invalid_backup_folder", "a backup inside the vault is refused");

  await window.until("document.querySelector('[aria-label=\"Settings\"]') !== null");
  await window.click(await window.css('[aria-label="Settings"]'));
  await window.click(await window.button("Safety"));
  await window.until("Boolean(document.querySelector('.safety-settings'))");
  await window.until("document.querySelector('.safety-status')?.textContent.length > 0");
  assert.match(await window.run("return document.body.innerText"), /Older versions/);
  const trimmed = await window.invoke("trim_snapshots", { retention: { recentDays: 7, dailyDays: 90, monthly: true, maxBytes: 2 ** 31, deletedDays: 30 } });
  assert.equal(trimmed.error, undefined, JSON.stringify(trimmed.error));
  assert.equal(typeof trimmed.ok.removed, "number");
  await window.click(await window.button("Back up now"));
  await window.until("document.querySelector('.safety-status')?.textContent.includes('Verified')");

  const names = (await readdir(backups)).filter((name) => name.startsWith("frostflake-backup-") && name.endsWith(".zip"));
  assert.ok(names.length >= 1, "at least one verified daily ZIP");
  const name = names.at(-1);
  assert.doesNotMatch(name, /vault|token|secret/);
  const zip = await readFile(join(backups, name));
  assert.equal(zip[0], 0x50);
  assert.equal(zip[1], 0x4b);
  const status = await window.invoke("backup_status");
  assert.ok(status.ok.files.length >= 1);
  assert.equal(status.ok.lastResult, "Verified");

  const preview = await window.invoke("backup_preview", { name });
  assert.equal(preview.error, undefined, JSON.stringify(preview.error));
  const paths = preview.ok.entries.map((row) => row.path);
  assert.ok(paths.includes("Poznámka — červenec.md"));
  assert.ok(!paths.some((path) => path.startsWith(".git/") || path.startsWith(".trash/")));
  await window.run(`const el = document.querySelector('.safety-restore select'); el.value = arguments[1];
    el.dispatchEvent(new Event('change', { bubbles: true })); return el.value === arguments[1];`,
  await window.css(".safety-restore select"), name);
  await window.click(await window.find("xpath",
    "//div[contains(@class, 'safety-restore')]//button[normalize-space()='Preview']"));
  await window.until("document.querySelector('.safety-restore p[role=status]')?.textContent.includes('new folder')");
  // The day's own backup may still run after "Verified" came from the other
  // one. Until it ends the button is off, and a click on it does nothing.
  await window.until("[...document.querySelectorAll('.safety-restore button')].some((button) => button.textContent === 'Restore into a new folder' && !button.disabled)");
  await window.click(await window.button("Restore into a new folder"));
  await window.until("document.body.innerText.includes('A copy was restored into a new folder.')");

  const restored = await files(join(backups, "restored-vault"));
  const expected = Object.fromEntries(Object.entries(before)
    .filter(([path]) => !path.startsWith(".git/") && !path.startsWith(".trash/")));
  assert.deepEqual(restored, expected, "the restored copy is byte-exact");
  assert.deepEqual(await files(vault), before, "the source vault was never modified");

  const evidence = join(root, "test-results");
  await mkdir(evidence, { recursive: true });
  await window.screenshot(join(evidence, "safety-net-backup-desktop-native.png"));
  console.log("desktop Safety backup: verified ZIP, preview, byte-exact restore into a new folder");
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
}
