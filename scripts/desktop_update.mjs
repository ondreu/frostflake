#!/usr/bin/env node
// A real update of the AppImage: the older build finds the newer one on a
// release server on this computer, downloads it and restarts as the newer one.
// Then everything that can go wrong, after each of which the installed app has
// to be whole and say what happened. Synthetic vaults only.
//
//   node scripts/desktop_update.mjs FOLDER [SHOTS]
//
// FOLDER comes from `scripts/update_test_builds.sh FOLDER appimage`. Needs
// tauri-driver and a display; `sudo`-less user namespaces for the full disk.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { ARRIVE } from "./desktop_still.mjs";
import { manifestOf } from "./updates_manifest.mjs";

const builds = resolve(process.argv[2] ?? "");
const shots = process.argv[3] && resolve(process.argv[3]);
const only = (process.env.PKM_SCENARIOS ?? "").split(",").filter(Boolean);
const OLD = join(builds, "Frostflake-901.AppImage"), NEW = join(builds, "Frostflake-902.AppImage");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

const key = await readFile(join(builds, "test.key.pub"), "utf8");
function sign(file, version, secret = "test.key") {
  execFileSync("npx", ["tauri", "signer", "sign", "--app-version", version, file], {
    cwd: new URL("../apps/desktop", import.meta.url), stdio: "ignore",
    env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PATH: join(builds, secret), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "" },
  });
  return readFile(`${file}.sig`, "utf8");
}

// ---- The release server -------------------------------------------------

/** What the server has now: file name → bytes, or a function that answers. */
let files = {}, asked = [];
const server = createServer((request, response) => {
  const name = decodeURIComponent(request.url.replace(/^\//, ""));
  asked.push(name);
  const file = files[name];
  if (typeof file === "function") return file(request, response);
  if (file === undefined) { response.writeHead(404); return response.end(); }
  response.writeHead(200, { "content-length": file.length });
  response.end(file);
});
await new Promise((done, failed) => { server.once("error", failed); server.listen(18461, "127.0.0.1", done); });
const URL_BASE = "http://127.0.0.1:18461/nightly";
const PACKAGE = "frostflake-nightly-new-x86_64.AppImage";

async function newVersion() {
  const folder = await mkdtemp(join(tmpdir(), "ff-release-"));
  await copyFile(NEW, join(folder, PACKAGE));
  await sign(join(folder, PACKAGE), "0.0.902");
  const manifest = manifestOf({ folder, version: "0.0.902", url: URL_BASE, key, notes: "- Tables sort by date (#7)\n- The app updates itself", previous: null });
  await rm(folder, { recursive: true });
  return manifest;
}
const good = await newVersion(), newBytes = await readFile(NEW), oldBytes = await readFile(OLD);
const json = (value) => Buffer.from(JSON.stringify(value));
const publish = (manifest = good, bytes = newBytes) => {
  files = { "nightly/latest.json": json(manifest), [`nightly/${PACKAGE}`]: bytes }; asked = [];
};
const withPackage = (change) => ({ ...good, platforms: { "linux-x86_64-appimage": { ...good.platforms["linux-x86_64-appimage"], ...change } } });

// ---- The app ------------------------------------------------------------

async function webdriver(method, path, body) {
  const response = await fetch(`${driver}${path}`, {
    method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(40_000),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`);
  return value;
}

class Window {
  constructor(id) { this.id = id; }
  call(method, path, body) { return webdriver(method, `/session/${this.id}${path}`, body); }
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); }
  invoke(command, args = {}) {
    return this.call("POST", "/execute/async", {
      script: `const done = arguments[arguments.length - 1];
        window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1]).then((ok) => done({ ok }), (error) => done({ error }));`, args: [command, args],
    });
  }
  async until(script, ...args) {
    for (let attempt = 0; attempt < 400; attempt++) {
      let value;
      try { value = await this.run(script, ...args); } catch (error) { if (!/no such frame|unload event|stale element/.test(String(error))) throw error; }
      if (value) return value;
      await pause(100);
    }
    const { ok } = await this.invoke("update_state");
    throw new Error(`timed out waiting for ${script} ${JSON.stringify(args)}; updates: ${JSON.stringify(ok)}; page: ${String(await this.run("return document.body.innerText")).slice(0, 300)}`);
  }
  async find(selector) { await this.until("return !!document.querySelector(arguments[0])", selector); return (await this.call("POST", "/element", { using: "css selector", value: selector }))[ELEMENT]; }
  async click(selector) {
    const element = await this.find(selector);
    await this.run(`${ARRIVE} arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' });`, { [ELEMENT]: element });
    await this.call("POST", `/element/${element}/click`, {});
  }
  async type(selector, text) { await this.call("POST", `/element/${await this.find(selector)}/value`, { text }); }
  async press(text, where = ".update-notice, .settings") {
    await this.until("const b = [...document.querySelectorAll(arguments[1])].flatMap((place) => [...place.querySelectorAll('button')]).find((b) => b.textContent.trim() === arguments[0] && !b.disabled); document.querySelector('[data-press]')?.removeAttribute('data-press'); b?.setAttribute('data-press', ''); return !!b", text, where);
    await this.click("[data-press]");
  }
  async open(path) {
    await this.run("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))");
    await this.type("dialog.switcher input[aria-label='Find a note']", `${path}\uE007`);
    await this.until("return document.querySelector('.doc .note-header')?.dataset.path === arguments[0] && !!document.querySelector('.preview .ProseMirror')", path);
  }
  notice(text) { return this.until("return document.querySelector('.update-notice')?.textContent.includes(arguments[0])", text); }
  async state() { return (await this.invoke("update_state")).ok; }
  /** The state when the look is over. */
  async settled() {
    for (let i = 0; i < 400; i++) { const state = await this.state(); if (state.phase === "idle" && (state.ready || state.trouble || state.newest)) return state; await pause(100); }
    throw new Error(`the look did not end: ${JSON.stringify(await this.state())}`);
  }
  async shot(name) { if (shots) { await pause(1200); await mkdir(shots, { recursive: true }); await writeFile(join(shots, `${name}.png`), Buffer.from(await this.call("GET", "/screenshot"), "base64")); } }
}

let session = null;
async function quit() { if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {}); session = null; }

/** An installed older version with a vault of its own. */
async function install(name, bytes = oldBytes) {
  const space = await mkdtemp(join(tmpdir(), `ff-update-${name}-`)), folder = join(space, "Apps");
  for (const dir of ["Apps", "vault", "config", "xdg-data", "xdg-config", "xdg-cache", "recovery"]) await mkdir(join(space, dir));
  await chmod(join(space, "recovery"), 0o700);
  const app = join(folder, "Frostflake.AppImage");
  await writeFile(app, bytes, { mode: 0o755 });
  await writeFile(join(space, "vault", "Plan.md"), "# Plan\n\nFirst line.\n");
  return { space, folder, app };
}
async function start({ space, app }, run = (command) => `exec ${command}`) {
  await quit();
  const wrapper = join(space, "start");
  await writeFile(wrapper, `#!/bin/sh
export PKM_CONFIG_DIR='${space}/config' XDG_CONFIG_HOME='${space}/xdg-config' XDG_DATA_HOME='${space}/xdg-data' XDG_CACHE_HOME='${space}/xdg-cache'
export PKM_TEST_RECOVERY_STATE='${space}/recovery' APPIMAGE_EXTRACT_AND_RUN=1 TMPDIR='${space}'
${run(`'${app}' '${space}/vault' --allow-write`)} 2>>'${space}/log'
`);
  await chmod(wrapper, 0o755);
  session = (await webdriver("POST", "/session", { capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } } })).sessionId;
  const window = new Window(session);
  await window.until("return !!document.querySelector('.side-foot button[aria-label=\"Settings\"]')");
  return window;
}

/** Processes of an app in `space`, by its folder in their command or environment. */
async function running(space) {
  const found = [];
  for (const pid of (await readdir("/proc")).filter((name) => /^\d+$/.test(name))) {
    try {
      const env = await readFile(`/proc/${pid}/environ`, "utf8"), exe = await readlink(`/proc/${pid}/exe`);
      if (env.includes(`PKM_CONFIG_DIR=${space}/config`) && basename(exe).startsWith("pkm-desktop")) found.push({ pid: Number(pid), cmd: await readFile(`/proc/${pid}/cmdline`, "utf8") });
    } catch { /* gone, or somebody else's */ }
  }
  return found;
}
async function untouched(place, bytes = oldBytes) {
  assert.equal(sha(await readFile(place.app)), sha(bytes), "the installed app changed");
  assert.ok((await stat(place.app)).mode & 0o100, "the installed app can still be started");
  assert.deepEqual(await readdir(place.folder), ["Frostflake.AppImage"], "something was left beside the app");
}
const about = async (window) => {
  await window.click(".side-foot button[aria-label='Settings']");
  await window.until("const b = [...document.querySelectorAll('nav[aria-label=\"Settings sections\"] button')].find((b) => b.textContent.trim() === 'About'); b?.click(); return !!b");
  return window.until("return document.querySelector('.settings')?.innerText.includes('Update channel') && document.querySelector('.settings').innerText");
};

/** Clicks Restart in the notice or in Settings, and waits for the new file. */
async function restart(place, window, where) {
  const { ino } = await stat(place.app);
  await window.press("Restart", where).catch((error) => { if (!/invalid session|ECONN|fetch failed|socket|timeout/i.test(String(error))) throw error; });
  for (let i = 0; i < 200; i++) { if ((await stat(place.app)).ino !== ino) return; await pause(100); }
  throw new Error(`no restart: ${await window.run("return document.querySelector(arguments[0])?.innerText", where)} ${JSON.stringify(await window.state())}`);
}

let failed = 0;
async function scenario(name, work, bytes) {
  if (only.length && !only.includes(name)) return;
  const place = await install(name, bytes), began = Date.now();
  try { await work(place); console.log(`PASS ${name} (${Date.now() - began} ms)`); }
  catch (error) { failed += 1; console.log(`FAIL ${name}: ${error.stack}\n${(await readFile(join(place.space, "log"), "utf8").catch(() => "")).slice(-1500)}`); }
  await quit();
  for (const { pid } of await running(place.space)) try { process.kill(pid); } catch { /* gone */ }
  await pause(300);
  await chmod(place.folder, 0o755);
  await rm(place.space, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}

await scenario("update", async (place) => {
  publish();
  const window = await start(place);
  await window.notice("Update ready");
  await window.shot("notice-old-version");
  assert.match(await about(window), /0\.0\.901/);
  await window.shot("settings-ready");
  await window.click(".settings button[aria-label='Close settings']");
  await untouched(place);
  // Text typed a moment before the restart, that no save has written yet.
  await window.open("Plan.md");
  await window.type(".preview .ProseMirror", "Typed at the last moment ");
  await restart(place, window, '.update-notice');
  await pause(4000);
  const next = await running(place.space);
  assert.equal(next.length, 1, "the new version runs, once");
  assert.match(next[0].cmd, /vault\0--allow-write/, "with the same vault");
  assert.match(await readFile(join(place.space, "vault", "Plan.md"), "utf8"), /Typed at the last moment/, "what was typed is saved");
  assert.deepEqual(await readdir(place.folder), ["Frostflake.AppImage"]);
  process.kill(next[0].pid);
  await pause(1000);
  const after = await start(place);
  const text = await about(after);
  assert.match(text, /0\.0\.902/);
  assert.match(text, /Tables sort by date/, "what changed is told by the new version");
  assert.match(text, /You have the newest version|New versions come by themselves|Looking for/);
  const state = await after.settled();
  assert.deepEqual([state.version, state.ready, state.trouble, state.newest], ["0.0.902", null, null, "0.0.902"]);
  assert.deepEqual(await readdir(join(place.space, "xdg-cache", "cz.frostflake.desktop", "updates")).catch(() => []), [], "the used download is gone");
  await after.shot("settings-new-version");
});

await scenario("from_settings", async (place) => {
  publish();
  const window = await start(place);
  await window.notice("Update ready");
  await window.open("Plan.md");
  await window.type(".preview .ProseMirror", "Typed before Settings ");
  await about(window);
  await restart(place, window, ".settings");
  assert.match(await readFile(join(place.space, "vault", "Plan.md"), "utf8"), /Typed before Settings/);
});

await scenario("later_offline", async (place) => {
  publish();
  let window = await start(place);
  await window.notice("Update ready");
  await window.press("Later");
  await window.until("return !document.querySelector('.update-notice')");
  await pause(500);
  // The next start has no network: the download that waited is offered again.
  files = {};
  window = await start(place);
  await window.notice("Update ready");
  await untouched(place);
});

await scenario("offline", async (place) => {
  files = {}; asked = [];
  const window = await start(place);
  for (let i = 0; i < 100 && !asked.length; i++) await pause(100);
  assert.ok(asked.length, "the app looked");
  await pause(1500);
  assert.deepEqual([(await window.state()).trouble, await window.run("return !!document.querySelector('.update-notice')")], [null, false], "quiet when nobody asked");
  await about(window);
  await window.press("Check for updates");
  await window.until("return document.querySelector('.settings').innerText.includes('has no version for this device yet')");
  await untouched(place);
});

await scenario("wrong_signature", async (place) => {
  // The right version, signed by somebody else.
  const forged = join(place.space, "forged.AppImage");
  await writeFile(forged, newBytes);
  publish(withPackage({ signature: (await sign(forged, "0.0.902", "other.key")).trim() }));
  const window = await start(place);
  await window.notice("not a genuine Frostflake version");
  await window.shot("notice-signature");
  assert.deepEqual([(await window.state()).ready, (await window.state()).trouble], [null, "signature"]);
  await untouched(place);
  // The right signature, over a file that was changed on the way.
  const changed = Buffer.from(newBytes);
  changed[changed.length >> 1] ^= 1;
  publish(good, changed);
  await window.invoke("update_look");
  assert.deepEqual([(await window.state()).ready, (await window.state()).trouble], [null, "signature"]);
  await untouched(place);
});

await scenario("interrupted", async (place) => {
  publish();
  files[`nightly/${PACKAGE}`] = (_, response) => {
    response.writeHead(200, { "content-length": newBytes.length });
    response.write(newBytes.subarray(0, newBytes.length >> 1), () => setTimeout(() => response.destroy(), 200));
  };
  const window = await start(place);
  assert.equal((await window.settled()).trouble, "interrupted");
  assert.equal((await window.state()).ready, null);
  assert.match(await about(window), /download stopped before it was whole/);
  await untouched(place);
  // The app is closed in the middle of the next one.
  files[`nightly/${PACKAGE}`] = (_, response) => { response.writeHead(200, { "content-length": newBytes.length }); response.write(newBytes.subarray(0, 1 << 20)); };
  void window.invoke("update_look").catch(() => {});
  for (let i = 0; i < 100 && (await window.state()).phase !== "downloading"; i++) await pause(50);
  await quit();
  server.closeAllConnections();
  await untouched(place);
  // And then it works.
  publish();
  const again = await start(place);
  await again.notice("Update ready");
});

await scenario("older", async (place) => {
  // A newer app on a channel that is behind: the older version is genuine.
  const folder = await mkdtemp(join(tmpdir(), "ff-release-")), file = join(folder, PACKAGE);
  await copyFile(OLD, file);
  const old = (await sign(file, "0.0.901")).trim();
  await rm(folder, { recursive: true });
  const older = { ...good, version: "0.0.901", platforms: { "linux-x86_64-appimage": { url: `${URL_BASE}/${PACKAGE}`, signature: old } } };
  publish(older, oldBytes);
  const window = await start(place);
  const state = await window.settled();
  assert.deepEqual([state.ready, state.newest, asked.filter((name) => name.endsWith(".AppImage"))], [null, "0.0.901", []], "not even downloaded");
  assert.match(await about(window), /older than yours/);
  // The older version again, announced under a number that sounds new.
  publish({ ...older, version: "0.0.999" }, oldBytes);
  await window.invoke("update_look");
  assert.deepEqual([(await window.state()).ready, (await window.state()).trouble], [null, "signature"]);
  await untouched(place, newBytes);
}, newBytes);

await scenario("read_only_folder", async (place) => {
  if (process.getuid() === 0) { console.log("  as root nothing is read-only: this one needs another user"); if (process.env.CI) throw new Error("run as a normal user"); return; }
  publish();
  await chmod(place.folder, 0o555);
  const window = await start(place);
  await window.notice("may not write to the folder it is in");
  assert.deepEqual(asked.filter((name) => name.endsWith(".AppImage")), [], "nothing is downloaded that cannot be used");
  await untouched(place);
  // The folder becomes read-only only after the download.
  await chmod(place.folder, 0o755);
  await window.invoke("update_look");
  assert.equal((await window.state()).ready?.version, "0.0.902");
  await chmod(place.folder, 0o555);
  await window.invoke("update_restart");
  assert.equal((await window.state()).trouble, "no_access");
  await untouched(place);
});

await scenario("full_disk", async (place) => {
  // A file system of its own, in a namespace that goes with the process, that
  // holds the installed version and no room for a second one.
  const space = Math.ceil((oldBytes.length * 1.4) / 1024);
  const inside = `mount -t tmpfs -o size=${space}k,mode=755 tmpfs '${place.folder}' && cp '${place.space}/installed' '${place.app}' && chmod 755 '${place.app}'`;
  if (spawnSync("unshare", ["-rm", "true"]).status !== 0) { console.log("  no user namespaces here"); if (process.env.CI) throw new Error("allow user namespaces for this check"); return; }
  await copyFile(OLD, join(place.space, "installed"));
  publish();
  const window = await start(place, (command) => `exec unshare -rm sh -c "${inside} && exec ${command}"`);
  await window.notice("Update ready");
  await window.press("Restart");
  await window.notice("not enough space");
  await window.shot("notice-disk-full");
  const [{ pid }] = await running(place.space);
  const there = `/proc/${pid}/root${place.folder}`;
  assert.deepEqual(await readdir(there), ["Frostflake.AppImage"]);
  assert.equal(sha(await readFile(join(there, "Frostflake.AppImage"))), sha(oldBytes));
  assert.ok((await window.invoke("read_note", { path: "Plan.md" })).ok, "the app goes on working");
});

server.close();
server.closeAllConnections();
if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("desktop update checks passed");
