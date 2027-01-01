#!/usr/bin/env node
// Run by scripts/android_background_sync.sh.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { openPage } from "./webview_page.mjs";

const APP = "dev.frostflake.Frostflake", SYNC = `${APP}:sync`;
const apk = resolve(process.argv[2]), mesh = resolve(process.argv[3], "pkm-mesh"), shots = process.argv[4] && resolve(process.argv[4]);
const MINUTES = Number(process.env.MINUTES ?? 16);
// On this computer: the other device's own port, and those that lead to the phone.
const LAPTOP = 47810, PHONE = 47811, CALLS = 47812, PAIRING = 47813, HEARS = 7421;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const adb = (...args) => execFileSync(process.env.ADB, args, { encoding: "utf8", timeout: 180_000, maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"] });
const shell = (command) => adb("shell", command).trim();
const attempt = (work) => { try { return work(); } catch { return ""; } };
const pid = (name) => attempt(() => shell(`pidof ${name}`)).split(" ")[0];
const passed = (what) => console.log(`PASS ${what}`);
const picture = async (name, bytes) => { if (shots) { await mkdir(shots, { recursive: true }); await writeFile(join(shots, `${name}.png`), bytes); } };
const shot = (name) => picture(name, execFileSync(process.env.ADB, ["exec-out", "screencap", "-p"], { maxBuffer: 64 << 20 }));

async function until(check, what, seconds = 60) {
  const began = Date.now();
  let last;
  while (Date.now() - began < seconds * 1000) {
    last = await check();
    if (last) return (Date.now() - began) / 1000;
    await pause(300);
  }
  throw new Error(`timed out after ${seconds} s waiting for ${what}`);
}

const workspace = await mkdtemp(join(tmpdir(), "ff-background-sync-"));
const laptop = { state: join(workspace, "state"), vault: join(workspace, "Laptop") };
await mkdir(laptop.vault);
const write = (path, text) => writeFile(join(laptop.vault, path), text);
const FOLDER = `/data/data/${APP}/vaults/Notes`;
const sum = (bytes) => createHash("sha256").update(bytes).digest("hex");
const phoneSums = () => Object.fromEntries(shell(`cd ${FOLDER} && find . -name '*.md' -not -path './.*' -exec sha256sum {} +`).split("\n").filter(Boolean).map((line) => [line.slice(68), line.slice(0, 64)]));
async function laptopSums() {
  const all = {};
  for (const entry of await readdir(laptop.vault, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name).slice(laptop.vault.length + 1);
    if (entry.isFile() && path.endsWith(".md") && !path.split("/").some((part) => part.startsWith("."))) all[path] = sum(await readFile(join(laptop.vault, path)));
  }
  return all;
}
const sorted = (sums) => JSON.stringify(Object.entries(sums).sort());
const same = async () => sorted(attempt(phoneSums) || {}) === sorted(await laptopSums());
const has = (path, text, folder = FOLDER) => attempt(() => shell(`cat '${folder}/${path}'`)) === text.trim();

// --- what Android says ------------------------------------------------------

/** The sync notification as Android has it, or "". */
function notice() {
  const all = attempt(() => shell("dumpsys notification --noredact"));
  const one = all.split("NotificationRecord(").find((part) => part.includes(`pkg=${APP}`) && /channel=sync\b|mId='?sync|channelId=sync/.test(part)) ?? "";
  return /android\.text=(?:String|SpannableString) \((.*?)\)\n/.exec(one)?.[1] ?? "";
}
const says = (words, seconds = 60) => until(() => words.test(notice()), `the notification to say ${words}, not "${notice()}"`, seconds)
  .catch((error) => { throw new Error(`${error.message}; it says "${notice()}"${attempt(() => shell("dumpsys notification --noredact")).includes(`pkg=${APP}`) ? "" : " and there is none"}`); });

/** Presses a button or a switch of the system. */
async function tap(words, patience = 15) {
  let tree = "";
  for (let i = 0; i < patience; i++) {
    tree = attempt(() => { shell("uiautomator dump /sdcard/ff-window.xml"); return shell("cat /sdcard/ff-window.xml"); });
    const node = tree.match(/<node [^>]*>/g)?.find((one) => words.test(/ text="([^"]*)"/.exec(one)?.[1] ?? "") || words.test(/ content-desc="([^"]*)"/.exec(one)?.[1] ?? ""));
    const place = node && /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node)?.slice(1).map(Number);
    if (place) { shell(`input tap ${(place[0] + place[2]) >> 1} ${(place[1] + place[3]) >> 1}`); return; }
    await pause(1000);
  }
  throw new Error(`no ${words} among ${[...tree.matchAll(/ text="([^"]+)"/g)].map((match) => match[1]).join(" | ")}`);
}

const uid = () => Number(/(?:userId|appId)=(\d+)/.exec(shell(`dumpsys package ${APP}`))[1]);
/** The ports at which this app takes calls. */
const ports = (owner) => [...new Set(["tcp", "tcp6"].flatMap((kind) => shell(`cat /proc/net/${kind}`).split("\n").slice(1).map((line) => line.trim().split(/\s+/))
  .filter((parts) => parts[3] === "0A" && Number(parts[7]) === owner).map((parts) => parseInt(parts[1].split(":")[1], 16))))];
function lead(from, to) {
  attempt(() => adb("emu", "redir", "del", `tcp:${from}`));
  adb("emu", "redir", "add", `tcp:${from}:${to}`);
}
/** Where the other device reaches the phone: its port is another after each start. */
async function reach(owner) {
  let port;
  await until(() => (port = attempt(() => ports(owner))[0]), "the phone to listen");
  lead(PHONE, port);
}

// --- the app and the other device -------------------------------------------

async function open(notebook = true) {
  shell(`am start -W -n ${APP}/.MainActivity`);
  await until(() => pid(APP) && attempt(() => shell("cat /proc/net/unix")).includes(`webview_devtools_remote_${pid(APP)}`), "the app's page");
  adb("forward", "tcp:9222", `localabstract:webview_devtools_remote_${pid(APP)}`);
  const page = await openPage(9222);
  await page.until("return !!window.__TAURI_INTERNALS__ && document.readyState === 'complete'");
  if (notebook) await page.until("return !!(await window.__TAURI_INTERNALS__.invoke('current_vault')) && !!document.querySelector('.phone-shell[data-view]')");
  return page;
}
/** Swipes the app away, as in the list of recent apps. */
async function away() {
  shell("input keyevent KEYCODE_HOME");
  await pause(1500);
  const task = new RegExp(`taskId=(\\d+): ${APP.replaceAll(".", "\\.")}/`).exec(shell("am stack list"))?.[1];
  assert.ok(task, "the app is in the list of recent apps");
  shell(`am stack remove ${task}`);
  await until(() => !pid(APP), "the app to end");
}

let peer;
const heard = [];
function serve() {
  peer = spawn(mesh, ["run", "--state", laptop.state, "--vault", laptop.vault, "--listen", `0.0.0.0:${LAPTOP}`, "--peers", `127.0.0.1:${PHONE}`,
    "--discover", String(HEARS), "--announce", `127.0.0.1:${CALLS}`, "--interval", "5", "--allow-write"], { stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [peer.stdout, peer.stderr]) stream.on("data", (chunk) => heard.push(String(chunk)));
}

/** What the phone did in `minutes` while nobody touched it. */
async function idle(name, minutes, before, middle) {
  shell("dumpsys battery unplug");
  shell("input keyevent KEYCODE_SLEEP");
  await pause(20_000);
  before();
  shell("dumpsys batterystats --reset");
  const owner = uid(), ticks = () => attempt(() => shell(`cat /proc/${pid(SYNC)}/stat`)).split(" ").slice(13, 15).reduce((all, one) => all + Number(one), 0);
  const used = ticks();
  await pause(minutes * 30_000);
  const extra = await middle?.();
  await pause(minutes * 30_000);
  const lines = shell("dumpsys batterystats --checkin").split("\n").map((line) => line.split(",")).filter((parts) => Number(parts[1]) === owner && parts[2] === "l");
  const sumOf = (kind, field) => lines.filter((parts) => parts[3] === kind).reduce((all, parts) => all + Number(parts[field] ?? 0), 0);
  // wl: a name, then per kind its milliseconds and its letter; "p" keeps the processor awake.
  const locks = lines.filter((parts) => parts[3] === "wl" && /frostflake/i.test(parts[4])).map((parts) => Number(parts[parts.indexOf("p", 5) - 1]));
  assert.ok(locks.length && locks.every(Number.isFinite) && locks.some((one) => one > 0), "the time it kept the phone awake can be read");
  const result = {
    minutes, wakeups: sumOf("wua", 5), awakeSeconds: Math.round(locks.reduce((all, one) => all + one, 0) / 100) / 10,
    // nt: mobile received and sent, then Wi-Fi received and sent.
    received: sumOf("nt", 4) + sumOf("nt", 6), sent: sumOf("nt", 5) + sumOf("nt", 7),
    cpuSeconds: (ticks() - used) / 100, estimatedMah: sumOf("pwi", 5), ...extra,
  };
  console.log(`MEASURED ${name} ${JSON.stringify(result)}`);
  if (shots) await writeFile(join(shots, `${name}.txt`), lines.map((parts) => parts.join(",")).join("\n"));
  shell("input keyevent KEYCODE_WAKEUP");
  return result;
}

let failed = false;
/** Goes on after a part that failed, so that one run says all it can. What takes long is only measured when the rest is right. */
async function part(name, work, long = false) {
  if (long && failed) { console.log(`SKIPPED ${name}: something before it failed`); return; }
  try { await work(); } catch (error) { await complain(name, error); }
}
async function complain(name, error) {
  failed = true;
  console.error(`FAILED ${name}:`, error);
  await shot(`failed-${name.replaceAll(/\W+/g, "-")}`).catch(() => {});
  console.error(`notification: "${notice()}"; app ${pid(APP) || "-"}, service ${pid(SYNC) || "-"}`);
  const cut = (text, most) => text.split("\n").slice(0, most).map((line) => line.slice(0, 260)).join("\n");
  console.error(cut(attempt(() => shell("dumpsys notification --noredact")).split("NotificationRecord(").slice(1).filter((one) => one.split("\n")[0].includes(APP)).join("\n---\n"), 60));
  console.error(cut(attempt(() => shell(`dumpsys activity services ${APP}/.SyncService`)), 60));
  console.error(attempt(() => adb("logcat", "-d", "-v", "time", "-s", "Frostflake:V", "RustStdoutStderr:V", "AndroidRuntime:E", "ActivityManager:W", "DEBUG:V")).split("\n").filter((line) => /frostflake|AndroidRuntime|DEBUG|background sync|pkm-desktop|mesh/i.test(line)).slice(-50).map((line) => line.slice(0, 260)).join("\n"));
  // Every notification Android took, changed or removed, with its reason.
  console.error(attempt(() => adb("logcat", "-d", "-v", "time", "-b", "events,main,system")).split("\n").filter((line) => line.includes(APP) && /notification_|NotificationService|PermissionController|am_(foreground|kill|proc_start|proc_died)/.test(line)).slice(-60).map((line) => line.slice(0, 260)).join("\n"));
  console.error(attempt(() => shell(`dumpsys package ${APP}`)).split("\n").filter((line) => /POST_NOTIFICATIONS/.test(line)).join("\n"));
  console.error(heard.join("").split("\n").slice(-12).join("\n"));
  attempt(() => shell("cmd statusbar collapse"));
}
try {
  attempt(() => adb("uninstall", APP));
  adb("install", apk);
  // For reading the app's files and ports, and for killing its process.
  adb("root");
  adb("wait-for-device");
  adb("emu", "redir", "add", `udp:${CALLS}:${HEARS}`);
  shell("settings put global window_animation_scale 0; settings put global transition_animation_scale 0; svc power stayon false");

  let page = await open(false);
  const owner = uid();
  await page.invoke("create_vault", { name: "Notes", folder: "Notes", guide: false });
  page.close();
  shell(`am force-stop ${APP}`);
  page = await open();
  await page.invoke("create_note", { request: { title: "Plan", body: "First line.\n" } });
  // The words stay in this variable, and are worth nothing after this run.
  const kit = await page.invoke("mesh_new_kit");
  await page.invoke("mesh_create_group", { name: "Phone", answers: kit.challenge.map((position) => kit.words[position - 1]) });
  const before = ports(owner);
  const { code } = await page.invoke("mesh_add_device");
  let window;
  await until(() => (window = ports(owner).find((port) => !before.includes(port))), "the pairing to listen");
  lead(PAIRING, window);
  const joining = spawn(mesh, ["join", "--state", laptop.state, "--vault", laptop.vault, "--name", "Laptop", "--peer", `127.0.0.1:${PAIRING}`, "--allow-write", "--yes"], { stdio: ["pipe", "ignore", "pipe"] });
  let trouble = "";
  joining.stderr.on("data", (chunk) => { trouble += chunk; });
  joining.stdin.end(`${code}\n`);
  const joined = new Promise((done) => joining.once("exit", done));
  await until(async () => { if (joining.exitCode !== null) throw new Error(trouble); return (await page.invoke("mesh_pairing"))?.state === "approve"; }, "the laptop to ask");
  await page.invoke("mesh_pairing_answer", { approve: true, terms: null });
  assert.equal(await joined, 0, trouble);
  await reach(owner);
  serve();
  await until(same, "the same notes on both");
  passed("the phone and the laptop are paired");

  await part("off at first", async () => {
    assert.deepEqual(await page.invoke("background_sync"), { on: false, wifiOnly: false, chargingOnly: false, paused: false });
    assert.equal(pid(SYNC), "", "nothing runs before it is switched on");
    const click = (body, ...args) => page.until(body, ...args);
    const SWITCH = "Sync while the app is closed";
    const row = "const row = [...document.querySelectorAll('[data-setting]')].find((one) => one.dataset.setting === arguments[0]);";
    page.close();
    shell(`am force-stop ${APP}`);
    page = await open();
    await reach(owner);
    await click("const b = [...document.querySelectorAll('nav.phone-dock button')].find((b) => b.textContent.trim() === 'Home' || b.getAttribute('aria-label') === 'Home'); b?.click(); return !!b");
    await click("const b = document.querySelector('.phone-tab [aria-label=\"More\"]'); b?.click(); return !!b");
    await click("const b = [...document.querySelectorAll('button, [role=menuitem]')].find((b) => b.textContent.trim() === 'Settings'); b?.click(); return !!b");
    await click("const b = [...document.querySelectorAll('.set-nav button')].find((b) => b.textContent.trim() === 'Sync'); b?.click(); return !!b");
    await click("const b = document.querySelector('.set-ways [data-way=mesh] button'); b?.click(); return !!b");
    await click(`${row} row?.scrollIntoView({ block: "center" }); return !!row`, SWITCH);
    await shot("settings-off");
    await click(`${row} const b = row?.querySelector('[role=switch], button, input'); b?.click(); return !!b`, SWITCH);
    await pause(1500);
    await shot("permission");
    await tap(/^allow$/i);
    await until(() => pid(SYNC), "the service");
    await says(/Frostflake is open/);
    for (const night of ["no", "yes"]) {
      shell(`cmd uimode night ${night}`);
      await pause(2000);
      await click(`${row} row?.scrollIntoView({ block: "center" }); return !!row`, SWITCH);
      await pause(500);
      await shot(`settings-on-${night === "yes" ? "dark" : "light"}`);
    }
    shell("cmd uimode night no");
    passed("switched on in the settings; the service leaves the notes to the open app");
    const kind = shell(`dumpsys activity services ${APP}`);
    assert.match(kind, /types=0x0*10\b|foregroundServiceType=0x0*10\b/i, "connectedDevice");
  });

  await part("with the app closed", async () => {
    page.close();
    await away();
    await reach(owner);
    await says(/Last synced|Syncing|No other device/);
    await write("From the laptop.md", "Written while the app was closed.\n");
    passed(`a note arrives with the app closed, after ${(await until(() => has("From the laptop.md", "Written while the app was closed."), "the laptop's note")).toFixed(1)} s`);
    await says(/Last synced/);
    shell("cmd statusbar expand-notifications");
    await pause(1500);
    await shot("notification");

    await tap(/^pause$/i);
    await says(/Paused/);
    await pause(1500);
    await shot("notification-paused");
    await write("While paused.md", "Waits.\n");
    await pause(20_000);
    assert.ok(!has("While paused.md", "Waits."), "nothing moves while it is paused");
    await tap(/^resume$/i);
    shell("cmd statusbar collapse");
    await reach(owner);
    await until(() => has("While paused.md", "Waits."), "the note after the pause");
    passed("pause and resume in the notification");
  });

  await part("the process ends in the middle", async () => {
    const restarts = [];
    for (let round = 0; round < 4; round++) {
      await mkdir(join(laptop.vault, `Batch ${round}`));
      await Promise.all(Array.from({ length: 250 }, (_, i) => write(`Batch ${round}/${i}.md`, `Round ${round}, note ${i}.\n${"More words in it. ".repeat(i % 40)}\n`)));
      await until(() => Number(attempt(() => shell(`ls '${FOLDER}/Batch ${round}' | wc -l`))) > 5 + round * 40, "the batch to begin");
      const running = pid(SYNC);
      shell(`kill -9 ${running}`);
      restarts.push(Math.round(await until(() => pid(SYNC) && pid(SYNC) !== running, "Android to start the service again", 240)));
      await reach(owner);
      await until(same, "the same bytes on both", 180);
    }
    assert.deepEqual(Object.keys(phoneSums()).filter((path) => /conflict/i.test(path)), [], "no conflict came of it");
    passed(`killed four times in the middle of a sync, nothing is lost; Android started it again after ${restarts.join(", ")} s`);
  });

  await part("the app and the service never write at once", async () => {
    page = await open();
    await says(/Frostflake is open/);
    await reach(owner);
    await write("From the laptop.md", "Changed while the app is open.\n");
    await until(() => has("From the laptop.md", "Changed while the app is open."), "the note in the open app");
    for (let round = 0; round < 6; round++) {
      shell("input keyevent KEYCODE_HOME");
      await reach(owner);
      await write("Turns.md", `Laptop ${round}.\n`);
      await until(() => has("Turns.md", `Laptop ${round}.`), "the laptop's turn");
      page.close();
      page = await open();
      await page.invoke("create_note", { request: { title: `Phone ${round}`, body: `From the phone ${round}.\n` } });
      await reach(owner);
      await until(same, "the same notes after the turn", 90);
    }
    page.close();
    passed("the app and the service take turns");

    // Opened by mistake and left at once: the service has the notebook again.
    for (const moment of [0, 150, 400, 900, 1600, 3000]) {
      shell(`am force-stop ${APP}`);
      shell(`am start -n ${APP}/.MainActivity`);
      await until(() => pid(SYNC), "the service with the app");
      await pause(moment);
      shell("input keyevent KEYCODE_HOME");
      await says(/Last synced|Syncing|No other/, 30);
      await reach(owner);
      await write("Left at once.md", `After ${moment} ms.\n`);
      await until(() => has("Left at once.md", `After ${moment} ms.`), `the note after ${moment} ms`);
    }
    passed("an app that is left while it opens gives the turn back");
  });

  await part("a new name", async () => {
    // As soon as the notebook is open, as somebody can; the service only just let it go.
    page = await open();
    const garden = FOLDER.replace(/Notes$/, "Garden");
    assert.match(await page.invoke("rename_vault", { folder: FOLDER, name: "Garden" }), /\/vaults\/Garden$/);
    page.close();
    await away();
    await reach(owner);
    await write("Under the new name.md", "Here.\n");
    await until(() => has("Under the new name.md", "Here.", garden), "the note in the renamed notebook");
    assert.ok(attempt(() => shell(`ls -d ${FOLDER}`)) === "", "nothing under the old name");
    page = await open();
    await page.invoke("rename_vault", { folder: garden, name: "Notes" });
    page.close();
    await away();
    await reach(owner);
    await until(same, "the same notes on both");
    passed("a renamed notebook goes on and loses nothing");
  });

  await part("what the phone is like", async () => {
    const choose = async (settings) => { const page = await open(); await page.invoke("background_sync_set", { settings, paused: false }); await page.run("window.FrostflakeShell.postMessage(JSON.stringify({ do: 'background-sync' }))"); page.close(); await away(); };
    await choose({ on: true, wifiOnly: true, chargingOnly: false });
    shell("svc wifi disable");
    await says(/Waiting for Wi-Fi/, 90);
    shell("svc wifi enable");
    await says(/Last synced|Syncing|No other/, 120);
    await choose({ on: true, wifiOnly: false, chargingOnly: true });
    shell("dumpsys battery unplug");
    await says(/Waiting for the charger/);
    shell("dumpsys battery set ac 1");
    await says(/Last synced|Syncing|No other/);
    await choose({ on: true, wifiOnly: false, chargingOnly: false });
    shell("dumpsys battery reset");
    passed("only on Wi-Fi, only while charging");
  });

  await part("a restart of the phone", async () => {
    adb("reboot");
    await pause(5000);
    adb("wait-for-device");
    await until(() => attempt(() => shell("getprop sys.boot_completed")) === "1", "the phone to start", 300);
    adb("root");
    await pause(3000);
    adb("wait-for-device");
    attempt(() => shell("input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard"));
    await until(() => pid(SYNC), "the service after the restart", 180);
    // Its reminders are set again after a restart, so the process may be there; the app is not open.
    assert.doesNotMatch(shell("dumpsys activity activities"), /ActivityRecord\{[^}]*dev\.frostflake\.Frostflake\/\.MainActivity/, "the app itself was not opened");
    await reach(owner);
    await write("After the restart.md", "No tap was needed.\n");
    await until(() => has("After the restart.md", "No tap was needed."), "the note after the restart", 90);
    passed("it goes on after a restart of the phone");
  });

  await part("idle", async () => {
    const quiet = await idle("idle", MINUTES, () => {});
    assert.ok(quiet.wakeups <= Math.ceil(MINUTES / 15) + 1, "a wake-up every quarter of an hour at most");
    assert.ok(quiet.awakeSeconds < MINUTES * 60 * 0.05, "awake for under a twentieth of the time");
    assert.ok(quiet.received + quiet.sent < 200_000, "hardly any data");
    const doze = await idle("doze", MINUTES, () => assert.match(shell("dumpsys deviceidle force-idle"), /forced in to (deep )?idle/i), async () => {
      await write("In Doze.md", "Written while the phone sleeps.\n");
      const began = Date.now();
      void until(() => has("In Doze.md", "Written while the phone sleeps."), "", MINUTES * 60).then(() => console.log(`MEASURED a note written in Doze arrived after ${Math.round((Date.now() - began) / 1000)} s`), () => console.log("MEASURED a note written in Doze did not arrive before its end"));
    });
    shell("dumpsys deviceidle unforce; dumpsys battery reset");
    assert.ok(doze.awakeSeconds < MINUTES * 60 * 0.05, "Doze is left alone");
    await until(() => has("In Doze.md", "Written while the phone sleeps."), "the note after Doze", 120);
    passed("idle and Doze measured");
  }, true);

  await part("off again", async () => {
    page = await open();
    await page.invoke("background_sync_set", { settings: { on: false, wifiOnly: false, chargingOnly: false }, paused: false });
    await page.run("window.FrostflakeShell.postMessage(JSON.stringify({ do: 'background-sync' }))");
    await until(() => !pid(SYNC) && notice() === "", "the service to end");
    page.close();
    passed("switched off, nothing is left running");
  });
} catch (error) {
  await complain("pairing", error);
} finally {
  peer?.kill();
  attempt(() => adb("uninstall", APP));
  await rm(workspace, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
