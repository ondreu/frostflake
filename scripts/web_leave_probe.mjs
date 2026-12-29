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
const FILES = { "Plan.md": "# Plan\n\nFirst line.\n\n- one\n\n![[missing.png]]\n", "Board.canvas": CANVAS };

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
  page.setDefaultTimeout(10_000);
  return page;
}
const ready = (page) => page.evaluate(async (from) => (await import(from)).readyToLeave(), `/@fs${ui}/leave-safely.ts`);
const text = (page, path) => page.evaluate(async (name) => new TextDecoder().decode(new Uint8Array((await window.pkmSpike.store.read(name)).bytes)), path);

const checks = {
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
