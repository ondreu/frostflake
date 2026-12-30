#!/usr/bin/env node
// Drives the native desktop window with `--sync` through tauri-driver, against
// a real pkm-sync-server and a second device (pkm-sync-client), on synthetic
// vaults.
//
// Example, from the repository root, inside a graphical session (Xvfb works):
//   npm --prefix apps/desktop run build
//   cargo build --locked --features custom-protocol --manifest-path apps/desktop/src-tauri/Cargo.toml
//   cargo build -p pkm-sync-server -p pkm-sync-native
//   tauri-driver &   # listens on 127.0.0.1:4444
//   node scripts/desktop_sync.mjs apps/desktop/src-tauri/target/debug/pkm-desktop target/debug
//
// Checks: the first round fills the empty desktop vault byte for byte and the
// panel says "Synced"; a window edit reaches the other device; the other
// device's edit raises "Sync changed this note" and the reload shows it; with
// the server down an edit is saved and the panel says offline; after the
// restart the other device's overlapping edit lands first and the window's
// version pends as a record (no copy file) until resolved; a rename on
// the other device moves the explorer row; a file over the size limit
// stays on the device and the panel lists it.
import { ARRIVE } from "./desktop_still.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [desktopBinary, binaries] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary && binaries, "usage: desktop_sync.mjs PKM_DESKTOP BINARY_DIR");
const serverBinary = join(binaries, "pkm-sync-server");
const clientBinary = join(binaries, "pkm-sync-client");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const fixture = JSON.parse(await readFile(join(root, "scripts/fixtures/web_fixture.json"), "utf8")).files;
const DAILY = "Daily/2026-12-05.md";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const SHIFT = "\uE008";
const encode = (text) => Buffer.from(text, "utf8");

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
    // Wait up to 10 s for the element: React may not have rendered it yet.
    for (let attempt = 0; ; attempt++) {
      try { return (await this.call("POST", "/element", { using, value }))[ELEMENT]; } catch (error) {
        if (attempt >= 100 || !/no such element|no such frame|before the unload event/.test(String(error))) throw error;
      }
      await new Promise((done) => setTimeout(done, 100));
    }
  }
  css(selector) { return this.find("css selector", selector); }
  button(text) { return this.find("xpath", `//button[normalize-space()='${text}']`); }
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); }
  async click(element) {
    await this.call("POST", "/execute/sync", { script: ARRIVE, args: [] });
    return this.call("POST", `/element/${element}/click`, {});
  }
  type(element, text) { return this.call("POST", `/element/${element}/value`, { text }); }
  async until(script, ...args) {
    return this.untilWithin(30_000, script, ...args);
  }
  async untilWithin(milliseconds, script, ...args) {
    for (let attempt = 0; attempt < milliseconds / 100; attempt++) {
      // A click can reload the page while we poll; those errors mean "not yet".
      let value;
      try { value = await this.run(script, ...args); } catch (error) {
        if (!/no such frame|before the unload event|stale element/.test(String(error))) throw error;
      }
      if (value) return value;
      await new Promise((done) => setTimeout(done, 100));
    }
    // Record what the status line actually says when a wait times out:
    // the timeout alone cannot tell a refused save from a missing one.
    let status = "";
    try {
      status = await this.run("return document.querySelector('p.status')?.textContent ?? ''");
    } catch { /* the page is gone or reloading: that is the diagnostic */ }
    throw new Error(`Timed out waiting for ${script} ${JSON.stringify(args)} (status: ${JSON.stringify(status)})`);
  }
  syncState() {
    return this.run("return document.querySelector('.sync-state')?.textContent ?? ''");
  }
  /** Calls a Tauri command the way the app does: `{ok}` or `{error}`. */
  invoke(command, args = {}) {
    return this.call("POST", "/execute/async", {
      script: `const done = arguments[arguments.length - 1];
        window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1])
          .then((ok) => done({ ok }), (error) => done({ error }));`,
      args: [command, args],
    });
  }
  pendingConflicts() {
    return this.invoke("pending_conflicts").then((result) => {
      if (!result || result.error) throw new Error(`pending_conflicts: ${JSON.stringify(result?.error)}`);
      return result.ok;
    });
  }
  resolvePending(path, choice) {
    return this.invoke("resolve_pending", { path, choice }).then((result) => {
      if (!result || result.error) throw new Error(`resolve_pending: ${JSON.stringify(result?.error)}`);
      return result.ok;
    });
  }
}

async function files(directory) {
  const result = {};
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(directory, path);
    if (entry.isFile() && !name.split("/").some((part) => part.startsWith("."))) {
      result[name] = (await readFile(path)).toString("hex");
    }
  }
  return result;
}

function run(binary, ...args) {
  const result = spawnSync(binary, args, { encoding: "utf8" });
  assert.equal(result.status, 0, `${binary} ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

function startServer(state, port = 0) {
  const server = spawn(serverBinary, [state, "serve", `127.0.0.1:${port}`], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  // Stderr can arrive in pieces: read until a whole line names the port.
  return new Promise((done, fail) => {
    let seen = "";
    const read = (chunk) => {
      seen += chunk.toString();
      const port = /listening on \S*:(\d+)\s*\n/.exec(seen);
      if (!port) return;
      server.stderr.off("data", read);
      done({ server, port: Number(port[1]) });
    };
    server.stderr.on("data", read);
    server.once("exit", (code) => fail(new Error(`the sync server exited (${code}) before listening: ${seen}`)));
  });
}

async function openNote(window, path) {
  // Through the quick switcher: the exact path ranks first.
  await window.run("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));");
  await window.until("return !!document.querySelector(\"dialog.switcher[open] input[aria-label='Find a note']\")");
  await window.type(await window.css("dialog.switcher input[aria-label='Find a note']"), `${path}\uE007`);
  // Enter opens what the search answers; until then the dialog stays.
  await window.until("return !document.querySelector('dialog.switcher[open]')");
  // A plain open is quiet (no "Note loaded."): wait for the header, then
  // for the mounted body, since the header alone can appear while busy.
  await window.until("return document.querySelector('.note-header')?.dataset.path === arguments[0] && document.querySelector('p.status')?.textContent !== 'Opening note…'", path);
  await window.until("return document.querySelector('.editor textarea.source-input') !== null || document.querySelector('.preview .ProseMirror') !== null");
  // Edits here go through the Source view (directly editable, user decision December 20, 2026).
  if (!await window.run("return !!document.querySelector('.editor textarea.source-input')")) {
    const options = await window.run("return !!document.querySelector('.editor-options summary')");
    if (options) await window.click(await window.css(".editor-options summary"));
    await window.click(await window.find("xpath", "//div[@aria-label='View']/button[normalize-space()='Source']"));
  }
  await window.until("return document.querySelector('.editor textarea.source-input:not([readonly])') !== null");
}

async function replace(window, folder, text, replacement) {
  // Watch the status line and the host calls from before the edit: the
  // Source field saves shortly after typing stops, possibly before blur.
  await window.run(`
    window.__pkmStatusSeen = [];
    const el = document.querySelector('p.status');
    if (el && !el.__pkmHooked) {
      el.__pkmHooked = true;
      new MutationObserver(() => window.__pkmStatusSeen.push(el.textContent))
        .observe(el, { childList: true, characterData: true, subtree: true });
    }
  `);
  await window.run(`
    window.__pkmCalls = [];
    const orig = window.__pkmOrigInvoke ?? window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = (cmd, args) => {
      const entry = { cmd, args: JSON.stringify(args)?.slice(0, 400) };
      window.__pkmCalls.push(entry);
      return orig(cmd, args).then(
        (ok) => { entry.result = "ok"; return ok; },
        (err) => { entry.result = "err: " + JSON.stringify(err)?.slice(0, 300); throw err; },
      );
    };
    window.__pkmOrigInvoke = orig;
  `);
  const field = await window.css(".editor textarea.source-input");
  await window.run(`
    const field = arguments[0];
    const start = field.value.indexOf(arguments[1]);
    if (start < 0) throw new Error("Missing " + arguments[1]);
    field.focus();
    field.setSelectionRange(start, start + arguments[1].length);
  `, { [ELEMENT]: field }, text);
  await window.type(field, SHIFT);
  await window.type(field, replacement);
  await window.run("document.querySelector('.editor textarea.source-input').blur(); return true");
  try {
    // The file is the save. The status alone cannot tell: it says "Saved."
    // from the save before, and a second one changes nothing on the page.
    const file = join(folder, DAILY);
    for (let attempt = 0; attempt < 100 && !(await readFile(file, "utf8")).includes(replacement); attempt += 1) {
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.ok((await readFile(file, "utf8")).includes(replacement), `${replacement} is not in the file`);
    await window.until(`return document.querySelector('.editor textarea.source-input')?.dataset.state === 'clean'
      && document.querySelector('p.status')?.textContent === 'Saved.'`);
  } catch (error) {
    // The save never reported: record the editor state that explains why.
    const state = await window.run(`return JSON.stringify({
      seen: window.__pkmStatusSeen ?? null,
      calls: window.__pkmCalls ?? null,
      notePath: document.querySelector('.note-header')?.dataset.path ?? null,
      statuses: [...document.querySelectorAll('p.status')].map((el) => el.textContent),
      sourceHead: document.querySelector('.editor textarea.source-input')?.value?.slice(0, 120) ?? null,
      sourceState: document.querySelector('.editor textarea.source-input')?.dataset.state ?? null,
      readOnly: document.querySelector('.editor textarea.source-input')?.readOnly ?? null,
      banner: document.querySelector('.draft-conflict')?.textContent?.slice(0, 120) ?? null,
      sync: document.querySelector('.sync-state')?.textContent ?? null,
    })`).catch(() => "(unreadable)");
    throw new Error(`${error.message} editor state: ${state}`);
  }
}

// Polls for the durable conflict record with a bounded wait. A bare timeout
// cannot say whether the app never published the record or published it on
// the other device, so include the state that distinguishes the two.
async function waitForPendingRecord(window, path, message) {
  let records = [];
  for (let tries = 0; tries < 300; tries += 1) {
    records = await window.pendingConflicts().catch(() => []);
    if (records.length === 1 && records[0].path === path) return records[0];
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const evidence = await window.run(`return JSON.stringify({
    sync: document.querySelector('.sync-state')?.textContent ?? null,
    status: document.querySelector('p.status')?.textContent ?? null,
    note: document.querySelector('.editor textarea.source-input')?.value?.slice(0, 160) ?? null,
    calls: window.__pkmCalls ?? null,
  })`).catch(() => "(unreadable)");
  throw new Error(`${message}; last records: ${JSON.stringify(records)}; evidence: ${evidence}`);
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-sync-"));
let session;
let server;
try {
  const serverState = join(workspace, "server");
  await mkdir(serverState, { mode: 0o700 });
  await chmod(serverState, 0o700);
  let port;
  ({ server, port } = await startServer(serverState));
  const url = `http://127.0.0.1:${port}`;
  const parseLines = (text) => Object.fromEntries(text.trim().split("\n").filter((l) => l.includes("=")).map((l) => l.split(/=(.*)/s).slice(0, 2)));
  const code = run(serverBinary, serverState, "setup-code").trim();
  const laptopState = join(workspace, "laptop.sync");
  const claimed = parseLines(run(clientBinary, "claim", "--state", laptopState,
    "--server", url, "--code", code, "--name", "laptop"));
  const vaultId = claimed.vault_id;
  const keyFile = join(laptopState, "key");
  const host = spawn(clientBinary,
    ["add-session", "--state", laptopState, "--server", url, "--vault-id", vaultId,
     "--token-file", join(laptopState, "token"), "--key-file", keyFile,
     "--device-id", claimed.device_id],
    { stdio: ["ignore", "pipe", "pipe"] });
  const offer = await new Promise((resolveOffer, rejectOffer) => {
    const found = {};
    host.stdout.setEncoding("utf8");
    host.stdout.on("data", (chunk) => {
      for (const line of String(chunk).split("\n")) {
        const at = line.indexOf("=");
        if (at > 0) found[line.slice(0, at).trim()] = line.slice(at + 1).trim();
      }
      if (found.join_url && found.code) resolveOffer(found);
    });
    host.on("error", rejectOffer);
    setTimeout(() => rejectOffer(new Error("pairing host produced no offer")), 30_000);
  });
  const joined = parseLines(run(clientBinary, "join", offer.join_url, offer.code, "desktop",
    "--state", join(workspace, "desktop.sync")));
  await new Promise((done) => host.on("exit", done));

  const laptop = join(workspace, "laptop");
  const desktop = join(workspace, "desktop");
  await mkdir(desktop);
  for (const [path, text] of Object.entries(fixture)) {
    await mkdir(dirname(join(laptop, path)), { recursive: true });
    await writeFile(join(laptop, path), encode(text));
  }
  const syncLaptop = () => JSON.parse(run(clientBinary, laptop, "--state", laptopState,
    "--server", url, "--vault-id", vaultId, "--token-file", join(laptopState, "token"),
    "--key-file", keyFile, "--device", "laptop", "--device-id", claimed.device_id).trim().split("\n").at(-1));
  // Hidden folders such as .obsidian and .frostflake sync too (December 10);
  // the fixture has none of the files the shared exclude rule keeps local.
  const visible = Object.keys(fixture);
  assert.equal(syncLaptop().pushed, visible.length);
  // Syncs the laptop until its copy of the daily note holds `text`.
  async function laptopHas(text) {
    for (let attempt = 0; attempt < 50; attempt++) {
      syncLaptop();
      if ((await readFile(join(laptop, DAILY))).equals(encode(text))) return;
      await new Promise((done) => setTimeout(done, 200));
    }
    assert.deepEqual(await readFile(join(laptop, DAILY)), encode(text));
  }

  const settings = join(workspace, "desktop-sync.json");
  await writeFile(settings, JSON.stringify({
    server: url, vault_id: vaultId, device: "desktop", device_id: joined.device_id,
    token_file: "desktop.sync/token", key_file: "laptop.sync/key", state: "desktop.sync", max_file_mb: 1,
  }));
  await chmod(settings, 0o600);
  const wrapper = join(workspace, "pkm-desktop-test");
  await writeFile(wrapper, `#!/bin/sh\nexec '${desktopBinary}' '${desktop}' --allow-write --sync '${settings}'\n`);
  await chmod(wrapper, 0o755);

  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  const window = new Window(session);

  // 1. The first round fills the empty vault; the panel says so.
  await window.until("return document.querySelector('.sync-state')?.textContent === 'Synced'");
  assert.deepEqual(await files(desktop), await files(laptop));
  assert.deepEqual(Object.keys(await files(desktop)).sort(),
    visible.filter((path) => !path.split("/").some((part) => part.startsWith("."))).sort());
  // files() leaves hidden paths out; the hidden fixture files arrive byte for byte.
  for (const path of visible.filter((path) => path.startsWith("."))) {
    assert.deepEqual(await readFile(join(desktop, path)), await readFile(join(laptop, path)), path);
  }
  // 1b. The first pull's notes appear in the explorer on their own. The
  // window opened on an empty vault and was not restarted or reopened.
  await window.until("return document.querySelector('nav[aria-label=\"Files\"] button.tree-row[title=\"Tasks fixture.md\"]') !== null");
  // The device name and other details live in Settings → Sync, opened from the pill.
  await window.click(await window.css(".sync-state"));
  await window.until("return [...document.querySelectorAll('.settings-tabpanel button')].some((button) => button.textContent.trim() === 'Self-hosted')");
  await window.click(await window.button("Self-hosted"));
  await window.until("return document.querySelector('.settings-tabpanel .sync-details')?.textContent.includes('desktop')");
  await window.click(await window.css(".settings-tabpanel button[aria-label='Close settings']"));
  await window.until("return document.querySelector('.settings-tabpanel') === null");

  // 2. A window edit reaches the other device.
  await openNote(window, DAILY);
  await replace(window, desktop, "plan the review", "plan the review with Ana");
  let daily = fixture[DAILY].replace("plan the review", "plan the review with Ana")
    // The first edit of a daily note writes its day into it.
    .replace("\r\n---\r\n", "\r\ndate: 2026-12-05\r\n---\r\n");
  await laptopHas(daily);

  // 3. The other device's edit: the open note reloads on its own.
  daily = daily.replace("Draft the outline", "Draft the outline first");
  await writeFile(join(laptop, DAILY), encode(daily));
  const started = Date.now();
  syncLaptop();
  await window.until("return document.querySelector('.editor textarea.source-input')?.value"
    + ".includes('Draft the outline first')");
  const noticed = (Date.now() - started) / 1000;

  // 3b. A note the other device created appears in the explorer without
  // reopening the vault. The window keeps its open note throughout.
  await writeFile(join(laptop, "Fresh from laptop.md"), encode("# Fresh\n"));
  syncLaptop();
  await window.until("return document.querySelector('nav[aria-label=\"Files\"] button.tree-row[title=\"Fresh from laptop.md\"]') !== null");

  // 3c. A rename on the laptop reaches the window: the explorer row moves
  // to the new name and the old one goes (step 3 rename propagation).
  const freshBytes = await readFile(join(laptop, "Fresh from laptop.md"));
  await writeFile(join(laptop, "Fresh renamed.md"), freshBytes);
  await rm(join(laptop, "Fresh from laptop.md"));
  syncLaptop();
  await window.until("return document.querySelector('nav[aria-label=\"Files\"] button.tree-row[title=\"Fresh renamed.md\"]') !== null");
  assert.equal(
    await window.run("return document.querySelector('nav[aria-label=\"Files\"] button.tree-row[title=\"Fresh from laptop.md\"]') !== null"),
    false,
    "the old name left the explorer",
  );

  // 4. Server down: the edit is saved and the top-bar pill says offline.
  server.kill("SIGKILL");
  await replace(window, desktop, "Draft the outline first", "Draft the outline today");
  await window.until("return document.querySelector('.sync-state')?.textContent.startsWith('Offline, retrying')");
  assert.equal(await window.run("return document.querySelector('.sync-state').dataset.tone"), "trouble");
  assert.match(await window.syncState(), /changes are saved on this device/);
  const desktopVersion = await readFile(join(desktop, DAILY));
  // Wait for a long backoff, so the laptop surely pushes first.
  await window.until("return /retrying in ([3-9]|\\d\\d) s/.test(document.querySelector('.sync-state').textContent)");

  // 5. After the restart the laptop's overlapping edit lands first; the
  // window's version pends as a record (no copy file) and the vault shows
  // the incoming version. Resolving keep_other puts the window's version
  // at the path on both devices, the shown side in history.
  daily = daily.replace("Draft the outline first", "Draft the outline tomorrow");
  await writeFile(join(laptop, DAILY), encode(daily));
  ({ server } = await startServer(serverState, port));
  assert.equal(syncLaptop().pushed, 1);
  const record = await waitForPendingRecord(window, DAILY, "the pending-conflict record never appeared");
  assert.equal(record.binary, false, JSON.stringify(record));
  // The Daily line carries task/link syntax, so the kind may be
  // syntax_touch rather than same_words; either is the prompt case.
  assert.ok(["same_words", "syntax_touch"].includes(record.kind), JSON.stringify(record));
  assert.ok(record.ranges.length >= 1, JSON.stringify(record));
  assert.equal(record.shown_revision.length, 64, JSON.stringify(record));
  assert.equal(record.other_revision.length, 64, JSON.stringify(record));
  assert.deepEqual(await readFile(join(desktop, DAILY)), encode(daily));
  assert.ok(!Object.keys(await files(desktop)).some((name) => name.includes("(conflict")), "no copy file on the desktop");
  assert.ok(!Object.keys(await files(laptop)).some((name) => name.includes("(conflict")), "no copy file on the laptop");
  await window.until("return document.querySelector('.sync-state')?.textContent === '1 change to review'");
  await window.click(await window.css(".sync-state"));
  await window.click(await window.css(`[aria-label="Compare ${DAILY}"]`));
  await window.until("return document.querySelector('.pending-conflicts .compare')?.textContent.includes('tomorrow')");
  await window.click(await window.button("Restore incoming version"));
  await window.until("return [...document.querySelectorAll('.pending-conflicts [role=status]')].some((item) => item.textContent === 'Conflict resolved.')");
  await window.click(await window.css(".settings-workspace button[aria-label='Close settings']"));
  assert.deepEqual(await readFile(join(desktop, DAILY)), desktopVersion);
  assert.deepEqual(await window.pendingConflicts(), []);
  // The resolution reaches the laptop; both devices converge byte for byte.
  for (let tries = 0; ; tries += 1) {
    syncLaptop();
    const note = await readFile(join(laptop, DAILY)).catch(() => null);
    if (note?.equals(desktopVersion)) break;
    assert.ok(tries < 40, "the laptop did not receive the resolution");
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.deepEqual(await files(desktop), await files(laptop));
  await window.until("return document.querySelector('.sync-state')?.textContent === 'Synced'");
  // 5b. The same race again, answered keep_both: the other side at the
  // path, the shown side in history, no record and no copy file left.
  const bothBase = (await readFile(join(desktop, DAILY))).toString("utf8");
  // Reopen the note: the editor still shows the pre-resolution text.
  await openNote(window, DAILY);
  await window.until("return document.querySelector('.editor textarea.source-input')?.value"
    + ".includes('Draft the outline today')");
  // Keep the window's edit unpublished until the laptop has landed, exactly
  // as step 5 does. With the server up the window's background sync can win
  // the race: the record then pends on the laptop and never appears here
  // (scripts/desktop_sync_pending_race.py old mode: 0/12 desktop records).
  server.kill("SIGKILL");
  await replace(window, desktop, "Draft the outline today", "Draft the outline tonight");
  await window.until("return document.querySelector('.sync-state')?.textContent.startsWith('Offline, retrying')");
  await window.until("return /retrying in ([3-9]|\\d\\d) s/.test(document.querySelector('.sync-state').textContent)");
  const desktopBoth = encode(bothBase.replace("Draft the outline today", "Draft the outline tonight"));
  const laptopBoth = bothBase.replace("Draft the outline today", "Draft the outline this morning");
  await writeFile(join(laptop, DAILY), encode(laptopBoth));
  ({ server } = await startServer(serverState, port));
  assert.equal(syncLaptop().pushed, 1);
  await waitForPendingRecord(window, DAILY, "the second pending-conflict record never appeared");
  assert.deepEqual(await readFile(join(desktop, DAILY)), encode(laptopBoth));
  assert.equal(await window.resolvePending(DAILY, "keep_both"), true);
  assert.deepEqual(await readFile(join(desktop, DAILY)), desktopBoth);
  assert.deepEqual(await window.pendingConflicts(), []);
  // The open editor still shows the shown (incoming) text after the
  // resolve; reopen the note so the next edit replaces the resolved bytes.
  await openNote(window, DAILY);
  await window.until("return document.querySelector('.editor textarea.source-input')?.value"
    + ".includes('Draft the outline tonight')");
  for (let tries = 0; ; tries += 1) {
    syncLaptop();
    const note = await readFile(join(laptop, DAILY)).catch(() => null);
    if (note?.equals(desktopBoth)) break;
    assert.ok(tries < 40, "the laptop did not receive the keep_both resolution");
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.deepEqual(await files(desktop), await files(laptop));
  assert.ok(!Object.keys(await files(desktop)).some((name) => name.includes("(conflict")), "still no copy file");
  await window.until("return document.querySelector('.sync-state')?.textContent === 'Synced'");

  // 6. A file over the 1 MiB limit stays on this device and Settings → Sync says so.
  await window.click(await window.css(".sync-state"));
  await writeFile(join(desktop, "Research/recording.wav"), Buffer.alloc(2 << 20, 7));
  // A file written outside the app is noticed by the periodic round (every
  // 30 s), so this waits longer than one period.
  await window.untilWithin(45_000, "return document.querySelector('.sync-too-large summary')?.textContent"
    + " === '1 file is too large to sync and stays on this device'");
  syncLaptop();
  assert.equal((await files(laptop))["Research/recording.wav"], undefined);

  console.log(`Desktop sync checks passed: first pull, edits both ways, auto-reload in ${noticed.toFixed(2)} s, `
    + "offline pill, pending conflict listed and resolved (keep_other, then keep_both, no copy file, both devices converge), rename reaches the explorer, file over the size limit listed.");
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
  server?.kill("SIGKILL");
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
