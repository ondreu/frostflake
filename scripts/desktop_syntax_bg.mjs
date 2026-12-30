#!/usr/bin/env node
// Measures typing and scrolling in the native desktop window while the
// syntax parser runs on its blocking pool. The open note is small; the parsed
// source is the 1 MB pathological input, so the measurement isolates
// background parsing from rendering a 1 MB note.
//
// Prerequisites: the desktop app and its frontend are built, Xvfb is running
// and tauri-driver listens on 127.0.0.1:4444 (or TAURI_DRIVER_URL).
//   node scripts/desktop_syntax_bg.mjs apps/desktop/src-tauri/target/debug/pkm-desktop
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [desktopBinary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary, "usage: desktop_syntax_bg.mjs PKM_DESKTOP");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const SMALL = "# Small note\n\nA paragraph to type in.\n\n- [ ] A task\n";
const PADDING = 1_000_000;
const chunks = [
  "*a **a ".repeat(2048) + "b" + " a** a*".repeat(2048),
  "[ a_".repeat(2048),
  "[a](<b".repeat(2048),
].join("\n\n") + "\n\n";
const pathological = chunks + " ".repeat(PADDING - chunks.length);

async function webdriver(method, path, body) {
  const response = await fetch(`${driver}${path}`, {
    method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`);
  return value;
}

class Window {
  constructor(id) {
    this.id = id;
  }
  call(method, path, body) {
    return webdriver(method, `/session/${this.id}${path}`, body);
  }
  async find(using, value) {
    const found = await this.call("POST", "/element", { using, value });
    if (!found?.[ELEMENT]) throw new Error(`Unexpected element for ${value}: ${JSON.stringify(found)}`);
    return found[ELEMENT];
  }
  css(selector) {
    return this.find("css selector", selector);
  }
  run(script, ...args) {
    return this.call("POST", "/execute/sync", { script, args });
  }
  runAsync(script, ...args) {
    return this.call("POST", "/execute/async", { script, args });
  }
  async until(script, ...args) {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await this.run(script, ...args)) return;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`Timed out waiting for ${script}`);
  }
  async type(element, text) {
    await this.call("POST", `/element/${element}/value`, { text });
  }
}

function summary(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (fraction) => sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))] ?? 0;
  return { count: sorted.length, max: sorted.at(-1) ?? 0, p95: at(0.95), median: at(0.5) };
}

function metrics(sample) {
  const latencies = [];
  let pending = null;
  for (const event of sample.keys) {
    if (event.kind === "keydown") pending = event.at;
    else if (pending !== null) {
      latencies.push(event.at - pending);
      pending = null;
    }
  }
  return { frames: summary(sample.frames), key_to_input_ms: summary(latencies) };
}

const INSTRUMENT = `
  window.__lat = { keys: [], frames: [] };
  const edit = (target) => target && target.closest && target.closest("[aria-label='Note text']") !== null;
  document.addEventListener("keydown", (event) => {
    if (edit(event.target)) window.__lat.keys.push({ kind: "keydown", at: performance.now() });
  }, true);
  document.addEventListener("input", (event) => {
    if (edit(event.target)) window.__lat.keys.push({ kind: "input", at: performance.now() });
  }, true);
  let last = performance.now();
  const frame = (now) => {
    window.__lat.frames.push(now - last);
    last = now;
    window.__lat.raf = requestAnimationFrame(frame);
  };
  window.__lat.raf = requestAnimationFrame(frame);
  return true;
`;

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-syntax-"));
const vault = join(workspace, "vault");
const state = join(workspace, "recovery");
try {
  await mkdir(join(vault, "Notes"), { recursive: true });
  await mkdir(state, { mode: 0o700 });
  await chmod(state, 0o700);
  await writeFile(join(vault, "Notes/Small.md"), SMALL);
  const wrapper = join(workspace, "pkm-desktop-syntax");
  await writeFile(wrapper, `#!/bin/sh\nexport PKM_TEST_RECOVERY_STATE='${state}'\nexec '${desktopBinary}' '${vault}' --allow-write\n`);
  await chmod(wrapper, 0o755);

  const session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  const window = new Window(session);
  try {
    await window.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
    await window.run("return document.querySelector('.quick-open') !== null");
    await window.run("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true })); return true");
    await window.until("return document.querySelector(\"dialog.switcher input[aria-label='Find a note']\") !== null");
    const field = await window.css("dialog.switcher input[aria-label='Find a note']");
    await window.type(field, "Notes/Small.md\uE007");
    await window.until("return document.querySelector('.note-header[data-path=\"Notes/Small.md\"]') !== null");
    await window.until("return document.querySelector('.preview .ProseMirror') !== null");
    // The Tiptap editor: focus it with the caret at the end of the first paragraph.
    await window.run(`
      const root = document.querySelector(".preview .ProseMirror");
      const text = document.querySelector(".preview .unit.k-paragraph p");
      root.focus();
      const range = document.createRange();
      range.selectNodeContents(text);
      range.collapse(false);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      return true`);
    await window.until("return document.activeElement?.closest(\"[aria-label='Note text']\") != null");

    // Coalescing is covered by the web worker test; here the command itself is
    // one blocking request. A single call must return a full-document export.
    const single = await window.runAsync(`
      const done = arguments[arguments.length - 1];
      window.__TAURI_INTERNALS__.invoke("syntax_tree", { source: arguments[0], start: 0, end: 4096, maxBytes: 262144 })
        .then((json) => done({ ok: true, json }), (error) => done({ ok: false, error: String(error) }));
    `, pathological);
    assert.ok(single.ok, JSON.stringify(single));
    const root = JSON.parse(single.json).nodes[0].node;
    assert.equal(root.end, pathological.length, "the export must cover the whole 1 MB source");

    await window.run(INSTRUMENT);

    const baseline = await (async () => {
      await window.type(await window.css(".preview .ProseMirror"), "Baseline typing only. ");
      await window.run(`
        let element = document.querySelector(".preview");
        while (element && element.scrollHeight <= element.clientHeight) element = element.parentElement;
        const target = element ?? document.scrollingElement;
        window.__scrollStop = false;
        const step = () => {
          if (window.__scrollStop) return;
          target.scrollTop += 40;
          window.__scrollRaf = requestAnimationFrame(step);
        };
        window.__scrollRaf = requestAnimationFrame(step);
        return true;
      `);
      await new Promise((done) => setTimeout(done, 1200));
      await window.run("window.__scrollStop = true; cancelAnimationFrame(window.__scrollRaf); return true");
      return metrics(await window.run("return { keys: window.__lat.keys, frames: window.__lat.frames }"));
    })();

    await window.run("window.__lat.keys = []; window.__lat.frames = []; return true");
    await window.run(`
      window.__parseStop = false;
      window.__parseRun = (async () => {
        const source = arguments[0];
        const start = performance.now();
        let count = 0;
        for (;;) {
          const json = await window.__TAURI_INTERNALS__.invoke("syntax_tree", { source, start: 0, end: 4096, maxBytes: 262144 });
          if (typeof json !== "string") throw new Error("not a JSON string");
          count++;
          if (window.__parseStop) break;
        }
        return { count, elapsed: performance.now() - start };
      })();
      return true;
    `, pathological);
    await window.run(`
      let element = document.querySelector(".preview");
      while (element && element.scrollHeight <= element.clientHeight) element = element.parentElement;
      const target = element ?? document.scrollingElement;
      window.__scrollStop = false;
      const step = () => {
        if (window.__scrollStop) return;
        target.scrollTop += 40;
        window.__scrollRaf = requestAnimationFrame(step);
      };
      window.__scrollRaf = requestAnimationFrame(step);
      return true;
    `);
    await window.type(await window.css(".preview .ProseMirror"),
      "The quick brown fox jumps over the lazy dog. ");
    await new Promise((done) => setTimeout(done, 1200));
    await window.run("window.__scrollStop = true; cancelAnimationFrame(window.__scrollRaf); return true");
    await window.run("window.__parseStop = true; return true");
    const parsed = await window.call("POST", "/execute/async", {
      script: `const done = arguments[arguments.length - 1];
        window.__parseRun.then(done, (error) => done({ error: String(error) }));`,
      args: [],
    });
    const during = metrics(await window.run("return { keys: window.__lat.keys, frames: window.__lat.frames }"));

    const report = { parsed, baseline, during };
    console.log(JSON.stringify(report, null, 2));
    assert.ok(!parsed.error, JSON.stringify(parsed));
    assert.ok(parsed.count >= 3, `only ${parsed.count} parses ran during the interaction`);
    assert.ok(during.frames.max < 100, `a ${during.frames.max.toFixed(1)} ms frame gap while parsing`);
    assert.ok(during.key_to_input_ms.max < 100, `a ${during.key_to_input_ms.max.toFixed(1)} ms key latency while parsing`);
    console.log("PASS");
  } finally {
    await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  }
} finally {
  await import("node:fs/promises").then(({ rm }) => rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));
}
