#!/usr/bin/env node
// Two real desktop app instances on one machine, pairing over loopback with
// no discovery, recovery words or firewall changes. The first app creates a
// mesh in Settings → Sync and shows the pairing code; the second joins with
// that code; a note written in the first vault must arrive byte for byte in
// the second. Pairing codes and keys are kept in memory only: never logged,
// never screenshotted, never written to a fixture.
//
//   npm --prefix apps/desktop run build
//   cargo build --locked --features custom-protocol --manifest-path apps/desktop/src-tauri/Cargo.toml
//   tauri-driver &   # listens on 127.0.0.1:4444
//   node scripts/desktop_mesh_two_apps.mjs apps/desktop/src-tauri/target/debug/pkm-desktop target/debug/examples/local_relay
import { ARRIVE } from "./desktop_still.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [desktopBinary, relayBinary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary && relayBinary, "usage: desktop_mesh_two_apps.mjs PKM_DESKTOP LOCAL_RELAY");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
// tauri-driver serves one session at a time. Two windows need two drivers.
const secondDriver = process.env.TAURI_DRIVER_URL_2 ?? "http://127.0.0.1:4555";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";

async function webdriver(url, method, path, body, timeoutMs = 15_000) {
  const response = await fetch(`${url}${path}`, {
    method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${url} ${method} ${path}: ${JSON.stringify(value)}`);
  return value;
}

class Window {
  constructor(url, id) { this.url = url; this.id = id; }
  call(method, path, body) { return webdriver(this.url, method, `/session/${this.id}${path}`, body); }
  async find(using, value) {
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
    // A field with a suggested value can get it back after the clear, and the
    // text then lands behind it ("NotesFirst notes"). Look before going on.
    for (let attempt = 1; ; attempt += 1) {
      const element = await this.css(selector);
      await this.clear(element);
      await this.type(element, text);
      if (await this.run("return document.querySelector(arguments[0])?.value === arguments[1]", selector, text)) return;
      // Never the value itself: the field may hold a link or recovery words.
      if (attempt === 5) throw new Error(`${selector} does not hold what was typed`);
      await new Promise((done) => setTimeout(done, 200));
    }
  }
  until(script, ...args) { return this.untilWithin(400, script, ...args); }
  async untilWithin(tries, script, ...args) {
    for (let attempt = 0; attempt < tries; attempt++) {
      let value;
      try { value = await this.run(script, ...args); } catch (error) {
        if (!/no such frame|before the unload event|stale element/.test(String(error))) throw error;
      }
      if (value) return value;
      await new Promise((done) => setTimeout(done, 100));
    }
    const text = await this.run("return document.body.innerText");
    const said = await this.run("return [...document.querySelectorAll('[role=alert], [role=status]')].map((node) => node.textContent.trim()).filter(Boolean).join(' | ')");
    throw new Error(`Timed out waiting for ${script} ${JSON.stringify(args)}; said: ${said.slice(0, 400)}; page: ${text.slice(0, 400)}`);
  }
}

async function waitFor(check, what, tries = 300) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-two-apps-"));
const sessions = [];
let secondDriverProcess;
let secondDriverError = "";
let relay;

async function startSecondDriver() {
  // The first driver owns 4444 and its native WebDriver on 4445; use a
  // separate pair so the two sessions never reach the same native driver.
  secondDriverProcess = spawn("tauri-driver", ["--port", "4555", "--native-port", "4556"], {
    detached: true, // its WebKitWebDriver child must die with the driver
  });
  secondDriverProcess.stderr.on("data", (chunk) => {
    secondDriverError = (secondDriverError + chunk).slice(-2000);
  });
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch(`${secondDriver}/status`);
      if (response.ok) return;
    } catch { /* not listening yet */ }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`the second tauri-driver did not start on port 4555: ${secondDriverError}`);
}

async function launch(config, places, url = driver) {
  const wrapper = join(workspace, `app-${config}.sh`);
  await writeFile(wrapper, "#!/bin/sh\n"
    + `export PKM_CONFIG_DIR='${join(workspace, config)}'\n`
    + `export PKM_TEST_KEYRING_DIR='${join(workspace, config, "keyring")}'\n`
    + `export PKM_TEST_PICK_FOLDER='${places}'\n`
    + "export PKM_TEST_MESH_HOST=127.0.0.1\n"
    + "export PKM_TEST_MESH_DISCOVERY=off\n"
    + `export PKM_TEST_RELAY_CA='${join(workspace, "relay", "ca.pem")}'\n`
    + "export NO_PROXY=127.0.0.1 no_proxy=127.0.0.1\n"
    + `exec '${desktopBinary}' 2>>'${join(workspace, config + ".log")}'\n`);
  await chmod(wrapper, 0o755);
  const session = (await webdriver(url, "POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  }, 60_000)).sessionId;
  sessions.push({ url, id: session });
  return new Window(url, session);
}

async function createVault(window, name) {
  await window.until("return document.querySelector('.welcome h1')?.textContent === 'Frostflake'");
  await window.click(await window.css('button.welcome-choice[aria-label="New notebook"]'));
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

try {
  await startSecondDriver();
  const firstPlaces = join(workspace, "First");
  const secondPlaces = join(workspace, "Second");
  await mkdir(firstPlaces);
  await mkdir(secondPlaces);

  console.log("two-app: first driver session ready");
  const first = await launch("first-config", firstPlaces);
  console.log("two-app: second driver session ready");
  const second = await launch("second-config", secondPlaces, secondDriver);
  assert.notEqual(first.id, second.id, "both apps run in their own driver session");

  console.log("two-app: creating the first vault");
  await createVault(first, "First notes");
  console.log("two-app: creating the second vault");
  await createVault(second, "Second notes");
  const firstVault = join(firstPlaces, "First notes");
  const secondVault = join(secondPlaces, "Second notes");
  const note = Buffer.from("# Pump\r\n\r\nCheck the seals. – ⚙\r\n", "utf8");
  await mkdir(join(firstVault, "Projects"), { recursive: true });
  await writeFile(join(firstVault, "Projects", "Pump.md"), note);

  console.log("two-app: opening first device setup");
  await openSync(first);
  await first.click(await first.button("Set up sync on this device"));
  await first.click(await first.button("Set up local network sync"));
  await first.fill("form[aria-label='Set up the first device'] input", "Desk");
  await first.click(await first.button("Continue"));
  await first.until("return document.querySelectorAll('.kit-words li').length === 24");
  const words = await first.run("return [...document.querySelectorAll('.kit-words li')].map((li) => li.textContent)");
  await first.click(await first.button("I wrote them down"));
  await first.until("return document.querySelectorAll(\"form[aria-label='Check the recovery kit'] input\").length === 3");
  const asked = await first.run(`return [...document.querySelectorAll("form[aria-label='Check the recovery kit'] label")]
    .map((label) => Number(label.textContent.match(/Word (\\d+)/)[1]))`);
  assert.equal(words.length, 24);
  assert.equal(new Set(asked).size, 3);
  // Real keystrokes, not DOM value writes: React must see every word.
  const typeWords = async () => {
    for (const [index, position] of asked.entries()) {
      const input = await first.find("xpath", `(//form[@aria-label='Check the recovery kit']//input)[${index + 1}]`);
      await first.clear(input);
      await first.type(input, words[position - 1]);
    }
  };
  console.log("two-app: submitting the recovery words");
  await typeWords();
  await first.click(await first.button("Finish setup"));
  try {
    await first.until("return document.querySelector(\"form[aria-label='Check the recovery kit']\") === null");
  } catch {
    // A submit blocked by validation leaves the form; type it once more.
    await typeWords();
    await first.click(await first.button("Finish setup"));
    await first.until("return document.querySelector(\"form[aria-label='Check the recovery kit']\") === null");
  }

  // Creating the group hands off to a pairing window. The code and address
  // are read into memory only; neither is printed, logged or captured.
  const codeShown = "return /^\\d{3} \\d{3}$/.test(document.querySelector('.pairing-code')?.textContent ?? '')";
  try {
    await first.until(codeShown);
  } catch {
    // Diagnostics are boolean and redacted: never print codes or words.
    const detail = await first.run(`return {
      settings: !!document.querySelector('.settings-workspace'),
      warning: (document.querySelector('.sync-warning')?.textContent ?? '').replace(/\\d{6}/g, '[redacted]'),
      alert: (document.querySelector('[role=alert]')?.textContent ?? '').replace(/\\d{6}/g, '[redacted]').slice(0, 200),
      setup: document.querySelector('.settings-workspace form[aria-label]')?.getAttribute('aria-label') ?? '',
      addButton: [...document.querySelectorAll('button')].some((button) => button.textContent === 'Add a device'),
    }`);
    console.log(`Pairing did not open automatically: ${JSON.stringify(detail)}`);
    const add = await first.button("Add a device").catch(() => null);
    if (add) await first.click(add);
    await first.until(codeShown);
  }
  console.log("two-app: pairing window is open");
  const code = (await first.run("return document.querySelector('.pairing-code').textContent")).replace(" ", "");
  const address = await first.run("return document.querySelector('.pairing-address')?.textContent ?? ''");
  assert.match(address, /^127\.0\.0\.1:\d+$/, "the first app listens on loopback");

  console.log("two-app: opening join on the second device");
  await openSync(second);
  await second.click(await second.button("Join my other device"));
  await second.click(await second.button("Join over the local network"));
  await second.until("return document.querySelector(\"form[aria-label='Join your other device'] [role=status]\")?.textContent.startsWith('Still looking.')");
  await second.click(await second.button("Type its address"));
  await second.fill("form[aria-label='Join your other device'] input[placeholder]", address);
  await second.fill("form[aria-label='Join your other device'] input[inputmode=numeric]", code);
  await second.fill("form[aria-label='Join your other device'] label:first-of-type input", "Laptop");
  console.log("two-app: joining over loopback");
  await second.click(await second.button("Join"));
  await second.until("return document.querySelector(\"form[aria-label='Join your other device'] [role=status]\")?.textContent === 'Waiting for your other device to approve this one…'");

  await first.until("return document.querySelector(\"section[aria-label='Add a device'] strong\")?.textContent === 'Laptop'");
  console.log("two-app: approving on the first device");
  await first.click(await first.button("Add Laptop"));
  // The result banner is short-lived; the persistent proof is the device map
  // and the vault kind changing to "Synced vault".
  await second.until("return document.body.innerText.includes('Synced vault')");
  if (!(await second.run("return !!document.querySelector('.settings-workspace')"))) await openSync(second);
  await second.until("return [...document.querySelectorAll('.device-list .device-name')].some((item) => item.textContent === 'Laptop (this device)')");
  await first.until("return document.querySelector(\"section[aria-label='Add a device'] [role=status][data-state=added]\") !== null");
  await first.until("return [...document.querySelectorAll('.device-list .device-name')].some((item) => item.textContent === 'Laptop')");
  await second.until("return [...document.querySelectorAll('.device-list .device-name')].some((item) => item.textContent === 'Laptop (this device)')");

  console.log("two-app: waiting for the byte-exact note");
  const target = join(secondVault, "Projects", "Pump.md");
  await waitFor(async () => {
    try { return (await readFile(target)).equals(note); } catch { return false; }
  }, "the exact note bytes on the second device");
  assert.deepEqual(await readFile(target), note, "the note arrives byte for byte");

  // Status and errors never echo the code, a key or a recovery word.
  for (const window of [first, second]) {
    const text = await window.run("return document.body.innerText");
    assert.ok(!text.includes(code), "the pairing code is not shown as status text");
    // Single recovery words are common English words ("add", "device"), so
    // a lone word in the UI is no leak; any run of four words in order is.
    for (let start = 0; start + 4 <= words.length; start += 1) {
      const run = words.slice(start, start + 4);
      assert.ok(!new RegExp(`\\b${run.join("\\s+")}\\b`).test(text), "no recovery words are shown after setup");
    }
    assert.doesNotMatch(text, /[0-9a-f]{64}/, "no full key is shown");
  }

  // Discovery is off, so the two do not find each other again on this
  // "local network": what comes now can only come through the relay.
  console.log("two-app: turning on the own relay in both apps");
  const relayFolder = join(workspace, "relay");
  await mkdir(relayFolder, { mode: 0o700 });
  relay = spawn(relayBinary, [relayFolder], { stdio: "ignore" });
  await waitFor(async () => { try { return (await readFile(join(relayFolder, "link"))).length > 0; } catch { return false; } }, "the relay");
  const link = await readFile(join(relayFolder, "link"), "utf8");
  const later = Buffer.from("# Valve\r\n\r\nThrough the relay.\r\n", "utf8");
  await writeFile(join(firstVault, "Projects", "Valve.md"), later);
  const relayLine = "return document.querySelector('.relay-state p')?.textContent ?? ''";
  for (const window of [first, second]) {
    assert.equal(await window.run("return document.querySelectorAll('.outside-network input[type=radio]')[0].checked"), true, "off by default");
    // By its name: the choice before it is the project's relay, which a test must never use.
    await window.run("[...document.querySelectorAll('.outside-network .sync-setup-choice')].find((choice) => choice.textContent.startsWith('Own relay')).querySelector('input').click()");
    // The device list above may grow just then and move the button away from
    // the click. Clicking again is harmless: the button goes with its step.
    for (let attempt = 1; ; attempt += 1) {
      await window.click(await window.button("I already have a link"));
      try {
        await window.untilWithin(20, "return document.querySelector('.outside-network input[type=password]') !== null");
        break;
      } catch (error) {
        if (attempt === 3) throw error;
        console.log(`two-app: the link step did not open, click ${attempt}: ${error.message}`);
      }
    }
    if (window === first) {
      await window.fill(".outside-network input[type=password]", link.slice(0, -1));
      await window.click(await window.button("Test and turn on"));
      await window.until("return document.querySelector('.outside-network [role=alert]')?.textContent.includes('not a whole relay link')");
      await window.fill(".outside-network input[type=password]", link.slice(0, -4) + (link.endsWith("0000") ? "1111" : "0000"));
      await window.click(await window.button("Test and turn on"));
      await window.until("return document.querySelector('.outside-network [role=alert]')?.textContent.includes('did not accept the link')");
    }
    await window.fill(".outside-network input[type=password]", link);
    await window.click(await window.button("Test and turn on"));
    await window.until(`${relayLine}.startsWith('Connected to 127.0.0.1')`.replace("return ", "return (").replace("?? ''", "?? '')"));
  }
  const laterTarget = join(secondVault, "Projects", "Valve.md");
  await waitFor(async () => {
    try { return (await readFile(laterTarget)).equals(later); } catch { return false; }
  }, "the second note through the relay", 900);
  const token = link.split("#token=")[1];
  for (const [window, config] of [[first, "first-config"], [second, "second-config"]]) {
    assert.ok(!(await window.run("return document.documentElement.outerHTML")).includes(token), "the relay's token is not in the page");
    assert.ok(!(await readFile(join(workspace, `${config}.log`), "utf8")).includes(token), "the relay's token is not logged");
  }

  console.log("two-app: removing the second device from the first");
  await first.click(await first.css(".device-list button[aria-label='Remove Laptop']"));
  await first.click(await first.button("Remove device"));
  await first.until(`return [...document.querySelectorAll('.device-list li[data-status=removed] .device-name')]
    .some((item) => item.textContent === 'Laptop')`);
  assert.equal(await first.run("return document.querySelectorAll('.device-list button').length"), 0, "a removed device has nothing to remove");
  assert.deepEqual(await readFile(target), note, "the removed device keeps the notes it already had");
  // The removed device hears of it through the relay, when it next dials: a
  // round is 30 seconds, and after one failed dial the next is a minute away.
  await second.untilWithin(1500, "return document.querySelector('.sync-glance h3')?.textContent === 'This device was removed'");

  console.log("Two desktop apps paired over loopback, synced a note byte for byte, synced another through an own relay, and one removed the other.");
} finally {
  relay?.kill();
  for (const { url, id } of sessions) await webdriver(url, "DELETE", `/session/${id}`).catch(() => {});
  if (secondDriverProcess) {
    try { process.kill(-secondDriverProcess.pid, "SIGKILL"); } catch { /* already gone */ }
    secondDriverProcess.stderr?.destroy();
    secondDriverProcess.stdout?.destroy();
    secondDriverProcess.unref();
  }
  await rm(workspace, { recursive: true, force: true });
}
// The driver's native child can keep a stdio pipe open; do not hang CI.
process.exit(0);