#!/usr/bin/env node
// Run by scripts/android_recording.sh.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { openPage } from "./webview_page.mjs";

const APP = "dev.frostflake.Frostflake", HOME = `/data/data/${APP}`, VAULT = `${HOME}/vaults/Notes`;
const apk = resolve(process.argv[2]), shots = process.argv[3] && resolve(process.argv[3]);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const run = (args, options = {}) => execFileSync(process.env.ADB, args, { timeout: 180_000, maxBuffer: 256 << 20, stdio: ["ignore", "pipe", "pipe"], ...options });
const adb = (...args) => run(args, { encoding: "utf8" });
const shell = (command) => adb("shell", command).replaceAll("\r", "").trim();
/** As the app itself: its folder is closed to everybody else. */
const own = (command) => shell(`run-as ${APP} ${command}`);
const attempt = (work) => { try { return work(); } catch { return ""; } };
const pid = () => attempt(() => shell(`pidof ${APP}`)).split(" ")[0];
const passed = (what) => console.log(`PASS ${what}`);
const shot = async (name) => { if (shots) { await pause(1500); await mkdir(shots, { recursive: true }); await writeFile(join(shots, `${name}.png`), run(["exec-out", "screencap", "-p"])); } };
async function until(check, what, seconds = 40) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await pause(300)) { const value = await check(); if (value) return value; }
  throw new Error(`timed out after ${seconds} s waiting for ${what}`);
}

const list = (folder, name) => attempt(() => own(`find ${folder} -type f -name '${name}'`)).split("\n").filter(Boolean);
const bytes = (path) => run(["exec-out", `run-as ${APP} cat '${path}'`]);
const text = (path) => bytes(path).toString("utf8");
const sounds = () => list(`${VAULT}/Attachments`, "Recording*.ogg");
const allowed = () => /android\.permission\.RECORD_AUDIO: granted=true/.test(shell(`dumpsys package ${APP}`));

/** How long the whole pages of an Ogg Opus file are, in seconds. */
function lengthOf(file) {
  let at = 0, samples = 0;
  while (at + 27 <= file.length) {
    assert.equal(file.toString("latin1", at, at + 4), "OggS", `a page at ${at} of ${file.length}`);
    const table = file.subarray(at + 27, at + 27 + file[at + 26]);
    const size = 27 + table.length + table.reduce((sum, one) => sum + one, 0);
    if (at + size > file.length) break;
    const end = Number(file.readBigInt64LE(at + 6));
    if (end > 0) samples = end;
    at += size;
  }
  return samples / 48_000;
}

// --- the system's own screens ------------------------------------------------

/** What is on screen. It answers only while nothing moves there. */
const tree = () => attempt(() => { shell("rm -f /sdcard/ff-window.xml; uiautomator dump /sdcard/ff-window.xml"); return shell("cat /sdcard/ff-window.xml"); });
const attribute = (node, name) => new RegExp(` ${name}="([^"]*)"`).exec(node)?.[1] ?? "";
async function find(test, what) {
  let last = "";
  for (let tries = 0; tries < 12; tries += 1) {
    last = tree();
    const node = last.match(/<node [^>]*>/g)?.find(test);
    if (node) return node;
    await pause(1000);
  }
  throw new Error(`no ${what} among ${[...last.matchAll(/ (?:text|resource-id)="([^"]+)"/g)].map((match) => match[1]).join(" | ")}`);
}
function tapNode(node) {
  const [left, top, right, bottom] = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node).slice(1).map(Number);
  shell(`input tap ${(left + right) >> 1} ${(top + bottom) >> 1}`);
}
/**
 * Android's question is in the tree before it takes touches: a tap that early goes to the screen behind it, and closes
 * quick capture. It also moves while the keyboard goes away. So it is answered in front and at rest, until it is gone.
 */
const answer = async (button) => {
  const asked = () => /mCurrentFocus=.*permissioncontroller/i.test(attempt(() => shell("dumpsys window")));
  const named = (one) => attribute(one, "resource-id").endsWith(`:id/${button}`);
  const seen = () => tree().match(/<node [^>]*>/g)?.find(named);
  await find(named, button);
  await until(asked, "the question in front");
  await until(async () => {
    const before = seen();
    await pause(500);
    const node = seen();
    if (node && before && attribute(node, "bounds") === attribute(before, "bounds") && asked()) { tapNode(node); await pause(1500); }
    return !asked();
  }, "the answer to be taken");
};
const allow = () => answer("permission_allow_foreground_only_button");

// --- in a note, with the web view's recorder ---------------------------------

async function open() {
  shell(`am start -W -n ${APP}/.MainActivity`);
  await until(() => pid() && attempt(() => shell("cat /proc/net/unix")).includes(`webview_devtools_remote_${pid()}`), "the app's page", 90);
  adb("forward", "tcp:9222", `localabstract:webview_devtools_remote_${pid()}`);
  const page = await openPage(9222);
  await page.until("return !!window.__TAURI_INTERNALS__ && document.readyState === 'complete'");
  return page;
}
const click = (page, selector, words = "") => page.until(`const b = [...document.querySelectorAll(arguments[0])].find((b) => !b.disabled && (b.textContent.trim() + "\\n" + (b.getAttribute("aria-label") ?? "")).includes(arguments[1])); b?.click(); return !!b`, selector, words);
async function openNote(page) {
  await click(page, ".phone-find");
  await page.until("const i = document.querySelector('.mobile-search input'); i?.focus(); return !!i");
  await page.send("Input.insertText", { text: "Plan" });
  await page.until("const b = [...document.querySelectorAll('.mobile-search button')].find((b) => b.textContent.trim().startsWith('Plan')); b?.click(); return !!b");
  await page.until("return !!document.querySelector('.preview .ProseMirror')");
}
async function record(page) {
  await click(page, ".phone-tools button", "Insert");
  await click(page, "button, [role=menuitem], [role=option]", "Record audio");
}
const phase = (page, name) => page.until(`return !!document.querySelector('[data-recording="${name}"]')`);
const seconds = (page) => page.run("const [m, s] = document.querySelector('[data-recording-time]').textContent.split(':').map(Number); return m * 60 + s");
const staged = () => list(`${HOME}`, "*.ogg").filter((path) => path.includes("/recordings/"));
const plays = (page) => page.until(`const player = [...document.querySelectorAll("audio")].at(-1); if (!player) return 0;
  if (player.paused && player.currentTime < 0.5) [...document.querySelectorAll(".sound-play")].at(-1).click(); return player.currentTime > 0.5 && player.duration`);

let failed = false;
try {
  attempt(() => adb("uninstall", APP));
  adb("install", apk);
  let page = await open();
  await page.invoke("create_vault", { name: "Notes", folder: "Notes", guide: false });
  const { path } = await page.invoke("create_note", { request: { title: "Plan", body: "First line.\n" } });
  page.close();
  shell(`am force-stop ${APP}`);
  page = await open();
  await openNote(page);
  await page.type("Said aloud: ");
  assert.ok(!allowed());
  assert.equal(staged().length, 0);

  // Asked for only now; a no is said, and a yes records.
  await record(page);
  await find((node) => attribute(node, "resource-id").endsWith("permission_deny_button"), "the question for the microphone");
  await shot("asked");
  await answer("permission_deny_button");
  await page.until("return document.querySelector('[data-recorder-bar] [role=alert]')?.textContent.includes('may not use the microphone')");
  await shot("refused");
  assert.equal(staged().length, 0);
  await click(page, "[data-recording-again]");
  await allow();
  await phase(page, "recording");
  assert.ok(allowed());
  await until(async () => await seconds(page) >= 3, "three seconds");
  await shot("recording");
  const [waiting] = staged();
  assert.ok(waiting && lengthOf(bytes(waiting)) > 0.9, "it is on the disk while it goes on");
  await click(page, "[data-recording-pause]");
  await phase(page, "paused");
  const stood = await seconds(page);
  await pause(2000);
  assert.equal(await seconds(page), stood, "the time stands in a pause");
  await click(page, "[data-recording-pause]");
  await until(async () => await seconds(page) >= stood + 2, "it to go on");
  await click(page, "[data-recording-stop]");
  await until(() => sounds().length === 1 && text(`${VAULT}/${path}`).includes("![["), "the recording in the note");
  assert.ok(text(`${VAULT}/${path}`).includes(sounds()[0].split("/").pop()));
  const made = lengthOf(bytes(sounds()[0]));
  assert.ok(made > stood && made < stood + 8, `${made} s of sound`);
  assert.equal(staged().length, 0, "nothing stays outside the vault");
  const heard = await plays(page);
  assert.ok(Math.abs(heard - made) < 1, `the player says ${heard} s`);
  await shot("note");
  passed(`note: ${made} s`);

  // In the background it waits, and says so.
  await page.type("Again ");
  await record(page);
  await phase(page, "recording");
  await until(async () => await seconds(page) >= 2, "two seconds");
  shell("input keyevent KEYCODE_HOME");
  await pause(5000);
  shell(`am start -n ${APP}/.MainActivity`);
  await phase(page, "paused");
  assert.ok(await seconds(page) < 6, `it paused at ${await seconds(page)} s`);
  await page.until("return document.querySelector('[data-recorder-bar]').textContent.includes('in the background')");
  await shot("background");
  await click(page, "[data-recording-pause]");
  await phase(page, "recording");
  passed("background");

  // Killed in the middle: offered at the next start.
  const before = await seconds(page);
  await until(async () => await seconds(page) >= before + 5, "five more seconds");
  const going = await seconds(page);
  own(`kill -9 ${pid()}`);
  await until(() => !pid(), "the kill");
  page.close();
  assert.equal(staged().length, 1);
  assert.equal(sounds().length, 1);
  page = await open();
  await page.until("return !!document.querySelector('[data-recording-left]')");
  await shot("left");
  await click(page, "[data-left-keep]");
  await until(() => sounds().length === 2, "the saved rest");
  const rest = lengthOf(bytes(sounds().sort().at(-1)));
  assert.ok(rest > going - 4, `${rest} of ${going} s are left`);
  await until(() => text(`${VAULT}/${path}`).split("![[").length === 3, "it in the note");
  assert.equal(staged().length, 0);
  await openNote(page);
  assert.ok(await plays(page) > 1);
  passed(`killed: ${rest} of ${going} s`);
  page.close();

  // --- quick capture, with Android's own recorder ----------------------------

  /** Where a part of the capture screen is. While the time runs the screen never rests, and the system's own look gives nothing. */
  const place = (id) => {
    const activity = shell(`dumpsys activity ${APP}/.CaptureActivity`);
    const frame = /frame=\[(-?\d+),(-?\d+)\]/.exec(shell("dumpsys window windows").split(/Window #\d+/).find((one) => one.includes("CaptureActivity")) ?? "")?.slice(1).map(Number) ?? [0, 0];
    const over = [];
    for (const line of activity.slice(activity.indexOf("View Hierarchy:")).split("\n").slice(1)) {
      const view = /^( *)\S+\{\S+ (\S+) \S+ (-?\d+),(-?\d+)-(-?\d+),(-?\d+)/.exec(line);
      if (!view) continue;
      const depth = view[1].length, [left, top, right, bottom] = view.slice(3).map(Number);
      while (over.length && over.at(-1).depth >= depth) over.pop();
      const at = { depth, x: (over.at(-1)?.x ?? frame[0]) + left, y: (over.at(-1)?.y ?? frame[1]) + top, seen: (over.at(-1)?.seen ?? true) && view[2][0] === "V" };
      over.push(at);
      if (new RegExp(`app:id/${id}[ }]`).test(line)) return at.seen && { x: at.x + ((right - left) >> 1), y: at.y + ((bottom - top) >> 1) };
    }
    return null;
  };
  const tap = async (id) => { const at = await until(() => place(id), id); shell(`input tap ${at.x} ${at.y}`); };
  const focus = () => attempt(() => shell("dumpsys window")).match(/mCurrentFocus.*/)?.[0] ?? "";
  const focused = () => focus().includes("CaptureActivity");
  /** Once the app has ended. A screen started while Android still goes home stays behind the home screen, and Android freezes it. */
  const home = async () => {
    await until(() => !pid(), "the app to end");
    await pause(3000);
    shell("input keyevent KEYCODE_HOME");
    await until(() => /launcher/i.test(focus()), "the home screen");
    await pause(2000);
  };
  const capture = async () => { shell(`am start -n ${APP}/.CaptureActivity`); await until(focused, "the capture screen", 60); await until(() => place("capture_record"), "the button", 30); await pause(2000); };
  const taken = () => list(`${HOME}/files/captures`, "*Recording*.ogg");
  const time = async () => { const [minutes, rest] = attribute(await find((node) => attribute(node, "resource-id").endsWith("/recording_time"), "the time"), "text").split(":").map(Number); return minutes * 60 + rest; };
  const inbox = () => list(`${VAULT}/Inbox`, "*.md");

  // Android ends the app for it, a moment later, and would end the new screen with it.
  shell(`pm revoke ${APP} android.permission.RECORD_AUDIO`);
  await home();
  await capture();
  assert.ok(!allowed() && taken().length === 0);
  await tap("capture_record");
  await allow();
  await until(() => place("recording_stop"), "the row of the recording");
  await pause(4000);
  await shot("capture-recording");
  await tap("recording_pause");
  const shown = await time();
  assert.ok(shown >= 3, `${shown} s`);
  await pause(2000);
  assert.equal(await time(), shown, "the time stands in a pause");
  await shot("capture-paused");
  await tap("recording_pause");
  await pause(2000);
  await tap("recording_stop");
  await until(() => place("recording_stop") === false, "the row to go");
  await shot("capture-ready");
  await tap("capture_save");
  await until(() => inbox().length === 1 && sounds().length === 3, "the capture in the Inbox", 60);
  const third = sounds().find((one) => text(inbox()[0]).includes(one.split("/").pop()));
  assert.ok(third, text(inbox()[0]));
  const spoken = lengthOf(bytes(third));
  assert.ok(spoken > shown && spoken < shown + 6, `${spoken} s`);
  passed(`quick capture: ${spoken} s`);

  // Killed there: the next start brings what there was into the Inbox.
  await capture();
  await tap("capture_record");
  await until(() => place("recording_stop"), "the row of the recording");
  await pause(8000);
  own(`kill -9 ${pid()}`);
  await until(() => !pid(), "the kill");
  assert.equal(taken().length, 1);
  await home();
  await capture();
  await until(() => inbox().length === 2 && sounds().length === 4, "the cut-off recording in the Inbox", 90);
  const cut = lengthOf(bytes(sounds().sort().at(-1)));
  assert.ok(cut > 4, `${cut} s are left of 8`);
  passed(`quick capture killed: ${cut} s of 8`);
} catch (error) {
  failed = true;
  console.error(error);
  await shot("failed").catch(() => {});
  console.error(attempt(() => shell(`dumpsys activity ${APP}/.CaptureActivity`)).slice(0, 12000));
  console.error(attempt(() => own(`find ${HOME} -name '*ecording*' -size +0`)));
  console.error(attempt(() => adb("logcat", "-d", "-t", "1500")).split("\n").filter((line) => /frostflake|RustStdout|AndroidRuntime|MediaRecorder|OggWriter|AudioRecord|chromium/i.test(line)).slice(-80).join("\n"));
} finally {
  attempt(() => adb("uninstall", APP));
}
process.exit(failed ? 1 : 0);
