#!/usr/bin/env node
// Native desktop scenarios for tags and search: nested tags, a tagged note
// list, a previewed subtree rename applied as one batch, ranked similar notes
// in Context, and a clear semantic fallback. Run against a synthetic vault.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const [desktopBinary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary, "usage: desktop_tags_search.mjs PKM_DESKTOP");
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
  find(using, value) {
    return this.call("POST", "/element", { using, value }).then((found) => {
      if (!found?.[ELEMENT]) throw new Error(`Missing ${value}: ${JSON.stringify(found)}`);
      return found[ELEMENT];
    });
  }
  css(selector) { return this.find("css selector", selector); }
  button(text) { return this.find("xpath", `//button[normalize-space()='${text}']`); }
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); }
  async click(element) {
    await this.call("POST", "/execute/sync", {
      script: "arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' });",
      args: [{ [ELEMENT]: element }],
    });
    await this.call("POST", `/element/${element}/click`, {});
  }
  type(element, text) { return this.call("POST", `/element/${element}/value`, { text }); }
  async until(script, ...args) {
    for (let attempt = 0; attempt < 150; attempt++) {
      let value;
      try { value = await this.run(script, ...args); } catch (error) {
        if (!/no such frame|before the unload event|stale element/.test(String(error))) throw error;
      }
      if (value) return value;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`Timed out waiting for ${script} ${JSON.stringify(args)}: ${await this.run("return document.body.innerText")}`);
  }
  async goTo(path) {
    await this.run("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));");
    await this.until("return !!document.querySelector(\"dialog.switcher[open] input[aria-label='File name']\")");
    await this.type(await this.css("dialog.switcher input[aria-label='File name']"), `${path}\uE007`);
  }
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-tags-"));
const vault = join(workspace, "vault");
const state = join(workspace, "recovery");
let session;
try {
  const snowbox = resolve("scripts/fixtures/snowbox/vault");
  const copy = async (folder, prefix = "") => {
    for (const entry of await readdir(join(folder, prefix), { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (entry.isDirectory()) await copy(folder, `${path}/`);
      else {
        await mkdir(dirname(join(vault, path)), { recursive: true });
        await writeFile(join(vault, path), await readFile(join(folder, path)));
      }
    }
  };
  await copy(snowbox);
  const body = "Semantic search compares passages with local embeddings. ";
  await writeFile(join(vault, "Similar A.md"), `---\ntags: [research/source]\n---\n${body.repeat(6)}`);
  await writeFile(join(vault, "Similar B.md"), `---\ntags: [research/source]\n---\n${body.repeat(6)}Unrelated tail.`);
  const before = {
    "Knowledge.md": await readFile(join(vault, "Knowledge.md"), "utf8"),
    "Projects/Glacier.md": await readFile(join(vault, "Projects/Glacier.md"), "utf8"),
  };

  await mkdir(state, { mode: 0o700 });
  await chmod(state, 0o700);
  const wrapper = join(workspace, "pkm-desktop-tags-test");
  // No PKM_TEST_RECOVERY_STATE: recovery mode refuses multi-note tag renames.
  // PKM_BATCH_STATE keeps the batch journal outside the vault for a safe replay.
  await writeFile(wrapper, `#!/bin/sh\nexport PKM_BATCH_STATE='${state}'\nexec '${desktopBinary}' '${vault}' --allow-write\n`);
  await chmod(wrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  const window = new Window(session);
  await window.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");

  await window.until("return document.querySelectorAll('.explorer-head .seg button').length >= 2");
  await window.run("[...document.querySelectorAll('.explorer-head .seg button')].find(b => b.textContent === 'Tags').click()");
  await window.until("return !!document.querySelector('[data-tag=\"research\"]')");
  await window.until("return !!document.querySelector('[data-tag=\"research\"] [data-tag-link=\"research/source\"]')");
  await window.run("document.querySelector('[data-tag-link=\"research\"]').click()");
  await window.until("return !!document.querySelector('[data-tag-note=\"Projects/Glacier.md\"]')");
  assert.ok(await window.run("return document.querySelectorAll('[data-tag-note]').length >= 2"),
    "a parent tag lists notes carrying it and its descendants");

  await window.goTo("Similar A.md");
  await window.until("return document.querySelector('.ctx-score') !== null");
  assert.match(await window.run("return document.querySelector('.ctx-score').textContent"), /\d\.\d\d/,
    "similar notes are ranked by score");

  await window.run("[...document.querySelectorAll('.explorer-head .seg button')].find(b => b.textContent === 'Tags').click()");
  await window.until("return !!document.querySelector('[data-rename-tag=\"research\"]')");
  await window.click(await window.css('[data-rename-tag="research"]'));
  await window.run(`
    const input = document.querySelector(".tag-rename input[aria-label='To']");
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setValue.call(input, "notes");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  `);
  await window.until("return !document.querySelector('.tag-rename button[type=submit]').disabled");
  await window.click(await window.button("Preview rename"));
  try {
    await window.until("return document.querySelectorAll('.tag-rename-preview li').length > 0");
  } catch (error) {
    const detail = await window.run("return document.querySelector('[data-rename-status]')?.textContent || document.body.innerText");
    throw new Error(`Tag rename preview did not list notes: ${detail}; ${error}`);
  }
  assert.equal(await window.run("return document.querySelectorAll('.tag-rename-preview li').length"), 4,
    "the preview lists all affected notes before writing");
  await window.click(await window.find("xpath", "//button[contains(.,'Rename 4 notes')]"));
  try {
    await window.until("return document.querySelector('[data-rename-status]')?.textContent.includes('Saved under')");
  } catch (error) {
    const detail = await window.run("return document.querySelector('[data-rename-status]')?.textContent || document.body.innerText");
    throw new Error(`Tag rename did not complete: ${detail}; ${error}`);
  }
  const status = await window.run("return document.querySelector('[data-rename-status]').textContent");
  assert.match(status, /Saved under [a-z0-9-]+ for recovery/);

  for (const [path, replacement] of [["Knowledge.md", ["research/source", "notes/source"]],
    ["Projects/Glacier.md", ["research", "notes"]]]) {
    const after = await readFile(join(vault, path), "utf8");
    assert.equal(after, before[path].replace(replacement[0], replacement[1]),
      `${path}: only the tag bytes changed`);
  }
  await window.until("return !!document.querySelector('[data-tag=\"notes\"]')");

  await window.click(await window.css(".deep-open"));
  await window.click(await window.button("Semantic"));
  await window.until("return document.body.innerText.includes('No local model here. Showing keyword results instead.')");
  // Explorer mode persists by design. Leave Files selected so later harnesses
  // sharing this webview profile start from the default explorer view.
  await window.run("[...document.querySelectorAll('.explorer-head .seg button')].find(b => b.textContent === 'Files').click()");
  await window.until("return !!document.querySelector('nav[aria-label=\"Files\"]')");
  console.log("desktop tags/search scenarios passed");
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  await rm(workspace, { recursive: true, force: true });
}
