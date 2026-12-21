#!/usr/bin/env node
// Editor input probe: Enter at line start and paste must survive the save
// round-trip unchanged (DOM and stored bytes). Run against a local dist build.
//
//   node scripts/web_editor_input_probe.mjs [--mode explore|check]
//     [--browser chromium|firefox] [--viewport desktop|phone] [--shots DIR]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    mode: { type: "string", default: "check" },
    browser: { type: "string", default: "chromium" },
    viewport: { type: "string", default: "desktop" },
    store: { type: "string", default: "opfs" },
    shots: { type: "string", default: "" },
  },
});
const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); } catch { playwright = require("/opt/data/node_modules/playwright"); }
const browserType = playwright[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);
assert.ok(["explore", "check"].includes(options.mode), `Unknown mode ${options.mode}`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
const encode = (text) => Buffer.from(text, "utf8");
const report = { mode: options.mode, browser: options.browser, viewport: options.viewport, cases: [] };

async function serve() {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".json": "application/json" };
  const server = createServer(async (request, response) => {
    const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
    if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
    createReadStream(path).pipe(response);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { server, url: `http://localhost:${server.address().port}/` };
}

async function newPage(context, url) {
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (error) => page.errors.push(error));
  await page.goto(`${url}?store=${options.store}`);
  await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 20000 });
  return page;
}

async function putExternal(page, path, bytes) {
  await page.evaluate(async ([p, b]) => { await window.pkmSpike.store.put(p, new Uint8Array(b)); }, [path, Array.from(bytes)]);
}
async function bytesOf(page, path) {
  return Buffer.from(await page.evaluate(async (p) => Array.from((await window.pkmSpike.store.read(p)).bytes), path));
}
async function waitForChange(page, path, before, timeout = 8000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const actual = await bytesOf(page, path);
    if (!actual.equals(before)) return actual;
    if (Date.now() >= deadline) return actual;
    await page.waitForTimeout(50);
  }
}

async function openNote(page, path) {
  if (options.viewport === "phone") {
    // Phone shell hides the Files dock until the Explorer tab is active.
    const main = page.getByRole("button", { name: "Main" });
    if (await main.count()) await main.click();
    const explorer = page.getByRole("button", { name: "Explorer" });
    if (await explorer.count()) await explorer.click();
  }
  const files = page.locator('nav[aria-label="Files"]');
  await files.waitFor({ state: "attached", timeout: 15000 });
  const parts = path.split("/");
  const noteButton = files.locator(`button[title="${path}"]`);
  for (let attempt = 0; attempt < 3 && !(await noteButton.count()); attempt += 1) {
    for (let depth = 1; depth < parts.length; depth += 1) {
      const folder = files.locator(`button[title="${parts.slice(0, depth).join("/")}"]`);
      if (await folder.count() && (await folder.getAttribute("aria-expanded")) !== "true") await folder.click();
    }
    await page.waitForTimeout(300);
  }
  if (!(await noteButton.count())) {
    const titles = await files.locator("button[title]").evaluateAll((els) => els.map((e) => e.getAttribute("title")));
    throw new Error(`note ${path} missing from Files nav; titles=${JSON.stringify(titles)}`);
  }
  await noteButton.click();
  await page.waitForFunction((p) => {
    const h = document.querySelector(".note-header[data-path]");
    return h && h.getAttribute("data-path") === p && document.querySelector(".preview .ProseMirror");
  }, path, { timeout: 15000 });
  await page.locator(".preview .unit").first().waitFor({ timeout: 15000 });
}

/** Places a collapsed caret at the start or end of the first unit containing `text`. */
async function caret(page, text, edge) {
  const unit = page.locator(".preview .unit", { hasText: text }).first();
  await unit.click();
  await unit.evaluate((element, [needle, at]) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const i = node.textContent.indexOf(needle);
      if (i < 0) continue;
      const range = document.createRange();
      if (at === "start") { range.setStart(node, i); range.collapse(true); }
      else { range.setEnd(node, i + needle.length); range.collapse(false); }
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      element.closest(".ProseMirror")?.focus();
      return;
    }
    throw new Error(`text ${needle} not found in a text node`);
  }, [text, edge]);
}

async function dom(page) {
  return page.locator(".preview .ProseMirror").evaluate((el) => ({
    text: el.innerText,
    units: Array.from(el.querySelectorAll(".unit")).map((u) => u.innerText),
    sel: (() => {
      const s = window.getSelection();
      if (!s || s.rangeCount === 0) return null;
      const r = s.getRangeAt(0);
      return { text: s.toString(), offset: r.startOffset, node: r.startContainer.textContent?.slice(0, 60) };
    })(),
  }));
}
async function shot(page, name) {
  if (!options.shots) return;
  await mkdir(options.shots, { recursive: true });
  await page.locator(".preview").screenshot({ path: join(options.shots, `${name}.png`) }).catch(async () => {
    await page.screenshot({ path: join(options.shots, `${name}.png`) });
  });
}
function record(name, before, immediate, after, expected) {
  report.cases.push({ name, before, immediate, after, expected });
  if (options.mode === "check") {
    assert.deepEqual(after.units, immediate.units,
      `${name}: the save redrew the editor (before ${JSON.stringify(immediate.units)}, after ${JSON.stringify(after.units)})`);
    assert.equal(after.sel?.node, immediate.sel?.node, `${name}: the caret moved to another node after the save`);
  }
  if (options.mode === "explore") {
    console.log(`\n=== ${name} ===`);
    console.log("before   :", JSON.stringify(before));
    console.log("immediate:", JSON.stringify(immediate));
    console.log("after    :", JSON.stringify(after));
    console.log("expected :", JSON.stringify(expected));
  }
}

async function main() {
  const { server, url } = await serve();
  const browser = await browserType.launch({ headless: true });
  const context = await browser.newContext({
    viewport: options.viewport === "phone" ? { width: 412, height: 915 } : { width: 1440, height: 900 },
  });
  const page = await newPage(context, url);
  const runId = String(Date.now());
  try {
    // Enter at the start of a paragraph, a list item and a heading.
    for (const [label, base, target] of [
      ["enter-paragraph", "Doc line one\n\nDoc line two\n", "Doc line two"],
      ["enter-list", "- item one\n- item two\n", "item two"],
      ["enter-heading", "## Heading one\n## Heading two\n", "Heading two"],
    ]) {
      const path = `Data/${runId}-${label}.md`;
      await putExternal(page, path, encode(base));
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 20000 });
      await openNote(page, path);
      const before = await dom(page);
      await caret(page, target, "start");
      await page.keyboard.press("Enter");
      const immediate = await dom(page);
      await shot(page, `${label}-immediate`);
      assert.ok(immediate.units.length > before.units.length,
        `${label}: Enter did not insert a new empty line (${JSON.stringify(before.units)} -> ${JSON.stringify(immediate.units)})`);
      await page.waitForTimeout(1200);
      const after = await dom(page);
      await shot(page, `${label}-after`);
      record(label, before, immediate, after, { stored: (await bytesOf(page, path)).toString("utf8") });
      if (label === "enter-paragraph" && options.mode === "check") {
        // Typing into the new line must land before the original line, not replace it.
        assert.equal((await bytesOf(page, path)).toString("utf8"), base, "an empty line writes no bytes yet");
        await page.keyboard.type("NEW");
        const deadline = Date.now() + 8000;
        let stored = "";
        while (Date.now() < deadline) {
          stored = (await bytesOf(page, path)).toString("utf8");
          if (stored.includes("NEW")) break;
          await page.waitForTimeout(50);
        }
        assert.equal(stored, "Doc line one\n\nNEW\n\nDoc line two\n", "typed line saved at the right byte");
        assert.deepEqual((await dom(page)).units, ["Doc line one", "NEW", "Doc line two"], "typed line shown before the original");
      }
    }

    // Paste plain single-newline, multi-paragraph and rich HTML.
    for (const [label, base, target, clipboard] of [
      ["paste-single", "Head\n\n", null, { "text/plain": "one\ntwo" }],
      ["paste-paragraphs", "Head\n\n", null, { "text/plain": "one\n\ntwo\n\nthree" }],
      ["paste-html", "Head\n\n", null, { "text/html": "<p>bold line</p><p>second line</p>", "text/plain": "bold line\nsecond line" }],
      ["paste-in-paragraph", "Alpha Beta\n", "Beta", { "text/plain": "one\ntwo" }],
    ]) {
      const path = `Data/${runId}-${label}.md`;
      await putExternal(page, path, encode(base));
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike?.store, null, { timeout: 20000 });
      await openNote(page, path);
      const before = await dom(page);
      if (target) await caret(page, target, "start");
      else await page.locator(".preview .ProseMirror").click();
      await page.evaluate((data) => {
        const dt = new DataTransfer();
        for (const [kind, value] of Object.entries(data)) dt.setData(kind, value);
        const target = document.querySelector(".preview .ProseMirror");
        target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      }, clipboard);
      const immediate = await dom(page);
      await shot(page, `${label}-immediate`);
      await page.waitForTimeout(1200);
      const after = await dom(page);
      await shot(page, `${label}-after`);
      const stored = (await bytesOf(page, path)).toString("utf8");
      record(label, before, immediate, after, { stored });
      if (options.mode === "check") {
        const expectedBytes = {
          "paste-single": "Head\n\none\n\ntwo\n",
          "paste-paragraphs": "Head\n\none\n\ntwo\n\nthree\n",
          "paste-html": "Head\n\nbold line\n\nsecond line\n",
          "paste-in-paragraph": "Alpha one\n\ntwoBeta\n",
        }[label];
        assert.equal(stored, expectedBytes, `${label}: saved bytes differ`);
      }
    }
  } finally {
    const resultDir = join(dirname(fileURLToPath(import.meta.url)), "..", "test-results");
    await mkdir(resultDir, { recursive: true });
    await writeFile(join(resultDir, `editor-input-${options.browser}-${options.viewport}.json`), JSON.stringify(report, null, 2));
    await browser.close();
    server.close();
  }
  if (options.mode === "check") {
    // Assertions are added once the exact expected behaviour is pinned.
    console.log(JSON.stringify(report, null, 2));
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
