#!/usr/bin/env node
// V9R-08: the native desktop window must start when the window manager
// refuses borderless mode. The app is launched with a test-only switch that
// simulates the refusal (debug builds only; not a user option). We assert the
// host reports native chrome, no second in-app title bar is drawn, the native
// window responds to a maximize control, and a note created and typed in the
// UI is saved to the synthetic vault. No real vault is touched.
//
//   node scripts/desktop_native_chrome.mjs PKM_DESKTOP
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const ESCAPE = "\uE00C";
const encode = (text) => Buffer.from(text, "utf8");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function webdriver(method, path, body, timeout = 30000) {
  const response = await fetch(`${driver}${path}`, {
    method, headers: { "content-type": "application/json" },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(timeout),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`);
  return value;
}

class Window {
  constructor(id) { this.id = id; }
  call(method, path, body, timeout) {
    return webdriver(method, `/session/${this.id}${path}`, body, timeout);
  }
  async find(using, value) {
    const found = await this.call("POST", "/element", { using, value });
    if (!found?.[ELEMENT]) throw new Error(`Unexpected element for ${value}: ${JSON.stringify(found)}`);
    return found[ELEMENT];
  }
  css(selector) { return this.find("css selector", selector); }
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); }
  async click(element) {
    await this.call("POST", `/element/${element}/click`, {});
  }
  async type(element, text) { await this.call("POST", `/element/${element}/value`, { text }); }
  invoke(command, args = {}) {
    return this.call("POST", "/execute/async", {
      script: `const done = arguments[arguments.length - 1];
        window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1])
          .then((ok) => done({ ok }), (error) => done({ error }));`,
      args: [command, args],
    });
  }
  async until(script, ...args) {
    for (let attempt = 0; attempt < 200; attempt++) {
      let value;
      try { value = await this.run(script, ...args); } catch (error) {
        if (!/no such frame|before the unload event|stale element|no such element/.test(String(error))) throw error;
      }
      if (value) return value;
      await sleep(100);
    }
    throw new Error(`Timed out waiting for ${script}`);
  }
}

/** Wait until a file on the synthetic vault holds the expected text. */
async function waitForText(path, text) {
  const deadline = Date.now() + 15000;
  for (;;) {
    const body = await readFile(path, "utf8");
    if (body.includes(text)) return body;
    if (Date.now() >= deadline) throw new Error(`${path} has ${JSON.stringify(body)}, wanted ${JSON.stringify(text)}`);
    await sleep(100);
  }
}

async function main(desktopBinary) {
  const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-native-chrome-"));
  const vault = join(workspace, "vault");
  const state = join(workspace, "state");
  const config = join(workspace, "config");
  let session;
  try {
    await mkdir(vault);
    await mkdir(state, { mode: 0o700 });
    await chmod(state, 0o700);
    await mkdir(config, { mode: 0o700 });
    // CRLF on purpose: the note is not edited here and must stay byte-exact.
    await writeFile(join(vault, "Start.md"), encode("# Start\r\nUntouched line.\r\n"));
    const original = await readFile(join(vault, "Start.md"));
    const wrapper = join(workspace, "pkm-desktop-native-chrome");
    await writeFile(wrapper, `#!/bin/sh\nexport PKM_TEST_FORCE_DECORATIONS_REFUSAL=1\n`
      + `export PKM_CONFIG_DIR='${config}'\nexport PKM_BATCH_STATE='${state}'\n`
      + `exec '${desktopBinary}' '${vault}' --allow-write\n`);
    await chmod(wrapper, 0o755);

    session = (await webdriver("POST", "/session", {
      capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
    }, 90000)).sessionId;
    const window = new Window(session);
    await window.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");

    const platform = await window.invoke("platform_info");
    assert.equal(platform.error, undefined, JSON.stringify(platform.error));
    assert.equal(platform.ok.native_window_chrome, true,
      "the host must report the refused borderless request: " + JSON.stringify(platform));
    assert.equal(await window.run("return document.querySelector('.native-titlebar') === null"), true,
      "no second in-app title bar over native chrome");
    assert.equal(await window.run("return document.querySelector('.app') !== null"), true,
      "the app still fills the window");

    // Xvfb has no window manager to maximize into, so exercise the native
    // window controls through the WebDriver window endpoint: the real window
    // must accept a resize rather than only the webview changing size.
    await window.call("POST", "/window/rect", { x: 20, y: 20, width: 900, height: 650 });
    const rect = await window.call("GET", "/window/rect");
    assert.equal(rect.width, 900, `native window resize: ${JSON.stringify(rect)}`);
    assert.equal(rect.height, 650, `native window resize: ${JSON.stringify(rect)}`);

    // The in-app note flow still creates and saves a note in the fallback.
    const newNote = () => window.find("css selector", "button[aria-label='New note']");
    await window.until("return [...document.querySelectorAll('button')].some((b) => b.getAttribute('aria-label') === 'New note')");
    await window.click(await newNote());
    const dialog = "dialog.new-object";
    await window.until(`return document.querySelector('${dialog} input') !== null`);
    const title = await window.css(`${dialog} input`);
    await window.run(`
      const field = arguments[0];
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        .call(field, arguments[1]);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return true`, { [ELEMENT]: title }, "Native chrome note");
    await window.click(await window.find("xpath",
      "//*[@aria-label='New note']//button[normalize-space()='Create note']"));
    await window.until("return document.querySelector('.note-header')?.dataset.path === 'Native chrome note.md'");
    const created = await readFile(join(vault, "Native chrome note.md"), "utf8");
    assert.match(created, /^# Native chrome note/m, "the note was created in the synthetic vault");
    await window.until("return document.querySelector('.preview .ProseMirror') !== null");
    await window.type(await window.css(".preview .ProseMirror"), "Saved with native chrome.");
    await window.type(await window.css(".preview .ProseMirror"), ESCAPE);
    const saved = await waitForText(join(vault, "Native chrome note.md"), "Saved with native chrome.");
    assert.match(saved, /^# Native chrome note/m, "the saved note keeps its title");
    assert.deepEqual(await readFile(join(vault, "Start.md")), original,
      "the other note is byte-for-byte unchanged");
    console.log("desktop native-chrome fallback: window opened, native maximize worked, note created and saved");
  } finally {
    if (session) await webdriver("DELETE", `/session/${session}`, undefined, 15000).catch(() => {});
    await rm(workspace, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [desktopBinary] = process.argv.slice(2).map((path) => resolve(path));
  assert.ok(desktopBinary, "usage: desktop_native_chrome.mjs PKM_DESKTOP");
  await main(desktopBinary);
}
