#!/usr/bin/env node
// Browser probe for the agents of the app's own chat (docs/design/ai-workspace.md)
// on synthetic vaults: agents with their own instructions, model, key and
// memory; ready-made skills; the line that says what is happening; a chat that
// holds still while an answer arrives; Mermaid in an answer. The fake model is
// this script's own server, because an answer has to arrive slowly to see
// whether anything jumps. No real model or service is called.
//
//   node scripts/web_ai_agents_probe.mjs [--browser chromium|firefox]
//     [--screenshots] [--dark] [--store opfs|indexeddb] [--only "desktop agents"]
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
const shotDir = join(root, "test-results", `ai-agents-${values.browser}`);
if (values.screenshots) await mkdir(shotDir, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml" };
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
/** What the fake model was asked, by path: `/main/v1` is the one in Settings, `/own/v1` an agent's own. */
let log = [];
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  if (/^\/(main|own)\/v1\//.test(path)) return void model(request, response, path);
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


const FILES = { "Winter trip.md": "# Winter trip\n\nThree days in the hills.\n" };
const PLAN = `# The plan

${"We walk slowly and stop at every hut on the way, because the days are short and the snow is deep. ".repeat(4)}

- Book the hut
- Wax the skis

| Day | Where |
| --- | --- |
| Friday | Train |
| Saturday | Ridge |

\`\`\`mermaid
flowchart TD
  A[Train] --> B[Hut]
  B --> C[Ridge]
\`\`\`

${"## Next\n\nThe last train back leaves at 18:42, so we pack on Saturday **evening** and walk down before it is dark.\n\n".repeat(12)}That is all.`;

/** The fake model, from the last thing the user asked. */
async function model(request, response, path) {
  let body = "";
  for await (const part of request) body += part;
  if (path.endsWith("/models")) return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "probe-model" }, { id: "small-model" }] }));
  const asked = JSON.parse(body);
  log.push({ path, auth: request.headers.authorization ?? null, body: asked });
  const at = asked.messages.map((message) => message.role).lastIndexOf("user");
  const text = JSON.stringify(asked.messages[at].content);
  const done = asked.messages.length - 1 > at;
  if (/fail/.test(text)) return void response.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: `Bad request: ${body}` } }));
  const chunk = (delta, reason) => response.write(`data: ${JSON.stringify({ choices: [{ delta, ...(reason ? { finish_reason: reason } : {}) }] })}\n\n`);
  const call = (name, args) => chunk({ tool_calls: [{ index: 0, id: `c${log.length}`, function: { name, arguments: JSON.stringify(args) } }] }, "tool_calls");
  if (/slow/.test(text)) await wait(700);
  response.writeHead(200, { "content-type": "text/event-stream" });
  if (/slow/.test(text)) {
    for (let count = 0; count < 7; count++) { chunk({ reasoning_content: "hm" }); await wait(100); }
    for (const part of PLAN.match(/[^]{1,24}/g)) { chunk({ content: part }); await wait(25); }
  } else if (/From now on/.test(text) && !done) call("add_rule", { text: "Name meetings by date" });
  else if (/From now on/.test(text)) chunk({ content: "Every AI knows it now." }, "stop");
  else if (/remember/.test(text) && !done) call("remember", { text: "Never eats meat" });
  else if (/remember/.test(text)) chunk({ content: "I will keep that in mind." }, "stop");
  else chunk({ content: "Here you are." }, "stop");
  response.end("data: [DONE]\n\n");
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


async function start({ phone = false } = {}) {
  const context = await browser.newContext({ viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 }, deviceScaleFactor: values.screenshots ? 2 : 1,
    reducedMotion: "reduce", serviceWorkers: "block", hasTouch: phone, isMobile: phone && values.browser === "chromium" });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [], printed = [];
  log = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => printed.push(message.text()));
  await page.addInitScript(({ config, dark }) => {
    if (!localStorage.getItem("pkm-ai")) localStorage.setItem("pkm-ai", JSON.stringify(config));
    if (dark) localStorage.setItem("pkm-settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("pkm-settings") ?? "{}"), mode: "dark" }));
  }, { dark: values.dark, config: { provider: "openai", baseUrl: `http://127.0.0.1:${server.address().port}/main/v1`, model: "probe-model", writeMode: "confirm", attachOpenNote: false } });
  const ready = () => page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
  await page.goto(url);
  await ready();
  await put(page, FILES);
  await page.reload();
  await ready();
  if (!phone) await page.locator('[data-open-path="Winter trip.md"]').first().waitFor({ timeout: 20000 });
  return { context, page, errors, printed };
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


const system = (index = -1) => log.at(index).body.messages[0].content;

/** Every frame until the answer is there: where the first message, the end of the thread and the message box are, and the line that says what happens. */
async function watch(page, act, { up = false } = {}) {
  await page.evaluate(() => {
    const seen = window.probeFrames = [];
    const look = () => {
      const box = document.querySelector(".ai-messages"), first = box?.querySelector(".ai-msg"), composer = document.querySelector(".ai-composer");
      if (box && first && composer) seen.push({ first: first.getBoundingClientRect().top, top: box.scrollTop, height: box.clientHeight, gap: box.scrollHeight - box.clientHeight - box.scrollTop,
        end: box.scrollHeight, composer: composer.getBoundingClientRect().top, doing: document.querySelector(".ai-doing")?.textContent ?? "", text: box.textContent.length });
    };
    // What is painted, so after the page's own observers: a new observer is told last in the same frame.
    const frame = () => {
      const last = new ResizeObserver(() => { last.disconnect(); look(); });
      last.observe(document.documentElement);
      window.probeWatch = requestAnimationFrame(frame);
    };
    frame();
  });
  await act();
  if (up) {
    await page.waitForFunction(() => { const box = document.querySelector(".ai-messages"); return !!box && box.scrollHeight - box.clientHeight > 300; });
    await page.locator(".ai-messages").hover();
    await page.mouse.wheel(0, -160);
    await page.waitForTimeout(250);
    await page.evaluate(() => { window.probeFrames.length = 0; });
  }
  await page.getByText("That is all.").waitFor({ timeout: 40000 });
  await page.waitForTimeout(900);
  return page.evaluate(() => { cancelAnimationFrame(window.probeWatch); return window.probeFrames; });
}
/** The thread follows its end without ever going back up, and the box under it stays where it is. */
function still(frames) {
  let back = 0, away = 0;
  for (let index = 1; index < frames.length; index++) {
    back = Math.max(back, frames[index - 1].top - frames[index].top);
    if (frames[index].end > frames[index].height + 1) away = Math.max(away, frames[index].gap);
  }
  const boxes = frames.map((frame) => frame.composer);
  assert.ok(back <= 1, `the thread jumped back by ${back}px`);
  assert.ok(away <= 2, `the end was ${away}px out of sight`);
  assert.ok(Math.max(...boxes) - Math.min(...boxes) <= 1, `the message box moved by ${Math.max(...boxes) - Math.min(...boxes)}px`);
}
const phases = (frames) => frames.map((frame) => frame.doing).filter((text, index, all) => text && text !== all[index - 1]);

async function newChat(page) { await page.locator(".ai-workspace .ai-thread-head").getByRole("button", { name: "New chat" }).click(); }

const places = [
  ["desktop still", () => place("desktop still", {}, async ({ page, attempt }) => {
    let frames;
    await attempt("desktop the chat holds still while an answer arrives", async () => {
      const ws = await workspace(page);
      await send(ws, "Hello");
      await lastAnswer(ws, "Here you are.");
      frames = await watch(page, async () => {
        await send(ws, "Tell me the slow plan");
        await page.getByText("The plan").waitFor();
        await shot(page, "writing");
      });
      still(frames);
      return `${frames.length} frames`;
    });
    await attempt("desktop the line says what is happening", async () => {
      const seen = phases(frames);
      assert.match(seen[0], /^Waiting for an answer from 127\.0\.0\.1:\d+…$/);
      assert.deepEqual(seen.slice(1), ["Frosty is thinking…", "Frosty is writing…"], seen.join(" | "));
      return seen.join(" ");
    });
    await attempt("desktop scrolled up, the text under the eyes stays", async () => {
      const ws = page.locator(".ai-workspace");
      await newChat(page);
      const read = await watch(page, () => send(ws, "Tell me the slow plan"), { up: true });
      const tops = read.map((frame) => frame.first);
      assert.ok(read.at(-1).end > read[0].end + 100, `the answer went on: ${read[0].end}px, then ${read.at(-1).end}px`);
      assert.ok(Math.max(...tops) - Math.min(...tops) <= 1, `the text moved by ${Math.max(...tops) - Math.min(...tops)}px`);
      return `${read.length} frames`;
    });
    await attempt("desktop Mermaid is drawn in an answer", async () => {
      const figure = page.locator(".ai-msg.assistant figure.mermaid, .ai-msg.assistant .mermaid").first();
      await figure.locator("svg").first().waitFor();
      await figure.scrollIntoViewIfNeeded();
      const box = await figure.locator("svg").first().boundingBox();
      assert.ok(box.width > 40 && box.height > 60, `${box.width}x${box.height}`);
      assert.equal(await page.getByText("flowchart TD").count(), 0, "the source is not shown with it");
      await shot(page, "mermaid");
      return `${Math.round(box.width)}x${Math.round(box.height)}`;
    });
  })],
  ["desktop agents", () => place("desktop agents", {}, async ({ page, printed, attempt }) => {
    const ws = page.locator(".ai-workspace");
    const agentRow = (name) => ws.locator(".ai-row").filter({ has: page.getByText(name, { exact: true }) });
    await attempt("desktop a new agent with its own provider, key and instructions", async () => {
      await workspace(page);
      await ws.locator(".ai-history-foot").getByRole("button", { name: "Agents", exact: true }).click();
      await agentRow("Frosty").waitFor();
      assert.deepEqual(await ws.locator(".ai-page .ai-row b").allTextContents(), ["Frosty", "No agent is connected yet"]);
      await ws.locator(".ai-page").getByRole("button", { name: "Connect your agent" }).waitFor();
      await shot(page, "agents-first");
      await ws.getByRole("button", { name: "New agent" }).click();
      await ws.getByLabel("Name", { exact: true }).fill("Editor");
      await ws.getByLabel(/^Instructions/).fill("You edit my texts. Be strict.");
      await ws.getByRole("button", { name: "Its own" }).click();
      await ws.getByLabel("Address").fill(`http://127.0.0.1:${server.address().port}/own/v1`);
      await ws.getByLabel("API key").fill("probe-key-778899");
      await ws.getByLabel(/^Model/).fill("small-model");
      await ws.getByRole("button", { name: "Check connection" }).click();
      await ws.getByText("Connected. 2 models available.").waitFor();
      await shot(page, "agent-form");
      await ws.getByRole("button", { name: "Save", exact: true }).click();
      await agentRow("Editor").waitFor();
      await shot(page, "agents-list");
      const files = await filesIn(page, ".frostflake/assistants/");
      assert.deepEqual(Object.values(files), ['---\nname: "Editor"\n---\n\nYou edit my texts. Be strict.\n']);
      const plain = await page.evaluate(() => JSON.stringify(localStorage));
      assert.doesNotMatch(plain, /probe-key-778899/, "the key is not in the plain settings");
      return "saved; its address and key stay on this device";
    });
    await attempt("desktop an agent answers with its own model, key and instructions", async () => {
      // The key is remembered encrypted, so it is still there after a reload.
      await page.reload();
      await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
      await page.locator('[data-open-path="Winter trip.md"]').first().waitFor({ timeout: 20000 });
      await workspace(page);
      await ws.locator(".ai-history-foot").getByRole("button", { name: "Agents", exact: true }).click();
      await ws.getByRole("button", { name: "New chat with Editor" }).click();
      await ws.getByText("What can Editor do for you?").waitFor();
      await send(ws, "Hello");
      await lastAnswer(ws, "Here you are.");
      const [asked] = log;
      assert.deepEqual([asked.path, asked.auth, asked.body.model], ["/own/v1/chat/completions", "Bearer probe-key-778899", "small-model"]);
      assert.match(system(), /You are Editor/);
      assert.match(system(), /Be strict\./);
      return "own address, key, model and instructions";
    });
    await attempt("desktop an agent remembers after Apply, and another one does not know it", async () => {
      await send(ws, "Please remember that I never eat meat");
      const card = ws.locator(".ai-change");
      await card.waitFor();
      assert.deepEqual(await filesIn(page, ".frostflake/memory/"), {}, "nothing is saved before Apply");
      await shot(page, "memory-asks");
      await card.getByRole("button", { name: "Apply" }).click();
      await lastAnswer(ws, "I will keep that in mind.");
      const kept = Object.entries(await filesIn(page, ".frostflake/memory/"));
      assert.equal(kept.length, 1);
      assert.match(kept[0][0], /memory\/editor-/);
      assert.equal(kept[0][1], "- Never eats meat\n");
      await ws.locator(".ai-who > button").click();
      await shot(page, "agent-picker");
      await page.getByRole("menuitemradio", { name: /Frosty/ }).click();
      await send(ws, "Hello");
      await lastAnswer(ws, "Here you are.");
      assert.match(system(), /You are Frosty/);
      assert.doesNotMatch(JSON.stringify(log.at(-1)), /eats meat|probe-key/, "neither its memory nor its key goes with Frosty");
      assert.equal(log.at(-1).path, "/main/v1/chat/completions");
      return "asked first, kept apart";
    });
    await attempt("desktop the app's own agents are in the / menu, and a line of a note goes to one", async () => {
      await openNote(page, "Winter trip.md");
      const before = await filesIn(page, "Winter trip.md");
      await page.locator(".ProseMirror p").first().click();
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.type("/fro");
      const row = page.locator('[data-slash-id="agent:frosty"]');
      await row.waitFor();
      assert.equal(await page.locator('[data-slash-id^="agent:"]').count(), 1);
      await shot(page, "slash-frosty");
      await page.keyboard.press("Enter");
      await page.keyboard.type("Hello from the note");
      const asked = log.length;
      await page.getByRole("button", { name: "Send to Frosty" }).click();
      // The note is asked about, as with any other message.
      await page.locator(".ai-share.pending").getByRole("button", { name: "Send", exact: true }).click();
      for (let left = 100; log.length === asked; left -= 1) { assert.ok(left, "the line was sent"); await page.waitForTimeout(100); }
      assert.match(JSON.stringify(log.at(-1).body), /Hello from the note/);
      assert.match(system(), /You are Frosty/);
      await page.getByText("Here you are.").last().waitFor();
      await shot(page, "line-to-frosty");
      await page.evaluate(async (files) => { for (const [path, text] of Object.entries(files)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text)); }, before);
      await workspace(page);
      return "sent by one press, answered beside the note";
    });
    await attempt("desktop a rule for every AI is asked about, kept in AGENTS.md and known to every agent", async () => {
      await send(ws, "From now on name meetings by date");
      const card = ws.locator(".ai-change:not(.done)").last();
      await card.getByRole("button", { name: "Apply" }).click();
      await lastAnswer(ws, "Every AI knows it now.");
      assert.match((await filesIn(page, "AGENTS.md"))["AGENTS.md"], /^# AGENTS\.md\n[^]*## Rules\n\n- Name meetings by date\n$/);
      await ws.locator(".ai-history-foot").getByRole("button", { name: "Agents", exact: true }).click();
      await ws.getByRole("button", { name: "New chat with Editor" }).click();
      await send(ws, "Hello");
      const ask = ws.locator(".ai-share.pending");
      await ask.getByText("Your rules for every AI, from AGENTS.md").waitFor();
      await shot(page, "rules-consent");
      await ask.getByRole("button", { name: "Send", exact: true }).click();
      await lastAnswer(ws, "Here you are.");
      assert.match(system(), /<rules>[^]*- Name meetings by date\n<\/rules>/);
      await ws.locator(".ai-history-foot").getByRole("button", { name: "Agents", exact: true }).click();
      await shot(page, "rules-agents");
      await ws.getByRole("button", { name: "Open the rules" }).click();
      await page.locator(".ProseMirror", { hasText: "Name meetings by date" }).waitFor();
      await page.evaluate(async () => { const { store } = window.pkmSpike; const { revision } = await store.read("AGENTS.md"); await store.renameIf("AGENTS.md", "old-rules.txt", revision); });
      await workspace(page);
      return "one file for all of them";
    });
    await attempt("desktop memory is read, edited and deleted", async () => {
      await ws.locator(".ai-history-foot").getByRole("button", { name: "Agents", exact: true }).click();
      await agentRow("Editor").locator(".ai-row-main").click();
      const memory = ws.getByRole("textbox", { name: "What Editor remembers" });
      await memory.waitFor();
      assert.equal((await memory.inputValue()).trim(), "- Never eats meat");
      await memory.fill("- Never eats meat\n- Lives in Brno");
      await ws.getByRole("button", { name: "Save memory" }).click();
      await ws.getByText("Saved.", { exact: true }).waitFor();
      await shot(page, "memory");
      assert.equal(Object.values(await filesIn(page, ".frostflake/memory/"))[0], "- Never eats meat\n- Lives in Brno\n");
      await ws.getByRole("button", { name: "New chat", exact: true }).last().click();
      await send(ws, "Hello");
      const card = ws.locator(".ai-share.pending");
      await card.getByText("What Editor remembers").waitFor();
      assert.deepEqual(await card.locator(".ai-share-lines li").allInnerTexts(), ["- Never eats meat", "- Lives in Brno"], "the card shows the lines");
      await shot(page, "memory-consent");
      await card.getByRole("button", { name: "Send", exact: true }).click();
      await lastAnswer(ws, "Here you are.");
      assert.match(system(), /Lives in Brno/);
      await ws.locator(".ai-history-foot").getByRole("button", { name: "Agents", exact: true }).click();
      await agentRow("Editor").locator(".ai-row-main").click();
      await ws.getByRole("button", { name: "Delete memory" }).click();
      await ws.getByText("The memory is in the Trash.", { exact: false }).waitFor();
      assert.deepEqual(await filesIn(page, ".frostflake/memory/"), {});
      assert.equal(Object.keys(await filesIn(page, ".trash/")).length, 1, "it can be put back");
      return "read, edited, asked about before it is sent, deleted into the Trash";
    });
    await attempt("desktop a damaged memory can be deleted, and a damaged agent sends nothing", async () => {
      const damage = (path) => page.evaluate((path) => window.pkmSpike.store.put(path, new Uint8Array([0xff, 0xfe, 0x41])), path);
      const [agentPath] = Object.keys(await filesIn(page, ".frostflake/assistants/"));
      const good = await bytesOf(page, agentPath);
      await damage(agentPath.replace("assistants", "memory"));
      const open = async () => {
        await ws.locator(".ai-history-foot").getByRole("button", { name: "Skills", exact: true }).click();
        await ws.locator(".ai-history-foot").getByRole("button", { name: "Agents", exact: true }).click();
      };
      await open();
      await agentRow("Editor").locator(".ai-row-main").click();
      await ws.getByText("cannot be read", { exact: false }).waitFor();
      await shot(page, "memory-damaged");
      await ws.getByRole("button", { name: "Delete memory" }).click();
      await ws.getByText("The memory is in the Trash.", { exact: false }).waitFor();
      assert.deepEqual(await filesIn(page, ".frostflake/memory/"), {});
      await ws.getByRole("button", { name: "New chat", exact: true }).last().click();
      const before = log.length;
      await damage(agentPath);
      await send(ws, "Hello");
      await ws.locator(".ai-messages .ai-error").filter({ hasText: "nothing was sent" }).waitFor();
      assert.equal(log.length, before, "no address was asked");
      await shot(page, "agent-damaged");
      await open();
      const row = ws.locator(".ai-row").filter({ hasText: "Its file cannot be read" });
      await row.waitFor();
      await row.locator(".ai-row-main").click();
      await ws.getByRole("button", { name: "Move to Trash" }).waitFor();
      await shot(page, "agent-damaged-page");
      await put(page, { [agentPath]: good });
      await open();
      await agentRow("Editor").locator(".ai-row-main").click();
      return "deleted into the Trash; nothing sent; repaired";
    });
    await attempt("desktop an error repeats neither the message, the instructions nor the key", async () => {
      await ws.getByRole("button", { name: "New chat", exact: true }).last().click();
      await send(ws, "This will fail: my salary is 48210");
      const error = ws.locator(".ai-messages .ai-error, .ai-messages [role=alert]").last();
      await error.waitFor();
      const said = await error.innerText();
      assert.doesNotMatch(said, /48210|Be strict|probe-key/, said);
      await shot(page, "error");
      assert.doesNotMatch(printed.join("\n"), /48210|Be strict|probe-key/, "nor does the console");
      return said.split("\n")[0];
    });
    await attempt("desktop an agent is deleted, its chat stays", async () => {
      await ws.locator(".ai-history-foot").getByRole("button", { name: "Agents", exact: true }).click();
      await agentRow("Frosty").getByRole("button", { name: "More for Frosty" }).click();
      assert.deepEqual(await page.getByRole("menuitem").allInnerTexts(), ["Edit"], "Frosty cannot be deleted");
      await page.keyboard.press("Escape");
      await agentRow("Editor").getByRole("button", { name: "More for Editor" }).click();
      await page.getByRole("menuitem", { name: "Move to Trash" }).click();
      await agentRow("Editor").waitFor({ state: "detached" });
      assert.deepEqual(await filesIn(page, ".frostflake/assistants/"), {});
      // Its address and key go last, just after the row.
      await page.waitForFunction(() => !Object.keys(localStorage).some((key) => key.startsWith("pkm-ai-agent:")), null, { timeout: 10_000 });
      await ws.locator(".ai-history-item").filter({ hasText: "This will fail" }).click();
      await ws.locator(".ai-msg.user").filter({ hasText: "48210" }).waitFor();
      return "in the Trash; Frosty has no delete";
    });
  })],
  ["desktop skills", () => place("desktop skills", {}, async ({ page, attempt }) => {
    await attempt("desktop ready-made skills", async () => {
      const ws = await workspace(page);
      await ws.getByRole("textbox", { name: "Message" }).fill("/");
      const names = await ws.getByRole("option").allInnerTexts();
      for (const name of ["/meeting notes", "/shorten", "/sources", "/summarize", "/translate"]) assert.ok(names.some((text) => text.startsWith(name)), `${name} in ${names}`);
      await shot(page, "slash");
      const box = ws.locator(".ai-composer textarea");
      await box.fill("/translate Czech");
      await box.press("Enter");
      await lastAnswer(ws, "Here you are.");
      assert.match(JSON.stringify(log.at(-1).body.messages.at(-1)), /Translate.*Czech/is);
      await ws.locator(".ai-history-foot").getByRole("button", { name: "Skills", exact: true }).click();
      await shot(page, "skills");
      await ws.getByRole("button", { name: /^\/shorten/ }).click();
      await ws.getByLabel("Instruction").fill("One line only.");
      await shot(page, "skill-edit");
      await ws.getByRole("button", { name: "Save", exact: true }).click();
      await ws.getByRole("button", { name: "More for shorten" }).click();
      await page.getByRole("menuitem", { name: "Back to the original" }).waitFor();
      assert.match(await bytesOf(page, ".frostflake/skills/shorten.md"), /One line only\./);
      await page.getByRole("menuitem", { name: "Back to the original" }).click();
      await eventually(async () => await bytesOf(page, ".frostflake/skills/shorten.md") === null, "the user's version went to the Trash");
      await ws.getByRole("button", { name: /^\/shorten/ }).waitFor();
      return "offered, sent with a language, edited, restored";
    });
  })],
  ["phone", () => place("phone", { phone: true }, async ({ page, attempt }) => {
    const ws = page.locator(".ai-workspace");
    const go = async (name) => { await page.getByRole("button", { name: "Conversations", exact: true }).click(); await page.locator(".ai-history-foot").getByRole("button", { name, exact: true }).click(); await page.locator(".ai-page-head").waitFor(); };
    await attempt("phone the chat holds still and says what is happening", async () => {
      await openScreen(page, "AI");
      await ws.locator(".ai-composer").waitFor({ timeout: 20000 });
      await send(ws, "Hello");
      await lastAnswer(ws, "Here you are.");
      const frames = await watch(page, async () => { await send(ws, "Tell me the slow plan"); await page.getByText("The plan").waitFor(); await shot(page, "phone-writing"); });
      still(frames);
      assert.equal(phases(frames).length, 3);
      await page.locator(".ai-msg.assistant .mermaid svg").first().scrollIntoViewIfNeeded();
      await shot(page, "phone-mermaid");
      return `${frames.length} frames`;
    });
    await attempt("phone a new agent", async () => {
      await go("Agents");
      await shot(page, "phone-agents");
      await ws.getByRole("button", { name: "New agent" }).click();
      await ws.getByLabel("Name", { exact: true }).fill("Planner");
      await ws.getByLabel(/^Instructions/).fill("You plan my weeks.");
      await shot(page, "phone-agent-form");
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(wide <= 0, `scrolls sideways by ${wide}`);
      const small = await page.locator(".ai-page button:visible, .ai-page input:visible").evaluateAll((nodes) => nodes.map((node) => ({ text: node.textContent || node.getAttribute("aria-label"), h: node.getBoundingClientRect().height })).filter((item) => item.h < 40));
      assert.deepEqual(small, [], "targets a thumb can hit");
      await ws.getByRole("button", { name: "Save", exact: true }).click();
      await ws.getByRole("button", { name: "New chat with Planner" }).click();
      await send(ws, "Please remember that I never eat meat");
      await ws.locator(".ai-change").getByRole("button", { name: "Apply" }).click();
      await lastAnswer(ws, "I will keep that in mind.");
      assert.match(system(), /You are Planner/);
      await shot(page, "phone-remembered");
      await go("Agents");
      await ws.getByText("Planner", { exact: true }).click();
      await ws.getByRole("textbox", { name: "What Planner remembers" }).scrollIntoViewIfNeeded();
      await shot(page, "phone-memory");
      await ws.getByRole("button", { name: "New chat", exact: true }).last().click();
      await send(ws, "Hello");
      const card = ws.locator(".ai-share.pending");
      await card.locator(".ai-share-lines li").filter({ hasText: "Never eats meat" }).waitFor();
      await shot(page, "phone-memory-consent");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the card fits");
      await card.getByRole("button", { name: "Send", exact: true }).click();
      await lastAnswer(ws, "Here you are.");
      await go("Skills");
      await shot(page, "phone-skills");
      return "made, asked, remembered";
    });
  })],
];

try {
  // One after another: they share the fake model's log, and frames are measured.
  const queue = places.filter(([name]) => !values.only || name.includes(values.only));
  for (const [, run] of queue) await run();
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
