#!/usr/bin/env node
// Run by scripts/android_widgets.sh.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openPage } from "./webview_page.mjs";

const APP = "dev.frostflake.Frostflake", HOME = `/data/data/${APP}`, VAULT = `${HOME}/vaults/Notes`;
const LAUNCHER = "com.google.android.apps.nexuslauncher";
const [apk, older] = process.argv.slice(2, 4).map((path) => resolve(path)), shots = process.argv[4] && resolve(process.argv[4]);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const run = (args, options = {}) => execFileSync(process.env.ADB, args, { timeout: 180_000, maxBuffer: 256 << 20, stdio: ["ignore", "pipe", "pipe"], ...options });
const adb = (...args) => run(args, { encoding: "utf8" });
const shell = (command) => adb("shell", command).replaceAll("\r", "").trim();
const attempt = (work) => { try { return work(); } catch { return ""; } };
const pid = () => attempt(() => shell(`pidof ${APP}`)).split(" ")[0];
async function until(check, what, seconds = 40) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await pause(400)) { const value = await check(); if (value) return value; }
  throw new Error(`timed out after ${seconds} s waiting for ${what}`);
}
function shot(name) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, `${name}.png`), run(["exec-out", "screencap", "-p"]));
}

// --- files of the app, as root ------------------------------------------------

const read = (path) => shell(`cat '${VAULT}/${path}'`);
function write(path, text) {
  const local = join(tmpdir(), "ff-widget-note");
  writeFileSync(local, text);
  adb("push", local, "/data/local/tmp/ff-note");
  shell(`mkdir -p "$(dirname '${VAULT}/${path}')" && cp /data/local/tmp/ff-note '${VAULT}/${path}' && chown -R $(stat -c %u:%g ${VAULT}) ${VAULT} && restorecon -R ${VAULT}`);
}
const today = shell("date +%F");
const day = (by) => { const date = new Date(`${today}T12:00:00Z`); date.setUTCDate(date.getUTCDate() + by); return date.toISOString().slice(0, 10); };

// --- what is on screen --------------------------------------------------------

const tree = () => attempt(() => { shell("rm -f /sdcard/ff-window.xml; uiautomator dump /sdcard/ff-window.xml"); return shell("cat /sdcard/ff-window.xml"); });
const nodes = () => tree().match(/<node [^>]*>/g) ?? [];
const attribute = (node, name) => (new RegExp(` ${name}="([^"]*)"`).exec(node)?.[1] ?? "").replaceAll("&amp;", "&").replaceAll("&#39;", "'").replaceAll("&quot;", '"');
const words = (node) => `${attribute(node, "text")}\n${attribute(node, "content-desc")}`;
const box = (node) => /bounds="\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]"/.exec(node).slice(1).map(Number);
const says = (pattern) => (node) => words(node).split("\n").some((line) => pattern.test(line));
const has = (id) => (node) => attribute(node, "resource-id").endsWith(`/${id}`);
async function find(test, what, tries = 10) {
  let last = [];
  for (let i = 0; i < tries; i += 1) {
    last = nodes();
    const node = last.find(test);
    if (node) return node;
    await pause(700);
  }
  throw new Error(`no ${what} among ${last.map((node) => words(node).replace("\n", "/")).filter((text) => text !== "/").join(" | ")}`);
}
const middle = (node) => { const [left, top, right, bottom] = box(node); return [(left + right) >> 1, (top + bottom) >> 1]; };
const tap = async (node) => { shell(`input tap ${middle(node).join(" ")}`); await pause(900); };
const tapOn = async (test, what, tries) => tap(await find(typeof test === "function" ? test : says(test), what ?? String(test), tries));
const focus = () => attempt(() => shell("dumpsys window")).match(/mCurrentFocus.*/)?.[0] ?? "";
const [WIDTH, HEIGHT] = /(\d+)x(\d+)/.exec(shell("wm size")).slice(1).map(Number);
const DENSITY = Number(/(\d+)/.exec(shell("wm density"))[1]) / 160;

// --- the home screen ----------------------------------------------------------

async function home() {
  attempt(() => shell("cmd statusbar collapse"));
  shell("input keyevent KEYCODE_HOME");
  await until(() => /launcher/i.test(focus()), "the home screen");
  await pause(1000);
  // The first one can only close what is open there; this one goes to the first page.
  shell("input keyevent KEYCODE_HOME");
  await pause(1000);
  // Only the first page has the date on top.
  for (let i = 0; i < 4 && !nodes().some(says(/^At a glance$/)); i += 1) { shell(`input swipe ${WIDTH * 0.15} ${HEIGHT * 0.62} ${WIDTH * 0.9} ${HEIGHT * 0.62} 250`); await pause(1200); }
}
/** An empty home screen: every widget of before is gone with it. */
async function empty() {
  shell(`pm clear ${LAUNCHER}`);
  await pause(1500);
  await home();
  await pause(2500);
}
async function hold(x, y) { shell(`input swipe ${x} ${y} ${x} ${y} 1100`); await pause(1200); }

/** From the home screen's own list, as a user does it. */
async function add(name) {
  await home();
  await hold(WIDTH / 2, Math.round(HEIGHT * 0.66));
  await tapOn(/^Widgets$/, "Widgets in the menu");
  await tapOn((node) => /search/i.test(words(node)) && /launcher/.test(node), "the search of the widgets");
  shell("input text Frostflake");
  await pause(1500);
  shell("input keyevent KEYCODE_ESCAPE");
  await pause(700);
  const named = (node) => has("widget_name")(node) && attribute(node, "text") === name;
  if (!nodes().some((node) => has("widget_name")(node))) await tapOn((node) => attribute(node, "text") === "Frostflake" && !/EditText/.test(node), "Frostflake in the list");
  let found;
  for (let i = 0; i < 6 && !found; i += 1) {
    found = nodes().find(named);
    if (!found) { shell(`input swipe ${WIDTH / 2} ${HEIGHT * 0.8} ${WIDTH / 2} ${HEIGHT * 0.5} 400`); await pause(900); }
  }
  assert.ok(found, `${name} is not in the list`);
  await tap(found);
  await tapOn(/^Add$|^Add .*widget/, "Add");
  await pause(1500);
}
const settingUp = () => focus().includes("WidgetSetup");

/** A row of the setup, scrolled to if it must be; not the title above, which can say the same. */
async function row(pattern) {
  for (let i = 0; i < 7; i += 1) {
    const all = nodes(), top = box(all.find((one) => attribute(one, "content-desc") === "Preview"))[3];
    // What was chosen in the row before can say the same as this row.
    const node = all.findLast((one) => says(pattern)(one) && box(one)[1] > top && box(one)[3] - box(one)[1] > 8 && box(one)[3] < HEIGHT - 40);
    if (node) return node;
    const down = i < 4 ? [0.85, 0.6] : [0.55, 0.85];
    shell(`input swipe ${WIDTH / 2} ${Math.round(HEIGHT * down[0])} ${WIDTH / 2} ${Math.round(HEIGHT * down[1])} 500`);
    await pause(900);
  }
  return find(says(pattern), String(pattern), 1);
}
async function choose(label, value) { await tap(await row(label)); await tapOn(value); await pause(900); }
async function opacity(percent) {
  await row(/^Background$/);
  const bar = await find((node) => /SeekBar/.test(attribute(node, "class")), "the slider");
  const [left, top, right, bottom] = box(bar), inset = 16 * DENSITY;
  shell(`input tap ${Math.round(left + inset + (right - left - 2 * inset) * percent / 100)} ${(top + bottom) >> 1}`);
  await pause(900);
}
async function save() {
  await tapOn(/^Save$/);
  await until(() => !settingUp(), "the setup to close");
  await pause(2500);
}

/** The button for the setup, there as long as a widget is held for a change. */
const setupButton = (node) => /reconfigure/.test(attribute(node, "resource-id")) || /settings|set up/i.test(attribute(node, "content-desc"));
/** Holds the widget with this in it until the home screen takes it: a pull without that opens the notifications. */
async function grasp(test) {
  for (let i = 0; i < 3; i += 1) {
    const [left, top, right, bottom] = box(around(await find(test, "the widget")));
    await hold((left + right) >> 1, (top + bottom) >> 1);
    if (await find(setupButton, "the button for the setup", 4).catch(() => null)) return;
    await home();
  }
  throw new Error("the home screen did not take hold of the widget");
}
const frames = () => nodes().filter((node) => attribute(node, "resource-id") === "android:id/background");
const around = (node) => { const [x, y] = middle(node); return frames().find((frame) => { const [l, t, r, b] = box(frame); return x >= l && x <= r && y >= t && y <= b; }); };
/** Pulls the lower or right edge of the widget with this in it, by cells. */
async function resize(test, across, down) {
  const before = box(around(await find(test, "the widget")));
  const [left, , right, bottom] = before;
  await grasp(test);
  const cell = [(WIDTH - 40) / 4, HEIGHT * 0.13];
  if (down) shell(`input swipe ${(left + right) >> 1} ${bottom} ${(left + right) >> 1} ${Math.round(bottom + down * cell[1])} 900`);
  await pause(900);
  const now = down ? box(around(await find(test, "the widget"))) : before;
  if (across) shell(`input swipe ${now[2]} ${(now[1] + now[3]) >> 1} ${Math.round(now[2] + across * cell[0])} ${(now[1] + now[3]) >> 1} 900`);
  await pause(900);
  shell("input keyevent KEYCODE_BACK");
  await pause(1500);
  const after = box(around(await find(test, "the widget")));
  return [after[2] - after[0], after[3] - after[1]].map((px) => Math.round(px / DENSITY));
}
const night = async (on) => { shell(`cmd uimode night ${on ? "yes" : "no"}`); await pause(3500); };
/** What Android would do when it has a moment. */
async function refresh() {
  shell(`am broadcast -n ${APP}/.TaskWidget -a android.appwidget.action.APPWIDGET_UPDATE --eia appWidgetIds 1`);
  await pause(1500);
  attempt(() => shell(`cmd jobscheduler run -f ${APP} 7202`));
  await pause(3500);
}
const box_ = (title) => (node) => has("task_box")(node) && attribute(node, "content-desc").includes(title);
/** The app ends, as Android ends it by itself. */
async function close() { await home(); await pause(1500); shell(`am kill ${APP}`); shell(`kill -9 $(pidof ${APP}) 2>/dev/null; true`); await pause(1500); await home(); }

async function open() {
  shell(`am start -W -n ${APP}/.MainActivity`);
  return attach();
}
async function attach() {
  await until(() => pid() && attempt(() => shell("cat /proc/net/unix")).includes(`webview_devtools_remote_${pid()}`), "the app's page", 90);
  adb("forward", "tcp:9222", `localabstract:webview_devtools_remote_${pid()}`);
  const page = await openPage(9222);
  await page.until("return !!window.__TAURI_INTERNALS__ && document.readyState === 'complete'");
  return page;
}

// --- the steps ----------------------------------------------------------------

const failures = [];
/** One after the other; a failed one says why and the rest still run. */
async function step(name, work) {
  const from = Date.now();
  try { await work(); console.log(`PASS ${name} (${Math.round((Date.now() - from) / 1000)} s)`); } catch (error) {
    failures.push(name);
    console.log(`FAIL ${name}: ${error.stack}`);
    try { shot(`failed-${name.replaceAll(/\W+/g, "-")}`); } catch { /* the phone is gone */ }
    console.log(focus());
    console.log(attempt(() => adb("logcat", "-d", "-t", "1500")).split("\n").filter((line) => /frostflake|RustStdout|AndroidRuntime|RemoteViews|AppWidget/i.test(line)).slice(-40).join("\n"));
  }
}

// Without the tag a box is no task in a new notebook, as in the app.
const TASKS = `# Home

- [ ] Buy milk #task #home [due:: ${today}]
- [ ] Pay the rent #task ⏫ [due:: ${day(-1)}]
- [ ] Plan the trip #task #trip [due:: ${day(3)}]
- [ ] Read a book #task
- [x] Old thing #task ✅ ${day(-1)}
`;
const PACKING = `# Packing

For the cabin.

- [ ] Tent
- [x] Map
- [ ] Warm socks

Keys are with Eva.
`;

await step("a notebook", async () => {
  attempt(() => adb("uninstall", APP));
  adb("install", apk);
  const page = await open();
  await page.invoke("create_vault", { name: "Notes", folder: "Notes", guide: false });
  page.close();
  shell(`am force-stop ${APP}`);
  write("Home.md", TASKS);
  write("Packing.md", PACKING);
  write("Ideas.md", "# Ideas\n\nA sauna by the lake.\n");
  (await open()).close();
  await pause(4000);
  await close();
  await night(false);
  await empty();
});

await step("tasks, set up when added", async () => {
  await add("Tasks");
  await until(settingUp, "the setup");
  await pause(2500);
  shot("setup-tasks-light");
  await choose(/^Tasks$/, /^Open$/);
  await choose(/^Group by$/, /^Priority$/);
  shot("setup-tasks-chosen");
  await save();
  await find(says(/^Pay the rent$/), "the task");
  await find(says(/^No priority$/), "a group");
  await find(says(/^Read a book$/), "a task without a date");
  shot("tasks-open-by-priority");
});

await step("a second one of its own", async () => {
  await add("Tasks");
  await until(settingUp, "the setup");
  await pause(1500);
  await choose(/^Tasks$/, /^Tag$/);
  await choose(/^Tag$/, /trip/);
  await choose(/^Theme$/, /^Dark$/);
  await opacity(60);
  await choose(/^Text size$/, /^17$/);
  shot("setup-tasks-dark-look");
  await save();
  await find(says(/^#trip$/), "its title");
  shot("tasks-two");
});

await step("a tick with the app closed", async () => {
  await empty();
  await add("Tasks");
  await until(settingUp, "the setup");
  await pause(1500);
  await save();
  await close();
  assert.equal(pid(), "");
  const before = read("Home.md");
  await tapOn(box_("Buy milk"), "its box");
  await until(() => read("Home.md") !== before, "the tick in the note");
  const now = read("Home.md");
  assert.deepEqual(now.split("\n").filter((line) => !line.includes("Buy milk")), before.split("\n").filter((line) => !line.includes("Buy milk")));
  assert.match(now, /- \[x\] Buy milk #task #home/);
  await pause(1500);
  shot("tasks-ticked");
  await tapOn(box_("Buy milk"), "its box again");
  await until(() => read("Home.md") === before, "the note as it was");
});

await step("resized", async () => {
  const one = says(/Pay the rent/);
  const low = await resize(one, 0, -2);
  await find(says(/^\+\d+ more$|more/), "how many more there are");
  shot("tasks-low");
  console.log(`low: ${low}`);
  const tall = await resize(one, 0, 3);
  await pause(1000);
  shot("tasks-tall");
  console.log(`tall: ${tall}`);
  assert.ok(tall[1] > low[1]);
});

await step("set up again with a long press", async () => {
  await home();
  await grasp(says(/Pay the rent/));
  shot("long-press");
  await tapOn(setupButton, "the button for the setup");
  await until(settingUp, "the setup");
  await pause(1500);
  await choose(/^Group by$/, /^Due date$/);
  await tap(await row(/^Done tasks/));
  await save();
  await find(says(/^Overdue$/), "the groups");
  shot("tasks-by-date");
});

await step("today's note", async () => {
  await empty();
  await add("Today’s note");
  await until(settingUp, "the setup");
  await pause(1500);
  await save();
  shot("daily-none");
  await tapOn(has("tasks_add"), "the plus");
  await until(() => focus().includes("CaptureActivity"), "the capture screen");
  await pause(1000);
  shell("input text Snow%sall%sday");
  await pause(700);
  shot("daily-capture");
  await tapOn(has("capture_save"), "Save");
  const file = await until(() => attempt(() => shell(`find ${VAULT} -name '${today}.md'`)), "the day's note");
  assert.match(shell(`cat '${file}'`), /Snow all day/);
  await home();
  attempt(() => shell(`cmd jobscheduler run -f ${APP} 7202`));
  await find(says(/Snow all day/), "the line on the widget", 20);
  shot("daily");
  await tapOn(says(/Snow all day/), "the line");
  const page = await attach();
  await page.until("return document.body.innerText.includes('Snow all day')");
  await pause(1500);
  shot("daily-opened");
  page.close();
});

await step("a note with boxes", async () => {
  await empty();
  await add("Note");
  await until(settingUp, "the setup");
  await pause(1500);
  shot("setup-note-empty");
  await tap(await row(/^Note$/));
  await tapOn(says(/^Packing$/), "the note");
  await pause(2000);
  shot("setup-note");
  await save();
  await close();
  const before = read("Packing.md");
  shot("note");
  await tapOn(box_("Tent"), "its box");
  await until(() => read("Packing.md") === before.replace("- [ ] Tent", "- [x] Tent"), "the one character");
  await pause(1500);
  shot("note-ticked");
  // Changed from outside, as sync does it: a tick of what was there before is not written over it.
  write("Packing.md", read("Packing.md").replace("Warm socks", "Wool socks"));
  const changed = read("Packing.md");
  await tapOn(box_("Warm socks"), "the box of before");
  await pause(3000);
  assert.equal(read("Packing.md"), changed);
  await find(says(/Wool socks/), "the line as it is now", 20);
  shot("note-changed");
});

await step("shortcuts", async () => {
  await empty();
  await add("Shortcuts");
  await until(settingUp, "the setup");
  await pause(1500);
  for (const name of [/^Packing$/, /^Ideas$/, /^Home$/]) { await tap(await row(/^Add a note$/)); await tapOn(name); await pause(1500); }
  shot("setup-shortcuts");
  await save();
  shot("shortcuts");
  console.log(`shortcuts: ${await resize(says(/^Ideas$/), 0, 1)}`);
  shot("shortcuts-tall");
  await tapOn(/^Ideas$/, "a shortcut");
  const page = await attach();
  await page.until("return document.body.innerText.includes('A sauna by the lake')");
  await pause(1000);
  shot("shortcut-opened");
  page.close();
});

await step("quick capture, one row high", async () => {
  await empty();
  await add("Quick capture");
  await until(settingUp, "the setup");
  await pause(1500);
  shot("setup-capture");
  await save();
  shot("capture");
  const camera = has("widget_photo");
  console.log(`capture 1x1: ${await resize(camera, 0, -1)}`);
  shot("capture-1x1");
  console.log(`capture wide: ${await resize(camera, 3, 0)}`);
  shot("capture-4x1");
});

await step("all kinds, light, dark and the phone's colours", async () => {
  await empty();
  for (const [name, set] of [
    ["Tasks", async () => choose(/^Theme$/, /^Phone’s colors$/)],
    ["Note", async () => { await tap(await row(/^Note$/)); await tapOn(/^Packing$/); await pause(1500); }],
    ["Shortcuts", async () => { for (const note of [/^Packing$/, /^Ideas$/]) { await tap(await row(/^Add a note$/)); await tapOn(note); await pause(1200); } }],
  ]) {
    await add(name);
    await until(settingUp, "the setup");
    await pause(1500);
    await set();
    await save();
  }
  for (const dark of [false, true]) {
    await night(dark);
    await home();
    await home();
    shot(`all-${dark ? "dark" : "light"}-1`);
    shell(`input swipe ${WIDTH * 0.9} ${HEIGHT / 2} ${WIDTH * 0.1} ${HEIGHT / 2} 250`);
    await pause(1500);
    shot(`all-${dark ? "dark" : "light"}-2`);
  }
  await add("Tasks");
  await until(settingUp, "the setup");
  await pause(2000);
  shot("setup-tasks-dark");
  shell("input keyevent KEYCODE_BACK");
  await night(false);
});

await step("after a restart of the phone", async () => {
  await home();
  const placed = () => (shell("dumpsys appwidget").match(new RegExp(`provider=ProviderId\\{[^}]*${APP}`, "g")) ?? []).length;
  const before = placed();
  adb("reboot");
  await pause(10_000);
  run(["wait-for-device"]);
  await until(() => attempt(() => shell("getprop sys.boot_completed")) === "1", "the phone", 240);
  adb("root");
  await pause(3000);
  run(["wait-for-device"]);
  attempt(() => shell("wm dismiss-keyguard"));
  await pause(12_000);
  await home();
  assert.equal(placed(), before);
  await find(says(/Pay the rent/), "the tasks", 20);
  shot("after-restart");
  const text = read("Home.md");
  await tapOn(box_("Pay the rent"), "a box");
  await until(() => read("Home.md") !== text, "the tick in the note");
});

await step("a notebook that is gone", async () => {
  shell(`mv ${VAULT} ${HOME}/vaults/Elsewhere`);
  await refresh();
  await home();
  const seen = nodes().map(words).join("\n");
  shot("notebook-gone");
  shell(`mv ${HOME}/vaults/Elsewhere ${VAULT}`);
  assert.doesNotMatch(seen, /Pay the rent|Buy milk|Tent/, "nothing of it is left on the home screen");
  assert.match(seen, /notebook/);
  await refresh();
  await find(says(/Buy milk/), "the tasks again", 15);
});

await step("the update from the older version", async () => {
  await close();
  await empty();
  write("Home.md", TASKS);
  // The older one starts with these notes and nothing of the widgets' own.
  shell(`am force-stop ${APP}; rm -rf /data/local/tmp/ff-keep; cp -a ${HOME} /data/local/tmp/ff-keep; cd /data/local/tmp/ff-keep; rm -rf lib cache code_cache shared_prefs/widgets.xml widget-*.json`);
  adb("uninstall", APP);
  adb("install", older);
  const owner = shell(`stat -c %u:%g ${HOME}`);
  shell(`cp -a /data/local/tmp/ff-keep/. ${HOME}/; chown -R ${owner} ${HOME}; restorecon -R ${HOME}; rm -rf /data/local/tmp/ff-keep`);
  shell(`am start -W -n ${APP}/.MainActivity`);
  await pause(12_000);
  await empty();
  for (const name of ["Tasks", "Quick capture"]) { await add(name); assert.ok(!settingUp()); }
  await refresh();
  await home();
  await find(says(/Pay the rent/), "the tasks of the older version", 20);
  shot("update-before");
  const before = nodes().filter((node) => /task_title|task_due|tasks_title/.test(attribute(node, "resource-id"))).map((node) => attribute(node, "text"));
  adb("install", "-r", apk);
  await pause(8000);
  await home();
  shot("update-after");
  const after = nodes().filter((node) => /task_title|task_due|tasks_title/.test(attribute(node, "resource-id"))).map((node) => attribute(node, "text"));
  assert.deepEqual(after, before, "the widget shows what it showed");
  await refresh();
  await home();
  const text = read("Home.md");
  await tapOn(box_("Buy milk"), "a box");
  await until(() => read("Home.md") !== text, "the tick in the note");
  assert.match(read("Home.md"), /- \[x\] Buy milk/);
  shot("update-ticked");
});

attempt(() => adb("uninstall", APP));
console.log(failures.length ? `${failures.length} failed: ${failures.join(", ")}` : "all passed");
process.exit(failures.length ? 1 : 0);
