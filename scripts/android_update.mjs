#!/usr/bin/env node
// Run by scripts/android_update.sh.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { openRelease, pause } from "./update_release.mjs";
import { openPage } from "./webview_page.mjs";

const APP = "dev.frostflake.Frostflake";
const builds = resolve(process.argv[2]), shots = process.argv[3] && resolve(process.argv[3]);
const adb = (...args) => execFileSync(process.env.ADB, args, { encoding: "utf8", timeout: 120_000, maxBuffer: 64 << 20 });
const shell = (command) => adb("shell", command).trim();
const attempt = (work) => { try { return work(); } catch { return ""; } };
const release = await openRelease({ builds, ending: ".apk", name: "frostflake-nightly-new-x86_64.apk" });
const versionCode = () => Number(/versionCode=(\d+)/.exec(shell(`dumpsys package ${APP}`))?.[1]);
const shot = async (name) => { if (shots) { await mkdir(shots, { recursive: true }); await writeFile(join(shots, `${name}.png`), execFileSync(process.env.ADB, ["exec-out", "screencap", "-p"], { maxBuffer: 64 << 20 })); } };

async function start() {
  shell(`am force-stop ${APP}`);
  // -W returns when the window is there; the page follows.
  shell(`am start -W -n ${APP}/.MainActivity`);
  for (let i = 0; i < 120; i++) {
    const pid = attempt(() => shell(`pidof ${APP}`)).split(" ")[0];
    if (pid && attempt(() => shell("cat /proc/net/unix")).includes(`webview_devtools_remote_${pid}`)) {
      adb("forward", "tcp:9222", `localabstract:webview_devtools_remote_${pid}`);
      const page = await openPage(9222);
      await page.until("return !!window.__TAURI_INTERNALS__ && document.readyState === 'complete'");
      return page;
    }
    await pause(500);
  }
  throw new Error("the app did not start");
}

/** Taps a button of the system by its words, or says that it is not there. */
async function tap(words, patience = 30) {
  let tree = "";
  for (let i = 0; i < patience; i++) {
    tree = attempt(() => { shell("uiautomator dump /sdcard/ff-window.xml"); return shell("cat /sdcard/ff-window.xml"); });
    const node = tree.match(/<node [^>]*>/g)?.find((one) => words.test(/ text="([^"]*)"/.exec(one)?.[1] ?? ""));
    const place = node && /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node)?.slice(1).map(Number);
    if (place) { shell(`input tap ${(place[0] + place[2]) >> 1} ${(place[1] + place[3]) >> 1}`); return true; }
    await pause(1000);
  }
  console.log([...tree.matchAll(/ text="([^"]+)"/g)].map((match) => match[1]).join(" | "));
  return false;
}

let failed = false;
try {
  attempt(() => adb("uninstall", APP));
  adb("install", release.OLD);
  assert.equal(versionCode(), 901);
  // The phone reaches this computer's release server by its own address.
  adb("reverse", "tcp:18461", "tcp:18461");
  release.publishForged();
  let page = await start();
  const made = await page.invoke("create_vault", { name: "Update", folder: "Update", guide: false });
  assert.ok(made.writable);
  const { path } = await page.invoke("create_note", { request: { title: "Plan", body: "First line.\n" } });
  const text = () => shell(`run-as ${APP} cat 'vaults/Update/${path}'`);
  assert.match(text(), /First line/);
  let state = await page.settled();
  assert.deepEqual([state.version, state.way, state.ready, state.trouble], ["0.0.901", "system", null, "signature"]);
  release.publishChanged();
  await page.invoke("update_look");
  state = await page.state();
  assert.deepEqual([state.ready, state.trouble], [null, "signature"]);
  console.log("PASS wrong_signature");

  release.publishForeign();
  await page.invoke("update_look");
  state = await page.state();
  assert.deepEqual([state.ready, state.trouble], [null, "signature"]);
  console.log("PASS package of another phone");

  release.publishHalf();
  await page.invoke("update_look");
  state = await page.state();
  assert.deepEqual([state.ready, state.trouble], [null, "interrupted"]);
  console.log("PASS interrupted");

  release.publishRenamed();
  await page.invoke("update_look");
  state = await page.state();
  assert.deepEqual([state.ready, state.trouble], [null, "signature"]);
  console.log("PASS older under a new number");

  release.publish();
  page.close();
  page = await start();
  await page.notice("Update ready");
  await shot("android-notice");
  // Text no save has written yet, typed in the note itself.
  await page.until("const b = document.querySelector('.phone-find'); b?.click(); return !!b");
  await page.until("const i = document.querySelector('.mobile-search input'); i?.focus(); return !!i");
  await page.send("Input.insertText", { text: "Plan" });
  await page.until("const b = [...document.querySelectorAll('.mobile-search button')].find((b) => b.textContent.trim().startsWith('Plan')); b?.click(); return !!b");
  await page.type("Typed at the last moment ");
  await page.until("const b = document.querySelector('.update-notice button'); b?.click(); return !!b");
  // Android asks once whether this app may bring new versions, then what to do.
  await pause(4000);
  await shot("android-installer");
  if (await tap(/^settings$/i, 8)) await tap(/^allow from this source$/i);
  // Back from there, and yes to the installer, or to the app's own notice when Android went back to that.
  for (let i = 0; i < 15 && attempt(versionCode) !== 902; i++) {
    await pause(2500);
    if (!await tap(/^update$|^install$/i, 2)) shell("input keyevent KEYCODE_BACK");
    await shot(`android-step-${i}`);
  }
  assert.equal(versionCode(), 902);
  assert.match(text(), /Typed at the last moment/, "the notes are there, with what was typed");
  page.close();
  page = await start();
  state = await page.settled();
  assert.deepEqual([state.version, state.ready, state.trouble, state.newest], ["0.0.902", null, null, "0.0.902"]);
  assert.match(state.changes, /Tables sort by date/);
  console.log("PASS update");

  release.publish(release.older, release.oldBytes);
  await page.invoke("update_look");
  state = await page.state();
  assert.deepEqual([state.ready, state.newest, release.fetched()], [null, "0.0.901", []], "an older version is not even downloaded");
  console.log("PASS older");
  page.close();
} catch (error) {
  failed = true;
  console.error(error);
  await shot("android-failed").catch(() => {});
  console.error(attempt(() => adb("logcat", "-d", "-t", "400")).split("\n").filter((line) => /frostflake|RustStdout|updates:|AndroidRuntime/i.test(line)).slice(-60).join("\n"));
} finally {
  release.close();
  attempt(() => adb("reverse", "--remove", "tcp:18461"));
  attempt(() => adb("uninstall", APP));
}
process.exit(failed ? 1 : 0);
