#!/usr/bin/env node
// Before a restart for a new version everything typed is saved, or the restart
// is refused: in a real editor, for the places that no save had thought of.
//
//   node scripts/web_leave_probe.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("../apps/web", import.meta.url)), ui = fileURLToPath(new URL("../packages/ui/src", import.meta.url));
const require = createRequire(`${web}/package.json`);
const { chromium } = require("playwright"), { createServer } = require("vite");
const server = await createServer({ root: web, configFile: `${web}/vite.config.ts`, server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const browser = await chromium.launch();

const CANVAS = JSON.stringify({ nodes: [{ id: "a", type: "text", text: "Card", x: 0, y: 0, width: 260, height: 120 }], edges: [] });
const TASK = "- [ ] Water the plants #task\n";
const EDGES = JSON.stringify({ nodes: [{ id: "a", type: "text", text: "A", x: 0, y: 0, width: 160, height: 80 }, { id: "b", type: "text", text: "B", x: 420, y: 0, width: 160, height: 80 }],
  edges: [{ id: "e", fromNode: "a", toNode: "b", fromSide: "right", toSide: "left", label: "to" }] });
const FILES = { "Trip.md": "---\nplace: Lake\n---\n# Trip\n", "Jobs.md": `# Jobs\n\n${TASK}`, "Edges.canvas": EDGES, "List.base": "views:\n  - type: table\n    name: All\n    order: [file.name, note.place]\n", "Plan.md": "# Plan\n\nFirst line.\n\n- one\n\n![[missing.png]]\n", "Board.canvas": CANVAS };

async function open(path) {
  const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
  const url = `http://127.0.0.1:${server.httpServer.address().port}/?store=opfs`;
  await page.goto(url);
  await page.waitForFunction(() => window.pkmSpike);
  await page.evaluate(async (files) => { for (const [name, text] of Object.entries(files)) await window.pkmSpike.store.put(name, new TextEncoder().encode(text)); }, FILES);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await page.evaluate(async (from) => (await import(from)).watchTyping(document), `/@fs${ui}/leave-safely.ts`);
  await page.getByRole("button", { name: "Settings", exact: true }).waitFor();
  await page.keyboard.press("Control+k");
  await page.locator("dialog.switcher input").first().fill(path);
  await page.waitForTimeout(700);
  await page.keyboard.press("Enter");
  page.setDefaultTimeout(30_000);
  return page;
}
const ready = (page) => page.evaluate(async (from) => (await import(from)).readyToLeave(), `/@fs${ui}/leave-safely.ts`);
const text = (page, path) => page.evaluate(async (name) => new TextDecoder().decode(new Uint8Array((await window.pkmSpike.store.read(name)).bytes)), path);

/** No file takes a change any more, as on a full disk. */
const block = (page, on) => page.evaluate((on) => {
  const { store } = window.pkmSpike;
  for (const name of ["edit", "writeIf", "put"]) {
    if (on) store[name] = async () => { throw new Error("The disk is full."); };
    else delete store[name];
  }
}, on);
/** What was typed stays when the file refuses it, holds the restart, and is saved by the next try. */
async function refusedOnce(page, typed, path, retry, look) {
  await page.waitForFunction(() => document.querySelector("[data-unsaved]"));
  assert.ok(await look(), `${typed} is still there`);
  assert.match(await ready(page) ?? "", /not sent or saved yet|not saved yet/);
  assert.doesNotMatch(await text(page, path), new RegExp(typed));
  await block(page, false);
  await retry();
  await page.waitForFunction(() => !document.querySelector("[data-unsaved]"));
  assert.equal(await ready(page), null);
  assert.match(await text(page, path), new RegExp(typed));
}

const checks = {
  async "a property the file refuses"() {
    const page = await open("Trip.md");
    if (!await page.locator(".prop-input[aria-label=place]").isVisible()) await page.getByText(/^Properties/).first().click();
    const field = page.locator(".prop-input[aria-label=place]");
    await block(page, true);
    await field.fill("Forest");
    await field.press("Enter");
    await refusedOnce(page, "Forest", "Trip.md", () => field.press("Enter"), async () => await field.inputValue() === "Forest");
  },
  async "a cell of a base the file refuses"() {
    const page = await open("List.base");
    const cell = page.locator(".base-view").getByText("Lake", { exact: true });
    await cell.click();
    const field = page.locator("dialog[open] input[aria-label=place]");
    if (!await field.isVisible().catch(() => false)) await cell.dblclick();
    await block(page, true);
    await field.fill("Forest");
    await field.press("Enter");
    await refusedOnce(page, "Forest", "Trip.md", async () => { await page.mouse.click(5, 5); }, async () => await field.inputValue() === "Forest");
  },
  async "the label of a line the file refuses"() {
    const page = await open("Edges.canvas");
    const line = page.locator(".canvas-edge-line").first();
    await line.waitFor({ state: "attached" });
    await page.waitForFunction(() => !document.querySelector("[data-moving]"));
    // Beside the label, on the line itself.
    const box = await line.evaluate((path) => { const { left, top, width, height } = path.getBoundingClientRect(); return { x: left + width / 4, y: top + height / 2 }; });
    await page.mouse.click(box.x, box.y);
    const field = page.locator(".canvas-label-field");
    await block(page, true);
    await field.fill("Forest");
    await field.press("Enter");
    await refusedOnce(page, "Forest", "Edges.canvas", async () => { await field.focus(); await field.press("Enter"); }, async () => await field.inputValue() === "Forest");
  },
  async "the name of a task the file refuses"() {
    const page = await open("Jobs.md");
    await page.locator(".task-panel div.task-title").click();
    const field = page.locator("input.task-title");
    await block(page, true);
    await field.fill("Forest walk");
    await field.press("Enter");
    await refusedOnce(page, "Forest walk", "Jobs.md", async () => { await field.focus(); await field.press("Enter"); }, async () => await field.inputValue() === "Forest walk");
  },
  async "a card of a canvas"() {
    const page = await open("Board.canvas");
    await page.locator(".canvas-node").first().dblclick();
    const editor = page.locator(".canvas-node .ProseMirror");
    await editor.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" and its last words");
    assert.equal(await ready(page), null);
    assert.match(await text(page, "Board.canvas"), /last words/);
  },
  async "a field that nothing saves"() {
    const page = await open("Plan.md");
    await page.locator(".preview .ProseMirror").waitFor();
    await page.evaluate(() => { const field = document.createElement("textarea"); field.id = "loose"; document.body.append(field); });
    await page.locator("#loose").pressSequentially("A comment");
    assert.match(await ready(page) ?? "", /not sent or saved yet/);
    await page.locator("#loose").fill("");
    assert.equal(await ready(page), null);
  },
  async "the source of a note"() {
    const page = await open("Plan.md");
    await page.locator(".preview .ProseMirror").waitFor();
    await page.locator(".editor-options summary").click();
    await page.locator("[aria-label='View'] button", { hasText: "Source" }).click();
    const field = page.locator("textarea.source-input:not([readonly])");
    await field.waitFor({ timeout: 10_000 });
    await field.press("Control+End");
    await field.pressSequentially("From the source");
    assert.equal(await ready(page), null);
    assert.match(await text(page, "Plan.md"), /From the source/);
  },
  async "the source of one block"() {
    const page = await open("Plan.md");
    await page.locator(".file-row.att-missing").getByRole("button", { name: "Edit link" }).click();
    await page.locator(".block-source textarea").fill("![[found.png]] and words");
    assert.equal(await ready(page), null);
    assert.match(await text(page, "Plan.md"), /found\.png\]\] and words/);
    assert.equal(await page.locator(".block-source").count(), 0);
  },
  async "a source that cannot be written"() {
    const page = await open("Plan.md");
    await page.locator(".preview .ProseMirror").waitFor();
    await page.locator(".editor-options summary").click();
    await page.locator("[aria-label='View'] button", { hasText: "Source" }).click();
    const field = page.locator("textarea.source-input:not([readonly])");
    await field.waitFor({ timeout: 10_000 });
    // Half a character, which no file can hold.
    await field.evaluate((area) => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(area, `${area.value}\ud83d`); area.dispatchEvent(new Event("input", { bubbles: true })); });
    assert.match(await ready(page) ?? "", /not saved yet/);
  },
  async "a shortcut while the app restarts"() {
    const page = await open("Plan.md");
    await page.locator(".preview .ProseMirror").click();
    const heard = await page.evaluate(async (from) => {
      const { startUpdate } = await import(from);
      let count = 0;
      window.addEventListener("keydown", () => { count += 1; });
      const press = () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true, cancelable: true }));
      let during;
      await startUpdate({ view: () => ({ trouble: null }), restart: async () => { press(); during = count; } });
      press();
      return [during, count];
    }, `/@fs${ui}/app-update.ts`);
    assert.deepEqual(heard, [0, 1], "nothing during the restart, and as before when it did not happen");
  },
};
let failed = 0;
await Promise.all(Object.entries(checks).map(async ([name, check]) => {
  try { await check(); console.log(`ok   ${name}`); } catch (error) { failed += 1; console.log(`FAIL ${name}: ${error.message}`); }
}));
await browser.close();
await server.close();
process.exit(failed ? 1 : 0);
