#!/usr/bin/env node
// Dana run 10, finding #5: Daily quick access on the Linux desktop created
// today's note (or left it in the tree) but kept the previous note open.
// This scenario drives the real native window through tauri-driver: it opens
// a note, types an edit, then presses Daily by its exact accessible name and
// asserts today's note is the editor. Pressing twice and a pending edit are
// checked on the same synthetic vault, byte for byte.
import { ARRIVE } from "./desktop_still.mjs";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { openSwitcher } from "./desktop_goto.mjs";

const [desktopBinary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary, "usage: desktop_daily_open.mjs PKM_DESKTOP");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const encode = (text) => Buffer.from(text, "utf8");

async function webdriver(method, path, body) {
  const response = await fetch(`${driver}${path}`, {
    method, headers: { "content-type": "application/json" },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(60_000),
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
    if (!found?.[ELEMENT]) throw new Error(`No element for ${value}: ${JSON.stringify(found)}`);
    return found[ELEMENT];
  }
  css(selector) { return this.find("css selector", selector); }
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); }
  async click(element) {
    await this.call("POST", "/execute/sync", {
      script: `${ARRIVE} arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' });`,
      args: [{ [ELEMENT]: element }],
    });
    await this.call("POST", `/element/${element}/click`, {});
  }
  type(element, text) { return this.call("POST", `/element/${element}/value`, { text }); }
  /** Opens a file through the quick switcher; the Explorer folder starts collapsed. */
  async goTo(path) {
    await openSwitcher(this);
    await this.type(await this.css("dialog.switcher input[aria-label='Find a note']"), `${path}\uE007`);
    // Enter opens what the search answers; until then the dialog stays.
    await this.until("return !document.querySelector('dialog.switcher[open]')");
  }
  async until(script, ...args) {
    for (let attempt = 0; attempt < 120; attempt++) {
      let value;
      try { value = await this.run(script, ...args); }
      catch (error) {
        if (!/no such frame|before the unload event|stale element/.test(String(error))) throw error;
      }
      if (value) return value;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`Timed out waiting for ${script}`);
  }
}

const workspace = await mkdtemp(join(tmpdir(), "ff-daily-open-"));
let session;
try {
  const vault = join(workspace, "vault");
  const state = join(workspace, "recovery");
  const notePath = "Art projects/New note.md";
  const original = "# New note\n\nLeaf painting in autumn\n";
  await mkdir(dirname(join(vault, notePath)), { recursive: true });
  await mkdir(dirname(join(vault, "Daily/2026-12-05.md")), { recursive: true });
  await writeFile(join(vault, notePath), encode(original));
  await writeFile(join(vault, "Daily/2026-12-05.md"), encode("Old daily entry\n"));
  await mkdir(state, { mode: 0o700 });
  await chmod(state, 0o700);
  const wrapper = join(workspace, "pkm-desktop-daily-open");
  await writeFile(wrapper, `#!/bin/sh\nexport PKM_TEST_RECOVERY_STATE='${state}'\nexec '${desktopBinary}' '${vault}' --allow-write\n`);
  await chmod(wrapper, 0o755);

  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  const window = new Window(session);
  await window.until("return document.querySelector('.brand small')?.textContent === 'Local vault'");
  // execute/sync runs a function body: use a plain `return`. An IIFE script
  // returns null on this WebKitWebDriver, which would make every date check
  // look for the literal day "null".
  const today = await window.run(`
    const pad = (value) => String(value).padStart(2, "0");
    const now = new Date();
    return now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate());
  `);
  assert.match(today ?? "", /^\d{4}-\d{2}-\d{2}$/, `the window must report a local day, got ${JSON.stringify(today)}`);

  // The name-driven lookup Dana's walk used must reach the quick access, not
  // the Explorer folder that also reads exactly "Daily". Wait for both the
  // sidebar row and the Explorer tree: a fresh window paints the vault name
  // before either is mounted.
  await window.until("return document.querySelector('button.daily-open') !== null && document.querySelectorAll('button.tree-row').length > 0");
  // Use WebDriver's own first-match XPath lookup: it is exactly the
  // name-driven click Dana's walk performed, and avoids execute/sync, whose
  // return value WebKitWebDriver reports as null for these probes.
  const quick = await window.css("button.daily-open");
  const named = await window.find("xpath", "//button[@title='Daily' or normalize-space(.)='Daily']");
  assert.equal(named, quick, "exact 'Daily' lookup must reach the quick access, not the Explorer folder row");
  assert.equal(await window.call("GET", `/element/${quick}/attribute/aria-label`), "Daily",
    "the quick access carries a stable accessible name");

  // Open the old note and leave an edit unsaved in the visual editor.
  await window.goTo(notePath);
  await window.until(`return document.querySelector('.preview .ProseMirror')?.textContent.includes('Leaf painting in autumn')`);
  await window.type(await window.css(".preview .ProseMirror"), "Pending edit line");
  await window.click(await window.css("button.daily-open"));
  await window.until(`return document.querySelector('.daily-editor')?.dataset.date === '${today}'`);
  const opened = await window.run("return document.querySelector('.daily-editor').dataset.path");
  assert.equal(opened, `Daily/${today}.md`, "the editor shows today's daily note");
  assert.equal(await readFile(join(vault, `Daily/${today}.md`), "utf8"), `---\ndate: ${today}\n---\n`,
    "opening Daily creates today's note with its date alone, once");

  // A second press is idempotent: the same note stays open and no extra file
  // is written.
  await window.click(await window.css("button.daily-open"));
  await window.until(`return document.querySelector('.daily-editor')?.dataset.date === '${today}'`);
  assert.equal(await window.run("return document.querySelector('.daily-editor').dataset.path"), opened);
  const dailyFiles = (await readdir(join(vault, "Daily"))).sort();
  assert.deepEqual(dailyFiles, [`2026-12-05.md`, `${today}.md`].sort(),
    "pressing Daily twice creates one note for today");

  // The pending edit was saved first: its bytes are present, the original
  // bytes outside the inserted text are untouched, and the daily note was
  // not clobbered by the old note's save.
  await window.until("return [...document.querySelectorAll('p.status')].some((p) => p.textContent === 'Saved.')");
  const saved = await readFile(join(vault, notePath), "utf8");
  assert.ok(saved.includes("Pending edit line"), `pending edit survived: ${JSON.stringify(saved)}`);
  assert.ok(saved.startsWith(original.slice(0, original.indexOf("\n\n") + 2)),
    "the original bytes before the edit were preserved");
  assert.equal(await readFile(join(vault, `Daily/${today}.md`), "utf8"), `---\ndate: ${today}\n---\n`,
    "the new daily note was not overwritten by the previous note's edit");
  console.log("Desktop Daily quick access passed.");
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
