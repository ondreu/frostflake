#!/usr/bin/env node
// The Inbox, tasks and daily notes by the user's own rules, the way a person
// sets and uses them, in a folder notebook and an object notebook, on a
// desktop and a phone: a rule with its preview, what is newly made, every way
// to finish a capture, "Convert to", "Append to…", and Undo to the exact text.
//
//   node scripts/web_rules_probe.mjs [--shots DIR]
import { openPhoneSettings, openScreen } from "./web_phone.mjs";
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { shots: { type: "string" }, only: { type: "string" } } });
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(new URL("../", import.meta.url).pathname);
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
if (values.shots) await mkdir(values.shots, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  if (!file.startsWith(`${dist}/`) || !(await stat(file).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;
const browser = await playwright.chromium.launch();
let checks = 0;
const ok = (value, message) => { assert.ok(value, message); checks += 1; };
const same = (got, wanted, message) => { assert.deepEqual(got, wanted, message); checks += 1; };

const today = new Date().toLocaleDateString("en-CA");
const CALL = "---\ntags: [inbox, pump]\ncreated: 2026-12-20\n---\n\nCall Ada about the pump\nShe asked for the serial number\nand two photos of the plate.\n";

const DAILY = { format: "YYYY-MM-DD", rule: { match: "all", conditions: [{ folder: "Journal" }, { tag: "daily" }] } };
async function run({ name, width, height, dark = false, objects = false }) {
  if (values.only && !name.includes(values.only)) return;
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? "dark" : "light", hasTouch: phone, isMobile: phone, deviceScaleFactor: values.shots ? 2 : 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = async (step) => { if (values.shots) { await page.waitForTimeout(350); await page.screenshot({ path: join(values.shots, `${name}-${step}.png`) }); } };
  const read = (path) => page.evaluate(async (at) => {
    const bytes = await window.pkmSpike.store.readBytes(at);
    return bytes === null ? null : new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  }, path);
  const all = () => page.evaluate(async () => {
    const out = {};
    for (const path of await window.pkmSpike.store.list()) {
      const bytes = await window.pkmSpike.store.readBytes(path);
      if (bytes) out[path] = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); // null: moved meanwhile
    }
    return out;
  });
  const put = (files) => page.evaluate(async (list) => { for (const [path, source] of Object.entries(list)) await window.pkmSpike.store.put(path, new TextEncoder().encode(source)); }, files);
  const until = async (what, check) => {
    for (let tries = 0; tries < 150; tries += 1) { const value = await check(); if (value) return value; await page.waitForTimeout(100); }
    await shot("stuck");
    throw new Error(`${name}: timed out waiting for ${what}`);
  };
  const sideways = async (what) => ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: ${what} does not scroll sideways`);
  const start = async () => { await page.reload(); await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 }); };
  const settings = async (id) => {
    if (phone) await openPhoneSettings(page); else await page.getByRole("button", { name: "Settings", exact: true }).first().click();
    const box = page.locator(".settings-box:visible").last();
    await box.locator(".set-group").first().waitFor().catch(() => undefined);
    await box.locator(".set-group button", { hasText: new RegExp(`^${id}`) }).first().click();
    return box;
  };
  const toInbox = async () => {
    if (phone) await openScreen(page, "Inbox"); else await page.locator(".inbox-open").first().click();
    const inbox = page.locator("section.inbox-view:visible");
    await inbox.locator(".inbox-head").waitFor();
    return inbox;
  };
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 30_000 });
    if (objects) await page.evaluate(async (day) => {
      for (const file of await window.pkmSpike.core.seedPlan(day, true, false)) if (!file.path.startsWith("Inbox/")) await window.pkmSpike.store.put(file.path, new TextEncoder().encode(file.source));
    }, today);
    await put({
      "Notes/Call Ada about the pump.md": CALL,
      "Notes/Paint.md": "---\ntags: Inbox/home\n---\nThe hall, light grey.\n",
      "Notes/Old.md": "---\ntags: [inbox]\nprocessed: true\n---\n\nDone long ago.\n",
      "Notes/Quote.md": "---\ninbox: webclip\ncreated: 2026-12-21\n---\n\nThree offers for the boiler.\n",
      "Notes/Pumps.md": "# Pumps\r\n\r\nThe old one.\r\n",
      "Journal/2026-12-01.md": "---\ntags: [daily]\n---\n- [ ] #todo from the first\n", "Journal/2026-12-02.md": "not tagged\n", "Journal/Trip.md": "---\ntags: [daily]\n---\n",
      "Lists/House.md": "- [ ] #todo fix the door\n- [ ] #task old one\n- [ ] plain\n",
    });
    await start();
    const before = await all();

    // What belongs to the Inbox and what a daily note is are set in folder vaults only; an object
    // notebook that came with such rules still follows them.
    if (objects) {
      await put({ ".frostflake/rules.json": JSON.stringify({ version: 1, inbox: {
        rule: { match: "any", conditions: [{ property: "inbox" }, { tag: "inbox" }], new: 1 }, done: { to: "stay", set: { property: "processed", value: "true" } } } }) });
      await start();
    }
    // The rule: a tag or the property, tried before it is saved.
    let box = await settings("Inbox");
    const card = box.locator(".set-card", { hasText: "What belongs to the Inbox" });
    if (objects) {
      await box.locator(".set-card", { hasText: "When a capture is done" }).waitFor();
      same(await card.count(), 0, `${name}: no rule for the Inbox in an object notebook`);
    } else {
    await card.locator(".rule-row").first().waitFor();
    await until("the standard count", async () => {
      const words = await card.locator(".rule-count p").innerText().catch(() => "");
      assert.doesNotMatch(words, /Fill in/, `${name}: nothing is asked for while the rules load`);
      return /match/.test(words);
    });
    ok((await card.locator(".rule-count p").innerText()).startsWith("1 note matches"), `${name}: the standard rule finds what it always did: ${await card.locator(".rule-count p").innerText()}`);
    await card.getByRole("button", { name: "Add a condition" }).click();
    await card.getByRole("textbox", { name: "Tag" }).fill("#inbox");
    await card.getByRole("button", { name: "Any of these" }).click();
    await card.getByRole("button", { name: "Use this one for new captures" }).click();
    await until("the preview", async () => /^3 notes match/.test(await card.locator(".rule-count p").innerText()));
    ok(/1 more matches but is already done/.test(await card.innerText()), `${name}: a finished note stays out and is counted`);
    await card.getByRole("button", { name: "Show them" }).click();
    same((await card.locator(".rule-found span").allInnerTexts()).sort(), ["Call Ada about the pump", "Paint", "Quote"], `${name}: the notes behind the count`);
    same(await all(), before, `${name}: a preview changes nothing`);
    await sideways("the rule");
    await shot("settings-inbox");
    await card.locator("[data-rule-save]").click();
    await until("the saved rule", async () => (await read(".frostflake/rules.json"))?.includes('"tag"'));
    { const { ".frostflake/rules.json": _, ...rest } = await all(); same(rest, before, `${name}: saving a rule changes no note`); }
    }

    // When a capture is done: two things at once, and never nothing.
    const done = box.locator(".set-card", { hasText: "When a capture is done" });
    const property = done.getByRole("switch", { name: "Change a property" });
    await property.click();
    ok(await property.getAttribute("aria-checked") === "true" && /has to stay on/.test(await done.innerText()), `${name}: the last way stays on, and says why`);
    await done.getByRole("switch", { name: "Move to a folder" }).click();
    await until("the folder", async () => (await read(".frostflake/rules.json")).includes('"to": "folder"'));
    await done.getByRole("combobox", { name: "Folder" }).fill("Archive/Inbox");
    await done.getByRole("combobox", { name: "Folder" }).press("Enter");
    await until("the folder's name", async () => (await read(".frostflake/rules.json")).includes("Archive/Inbox"));
    await done.scrollIntoViewIfNeeded();
    same(await done.evaluate((element) => {
      const boxes = [...element.querySelectorAll("input, button")].map((control) => [control.getAttribute("aria-label"), control.getBoundingClientRect()]);
      return boxes.flatMap(([one, a], index) => boxes.slice(index + 1)
        .filter(([, b]) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom).map(([other]) => `${one} / ${other}`));
    }), [], `${name}: no control covers another`);
    await shot("settings-done");
    same(JSON.parse(await read(".frostflake/rules.json")).inbox.done, { to: "folder", folder: "Archive/Inbox", set: { property: "processed", value: "true" } }, `${name}: both ways are saved`);
    await box.getByRole("button", { name: "Close settings" }).click();

    // A capture follows the rule, and one that matches is in the list.
    const inbox = await toInbox();
    const row = (title) => inbox.locator('ul[aria-label^="To process"] .inbox-row', { hasText: title });
    await row("Call Ada about the pump").waitFor();
    same((await inbox.locator('ul[aria-label^="To process"] .inbox-title').allInnerTexts()).sort(), ["Call Ada about the pump", "Paint", "Quote"], `${name}: the Inbox is what the rule finds`);
    await inbox.getByRole("textbox", { name: "Capture something" }).fill("Trade fair in Brno");
    await inbox.getByRole("button", { name: "Save to Inbox" }).click();
    await row("Trade fair in Brno").waitFor();
    const fair = await row("Trade fair in Brno").getAttribute("data-path");
    assert.match(fair, /^Inbox\/\d{12}( \d+)?\.md$/, `${name}: a capture's file is named by its time`);
    ok(/tags:[^]*inbox/.test(await read(fair)) , `${name}: a new capture gets the marked condition: ${await read(fair)}`);
    await sideways("the Inbox");
    await shot("inbox");

    // Check, and back.
    const paint = await read("Notes/Paint.md");
    await row("Paint").getByRole("button", { name: "Process Paint" }).click();
    await until("the archive", async () => (await read("Archive/Inbox/Paint.md"))?.includes("processed: true"));
    same(await read("Notes/Paint.md"), null, `${name}: it moved`);
    await inbox.locator("[data-inbox-undo]").click();
    await until("the way back", async () => await read("Notes/Paint.md") === paint);
    same(await read("Archive/Inbox/Paint.md"), null, `${name}: Undo takes both back`);
    await row("Paint").waitFor();

    // Convert to a task.
    const call = "Notes/Call Ada about the pump.md";
    const convert = async (title, choice) => {
      await row(title).getByRole("button", { name: `Convert ${title}` }).click();
      const menu = page.getByRole("dialog", { name: `Convert “${title}”` });
      await menu.waitFor();
      ok(objects || !/object/i.test(await menu.innerText()), `${name}: a folder notebook does not speak of objects`);
      if (choice.test("Task")) { await sideways("the menu"); await shot("convert"); }
      await menu.getByRole("button", { name: choice }).click();
    };
    // What was made and undone again is kept in Trash.
    const kept = async () => Object.fromEntries(Object.entries(await all()).filter(([path]) => !path.startsWith(".trash")));
    const snapshot = await kept();
    const back = async (what) => {
      await inbox.locator("[data-inbox-undo]").click();
      await inbox.getByText("Undone.").waitFor();
      const now = await kept();
      delete now[`Daily/${today}.md`];
      same(now, snapshot, `${name}: Undo after ${what} leaves every note as it was`);
    };
    const inTrash = () => until("the capture in Trash", async () => await read(call) === null);
    const window_ = page.getByRole("dialog", { name: "New task" });
    await convert("Call Ada about the pump", /^Task/);
    await window_.waitFor();
    same(await window_.getByRole("textbox", { name: "Task name" }).inputValue(), "Call Ada about the pump", `${name}: the capture is the task's name`);
    const own = window_.getByRole("radio", { name: objects ? "An object" : "A note of its own" });
    same(await own.getAttribute("aria-checked"), String(objects), `${name}: what is chosen first`);
    ok((await window_.innerText()).includes("She asked for the serial number"), `${name}: the rest of the capture is shown`);
    ok(objects || !/object/i.test(await window_.innerText()), `${name}: no word about objects`);
    await window_.getByRole("radio", { name: "A line in today’s note" }).click();
    await sideways("the task window");
    await shot("task");
    await window_.getByRole("button", { name: "Add task" }).click();
    await until("the task", async () => (await read(`Daily/${today}.md`))?.includes("Call Ada about the pump"));
    ok(/- \[ \] Call Ada about the pump #pump #task\n +She asked for the serial number\n +and two photos/.test(await read(`Daily/${today}.md`)), `${name}: the rest stands under the task: ${await read(`Daily/${today}.md`)}`);
    await inTrash();
    await inbox.locator("[data-inbox-made]").waitFor();
    await shot("made");
    await back("a task line");
    await convert("Call Ada about the pump", /^Task/);
    await own.click();
    await shot("task-own");
    await window_.getByRole("button", { name: "Add task" }).click();
    await until("the task's note", async () => Object.entries(await all()).some(([path, text]) => /Call Ada/.test(path) && path !== call && text.includes("two photos")));
    await inTrash();
    await back("a task of its own");

    // Convert to a note or an object.
    await convert("Call Ada about the pump", objects ? /^Object/ : /^Note/);
    const make = page.getByRole("dialog", { name: objects ? "Convert to an object" : "Convert to a note" });
    await make.waitFor();
    await make.getByRole("textbox", { name: "Name", exact: true }).fill("Ada Novak");
    if (objects) {
      await make.getByRole("radio", { name: "Person" }).click();
      ok(await make.locator(".obj-row").count() > 0, `${name}: a person's properties are there as in a note`);
    } else {
      await make.getByRole("combobox", { name: "Folder" }).selectOption("Lists");
      // The same rows and the same "Add property" as in a note.
      await make.getByRole("button", { name: "Add property" }).click();
      const add = page.getByRole("dialog", { name: "Add property" });
      await add.getByRole("textbox", { name: "Property name" }).fill("city");
      await add.getByRole("textbox", { name: "Property value" }).fill("Prague");
      await add.locator("button[type=submit]").click();
      await add.waitFor({ state: "detached" });
      ok(await make.isVisible(), `${name}: adding a property does not make the note`);
      await make.getByRole("textbox", { name: "city" }).fill("Brno");
      await make.getByRole("textbox", { name: "city" }).press("Enter");
      await make.locator(".prop-row", { hasText: "city" }).waitFor();
    }
    await sideways("the note window");
    await shot("make");
    await make.locator("button[type=submit]").click();
    const found = await until("what was made", async () => Object.entries(await all()).find(([path, text]) => /Ada Novak/.test(path) && text.includes("two photos")));
    ok(/Brno/.test(found[1]) || objects, `${name}: the property is written`);
    ok(found[1].includes("two photos of the plate.") && /pump/.test(found[1]) && !/\binbox\b/.test(found[1]), `${name}: text and tags went along, the Inbox tag did not: ${found[1]}`);
    if (!objects) same(found[0], "Lists/Ada Novak.md", "the folder that was chosen");
    await inTrash();
    await back(objects ? "an object" : "a note");

    // Append.
    await row("Call Ada about the pump").getByRole("button", { name: /^Append/ }).click();
    const append = page.getByRole("dialog", { name: "Append to…" });
    await append.getByRole("searchbox").fill("pumps");
    await shot("append");
    await append.locator("[data-pick-path]").first().click();
    await until("the text in the note", async () => (await read("Notes/Pumps.md")).includes("She asked for the serial number"));
    ok((await read("Notes/Pumps.md")).startsWith("# Pumps\r\n\r\nThe old one.\r\n"), `${name}: the note keeps its text`);
    await inTrash();
    await back("appending");

    // To Trash, from the check.
    box = await settings("Inbox");
    await box.getByRole("switch", { name: "Move to Trash" }).click();
    await until("the Trash", async () => (await read(".frostflake/rules.json")).includes('"trash"'));
    await box.getByRole("button", { name: "Close settings" }).click();
    await toInbox();
    await row("Quote").getByRole("button", { name: "Process Quote" }).click();
    await until("the Trash", async () => await read("Notes/Quote.md") === null);
    await inbox.locator("[data-inbox-undo]").click();
    await until("the way back", async () => await read("Notes/Quote.md") === before["Notes/Quote.md"]);

    // What is a daily note: a folder and a tag.
    box = await settings("Daily notes");
    const daily = box.locator(".set-card", { hasText: "What is a daily note" });
    if (objects) {
      await box.locator(".set-card").first().waitFor();
      same(await daily.count(), 0, `${name}: no rule for daily notes in an object notebook`);
      await put({ ".frostflake/rules.json": JSON.stringify({ ...JSON.parse(await read(".frostflake/rules.json")), daily: DAILY }) });
      await start();
      box = await settings("Tasks");
    } else {
    await daily.getByRole("combobox", { name: "Folder" }).fill("Journal");
    await daily.getByRole("button", { name: "Add a condition" }).click();
    await daily.getByRole("textbox", { name: "Tag" }).fill("#daily");
    await until("the days", async () => /^1 note matches/.test(await daily.locator(".rule-count p").innerText()));
    ok(/no date/.test(await daily.innerText()) && /with the tag #daily/.test(await daily.innerText()), `${name}: a note without a day is counted apart, and tomorrow's is described: ${await daily.innerText()}`);
    await sideways("the daily rule");
    await shot("settings-daily");
    await daily.locator("[data-rule-save]").click();
    await until("the daily rule", async () => JSON.parse(await read(".frostflake/rules.json")).daily);
    same(JSON.parse(await read(".frostflake/rules.json")).daily, DAILY, `${name}: the daily rule is saved`);
    }

    // Which checkboxes are tasks.
    if (!objects) {
      if (phone) await box.getByRole("button", { name: /Back to settings/ }).click();
      await box.locator(".set-group button", { hasText: /^Tasks/ }).first().click();
    }
    const tasks = box.locator(".set-card", { hasText: "What is a task" });
    await tasks.getByRole("textbox", { name: "Task tag" }).fill("todo");
    await until("the tasks", async () => /^\d+ tasks?/.test(await tasks.locator(".rule-count p").innerText()) && !/#task/.test(await tasks.getByRole("textbox").inputValue()));
    await page.waitForTimeout(600);
    await shot("settings-tasks");
    await tasks.locator("[data-rule-save]").click();
    await until("the task tag", async () => (await read(".frostflake/tasks.json"))?.includes('"#todo"'));
    await box.getByRole("button", { name: "Close settings" }).click();

    // Today's note follows the new rule, and a new task the new tag.
    if (phone) await openScreen(page, "Daily"); else await page.locator(".daily-open").first().click();
    const made = await until("today's note", () => read(`Journal/${today}.md`));
    ok(/tags:[^]*daily/.test(made), `${name}: today's note has the tag: ${made}`);
    await toInbox();
    await convert("Call Ada about the pump", /^Task/);
    await window_.getByRole("radio", { name: "A line in today’s note" }).click();
    await window_.getByRole("button", { name: "Add task" }).click();
    await until("the task by the new rules", async () => /- \[ \] Call Ada about the pump #pump #todo/.test(await read(`Journal/${today}.md`)));
    same(await read("Lists/House.md"), before["Lists/House.md"], `${name}: no other note was touched`);
    // A rules file that is not even text does not cost the user a thought, and stays as it is.
    await page.evaluate(() => window.pkmSpike.store.put(".frostflake/rules.json", new Uint8Array([0xff])));
    await toInbox();
    const thought = inbox.getByPlaceholder(/A thought/);
    await thought.fill("Kept without rules");
    await inbox.getByRole("button", { name: "Save to Inbox" }).click();
    await until("the capture without rules", async () => Object.entries(await all()).some(([path, text]) => /^Inbox\/\d{12}( \d+)?\.md$/.test(path) && /^title: Kept without rules$/m.test(text)));
    same(await page.evaluate(async () => [...await window.pkmSpike.store.readBytes(".frostflake/rules.json")]), [0xff], `${name}: the rules file is as it was`);
    same(errors, [], `${name}: no errors`);
  } catch (error) { await shot("failed").catch(() => undefined); throw error; } finally { await context.close(); }
}

try {
  const results = await Promise.allSettled([
    run({ name: "folder-desktop-light", width: 1440, height: 900 }),
    run({ name: "folder-phone-dark", width: 390, height: 844, dark: true }),
    run({ name: "objects-desktop-dark", width: 1440, height: 900, dark: true, objects: true }),
    run({ name: "objects-phone-light", width: 390, height: 844, objects: true }),
  ]);
  const failed = results.filter(({ status }) => status === "rejected");
  for (const { reason } of failed) console.error(reason);
  if (failed.length) process.exitCode = 1; else console.log(`rules: ${checks} checks passed`);
} finally {
  await browser.close();
  server.close();
}
