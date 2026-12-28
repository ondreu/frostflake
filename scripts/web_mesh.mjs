#!/usr/bin/env node
// Sync between devices in the browser: real browsers, a real relay on this
// machine and a native device (`pair_probe`, the calls the desktop app
// makes), on synthetic vaults.
//
//   cargo build --locked -p pkm-relay --example local_relay -p pkm-mesh-iroh --example pair_probe
//   npm --prefix apps/web ci && npm --prefix apps/web run build
//   node scripts/web_mesh.mjs target/debug [--only desktop,browsers,common] [--store indexeddb] [--shots DIR]
//
// The parts run side by side:
//   desktop   one browser and the native device: joining by QR code through a
//             (made-up) camera, edits on both sides, offline and back, the
//             tab closed, two tabs, a relay link that does not work, a device
//             that is removed
//   browsers  two browsers with the native device gone: edits, a connection
//             cut in the middle of a large file, browser data cleared, the
//             notebook deleted, a browser that is removed
//   common    a typed code on the relay every app knows, into a vault that
//             has notes; without that relay the app asks for the link
//
// Nothing that is secret may reach the page's console, its addresses, its
// text or its plain storage.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { connect, createServer as createTcp } from "node:net";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options, positionals } = parseArgs({ allowPositionals: true, options: {
  only: { type: "string", default: "desktop,browsers,common,full,cut,emptied" }, store: { type: "string", default: "opfs" }, shots: { type: "string" },
  browser: { type: "string", default: "chromium" },
} });
const { chromium } = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const examples = join(resolve(positionals[0] ?? "target/debug"), "examples");
const dist = join(root, "apps/web/dist");
const work = await mkdtemp(join(tmpdir(), "pkm-web-mesh-"));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const begun = Date.now();
const say = (part, text) => console.log(`${((Date.now() - begun) / 1000).toFixed(1).padStart(6)} s  ${part}: ${text}`);
const running = [];
const closing = [];

async function until(what, check, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  for (let last; ;) {
    try {
      const value = await check();
      if (value) return value;
      last = value;
    } catch (error) { last = error; }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what} (${last instanceof Error ? last.message : JSON.stringify(last)})`);
    await sleep(100);
  }
}

function start(program, args, env = {}) {
  const child = spawn(join(examples, program), args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
  child.said = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { child.said += data; });
  running.push(child);
  return child;
}

const text = (path) => readFile(path, "utf8");
const present = (path) => stat(path).then(() => true, () => false);

async function serveDist() {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
  const server = createServer(async (request, response) => {
    const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
    if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) return response.writeHead(404).end();
    response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
    // The project's relay is the one on this machine. Not by a rule for the
    // browser's names: one with a proxy would still find the real relay.
    if (/mesh-worker-[^/]*\.js$/.test(path)) response.write(`{
      const here = (url) => String(url).replace("//relay.frostflake.dev/", "//${known.host}/");
      self.WebSocket = class extends self.WebSocket { constructor(url, protocols) { super(here(url), protocols); } };
      // A browser without space, while the page says so; "stuck": nor can files be removed.
      let full = "";
      // Held on both ends, or it is collected as garbage before it says anything.
      self.fullness = new BroadcastChannel("web-mesh-full");
      self.fullness.onmessage = ({ data }) => { full = data; };
      const { write } = FileSystemWritableFileStream.prototype;
      FileSystemWritableFileStream.prototype.write = function (...args) {
        return full ? Promise.reject(new DOMException("There is not enough space.", "QuotaExceededError")) : write.apply(this, args);
      };
      const { removeEntry } = FileSystemDirectoryHandle.prototype;
      FileSystemDirectoryHandle.prototype.removeEntry = function (...args) {
        return full === "stuck" ? Promise.reject(new DOMException("Not now.", "NoModificationAllowedError")) : removeEntry.apply(this, args);
      };
      const { postMessage } = self;
      self.postMessage = (message, ...rest) => {
        if (message?.kept) console.log("web-mesh: kept");
        postMessage.call(self, message, ...rest);
      };
      const { fetch } = self;
      self.fetch = (what, init) => what instanceof Request ? fetch(new Request(here(what.url), what), init) : fetch(here(what), init);
    }\n`);
    createReadStream(path).pipe(response);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  closing.push(() => { server.closeAllConnections(); server.close(); });
  return `http://localhost:${server.address().port}`;
}

/** The way from one browser to the relay, which can be cut. */
async function wire(port) {
  const open = new Set();
  let cut = false;
  const state = { bytes: 0, onBytes: () => {} };
  const server = createTcp((from) => {
    if (cut) return from.destroy();
    const to = connect(port, "127.0.0.1");
    for (const [one, other] of [[from, to], [to, from]]) {
      open.add(one);
      one.on("error", () => {});
      one.on("close", () => { open.delete(one); other.destroy(); });
      one.pipe(other);
    }
    to.on("data", (data) => { state.bytes += data.length; state.onBytes(); });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  closing.push(() => { for (const socket of open) socket.destroy(); server.close(); });
  return Object.assign(state, {
    port: server.address().port,
    cut() { cut = true; for (const socket of open) socket.destroy(); },
    mend() { cut = false; },
  });
}

/** A camera film of one picture: the QR code, as the other screen shows it. */
async function film(squaresFile, path) {
  const [size, squares] = (await text(squaresFile)).split("\n");
  const [width, height, count] = [640, 480, Number(size)];
  const unit = Math.floor(400 / (count + 8));
  const left = Math.floor((width - unit * count) / 2);
  const top = Math.floor((height - unit * count) / 2);
  const grey = Buffer.alloc(width * height, 235);
  for (let y = 0; y < unit * count; y++) for (let x = 0; x < unit * count; x++) {
    if (squares[Math.floor(y / unit) * count + Math.floor(x / unit)] === "1") grey[(top + y) * width + left + x] = 16;
  }
  await writeFile(path, Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F5:1 Ip A1:1 C420\nFRAME\n`), grey, Buffer.alloc(width * height / 2, 128)]));
}

const secrets = new Set();
const heard = [];
const browsers = [];

/** One browser profile, with its own way to the relay. */
async function openBrowser(name, { camera, viewport, relay = own } = {}) {
  const line = await wire(relay.port);
  const browser = await chromium.launch({
    ...(process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {}),
    args: ["--ignore-certificate-errors",
      `--host-resolver-rules=MAP ${relay.host} 127.0.0.1:${line.port}`,
      ...(camera ? ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${camera}`] : [])],
  });
  closing.push(() => browser.close());
  const context = await browser.newContext({ viewport: viewport ?? { width: 1280, height: 860 }, deviceScaleFactor: options.shots ? 2 : 1, ...(camera ? { permissions: ["camera"] } : {}) });
  if (options.store === "indexeddb") await context.addInitScript(() => { StorageManager.prototype.getDirectory = undefined; });
  const tab = async (path = "/") => {
    const page = await context.newPage();
    page.on("console", (message) => heard.push(`${name} console: ${message.text()} ${message.location().url}`));
    page.on("request", (request) => heard.push(`${name} request: ${request.url()}`));
    page.on("pageerror", (error) => heard.push(`${name} error: ${error.message}`));
    page.on("worker", (worker) => heard.push(`${name} worker: ${worker.url()}`));
    await page.goto(origin + path);
    return page;
  };
  browsers.push({ name, context });
  return { name, line, browser, context, tab };
}

const shot = async (page, name) => {
  if (!options.shots) return;
  await mkdir(options.shots, { recursive: true });
  await sleep(400);
  for (const colorScheme of ["dark", "light"]) {
    await page.emulateMedia({ colorScheme });
    await sleep(150);
    await page.screenshot({ path: join(options.shots, `${name}-${colorScheme}.png`), mask: [page.locator(".pair-input")] });
  }
};

/** From the welcome screen: `start` gives the code, then both agree. */
async function joinAs(page, name, begin, cutOff = false) {
  await page.getByRole("button", { name: "Join a synced notebook" }).click();
  const form = page.getByRole("form", { name: "Join a synced notebook" });
  await form.getByLabel("Name of this device").fill(name);
  await begin(form);
  await page.getByText("Join Garden from Desk?").waitFor({ timeout: 40_000 });
  await shot(page, `confirm-${name.toLowerCase().replaceAll(" ", "-")}`);
  await page.getByRole("radio", { name: /^Mine/ }).check();
  await page.getByRole("button", { name: "Join", exact: true }).click();
  if (cutOff) {
    await page.getByText("This device was added, but the copy was interrupted.").waitFor({ timeout: 90_000 });
    await shot(page, "interrupted");
    await page.getByRole("button", { name: "Open the notebook" }).click();
  }
  await ready(page);
}

const ready = (page) => page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 60_000 });
const read = (page, path) => page.evaluate(async (path) => {
  const bytes = await window.pkmSpike.store.readBytes(path);
  return bytes && new TextDecoder().decode(bytes);
}, path);
const size = (page, path) => page.evaluate(async (path) => (await window.pkmSpike.store.readBytes(path))?.length ?? null, path);
/** Writes the way the app does: checked against the version read, then the other devices are told. */
const write = (page, path, body) => page.evaluate(async ([path, body]) => {
  const { host, store, mesh } = window.pkmSpike;
  const note = await host.readNote(path).catch(() => null);
  if (note) {
    const whole = { startByte: 0, endByte: new TextEncoder().encode(note.source).length, replacement: body };
    await host.editNote({ path, revision: note.revision, patches: [whole] }).catch((error) => { throw new Error(JSON.stringify(error)); });
  } else {
    await store.writeIf(path, new TextEncoder().encode(body), null);
    mesh?.notifyWrite();
  }
}, [path, body]);
/** Settings → Sync → Mesh sync, through the state in the corner. */
const settings = async (page) => {
  await page.locator(".sync-state").click();
  await glance(page).waitFor();
  await page.getByRole("button", { name: "Mesh sync", exact: true }).click();
  await page.locator(".device-list li").first().waitFor();
};
const glance = (page) => page.locator(".sync-glance h3");

async function desk(dir, env) {
  await mkdir(dir, { recursive: true });
  const child = start("pair_probe", ["member", dir, "600"], env ?? { PKM_TEST_RELAY: join(own.folder, "link"), PKM_TEST_RELAY_CA: join(own.folder, "ca.der") });
  const vault = join(dir, "vault");
  const shown = async (which = "") => {
    await until("the code of the native device", () => present(join(dir, `code${which}`)), 60_000);
    const [code, invite] = [await text(join(dir, `code${which}`)), await text(join(dir, `invite${which}`))];
    secrets.add(code).add(invite);
    return { code, invite, qr: join(dir, `qr${which}`) };
  };
  return { child, vault, shown, read: (path) => text(join(vault, path)).catch(() => null),
    write: async (path, body) => { await mkdir(dirname(join(vault, path)), { recursive: true }); await writeFile(join(vault, path), body); } };
}

const both = (what, one, other, expected, ms) => until(what, async () => {
  const [a, b] = await Promise.all([one(), other()]);
  if (a !== expected || b !== expected) throw new Error(JSON.stringify([a, b]).slice(0, 300));
  return true;
}, ms);

const parts = {
  async desktop(part) {
    const native = await desk(join(work, "desk-a"));
    const { qr } = await native.shown();
    await film(qr, join(work, "qr.y4m"));
    const web = await openBrowser("A", { camera: join(work, "qr.y4m") });
    let page = await web.tab();
    await joinAs(page, "Laptop browser", async (form) => {
      assert.match(await form.textContent(), /Both must be on at the same time.*only while Frostflake is open in a tab/s);
      await shot(page, "join");
      await form.getByRole("button", { name: "Scan the code" }).click();
    });
    assert.equal(await read(page, "Note.md"), "from the desk\n", "the notes are there when the notebook opens");
    say(part, "joined by QR code; the notes are there");

    // Edits on both sides, typed into the note here.
    await write(page, "Browser.md", "made in the browser\n");
    await native.write("Desk.md", "made on the desk\n");
    await until("the browser's note", async () => await native.read("Browser.md") === "made in the browser\n");
    await until("the desk's note", async () => await read(page, "Desk.md") === "made on the desk\n");
    const lines = (a, b) => `# Plan\n\nfirst ${a}\n\nmiddle\n\nlast ${b}\n`;
    await write(page, "Plan.md", lines("one", "one"));
    await until("the plan", async () => await native.read("Plan.md") === lines("one", "one"));
    await Promise.all([write(page, "Plan.md", lines("browser", "one")), native.write("Plan.md", lines("one", "desk"))]);
    await both("edits of two places in one note", () => native.read("Plan.md"), () => read(page, "Plan.md"), lines("browser", "desk"));
    say(part, "edits on both sides arrive and merge");

    // An open note changes under the reader, and typing goes out.
    await page.getByRole("treeitem", { name: "Desk" }).or(page.getByRole("button", { name: "Desk", exact: true })).first().click();
    await page.locator(".ProseMirror, .cm-content").getByText("made on the desk").waitFor();
    await native.write("Desk.md", "made on the desk, twice\n");
    await page.locator(".ProseMirror, .cm-content").getByText("made on the desk, twice").waitFor();
    await page.locator(".ProseMirror, .cm-content").getByText("made on the desk, twice").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" and typed here");
    await until("the typed words", async () => (await native.read("Desk.md"))?.startsWith("made on the desk, twice and typed here"));
    say(part, "an open note follows the other device, and typing reaches it");

    // Offline and back, with edits on both sides.
    web.line.cut();
    await write(page, "Browser.md", "made in the browser, offline\n");
    await native.write("Plan.md", lines("browser", "desk while the browser was offline"));
    await settings(page);
    await until("the relay to be missed", async () => await glance(page).textContent() === "The relay cannot be reached", 60_000);
    assert.equal(await page.locator(".sync-state").textContent(), "Relay not reached", "not green while nothing syncs");
    await shot(page, "offline");
    await sleep(6000);
    assert.equal(await native.read("Browser.md"), "made in the browser\n");
    web.line.mend();
    await page.evaluate(() => dispatchEvent(new Event("online")));
    await until("the offline edit", async () => await native.read("Browser.md") === "made in the browser, offline\n", 60_000);
    await until("the edit missed offline", async () => await read(page, "Plan.md") === lines("browser", "desk while the browser was offline"));
    await until("the state after that", async () => await glance(page).textContent() === "Synced with your devices", 60_000);
    assert.match(await page.locator(".sync-glance").textContent(), /only while this tab and another device/);
    await shot(page, "synced");
    say(part, "offline and back: both edits arrive");

    // A relay that does not work changes nothing.
    await page.getByRole("button", { name: "Change link" }).click();
    await page.getByLabel("Relay link").fill(`https://127.0.0.1:1/#token=${"ab".repeat(32)}`);
    await page.getByRole("button", { name: "Test and turn on" }).click();
    await page.getByText("No relay answered at 127.0.0.1:1.").waitFor({ timeout: 30_000 });
    const refused = link.replace(/token=.*/, `token=${"ab".repeat(32)}`);
    await page.getByLabel("Relay link").fill(refused);
    await page.getByRole("button", { name: "Test and turn on" }).click();
    await page.getByText("The relay answered but did not accept the link.").waitFor({ timeout: 30_000 });
    await page.getByLabel("Relay link").fill(link);
    await page.getByRole("button", { name: "Test and turn on" }).click();
    await page.getByText(`Connected to ${own.host}`).waitFor({ timeout: 30_000 });
    say(part, "a relay is kept only when it takes this browser");

    // Two tabs are one device: the second asks the first, and takes over.
    const second = await web.tab(new URL(page.url()).search);
    await ready(second);
    await write(second, "Second tab.md", "from the second tab\n");
    await until("the second tab's note", async () => await native.read("Second tab.md") === "from the second tab\n");
    assert.equal(page.workers().filter((worker) => worker.url().includes("mesh-worker")).length, 1);
    assert.equal(second.workers().filter((worker) => worker.url().includes("mesh-worker")).length, 0, "one tab runs the device");
    await Promise.all([write(page, "One.md", "one\n"), write(second, "Two.md", "two\n")]);
    await until("both tabs' notes", async () => await native.read("One.md") === "one\n" && await native.read("Two.md") === "two\n");
    await settings(second);
    assert.equal(await second.locator(".device-list li").count(), 2, "one browser is one device");
    await page.close();
    await write(second, "Two.md", "two, alone\n");
    await until("the other tab to take over", async () => await native.read("Two.md") === "two, alone\n");
    assert.equal(second.workers().filter((worker) => worker.url().includes("mesh-worker")).length, 1);
    say(part, "two tabs are one device, and the second takes over");

    // Closed: nothing arrives; opened again: all of it, deletions too.
    const address = new URL(second.url()).search;
    await second.close();
    await native.write("Plan.md", lines("browser", "desk while the tab was closed"));
    await rm(join(native.vault, "One.md"));
    await sleep(6000);
    page = await web.tab(address);
    await ready(page);
    await until("what happened while the tab was closed", async () =>
      await read(page, "Plan.md") === lines("browser", "desk while the tab was closed") && await read(page, "One.md") === null);
    assert.equal(await native.read("Two.md"), "two, alone\n");
    say(part, "a closed tab catches up");

    // The browser removes the other device: neither hears of the other again.
    await settings(page);
    await page.getByRole("button", { name: "Remove Desk" }).click();
    await page.getByRole("button", { name: "Remove device" }).click();
    await page.locator(".device-list li[data-status=removed]").waitFor();
    await sleep(1000);
    await native.write("After.md", "after the removal\n");
    await write(page, "Mine.md", "only here\n");
    await sleep(12_000);
    assert.equal(await read(page, "After.md"), null, "a removed device brings nothing");
    assert.equal(await native.read("Mine.md"), null, "and gets nothing");
    assert.equal(await native.read("Browser.md"), "made in the browser, offline\n", "it keeps what it has");
    say(part, "a removed device is cut off and keeps its notes");
    await secretsOf(page, web);
  },

  async browsers(part) {
    const native = await desk(join(work, "desk-b"));
    const [a, b] = await Promise.all([openBrowser("B1"), openBrowser("B2", { viewport: { width: 390, height: 844 } })]);
    const withLink = (which) => async (form) => {
      const { code } = await native.shown(which);
      await form.locator(".pair-input").fill(code);
      await form.getByRole("button", { name: "Continue" }).click();
      await form.getByText("that device does not use the Frostflake relay").waitFor();
      await shot(form.page(), `needs-relay-${which || 1}`);
      await form.getByLabel("Relay link").fill(link);
      await form.getByRole("button", { name: "Continue" }).click();
    };
    const one = await a.tab();
    await joinAs(one, "First browser", withLink(""));
    // The second loses the connection in the middle of its first copy.
    await native.write("Attachments/big.bin", Buffer.alloc(5 * 1024 * 1024, "synthetic "));
    const other = await b.tab();
    const start = b.line.bytes;
    b.line.onBytes = () => { if (b.line.bytes - start > 1024 * 1024) { b.line.onBytes = () => {}; b.line.cut(); } };
    await joinAs(other, "Second browser", withLink("2"), true);
    assert.equal(await size(other, "Attachments/big.bin"), null, "no half file");
    b.line.mend();
    await other.evaluate(() => dispatchEvent(new Event("online")));
    await until("the rest of the first copy", async () => await size(other, "Attachments/big.bin") === 5 * 1024 * 1024 && await read(other, "Note.md") === "from the desk\n", 60_000);
    assert.equal(await native.read("Note.md"), "from the desk\n");
    say(part, "two browsers joined with the code and the relay's link, one cut off in its first copy");
    await write(one, "Before.md", "with all three\n");
    await both("a note with all three", () => read(other, "Before.md"), () => native.read("Before.md"), "with all three\n");
    // Nobody but the browsers from here on.
    native.child.kill("SIGKILL");
    await write(one, "First.md", "from the first\n");
    await write(other, "Second.md", "from the second\n");
    await until("notes between browsers", async () => await read(other, "First.md") === "from the first\n" && await read(one, "Second.md") === "from the second\n", 60_000);
    say(part, "the two browsers sync without any other device");

    // The same words changed in both: neither is lost.
    b.line.cut();
    await write(one, "First.md", "from the first, again\n");
    await write(other, "First.md", "from the second, meanwhile\n");
    b.line.mend();
    await other.evaluate(() => dispatchEvent(new Event("online")));
    const conflicts = (page) => page.evaluate(() => window.pkmSpike.host.listPendingConflicts());
    const [conflict] = await until("the conflict in both browsers", async () => {
      const [here, there] = await Promise.all([conflicts(one), conflicts(other)]);
      return here.length === 1 && there.length === 1 && here;
    }, 60_000);
    assert.deepEqual([conflict.shown, conflict.other].sort(), ["from the first, again\n", "from the second, meanwhile\n"]);
    await one.evaluate(([path]) => window.pkmSpike.host.resolvePendingConflict(path, "keep_other"), [conflict.path]);
    await both("the answer in both", () => read(one, "First.md"), () => read(other, "First.md"), conflict.other, 60_000);
    assert.deepEqual(await conflicts(other), []);
    const versions = await other.evaluate(() => window.pkmSpike.host.listNoteVersions("First.md"));
    assert.ok(versions.length >= 3, "the versions are kept");
    const kept = await other.evaluate(async (all) => Promise.all(all.map(async ({ revision }) => (await window.pkmSpike.host.readNoteVersion("First.md", revision)).source)), versions);
    assert.ok(kept.includes(conflict.shown), "also the one that was not chosen");
    say(part, "a conflict is shown in both, answered once, and both versions are kept");

    // The connection goes in the middle of a large file, on both ends.
    const large = 6 * 1024 * 1024;
    const from = b.line.bytes;
    const inTheMiddle = new Promise((done) => { b.line.onBytes = () => { if (b.line.bytes - from > 2 * 1024 * 1024) { b.line.cut(); done(); } }; });
    await one.evaluate(async (length) => {
      const bytes = new Uint8Array(length);
      for (let at = 0; at < length; at += 65536) crypto.getRandomValues(bytes.subarray(at, Math.min(length, at + 65536)));
      const { store, mesh } = window.pkmSpike;
      await store.writeIf("Attachments/film.bin", bytes, null);
      mesh.notifyWrite();
    }, large);
    await inTheMiddle;
    b.line.onBytes = () => {};
    await sleep(1500);
    assert.equal(await size(other, "Attachments/film.bin"), null, "no half file");
    assert.equal(await size(one, "Attachments/film.bin"), large);
    b.line.mend();
    await other.evaluate(() => dispatchEvent(new Event("online")));
    await until("the large file", async () => await size(other, "Attachments/film.bin") === large, 60_000);
    assert.equal(await read(other, "First.md"), conflict.other);
    say(part, "a connection cut in the middle of a file changes nothing and goes on later");
    await settings(other);
    await until("the state on a phone", async () => /Synced with/.test(await glance(other).textContent()));
    await shot(other, "phone-settings");
    await secretsOf(other, b);

    // The browser's data is cleared while the notebook is open.
    const everything = await names(other);
    const devtools = await a.context.newCDPSession(one);
    await devtools.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
    await sleep(8000);
    await other.evaluate(() => dispatchEvent(new Event("online")));
    await sleep(8000);
    assert.deepEqual(await names(other), everything, "nothing is deleted where data was not cleared");
    assert.equal(await read(other, "First.md"), conflict.other);
    await one.goto(origin);
    await one.getByRole("button", { name: "Join a synced notebook" }).waitFor();
    say(part, "clearing one browser's data deletes nothing on the other");
  },

  async common(part) {
    const native = await desk(join(work, "desk-c"), { PKM_TEST_COMMON_RELAY: join(known.folder, "link"), PKM_TEST_RELAY_CA: join(known.folder, "ca.der") });
    const { code } = await native.shown();
    const web = await openBrowser("C", { relay: known });
    const page = await web.tab();
    // A notebook with notes joins: they are shared, and the other's come.
    await newNotebook(page, "Mine");
    const earlier = await web.tab(new URL(page.url()).search);
    await ready(earlier);
    await write(page, "Here before.md", "here before\n");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Sync" }).click();
    await page.getByRole("button", { name: "Mesh sync", exact: true }).click();
    await page.getByRole("button", { name: "Join a synced notebook" }).click();
    const form = page.getByRole("form", { name: "Join a synced notebook" });
    await form.locator(".pair-input").fill("AAA-AAA-AAA");
    await form.getByRole("button", { name: "Continue" }).click();
    await form.getByRole("alert").waitFor();
    await form.locator(".pair-input").fill(code);
    await form.getByLabel("Name of this device").fill("Here");
    await form.getByRole("button", { name: "Continue" }).click();
    await page.getByText("Join Garden from Desk?").waitFor({ timeout: 40_000 });
    await page.getByRole("radio", { name: /^Mine/ }).check();
    await page.getByRole("button", { name: "Join", exact: true }).click();
    await until("the settings of the group", async () => /Synced with/.test(await glance(page).textContent()), 60_000);
    await until("notes both ways", async () => await native.read("Here before.md") === "here before\n" && await read(page, "Note.md") === "from the desk\n");
    await page.getByRole("button", { name: "Note", exact: true }).or(page.getByRole("treeitem", { name: "Note" })).first().waitFor({ timeout: 5000 });
    await until("a tab that was open before to hear of it", () => earlier.evaluate(() => Boolean(window.pkmSpike.mesh?.current())));
    say(part, "a notebook with notes joined with a typed code");

    // The tab that syncs loses the vault to the other one, and does not take
    // it back: two that both did would each stop the other for good.
    const owner = () => page.evaluate(async (vault) => {
      const db = await new Promise((done) => { indexedDB.open("rust-pkm-mesh").onsuccess = (event) => done(event.target.result); });
      const record = await new Promise((done) => { db.transaction("devices").objectStore("devices").get(vault).onsuccess = (event) => done(event.target.result); });
      db.close();
      return record.owner;
    }, new URL(page.url()).searchParams.get("vault"));
    const first = await owner();
    await page.evaluate((vault) => navigator.locks.request(`rust-pkm-mesh:${vault}`, { steal: true }, async () => {}), new URL(page.url()).searchParams.get("vault"));
    const second = await until("the other tab to sync", async () => { const now = await owner(); return now !== first && now; });
    for (let n = 0; n < 10; n++) {
      await write(n % 2 ? page : earlier, "Two tabs.md", `line ${n}\n`);
      await sleep(1000);
      assert.equal(await owner(), second, "one tab runs the device");
    }
    await until("the edits of both tabs", async () => await native.read("Two tabs.md") === "line 9\n");
    await earlier.close();
    await until("this tab to sync again", async () => await owner() !== second);
    await write(page, "Two tabs.md", "alone again\n");
    await until("its edit", async () => await native.read("Two tabs.md") === "alone again\n");
    say(part, "a tab that lost the vault to another leaves it alone until that one is closed");

    // What stays behind is said.
    await page.evaluate(() => window.pkmSpike.store.put("Attachments/huge.bin", new Uint8Array(100 * 1024 * 1024 + 1)));
    await page.evaluate(() => window.pkmSpike.mesh.notifyWrite());
    await page.locator(".sync-glance").getByText("1 file is too large to sync and stays on this device").waitFor({ timeout: 20_000 });

    assert.ok(web.line.bytes > 0, "through the relay on this machine");

    // The desk removes the browser, which keeps its notes and says so.
    await writeFile(join(work, "desk-c", "remove"), "Here");
    await until("the browser to learn it", async () => await glance(page).textContent() === "This device was removed", 60_000);
    await shot(page, "removed");
    await write(page, "Late.md", "after the removal\n");
    await native.write("Desk late.md", "after the removal\n");
    await sleep(8000);
    assert.equal(await native.read("Late.md"), null, "a removed browser sends nothing");
    assert.equal(await read(page, "Desk late.md"), null, "and gets nothing");
    assert.equal(await read(page, "Note.md"), "from the desk\n", "it keeps its notes");
    await page.getByRole("button", { name: "Turn off sync in this browser" }).click();
    await page.getByRole("button", { name: "Join a synced notebook" }).waitFor();
    assert.equal(await read(page, "Note.md"), "from the desk\n");
    say(part, "a browser that is removed is cut off, keeps its notes and can turn sync off");

    // It joins again, as a new device.
    await page.getByRole("button", { name: "Join a synced notebook" }).click();
    await form.locator(".pair-input").fill((await native.shown("2")).code);
    await form.getByLabel("Name of this device").fill("Here again");
    await form.getByRole("button", { name: "Continue" }).click();
    await page.getByText("Join Garden from Desk?").waitFor({ timeout: 40_000 });
    await page.getByRole("radio", { name: /^Mine/ }).check();
    await page.getByRole("button", { name: "Join", exact: true }).click();
    await until("the late notes both ways", async () => await native.read("Late.md") === "after the removal\n" && await read(page, "Desk late.md") === "after the removal\n", 60_000);
    say(part, "and it can join again");

    // The notebook is deleted while another tab shows it: only here.
    const before = await native.read("Here before.md");
    const welcome = await web.tab("/?welcome=1");
    await deleteNotebook(welcome, "Mine");
    await sleep(8000);
    assert.equal(await native.read("Here before.md"), before);
    assert.equal(await native.read("Note.md"), "from the desk\n");
    const left = await welcome.evaluate(async () => {
      const db = await new Promise((done, fail) => { const request = indexedDB.open("rust-pkm-mesh"); request.onsuccess = () => done(request.result); request.onerror = fail; });
      const count = (name) => new Promise((done) => { db.transaction(name).objectStore(name).count().onsuccess = (event) => done(event.target.result); });
      return [await count("devices"), await count("log"), await count("parts")];
    });
    assert.deepEqual(left, [0, 0, 0], "the device goes with its notebook");
    say(part, "deleting the notebook in the browser deletes nothing elsewhere");
  },

  /** A notebook with notes joins, and the connection goes as soon as it is a device. */
  async cut(part) {
    const native = await desk(join(work, "desk-x"));
    const web = await openBrowser("X");
    const page = await web.tab();
    let kept = false;
    page.on("console", (message) => { if (message.text() === "web-mesh: kept") { kept = true; web.line.cut(); } });
    await newNotebook(page, "Mine");
    const mine = Array.from({ length: 4 }, (_, n) => [`Mine ${n}.md`, `my own note ${n}\n`]);
    for (const [path, body] of mine) await write(page, path, body);
    // More than the records hold before they are shortened.
    const [films, film] = [6, 6 * 1024 * 1024];
    await page.evaluate(async ([films, film]) => {
      for (let n = 0; n < films; n++) {
        const bytes = new Uint8Array(film);
        for (let at = 0; at < film; at += 65536) crypto.getRandomValues(bytes.subarray(at, at + 65536));
        await window.pkmSpike.store.writeIf(`Films/${n}.bin`, bytes, null);
      }
    }, [films, film]);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Sync" }).click();
    await page.getByRole("button", { name: "Mesh sync", exact: true }).click();
    await page.getByRole("button", { name: "Join a synced notebook" }).click();
    const form = page.getByRole("form", { name: "Join a synced notebook" });
    const { code } = await native.shown();
    await form.locator(".pair-input").fill(code);
    await form.getByRole("button", { name: "Continue" }).click();
    await form.getByLabel("Relay link").fill(link);
    await form.getByRole("button", { name: "Continue" }).click();
    await page.getByText("Join Garden from Desk?").waitFor({ timeout: 40_000 });
    await page.getByRole("radio", { name: /^Mine/ }).check();
    await page.getByRole("button", { name: "Join", exact: true }).click();
    const running = () => page.evaluate(() => Boolean(window.pkmSpike.mesh?.current()));
    const whole = async (when) => { for (const [path, body] of mine) assert.equal(await read(page, path), body, `${path} ${when}`); };
    await until("the device to run", running, 90_000);
    assert.ok(kept, "cut as soon as the device was kept");
    await sleep(3000);
    await whole("without a connection");
    await page.reload();
    await ready(page);
    await until("the device to run again", running);
    await sleep(3000);
    await whole("after a reload without a connection");
    assert.equal(await native.read(mine[0][0]), null, "it was cut before anything was sent");
    web.line.mend();
    await page.evaluate(() => dispatchEvent(new Event("online")));
    await until("the notes of both", async () => await native.read(mine[3][0]) === mine[3][1] && await read(page, "Note.md") === "from the desk\n", 60_000);
    await until("the large files on the desk", async () => {
      const sizes = await Promise.all(Array.from({ length: films }, (_, n) => stat(join(native.vault, `Films/${n}.bin`)).then(({ size }) => size, () => null)));
      if (sizes.some((size) => size !== film)) throw new Error(JSON.stringify(sizes));
      return true;
    }, 90_000);
    await whole("once connected");
    for (const [path, body] of mine) assert.equal(await native.read(path), body);
    await secretsOf(page, web);
    say(part, "a notebook cut off while it joins keeps its notes, and shares them later");
  },

  /** The user deletes every note, the last one too: it stays deleted. */
  async emptied(part) {
    const native = await desk(join(work, "desk-e"));
    const web = await openBrowser("E");
    const page = await web.tab();
    await joinAs(page, "Emptied browser", async (form) => {
      const { code } = await native.shown();
      await form.locator(".pair-input").fill(code);
      await form.getByRole("button", { name: "Continue" }).click();
      await form.getByLabel("Relay link").fill(link);
      await form.getByRole("button", { name: "Continue" }).click();
    });
    await until("the note", async () => await read(page, "Note.md") === "from the desk\n");
    // Past the minute in which a missing file may be a write that was lost.
    await sleep(62_000);
    const round = () => page.evaluate(() => window.pkmSpike.mesh.notifyWrite());
    await round();
    await sleep(2000);
    for (const path of await names(page)) {
      await page.evaluate(async (path) => {
        const { store } = window.pkmSpike;
        const bytes = await store.readBytes(path);
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        await store.removeIf(path, [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join(""));
      }, path);
    }
    assert.deepEqual(await names(page), []);
    await round();
    await until("the desk to follow", async () => await native.read("Note.md") === null);
    await sleep(3000);
    assert.deepEqual(await names(page), [], "nothing comes back");
    await page.reload();
    await ready(page);
    await until("the device to run", () => page.evaluate(() => Boolean(window.pkmSpike.mesh?.current())));
    await sleep(4000);
    assert.equal(await read(page, "Note.md"), null, "nor after a reload");
    assert.equal(await native.read("Note.md"), null);
    await secretsOf(page, web);
    say(part, "a notebook whose last note is deleted stays empty, here and on the desk");
  },

  /** No space for what arrives: nothing is emptied, here or there. */
  async full(part) {
    const native = await desk(join(work, "desk-f"));
    const web = await openBrowser("F");
    const page = await web.tab();
    await joinAs(page, "Full browser", async (form) => {
      const { code } = await native.shown();
      await form.locator(".pair-input").fill(code);
      await form.getByRole("button", { name: "Continue" }).click();
      await form.getByLabel("Relay link").fill(link);
      await form.getByRole("button", { name: "Continue" }).click();
    });
    const space = (state) => page.evaluate((state) => (window.fullness ??= new BroadcastChannel("web-mesh-full")).postMessage(state), state);
    const problem = () => page.evaluate(() => window.pkmSpike.mesh.current().problem);
    await until("the device to run", () => page.evaluate(() => Boolean(window.pkmSpike.mesh?.current())));
    // Which side of a conflict is shown depends on hashes: more than one note.
    const notes = Object.fromEntries(Array.from({ length: 6 }, (_, n) => [`Notes/New ${n}.md`, `the text of ${n}\n`]));
    for (const [state, left] of [["yes", null], ["stuck", 0]]) {
      if (options.store === "indexeddb") break; // It writes a note whole or not at all.
      await space(state);
      for (const [path, body] of Object.entries(notes)) await native.write(path.replace("New", state), body);
      await sleep(3000);
      for (let round = 0; round < 3; round++) {
        await page.evaluate(() => window.pkmSpike.mesh.notifyWrite());
        await sleep(1000);
      }
      for (const [path, body] of Object.entries(notes)) assert.equal(await native.read(path.replace("New", state)), body, "whole on the desk");
      assert.match(await problem() ?? "", /space/);
      // The first that did not fit; the rest wait behind it.
      assert.equal(await size(page, `Notes/${state} 0.md`), left);
      await space("");
      for (const [path, body] of Object.entries(notes)) {
        await page.evaluate(() => window.pkmSpike.mesh.notifyWrite());
        const there = path.replace("New", state);
        await until(`${there} in the browser`, async () => await read(page, there) === body);
      }
      await sleep(3000);
      for (const [path, body] of Object.entries(notes)) assert.equal(await native.read(path.replace("New", state)), body);
      assert.deepEqual(await page.evaluate(() => window.pkmSpike.host.listPendingConflicts()), []);
    }
    await secretsOf(page, web);
    say(part, "a browser without space empties no note, and finishes once there is space");
  },
};

const names = (page) => page.evaluate(async () => (await window.pkmSpike.store.list()).sort());

async function newNotebook(page, name) {
  await page.evaluate(async (name) => {
    const id = [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    localStorage.setItem("rust-pkm.vaults", JSON.stringify([{ id, name, kind: "app", writable: true, last_opened: 1, location: `notes-${id}`,
      store: typeof navigator.storage.getDirectory === "function" ? "opfs" : "indexeddb" }]));
    location.assign(`?vault=${id}`);
  }, name);
  await ready(page);
}

async function deleteNotebook(page, name) {
  await page.getByRole("button", { name: `More for ${name}` }).click();
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  await page.locator(".welcome-confirm .danger").click();
  await until("the notebook to leave the list", () => page.evaluate(() => !(JSON.parse(localStorage.getItem("rust-pkm.vaults") ?? "[]").length)));
}

/** What a look over the shoulder, at the console or at the plain storage finds. */
async function secretsOf(page, { name }) {
  heard.push(`${name} text: ${await page.evaluate(() => document.documentElement.outerHTML)}`);
  heard.push(`${name} storage: ${await page.evaluate(async () => {
    const found = [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })];
    const show = (value) => value instanceof Uint8Array ? new TextDecoder("latin1").decode(value) : value instanceof CryptoKey ? `key ${value.extractable}` : JSON.stringify(value);
    for (const { name } of await indexedDB.databases()) {
      if (!/mesh|secret/.test(name)) continue;
      const db = await new Promise((done) => { indexedDB.open(name).onsuccess = (event) => done(event.target.result); });
      for (const store of db.objectStoreNames) {
        const all = await new Promise((done) => { db.transaction(store).objectStore(store).getAll().onsuccess = (event) => done(event.target.result); });
        for (const record of all) for (const value of record instanceof Uint8Array || typeof record !== "object" ? [record] : Object.values(record)) found.push(show(value));
      }
      db.close();
    }
    return found.join("\n");
  })}`);
}

let origin, link, own, known;
try {
  const relay = async (folder, ...open) => {
    await mkdir(folder);
    start("local_relay", [folder, ...open]);
    await until("the relay", () => present(join(folder, "link")));
    const link = (await text(join(folder, "link"))).trim();
    await writeFile(join(folder, "ca.der"), new X509Certificate(await readFile(join(folder, "ca.pem"))).raw);
    return { folder, link, host: new URL(link).host, port: Number(new URL(link).port) };
  };
  [own, known] = await Promise.all([relay(join(work, "own")), relay(join(work, "known"), "open")]);
  link = own.link;
  secrets.add(link).add(link.split("token=")[1]);
  origin = await serveDist();
  const results = await Promise.allSettled(options.only.split(",").map((part) => parts[part](part)));
  const failed = results.filter(({ status }) => status === "rejected");
  for (const { reason } of failed) console.error(reason);
  if (failed.length) {
    for (const { name, context } of browsers) for (const [index, page] of context.pages().entries()) {
      const path = join(options.shots ?? tmpdir(), `failed-${name}-${index}.png`);
      await page.screenshot({ path }).catch(() => {});
      console.error(path, (await page.locator("body").innerText().catch(() => "")).slice(0, 600));
    }
    for (const child of running) console.error(child.said.replaceAll(link, "LINK").slice(-1500));
    console.error(heard.filter((line) => /console:|error:/.test(line)).slice(-30).join("\n"));
  }
  for (const secret of secrets) {
    const line = heard.find((entry) => entry.includes(secret));
    assert.ok(!line, `a secret was seen: ${line?.slice(0, 40)}`);
  }
  assert.ok(heard.some((entry) => entry.includes(" storage: ")) || failed.length || options.only === "common");
  const outside = heard.find((entry) => / request: /.test(entry) && !/ request: (blob:|data:)?https?:\/\/(localhost|127\.0\.0\.1):/.test(entry) && !/ request: (blob|data):/.test(entry));
  assert.ok(!outside, `a request left this machine: ${outside}`);
  assert.ok(!heard.some((entry) => entry.includes("key true")), "stored keys cannot be taken out");
  if (failed.length) process.exitCode = 1;
  else say("all", `passed (${options.only}, ${options.store})`);
} finally {
  for (const close of closing.reverse()) await Promise.resolve(close()).catch(() => {});
  for (const child of running) child.kill("SIGKILL");
  await rm(work, { recursive: true, force: true, maxRetries: 5 });
}
