#!/usr/bin/env node
// Dozens of edits in a row, as an agent makes them, while the note they go to
// is open in a vault of some size:
//   node scripts/web_many_edits_probe.mjs [--edits 30] [--slow 4] [--report] [--only chat,outside,typing,ahead]
// `chat`: a fake model in the app's own chat changes one place after another,
// with the AI cursor writing in the note. `outside`: another program writes the
// files, and the app is told of each. `typing`: the same while the user writes
// on in the note. `ahead`: the other program is faster each time the app saves.
// Counted: how evenly the window draws meanwhile, and how often the vault is
// read again. Kept: every edit in the
// file and on the page, what the user typed in between, and Undo for each.
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { longNote } from "./long_note.mjs";

const { values } = parseArgs({ options: { edits: { type: "string", default: "30" }, lines: { type: "string", default: "1500" }, notes: { type: "string", default: "400" },
  slow: { type: "string", default: "4" }, report: { type: "boolean", default: false }, only: { type: "string", default: "chat,outside,typing,ahead" }, profile: { type: "string" } } });
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const { chromium } = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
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

const EDITS = Number(values.edits), LOCAL = "http://localhost:11434/v1";
const text = longNote(Number(values.lines));
const LAST = "The last line of the note.", TYPED = " And what the user adds while the agent writes.";
const before = (part) => `A second paragraph of part ${part}, with`;
const after = (part) => `The agent wrote part ${part} anew, with`;
const sse = (chunks) => chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
/** Three edits with each answer of the model, then a line of text. */
function answer({ messages }) {
  const asked = messages.map(({ role }) => role).lastIndexOf("user");
  const done = messages.slice(asked).filter(({ role }) => role === "tool").length;
  if (done >= EDITS) return sse([{ choices: [{ delta: { content: "All parts are done." } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }]);
  const calls = Array.from({ length: Math.min(3, EDITS - done) }, (_, at) => ({ index: at, id: `call_${done + at}`,
    function: { name: "replace_in_note", arguments: JSON.stringify({ path: "Long.md", find: before(done + at + 1), replace: after(done + at + 1) }) } }));
  return sse([...calls.map((call) => ({ choices: [{ delta: { tool_calls: [call] } }] })), { choices: [{ delta: {}, finish_reason: "tool_calls" }] }]);
}

const browser = await chromium.launch();
const limits = [];
try {
  for (const way of values.only.split(",")) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, POST, OPTIONS" };
    await page.route(/^http:\/\/localhost:11434\//, async (route) => {
      const request = route.request();
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
      if (request.url().endsWith("/models")) return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify({ data: [{ id: "probe-model" }] }) });
      return route.fulfill({ status: 200, headers: { ...cors, "content-type": "text/event-stream" }, body: answer(JSON.parse(request.postData() ?? "{}")) });
    });
    await page.addInitScript((config) => localStorage.setItem("pkm-ai", JSON.stringify(config)),
      { provider: "openai", baseUrl: LOCAL, model: "probe-model", writeMode: "auto", attachOpenNote: false, shareMode: "never", shareAddress: LOCAL, showTyping: true });
    await page.goto(`http://127.0.0.1:${server.address().port}/?store=opfs`);
    await page.waitForFunction(() => window.pkmSpike?.store);
    await page.evaluate(async ([text, notes]) => {
      const put = (path, text) => window.pkmSpike.store.put(path, new TextEncoder().encode(text));
      await put("Long.md", text);
      for (let at = 1; at <= notes; at += 1) await put(`Notes/${at % 20}/Note ${at}.md`, `# Note ${at}\n\nSee [[Note ${at % notes + 1}]] #tag${at % 9}\n\n- [ ] Task ${at}\n`);
    }, [text, Number(values.notes)]);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike?.store);
    await page.locator('[data-open-path="Long.md"]').first().click();
    await page.waitForFunction(() => [...document.querySelectorAll(".ProseMirror p")].some((each) => each.textContent.startsWith("The last line")));
    const read = () => page.evaluate(async () => new TextDecoder().decode((await window.pkmSpike.store.read("Long.md")).bytes));
    if (way === "chat" && !await page.locator(".agent-dock").getByRole("textbox", { name: "Message" }).count()) await page.locator(".agent-dock .agent-toggle").click();
    if (way === "typing" || way === "ahead") { await page.locator(".ProseMirror p").filter({ hasText: LAST }).last().click(); await page.keyboard.press("End"); }
    await page.waitForTimeout(2500);
    const session = await context.newCDPSession(page);
    await session.send("Emulation.setCPUThrottlingRate", { rate: Number(values.slow) });
    if (values.profile) { await session.send("Profiler.enable"); await session.send("Profiler.start"); }
    await page.evaluate(() => {
      const seen = window.seen = { gaps: [], lists: 0, on: true, last: performance.now() };
      const { store } = window.pkmSpike, list = store.list.bind(store);
      store.list = (...args) => { seen.lists += 1; return list(...args); };
      const look = (now) => { seen.gaps.push(now - seen.last); seen.last = now; if (seen.on) requestAnimationFrame(look); };
      requestAnimationFrame((now) => { seen.last = now; requestAnimationFrame(look); });
    });
    const began = Date.now();
    if (way === "ahead") {
      // The other program is always faster: whatever the app wants to write, the file has just changed.
      await page.evaluate(([pairs]) => {
        const { store } = window.pkmSpike, edit = store.edit.bind(store), decode = new TextDecoder(), encode = new TextEncoder();
        store.edit = async (request) => {
          const pair = request.path === "Long.md" && pairs.shift();
          if (pair) {
            const now = await store.read(request.path);
            await store.writeIf(request.path, encode.encode(decode.decode(now.bytes).replace(...pair)), now.revision);
          }
          return edit(request);
        };
      }, [Array.from({ length: EDITS }, (_, at) => [before(at + 1), after(at + 1)])]);
      await page.keyboard.type(TYPED);
    } else if (way === "chat") {
      const box = page.locator(".agent-dock").getByRole("textbox", { name: "Message" });
      await box.fill("Write every part anew");
      await box.press("Enter");
    } else {
      // Another program: it reads the file, writes its place, and the app hears of it.
      const agent = page.evaluate(async ([pairs, pause]) => {
        const { store } = window.pkmSpike, decode = new TextDecoder(), encode = new TextEncoder();
        for (const [from, to] of pairs) {
          for (let again = true; again;) {
            const now = await store.read("Long.md");
            again = !await store.writeIf("Long.md", encode.encode(decode.decode(now.bytes).replace(from, to)), now.revision).then(() => true, () => false);
          }
          window.dispatchEvent(new CustomEvent("frostflake:tasks-changed", { detail: { path: "Long.md" } }));
          await new Promise((done) => setTimeout(done, pause));
        }
      }, [Array.from({ length: EDITS }, (_, at) => [before(at + 1), after(at + 1)]), 60]);
      // Meanwhile the user writes on in the same note.
      if (way === "typing") for (const letter of TYPED) { await page.keyboard.type(letter); await page.waitForTimeout(120); }
      await agent;
    }
    const first = way === "typing" || way === "ahead" ? text.replace(LAST, LAST + TYPED) : text;
    const wanted = Array.from({ length: EDITS }, (_, at) => at + 1).reduce((text, part) => text.replace(before(part), after(part)), first);
    const end = Date.now() + 90_000;
    while (await read() !== wanted) { assert.ok(Date.now() < end, `${way}: every edit is in the file, ${(await read()).split("The agent wrote part").length - 1} of ${EDITS} are`); await page.waitForTimeout(200); }
    const written = Date.now() - began;
    await page.waitForFunction(({ last, edits }) => { const all = document.querySelector(".ProseMirror").textContent; return all.includes(last) && all.split("The agent wrote part").length === edits + 1; }, { last: after(EDITS), edits: EDITS });
    await page.waitForFunction(() => !document.querySelector(".ai-unseen, .ai-unseen-block"), undefined, { timeout: 60_000 });
    const shown = Date.now() - began;
    await page.waitForTimeout(500);
    const { gaps, lists } = await page.evaluate(() => { window.seen.on = false; return window.seen; });
    if (values.profile) { const { profile } = await session.send("Profiler.stop"); await writeFile(`${values.profile}-${way}.cpuprofile`, JSON.stringify(profile)); }
    await session.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    const order = [...gaps].sort((a, b) => a - b), total = gaps.reduce((sum, gap) => sum + gap, 0);
    const late = gaps.filter((gap) => gap > 50).reduce((sum, gap) => sum + gap, 0) / total;
    console.log(`${way}, ${EDITS} edits, ${values.slow}x: written after ${written} ms, shown after ${shown} ms; ${(gaps.length / total * 1000).toFixed(0)} pictures a second, ` +
      `gaps ${order[order.length >> 1].toFixed(0)}/${order[Math.floor(order.length * 0.95)].toFixed(0)}/${order.at(-1).toFixed(0)} ms (middle/95%/longest), ${(late * 100).toFixed(0)}% of the time in gaps over 50 ms, the list of files read ${lists} times`);
    limits.push({ way, late, longest: order.at(-1), lists, seconds: total / 1000 });
    // Each edit is its own step back, and the last one leads to the first text.
    if (way === "chat") {
      await page.locator(".ai-note-bar").getByText("AI changed this note").waitFor();
      for (let left = EDITS; left > 0; left -= 1) {
        const had = await read();
        await page.locator(".ai-note-bar").getByRole("button", { name: "Undo" }).click();
        const until = Date.now() + 10_000;
        while (await read() === had) { assert.ok(Date.now() < until, `step ${left} is taken back`); await page.waitForTimeout(30); }
      }
      assert.equal(await read(), text, "Undo for each edit leads back to every byte");
    }
    assert.equal(await page.getByText("Your text was not saved").count(), 0, `${way}: nothing typed is put aside`);
    assert.deepEqual(errors, []);
    await context.close();
  }
  if (!values.report) for (const { way, late, longest, lists, seconds } of limits) {
    assert.ok(late <= 0.25, `${way}: ${(late * 100).toFixed(0)}% of the time was in gaps over 50 ms`);
    assert.ok(longest <= 600, `${way}: the window stood still for ${longest.toFixed(0)} ms`);
    // Four parts of the page read it, once a second at the most.
    assert.ok(lists <= 6 * seconds + 12, `${way}: the list of files was read ${lists} times in ${seconds.toFixed(0)} s`);
  }
  console.log("web_many_edits_probe: OK");
} finally {
  await browser.close();
  server.close();
}
