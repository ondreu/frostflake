#!/usr/bin/env node
// Focused reload -> goTo race probe for the native desktop window. Drives the
// real desktop binary through tauri-driver on one synthetic vault and repeats
// the post-reload quick-switcher open N times. Run inside desktop_rig.sh:
//   node scripts/desktop_goto_probe.mjs <pkm-desktop> [iterations] [new|old]
// `old` reproduces the pre-fix harness (stale quick-open wait + one keydown);
// `new` uses the fixed helpers. No data outside the mkdtemp vault is touched.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openSwitcher, reloadDocument, SHORTCUT_SCRIPT } from "./desktop_goto.mjs";

const [binaryArg, countArg = "40", mode = "new"] = process.argv.slice(2);
assert.ok(binaryArg && ["new", "old"].includes(mode), "usage: probe.mjs PKM_DESKTOP [iterations] [new|old]");
const binary = resolve(binaryArg);
const iterations = Number(countArg);
assert.ok(Number.isInteger(iterations) && iterations > 0, "iterations must be a positive integer");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const NOTE = "Data/Typing burst.md";

async function webdriver(method, path, body) {
  const response = await fetch(`${driver}${path}`, {
    method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`);
  return value;
}

class Window {
  constructor(id) { this.id = id; }
  call(method, path, body) { return webdriver(method, `/session/${this.id}${path}`, body); }
  run(script, ...args) {
    return this.call("POST", "/execute/sync", { script, args });
  }
  css(selector) {
    return this.call("POST", "/element", { using: "css selector", value: selector }).then((found) => found[ELEMENT]);
  }
  type(element, text) {
    return this.call("POST", `/element/${element}/value`, { text });
  }
  async until(script) {
    for (let attempt = 0; attempt < 100; attempt++) {
      let value;
      try { value = await this.run(script); } catch (error) {
        if (!/no such frame|before the unload event|stale element/.test(String(error))) throw error;
      }
      if (value) return value;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`Timed out waiting for ${script}`);
  }
  state() {
    return this.run(`return JSON.stringify({
      ready: document.readyState,
      button: !!document.querySelector('button.quick-open'),
      dialog: !!document.querySelector('dialog.switcher'),
      open: !!document.querySelector('dialog.switcher[open]'),
      field: !!document.querySelector("dialog.switcher[open] input[aria-label='Find a note']"),
      note: document.querySelector('.doc .note-header')?.dataset.path ?? null
    })`);
  }
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-goto-race-"));
let session;
try {
  const vault = join(workspace, "vault");
  const recovery = join(workspace, "recovery");
  await mkdir(join(vault, "Data"), { recursive: true });
  await writeFile(join(vault, NOTE), "# Burst\n\nline1\nline2\n", "utf8");
  await writeFile(join(vault, "Data/Other.md"), "# Other\n", "utf8");
  await mkdir(recovery, { mode: 0o700 });
  await chmod(recovery, 0o700);
  const wrapper = join(workspace, "pkm-goto-probe");
  await writeFile(wrapper, `#!/bin/sh\nexport PKM_TEST_RECOVERY_STATE='${recovery}'\nexec '${binary}' '${vault}' --allow-write\n`);
  await chmod(wrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  const window = new Window(session);
  await window.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
  await window.until("return document.querySelector('button.quick-open') !== null");
  await window.until("return [...document.querySelectorAll(\"nav[aria-label='Files'] button\")].some((button) => button.title === 'Data')");
  console.log(`probe mode=${mode} iterations=${iterations}`);

  for (let i = 1; i <= iterations; i++) {
    if (mode === "new") await reloadDocument(window);
    else {
      await window.run("window.location.reload(); return true");
      await window.until("return document.querySelector('button.quick-open') !== null");
    }
    let attempts = 1;
    if (mode === "new") attempts = await openSwitcher(window);
    else {
      await window.run(SHORTCUT_SCRIPT);
      await window.until("return !!document.querySelector(\"dialog.switcher[open] input[aria-label='Find a note']\")");
    }
    await window.type(await window.css("dialog.switcher input[aria-label='Find a note']"), `${NOTE}\uE007`);
    // Enter opens what the search answers; until then the dialog stays.
    await window.until("return !document.querySelector('dialog.switcher[open]')");
    await window.until(`return document.querySelector('.doc .note-header')?.dataset.path === ${JSON.stringify(NOTE)}`);
    if (i % 5 === 0 || i === 1) console.log(`  ${i}/${iterations} ok (keydowns=${attempts})`);
  }
  console.log(`RESULT ${mode}: ${iterations}/${iterations} reload+goTo cycles passed`);
} catch (error) {
  let state = "unavailable";
  try { if (session) state = await new Window(session).state(); } catch { /* navigation may be in flight */ }
  console.error(`FAILED ${mode}: ${error.message}; state=${state}`);
  process.exitCode = 1;
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
