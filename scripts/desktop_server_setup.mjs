#!/usr/bin/env node
// The server-sync setup window check: two desktop windows and a local
// pkm-sync-server. The first window creates a vault and claims the server
// with its setup code and recovery kit; the second joins by the link and
// code shown by Add a device. A note crosses both ways byte for byte, then
// the first removes the second and the second shows the plain removed state.
import { ARRIVE } from "./desktop_still.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import http from "node:http";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { setControlledInput } from "./desktop_input.mjs";

const [desktopBinary, binaries] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary && binaries, "usage: desktop_server_setup.mjs PKM_DESKTOP BINARIES_DIR");
const serverBinary = join(binaries, "pkm-sync-server");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const secondPort = 4500 + (process.pid % 1000);
const secondDriverUrl = process.env.TAURI_DRIVER_URL_SECOND ?? `http://127.0.0.1:${secondPort}`;
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const KIT_PASSPHRASE = "a desktop kit passphrase for the synthetic restore";
const screenshotDir = process.env.PKM_SCREENSHOT_DIR;
async function snap(window, name) {
  if (!screenshotDir) return;
  await mkdir(screenshotDir, { recursive: true });
  const png = await window.call("GET", "/screenshot");
  await writeFile(join(screenshotDir, `${name}.png`), Buffer.from(png, "base64"));
}
let secondDriverProcess;

function webdriver(method, path, body, base = driver) {
  const request = fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body && JSON.stringify(body),
  }).then(async (response) => {
    const { value } = await response.json();
    if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`);
    return value;
  });
  return request;
}

class Window {
  constructor(id, base = driver) { this.id = id; this.base = base; }
  call(method, path, body) { return webdriver(method, `/session/${this.id}${path}`, body, this.base); }
  async find(using, value) {
    // Wait up to 10 s for the element: React may not have rendered it yet.
    for (let attempt = 0; ; attempt++) {
      try { return (await this.call("POST", "/element", { using, value }))[ELEMENT]; } catch (error) {
        if (attempt >= 100 || !/no such element|no such frame|before the unload event/.test(String(error))) throw error;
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
    const holds = `return document.querySelector(arguments[0])?.value === arguments[1]`;
    // A late render can put the suggested text back after clear(): the laptop
    // was then called "vmLaptop". The text is in only once the field shows it alone.
    for (let attempt = 0; attempt < 5; attempt++) {
      const element = await this.css(selector);
      await this.clear(element);
      if (!await this.run(holds, selector, "")) continue;
      await this.type(element, text);
      if (await this.run(holds, selector, text)) return;
    }
    throw new Error(`${selector} did not take the typed text`);
  }
  /**
   * Presses a button of a form or section and waits for `done`. Three times in CI
   * nothing followed, and the page did not say why. So this does: whether the
   * click arrived, and what the form was doing. It is clicked again only when
   * the page never got a click, which is the driver's doing and not the app's.
   */
  async press(within, label, done) {
    await this.run(`window.pressed = 0;
      document.addEventListener("click", (event) => {
        if (event.target.closest?.("button")?.textContent === arguments[0]) window.pressed += 1;
      }, { capture: true, once: true });`, label);
    await this.click(await this.button(label));
    await new Promise((later) => setTimeout(later, 1_500));
    if (!await this.run("return window.pressed") && !await this.run(done)) {
      console.log(`${label}: the page got no click, once more`);
      await this.click(await this.button(label));
    }
    try {
      return await this.until(done);
    } catch (error) {
      const state = await this.run(`const part = document.querySelector(arguments[0]);
        return { clicks: window.pressed, there: !!part, message: part?.querySelector("[role=alert]")?.textContent,
          working: [...part?.querySelectorAll("button") ?? []].filter((button) => button.disabled).map((button) => button.textContent),
          empty: [...part?.querySelectorAll("input") ?? []].filter((input) => !input.value).length };`, within);
      throw new Error(`${label}: ${JSON.stringify(state)}\n${error.message}`);
    }
  }
  async until(script, ...args) {
    for (let attempt = 0; attempt < 500; attempt++) {
      // A click can reload the page while we poll; those errors mean "not yet".
      let value;
      try { value = await this.run(script, ...args); } catch (error) {
        if (!/no such frame|before the unload event|stale element/.test(String(error))) throw error;
      }
      if (value) return value;
      await new Promise((done) => setTimeout(done, 100));
    }
    const text = await this.run("return document.body.innerText");
    throw new Error(`Timed out waiting for ${script}; page: ${text.slice(0, 700)}`);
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

/** A loopback proxy that delays device revocations, so the window can be
 * checked for main-thread blocking while the server is slow. */
async function delayedDevicesProxy(target) {
  const url = new URL(target);
  const server = http.createServer((request, response) => {
    const forward = () => {
      const upstream = http.request({
        hostname: url.hostname,
        port: url.port,
        path: request.url,
        method: request.method,
        headers: { ...request.headers, host: url.host },
      }, (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      });
      upstream.on("error", (error) => {
        if (!response.headersSent) response.writeHead(502);
        response.end(error.message);
      });
      request.pipe(upstream);
    };
    if (request.method === "DELETE" && request.url?.includes("/devices/")) {
      setTimeout(forward, 2000);
    } else {
      forward();
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { server, address: `http://127.0.0.1:${server.address().port}` };
}

async function waitFor(check, what, tries = 100) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-server-setup-"));
const children = [];
let firstSession;
let secondSession;
let restoreSession;
let proxy;

async function startSecondDriver() {
  if (secondDriverProcess) return secondDriverUrl;
  secondDriverProcess = spawn("tauri-driver", ["--port", String(secondPort), "--native-port", String(secondPort + 1000)], {
    stdio: "ignore",
  });
  process.once("exit", () => secondDriverProcess?.kill());
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch(`${secondDriverUrl}/status`);
      if (response.ok) return secondDriverUrl;
    } catch {}
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error("the second tauri-driver did not start");
}

async function launch(config, pick, base = driver) {
  const wrapper = join(workspace, `pkm-desktop-${Date.now()}-${Math.random()}`);
  await writeFile(wrapper, `#!/bin/sh
export PKM_CONFIG_DIR='${config}'
export PKM_TEST_PICK_FOLDER='${pick}'
export PKM_TEST_KEYRING_DIR='${join(config, "keyring")}'
export PKM_TEST_SYNC_INTERVAL_MS=100
exec '${desktopBinary}' 2>>'${join(config + ".log")}'
`);
  await chmod(wrapper, 0o755);
  const { sessionId } = await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  }, base);
  return { window: new Window(sessionId, base), sessionId };
}

async function createVault(window, name) {
  await window.until("return document.querySelector('.welcome h1')?.textContent === 'Frostflake'");
  await window.click(await window.css('button.welcome-choice[aria-label^="New notebook"]'));
  // The name field starts with the default "Notes"; clear()+typed keys can
  // lose a race with a late React render and append to it ("NotesSecond").
  await setControlledInput(window, "form.welcome-card input:not([type])", name);
  await window.click(await window.button("Choose a folder…"));
  await window.until("return document.querySelector('.welcome-location') !== null");
  await window.click(await window.button("Create notebook"));
  await window.until("return document.querySelector('header .subtitle')?.textContent === arguments[0]", name);
}

async function openRecent(window, name) {
  // The app opens the most recent vault by itself; the welcome list is only
  // for switching or when there is no vault yet.
  await window.until("return document.querySelector('header .subtitle')?.textContent === arguments[0]", name);
}

async function openSync(window) {
  await window.click(await window.css(".side-foot button[aria-label='Settings']"));
  await window.until("return document.querySelector('.settings-workspace') !== null");
  await window.run(`[...document.querySelectorAll('.settings-workspace .set-nav button')]
    .find((button) => button.textContent === 'Sync').click()`);
}

async function setInput(window, selector, value) {
  await window.run(`const input = document.querySelector(arguments[0]);
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, arguments[1]);
    input.dispatchEvent(new Event('input', { bubbles: true }));`, selector, value);
}

try {
  const places = join(workspace, "Documents");
  await mkdir(places);
  const serverState = join(workspace, "server-state");
  await mkdir(serverState, { mode: 0o700 });
  const setupCode = spawnSync(serverBinary, [serverState, "setup-code"], { encoding: "utf8" });
  assert.equal(setupCode.status, 0, setupCode.stderr);
  const serverProcess = spawn(serverBinary, [serverState, "serve", "127.0.0.1:0"], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  children.push(serverProcess);
  const serverLine = await new Promise((resolveLine, reject) => {
    let buffered = "";
    serverProcess.stderr.on("data", (chunk) => {
      buffered += chunk;
      const line = buffered.split("\n").slice(0, -1).find((part) => part.includes("listening on ")); // whole lines only
      if (line) resolveLine(line);
    });
    serverProcess.once("exit", (code) => reject(new Error(`sync server exited with ${code}`)));
  });
  const address = serverLine.match(/listening on (\S+)/)[1];
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  proxy = await delayedDevicesProxy(`http://${address}`);

  // 1. First window: a vault, a recovery kit, then the server.
  const firstConfig = join(workspace, "first-config");
  const firstPlaces = join(workspace, "First");
  await mkdir(firstPlaces);
  const first = await launch(firstConfig, firstPlaces);
  firstSession = first.sessionId;
  await createVault(first.window, "First");
  const firstVault = join(firstPlaces, "First");
  await writeFile(join(firstVault, "Start.md"), "# Start\r\n\r\nFirst note.\r\n");
  await openSync(first.window);
  await first.window.until("return [...document.querySelectorAll('button')].some((button) => button.textContent === 'Self-hosted')");
  await first.window.click(await first.window.button("Self-hosted"));
  await first.window.click(await first.window.button("Set up sync on this device"));
  await first.window.fill("form[aria-label='Set up this server'] input[placeholder]", proxy.address);
  await first.window.fill("form[aria-label='Set up this server'] input[autocomplete=off]", setupCode.stdout.trim());
  await first.window.fill("form[aria-label='Set up this server'] label:nth-of-type(3) input", "Desktop");
  await first.window.fill("form[aria-label='Set up this server'] input[type=password]", KIT_PASSPHRASE);
  await first.window.run("document.querySelector(\"form[aria-label='Set up this server'] .primary\").scrollIntoView({ block: 'center' })");
  await first.window.click(await first.window.button("Set up"));
  await first.window.until("return document.querySelectorAll('.kit-words li').length === 24");
  const words = await first.window.run("return [...document.querySelectorAll('.kit-words li')].map((li) => li.textContent)");
  await first.window.click(await first.window.button("I wrote them down"));
  await first.window.until("return document.querySelectorAll(\"form[aria-label='Check the recovery kit'] input\").length === 3");
  const asked = await first.window.run(`return [...document.querySelectorAll("form[aria-label='Check the recovery kit'] label")]
    .map((label) => Number(label.textContent.match(/Word (\\d+)/)[1]))`);
  const inputs = "form[aria-label='Check the recovery kit'] input";
  for (const [index, position] of asked.entries()) {
    await first.window.run(`const input = document.querySelectorAll(arguments[0])[arguments[1]];
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, arguments[2]);
      input.dispatchEvent(new Event('input', { bubbles: true }));`, inputs, index, ` ${words[position - 1].toUpperCase()} `);
  }
  await first.window.press("form[aria-label='Check the recovery kit']", "Finish setup",
    "return document.querySelector(\"section[aria-label='Add a server device'] button\")?.textContent === 'Add a device'");
  const firstConfigText = await readFile(join(firstConfig + ".log"), "utf8").catch(() => "");
  assert.ok(!firstConfigText.includes(words.join(" ")), "the recovery kit appeared in the app log");

  // 2. Add a device: the first window shows the link and code.
  const joinUrl = await first.window.press("section[aria-label='Add a server device']", "Add a device",
    "return document.querySelector('.server-join-link')?.textContent");
  const code = (await first.window.until("return document.querySelector('.pairing-code')?.textContent")).replace(" ", "");
  assert.match(joinUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1\/pairing\//);

  // 3. Second window: a vault joins by link and code.
  const secondConfig = join(workspace, "second-config");
  const secondPlaces = join(workspace, "Second");
  await mkdir(secondPlaces);
  const second = await launch(secondConfig, secondPlaces, await startSecondDriver());
  secondSession = second.sessionId;
  await createVault(second.window, "Second");
  const secondVault = join(secondPlaces, "Second");
  await openSync(second.window);
  await second.window.click(await second.window.button("Self-hosted"));
  await second.window.click(await second.window.button("Join a synced notebook"));
  await second.window.fill("form[aria-label='Join a server vault'] input[placeholder]", joinUrl);
  await second.window.fill("form[aria-label='Join a server vault'] input[inputmode=numeric]", code);
  await second.window.fill("form[aria-label='Join a server vault'] label:last-of-type input", "Laptop");
  await second.window.click(await second.window.button("Join"));
  await first.window.until("return document.querySelector(\"section[aria-label='Add a server device'] strong\")?.textContent === 'Laptop'");
  await first.window.click(await first.window.button("Add Laptop"));
  await first.window.until("return [...document.querySelectorAll('.server-devices .device-name')].some((name) => name.textContent === 'Laptop')");
  console.log("server setup: laptop approved and listed");
  await second.window.until("return [...document.querySelectorAll('.server-devices .device-name')].some((name) => name.textContent === 'Laptop')");

  // 4. A note crosses in both directions, byte for byte. The sync service's
  // default interval is 30 s, so allow two rounds.
  await writeFile(join(firstVault, "From the desktop.md"), "Written on the desktop.\n");
  await waitFor(async () => {
    const [a, b] = [await files(secondVault), await files(firstVault)];
    return a["From the desktop.md"] !== undefined && a["From the desktop.md"] === b["From the desktop.md"];
  }, "the desktop's exact note bytes on the laptop", 500);
  await writeFile(join(secondVault, "From the laptop.md"), "Written on the laptop.\n");
  await waitFor(async () => {
    const [a, b] = [await files(firstVault), await files(secondVault)];
    return a["From the laptop.md"] !== undefined && a["From the laptop.md"] === b["From the laptop.md"];
  }, "the laptop's exact note bytes on the desktop", 500);
  console.log("server setup: notes crossed both ways");

  // 5. Close the second window so only the first session is active, then use
  // the Settings Remove button. Reopen the same configuration afterwards and
  // check that the laptop receives the plain removed state on its next sync.
  console.log("server setup: closing the second window");
  await second.window.run("window.close(); return true");
  await webdriver("DELETE", `/session/${second.sessionId}`, null, secondDriverUrl).catch(() => {});
  secondSession = undefined;
  await new Promise((done) => setTimeout(done, 1000));
  console.log("server setup: clicking Remove for the laptop in the first window");
  await first.window.run(`(() => {
    const row = [...document.querySelectorAll('.server-devices li')]
      .find((item) => item.querySelector('.device-name')?.textContent === 'Laptop');
    if (!row) throw new Error('the laptop row is missing');
    row.querySelector('button').click();
    return true;
  })()`);
  await first.window.until("return [...document.querySelectorAll('button')].some((button) => button.textContent === 'Remove device')");
  const removeStarted = Date.now();
  await first.window.click(await first.window.button("Remove device"));
  const removeElapsed = Date.now() - removeStarted;
  assert.ok(removeElapsed < 1000, `the window blocked for ${removeElapsed} ms while the server was slow`);
  await first.window.until("return ![...document.querySelectorAll('.server-devices .device-name')].some((name) => name.textContent === 'Laptop')");
  console.log("server setup: laptop removed from the first window's Settings");

  const secondAgain = await launch(secondConfig, secondPlaces, secondDriverUrl);
  secondSession = secondAgain.sessionId;
  await openRecent(secondAgain.window, "Second");
  await openSync(secondAgain.window);
  await secondAgain.window.click(await secondAgain.window.button("Self-hosted"));
  await secondAgain.window.until("return document.querySelector('.settings-workspace')?.innerText.includes('removed from the vault')");
  // The driver allows one active window per application; release both
  // existing sessions before opening the restore window.
  await webdriver("DELETE", `/session/${secondSession}`, null, secondDriverUrl).catch(() => {});
  secondSession = undefined;
  await webdriver("DELETE", `/session/${firstSession}`).catch(() => {});
  firstSession = undefined;

  // 6. First-run restore: a new vault opens the synthetic vault with its
  // passphrase alone, through Settings → Sync → Restore from recovery
  // kit, against the SAME server the first window claimed. A wrong
  // passphrase is refused in words and admits nothing; the right one
  // re-admits this device to that vault, and the note the first window
  // synced arrives byte for byte. (Before the recover flow existed this
  // step claimed a second, separate server and no note ever arrived.)
  const restoreConfig = join(workspace, "restore-config");
  const restorePlaces = join(workspace, "Restore");
  await mkdir(restorePlaces);
  const restored = await launch(restoreConfig, restorePlaces);
  restoreSession = restored.sessionId;
  await createVault(restored.window, "Restore");
  const restoredVault = join(restorePlaces, "Restore");
  await openSync(restored.window);
  await restored.window.click(await restored.window.button("Self-hosted"));
  await restored.window.click(await restored.window.button("Restore from recovery kit"));
  const kitForm = "form[aria-label='Restore from recovery kit']";
  await restored.window.until(`return document.querySelector("${kitForm}") !== null`);
  await setInput(restored.window, `${kitForm} label:nth-of-type(1) input`, "Restored desktop");
  await setInput(restored.window, `${kitForm} label:nth-of-type(2) input`, proxy.address);
  // Only the passphrase: neither the words nor a new setup code.
  await setInput(restored.window, `${kitForm} input[type=password]`, "a wrong synthetic passphrase");
  await restored.window.click(await restored.window.button("Restore this vault"));
  await restored.window.until(`return document.querySelector("${kitForm} p[role='alert']")?.textContent
    === "The words or passphrase do not match. Check both and try again."`);
  await restored.window.until(`return document.querySelector("${kitForm}") !== null`);
  console.log("restore: a wrong passphrase was refused in words");
  await setInput(restored.window, `${kitForm} input[type=password]`, KIT_PASSPHRASE);
  await snap(restored.window, "desktop-restore-from-kit");
  await restored.window.click(await restored.window.button("Restore this vault"));
  await restored.window.until("return document.querySelector(\"section[aria-label='Add a server device'] button\")?.textContent === 'Add a device'");
  await snap(restored.window, "desktop-restore-from-kit-done");
  // The device list refreshes asynchronously after the restore lands;
  // wait for it instead of reading it once (flake, run 49185713458).
  await restored.window.until("return [...document.querySelectorAll('.server-devices .device-name')].some((name) => name.textContent === 'Restored desktop')");
  const restoredDevices = await restored.window.run(
    "return [...document.querySelectorAll('.server-devices .device-name')].map((n) => n.textContent)");
  assert.ok(restoredDevices.includes("Restored desktop"), `restored device not listed: ${restoredDevices}`);
  await waitFor(async () => {
    const [a, b] = [await files(restoredVault), await files(firstVault)];
    return a["From the desktop.md"] !== undefined && a["From the desktop.md"] === b["From the desktop.md"];
  }, "the first window's exact note bytes on the restored device", 500);
  const restoreLog = await readFile(`${restoreConfig}.log`, "utf8").catch(() => "");
  assert.ok(!restoreLog.includes(KIT_PASSPHRASE) && !restoreLog.includes(words.join(" ")),
    "the restore wrote a kit secret to the app log");
  console.log("restore: the passphrase kit restored the same vault through the window, notes byte for byte, without leaking its secrets");

  console.log("Desktop server setup checks passed: the first window claimed the server through the recovery-kit "
    + "screen, the second joined by link and code, notes crossed both ways byte for byte, and the second showed "
    + "the plain removed state.");
} finally {
  if (firstSession) await webdriver("DELETE", `/session/${firstSession}`).catch(() => {});
  if (secondSession) await webdriver("DELETE", `/session/${secondSession}`).catch(() => {});
  if (restoreSession) await webdriver("DELETE", `/session/${restoreSession}`).catch(() => {});
  for (const child of children) child.kill("SIGKILL");
  secondDriverProcess?.kill("SIGKILL");
  proxy?.server.close();
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}