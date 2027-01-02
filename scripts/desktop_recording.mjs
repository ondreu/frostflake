#!/usr/bin/env node
// Recording sound in the real desktop window on Linux, through the app's own
// recorder (`microphone.rs`) and a sound server of this check alone, whose
// microphone plays a tone: time and level, pause, stop; the file is in the
// vault and plays in the app's player; an app that is killed loses at most the
// last seconds and offers the rest at its next start; a microphone that goes
// away saves what there is; without a microphone the app says so.
//
//   tauri-driver &
//   node scripts/desktop_recording.mjs apps/desktop/src-tauri/target/debug/pkm-desktop
// Needs pulseaudio and GStreamer's base and good plug-ins with its PulseAudio one.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openApp, pause } from "./desktop_driver.mjs";

const [binary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(binary, "usage: desktop_recording.mjs PKM_DESKTOP");
const evidence = process.env.FROSTFLAKE_TEST_EVIDENCE;
if (evidence) await mkdir(evidence, { recursive: true });
const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-recording-"));
const vault = join(workspace, "vault");
const staged = async () => {
  const found = [];
  const look = async (folder) => {
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      if (entry.isDirectory()) await look(join(folder, entry.name));
      else if (folder.endsWith("/recordings")) found.push(join(folder, entry.name));
    }
  };
  await look(join(workspace, "data"));
  return found;
};

/** A sound server with nothing but what plays sound, and a microphone when asked for. */
async function soundServer(name, microphone) {
  const home = join(workspace, name);
  await mkdir(home, { mode: 0o700 });
  const socket = join(home, "native");
  const server = spawn("pulseaudio", ["-n", "--daemonize=no", "--exit-idle-time=-1", "--use-pid-file=no", "--disallow-exit",
    "-L", `module-native-protocol-unix socket=${socket} auth-anonymous=1`, "-L", "module-null-sink sink_name=speaker",
    ...(microphone ? ["-L", "module-sine sink=speaker frequency=440",
      // Not module-sine-source: it gives its sound in lumps of seconds, which no microphone does.
      "-L", "module-remap-source master=speaker.monitor source_name=tone"] : [])],
  { stdio: "ignore", env: { ...process.env, HOME: home, XDG_RUNTIME_DIR: home, PULSE_RUNTIME_PATH: home } });
  server.on("error", (error) => { throw error; });
  for (let tries = 0; tries < 100 && !await stat(socket).catch(() => null); tries += 1) await pause(100);
  assert.ok(await stat(socket).catch(() => null), "the sound server starts");
  return { address: `unix:${socket}`, stop: () => { server.kill("SIGKILL"); } };
}

/** How long the file is, from its last whole page, in seconds; and whether it was ended properly. */
function lengthOf(bytes) {
  let at = 0, end = { seconds: 0, whole: false };
  while (at + 27 <= bytes.length) {
    assert.equal(bytes.toString("latin1", at, at + 4), "OggS");
    const table = bytes.subarray(at + 27, at + 27 + bytes[at + 26]);
    const size = 27 + table.length + table.reduce((sum, one) => sum + one, 0);
    if (at + size > bytes.length) break;
    end = { seconds: Number(bytes.readBigInt64LE(at + 6)) / 48_000, whole: (bytes[at + 5] & 4) !== 0 };
    at += size;
  }
  return end;
}

const servers = [];
let app;
const open = async (server) => openApp(binary, workspace, vault, { write: true, before: `export PULSE_SERVER='${server.address}'` });
const row = (path) => `nav[aria-label="Files"] button[title="${path}"]`;
/** A click that waits, as a person does, while a menu or a notice on its way out still covers the place. */
const press = async (selector) => {
  for (let tries = 0; ; tries += 1) {
    try { return await app.click(selector); }
    catch (error) { 
      if (!/intercepted/.test(error.message)) throw error;
      if (tries === 20) throw new Error(`${selector} is covered by ${await app.run(`const box = document.querySelector(arguments[0]).getBoundingClientRect(); const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2); return JSON.stringify(box) + " " + innerWidth + "x" + innerHeight + " " + (top?.closest("[class]")?.outerHTML.slice(0, 300) ?? "nothing")`, selector)}`);
    }
    await pause(200);
  }
};
const phase = (name) => app.until(`return document.querySelector('[data-recording="${name}"]') !== null`);
const start = async () => {
  await press("[data-explorer-new]");
  await press('[data-command="newRecording"]');
};
const seconds = () => app.run(`const [minutes, seconds] = document.querySelector("[data-recording-time]").textContent.split(":").map(Number); return minutes * 60 + seconds`);
const sounds = async () => (await readdir(join(vault, "Attachments")).catch(() => [])).filter((name) => /^Recording \d{14}( \d+)?\.ogg$/.test(name));
const until = async (what, test) => {
  for (let tries = 0; tries < 200; tries += 1) { if (await test()) return; await pause(100); }
  assert.fail(what);
};
/** In CI now and then something stands still for 25 s, the time a call on the desktop's bus may take: longer than `app.until` waits. What took long, and what the player says when it never comes, is printed. */
const patiently = async (script) => {
  const began = Date.now();
  for (let tries = 1; ; tries += 1) {
    try { await app.until(script); break; }
    catch (error) {
      if (tries < 3) continue;
      const player = await app.run(`const one = document.querySelector("audio"); return one && { ready: one.readyState, network: one.networkState, length: String(one.duration), error: one.error?.message ?? null }`);
      throw new Error(`${error.message}; the player: ${JSON.stringify(player)}`);
    }
  }
  if (Date.now() - began > 5_000) console.log(`waited ${Math.round((Date.now() - began) / 1_000)} s for ${script}`);
};
const shot = async (name) => {
  if (!evidence) return;
  // A notice has come in by then.
  await pause(800);
  await writeFile(join(evidence, `${name}.png`), Buffer.from(await app.call("GET", "/screenshot"), "base64"));
};
try {
  await mkdir(vault);
  await writeFile(join(vault, "Start.md"), "Synthetic note.\n");
  const server = await soundServer("with", true);
  servers.push(server);

  // 1. Time, level, pause and stop; the file is in the vault and plays.
  app = await open(server);
  assert.equal((await staged()).length, 0);
  await start();
  await phase("recording");
  await app.until(`return Number(/scaleX\\(([\\d.]+)\\)/.exec(document.querySelector("[data-recording-level]").style.transform)[1]) > 0.3`);
  await until("two seconds", async () => await seconds() >= 2);
  await shot("recording");
  await press("[data-recording-pause]");
  await phase("paused");
  const stood = await seconds();
  await pause(2000);
  assert.equal(await seconds(), stood);
  await press("[data-recording-pause]");
  await until("it goes on", async () => await seconds() >= stood + 2);
  await press("[data-recording-stop]");
  await until("the file is in the vault", async () => (await sounds()).length === 1);
  await app.until(`return document.querySelector("[data-recorder-bar]") === null`);
  const [first] = await sounds();
  const made = lengthOf(await readFile(join(vault, "Attachments", first)));
  assert.ok(made.whole && made.seconds > stood + 1 && made.seconds < stood + 5, JSON.stringify(made));
  assert.equal((await staged()).length, 0, "nothing stays outside the vault");
  // WebKitGTK takes every second Ogg file for one of no length; the player asks again.
  for (let time = 0; time < 4; time += 1) {
    if (time) { await press(row("Start.md")); await patiently(`return !document.querySelector("audio")`); await press(row(`Attachments/${first}`)); }
    await patiently(`return document.querySelector("audio")?.duration > 0`);
    const length = await app.run(`return document.querySelector("audio").duration`);
    assert.ok(Math.abs(length - made.seconds) < 0.5, `the player knows its length: ${length}`);
  }
  await press(".sound-play");
  await app.until(`return document.querySelector("audio").currentTime > 1`);
  await shot("file");

  // 2. Killed while it records: what there is, is offered and saved.
  await start();
  await phase("recording");
  await until("six seconds", async () => await seconds() >= 6);
  for (const id of await app.processes()) try { process.kill(Number(id), "SIGKILL"); } catch { /* gone with the one before */ }
  await app.close();
  const cut = await staged();
  assert.equal(cut.length, 2, cut.join());
  for (const path of cut) assert.equal((await stat(path)).mode & 0o077, 0, "only for the user");
  assert.equal((await sounds()).length, 1);
  app = await open(server);
  await app.until(`return document.querySelector("[data-recording-left]") !== null`);
  await shot("left");
  await press("[data-left-keep]");
  await until("the rest is in the vault", async () => (await sounds()).length === 2);
  const rest = lengthOf(await readFile(join(vault, "Attachments", (await sounds()).find((name) => name !== first))));
  assert.ok(!rest.whole && rest.seconds > 4, `at most two seconds are lost: ${JSON.stringify(rest)}`);
  assert.equal((await staged()).length, 0);

  // 3. The microphone goes away.
  await start();
  await phase("recording");
  await until("two seconds", async () => await seconds() >= 2);
  server.stop();
  await until("what there is, is saved", async () => (await sounds()).length === 3);
  await app.until(`return document.body.textContent.includes("The microphone went away")`);
  assert.deepEqual(await app.errors(), []);
  await app.close();

  // 4. None at all: what the computer plays is no microphone.
  const silent = await soundServer("without", false);
  servers.push(silent);
  app = await open(silent);
  await start();
  await app.until(`return document.body.textContent.includes("No microphone was found")`);
  await shot("none");
  assert.equal((await staged()).length, 0);
  assert.equal((await sounds()).length, 3);
  console.log("Desktop recording passed", JSON.stringify({ made, rest }));
} catch (error) {
  await shot("failed").catch(() => undefined);
  throw error;
} finally {
  await app?.close();
  for (const server of servers) server.stop();
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
