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
//   start     a group made in a browser: the recovery kit, and new devices in
//             both directions, with the relay gone for a while and the tab
//             that shows the code closed
//   scan      the browser reads a new device's QR code with its camera
//   ways      a vault that changes between its sync server and the devices
//             and is turned off, in two tabs, without a network, and with
//             both tabs gone in the middle (needs target/debug/pkm-sync-server)
//   mailbox   two browsers that are never open together, through the user's
//             own server beside sync between devices; the server emptied, then
//             restored from an old backup, and turned off
//             (needs target/debug/pkm-sync-server)
//
// Nothing that is secret may reach the page's console, its addresses, its
// text or its plain storage.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { createReadStream } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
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

/** What no picture shows. */
const SECRET = [".pair-input", ".pairing-code", ".pair-qr", ".kit-words", "input[type=password]", "form[aria-label='Check the recovery kit'] input", "form[aria-label='Set up this server'] input", "form[aria-label='Also use my server'] input[placeholder^=XXXX]"];
const shot = async (page, name) => {
  if (!options.shots) return;
  await mkdir(options.shots, { recursive: true });
  await sleep(400);
  for (const colorScheme of ["dark", "light"]) {
    await page.emulateMedia({ colorScheme });
    await sleep(150);
    await page.screenshot({ path: join(options.shots, `${name}-${colorScheme}.png`), mask: SECRET.map((secret) => page.locator(secret)) });
  }
};

/** With the server's card in view. */
const cardShot = async (page, name) => {
  await page.locator(".own-server").scrollIntoViewIfNeeded();
  await shot(page, name);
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
    assert.equal(await page.locator(".sync-state").getAttribute("aria-label"), "Relay not reached", "not green while nothing syncs");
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

    // What is not wanted in this browser leaves it and stays on the desk, and is back when it is wanted again.
    await native.write("Medical/Teeth.md", "one\n");
    await native.write("Tagged.md", "about #medical things\n");
    await until("both notes", async () => await read(page, "Medical/Teeth.md") === "one\n" && await read(page, "Tagged.md") !== null);
    const hide = (patterns) => write(page, ".frostflake/this-device.json", JSON.stringify({ hide: patterns }));
    await hide(["Medical/", "#medical"]);
    await until("both gone here", async () => await read(page, "Medical/Teeth.md") === null && await read(page, "Tagged.md") === null, 60_000);
    await native.write("Medical/Teeth.md", "one\ntwo\n");
    await sleep(6000);
    assert.equal(await read(page, "Medical/Teeth.md"), null, "a newer version does not come either");
    assert.equal(await native.read("Tagged.md"), "about #medical things\n");
    assert.equal(await native.read(".frostflake/this-device.json"), null, "the choice stays in this browser");
    await hide([]);
    await until("both back", async () => await read(page, "Medical/Teeth.md") === "one\ntwo\n" && await read(page, "Tagged.md") !== null, 60_000);
    assert.equal(await native.read("Medical/Teeth.md"), "one\ntwo\n");
    say(part, "what is not wanted here leaves this browser only");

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
      await form.getByText("no Frostflake relay is on there").waitFor();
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
    const steal = () => page.evaluate((vault) => navigator.locks.request(`rust-pkm-mesh:${vault}`, { steal: true }, async () => {}), new URL(page.url()).searchParams.get("vault"));
    // Either tab may have begun: this one is to lose it.
    const leads = (tab) => tab.workers().some((worker) => worker.url().includes("mesh-worker"));
    // Until its own worker has the device, this tab still shows what the other one last said of it.
    const had = leads(earlier) ? await owner() : null;
    if (had) await steal();
    await until("this tab to sync", async () => leads(page) && await owner() !== had && await page.evaluate(() => window.pkmSpike.mesh.current()?.map.state === "running"));
    const first = await owner();
    // Each start of the worker is a new owner: this tells a tab that took over from one that began again.
    const begun = Date.now(), workers = [];
    const note = (what) => workers.push(`${Date.now() - begun} ms ${what}`);
    const follow = (who, worker) => { if (worker.url().includes("mesh-worker")) worker.on("close", () => note(`${who} ended`)); };
    for (const [who, tab] of [["this tab", page], ["the earlier tab", earlier]]) {
      for (const worker of tab.workers()) follow(who, worker);
      tab.on("worker", (worker) => { if (worker.url().includes("mesh-worker")) note(`${who} began`); follow(who, worker); });
    }
    await steal();
    const second = await until("the other tab to sync", async () => { const now = await owner(); return now !== first && now; });
    for (let n = 0; n < 10; n++) {
      await write(n % 2 ? page : earlier, "Two tabs.md", `line ${n}\n`);
      await sleep(1000);
      assert.equal(await owner(), second, `one tab runs the device; line ${n}, ${workers.join(", ")}`);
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

  async start(part) {
    const web = await openBrowser("S", { relay: known });
    const page = await web.tab();
    await newNotebook(page, "Garden");
    await write(page, "Mine.md", "made in the browser\n");
    await meshSettings(page);
    await shot(page, "start-choose");
    await page.getByRole("button", { name: "Set up sync on this device" }).click();
    await page.getByLabel("Name this device").fill("First browser");
    await page.getByRole("button", { name: "Continue" }).click();
    const words = await kitWords(page);
    await shot(page, "start-kit");
    await page.getByRole("button", { name: "I wrote them down" }).click();
    const asked = await page.locator("form[aria-label='Check the recovery kit'] label").allTextContents();
    const fields = page.locator("form[aria-label='Check the recovery kit'] input");
    for (let at = 0; at < 3; at++) await fields.nth(at).fill("wrong");
    await page.getByRole("button", { name: "Finish setup" }).click();
    await page.getByRole("alert").getByText("Those words do not match").waitFor();
    for (let at = 0; at < 3; at++) await fields.nth(at).fill(words[Number(asked[at].match(/\d+/)[0]) - 1]);
    // The relay is out of reach just now: the code waits for it.
    web.line.cut();
    await page.getByRole("button", { name: "Finish setup" }).click();
    await page.getByText("The Frostflake relay does not answer.").waitFor({ timeout: 60_000 });
    assert.equal(await page.locator(".pairing-code").count(), 0, "no code that leads nowhere");
    await shot(page, "start-no-relay");
    web.line.mend();
    await page.evaluate(() => dispatchEvent(new Event("online")));
    const code = await codeOn(page);
    await shot(page, "start-code");
    say(part, "a group with its kit; its code comes by itself once the relay answers");

    // A new device types the code of this one.
    const phone = join(work, "phone-s");
    await mkdir(phone);
    await writeFile(join(phone, "typed"), code);
    const env = { PKM_TEST_COMMON_RELAY: join(known.folder, "link"), PKM_TEST_RELAY_CA: join(known.folder, "ca.der") };
    const joiner = start("pair_probe", ["join", phone, join(phone, "typed"), "60"], env);
    await letIn(page, "Phone");
    await until("the notes on the phone", async () => await text(join(phone, "vault/Mine.md")) === "made in the browser\n");
    await until("the phone to be done", () => joiner.said.includes("joined synced=true"));
    say(part, "a new device used the browser's code");

    // The other way round: the new device shows its code.
    const second = join(work, "phone-s2");
    await mkdir(second);
    const shows = start("pair_probe", ["show", second, "300"], env);
    await until("the code of the new device", () => present(join(second, "code")), 60_000);
    const theirs = await text(join(second, "code"));
    secrets.add(theirs).add(await text(join(second, "invite")));
    await page.getByRole("button", { name: "Add a device" }).click();
    await codeOn(page);
    await page.getByRole("button", { name: "Type a code" }).click();
    await shot(page, "start-type");
    await page.locator(".pair-input").fill(code);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("alert").getByText("This code is from a device that syncs already").waitFor();
    await page.locator(".pair-input").fill(theirs);
    await page.getByRole("button", { name: "Continue" }).click();
    await letIn(page, "Phone");
    await until("the notes on the second phone", async () => await text(join(second, "vault/Mine.md")) === "made in the browser\n");
    await until("the second phone to be done", () => shows.said.includes("joined synced=true"));
    say(part, "the browser used a new device's code");

    // Two browsers, and the new one shows the code, on a phone's screen.
    const other = await openBrowser("S2", { relay: known, viewport: { width: 390, height: 844 } });
    const small = await other.tab();
    await small.getByRole("button", { name: "Join a synced notebook" }).click();
    await shot(small, "start-phone-join");
    await small.getByRole("button", { name: "Show a code" }).click();
    const shown = await codeOn(small);
    await shot(small, "start-phone-code");
    // The tab that adds the device is closed: another one says so.
    const beside = await web.tab(new URL(page.url()).search);
    await ready(beside);
    await page.getByRole("button", { name: "Add a device" }).click();
    await codeOn(page);
    await meshSettings(beside);
    await codeOn(beside);
    await page.close();
    await beside.getByText("Adding the device was interrupted.").waitFor({ timeout: 60_000 });
    await shot(beside, "start-interrupted");
    await beside.getByRole("button", { name: "New code" }).click();
    await codeOn(beside);
    await beside.getByRole("button", { name: "Type a code" }).click();
    await beside.locator(".pair-input").fill(shown);
    await beside.getByRole("button", { name: "Continue" }).click();
    await small.getByText("Join Garden from First browser?").waitFor({ timeout: 40_000 });
    await shot(small, "start-phone-confirm");
    await small.getByRole("radio", { name: /^Mine/ }).check();
    await small.getByRole("button", { name: "Join", exact: true }).click();
    await small.getByText("Now confirm on First browser, too.").waitFor();
    await letIn(beside, "Browser");
    await ready(small);
    await until("the notes in the second browser", async () => await read(small, "Mine.md") === "made in the browser\n");
    await write(small, "Back.md", "from the second browser\n");
    await until("an edit back", async () => await read(beside, "Back.md") === "from the second browser\n");
    await secretsOf(beside, web);
    await secretsOf(small, other);
    say(part, "a browser joined another one by showing the code");
  },

  async scan(part) {
    const phone = join(work, "phone-c");
    await mkdir(phone);
    start("pair_probe", ["show", phone, "300"], { PKM_TEST_COMMON_RELAY: join(known.folder, "link"), PKM_TEST_RELAY_CA: join(known.folder, "ca.der") });
    await until("the code of the new device", () => present(join(phone, "code")), 60_000);
    secrets.add(await text(join(phone, "code"))).add(await text(join(phone, "invite")));
    await film(join(phone, "qr"), join(work, "phone.y4m"));
    const web = await openBrowser("Q", { relay: known, camera: join(work, "phone.y4m") });
    const page = await web.tab();
    await newNotebook(page, "Garden");
    await write(page, "Mine.md", "made in the browser\n");
    await meshSettings(page);
    await page.getByRole("button", { name: "Set up sync on this device" }).click();
    await page.getByRole("button", { name: "Continue" }).click();
    const words = await kitWords(page);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Save to a file and finish…" }).click()]);
    assert.ok((await text(await download.path())).includes(words.join(" ")), "the saved kit has the words");
    await codeOn(page);
    await page.getByRole("button", { name: "Scan or type a code" }).click();
    await shot(page, "scan-choose");
    await page.getByRole("button", { name: "Scan the code" }).click();
    await letIn(page, "Phone");
    await until("the notes on the phone", async () => await text(join(phone, "vault/Mine.md")) === "made in the browser\n");
    await secretsOf(page, web);
    say(part, "the browser scanned a new device's code");
  },

  async ways(part) {
    const state = join(work, "server");
    await mkdir(state, { mode: 0o700 });
    const program = join(resolve(positionals[0] ?? "target/debug"), "pkm-sync-server");
    const serve = async (port) => {
      const child = spawn(program, [state, "serve", `127.0.0.1:${port}`, "--allowed-origin", origin], { stdio: ["ignore", "ignore", "pipe"] });
      child.said = "";
      child.stderr.on("data", (data) => { child.said += data; });
      running.push(child);
      return [child, Number((await until("the sync server", () => child.said.match(/:(\d+)\n/)))[1])];
    };
    let [server, port] = await serve(0);
    const setupCode = execFileSync(program, [state, "setup-code"], { encoding: "utf8" }).trim();
    secrets.add(setupCode);
    const web = await openBrowser("W", { relay: known });
    let page = await web.tab();
    await newNotebook(page, "Garden");
    const address = new URL(page.url()).search;
    await write(page, "One.md", "before any sync\n");
    let beside = await web.tab(address);
    await ready(beside);
    await meshSettings(page, "Self-hosted");
    await page.getByRole("button", { name: "Set up sync on this device" }).click();
    await page.getByRole("form", { name: "Set up this server" }).getByLabel("Server address").fill(`http://127.0.0.1:${port}`);
    await page.getByRole("form", { name: "Set up this server" }).getByLabel("Setup code").fill(setupCode);
    await page.getByRole("button", { name: "Set up", exact: true }).click();
    await kitWords(page);
    await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Save to a file and finish…" }).click()]);
    /** What runs in a tab, and who holds the vault in this browser. */
    const runs = (tab) => tab.evaluate(async () => {
      const { held } = await navigator.locks.query();
      const count = (start) => held.filter(({ name }) => name.startsWith(start)).length;
      return { server: !!window.pkmSpike.sync, mesh: !!window.pkmSpike.mesh, holders: count("rust-pkm-way:"),
        both: count("rust-pkm-sync:") && count("rust-pkm-mesh:") ? "both" : "" };
    });
    const go = (way) => until(`both tabs to go ${way}`, async () => {
      const wanted = JSON.stringify({ server: way === "server", mesh: way === "mesh", holders: way === "off" ? 0 : 1, both: "" });
      const now = await Promise.all([page, beside].map(runs));
      if (now.some((one) => JSON.stringify(one) !== wanted)) throw new Error(JSON.stringify(now));
      return true;
    }, 40_000);
    /** The note as the server has it. */
    const kept = (path) => page.evaluate(async (path) => {
      const { sync } = window.pkmSpike;
      const [newest] = await sync.noteVersions(path).catch(() => []);
      return newest ? (await sync.readNoteVersion(path, newest.revision)).source : null;
    }, path);
    await go("server");
    await until("the note on the server", async () => await kept("One.md") === "before any sync\n");
    say(part, "both tabs sync with the server");

    // To the devices, from the other tab.
    await meshSettings(beside);
    await shot(beside, "ways-to-mesh");
    await beside.getByRole("button", { name: "Change to Mesh sync" }).click();
    await go("off");
    await beside.getByRole("button", { name: "Set up sync on this device" }).click();
    await beside.getByRole("button", { name: "Continue" }).click();
    await kitWords(beside);
    await Promise.all([beside.waitForEvent("download"), beside.getByRole("button", { name: "Save to a file and finish…" }).click()]);
    await go("mesh");
    const phone = join(work, "phone-w");
    await mkdir(phone);
    await writeFile(join(phone, "typed"), await codeOn(beside));
    const joiner = start("pair_probe", ["join", phone, join(phone, "typed"), "60"], { PKM_TEST_COMMON_RELAY: join(known.folder, "link"), PKM_TEST_RELAY_CA: join(known.folder, "ca.der") });
    await letIn(beside, "Phone");
    await until("the phone to be done", () => joiner.said.includes("joined synced=true"));
    start("pair_probe", ["run", phone], { PKM_TEST_RELAY: join(known.folder, "link"), PKM_TEST_RELAY_CA: join(known.folder, "ca.der") });
    const there = (path) => text(join(phone, "vault", path)).catch(() => null);
    await write(page, "Two.md", "between devices\n");
    await until("a note on the phone", async () => await there("One.md") === "before any sync\n" && await there("Two.md") === "between devices\n", 60_000);
    say(part, "changed to the devices in one tab, and the other followed");

    // Written while nothing could be sent, then back to the server.
    web.line.cut();
    await write(page, "Unsent.md", "nobody has this yet\n");
    await meshSettings(page, "Self-hosted");
    await shot(page, "ways-to-server");
    await page.getByRole("button", { name: "Sync through your sync server" }).click();
    await go("server");
    await until("the unsent note on the server", async () => await kept("Unsent.md") === "nobody has this yet\n" && await kept("Two.md") === "between devices\n");
    assert.equal(await there("Unsent.md"), null);
    await writeFile(join(phone, "vault/Phone.md"), "written on the phone meanwhile\n");
    say(part, "a change that could not be sent went to the server");

    // The server dies in the middle, too.
    server.kill("SIGKILL");
    await write(page, "Late.md", "the server never got this\n");
    web.line.mend();
    await meshSettings(beside);
    await beside.getByRole("button", { name: "Sync through Mesh sync" }).click();
    await go("mesh");
    await until("everything on the phone", async () => await there("Unsent.md") === "nobody has this yet\n" && await there("Late.md") === "the server never got this\n", 60_000);
    await until("the phone's note here", async () => await read(page, "Phone.md") === "written on the phone meanwhile\n");
    say(part, "without the server, the devices have everything");

    // Off, with a change, and through a reload.
    await beside.getByRole("button", { name: "Turn off sync on this device" }).click();
    await go("off");
    await shot(beside, "ways-off");
    await write(page, "Two.md", "changed while off\n");
    await page.reload();
    await ready(page);
    await sleep(4000);
    assert.equal(await there("Two.md"), "between devices\n", "off stays off");
    // Both tabs go in the middle of a change.
    const large = 3 * 1024 * 1024;
    await write(page, "Large.md", "x".repeat(large));
    [server, port] = await serve(port);
    await meshSettings(beside, "Self-hosted");
    await beside.getByRole("button", { name: "Sync through your sync server" }).click();
    await sleep(400);
    await Promise.all([page, beside].map((tab) => tab.evaluate(() => localStorage.setItem(Object.keys(localStorage).find((key) => key.startsWith("rust-pkm-sync-way:")), "mesh"))));
    await Promise.all([page.close(), beside.close()]);
    [page, beside] = [await web.tab(address), await web.tab(address)];
    await Promise.all([ready(page), ready(beside)]);
    await go("mesh");
    await until("the large note on the phone", async () => (await there("Large.md"))?.length === large && await there("Two.md") === "changed while off\n", 60_000);
    await meshSettings(page, "Self-hosted");
    await page.getByRole("button", { name: "Sync through your sync server" }).click();
    await go("server");
    await until("all of it on the server", async () => (await kept("Large.md"))?.length === large && await kept("Two.md") === "changed while off\n"
      && await kept("Late.md") === "the server never got this\n" && await kept("Phone.md") === "written on the phone meanwhile\n", 60_000);
    assert.deepEqual(await names(page), ["Large.md", "Late.md", "One.md", "Phone.md", "Two.md", "Unsent.md"]);
    assert.deepEqual(await page.evaluate(() => window.pkmSpike.host.listPendingConflicts()), []);
    await secretsOf(page, web);
    say(part, "cut in the middle of a change, nothing is lost on either way");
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

  /** Two browsers of which only one is ever open, with the user's own server between them. */
  async mailbox(part) {
    const native = await desk(join(work, "desk-m"));
    const [a, b] = await Promise.all([openBrowser("M1"), openBrowser("M2", { viewport: { width: 390, height: 844 } })]);
    const joining = (which) => async (form) => {
      const { code } = await native.shown(which);
      await form.locator(".pair-input").fill(code);
      await form.getByRole("button", { name: "Continue" }).click();
      await form.getByLabel("Relay link").fill(link);
      await form.getByRole("button", { name: "Continue" }).click();
    };
    let one = await a.tab();
    await joinAs(one, "First browser", joining(""));
    let other = await b.tab();
    await joinAs(other, "Second browser", joining("2"));
    await both("the first note", () => read(one, "Note.md"), () => read(other, "Note.md"), "from the desk\n", 60_000);
    // The desk stays a member and is never on again; the relay goes too.
    native.child.kill("SIGKILL");
    const [oneAt, otherAt] = [one, other].map((page) => new URL(page.url()).search);
    for (const { line } of [a, b]) line.cut();

    let state = join(work, "mailbox");
    await mkdir(state, { mode: 0o700 });
    const program = join(resolve(positionals[0] ?? "target/debug"), "pkm-sync-server");
    let server;
    const serve = async (port) => {
      server = spawn(program, [state, "serve", `127.0.0.1:${port}`, "--allowed-origin", origin], { stdio: ["ignore", "ignore", "pipe"] });
      const child = server;
      child.said = "";
      child.stderr.on("data", (data) => { child.said += data; });
      running.push(child);
      return Number((await until("the server", () => child.said.match(/:(\d+)\n/)))[1]);
    };
    const halt = () => new Promise((done) => { server.once("exit", done); server.kill("SIGTERM"); });
    const newCode = () => {
      const code = execFileSync(program, [state, "mailbox-code"], { encoding: "utf8" }).trim();
      secrets.add(code);
      return code;
    };
    const port = await serve(0);
    const address = `127.0.0.1:${port}`;
    const standing = (page) => page.evaluate(() => window.pkmSpike.mesh?.current()?.mailbox ?? null);
    /** Everything written until now is on the server: two whole visits from here. */
    const left = async (page) => {
      for (let visit = 0; visit < 2; visit++) {
        const before = (await standing(page))?.last ?? 0;
        await page.evaluate(() => window.pkmSpike.mesh.notifyWrite());
        await until("a visit to the server", async () => { const now = await standing(page); return now?.state === "on" && now.last > before; }, 60_000);
      }
    };
    const open = async (web, at) => { const page = await web.tab(at); await ready(page); return page; };
    const line = (page) => page.locator(".own-server .relay-state p").textContent();
    const use = async (page, where, code) => {
      const again = page.getByRole("button", { name: "Connect again" });
      await page.getByRole("button", { name: "Also use my server" }).or(again).first().click();
      const form = page.getByRole("form", { name: "Also use my server" });
      await form.getByLabel("Server address").fill(where);
      await form.getByLabel("Code from the server").fill(code);
      await form.getByRole("button", { name: "Connect", exact: true }).click();
      return form;
    };

    await other.close();
    await meshSettings(one);
    await cardShot(one, "mailbox-off");
    let form = await use(one, "http://127.0.0.1:1", "");
    await form.getByRole("alert").getByText("No answer from there.").waitFor();
    await form.getByLabel("Server address").fill(`http://${address}`);
    await form.getByRole("button", { name: "Connect", exact: true }).click();
    await form.getByRole("alert").getByText("The server does not know this device yet.").waitFor();
    await form.getByLabel("Code from the server").fill("AAAA-AAAA-AAAA-AAAA");
    await form.getByRole("button", { name: "Connect", exact: true }).click();
    await form.getByRole("alert").getByText("This code is not right").waitFor();
    await cardShot(one, "mailbox-wrong");
    await form.getByLabel("Code from the server").fill(newCode());
    await form.getByRole("button", { name: "Connect", exact: true }).click();
    await until("the server to be on", async () => (await line(one)).startsWith(`On, through http://${address}. Last synced`), 60_000);
    await cardShot(one, "mailbox-on");
    assert.equal(await one.locator(".sync-state").getAttribute("aria-label"), "Synced", "nobody waits for a device that is off");
    await write(one, "Letter.md", "for the other browser\n");
    await write(one, "Attachments/large.bin", "x".repeat(3 * 1024 * 1024));
    await left(one);
    await one.close();
    say(part, "a browser put its changes on the server, and is gone");

    // The other needs the address and no code.
    other = await open(b, otherAt);
    assert.equal(await read(other, "Letter.md"), null);
    await settings(other);
    await use(other, address.replace("127.0.0.1", "http://127.0.0.1"), "");
    await until("the letter", async () => await read(other, "Letter.md") === "for the other browser\n" && await size(other, "Attachments/large.bin") === 3 * 1024 * 1024, 60_000);
    await until("the server to be on", async () => (await line(other)).startsWith("On, through"), 60_000);
    await cardShot(other, "mailbox-phone");
    await write(other, "Answer.md", "from the second\n");
    const letter = (page) => page.evaluate(async () => {
      const { store } = window.pkmSpike;
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await store.readBytes("Letter.md")));
      await store.removeIf("Letter.md", [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join(""));
    });
    // An old backup, from before the letter is deleted.
    await left(other);
    await halt();
    const backup = join(work, "mailbox-backup");
    await cp(state, backup, { recursive: true });
    await serve(port);
    await letter(other);
    await left(other);
    await other.close();
    one = await open(a, oneAt);
    await until("the answer and the deletion", async () => await read(one, "Answer.md") === "from the second\n" && await read(one, "Letter.md") === null, 60_000);
    await left(one);
    say(part, "both ways, and a deletion, without ever being open together");

    // What lies on the server tells no name and no text.
    for (const entry of await readdir(state, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const bytes = await readFile(join(entry.parentPath, entry.name));
      for (const known of ["Letter", "Answer", "from the second", "for the other browser", "First browser"]) assert.ok(!bytes.includes(known), `the server has ${known}`);
    }

    // Restored from the old backup: the letter stays deleted, and what is missing comes back.
    await halt();
    state = backup;
    await serve(port);
    await write(one, "Later.md", "after the restore\n");
    await left(one);
    assert.equal(await read(one, "Letter.md"), null, "an old backup brings nothing back");
    await one.close();
    other = await open(b, otherAt);
    await until("what was written after the restore", async () => await read(other, "Later.md") === "after the restore\n", 60_000);
    await left(other);
    assert.equal(await read(other, "Letter.md"), null);
    assert.equal(await read(other, "Answer.md"), "from the second\n");
    say(part, "a server restored from an old backup brings no deleted note back");

    // Emptied: said so, connected again with a new code, and filled by the devices.
    await halt();
    state = join(work, "mailbox-empty");
    await mkdir(state, { mode: 0o700 });
    await serve(port);
    await settings(other);
    await until("the loss to be told", async () => (await line(other)).includes("no longer knows this notebook"), 60_000);
    await cardShot(other, "mailbox-gone");
    form = await use(other, `http://${address}`, newCode());
    await form.waitFor({ state: "detached", timeout: 60_000 });
    await write(other, "Refilled.md", "after it was emptied\n");
    await left(other);
    await other.close();
    one = await open(a, oneAt);
    await until("the other to learn it", async () => ["gone", "on"].includes((await standing(one))?.state), 60_000);
    if ((await standing(one)).state === "gone") {
      await meshSettings(one);
      form = await use(one, `http://${address}`, "");
      await form.waitFor({ state: "detached", timeout: 60_000 });
    }
    await until("the note from the filled server", async () => await read(one, "Refilled.md") === "after it was emptied\n", 60_000);
    assert.equal(await read(one, "Letter.md"), null);
    assert.equal(await size(one, "Attachments/large.bin"), 3 * 1024 * 1024);
    say(part, "an emptied server is filled again");

    // Off again, and it stays off.
    await meshSettings(one);
    await one.getByRole("button", { name: "Turn off", exact: true }).click();
    await one.getByRole("button", { name: "Also use my server" }).waitFor();
    await one.reload();
    await ready(one);
    await until("the device to run", () => one.evaluate(() => Boolean(window.pkmSpike.mesh?.current())));
    assert.equal(await standing(one), null);
    assert.equal(await read(one, "Refilled.md"), "after it was emptied\n");
    say(part, "turned off");
    await secretsOf(one, a);

    // The list of members is on its way when the lost desk is removed: the
    // removal waits for it. The next list is without the desk, and without the
    // other browser, which the desk had added.
    await one.close();
    other = await open(b, otherAt);
    const lists = [];
    let letGo;
    const wait = new Promise((done) => { letGo = done; });
    await b.context.route("**/v1/mailbox/*/keys", async (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      lists.push(route.request().postDataJSON().devices.length);
      if (lists.length === 1) await wait;
      await route.continue();
    });
    await settings(other);
    await other.getByRole("button", { name: "Turn off", exact: true }).click();
    form = await use(other, `http://${address}`, newCode());
    await form.waitFor({ state: "detached", timeout: 60_000 });
    await until("the first list to go out", () => lists.length === 1, 60_000);
    await other.getByRole("button", { name: "Remove Desk" }).click();
    await other.getByRole("button", { name: "Remove device" }).click();
    const deskIsIn = async () => await other.locator(".device-list li[data-status=removed]").count() === 0;
    await sleep(2000);
    assert.equal(await deskIsIn(), true, "a removal waits for a list on its way");
    letGo();
    await until("the removal", async () => !await deskIsIn());
    await until("a list without the desk", () => lists.at(-1) === 1, 60_000);
    assert.deepEqual(lists, [3, 1]);
    say(part, "a removal and a list of members never cross");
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

/** Settings → Sync, and one of its ways. */
async function meshSettings(page, way = "Mesh sync") {
  if (!await page.locator(".sync-settings-view").count()) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Sync" }).click();
  }
  const back = page.getByRole("button", { name: "Back to Sync" });
  if (await back.count()) await back.click();
  await page.getByRole("button", { name: way, exact: true }).click();
}

async function kitWords(page) {
  await page.locator(".kit-words li").first().waitFor();
  const words = await page.locator(".kit-words li").allTextContents();
  assert.equal(words.length, 24);
  secrets.add(words.join(" ")).add(words.join("</li><li>"));
  return words;
}

/** The code on the screen, once there is one. */
async function codeOn(page) {
  await page.locator(".pairing-code").waitFor({ timeout: 60_000 });
  const code = await page.locator(".pairing-code").textContent();
  secrets.add(code);
  return code;
}

async function letIn(page, name) {
  await page.getByText(`Add ${name} to your devices?`).waitFor({ timeout: 60_000 });
  await page.getByRole("radio", { name: /^Mine/ }).check();
  await page.getByRole("button", { name: `Add ${name}` }).click();
  await page.getByText(`${name} was added. It now syncs with your devices.`).waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: "Done" }).click();
}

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
  const item = page.getByRole("menuitem", { name: "Delete…" });
  await shot(page, "delete-menu");
  assert.ok(await item.evaluate((element) => {
    const red = Object.assign(document.createElement("i"), { style: "color: var(--color-danger)" });
    document.body.append(red);
    const same = getComputedStyle(element).color === getComputedStyle(red).color;
    red.remove();
    return same;
  }), "deleting a notebook is red in the menu, too");
  await item.click();
  await shot(page, "delete-confirm");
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
