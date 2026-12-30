#!/usr/bin/env node
// Sync between devices set up in the desktop's Settings → Sync, with no
// settings file: through tauri-driver, a private app configuration folder
// (`PKM_CONFIG_DIR`), the folder picker answered by `PKM_TEST_PICK_FOLDER`,
// the save dialog by `PKM_TEST_SAVE_FILE`, listening on 127.0.0.1 with
// discovery off (`PKM_TEST_MESH_HOST`, `PKM_TEST_MESH_DISCOVERY`), and the
// other devices played by `pkm-mesh`, on synthetic vaults.
//
// Example, from the repository root, inside a graphical session (Xvfb works):
//   npm --prefix apps/desktop run build
//   cargo build --locked --features custom-protocol --manifest-path apps/desktop/src-tauri/Cargo.toml
//   cargo build --locked -p pkm-mesh-native
//   tauri-driver &   # listens on 127.0.0.1:4444
//   node scripts/desktop_mesh_setup.mjs apps/desktop/src-tauri/target/debug/pkm-desktop target/debug
//
// Checks:
// 1. First device: a new vault sets up sync with the recovery kit; wrong
//    words are refused, the right ones create the group; the words are gone
//    from the page afterwards and in no file of the app's configuration.
// 2. Add a device: the desktop shows a QR code; `pkm-mesh join` gets what
//    the app's own reader sees in it; the desktop asks to approve "Laptop" with its fingerprint; once approved,
//    the laptop has the desktop's notes byte for byte and the device map
//    lists it.
// 3. After a restart the vault opens from Recent vaults and syncs again
//    without any setup.
// 4. Join: a second app configuration with no vault joins a `pkm-mesh pair`
//    member from the start screen by its short code; the notebook appears in
//    the chosen folder byte for byte. A mistyped code is told at once.
// 5. Saving the kit: a third vault saves the kit to a file (0600, the words
//    shown) and creates its group; an existing file is refused.
import { ARRIVE } from "./desktop_still.mjs";
import { scanShownCode } from "./desktop_pairing.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

const [desktopBinary, binaries] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary && binaries, "usage: desktop_mesh_setup.mjs PKM_DESKTOP BINARIES_DIR");
const mesh = join(binaries, "pkm-mesh");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";

async function webdriver(method, path, body) {
  const response = await fetch(`${driver}${path}`, {
    method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`);
  return value;
}

class Window {
  constructor(id) { this.id = id; }
  call(method, path, body) { return webdriver(method, `/session/${this.id}${path}`, body); }
  async find(using, value) {
    // Wait up to 10 s for the element: React may not have rendered it yet.
    for (let attempt = 0; ; attempt++) {
      try { return (await this.call("POST", "/element", { using, value }))[ELEMENT]; } catch (error) {
        if (attempt >= 100 || !/no such element|no such frame|before the unload event/.test(String(error))) {
          if (attempt >= 100) error.message += `; looking for ${value}; page: ${(await this.run("return document.body.innerText")).replace(/\s+/g, " ").slice(-700)}`;
          throw error;
        }
      }
      await new Promise((done) => setTimeout(done, 100));
    }
  }
  css(selector) { return this.find("css selector", selector); }
  button(text) { return this.find("xpath", `//button[normalize-space()='${text}']`); }
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); }
  async click(element) {
    await this.call("POST", "/execute/sync", { script: ARRIVE, args: [] });
    return this.call("POST", `/element/${element}/click`, {});
  }
  type(element, text) { return this.call("POST", `/element/${element}/value`, { text }); }
  clear(element) { return this.call("POST", `/element/${element}/clear`, {}); }
  async fill(selector, text) {
    const element = await this.css(selector);
    await this.clear(element);
    await this.type(element, text);
  }
  async until(script, ...args) {
    for (let attempt = 0; attempt < 300; attempt++) {
      // A click can reload the page while we poll; those errors mean "not yet".
      let value;
      try { value = await this.run(script, ...args); } catch (error) {
        if (!/no such frame|before the unload event|stale element/.test(String(error))) throw error;
      }
      if (value) return value;
      await new Promise((done) => setTimeout(done, 100));
    }
    const text = await this.run("return document.body.innerText");
    throw new Error(`Timed out waiting for ${script} ${JSON.stringify(args)}; page: ${text.slice(0, 600)}`);
  }
}

/** With `PKM_SCREENSHOT_DIR`, saves what the window shows (for a look). */
async function snap(window, name) {
  if (!process.env.PKM_SCREENSHOT_DIR) return;
  const png = await window.call("GET", "/screenshot");
  await writeFile(join(process.env.PKM_SCREENSHOT_DIR, `${name}.png`), Buffer.from(png, "base64"));
}

/** Every file under `directory` outside hidden folders, as hex. */
async function files(directory) {
  const result = {};
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(directory, path);
    if (entry.isFile() && !name.split("/").some((part) => part.startsWith("."))) {
      result[name] = (await readFile(path)).toString("hex");
    }
  }
  return result;
}

/** Whether two `files()` maps hold the same paths with the same bytes. */
function sameFiles(a, b) {
  const keys = Object.keys(a).sort();
  return keys.join("\n") === Object.keys(b).sort().join("\n") && keys.every((key) => a[key] === b[key]);
}

/**
 * Every byte of every file under `directory`, as text, for secret checks.
 * The app may rename a temporary file into place while this reads; the scan
 * then starts again, so the renamed file is never left out.
 */
async function allText(directory) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      let text = "";
      for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
        if (entry.isFile()) text += (await readFile(join(entry.parentPath, entry.name))).toString("latin1");
      }
      return text;
    } catch (error) {
      if (error.code !== "ENOENT" || attempt === 20) throw error;
      await new Promise((done) => setTimeout(done, 100));
    }
  }
}

async function waitFor(check, what, tries = 100) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function run(...args) {
  const result = spawnSync(mesh, args, { encoding: "utf8" });
  assert.equal(result.status, 0, `pkm-mesh ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/** Starts `pkm-mesh` with `args`, typing `input`; resolves with the process and the lines it printed up to `until`. */
function start(args, until, input = "") {
  const child = spawn(mesh, args, { stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.end(`${input}\n`);
  children.push(child);
  const lines = [];
  let errors = "";
  child.stderr.on("data", (chunk) => { errors += chunk; });
  const exited = new Promise((done) => child.once("exit", (code) => done(code)));
  const ready = new Promise((done, fail) => {
    let buffer = "";
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      const parts = buffer.split("\n");
      buffer = parts.pop();
      for (const line of parts) {
        lines.push(line);
        if (until.test(line)) done();
      }
    });
    child.once("exit", (code) => fail(new Error(`pkm-mesh ${args[0]} exited with ${code}: ${errors}`)));
  });
  return { child, lines, ready, exited, errors: () => errors };
}

const CODE_SHOWN = "return /^[0-9A-Z]{3}-[0-9A-Z]{3}-[0-9A-Z]{3}$/.test(document.querySelector('.pairing-code')?.textContent ?? '')";

async function freePort() {
  const socket = createSocket("udp4");
  await new Promise((done) => socket.bind(0, "127.0.0.1", done));
  const { port } = socket.address();
  await new Promise((done) => socket.close(done));
  return port;
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-mesh-setup-"));
const children = [];
let session;

/** Starts the desktop with no vault, app config `config`, picker answers, and test sync settings. */
async function launch(config, pick, saveFile = join(workspace, "unused-kit.txt"), discovery = "off") {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
  const wrapper = join(workspace, `pkm-desktop-${Date.now()}`);
  await writeFile(wrapper, "#!/bin/sh\n"
    + `export PKM_CONFIG_DIR='${config}'\n`
    + `export PKM_TEST_KEYRING_DIR='${config}/keyring'\n`
    + `export PKM_TEST_PICK_FOLDER='${pick}'\n`
    + `export PKM_TEST_SAVE_FILE='${saveFile}'\n`
    + "export PKM_TEST_MESH_HOST=127.0.0.1\n"
    + `export PKM_TEST_MESH_DISCOVERY=${discovery}\n`
    + `exec '${desktopBinary}' 2>>'${join(config + ".log")}'\n`);
  await chmod(wrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  return new Window(session);
}

/** On the welcome screen: creates a vault named `name` in the picked folder. */
async function createVault(window, name) {
  await window.until("return document.querySelector('.welcome h1')?.textContent === 'Frostflake'");
  await window.click(await window.css('button.welcome-choice[aria-label^="New notebook"]'));
  await window.fill("form.welcome-card input:not([type])", name);
  await window.click(await window.button("Choose a folder…"));
  await window.until("return document.querySelector('.welcome-location') !== null");
  await window.click(await window.button("Create notebook"));
  await window.until("return document.querySelector('header .subtitle')?.textContent === arguments[0]", name);
}

async function openSync(window) {
  await window.click(await window.css(".side-foot button[aria-label='Settings']"));
  await window.until("return document.querySelector('.settings-workspace') !== null");
  await window.run(`[...document.querySelectorAll('.settings-workspace .set-nav button')]
    .find((button) => button.textContent === 'Sync').click()`);
}

/** Settings → Sync → Mesh sync, named `name`; returns the kit's words and asked positions. */
async function beginGroup(window, name) {
  await openSync(window);
  await window.click(await window.button("Mesh sync"));
  await window.click(await window.button("Set up sync on this device"));
  await window.fill("form[aria-label='Set up the first device'] input", name);
  await window.click(await window.button("Continue"));
  await window.until("return document.querySelectorAll('.kit-words li').length === 24");
  return window.run("return [...document.querySelectorAll('.kit-words li')].map((li) => li.textContent)");
}

try {
  const places = join(workspace, "Documents");
  await mkdir(places);
  const desktopConfig = join(workspace, "desktop-config");

  // 1. First device, with the recovery kit typed back.
  let window = await launch(desktopConfig, places);
  await createVault(window, "Notes");
  const vault = join(places, "Notes");
  await mkdir(join(vault, "Projects"), { recursive: true }); // a new vault is seeded with Projects/
  await writeFile(join(vault, "Projects", "Pump.md"), "# Pump\r\n\r\nCheck the seals.\r\n");
  await writeFile(join(vault, "Inbox.md"), "\uFEFF- [ ] Call the plumber\n");
  const words = await beginGroup(window, "Desktop");
  assert.equal(new Set(words).size > 1, true);
  await window.click(await window.button("I wrote them down"));
  await window.until("return document.querySelectorAll(\"form[aria-label='Check the recovery kit'] input\").length === 3");
  const asked = await window.run(`return [...document.querySelectorAll("form[aria-label='Check the recovery kit'] label")]
    .map((label) => Number(label.textContent.match(/Word (\\d+)/)[1]))`);
  assert.equal(new Set(asked).size, 3);
  const inputs = "form[aria-label='Check the recovery kit'] input";
  // A wrong word is refused and nothing is created.
  for (const [index, position] of asked.entries()) {
    const word = index === 1 ? (words[position - 1] === "zoo" ? "abandon" : "zoo") : words[position - 1];
    await window.run(`const input = document.querySelectorAll(arguments[0])[arguments[1]];
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, arguments[2]);
      input.dispatchEvent(new Event('input', { bubbles: true }));`, inputs, index, word);
  }
  await window.click(await window.button("Finish setup"));
  await window.until("return document.querySelector(\"form[aria-label='Check the recovery kit'] [role=alert]\")?.textContent.includes('do not match')");
  // The right words, in any case and with spaces, create the group.
  for (const [index, position] of asked.entries()) {
    await window.run(`const input = document.querySelectorAll(arguments[0])[arguments[1]];
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, arguments[2]);
      input.dispatchEvent(new Event('input', { bubbles: true }));`, inputs, index, ` ${words[position - 1].toUpperCase()} `);
  }
  await window.click(await window.button("Finish setup"));
  await window.until("return document.querySelector('.settings-workspace .device-list li .device-name')?.textContent === 'Desktop (this device)'");
  await window.until("return document.querySelector('.sync-state') !== null");
  // The words left the page with the kit (and the app's memory with it).
  assert.equal(await window.run("return document.querySelector('.kit-words')"), null);
  assert.ok(!(await window.run("return document.body.innerText")).includes(words.slice(0, 4).join("\n")));
  const configText = await allText(desktopConfig);
  assert.ok(!configText.includes(words.join(" ")), "the recovery kit is in the app configuration");
  const known = JSON.parse(await readFile(join(desktopConfig, "vaults.json"), "utf8"));
  const syncDir = join(desktopConfig, "vaults", known[0].id);
  assert.ok((await stat(join(syncDir, "mesh.json"))).isFile());
  assert.equal((await stat(join(syncDir, "mesh.json"))).mode & 0o777, 0o600);
  assert.equal((await stat(join(syncDir, "mesh"))).mode & 0o777, 0o700);

  // 2. Group creation already opened the pairing window; the laptop types
  // the code and the desktop approves it. Never capture a screen with a code.
  await window.until(CODE_SHOWN);
  const code = await scanShownCode(window);
  const laptop = { state: join(workspace, "laptop.mesh"), vault: join(workspace, "Laptop") };
  await mkdir(laptop.vault);
  const joining = start(["join", "--state", laptop.state, "--vault", laptop.vault,
    "--name", "Laptop", "--allow-write", "--yes"], /^joined; this device is /, code);
  await window.until("return document.querySelector(\"section[aria-label='Add a device'] h3\")?.textContent === 'Add Laptop to your devices?'");
  const shown = await window.run("return document.querySelector(\"section[aria-label='Add a device'] .device-fingerprint\").textContent");
  await snap(window, "desktop-approve-device");
  await window.click(await window.css(".own-choice input")); // Mine
  await window.click(await window.button("Add Laptop"));
  await joining.ready;
  assert.equal(await joining.exited, 0, joining.errors());
  const laptopKey = joining.lines.find((line) => line.startsWith("joined; this device is ")).slice(-64);
  assert.equal(shown, laptopKey.slice(0, 16).match(/.{4}/g).join(" "));
  const desktopFiles = await files(vault);
  const laptopFiles = await files(laptop.vault);
  assert.deepEqual(laptopFiles, desktopFiles);
  // Check a type's own template as well as both probe-created notes.
  for (const path of ["Inbox.md", "Projects/Pump.md", "Templates/Note.md"]) {
    assert.ok(Object.hasOwn(desktopFiles, path), `${path} exists on the desktop`);
    assert.equal(laptopFiles[path], desktopFiles[path], `${path} reached the laptop byte for byte`);
  }
  await window.until("return document.querySelector(\"section[aria-label='Add a device'] [role=status]\")?.textContent === 'Laptop was added. It now syncs with your devices.'");
  await window.until("return [...document.querySelectorAll('.device-list .device-name')].some((name) => name.textContent === 'Laptop')");
  await window.click(await window.button("Done"));
  await window.until("return document.querySelector('.pairing-code') === null");

  // 3. After a restart the vault opens from the list and syncs by itself:
  // the laptop's next session with it brings a new note in.
  window = await launch(desktopConfig, places);
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Notes'");
  await window.until("return document.querySelector('.sync-state') !== null");
  await openSync(window);
  await window.click(await window.button("Mesh sync"));
  await window.until("return [...document.querySelectorAll('.device-list .device-name')].some((name) => name.textContent === 'Laptop')");
  // The page never shows where the desktop listens; the test reads its log.
  const log = await readFile(desktopConfig + ".log", "utf8");
  const desktopAddress = [...log.matchAll(/serverless sync, listening on (127\.0\.0\.1:\d+)/g)].at(-1)[1];
  await writeFile(join(laptop.vault, "From the laptop.md"), "Written on the laptop.\n");
  run("sync", "--state", laptop.state, "--vault", laptop.vault, "--peer", desktopAddress, "--allow-write");
  await waitFor(async () => (await files(vault))["From the laptop.md"] !== undefined, "the laptop's note on the desktop");
  assert.deepEqual(await files(vault), await files(laptop.vault));

  // Sync is turned off and on again: the setup stays, nothing goes over
  // meanwhile, and what both sides wrote then meets.
  await window.click(await window.button("Turn off sync on this device"));
  await window.until("return [...document.querySelectorAll('.sync-setup p')].some((line) => line.textContent === 'Sync is off on this device.')");
  await writeFile(join(vault, "While off.md"), "Written on the desktop while sync was off.\n");
  await writeFile(join(laptop.vault, "Meanwhile.md"), "Written on the laptop meanwhile.\n");
  const starts = async () => [...(await readFile(desktopConfig + ".log", "utf8")).matchAll(/serverless sync, listening on (127\.0\.0\.1:\d+)/g)];
  const before = (await starts()).length;
  assert.equal((await files(vault))["Meanwhile.md"], undefined);
  await window.click(await window.button("Sync through Mesh sync"));
  await window.until("return [...document.querySelectorAll('.device-list .device-name')].some((name) => name.textContent === 'Laptop')");
  await waitFor(async () => (await starts()).length > before, "the mesh to start again");
  run("sync", "--state", laptop.state, "--vault", laptop.vault, "--peer", (await starts()).at(-1)[1], "--allow-write");
  await waitFor(async () => (await files(vault))["Meanwhile.md"] !== undefined, "the laptop's note after sync was turned on again");
  assert.equal(await readFile(join(laptop.vault, "While off.md"), "utf8"), "Written on the desktop while sync was off.\n");
  assert.deepEqual(await files(vault), await files(laptop.vault));
  await window.run(`document.querySelector('.settings-workspace button[aria-label="Close settings"]')?.click()`);

  // 4. Join from the start screen, with no notebook yet: the code is typed,
  // and the laptop is found by calling on the (loopback) network.
  const otherConfig = join(workspace, "phone-config");
  const otherPlaces = join(workspace, "Phone");
  await mkdir(otherPlaces);
  const port = await freePort();
  const pairing = start(["pair", "--state", laptop.state, "--vault", laptop.vault, "--listen", "127.0.0.1:0",
    "--name", "Shared notes", "--discover", String(port), "--announce", `127.0.0.1:${port}`, "--allow-write", "--yes"], /^listening on /);
  await pairing.ready;
  const pairCode = pairing.lines.find((line) => line.startsWith("pairing code: ")).slice("pairing code: ".length);
  window = await launch(otherConfig, otherPlaces, undefined, port);
  await window.until("return document.querySelector('.welcome h1')?.textContent === 'Frostflake'");
  await window.click(await window.css('button.welcome-choice[aria-label="Join a synced notebook"]'));
  const form = "form[aria-label='Join a synced notebook']";
  // A slip of one character is told at once, without a search.
  const slip = pairCode.slice(0, -1) + (pairCode.endsWith("A") ? "B" : "A");
  await window.fill(`${form} .pair-input`, slip);
  await window.fill(`${form} input[required]`, "Phone");
  await window.click(await window.button("Continue"));
  await window.until(`return document.querySelector("${form} [role=alert]") !== null`);
  await window.fill(`${form} .pair-input`, pairCode.toLowerCase());
  await window.click(await window.button("Continue"));
  await window.until("return document.querySelector('.pair-join h3')?.textContent === 'Join Shared notes from Laptop?'");
  assert.deepEqual(await readdir(otherPlaces), [], "nothing is made before the user says yes");
  await window.click(await window.button("Change…"));
  await window.until("return document.querySelector('.pair-place span')?.textContent.endsWith(arguments[0])", join(otherPlaces, "Shared notes"));
  await snap(window, "desktop-join");
  await window.click(await window.css(".own-choice input")); // Mine
  await window.click(await window.button("Join"));
  assert.equal(await pairing.exited, 0, pairing.errors());
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Shared notes'");
  const joined = join(otherPlaces, "Shared notes");
  await waitFor(async () => sameFiles(await files(joined), await files(laptop.vault)), "the laptop's notes in the joined notebook");
  assert.deepEqual(await files(joined), await files(laptop.vault));
  await openSync(window);
  await window.click(await window.button("Mesh sync"));
  await window.until("return [...document.querySelectorAll('.device-list .device-name')].some((name) => name.textContent === 'Phone (this device)')");

  // 5. Saving the kit to a file instead of typing words.
  const thirdConfig = join(workspace, "third-config");
  const thirdPlaces = join(workspace, "Third");
  await mkdir(thirdPlaces);
  const kitFile = join(workspace, "Recovery kit.txt");
  await writeFile(kitFile, "already here\n");
  window = await launch(thirdConfig, thirdPlaces, kitFile);
  await createVault(window, "Third");
  const thirdWords = await beginGroup(window, "Tablet");
  await window.click(await window.button("Save to a file and finish…"));
  await window.until("return document.querySelector(\"section[aria-label='Recovery kit'] [role=alert]\")?.textContent.includes('already exists')");
  assert.equal(await readFile(kitFile, "utf8"), "already here\n");
  await rm(kitFile);
  await window.click(await window.button("Save to a file and finish…"));
  await window.until("return document.querySelector('.settings-workspace .device-list li .device-name')?.textContent === 'Tablet (this device)'");
  assert.equal((await stat(kitFile)).mode & 0o777, 0o600);
  assert.ok((await readFile(kitFile, "utf8")).includes(thirdWords.join(" ")));
  assert.ok(!(await allText(thirdConfig)).includes(thirdWords.join(" ")));

  console.log("Desktop mesh setup checks passed: a new vault set up sync with its recovery kit (wrong words refused, "
    + "the words gone from the page and the app configuration afterwards), added a laptop by code with approval and "
    + "fingerprint (its vault byte for byte), restarted into syncing without setup, a second app configuration joined "
    + "the group from the start screen by its short code (the notes byte for byte), and a third saved the kit to a new private file.");
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
  for (const child of children) child.kill("SIGKILL");
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}