#!/usr/bin/env node
// Loops the exact sourceView step from desktop_window.mjs on a real Tauri app:
// fresh vault + wrapper each iteration, quick-switch to the sources note, then
// open View options and click Source through WebKitWebDriver. Captures the DOM
// state at the moment a click is rejected as "element not interactable".
//
//   node scripts/desktop_sourceview_loop.mjs PKM_DESKTOP [--runs 50] [--gap 0]
//     [--mode old|fixed]
// Needs tauri-driver on TAURI_DRIVER_URL (default 127.0.0.1:4444) and DISPLAY.
import { ARRIVE } from "./desktop_still.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  runs: { type: "string", default: "50" },
  gap: { type: "string", default: "0" },
  mode: { type: "string", default: "old" },
  probe: { type: "boolean", default: false },
  trace: { type: "boolean", default: false },
} });
const runs = Number(values.runs);
const gap = Number(values.gap);
const desktopBinary = resolve(positionals[0]);
assert.ok(runs > 0 && desktopBinary && Number.isFinite(gap) && gap >= 0, "usage: desktop_sourceview_loop.mjs PKM_DESKTOP [--runs N] [--gap MS]");
assert.ok(values.mode === "old" || values.mode === "fixed", "bad mode");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const SOURCES = "Research/Café sources.md";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function webdriver(method, path, body) {
  const response = await fetch(`${driver}${path}`, {
    method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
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
    if (!found?.[ELEMENT]) throw new Error(`Unexpected element for ${value}: ${JSON.stringify(found)}`);
    return found[ELEMENT];
  }
  css(selector) { return this.find("css selector", selector); }
  async type(element, text) { await this.call("POST", `/element/${element}/value`, { text }); }
  // Mirrors Window.click in desktop_window.mjs (scroll into view, then click).
  async click(element) {
    await this.call("POST", "/execute/sync", {
      script: `${ARRIVE} arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' });`,
      args: [{ [ELEMENT]: element }],
    });
    await this.call("POST", `/element/${element}/click`, {});
  }
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); }
  async until(script, ...args) {
    for (let attempt = 0; attempt < 100; attempt++) {
      let value;
      try { value = await this.run(script, ...args); } catch (error) {
        if (!/no such frame|before the unload event|stale element/.test(String(error))) throw error;
      }
      if (value) return value;
      await sleep(100);
    }
    throw new Error(`Timed out waiting for ${script}`);
  }
  async goTo(path) {
    await this.run("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));");
    await this.until("return !!document.querySelector(\"dialog.switcher[open] input[aria-label='Find a note']\")");
    await this.type(await this.css("dialog.switcher input[aria-label='Find a note']"), `${path}\uE007`);
    // Enter opens what the search answers; until then the dialog stays.
    await this.until("return !document.querySelector('dialog.switcher[open]')");
  }
}
async function sourceView(window) {
  await window.click(await window.css(".editor-options summary"));
  if (values.probe) console.log(`  probe-open=${JSON.stringify(await diagnose(window))}`);
  if (gap) await sleep(gap);
  if (values.probe) console.log(`  probe-gap=${JSON.stringify(await diagnose(window))}`);
  await window.click(await window.find("xpath", "//div[@aria-label='View']/button[normalize-space()='Source']"));
  await window.until("return document.querySelector('.editor textarea.source-input') !== null");
}
async function diagnose(window) {
  return window.run(`const details = document.querySelector('.editor-options');
    const button = [...document.querySelectorAll('[aria-label="View"] button')].find((b) => b.textContent.trim() === 'Source');
    const rect = button?.getBoundingClientRect();
    const mid = rect ? document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) : null;
    return { open: details?.open ?? null, menuDisplay: getComputedStyle(details?.querySelector('.editor-options-menu') ?? document.body).display,
      buttonRect: rect ? [rect.x, rect.y, rect.width, rect.height] : null,
      hit: mid ? mid.outerHTML.slice(0, 160) : null,
      active: document.activeElement?.outerHTML?.slice(0, 160),
      status: document.querySelector('p.status')?.textContent,
      sourceField: !!document.querySelector('.editor textarea.source-input'),
      focusCalls: (window.__focusCalls ?? []).slice(-8) };`).catch((e) => String(e));
}
const workspace = await mkdtemp(join(tmpdir(), "pkm-sourceview-loop-"));
const fixture = Object.fromEntries(Object.entries(
  JSON.parse(await readFile(resolve("scripts/fixtures/web_fixture.json"), "utf8")).files)
  .filter(([path]) => !/^(Inbox\/|Tasks fixture\.md|Templates\/|\.frostflake\/)/.test(path)));
let passed = 0;
let failed = 0;
try {
  for (let run = 1; run <= runs; run++) {
    const vault = join(workspace, `vault-${run}`);
    const state = join(workspace, `state-${run}`);
    for (const [path, text] of Object.entries(fixture)) {
      const target = join(vault, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, text);
    }
    await mkdir(state, { mode: 0o700 });
    const wrapper = join(workspace, `pkm-desktop-${run}`);
    await writeFile(wrapper, `#!/bin/sh\nexport PKM_TEST_RECOVERY_STATE='${state}'\nexec '${desktopBinary}' '${vault}' --allow-write\n`);
    await chmod(wrapper, 0o755);
    const started = Date.now();
    let session;
    let error = null;
    let window;
    try {
      session = (await webdriver("POST", "/session", {
        capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
      })).sessionId;
      window = new Window(session);
      await window.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
      await window.goTo(SOURCES);
      await window.until("return document.querySelector('.preview .ProseMirror') !== null || document.querySelector('.note-header') !== null");
      await window.until("return document.body.innerText.toLowerCase().includes('batch changes')");
      if (values.trace) await window.run(`
        window.__focusCalls = [];
        const original = HTMLElement.prototype.focus;
        HTMLElement.prototype.focus = function (...args) {
          window.__focusCalls.push({ tag: this.tagName, cls: String(this.className).slice(0, 60),
            stack: (new Error()).stack?.split('\\n').slice(1, 6).join(' | ') });
          return original.apply(this, args);
        };
        return true;`);
      await sourceView(window);
    } catch (caught) {
      error = caught;
    } finally {
      const state = window ? await diagnose(window) : null;
      if (error) {
        failed++;
        console.log(`FAIL run=${run} mode=${values.mode} gap=${gap} ms=${Date.now() - started} err=${error.message}`);
        console.log(`  debug=${JSON.stringify(state)}`);
      }
      if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
    }
    if (!error) {
      passed++;
      console.log(`PASS run=${run} mode=${values.mode} gap=${gap} ms=${Date.now() - started}`);
    } else break;
  }
  console.log(JSON.stringify({ runs, mode: values.mode, gap, passed, failed }));
  if (failed) process.exitCode = 1;
} finally {
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
process.exit(failed ? 1 : 0);
