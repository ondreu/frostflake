#!/usr/bin/env node
// Drives the native desktop window with `--mesh` (serverless sync) through
// tauri-driver, against a second device run by the `pkm-mesh` CLI, on
// synthetic vaults.
//
// Example, from the repository root, inside a graphical session (Xvfb works):
//   npm --prefix apps/desktop run build
//   cargo build --locked --features custom-protocol --manifest-path apps/desktop/src-tauri/Cargo.toml
//   cargo build -p pkm-mesh-native
//   tauri-driver &   # listens on 127.0.0.1:4444
//   node scripts/desktop_mesh.mjs apps/desktop/src-tauri/target/debug/pkm-desktop target/debug
//
// Setup: the desktop creates the vault's mesh, pairs a laptop, and the
// laptop pairs a phone, which never meets the desktop. Checks: the window
// syncs the laptop's vault byte for byte and the pill says "Synced"; the
// laptop's later edit arrives; Settings → Sync draws the device map with
// the laptop seen recently over the local network (an accent line) and its
// fingerprint, the phone never seen from here (a dashed line) and added by
// the laptop; no full key or address appears on the page; a second app on
// the same mesh device stops with the owner-lock message.
import { ARRIVE } from "./desktop_still.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [desktopBinary, binaries] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary && binaries, "usage: desktop_mesh.mjs PKM_DESKTOP BINARY_DIR");
const mesh = join(binaries, "pkm-mesh");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const fixture = JSON.parse(await readFile(join(root, "scripts/fixtures/web_fixture.json"), "utf8")).files;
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
  async css(selector) {
    return (await this.call("POST", "/element", { using: "css selector", value: selector }))[ELEMENT];
  }
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); }
  async click(element) {
    await this.call("POST", "/execute/sync", { script: ARRIVE, args: [] });
    return this.call("POST", `/element/${element}/click`, {});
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
    const pill = await this.run("return document.querySelector('.sync-state')?.textContent ?? ''");
    throw new Error(`Timed out waiting for ${script} ${JSON.stringify(args)} (pill: ${pill})`);
  }
}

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

function run(...args) {
  const options = typeof args[0] === "object" ? args.shift() : {};
  const result = spawnSync(mesh, args, { encoding: "utf8", ...options });
  assert.equal(result.status, 0, `pkm-mesh ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/** Starts `pkm-mesh` with `args`; resolves with the process and the lines it printed up to `until`. */
function start(args, until) {
  const child = spawn(mesh, args, { stdio: ["ignore", "pipe", "pipe"] });
  const lines = [];
  return new Promise((done, fail) => {
    const reader = createInterface({ input: child.stdout });
    reader.on("line", (line) => {
      lines.push(line);
      if (until.test(line)) done({ child, lines });
    });
    child.once("exit", (code) => fail(new Error(`pkm-mesh ${args[0]} exited (${code}): ${lines.join(" | ")}`)));
  });
}

/** `member` pairs a new device named `name` (approved at once). */
async function pair(member, joiner, name) {
  const { child, lines } = await start(["pair", "--state", member.state, "--vault", member.vault,
    "--listen", "127.0.0.1:0", "--allow-write", "--yes"], /^listening on /);
  const code = lines.find((line) => line.startsWith("pairing code: ")).slice("pairing code: ".length);
  const address = lines.find((line) => line.startsWith("listening on ")).slice("listening on ".length);
  const joined = run({ input: `${code}\n` }, "join", "--state", joiner.state, "--vault", joiner.vault,
    "--peer", address, "--name", name, "--allow-write", "--yes");
  await new Promise((done) => child.once("exit", done));
  return joined;
}

/** The full device keys a `create` or `join` output names. */
const keysIn = (output) => [...output.matchAll(/[0-9a-f]{64}/g)].map((match) => match[0]);

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-mesh-"));
let session;
const children = [];
try {
  const device = async (name) => {
    const state = join(workspace, `${name}.mesh`);
    const vault = join(workspace, name);
    await mkdir(state, { mode: 0o700 });
    await chmod(state, 0o700);
    await mkdir(vault);
    return { state, vault };
  };
  const [desktop, laptop, phone] = [await device("desktop"), await device("laptop"), await device("phone")];
  const keys = keysIn(run("create", "--state", desktop.state, "--name", "Desktop", "--kit-file", join(workspace, "kit")));
  keys.push(...keysIn(await pair(desktop, laptop, "Laptop")));
  keys.push(...keysIn(await pair(laptop, phone, "Phone")));
  assert.equal(keys.length, 3, "create and join name each device's key");
  for (const [path, text] of Object.entries(fixture)) {
    await mkdir(dirname(join(laptop.vault, path)), { recursive: true });
    await writeFile(join(laptop.vault, path), text);
  }
  const visible = Object.keys(fixture).filter((path) => !path.startsWith(".")).sort();

  const running = await start(["run", "--state", laptop.state, "--vault", laptop.vault,
    "--listen", "127.0.0.1:0", "--allow-write", "--interval", "2"], /^listening on /);
  children.push(running.child);
  const laptopAddress = running.lines.at(-1).slice("listening on ".length);

  const settings = join(workspace, "desktop-mesh.json");
  await writeFile(settings, JSON.stringify({
    state: desktop.state, listen: "127.0.0.1:0", peers: [laptopAddress], interval: 2,
  }));
  await chmod(settings, 0o600);
  const wrapper = join(workspace, "pkm-desktop-test");
  await writeFile(wrapper, `#!/bin/sh\nexport PKM_CONFIG_DIR='${join(workspace, "config")}'\n`
    + `exec '${desktopBinary}' '${desktop.vault}' --allow-write --mesh '${settings}'\n`);
  await chmod(wrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  const window = new Window(session);

  // 1. The laptop's vault arrives byte for byte; the pill says Synced.
  await window.until("return document.querySelector('.sync-state')?.textContent === 'Synced'");
  for (let attempt = 0; attempt < 100; attempt++) {
    if (Object.keys(await files(desktop.vault)).length === visible.length) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.deepEqual(await files(desktop.vault), await files(laptop.vault));
  assert.deepEqual(Object.keys(await files(desktop.vault)).sort(), visible);

  // 2. An edit on the laptop arrives in a later round.
  await writeFile(join(laptop.vault, "Inbox/From the laptop.md"), "# From the laptop\n");
  for (let attempt = 0; attempt < 100 && !(await files(desktop.vault))["Inbox/From the laptop.md"]; attempt++) {
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.equal((await files(desktop.vault))["Inbox/From the laptop.md"], Buffer.from("# From the laptop\n").toString("hex"));

  // 3. Settings → Sync: the device map.
  await window.click(await window.css(".sync-state"));
  await window.until("return [...document.querySelectorAll('.settings-workspace button')].some((button) => button.textContent.trim() === 'Mesh sync')");
  await window.run(`[...document.querySelectorAll('.settings-workspace button')]
    .find((button) => button.textContent.trim() === 'Mesh sync').click()`);
  await window.until("return document.querySelectorAll('.settings-workspace .device-list li').length === 3");
  const rows = await window.run(`return [...document.querySelectorAll('.device-list li')].map((li) =>
    [li.querySelector('.device-name').textContent, li.querySelector('.device-contact')?.textContent ?? '',
     li.querySelector('.device-added')?.textContent ?? ''])`);
  assert.deepEqual(rows, [
    ["Desktop (this device)", "", "First device, set up with the recovery kit"],
    ["Laptop", rows[1][1], "Added by Desktop"],
    ["Phone", "Not seen from this device yet", "Added by Laptop"],
  ]);
  assert.match(rows[1][1], /^Synced (just now|1 min ago) over the local network$/);
  // The laptop's fingerprint is the start of its key, in groups of four.
  const fingerprint = await window.run("return document.querySelectorAll('.device-keys .device-fingerprint')[1].textContent");
  assert.equal(fingerprint, keys[1].slice(0, 16).match(/.{4}/g).join(" "));
  const edges = await window.run("return [...document.querySelectorAll('.map-edge')].map((e) => e.dataset.kind).sort()");
  assert.deepEqual(edges, ["active", "never"]);
  const label = await window.run("return document.querySelector('.map-picture').getAttribute('aria-label')");
  assert.equal(label, "Device map: Desktop (this device) and 2 other devices, 1 seen recently");
  if (process.env.PKM_SCREENSHOT_DIR) {
    const png = await window.call("GET", "/screenshot");
    await writeFile(join(process.env.PKM_SCREENSHOT_DIR, "desktop-device-map.png"), Buffer.from(png, "base64"));
  }
  // Nothing that locates or identifies a device in full.
  const page = await window.run("return document.body.innerText + document.body.innerHTML");
  for (const secret of [...keys, laptopAddress, desktop.state]) {
    assert.ok(!page.includes(secret), `the page shows ${secret}`);
  }

  // 4. A second app on the same mesh device stops at once and says why.
  const second = spawnSync(desktopBinary, [desktop.vault, "--allow-write", "--mesh", settings],
    { encoding: "utf8", timeout: 30_000 });
  assert.notEqual(second.status, 0, "a second owner of the mesh device must not start");
  assert.match(second.stderr, /another process has this device open \(stop it first, or use that one\)/);

  // 5. Settings → Vault → Switch vault: the mesh stops and releases the
  // device before the welcome screen shows, so another process can use it.
  await window.run(`[...document.querySelectorAll('.settings-workspace .set-nav button')]
    .find((button) => button.textContent === 'Vault').click()`);
  await window.until("return document.querySelector('.vault-settings-view h3')?.textContent === 'desktop'");
  await window.run(`[...document.querySelectorAll('.vault-settings-view button')]
    .find((button) => button.textContent === 'Switch vault…').click()`);
  await window.until("return document.querySelector('.welcome-head h1')?.textContent === 'Frostflake'");
  const devices = run("devices", "--state", desktop.state);
  assert.match(devices, /Laptop/);

  console.log("Desktop mesh checks passed: the laptop's vault synced byte for byte and a later edit arrived, "
    + "the pill said Synced, and the device map showed the laptop seen recently over the local network with its "
    + "fingerprint, the phone added by the laptop and never seen from here, with no full key or address on the page; "
    + "a second app on the same mesh device stopped with the owner-lock message; Switch vault stopped the mesh and released the device.");
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
  for (const child of children) child.kill("SIGKILL");
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
