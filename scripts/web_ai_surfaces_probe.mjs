#!/usr/bin/env node
// Browser probe for the AI dock and AI workspace while no agent is connected
// (docs/ui-spec.md "Agent", design kit V9 "AI"): honest copy, the planned
// workspace tools labelled Planned, the composer in the interface font, and
// on a phone a full-screen workspace whose history replaces the chat.
//
//   node scripts/web_ai_surfaces_probe.mjs [--browser chromium|firefox]
//     [--screenshots] [--dark] [--store opfs|indexeddb]
//
// Set FROSTFLAKE_TEST_DIST to probe a bundle outside apps/web/dist.
import { openScreen } from "./web_phone.mjs";
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  browser: { type: "string", default: "chromium" },
  store: { type: "string", default: "opfs" },
  screenshots: { type: "boolean", default: false },
  dark: { type: "boolean", default: false },
} });
assert.ok(["chromium", "firefox"].includes(values.browser), "bad browser");
assert.ok(["opfs", "indexeddb"].includes(values.store), "bad store");
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(new URL("../", import.meta.url).pathname);
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const shotDir = join(root, "test-results", `ai-surfaces-${values.browser}`);
if (values.screenshots) await mkdir(shotDir, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  const info = await stat(file).catch(() => null);
  if (!file.startsWith(`${dist}/`) || !info?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=${values.store}`;
const executablePath = values.browser === "chromium" ? process.env.FF_CHROMIUM_PATH : process.env.FF_FIREFOX_PATH;
const browser = await playwright[values.browser].launch(executablePath ? { executablePath } : {});
const results = [];
const problems = [];
const near = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance,
  `${message}: ${a.toFixed(1)} vs ${b.toFixed(1)} (tolerance ${tolerance})`);
const shot = async (page, name) => {
  if (values.screenshots) await page.screenshot({ path: join(shotDir, `${name}${values.dark ? "-dark" : ""}.png`) });
};
const settle = (page) => page.waitForTimeout(250);
async function attempt(label, fn) {
  try {
    const detail = await fn();
    results.push(`PASS ${label}${detail ? `: ${detail}` : ""}`);
  } catch (error) {
    problems.push(`FAIL ${label}: ${error.message}`);
  }
}

const FILES = { "Hub.md": "# Hub\n\nA note for the AI views.\n" };

async function seed(page, phone = false) {
  if (values.dark) await page.addInitScript(() => {
    try { localStorage.setItem("pkm-settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("pkm-settings") ?? "{}"), mode: "dark" })); }
    catch { /* Private mode: the default theme stays. */ }
  });
  await page.goto(url);
  await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
  await page.evaluate(async (entries) => {
    for (const [path, text] of Object.entries(entries)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text));
  }, FILES);
  await page.reload();
  await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
  if (!phone) await page.locator('[data-open-path="Hub.md"]').first().waitFor({ timeout: 20000 });
}

/** What the workspace shows, measured. */
const workspace = (page) => page.evaluate(() => {
  const root = document.querySelector(".ai-workspace");
  const box = (el) => { const r = el?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom } : null; };
  const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const textarea = root?.querySelector(".ai-composer textarea");
  const foot = root?.querySelector(".ai-composer-foot small");
  return {
    text: root?.textContent ?? "",
    root: box(root),
    history: visible(root?.querySelector(".ai-history")) ? box(root.querySelector(".ai-history")) : null,
    thread: visible(root?.querySelector(".ai-thread")) ? box(root.querySelector(".ai-thread")) : null,
    planned: Array.from(root?.querySelectorAll(".ai-history-foot button") ?? []).map((b) => ({
      text: b.textContent.trim(), disabled: b.disabled,
    })),
    textareaFont: textarea ? getComputedStyle(textarea).fontFamily : "",
    bodyFont: getComputedStyle(document.body).fontFamily,
    textareaText: textarea ? (() => { const r = textarea.getBoundingClientRect(); const s = getComputedStyle(textarea); return r.x + parseFloat(s.paddingLeft) + parseFloat(s.borderLeftWidth); })() : 0,
    footX: box(foot)?.x ?? 0,
    starterIcon: root?.querySelector(".ai-starters button svg path")?.getAttribute("d") ?? null,
  };
});

try {
  for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "phone", width: 412, height: 915 }]) {
    const label = `${values.browser}/${viewport.name}`;
    const phone = viewport.name === "phone";
    const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height }, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await seed(page, phone);
      if (!phone) {
        await attempt(`${label} workspace copy and planned tools`, async () => {
          await page.locator('[data-open-path="Hub.md"]').first().click();
          // With nothing to connect to there is no dock (user, December 21);
          // the workspace still opens from the command switcher.
          assert.equal(await page.locator(".agent-dock").count(), 0, `${label}: no AI dock while nothing can connect`);
          await page.keyboard.press("Control+k");
          await page.getByPlaceholder("Type a file name").fill("/AI");
          await page.getByRole("option", { name: /^AI/ }).first().click();
          await page.locator(".ai-workspace").waitFor({ timeout: 20000 });
          await settle(page);
          const state = await workspace(page);
          assert.match(state.text, /Not connected/);
          await page.locator(".ai-home").getByRole("button", { name: "Set up AI" }).waitFor();
          assert.doesNotMatch(state.text, /Local only/, `${label}: no chip repeating Not connected`);
          assert.deepEqual(state.planned.map((entry) => entry.text), ["Tools", "SkillsPlanned", "ConnectionsPlanned", "AI settings"],
            `${label}: the workspace bar of the design kit; what does not exist yet is labelled Planned`);
          assert.deepEqual(state.planned.map((entry) => entry.disabled), [true, true, true, false],
            `${label}: Tools waits for a model, planned entries are not actionable, AI settings opens Settings`);
          await shot(page, "desktop-workspace");
          return "Not connected, Set up AI; Skills and Connections planned";
        });
        await attempt(`${label} composer`, async () => {
          const state = await workspace(page);
          assert.equal(state.textareaFont, state.bodyFont, `${label}: the message box uses the interface font`);
          near(state.footX, state.textareaText, 2, `${label}: the hint under the message lines up with its text`);
          return "interface font, aligned hint";
        });
      } else {
        await attempt(`${label} full-screen workspace`, async () => {
          const dock = page.locator('nav[aria-label="Main"]');
          // AI is a tile on Home; its icon is read there, before it opens.
          await openScreen(page, "Home");
          const aiIcon = await page.locator('[data-tile="agent"] svg path').first().getAttribute("d");
          await openScreen(page, "AI");
          await page.locator(".ai-workspace").waitFor({ timeout: 20000 });
          await settle(page);
          const dockTop = (await dock.boundingBox()).y;
          const state = await workspace(page);
          assert.ok(state.root.bottom >= dockTop - 24, `${label}: the workspace reaches the dock (${state.root.bottom.toFixed(0)} vs ${dockTop.toFixed(0)})`);
          assert.equal(state.history, null, `${label}: the history starts hidden`);
          assert.ok(state.thread.w >= viewport.width * 0.85, `${label}: the chat takes the width`);
          assert.equal(aiIcon, state.starterIcon, `${label}: the AI tile uses the chat icon, as on desktop, not Quick access's spark`);
          await shot(page, "phone-workspace");
          return "reaches the dock, chat icon";
        });
        await attempt(`${label} history replaces the chat`, async () => {
          await page.getByRole("button", { name: "Conversations", exact: true }).click();
          await settle(page);
          let state = await workspace(page);
          assert.ok(state.history && state.history.w >= viewport.width * 0.85, `${label}: the history takes the width (${state.history?.w})`);
          assert.equal(state.thread, null, `${label}: the chat is hidden behind the history`);
          await shot(page, "phone-history");
          await page.getByRole("button", { name: "Back to chat" }).click();
          await settle(page);
          state = await workspace(page);
          assert.equal(state.history, null);
          assert.ok(state.thread, `${label}: Back returns to the chat`);
          return "one pane at a time, Back";
        });
      }
      assert.deepEqual(errors, [], `${label}: page errors`);
    } finally {
      await page.close();
    }
  }
  for (const line of [...results, ...problems]) console.log(line);
  if (problems.length) {
    console.error(`FAIL ${values.browser}: ${problems.length} of ${results.length + problems.length} assertions failed`);
    process.exitCode = 1;
  } else console.log(`PASS ${values.browser}: ${results.length} AI surface assertions`);
} catch (error) {
  for (const line of [...results, ...problems]) console.log(line);
  console.error(`FAIL ${values.browser}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
