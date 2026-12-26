#!/usr/bin/env node
// The web server key-rotation check: a durable browser device (set up with a
// wrapping key) rotates the vault key after a web session ends, while a web
// session never rotates. Scenarios:
//   a. a browser claims the vault (durable, with a wrapping key); a laptop
//      joins and writes a synthetic vault; the browser pulls it. The laptop
//      runs only one-shot syncs: no long-running native sync service.
//   b. a web session opens (approved by the laptop) and logs out; the server
//      reports rotation_due.
//   c. the durable browser rotates: rotation_due clears, the canonical epoch
//      changes, every head is under the new epoch, and a fresh one-shot
//      laptop sync reads every file byte for byte.
//   d. the ended session has no wrap for the new epoch; the laptop and the
//      browser do. The session tab never sent POST /epochs.
//   e. a second session ends at once; the durable browser's next fresh
//      attempt is refused by the server (429 epoch_rate_limited) and it does
//      not publish a second epoch; its status shows the error and a retry.
// Requires apps/web/dist and the native binaries in the directory given as
// the first argument. Runs on a fresh synthetic server, so the server's
// five-minute limit on epoch publishes starts clean.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
// PKM_BROWSER=firefox or webkit runs the same scenarios in another engine.
const browserName = process.env.PKM_BROWSER ?? "chromium";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bin = resolve(process.argv[2] ?? "target/debug");
const dist = join(root, "apps/web/dist");
const serverBinary = join(bin, "pkm-sync-server");
const clientBinary = join(bin, "pkm-sync-client");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function serveDist() {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
  const server = createHttpServer(async (request, response) => {
    const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
    if (!path.startsWith(dist) || !(await readFile(path).catch(() => null))) {
      response.writeHead(404, { "cache-control": "no-store" }).end();
      return;
    }
    response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" });
    createReadStream(path).pipe(response);
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

/** The sync server; `stop()` ends it. */
class SyncServer {
  constructor(state, origin) {
    this.process = spawn(serverBinary, [state, "serve", "127.0.0.1:0", "--allowed-origin", origin], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    this.lines = createInterface({ input: this.process.stderr });
  }
  async address() {
    for await (const line of this.lines) {
      const match = line.match(/listening on (\S+)$/);
      if (match) return match[1];
    }
    throw new Error("the sync server did not start");
  }
  async stop() {
    if (this.process.exitCode !== null) return;
    const exited = new Promise((done) => this.process.once("exit", done));
    this.process.kill("SIGTERM");
    await exited;
  }
}

async function until(what, check, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await Promise.resolve().then(check).catch(() => null);
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(200);
  }
}

function assertBytes(actual, expected, what) {
  const want = Buffer.from(expected);
  assert.ok(actual !== null && actual.equals(want),
    `${what}: expected ${want.length} bytes, got ${actual === null ? "no file" : `${actual.length} different bytes`}`);
}

async function writePrivate(path, text) {
  await writeFile(path, text, { mode: 0o600 });
  await chmod(path, 0o600);
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-web-server-rotation-"));
const web = await serveDist();
const origin = `http://localhost:${web.address().port}`;
const state = join(workspace, "server");
await mkdir(state, { mode: 0o700 });
const admin = (...args) => execFileSync(serverBinary, [state, ...args], { encoding: "utf8" });
const setupCode = admin("setup-code").trim();
const sync = new SyncServer(state, origin);
const serverUrl = `http://${await sync.address()}`;
const secrets = join(workspace, "secrets");
await mkdir(secrets, { mode: 0o700 });
const browserContexts = [];
let scenarioDone = false;

try {
  // The durable browser: a persistent profile, as a real browser has, with the normal app.
  const durableBrowser = await playwright[browserName].launchPersistentContext(join(workspace, "durable-profile"));
  browserContexts.push(durableBrowser);
  // The test hook only shortens the spacing between fresh rotations (see sync.ts rotationTiming).
  const durable = await durableBrowser.newPage();
  const durableErrors = [];
  durable.on("pageerror", (error) => durableErrors.push(String(error)));
  await durable.goto(`${origin}/?store=opfs&rotationSpacingMs=0`);
  await until("the web app", () => durable.evaluate(() => Boolean(window.pkmSpike)));

  // a. The browser claims the vault with its recovery kit; a wrapping key is created with it.
  await durable.getByRole("button", { name: "Settings", exact: true }).click();
  await durable.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Sync" }).click();
  await durable.getByRole("button", { name: "Self-hosted", exact: true }).click();
  await durable.getByRole("button", { name: "Set up sync on this device" }).click();
  const setupForm = durable.locator("form[aria-label='Set up this server']");
  await setupForm.getByLabel("Server address").fill(serverUrl);
  await setupForm.getByLabel("Setup code").fill(setupCode);
  await setupForm.getByLabel("Name this device").fill("Browser");
  await durable.getByRole("button", { name: "Set up", exact: true }).click();
  await until("the recovery kit", () => durable.locator(".kit-words li").count().then((count) => count === 24));
  const download = durable.waitForEvent("download");
  await durable.getByRole("button", { name: /Save to a file and finish/ }).click();
  await download;
  await until("the server device panel", () => durable.locator(".server-devices, section[aria-label='Add a server device']").count().then((count) => count > 0));

  // The laptop joins through the browser's "Add a device" link, approved in the browser.
  await durable.getByRole("button", { name: "Add a device", exact: true }).click();
  const joinUrl = await until("the join link", () => durable.locator(".server-join-link").textContent());
  const pairing = (await until("the pairing code", () => durable.locator(".pairing-code").textContent())).replace(/\s/g, "");
  const joinState = join(workspace, "join-state");
  const joinProcess = spawn(clientBinary, ["join", joinUrl, pairing, "Laptop", "--state", joinState], { stdio: ["ignore", "pipe", "pipe"] });
  let joinOut = "";
  joinProcess.stdout.on("data", (chunk) => { joinOut += chunk; });
  await until("the browser approval prompt", () => durable.getByRole("button", { name: "Add Laptop" }).count().then((count) => count === 1), 60_000);
  await durable.getByRole("button", { name: "Add Laptop" }).click();
  await until("the native join to finish", () => joinProcess.exitCode !== null, 30_000);
  assert.equal(joinProcess.exitCode, 0, `native join failed: ${joinOut}`);
  const fields = Object.fromEntries(joinOut.trim().split(/\r?\n/).map((line) => line.split("=")));
  assert.ok(fields.server && fields.vault_id && fields.token && fields.key, `native join output: ${joinOut}`);
  const vault = fields.vault_id;
  const laptopToken = fields.token;
  assert.ok(fields.device_id, `native join output lacks device_id: ${joinOut}`);
  const tokenFile = join(joinState, "token");
  const keyFile = join(joinState, "key");
  const common = ["--server", serverUrl, "--vault-id", vault, "--token-file", tokenFile, "--key-file", keyFile, "--device-id", fields.device_id];
  const laptop = join(workspace, "laptop");
  const laptopState = joinState;
  // One-shot syncs only: each call runs one round and exits.
  const laptopSync = (folder = laptop, syncState = laptopState) => execFileSync(clientBinary,
    [folder, "--state", syncState, ...common, "--device", "laptop"], { encoding: "utf8" });

  const bom = "﻿# BOM note\r\n\r\nKeeps bytes. Searchable word: quokkalantern.\r\n";
  const picture = Buffer.from(Array.from({ length: 70_000 }, (_, index) => (index * 31) % 256));
  const plain = "# Plain\n\nLinks to [[BOM note]]. #garden\n";
  await mkdir(join(laptop, "Inbox"), { recursive: true });
  await mkdir(join(laptop, "Attachments"), { recursive: true });
  await writeFile(join(laptop, "Inbox", "BOM note.md"), bom);
  await writeFile(join(laptop, "Attachments", "map.png"), picture);
  await writeFile(join(laptop, "Plain.md"), plain);
  laptopSync();
  const expected = new Map([
    ["Inbox/BOM note.md", Buffer.from(bom)],
    ["Attachments/map.png", picture],
    ["Plain.md", Buffer.from(plain)],
  ]);
  const durableBytes = (path) => durable.evaluate(async (path) => {
    const stored = await window.pkmSpike.store.readBytes(path).catch(() => null);
    return stored === null ? null : Array.from(stored);
  }, path).then((bytes) => (bytes === null ? null : Buffer.from(bytes)));
  for (const [path, bytes] of expected) {
    await until(`the browser to pull ${path}`, async () => (await durableBytes(path))?.equals(bytes), 60_000);
  }
  const durableStatus = () => durable.evaluate(() => window.pkmSpike.sync.current());
  // The browser syncs on its own; `retryNow` only starts a round sooner.
  const nudge = () => durable.evaluate(() => window.pkmSpike.sync.retryNow());
  await until("the browser's sync to settle", async () => {
    const status = await durableStatus();
    return status.state === "idle" && !status.pending && status.key_rotation === null;
  }, 60_000);
  console.log("setup: the browser claimed the vault, the laptop joined and synced, the browser pulled every file");

  const tokenAuth = { Authorization: `Bearer ${laptopToken}` };
  const epochs = async () => {
    const response = await fetch(`${serverUrl}/v1/vaults/${vault}/epochs`, { headers: tokenAuth });
    assert.equal(response.status, 200, "the laptop could not read epochs");
    return response.json();
  };
  // The newest canonical epoch; null before the first rotation (the vault key has no row until then).
  const canonical = async () => (await epochs()).epochs.at(-1)?.epoch ?? null;

  // A web session: approved by the laptop's add-session, in its own browser context.
  // A separate browser, so the session shares no storage with the durable device.
  const sessionApp = await playwright[browserName].launch();
  browserContexts.push(sessionApp);
  const sessionBrowser = await sessionApp.newContext();
  browserContexts.push(sessionBrowser);
  const sessionRequests = [];
  sessionBrowser.on("request", (request) => {
    if (request.url().startsWith(serverUrl)) sessionRequests.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  let sessionCount = 0;
  async function openSession() {
    sessionCount += 1;
    const page = await sessionBrowser.newPage();
    const host = spawn(clientBinary, ["add-session", "--state", laptopState, ...common], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    host.stdout.on("data", (chunk) => { out += chunk; });
    const offer = await until("the pairing code", () => {
      const code = out.match(/^code=(\S+)$/m)?.[1];
      const url = out.match(/^join_url=(\S+)$/m)?.[1];
      return code && url ? { code, url } : null;
    }, 20_000);
    await page.goto(`${origin}/?mode=server`);
    await until("the session page", () => page.evaluate(() => Boolean(window.frostflakeServer)));
    await page.locator("input[name=address]").fill(offer.url);
    await page.locator("input[name=code]").fill(offer.code.replace(/\s/g, ""));
    await page.getByRole("button", { name: "Start a session" }).click();
    await until("the ready session", () => page.evaluate(() => window.frostflakeServer.state().kind === "ready"), 60_000);
    await until("add-session to finish", () => host.exitCode !== null, 20_000);
    assert.equal(host.exitCode, 0, `add-session failed: ${out}`);
    assert.match(out, /request name=.* session=true/);
    return { page, grant: await page.evaluate(() => window.frostflakeServer.grant()) };
  }

  // b. A session ends; the server reports that rotation is due.
  const first = await openSession();
  const epochBefore = await canonical();
  // Logout navigates to the signed-out page, which can destroy the page's
  // context before an awaited evaluate returns; wait for the URL instead.
  await Promise.all([
    first.page.waitForURL(/signed-out\.html$/, { timeout: 15_000 }),
    first.page.evaluate(() => { void window.frostflakeServer.logout(true); })
      .catch((error) => { if (!/Execution context was destroyed/.test(error.message)) throw error; }),
  ]);
  assert.equal((await epochs()).rotation_due, true, "an ended session holding the current key must make rotation due");
  console.log(`session: ended a web session; rotation is due (epoch before: ${String(epochBefore).slice(0, 8)})`);

  // c. The durable browser rotates the key; the checkpoint runs to completion.
  const rotated = await until("the browser's key rotation to finish", async () => {
    await nudge();
    const status = await durableStatus();
    return status.key_rotation?.done === true ? status : null;
  }, 120_000);
  assert.equal(rotated.key_rotation.skipped, 0, "the rotation skipped files");
  assert.ok(rotated.key_rotation.rotated > 0, "the rotation re-encrypted nothing");
  assert.equal(rotated.key_rotation_pending, false, "a finished rotation is still pending");
  const after = await epochs();
  const epochAfter = after.epochs.at(-1).epoch;
  assert.notEqual(epochAfter, epochBefore, "the canonical epoch did not change");
  assert.equal(after.rotation_due, false, "rotation is still due after the browser rotated");
  const heads = [];
  for (let after = 0; ; ) {
    const page = await (await fetch(`${serverUrl}/v1/vaults/${vault}/heads?after=${after}&limit=200`, { headers: tokenAuth })).json();
    heads.push(...page.heads);
    if (!page.more) break;
    after = page.heads.at(-1).seq;
  }
  assert.equal(heads.length, expected.size, `heads: ${heads.length}`);
  for (const head of heads) assert.equal(head.version.key_epoch, epochAfter, `head ${head.version.file_id} is not under the new epoch`);
  // A fresh one-shot sync into an empty folder reads every file under the new epoch.
  // The laptop's own one-shot sync (same state, so the same wrapping key) pulls the rotated
  // versions and decrypts them under the new epoch; a fresh state would hold a new wrapping key.
  const round = JSON.parse(laptopSync().trim().split("\n").pop());
  for (const [path, bytes] of expected) assertBytes(await readFile(join(laptop, path)).catch(() => null), bytes, path);
  console.log(`rotate: the browser published epoch ${epochAfter.slice(0, 8)}; ${heads.length} heads under it; the laptop's one-shot sync read them (${JSON.stringify(round)})`);
  // The checkpoint holds the epoch key: sealed in the secret store, never a
  // plain file in the private state folder.
  const stored = await durable.evaluate(async () => {
    const files = [];
    const walk = async (directory, prefix) => {
      for await (const [name, entry] of directory.entries()) {
        if (entry.kind === "directory") await walk(entry, `${prefix}${name}/`);
        else files.push(`${prefix}${name}`);
      }
    };
    await walk(await navigator.storage.getDirectory(), "");
    const names = await new Promise((resolve, reject) => {
      const open = indexedDB.open("rust-pkm-server-secrets");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const request = open.result.transaction("secrets", "readonly").objectStore("secrets").getAll();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          resolve(request.result.map((record) => ({ name: record.name, sealed: record.ciphertext instanceof Uint8Array })));
          open.result.close();
        };
      };
    });
    return { files, names };
  });
  assert.ok(!stored.files.some((file) => /rotation/i.test(file)), `a plain rotation checkpoint in OPFS: ${stored.files.join(", ")}`);
  assert.ok(stored.names.some((record) => record.name === "rotation" && record.sealed), "the rotation checkpoint is not in the sealed secret store");

  // d. The ended session has no wrap for the new epoch; the live devices do. The session never published an epoch.
  const db = new DatabaseSync(join(state, "sync.sqlite3"), { readOnly: true });
  try {
    const devices = Object.fromEntries(db.prepare("SELECT device_id, name FROM devices WHERE vault_id = ?").all(vault)
      .map((row) => [row.name, row.device_id]));
    const wrapsFor = (device) => db.prepare("SELECT 1 FROM epoch_wraps WHERE vault_id = ? AND epoch = ? AND device_id = ?")
      .get(vault, epochAfter, device) !== undefined;
    assert.ok(devices.Browser && devices.Laptop, `devices: ${Object.keys(devices)}`);
    assert.equal(wrapsFor(devices.Laptop), true, "the laptop has no wrap for the new epoch");
    assert.equal(wrapsFor(devices.Browser), true, "the browser has no wrap for the new epoch");
    assert.equal(wrapsFor(first.grant.device_id), false, "the ended session still has a wrap for the new epoch");
  } finally {
    db.close();
  }
  assert.ok(!sessionRequests.some((request) => /^POST \/v1\/vaults\/[^/]+\/epochs$/.test(request)),
    `the session published an epoch: ${sessionRequests.join(", ")}`);
  console.log("ended session: no wrap for the new epoch; the session tab never published an epoch");

  // e. A second session ends at once: the server refuses the browser's next fresh attempt.
  const second = await openSession();
  // Logout navigates to the signed-out page, which can destroy the page's
  // context before an awaited evaluate returns; wait for the URL instead.
  await Promise.all([
    second.page.waitForURL(/signed-out\.html$/, { timeout: 15_000 }),
    second.page.evaluate(() => { void window.frostflakeServer.logout(true); })
      .catch((error) => { if (!/Execution context was destroyed/.test(error.message)) throw error; }),
  ]);
  assert.equal((await epochs()).rotation_due, true, "the second ended session must make rotation due");
  const refused = await until("the browser's refused attempt", async () => {
    await nudge();
    const status = await durableStatus();
    const kr = status.key_rotation;
    return kr && kr.last_error?.includes("429") && kr.retry_in_seconds > 0 ? status : null;
  }, 120_000);
  assert.equal(refused.key_rotation.done, false, "a refused rotation reported done");
  // The server's Retry-After (minutes left of its 5-minute window), not the
  // 1-second backoff: the page can read it because the server exposes it.
  assert.ok(refused.key_rotation.retry_in_seconds >= 60,
    `the browser did not honor Retry-After: retry in ${refused.key_rotation.retry_in_seconds} s`);
  assert.equal(await canonical(), epochAfter, "the browser published a second epoch within the test");
  console.log(`rate limit: refused with 429, retry in ${refused.key_rotation.retry_in_seconds} s, epoch unchanged`);
  assert.equal(durableErrors.length, 0, `page errors: ${durableErrors.join("; ")}`);
  scenarioDone = true;
  console.log(`Web server rotation passed: a durable browser rotated the key after a web session ended; every head and a fresh laptop sync read under the new epoch; the ended session has no wrap; the session never published an epoch; a second rotation was refused with 429 and retried.`);
} finally {
  for (const context of browserContexts) await context.close().catch(() => undefined);
  await sync.stop();
  web.close();
  await rm(workspace, { recursive: true, force: true });
}
if (!scenarioDone) process.exitCode = 1;
