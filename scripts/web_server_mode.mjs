#!/usr/bin/env node
// The web server mode check (docs/web-server-mode.md): a browser tab pairs as
// a time-limited web session, approved by a native device, and works on the
// vault from memory only. Scenarios: open, search, a web embed (off by default,
// loaded with Load, its third-party storage not the guard's), edit, and sync with exact
// bytes both ways; a key rotation during the session; logout, then a scan of
// every browser storage API, the DOM, and the console; the session device is
// removed on the server; expiry with a short lease; remote removal; and
// connection loss with an unsaved edit; an extension of an open session (a new
// approval replaces the device, keeps the vault and an unsent edit, and revokes
// the old token), and an extension from an expired session with an unsent edit.
// Requires a built apps/web/dist and the native binaries in the directory
// given as the first argument.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
// PKM_BROWSER=firefox or webkit runs the same scenarios in another engine.
const browserName = process.env.PKM_BROWSER ?? "chromium";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bin = resolve(process.argv[2] ?? "target/debug");
const dist = join(root, "apps/web/dist");
const serverBinary = join(bin, "pkm-sync-server");
const clientBinary = join(bin, "pkm-sync-client");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** The session origin: no-store everywhere, Clear-Site-Data on the signed-out page. */
function serveDist(log) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
  const server = createHttpServer(async (request, response) => {
    const pathname = new URL(request.url, "http://localhost").pathname;
    const path = join(dist, pathname.replace(/\/$/, "/index.html"));
    if (!path.startsWith(dist) || !(await readFile(path).catch(() => null))) {
      response.writeHead(404, { "cache-control": "no-store" }).end();
      return;
    }
    const headers = { "content-type": types[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" };
    if (pathname === "/signed-out.html") headers["clear-site-data"] = "\"cache\", \"cookies\", \"storage\"";
    log.push({ pathname, headers });
    response.writeHead(200, headers);
    createReadStream(path).pipe(response);
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

/** The sync server; `restart()` brings it back on the same address. */
class SyncServer {
  constructor(state, origin) {
    this.state = state;
    this.origin = origin;
  }
  async start(address = "127.0.0.1:0") {
    this.process = spawn(serverBinary, [this.state, "serve", address, "--allowed-origin", this.origin], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    const lines = createInterface({ input: this.process.stderr });
    for await (const line of lines) {
      const match = line.match(/listening on (\S+)$/);
      if (match) {
        this.address = match[1];
        return this.address;
      }
    }
    throw new Error("the sync server did not start");
  }
  async stop() {
    if (!this.process || this.process.exitCode !== null) return;
    const exited = new Promise((done) => this.process.once("exit", done));
    this.process.kill("SIGTERM");
    await exited;
  }
}

async function until(what, check, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  let last;
  for (;;) {
    last = await check();
    if (last) return last;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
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

const workspace = await mkdtemp(join(tmpdir(), "pkm-web-server-mode-"));
const served = [];
const web = await serveDist(served);
const origin = `http://localhost:${web.address().port}`;
const state = join(workspace, "server");
await mkdir(state, { mode: 0o700 });
const admin = (...args) => execFileSync(serverBinary, [state, ...args], { encoding: "utf8" });
const sync = new SyncServer(state, origin);
await sync.start();
const serverUrl = `http://${sync.address}`;
const parseLines = (text) => Object.fromEntries(text.trim().split("\n").filter((l) => l.includes("=")).map((l) => l.split(/=(.*)/s).slice(0, 2)));
const laptopState = join(workspace, "laptop.sync");
const claimed = parseLines(execFileSync(clientBinary,
  ["claim", "--state", laptopState, "--server", serverUrl, "--code", admin("setup-code").trim(), "--name", "laptop"],
  { encoding: "utf8" }));
const vault = claimed.vault_id;
const laptopToken = claimed.token;
const tokenFile = join(laptopState, "token");
const keyFile = join(laptopState, "key");
const vaultKey = claimed.key;
const laptop = join(workspace, "laptop");
const common = ["--server", serverUrl, "--vault-id", vault, "--token-file", tokenFile, "--key-file", keyFile, "--device-id", claimed.device_id];
const laptopSync = () => execFileSync(clientBinary, [laptop, "--state", laptopState, ...common, "--device", "laptop"],
  { encoding: "utf8" });

/** The devices the server lists, as the laptop sees them. */
async function devices() {
  const response = await fetch(`${serverUrl}/v1/vaults/${vault}/devices`, { headers: { Authorization: `Bearer ${laptopToken}` } });
  assert.equal(response.status, 200, "the laptop could not list devices");
  const body = await response.json();
  return Array.isArray(body) ? body : body.devices;
}

async function epochs() {
  const response = await fetch(`${serverUrl}/v1/vaults/${vault}/epochs`, { headers: { Authorization: `Bearer ${laptopToken}` } });
  assert.equal(response.status, 200, "the laptop could not read epochs");
  return response.json();
}

// The synthetic vault: a BOM and CRLF note, an attachment, and a plain note.
const bom = "﻿# BOM note\r\n\r\nKeeps bytes. Searchable word: quokkalantern.\r\n";
const picture = Buffer.from(Array.from({ length: 70_000 }, (_, index) => (index * 31) % 256));
await mkdir(join(laptop, "Inbox"), { recursive: true });
await mkdir(join(laptop, "Attachments"), { recursive: true });
await writeFile(join(laptop, "Inbox", "BOM note.md"), bom);
await writeFile(join(laptop, "Attachments", "map.png"), picture);
const huge = Buffer.from(Array.from({ length: 2 * 1024 * 1024 }, (_, index) => (index * 17) % 256));
await writeFile(join(laptop, "Attachments", "huge.bin"), huge);
await writeFile(join(laptop, "Plain.md"), "# Plain\n\nLinks to [[BOM note]]. #garden\n");
// Attachments in the session: a 1x1 GIF embed shows, and a `.png` that is not an image shows its fallback.
await writeFile(join(laptop, "Attachments", "dot.gif"), Buffer.from("R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=", "base64"));
// A web embed from a third-party origin (another port): off by default in
// this mode, loaded with Load, and its page writes its own storage, which is
// not the session origin's and must not trip the storage guard.
const embedRequests = [];
const embedServer = createHttpServer((request, response) => {
  embedRequests.push(request.url);
  response.writeHead(200, { "content-type": "text/html" });
  response.end("<!doctype html><title>Embed</title><script>localStorage.setItem('third', '1');"
    + "document.cookie = 'third=1';</script><p>Synthetic embed</p>");
});
await new Promise((done) => embedServer.listen(0, "127.0.0.1", done));
const embedUrl = `http://127.0.0.1:${embedServer.address().port}/frame.html`;
await writeFile(join(laptop, "Gallery.md"),
  `# Gallery\n\n![[dot.gif]]\n\n![[map.png]]\n\n<iframe src="${embedUrl}" title="Synthetic embed"></iframe>\n`);
laptopSync();

const browser = await playwright[browserName].launch();
const context = await browser.newContext();
// Only Chromium knows the clipboard permissions; the scenarios do not read the clipboard.
if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
const consoleText = [];
const syncRequests = [];
const blobGets = () => syncRequests.filter((request) => request.startsWith("GET ") && request.includes("/blobs/")).length;
/** The bearer tokens the page sent to the sync server, in order. */
const authorizations = [];
context.on("request", (request) => {
  if (!request.url().startsWith(serverUrl)) return;
  syncRequests.push(`${request.method()} ${new URL(request.url()).pathname}`);
  const authorization = request.headers().authorization;
  if (authorization) authorizations.push(authorization);
});
const needles = [laptopToken, vaultKey];
let sessions = 0;

/** Starts an approval on the laptop; resolves with the code and link it printed. */
async function approveSession({ lease = null } = {}) {
  const args = ["add-session", "--state", laptopState, ...common];
  if (lease !== null) args.push("--lease-seconds", String(lease));
  const host = spawn(clientBinary, args, { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  host.stdout.on("data", (chunk) => { out += chunk; });
  host.stderr.on("data", (chunk) => { err += chunk; });
  const fields = await until("the pairing code", () => {
    const code = out.match(/^code=(\S+)$/m)?.[1];
    const url = out.match(/^join_url=(\S+)$/m)?.[1];
    return code && url ? { code, url } : null;
  }, 20_000);
  needles.push(fields.code);
  return { code: fields.code, url: fields.url, host, out: () => out, err: () => err };
}

/** Waits for an approval to finish approving; it must have approved a web session. */
async function finishApproval(approval) {
  await until("the native host to finish", () => approval.host.exitCode !== null, 20_000);
  assert.equal(approval.host.exitCode, 0, `add-session failed: ${approval.out()} ${approval.err()}`);
  assert.match(approval.out(), /request name=.* session=true/);
}

/** Opens a session tab approved by the laptop; returns the page and the grant. */
async function openSession({ lease = null, query = "" } = {}) {
  sessions += 1;
  const page = await context.newPage();
  page.on("console", (message) => consoleText.push(message.text()));
  page.on("pageerror", (error) => consoleText.push(String(error)));
  const approval = await approveSession({ lease });
  await page.goto(`${origin}/?mode=server${query}`);
  await until("the session page", () => page.evaluate(() => Boolean(window.frostflakeServer)));
  assert.equal(await page.getByTestId("server-login").count(), 1, "the login form is missing");
  await page.locator("input[name=address]").fill(approval.url);
  await page.locator("input[name=code]").fill(approval.code.replace(/\s/g, ""));
  const started = Date.now();
  await page.getByRole("button", { name: "Start a session" }).click();
  try {
    await until("the ready session", () => page.evaluate(() => window.frostflakeServer.state().kind === "ready"), 60_000);
  } catch (error) {
    console.log("STATE:", JSON.stringify(await page.evaluate(() => window.frostflakeServer.state())));
    console.log("HOST:", approval.out(), approval.err());
    throw error;
  }
  const readyMs = Date.now() - started;
  await finishApproval(approval);
  const grant = await page.evaluate(() => window.frostflakeServer.grant());
  return { page, grant, readyMs };
}

/** Pushes are the version POST and the blob upload PUT; the test fails them to hold edits. */
const SYNC_API = `${serverUrl}/v1/vaults/**`;
const isPush = (request) => {
  const path = new URL(request.url()).pathname;
  return (request.method() === "POST" && /^\/v1\/vaults\/[^/]+\/versions$/.test(path)) ||
    (request.method() === "PUT" && /^\/v1\/vaults\/[^/]+\/blobs\//.test(path));
};
const failPushes = (route) => (isPush(route.request()) ? route.abort() : route.continue());

async function bytesIn(page, path) {
  const bytes = await page.evaluate(async (path) => {
    const stored = await window.frostflakeServer.store.readBytes(path).catch(() => null);
    return stored === null ? null : Array.from(stored);
  }, path);
  return bytes === null ? null : Buffer.from(bytes);
}

async function sessionState(page) {
  return page.evaluate(() => window.frostflakeServer.state());
}

async function waitSaved(page) {
  await until("the edit to be saved on the server", async () => {
    const value = await sessionState(page);
    return value.kind === "ready" && value.save === "saved";
  }, 30_000);
}

/** Appends text to a note in the tab through the core's edit path. */
async function appendInTab(page, path, text) {
  await page.evaluate(async ({ path, text }) => {
    const { store } = window.frostflakeServer;
    const note = await store.read(path);
    const result = await store.edit({ path, expectedRevision: note.revision,
      patches: [{ startByte: note.bytes.length, endByte: note.bytes.length, replacement: text }] });
    if (!result.ok) throw new Error(JSON.stringify(result));
  }, { path, text });
}

async function violations(page) {
  return page.evaluate(() => window.frostflakeStorageGuard.violations.slice());
}

/** Every browser storage API of the origin, read on a page without the guard. */
async function scanOrigin(page) {
  await page.goto(`${origin}/signed-out.html`);
  return page.evaluate(async (browserName) => {
    const found = [];
    for (let index = 0; index < localStorage.length; index += 1) found.push(`localStorage ${localStorage.key(index)}`);
    for (let index = 0; index < sessionStorage.length; index += 1) found.push(`sessionStorage ${sessionStorage.key(index)}`);
    for (const info of await indexedDB.databases()) found.push(`IndexedDB ${info.name}`);
    // WebKit under Playwright on Linux fails getDirectory() with a transient
    // error even on an empty origin, so OPFS is reported as unverified there.
    try {
      const opfs = await navigator.storage.getDirectory();
      for await (const name of opfs.keys()) found.push(`OPFS ${name}`);
    } catch (error) {
      if (browserName !== "webkit") throw error;
      console.log(`OPFS not verified in WebKit: ${error.message}`);
    }
    for (const name of await caches.keys()) found.push(`Cache Storage ${name}`);
    for (const registration of await navigator.serviceWorker.getRegistrations()) found.push(`service worker ${registration.scope}`);
    return found;
  }, browserName);
}

let failed = true;
try {
  // 1. Open, search, edit, and sync, with exact bytes both ways.
  const { page, grant, readyMs } = await openSession({ query: "&budget=68157440" });
  assert.match(grant.device_id, /\S/);
  assert.ok(grant.expires_at > Date.now() / 1000 + 8 * 3600 - 120, "the default lease is not 8 hours");
  console.log(`open: session ready in ${readyMs} ms`);
  assertBytes(await bytesIn(page, "Inbox/BOM note.md"), bom, "the BOM note in the tab");
  // A lazy attachment is not in the tab until a view asks for its URL.
  assert.equal(await bytesIn(page, "Attachments/map.png"), null, "the attachment loaded before it was opened");
  await until("the search index", async () => (await sessionState(page)).searchReady === true);
  const hits = await page.evaluate(async () => (await window.frostflakeServer.search("quokkalantern")).hits.map((hit) => hit.path));
  assert.equal(hits[0], "Inbox/BOM note.md", `search hits: ${hits.join(", ")}`);
  assert.equal((await sessionState(page)).warning, null);
  // Embedded images load from the session's memory; a file that is not an image shows its fallback.
  await page.locator('nav[aria-label="Files"] button[title="Gallery.md"]').click();
  await until("the embedded GIF", () => page.evaluate(() => {
    const image = document.querySelector("img.att-embed");
    return Boolean(image && image.complete && image.naturalWidth > 0);
  }));
  await until("the fallback for the PNG", () => page.evaluate(() => Boolean(document.querySelector('[data-file-row$=".png"]'))));
  // Remote content is off by default here: a placeholder, and no request.
  await page.locator(".web-embed-off").waitFor();
  assert.equal(await page.locator("iframe.web-embed-frame").count(), 0, "an embed loaded with remote content off");
  assert.deepEqual(embedRequests, [], "the embed was requested with remote content off");
  await page.locator(".web-embed-off").getByRole("button", { name: "Load" }).click();
  await until("the loaded embed", () => page.evaluate(() => Boolean(document.querySelector("iframe.web-embed-frame"))));
  await until("the embed's own storage write", async () => {
    const frame = page.frames().find((candidate) => candidate.url() === embedUrl);
    return Boolean(frame && await frame.evaluate(() => localStorage.getItem("third") === "1"));
  });
  assert.deepEqual(embedRequests, ["/frame.html"], "the embed loads once, on Load");
  assert.equal((await violations(page)).length, 0, `storage APIs were used with an embed: ${(await violations(page)).join(", ")}`);
  // Opening the embed went through objectUrl and materialized the declared PNG.
  assertBytes(await bytesIn(page, "Attachments/map.png"), picture, "the lazy attachment after opening");

  // A lazy attachment that would exceed the session budget is refused before
  // any blob request; the typed error is what the host shows.
  const beforeRefusal = blobGets();
  const refusal = await page.evaluate(async () => {
    try {
      await window.frostflakeServer.objectUrl("Attachments/huge.bin", "application/octet-stream");
      return null;
    } catch (error) {
      return { kind: error.kind, code: error.code, message: error.message };
    }
  });
  assert.deepEqual(refusal, {
    kind: "failed", code: "too_large", message: "This file is too large to open in this session.",
  });
  assert.equal(await bytesIn(page, "Attachments/huge.bin"), null, "the refused attachment was written");
  assert.equal(blobGets(), beforeRefusal, "the refused attachment fetched a blob");

  // Rename and delete an unopened lazy attachment: the laptop sees both, and
  // neither operation fetches the attachment blob.
  const renamed = "Attachments/huge-renamed.bin";
  const beforeRename = blobGets();
  await page.evaluate(() => window.frostflakeServer.store.renameIf(
    "Attachments/huge.bin", "Attachments/huge-renamed.bin", "",
  ));
  await waitSaved(page);
  laptopSync();
  assert.equal(await stat(join(laptop, renamed)).then(() => true, () => false), true, "the rename did not reach the laptop");
  assert.equal(await stat(join(laptop, "Attachments/huge.bin")).then(() => true, () => false), false, "the old name stayed on the laptop");
  assert.equal(await bytesIn(page, renamed), null, "the renamed attachment was materialized");
  assert.equal(blobGets(), beforeRename, "the rename fetched a blob");

  await page.evaluate(() => window.frostflakeServer.store.removeIf("Attachments/huge-renamed.bin", ""));
  await waitSaved(page);
  laptopSync();
  assert.equal(await stat(join(laptop, renamed)).then(() => true, () => false), false, "the delete did not reach the laptop");
  assert.equal(await bytesIn(page, "Attachments/huge-renamed.bin"), null, "the deleted attachment stayed in the tab");
  assert.equal(blobGets(), beforeRename, "the delete fetched a blob");

  await appendInTab(page, "Inbox/BOM note.md", "Edited in the web session.\r\n");
  const saving = await sessionState(page);
  assert.notEqual(saving.save, "saved", "an edit only in memory was reported as saved");
  await waitSaved(page);
  laptopSync();
  const edited = Buffer.concat([Buffer.from(bom), Buffer.from("Edited in the web session.\r\n")]);
  assertBytes(await readFile(join(laptop, "Inbox", "BOM note.md")), edited, "the session's edit on the laptop");

  const fromLaptop = "﻿# From laptop\r\n\r\nNative bytes é.\r\n";
  await writeFile(join(laptop, "From laptop.md"), fromLaptop);
  laptopSync();
  await until("the laptop note in the tab", async () => (await bytesIn(page, "From laptop.md"))?.equals(Buffer.from(fromLaptop)), 30_000);
  // The index follows synced changes.
  await until("the synced note in the search index", async () => {
    const found = await page.evaluate(async () => (await window.frostflakeServer.search("Native")).hits.map((hit) => hit.path));
    return found.includes("From laptop.md");
  });
  console.log("sync: exact bytes both ways, search follows changes");

  // 2. A rotation during the session: the tab reads the new epoch and writes under it.
  const rotation = JSON.parse(execFileSync(clientBinary, ["rotate", "--state", laptopState, ...common], { encoding: "utf8" }).trim());
  assert.equal(rotation.done, true, "the rotation did not finish");
  const afterRotation = "# After rotation\n\nSealed under the new epoch.\n";
  await writeFile(join(laptop, "After rotation.md"), afterRotation);
  laptopSync();
  await until("the post-rotation note in the tab", async () => (await bytesIn(page, "After rotation.md"))?.equals(Buffer.from(afterRotation)), 30_000);
  await page.evaluate(async () => {
    await window.frostflakeServer.store.writeIf("From session.md", new TextEncoder().encode("# From session\n\nAfter rotation.\n"), null);
  });
  await waitSaved(page);
  laptopSync();
  assertBytes(await readFile(join(laptop, "From session.md")), "# From session\n\nAfter rotation.\n", "the session's write after rotation");
  console.log(`rotate: the session read and wrote under epoch ${rotation.epoch}`);

  // 3. Logout: the server removes the device, the tab lands on the signed-out page.
  assert.equal((await violations(page)).length, 0, `storage APIs were used: ${(await violations(page)).join(", ")}`);
  const domBefore = await page.evaluate(() => document.documentElement.outerHTML);
  for (const needle of needles) assert.ok(!domBefore.includes(needle), "a secret is in the DOM");
  await page.getByTestId("server-logout").click();
  assert.match(await page.getByTestId("server-logout-confirm").innerText(), /End this session\?/);
  await page.getByTestId("server-end").click();
  await page.waitForURL(/signed-out\.html$/, { timeout: 15_000 });
  const signedOut = served.filter((entry) => entry.pathname === "/signed-out.html").pop();
  assert.equal(signedOut?.headers["clear-site-data"], "\"cache\", \"cookies\", \"storage\"");
  assert.ok(served.every((entry) => entry.headers["cache-control"] === "no-store"), "a session response was cacheable");
  assert.match(await page.locator("body").innerText(), /The session has ended[^]*Nothing of your notes is in this browser\./);
  // Logout replaced the session's history entry: going back shows no vault,
  // at most a fresh login.
  await page.goBack();
  await page.waitForLoadState("load");
  const back = await page.evaluate(() => window.frostflakeServer?.state().kind ?? "none");
  assert.ok(back === "none" || back === "login", `going back after logout shows ${back}`);
  const domAfter = await page.locator("body").innerText();
  assert.ok(!domAfter.includes("quokkalantern") && !domAfter.includes("Native bytes"), "note text after going back");
  // The server lists current devices only; a removed one is gone from the list.
  const listed = await devices();
  assert.ok(listed.some((device) => device.name === "laptop"));
  assert.ok(!listed.some((device) => device.device === grant.device_id), "the logged-out session is still a device");
  assert.equal((await epochs()).rotation_due, true, "an ended session holding the current key must make rotation due");
  const leftovers = await scanOrigin(page);
  assert.equal(leftovers.length, 0, `storage left on the origin: ${leftovers.join(", ")}`);
  await page.close();
  console.log("logout: device removed on the server, signed-out page cleared the origin, no storage left");

  // 4. Expiry with a short lease: warnings, then the server's session_expired and a local wipe.
  const expiring = await openSession({ lease: 20, query: "&fast=1" });
  const warned = await sessionState(expiring.page);
  assert.equal(warned.warning, 5);
  assert.equal(await expiring.page.getByTestId("server-warning").getAttribute("data-minutes"), "5");
  assert.match(await expiring.page.getByTestId("server-countdown").innerText(), /^less than a minute left$/);
  await until("the expiry", async () => (await sessionState(expiring.page)).kind === "expired", 40_000);
  assert.equal((await sessionState(expiring.page)).pending.length, 0);
  assert.match(await expiring.page.getByTestId("server-ended").innerText(), /Its time is up\.[^]*Nothing of your notes is in this browser\./);
  assert.equal(await bytesIn(expiring.page, "Plain.md"), null, "the vault is still in the tab after expiry");
  // The tab locks on its own clock; the server's lease ends within a second.
  await until("the server to end the lease", async () => {
    const expired = (await devices()).find((device) => device.device === expiring.grant.device_id);
    return expired?.state === "expired";
  }, 5_000);
  await expiring.page.close();
  console.log("expiry: 5-minute warning, countdown, expiry, wipe");

  // 5. Remote removal: the laptop removes the session; the tab wipes.
  const remote = await openSession({ query: "&fast=1" });
  execFileSync(clientBinary, ["remove-device", "--server", serverUrl, "--vault-id", vault, "--token-file", tokenFile,
    "--device", remote.grant.device_id]);
  assert.ok(!(await devices()).some((device) => device.device === remote.grant.device_id), "the removed session is listed");
  await until("the removed state", async () => (await sessionState(remote.page)).kind === "removed", 30_000);
  assert.match(await remote.page.getByTestId("server-ended").innerText(), /It was ended on one of your devices\./);
  assert.equal(await bytesIn(remote.page, "Plain.md"), null, "the vault is still in the tab after removal");
  await remote.page.close();
  console.log("remove: the tab wiped after removal from another device");

  // 6. Connection loss with an unsaved edit.
  const offline = await openSession({ query: "&fast=1" });
  const before = syncRequests.length;
  await sync.stop();
  await appendInTab(offline.page, "Plain.md", "Written while offline.\n");
  await until("the disconnected banner", async () => {
    const value = await sessionState(offline.page);
    return value.connection === "disconnected" && value.save === "not_saved";
  }, 30_000);
  assert.match(await offline.page.getByTestId("server-disconnected").innerText(), /Your server cannot be reached\./);
  assert.equal(await offline.page.getByTestId("server-save").innerText(), "Not saved");
  const pending = await offline.page.evaluate(() => window.frostflakeServer.pending());
  assert.equal(pending.join(","), "Plain.md");
  const refused = await offline.page.evaluate(() => window.frostflakeServer.logout(false));
  assert.equal(refused.ended, false, "logout ended a session with unsent edits without asking");
  assert.equal((await violations(offline.page)).length, 0, "a storage API was used during the failed write");
  assert.ok(syncRequests.length > before, "the tab did not retry");
  await sync.start(sync.address);
  await offline.page.getByRole("button", { name: "Try again" }).click();
  await waitSaved(offline.page);
  laptopSync();
  assertBytes(await readFile(join(laptop, "Plain.md")), "# Plain\n\nLinks to [[BOM note]]. #garden\nWritten while offline.\n",
    "the offline edit after reconnecting");
  await offline.page.evaluate(() => window.frostflakeServer.logout(false));
  await offline.page.waitForURL(/signed-out\.html$/, { timeout: 15_000 });
  await offline.page.close();
  console.log("offline: Not saved while disconnected, logout asked first, reconnect flushed the edit");

  // 7. Extension: a new approval replaces the device; the vault and an unsent
  // edit stay in the tab, the edit reaches the laptop under the new token, and
  // the old token is revoked on the server.
  const beforeExtension = new Set(authorizations);
  const extending = await openSession({ query: "&fast=1" });
  const oldGrant = extending.grant;
  const oldAuth = await until("the old session's token", () => authorizations.find((value) => !beforeExtension.has(value)) ?? null, 10_000);
  needles.push(oldAuth.replace(/^Bearer /, ""));
  const plainBefore = await bytesIn(extending.page, "Plain.md");
  assert.ok(plainBefore, "Plain.md is missing in the tab");
  await context.route(SYNC_API, failPushes);
  const written = "Written before the extension.\n";
  await appendInTab(extending.page, "Plain.md", written);
  await until("the edit to be not saved", async () => (await sessionState(extending.page)).save === "not_saved", 30_000);
  const approval = await approveSession();
  const extendCall = extending.page.evaluate(({ address, code }) => window.frostflakeServer.extend(address, code),
    { address: approval.url, code: approval.code });
  // The old device has stopped; the new one may push as soon as it is paired.
  await context.unroute(SYNC_API, failPushes);
  const extended = await extendCall;
  assert.deepEqual(extended, { ok: true }, `extend: ${JSON.stringify(extended)}`);
  await finishApproval(approval);
  assert.equal((await sessionState(extending.page)).kind, "ready", "the session is not ready after the extension");
  const newGrant = await extending.page.evaluate(() => window.frostflakeServer.grant());
  assert.notEqual(newGrant.device_id, oldGrant.device_id, "the extension kept the old device");
  const newAuth = await until("the new session's token", () =>
    authorizations.find((value) => !beforeExtension.has(value) && value !== oldAuth) ?? null, 10_000);
  needles.push(newAuth.replace(/^Bearer /, ""));
  assert.notEqual(newAuth, oldAuth, "the extension kept the old token");
  await waitSaved(extending.page);
  laptopSync();
  assertBytes(await readFile(join(laptop, "Plain.md")), Buffer.concat([plainBefore, Buffer.from(written)]),
    "the edit made before the extension");
  const copies = (await readdir(laptop)).filter((name) => /^Plain/.test(name));
  assert.deepEqual(copies, ["Plain.md"], `conflict copies on the laptop: ${copies.join(", ")}`);
  const oldStatus = await fetch(`${serverUrl}/v1/vaults/${vault}/epochs`, { headers: { Authorization: oldAuth } });
  // An ended device answers 404 not_found (store Gone), which the page treats as removed.
  assert.equal(oldStatus.status, 404, `the old session token still works after the extension: ${oldStatus.status}`);
  const newStatus = await fetch(`${serverUrl}/v1/vaults/${vault}/epochs`, { headers: { Authorization: newAuth } });
  assert.equal(newStatus.status, 200, "the new session token does not work");
  const listedAfter = await devices();
  assert.ok(!listedAfter.some((device) => device.device === oldGrant.device_id), "the old session device is still listed");
  assert.ok(listedAfter.some((device) => device.device === newGrant.device_id), "the new session device is not listed");
  assert.equal((await violations(extending.page)).length, 0, `storage APIs were used: ${(await violations(extending.page)).join(", ")}`);
  const domExtended = await extending.page.evaluate(() => document.documentElement.outerHTML);
  for (const needle of needles) assert.ok(!domExtended.includes(needle), "a secret is in the DOM after the extension");
  await extending.page.evaluate(() => window.frostflakeServer.logout(false));
  await extending.page.waitForURL(/signed-out\.html$/, { timeout: 15_000 });
  await extending.page.close();
  console.log("extend: new approval, same vault and edit, edit reached the laptop, old token refused (404 not_found), no conflict copy");

  // 7b. Extension from an expired session: the unsent edit is still held in the
  // tab, so the user can reconnect and the edit reaches the laptop.
  const expiredHeld = await openSession({ lease: 20, query: "&fast=1" });
  const plainHeld = await bytesIn(expiredHeld.page, "Plain.md");
  await context.route(SYNC_API, failPushes);
  const heldText = "Written after the lease ran out.\n";
  await appendInTab(expiredHeld.page, "Plain.md", heldText);
  await until("the expiry with the edit held", async () => {
    const value = await sessionState(expiredHeld.page);
    return value.kind === "expired" && value.pending.join(",") === "Plain.md";
  }, 60_000);
  const reconnect = await approveSession();
  const reconnectCall = expiredHeld.page.evaluate(({ address, code }) => window.frostflakeServer.extend(address, code),
    { address: reconnect.url, code: reconnect.code });
  await context.unroute(SYNC_API, failPushes);
  const reconnected = await reconnectCall;
  assert.deepEqual(reconnected, { ok: true }, `extend from expired: ${JSON.stringify(reconnected)}`);
  await finishApproval(reconnect);
  await waitSaved(expiredHeld.page);
  laptopSync();
  assertBytes(await readFile(join(laptop, "Plain.md")), Buffer.concat([plainHeld, Buffer.from(heldText)]),
    "the edit held through the expiry");
  await expiredHeld.page.evaluate(() => window.frostflakeServer.logout(false));
  await expiredHeld.page.waitForURL(/signed-out\.html$/, { timeout: 15_000 });
  await expiredHeld.page.close();
  console.log("extend from expired: the held edit reached the laptop after a new approval");

  for (const text of consoleText) for (const needle of needles) assert.ok(!text.includes(needle), "a secret in the console");
  failed = false;
  console.log(`Web server mode passed: ${sessions} sessions; open, search, edit, exact bytes both ways, rotation, logout with no storage left and the device removed, expiry, remote removal, connection loss, extension from ready and from expired with unsent edits.`);
} finally {
  if (failed) console.log("CONSOLE:", consoleText.slice(-20).join("\n"));
  await browser.close();
  await sync.stop();
  web.close();
  embedServer.close();
  await rm(workspace, { recursive: true, force: true });
}
