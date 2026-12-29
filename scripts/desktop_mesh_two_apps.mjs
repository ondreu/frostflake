#!/usr/bin/env node
// Two real desktop app instances on one machine that can meet only through
// a relay: discovery is off and the new device types the short code, which
// carries no address. The first app sets up sync and the user's own relay
// (a damaged and a wrong link are refused); the second has no notebook yet
// and joins from the start screen, gets the relay with it, and the notes
// arrive byte for byte. Then one removes the other, and a third app joins by
// showing the code, which the first types. Codes, keys and links
// are kept in memory only: never logged, never screenshotted.
//
//   npm --prefix apps/desktop run build
//   cargo build --locked --features custom-protocol --manifest-path apps/desktop/src-tauri/Cargo.toml
//   tauri-driver &   # listens on 127.0.0.1:4444
//   node scripts/desktop_mesh_two_apps.mjs apps/desktop/src-tauri/target/debug/pkm-desktop target/debug/examples/local_relay
import { ARRIVE } from "./desktop_still.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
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
    // What stands on the pairing page: names of parts and buttons, never a code or words.
    const parts = await this.run(`return [...document.querySelectorAll('.settings-page button, .settings-page [class*=pair], [role=dialog] button, [class*=pair]')]
      .map((part) => part.tagName === 'BUTTON' ? '[' + (part.getAttribute('aria-label') ?? part.textContent.trim()).slice(0, 30) + (part.disabled ? ', off' : '') + ']' : part.getAttribute('class')).join(' ')`);
    throw new Error(`Timed out waiting for ${script} ${JSON.stringify(args)}; said: ${said.slice(0, 400)}; pairing: ${parts.slice(-900)}; page: ${text.slice(0, 400)}`);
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
    + `export PKM_TEST_COMMON_RELAY='${join(workspace, "relay", "link")}'\n`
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

try {
  await startSecondDriver();
  const firstPlaces = join(workspace, "First");
  const secondPlaces = join(workspace, "Second");
  await mkdir(firstPlaces);
  await mkdir(secondPlaces);

  const relayFolder = join(workspace, "relay");
  await mkdir(relayFolder, { mode: 0o700 });
  relay = spawn(relayBinary, [relayFolder], { stdio: "ignore" });
  await waitFor(async () => { try { return (await readFile(join(relayFolder, "link"))).length > 0; } catch { return false; } }, "the relay");
  console.log("two-app: first driver session ready");
  const first = await launch("first-config", firstPlaces);
  console.log("two-app: second driver session ready");
  const second = await launch("second-config", secondPlaces, secondDriver);
  assert.notEqual(first.id, second.id, "both apps run in their own driver session");

  console.log("two-app: creating the first vault");
  await createVault(first, "First notes");
  const firstVault = join(firstPlaces, "First notes");
  const secondVault = join(secondPlaces, "First notes");
  const note = Buffer.from("# Pump\r\n\r\nCheck the seals. – ⚙\r\n", "utf8");
  await mkdir(join(firstVault, "Projects"), { recursive: true });
  await writeFile(join(firstVault, "Projects", "Pump.md"), note);

  console.log("two-app: opening first device setup");
  await openSync(first);
  await first.click(await first.button("Mesh sync"));
  await first.click(await first.button("Set up sync on this device"));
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

  const codeShown = "return /^[0-9A-Z]{3}-[0-9A-Z]{3}-[0-9A-Z]{3}$/.test(document.querySelector('.pairing-code')?.textContent ?? '')";
  await first.until(codeShown);
  assert.match(await first.run("return document.querySelector('.pair-code').innerText"), /Frostflake relay|same network|your relay/);
  await first.click(await first.button("Cancel"));

  console.log("two-app: turning on the own relay in the first app");
  const link = await readFile(join(relayFolder, "link"), "utf8");
  const relayLine = "return document.querySelector('.relay-state p')?.textContent ?? ''";
  {
    const window = first;
    const marked = "return [...document.querySelectorAll('.outside-network input[type=radio]')].map((radio) => radio.checked)";
    assert.deepEqual(await window.run(marked), [false, false, false], "nothing is chosen at first");
    // The button waits until the code above is taken back; a click before that does nothing.
    const free = "return document.querySelector('.add-device-start')?.disabled === false";
    await window.until(free);
    // Off is a choice: another code takes the place of the one on the screen,
    // and stays away from the relay both apps know.
    await window.click(await window.button("Add a device"));
    await window.until(codeShown);
    // Kept in the page, so that a failure cannot print it.
    await window.run("window.earlierCode = document.querySelector('.pairing-code').textContent");
    await window.run("document.querySelector('.outside-network input[type=radio]').click()");
    await window.until("const code = document.querySelector('.pairing-code')?.textContent; return document.querySelector('.outside-network input[type=radio]').checked && code && code !== window.earlierCode");
    const reach = () => window.run("return document.querySelector('.pair-code').innerText");
    for (let look = 0; look < 10; look += 1) {
      assert.match(await reach(), /Both devices need to be on the same network/, "no relay is in reach of the code");
      await new Promise((done) => setTimeout(done, 500));
    }
    await window.click(await window.button("Cancel"));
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
    {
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

  console.log("two-app: showing a code");
  await first.click(await first.button("Add a device"));
  await first.until(codeShown);
  // The code meets the other device at the relay, once that is reached.
  await first.until("return document.querySelector('.pair-code').innerText.includes('through your relay')");
  const code = await first.run("return document.querySelector('.pairing-code').textContent");

  console.log("two-app: joining from the second app's start screen");
  await second.until("return document.querySelector('.welcome h1')?.textContent === 'Frostflake'");
  await second.click(await second.css('button.welcome-choice[aria-label="Join a synced notebook"]'));
  await second.fill("form[aria-label='Join a synced notebook'] .pair-input", code);
  await second.fill("form[aria-label='Join a synced notebook'] input[required]", "Laptop");
  await second.click(await second.button("Continue"));
  await second.until("return document.querySelector('.pair-join h3')?.textContent === 'Join First notes from Desk?'");
  await first.until("return document.querySelector(\"section[aria-label='Add a device'] h3\")?.textContent === 'Add Laptop to your devices?'");
  const number = (window) => window.run("return document.querySelector('.pair-same .device-fingerprint').textContent");
  assert.equal(await number(first), await number(second), "both screens show the same number");
  await second.click(await second.button("Change…"));
  await second.until("return document.querySelector('.pair-place span')?.textContent.endsWith(arguments[0])", secondVault);
  await second.click(await second.css(".own-choice input")); // Mine
  await second.click(await second.button("Join"));
  await second.until("return document.querySelector('.pair-join')?.innerText.includes('Now confirm on Desk, too.')");
  assert.deepEqual(await readdir(secondPlaces).then((names) => Promise.all(names.map((name) => readdir(join(secondPlaces, name))))).then((all) => all.flat()), [],
    "no note arrives before both confirmed");
  console.log("two-app: approving on the first device");
  await first.click(await first.css(".own-choice input")); // Mine
  await first.click(await first.button("Add Laptop"));
  await second.until("return document.querySelector('header .subtitle')?.textContent === 'First notes'");
  await openSync(second);
  await second.click(await second.button("Mesh sync"));
  await second.until("return [...document.querySelectorAll('.device-list .device-name')].some((item) => item.textContent === 'Laptop (this device)')");
  await first.until("return document.querySelector(\"section[aria-label='Add a device'] [role=status][data-state=added]\") !== null");
  await first.until("return [...document.querySelectorAll('.device-list .device-name')].some((item) => item.textContent === 'Laptop')");
  // The second app got the relay with the notebook; nobody typed a link there.
  await second.until(`${relayLine}.startsWith('Connected to 127.0.0.1')`.replace("return ", "return (").replace("?? ''", "?? '')"));

  console.log("two-app: waiting for the byte-exact notes");
  const arrives = (name, bytes) => waitFor(async () => {
    try { return (await readFile(join(secondVault, "Projects", name))).equals(bytes); } catch { return false; }
  }, `${name} on the second device`, 900);
  await arrives("Pump.md", note);
  const target = join(secondVault, "Projects", "Pump.md");
  const later = Buffer.from("# Valve\r\n\r\nThrough the relay.\r\n", "utf8");
  await writeFile(join(firstVault, "Projects", "Valve.md"), later);
  await arrives("Valve.md", later);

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

  const token = link.split("#token=")[1];
  for (const [window, config] of [[first, "first-config"], [second, "second-config"]]) {
    assert.ok(!(await window.run("return document.documentElement.outerHTML")).includes(token), "the relay's token is not in the page");
    assert.ok(!(await readFile(join(workspace, `${config}.log`), "utf8")).includes(token), "the relay's token is not logged");
  }

  console.log("two-app: removing the second device from the first");
  // The page was last scrolled to the code below the list.
  const remove = ".device-list button[aria-label='Remove Laptop']";
  const button = await first.css(remove);
  await first.run("document.querySelector(arguments[0]).scrollIntoView({ block: 'center' })", remove);
  await first.click(button).catch(async (error) => {
    error.message += await first.run(`const button = document.querySelector(arguments[0]);
      const box = button.getBoundingClientRect();
      const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return "; box " + JSON.stringify(box) + " in " + innerWidth + "x" + innerHeight + ", on top: " + top?.outerHTML.slice(0, 300);`, remove);
    throw error;
  });
  await first.click(await first.button("Remove device"));
  await first.until(`return [...document.querySelectorAll('.device-list li[data-status=removed] .device-name')]
    .some((item) => item.textContent === 'Laptop')`);
  assert.equal(await first.run("return document.querySelectorAll('.device-list button').length"), 0, "a removed device has nothing to remove");
  assert.deepEqual(await readFile(target), note, "the removed device keeps the notes it already had");
  // The removed device hears of it through the relay, when it next dials: a
  // round is 30 seconds, and after one failed dial the next is a minute away.
  await second.untilWithin(1500, "return document.querySelector('.sync-glance h3')?.textContent === 'This device was removed'");

  // The other way round: a new device shows the code, and the one with the notes types it.
  console.log("two-app: a new device shows the code");
  const removed = sessions.pop();
  await webdriver(removed.url, "DELETE", `/session/${removed.id}`);
  const thirdPlaces = join(workspace, "Third");
  await mkdir(thirdPlaces);
  const third = await launch("third-config", thirdPlaces, secondDriver);
  await third.until("return document.querySelector('.welcome h1')?.textContent === 'Frostflake'");
  await third.click(await third.css('button.welcome-choice[aria-label="Join a synced notebook"]'));
  await third.click(await third.button("Show a code"));
  await third.until(codeShown);
  const shown = await third.run("return document.querySelector('.pairing-code').textContent");
  await first.click(await first.button("Done")); // with the second app
  await first.click(await first.button("Add a device"));
  await first.click(await first.find("xpath", "//section[@aria-label='Add a device']//button[normalize-space()='Type a code' or normalize-space()='Scan or type a code']"));
  await first.fill("section[aria-label='Add a device'] .pair-input", shown);
  await first.click(await first.button("Continue"));
  await third.until("return document.querySelector('.pair-join h3')?.textContent === 'Join First notes from Desk?'");
  await first.until("return document.querySelector(\"section[aria-label='Add a device'] .pair-same .device-fingerprint\") !== null");
  assert.equal(await number(first), await number(third), "both screens show the same number");
  await third.click(await third.button("Change…"));
  await third.until("return document.querySelector('.pair-place span')?.textContent.endsWith(arguments[0])", join(thirdPlaces, "First notes"));
  await third.click(await third.css(".own-choice input")); // Mine
  await third.click(await third.button("Join"));
  await first.click(await first.css(".own-choice input")); // Mine
  await first.click(await first.find("xpath", "//section[@aria-label='Add a device']//button[starts-with(normalize-space(), 'Add ')]"));
  await third.until("return document.querySelector('header .subtitle')?.textContent === 'First notes'");
  await waitFor(async () => {
    try { return (await readFile(join(thirdPlaces, "First notes", "Projects", "Pump.md"))).equals(note); } catch { return false; }
  }, "Pump.md on the third device", 900);
  assert.ok(!(await readFile(join(workspace, "third-config.log"), "utf8")).includes(shown), "the code is not logged");

  console.log("Two desktop apps paired by a short code through an own relay, from the start screen of the second, synced notes byte for byte, one removed the other, and a third joined by showing the code itself.");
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