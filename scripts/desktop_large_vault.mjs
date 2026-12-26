#!/usr/bin/env node
// Opens a large vault in the real Linux app and measures it as it is used: the
// time until something is there to see, and the memory of the core and of the
// window's own processes. Run it under a memory limit to know that it holds.
//   python3 scripts/gen_large_vault.py --help      (a synthetic vault)
//   tauri-driver &
//   node scripts/desktop_large_vault.mjs PKM_DESKTOP VAULT PRIVATE_DATA_FOLDER [--json] [--stay MINUTES]
// The data folder takes what the app keeps for itself; with one that was used
// before, it is a second start.
import { chmod, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { openSwitcher } from "./desktop_goto.mjs";

const [desktop, vault, data] = process.argv.slice(2, 5).map((path) => resolve(path));
const stay = process.argv.includes("--stay") ? Number(process.argv[process.argv.indexOf("--stay") + 1]) : 0;
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function webdriver(method, path, body) {
  const response = await fetch(`${driver}${path}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value).slice(0, 400)}`);
  return value;
}

/** Megabytes held by the core and by the processes of the window. */
async function memory() {
  const found = { core: 0, window: 0 };
  for (const id of (await readdir("/proc")).filter((name) => /^\d+$/.test(name))) {
    const name = (await readFile(`/proc/${id}/comm`, "utf8").catch(() => "")).trim();
    const part = name === "pkm-desktop" ? "core" : /^WebKit(Web|Network|GPU)/.test(name) && name !== "WebKitWebDriver" && name !== "WebKitWebDrive" ? "window" : null;
    if (!part) continue;
    // Shared pages are divided among those who share them.
    const pss = /^Pss:\s+(\d+)/m.exec(await readFile(`/proc/${id}/smaps_rollup`, "utf8").catch(() => ""));
    found[part] += Number(pss?.[1] ?? 0) / 1024;
  }
  return found;
}
let id;
let peak = { core: 0, window: 0, both: 0 }, watching = true;
const watch = (async () => {
  while (watching) {
    const { core, window } = await memory();
    peak = { core: Math.max(peak.core, core), window: Math.max(peak.window, window), both: Math.max(peak.both, core + window) };
    await sleep(100);
  }
})();

await mkdir(data, { recursive: true });
const wrapper = join(data, "start");
await writeFile(wrapper, `#!/bin/sh\nexport XDG_DATA_HOME='${data}/data' XDG_CACHE_HOME='${data}/cache' XDG_CONFIG_HOME='${data}/config'\nexec '${desktop}' '${vault}' --allow-write\n`);
await chmod(wrapper, 0o755);

const rows = [];
async function step(name, run) {
  peak = { core: 0, window: 0, both: 0 };
  const began = performance.now();
  const note = await run();
  const ms = Math.round(performance.now() - began);
  await sleep(250);
  const now = await memory();
  if (process.env.SHOTS && id) await writeFile(join(process.env.SHOTS, `${String(rows.length).padStart(2, "0")}-${name.replace(/\W+/g, "-")}.png`), Buffer.from(await call("GET", "/screenshot"), "base64"));
  rows.push({ step: name, ms, core: Math.round(now.core), window: Math.round(now.window), peak: Math.round(peak.both), note });
  console.log(`${name.padEnd(28)}${String(ms).padStart(8)} ms   core ${String(Math.round(now.core)).padStart(5)} MB   window ${String(Math.round(now.window)).padStart(4)} MB   both at most ${String(Math.round(peak.both)).padStart(5)} MB   ${note ?? ""}`);
}

const call = (method, path, body) => webdriver(method, `/session/${id}${path}`, body);
const run = (script, ...args) => call("POST", "/execute/sync", { script, args });
const invoke = (command, args = {}) => call("POST", "/execute/async", { script: `const done = arguments[arguments.length - 1];
  window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1]).then((ok) => done({ ok }), (error) => done({ error }));`, args: [command, args] });
async function until(script, ...args) {
  for (const end = Date.now() + 600_000; Date.now() < end; await sleep(30)) {
    const value = await run(script, ...args).catch((error) => { if (!/no such frame|unload|stale/.test(String(error))) throw error; });
    if (value) return value;
  }
  throw new Error(`timed out: ${script}`);
}
const find = async (selector) => (await call("POST", "/element", { using: "css selector", value: selector }))[ELEMENT];
const type = async (selector, text) => call("POST", `/element/${await find(selector)}/value`, { text });
const click = (selector) => run("const item = document.querySelector(arguments[0]); if (!item) throw new Error('no ' + arguments[0]); item.click(); return true", selector);
const told = () => run("return document.querySelector('.bv-total')?.innerText ?? ''");
const command = async (words, name) => {
  await openSwitcher({ run, until });
  await type("dialog.switcher input[aria-label='Find a note']", words);
  await until("const option = [...document.querySelectorAll('dialog.switcher [role=option]')].find((item) => item.innerText.trim().startsWith(arguments[0])); option?.click(); return !!option", name);
};
const TOP = "const list = document.querySelector('table.bv-table'); let area = list; while (area && !(area.scrollHeight > area.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(area).overflowY))) area = area.parentElement;";
const shown = "return document.querySelectorAll('table.bv-table tr[data-path]').length > 10 && !document.querySelector('.bv-wait') && document.querySelector('table.bv-table tr[data-path]').dataset.path";

try {
  await step("the window is there", async () => {
    id = (await webdriver("POST", "/session", { capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } } })).sessionId;
    await call("POST", "/timeouts", { script: 600_000, pageLoad: 600_000 });
    await until("return document.querySelector('.brand small')?.textContent === 'Local vault' && document.querySelectorAll('nav[aria-label=\"Files\"] button').length > 3");
  });
  await step("search is complete", async () => {
    for (let status; ; await sleep(200)) { status = (await invoke("search_index_status")).ok; if (status && !status.reading && status.bytes) return `${status.notes ?? ""} index ${Math.round(status.bytes / 1e6)} MB`; }
  });
  await step("open Databases", async () => { await command("/open all notes view", "Open all notes view"); await until(shown); return told(); });
  await step("scroll to 40 places", async () => {
    for (let at = 1; at <= 40; at += 1) {
      await run(`${TOP} area.scrollTop = area.scrollHeight * arguments[0]; return true`, (at * 17 % 41) / 41);
      await until(`${TOP} const top = area.getBoundingClientRect(); const row = [...document.querySelectorAll('table.bv-table tbody tr')].find((item) => { const box = item.getBoundingClientRect(); return box.top < top.top + top.height / 2 && box.bottom > top.top + top.height / 2; }); return !!row?.dataset.path`);
    }
    return `${await run("return document.querySelectorAll('table.bv-table tr[data-path]').length")} rows drawn`;
  });
  await run(`${TOP} area.scrollTop = 0; return true`);
  await sleep(1500);
  const before = await until(shown);
  await step("sort by name, Z to A", async () => {
    await click("table.bv-table th[data-column] .bv-head");
    await until("const item = [...document.querySelectorAll('dialog[open] button')].find((one) => one.innerText.trim() === 'Z to A'); item?.click(); return !!item");
    return until("const row = document.querySelector('table.bv-table tr[data-path]'); return row && !document.querySelector('.bv-wait') && row.dataset.path !== arguments[0] && row.dataset.path", before);
  });
  await step("find in the view", async () => {
    await click("button[aria-label='Find in this view']");
    await type("input[aria-label='Find in this view']", "0000777");
    return until("const all = document.querySelectorAll('table.bv-table tr[data-path]'); return all.length && all.length < 20 && all[0].dataset.path");
  });
  await step("search all notes", async () => {
    await openSwitcher({ run, until });
    await type("dialog.switcher input[aria-label='Find a note']", "garden budget");
    await until("return document.querySelectorAll('dialog.switcher [role=option]').length > 3");
    await type("dialog.switcher input[aria-label='Find a note']", "\uE00C");
  });
  await step("Tasks", async () => {
    await run("[...document.querySelectorAll('button')].find((item) => /^[\\d\\s.,+]*Tasks[\\d\\s.,+]*$/.test(item.innerText)).click(); return true");
    await until("return document.querySelectorAll('.tasks-view .tasks-body button').length > 5");
    return run("return document.querySelector('.tasks-part')?.innerText ?? ''");
  });
  await step("Flake", async () => {
    await run("[...document.querySelectorAll('button')].find((item) => item.innerText.trim() === 'Flake').click(); return true");
    await until("return !!document.querySelector('.graph-view canvas')");
    await sleep(3000);
  });
  await step("ten seconds of rest", async () => { await sleep(10_000); });
  // As long as asked: Databases again each minute, while the search model reads.
  for (let minute = 1; minute <= stay; minute += 1) await step(`minute ${minute}`, async () => {
    await sleep(45_000);
    await run("[...document.querySelectorAll('button')].find((item) => item.innerText.trim() === 'Flake').click(); return true");
    await sleep(3000);
    await run("[...document.querySelectorAll('[role=tab], [role=tablist] button')].find((item) => item.innerText.trim() === 'Views').click(); return true");
    await until("return document.querySelectorAll('.bv-table [role=row], .bv-table tr').length > 5");
    const { ok, error } = await invoke("search_model_status");
    return ok?.read ? `the model has read ${ok.read.done} of ${ok.read.total}` : JSON.stringify(ok ?? error);
  });
} finally {
  watching = false;
  await watch;
  if (id) await call("DELETE", "").catch(() => {});
}
if (process.argv.includes("--json")) console.log(JSON.stringify(rows));
