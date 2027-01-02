#!/usr/bin/env node
// Browser probe for what the AI chat can do in a vault, on synthetic vaults
// with a fake model served through page.route: chats stay with their vault,
// the small chat has the whole history and a new chat, canvases, drawings,
// artifacts, objects and tasks are made with Ask first and Undo, a broken
// artifact is repaired before it is shown, and an artifact opens on the whole
// panel. Desktop and phone. No real model or service is called.
//
//   node scripts/web_ai_tools_probe.mjs [--browser chromium|firefox]
//     [--screenshots] [--dark] [--comfortable] [--only "desktop vaults"]
//
// Set FROSTFLAKE_TEST_DIST to probe a bundle outside apps/web/dist.
import { openScreen } from "./web_phone.mjs";
import assert from "node:assert/strict";
import { CHATS } from "./chat_disk.mjs";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  browser: { type: "string", default: "chromium" },
  store: { type: "string", default: "opfs" },
  comfortable: { type: "boolean", default: false },
  screenshots: { type: "boolean", default: false },
  dark: { type: "boolean", default: false },
  only: { type: "string" },
} });
assert.ok(["chromium", "firefox"].includes(values.browser), "bad browser");
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(new URL("../", import.meta.url).pathname);
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const shotDir = join(root, "test-results", `ai-tools-${values.browser}`);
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
const url = `http://127.0.0.1:${server.address().port}/`;
const executablePath = values.browser === "chromium" ? process.env.FF_CHROMIUM_PATH : process.env.FF_FIREFOX_PATH;
const browser = await playwright[values.browser].launch(executablePath ? { executablePath } : {});
const results = [];
const problems = [];
const shot = async (page, name) => {
  if (!values.screenshots) return;
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(shotDir, `${name}${values.dark ? "-dark" : ""}${values.comfortable ? "-comfortable" : ""}.png`) });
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
const page_ = (script) => `<!doctype html>
<meta charset="utf-8">
<title>Snake score</title>
<main id="app"><h2>Snake score</h2><p id="score" style="font-size: 40px">0</p><div data-ui="actions"><button data-ui="primary" id="eat">Eat an apple</button></div>
<svg viewBox="0 0 120 40" width="240" height="80" aria-label="The snake"><path d="M8 30 C 30 0, 60 40, 110 12" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round"/></svg></main>
<script>${script}</script>
`;
const BROKEN = page_(`document.querySelector("#eat").addEventListener("click", () => addPoint());`);
const FIXED = page_(`let score = 0; document.querySelector("#eat").addEventListener("click", () => { score += 10; document.querySelector("#score").textContent = String(score); });`);
const NODES = [{ id: "a", type: "text", text: "Book the hut", x: 0, y: 0, width: 260, height: 80 }, { id: "b", type: "text", text: "Wax the skis", x: 340, y: 0, width: 260, height: 80, color: "4" }];

function sse({ text = "", calls = [] } = {}) {
  const chunks = (text ? text.match(/[^]{1,40}/g) : []).map((part) => ({ choices: [{ delta: { content: part } }] }));
  calls.forEach((call, index) => chunks.push({ choices: [{ delta: { tool_calls: [{ index, id: `call_${index}_${call.name}`, function: { name: call.name, arguments: JSON.stringify(call.args) } }] } }] }));
  chunks.push({ choices: [{ delta: {}, finish_reason: calls.length ? "tool_calls" : "stop" }] });
  return chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
}
const textOf = (message) => typeof message?.content === "string" ? message.content : (message?.content ?? []).map((part) => part.text ?? "").join("\n");

/** What the fake model does for a request: one call after another, then a line of text. */
const JOBS = [
  [/draw a canvas/i, [{ name: "create_canvas", args: { title: "Trip map", nodes: NODES, edges: [{ fromNode: "a", toNode: "b", label: "then" }] } }], "The canvas is ready."],
  [/add a card/i, [{ name: "change_canvas", args: { path: "Trip map", changes: [{ op: "add", node: { id: "c", type: "text", text: "Pack", x: 680, y: 0 } }, { op: "connect", edge: { fromNode: "b", toNode: "c" } }] } }], "Added the card."],
  [/make a drawing/i, [{ name: "create_drawing", args: { title: "Hut plan", elements: [{ id: "room", type: "rectangle", x: 0, y: 0, width: 200, height: 100, text: "Room" }, { id: "hall", type: "ellipse", x: 320, y: 0, width: 160, height: 100, text: "Hall" }, { id: "way", type: "arrow", start: "room", end: "hall" }] } }], "The drawing is ready."],
  [/rename the room/i, [{ name: "read_drawing", args: { path: "Hut plan" } }, { name: "edit_drawing", args: { path: "Hut plan", changes: [{ op: "update", id: "room", element: { background_color: "#ffec99" } }] } }], "The room is yellow."],
  [/keep a snake/i, [{ name: "create_artifact", args: { title: "Snake score", html: BROKEN } }, { name: "create_artifact", args: { title: "Snake score", html: FIXED } }], "The artifact is ready."],
  [/show me a snake/i, [{ name: "show_artifact", args: { title: "Snake", html: BROKEN } }, { name: "show_artifact", args: { title: "Snake", html: FIXED } }], "Here it is."],
  [/hide the plan/i, [{ name: "move_note", args: { path: "Plan", new_path: ".obsidian/Plan.md" } }], "It cannot go there."],
  [/new person/i, [{ name: "list_object_types", args: {} }, { name: "create_object", args: { type: "Person", title: "Ada Lind" } }], "Ada is in your people."],
  [/new task/i, [{ name: "add_task", args: { text: "Call Ada", path: "Plan", due: "2031-05-06", priority: "high" } }], "The task is added."],
  [/something for today/i, [{ name: "add_task", args: { text: "Buy wax" } }], "It is in today's note."],
  [/finish the task/i, [{ name: "query_tasks", args: { query: "not done" } }, { name: "complete_task", args: { path: "Plan", task: "Call Ada" } }], "Done."],
  [/set the status/i, [{ name: "set_properties", args: { path: "Plan", set: { status: "active" } } }], "The status is set."],
];
function script(body) {
  const { messages } = body;
  // An undo is told to the model as a later user line; the request before it counts.
  const at = messages.map((message) => message.role).lastIndexOf("user");
  const asked = textOf(messages[at]);
  const done = messages.slice(at).filter((message) => message.role === "tool").length;
  const job = JOBS.find(([words]) => words.test(asked));
  if (!job) return sse({ text: `I heard: ${asked.slice(0, 60)}` });
  return done < job[1].length ? sse({ calls: [job[1][done]] }) : sse({ text: job[2] });
}

const bytesOf = (page, path) => page.evaluate(async (path) => {
  try { return new TextDecoder().decode((await window.pkmSpike.store.read(path)).bytes); } catch { return null; }
}, path);
const pathsOf = (page) => page.evaluate(async () => (await window.pkmSpike.store.list()).map((entry) => typeof entry === "string" ? entry : entry.path)
  // The first answer writes down the connection for the other devices, at its own time.
  .filter((path) => !path.startsWith(".frostflake/connections/"))
  // So does a file that is there the note with its created and updated: `Canvases/.Map.canvas.properties.md`.
  .filter((path, _, all) => { const of = /^(.*\/)?\.([^/]+)\.properties\.md$/.exec(path); return !of || !all.includes(`${of[1] ?? ""}${of[2]}`); }));
const put = (page, path, text) => page.evaluate(async ([path, text]) => { await window.pkmSpike.store.put(path, new TextEncoder().encode(text)); }, [path, text]);
async function eventually(check, message, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(message);
    await new Promise((done) => setTimeout(done, 100));
  }
}


const OLD_CHAT = { id: "old-1", title: "An old chat about the greenhouse from before chats were kept per vault, with a very long name", updated: 1765000000000,
  entries: [{ kind: "user", id: "u1", text: "How big is the greenhouse?" }, 
    { kind: "share", id: "s1", destination: "ai.probe.test", items: [{ label: "Read", paths: ["Greenhouse.md"], size: 300 }], status: "sent" },
    { kind: "activity", id: "w1", label: "Read", paths: [], links: [{ title: "a-very-long-web-host-name.wood.probe.test", url: "https://wood.probe.test/larch" }] },
    { kind: "assistant", id: "a1", text: "It is 3 by 4 metres." }], turns: [{ role: "user", text: "How big is the greenhouse?" }, { role: "assistant", text: "It is 3 by 4 metres." }] };

async function start({ phone = false, oldChats = false } = {}) {
  const context = await browser.newContext({ viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 }, deviceScaleFactor: values.screenshots ? 2 : 1,
    reducedMotion: "reduce", serviceWorkers: "block", hasTouch: phone, isMobile: phone && values.browser === "chromium" });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [], log = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, POST, OPTIONS" };
  await page.route(/^http:\/\/localhost:11434\//, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (request.url().endsWith("/models")) return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify({ data: [{ id: "probe-model" }] }) });
    const body = JSON.parse(request.postData() ?? "{}");
    log.push(body);
    return route.fulfill({ status: 200, headers: { ...cors, "content-type": "text/event-stream" }, body: script(body) });
  });
  await page.addInitScript(({ config, dark, comfortable, old }) => {
    if (localStorage.getItem("probe-ready")) return;
    localStorage.setItem("probe-ready", "1");
    localStorage.setItem("pkm-ai", JSON.stringify(config));
    if (old) localStorage.setItem("pkm-ai-chats", JSON.stringify({ currentId: old.id, conversations: [old] }));
    localStorage.setItem("pkm-settings", JSON.stringify({ ...(dark ? { mode: "dark" } : {}), ...(comfortable ? { density: "comfortable" } : {}) }));
  }, { dark: values.dark, comfortable: values.comfortable, old: oldChats ? OLD_CHAT : null,
    config: { provider: "openai", baseUrl: LOCAL, model: "probe-model", writeMode: "confirm", attachOpenNote: false, shareMode: "never", shareAddress: LOCAL } });
  await page.goto(`${url}?welcome=1`);
  await notebook(page, "Garden");
  return { context, page, errors, log };
}
/** A new notebook of objects from the first screen. */
async function notebook(page, name) {
  await page.getByRole("button", { name: "New notebook" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByRole("button", { name: "Create notebook" }).click();
  await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
  await page.locator(".glacier-shell, .phone-shell").first().waitFor();
}
/** The shortcut does nothing until the app has drawn itself. */
async function palette(page) {
  const box = page.getByPlaceholder("Search names, text, #tags, key:value");
  await eventually(async () => {
    if (await box.isVisible()) return true;
    await page.keyboard.press("Control+k");
    await page.waitForTimeout(200);
    return box.isVisible();
  }, "Ctrl K opens the switcher");
}
async function command(page, name, option) {
  await palette(page);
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
/** A new chat; an empty one has no button for it. */
async function fresh(ws) {
  const button = ws.locator(".ai-thread-head").getByRole("button", { name: "New chat" });
  if (await button.count()) await button.click();
}
const answered = (scope, text) => scope.locator(".ai-msg.assistant").filter({ hasText: text }).last().waitFor({ timeout: 15000 });
/** Opens the line the steps of the last finished turn are under. */
const unfold = (scope) => scope.locator('.ai-fold > button[aria-expanded="false"]').last().click();
const change = (scope, title) => scope.locator(".ai-change").filter({ hasText: title }).last();
async function place(options, body) {
  const run = await start(options);
  try {
    await body({ ...run, attempt: (label, fn) => attempt(label, fn, run.page) });
    await attempt(`${options.name} no page errors`, async () => { assert.deepEqual(run.errors, []); });
  } finally { await run.context.close(); }
}

const places = [
  ["desktop vaults", () => place({ name: "desktop vaults", oldChats: true }, async ({ page, attempt }) => {
    await attempt("chats stay in their vault", async () => {
      let ws = await workspace(page);
      await send(ws, "Only for the garden");
      await answered(ws, "I heard: Only for the garden");
      await page.goto(`${url}?welcome=1`);
      await notebook(page, "Kitchen");
      ws = await workspace(page);
      assert.equal(await ws.getByText("Only for the garden").count(), 0, "the other vault's chat is not here");
      await send(ws, "Only for the kitchen");
      await answered(ws, "I heard: Only for the kitchen");
      await shot(page, "vault-chats");
      await page.getByRole("button", { name: /^Switch vault Kitchen$/ }).click();
      await page.getByRole("group", { name: "Switch vault" }).getByRole("button", { name: "Garden" }).click();
      await page.getByRole("button", { name: /^Switch vault Garden$/ }).waitFor();
      ws = await workspace(page);
      await ws.locator(".ai-history-list").getByText("Only for the garden").first().waitFor();
      assert.equal(await ws.getByText("Only for the kitchen").count(), 0);
      return "each vault lists only its own";
    });
    await attempt("older chats are kept and can be moved", async () => {
      const ws = page.locator(".ai-workspace");
      const older = ws.locator(".ai-history details").filter({ hasText: "Older chats" });
      await older.locator("summary").click();
      await older.getByRole("button", { name: /Move all to this vault/ }).click();
      await ws.locator(".ai-history-list").getByRole("button", { name: /^An old chat about the greenhouse/ }).first().click();
      await ws.getByText("It is 3 by 4 metres.").waitFor();
      assert.equal(await ws.locator(".ai-share").count(), 0, "no note about what was sent");
      const line = await ws.locator(".ai-activity").evaluate((node) => {
        const word = node.querySelector("span").getClientRects()[0], link = node.querySelector("a, button").getClientRects()[0];
        return Math.abs((word.top + word.bottom - link.top - link.bottom) / 2);
      });
      assert.ok(line <= 4, `the web link is ${line} px off its line`);
      await shot(page, "older-moved");
      const kept = Object.values(await page.evaluate(CHATS)).join("");
      assert.match(kept, /3 by 4 metres/);
      assert.equal(await page.evaluate(() => localStorage.getItem("pkm-ai-chats")), null, "they left the small storage");
      return "listed, moved, whole";
    });
    await attempt("the chat list is wide enough and never scrolls sideways", async () => {
      const list = page.locator(".ai-workspace .ai-history");
      const [width, over, cut] = await list.evaluate((node) => [node.getBoundingClientRect().width,
        Math.max(node.scrollWidth - node.clientWidth, ...[...node.querySelectorAll("*")].filter((item) => /auto|scroll/.test(getComputedStyle(item).overflowX)).map((item) => item.scrollWidth - item.clientWidth)),
        [...node.querySelectorAll("button span, button b")].some((item) => getComputedStyle(item).textOverflow === "ellipsis" && item.scrollWidth > item.clientWidth)]);
      assert.ok(width >= 260, `the list is ${width} px wide`);
      assert.ok(over <= 0, `${over} px sideways`);
      assert.ok(cut, "a long name ends with an ellipsis");
      return `${width} px, long names cut`;
    });
    await attempt("full storage gives up no chat and says so", async () => {
      const ws = page.locator(".ai-workspace");
      const lists = async () => Object.entries(await page.evaluate(CHATS)).filter(([key]) => key.startsWith("pkm-ai-chats:")).sort().map(([, text]) => JSON.parse(text).conversations.length);
      const before = await lists();
      await page.evaluate(() => {
        const real = IDBObjectStore.prototype.put;
        window.probeRoom = () => { IDBObjectStore.prototype.put = real; };
        IDBObjectStore.prototype.put = function (...args) { if (String(args[1]).startsWith("pkm-ai-chats")) throw new DOMException("full", "QuotaExceededError"); return real.apply(this, args); };
      });
      await fresh(ws);
      await send(ws, "No room for this");
      await answered(ws, "I heard: No room for this");
      await ws.getByRole("alert").filter({ hasText: "There is no room to keep new messages" }).waitFor();
      assert.deepEqual(await lists(), before, "every kept chat is still kept");
      await shot(page, "storage-full");
      await page.evaluate(() => window.probeRoom());
      await send(ws, "Now there is");
      await answered(ws, "I heard: Now there is");
      assert.equal(await ws.getByRole("alert").filter({ hasText: "There is no room" }).count(), 0);
      assert.match(Object.values(await page.evaluate(CHATS)).join(""), /No room for this/);
      return "told, nothing lost, kept once there was room";
    });
    await attempt("two windows write to one chat at once, far past the five megabytes of the small storage", async () => {
      const ws = page.locator(".ai-workspace");
      await page.evaluate(() => new Promise((resolve, reject) => {
        const open = indexedDB.open("pkm-ai-chats", 1);
        open.onsuccess = () => {
          const tx = open.result.transaction(["texts", "marks"], "readwrite"), texts = tx.objectStore("texts"), keys = texts.getAllKeys();
          keys.onsuccess = () => {
            for (const key of keys.result) if (key.startsWith("pkm-ai-chats:")) texts.get(key).onsuccess = ({ target }) => {
              const all = JSON.parse(target.result);
              all.conversations.push({ id: "huge", title: "A huge chat", updated: 5, entries: [{ kind: "user", id: "u-huge", text: "Read it all" }], turns: [{ role: "user", at: 5, text: "x".repeat(12_000_000) }] });
              texts.put(JSON.stringify(all), key); tx.objectStore("marks").put("probe", key);
            };
          };
          tx.oncomplete = () => { open.result.close(); resolve(); };
          tx.onabort = () => reject(tx.error);
        };
      }));
      await page.reload();
      await workspace(page);
      await ws.locator(".ai-history-list").getByText("A huge chat").waitFor();
      const other = await page.context().newPage();
      await other.route(/^http:\/\/localhost:11434\//, (route) => route.request().method() === "POST"
        ? route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "text/event-stream" }, body: script(JSON.parse(route.request().postData())) }) : route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } }));
      await other.goto(page.url());
      await workspace(other);
      const ws2 = other.locator(".ai-workspace");
      await fresh(ws); await fresh(ws2);
      await Promise.all([send(ws, "From the first window"), send(ws2, "From the second window")]);
      await Promise.all([answered(ws, "I heard: From the first window"), answered(ws2, "I heard: From the second window")]);
      await eventually(async () => {
        const kept = Object.values(await page.evaluate(CHATS)).join("");
        return kept.length > 12_000_000 && kept.includes("I heard: From the first window") && kept.includes("I heard: From the second window");
      }, "one window's chat is lost");
      await ws.locator(".ai-history-list").getByText("From the second window").first().waitFor();
      assert.equal(await ws.getByRole("alert").filter({ hasText: "There is no room" }).count(), 0);
      await other.close();
      return "12 MB kept, both chats are there";
    });
    await attempt("MCP is offered for one's own AI client", async () => {
      await page.locator(".ai-workspace").getByRole("button", { name: "AI settings" }).click();
      const settings = page.locator(".settings-workspace");
      await settings.getByRole("button", { name: "Your own agent", exact: true }).click();
      await settings.locator(".ai-connect summary").click();
      assert.match(await settings.locator(".ai-connect pre").innerText(), /pkm-mcp connect claude VAULT_FOLDER --for \S+ --keep-running/);
      await settings.getByRole("button", { name: "Copy the instruction" }).waitFor();
      await shot(page, "mcp-settings");
      // Using only one's own app is a choice, and going back keeps the setup.
      const only = settings.getByRole("switch", { name: "Use only my own AI app" });
      const before = await page.evaluate(() => JSON.parse(localStorage.getItem("pkm-ai")));
      await only.click();
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("pkm-ai")).provider), "mcp");
      await only.click();
      assert.deepEqual(await page.evaluate(() => { const { provider, baseUrl, model } = JSON.parse(localStorage.getItem("pkm-ai")); return [provider, baseUrl, model]; }), [before.provider ?? "openai", before.baseUrl, before.model]);
      await settings.locator('button[aria-label="Close settings"]').click();
      await workspace(page);
      return "setup to paste shown";
    });
    await attempt("the message box has one frame", async () => {
      const box = page.locator(".ai-workspace").getByRole("textbox", { name: "Message" });
      await box.focus();
      const [outline, border] = await box.evaluate((node) => { const style = getComputedStyle(node); return [style.outlineStyle === "none" ? 0 : parseFloat(style.outlineWidth), parseFloat(style.borderTopWidth)]; });
      assert.deepEqual([outline, border], [0, 0], "the text field draws no second frame");
      await shot(page, "composer");
      return "one frame";
    });
  })],
  ["desktop tools", () => place({ name: "desktop tools" }, async ({ page, log, attempt }) => {
    await put(page, "Notes/Plan.md", "---\ntype: Note\n---\n\nThe plan.\n");
    await page.reload();
    await page.waitForFunction(() => !!window.pkmSpike);
    const ws = await workspace(page);
    /** Asks, checks that nothing is written before Apply, applies, and returns the card. */
    const ask = async (words, title, reply) => {
      await fresh(ws);
      const before = await pathsOf(page);
      await send(ws, words);
      const card = change(ws, title);
      await card.waitFor();
      if (/snake/i.test(words)) await card.getByRole("button", { name: "Eat an apple" }).waitFor();
      assert.deepEqual(await pathsOf(page), before, "nothing is written before Apply");
      await shot(page, `ask-${title.replace(/\W+/g, "-").toLowerCase()}`);
      await card.getByRole("button", { name: "Apply" }).click();
      await answered(ws, reply);
      await unfold(ws);
      await card.getByText("Applied", { exact: true }).waitFor();
      return card;
    };
    await attempt("a canvas is made, changed and undone", async () => {
      await ask("Draw a canvas of my trip", "Create Trip map", "The canvas is ready.");
      const path = "Canvases/Trip map.canvas";
      const made = await bytesOf(page, path);
      assert.deepEqual(JSON.parse(made).nodes.map((node) => node.text), ["Book the hut", "Wax the skis"]);
      const card = await ask("Add a card to it", "Edit Canvases/Trip map.canvas", "Added the card.");
      const canvas = JSON.parse(await bytesOf(page, path));
      assert.equal(canvas.nodes.length, 3);
      assert.equal(canvas.edges.length, 2);
      await card.getByRole("button", { name: "Undo" }).click();
      await card.getByText("Undone").waitFor();
      assert.equal(await bytesOf(page, path), made, "Undo gives every byte back");
      await card.waitFor();
      return "two cards, a third added, undone to the byte";
    });
    await attempt("nothing is moved into a hidden folder", async () => {
      await fresh(ws);
      const before = await pathsOf(page);
      await send(ws, "Hide the plan");
      const card = ws.locator(".ai-change").last();
      const asked = await Promise.race([card.waitFor().then(() => true), answered(ws, "It cannot go there.").then(() => false)]);
      if (asked && await card.getByRole("button", { name: "Apply" }).count()) await card.getByRole("button", { name: "Apply" }).click();
      await answered(ws, "It cannot go there.");
      assert.deepEqual(await pathsOf(page), before);
      assert.equal(await bytesOf(page, ".obsidian/Plan.md"), null);
      await shot(page, "hidden-folder");
      return "refused, the note stays";
    });
    await attempt("a drawing is made, read and changed", async () => {
      const made = await ask("Make a drawing of the hut", "Create Hut plan", "The drawing is ready.");
      const path = "Drawings/Hut plan.excalidraw.md";
      assert.match(await bytesOf(page, path), /excalidraw-plugin/);
      const was = await bytesOf(page, path);
      const card = await ask("Rename the room", "Edit Drawings/Hut plan", "The room is yellow.");
      assert.match(await card.innerText(), /ffec99/);
      assert.notEqual(await bytesOf(page, path), was);
      await card.getByRole("button", { name: "Undo" }).click();
      await card.getByText("Undone").waitFor();
      assert.equal(await bytesOf(page, path), was);
      await card.getByRole("button", { name: "Open", exact: true }).click();
      await page.locator(".drawing-editor").waitFor({ timeout: 30000 });
      await shot(page, "drawing-open");
      await workspace(page);
      return "three elements, a colour changed and undone, opens in the editor";
    });
    await attempt("a broken artifact is repaired before the user sees it", async () => {
      await fresh(ws);
      const from = log.length;
      await send(ws, "Show me a snake");
      await answered(ws, "Here it is.");
      const told = textOf(log.slice(from).flatMap((body) => body.messages).find((message) => message.role === "tool" && /found problems/.test(textOf(message))));
      assert.match(told, /Eat an apple/, `the error names the button: ${told}`);
      assert.match(told, /addPoint/, "and what is not defined");
      assert.match(told, /Measured layout/);
      const cards = ws.locator(".ai-artifact");
      await cards.first().waitFor();
      assert.equal(await cards.count(), 1, "only the repaired one is shown");
      await cards.getByRole("button", { name: "Eat an apple" }).click();
      await cards.getByText("10", { exact: true }).waitFor();
      assert.ok(await cards.locator("svg path").count() >= 1);
      await shot(page, "artifact-shown");
      await cards.getByRole("button", { name: /^More for/ }).click();
      await page.getByRole("menuitem", { name: "Save as an artifact" }).click();
      await cards.getByText("Saved as an artifact.").waitFor();
      assert.equal(await bytesOf(page, "Artifacts/Snake.artifact.html"), FIXED);
      return "error and layout went back, the second one runs, saved as its own file";
    });
    await attempt("an artifact is its own object on the whole panel", async () => {
      const card = await ask("Keep a snake score", "Create Snake score", "The artifact is ready.");
      await card.getByRole("button", { name: "Open", exact: true }).click();
      const panel = page.locator(".artifact-page");
      await panel.getByRole("button", { name: "Run artifact" }).click();
      await panel.getByRole("button", { name: "Eat an apple" }).click();
      await panel.getByText("10", { exact: true }).waitFor();
      const [shell, own] = await panel.evaluate((node) => [node.closest(".doc-scroll").getBoundingClientRect(), node.getBoundingClientRect()].map(({ width, height }) => [width, height]));
      assert.ok(own[0] >= shell[0] - 2 && own[1] >= shell[1] - 2, `the page fills the panel: ${own} of ${shell}`);
      await shot(page, "artifact-panel");
      await panel.getByRole("button", { name: "Edit code" }).click();
      const code = panel.getByRole("textbox", { name: "The artifact's code" });
      await code.fill((await code.inputValue()).replace("score += 10", "score += 5"));
      await panel.locator(".code-field .hljs-name").first().waitFor();
      const layers = await panel.locator(".code-field").evaluate((field) => {
        const [layer, input] = [field.querySelector("pre"), field.querySelector("textarea")];
        input.scrollTop = 60;
        input.dispatchEvent(new Event("scroll"));
        const text = (node) => { const { fontSize, lineHeight, fontFamily, padding, letterSpacing, tabSize } = getComputedStyle(node); return { fontSize, lineHeight, fontFamily, padding, letterSpacing, tabSize }; };
        return { same: layer.textContent === `${input.value}\n`, scrolled: Math.abs(layer.scrollTop - input.scrollTop) < 1.5, layer: text(layer), input: text(input) };
      });
      assert.ok(layers.same && layers.scrolled, "the colours lie under the same text");
      assert.deepEqual(layers.layer, layers.input);
      await shot(page, "artifact-code");
      await panel.getByRole("button", { name: "Save and run" }).click();
      await panel.getByRole("button", { name: "Eat an apple" }).click();
      await panel.getByText("5", { exact: true }).waitFor();
      assert.equal(await bytesOf(page, "Artifacts/Snake score.artifact.html"), FIXED.replace("score += 10", "score += 5"));
      const row = page.locator('[data-object-row="artifacts"]');
      if (!await row.isVisible()) throw new Error("the kind is not in the list of objects");
      await row.waitFor();
      assert.match(await row.innerText(), /Artifacts\s*2/);
      await row.click();
      await page.locator('.base-view [data-path="Artifacts/Snake.artifact.html"]').getByRole("button", { name: "Snake", exact: true }).waitFor();
      await shot(page, "artifact-type");
      await page.locator('.base-view [data-path="Artifacts/Snake.artifact.html"]').getByRole("button", { name: "Snake", exact: true }).click();
      await page.locator(".artifact-page").getByRole("button", { name: "Run artifact" }).waitFor();
      // Its page as a card on Hearth; the file stays as it is.
      const file = await bytesOf(page, "Artifacts/Snake.artifact.html");
      await page.locator(".artifact-page").getByRole("button", { name: "Add to Hearth" }).click();
      const added = page.locator(".hearth .hearth-card").filter({ hasText: "Snake" });
      await added.first().waitFor();
      await shot(page, "artifact-on-hearth");
      assert.equal(await added.count(), 1);
      assert.equal(await bytesOf(page, "Artifacts/Snake.artifact.html"), file);
      await workspace(page);
      return "its own file and type, fills the panel, code edited, on Hearth as a card";
    });
    await attempt("objects, tasks and properties", async () => {
      // The first save of a note also writes the day it was changed; that line is not the text under test.
      const text = async (path) => (await bytesOf(page, path)).replace(/^updated: .*\r?\n/m, "");
      await ask("A new person please", "Create Person", "Ada is in your people.");
      assert.match(await bytesOf(page, "People/Ada Lind.md"), /type: Person/);
      const was = await text("Notes/Plan.md");
      await ask("A new task please", "Add a task to Notes/Plan.md", "The task is added.");
      const added = await text("Notes/Plan.md");
      assert.ok(added.startsWith(was) && /- \[ \] Call Ada/.test(added) && /2031-05-06/.test(added), added);
      const done = await ask("Finish the task", "Complete “Call Ada”", "Done.");
      assert.match(await bytesOf(page, "Notes/Plan.md"), /- \[x\] Call Ada/);
      await done.getByRole("button", { name: "Undo" }).click();
      await done.getByText("Undone").waitFor();
      assert.equal(await text("Notes/Plan.md"), added);
      await ask("Something for today", "Add a task to today's daily note", "It is in today's note.");
      let daily;
      for (const path of await pathsOf(page)) if (path.endsWith(".md") && (await bytesOf(page, path))?.includes("Buy wax")) daily = path;
      const once = await text(daily);
      const twice = await ask("Something for today", "Add a task to today's daily note", "It is in today's note.");
      assert.equal((await bytesOf(page, daily)).match(/Buy wax/g).length, 2);
      await twice.getByRole("button", { name: "Undo" }).click();
      await twice.getByText("Undone").waitFor();
      assert.equal(await text(daily), once, "Undo takes out the task and nothing else");
      await ask("Set the status", "Edit Notes/Plan.md", "The status is set.");
      assert.match(await bytesOf(page, "Notes/Plan.md"), /\nstatus: active\n/);
      return "a person, a task added, done and reopened, a property";
    });
  })],
  ["desktop dock", () => place({ name: "desktop dock" }, async ({ page, attempt }) => {
    await attempt("the small chat has the whole history and a new chat", async () => {
      await put(page, "Notes/Plan.md", "The plan.\n");
      await page.reload();
      await page.waitForFunction(() => !!window.pkmSpike);
      const ws = await workspace(page);
      for (let n = 1; n <= 8; n++) { await send(ws, `Message number ${n}`); await answered(ws, `I heard: Message number ${n}`); }
      await palette(page);
      await page.getByPlaceholder("Search names, text, #tags, key:value").fill("Plan");
      await page.getByRole("option", { name: /Plan/ }).first().click();
      const dock = page.locator(".agent-dock");
      await dock.waitFor();
      if (!await dock.getByRole("textbox", { name: "Message" }).isVisible()) await dock.getByRole("button").first().click();
      assert.equal(await dock.locator(".ai-msg.user").count(), 8, "from the first message on");
      await shot(page, "dock");
      await dock.getByRole("button", { name: "New chat" }).click();
      await send(dock, "A second chat");
      await answered(dock, "I heard: A second chat");
      await dock.getByRole("button", { name: /^(Conversations|Chats)/ }).click();
      await shot(page, "dock-list");
      await dock.getByRole("button", { name: /^Message number 1/ }).first().click();
      assert.equal(await dock.locator(".ai-msg.user").count(), 8);
      assert.equal(await page.getByText(/^Sent to /).count(), 0, "no note about sending");
      return "eight messages, a new chat, and back through the list";
    });
  })],
  ["phone", () => place({ name: "phone", phone: true }, async ({ page, attempt }) => {
    await attempt("phone chat makes an artifact that fills the screen", async () => {
      await openScreen(page, "AI");
      const chat = page.locator(".phone-shell .ai-workspace, .phone-shell .phone-ai").first();
      await chat.getByRole("textbox", { name: "Message" }).waitFor();
      await shot(page, "phone-chat-empty");
      await send(chat, "Keep a snake score");
      const card = change(chat, "Create Snake score");
      await card.waitFor();
      await shot(page, "phone-ask");
      await card.getByRole("button", { name: "Apply" }).click();
      await answered(chat, "The artifact is ready.");
      await unfold(chat);
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(sideways <= 0, `${sideways} px sideways`);
      await card.getByRole("button", { name: "Open", exact: true }).click();
      const panel = page.locator(".artifact-page");
      await panel.getByRole("button", { name: "Run artifact" }).click();
      await panel.getByRole("button", { name: "Eat an apple" }).click();
      await panel.getByText("10", { exact: true }).waitFor();
      assert.ok(await panel.evaluate((node) => node.getBoundingClientRect().width >= innerWidth - 2 && node.getBoundingClientRect().height > innerHeight * 0.7), "it fills the screen");
      await shot(page, "phone-artifact");
      return "asked, made, opened over the whole screen";
    });
    await attempt("the phone's small chat has a new chat and the list", async () => {
      await page.getByRole("button", { name: /Ask AI/ }).first().click();
      const sheet = page.locator(".agent-sheet");
      await sheet.waitFor();
      await shot(page, "phone-sheet");
      await sheet.getByRole("button", { name: "New chat" }).click();
      await sheet.getByRole("button", { name: /^(Conversations|Chats)/ }).click();
      await sheet.getByRole("button", { name: /^Keep a snake score/ }).first().waitFor();
      await shot(page, "phone-sheet-list");
      return "both are there";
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
  } else console.log(`PASS ${values.browser}: ${results.length} AI tool assertions`);
  await browser.close();
  server.close();
}
