#!/usr/bin/env node
// A real update on Windows: the NSIS installer of the older build, then the
// app finds, checks and installs the newer one and starts again. Then a wrong
// signature, a cut download and an older version. It installs Frostflake for
// the current user and removes it: only for a CI machine or a test account.
//
//   node scripts/windows_update.mjs FOLDER [SHOTS]
//
// FOLDER comes from `scripts/update_test_builds.sh FOLDER nsis`.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openRelease, pause } from "./update_release.mjs";
import { openPage } from "./webview_page.mjs";

assert.equal(process.platform, "win32");
const builds = resolve(process.argv[2] ?? ""), shots = process.argv[3] && resolve(process.argv[3]);
const folder = join(process.env.LOCALAPPDATA, "Frostflake");
assert.ok(!existsSync(folder), `${folder} exists: this check needs a user without Frostflake`);
const release = await openRelease({ builds, ending: ".exe", name: "frostflake-nightly-new-x86_64-setup.exe" });
const space = await mkdtemp(join(tmpdir(), "ff-update-")), vault = join(space, "vault");
await mkdir(vault);
await writeFile(join(vault, "Plan.md"), "# Plan\r\n\r\nFirst line.\r\n");

const log = openSync(join(space, "log"), "a");
const powershell = (command) => execFileSync("powershell", ["-NoProfile", "-Command", command], { encoding: "utf8" }).trim();
const program = async () => join(folder, (await readdir(folder)).find((name) => name.endsWith(".exe") && !/uninstall/i.test(name)));
const versionOf = (path) => powershell(`(Get-Item '${path}').VersionInfo.ProductVersion`);
const running = (path) => JSON.parse(powershell(`ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq '${path}' } | Select-Object ProcessId, CommandLine)`) || "[]");
const end = (path) => { for (const { ProcessId } of running(path)) spawnSync("taskkill", ["/F", "/T", "/PID", String(ProcessId)]); };
async function setUp(installer) {
  execFileSync(installer, ["/S"]);
  return program();
}
async function start(path) {
  end(path);
  await pause(1500);
  spawn(path, [vault, "--allow-write"], { detached: true, stdio: ["ignore", log, log] }).unref();
  return openPage(9333);
}
const shot = async (page, name) => { if (shots) { await mkdir(shots, { recursive: true }); await writeFile(join(shots, `${name}.png`), await page.shot()); } };

let app;
try {
  app = await setUp(release.OLD);
  assert.match(versionOf(app), /^0\.0\.901/);

  release.publishForged();
  let page = await start(app);
  await page.notice("not a genuine Frostflake version");
  assert.deepEqual([(await page.state()).ready, (await page.state()).trouble], [null, "signature"]);
  release.publishChanged();
  await page.invoke("update_look");
  assert.deepEqual([(await page.state()).ready, (await page.state()).trouble], [null, "signature"]);
  console.log("PASS wrong_signature");

  release.publishForeign();
  await page.invoke("update_look");
  assert.deepEqual([(await page.state()).ready, (await page.state()).trouble], [null, "signature"]);
  console.log("PASS package of another computer");

  release.publishHalf();
  await page.invoke("update_look");
  assert.deepEqual([(await page.state()).ready, (await page.state()).trouble], [null, "interrupted"]);
  console.log("PASS interrupted");

  release.publishRenamed();
  await page.invoke("update_look");
  assert.deepEqual([(await page.state()).ready, (await page.state()).trouble], [null, "signature"]);
  assert.match(versionOf(app), /^0\.0\.901/, "none of them changed the installed app");
  console.log("PASS older under a new number");

  release.publish();
  page.close();
  page = await start(app);
  await page.notice("Update ready");
  await shot(page, "windows-notice");
  await page.until("return !!document.querySelector('.side-foot button[aria-label=\"Settings\"]')");
  // Another process from the same file would be ended by the installer.
  const other = spawn(app, ["mcp", vault], { stdio: ["pipe", "ignore", "ignore"] });
  await pause(1500);
  await page.press("Restart", ".update-notice");
  await page.notice("open in another window");
  other.kill();
  await pause(1500);
  await page.run("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))");
  await page.until("const i = document.querySelector(\"dialog.switcher input[aria-label='Find a note']\"); i?.focus(); return !!i");
  await page.run("document.execCommand('insertText', false, 'Plan.md')");
  await page.until("return document.activeElement?.value === 'Plan.md'");
  await pause(800);
  await page.run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))");
  await page.until("return document.querySelector('.doc .note-header')?.dataset.path === 'Plan.md' && !!document.querySelector('.preview .ProseMirror')");
  await page.type("Typed at the last moment ");
  await page.press("Restart", ".update-notice").catch((error) => { if (!/page is gone/.test(error.message)) throw error; });
  for (let i = 0; i < 90 && !(existsSync(app) && versionOf(app).startsWith("0.0.902") && running(app).length); i++) await pause(1000);
  assert.match(versionOf(app), /^0\.0\.902/);
  await pause(2000);
  const [next, ...more] = running(app);
  assert.ok(next, "the new version runs");
  assert.equal(more.length, 0, "once");
  assert.ok(next.CommandLine.includes(vault) && next.CommandLine.includes("--allow-write"), `with the same vault: ${next.CommandLine}`);
  assert.match(await readFile(join(vault, "Plan.md"), "utf8"), /Typed at the last moment/, "what was typed is saved");
  page = await start(app);
  const state = await page.settled();
  assert.deepEqual([state.version, state.ready, state.trouble, state.newest], ["0.0.902", null, null, "0.0.902"]);
  assert.match(state.changes, /Tables sort by date/);
  await page.until("const b = document.querySelector('.side-foot button[aria-label=\"Settings\"]'); b?.click(); return !!b");
  await page.until("const b = [...document.querySelectorAll('nav[aria-label=\"Settings sections\"] button')].find((b) => b.textContent.trim() === 'About'); b?.click(); return document.querySelector('.settings')?.innerText.includes('0.0.902')");
  await shot(page, "windows-settings");
  console.log("PASS update");

  release.publish(release.older, release.oldBytes);
  await page.invoke("update_look");
  assert.deepEqual([(await page.state()).ready, (await page.state()).newest, release.fetched()], [null, "0.0.901", []], "an older version is not even downloaded");
  console.log("PASS older");
  page.close();
} catch (error) {
  console.error((await readFile(join(space, "log"), "utf8")).slice(-3000));
  console.error(powershell("Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'frostflake|pkm|webview' } | Select-Object -First 6 Name, CommandLine | Format-List | Out-String -Width 400"));
  if (shots) {
    await mkdir(shots, { recursive: true });
    powershell(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $p = New-Object System.Drawing.Bitmap $b.Width, $b.Height; [System.Drawing.Graphics]::FromImage($p).CopyFromScreen(0, 0, 0, 0, $p.Size); $p.Save('${join(shots, "windows-failed.png")}')`);
  }
  throw error;
} finally {
  release.close();
  closeSync(log);
  if (app) end(app);
  const uninstall = join(folder, "uninstall.exe");
  if (existsSync(uninstall)) spawnSync(uninstall, ["/S"]);
  await pause(2000);
  await rm(space, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}
