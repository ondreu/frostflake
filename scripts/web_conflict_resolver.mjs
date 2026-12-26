#!/usr/bin/env node
// Web journey for the kept-simple conflict resolver: two devices, OPFS or
// IndexedDB, a same-word conflict, typing while the banner is up, then each
// exit. Reads the banner from the rendered app and applies exits through the
// same host API the Review buttons call.
//
//   node scripts/web_conflict_resolver.mjs target/debug [--store opfs|indexeddb]
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options, positionals } = parseArgs({ allowPositionals: true, options: {
  store: { type: "string", default: "opfs" }, browser: { type: "string", default: "chromium" },
} });
assert.ok(options.store === "opfs" || options.store === "indexeddb", "bad store");
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bin = resolve(positionals[0] ?? "target/debug");
const dist = join(root, "apps/web/dist");
const path = "Projects/Atlas.md";
const base = "# Atlas\n\nStatus: archiving the river survey.\n";
const typed = "- typed while the banner was up\n";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(what, check, timeoutMs = 45_000) {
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

const work = await mkdtemp(join(tmpdir(), "pkm-conflict-resolver-"));
let context;
let server;
let web;
let pair;
try {
  const laptop = join(work, "laptop");
  await mkdir(join(laptop, "Projects"), { recursive: true });
  await writeFile(join(laptop, path), base);
  web = await serveDist();
  const origin = `http://localhost:${web.address().port}`;
  const state = join(work, "server");
  await mkdir(state, { mode: 0o700 });
  server = new SyncServer(state, origin);
  const port = await server.port();
  console.log(`resolver setup ${options.store}: server`);
  const serverUrl = `http://127.0.0.1:${port}`;
  const admin = (...args) => execFileSync(join(bin, "pkm-sync-server"), [state, ...args], { encoding: "utf8", timeout: 30_000 });
  const parseLines = (text) => Object.fromEntries(text.trim().split("\n").filter((line) => line.includes("="))
    .map((line) => line.split(/=(.*)/s).slice(0, 2)));
  const code = admin("setup-code").trim();
  const laptopState = join(work, "laptop.sync");
  const claimed = parseLines(execFileSync(join(bin, "pkm-sync-client"),
    ["claim", "--state", laptopState, "--server", serverUrl, "--code", code, "--name", "laptop"], { encoding: "utf8", timeout: 30_000 }));
  console.log(`resolver setup ${options.store}: claimed`);
  const laptopSync = () => JSON.parse(execFileSync(join(bin, "pkm-sync-client"), [laptop,
    "--state", laptopState, "--server", serverUrl, "--vault-id", claimed.vault_id,
    "--token-file", join(laptopState, "token"), "--key-file", join(laptopState, "key"),
    "--device", "laptop", "--device-id", claimed.device_id], { encoding: "utf8", timeout: 30_000 }).trim().split("\n").pop());
  laptopSync();
  pair = spawn(join(bin, "pkm-sync-client"),
    ["add-session", "--state", laptopState, "--server", serverUrl, "--vault-id", claimed.vault_id,
      "--token-file", join(laptopState, "token"), "--key-file", join(laptopState, "key"),
      "--device-id", claimed.device_id], { stdio: ["ignore", "pipe", "pipe"] });
  const offer = await new Promise((done, fail) => {
    const found = {};
    pair.stdout.setEncoding("utf8");
    pair.stdout.on("data", (chunk) => {
      for (const line of String(chunk).split("\n")) {
        const at = line.indexOf("=");
        if (at > 0) found[line.slice(0, at).trim()] = line.slice(at + 1).trim();
      }
      if (found.join_url && found.code) done(found);
    });
    pair.on("error", fail);
    setTimeout(() => fail(new Error("pairing produced no offer")), 30_000);
  });
  console.log(`resolver setup ${options.store}: pairing`);
  context = await playwright[options.browser].launchPersistentContext(join(work, "profile"));
  const tab = await context.newPage();
  await tab.goto(`${origin}/?store=${options.store}`);
  await until("the app", () => tab.evaluate(() => Boolean(window.pkmSpike)));
  await tab.getByRole("button", { name: "Settings", exact: true }).click();
  await tab.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Sync" }).click();
  await tab.getByRole("button", { name: "Self-hosted", exact: true }).click();
  await tab.getByRole("button", { name: "Join a synced notebook" }).click();
  await tab.getByLabel("Join link or server address").fill(offer.join_url);
  await tab.getByLabel("Pairing code").fill(offer.code);
  await tab.getByLabel("Name this device").fill("browser");
  await tab.getByRole("button", { name: "Join", exact: true }).click();
  await until("join", () => tab.evaluate(() => window.pkmSpike.sync?.current() != null), 60_000);
  await tab.getByRole("button", { name: "Close settings" }).click();
  console.log(`resolver setup ${options.store}: joined`);
  const status = () => tab.evaluate(() => window.pkmSpike.sync?.current() ?? null);
  const pending = () => tab.evaluate(async () => window.pkmSpike.host.listPendingConflicts());
  const browserText = (p = path) => tab.evaluate(async (target) => {
    try {
      const note = await window.pkmSpike.store.read(target);
      return new TextDecoder("utf-8", { ignoreBOM: true }).decode(note.bytes);
    } catch { return null; }
  }, p);
  const putBrowser = (text) => tab.evaluate(async ({ p, text }) => {
    const { store, sync } = window.pkmSpike;
    const note = await store.read(p).catch(() => null);
    if (!note) {
      await store.put(p, new TextEncoder().encode(text));
      sync.notifyWrite();
      return;
    }
    const before = new TextDecoder("utf-8", { ignoreBOM: true }).decode(note.bytes);
    const result = await store.edit({ path: p, expectedRevision: note.revision,
      patches: [{ startByte: 0, endByte: new TextEncoder().encode(before).length, replacement: text }] });
    if (!result.ok) throw new Error(JSON.stringify(result));
    sync.notifyWrite();
  }, { p: path, text });
  const openFromExplorer = async (p) => {
    const files = tab.locator('nav[aria-label="Files"]');
    const parts = p.split("/");
    for (let depth = 1; depth < parts.length; depth += 1) {
      const folder = files.locator(`button[title="${parts.slice(0, depth).join("/")}"]`);
      if ((await folder.getAttribute("aria-expanded")) !== "true") await folder.click();
    }
    await files.locator(`button[title="${p}"]`).click();
  };
  const callExit = (exit) => tab.evaluate(async ({ p, exit }) => {
    const { host } = window.pkmSpike;
    const [record] = await host.listPendingConflicts();
    const read = async (revision) => {
      if (!revision) return null;
      try { return (await host.readNoteVersion(p, revision)).source; } catch { return null; }
    };
    const shown = await read(record?.shown_revision) ?? record?.shown;
    const theirs = await read(record?.other_revision) ?? record?.other;
    const baseText = await read(record?.base_revision) ?? record?.base;
    const working = await host.conflictWorking?.("", p);
    let merged = null;
    if (baseText && shown && theirs && host.mergeConflict) {
      const result = await host.mergeConflict(baseText, working?.source ?? shown, theirs);
      merged = result.clean ? result.text ?? null : null;
    }
    const sibling = `${p.replace(/\.md$/, "")} (incoming).md`;
    const taken = [];
    try { await host.readNote(sibling); taken.push(sibling); } catch { /* free */ }
    return host.resolveConflictExit(p, exit, merged, taken);
  }, { p: path, exit });

  console.log(`resolver setup ${options.store}: waiting for first pull`);
  await until("first pull", async () => (await status())?.state === "idle"
    && (await browserText()) === base, 60_000);
  const exits = ["adopt_mine", "adopt_theirs", "keep_both", "discard", "later"];
  for (const exit of exits) {
    console.log(`resolver ${exit}: reset`);
    // Reset both devices to the same base.
    await putBrowser(base);
    await writeFile(join(laptop, path), base);
    laptopSync();
    await until(`base before ${exit}`, async () => (await status())?.state === "idle"
      && (await browserText()) === base && (await pending()).length === 0);

    // Two devices change the same words while the server is down.
    await server.stop();
    await putBrowser(base.replace("archiving", "cataloguing"));
    await writeFile(join(laptop, path), base.replace("archiving", "shelving"));
    await until("backing off", async () => {
      const current = await status();
      return current.state === "retrying" && current.pending;
    });
    server = new SyncServer(state, origin, port);
    await server.port();
    laptopSync();
    await tab.evaluate(() => window.pkmSpike.sync?.notifyWrite());
    await until(`pending before ${exit}`, async () => (await pending()).length === 1
      && (await status())?.state === "idle");

    console.log(`resolver ${exit}: conflict pending`);
    // The banner is on the note, and typing keeps the working copy safe.
    await openFromExplorer(path);
    await tab.getByText("This note has a conflict. Your edits are kept safe.", { exact: true }).waitFor();
    console.log(`resolver ${exit}: banner visible`);
    await tab.getByRole("button", { name: "Review", exact: true }).click();
    const threeWay = tab.getByRole("dialog", { name: "Compare base, mine and theirs" });
    // Desktop shows all three columns; the phone switches between them by tabs.
    for (const name of ["Base", "Mine (your working copy)", "Theirs"]) {
      await threeWay.getByRole("tabpanel", { name, exact: true }).waitFor();
    }
    // These devices changed the same words, so the shared merge correctly
    // refuses: the merged exit stays unavailable rather than guessing.
    assert.equal(await threeWay.getByRole("button", { name: "Adopt merged result", exact: true }).isDisabled(), true);
    await threeWay.getByRole("button", { name: "Close", exact: true }).click();
    await tab.evaluate(async ({ p, addition }) => {
      const { store, sync } = window.pkmSpike;
      const note = await store.read(p);
      const bytes = new TextDecoder("utf-8", { ignoreBOM: true }).decode(note.bytes);
      const at = new TextEncoder().encode(bytes).length;
      const result = await store.edit({ path: p, expectedRevision: note.revision,
        patches: [{ startByte: at, endByte: at, replacement: addition }] });
      if (!result.ok) throw new Error(JSON.stringify(result));
      sync.notifyWrite();
      await window.pkmSpike.host.recordConflictWorking?.("", p, bytes + addition, result.revision);
    }, { p: path, addition: typed });
    await tab.getByText("This note has a conflict. Your edits are kept safe.", { exact: true }).waitFor();

    console.log(`resolver ${exit}: applying`);
    await callExit(exit);
    if (exit === "later") {
      assert.equal((await pending()).length, 1, "Later keeps the record");
      await tab.getByText("This note has a conflict. Your edits are kept safe.", { exact: true }).waitFor();
      await callExit("adopt_mine");
    } else {
      await until(`cleared after ${exit}`, async () => (await pending()).length === 0);
    }
    laptopSync();
    console.log(`PASS ${exit} store=${options.store}`);
  }
  console.log(JSON.stringify({ store: options.store, exits, passed: exits.length }));
} finally {
  if (context) await Promise.race([context.close().catch(() => {}), sleep(4000)]);
  if (server) await Promise.race([server.stop().catch(() => {}), sleep(2000)]);
  if (pair && pair.exitCode === null) pair.kill("SIGTERM");
  if (web) await new Promise((done) => web.close(done));
  await rm(work, { recursive: true, force: true });
}
