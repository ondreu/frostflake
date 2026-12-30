#!/usr/bin/env node
// Run by scripts/flatpak_update.sh.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const work = process.argv[2], ID = "dev.frostflake.Frostflake", driver = "http://127.0.0.1:4474";
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
async function webdriver(method, path, body) {
  const response = await fetch(`${driver}${path}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`);
  return value;
}
async function until(what, check, tries = 300) {
  let last;
  for (let i = 0; i < tries; i++) { try { last = await check(); if (last) return last; } catch (error) { last = error; } await pause(200); }
  throw new Error(`timed out: ${what} (${last instanceof Error ? last.message : JSON.stringify(last)})`);
}
const text = (...args) => execFileSync(args[0], args.slice(1)).toString().trim();
const running = () => text("flatpak", "ps", "--columns=application,commit").split("\n").filter((line) => line.startsWith(ID)).map((line) => line.split(/\s+/)[1]);
const installed = () => text("flatpak", "info", "--user", "--show-commit", ID);
const announce = (version) => writeFile(join(work, "site/beta/latest.json"), JSON.stringify({
  version, notes: "- A change", platforms: { "linux-x86_64-appimage": { url: "http://127.0.0.1:18461/none", signature: "none" } },
}));

await announce("0.0.901");
const program = join(work, "start");
await writeFile(program, `#!/bin/sh\nexec flatpak run ${ID} "$@" 2>>'${work}/log'\n`);
await chmod(program, 0o755);
const { sessionId } = await webdriver("POST", "/session", { capabilities: { alwaysMatch: { "tauri:options": { application: program } } } });
const invoke = async (command, args = {}) => (await webdriver("POST", `/session/${sessionId}/execute/async`, {
  script: "const done = arguments[2]; window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1]).then((ok) => done({ ok }), (error) => done({ error }))", args: [command, args],
})).ok;
const state = () => invoke("update_state");
const settled = (what, check) => until(what, async () => { const now = await state(); if (now.phase !== "idle" || !check(now)) throw new Error(JSON.stringify(now)); return now; });
try {
  await until("the page", () => webdriver("POST", `/session/${sessionId}/execute/sync`, { script: "return document.readyState === 'complete' && !!window.__TAURI_INTERNALS__", args: [] }));
  const first = await settled("the first look", (now) => now.newest === "0.0.901");
  assert.equal(first.way, "flatpak");
  assert.equal(first.channel, "beta");
  assert.equal(first.version, "0.0.901");
  console.log("ok   the installed version is the newest");

  // Announced, but the repository does not have it yet.
  await announce("0.0.902");
  await invoke("update_look");
  assert.equal((await settled("a repository that is behind", (now) => now.trouble)).trouble, "nothing");
  console.log("ok   a repository that is behind changes nothing");

  const before = installed();
  assert.ok(before.startsWith(running()[0]));
  execFileSync("bash", ["-c", "publish"], { stdio: "inherit" });
  // The portal remembers a repository's list for some minutes, longer than this
  // check; the bus is this check's own, so its portal may end.
  const portal = text("dbus-send", "--session", "--print-reply=literal", "--dest=org.freedesktop.DBus", "/", "org.freedesktop.DBus.GetConnectionUnixProcessID", "string:org.freedesktop.portal.Flatpak");
  process.kill(Number(portal.match(/uint32 (\d+)/)[1]));
  await invoke("update_look");
  const ready = await settled("the new version", (now) => now.ready || now.trouble);
  assert.deepEqual(ready.ready, { version: "0.0.902", notes: "- A change" }, JSON.stringify(ready));
  const after = installed();
  assert.notEqual(after, before);
  assert.ok(before.startsWith(running()[0]), "the old version runs until the restart");
  console.log("ok   Flatpak installed the new version beside the running one");

  // The answer never comes: this process ends.
  invoke("update_restart").catch(() => {});
  await until("the new version runs alone", async () => { const now = running(); return now.length > 0 && now.every((commit) => after.startsWith(commit)); });
  const saved = await until("the new version has looked", async () => (await readFile(join(work, "home/.var/app", ID, "config/frostflake/updates.json"), "utf8").catch(() => "")).includes("0.0.902"));
  assert.ok(saved);
  await pause(3000);
  assert.ok(running().length > 0, "it goes on running");
  console.log("ok   the app restarted as the new version");
} catch (error) {
  console.error(await readFile(join(work, "log"), "utf8").catch(() => "no log"));
  throw error;
} finally { await webdriver("DELETE", `/session/${sessionId}`).catch(() => {}); }
