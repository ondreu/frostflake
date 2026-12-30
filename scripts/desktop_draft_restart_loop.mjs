#!/usr/bin/env node
// Isolates the WEX-02 draft-restart step from desktop_window.mjs and loops it
// on fresh vaults: type in the live preview, wait for the draft store, kill
// the app, relaunch, and require the typed text in the vault and the preview.
//
//   node scripts/desktop_draft_restart_loop.mjs PKM_DESKTOP [--runs 30] [--mode old|fixed] [--gap 0]
// `old` samples the file once right after the units render (the pre-fix
// harness); `fixed` waits for the saved bytes. --gap injects latency
// before that sample to widen the race for the control arm (milliseconds;
// parseArgs does not map kebab-case flags to camelCase option keys).
// Needs tauri-driver on TAURI_DRIVER_URL (default 127.0.0.1:4444) and DISPLAY.
import { ARRIVE } from "./desktop_still.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { waitForSavedDraft } from "./draft_restart_wait.mjs";

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  runs: { type: "string", default: "30" },
  mode: { type: "string", default: "fixed" },
  gap: { type: "string", default: "0" },
} });
const runs = Number(values.runs);
const gapMs = Number(values.gap);
const desktopBinary = resolve(positionals[0]);
assert.ok(runs > 0 && desktopBinary, "usage: desktop_draft_restart_loop.mjs PKM_DESKTOP [--runs N]");
assert.ok(values.mode === "fixed" || values.mode === "old", "mode must be fixed or old");
assert.ok(Number.isInteger(gapMs) && gapMs >= 0, "gap must be a non-negative integer of ms");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const draftPath = "Data/Draft restart.md";
const baseText = "Restart draft base.\n\nSecond paragraph stays.\n";
const wanted = "Restart draft base. RESTART_DRAFT\n\nSecond paragraph stays.\n";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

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
    if (!found?.[ELEMENT]) throw new Error(`Unexpected element for ${value}: ${JSON.stringify(found)}`);
    return found[ELEMENT];
  }
  css(selector) { return this.find("css selector", selector); }
  async type(element, text) { await this.call("POST", `/element/${element}/value`, { text }); }
  async click(element) {
    await this.call("POST", "/execute/sync", { script: ARRIVE, args: [] });
    await this.call("POST", `/element/${element}/click`, {});
  }
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); }
  invoke(command, args = {}) {
    return this.call("POST", "/execute/async", {
      script: `const done = arguments[arguments.length - 1];
        window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1])
          .then((ok) => done({ ok }), (error) => done({ error: String(error) }));`,
      args: [command, args],
    });
  }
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
}

async function previewView(window) {
  await window.run(`
    const toggle = [...document.querySelectorAll('[aria-label="View"] button')]
      .find((button) => button.textContent.trim() === 'Preview');
    if (toggle && toggle.getAttribute('aria-pressed') !== 'true') toggle.click();
    return true`);
  await window.until("return document.querySelector('.preview .ProseMirror') !== null");
}

async function launch(wrapper) {
  const id = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  const window = new Window(id);
  await window.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
  return window;
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-draft-restart-loop-"));
let passed = 0;
let failed = 0;
try {
  for (let run = 1; run <= runs; run++) {
    const vault = join(workspace, `vault-${run}`);
    const state = join(workspace, `state-${run}`);
    await mkdir(join(vault, "Data"), { recursive: true });
    await mkdir(state, { mode: 0o700 });
    await writeFile(join(vault, draftPath), baseText);
    const wrapper = join(workspace, `pkm-desktop-${run}`);
    await writeFile(wrapper, `#!/bin/sh\nexport PKM_TEST_RECOVERY_STATE='${state}'\nexec '${desktopBinary}' '${vault}' --allow-write\n`);
    await chmod(wrapper, 0o755);
    const started = Date.now();
    let session;
    let error = null;
    const observations = [];
    try {
      const window = await launch(wrapper);
      session = window.id;
      await window.run("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));");
      await window.until("return !!document.querySelector(\"dialog.switcher[open] input[aria-label='Find a note']\")");
      await window.type(await window.css("dialog.switcher input[aria-label='Find a note']"), `${draftPath}\uE007`);
      // Enter opens what the search answers; until then the dialog stays.
      await window.until("return !document.querySelector('dialog.switcher[open]')");
      await window.until(`return document.querySelector('.doc .note-header')?.dataset.path === arguments[0]`, draftPath);
      await window.until("return document.querySelector('.preview .ProseMirror') !== null || document.querySelector('.note-header') !== null");
      await previewView(window);
      await window.until("return document.querySelectorAll('.preview [data-unit]').length >= 2");
      await window.click(await window.find("xpath", "//div[@data-unit='paragraph']"));
      await window.run(`
        const range = document.createRange();
        range.selectNodeContents(document.querySelector(".preview .unit[data-unit='paragraph'] p"));
        range.collapse(false);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        return true`);
      await window.call("POST", `/element/${await window.css(".preview .ProseMirror")}/value`, { text: " RESTART_DRAFT" });
      let landed = null;
      for (let attempt = 0; attempt < 100; attempt++) {
        const result = await window.invoke("get_draft", { path: draftPath });
        observations.push(result?.ok?.text ?? result?.error ?? null);
        if (result.ok?.text === wanted) { landed = result.ok; break; }
        if (await readFile(join(vault, draftPath), "utf8").catch(() => null) === wanted) {
          landed = { text: wanted };
          break;
        }
        await sleep(100);
      }
      assert.equal(landed?.text, wanted, "the full draft landed before the app was killed");
      await webdriver("DELETE", `/session/${session}`);
      session = undefined;
      const restarted = await launch(wrapper);
      session = restarted.id;
      await restarted.run("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));");
      await restarted.until("return !!document.querySelector(\"dialog.switcher[open] input[aria-label='Find a note']\")");
      await restarted.type(await restarted.css("dialog.switcher input[aria-label='Find a note']"), `${draftPath}\uE007`);
      // Enter opens what the search answers; until then the dialog stays.
      await restarted.until("return !document.querySelector('dialog.switcher[open]')");
      await restarted.until(`return document.querySelector('.doc .note-header')?.dataset.path === arguments[0]`, draftPath);
      await restarted.until("return document.querySelector('.preview .ProseMirror') !== null || document.querySelector('.note-header') !== null");
      await previewView(restarted);
      await restarted.until("return document.querySelectorAll('.preview [data-unit]').length >= 2");
      if (gapMs) await sleep(gapMs);
      const saved = values.mode === "fixed"
        ? await waitForSavedDraft({
          read: () => readFile(join(vault, draftPath), "utf8"),
          expected: wanted,
          what: "the draft survived the app restart and was saved",
        })
        : await readFile(join(vault, draftPath), "utf8");
      assert.equal(saved, wanted, "the draft survived the app restart and was saved");
      await restarted.until("return document.querySelector('.preview')?.textContent.includes('RESTART_DRAFT')");
    } catch (caught) {
      error = caught;
    } finally {
      if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
    }
    if (error) {
      failed++;
      console.log(`FAIL run=${run} mode=${values.mode} gap=${gapMs} ms=${Date.now() - started} err=${error.message}`);
      console.log(`  draft_observations=${JSON.stringify(observations.slice(-12))} disk=${JSON.stringify(await readFile(join(vault, draftPath), "utf8").catch((e) => String(e)))}`);
      break;
    }
    passed++;
    console.log(`PASS run=${run} mode=${values.mode} gap=${gapMs} ms=${Date.now() - started}`);
  }
  console.log(JSON.stringify({ runs, mode: values.mode, gapMs, passed, failed }));
  if (failed) process.exitCode = 1;
} finally {
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
process.exit(failed ? 1 : 0);
