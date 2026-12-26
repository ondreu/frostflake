#!/usr/bin/env node
// The browser server-setup check: claim through Settings, download the kit,
// join a native client, exchange exact bytes both ways, reload, remove, and
// scan for plaintext secrets. Requires a built apps/web/dist and the native
// test binaries in the directory passed as the first argument.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bin = resolve(process.argv[2] ?? "target/debug");
const dist = join(root, "apps/web/dist");
const serverBinary = join(bin, "pkm-sync-server");
const clientBinary = join(bin, "pkm-sync-client");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const screenshotDir = process.env.PKM_SCREENSHOT_DIR;
async function shot(page, name) {
  if (!screenshotDir) return;
  await mkdir(screenshotDir, { recursive: true });
  await page.screenshot({ path: join(screenshotDir, `${name}.png`) });
}
const KIT_PASSPHRASE = "a kit passphrase for the synthetic restore";

function serveDist() {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
  const server = createHttpServer(async (request, response) => {
    const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
    if (!path.startsWith(dist) || !(await readFile(path).catch(() => null))) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
    (await import("node:fs")).createReadStream(path).pipe(response);
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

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
  stop() {
    this.process.kill("SIGTERM");
  }
}

async function until(what, check, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

async function openSync(page) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Sync" }).click();
}

// Exact stored bytes of any file (notes and attachments), as a Buffer, or
// null when the browser has no such file. Compare with Buffer.equals: a
// failing assert.deepEqual on a plain array of bytes renders a diff that grew
// the Node process past 15 GB on December 8.
async function browserBytes(page, path) {
  const bytes = await page.evaluate(async (path) => {
    const stored = await window.pkmSpike.store.readBytes(path);
    return stored === null ? null : Array.from(stored);
  }, path);
  return bytes === null ? null : Buffer.from(bytes);
}

function assertBytes(actual, expected, what) {
  const want = Buffer.from(expected);
  assert.ok(actual !== null && actual.equals(want),
    `${what}: expected ${want.length} bytes, got ${actual === null ? "no file" : `${actual.length} different bytes`}`);
}

async function syncStatus(page) {
  return page.evaluate(() => {
    const sync = window.pkmSpike.sync;
    if (!sync) return null;
    const value = sync.current();
    return { state: value.state, pending: value.pending, pulled: value.pulled, pushed: value.pushed };
  });
}

async function waitIdle(page) {
  await until("the browser sync to settle", async () => {
    const status = await syncStatus(page);
    return status && status.state === "idle" && !status.pending;
  }, 60_000);
}

function nativeSync(laptop, state, server, vault, tokenFile, keyFile, deviceId, device = "Laptop") {
  return execFileSync(clientBinary, [laptop, "--state", state, "--server", server,
    "--vault-id", vault, "--token-file", tokenFile, "--key-file", keyFile, "--device", device,
    "--device-id", deviceId],
  { encoding: "utf8" });
}

async function writePrivate(path, text) {
  await writeFile(path, text, { mode: 0o600 });
  await chmod(path, 0o600);
}

async function scanStorage(page, needles) {
  return page.evaluate(async (needles) => {
    const hits = [];
    const inspect = (label, value) => {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      if (typeof text !== "string") return;
      for (const needle of needles) if (needle && text.includes(needle)) hits.push(`${label}: ${needle}`);
    };
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      inspect(`localStorage key ${key}`, key);
      inspect(`localStorage ${key}`, localStorage.getItem(key));
    }
    const dbs = await indexedDB.databases();
    for (const info of dbs) {
      if (!info.name) continue;
      const db = await new Promise((done, fail) => {
        const request = indexedDB.open(info.name);
        request.onsuccess = () => done(request.result);
        request.onerror = () => fail(request.error);
      });
      for (const storeName of db.objectStoreNames) {
        const values = await new Promise((done, fail) => {
          const request = db.transaction(storeName, "readonly").objectStore(storeName).getAll();
          request.onsuccess = () => done(request.result);
          request.onerror = () => fail(request.error);
        });
        inspect(`IndexedDB ${info.name}/${storeName}`, values);
      }
      db.close();
    }
    inspect("document", document.documentElement.innerHTML);
    return hits;
  }, needles);
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-web-server-setup-"));
const state = join(workspace, "server");
const secrets = join(workspace, "secrets");
const server = await (async () => {
  await mkdir(state, { mode: 0o700 });
  await mkdir(secrets, { mode: 0o700 });
  const code = spawnSync(serverBinary, [state, "setup-code"], { encoding: "utf8" });
  assert.equal(code.status, 0, code.stderr ?? code.stdout ?? "setup-code failed");
  const web = await serveDist();
  const origin = `http://localhost:${web.address().port}`;
  const sync = new SyncServer(state, origin);
  return { code: code.stdout.trim(), origin, sync, web, address: await sync.address() };
})();
const browser = await playwright.chromium.launchPersistentContext(join(workspace, "profile"));
const page = await browser.newPage();
const consoleErrors = [];
// Device-list reads from the browser (worker fetches included). An approval
// once triggered a render loop that read the list about 34,000 times in one
// run and starved the settings read after a reload (December 8).
let deviceReads = 0;
browser.on("request", (request) => {
  if (request.method() === "GET" && /\/v1\/vaults\/[^/]+\/devices$/.test(new URL(request.url()).pathname)) deviceReads += 1;
});
page.on("console", (message) => message.type() === "error" && consoleErrors.push(message.text()));
let joined;

try {
  const serverUrl = `http://${server.address}`;
  await page.goto(`${server.origin}/?store=opfs`);
  await until("the web app", () => page.evaluate(() => Boolean(window.pkmSpike)));
  const bom = "\uFEFF# BOM note\r\n\r\nKeeps bytes.\r\n";
  const attachment = new Uint8Array(Array.from({ length: 70_000 }, (_, index) => (index * 31) % 256));
  await page.evaluate(async ({ bom, attachment }) => {
    const { store, sync } = window.pkmSpike;
    await store.put("Inbox/BOM note.md", new TextEncoder().encode(bom));
    await store.put("Attachments/map.png", new Uint8Array(attachment));
    sync?.notifyWrite();
  }, { bom, attachment: Array.from(attachment) });

  await openSync(page);
  await page.getByRole("button", { name: "Self-hosted", exact: true }).click();
  await page.getByRole("button", { name: "Set up sync on this device" }).click();
  const setupForm = page.locator("form[aria-label='Set up this server']");
  await setupForm.getByLabel("Server address").fill(serverUrl);
  await setupForm.getByLabel("Setup code").fill(server.code);
  await setupForm.getByLabel("Name this device").fill("Browser");
  await setupForm.getByLabel("Optional recovery passphrase").fill(KIT_PASSPHRASE);
  await page.getByRole("button", { name: "Set up", exact: true }).click();
  await until("the recovery kit", () => page.locator(".kit-words li").count().then((count) => count === 24));
  const words = await page.locator(".kit-words li").allTextContents();
  assert.equal(words.length, 24);

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: /Save to a file and finish/ }).click();
  const saved = await download;
  assert.equal(saved.suggestedFilename(), "Frostflake recovery kit.txt");
  const kitPath = await saved.path();
  assert.ok(kitPath, "the recovery-kit download has no file");
  const kitText = await readFile(kitPath, "utf8");
  assert.match(kitText, /^Frostflake device group recovery kit\./);
  assert.equal(kitText.trim().split(/\r?\n/).length, 2);
  assert.equal(kitText.trim().split(/\r?\n/)[1], words.join(" "));
  await shot(page, "web-kit-with-passphrase");
  const derivedKey = execFileSync(clientBinary, ["kit-key", kitPath], { encoding: "utf8" }).trim();
  assert.match(derivedKey, /^[0-9a-f]{64}$/);
  console.log("claim: passphrase kit downloaded and its key derived from the words alone");

  try {
    await until("the server device panel", () => page.locator(".server-devices, section[aria-label='Add a server device']").count().then((count) => count > 0));
  } catch (error) {
    console.log("SETTINGS TEXT:", await page.locator(".settings-workspace").innerText().catch(() => "no dialog"));
    throw error;
  }
  await page.getByRole("button", { name: "Add a device", exact: true }).click();
  let joinUrl;
  try {
    joinUrl = await until("the join link", () => page.locator("a.server-join-link").textContent());
  assert.equal(await page.locator("a.server-join-link").getAttribute("href"), joinUrl,
    "the join link is a real link that can be opened on the phone");
  } catch (error) {
    console.log("ADD DEVICE TEXT:", await page.locator(".settings-workspace").innerText().catch(() => "no dialog"));
    throw error;
  }
  const pairing = (await until("the pairing code", () => page.locator(".pairing-code").textContent())).replace(/\s/g, "");
  console.log("add: pairing window open");
  const joinState = join(workspace, "join-state");
  const joinProcess = spawn(clientBinary, ["join", joinUrl, pairing, "Laptop", "--state", joinState], { stdio: ["ignore", "pipe", "pipe"] });
  let joinOut = "";
  joinProcess.stdout.on("data", (chunk) => { joinOut += chunk; });
  try {
    await until("the browser approval prompt", () => page.getByRole("button", { name: "Add Laptop" }).count().then((count) => count === 1), 60_000);

  } catch (error) {
    joinProcess.kill();
    console.log("JOIN OUTPUT:", joinOut);
    console.log("SETTINGS:", await page.locator(".settings-workspace").innerText().catch(() => "none"));
    throw error;
  }
  await page.getByRole("button", { name: "Add Laptop" }).click();
  await page.waitForTimeout(3000);
  const readsAfterApproval = deviceReads;
  await page.waitForTimeout(3000);
  assert.ok(deviceReads - readsAfterApproval <= 3,
    `the device list was read ${deviceReads - readsAfterApproval} times in 3 s after the approval (a render loop)`);
  assert.ok(readsAfterApproval <= 10, `the device list was read ${readsAfterApproval} times by the approval`);
  const names = await page.locator(".server-devices .device-name").allTextContents();
  assert.ok(names.includes("Laptop"), `device list after approval: ${JSON.stringify(names)}`);
  if (joinProcess.exitCode !== null) {
    assert.equal(joinProcess.exitCode, 0, `native join exited ${joinProcess.exitCode}; output: ${joinOut}`);
  } else {
    await new Promise((done, fail) => {
      const timer = setTimeout(() => { joinProcess.kill(); fail(new Error(`native join did not exit; output: ${joinOut}`)); }, 20_000);
      joinProcess.once("exit", (code) => { clearTimeout(timer); code === 0 ? done() : fail(new Error(`native join exited ${code}; output: ${joinOut}`)); });
      joinProcess.once("error", (error) => { clearTimeout(timer); fail(error); });
    });
  }
  const fields = Object.fromEntries(joinOut.trim().split(/\r?\n/).map((line) => line.split("=")));
  assert.ok(fields.server && fields.vault_id && fields.token && fields.key, `native join output: ${joinOut}`);
  joined = fields;
  console.log("join: native client has credentials");
  const tokenFile = join(joinState, "token");
  const keyFile = join(joinState, "key");
  assert.ok(fields.device_id, `native join output lacks device_id: ${joinOut}`);
  const laptop = join(workspace, "laptop");
  await mkdir(join(laptop, "Inbox"), { recursive: true });
  await mkdir(join(laptop, "Attachments"), { recursive: true });
  await writeFile(join(laptop, "Inbox", "BOM note.md"), bom);
  await writeFile(join(laptop, "Attachments", "map.png"), attachment);
  await writeFile(join(laptop, "From laptop.md"), "\uFEFF# From laptop\r\n\r\nNative bytes.\r\n");
  const nativeState = joinState;
  console.log("sync: first native round");
  console.log("sync: native output", nativeSync(laptop, nativeState, serverUrl, fields.vault_id, tokenFile, keyFile, fields.device_id));
  console.log("sync: first native round done");
  await page.waitForTimeout(2000);
  console.log("sync: second native output", nativeSync(laptop, nativeState, serverUrl, fields.vault_id, tokenFile, keyFile, fields.device_id));
  console.log("check: browser BOM on laptop");
  await until("the browser's BOM bytes on the laptop", async () => {
    const bytes = await readFile(join(laptop, "Inbox", "BOM note.md"));
    return bytes.equals(Buffer.from(bom));
  }, 60_000);
  console.log("check: browser attachment on laptop");
  await until("the browser attachment on the laptop", async () => {
    const bytes = await readFile(join(laptop, "Attachments", "map.png"));
    return bytes.equals(Buffer.from(attachment));
  }, 60_000);
  assertBytes(await browserBytes(page, "Inbox/BOM note.md"), Buffer.from(bom), "the BOM note in the browser");
  assertBytes(await browserBytes(page, "Attachments/map.png"), attachment, "the attachment in the browser");

  // The browser is a rotation recipient: settle its sync, let the native
  // laptop rotate the vault key, then read both the old and new notes and
  // write a note that must be sealed under the new canonical epoch.
  await waitIdle(page);
  const rotated = execFileSync(clientBinary, ["rotate", "--state", nativeState,
    "--server", serverUrl, "--vault-id", fields.vault_id, "--token-file", tokenFile,
    "--key-file", keyFile, "--device-id", fields.device_id], { encoding: "utf8" }).trim();
  const rotation = JSON.parse(rotated);
  assert.equal(rotation.done, true, `rotation did not finish: ${rotated}`);
  console.log("rotate: native laptop moved the heads to", rotation.epoch);
  nativeSync(laptop, nativeState, serverUrl, fields.vault_id, tokenFile, keyFile, fields.device_id);
  await page.reload();
  await until("the reloaded web app after rotation", () => page.evaluate(() => Boolean(window.pkmSpike)));
  await until("the reloaded sync engine after rotation", () => page.evaluate(() => Boolean(window.pkmSpike.sync)), 30_000);

  // The old note was present before the rotation and must survive; the
  // browser pulls the re-encrypted head without losing its exact bytes.
  assertBytes(await browserBytes(page, "Inbox/BOM note.md"), Buffer.from(bom),
    "the pre-rotation note in the browser after rotation");
  await waitIdle(page);
  assertBytes(await browserBytes(page, "Attachments/map.png"), attachment,
    "the pre-rotation attachment in the browser after rotation");

  await page.evaluate(async () => {
    const { store, sync } = window.pkmSpike;
    const path = "From laptop.md";
    const note = await store.read(path);
    const source = new TextDecoder("utf-8", { ignoreBOM: true }).decode(note.bytes);
    const start = new TextEncoder().encode(source).length;
    const result = await store.edit({
      path, expectedRevision: note.revision,
      patches: [{ startByte: start, endByte: start, replacement: "Browser after rotation.\n" }],
    });
    if (!result.ok) throw new Error(JSON.stringify(result));
    sync.notifyWrite();
  });
  await waitIdle(page);
  nativeSync(laptop, nativeState, serverUrl, fields.vault_id, tokenFile, keyFile, fields.device_id);
  const afterRotation = await readFile(join(laptop, "From laptop.md"));
  assert.ok(afterRotation.toString().includes("Browser after rotation."),
    "the browser's post-rotation write did not reach the native vault");
  console.log("rotate: browser read old and new bytes and wrote under the new epoch");

  console.log("reload: before"); await page.reload();
  await until("the reloaded web app", () => page.evaluate(() => Boolean(window.pkmSpike)));
  await until("the reloaded sync engine", () => page.evaluate(() => Boolean(window.pkmSpike.sync)), 30_000);
  await until("the native note in the reloaded browser", async () => {
    const bytes = await browserBytes(page, "From laptop.md");
    return bytes !== null && bytes.equals(await readFile(join(laptop, "From laptop.md")));
  }, 60_000);
  await openSync(page);
  await page.getByRole("button", { name: "Self-hosted", exact: true }).click();
  await until("the saved server panel after reload", () => page.locator(".server-devices").count().then((count) => count > 0));
  const laptopRow = page.locator(".server-devices li").filter({ hasText: "Laptop" });
  await laptopRow.getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("button", { name: "Remove device", exact: true }).click();
  await until("the removed laptop row", () => page.locator(".server-devices .device-name").filter({ hasText: "Laptop" }).count().then((count) => count === 0));
  console.log("remove: done"); const refused = spawnSync(clientBinary, [laptop, "--state", nativeState, "--server", serverUrl,
    "--vault-id", fields.vault_id, "--token-file", tokenFile, "--key-file", keyFile, "--device", "Laptop"],
  { encoding: "utf8" });
  assert.notEqual(refused.status, 0, "the removed native client still synced");

  // The recovery kit is one phrase; a single common word ("one", "ten",
  // "switch", "shadow") also appears in ordinary settings and page text. Scan
  // for the whole phrase, every run of three consecutive words, and the
  // high-entropy values. The triples are long enough not to match prose.
  const kitWords = words.map((word) => word.trim());
  const phrase = kitWords.join(" ");
  const triples = kitWords.slice(0, -2).map((_, index) => kitWords.slice(index, index + 3).join(" "));
  const needles = [phrase, ...triples, derivedKey, KIT_PASSPHRASE, fields.token, fields.key, server.code];
  const storageHits = await scanStorage(page, needles);
  assert.deepEqual(storageHits, [], `plaintext secrets found: ${storageHits.join(", ")}`);
  const dom = await page.evaluate(() => document.body.innerText);
  for (const needle of needles) assert.ok(!dom.includes(needle), `plaintext secret in the DOM: ${needle}`);
  for (const error of consoleErrors) for (const needle of needles) assert.ok(!error.includes(needle), `plaintext secret in the console: ${needle}`);

  // A saved configuration whose wrapped key cannot be opened must be reported,
  // not leave the app with no sync and no message. This is deterministic: the
  // corrupted ciphertext always fails to decrypt.
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("rust-pkm-server-secrets", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const transaction = db.transaction("secrets", "readwrite");
      const store = transaction.objectStore("secrets");
      const record = await new Promise((resolve, reject) => {
        const request = store.get("vault-:key");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      if (!record) throw new Error("the wrapped key is missing");
      record.ciphertext = crypto.getRandomValues(new Uint8Array(record.ciphertext.length));
      await new Promise((resolve, reject) => {
        const request = store.put(record);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      });
      await new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      db.close();
    }
  });
  await page.reload();
  await until("the web app after the damaged key", () => page.evaluate(() => Boolean(window.pkmSpike)));
  await openSync(page);
  await until("the sync start problem in Settings", () => page.locator(".sync-start-problem").count().then((count) => count === 1), 15_000);
  console.log("reload: a damaged saved key is reported, not silent");

  // Restore: fresh browser vaults open the SAME vault on the same server with
  // the words alone and with the passphrase alone, and read the notes from
  // before the key change too. No setup code is asked for. The wrong
  // passphrase is refused and nothing is said about which part was wrong.
  const vaultFile = "Inbox/BOM note.md";
  const restore = async (name, words, passphrase) => {
    const fresh = await playwright.chromium.launchPersistentContext(join(workspace, `profile-${name}`));
    try {
      await restoreIn(await fresh.newPage(), name, words, passphrase);
    } finally {
      await fresh.close();
    }
  };
  const restoreIn = async (restorePage, name, words, passphrase) => {
    await restorePage.goto(`${server.origin}/?store=opfs-restore`);
    await until("the web app on the restore page", () => restorePage.evaluate(() => Boolean(window.pkmSpike)));
    await openSync(restorePage);
    await restorePage.getByRole("button", { name: "Self-hosted", exact: true }).click();
    await restorePage.getByRole("button", { name: "Restore from recovery kit" }).click();
    const restoreForm = restorePage.locator("form[aria-label='Restore from recovery kit']");
    await restoreForm.getByLabel("Name this device").fill(name);
    await restoreForm.getByLabel("Sync server address").fill(serverUrl);
    const submit = restoreForm.getByRole("button", { name: "Restore this vault" });
    assert.equal(await submit.isEnabled(), false, "the words or the passphrase are needed");
    if (passphrase) {
      await restoreForm.getByLabel("Or your recovery passphrase").fill("a wrong synthetic passphrase");
      await submit.click();
      await restoreForm.getByRole("alert").filter({ hasText: "The words or passphrase do not match." }).waitFor({ timeout: 60_000 });
      await restoreForm.getByLabel("Or your recovery passphrase").fill(passphrase);
    }
    if (words) await restoreForm.getByLabel("Recovery words").fill(words);
    await submit.click();
    await until("the restored server panel", () =>
      restorePage.locator(".server-devices").count().then((count) => count > 0), 60_000);
    await until("the vault's notes in the restored browser", async () => {
      const bytes = await browserBytes(restorePage, vaultFile);
      return bytes !== null && bytes.equals(Buffer.from(bom));
    }, 60_000);
    // Last written after the key had changed.
    await until("the laptop's note in the restored browser", async () => {
      const bytes = await browserBytes(restorePage, "From laptop.md");
      return bytes !== null && bytes.equals(await readFile(join(laptop, "From laptop.md")));
    }, 60_000);
    await shot(restorePage, `web-restore-${name}`);
    await restorePage.reload();
    await until("the restored browser after a reload", () => restorePage.evaluate(() => Boolean(window.pkmSpike?.sync)), 30_000);
    const hits = await scanStorage(restorePage, [phrase, KIT_PASSPHRASE]);
    assert.deepEqual(hits, [], `restore leaked secrets: ${hits.join(", ")}`);
  };
  await restore("by-words", phrase, "");
  await restore("by-passphrase", "", KIT_PASSPHRASE);
  console.log("restore: the words alone and the passphrase alone each opened the same vault with its notes");

  console.log("Web server setup passed: browser claim through the kit download, native join, exact bytes both ways, reload, Remove, no plaintext secrets.");
} finally {
  await browser.close();
  server.sync.stop();
  server.web.close();
  await rm(workspace, { recursive: true, force: true });
}
