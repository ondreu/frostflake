#!/usr/bin/env node
// A private session of a notebook that syncs between devices: real browsers,
// a real relay on this machine, two devices (a browser with the notebook and
// a native one, `pair_probe`) and guests, on synthetic vaults.
//
//   cargo build --locked -p pkm-relay --example local_relay -p pkm-mesh-iroh --example pair_probe
//   npm --prefix apps/web ci && npm --prefix apps/web run build
//   node scripts/web_private_session.mjs target/debug [--only join,close,ended,phone,limits,away,link,linkwho,linkwrite,linkphone] [--shots DIR]
//
// The parts run side by side, each with its own devices:
//   join    from the welcome screen of a browser that never had the app, edits
//           both ways, "End now" on the device; afterwards every storage of
//           that browser is empty, and so are the files of its profile
//   close   the tab is closed with an edit no device has; ended with the
//           button; a browser that has a notebook of its own keeps it, unseen
//   ended   refused, expired and read-only sessions get nothing more; the way
//           to the mode of the user's own server
//   phone   the same on two phones: it fits, and can be tapped
//   limits  a large notebook: the list first, notes when they are opened,
//           the search up to its limit
//   away    the device that answers goes away: the other one takes over with
//           nothing lost; with none in reach the page says so
// and for links (docs/links.md):
//   link       a note from its menu: what it shares, attempts to get past that,
//              a note that is renamed, deleted or gains a link; its end
//   linkwho    a password, the user's word, no device on, expired, half a link
//   linkwrite  the guest of a note writes in it and does nothing else; two
//              versions of one place; the guest of the notebook
//   linkphone  sharing and reading on two phones
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { connect, createServer as createTcp } from "node:net";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options, positionals } = parseArgs({ allowPositionals: true, options: {
  only: { type: "string", default: "join,close,ended,phone,limits,away" }, shots: { type: "string" },
} });
const { chromium } = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const examples = join(resolve(positionals[0] ?? "target/debug"), "examples");
const dist = join(root, "apps/web/dist");
const work = await mkdtemp(join(tmpdir(), "pkm-web-private-"));
const begun = Date.now();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const say = (part, text) => console.log(`${((Date.now() - begun) / 1000).toFixed(1).padStart(6)} s  ${part}: ${text}`);
const running = [];
const closing = [];
/** What no page may tell anyone: codes, and the relay's link. */
const secrets = new Set();
const heard = [];
const pages = [];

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
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json" };
  const server = createServer(async (request, response) => {
    // As it came over the wire.
    heard.push(`server got: ${request.url}`);
    const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
    if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) return response.writeHead(404).end();
    response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
    // The project's relay is the one on this machine.
    if (/(mesh|guest)-worker-[^/]*\.js$/.test(path)) response.write(`{
      const here = (url) => String(url).replace("//relay.frostflake.dev/", "//${relay.host}/");
      self.WebSocket = class extends self.WebSocket { constructor(url, protocols) { super(here(url), protocols); } };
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
async function wire() {
  const open = new Set();
  let cut = false;
  const server = createTcp((from) => {
    if (cut) return from.destroy();
    const to = connect(relay.port, "127.0.0.1");
    for (const [one, other] of [[from, to], [to, from]]) {
      open.add(one);
      one.on("error", () => {});
      one.on("close", () => { open.delete(one); other.destroy(); });
      one.pipe(other);
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  closing.push(() => { for (const socket of open) socket.destroy(); server.close(); });
  return { port: server.address().port, cut() { cut = true; for (const socket of open) socket.destroy(); }, mend() { cut = false; } };
}

/** One browser with a profile on the disk, which can be looked through afterwards. */
async function openBrowser(name, { viewport = { width: 1280, height: 860 }, ...rest } = {}) {
  const line = await wire();
  const profile = join(work, `profile-${name}`);
  const context = await chromium.launchPersistentContext(profile, {
    viewport, deviceScaleFactor: options.shots ? 2 : 1, ...rest,
    args: ["--ignore-certificate-errors", `--host-resolver-rules=MAP ${relay.host} 127.0.0.1:${line.port}`],
  });
  const close = () => context.close();
  closing.push(close);
  const tab = async (path = "/") => {
    const page = await context.newPage();
    pages.push({ name, page });
    page.on("console", (message) => heard.push(`${name} console: ${message.text()} ${message.location().url}`));
    page.on("request", (request) => heard.push(`${name} request: ${request.url()}`));
    page.on("pageerror", (error) => heard.push(`${name} error: ${error.message}`));
    await page.goto(origin + path);
    return page;
  };
  return { name, line, context, profile, tab, close };
}

/** A picture in both themes, without the code. */
async function shot(page, name) {
  if (!options.shots) return;
  await mkdir(options.shots, { recursive: true });
  for (const colorScheme of ["dark", "light"]) {
    await page.emulateMedia({ colorScheme });
    await sleep(400);
    await page.screenshot({ path: join(options.shots, `${name}-${colorScheme}.png`), mask: [".pair-input", ".pairing-code", ".pair-qr"].map((secret) => page.locator(secret)) });
  }
}

// ----- the devices -----

/** A browser with the notebook, which made the group, on Settings → Sync. */
async function home(part, notes, more) {
  const web = await openBrowser(`home-${part}`, more);
  const page = await web.tab();
  await page.evaluate(async () => {
    const id = [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    localStorage.setItem("rust-pkm.vaults", JSON.stringify([{ id, name: "Garden", kind: "app", writable: true, last_opened: 1, location: `notes-${id}`, store: "opfs" }]));
    location.assign(`?vault=${id}`);
  });
  await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 60_000 });
  await page.evaluate(async (notes) => {
    const encoder = new TextEncoder();
    for (const [path, body] of notes) await window.pkmSpike.store.writeIf(path, encoder.encode(body), null);
  }, Object.entries(notes));
  await syncPage(page);
  await page.getByRole("button", { name: "Set up sync on this device" }).click();
  await page.getByLabel("Name this device").fill("Laptop");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator(".kit-words li").first().waitFor();
  secrets.add((await page.locator(".kit-words li").allTextContents()).join(" "));
  const [saved] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Save to a file and finish…" }).click()]);
  await saved.delete();
  return { ...web, page, code: await guestCode(page) };
}

async function syncPage(page) {
  if (!await page.locator(".sync-settings-view").count()) {
    const more = page.locator("button.phone-icon[aria-label=More]");
    if (await more.count()) {
      await more.click();
      await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Settings", exact: true }).click();
    } else await page.getByRole("button", { name: "Settings", exact: true }).first().click();
    await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Sync" }).click();
  }
  const way = page.getByRole("button", { name: "Mesh sync", exact: true });
  await way.or(page.locator(".device-list li")).first().waitFor();
  if (await way.count()) await way.click();
}

/** A native device that joins the browser's group and stays on. */
async function phone(part, laptop) {
  const dir = join(work, `phone-${part}`);
  const vault = join(dir, "vault");
  await mkdir(vault, { recursive: true });
  await writeFile(join(dir, "typed"), laptop.code);
  const link = join(relay.folder, "link");
  const env = { PKM_TEST_RELAY: link, PKM_TEST_COMMON_RELAY: link, PKM_TEST_RELAY_CA: join(relay.folder, "ca.der") };
  const joiner = start("pair_probe", ["join", dir, join(dir, "typed"), "60"], env);
  const { page } = laptop;
  await page.getByText("Add Phone to your devices?").waitFor({ timeout: 60_000 });
  await page.getByRole("radio", { name: /^Mine/ }).check();
  await page.getByRole("button", { name: "Add Phone" }).click();
  await page.getByText("Phone was added. It now syncs with your devices.").waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: "Done" }).click();
  await until("the phone to be done", () => joiner.said.includes("joined synced=true"), 60_000);
  const child = start("pair_probe", ["run", dir], env);
  await until("the phone to run", () => child.said.includes("running"));
  return { child, read: (path) => text(join(vault, path)).catch(() => null), write: (path, body) => writeFile(join(vault, path), body) };
}

const read = (page, path) => page.evaluate(async (path) => {
  const bytes = await window.pkmSpike.store.readBytes(path);
  return bytes && new TextDecoder().decode(bytes);
}, path);
const write = (page, path, body) => page.evaluate(async ([path, body]) => {
  const { store, mesh } = window.pkmSpike;
  const old = await store.read(path).catch(() => null);
  await store.writeIf(path, new TextEncoder().encode(body), old?.revision ?? null);
  mesh?.notifyWrite();
}, [path, body]);

async function meshSettings(page) {
  await syncPage(page);
  await page.locator(".device-list li").first().waitFor();
}

/** Types a guest's code on the device, up to its question. */
async function ask(page, code) {
  await meshSettings(page);
  await page.getByRole("button", { name: "Private session", exact: true }).click();
  const form = page.getByRole("form", { name: "Private session" });
  await form.locator(".pair-input").fill(code);
  await form.getByRole("button", { name: "Continue" }).click();
  await page.getByText(/^Open your notes on .+\?$/).waitFor({ timeout: 60_000 });
}

// ----- the guest -----

const guestCode = async (page) => {
  await page.locator(".pairing-code").waitFor({ timeout: 60_000 });
  const code = await page.locator(".pairing-code").textContent();
  secrets.add(code);
  return code;
};
const view = (page) => page.evaluate(() => window.frostflakePrivate.view());
const isOpen = (page) => until("the session to open", async () => (await view(page)).state === "ready", 60_000);
const gRead = (page, path) => page.evaluate(async (path) => new TextDecoder().decode((await window.frostflakePrivate.store.read(path)).bytes), path);
const gWrite = (page, path, body) => page.evaluate(async ([path, body]) => {
  const { store } = window.frostflakePrivate;
  const old = await store.read(path).catch(() => null);
  await store.writeIf(path, new TextEncoder().encode(body), old?.revision ?? null);
}, [path, body]);
const refusal = (page, path) => page.evaluate((path) => window.frostflakePrivate.store.read(path).then(() => "read", (error) => error.code ?? error.name), path);

/** A guest that is let in, on the terms that `allow` presses. */
async function guest(name, device, { path = "/?mode=private", allow, ...more } = {}) {
  const web = await openBrowser(name, more);
  const page = await web.tab(path);
  const code = await guestCode(page);
  await ask(device, code);
  await (allow ?? ((page) => page.getByRole("button", { name: "Allow", exact: true }).click()))(device);
  await isOpen(page);
  return { ...web, page };
}

/** Everything a browser keeps for this address, seen from a page of it that is not the app. */
/** A tab on the app's address where the app never starts: it would open the notebook, and note when. */
async function emptyTab(context) {
  const page = await context.newPage();
  await page.addInitScript(() => window.stop());
  await page.goto(`${origin}/nothing-here`, { waitUntil: "commit" });
  assert.equal(await page.evaluate(() => [location.pathname, document.scripts.length].join()), "/nothing-here,0");
  return page;
}

async function kept(web) {
  const page = await emptyTab(web.context);
  const found = await page.evaluate(async () => {
    const files = [];
    const walk = async (folder, path) => {
      for await (const [name, handle] of folder.entries()) {
        if (handle.kind === "directory") { files.push(`${path}${name}/`); await walk(handle, `${path}${name}/`); }
        else { const file = await handle.getFile(); files.push(`${path}${name} ${file.size} ${file.lastModified}`); }
      }
    };
    await walk(await navigator.storage.getDirectory(), "");
    return {
      opfs: files.sort(), indexedDB: (await indexedDB.databases()).map(({ name }) => name).sort(),
      localStorage: { ...localStorage }, sessionStorage: { ...sessionStorage }, cookies: document.cookie,
      caches: await caches.keys(), workers: (await navigator.serviceWorker.getRegistrations()).length,
    };
  });
  await page.close();
  return { ...found, allCookies: await web.context.cookies() };
}
const NOTHING = { opfs: [], indexedDB: [], localStorage: {}, sessionStorage: {}, cookies: "", caches: [], workers: 0, allCookies: [] };

/** The files of the closed browser's profile that hold any of `words`. */
async function profileHolds(web, words) {
  const found = [];
  for (const entry of await readdir(web.profile, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const bytes = await readFile(path).catch(() => Buffer.alloc(0));
    for (const word of words) if (bytes.includes(word) || bytes.includes(Buffer.from(word, "utf16le"))) found.push(`${path.slice(web.profile.length)}: ${word}`);
  }
  return found;
}

/** Makes the link of an open dialog, and takes its address as "Copy link" gives it. */
async function made(page, dialog, name) {
  await page.evaluate(() => { navigator.clipboard.writeText = async (text) => { window.copied = text; }; });
  await dialog.getByRole("button", { name: "Create link" }).click();
  await dialog.getByText("The link is ready.").waitFor();
  if (name) await shot(page, name);
  await dialog.getByRole("button", { name: "Copy link" }).click();
  await dialog.getByText("Copied.").waitFor();
  const url = await page.evaluate(() => window.copied);
  assert.ok(url.startsWith(`${origin}/?mode=private#`), "the secret is behind the #");
  secrets.add(url.split("#")[1]);
  assert.ok(!(await page.evaluate(() => document.documentElement.outerHTML)).includes(url.split("#")[1]), "the secret is not on the screen");
  await dialog.getByRole("button", { name: "Done" }).click();
  return url.replace(origin, "");
}

const MARK = "xylophone-orchard-7731";
/** The way there from the welcome screen; it leaves nothing either. */
async function toPrivate(page) {
  await page.getByRole("button", { name: "Join a synced notebook" }).click();
  await page.getByRole("button", { name: /^Private session/ }).click();
}

const parts = {
  async join(part) {
    const laptop = await home(part, { "Plan.md": `# Plan\n\n${MARK}\n` });
    const native = await phone(part, laptop);
    const web = await openBrowser("guest-join");
    const page = await web.tab();
    await page.getByRole("button", { name: "Join a synced notebook" }).waitFor();
    assert.equal(await page.getByRole("button", { name: /^Private session/ }).count(), 0, "it is one of the ways to join");
    assert.deepEqual(await kept(web), NOTHING, "the welcome screen alone keeps nothing");
    await shot(page, "1-welcome");
    await page.getByRole("button", { name: "Join a synced notebook" }).click();
    await page.getByRole("button", { name: /^Private session/ }).waitFor();
    await page.waitForTimeout(1500);
    assert.deepEqual(await kept(web), NOTHING, "nor does the way through joining");
    await shot(page, "1b-join");
    await page.getByRole("button", { name: /^Private session/ }).click();
    const code = await guestCode(page);
    await page.getByText(/they stay in this tab, and are gone when you close it/).waitFor();
    await shot(page, "2-code");
    await page.getByRole("button", { name: "Back" }).click();
    await toPrivate(page);
    const second = await guestCode(page);
    assert.notEqual(second, code, "each visit has its own code");
    await meshSettings(laptop.page);
    await shot(laptop.page, "3-device-start");
    await laptop.page.getByRole("button", { name: "Private session", exact: true }).click();
    await shot(laptop.page, "4-device-type");
    await laptop.page.getByRole("button", { name: "Cancel" }).click();
    await ask(laptop.page, second);
    assert.equal(await laptop.page.getByRole("button", { name: "8 hours" }).getAttribute("aria-pressed"), "true", "eight hours unless chosen otherwise");
    assert.equal(await laptop.page.getByRole("checkbox", { name: /^Only read/ }).isChecked(), false);
    await page.getByRole("heading", { name: "Now allow it on Laptop" }).waitFor();
    const numbers = await Promise.all([page, laptop.page].map((one) => one.locator(".pair-same .device-fingerprint").textContent()));
    assert.equal(numbers[0], numbers[1], "both screens show the same number");
    await shot(page, "5-confirm");
    await shot(laptop.page, "6-device-ask");
    await laptop.page.getByRole("button", { name: "Allow", exact: true }).click();
    await isOpen(page);
    await laptop.page.getByText(/^Your notes are open on .+ now\./).waitFor();
    say(part, "from the welcome screen of a new browser into the notebook");

    const until8 = (await view(page)).until - Date.now();
    assert.ok(Math.abs(until8 - 8 * 3600_000) < 90_000, `it ends in 8 hours (${until8})`);
    await page.getByRole("treeitem", { name: "Plan" }).or(page.getByRole("button", { name: "Plan", exact: true })).first().click();
    await page.locator(".ProseMirror, .cm-content").getByText(MARK).click();
    await page.keyboard.press("End");
    const typed = Date.now();
    await page.keyboard.type(" typed-by-the-guest");
    await until("the guest's words on the laptop", async () => (await read(laptop.page, "Plan.md")).includes(`${MARK} typed-by-the-guest`));
    const took = Date.now() - typed;
    await until("the guest's words on the phone", async () => (await native.read("Plan.md"))?.includes("typed-by-the-guest"));
    assert.ok(took < 8000, `at once (${took} ms)`);
    await write(laptop.page, "Later.md", "from the laptop\n");
    await until("a new note at the guest", async () => await gRead(page, "Later.md") === "from the laptop\n");
    await native.write("Phone.md", "from the phone\n");
    await until("the phone's note at the guest", async () => await gRead(page, "Phone.md") === "from the phone\n", 60_000);
    say(part, `edits go both ways (typed words after ${took} ms)`);

    await page.getByText("Saved on your devices").waitFor();
    await shot(page, "7-open");
    assert.deepEqual(await kept(web), NOTHING, "nothing is kept while it is open");
    // It is no device: the settings offer no way to add one, and no key is here.
    assert.equal(await page.locator(".sync-state").count(), 0);

    await laptop.page.getByRole("button", { name: "Done" }).click();
    const row = laptop.page.locator(".device-guests:not(.share-links) li");
    await until("the guest on the list", async () => /(Open now|Not connected to this device) · ends in 7 h/.test(await row.textContent()));
    assert.equal(await laptop.page.locator(".device-list li").filter({ hasText: "Chrome on" }).count(), 1, "among the sessions, not the devices");
    await shot(laptop.page, "8-device-list");
    await row.getByRole("button", { name: /^End the session/ }).click();
    await page.getByRole("heading", { name: "The session has ended" }).waitFor();
    await page.getByText("It was ended on one of your devices.").waitFor();
    await until("the list without it", async () => await laptop.page.locator(".device-guests:not(.share-links) li").count() === 0);
    await shot(page, "9-ended");
    assert.equal(await refusal(page, "Plan.md"), "NotFoundError");
    assert.ok(!(await page.evaluate(() => document.documentElement.outerHTML)).includes(MARK), "no words of a note on the page");
    assert.deepEqual(await kept(web), NOTHING, "nothing is kept afterwards");
    await web.close();
    assert.deepEqual(await profileHolds(web, [MARK, "typed-by-the-guest", "from the laptop", "Later.md", second]), [], "nor on the disk");
    say(part, "ended on the device; the browser's storage and profile hold nothing");
  },

  async close(part) {
    const laptop = await home(part, { "Plan.md": "plan\n" });
    await laptop.page.getByRole("button", { name: "Cancel" }).click();

    // This browser belongs to somebody who has a notebook in it.
    const web = await openBrowser("guest-close");
    const theirs = await web.tab();
    await theirs.evaluate(async () => {
      const id = "ab".repeat(16);
      localStorage.setItem("rust-pkm.vaults", JSON.stringify([{ id, name: "Somebody's diary", kind: "app", writable: true, last_opened: 1, location: `notes-${id}`, store: "opfs" }]));
      location.assign(`?vault=${id}`);
    });
    await theirs.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 60_000 });
    await theirs.evaluate(() => window.pkmSpike.store.writeIf("Private.md", new TextEncoder().encode("their own words\n"), null));
    await theirs.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await theirs.waitForFunction(async () => (await caches.keys()).length > 1, null, { timeout: 60_000 });
    const entries = () => emptyTab(web.context).then(async (page) => {
      const all = await page.evaluate(async () => {
        const found = [];
        for (const name of await caches.keys()) for (const request of await (await caches.open(name)).keys()) found.push(`${name} ${request.url}`);
        return found.sort();
      });
      await page.close();
      return all;
    });
    await sleep(2000);
    await theirs.close();
    const [before, cached] = [await kept(web), await entries()];
    assert.ok(before.opfs.length && before.workers === 1);

    const page = await web.tab("/?mode=private");
    await ask(laptop.page, await guestCode(page));
    await laptop.page.getByRole("button", { name: "Allow", exact: true }).click();
    await isOpen(page);
    assert.ok(!/diary|Private\.md/.test(await page.evaluate(() => document.documentElement.outerHTML)), "the owner's notebook is not shown");
    assert.ok(!(await page.evaluate(() => window.frostflakePrivate.store.list())).includes("Private.md"));

    // Typed, and closed in the same moment, before anything could be sent.
    const dialogs = [];
    page.on("dialog", (dialog) => { dialogs.push(dialog.type()); void dialog.dismiss(); });
    await page.getByRole("treeitem", { name: "Plan" }).or(page.getByRole("button", { name: "Plan", exact: true })).first().click();
    await page.locator(".ProseMirror, .cm-content").getByText("plan").click();
    await page.keyboard.press("End");
    web.line.cut();
    await page.keyboard.type(" and one more word");
    await page.close({ runBeforeUnload: true });
    await until("the question before the tab closes", () => dialogs.length > 0, 10_000);
    assert.deepEqual(dialogs, ["beforeunload"], "words that no device has are asked about");
    web.line.mend();
    await page.evaluate(() => dispatchEvent(new Event("online")));
    await until("the words after staying", async () => (await read(laptop.page, "Plan.md")).includes("plan and one more word"));
    say(part, "typed and closed in the same moment: it asks, and nothing is lost by staying");

    // A title is taken over when its field loses the focus: closed before that, it asks too.
    dialogs.length = 0;
    await page.locator("[data-document-title]").first().click();
    await page.locator(".document-title-edit input").fill("Renamed");
    await page.locator(".document-title-edit input").press("End");
    await page.keyboard.type(" plan");
    await page.close({ runBeforeUnload: true });
    await until("the question about the title", () => dialogs.length === 1, 10_000);
    await page.getByRole("button", { name: "End session" }).first().click();
    await page.getByRole("heading", { name: "End this session?" }).waitFor();
    await page.getByRole("button", { name: "Keep working" }).click();
    await until("the new title on the laptop", async () => (await read(laptop.page, "Renamed plan.md"))?.includes("one more word"));
    say(part, "a title that is still typed is asked about, and taken over");

    // No way to a device: it says so, and asks for each way out.
    web.line.cut();
    await gWrite(page, "Offline.md", "written without a connection\n");
    await page.getByText("Not saved", { exact: true }).waitFor();
    await page.getByRole("alert").filter({ hasText: /stays in this tab until/ }).waitFor({ timeout: 60_000 });
    await shot(page, "10-unsent");
    dialogs.length = 0;
    await page.close({ runBeforeUnload: true });
    await until("the question", () => dialogs.length === 1);
    await page.getByRole("button", { name: "End session" }).first().click();
    await page.getByRole("heading", { name: "End the session and lose what is not saved?" }).waitFor();
    await shot(page, "11-end-unsent");
    await page.getByRole("button", { name: "Keep working" }).click();
    web.line.mend();
    await page.evaluate(() => dispatchEvent(new Event("online")));
    await until("the unsent note", async () => await read(laptop.page, "Offline.md") === "written without a connection\n", 60_000);
    await page.getByText("Saved on your devices").waitFor();
    dialogs.length = 0;
    say(part, "without a connection it says so, asks before it goes, and sends it later");

    await page.getByRole("button", { name: "End session" }).first().click();
    await page.getByRole("heading", { name: "End this session?" }).waitFor();
    await shot(page, "12-end");
    await page.locator("dialog").getByRole("button", { name: "End session" }).click();
    await page.getByText("Nothing of your notes is in this browser.").waitFor();
    await until("the devices to know", async () => { await meshSettings(laptop.page); return await laptop.page.locator(".device-guests:not(.share-links) li").count() === 0; });
    await page.close({ runBeforeUnload: true });
    await until("the tab to close without a question", () => page.isClosed());
    assert.deepEqual(dialogs, []);
    assert.deepEqual(await kept(web), before, "the owner's notebook and app are as they were");
    assert.deepEqual(await entries(), cached, "also what the offline copy holds");
    await web.close();
    assert.deepEqual(await profileHolds(web, ["one more word", "written without a connection"]), []);
    say(part, "ended with the button; the notebook that was there is untouched");
  },

  async ended(part) {
    const laptop = await home(part, { "Plan.md": `${MARK}\n` });
    await laptop.page.getByRole("button", { name: "Cancel" }).click();
    const answer = (terms) => (page) => page.evaluate((terms) => window.pkmSpike.mesh.answerPairing(true, terms), terms);

    const web = await openBrowser("guest-ended");
    const page = await web.tab("/?mode=private");
    await ask(laptop.page, await guestCode(page));
    await laptop.page.getByRole("button", { name: "Do not allow" }).click();
    await page.getByRole("alert").waitFor();
    await shot(page, "13-refused");
    assert.equal(await page.evaluate(() => window.frostflakePrivate.store.list().then((list) => list.length)), 0, "a refused session gets no list");
    assert.equal(await page.evaluate(() => window.frostflakePrivate.store.ready), false);
    assert.deepEqual(await kept(web), NOTHING);
    await laptop.page.getByRole("button", { name: /^(Close|Done|Cancel)$/ }).first().click().catch(() => {});
    say(part, "refused: no list and no note");

    // Words typed as the time runs out are shown, not lost.
    await page.getByRole("button", { name: "New code" }).click();
    await page.waitForLoadState();
    await ask(laptop.page, await guestCode(page));
    await answer({ lasts: 20, readOnly: false })(laptop.page);
    await isOpen(page);
    await page.getByRole("treeitem", { name: "Plan" }).or(page.getByRole("button", { name: "Plan", exact: true })).first().click();
    await page.locator(".ProseMirror, .cm-content").getByText(MARK).click();
    await page.keyboard.press("End");
    web.line.cut();
    await page.keyboard.type(" too late");
    for (let at = 0; !await page.getByRole("heading", { name: "The session has ended" }).count() && at < 300; at++) await page.keyboard.type(at % 5 ? "x" : " ", { delay: 100 }).catch(() => {});
    await page.getByRole("alert").filter({ hasText: "Some changes did not reach your devices." }).waitFor();
    await page.getByText("Plan.md").waitFor();
    assert.match(await page.evaluate(() => window.frostflakePrivate.store.changesText()), /too late/);
    await shot(page, "14-expired-unsent");
    await page.getByRole("button", { name: "Remove them" }).click();
    await page.getByText("Nothing of your notes is in this browser.").waitFor();
    web.line.mend();
    await laptop.page.getByRole("button", { name: "Done" }).click();
    say(part, "words typed as it ran out are shown to be copied");
    await page.getByRole("button", { name: "New private session" }).click();

    // Reads only, and for a short time.
    await page.waitForLoadState();
    await ask(laptop.page, await guestCode(page));
    await answer({ lasts: 15, readOnly: true })(laptop.page);
    await isOpen(page);
    await page.getByText("Read only", { exact: true }).waitFor();
    assert.equal((await view(page)).readOnly, true);
    assert.equal(await gRead(page, "Plan.md"), `${MARK}\n`);
    assert.match(await gWrite(page, "Plan.md", "changed").then(() => "written", (error) => error.message), /only reads/);
    await page.getByRole("heading", { name: "The session has ended" }).waitFor({ timeout: 60_000 });
    await page.getByText("Its time is up.").waitFor();
    await shot(page, "14-expired");
    assert.equal(await refusal(page, "Plan.md"), "NotFoundError");
    assert.equal(await read(laptop.page, "Plan.md"), `${MARK}\n`);
    await laptop.page.getByRole("button", { name: "Done" }).click();
    await until("the list without it", async () => await laptop.page.locator(".device-guests:not(.share-links) li").count() === 0);
    assert.deepEqual(await kept(web), NOTHING);
    say(part, "reads only, and ends by itself");

    // The way to a session through the user's own server.
    await page.getByRole("button", { name: "New private session" }).click();
    await guestCode(page);
    await page.getByRole("button", { name: "Open a session with the server" }).click();
    await page.getByRole("textbox", { name: "6-digit code" }).waitFor();
    await shot(page, "15-server");
    assert.deepEqual(await kept(web), NOTHING);
    say(part, "the same page leads to the session of the user's own server");
  },

  async phone(part) {
    // Both on phones: every step fits, and every button is large enough to tap.
    const small = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
    const fits = async (page, what) => {
      const found = await page.evaluate(() => ({
        wide: document.documentElement.scrollWidth > innerWidth,
        tiny: [...document.querySelectorAll(".private-page button, .private-bar button, .private-question button, .private-terms button, .private-terms label, .device-guests button, .add-device-ways button")]
          .filter((button) => button.checkVisibility()).map((button) => [button.textContent, button.getBoundingClientRect().height]).filter(([, height]) => height < 43.5),
      }));
      assert.deepEqual(found, { wide: false, tiny: [] }, what);
    };
    const laptop = await home(part, { "Plan.md": "# Plan\n\nplan\n" }, small);
    await laptop.page.getByRole("button", { name: "Cancel" }).click();
    const web = await openBrowser("guest-phone", small);
    const page = await web.tab();
    await page.getByRole("button", { name: "Join a synced notebook" }).waitFor();
    assert.equal(await page.getByRole("button", { name: /^Private session/ }).count(), 0, "it is one of the ways to join");
    await shot(page, "phone-1-welcome");
    await toPrivate(page);
    const code = await guestCode(page);
    await fits(page, "the code");
    await shot(page, "phone-2-code");
    await laptop.page.locator(".add-device-ways").scrollIntoViewIfNeeded();
    await fits(laptop.page, "the two ways");
    await shot(laptop.page, "phone-3-device");
    await ask(laptop.page, code);
    await laptop.page.locator(".private-terms").scrollIntoViewIfNeeded();
    await fits(laptop.page, "the question");
    await shot(laptop.page, "phone-4-ask");
    await fits(page, "the number");
    await shot(page, "phone-5-confirm");
    await laptop.page.getByRole("button", { name: "Allow", exact: true }).click();
    await isOpen(page);
    await fits(page, "the start");
    await shot(page, "phone-6-open");
    // An open note is a screen of its own; the browser's history must not name it.
    await gWrite(page, "Appointment-at-the-clinic.md", "at nine\n");
    await page.getByRole("button", { name: "Explorer", exact: true }).click();
    await page.getByText("Appointment-at-the-clinic").first().click();
    await page.locator(".ProseMirror, .cm-content").getByText("at nine").waitFor();
    const depth = await page.evaluate(() => history.length);
    assert.ok(depth > 1 && await page.evaluate(() => "quiet" in history.state));
    await page.goBack();
    await page.locator(".ProseMirror, .cm-content").getByText("at nine").waitFor({ state: "hidden" });
    await page.getByText("Appointment-at-the-clinic").first().click();
    await page.locator(".ProseMirror, .cm-content").getByText("at nine").waitFor();
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(history.state)), /clinic/);
    await laptop.page.getByRole("button", { name: "Done" }).click();
    await laptop.page.locator(".device-guests:not(.share-links)").scrollIntoViewIfNeeded();
    await fits(laptop.page, "the list");
    await shot(laptop.page, "phone-7-list");
    web.line.cut();
    await gWrite(page, "Offline.md", "offline\n");
    await page.getByText("Not saved", { exact: true }).waitFor();
    await page.locator(".private-words").waitFor({ timeout: 60_000 });
    await fits(page, "without a connection");
    await shot(page, "phone-8-unsent");
    await page.getByRole("button", { name: "End session" }).first().click();
    await page.getByRole("heading", { name: "End the session and lose what is not saved?" }).waitFor();
    await fits(page, "the last question");
    await shot(page, "phone-9-end");
    await page.getByRole("button", { name: "End and lose them" }).click();
    await page.getByText("Nothing of your notes is in this browser.").waitFor();
    await fits(page, "the end");
    await shot(page, "phone-10-ended");
    assert.deepEqual(await kept(web), NOTHING);
    await web.close();
    assert.deepEqual(await profileHolds(web, ["Appointment-at-the-clinic"]), []);
    say(part, "every step fits a phone, and its history names no note");
  },

  async limits(part) {
    const count = 2500;
    const notes = Object.fromEntries(Array.from({ length: count }, (_, at) => [`Note ${String(at).padStart(4, "0")}.md`, `# Note ${at}\n\nword${at} ${"filler text ".repeat(80)}\n`]));
    const laptop = await home(part, notes);
    await laptop.page.getByRole("button", { name: "Cancel" }).click();
    const web = await openBrowser("guest-limits");
    // Only a million bytes of notes are read ahead here.
    const page = await web.tab("/?mode=private&notes=1000000");
    await ask(laptop.page, await guestCode(page));
    await laptop.page.getByRole("button", { name: "Allow", exact: true }).click();
    await isOpen(page);
    assert.equal(await page.evaluate(() => window.frostflakePrivate.store.list().then((list) => list.length)), count);
    say(part, `the list of ${count} notes is there`);
    assert.match(await gRead(page, "Note 2499.md"), /^# Note 2499\n/);
    await until("the notes past the limit to be counted", async () => (await view(page)).leftOut > 1000, 60_000);
    const { leftOut } = await view(page);
    await page.getByRole("button", { name: "Settings", exact: true }).first().click();
    await page.getByText(new RegExp(`${leftOut} notes are found by their name only`)).waitFor({ timeout: 5000 }).catch(async () => {
      await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Private session" }).click();
      await page.getByText(new RegExp(`${leftOut} notes are found by their name only`)).waitFor();
    });
    await shot(page, "16-limits");
    await gWrite(page, "Note 2400.md", "# changed\n");
    await until("an edit past the limit", async () => await read(laptop.page, "Note 2400.md") === "# changed\n");
    say(part, `${leftOut} notes past the limit are found by name, open and save`);
  },

  async away(part) {
    const laptop = await home(part, { "Plan.md": "one\n" });
    const native = await phone(part, laptop);
    const web = await guest("guest-away", laptop.page);
    const { page } = web;
    await until("the plan on the phone", async () => await native.read("Plan.md") === "one\n");
    await until("the laptop to answer", async () => (await view(page)).device === "Laptop" || (await view(page)).device === "Phone");
    await gWrite(page, "Plan.md", "two\n");
    await until("the edit on the laptop", async () => await read(laptop.page, "Plan.md") === "two\n");
    // Whoever answers now goes away; the other one takes over.
    const first = (await view(page)).device;
    if (first === "Laptop") laptop.line.cut(); else native.child.kill("SIGKILL");
    await gWrite(page, "Plan.md", "three\n");
    await until("the other device to answer", async () => { const now = await view(page); return now.device && now.device !== first; }, 90_000);
    const other = first === "Laptop" ? () => native.read("Plan.md") : () => read(laptop.page, "Plan.md");
    await until("the edit on the other device", async () => await other() === "three\n", 60_000);
    await page.getByText("Saved on your devices").waitFor();
    say(part, `${first} went away and the other device took over`);
    laptop.line.cut();
    native.child.kill("SIGKILL");
    await gWrite(page, "Plan.md", "four\n");
    await page.getByRole("alert").filter({ hasText: "None of your devices can be reached." }).waitFor({ timeout: 90_000 });
    await page.getByText("Not saved", { exact: true }).waitFor();
    await shot(page, "17-alone");
    assert.equal(await gRead(page, "Plan.md"), "four\n");
    say(part, "with none in reach it says so, and keeps the words");
    laptop.line.mend();
    await laptop.page.evaluate(() => dispatchEvent(new Event("online")));
    await until("the last edit", async () => await read(laptop.page, "Plan.md") === "four\n", 90_000);
    await page.getByText("Saved on your devices").waitFor();
    say(part, "a device is back, and has them");
  },
  // ----- links (docs/links.md) -----

  async link(part) {
    // Two of the notes name others. What is shared is settled when the link is made.
    const laptop = await home(part, {
      "Trips/Lake.md": `# Lake\n\n${MARK}\n\nSee [[Packing]] and [[Somebody else]].\n\n![[map.svg]]\n`,
      "Trips/map.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="teal"/></svg>',
      "Packing.md": "# Packing\n\ntent, then [[Deep]]\n",
      "Deep.md": "# Deep\n\nold-well\n",
      "Salary-negotiation.md": `# Salary\n\nhush-hush [[Lake]] ${MARK}\n`,
      "Files/payslip.svg": '<svg xmlns="http://www.w3.org/2000/svg"/>',
    });
    await laptop.page.getByRole("button", { name: "Cancel" }).click();
    // The notes were written past the app: it lists them when it starts.
    await laptop.page.reload();
    await laptop.page.waitForFunction(() => window.pkmSpike?.mesh?.current(), null, { timeout: 60_000 });
    // From the note's own menu.
    await laptop.page.getByText("Trips", { exact: true }).first().click();
    await laptop.page.locator('[data-explorer-note="Trips/Lake.md"]').click({ button: "right" });
    await shot(laptop.page, "link-1-menu");
    await laptop.page.getByRole("menuitem", { name: "Share…" }).click();
    const dialog = laptop.page.getByRole("dialog", { name: "Share a note" });
    // The note itself, and the picture it shows.
    await dialog.getByText("1 note, 1 attachment").waitFor();
    assert.equal(await dialog.getByRole("button", { name: "I allow each" }).getAttribute("aria-pressed"), "true", "the user is asked unless they choose otherwise");
    assert.equal(await dialog.getByRole("button", { name: "Only read" }).getAttribute("aria-pressed"), "true");
    await shot(laptop.page, "link-2-dialog");
    await dialog.getByRole("button", { name: "One level more" }).click();
    await dialog.getByText("3 notes, 1 attachment").click();
    await shot(laptop.page, "link-3-levels");
    await dialog.getByRole("button", { name: "Its links too" }).click();
    await dialog.getByText("2 notes, 1 attachment").waitFor();
    await dialog.getByRole("button", { name: "Anybody" }).click();
    await dialog.getByText("Anybody who has the link gets in").waitFor();
    await shot(laptop.page, "link-4-anybody");
    const address = await made(laptop.page, dialog);
    say(part, "a link from the note's menu, with what it shares said before");

    const web = await openBrowser("guest-link");
    const page = await web.tab(address);
    await isOpen(page);
    assert.equal(await page.evaluate(() => location.hash), "", "the secret is out of the address");
    await page.locator(".ProseMirror, .cm-content").getByText(MARK).waitFor();
    const shared = ["Packing.md", "Trips/Lake.md", "Trips/map.svg"];
    const list = () => page.evaluate(() => window.frostflakePrivate.store.list());
    const ask = (...request) => page.evaluate((request) => window.frostflakePrivate.ask(request).then((value) => value, (error) => String(error.message)), request);
    assert.deepEqual(await list(), shared);
    await shot(page, "link-5-open");
    // As a guest who changed the page: the device decides, not the page.
    for (const path of ["Deep.md", "Salary-negotiation.md", "Files/payslip.svg", "trips/../Deep.md", ".frostflake/sync.json"]) assert.equal(await ask("read", path), null, path);
    assert.deepEqual((await ask("load", ["Deep.md", "Packing.md"])).files.map(({ path }) => path), ["Packing.md"]);
    for (const change of [{ change: "write", path: "Packing.md", expected: null }, { change: "remove", path: "Packing.md", expected: "00" }]) {
      assert.equal((await page.evaluate(([change]) => window.frostflakePrivate.ask(["change", JSON.stringify(change), new Uint8Array([65])]), [change])).why, "read_only");
    }
    const words = () => page.evaluate(() => document.documentElement.outerHTML);
    await page.keyboard.press("Control+k");
    await page.keyboard.type("Salary");
    await sleep(800);
    assert.ok(!/Salary-negotiation|hush-hush/.test(await words()), "the search names no other note");
    await page.keyboard.press("Escape");
    assert.equal(await page.getByRole("menuitem", { name: "Share…" }).count(), 0);
    say(part, "the guest gets the note, its link and its picture, and learns of nothing else");

    // The note changes: a new link shares nothing, a name is followed, a deletion ends it.
    await write(laptop.page, "Trips/Lake.md", `# Lake\n\n${MARK} [[Salary-negotiation]]\n`);
    await until("the new words", async () => (await gRead(page, "Trips/Lake.md")).includes("[[Salary-negotiation]]"));
    await sleep(1500);
    assert.deepEqual(await list(), shared, "a link that is added or taken away changes nothing");
    assert.equal(await ask("read", "Salary-negotiation.md"), null);
    await laptop.page.evaluate(async () => { const { store, mesh } = window.pkmSpike; const { revision } = await store.read("Packing.md"); await store.renameIf("Packing.md", "What to take.md", revision); mesh.notifyWrite(); });
    await until("the new name", async () => (await list()).includes("What to take.md"));
    await write(laptop.page, "Packing.md", "another note at the old name\n");
    await sleep(2500);
    assert.equal(await ask("read", "Packing.md"), null, "what takes the old name is not shared");
    await laptop.page.evaluate(async () => { const { store, mesh } = window.pkmSpike; const { revision } = await store.read("What to take.md"); await store.removeIf("What to take.md", revision); mesh.notifyWrite(); });
    await until("the note to be gone", async () => !(await list()).includes("What to take.md"));
    assert.deepEqual(await list(), ["Trips/Lake.md", "Trips/map.svg"]);
    say(part, "a new link, a new name and a deletion do what docs/links.md says");

    // The list, and its end for everybody who came.
    const other = await openBrowser("guest-link-2");
    const second = await other.tab(address);
    await isOpen(second);
    await meshSettings(laptop.page);
    const row = laptop.page.locator(".share-links li[data-link]");
    await until("both guests on the list", async () => await row.locator(".share-guests li").filter({ hasText: "Open now" }).count() === 2);
    assert.match(await row.textContent(), /Lake.*3 files · only reads · anybody with the link · ends in/);
    await row.scrollIntoViewIfNeeded();
    await shot(laptop.page, "link-6-list");
    await page.reload();
    await page.getByText("Open the link once more").waitFor();
    assert.deepEqual(await kept(web), NOTHING);
    const again = await web.tab(address);
    await isOpen(again);
    await row.getByRole("button", { name: /^End the link/ }).click();
    for (const one of [second, again]) await one.getByText("The owner has ended this link.").waitFor();
    await shot(second, "link-7-ended");
    assert.equal(await second.getByRole("button", { name: "Open the link again" }).count(), 0);
    await until("the list without it", async () => await row.count() === 0);
    const late = await web.tab(address);
    await late.getByText("The owner has ended this link.").waitFor({ timeout: 60_000 });
    assert.deepEqual(await kept(web), NOTHING, "nothing is kept");
    await web.close();
    assert.deepEqual(await profileHolds(web, [MARK, "old-well", "hush-hush"]), [], "nor on the disk");
    say(part, "End now ends it for all, and for who comes later");
  },

  async linkwho(part) {
    const laptop = await home(part, { "Plan.md": `# Plan\n\n${MARK}\n` });
    await laptop.page.getByRole("button", { name: "Cancel" }).click();
    // From Settings → Sync, with a password.
    await laptop.page.getByRole("button", { name: "Share a note…" }).click();
    let dialog = laptop.page.getByRole("dialog", { name: "Share a note" });
    await dialog.getByLabel("Which note?").fill("pla");
    const offer = dialog.getByRole("option", { name: /^Plan/ });
    await offer.waitFor();
    assert.ok(await dialog.getByRole("button", { name: "Create link" }).isDisabled(), "a name half typed is no note");
    await shot(laptop.page, "link-16-which");
    await offer.click();
    await dialog.getByText("Only this note is shared.").waitFor();
    await dialog.getByRole("button", { name: "Password" }).click();
    await dialog.getByLabel(/^Password, at least/).fill("short");
    assert.ok(await dialog.getByRole("button", { name: "Create link" }).isDisabled(), "a short password makes no link");
    const password = "correct-horse-9";
    secrets.add(password);
    await dialog.getByLabel(/^Password, at least/).fill(password);
    await shot(laptop.page, "link-8-password");
    const address = await made(laptop.page, dialog);
    const web = await openBrowser("guest-password");
    const page = await web.tab(address);
    const field = page.getByLabel("Password", { exact: true });
    const guess = async (text) => { await until("the field", () => field.isEnabled()); await field.fill(text); await page.getByRole("button", { name: "Open", exact: true }).click(); };
    await field.waitFor({ timeout: 60_000 });
    await guess("not-the-one-1");
    await page.getByText("That is not the password.").waitFor();
    await shot(page, "link-9-wrong");
    assert.equal(await page.evaluate(() => window.frostflakePrivate.store.list().then((list) => list.length)), 0);
    await guess(password);
    await isOpen(page);
    say(part, "a wrong password does not open it, the right one does");
    const other = await (await openBrowser("guest-guesser")).tab(address);
    const theirs = other.getByLabel("Password", { exact: true });
    await theirs.waitFor({ timeout: 60_000 });
    for (let tries = 1; tries < 20; tries += 1) {
      await until("the field", () => theirs.isEnabled());
      await theirs.fill(`guess-number-${tries}`);
      await other.getByRole("button", { name: "Open", exact: true }).click();
      await until("an answer", async () => (await theirs.count()) === 0 || (await theirs.isEnabled() && await theirs.inputValue() === ""));
    }
    await laptop.page.getByText("Too many wrong passwords: nobody new gets in here.").waitFor();
    // Not even with the right one.
    await theirs.fill(password);
    await other.getByRole("button", { name: "Open", exact: true }).click();
    await other.getByText("Too many wrong passwords were tried").waitFor();
    await shot(other, "link-10-locked");
    assert.equal((await view(page)).state, "ready", "who is in stays in");
    say(part, "after 20 wrong tries it lets nobody new in");

    // The user is asked about each one.
    await laptop.page.getByRole("button", { name: "Invite to this notebook…" }).click();
    dialog = laptop.page.getByRole("dialog", { name: "Invite to this notebook" });
    const asked = await made(laptop.page, dialog);
    const visitor = await openBrowser("guest-asked");
    const tab = await visitor.tab(asked);
    await tab.getByText("The owner is asked to let you in").waitFor({ timeout: 60_000 });
    const card = laptop.page.locator(".share-ask");
    await card.waitFor();
    assert.equal(await card.locator(".device-fingerprint").textContent(), await tab.locator(".device-fingerprint").textContent(), "both see the same number");
    assert.equal(await tab.evaluate(() => window.frostflakePrivate.store.list().then((list) => list.length)), 0);
    await shot(laptop.page, "link-11-ask");
    await shot(tab, "link-12-asking");
    await card.getByRole("button", { name: "Do not allow" }).click();
    await tab.getByText("The owner did not let you in.").waitFor();
    await tab.getByRole("button", { name: "Try again" }).click();
    await card.getByRole("button", { name: "Allow", exact: true }).click({ timeout: 60_000 });
    await isOpen(tab);
    say(part, "nobody gets in before the user allows it");

    // Nobody is there, and then somebody is.
    const lasting = await laptop.page.evaluate(() => window.pkmSpike.host.share.make("Plan", ["Plan.md"], { lasts: 3600, read_only: true, protection: "none" }, ""));
    secrets.add(lasting.split("#")[1]);
    laptop.line.cut();
    const early = await visitor.tab(lasting.replace(origin, ""));
    await early.getByRole("heading", { name: "The owner is not available now" }).waitFor({ timeout: 60_000 });
    await shot(early, "link-13-away");
    laptop.line.mend();
    await laptop.page.evaluate(() => dispatchEvent(new Event("online")));
    await until("the notes by themselves", async () => (await view(early)).state === "ready", 90_000);
    say(part, "with no device on, the page says so and tries again");

    const brief = await laptop.page.evaluate(() => window.pkmSpike.host.share.make("Plan", ["Plan.md"], { lasts: 12, read_only: true, protection: "none" }, ""));
    secrets.add(brief.split("#")[1]);
    const last = await visitor.tab(brief.replace(origin, ""));
    await isOpen(last);
    await last.getByText("Its time is up.").waitFor({ timeout: 40_000 });
    assert.equal(await refusal(last, "Plan.md"), "NotFoundError");
    const after = await visitor.tab(brief.replace(origin, ""));
    await until("the link to be over", async () => (await view(after)).state === "over", 60_000);
    const broken = await visitor.tab(brief.replace(origin, "").slice(0, -3));
    await broken.getByText("This link is not whole.").waitFor();
    assert.deepEqual(await kept(visitor), NOTHING);
    say(part, "an expired link and half a link open nothing");
  },

  async linkwrite(part) {
    const laptop = await home(part, { "Plan.md": "# Plan\n\nplan words\n", "Other.md": "other\n" });
    await laptop.page.getByRole("button", { name: "Cancel" }).click();
    const make = async (title, notes) => {
      const url = await laptop.page.evaluate(([title, notes]) => window.pkmSpike.host.share.make(title, notes, { lasts: 3600, read_only: false, protection: "none" }, ""), [title, notes]);
      secrets.add(url.split("#")[1]);
      return url.replace(origin, "");
    };
    const web = await openBrowser("guest-writes");
    const page = await web.tab(await make("Plan", ["Plan.md"]));
    await isOpen(page);
    await page.locator(".ProseMirror, .cm-content").getByText("plan words").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" and-the-guests");
    await until("the guest's words", async () => (await read(laptop.page, "Plan.md")).includes("plan words and-the-guests"));
    await page.getByText("Saved with the owner").waitFor();
    await shot(page, "link-14-writes");
    const change = (change, body = "x") => page.evaluate(([change, body]) => window.frostflakePrivate.ask(["change", JSON.stringify(change), new TextEncoder().encode(body)]), [change, body]);
    const { revision } = await page.evaluate(() => window.frostflakePrivate.store.read("Plan.md").then(({ revision }) => ({ revision })));
    for (const one of [
      { change: "write", path: "New.md", expected: null }, { change: "write", path: "Other.md", expected: null }, { change: "rename", from: "Plan.md", to: "Mine.md", expected: revision },
      { change: "remove", path: "Plan.md", expected: revision }, { change: "write", path: ".frostflake/sync.json", expected: null },
    ]) assert.deepEqual(await change(one), { reply: "refused", why: "not_for_guests" }, JSON.stringify(one));
    assert.equal(await read(laptop.page, "New.md"), null);
    for (const call of ["removeIf", "renameIf"]) {
      const code = await page.evaluate(([call, revision]) => (call === "removeIf" ? window.frostflakePrivate.store.removeIf("Plan.md", revision) : window.frostflakePrivate.store.renameIf("Plan.md", "Mine.md", revision)).then(() => "done", (error) => error.code), [call, revision]);
      assert.equal(code, "not_for_guests");
    }
    // Nothing here offers what the devices would refuse.
    assert.equal(await page.getByRole("button", { name: "New note" }).count(), 0, "no way to make a note");
    await page.locator("[data-explorer-new]").click();
    for (const entry of await page.locator(".explorer-new-menu [role=menuitem]").all()) assert.ok(await entry.isDisabled(), await entry.textContent());
    await page.keyboard.press("Escape");
    await page.locator('[data-explorer-note="Plan.md"]').click({ button: "right" });
    assert.deepEqual(await page.getByRole("menuitem").allTextContents().then((names) => names.filter((name) => /Rename|Delete|Share/.test(name))), []);
    await page.keyboard.press("Escape");
    say(part, "the guest of a note writes in it and does nothing else");

    // The same place is changed on both sides while the guest is away: nobody's words are lost.
    web.line.cut();
    await gWrite(page, "Plan.md", "# Plan\n\nthe guest's version\n");
    await write(laptop.page, "Plan.md", "# Plan\n\nthe owner's version\n");
    await sleep(1000);
    web.line.mend();
    await page.evaluate(() => dispatchEvent(new Event("online")));
    await page.getByText("yours is not saved", { exact: false }).waitFor({ timeout: 60_000 });
    assert.match(await gRead(page, "Plan.md"), /owner's version/);
    assert.match(await page.evaluate(() => window.frostflakePrivate.store.changesText()), /guest's version/);
    await shot(page, "link-15-differs");
    await page.evaluate(() => { navigator.clipboard.writeText = async (text) => { window.copied = text; }; });
    await page.getByRole("button", { name: "Copy the changes" }).click();
    await page.getByText("Saved with the owner").waitFor();
    assert.match(await page.evaluate(() => window.copied), /guest's version/);
    assert.equal(await read(laptop.page, "Plan.md"), "# Plan\n\nthe owner's version\n");
    say(part, "two versions of one place: the owner's stays, the guest can copy theirs");

    const whole = await (await openBrowser("guest-whole")).tab(await make("Garden", null));
    await isOpen(whole);
    await gWrite(whole, "From a guest.md", "hello\n");
    await until("a new note by the vault's guest", async () => await read(laptop.page, "From a guest.md") === "hello\n");
    assert.deepEqual(await whole.evaluate(() => window.frostflakePrivate.ask(["change", JSON.stringify({ change: "write", path: ".frostflake/sync.json", expected: null }), new Uint8Array([123, 125])])), { reply: "refused", why: "not_for_guests" });
    say(part, "the guest of the notebook makes notes, and no settings of the devices");
  },

  async linkphone(part) {
    const small = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true };
    // A dialog can be wider than the screen where the page is not.
    const fits = async (page, what) => assert.deepEqual(await page.evaluate(() => ({
      wide: document.documentElement.scrollWidth > innerWidth
        || [...document.querySelectorAll(".share-dialog, .share-dialog *, .share-ask, .share-links *")].some((part) => part.checkVisibility() && part.getBoundingClientRect().right > innerWidth + 0.5),
      covered: (() => { const card = document.querySelector(".share-ask")?.getBoundingClientRect(), dock = document.querySelector(".phone-bar")?.getBoundingClientRect(); return !!card && (!dock || card.bottom > dock.top); })(),
      tiny: [...document.querySelectorAll(".share-dialog button, .share-links button, .share-ask button, .private-page button, .private-bar button")]
        .filter((button) => button.checkVisibility()).map((button) => [button.textContent, button.getBoundingClientRect().height]).filter(([, height]) => height < 43.5),
    })), { wide: false, covered: false, tiny: [] }, what);
    const laptop = await home(part, { "Plan.md": "# Plan\n\nplan [[Other]]\n", "Other.md": "other\n" }, small);
    await laptop.page.getByRole("button", { name: "Cancel" }).click();
    await laptop.page.locator(".share-links").scrollIntoViewIfNeeded();
    await fits(laptop.page, "the empty list");
    await shot(laptop.page, "link-phone-1-empty");
    await laptop.page.reload();
    await laptop.page.waitForFunction(() => window.pkmSpike?.mesh?.current(), null, { timeout: 60_000 });
    await laptop.page.getByRole("button", { name: "Explorer", exact: true }).click();
    await laptop.page.getByText("Plan", { exact: true }).first().click();
    await laptop.page.locator(".ProseMirror, .cm-content").getByText("plan").first().waitFor();
    await laptop.page.locator("button.phone-icon[aria-label=More]").or(laptop.page.getByRole("button", { name: "More", exact: true })).first().click();
    await shot(laptop.page, "link-phone-2-menu");
    await laptop.page.getByRole("menuitem", { name: "Share…" }).click();
    const dialog = laptop.page.getByRole("dialog", { name: "Share a note" });
    await dialog.getByText("Only this note is shared.").waitFor();
    await fits(laptop.page, "the dialog");
    await shot(laptop.page, "link-phone-3-dialog");
    const address = await made(laptop.page, dialog, "link-phone-4-made");
    const web = await openBrowser("guest-link-phone", small);
    const page = await web.tab(address);
    await page.getByText("The owner is asked to let you in").waitFor({ timeout: 60_000 });
    await fits(page, "the number");
    await shot(page, "link-phone-5-asking");
    await laptop.page.locator(".share-ask").waitFor();
    await fits(laptop.page, "the question");
    await shot(laptop.page, "link-phone-6-ask");
    await laptop.page.locator(".share-ask").getByRole("button", { name: "Allow", exact: true }).click();
    await isOpen(page);
    await page.locator(".ProseMirror, .cm-content").getByText("plan").first().waitFor();
    await fits(page, "the note");
    await shot(page, "link-phone-7-open");
    await laptop.page.goBack();
    await meshSettings(laptop.page);
    await laptop.page.locator(".share-links").scrollIntoViewIfNeeded();
    await fits(laptop.page, "the list");
    await shot(laptop.page, "link-phone-8-list");
    assert.deepEqual(await kept(web), NOTHING);
    say(part, "sharing and reading fit a phone");
  },
};

let origin, relay;
try {
  const folder = join(work, "relay");
  await mkdir(folder);
  start("local_relay", [folder, "open"]);
  await until("the relay", () => present(join(folder, "link")));
  const link = (await text(join(folder, "link"))).trim();
  await writeFile(join(folder, "ca.der"), new X509Certificate(await readFile(join(folder, "ca.pem"))).raw);
  relay = { folder, link, host: new URL(link).host, port: Number(new URL(link).port) };
  secrets.add(link);
  origin = await serveDist();
  const results = await Promise.allSettled(options.only.split(",").map((part) => parts[part](part)));
  const failed = results.filter(({ status }) => status === "rejected");
  for (const { reason } of failed) console.error(reason);
  if (failed.length) {
    for (const [index, { name, page }] of pages.entries()) {
      if (page.isClosed()) continue;
      const path = join(options.shots ?? tmpdir(), `failed-${name}-${index}.png`);
      await page.screenshot({ path }).catch(() => {});
      console.error(path, (await page.locator("body").innerText().catch(() => "")).slice(0, 700));
    }
    for (const child of running) console.error(child.said.replaceAll(link, "LINK").slice(-1500));
    console.error(heard.filter((line) => /console:|error:/.test(line)).slice(-30).join("\n"));
    process.exitCode = 1;
  }
  for (const secret of secrets) {
    const line = heard.find((entry) => entry.includes(secret));
    assert.ok(!line, `a secret was seen: ${line?.slice(0, 40)}`);
    // Nor in what the relay or a device says; the relay prints its own link.
    for (const child of running) assert.ok(secret === link || !child.said.includes(secret), "a secret was printed");
  }
  const outside = heard.find((entry) => / request: /.test(entry) && !/ request: ((blob:|data:)|https?:\/\/(localhost|127\.0\.0\.1):)/.test(entry));
  assert.ok(!outside, `a request left this machine: ${outside}`);
  if (!failed.length) say("all", `passed (${options.only})`);
} finally {
  for (const close of closing.reverse()) await Promise.resolve(close()).catch(() => {});
  for (const child of running) child.kill("SIGKILL");
  await rm(work, { recursive: true, force: true, maxRetries: 5 });
}
