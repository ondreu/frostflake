#!/usr/bin/env node
// Desktop step for the full-tab Markdown grid: the real Tauri window opens a
// synthetic note, sorts the view without touching the file, then writes and
// undoes one Keep this order edit. No vault data, no machine changes.
//
//   node scripts/desktop_grid_parity.mjs apps/desktop/src-tauri/target/debug/pkm-desktop
import { ARRIVE } from "./desktop_still.mjs";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [desktopBinary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary, "usage: desktop_grid_parity.mjs PKM_DESKTOP");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const note = "| Item | Qty |\r\n| ---- | --- |\r\n| Řepa | 2 |\r\n| Desk | 10 |\r\n| Book | 3 |\r\n";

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
  async css(selector) {
    const found = await this.call("POST", "/element", { using: "css selector", value: selector });
    if (!found?.[ELEMENT]) throw new Error(`Unexpected element for ${selector}: ${JSON.stringify(found)}`);
    return found[ELEMENT];
  }
  async find(using, value) {
    const found = await this.call("POST", "/element", { using, value });
    if (!found?.[ELEMENT]) throw new Error(`Unexpected element: ${using} ${value}`);
    return found[ELEMENT];
  }
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); }
  async click(element) {
    await this.run(`${ARRIVE} arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' });`, { [ELEMENT]: element });
    await this.call("POST", `/element/${element}/click`, {});
  }
  async until(script, ...args) {
    for (let attempt = 0; attempt < 150; attempt += 1) {
      let value;
      try { value = await this.run(script, ...args); } catch (error) {
        if (!/no such frame|before the unload event|stale element/.test(String(error))) throw error;
      }
      if (value) return value;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`Timed out waiting for ${script}`);
  }
}
async function disk(path, want, timeout = 10_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const text = (await readFile(path)).toString("utf8");
    if (text === want) return text;
    if (Date.now() > end) throw new Error(`${path}: got ${JSON.stringify(text)}, wanted ${JSON.stringify(want)}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-grid-parity-"));
const vault = join(workspace, "vault");
let session;
try {
  await mkdir(vault, { recursive: true });
  await writeFile(join(vault, "Grid.md"), note);
  const wrapper = join(workspace, "pkm-desktop-grid-parity");
  await writeFile(wrapper, `#!/bin/sh\nexec '${desktopBinary}' '${vault}' --allow-write\n`);
  await chmod(wrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  const window = new Window(session);
  await window.until(`return document.querySelector('nav[aria-label="Files"] button[title="Grid.md"]') !== null`);
  await window.click(await window.css('nav[aria-label="Files"] button[title="Grid.md"]'));
  await window.until(`return document.querySelector('.note-header') !== null`);
  const selected = await window.run(`return document.querySelector('.editor-options .seg button[aria-pressed="true"]')?.textContent`);
  if (selected !== "Preview") {
    await window.click(await window.css('summary[aria-label="View options"]'));
    await window.click(await window.find("xpath", "//div[@role='group'][@aria-label='View']//button[normalize-space()='Preview']"));
  }
  await window.until(`return document.querySelector('.preview [data-unit="table"] button[aria-label="Open in Grid"]') !== null`);
  await window.run(`document.querySelector('.preview [data-unit="table"] button[aria-label="Open in Grid"]').click()`);
  await window.until(`return document.querySelector('.workbook-view [role="grid"]') !== null`);

  const tools = await window.run(`return ['[aria-label="Undo"]', '[data-grid-paste]', 'summary[aria-label="Calculate"]',
    'button[aria-label="Sort and filter column B"]'].every((selector) =>
      document.querySelector('.workbook-view ' + selector) !== null)`);
  assert.equal(tools, true, "the desktop full grid exposes undo, paste, calculate and view sort");

  await window.click(await window.css('.workbook-view [data-grid-cell="B2"]'));
  await window.click(await window.css('button[aria-label="Sort and filter column B"]'));
  await window.click(await window.find("xpath", "//button[normalize-space()='Z → A']"));
  const first = await window.run(`return document.querySelector('.workbook-view tbody tr:nth-child(2)')?.innerText ?? ''`);
  assert.match(first, /Desk/, "view sort puts Desk first");
  assert.equal((await readFile(join(vault, "Grid.md"))).toString("utf8"), note, "view sort wrote nothing");

  await window.click(await window.css('button[aria-label="Sort and filter column B"]'));
  await window.click(await window.find("xpath", "//button[normalize-space()='Keep this order']"));
  const kept = await disk(join(vault, "Grid.md"), note.replace("| Řepa | 2 |\r\n| Desk | 10 |\r\n| Book | 3 |",
    "| Desk | 10 |\r\n| Book | 3 |\r\n| Řepa | 2 |"));
  assert.ok(kept.indexOf("| Desk") < kept.indexOf("| Řepa"), "Keep wrote the sorted order as plain Markdown");

  await window.click(await window.css('.workbook-view [data-grid-cell="A2"]'));
  await window.run(`const cell = document.querySelector('.workbook-view [data-grid-cell="A2"]');
    cell.focus();
    for (const type of ['keydown', 'keyup']) cell.dispatchEvent(new KeyboardEvent(type,
      { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }));
    return document.activeElement === cell;`);
  await disk(join(vault, "Grid.md"), note);
  console.log("Desktop full-tab Markdown grid parity passed.");
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
