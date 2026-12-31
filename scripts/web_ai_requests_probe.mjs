#!/usr/bin/env node
// Ten whole requests to the built-in agent in a real browser, on a synthetic
// vault, with a scripted local model served through page.route. The model
// starts with the few everyday tools, asks for the rest by group, and reads
// what one call answers before the next. Every write is proposed, applied by
// a press, and checked on the files. Desktop and phone. No real model or
// service is called.
//
//   node scripts/web_ai_requests_probe.mjs [--browser chromium|firefox]
//     [--screenshots] [--only desktop|phone]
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
  screenshots: { type: "boolean", default: false },
  only: { type: "string" },
} });
assert.ok(["chromium", "firefox"].includes(values.browser), "bad browser");
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(new URL("../", import.meta.url).pathname);
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const shotDir = join(root, "test-results", `ai-requests-${values.browser}`);
if (values.screenshots) await mkdir(shotDir, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml" };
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

const LOCAL = "http://localhost:11434/v1";
const day = (at) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const YESTERDAY = Date.now() - 86_400_000;

/** A one-page PDF that says `words`. */
function pdf(words) {
  const stream = `BT /F1 12 Tf 20 100 Td (${words}) Tj ET`;
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, at) => { const offset = out.length; out += `${at + 1} 0 obj\n${body}\nendobj\n`; return offset; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`;
  return `${out}trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
}

const PLAN = "# Plan\n\nIntro 😀 stays.\n\n- [ ] open task #task\n- [x] done task #task\n\nEnd stays.\n";
const OLD_PLAN = "# Plan\n\nYesterday's words.\n\n- [ ] open task #task\n";
const ONE = "# One\n\n- [x] shipped #task\n- [ ] later #task\n\n#work\n";
const TWO = "---\nstatus: active\n---\n# Two\n\n#work\n";
const BUDGET = "item,cost\nrent,100\nfood,50\n";
const FILES = { "Plan.md": PLAN, "Budget.csv": BUDGET, "Projects/One.md": ONE, "Projects/Two.md": TWO, "Scratch.md": "# Scratch\n\nThrow away.\n", "Files/report.pdf": pdf("Sales grew by a tenth"), "Areas/Home.md": "# Home\n" };

const call = (name, args = {}) => () => ({ name, args });
/**
 * The ten requests. `groups` is what the model asks for when a tool is not
 * offered; each step sees what the calls before it answered.
 */
const REQUESTS = [
  { ask: "Move done tasks to an archive note", groups: ["tasks"], steps: [call("move_done_tasks", { to: "Archive" })], cards: 1,
    answer: (results) => `Done: ${results.at(-1)}`, expect: "moved to Notes/Archive.md",
    async check({ read, paths }) {
      assert.equal(await read("Plan.md"), PLAN.replace("- [x] done task #task\n", ""));
      assert.equal(await read("Projects/One.md"), ONE.replace("- [x] shipped #task\n", ""));
      // A notebook of objects keeps new notes in Notes.
      const archive = await read("Notes/Archive.md");
      assert.match(archive, /- \[x\] done task #task\n/);
      assert.match(archive, /- \[x\] shipped #task\n/);
    } },
  { ask: "Restore yesterday's version of the plan", groups: ["history"], cards: 1,
    steps: [call("list_versions", { path: "Plan" }), (results) => {
      const found = [...results.at(-1).matchAll(/"id":"([^"]+)","saved":"(\d{4}-\d{2}-\d{2})/g)].find(([, , saved]) => saved === day(YESTERDAY));
      return found ? { name: "restore_version", args: { path: "Plan", version: found[1] } } : { name: "no_version_from_yesterday", args: {} };
    }],
    async check({ read }) { assert.equal(await read("Plan.md"), OLD_PLAN); } },
  { ask: "Add a row to the budget sheet: bus, 12", groups: ["tables"], cards: 1,
    steps: [call("read_table", { path: "Budget" }), call("edit_table", { path: "Budget", changes: [{ op: "add_row", values: { item: "bus", cost: "12" } }] })],
    async check({ read }) { assert.equal(await read("Budget.csv"), `${BUDGET}bus,12\n`); } },
  { ask: "Delete the scratch note, then bring it back", groups: ["history"], cards: 2, beside: "Scratch.md",
    steps: [call("trash_file", { path: "Scratch" }), call("restore_from_trash", { name: "Scratch" })],
    async check({ read, paths }) {
      assert.equal(await read("Scratch.md"), FILES["Scratch.md"]);
      assert.ok(!(await paths()).some((path) => path.startsWith(".trash/") && path.includes("Scratch")), "nothing left in the Trash");
    } },
  { ask: "Rename the tag work to job and the property status to state", groups: ["organise"], cards: 2,
    steps: [call("rename_tag", { from: "work", to: "job" }), call("rename_property", { from: "status", to: "state" })],
    async check({ read }) {
      assert.equal(await read("Projects/Two.md"), TWO.replace("#work", "#job").replace("status:", "state:"));
      assert.match(await read("Projects/One.md"), /#job\n$/);
    } },
  { ask: "Move the Projects folder into Areas", groups: ["organise"], cards: 1,
    steps: [call("move_folder", { path: "Projects", new_path: "Areas/Projects" })],
    async check({ read }) {
      assert.match(await read("Areas/Projects/Two.md"), /state: active/);
      assert.equal(await read("Projects/Two.md"), null);
    } },
  { ask: "Put 'Call the bank' in my inbox and then file it under Ideas", groups: ["daily"], cards: 2,
    steps: [call("capture_to_inbox", { title: "Call the bank", body: "About the card." }), call("list_inbox"),
      (results) => ({ name: "process_inbox", args: { path: /Inbox\/[^"\n]*Call the bank[^"\n]*\.md/.exec(results.at(-1))?.[0] ?? "Call the bank", action: "move", folder: "Ideas" } })],
    async check({ read, paths }) {
      const filed = (await paths()).find((path) => path.startsWith("Ideas/"));
      assert.ok(filed, "filed under Ideas");
      assert.match(await read(filed), /About the card\./);
    } },
  { ask: "Make a base of the notes tagged job and tell me how many there are", groups: ["bases"], cards: 1,
    steps: [call("create_base", { title: "Jobs", filters: ['file.hasTag("job")'] }), call("query_base", { path: "Jobs" })],
    answer: (results) => `There are ${/"total":(\d+)/.exec(results.at(-1))?.[1]} of them.`, expect: "There are 2 of them.",
    async check({ read, paths }) {
      const base = (await paths()).find((path) => path.endsWith("Jobs.base"));
      assert.ok(base, "the base exists");
      assert.match(await read(base), /file\.hasTag\("job"\)/);
    } },
  { ask: "Pin the plan and put a clock card on Home", groups: ["home"], cards: 2,
    steps: [call("pin_note", { path: "Plan" }), call("add_home_card", { title: "Clock", html: "<!doctype html><meta charset=\"utf-8\"><title>Clock</title><p>12:00</p>" }), call("list_pins")],
    answer: (results) => results.at(-1).includes("Plan.md") ? "Pinned, and the clock is on Home." : "The pin is missing.", expect: "Pinned, and the clock is on Home.",
    async check({ paths }) { assert.ok((await paths()).some((path) => path.startsWith(".frostflake/home/")), "Home keeps the card"); } },
  { ask: "What does the report say? Note it in today's note", groups: ["files", "daily"], cards: 2,
    steps: [call("read_pdf", { path: "report" }), call("create_daily_note"),
      (results) => ({ name: "append_to_note", args: { path: /It is at (.+?\.md)\./.exec(results.at(-1))?.[1] ?? "today", text: `Report: ${/Sales grew by a tenth/.exec(results.at(-2))?.[0] ?? "unread"}` } })],
    async check({ read, paths }) {
      const daily = (await paths()).find((path) => path.endsWith(`${day(Date.now())}.md`));
      assert.ok(daily, "today's note exists");
      assert.match(await read(daily), /Report: Sales grew by a tenth/);
    } },
];
/** After the ten: taking the last change back. */
const UNDO = { ask: "Undo that", groups: [], cards: 1, steps: [call("undo_last_change")],
  async check({ read, paths }) {
    const daily = (await paths()).find((path) => path.endsWith(`${day(Date.now())}.md`));
    assert.doesNotMatch(await read(daily), /Report:/);
  } };

function sse({ text = "", calls = [] } = {}) {
  const chunks = (text ? text.match(/[^]{1,40}/g) : []).map((part) => ({ choices: [{ delta: { content: part } }] }));
  calls.forEach((one, index) => chunks.push({ choices: [{ delta: { tool_calls: [{ index, id: `call_${Math.random().toString(36).slice(2)}`, function: { name: one.name, arguments: JSON.stringify(one.args) } }] } }] }));
  chunks.push({ choices: [{ delta: {}, finish_reason: calls.length ? "tool_calls" : "stop" }] });
  return chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
}
const textOf = (message) => typeof message?.content === "string" ? message.content : (message?.content ?? []).map((part) => part.text ?? "").join("\n");

function model({ messages, tools = [] }, seen) {
  const at = messages.findLastIndex((message) => message.role === "user" && [...REQUESTS, UNDO].some((job) => textOf(message).includes(job.ask)));
  const job = [...REQUESTS, UNDO].find((one) => textOf(messages[at]).includes(one.ask));
  if (!job) return sse({ text: "I do not know that one." });
  const turn = messages.slice(at + 1);
  const made = turn.flatMap((message) => message.tool_calls ?? []).map((one) => one.function.name);
  const results = turn.filter((message, index) => message.role === "tool" && made[turn.slice(0, index).filter((item) => item.role === "tool").length] !== "load_tools").map(textOf);
  const failed = turn.filter((message) => message.role === "tool").map(textOf).find((text) => /^(Failed|Declined)/.test(text));
  if (failed) { seen.problems.push(`${job.ask}: ${failed}`); return sse({ text: `Stopped: ${failed}` }); }
  const offered = new Set(tools.map((tool) => tool.function.name));
  const done = made.filter((name) => name !== "load_tools").length;
  if (done < job.steps.length) {
    const next = job.steps[done](results);
    if (offered.has(next.name)) return sse({ calls: [next] });
    if (!made.includes("load_tools") && offered.has("load_tools") && job.groups.length) return sse({ calls: [{ name: "load_tools", args: { groups: job.groups } }] });
    seen.problems.push(`${job.ask}: ${next.name} was not offered`);
    return sse({ text: `Not offered: ${next.name}` });
  }
  return sse({ text: job.answer?.(results) ?? `Finished: ${job.ask}` });
}

async function eventually(check, message, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(typeof message === "function" ? await message() : message);
    await new Promise((done) => setTimeout(done, 100));
  }
}

async function run(place) {
  const phone = place === "phone";
  const context = await browser.newContext({ viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 },
    deviceScaleFactor: values.screenshots ? 2 : 1, reducedMotion: "reduce", serviceWorkers: "block", hasTouch: phone, isMobile: phone && values.browser === "chromium" });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const seen = { errors: [], problems: [], first: null, largest: 0 };
  page.on("pageerror", (error) => seen.errors.push(error.message));
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, POST, OPTIONS" };
  await page.route(/^http:\/\/localhost:11434\//, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (request.url().endsWith("/models")) return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify({ data: [{ id: "probe-model" }] }) });
    const body = JSON.parse(request.postData() ?? "{}");
    seen.first ??= body.tools?.map((tool) => tool.function.name);
    return route.fulfill({ status: 200, headers: { ...cors, "content-type": "text/event-stream" }, body: model(body, seen) });
  });
  await page.addInitScript((config) => {
    if (localStorage.getItem("probe-ready")) return;
    localStorage.setItem("probe-ready", "1");
    localStorage.setItem("pkm-ai", JSON.stringify(config));
  }, { provider: "openai", baseUrl: LOCAL, model: "probe-model", writeMode: "confirm", attachOpenNote: false, shareMode: "never", shareAddress: LOCAL });
  // Time the probe can set: a version has to be from yesterday.
  await page.clock.install();
  await page.goto(`${url}?welcome=1`);
  await page.getByRole("button", { name: "New notebook" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Garden");
  await page.getByRole("button", { name: "Create notebook" }).click();
  await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
  await page.locator(".glacier-shell, .phone-shell").first().waitFor();

  const put = (files) => page.evaluate(async (files) => {
    for (const [path, text] of files) await window.pkmSpike.store.put(path, new TextEncoder().encode(text));
  }, Object.entries(files));
  const read = (path) => page.evaluate(async (path) => {
    try { return new TextDecoder().decode((await window.pkmSpike.store.read(path)).bytes); } catch { return null; }
  }, path);
  const paths = () => page.evaluate(async () => (await window.pkmSpike.store.files()).map((file) => file.path)
    // The app writes the connection down once an answer came; it is no change to the notes.
    .filter((path) => path !== ".frostflake/connections/main.json"));
  const shot = async (name) => {
    if (!values.screenshots) return;
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(shotDir, `${place}-${name}.png`) });
  };
  // Yesterday the plan said something else; the save that replaced it keeps those words, dated then.
  // They never come back afterwards, so their version keeps its date.
  await put({ ...FILES, "Plan.md": OLD_PLAN });
  await page.clock.setSystemTime(YESTERDAY);
  await put({ "Plan.md": PLAN });
  await page.clock.setSystemTime(Date.now());

  const results = [];
  let chat;
  const openChat = async () => {
    if (phone) {
      await openScreen(page, "AI");
      return page.locator(".phone-shell .ai-workspace, .phone-shell .phone-ai").first();
    }
    const box = page.getByPlaceholder("Search names, text, #tags, key:value");
    await eventually(async () => {
      if (await box.isVisible()) return true;
      await page.keyboard.press("Control+k");
      await page.waitForTimeout(200);
      return box.isVisible();
    }, "Ctrl K opens the switcher");
    await box.fill("/AI");
    await page.getByRole("option", { name: /^AI/ }).first().click();
    return page.locator(".ai-workspace");
  };
  /** The small chat beside an open note. */
  const beside = async (path) => {
    if (phone) {
      await openScreen(page, "Home");
      await page.getByText("Find a note").first().click();
      const title = new RegExp(path.replace(/\.md$/, ""));
      await page.getByPlaceholder("Search notes").fill(path.replace(/\.md$/, ""));
      await page.getByRole("option", { name: title }).or(page.getByRole("button", { name: title })).first().click();
      await page.getByText("Throw away.").first().waitFor();
      await page.locator(".phone-bar").getByRole("button", { name: "AI", exact: true }).click();
      return page.getByRole("dialog", { name: "AI", exact: true });
    }
    const box = page.getByPlaceholder("Search names, text, #tags, key:value");
    await eventually(async () => {
      if (await box.isVisible()) return true;
      await page.keyboard.press("Control+k");
      await page.waitForTimeout(200);
      return box.isVisible();
    }, "Ctrl K opens the switcher");
    await box.fill(path.replace(/\.md$/, ""));
    await page.getByRole("option", { name: new RegExp(path.replace(/\.md$/, "")) }).first().click();
    await page.getByText("Throw away.").first().waitFor();
    const dock = page.locator(".agent-dock");
    await dock.waitFor();
    if (!await dock.getByRole("textbox", { name: "Message" }).isVisible()) await dock.getByRole("button").first().click();
    return dock;
  };

  for (const [number, job] of [...REQUESTS, UNDO].entries()) {
    const label = `${place}/${number + 1} ${job.ask}`;
    try {
      chat = job.beside ? await beside(job.beside) : (chat && await chat.isVisible() ? chat : await openChat());
      const box = chat.getByRole("textbox", { name: "Message" });
      await box.fill(job.ask);
      await box.press("Enter");
      const answer = chat.locator(".ai-msg.assistant").filter({ hasText: job.expect ?? `Finished: ${job.ask}` }).last();
      let pressed = 0;
      const before = JSON.stringify(await paths());
      await eventually(async () => {
        const apply = chat.getByRole("button", { name: "Apply", exact: true }).last();
        if (await apply.isVisible()) {
          if (pressed === 0) {
            await page.waitForTimeout(150);
            assert.equal(JSON.stringify(await paths()), before, "nothing is written before Apply");
            await shot(`${number + 1}-ask`);
          }
          if (job.beside && pressed === 1) {
            // The open note is in the Trash now: the app says so or closes it, and never writes it back.
            await page.waitForTimeout(1500);
            assert.equal(await read(job.beside), null, "the open note stays in the Trash");
            await shot(`${number + 1}-trashed`);
          }
          await apply.click();
          pressed++;
          await page.waitForTimeout(150);
        }
        if (seen.problems.length) throw new Error(seen.problems.join("; "));
        return answer.isVisible();
      }, async () => `no answer; the chat says: ${(await chat.innerText()).slice(-600)}`);
      assert.equal(pressed, job.cards, `${job.cards} cards to apply`);
      // What was open and saving may still write: the files must be as they stay.
      await page.waitForTimeout(job.beside ? 1500 : 100);
      await job.check({ read, paths });
      await shot(`${number + 1}-done`);
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(sideways <= 0, `${sideways} px sideways`);
      results.push(`PASS ${values.browser}/${label}`);
      if (job.beside) { chat = null; await (phone ? page.goBack() : page.keyboard.press("Escape")); await page.waitForTimeout(300); }
    } catch (error) {
      results.push(`FAIL ${values.browser}/${label}: ${error.message}`);
      if (values.screenshots) await page.screenshot({ path: join(shotDir, `FAIL-${place}-${number + 1}.png`) }).catch(() => {});
      seen.problems.length = 0;
      chat = null;
    }
  }
  try {
    // The everyday tools, those for what lasts (memory and the rules for every AI), and the one that asks for the rest.
    assert.ok(seen.first.length <= 13 && seen.first.includes("load_tools"), `the first request carried ${seen.first.length} tools`);
    assert.deepEqual(seen.errors, []);
    results.push(`PASS ${values.browser}/${place}/short first request, no page errors`);
  } catch (error) { results.push(`FAIL ${values.browser}/${place}: ${error.message}`); }
  await context.close();
  return results;
}

try {
  const places = ["desktop", "phone"].filter((place) => !values.only || place === values.only);
  const results = (await Promise.all(places.map(run))).flat();
  for (const line of results) console.log(line);
  const failed = results.filter((line) => line.startsWith("FAIL")).length;
  if (failed) { console.error(`FAIL ${values.browser}: ${failed} of ${results.length} checks failed`); process.exitCode = 1; }
  else console.log(`PASS ${values.browser}: ${results.length} whole-request checks`);
} finally {
  await browser.close();
  server.close();
}
