#!/usr/bin/env node
// Desktop counterpart of scripts/web_spike.mjs's csv-convert step: a Markdown
// table converted to a CSV block and to a CSV file through the shared UI,
// checked byte for byte on disk, undone, and recomputed. Synthetic vault only.
//
//   node scripts/desktop_csv_convert.mjs apps/desktop/src-tauri/target/debug/pkm-desktop
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [desktopBinary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary, "usage: desktop_csv_convert.mjs PKM_DESKTOP");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const table = (eol) => `| Name | Qty |${eol}| --- | --- |${eol}| Pump | 6 |${eol}`;
const fence = (eol) => ["```csv", "Name,Qty", "Pump,6", "```", ""].join(eol);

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
    await this.call("POST", "/execute/sync", {
      script: "arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' });",
      args: [{ [ELEMENT]: element }],
    });
    await this.call("POST", `/element/${element}/click`, {});
  }
  async clear(element) { await this.call("POST", `/element/${element}/clear`, {}); }
  async key(text) {
    // W3C key actions; the legacy /key endpoint is not served by WebKitWebDriver.
    await this.call("POST", "/actions", {
      actions: [{ type: "key", id: "undo", actions: [
        { type: "keyDown", value: "\uE009" }, { type: "keyDown", value: text },
        { type: "keyUp", value: text }, { type: "keyUp", value: "\uE009" },
      ] }],
    });
  }
  async press(key) {
    await this.call("POST", "/actions", {
      actions: [{ type: "key", id: "press", actions: [
        { type: "keyDown", value: key }, { type: "keyUp", value: key },
      ] }],
    });
  }
  async until(script, ...args) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      let value;
      try { value = await this.run(script, ...args); } catch (error) {
        if (!/no such frame|before the unload event|stale element/.test(String(error))) throw error;
      }
      if (value) return value;
      await new Promise((done) => setTimeout(done, 100));
    }
    const diag = await this.run(`return JSON.stringify({
      header: document.querySelector('.note-header')?.dataset.path ?? null,
      view: document.querySelector('.editor-options .seg button[aria-pressed="true"]')?.textContent ?? null,
      units: document.querySelectorAll('.preview [data-unit]').length,
      kinds: [...document.querySelectorAll('.preview [data-unit]')].map((n) => n.dataset.unit).slice(0, 12),
      tools: document.querySelectorAll('.preview .table-tools').length,
      buttons: [...document.querySelectorAll('.preview button')].map((b) => b.textContent.trim()).slice(0, 20),
      text: document.querySelector('.preview')?.innerText?.slice(0, 200) ?? null,
    })`).catch(() => null);
    throw new Error(`Timed out waiting for ${script}; diag=${diag}`);
  }
  async open(path) {
    const row = await this.css(`nav[aria-label="Files"] button[title="${path}"]`);
    await this.click(row);
  }
}

async function diskBytes(path, want, timeout = 10000) {
  const end = Date.now() + timeout;
  for (;;) {
    const text = (await readFile(path)).toString("utf8");
    if (text === want) return text;
    if (Date.now() > end) throw new Error(`${path}: got ${JSON.stringify(text)}, wanted ${JSON.stringify(want)}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-csv-convert-"));
const vault = join(workspace, "vault");
let session;
try {
  await mkdir(join(vault, "Attachments"), { recursive: true });
  const notes = {
    "Block.md": table("\n"),
    "File.md": table("\n"),
    "Crlf.md": table("\r\n"),
    "Formula.md": table("\n"),
  };
  for (const [name, bytes] of Object.entries(notes)) await writeFile(join(vault, name), bytes);
  const wrapper = join(workspace, "pkm-desktop-csv-convert");
  await writeFile(wrapper, `#!/bin/sh\nexec '${desktopBinary}' '${vault}' --allow-write\n`);
  await chmod(wrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  const window = new Window(session);
  await window.until(`return document.querySelector('nav[aria-label="Files"] button[title="Block.md"]') !== null`);
  await window.run(`localStorage.removeItem("pkm-settings"); localStorage.removeItem("pkm-explorer-open")`);
  await window.call("POST", "/refresh", {});
  await window.until(`return document.querySelector('nav[aria-label="Files"] button[title="Block.md"]') !== null`);

  const convert = async (path, choice) => {
    await window.open(path);
    await window.until(`return document.querySelector('.note-header') !== null`);
    // The desktop can open a note in Source view; the table tool lives in the
    // rich-editor Preview, not in the source editor.
    const selected = await window.run(`return document.querySelector('.editor-options .seg button[aria-pressed="true"]')?.textContent`);
    if (selected !== "Preview") {
      await window.click(await window.css('summary[aria-label="View options"]'));
      await window.click(await window.find("xpath", "//div[@role='group'][@aria-label='View']//button[normalize-space()='Preview']"));
    }
    // The table's NodeView mounts its tool button a frame after the unit.
    await window.until(`return document.querySelector('.preview [data-add-formula]') !== null`);
    await window.click(await window.css(".preview [data-add-formula]"));
    await window.until(`return document.querySelector('[role="dialog"][aria-label="Convert table"]') !== null`);
    await window.click(await window.find("xpath", `//div[@role='dialog'][@aria-label='Convert table']//button[normalize-space()='${choice}']`));
  };
  const blockChoice = "Convert to a CSV block in this note";
  const fileChoice = "Save as a CSV file in attachments";

  // 1. Default: only the table becomes a fence, then undo restores the bytes.
  await convert("Block.md", blockChoice);
  assert.equal(await diskBytes(join(vault, "Block.md"), fence("\n")), fence("\n"));
  await window.click(await window.css(".preview .ProseMirror"));
  // WebKitWebDriver key actions do not reliably deliver modifiers to the
  // ProseMirror keymap; dispatch the same Ctrl+Z on the focused editor.
  await window.run(`const editor = document.querySelector('.preview .ProseMirror');
    editor.focus();
    for (const type of ['keydown', 'keyup']) editor.dispatchEvent(new KeyboardEvent(type,
      { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }));
    return document.activeElement === editor;`);
  assert.equal(await diskBytes(join(vault, "Block.md"), notes["Block.md"]), notes["Block.md"]);

  // 2. File: an attachment plus an embed, and nothing else in the note.
  await convert("File.md", fileChoice);
  assert.equal(await diskBytes(join(vault, "File.md"), "![[File.csv]]\n"), "![[File.csv]]\n");
  assert.equal((await readFile(join(vault, "Attachments/File.csv"))).toString("utf8"), "Name,Qty\nPump,6");

  // 3. A CRLF note keeps its CRLF in both the embed and the attachment.
  await convert("Crlf.md", fileChoice);
  assert.equal(await diskBytes(join(vault, "Crlf.md"), "![[Crlf.csv]]\r\n"), "![[Crlf.csv]]\r\n");
  assert.equal((await readFile(join(vault, "Attachments/Crlf.csv"))).toString("utf8"), "Name,Qty\r\nPump,6");

  // 4. The converted CSV block computes a formula typed by the user.
  await convert("Formula.md", blockChoice);
  assert.equal(await diskBytes(join(vault, "Formula.md"), fence("\n")), fence("\n"));
  await window.until(`return document.querySelector('[data-csv-block="0"]') !== null`);
  const cell = await window.css('[data-csv-block="0"] [data-row="1"][data-column="1"]');
  await window.click(cell);
  await window.press("\uE007");
  await window.until(`return document.querySelector('[data-csv-block="0"] input.cell-input') !== null`);
  // WebDriver's clear/value pair commits on clear and re-renders the node.
  // Set the controlled input through its native setter with an input event,
  // then send Enter to the same node so React commits exactly "=2*4".
  await window.run(`const input = document.querySelector('[data-csv-block="0"] input.cell-input');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '=2*4');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
    return input.value;`);
  await window.until(`return document.querySelector('[data-csv-block="0"] [data-row="1"][data-column="1"]')?.textContent.trim() === '8'`);
  assert.equal(await diskBytes(join(vault, "Formula.md"), fence("\n").replace("Pump,6", "Pump,=2*4")),
    fence("\n").replace("Pump,6", "Pump,=2*4"));

  console.log("Desktop CSV conversion round trip passed.");
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  await rm(workspace, { recursive: true, force: true });
}
