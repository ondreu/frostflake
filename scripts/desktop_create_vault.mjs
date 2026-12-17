#!/usr/bin/env node
// The user's create-vault path: create a vault from inside an already open
// vault (Settings → Vault → Switch vault… → Create a notebook) with the
// organization customized to para/1/2, both with starter content on and off,
// plus the same create from the welcome screen. Extra parents cover a
// symlinked path, a non-ASCII folder and an already synced open vault.
//
//   node scripts/desktop_create_vault.mjs PKM_DESKTOP [EXTRA=1]
import assert from "node:assert/strict";
import { access, chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

const [desktopBinary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary, "usage: desktop_create_vault.mjs PKM_DESKTOP");
const extras = process.argv.includes("EXTRA=1");
const appImage = process.env.PKM_APPIMAGE ? resolve(process.env.PKM_APPIMAGE) : null;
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
    // React may not have rendered the control yet, and a click can reload the
    // page while a query is in flight; both mean "not yet", not a failure.
    for (let attempt = 0; ; attempt++) {
      try {
        const found = await this.call("POST", "/element", { using, value });
        if (found?.[ELEMENT]) return found[ELEMENT];
      } catch (error) {
        if (!/no such element|no such frame|before the unload event/.test(String(error))) throw error;
      }
      if (attempt >= 100) throw new Error(`missing element ${value}`);
      await new Promise((done) => setTimeout(done, 100));
    }
  }
  css(selector) { return this.find("css selector", selector); }
  button(text) { return this.find("xpath", `//button[normalize-space()='${text}']`); }
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); }
  invoke(command, args = {}) {
    return this.call("POST", "/execute/async", {
      script: `const done = arguments[arguments.length - 1];
        window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1])
          .then((ok) => done({ ok }), (error) => done({ error }));`,
      args: [command, args],
    });
  }
  click(element) {
    return this.call("POST", "/execute/sync", {
      script: "arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' });",
      args: [{ [ELEMENT]: element }],
    }).then(() => this.call("POST", `/element/${element}/click`, {}));
  }
  async type(element, text) { return this.call("POST", `/element/${element}/value`, { text }); }
  clear(element) { return this.call("POST", `/element/${element}/clear`, {}); }
  async until(script, ...args) {
    for (let attempt = 0; attempt < 300; attempt++) {
      let value;
      try { value = await this.run(script, ...args); } catch (error) {
        if (!/no such frame|before the unload event|stale element/.test(String(error))) throw error;
      }
      if (value) return value;
      await new Promise((done) => setTimeout(done, 100));
    }
    const text = await this.run("return document.body.innerText");
    throw new Error(`Timed out waiting for ${script} ${JSON.stringify(args)}; page: ${text.slice(0, 400)}`);
  }
}

async function files(directory) {
  const result = {};
  try {
    for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      if (entry.isFile()) result[relative(directory, path)] = (await readFile(path)).toString("hex");
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return result;
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-create-vault-"));
let session;
async function launch({ pick, vault, extraArgs = [], extraEnv = [], binary = desktopBinary }) {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
  const wrapper = join(workspace, `pkm-desktop-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await writeFile(wrapper, `#!/bin/sh\nexport PKM_CONFIG_DIR='${join(workspace, "config")}'\n`
    + `export PKM_TEST_PICK_FOLDER='${pick}'\n`
    + extraEnv.map(([key, value]) => `export ${key}='${value}'\n`).join("")
    + `exec '${binary}' ${vault ? `'${vault}' --allow-write` : ""} ${extraArgs.join(" ")}\n`);
  await chmod(wrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  return new Window(session);
}

async function create(window, { name, starter, preset = "para", nesting = 1, structure = 2, fromWelcome = false }) {
  if (!fromWelcome) {
    await window.click(await window.css(".side-foot button[aria-label='Settings']"));
    await window.click(await window.find("xpath",
      "//nav[@aria-label='Settings sections']/button[normalize-space()='Vault']"));
    await window.click(await window.button("Switch vault…"));
  }
  await window.until("return document.querySelector('.welcome h1')?.textContent === 'Frostflake'");
  await window.click(await window.css('button.welcome-choice[aria-label="Create a notebook"]'));
  const input = await window.css("form.welcome-card input:not([type])");
  await window.clear(input);
  await window.type(input, name);
  await window.click(await window.button("Choose a folder…"));
  await window.until("return document.querySelector('.welcome-location') !== null");
  await window.click(await window.css(".welcome-options summary"));
  await window.run(`const select = document.querySelector('.welcome-profile select');
    select.value = '${preset}'; select.dispatchEvent(new Event('change', { bubbles: true }));`);
  await window.until(`return document.querySelector('.welcome-profile select')?.value === '${preset}'`);
  await window.run(`const sliders = document.querySelectorAll('.welcome-slider input');
    const set = (el, value) => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(value));
    set(sliders[0], ${nesting}); sliders[0].dispatchEvent(new Event('input', { bubbles: true }));
    set(sliders[1], ${structure}); sliders[1].dispatchEvent(new Event('input', { bubbles: true }));
    return true;`);
  await window.until("return document.querySelectorAll('.welcome-slider strong')[0]?.textContent === 'A few folders'");
  await window.until("return document.querySelectorAll('.welcome-slider strong')[1]?.textContent === 'Templates with properties'");
  const checked = await window.run("return document.querySelector('.welcome-starter input')?.checked");
  if (checked !== starter) await window.click(await window.css(".welcome-starter input"));
  await window.until(`return document.querySelector('.welcome-starter input')?.checked === ${starter}`);
  await window.click(await window.button("Create notebook"));
  await window.until(`return document.querySelector('header .subtitle')?.textContent === ${JSON.stringify(name)}`);
}

async function verify(window, { target, name, starter, nesting = 1, structure = 2 }) {
  const seeded = await files(target);
  if (starter) {
    assert.ok(seeded["Start here.md"], `starter note in ${target}: ${Object.keys(seeded)}`);
    assert.ok(seeded["Templates/Person.md"], `object type definitions in ${target}`);
    assert.ok(Object.keys(seeded).some((path) => path.startsWith("Daily/")), `daily note in ${target}`);
    const layout = JSON.parse(Buffer.from(seeded[".frostflake/home/layout.json"], "hex").toString("utf8"));
    assert.deepEqual(layout.cards.map(({title}) => title), ["Tasks", "Notes", "Quick capture", "Daily note"]);
    for (const { id } of layout.cards) assert.ok(seeded[`.frostflake/home/cards/${id}.html`]);
    await window.until("return document.querySelectorAll('.hearth .hearth-card').length === 4");
  } else {
    assert.deepEqual(seeded, {}, "starter content off leaves the new vault empty");
  }
  const canonical = await realpath(target);
  const current = await window.invoke("current_vault");
  assert.equal(current.ok?.path && await realpath(current.ok.path), canonical, JSON.stringify(current));
  assert.equal(current.ok?.writable, true);
  const profiles = [];
  for (const file of await readdir(join(workspace, "config", "profiles"))) {
    profiles.push(JSON.parse(await readFile(join(workspace, "config", "profiles", file), "utf8")));
  }
  assert.ok(profiles.some((profile) => profile.preset === "para"
    && profile.nesting === nesting && profile.structure === structure),
    `profile para/${nesting}/${structure} was saved: ${JSON.stringify(profiles)}`);
  const known = JSON.parse(await readFile(join(workspace, "config", "vaults.json"), "utf8"));
  const listed = await Promise.all(known.map(async (vault) => ({
    ...vault, real: await realpath(vault.location).catch(() => vault.location),
  })));
  assert.ok(listed.some((vault) => vault.name === name && vault.real === canonical && vault.writable),
    `vault list has the new vault: ${JSON.stringify(listed)}`);
}

try {
  const places = join(workspace, "Documents");
  await mkdir(places);
  // The vault that is already open when creation starts, like ~/Dokumenty/Notesa.
  const first = join(places, "Notesa");
  await mkdir(first);
  await writeFile(join(first, "Kept note.md"), "# Kept\n\nDo not touch this note.\n");
  const keptBefore = await files(first);

  // 1. Starter content ON, from inside the open vault, para/1/2.
  let pick = places;
  let window = await launch({ pick, vault: first });
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Notesa'");
  const second = join(places, "Created with starter");
  await create(window, { name: "Created with starter", starter: true });
  await verify(window, { target: second, name: "Created with starter", starter: true });
  assert.deepEqual(await files(first), keptBefore, "the previously open vault is untouched");

  // 2. Starter content OFF, again from inside an open vault.
  window = await launch({ pick, vault: second });
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Created with starter'");
  const third = join(places, "Created empty");
  await create(window, { name: "Created empty", starter: false });
  await verify(window, { target: third, name: "Created empty", starter: false });

  // 3. The same create from the welcome screen (no vault named on launch).
  window = await launch({ pick });
  await window.until("return document.querySelector('header .subtitle')?.textContent === 'Created empty'");
  await create(window, { name: "Created from welcome", starter: true });
  await verify(window, { target: join(places, "Created from welcome"), name: "Created from welcome", starter: true });

  if (extras) {
    // 4. A symlinked parent path (/home -> /var/home style).
    const link = join(workspace, "home");
    await symlink(places, link, "dir");
    window = await launch({ pick: link, vault: third });
    await create(window, { name: "Through symlink", starter: true });
    await verify(window, { target: join(link, "Through symlink"), name: "Through symlink", starter: true });

    // 5. A non-ASCII parent folder.
    const accented = join(workspace, "Stažené");
    await mkdir(accented);
    window = await launch({ pick: accented, vault: third });
    await create(window, { name: "Non ASCII parent", starter: false });
    await verify(window, { target: join(accented, "Non ASCII parent"), name: "Non ASCII parent", starter: false });

    // 6. An XDG Videos folder reached through a symlinked /home-style prefix.
    const realHome = join(workspace, "realhome");
    const videos = join(realHome, "Videos");
    await mkdir(videos, { recursive: true });
    await symlink(realHome, join(workspace, "xdg-home"), "dir");
    const viaHome = join(workspace, "xdg-home", "Videos");
    window = await launch({ pick: viaHome, vault: third, extraEnv: [["XDG_VIDEOS_DIR", videos]] });
    await create(window, { name: "Videos via home", starter: true });
    await verify(window, { target: join(viaHome, "Videos via home"), name: "Videos via home", starter: true });

    // 7. The same flow through a FUSE-mounted AppImage, when one is supplied
    // and the host actually exposes /dev/fuse. The headless rig has neither,
    // so this records the skip instead of claiming a pass.
    if (appImage) {
      try {
        await access("/dev/fuse");
      } catch {
        console.log("FUSE AppImage variant skipped: /dev/fuse is unavailable in this environment.");
      }
      if (await access("/dev/fuse").then(() => true, () => false)) {
        window = await launch({ pick: places, vault: first, binary: appImage });
        await create(window, { name: "FUSE AppImage", starter: true });
        await verify(window, { target: join(places, "FUSE AppImage"), name: "FUSE AppImage", starter: true });
      }
    }
  }

  console.log(`Desktop create-vault checks passed: from an open vault with starter on and off, `
    + `from the welcome screen${extras ? ", through symlinked, non-ASCII and XDG Videos parents" : ""}.`);
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
  await rm(workspace, { recursive: true, force: true });
}