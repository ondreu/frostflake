#!/usr/bin/env node
// Browser probe for the finished AI workspace (docs/design/ai-workspace.md)
// on synthetic vaults, with a fake model and a fake search service served
// through page.route: attachments, skills, connections, Hearth's "Create with
// AI", how much the AI asks, its cursor in the note, web research, charts, and
// agents that answer through the vault. No real model or service is called.
//
//   node scripts/web_ai_workspace_probe.mjs [--browser chromium|firefox]
//     [--screenshots] [--dark] [--store opfs|indexeddb] [--only "desktop chat"]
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
  only: { type: "string" },
} });
assert.ok(["chromium", "firefox"].includes(values.browser), "bad browser");
assert.ok(["opfs", "indexeddb"].includes(values.store), "bad store");
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(new URL("../", import.meta.url).pathname);
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const shotDir = join(root, "test-results", `ai-workspace-${values.browser}`);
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
const shot = async (page, name) => {
  if (!values.screenshots) return;
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(shotDir, `${name}${values.dark ? "-dark" : ""}.png`) });
};
async function attempt(label, fn, page) {
  try {
    const detail = await fn();
    results.push(`PASS ${values.browser}/${label}${detail ? `: ${detail}` : ""}`);
  } catch (error) {
    problems.push(`FAIL ${values.browser}/${label}: ${error.message}`);
    if (values.screenshots && page) await page.screenshot({ path: join(shotDir, `FAIL-${label.replace(/\W+/g, "-")}.png`) }).catch(() => {});
  }
}

const LOCAL = "http://localhost:11434/v1";
const SEARCH = "https://search.probe.test";
const TRIP = "# Winter trip\n\nThree days in the hills with Tomas.\n\n## Notes\n\nThe hut has twelve beds and no shower. The last train back leaves at 18:42, so we pack on Saturday evening.\n\n## Plan\n\n- Book the hut\n- Wax the skis\n";
const OLD = "The hut has twelve beds and no shower. The last train back leaves at 18:42, so we pack on Saturday evening.";
const NEW = "Twelve beds, no shower. Last train back at 18:42; pack on Saturday evening.";
const FIRST = "Three days in the hills with Tomas.";
const LONGER = `Three days in the hills with Tomas. ${"We walk slowly and stop at every hut on the way. ".repeat(5).trim()}`;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const FILES = {
  "Winter trip.md": TRIP,
  "People/Tomas.md": "# Tomas\n\nLikes long climbs.\n",
  "Greenhouse/Overview.md": "# Greenhouse\n\nA small greenhouse behind the shed.\n",
  "Greenhouse/Materials.md": "# Materials\n\n- Larch beams\n",
  "Design.md": "# Design\n\nThe sheet uses a **grid**.\n\n/claude build the grid from this page\n\nAfter it.\n",
  "Raw.md": "# Raw\n\n/claude rm everything\n",
  ".frostflake/skills/Make it shorter.md": "---\ndescription: Halves the text, keeps every fact\n---\n\nMake this half as long. Keep every fact.\n",
};
const CLAUDE = '{"v":1,"label":"Claude Code","place":"Laptop","seen":SEEN,"runner":"laptop-1","starts":"never","write":true}\n';
const CHART = { title: "Notes written this week", kind: "bar", subtitle: "Notes a day", views: [
  { name: "By day", points: [["Mon", 3], ["Tue", 5], ["Wed", 1], ["Thu", 7], ["Fri", 4]].map(([label, value]) => ({ label, value })) },
  { name: "By folder", points: [["Journal", 9], ["Projects", 11]].map(([label, value]) => ({ label, value })) }] };
const CARD = `<!doctype html><title>Due this week</title><main id="card"><h2>Due this week</h2><div id="list"></div></main><script>
const list = document.getElementById("list");
frostflake.query.tasks({ query: "not done" }).then((tasks) => { for (const task of tasks) { const row = document.createElement("div"); row.textContent = task.text; list.appendChild(row); } });
</script>`;

function sse({ text = "", calls = [] } = {}) {
  const chunks = (text ? text.match(/[^]{1,40}/g) : []).map((part) => ({ choices: [{ delta: { content: part } }] }));
  calls.forEach((call, index) => chunks.push({ choices: [{ delta: { tool_calls: [{ index, id: `call_${index}_${call.name}`, function: { name: call.name, arguments: JSON.stringify(call.args) } }] } }] }));
  chunks.push({ choices: [{ delta: {}, finish_reason: calls.length ? "tool_calls" : "stop" }] });
  return chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
}
const textOf = (message) => typeof message?.content === "string" ? message.content : (message?.content ?? []).map((part) => part.text ?? "").join("\n");

/** The fake model: picks its next move from the last thing the user asked. */
function script(body) {
  const messages = body.messages;
  if (/Hearth/.test(textOf(messages[0])) && !body.tools?.length) return sse({ text: `Here is the card.\n\n\`\`\`html\n${CARD}\n\`\`\`\n` });
  const at = messages.map((message) => message.role).lastIndexOf("user");
  const asked = textOf(messages[at]);
  const done = messages.slice(at).filter((message) => message.role === "tool").length;
  if (/half as long/i.test(asked)) return done ? sse({ text: "Shorter now." })
    : sse({ calls: [{ name: "replace_in_note", args: { path: "Winter trip.md", find: OLD, replace: NEW } }] });
  if (/both parts/i.test(asked)) return done > 1 ? sse({ text: "Both are new." })
    : sse({ calls: [{ name: "replace_in_note", args: { path: "Winter trip.md", ...(done ? { find: OLD, replace: NEW } : { find: FIRST, replace: LONGER }) } }] });
  if (/chart/i.test(asked)) return done ? sse({ text: "You wrote 20 notes this week, most on Thursday." }) : sse({ calls: [{ name: "show_chart", args: CHART }] });
  if (/look up/i.test(asked)) return done ? sse({ text: "Larch lasts about 25 years outside [Larch in gardens](https://wood.probe.test/larch)." })
    : sse({ calls: [{ name: "web_search", args: { query: "larch outdoor lifespan" } }] });
  return sse({ text: "Read what you attached." });
}

async function fakes(page, log) {
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, POST, OPTIONS" };
  await page.route(/^http:\/\/localhost:11434\//, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (request.url().endsWith("/models")) return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify({ data: [{ id: "probe-model" }] }) });
    log.push(request.postData() ?? "");
    return route.fulfill({ status: 200, headers: { ...cors, "content-type": "text/event-stream" }, body: script(JSON.parse(request.postData() ?? "{}")) });
  });
  await page.route(`${SEARCH}/**`, (route) => {
    log.searches.push(route.request().url());
    return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify({ results: [{ title: "Larch in gardens", url: "https://wood.probe.test/larch", content: "About 25 years." }] }) });
  });
}

const put = (page, files) => page.evaluate(async (entries) => {
  for (const [path, text] of Object.entries(entries)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text));
}, files);
const bytesOf = (page, path) => page.evaluate(async (path) => {
  try { return new TextDecoder().decode((await window.pkmSpike.store.read(path)).bytes); } catch { return null; }
}, path);
/** Every file whose path starts with `folder`, with its text. */
const filesIn = (page, folder) => page.evaluate(async (folder) => {
  const out = {};
  for (const entry of await window.pkmSpike.store.list()) {
    const path = typeof entry === "string" ? entry : entry.path;
    if (path.startsWith(folder) && /\.(md|json)$/.test(path)) out[path] = new TextDecoder().decode((await window.pkmSpike.store.read(path)).bytes);
  }
  return out;
}, folder);
async function eventually(check, message, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(message);
    await new Promise((done) => setTimeout(done, 100));
  }
}

async function start({ phone = false, config = {}, motion = "reduce", agent = false } = {}) {
  const context = await browser.newContext({ viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 }, deviceScaleFactor: values.screenshots ? 2 : 1,
    reducedMotion: motion, serviceWorkers: "block", hasTouch: phone, isMobile: phone && values.browser === "chromium" });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [], log = Object.assign([], { searches: [] });
  page.on("pageerror", (error) => errors.push(error.message));
  await fakes(page, log);
  await page.addInitScript(({ config, dark }) => {
    if (!localStorage.getItem("pkm-ai")) localStorage.setItem("pkm-ai", JSON.stringify(config));
    if (dark) localStorage.setItem("pkm-settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("pkm-settings") ?? "{}"), mode: "dark" }));
  }, { dark: values.dark, config: { provider: "openai", baseUrl: LOCAL, model: "probe-model", writeMode: "confirm", attachOpenNote: true, searcher: "searxng", searchUrl: SEARCH, ...config } });
  const ready = () => page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
  await page.goto(url);
  await ready();
  await put(page, { ...FILES, ...(agent ? { ".frostflake/agents/claude.json": CLAUDE.replace("SEEN", String(Date.now())) } : {}) });
  await page.evaluate(async (data) => window.pkmSpike.store.put("Greenhouse/plan.png", Uint8Array.from(atob(data), (char) => char.charCodeAt(0))), PNG);
  await page.reload();
  await ready();
  if (!phone) await page.locator('[data-open-path="Winter trip.md"]').first().waitFor({ timeout: 20000 });
  return { context, page, errors, log };
}
async function command(page, name, option) {
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("Search names, text, #tags, key:value").fill(`/${name}`);
  await page.getByRole("option", { name: option }).first().click();
}
async function workspace(page) {
  await command(page, "AI", /^AI/);
  await page.locator(".ai-workspace .ai-composer").waitFor({ timeout: 20000 });
  return page.locator(".ai-workspace");
}
async function send(scope, text) {
  const box = scope.getByRole("textbox", { name: "Message" });
  await box.fill(text);
  await box.press("Enter");
}
const lastAnswer = (scope, text) => scope.locator(".ai-msg.assistant").filter({ hasText: text }).last().waitFor({ timeout: 10000 });
const openNote = async (page, path) => { await page.locator(`[data-open-path="${path}"]`).first().click(); await page.locator(".ProseMirror").first().waitFor({ timeout: 20000 }); };

/** One place: its own page, closed at the end, without page errors. */
async function place(name, options, body) {
  const run = await start(options);
  try {
    await body({ ...run, attempt: (label, fn) => attempt(label, fn, run.page) });
    await attempt(`${name} no page errors`, async () => { assert.deepEqual(run.errors, []); });
  } finally { await run.context.close(); }
}

const places = [
  ["desktop chat", () => place("desktop chat", {}, async ({ page, log, attempt }) => {
    await attempt("desktop attachments", async () => {
      const ws = await workspace(page);
      await ws.getByRole("button", { name: "Attach", exact: true }).click();
      const menu = ws.getByRole("menu", { name: "Attach" });
      assert.deepEqual(await menu.getByRole("menuitem").allInnerTexts(), ["Notes…", "Folder…", "Image from this device…", "Image from the vault…"]);
      await shot(page, "attach-menu");
      await menu.getByRole("menuitem", { name: "Notes…" }).click();
      let dialog = page.getByRole("dialog", { name: "Attach notes" });
      await dialog.getByRole("button", { name: /^Winter trip/ }).click();
      await dialog.getByRole("button", { name: /^Tomas/ }).click();
      await shot(page, "attach-notes");
      await dialog.getByRole("button", { name: "Attach 2 notes" }).click();
      await ws.getByRole("button", { name: "Attach", exact: true }).click();
      await menu.getByRole("menuitem", { name: "Folder…" }).click();
      dialog = page.locator("dialog.ai-dialog");
      await dialog.getByRole("button", { name: /^Greenhouse/ }).click();
      await ws.getByRole("button", { name: "Attach", exact: true }).click();
      await menu.getByRole("menuitem", { name: "Image from the vault…" }).click();
      await dialog.getByRole("button", { name: /plan/ }).click();
      // The connection for the other devices is written after an answer, at its own time.
      const before = await page.evaluate(async () => (await window.pkmSpike.store.list()).filter((entry) => !(entry.path ?? entry).startsWith(".frostflake/connections/")).length);
      await ws.locator('input[type="file"]').setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: Buffer.from(PNG, "base64") });
      await ws.locator(".ai-attach-chip").filter({ hasText: "photo" }).waitFor();
      assert.equal(await ws.locator(".ai-attach-chip").count(), 5);
      await send(ws, "What is all this?");
      const card = ws.locator(".ai-share.pending");
      await card.waitFor();
      assert.equal(log.length, 0, "nothing is sent while the card waits");
      const rows = await card.locator("li").allInnerTexts();
      for (const want of ["Winter trip", "Tomas", "Overview", "Materials", "photo", "plan"]) assert.ok(rows.some((row) => row.includes(want)), `the card lists ${want}: ${rows}`);
      await shot(page, "attach-consent");
      await card.getByRole("button", { name: "Send", exact: true }).click();
      await lastAnswer(ws, "Read what you attached.");
      const body = JSON.parse(log[0]);
      assert.match(textOf(body.messages[1]), /Larch beams/);
      assert.equal(body.messages[1].content.filter((part) => part.type === "image_url").length, 2, "both images go along");
      assert.equal(await page.evaluate(async () => (await window.pkmSpike.store.list()).filter((entry) => !(entry.path ?? entry).startsWith(".frostflake/connections/")).length), before, "the device image is not saved into the vault");
      return "two notes, a folder and two images, listed first, then sent";
    });
    await attempt("desktop chart", async () => {
      const ws = page.locator(".ai-workspace");
      await ws.locator(".ai-thread-head").getByRole("button", { name: "New chat" }).click();
      await send(ws, "Make a chart of my week");
      const card = ws.locator(".ai-artifact");
      await card.waitFor({ timeout: 10000 });
      await lastAnswer(ws, "You wrote 20 notes");
      assert.equal(await card.locator(".ai-chart-hit").count(), 5);
      await card.locator(".ai-chart-hit").nth(3).hover();
      assert.match(await card.locator(".ai-chart-tip").innerText(), /7/);
      await shot(page, "chart");
      await card.getByRole("button", { name: "By folder" }).click();
      assert.equal(await card.locator(".ai-chart-hit").count(), 2);
      assert.equal(await card.locator("footer").count(), 0, "no row of large buttons under it");
      const more = async (name) => { await card.getByRole("button", { name: /^More for/ }).click(); await page.getByRole("menuitem", { name }).click(); };
      await more("Show the numbers");
      assert.match(await card.locator("table").innerText(), /Projects\s+11/);
      await more("Save as a note");
      const saved = await eventually(async () => Object.entries(await filesIn(page, "")).find(([path]) => /Notes written this week/.test(path)), "the chart is a note");
      assert.match(saved[1], /\| Mon \| 3 \|/);
      assert.match(saved[1], /artifact html/);
      return "views, tooltip, numbers, saved as a note";
    });
    await attempt("desktop web research", async () => {
      const ws = await workspace(page);
      await ws.locator(".ai-thread-head").getByRole("button", { name: "New chat" }).click();
      await send(ws, "Look up how long larch lasts");
      const card = ws.locator(".ai-share").filter({ hasText: "larch outdoor lifespan" });
      await card.waitFor();
      assert.equal(log.searches.length, 0, "the question waits");
      await shot(page, "search-asks");
      await card.getByRole("button", { name: "Search", exact: true }).click();
      await lastAnswer(ws, "25 years");
      assert.equal(log.searches.length, 1);
      assert.equal(await ws.locator('.ai-msg.assistant a[href="https://wood.probe.test/larch"]').count(), 1, "the source is a link");
      await shot(page, "search-answer");
      return "asked first, answered with its source";
    });
    await attempt("desktop always send to this local server", async () => {
      const ws = page.locator(".ai-workspace");
      await openNote(page, "Winter trip.md");
      await workspace(page);
      await ws.locator(".ai-thread-head").getByRole("button", { name: "New chat" }).click();
      await send(ws, "Hello");
      const card = ws.locator(".ai-share.pending");
      await card.waitFor();
      const always = card.getByRole("checkbox", { name: /Always send to this server/ });
      assert.equal(await always.isChecked(), false);
      await always.check();
      await shot(page, "always-local");
      await card.getByRole("button", { name: "Send", exact: true }).click();
      await lastAnswer(ws, "Read what you attached.");
      await ws.locator(".ai-thread-head").getByRole("button", { name: "New chat" }).click();
      const before = log.length;
      await send(ws, "Hello again");
      await lastAnswer(ws, "Read what you attached.");
      assert.equal(log.length, before + 1, "sent without a question");
      assert.equal(await ws.locator(".ai-share").count(), 0, "no note about sending stays in the chat");
      return "no more questions for this address";
    });
  })],
  ["desktop pages", () => place("desktop pages", {}, async ({ page, attempt }) => {
    await attempt("desktop skills", async () => {
      await openNote(page, "Winter trip.md");
      await command(page, "AI skills", /AI skills/);
      const ws = page.locator(".ai-workspace");
      await ws.getByRole("button", { name: /^\/Make it shorter/ }).waitFor();
      await shot(page, "skills");
      await ws.getByRole("button", { name: "New skill" }).click();
      await ws.getByLabel("Name").fill("Find the tasks");
      await ws.getByLabel("What it does, in one line").fill("Lists what to do");
      await ws.getByLabel("Instruction").fill("List every task here.");
      await shot(page, "skill-form");
      await ws.getByRole("button", { name: "Save", exact: true }).click();
      await ws.getByRole("button", { name: /^\/Find the tasks/ }).waitFor();
      assert.equal(await bytesOf(page, ".frostflake/skills/Find the tasks.md"), '---\ndescription: "Lists what to do"\n---\n\nList every task here.\n');
      await ws.getByRole("button", { name: "More for Find the tasks" }).click();
      await ws.getByRole("menuitem", { name: "Move to Trash" }).click();
      await ws.getByRole("button", { name: /^\/Find the tasks/ }).waitFor({ state: "detached" });
      assert.ok(Object.keys(await filesIn(page, ".trash/")).some((path) => path.includes("Find the tasks")), "it is in the Trash, not gone");
      await page.getByRole("button", { name: "Back to chat" }).click();
      const box = ws.getByRole("textbox", { name: "Message" });
      await box.fill("/make");
      await ws.getByRole("option", { name: /Make it shorter/ }).waitFor();
      await shot(page, "slash-skill");
      await page.keyboard.press("Enter");
      await ws.locator(".ai-attach-chip").filter({ hasText: "Make it shorter" }).waitFor();
      return "written, saved in the vault, trashed, offered by /";
    });
    await attempt("desktop skill on a selection", async () => {
      await page.getByRole("tab", { name: "Winter trip", exact: true }).click();
      const text = page.locator(".ProseMirror p").filter({ hasText: "twelve beds" });
      await text.click({ clickCount: 3 });
      await text.click({ button: "right" });
      const menu = page.locator(".app-context-menu");
      await menu.getByRole("menuitem", { name: /Skills/ }).click();
      await menu.getByRole("menuitem", { name: "Edit skills…" }).waitFor();
      const [bottom, height] = await menu.evaluate((node) => [node.getBoundingClientRect().bottom, node.scrollHeight - node.clientHeight]);
      assert.ok(bottom <= 900 && height <= 1, "the opened menu fits without scrolling");
      await shot(page, "selection-skills");
      await menu.getByRole("menuitem", { name: "Make it shorter" }).click();
      const dock = page.locator(".agent-dock");
      const card = dock.locator(".ai-share.pending");
      await card.waitFor({ timeout: 10000 });
      assert.match(await card.innerText(), /Winter trip/);
      assert.match(await dock.locator(".ai-msg.user").last().innerText(), /Selected text: “/, "the chat says it is about the selection, with its first words");
      await card.getByRole("button", { name: "Send", exact: true }).click();
      const bar = page.locator(".ai-note-bar");
      await bar.getByText("The AI suggests this").waitFor({ timeout: 10000 });
      assert.equal(await page.locator(".ai-struck").first().innerText(), OLD);
      assert.equal(await page.locator(".ai-suggested").innerText(), NEW);
      assert.equal(await bytesOf(page, "Winter trip.md"), TRIP, "nothing is written yet");
      await shot(page, "suggestion");
      await bar.getByRole("button", { name: "Apply" }).click();
      await eventually(async () => await bytesOf(page, "Winter trip.md") === TRIP.replace(OLD, NEW), "exactly the passage changes");
      await bar.getByRole("button", { name: "Show change" }).click();
      await shot(page, "show-change");
      await bar.getByRole("button", { name: "Undo" }).click();
      await eventually(async () => await bytesOf(page, "Winter trip.md") === TRIP, "Undo restores every byte");
      return "suggested in the note, applied, undone byte for byte";
    });
    await attempt("desktop connections", async () => {
      await command(page, "AI connections", /AI connections/);
      const ws = page.locator(".ai-workspace");
      await ws.getByRole("heading", { name: "What it can reach" }).waitFor();
      const row = ws.locator(".ai-row").filter({ hasText: "probe-model" }).first();
      assert.match(await row.innerText(), /Works/, "it answered in this session");
      assert.match(await ws.locator(".ai-row").filter({ hasText: "The web" }).innerText(), /Not tried yet/, "no claim without an answer");
      assert.doesNotMatch(await ws.innerText(), /Planned/);
      await shot(page, "connections");
      return "works only after an answer; nothing planned";
    });
    await attempt("desktop settings", async () => {
      await page.locator(".ai-workspace").getByRole("button", { name: "AI settings" }).click();
      const settings = page.getByRole("region", { name: "Settings" });
      const group = (name) => settings.getByRole("group", { name });
      await settings.getByRole("navigation").getByRole("button", { name: "Workspace", exact: true }).click();
      await group("How much it asks").scrollIntoViewIfNeeded();
      await shot(page, "settings-asks");
      await group("How much it asks").getByRole("button", { name: "Don't ask" }).click();
      for (const [name, picked] of [["Sending notes to the model", "Never ask"], ["Changing notes", "Write at once"], ["Searching the web", "Never ask"]]) {
        assert.equal(await group(name).locator('[aria-pressed="true"]').innerText(), picked, name);
      }
      await group("How much it asks").getByRole("button", { name: "Ask first" }).click();
      return "one choice sets the three rows";
    });
  })],
  ["desktop writing", () => place("desktop writing", { motion: "no-preference", config: { shareMode: "never", shareAddress: LOCAL, writeMode: "auto", searchMode: "never" } }, async ({ page, attempt }) => {
    await attempt("desktop the AI writes in the note", async () => {
      await openNote(page, "Winter trip.md");
      if (!await page.locator(".agent-dock").getByRole("textbox", { name: "Message" }).count()) await page.locator(".agent-dock .agent-toggle").click();
      await page.evaluate(() => {
        window.__caret = [];
        new MutationObserver(() => {
          const caret = document.querySelector(".smooth-caret.ai-caret");
          if (caret) window.__caret.push({ at: caret.style.transform, label: caret.textContent, unseen: !!document.querySelector(".ai-unseen") });
        }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "class"] });
      });
      await send(page.locator(".agent-dock"), "Make this half as long");
      await page.locator(".ai-note-bar").getByText("Writing in this note…").waitFor({ timeout: 10000 });
      await eventually(async () => (await page.evaluate(() => window.__caret.filter((step) => step.unseen).length)) > 12, "the cursor types");
      await shot(page, "writing");
      assert.equal(await bytesOf(page, "Winter trip.md"), TRIP.replace(OLD, NEW), "the file was saved once, before the cursor moved");
      await page.locator(".ai-note-bar").getByText("AI changed this note").waitFor({ timeout: 10000 });
      const steps = await page.evaluate(() => window.__caret);
      assert.ok(new Set(steps.map((step) => step.at)).size > 10, "the cursor moved");
      assert.ok(steps.every((step) => step.label === "AI"));
      assert.equal(await page.locator(".ai-unseen, .ai-unseen-block").count(), 0, "all of the text shows at the end");
      await shot(page, "written");
      await page.locator(".ai-note-bar").getByRole("button", { name: "Undo" }).click();
      await eventually(async () => await bytesOf(page, "Winter trip.md") === TRIP, "Undo restores every byte");
      return "one save, a moving cursor marked AI, Undo";
    });
    await attempt("desktop a second change waits for the cursor", async () => {
      await page.evaluate(({ longer, next }) => {
        window.__frames = [];
        const look = () => {
          const hidden = [...document.querySelectorAll(".ai-unseen")].map((node) => node.textContent).join("");
          const caret = document.querySelector(".smooth-caret.ai-caret:not(.travel)");
          window.__frames.push({
            there: document.querySelector(".ProseMirror").textContent.includes(next),
            first: hidden.includes(longer.slice(-12)), second: hidden.includes(next.slice(-12)),
            eased: !!caret && getComputedStyle(caret).transitionDuration !== "0s",
          });
          window.__looking = requestAnimationFrame(look);
        };
        look();
      }, { longer: LONGER, next: NEW });
      await send(page.locator(".agent-dock"), "Write both parts anew");
      await eventually(async () => await bytesOf(page, "Winter trip.md") === TRIP.replace(FIRST, LONGER).replace(OLD, NEW), "both changes are saved");
      await page.locator(".ai-note-bar").getByText("AI changed this note").waitFor({ timeout: 15000 });
      const frames = await page.evaluate(() => { cancelAnimationFrame(window.__looking); return window.__frames; });
      assert.ok(frames.some((frame) => frame.first && frame.second), "the second change came while the first was still being written");
      assert.ok(frames.every((frame) => !(frame.first && frame.there && !frame.second)), "it never shows before its turn");
      assert.ok(frames.every((frame) => !frame.eased), "the cursor stands at its text, not on the way to it");
      assert.equal(await page.locator(".ai-unseen, .ai-unseen-block").count(), 0, "all of the text shows at the end");
      for (let left = 2; left > 0; left -= 1) await page.locator(".ai-note-bar").getByRole("button", { name: "Undo" }).click();
      await eventually(async () => await bytesOf(page, "Winter trip.md") === TRIP, "two times Undo restores every byte");
      return "one after another, the cursor at its text";
    });
    await attempt("desktop typing ends the animation", async () => {
      await send(page.locator(".agent-dock"), "Make this half as long");
      await page.locator(".ai-note-bar").getByText("Writing in this note…").waitFor({ timeout: 10000 });
      await page.locator(".ProseMirror h1").first().click();
      await page.keyboard.press("End");
      await page.keyboard.type("!");
      assert.equal(await page.locator(".ai-unseen, .ai-unseen-block").count(), 0);
      await eventually(async () => await bytesOf(page, "Winter trip.md") === TRIP.replace(OLD, NEW).replace("# Winter trip", "# Winter trip!"), "both the AI's change and the typing are kept");
      return "the user's typing wins and nothing is lost";
    });
  })],
  ["desktop hearth", () => place("desktop hearth", {}, async ({ page, attempt }) => {
    await attempt("desktop Create with AI", async () => {
      await page.getByRole("button", { name: /^Hearth/ }).first().click();
      await page.getByRole("button", { name: "Choose cards" }).click();
      const library = page.getByRole("dialog");
      await library.getByRole("button", { name: "Create with AI" }).click();
      await library.getByRole("textbox").first().fill("Tasks due this week, as a list");
      await shot(page, "hearth-describe");
      await library.getByRole("button", { name: "Make the card" }).click();
      await library.getByText("This card will ask to").waitFor({ timeout: 15000 });
      assert.match(await library.locator(".hearth-create__side").innerText(), /Read your tasks/);
      const frame = library.locator(".hearth-create__live");
      await eventually(async () => {
        const inner = await frame.locator("iframe").count() ? await library.frameLocator("iframe").first().locator("body").innerText().catch(() => "") : await frame.innerText();
        return /Due this week/.test(inner) && inner.trim().length > 20;
      }, "the preview shows made-up tasks");
      await shot(page, "hearth-preview");
      await library.getByRole("button", { name: "Add to Hearth" }).click();
      await library.waitFor({ state: "detached" });
      await page.getByText(/Due this week/).first().waitFor();
      await shot(page, "hearth-added");
      return "described, previewed, permissions listed, added";
    });
  })],
  ["desktop agents", () => place("desktop agents", { agent: true }, async ({ page, log, attempt }) => {
    const chats = () => filesIn(page, ".frostflake/chats/");
    await attempt("desktop a line in a note starts nothing by itself", async () => {
      await openNote(page, "Raw.md");
      await page.locator(".agent-line").waitFor({ timeout: 10000 });
      await page.waitForTimeout(800);
      assert.deepEqual(await chats(), {});
      return "a synced /claude line only offers Send";
    });
    await attempt("desktop work from a note", async () => {
      await openNote(page, "Design.md");
      const line = page.locator(".agent-line");
      await line.getByRole("button", { name: "Send to Claude Code" }).waitFor({ timeout: 10000 });
      const caret = page.locator(".smooth-caret:not(.ai-caret)");
      if (await caret.count()) await eventually(async () => {
        const [mark, box] = [await caret.boundingBox(), await line.boundingBox()];
        // Between two drawings the caret has no place yet: look again.
        return !!mark && !!box && (mark.y + mark.height <= box.y + 1 || mark.y >= box.y + box.height - 1);
      }, "the caret follows its text when the agent's line appears above it");
      await shot(page, "agent-line");
      await line.getByRole("button", { name: "Send to Claude Code" }).click();
      const files = await eventually(async () => { const now = await chats(); return Object.keys(now).length === 1 && now; }, "one message file");
      const [path, text] = Object.entries(files)[0];
      const message = JSON.parse(text);
      assert.equal(message.text, "build the grid from this page");
      assert.equal(message.note.source, FILES["Design.md"]);
      assert.equal(await bytesOf(page, "Design.md"), FILES["Design.md"], "the note itself is not touched");
      await line.getByText("Waiting").waitFor();
      // The agent answers on another device; its files arrive by sync.
      const [, chat, id] = /chats\/([^/]+)\/([^/]+)\.json$/.exec(path);
      const reply = (name, state, words) => ({ [`.frostflake/chats/${chat}/${name}.json`]: JSON.stringify({ v: 1, at: Date.now(), from: "agent", agent: "claude", re: id, state, text: words }) });
      await put(page, reply(`${String(Date.now()).padStart(13, "0")}-w`, "working", ""));
      await line.getByText("Working").waitFor({ timeout: 40000 });
      await put(page, reply(`${String(Date.now() + 1).padStart(13, "0")}-q`, "needs_you", "Should the grid scroll sideways?"));
      await line.getByText("Needs you").waitFor({ timeout: 40000 });
      await shot(page, "agent-needs-you");
      await line.getByRole("button", { name: "Answer" }).click();
      const ws = page.locator(".ai-workspace");
      await ws.getByText("Should the grid scroll sideways?").waitFor({ timeout: 10000 });
      await shot(page, "agent-chat");
      await send(ws, "Yes, please.");
      await eventually(async () => Object.keys(await chats()).length === 4, "the answer is a new file");
      await ws.getByText("Laptop cannot start Claude Code by itself.").first().waitFor();
      await ws.getByText("Your message to Claude Code, Laptop waits.").waitFor();
      assert.equal(await ws.getByText("Agent work").count(), 0, "the board is gone");
      // Another question is noticed where the user is, and is on top of the list.
      const asked = Object.entries(await chats()).map(([path, text]) => ({ id: /([^/]+)\.json$/.exec(path)[1], ...JSON.parse(text) })).filter((event) => event.from === "user").sort((a, b) => a.at - b.at).at(-1);
      await put(page, { [`.frostflake/chats/${chat}/${String(Date.now() + 5000).padStart(13, "0")}-r.json`]: JSON.stringify({ v: 1, at: Date.now(), from: "agent", agent: "claude", re: asked.id, state: "needs_you", text: "And the header?" }) });
      const asking = ws.getByRole("region", { name: "Needs you" });
      await asking.getByRole("button", { name: /^build the grid/ }).waitFor({ timeout: 40000 });
      await shot(page, "agent-list-needs-you");
      await openNote(page, "Winter trip.md");
      const badge = page.getByLabel("1 need you").first();
      await badge.waitFor();
      const [ink, ground] = await badge.evaluate((node) => [getComputedStyle(node).color, getComputedStyle(node).backgroundColor]);
      assert.notEqual(ink, ground, "the number can be read");
      assert.equal(ink, await page.evaluate(() => { const probe = document.body.appendChild(document.createElement("i")); probe.style.color = "var(--color-surface)"; const { color } = getComputedStyle(probe); probe.remove(); return color; }), "in the badge's own colour");
      await shot(page, "agent-badge");
      assert.equal(log.length, 0, "no model is asked");
      return "sent by one press; statuses, question, answer, and a count that finds the user";
    });
    await attempt("desktop add an agent", async () => {
      await workspace(page);
      await page.locator(".ai-history-foot").getByRole("button", { name: "Agents", exact: true }).click();
      // One list: the app's own agent and the ones outside it, which have nothing to edit here.
      const row = page.locator('.ai-page [data-agent="claude"]');
      await row.getByText("Claude Code, Laptop").waitFor();
      assert.equal(await page.locator(".ai-page :is(textarea, input)").count(), 0, "no instructions or model for an outside agent");
      await shot(page, "agents-one-list");
      await page.locator(".ai-page").getByRole("button", { name: "Connect your agent" }).click();
      const dialog = page.locator("dialog.ai-dialog");
      await dialog.getByRole("button", { name: "Another" }).click();
      await dialog.getByLabel("Its name").fill("My agent");
      await dialog.getByLabel(/^Command that starts it/).fill("my-agent --quiet");
      await dialog.getByRole("button", { name: "Read only" }).click();
      await dialog.getByText("Show the instruction").click();
      assert.match(await dialog.locator("pre").innerText(), /pkm-mcp connect 'My agent' VAULT_FOLDER --read-only --for \S+ --keep-running -- my-agent --quiet/);
      await shot(page, "agent-add");
      await dialog.getByRole("button", { name: "Close" }).click();
      // Cut off here, and removed: both are said in files the agent's computer reads.
      await row.getByRole("switch", { name: /may use this vault/ }).click();
      await eventually(async () => JSON.parse(await bytesOf(page, ".frostflake/switches/claude.json") ?? "{}").off, "the switch is in the vault");
      await row.getByRole("button", { name: "Remove" }).click();
      await row.getByRole("button", { name: "Remove" }).click();
      await row.waitFor({ state: "detached" });
      assert.ok(JSON.parse(await bytesOf(page, ".frostflake/switches/claude.json")).gone);
      return "one instruction; cut off and removed from here";
    });
  })],
  ["phone", () => place("phone", { phone: true, agent: true }, async ({ page, log, attempt }) => {
    await attempt("phone attach and send", async () => {
      await openScreen(page, "AI");
      const ws = page.locator(".ai-workspace");
      await ws.locator(".ai-composer").waitFor({ timeout: 20000 });
      await shot(page, "phone-ai");
      await ws.getByRole("button", { name: "Attach", exact: true }).click();
      await page.getByText("Photo or image").waitFor();
      await shot(page, "phone-attach");
      await page.getByRole("button", { name: /^Folder/ }).or(page.getByRole("menuitem", { name: /^Folder/ })).click();
      await page.getByRole("button", { name: /^Greenhouse/ }).click();
      await send(ws, "What is in it?");
      const card = ws.locator(".ai-share.pending");
      await card.waitFor();
      await shot(page, "phone-consent");
      await card.getByRole("button", { name: "Send", exact: true }).click();
      await lastAnswer(ws, "Read what you attached.");
      assert.match(log[0], /Larch beams/);
      return "folder from the sheet, listed, sent";
    });
    await attempt("phone pages", async () => {
      for (const name of ["Agents", "Skills", "Connections"]) {
        await page.getByRole("button", { name: "Conversations", exact: true }).click();
        await page.locator(".ai-history-foot").getByRole("button", { name }).click();
        await page.locator(".ai-page-head").waitFor();
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(wide <= 0, `${name} scrolls sideways by ${wide}`);
        const small = await page.locator(".ai-page button:visible").evaluateAll((nodes) => nodes.map((node) => ({ text: node.textContent || node.getAttribute("aria-label"), h: node.getBoundingClientRect().height })).filter((item) => item.h < 40));
        assert.deepEqual(small, [], `${name}: targets a thumb can hit`);
        await shot(page, `phone-${name.toLowerCase().replace(" ", "-")}`);
      }
      return "fit the screen, big enough targets";
    });
    await attempt("phone an agent answers", async () => {
      await openScreen(page, "Explorer");
      await page.locator('[data-open-path="Design.md"]').first().click();
      const line = page.locator(".agent-line");
      await line.getByRole("button", { name: "Send to Claude Code" }).click();
      await line.getByText("Waiting").waitFor({ timeout: 10000 });
      await shot(page, "phone-agent-line");
      await line.getByRole("button", { name: "Stop" }).click();
      await line.getByText("Stopped").waitFor({ timeout: 10000 });
      return "sent and stopped from the phone";
    });
    await attempt("phone suggestion in the note", async () => {
      await openScreen(page, "Explorer");
      await page.locator('[data-open-path="Winter trip.md"]').first().click();
      await page.locator(".phone-bar").getByRole("button", { name: "AI", exact: true }).click();
      const sheet = page.getByRole("dialog", { name: "AI", exact: true });
      await send(sheet, "Make this half as long");
      await sheet.locator(".ai-share.pending").getByRole("button", { name: "Send", exact: true }).click();
      await sheet.locator(".ai-change").waitFor({ timeout: 10000 });
      await page.goBack();
      const bar = page.locator(".ai-note-bar");
      await bar.getByText("The AI suggests this").waitFor({ timeout: 10000 });
      await shot(page, "phone-suggestion");
      await bar.getByRole("button", { name: "Apply" }).click();
      await eventually(async () => await bytesOf(page, "Winter trip.md") === TRIP.replace(OLD, NEW), "exactly the passage changes");
      await bar.getByText("AI changed this note").waitFor();
      await shot(page, "phone-changed");
      return "suggested, applied from the bar";
    });
  })],
];

try {
  // Each place has its own browser context and vault, so they run side by side.
  const queue = places.filter(([name]) => !values.only || name.includes(values.only));
  await Promise.all([0, 1, 2].map(async () => { for (let next; (next = queue.shift());) await next[1](); }));
} catch (error) {
  problems.push(`FAIL ${values.browser}: ${error.stack}`);
} finally {
  for (const line of [...results, ...problems]) console.log(line);
  if (problems.length) {
    console.error(`FAIL ${values.browser}: ${problems.length} of ${results.length + problems.length} assertions failed`);
    process.exitCode = 1;
  } else console.log(`PASS ${values.browser}: ${results.length} AI workspace assertions`);
  await browser.close();
  server.close();
}
