#!/usr/bin/env node
// Syncs the web app (OPFS, the sync engine in WebAssembly) with a native
// client through a local pkm-sync-server, on a synthetic vault.
//
// Example, from the repository root:
//   cargo build --locked -p pkm-sync-server -p pkm-sync-native
//   npm --prefix apps/web ci && npm --prefix apps/web run build
//   node scripts/web_sync.mjs target/debug [--browser chromium|firefox]
//
// Checks: the first pull into the browser (exact bytes, including a BOM
// note and a binary attachment), a browser edit reaching the native vault,
// a native edit reaching the browser through the long poll, an offline
// browser that keeps its edit and retries, an overlapping edit that pends
// one conflict record (no copy file) and resolves in the browser, a
// rename racing a browser edit landing clean at the new name, and
// that tokens and keys never appear in the page's status.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    browser: { type: "string", default: "chromium" },
    store: { type: "string", default: "opfs" },
  },
});
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const storeKind = options.store;
assert.ok(storeKind === "opfs" || storeKind === "indexeddb", `unknown store ${storeKind}`);
const bin = resolve(positionals[0] ?? "target/debug");
const dist = join(root, "apps/web/dist");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Opens Settings → Sync, where the sync form and details live. */
async function openSyncSettings(page) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Sync" }).click();
}

/** Fills the sync form field by field, as a user would (no JSON). */
async function fillSync(page, settings) {
  const labels = { server: "Server address", vault_id: "Vault ID", device: "Device name", token: "Device token", key: "Vault key" };
  for (const [name, label] of Object.entries(labels)) await page.getByLabel(label).fill(settings[name]);
}

async function until(what, check, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

function serveDist() {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
  const server = createServer(async (request, response) => {
    const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
    if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
    createReadStream(path).pipe(response);
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

class SyncServer {
  constructor(state, origin, port = 0) {
    this.process = spawn(join(bin, "pkm-sync-server"),
      [state, "serve", `127.0.0.1:${port}`, "--allowed-origin", origin], { stdio: ["ignore", "ignore", "pipe"] });
    this.lines = createInterface({ input: this.process.stderr });
  }
  async port() {
    for await (const line of this.lines) {
      const match = line.match(/:(\d+)$/);
      if (match) return Number(match[1]);
    }
    throw new Error("the sync server did not start");
  }
  async stop() {
    if (this.process.exitCode !== null) return;
    this.process.kill("SIGTERM");
    await new Promise((done) => this.process.once("exit", done));
  }
}

async function files(folder) {
  const result = {};
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else result[relative(folder, path).split("\\").join("/")] = await readFile(path);
    }
  }
  await walk(folder);
  return result;
}

const work = await mkdtemp(join(tmpdir(), "pkm-web-sync-"));
const page = { browser: null };
let syncServer;
let web;
try {
  // Synthetic vault on the native device.
  const laptop = join(work, "laptop");
  await mkdir(join(laptop, "Projects"), { recursive: true });
  await mkdir(join(laptop, "Attachments"), { recursive: true });
  const notes = {
    "Projects/Atlas.md": "# Atlas\n\nStatus: drafting the river survey.\n",
    "Inbox/BOM note.md": "\uFEFF# BOM note\n\nKeeps its byte order mark.\n",
    "Daily/2026-12-06.md": "# 2026-12-06\n\n- [ ] Call Mira about the survey\n",
  };
  for (const [path, text] of Object.entries(notes)) {
    await mkdir(dirname(join(laptop, path)), { recursive: true });
    await writeFile(join(laptop, path), text);
  }
  const picture = Buffer.from(Array.from({ length: 70_000 }, (_, index) => (index * 31) % 256));
  await writeFile(join(laptop, "Attachments/map.png"), picture);

  web = await serveDist();
  const origin = `http://localhost:${web.address().port}`;
  const state = join(work, "server");
  await mkdir(state, { mode: 0o700 });
  const admin = (...args) => execFileSync(join(bin, "pkm-sync-server"), [state, ...args], { encoding: "utf8" });
  syncServer = new SyncServer(state, origin);
  const port = await syncServer.port();
  const serverUrl = `http://127.0.0.1:${port}`;
  const parseLines = (text) => Object.fromEntries(text.trim().split("\n").filter((l) => l.includes("=")).map((l) => l.split(/=(.*)/s).slice(0, 2)));
  const code = admin("setup-code").trim();
  const laptopState = join(work, "laptop.sync");
  const claimed = parseLines(execFileSync(join(bin, "pkm-sync-client"),
    ["claim", "--state", laptopState, "--server", serverUrl, "--code", code, "--name", "laptop"],
    { encoding: "utf8" }));
  const vault = claimed.vault_id;
  const key = claimed.key;
  const laptopSync = () => JSON.parse(execFileSync(join(bin, "pkm-sync-client"), [laptop,
    "--state", laptopState, "--server", serverUrl, "--vault-id", vault,
    "--token-file", join(laptopState, "token"), "--key-file", join(laptopState, "key"),
    "--device", "laptop", "--device-id", claimed.device_id], { encoding: "utf8" }).trim().split("\n").pop());
  laptopSync();
  // The laptop member approves the browser's join (host runs until approved).
  const pairHost = spawn(join(bin, "pkm-sync-client"),
    ["add-session", "--state", laptopState, "--server", serverUrl, "--vault-id", vault,
     "--token-file", join(laptopState, "token"), "--key-file", join(laptopState, "key"),
     "--device-id", claimed.device_id],
    { stdio: ["ignore", "pipe", "pipe"] });
  const offer = await new Promise((resolveOffer, rejectOffer) => {
    const found = {};
    pairHost.stdout.setEncoding("utf8");
    pairHost.stdout.on("data", (chunk) => {
      for (const line of String(chunk).split("\n")) {
        const at = line.indexOf("=");
        if (at > 0) found[line.slice(0, at).trim()] = line.slice(at + 1).trim();
      }
      if (found.join_url && found.code) resolveOffer(found);
    });
    pairHost.on("error", rejectOffer);
    setTimeout(() => rejectOffer(new Error("pairing host produced no offer")), 30_000);
  });

  // The browser joins the vault through the provisional sync panel.
  // A persistent profile, as a real browser has: some engines (WebKit)
  // offer OPFS only to persistent storage.
  const context = await playwright[options.browser].launchPersistentContext(join(work, "profile"));
  page.browser = context;
  // Every Content Security Policy violation, in every page.
  await context.addInitScript(() => {
    window.cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) =>
      window.cspViolations.push(`${event.violatedDirective} ${event.blockedURI}`));
  });
  let tab = await context.newPage();
  const consoleErrors = [];
  tab.on("console", (message) => message.type() === "error" && consoleErrors.push(message.text()));
  await tab.goto(`${origin}/?store=${storeKind}`);
  // Sync needs OPFS; say why instead of timing out when the browser fell back.
  const storage = await until("the app", () => tab.evaluate(() => window.pkmSpike &&
    { kind: window.pkmSpike.store.kind, reason: window.pkmSpike.fallbackReason }));
  assert.equal(storage.kind, storeKind, `sync needs ${storeKind}; this browser fell back: ${storage.reason}`);
  // The form lives in Settings → Sync and says what is missing or wrong, in words.
  await openSyncSettings(tab);
  await tab.getByRole("button", { name: "Self-hosted", exact: true }).click();
  await tab.getByText("Enter the values by hand (advanced)").click();
  await tab.getByRole("button", { name: "Start sync" }).click();
  assert.equal(await tab.getByRole("alert").textContent(), "Enter the server address, vault id, device token, vault key.");
  await fillSync(tab, { server: serverUrl, vault_id: vault, device: "browser", token: "0".repeat(64), key: "abc" });
  await tab.getByRole("button", { name: "Start sync" }).click();
  assert.equal(await tab.getByRole("alert").textContent(), "The vault key is 64 characters (digits and the letters a to f). Paste the whole key from your other device.");
  // The browser joins for real: the laptop host approves its request.
  await tab.getByRole("button", { name: "Join a synced notebook" }).click();
  await tab.getByLabel("Join link or server address").fill(offer.join_url);
  await tab.getByLabel("Pairing code").fill(offer.code);
  await tab.getByLabel("Name this device").fill("browser");
  await tab.getByRole("button", { name: "Join", exact: true }).click();
  await until("the browser join finishes", () => tab.evaluate(() => window.pkmSpike.sync?.current() != null));
  await tab.getByRole("button", { name: "Close settings" }).click();
  const status = () => tab.evaluate(() => window.pkmSpike.sync?.current() ?? null);
  const browserFiles = () => tab.evaluate(async () => {
    const { store } = window.pkmSpike;
    const result = {};
    // Sync may replace or remove a file between the listing and the read:
    // either step can then fail with NotFoundError, so missing entries
    // are skipped rather than failing the check.
    let listed;
    try { listed = await store.files(); } catch (error) {
      if (error?.name !== "NotFoundError") throw error;
      listed = [];
    }
    for (const { path } of listed) {
      let bytes = null;
      try { bytes = await store.readBytes(path); } catch (error) { if (error?.name !== "NotFoundError") throw error; }
      if (bytes) result[path] = Array.from(bytes);
    }
    return result;
  }).then((entries) => Object.fromEntries(Object.entries(entries).map(([path, bytes]) => [path, Buffer.from(bytes)])));
  const sameFiles = async () => {
    const [ours, theirs] = await Promise.all([browserFiles(), files(laptop)]);
    const digest = (all) => JSON.stringify(Object.entries(all).map(([path, bytes]) => [path, sha256(bytes)]).sort());
    return digest(ours) === digest(theirs);
  };

  // 1. First pull: the browser holds the laptop's exact bytes.
  await until("the first pull", async () => (await status())?.state === "idle" && sameFiles()).catch(async (error) => {
    console.error(JSON.stringify(await status()), consoleErrors, Object.keys(await browserFiles()), Object.keys(await files(laptop)));
    throw error;
  });
  const first = await browserFiles();
  assert.deepEqual(first["Inbox/BOM note.md"], Buffer.from(notes["Inbox/BOM note.md"]));
  assert.deepEqual(first["Attachments/map.png"], picture);

  // The top bar shows only whether sync is fine, as one pill.
  await until("the sync pill", () => tab.evaluate(() =>
    document.querySelector(".sync-state")?.dataset.tone === "ok" &&
    document.querySelector(".sync-state").textContent.includes("Up to date")));

  // 1b. A round with nothing new reads no file: revisions come from a cache
  // keyed by size and modification time. The engine runs in a worker.
  const idle = await tab.evaluate(async () => {
    const { sync } = window.pkmSpike;
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
    // No round may be in flight when the counter is captured: otherwise an
    // earlier round could finish first and its file reads would be counted
    // as this idle round's.
    while (sync.current().state !== "idle") await sleep(25);
    // A file written within a few milliseconds of a listing is deliberately
    // not cached, so the round after it reads that file once (seen on a slow
    // CI runner, December 9). Settle with one round, then measure the next.
    const once = async () => {
      const rounds = sync.current().rounds;
      sync.notifyWrite();
      while (sync.current().rounds === rounds || sync.current().state !== "idle") {
        await sleep(25);
      }
      return sync.current();
    };
    await once();
    return once();
  });
  // IndexedDB has no per-file modification time to cache revisions by, so
  // its idle rounds reread files; OPFS still proves the zero-read cache.
  if (storeKind === "opfs") assert.equal(idle.files_read, 0, "an idle round read files");
  const workers = await tab.evaluate(() => performance.getEntriesByType("resource")
    .filter((entry) => entry.initiatorType === "other" || /sync-worker/.test(entry.name)).map((entry) => entry.name));
  assert.ok(workers.some((name) => /sync-worker/.test(name)), `no sync worker loaded: ${workers}`);

  // 2. A browser edit, through the same revision-checked write path as the
  // editor, reaches the laptop.
  const editInBrowser = (path, find, replacement) => tab.evaluate(async ({ path, find, replacement }) => {
    const { store, sync } = window.pkmSpike;
    const note = await store.read(path);
    const source = new TextDecoder("utf-8", { ignoreBOM: true }).decode(note.bytes);
    const startByte = new TextEncoder().encode(source.slice(0, source.indexOf(find))).length;
    const result = await store.edit({ path, expectedRevision: note.revision, patches: [{ startByte,
      endByte: startByte + new TextEncoder().encode(find).length, replacement }] });
    if (!result.ok) throw new Error(JSON.stringify(result));
    sync.notifyWrite();
  }, { path, find, replacement });
  await editInBrowser("Projects/Atlas.md", "drafting", "reviewing");
  await until("the browser push", async () => {
    const current = await status();
    return current.state === "idle" && !current.pending && current.pushed >= 1;
  });
  laptopSync();
  assert.equal(await readFile(join(laptop, "Projects/Atlas.md"), "utf8"),
    "# Atlas\n\nStatus: reviewing the river survey.\n");
  // The BOM note's bytes outside any edit stay as they were.
  assert.deepEqual(await readFile(join(laptop, "Inbox/BOM note.md")), Buffer.from(notes["Inbox/BOM note.md"]));

  // 3. A laptop edit reaches the browser through the long poll, promptly.
  await writeFile(join(laptop, "Daily/2026-12-06.md"), "# 2026-12-06\n\n- [x] Call Mira about the survey\n");
  const pushedAt = Date.now();
  laptopSync();
  await until("the long poll pull", async () => {
    const daily = (await browserFiles())["Daily/2026-12-06.md"];
    return daily?.toString().includes("[x]");
  }, 10_000);
  const pullMs = Date.now() - pushedAt;
  assert.ok(pullMs < 5000, `the browser took ${pullMs} ms to pull a change`);

  // 3a. A note the other device created appears in the explorer without
  // reopening the vault. The pull above wrote it to the browser's storage;
  // only the applied-change marker can tell the already-mounted file list.
  await writeFile(join(laptop, "Fresh from laptop.md"), "# Fresh\n");
  laptopSync();
  await until("the new note in the explorer", () => tab.evaluate(() =>
    !!document.querySelector('nav[aria-label="Files"] button.tree-row[title="Fresh from laptop.md"]')), 10_000);

  // 3b. A write the browser cannot make (a folder holds the note's path)
  // retries with backoff, even though the long poll keeps reporting the
  // change, and the note arrives once the path is free. IndexedDB has no
  // folder/file collisions to force this with, so this stays OPFS-only.
  if (storeKind === "opfs") {
  await tab.evaluate(async () => {
    const origin = await navigator.storage.getDirectory();
    const vault = await origin.getDirectoryHandle("rust-pkm-spike");
    await (await vault.getDirectoryHandle("Inbox")).getDirectoryHandle("Blocked.md", { create: true });
  });
  await writeFile(join(laptop, "Inbox/Blocked.md"), "# Blocked\n");
  laptopSync();
  await until("the failing write", async () => (await status()).state === "retrying");
  const failingFrom = (await status()).rounds;
  await sleep(4000);
  const failedRounds = (await status()).rounds - failingFrom;
  assert.ok(failedRounds <= 4, `${failedRounds} rounds in 4 s while a write fails`);
  assert.match((await status()).last_error, /^vault: /);
  await tab.evaluate(async () => {
    const origin = await navigator.storage.getDirectory();
    const vault = await origin.getDirectoryHandle("rust-pkm-spike");
    await (await vault.getDirectoryHandle("Inbox")).removeEntry("Blocked.md", { recursive: true });
  });
  await until("the unblocked note", async () => (await status()).state === "idle" &&
    (await browserFiles())["Inbox/Blocked.md"]?.toString() === "# Blocked\n", 30_000);
  }

  // 3c. A second tab waits instead of syncing, sends its writes to the tab
  // that syncs, and takes over when that tab closes.
  const second = await context.newPage();
  second.on("console", (message) => message.type() === "error" && consoleErrors.push(message.text()));
  await second.goto(`${origin}/?store=${storeKind}`);
  await until("the second tab", () => second.evaluate(() => Boolean(window.pkmSpike)));
  // Saved settings start sync on their own now (the reload auto-start), so the
  // second tab waits for the first tab's lock instead of showing the form.
  await openSyncSettings(second);
  await until("the second tab's saved sync", () => second.evaluate(() => Boolean(window.pkmSpike.sync)), 30_000);
  const secondStatus = () => second.evaluate(() => window.pkmSpike.sync?.current() ?? null);
  await until("the second tab waiting", async () => (await secondStatus())?.other_tab === true);
  assert.equal((await secondStatus()).rounds, 0);
  await second.evaluate(async () => {
    const { store, sync } = window.pkmSpike;
    const path = "Daily/2026-12-06.md";
    const note = await store.read(path);
    const source = new TextDecoder().decode(note.bytes);
    const startByte = new TextEncoder().encode(source).length;
    const result = await store.edit({ path, expectedRevision: note.revision, patches: [{ startByte, endByte: startByte,
      replacement: "- [ ] Written in a second tab\n" }] });
    if (!result.ok) throw new Error(JSON.stringify(result));
    sync.notifyWrite();
  });
  await until("the second tab's write on the server", async () => {
    laptopSync();
    return (await readFile(join(laptop, "Daily/2026-12-06.md"), "utf8")).includes("second tab");
  }, 10_000);
  // The second tab becomes the one that syncs; keep using it.
  const firstTab = tab;
  tab = second;
  await firstTab.close();
  await until("the second tab taking over", async () => {
    const current = await status();
    return !current.other_tab && current.state === "idle" && current.rounds >= 1;
  });

  // 4. Offline: the browser keeps its edit, says so, and retries; the laptop
  // edits the same line meanwhile and pushes first, so the browser pulls a
  // pending-conflict record (one per note, no copy file) and shows the
  // server's first version; resolving in the browser converges both.
  await syncServer.stop();
  await editInBrowser("Projects/Atlas.md", "reviewing", "archiving");
  await writeFile(join(laptop, "Projects/Atlas.md"), "# Atlas\n\nStatus: publishing the river survey.\n");
  await until("the browser backing off", async () => {
    const current = await status();
    return current.state === "retrying" && current.pending && current.retry_in_seconds >= 2;
  });
  const offline = await status();
  assert.match(offline.last_error, /sync server/);
  syncServer = new SyncServer(state, origin, port);
  await syncServer.port();
  laptopSync();
  const pending = () => tab.evaluate(async () => {
    const { host } = window.pkmSpike;
    return host.listPendingConflicts();
  });
  await until("the pending conflict in the browser", async () => {
    const records = await pending();
    const current = await status();
    return records.length === 1 && records[0].path === "Projects/Atlas.md"
      && current?.recent_conflicts?.length >= 1;
  }, 90_000);
  const [record] = await pending();
  assert.equal(record.kind, "same_words", JSON.stringify(record));
  assert.ok(record.ranges.length >= 1, JSON.stringify(record));
  // The shown version is the server's first (the laptop's publishing edit);
  // the browser's archiving edit is the other side, kept in history.
  assert.equal(record.shown_revision.length, 64);
  assert.equal(record.other_revision.length, 64);
  const shownText = (await browserFiles())["Projects/Atlas.md"].toString();
  assert.equal(shownText, "# Atlas\n\nStatus: publishing the river survey.\n");
  assert.ok(await sameFiles(), "both devices hold the same files while pended");
  assert.ok(!Object.keys(await files(laptop)).some((name) => name.includes("(conflict")), "no copy file on the laptop");
  assert.ok(!Object.keys(await browserFiles()).some((name) => name.includes("(conflict")), "no copy file in the browser");
  assert.equal((await status()).recent_conflicts[0]?.note, "Projects/Atlas.md");

  // Resolve in the browser, keep the other (archiving) side: it wins at the
  // path on both devices, the shown side stays as its parent in history.
  await openSyncSettings(tab);
  const pendingReview = tab.getByRole("region", { name: "Changes to review", exact: true });
  await pendingReview.getByRole("button", { name: "Compare Projects/Atlas.md", exact: true }).click();
  await pendingReview.getByRole("list", { name: "Differences" }).getByText(/archiving the river survey/).waitFor();
  await pendingReview.getByRole("list", { name: "Differences" }).getByText(/publishing the river survey/).waitFor();
  await pendingReview.getByRole("button", { name: "Open both versions", exact: true }).click();
  const both = tab.getByRole("dialog", { name: "Compare versions" });
  await both.getByRole("region", { name: "Current version", exact: true }).getByText(/publishing the river survey/).waitFor();
  await both.getByRole("button", { name: "Close", exact: true }).click();
  await pendingReview.getByRole("button", { name: "Restore incoming version", exact: true }).click();
  await pendingReview.getByText("Conflict resolved.", { exact: true }).waitFor();
  await tab.getByRole("button", { name: "Close settings" }).click();
  laptopSync();
  await until("the resolution on the laptop", async () => {
    laptopSync();
    return (await files(laptop))["Projects/Atlas.md"]?.toString()
      === "# Atlas\n\nStatus: archiving the river survey.\n";
  }, 30_000);
  await until("the resolution in the browser", async () => {
    const current = await status();
    return current.state === "idle" && !current.pending
      && (await browserFiles())["Projects/Atlas.md"]?.toString()
        === "# Atlas\n\nStatus: archiving the river survey.\n";
  }, 30_000);
  assert.ok(await sameFiles(), "both devices agree byte for byte after keep_other");
  assert.deepEqual(await pending(), []);
  laptopSync();
  assert.ok(await sameFiles(), "both devices still agree after another laptop round");

  // Second round, keep_both: the same-word race again, answered the other
  // way. The outcome text converges too (other side at the path, shown
  // side in history), and no record remains.
  // The same ordering as round 1: with the server down the browser cannot
  // push first, so the laptop's edit is the server's first version and the
  // conflict pends in the browser. Without this the browser's own sync could
  // win the race and the record would pend on the laptop instead (CI flake,
  // December 13).
  await syncServer.stop();
  await editInBrowser("Projects/Atlas.md", "archiving", "cataloguing");
  await writeFile(join(laptop, "Projects/Atlas.md"), "# Atlas\n\nStatus: shelving the river survey.\n");
  await until("the browser backing off again", async () => {
    const current = await status();
    // Let the retry backoff settle: with at least 4 s left before its next
    // retry, the browser cannot publish its own edit before the laptop does.
    return current.state === "retrying" && current.pending && (current.retry_in_seconds ?? 0) >= 4;
  }, 90_000);
  syncServer = new SyncServer(state, origin, port);
  await syncServer.port();
  laptopSync();
  // notifyWrite is ignored while the state is "retrying", so it cannot drive
  // this round. retryNow ends the backoff after the laptop has published;
  // otherwise the browser may push first and the conflict pends on the
  // laptop instead of appearing here for the user to review.
  await tab.evaluate(() => window.pkmSpike.sync?.retryNow());
  await until("the second pending conflict", async () => {
    const records = await pending();
    return records.length === 1 && records[0].path === "Projects/Atlas.md"
      && (await status())?.state === "idle";
  }, 90_000);
  const resolvedBoth = await tab.evaluate(async () => {
    const { host } = window.pkmSpike;
    return host.resolvePendingConflict("Projects/Atlas.md", "keep_both");
  });
  assert.equal(resolvedBoth, true);
  laptopSync();
  await until("keep_both on both devices", async () => {
    laptopSync();
    const same = await sameFiles();
    const textNow = (await files(laptop))["Projects/Atlas.md"]?.toString();
    return same && textNow === "# Atlas\n\nStatus: cataloguing the river survey.\n";
  }, 30_000);
  assert.deepEqual(await pending(), []);
  assert.ok(!(await files(laptop))["Projects/Atlas (conflict, browser, x).md"]);

  // 4c. Rename versus edit (step 3): the browser edits offline while the
  // laptop renames the note on disk and pushes first; the browser's edit
  // lands at the new name on both devices, clean — no record, no copy.
  await syncServer.stop();
  await editInBrowser("Projects/Atlas.md", "cataloguing", "indexing");
  await rename(join(laptop, "Projects/Atlas.md"), join(laptop, "Projects/Atlas-renamed.md"));
  syncServer = new SyncServer(state, origin, port);
  await syncServer.port();
  laptopSync();
  await until("the rename with the browser edit on both devices", async () => {
    laptopSync();
    const renamed = "# Atlas\n\nStatus: indexing the river survey.\n";
    return (await browserFiles())["Projects/Atlas-renamed.md"]?.toString() === renamed
      && !(await browserFiles())["Projects/Atlas.md"]
      && (await files(laptop))["Projects/Atlas-renamed.md"]?.toString() === renamed
      && !(await files(laptop))["Projects/Atlas.md"];
  }, 90_000);
  assert.ok(await sameFiles(), "both devices agree after rename-vs-edit");
  assert.deepEqual(await pending(), [], "rename-vs-edit pends nothing");

  // Open the retained side of the earlier conflict in the note history. The
  // editor compares it with the note that is now at the path and restores it
  // through an ordinary edit, so the restored bytes sync to the other device.
  const tree = tab.getByRole("navigation", { name: "Files", exact: true });
  const projects = tree.locator('button[title="Projects"]');
  if ((await projects.getAttribute("aria-expanded")) !== "true") await projects.click();
  await tree.locator('button[title="Projects/Atlas-renamed.md"]').click();
  await tab.locator('.note-header[data-path="Projects/Atlas-renamed.md"]').waitFor();
  await tab.getByLabel("View options", { exact: true }).click();
  await tab.getByRole("button", { name: "Version history", exact: true }).click();
  const history = tab.getByRole("dialog", { name: "Version history", exact: true });
  await history.locator(`[data-revision="${record.shown_revision}"]`).click();
  await history.getByRole("button", { name: "Show differences" }).click();
  await history.getByRole("list", { name: "Differences" }).getByText(/publishing the river survey/).waitFor();
  await history.getByRole("list", { name: "Differences" }).getByText(/indexing the river survey/).waitFor();
  await history.getByRole("button", { name: "Restore as new version" }).click();
  await history.getByRole("button", { name: "Yes, restore this version" }).click();
  await history.waitFor({ state: "detached" });
  await until("the history restore on both devices", async () => {
    laptopSync();
    return (await browserFiles())["Projects/Atlas-renamed.md"]?.toString() === shownText
      && (await files(laptop))["Projects/Atlas-renamed.md"]?.toString() === shownText;
  }, 30_000);

  // 5. The built app runs under its Content Security Policy without
  // violations, and the policy blocks what it should.
  const csp = await tab.evaluate(() => ({
    policy: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content ?? "",
    violations: window.cspViolations,
  }));
  assert.match(csp.policy, /script-src 'self' 'wasm-unsafe-eval'/);
  assert.deepEqual(csp.violations, []);
  const blocked = await tab.evaluate(async () => {
    try {
      await fetch("http://sync.example.test/");
      return "fetched";
    } catch {
      // The violation event follows the rejected fetch.
      for (let tries = 0; tries < 50 && window.cspViolations.length === 0; tries += 1) {
        await new Promise((done) => setTimeout(done, 20));
      }
      return window.cspViolations.join(" ");
    }
  });
  assert.match(blocked, /connect-src/, "plain HTTP to a remote host must be blocked");

  // 6. Secrets stay out of everything the page shows.
  const shown = JSON.stringify(await status()) + (await tab.locator("body").innerText());
  for (const secret of [claimed.token, key]) assert.ok(!shown.includes(secret));
  // Connection failures while the server is down are expected; Chromium
  // reports them as refused connections, Firefox as CORS requests that
  // did not succeed (no response). Anything else fails the check.
  assert.deepEqual(consoleErrors.filter((text) =>
    !/Failed to load resource|ERR_CONNECTION_REFUSED|CORS request did not succeed|sync\.example\.test/.test(text)), []);

  console.log(`Web sync passed (${options.browser}, ${storeKind}): first pull with exact bytes (BOM note, ` +
    `70 KB attachment), engine in a worker, ${storeKind === "opfs" ? "idle round without reads" : "IndexedDB state and notes"}, ` +
    `browser edit to laptop, laptop edit to browser in ${pullMs} ms (long poll), ` +
    "one syncing tab with handover, offline retry keeping the edit, pending conflict resolved in the browser with no copy file, rename-vs-edit clean at the new name, no CSP violations, no secrets in status or page");
} finally {
  await page.browser?.close();
  await syncServer?.stop();
  web?.close();
  await rm(work, { recursive: true, force: true });
}
