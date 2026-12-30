#!/usr/bin/env node
// The desktop's own part of the menus and of the start, in the real window
// through tauri-driver, on a synthetic vault: "Paste" in the menu of a text
// pastes (WebKitGTK refuses the page the clipboard, so the app does it), and
// the vault picker at the top left leads to the welcome screen, from where a
// restart opens the last vault again.
//
//   tauri-driver &   # listens on 127.0.0.1:4444
//   node scripts/desktop_menus.mjs apps/desktop/src-tauri/target/debug/pkm-desktop
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [desktopBinary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary, "usage: desktop_menus.mjs PKM_DESKTOP");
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
const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-menus-"));
let session;
const call = (method, path, body) => webdriver(method, `/session/${session}${path}`, body);
const run = (script, ...args) => call("POST", "/execute/sync", { script, args });
async function until(script, ...args) {
  for (let attempt = 0; attempt < 200; attempt++) {
    // A reload can happen while this polls; those errors mean "not yet".
    const value = await run(script, ...args).catch((error) => {
      if (!/no such frame|before the unload event|stale element/.test(String(error))) throw error;
    });
    if (value) return value;
    await new Promise((done) => setTimeout(done, 100));
  }
  if (process.env.PKM_SCREENSHOT_DIR) await writeFile(join(process.env.PKM_SCREENSHOT_DIR, "desktop-menus-failed.png"), Buffer.from(await call("GET", "/screenshot"), "base64"));
  throw new Error(`Timed out waiting for ${script} ${JSON.stringify(args)}; page: ${(await run("return document.body.innerText")).slice(0, 400)}`);
}
async function click(selector) {
  await until("return !!document.querySelector(arguments[0])", selector);
  const element = (await call("POST", "/element", { using: "css selector", value: selector }))[ELEMENT];
  await call("POST", `/element/${element}/click`, {});
}
async function keys(...values) {
  await call("POST", "/actions", { actions: [{ type: "key", id: "keyboard", actions: [
    ...values.map((value) => ({ type: "keyDown", value })), ...values.toReversed().map((value) => ({ type: "keyUp", value })),
  ] }] });
}
async function launch() {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
  session = undefined;
  const wrapper = join(workspace, `pkm-desktop-${Date.now()}`);
  await writeFile(wrapper, `#!/bin/sh\nexport PKM_CONFIG_DIR='${join(workspace, "config")}'\nexec '${desktopBinary}'\n`);
  await chmod(wrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
}
const CONTROL = "\uE009";
const EDITOR = ".ProseMirror";

try {
  const vault = join(workspace, "Garden");
  await mkdir(vault);
  await mkdir(join(workspace, "config"));
  await writeFile(join(vault, "Plan.md"), "Sow the beans.\n\nWater them.\n");
  await writeFile(join(workspace, "config", "vaults.json"), JSON.stringify([
    { id: "0".repeat(32), name: "Garden", kind: "app", writable: true, location: vault, last_opened: 1 }]));

  await launch();
  await until("return document.querySelector('header .subtitle')?.textContent === 'Garden'");
  await click('[data-explorer-note="Plan.md"]');
  await until(`return document.querySelector('${EDITOR}')?.textContent.includes('Sow the beans')`);
  // The cursor to the end of a line, then the right button on it (WebKit's driver presses the right one at 0,0).
  const at = (index) => run(`const line = document.querySelectorAll('${EDITOR} p')[arguments[0]];
    line.closest('${EDITOR}').focus();
    const range = document.createRange(); range.selectNodeContents(line); range.collapse(false);
    getSelection().removeAllRanges(); getSelection().addRange(range);`, index);
  const menuAt = (index) => run(`const line = document.querySelectorAll('${EDITOR} p')[arguments[0]], box = line.getBoundingClientRect();
    line.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: box.x + 20, clientY: box.y + 8 }));`, index);
  // The first line goes to the clipboard, and from the menu to the end of the second.
  await at(0);
  assert.equal(await run(`const range = document.createRange(); range.selectNodeContents(document.querySelector('${EDITOR} p'));
    getSelection().removeAllRanges(); getSelection().addRange(range); return getSelection().toString();`), "Sow the beans.");
  await keys(CONTROL, "c");
  await at(1);
  await new Promise((done) => setTimeout(done, 200));
  await menuAt(1);
  await click('.app-context-menu [data-menu-command="paste"]');
  await until(`return document.querySelectorAll('${EDITOR} p')[1].textContent === 'Water them.Sow the beans.'`);
  for (let attempt = 0; await readFile(join(vault, "Plan.md"), "utf8") !== "Sow the beans.\n\nWater them.Sow the beans.\n"; attempt++) {
    assert.ok(attempt < 100, await readFile(join(vault, "Plan.md"), "utf8"));
    await new Promise((done) => setTimeout(done, 100));
  }
  console.log("PASS Paste in the menu pastes, and the note is saved");

  // The Explorer's menu shows a file in the system's own file manager.
  await run(`const row = document.querySelector('[data-explorer-note="Plan.md"]'), box = row.getBoundingClientRect();
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: box.x + 20, clientY: box.y + 8 }));`);
  await until(`return !!document.querySelector('.app-context-menu [data-menu-command="showInFolder"]')`);
  await run(`document.querySelector('.app-context-menu').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
  await until(`return !document.querySelector('.app-context-menu')`);
  console.log("PASS the Explorer's menu has Show in folder");

  await click(".vault-trigger");
  await until("return [...document.querySelectorAll('.vault-choices button')].some((row) => row.textContent === 'Welcome screen')");
  await click(".vault-choices button:last-of-type");
  await until("return document.querySelector('.welcome h1')?.textContent === 'Frostflake'");
  await launch();
  await until("return document.querySelector('header .subtitle')?.textContent === 'Garden'");
  console.log("PASS the picker leads to the welcome screen, and a restart opens the last vault");
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
