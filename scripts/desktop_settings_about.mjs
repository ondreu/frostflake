#!/usr/bin/env node
// Settings -> About in the real desktop app through tauri-driver: the Source
// link and AGPL notice on a synthetic vault, in light/comfortable and
// dark/compact. Starts only a private WebDriver session; no real vault touched.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const [desktopBinary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary, "usage: desktop_settings_about.mjs PKM_DESKTOP");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const SOURCE = "https://github.com/ondreu/frostflake";
const LICENSE = "AGPL-3.0-or-later";

async function webdriver(method, path, body, timeout = 30000) {
  const response = await fetch(`${driver}${path}`, {
    method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`);
  return value;
}

class Window {
  constructor(id) { this.id = id; }
  call(method, path, body, timeout) { return webdriver(method, `/session/${this.id}${path}`, body, timeout); }
  css(selector) { return this.call("POST", "/element", { using: "css selector", value: selector }); }
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); }
  async click(selector) {
    const found = await this.css(selector);
    return this.call("POST", `/element/${found[ELEMENT]}/click`, {});
  }
  async until(script, ...args) {
    for (let attempt = 0; attempt < 200; attempt++) {
      let value;
      try { value = await this.run(script, ...args); } catch (error) {
        if (!/no such frame|before the unload event|stale element/.test(String(error))) throw error;
      }
      if (value) return value;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`Timed out waiting for ${script}: ${await this.run("return document.body.innerText")}`);
  }
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-about-"));
const vault = join(workspace, "vault");
let session;
try {
  await mkdir(vault);
  await writeFile(join(vault, "About.md"), "# About\r\nA synthetic note.\r\n");
  await mkdir(join(workspace, "config"), { mode: 0o700 });
  await mkdir(join(workspace, "state"), { mode: 0o700 });
  const wrapper = join(workspace, "pkm-desktop-about");
  await writeFile(wrapper, `#!/bin/sh\nexport PKM_CONFIG_DIR='${join(workspace, "config")}'\n`
    + `export PKM_BATCH_STATE='${join(workspace, "state")}'\nexec '${desktopBinary}' '${vault}' --allow-write\n`);
  await chmod(wrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  }, 90000)).sessionId;
  const window = new Window(session);
  await window.until("return !!document.querySelector('.side-foot button[aria-label=Settings]')");

  for (const [mode, density] of [["light", "comfortable"], ["dark", "compact"]]) {
    if (mode === "dark") {
      await window.run(`const saved = JSON.parse(localStorage.getItem('pkm-settings') || '{}');
        localStorage.setItem('pkm-settings', JSON.stringify({ ...saved, mode: 'dark', density: 'compact' }));
        location.reload(); return true;`);
      await window.until("return !!document.querySelector('.side-foot button[aria-label=Settings]')");
    }
    await window.click(".side-foot button[aria-label='Settings']");
    await window.until(`return [...document.querySelectorAll('.settings-workspace .set-nav button')]
      .some(b => b.textContent.trim() === 'About')`);
    await window.run(`[...document.querySelectorAll('.settings-workspace .set-nav button')]
      .find(b => b.textContent.trim() === 'About').click(); return true;`);
    await window.until("return !!document.querySelector('.settings-workspace .about-source-link')");
    const shownRaw = await window.run(`return JSON.stringify((() => {
      const link = document.querySelector('.settings-workspace .about-source-link');
      const license = document.querySelector('.settings-workspace .about-license');
      if (!link || !license) return null;
      const style = getComputedStyle(link);
      const rect = link.getBoundingClientRect();
      return { text: link.textContent.trim(), href: link.getAttribute('href'),
        rel: link.getAttribute('rel'), target: link.getAttribute('target'), tabIndex: link.tabIndex,
        license: license.textContent.trim(), color: style.color, background: style.backgroundColor,
        shown: style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0,
        fontSize: parseFloat(style.fontSize), width: rect.width, height: rect.height,
        theme: document.documentElement.dataset.theme, density: document.documentElement.dataset.density };
    })())`);
    const shown = shownRaw ? JSON.parse(shownRaw) : null;
    assert.ok(shown, "desktop: About link and license rendered");
    assert.equal(shown.text, "Source code", "desktop: clear Source code label");
    assert.equal(shown.href, SOURCE, "desktop: exact source href");
    assert.equal(shown.target, "_blank", "desktop: opens outside the app");
    assert.ok(shown.rel?.split(/\s+/).includes("noopener"), "desktop: rel includes noopener");
    assert.match(shown.license, new RegExp(LICENSE), "desktop: license name visible");
    assert.equal(shown.tabIndex, 0, "desktop: plain anchor is in the tab order");
    assert.equal(shown.theme, mode, "desktop: theme applied");
    assert.equal(shown.density, density, "desktop: density applied");
    assert.equal(shown.shown, true, "desktop: link visible");
    assert.ok(shown.width > 0 && shown.height > 0 && shown.fontSize >= 11, "desktop: link has readable size");
    assert.notEqual(shown.color, shown.background, "desktop: link color differs from its background");
    assert.equal(await window.run(`document.querySelector('.settings-workspace .about-source-link').focus();
      return document.activeElement === document.querySelector('.settings-workspace .about-source-link')`), true,
    "desktop: link is keyboard focusable");
    console.log(`desktop ${mode}/${density}: Settings About shows ${SOURCE} and ${LICENSE}`);
    await window.run("document.querySelector('.settings-workspace .set-head button').click(); return true;");
  }
  console.log("desktop Settings About probe passed");
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`, undefined, 15000).catch(() => {});
  await rm(workspace, { recursive: true, force: true });
}
