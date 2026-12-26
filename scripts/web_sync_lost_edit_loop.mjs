#!/usr/bin/env node
// Lost-edit investigation: loops the ORIGINAL round-2 ordering from
// web_sync.mjs (step 4b) on a real browser, a real local sync server and a
// real native client. The server stays up while the browser edits "Atlas"
// to "cataloguing" and the laptop edits it to "shelving" and syncs, so the
// publish order varies under CPU throttling. On a timeout the script dumps
// the browser's note text, pending records and every retained server version
// (with source), so a vanished edit can be told apart from a won race.
//
//   node scripts/web_sync_lost_edit_loop.mjs target/debug [--runs 50]
//     [--store opfs|indexeddb] [--browser chromium] [--throttle 6]
//     [--timeout 30000]
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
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
    runs: { type: "string", default: "50" },
    throttle: { type: "string", default: "6" },
    timeout: { type: "string", default: "30000" },
    // Keep looping after a failed round so a rare lost-edit event is not
    // masked by an earlier stale-handle error.
    continue: { type: "boolean", default: false },
    // "fixed" mirrors the shipped web_sync.mjs round 2 (server down for both
    // edits); "old" is the original ordering that let the browser push first.
    // The original ordering is the point of this scenario: server up while
    // both devices edit, so either publish order can win.
    mode: { type: "string", default: "old" },
  },
});
const runs = Number(options.runs);
const timeout = Number(options.timeout);
const rate = Number(options.throttle);
const storeKind = options.store;
assert.ok(runs > 0 && (storeKind === "opfs" || storeKind === "indexeddb"), "bad options");
assert.ok(options.mode === "fixed" || options.mode === "old", "mode must be fixed or old");
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bin = resolve(positionals[0] ?? "target/debug");
const dist = join(root, "apps/web/dist");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const base = "# Atlas\n\nStatus: archiving the river survey.\n";
const cataloguing = "# Atlas\n\nStatus: cataloguing the river survey.\n";
const shelving = "# Atlas\n\nStatus: shelving the river survey.\n";
const path = "Projects/Atlas.md";

async function until(what, check, timeoutMs = timeout) {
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
    const file = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
    const info = await stat(file).catch(() => null);
    if (!file.startsWith(dist) || !info?.isFile()) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(response);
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
      const file = join(directory, entry.name);
      if (entry.isDirectory()) await walk(file);
      else result[relative(folder, file).split("\\").join("/")] = await readFile(file);
    }
  }
  await walk(folder);
  return result;
}

const work = await mkdtemp(join(tmpdir(), "pkm-conflict-loop-"));
let syncServer;
let context;
let failed = 0;
let lostCandidates = 0;
try {
  const laptop = join(work, "laptop");
  await mkdir(join(laptop, "Projects"), { recursive: true });
  await writeFile(join(laptop, path), base);
  const web = await serveDist();
  const origin = `http://localhost:${web.address().port}`;
  const state = join(work, "server");
  await mkdir(state, { mode: 0o700 });
  syncServer = new SyncServer(state, origin);
  const port = await syncServer.port();
  const serverUrl = `http://127.0.0.1:${port}`;
  const admin = (...args) => execFileSync(join(bin, "pkm-sync-server"), [state, ...args], { encoding: "utf8" });
  const parseLines = (text) => Object.fromEntries(text.trim().split("\n").filter((l) => l.includes("=")).map((l) => l.split(/=(.*)/s).slice(0, 2)));
  const code = admin("setup-code").trim();
  const laptopState = join(work, "laptop.sync");
  const claimed = parseLines(execFileSync(join(bin, "pkm-sync-client"),
    ["claim", "--state", laptopState, "--server", serverUrl, "--code", code, "--name", "laptop"], { encoding: "utf8" }));
  const vault = claimed.vault_id;
  const laptopSync = () => JSON.parse(execFileSync(join(bin, "pkm-sync-client"), [laptop,
    "--state", laptopState, "--server", serverUrl, "--vault-id", vault,
    "--token-file", join(laptopState, "token"), "--key-file", join(laptopState, "key"),
    "--device", "laptop", "--device-id", claimed.device_id], { encoding: "utf8" }).trim().split("\n").pop());
  laptopSync();
  const pairHost = spawn(join(bin, "pkm-sync-client"),
    ["add-session", "--state", laptopState, "--server", serverUrl, "--vault-id", vault,
      "--token-file", join(laptopState, "token"), "--key-file", join(laptopState, "key"),
      "--device-id", claimed.device_id], { stdio: ["ignore", "pipe", "pipe"] });
  const offer = await new Promise((done, fail) => {
    const found = {};
    pairHost.stdout.setEncoding("utf8");
    pairHost.stdout.on("data", (chunk) => {
      for (const line of String(chunk).split("\n")) {
        const at = line.indexOf("=");
        if (at > 0) found[line.slice(0, at).trim()] = line.slice(at + 1).trim();
      }
      if (found.join_url && found.code) done(found);
    });
    pairHost.on("error", fail);
    setTimeout(() => fail(new Error("pairing host produced no offer")), 30_000);
  });
  context = await playwright[options.browser].launchPersistentContext(join(work, "profile"));
  const tab = await context.newPage();
  const cdp = await context.newCDPSession(tab);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
  await tab.goto(`${origin}/?store=${storeKind}`);
  await until("the app", () => tab.evaluate(() => Boolean(window.pkmSpike)));
  await tab.getByRole("button", { name: "Settings", exact: true }).click();
  await tab.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Sync" }).click();
  await tab.getByRole("button", { name: "Self-hosted", exact: true }).click();
  await tab.getByRole("button", { name: "Join a synced notebook" }).click();
  await tab.getByLabel("Join link or server address").fill(offer.join_url);
  await tab.getByLabel("Pairing code").fill(offer.code);
  await tab.getByLabel("Name this device").fill("browser");
  await tab.getByRole("button", { name: "Join", exact: true }).click();
  await until("the browser join", () => tab.evaluate(() => window.pkmSpike.sync?.current() != null), 60_000);
  await tab.getByRole("button", { name: "Close settings" }).click();
  const status = () => tab.evaluate(() => window.pkmSpike.sync?.current() ?? null);
  const pending = () => tab.evaluate(async () => window.pkmSpike.host.listPendingConflicts());
  const browserText = async () => tab.evaluate(async (p) => {
    const note = await window.pkmSpike.store.read(p);
    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(note.bytes);
  }, path);
  // Retained versions as the browser's own sync engine sees them (T17).
  // This is the evidence needed to tell "the edit is in history" from a
  // genuinely vanished edit after a conflict round.
  const history = () => tab.evaluate(async (p) => {
    const sync = window.pkmSpike.sync;
    if (!sync || !sync.noteVersions) return { error: "no history API" };
    let versions;
    try {
      versions = await sync.noteVersions(p);
    } catch (caught) {
      return { error: String(caught) };
    }
    const out = [];
    for (const version of versions) {
      try {
        const read = await sync.readNoteVersion(p, version.revision);
        out.push({ ...version, source: read.source });
      } catch (caught) {
        out.push({ ...version, error: String(caught) });
      }
    }
    return { versions: out };
  }, path);
  // Raw sync state and saved local sides in OPFS. This is the evidence for
  // "the edit survived locally" when no pending record is listed.
  const localHistory = () => tab.evaluate(async () => {
    const origin = await navigator.storage.getDirectory();
    let root;
    try {
      root = await origin.getDirectoryHandle("rust-pkm-sync");
    } catch {
      return { error: "no rust-pkm-sync folder" };
    }
    const devices = [];
    for await (const [name, handle] of root.entries()) {
      if (handle.kind !== "directory") continue;
      const device = { name, state: null, bases: [] };
      try {
        const file = await (await handle.getFileHandle("state.json")).getFile();
        device.state = JSON.parse(await file.text());
      } catch {
        // no state yet
      }
      try {
        const bases = await handle.getDirectoryHandle("bases");
        for await (const [revision, base] of bases.entries()) {
          if (base.kind !== "file") continue;
          try {
            const file = await base.getFile();
            device.bases.push({ revision, source: await file.text() });
          } catch (error) {
            device.bases.push({ revision, error: String(error) });
          }
        }
      } catch {
        // no bases folder
      }
      devices.push(device);
    }
    return { devices };
  });
  const safe = async (name, fn) => {
    try { return await fn(); } catch (error) { return { error: String(error) }; }
  };
  const evidence = async () => ({
    browser: await safe("browser", browserText),
    pending: await safe("pending", pending),
    status: await safe("status", status),
    laptop: await readFile(join(laptop, path), "utf8"),
    history: await safe("history", history),
    local: await safe("local", localHistory),
  });
  const editInBrowser = (find, replacement) => tab.evaluate(async ({ p, find, replacement }) => {
    const { store, sync } = window.pkmSpike;
    const note = await store.read(p);
    const source = new TextDecoder("utf-8", { ignoreBOM: true }).decode(note.bytes);
    const startByte = new TextEncoder().encode(source.slice(0, source.indexOf(find))).length;
    const result = await store.edit({ path: p, expectedRevision: note.revision, patches: [{ startByte,
      endByte: startByte + new TextEncoder().encode(find).length, replacement }] });
    if (!result.ok) throw new Error(JSON.stringify(result));
    sync.notifyWrite();
  }, { p: path, find, replacement });
  await until("the first pull", async () => (await status())?.state === "idle" && (await browserText()) === base, 60_000);

  let passed = 0;
  for (let run = 1; run <= runs; run++) {
    await writeFile(join(laptop, path), base);
    laptopSync();
    await until(`baseline ${run}`, async () => (await status())?.state === "idle"
      && (await browserText()) === base && (await pending()).length === 0);
    const started = Date.now();
    if (options.mode === "fixed") {
      await syncServer.stop();
      await editInBrowser("archiving", "cataloguing");
      await writeFile(join(laptop, path), shelving);
      await until("the browser backing off again", async () => {
        const current = await status();
        return current.state === "retrying" && current.pending;
      });
      syncServer = new SyncServer(state, origin, port);
      await syncServer.port();
    } else {
      await editInBrowser("archiving", "cataloguing");
      await writeFile(join(laptop, path), shelving);
    }
    laptopSync();
    let error = null;
    try {
      await until(`the second pending conflict (run ${run})`, async () => {
        const records = await pending();
        return records.length === 1 && records[0].path === path && (await status())?.state === "idle";
      });
    } catch (caught) {
      error = caught;
    }
    if (error) {
      failed++;
      const found = await evidence();
      const noRecord = Array.isArray(found.pending) && found.pending.length === 0;
      const lostCandidate = found.browser === shelving && noRecord;
      const staleHandle = /reference to a file was acquired|InvalidStateError/.test(`${error.message} ${JSON.stringify(found)}`);
      const label = lostCandidate ? "lost_candidate" : staleHandle ? "stale_handle" : "race_or_other";
      if (lostCandidate) lostCandidates++;
      console.log(`FAIL run=${run} store=${storeKind} mode=${options.mode} ms=${Date.now() - started} class=${label} err=${error.message} evidence=${JSON.stringify(found)}`);
      if (!options.continue || run === runs) break;
      // Reload the tab, then restore the baseline so the next run is clean.
      try {
        await tab.reload();
        await until(`the reloaded app (run ${run})`, () => tab.evaluate(() => Boolean(window.pkmSpike?.sync?.current())), 60_000);
        await writeFile(join(laptop, path), base);
        laptopSync();
        await until(`the reloaded baseline (run ${run})`, async () => (await status())?.state === "idle"
          && (await browserText()) === base && Array.isArray(await pending()) && (await pending()).length === 0, 60_000);
        console.log(`RECOVERED run=${run}`);
      } catch (caught) {
        console.log(`RECOVERY_FAILED run=${run} err=${caught.message}`);
        break;
      }
      continue;
    }
    const resolved = await tab.evaluate(async (p) => window.pkmSpike.host.resolvePendingConflict(p, "keep_both"), path);
    assert.equal(resolved, true);
    laptopSync();
    await until(`keep_both ${run}`, async () => {
      laptopSync();
      return (await readFile(join(laptop, path), "utf8")) === cataloguing && (await pending()).length === 0;
    });
    passed++;
    console.log(`PASS run=${run} store=${storeKind} mode=${options.mode} ms=${Date.now() - started}`);
  }
  console.log(JSON.stringify({ store: storeKind, mode: options.mode, throttle: rate, runs, passed, failed, lostCandidates }));
} finally {
  if (context) await Promise.race([context.close().catch(() => {}), sleep(4000)]);
  if (syncServer) await Promise.race([syncServer.stop().catch(() => {}), sleep(2000)]);
  await rm(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
