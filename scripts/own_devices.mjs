#!/usr/bin/env node
// Someone who uses the desktop app adds a phone and goes on there: the real
// desktop app and a phone-size browser, both devices of one mesh, on a
// synthetic vault, with made-up keys and a made-up AI server on this machine.
//
//   npm --prefix apps/web run build && npm --prefix apps/desktop run build
//   cargo build --locked --features custom-protocol --manifest-path apps/desktop/src-tauri/Cargo.toml
//   cargo build --locked -p pkm-relay --example local_relay
//   tauri-driver &   # listens on 127.0.0.1:4444
//   node scripts/own_devices.mjs apps/desktop/src-tauri/target/debug/pkm-desktop target/debug/examples/local_relay [--shots DIR]
//
// The settings, the AI setup, its keys and the chats arrive without a question,
// and a setting changed later follows on the other, also after the desk was off;
// what stays on a device stays, and a phone with its own settings keeps them. A changed
// address asks first, and its key waits. The phone lists the versions kept only
// on the desk, and says so when the desk is off. A removed device gets nothing.
// No key may be in a file, a log, the page or readable storage of either side.
import assert from "node:assert/strict";
import { CHATS } from "./chat_disk.mjs";
import { spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ARRIVE } from "./desktop_still.mjs";
import { openPhoneSettings, openScreen, toDock } from "./web_phone.mjs";

const { values: options, positionals } = parseArgs({ allowPositionals: true, options: { shots: { type: "string" } } });
const [desktopBinary, relayBinary] = positionals.map((path) => resolve(path));
assert.ok(desktopBinary && relayBinary, "usage: own_devices.mjs PKM_DESKTOP LOCAL_RELAY [--shots DIR]");
const { chromium } = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const dist = resolve(new URL("../apps/web/dist", import.meta.url).pathname);
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const KEYS = { first: "made-up-key-one-1111", second: "made-up-key-two-2222", search: "made-up-search-key-3333", search2: "made-up-search-key-5555", late: "made-up-key-after-removal-4444" };
const begun = Date.now();
const say = (text) => console.log(`${((Date.now() - begun) / 1000).toFixed(1).padStart(6)} s  ${text}`);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const work = await mkdtemp(join(tmpdir(), "pkm-own-devices-"));
const closing = [];
const heard = [];
if (options.shots) await mkdir(options.shots, { recursive: true });

async function until(what, check, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  for (let last; ;) {
    try { const value = await check(); if (value) return value; last = value; } catch (error) { last = error; }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${String(last).slice(0, 400)}`);
    await sleep(100);
  }
}
const listen = async (handler) => {
  const server = createServer(handler);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  closing.push(() => { server.closeAllConnections(); server.close(); });
  return server.address().port;
};

/** A made-up AI server that writes down which key asked it. */
async function provider() {
  const calls = [];
  const port = await listen(async (request, response) => {
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
    if (request.method === "OPTIONS") return response.writeHead(204, cors).end();
    let body = "";
    for await (const chunk of request) body += chunk;
    calls.push({ key: (request.headers.authorization ?? "").replace("Bearer ", ""), phone: /Chrome/.test(request.headers["user-agent"] ?? "") });
    if (request.url.endsWith("/models")) return response.writeHead(200, { ...cors, "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "shared-model" }] }));
    response.writeHead(200, { ...cors, "content-type": "text/event-stream" })
      .end(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hello from the made-up model." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  return { calls, url: `http://127.0.0.1:${port}/v1` };
}

// The desktop app, through its WebDriver.
const config = join(work, "desk-config");
let session = "";
const desk = {
  async call(method, path, body, timeoutMs = 20_000) {
    const response = await fetch(`${driver}/session${session && `/${session}`}${path}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    const { value } = await response.json();
    if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value).slice(0, 300)}`);
    return value;
  },
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); },
  until(what, script, ...args) { return until(`the desk: ${what}`, () => this.run(script, ...args), 40_000); },
  async click(xpath) {
    const element = await until(`the desk: ${xpath}`, async () => (await this.call("POST", "/element", { using: "xpath", value: xpath }))[ELEMENT]);
    await this.call("POST", "/execute/sync", { script: ARRIVE, args: [] });
    await this.call("POST", `/element/${element}/click`, {});
  },
  button(name) { return this.click(`//button[normalize-space()=${JSON.stringify(name)} or @aria-label=${JSON.stringify(name)}]`); },
  async fill(xpath, text) {
    await until(`the desk to hold what was typed in ${xpath}`, async () => {
      const element = (await this.call("POST", "/element", { using: "xpath", value: xpath }))[ELEMENT];
      await this.run("arguments[0].scrollIntoView({ block: 'center' })", { [ELEMENT]: element });
      await this.call("POST", `/element/${element}/clear`, {});
      await this.call("POST", `/element/${element}/value`, { text });
      return await this.call("GET", `/element/${element}/property/value`) === text;
    });
  },
  async launch() {
    const wrapper = join(work, "desk.sh");
    await writeFile(wrapper, `#!/bin/sh
export PKM_CONFIG_DIR='${config}' PKM_TEST_KEYRING_DIR='${join(config, "keyring")}' PKM_TEST_PICK_FOLDER='${work}/places'
# The web view's own storage, so that nothing is left from an earlier run.
export XDG_DATA_HOME='${join(work, "desk-data")}' XDG_CACHE_HOME='${join(work, "desk-cache")}'
export PKM_TEST_MESH_HOST=127.0.0.1 PKM_TEST_MESH_DISCOVERY=off
export PKM_TEST_RELAY_CA='${join(work, "relay", "ca.pem")}' PKM_TEST_COMMON_RELAY='${join(work, "relay", "link")}'
export NO_PROXY=127.0.0.1 no_proxy=127.0.0.1
exec '${desktopBinary}' 2>>'${join(work, "desk.log")}'\n`);
    await chmod(wrapper, 0o755);
    session = (await this.call("POST", "", { capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } } }, 60_000)).sessionId;
  },
  async close() { if (session) await this.call("DELETE", "").catch(() => {}); session = ""; },
  async shot(name) {
    if (!options.shots) return;
    for (const theme of ["dark", "light"]) {
      await this.run("document.documentElement.dataset.theme = arguments[0]", theme);
      await sleep(250);
      await writeFile(join(options.shots, `desktop-${name}-${theme}.png`), Buffer.from(await this.call("GET", "/screenshot"), "base64"));
    }
  },
  async settings(section) {
    if (!await this.run("return document.querySelector('.settings-workspace') !== null")) await this.click("//*[contains(@class,'side-foot')]//button[@aria-label='Settings']");
    await this.until(`Settings → ${section}`, "const button = [...document.querySelectorAll('.settings-workspace .set-nav button')].find((one) => one.textContent === arguments[0]); button?.click(); return !!button", section);
  },
  closeSettings() { return this.run("document.querySelector('.settings-workspace button[aria-label=\"Close settings\"]')?.click()"); },
};

let phone;
const shot = async (name) => {
  if (!options.shots) return;
  for (const colorScheme of ["dark", "light"]) {
    await phone.emulateMedia({ colorScheme });
    await sleep(250);
    await phone.screenshot({ path: join(options.shots, `phone-${name}-${colorScheme}.png`) });
  }
};
const text = (path) => readFile(path, "utf8");

try {
  const relayFolder = join(work, "relay");
  await mkdir(relayFolder, { mode: 0o700 });
  await mkdir(join(work, "places"));
  const relay = spawn(relayBinary, [relayFolder, "open"], { stdio: "ignore" });
  closing.push(() => relay.kill("SIGKILL"));
  const link = await until("the relay", async () => (await text(join(relayFolder, "link"))).trim());
  const relayHost = new URL(link).host;
  assert.ok(new X509Certificate(await readFile(join(relayFolder, "ca.pem"))));
  const [first, second] = [await provider(), await provider()];
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
  const web = await listen(async (request, response) => {
    const path = join(dist, new URL(request.url, "http://x").pathname.replace(/\/$/, "/index.html"));
    if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) return response.writeHead(404).end();
    response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
    // The project's relay is the one on this machine.
    if (/mesh-worker-[^/]*\.js$/.test(path)) response.write(`{ const here = (url) => String(url).replace("//relay.frostflake.dev/", "//${relayHost}/");
      self.WebSocket = class extends self.WebSocket { constructor(url, protocols) { super(here(url), protocols); } };
      const { fetch } = self; self.fetch = (what, init) => what instanceof Request ? fetch(new Request(here(what.url), what), init) : fetch(here(what), init); }\n`);
    response.end(await readFile(path));
  });

  // The desk: a vault, sync, the AI, a chat, and a note with a history. No phone yet.
  await desk.launch();
  await desk.click("//button[contains(@class,'welcome-choice') and starts-with(@aria-label,'New notebook')]");
  await desk.fill("//form[contains(@class,'welcome-card')]//input[not(@type)]", "Garden");
  await desk.button("Choose a folder…");
  await desk.until("the folder", "return document.querySelector('.welcome-location') !== null");
  await desk.button("Create notebook");
  await desk.until("the notebook", "return document.querySelector('header .subtitle')?.textContent === 'Garden'");
  const vault = join(work, "places", "Garden");
  await desk.settings("Sync");
  await desk.button("Mesh sync");
  await desk.button("Set up sync on this device");
  await desk.fill("//form[@aria-label='Set up the first device']//input", "Desk");
  await desk.button("Continue");
  const words = await desk.until("the words", "const all = [...document.querySelectorAll('.kit-words li')].map((li) => li.textContent); return all.length === 24 && all");
  await desk.button("I wrote them down");
  const asked = await desk.until("the check", "const all = [...document.querySelectorAll(\"form[aria-label='Check the recovery kit'] label\")].map((label) => Number(label.textContent.match(/Word (\\d+)/)[1])); return all.length === 3 && all");
  for (const [index, position] of asked.entries()) await desk.fill(`(//form[@aria-label='Check the recovery kit']//input)[${index + 1}]`, words[position - 1]);
  await desk.button("Finish setup");
  await desk.until("a code", "return !!document.querySelector('.pairing-code')?.textContent");
  await desk.button("Cancel");
  const AI = "//*[contains(@class,'settings-workspace')]";
  const setUp = async (url, key) => {
    await desk.settings("AI");
    if (await desk.run("return !document.querySelector('input[aria-label=\"Address\"]')")) await desk.button("Your own key");
    await desk.fill(`${AI}//input[@aria-label='Address']`, url);
    await desk.fill(`${AI}//input[@aria-label='Model']`, "shared-model");
    if (await desk.run("return !document.querySelector('input[aria-label=\"API key\"]')")) await desk.button("Remove key");
    await desk.fill(`${AI}//input[@aria-label='API key']`, key);
    await desk.button("Save key");
    await desk.until("the key to be saved", "return !document.querySelector('input[aria-label=\"API key\"]')?.value");
  };
  await setUp(first.url, KEYS.first);
  await desk.shot("ai");
  // Settings: some that travel, the notebook's own line width, and one that stays on the desk.
  const pick = async (page, group, choice) => {
    await desk.settings(page);
    await desk.click(`${AI}//*[@role='group' and @aria-label='${group}']//button[normalize-space()='${choice}']`);
  };
  assert.equal(await desk.run("return document.body.innerText.includes('shared with your other devices')"), false, "with one device nothing is shared");
  await pick("Editor", "Note font", "Serif");
  await pick("Editor", "Writing column", "Full width");
  await pick("Appearance", "Spacing", "Comfortable");
  await pick("Appearance", "Interface text size", "15");
  const setSearch = async (searcher, key) => {
    await desk.settings("Workspace");
    await desk.until("the search service", "const list = document.querySelector('select[aria-label=\"Search service\"]'); if (!list || list.value === arguments[0]) return list?.value; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(list, arguments[0]); list.dispatchEvent(new Event('change', { bubbles: true }))", searcher);
    await desk.fill(`${AI}//input[contains(@aria-label,'key') or contains(@aria-label,'Key')]`, key);
    await desk.button("Save key");
  };
  await setSearch("tavily", KEYS.search);
  // A note with versions from before there is a phone, written the way the app writes.
  await writeFile(join(vault, "Plan.md"), "# Plan\n\nversion one\n");
  for (const words of ["version two", "version three"]) await until(words, () => desk.run(`const { invoke } = window.__TAURI_INTERNALS__;
    return invoke("read_note", { path: "Plan.md" }).then((note) => invoke("edit_note", { path: "Plan.md", revision: note.revision, patches: [{ startByte: 0, endByte: note.source.length, replacement: arguments[0] }] })).then(() => true)`, `# Plan\n\n${words}\n`));
  say("the desk has a notebook, the AI, a search key and a note with versions");

  // The phone joins with the short code, and both say whose the other is.
  await desk.settings("Sync");
  await desk.button("Mesh sync");
  await desk.button("Add a device");
  const code = await desk.until("the code", "return document.querySelector('.pair-code')?.innerText.includes('relay') && document.querySelector('.pairing-code').textContent");
  const browser = await chromium.launch({ args: ["--ignore-certificate-errors"] });
  closing.push(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: options.shots ? 2 : 1, hasTouch: true });
  phone = await context.newPage();
  phone.setDefaultTimeout(15_000);
  phone.on("console", (message) => heard.push(message.text()));
  phone.on("pageerror", (error) => heard.push(`error: ${error.message}`));
  await phone.goto(`http://localhost:${web}/`);
  await phone.getByRole("button", { name: "Join a synced notebook" }).click();
  const form = phone.getByRole("form", { name: "Join a synced notebook" });
  await form.getByLabel("Name of this device").fill("Phone");
  await form.locator(".pair-input").fill(code);
  await form.getByRole("button", { name: "Continue" }).click();
  await phone.getByText("Join Garden from Desk?").waitFor({ timeout: 40_000 });
  const join_ = phone.getByRole("button", { name: "Join", exact: true });
  assert.ok(await join_.isDisabled(), "whose device it is has to be said first");
  await shot("whose");
  await phone.getByRole("radio", { name: /^Mine/ }).check();
  await join_.click();
  await desk.until("the phone", "return document.querySelector(\"section[aria-label='Add a device'] h3\")?.textContent === 'Add Phone to your devices?'");
  assert.ok(await desk.run("return [...document.querySelectorAll('button')].find((button) => button.textContent === 'Add Phone').disabled"));
  await desk.shot("whose");
  await desk.click("//label[contains(@class,'own-choice')][contains(.,'Mine')]//input");
  await desk.button("Add Phone");
  await phone.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 60_000 });
  say("the phone joined");

  // It looks like the desk, without setting anything up.
  const phoneLook = () => phone.evaluate(() => { const { noteFont, density, uiSize, accent, bodySize, mode } = JSON.parse(localStorage.getItem("pkm-settings")); return { noteFont, density, uiSize, accent, bodySize, mode, shown: document.documentElement.dataset.density }; });
  const deskLook = () => desk.run("return JSON.parse(localStorage.getItem('pkm-settings'))");
  const look = await until("the desk's look on the phone", async () => { const now = await phoneLook(); return now.noteFont === "serif" && now.shown === now.density && now; });
  assert.deepEqual([look.density, look.shown, look.uiSize], ["comfortable", "comfortable", 13], "the interface size stays each device's own");
  assert.ok(await phone.evaluate(() => Object.keys(localStorage).some((name) => name.startsWith("pkm-line-mode:") && localStorage[name] === "full")), "the notebook's line width");
  const settings = async (section) => {
    await openPhoneSettings(phone);
    const dialog = phone.getByRole("dialog", { name: "Settings", exact: true });
    await dialog.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: section, exact: true }).click();
    return dialog;
  };
  const closeSettings = (dialog) => dialog.getByRole("button", { name: "Close settings" }).first().click();
  let dialog = await settings("Appearance");
  await dialog.getByText("Your settings are shared with your other devices.").waitFor();
  await shot("settings-shared");
  // A change on either follows by itself.
  await dialog.getByRole("radio", { name: "Teal" }).first().click();
  await until("the phone's accent on the desk", async () => (await deskLook()).accent === "teal");
  await desk.settings("Appearance");
  await desk.until("the shared line", "return document.querySelector('.settings-workspace').innerText.includes('Your settings are shared with your other devices.')");
  // The theme really changes for these, so its accent does as well.
  if (options.shots) for (const theme of ["Dark", "Light", "System"]) {
    await pick("Appearance", "Theme", theme);
    await until(`${theme} on the phone`, async () => (await phoneLook()).mode === theme.toLowerCase());
    if (theme !== "System") await writeFile(join(options.shots, `desktop-settings-shared-${theme.toLowerCase()}.png`), Buffer.from(await desk.call("GET", "/screenshot"), "base64"));
  }
  assert.equal((await deskLook()).uiSize, 15);
  await pick("Appearance", "Spacing", "Compact");
  await until("the desk's spacing on the phone", async () => (await phoneLook()).shown === "compact");
  // Settings of its own, and back.
  const own = dialog.getByRole("switch", { name: "Use own settings on this device" });
  await own.click();
  await dialog.getByRole("radio", { name: "Clay" }).first().click();
  await pick("Appearance", "Spacing", "Comfortable");
  await sleep(5000);
  assert.equal((await deskLook()).accent, "teal", "a phone with its own settings tells nobody");
  assert.deepEqual([(await phoneLook()).accent, (await phoneLook()).density], ["clay", "compact"], "and takes nothing");
  await own.scrollIntoViewIfNeeded();
  await shot("settings-own");
  await own.click();
  await until("the shared settings back on the phone", async () => { const now = await phoneLook(); return now.accent === "teal" && now.density === "comfortable"; });
  await closeSettings(dialog);
  await desk.closeSettings();
  say("the phone has the desk's settings, a change on either follows, and its own stay its own while it wants them");

  // And simply goes on: the AI answers there, with the desk's key.
  await openScreen(phone, "AI");
  const message = phone.getByRole("textbox", { name: "Message" });
  await message.waitFor({ timeout: 40_000 });
  assert.equal(await phone.getByRole("form", { name: "Use this here?" }).count(), 0, "nothing to answer first");
  first.calls.length = 0;
  const talk = async (words, answers) => {
    await message.fill(words);
    await phone.getByRole("button", { name: "Send message" }).click();
    // The note that is open goes along, and the phone asks for that itself.
    const pending = phone.locator(".ai-share.pending").getByRole("button", { name: "Send", exact: true });
    await until("the answer", async () => { if (await pending.count()) await pending.click(); return await phone.locator(".ai-msg.assistant").count() === answers && await phone.getByRole("button", { name: "Stop" }).count() === 0; });
  };
  await talk("Hello from the phone", 1);
  assert.deepEqual([...new Set(first.calls.filter((call) => call.phone).map((call) => call.key))], [KEYS.first]);
  await shot("chat");
  dialog = await settings("AI");
  assert.match(await dialog.innerText(), /was set up on Desk/, "an address on the desk itself may not work on the phone");
  await shot("ai");
  await dialog.getByRole("button", { name: "Close settings" }).first().click();
  assert.equal(await phone.evaluate(() => JSON.parse(localStorage.getItem("pkm-ai")).searcher), "tavily");
  await desk.closeSettings();
  await until("the phone's chat on the desk", () => desk.run(`return ${CHATS}.then((chats) => Object.entries(chats).some(([name, text]) => name.startsWith("pkm-ai-chats:") && text.includes("Hello from the phone")))`));
  say("the AI answers on the phone with the key from the desk, and the chat is on the desk");

  // Another address is asked about, and the key waits with it.
  await setUp(second.url, KEYS.second);
  await openScreen(phone, "AI");
  const ask = phone.getByRole("form", { name: "Use this here?" });
  await ask.waitFor({ timeout: 40_000 });
  assert.ok((await ask.innerText()).includes(second.url));
  await shot("changed-address");
  await talk("Still the old one?", 2);
  assert.ok(first.calls.some((call) => call.phone) && !second.calls.some((call) => call.phone), "the new address hears nothing before yes");
  await ask.getByRole("button", { name: "Use it here" }).click();
  await ask.waitFor({ state: "detached" });
  await talk("And now?", 3);
  assert.deepEqual([...new Set(second.calls.filter((call) => call.phone).map((call) => call.key))], [KEYS.second]);
  assert.ok(!first.calls.some((call) => call.key === KEYS.second));
  say("a changed address was asked about, and got its own key only after yes");

  // So is another search service; until the yes the phone searches with its own.
  await setSearch("exa", KEYS.search2);
  await ask.waitFor({ timeout: 40_000 });
  assert.match(await ask.innerText(), /Exa[^]*Tavily/);
  const searcher = () => phone.evaluate(() => JSON.parse(localStorage.getItem("pkm-ai")).searcher);
  assert.equal(await searcher(), "tavily");
  await shot("changed-search");
  dialog = await settings("Workspace");
  await dialog.getByRole("form", { name: "Use this here?" }).scrollIntoViewIfNeeded();
  await shot("changed-search-settings");
  await dialog.getByRole("form", { name: "Use this here?" }).getByRole("button", { name: "Use it here" }).click();
  await ask.waitFor({ state: "detached" });
  assert.equal(await searcher(), "exa");
  await dialog.getByText("The key is saved. It is never shown again.").waitFor();
  await dialog.getByRole("button", { name: "Close settings" }).first().click();
  // The other way round the desk is asked, and says no.
  await phone.evaluate(() => { localStorage.setItem("pkm-ai", JSON.stringify({ ...JSON.parse(localStorage.getItem("pkm-ai")), searcher: "searxng", searchUrl: "http://localhost:8888" })); });
  const asked_ = "[...document.querySelectorAll('.ai-ask')].find((one) => one.innerText.includes('localhost:8888'))";
  await desk.settings("Workspace");
  await desk.until("the question", `return !!${asked_}`);
  await desk.run(`${asked_}.scrollIntoView({ block: 'center' })`);
  await desk.shot("changed-search");
  await desk.button("Not on this device");
  await desk.until("no question", `return !${asked_}`);
  assert.equal(await desk.run("return JSON.parse(localStorage.getItem('pkm-ai')).searcher"), "exa");
  await desk.closeSettings();
  say("another search service was asked about on both, and replaced nothing before the yes");

  // Versions kept on the desk since before the phone was there.
  const historyOf = async () => {
    const more = phone.getByRole("button", { name: /^(More|Note menu|More actions)/ }).last();
    await more.click();
    await phone.getByRole("menuitem", { name: "Version history", exact: true }).click();
    return phone.getByRole("dialog", { name: "Version history" });
  };
  const readHere = (path) => phone.evaluate(async (path) => new TextDecoder().decode(await window.pkmSpike.store.readBytes(path)), path);
  await until("the note", async () => (await readHere("Plan.md")).includes("version three"));
  await toDock(phone);
  await openScreen(phone, "Home");
  await phone.getByRole("button", { name: "Find a note" }).click();
  await phone.keyboard.type("Plan");
  await phone.getByRole("option", { name: /^Plan/ }).or(phone.getByRole("button", { name: /^Plan/ })).first().click();
  await phone.getByText("version three").first().waitFor();
  let asks = 0;
  await phone.exposeFunction("versionAsked", () => { asks++; });
  await phone.evaluate(() => { const { host } = window.pkmSpike; const read = host.readDeviceVersion; host.readDeviceVersion = (...args) => { window.versionAsked(); return read(...args); }; });
  let history = await historyOf();
  const kept = history.locator(".history-revision[data-version-source=device]");
  await until("the desk's versions", async () => await kept.count() >= 1);
  assert.match(await kept.first().innerText(), /Desk/);
  assert.equal(asks, 0, "no text before a version is chosen");
  const revisions = await history.locator("[data-revision]").evaluateAll((all) => all.map((one) => one.dataset.revision));
  assert.equal(new Set(revisions).size, revisions.length, "each version once");
  await shot("versions");
  assert.equal(revisions.length, 3, "all three versions, though the phone never had the first two");
  await kept.last().click();
  await history.locator(".history-preview").getByText(/version (one|two)/).waitFor();
  const older = /version (one|two)/.exec(await history.locator(".history-preview").innerText())[0];
  assert.equal(asks, 1);
  await shot("version-of-the-desk");
  await history.getByRole("button", { name: "Restore this version" }).click();
  await until("the restored text", async () => (await readHere("Plan.md")).includes(older));
  await until("the restored text on the desk", async () => (await text(join(vault, "Plan.md"))).includes(older));
  // Restoring is a version like any other: the text before it is there to go back to.
  history = await historyOf();
  await until("the text before", async () => {
    for (const row of await history.locator(".history-revision").all()) {
      await row.click();
      await history.locator(".history-restore p").filter({ hasText: /./ }).waitFor();
      // Compared with now is another text beside it; the version itself is what counts.
      // The one that holds the text now has nothing to compare, and is shown whole.
      const whole = history.getByRole("button", { name: "Whole version" });
      if (await whole.count()) await whole.click();
      await sleep(400);
      if (await history.locator(".history-body").getByText("version three").count()) return true;
      await history.getByRole("button", { name: "All versions" }).click();
    }
  });
  await history.getByRole("button", { name: "Restore this version" }).click();
  await until("the undone text", async () => (await readHere("Plan.md")).includes("version three"));
  say("a version from the desk was listed, read when chosen, restored, and that was undone");

  // The desk is off.
  await desk.close();
  history = await historyOf();
  await history.getByText("Off or not reachable: Desk. Versions kept only there are not shown now.").waitFor({ timeout: 40_000 });
  assert.equal(await kept.count(), 0);
  await shot("versions-desk-off");
  await history.getByRole("button", { name: "Close" }).first().click();
  await openScreen(phone, "AI");
  await talk("The desk is off", 4);
  dialog = await settings("Editor");
  await dialog.getByRole("group", { name: "Text size" }).getByRole("button", { name: "18" }).click();
  await closeSettings(dialog);
  say("with the desk off the phone says so, and its AI goes on");

  // Back on, the desk catches up. Then the phone is removed.
  await desk.launch();
  await desk.until("the notebook", "return document.querySelector('header .subtitle')?.textContent === 'Garden'");
  await until("the chat written meanwhile", () => desk.run(`return ${CHATS}.then((chats) => Object.entries(chats).some(([name, text]) => name.startsWith("pkm-ai-chats:") && text.includes("The desk is off")))`), 90_000);
  await until("the text size set meanwhile", async () => (await deskLook()).bodySize === 18);
  await desk.settings("Sync");
  await desk.button("Mesh sync");
  await desk.until("whose the phone is", "return document.querySelector('.device-owner')?.textContent.includes('Yours.')");
  await desk.shot("devices");
  await desk.button("Remove Phone");
  await desk.until("the advice", "return document.querySelector('.device-keys-there')?.textContent.includes('Phone still knows your AI keys')");
  await desk.shot("remove");
  await desk.button("Remove device");
  await desk.until("the removal", "return document.querySelector('.device-list li[data-status=removed]') !== null");
  await setUp(second.url, KEYS.late);
  await pick("Editor", "Note font", "Mono");
  await desk.until("nobody left to share with", "return !document.body.innerText.includes('Shared with your other devices')");
  await phone.evaluate(() => dispatchEvent(new Event("online")));
  await sleep(8000);
  await phone.reload();
  await phone.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 60_000 });
  const answers = await phone.evaluate(async () => {
    const { host } = window.pkmSpike;
    const devices = await host.historyDevices();
    return Promise.all(devices.map(({ id }) => host.listDeviceVersions(id, "Plan.md").then((list) => list.length, (error) => error.code ?? "refused")));
  });
  assert.ok(answers.every((answer) => typeof answer === "string"), `a removed device got versions: ${answers}`);
  second.calls.length = 0;
  await openScreen(phone, "AI");
  await talk("Do I have the new key?", 5);
  assert.deepEqual([...new Set(second.calls.map((call) => call.key))], [KEYS.second], "a key made after the removal does not reach the phone");
  const left = await phoneLook();
  assert.deepEqual([left.noteFont, left.bodySize], ["serif", 18], "it keeps the settings it had and gets none set later");
  say("the removed phone gets no versions, not the new key and no settings");

  // Nothing secret is where it could be read.
  heard.push(await phone.evaluate(async () => {
    const found = [document.documentElement.outerHTML, JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })];
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise((done) => { indexedDB.open(name).onsuccess = (event) => done(event.target.result); });
      for (const store of db.objectStoreNames) for (const record of await new Promise((done) => { db.transaction(store).objectStore(store).getAll().onsuccess = (event) => done(event.target.result); })) {
        const show = (value) => value instanceof CryptoKey ? `key ${value.extractable}` : ArrayBuffer.isView(value) || value instanceof ArrayBuffer ? new TextDecoder("latin1").decode(value) : value && typeof value === "object" ? Object.values(value).map(show).join("\n") : String(value);
        found.push(show(record));
      }
      db.close();
    }
    const walk = async (folder) => { for await (const [, entry] of folder.entries()) if (entry.kind === "directory") await walk(entry); else found.push(await (await entry.getFile()).text()); };
    await walk(await navigator.storage.getDirectory());
    return found.join("\n");
  }));
  heard.push(await desk.run("return document.documentElement.outerHTML + JSON.stringify({ ...localStorage })"));
  assert.ok(!heard.some((entry) => entry.includes("key true")), "stored keys cannot be taken out");
  await desk.close();
  const files = (await readdir(work, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile() && !join(entry.parentPath, entry.name).startsWith(join(config, "keyring")));
  assert.ok(files.length > 10);
  for (const secret of [...Object.values(KEYS), code]) {
    assert.ok(!heard.some((entry) => entry.includes(secret)), "a secret can be read on a device");
    for (const entry of files) assert.ok(!(await readFile(join(entry.parentPath, entry.name)).catch(() => Buffer.alloc(0))).includes(secret), `a secret is in ${entry.name}`);
  }
  assert.deepEqual(heard.filter((entry) => entry.startsWith("error: ")), []);
  say("passed: no key in a file, a log, the page or readable storage");
} catch (error) {
  const folder = options.shots ?? tmpdir();
  await phone?.screenshot({ path: join(folder, "failed-phone.png") }).catch(() => {});
  if (session) {
    await writeFile(join(folder, "failed-desk.png"), Buffer.from(await desk.call("GET", "/screenshot").catch(() => ""), "base64"));
    console.error("desk:", (await desk.run("return document.body.innerText").catch(() => "")).replace(/\s+/g, " ").slice(560, 1800));
  }
  console.error("phone:", (await phone?.locator("body").innerText().catch(() => "") ?? "").replace(/\s+/g, " ").slice(0, 900));
  for (const line of heard.filter((entry) => entry.length < 500).slice(-10)) console.error(Object.values(KEYS).reduce((all, key) => all.replaceAll(key, "KEY"), line));
  throw error;
} finally {
  await desk.close();
  for (const close of closing.reverse()) await Promise.resolve(close()).catch(() => {});
  await rm(work, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(0);
