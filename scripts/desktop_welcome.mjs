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
// Checks: creating a vault (name, folder, a preset and a slider) makes the
// folder, saves the profile in app config and the vault in the list as
// writable, and opens the editor on it; after a restart the vault is under
// Recent vaults and opens from there; a folder from another app opens
// read-only and stays byte for byte as it was; a non-empty folder is
// refused for a new vault, with nothing written in it.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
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
  click(element) { return this.call("POST", `/element/${element}/click`, {}); }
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

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-welcome-"));
let session;
async function launch(pick) {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
  const wrapper = join(workspace, `pkm-desktop-${Date.now()}`);
  await writeFile(wrapper, `#!/bin/sh\nexport PKM_CONFIG_DIR='${join(workspace, "config")}'\n`
    + `export PKM_TEST_PICK_FOLDER='${pick}'\nexec '${desktopBinary}'\n`);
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
  const before = await files(obsidian);

  // 1. Create a vault: its name, where, and how notes are organized.
  let window = await launch(places);
  await window.until("return document.querySelector('.welcome h1')?.textContent === 'Frostflake'");
  await window.click(await window.button("Create a vault"));
  const name = await window.css("form.welcome-card input:not([type])");
  await window.clear(name);
  await window.type(name, "Field notes");
  await window.click(await window.button("Choose a folder…"));
  const target = join(places, "Field notes");
  await window.until("return document.querySelector('.welcome-where code')?.textContent === arguments[0]", target);
  await window.run(`const select = document.querySelector('.welcome-profile select');
    select.value = 'para'; select.dispatchEvent(new Event('change', { bubbles: true }));`);
  await window.until("return document.querySelector('.welcome-slider strong')?.textContent === 'A few folders'");
  await window.run(`const slider = document.querySelectorAll('.welcome-slider input')[0];
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, '3');
    slider.dispatchEvent(new Event('input', { bubbles: true }));`);
  await window.until("return document.querySelector('.welcome-slider strong')?.textContent === 'Deep folders by type and date'");
  await snap(window, "desktop-create-vault");
  await window.click(await window.button("Create vault"));
  // The page starts over on the new vault.
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Field notes'");
  await window.until("return document.querySelector('.brand p')?.textContent === 'Test writes enabled'");
  assert.deepEqual(await readdir(target), []);
  const profiles = await readdir(join(workspace, "config", "profiles"));
  assert.equal(profiles.length, 1);
  const profile = JSON.parse(await readFile(join(workspace, "config", "profiles", profiles[0]), "utf8"));
  assert.deepEqual(profile, { preset: "para", nesting: 3, structure: 2 });
  let known = JSON.parse(await readFile(join(workspace, "config", "vaults.json"), "utf8"));
  assert.deepEqual(known.map((vault) => [vault.name, vault.kind, vault.writable, vault.location]),
    [["Field notes", "app", true, target]]);
  assert.match(known[0].id, /^[0-9a-f]{32}$/);

  // 2. A non-empty folder is refused for a new vault, and nothing is written there.
  window = await launch(join(workspace));
  await window.until("return document.querySelector('.welcome-vaults')?.textContent.includes('Field notes')");
  await snap(window, "desktop-welcome");
  await window.click(await window.button("Create a vault"));
  const again = await window.css("form.welcome-card input:not([type])");
  await window.clear(again);
  await window.type(again, "Obsidian vault");
  await window.click(await window.button("Choose a folder…"));
  await window.until("return document.querySelector('.welcome-where code') !== null");
  await window.click(await window.button("Create vault"));
  await window.until("return document.querySelector('[role=alert]')?.textContent.includes('this folder is not empty')");
  assert.deepEqual(await files(obsidian), before);
  await window.click(await window.button("Back"));

  // 3. The created vault reopens from Recent vaults.
  await window.click(await window.find("xpath", "//button[contains(@class,'welcome-vault')][.//small[text()=$1]]".replace("$1", `'${target}'`)));
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Field notes'");

  // 4. A folder from another app opens read-only and stays as it was.
  window = await launch(obsidian);
  await window.until("return document.querySelector('.welcome h1') !== null");
  await window.click(await window.button("Open a folder…"));
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Obsidian vault · read-only'");
  await window.until("return document.querySelector('.brand p')?.textContent === 'Read-only'");
  assert.deepEqual(await files(obsidian), before);
  known = JSON.parse(await readFile(join(workspace, "config", "vaults.json"), "utf8"));
  assert.deepEqual(known.map((vault) => [vault.name, vault.kind, vault.writable]).sort(),
    [["Field notes", "app", true], ["Obsidian vault", "external", false]]);

  console.log("Desktop welcome checks passed: a vault created with a preset and a slider (folder, profile in app config, "
    + "writable entry), reopened from Recent vaults after a restart; a non-empty folder refused with nothing written; "
    + "a folder from another app opened read-only and left byte for byte.");
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
  await rm(workspace, { recursive: true, force: true });
}
