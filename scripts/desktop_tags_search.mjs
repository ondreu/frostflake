#!/usr/bin/env node
// Native desktop scenarios for tags and search: nested tags, a tagged note
// list, a previewed subtree rename applied as one batch, ranked similar notes
// in Context, and a clear semantic fallback. Run against a synthetic vault.
import { ARRIVE } from "./desktop_still.mjs";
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
      script: `${ARRIVE} arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' });`,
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
    await this.until("return !!document.querySelector(\"dialog.switcher[open] input[aria-label='Find a note']\")");
    await this.type(await this.css("dialog.switcher input[aria-label='Find a note']"), `${path}\uE007`);
    // Enter opens what the search answers; until then the dialog stays.
    await this.until("return !document.querySelector('dialog.switcher[open]')");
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
  await window.until("return !!document.querySelector('.base-view tr[data-path=\"Projects/Glacier.md\"]')");
  assert.ok(await window.run("return document.querySelectorAll('.base-view tr[data-path]').length >= 2"),
    "a parent tag lists notes carrying it and its descendants");

  await window.goTo("Similar A.md");
  await window.until("return document.querySelector('.ctx-score') !== null");
  assert.match(await window.run("return document.querySelector('.ctx-score').textContent"), /^\d+%$/,
    "similar notes are ranked by score");

  assert.ok(await window.run("return document.querySelectorAll('[data-rename-tag]').length === 0"),
    "the Tags view has no Rename button");
  await window.click(await window.css(".side-foot button[aria-label='Settings']"));
  await window.click(await window.find("xpath", "//nav[@aria-label='Settings sections']//button[normalize-space()='Vault']"));
  await window.until("return !!document.querySelector('.tag-rename.tool button[aria-label=\"Rename tag…\"]')");
  await window.click(await window.css('.tag-rename.tool button[aria-label="Rename tag…"]'));
  await window.run(`
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    const inputs = document.querySelectorAll(".tag-rename.tool input");
    setValue.call(inputs[0], "research");
    inputs[0].dispatchEvent(new Event("input", { bubbles: true }));
    setValue.call(inputs[1], "notes");
    inputs[1].dispatchEvent(new Event("input", { bubbles: true }));
  `);
  await window.until("return !document.querySelector('.tag-rename.tool button[type=submit]').disabled");
  await window.click(await window.button("Preview rename"));
  await window.until("return document.querySelectorAll('.tag-rename.tool .tag-rename-preview li').length > 0");
  assert.equal(await window.run("return document.querySelectorAll('.tag-rename.tool .tag-rename-preview li').length"), 4,
    "the preview lists all affected notes before writing");
  await window.click(await window.find("xpath", "//button[contains(.,'Rename 4 notes')]"));
  await window.until("return document.querySelector('.tag-rename.tool [data-rename-status]')?.textContent.includes('Saved under')");
  const status = await window.run("return document.querySelector('.tag-rename.tool [data-rename-status]').textContent");
  assert.match(status, /Saved under [a-z0-9-]+ for recovery/);

  for (const [path, replacement] of [["Knowledge.md", ["research/source", "notes/source"]],
    ["Projects/Glacier.md", ["research", "notes"]]]) {
    const after = await readFile(join(vault, path), "utf8");
    assert.equal(after, before[path].replace(replacement[0], replacement[1]),
      `${path}: only the tag bytes changed`);
  }
  // The rename now runs in Settings: close it, revisit Tags and check the new tree.
  await window.click(await window.css(".settings-workspace button[aria-label='Close settings']"));
  await window.run("[...document.querySelectorAll('.explorer-head .seg button')].find(b => b.textContent === 'Files').click()");
  await window.run("[...document.querySelectorAll('.explorer-head .seg button')].find(b => b.textContent === 'Tags').click()");
  await window.until("return !!document.querySelector('[data-tag=\"notes\"]')");

  await window.click(await window.css(".deep-open"));
  await window.type(await window.css(".deep-search input[aria-label='Search notes']"), "crystal");
  await window.until("return document.querySelector('.deep-search-results section[data-by=\"words\"] .deep-hit mark') !== null");
  // Explorer mode persists by design. Leave Files selected so later harnesses
  // sharing this webview profile start from the default explorer view.
  await window.run("[...document.querySelectorAll('.explorer-head .seg button')].find(b => b.textContent === 'Files').click()");
  await window.until("return !!document.querySelector('nav[aria-label=\"Files\"]')");
  console.log("desktop tags/search scenarios passed");
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}