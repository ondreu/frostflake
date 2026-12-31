#!/usr/bin/env node
// Reminders of tasks in the real window, on a synthetic vault: they are off
// until switched on in Settings; the summary and a notification for a task
// reach the desktop once each; a click opens the task.
import { ARRIVE } from "./desktop_still.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [desktopBinary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary, "usage: desktop_reminders.mjs PKM_DESKTOP");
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
    const found = await this.call("POST", "/element", { using, value });
    if (!found?.[ELEMENT]) throw new Error(`Missing element ${value}`);
    return found[ELEMENT];
  }
  css(selector) { return this.find("css selector", selector); }
  button(text) { return this.find("xpath", `//button[normalize-space()='${text}']`); }
  async click(element) {
    await this.call("POST", "/execute/sync", { script: ARRIVE, args: [] });
    return this.call("POST", `/element/${element}/click`, {});
  }
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); }
  async until(script, ...args) {
    const until = Date.now() + 30_000;
    while (Date.now() < until) {
      if (await this.run(`return Boolean(${script})`, ...args)) return;
      await new Promise((done) => setTimeout(done, 200));
    }
    throw new Error(`timed out waiting for ${script}`);
  }
  invoke(command, args = {}) {
    return this.call("POST", "/execute/async", {
      script: `const done = arguments[arguments.length - 1];
        window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1])
          .then((ok) => done({ ok }), (error) => done({ error }));`,
      args: [command, args],
    });
  }
  async screenshot(path) {
    // What moves in has arrived.
    await new Promise((done) => setTimeout(done, 900));
    const png = await this.call("GET", "/screenshot");
    await writeFile(path, Buffer.from(png, "base64"));
  }
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-reminders-"));
const vault = join(workspace, "vault");
const config = join(workspace, "config");
const [told, press] = [join(workspace, "told"), join(workspace, "press")];
await mkdir(vault);
await mkdir(config, { mode: 0o700 });
const NOTE = "- [ ] Pay the rent #task [due:: 2030-05-10]\n- [ ] Old thing #task [due:: 2030-05-01]\n- [ ] Plan the trip #task [scheduled:: 2030-05-10]\n- [ ] Call the bank #task [time:: 15:00] [due:: 2030-05-10]\n";
await writeFile(join(vault, "Day.md"), NOTE);
const evidence = join(root, "test-results");
await mkdir(evidence, { recursive: true });
const daemon = spawn("/usr/bin/python3", [join(root, "scripts/tests/notification_daemon.py"), told, press], { stdio: "inherit" });
const wrapper = join(workspace, "pkm-desktop");
await writeFile(wrapper, `#!/bin/sh\nexport PKM_CONFIG_DIR='${config}' XDG_DATA_HOME='${join(workspace, "data")}'\nexec '${desktopBinary}' '${vault}' --allow-write\n`);
await chmod(wrapper, 0o755);

const seen = async () => (await readFile(told, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
async function shown(count, what) {
  for (const end = Date.now() + 20_000; (await seen()).length < count;) {
    assert.ok(Date.now() < end, `${what}: ${JSON.stringify(await seen())}`);
    await new Promise((done) => setTimeout(done, 100));
  }
  return seen();
}
const choices = async (window) => (await window.invoke("reminders_load")).ok;

let session;
try {
  session = (await webdriver("POST", "/session", { capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } } })).sessionId;
  const window = new Window(session);
  const tick = async (now) => assert.ok(!(await window.invoke("reminders_tick", { now })).error);
  await window.until("document.querySelector('[aria-label=\"Settings\"]') !== null");
  await tick("2030-05-10 12:00");
  assert.deepEqual(await seen(), [], "nothing is sent until it is switched on");

  await window.click(await window.css('[aria-label="Settings"]'));
  await window.until("document.querySelector('.set-group') !== null");
  await window.click(await window.find("xpath", "//*[contains(@class,'set-group')]//button[normalize-space()='Tasks']"));
  await window.until("document.querySelector('[aria-label=\"Remind me of tasks\"]') !== null");
  assert.ok(!await window.run("return document.querySelector('[aria-label=\"Daily summary\"]')"), "the choices come once it is on");
  await window.click(await window.css('[aria-label="Remind me of tasks"]'));
  await window.until("document.querySelector('[aria-label=\"Each task by itself\"]') !== null");
  await window.click(await window.css('[aria-label="Each task by itself"]'));
  await window.click(await window.css('[aria-label="Remind by scheduled date"]'));
  await window.run(`const field = document.querySelector('[aria-label="Time for each task"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "10:30");
    field.dispatchEvent(new Event("input", { bubbles: true }));`);
  for (const end = Date.now() + 10_000; (await choices(window)).eachAt !== "10:30";) {
    assert.ok(Date.now() < end, JSON.stringify(await choices(window)));
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.deepEqual(await choices(window), { on: true, due: true, scheduled: true, start: false, summary: true, summaryAt: "08:00", each: true, eachAt: "10:30", timed: true });
  // As if chosen before the first task was due: by the real clock, a time still
  // to come today would leave that one out.
  const chosen = await choices(window);
  for (const on of [false, true]) assert.ok(!(await window.invoke("reminders_save", { choices: { ...chosen, on }, now: "2030-04-30 23:00" })).error);
  await window.click(await window.css('[aria-label="Show one now"]'));
  assert.equal((await shown(1, "the sample"))[0].title, "This is a reminder");
  await window.run("document.querySelector('[aria-label=\"Show one now\"]').scrollIntoView({ block: 'nearest' })");
  await window.screenshot(join(evidence, "desktop-reminders.png"));

  // The day before: what came while the computer was off is told as well.
  await tick("2030-05-09 12:00");
  assert.deepEqual((await shown(3, "the day before")).slice(1).map(({ title, body }) => [title, body]),
    [["1 task overdue", "Old thing"], ["Old thing", "Was due on 2030-05-01"]]);

  // Half past eight on that day, then noon: each comes once.
  await tick("2030-05-10 08:30");
  assert.deepEqual((await shown(4, "the summary")).slice(3).map(({ title, body }) => [title, body]),
    [["3 tasks for today, 1 overdue", "15:00 Call the bank\nPay the rent\nPlan the trip\nOld thing"]]);
  await tick("2030-05-10 12:00");
  await tick("2030-05-10 12:01");
  const all = await shown(6, "each task");
  assert.deepEqual(all.slice(4).map(({ title, body }) => [title, body]), [["Pay the rent", "Due today"], ["Plan the trip", "Scheduled for today"]]);
  assert.equal(all.length, 6);
  // The one with a time comes at that time.
  await tick("2030-05-10 14:59");
  await tick("2030-05-10 15:00");
  await tick("2030-05-10 15:01");
  assert.deepEqual((await shown(7, "the task with a time")).slice(6).map(({ title, body }) => [title, body]), [["Call the bank", "Due today, 15:00"]]);

  // A click on it opens the task.
  await writeFile(`${press}.new`, String(all[4].number));
  await rename(`${press}.new`, press);
  await window.until("[...document.querySelectorAll('dialog[open], [role=\"dialog\"]')].some((one) => one.textContent.includes('Pay the rent') || [...one.querySelectorAll('input, textarea')].some((field) => field.value.includes('Pay the rent')))");
  await window.screenshot(join(evidence, "desktop-reminder-opened.png"));
  assert.equal(await readFile(join(vault, "Day.md"), "utf8"), NOTE);
  console.log("desktop reminders: off at first, summary and single tasks once a day, one with a time at that time, a click opens the task");
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
  daemon.kill();
  await rm(workspace, { recursive: true, force: true });
}
