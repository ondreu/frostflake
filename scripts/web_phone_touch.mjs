#!/usr/bin/env node
// The phone as a finger and an on-screen keyboard use it: the caret above the
// toolbar and the keyboard, Enter as Android keyboards send it, the toolbar's
// slide, moving a block by holding its handle, the way back, Hearth under the
// status bar, and the phone's settings.
//
// Chromium runs as Chrome for Android (its user agent, touch, and composition
// events over CDP). The on-screen keyboard is only its height, told through a
// stand-in for the visual viewport; the real one is tried in the emulator
// (docs/testing/android-phone-2026-12-23.md).
//
//   node scripts/web_phone_touch.mjs [--dist apps/web/dist] [--shots DIR]
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { choosePhoneHome, openPhoneSettings, openScreen } from "./web_phone.mjs";

const option = (name, fallback) => { const at = process.argv.indexOf(name); return at < 0 ? fallback : process.argv[at + 1]; };
const dist = resolve(option("--dist", "apps/web/dist"));
const shots = option("--shots", "");
const { chromium } = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
if (shots) await mkdir(shots, { recursive: true });
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://x").pathname;
  try {
    const bytes = await readFile(join(dist, path === "/" ? "index.html" : path.replaceAll("..", "")));
    response.writeHead(200, { "content-type": TYPES[extname(path)] ?? (path === "/" ? "text/html" : "application/octet-stream") }).end(bytes);
  } catch { response.writeHead(404).end(); }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=opfs`;

const KEYBOARD = 320;
const UA = "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const long = `# Long\n\n${Array.from({ length: 30 }, (_, index) => `Paragraph ${index + 1}.`).join("\n\n")}\n`;
const FILES = {
  "Enter.md": "# Enter\n\nfirst\n\n- item\n\nlast\n",
  "Long.md": long,
  "Blocks.md": "# Blocks\n\nalpha\n\nbravo\n\ncharlie\n",
  "Plan.md": "# Plan\n\n- [ ] Pack the bag #task\n",
  "Linked.md": "# Linked\n\nGo to [[Blocks]].\n",
};
const browser = await chromium.launch();
const failures = [];

async function phone(run, iphone) {
  const context = await browser.newContext({ viewport: { width: 412, height: 860 }, isMobile: true, hasTouch: true, userAgent: iphone ? IPHONE : UA, deviceScaleFactor: shots ? 2 : 1 });
  await context.addInitScript(() => {
    const real = window.visualViewport;
    let keyboard = 0;
    const fake = new EventTarget();
    for (const name of ["width", "scale", "offsetTop", "offsetLeft", "pageTop", "pageLeft"]) Object.defineProperty(fake, name, { get: () => real[name] });
    Object.defineProperty(fake, "height", { get: () => real.height - keyboard });
    Object.defineProperty(window, "visualViewport", { value: fake });
    window.showKeyboard = (height) => { keyboard = height; fake.dispatchEvent(new Event("resize")); };
  });
  if (iphone) await context.addInitScript(() => { Object.defineProperty(Navigator.prototype, "vendor", { get: () => "Apple Computer, Inc." }); });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
    await page.evaluate(async (files) => {
      for (const [path, text] of Object.entries(files)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text));
    }, FILES);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike?.host?.hearthRead);
    await run(page, await context.newCDPSession(page));
    assert.deepEqual(errors, [], "page errors");
  } finally { await context.close(); }
}

const checks = [];
const check = (name, run, iphone = false) => checks.push(async () => {
  try { await phone(run, iphone); console.log(`ok   ${name}`); }
  catch (error) {
    failures.push(name);
    console.log(`FAIL ${name}: ${String(error.message).split("\n").slice(0, 12).join(" | ")}`);
  }
});
const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
const read = (page, path) => page.evaluate(async (path) => (await window.pkmSpike.host.readNote(path)).source, path);
async function becomes(page, path, wanted, what) {
  let now;
  for (let turn = 0; turn < 60; turn += 1) {
    now = await read(page, path);
    if (now === wanted) return;
    await page.waitForTimeout(50);
  }
  assert.equal(now, wanted, what);
}
async function openNote(page, name) {
  await openScreen(page, "Explorer");
  await page.locator(`nav[aria-label="Files"] button[title="${name}.md"]`).tap();
  await page.locator(`.phone-doc .note-header[data-path="${name}.md"]`).waitFor({ state: "attached" });
}
const text = (page, words) => page.locator(".phone-doc .preview .ProseMirror").getByText(words, { exact: true });
/** Taps the end of a line of the note, so that it is written in. */
async function tapEnd(page, words) {
  const range = await text(page, words).evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    return { x: box.right - 1, y: box.top + box.height / 2 };
  });
  await page.touchscreen.tap(range.x, range.y);
  await page.locator(".phone-tools").waitFor();
  await page.keyboard.press("End");
}
const done = async (page) => { await page.evaluate(() => document.activeElement?.blur()); };

/** The Enter key as each kind of Android keyboard sends it. */
const ENTERS = {
  // Gboard: the word is still being composed when the key comes. CDP cannot
  // end a composition without new text, so the next word is typed with keys.
  "a key over an open composition": async (cdp, word) => {
    for (let end = 1; end <= word.length; end += 1) await cdp.send("Input.imeSetComposition", { text: word.slice(0, end), selectionStart: end, selectionEnd: end });
    await enterKey(cdp);
  },
  // Gboard without suggestions, AnySoftKeyboard: the word is committed first.
  "a key after the word": async (cdp, word) => { await commit(cdp, word); await enterKey(cdp); },
  // SwiftKey and others: no key at all, a line end as text.
  "a line end as text": async (cdp, word) => { await commit(cdp, word); await cdp.send("Input.insertText", { text: "\n" }); },
  // An unidentified key (229) goes before the text.
  "an unidentified key and a line end": async (cdp, word) => {
    await commit(cdp, word);
    await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Unidentified", windowsVirtualKeyCode: 229 });
    await cdp.send("Input.insertText", { text: "\n" });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Unidentified", windowsVirtualKeyCode: 229 });
  },
};
async function commit(cdp, word) {
  for (let end = 1; end <= word.length; end += 1) await cdp.send("Input.imeSetComposition", { text: word.slice(0, end), selectionStart: end, selectionEnd: end });
  await cdp.send("Input.insertText", { text: word });
}
async function enterKey(cdp) {
  const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
  await cdp.send("Input.dispatchKeyEvent", { type: "char", text: "\r", ...key });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
}

for (const [name, enter] of Object.entries(ENTERS)) {
  const write = (page, cdp, word) => name.includes("open composition") ? page.keyboard.type(word) : commit(cdp, word);
  check(`Enter as ${name}`, async (page, cdp) => {
    await openNote(page, "Enter");
    await tapEnd(page, "first");
    await enter(cdp, "word");
    await page.waitForTimeout(200);
    await write(page, cdp, "next");
    await done(page);
    await becomes(page, "Enter.md", "# Enter\n\nfirstword\n\nnext\n\n- item\n\nlast\n", "a paragraph");
    await tapEnd(page, "item");
    await enter(cdp, "one");
    await page.waitForTimeout(200);
    await write(page, cdp, "two");
    await done(page);
    await becomes(page, "Enter.md", "# Enter\n\nfirstword\n\nnext\n\n- itemone\n- two\n\nlast\n", "a list item");
  });
}

// Chromium in Safari's name: only the editor's own way with an iPhone's Enter is checked.
check("Enter on an iPhone is one Enter", async (page, cdp) => {
  await openNote(page, "Enter");
  await tapEnd(page, "first");
  await enterKey(cdp);
  await page.waitForTimeout(400);
  await page.keyboard.type("next");
  await done(page);
  await becomes(page, "Enter.md", "# Enter\n\nfirst\n\nnext\n\n- item\n\nlast\n");
}, true);

check("the caret stays above the toolbar and the keyboard", async (page, cdp) => {
  await openNote(page, "Long");
  await text(page, "Paragraph 1.").waitFor();
  const target = await page.locator(".phone-doc .preview .unit").evaluateAll((nodes) => {
    const seen = nodes.map((node) => ({ words: /Paragraph \d+\./.exec(node.textContent)?.[0], bottom: node.getBoundingClientRect().bottom })).filter(({ words, bottom }) => words && bottom < window.innerHeight - 90);
    return seen[seen.length - 1].words;
  });
  await tapEnd(page, target);
  await page.evaluate((height) => window.showKeyboard(height), KEYBOARD);
  const seen = async (what) => {
    let state;
    for (let turn = 0; turn < 30; turn += 1) {
      state = await page.evaluate((keyboard) => {
        const range = getSelection().getRangeAt(0);
        const box = range.getClientRects()[0] ?? (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement).getBoundingClientRect();
        return { caret: box.bottom, top: box.top, tools: document.querySelector(".phone-tools").getBoundingClientRect(), edge: window.innerHeight - keyboard };
      }, KEYBOARD);
      if (state.caret <= state.tools.top && state.top > 0 && Math.abs(state.tools.bottom - state.edge) < 1) return;
      await page.waitForTimeout(50);
    }
    assert.fail(`${what}: caret at ${state.caret}, toolbar from ${state.tools.top} to ${state.tools.bottom}, keyboard from ${state.edge}`);
  };
  await seen("after the tap");
  await shot(page, "caret");
  for (let line = 0; line < 6; line += 1) { await commit(cdp, "more"); await enterKey(cdp); await page.waitForTimeout(60); }
  await commit(cdp, "end");
  await seen("after six new lines");
  await page.locator(".phone-tools .tool-handle").tap();
  await seen("with the taller toolbar");
});

check("the toolbar slides up", async (page) => {
  await openNote(page, "Enter");
  // Samples every frame from the tap on; the keyboard follows a moment later, as on a phone.
  await page.evaluate((height) => {
    window.tops = [];
    let asked = false;
    const look = () => {
      const tools = document.querySelector(".phone-tools");
      if (tools) window.tops.push(tools.getBoundingClientRect().top);
      if (tools && !asked) { asked = true; setTimeout(() => window.showKeyboard(height), 60); }
      requestAnimationFrame(look);
    };
    look();
  }, KEYBOARD);
  const box = await text(page, "first").boundingBox();
  await page.touchscreen.tap(box.x + 10, box.y + box.height / 2);
  await page.locator(".phone-tools").waitFor();
  await page.waitForTimeout(900);
  const tops = await page.evaluate(() => window.tops);
  const last = tops[tops.length - 1], height = 860 - KEYBOARD - last;
  assert.ok(tops[0] > 860 - height + 1, `it starts under the edge, not at ${tops[0]}`);
  const steps = new Set(tops.map(Math.round)).size;
  assert.ok(steps >= 6, `it moves in ${steps} steps`);
  for (let at = 1; at < tops.length; at += 1) assert.ok(tops[at] <= tops[at - 1] + 1, `it goes back down from ${tops[at - 1]} to ${tops[at]}`);
});

const finger = (cdp, type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
const gripOf = async (page, words) => {
  const grip = page.locator(".phone-doc .unit", { hasText: words }).last().locator(".block-grip");
  const box = await grip.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const MOVED = "# Blocks\n\nbravo\n\ncharlie\n\nalpha\n";
check("holding a block's handle picks it up and moves it", async (page, cdp) => {
  await openNote(page, "Blocks");
  const from = await gripOf(page, "alpha");
  const below = await text(page, "charlie").boundingBox();
  await finger(cdp, "touchStart", from.x, from.y);
  await page.waitForTimeout(500);
  assert.equal(await page.locator(".block-ghost").count(), 1, "the block is lifted");
  for (let step = 1; step <= 8; step += 1) await finger(cdp, "touchMove", from.x, from.y + (below.y + below.height + 6 - from.y) * step / 8);
  await page.locator(".block-drop-indicator").waitFor();
  await page.waitForTimeout(200);
  const [copy, line] = await Promise.all([page.locator(".block-ghost").boundingBox(), page.locator(".block-drop-indicator").boundingBox()]);
  assert.ok(copy.y + copy.height <= line.y, "the copy does not cover the line where the block will land");
  await shot(page, "block-held");
  await finger(cdp, "touchEnd");
  await becomes(page, "Blocks.md", MOVED, "the block lands below the last one");
  assert.equal(await page.locator(".block-ghost, .block-lifted").count(), 0, "nothing stays lifted");
  assert.equal(await page.locator(".block-menu").count(), 0, "letting go is no tap");
});
check("a tap on the handle opens its menu, a swipe over it moves nothing", async (page, cdp) => {
  await openNote(page, "Blocks");
  const from = await gripOf(page, "alpha");
  await finger(cdp, "touchStart", from.x, from.y);
  for (let step = 1; step <= 6; step += 1) await finger(cdp, "touchMove", from.x, from.y + step * 20);
  await page.waitForTimeout(400);
  assert.equal(await page.locator(".block-ghost").count(), 0, "a swipe lifts nothing");
  await finger(cdp, "touchEnd");
  await page.touchscreen.tap(from.x, from.y);
  await page.locator(".block-menu").waitFor();
  assert.equal(await read(page, "Blocks.md"), FILES["Blocks.md"]);
});

check("a finger makes an empty line with + and takes the last block lower", async (page, cdp) => {
  await openNote(page, "Blocks");
  const alpha = await gripOf(page, "alpha");
  await page.touchscreen.tap(alpha.x, alpha.y);
  const add = page.locator(".block-menu").getByRole("menuitem", { name: "Add an empty line below" });
  await add.waitFor();
  await shot(page, "block-menu");
  await add.tap();
  const spaced = FILES["Blocks.md"].replace("alpha\n", "alpha\n\n");
  await becomes(page, "Blocks.md", spaced, "an empty line under alpha");
  const from = await gripOf(page, "charlie");
  await finger(cdp, "touchStart", from.x, from.y);
  await page.waitForTimeout(500);
  for (let step = 1; step <= 8; step += 1) await finger(cdp, "touchMove", from.x, from.y + step * 8);
  await page.locator(".block-drop-indicator").waitFor();
  await shot(page, "last-lower");
  await finger(cdp, "touchEnd");
  await becomes(page, "Blocks.md", spaced.replace("\ncharlie", "\n\ncharlie"), "charlie has an empty line above it");
});

check("Back goes the way it came, then Home, then out", async (page) => {
  await openNote(page, "Linked");
  await page.locator(".phone-doc .preview .wikilink").tap();
  await page.locator('.phone-doc .note-header[data-path="Blocks.md"]').waitFor({ state: "attached" });
  await page.goBack();
  await page.locator('.phone-doc .note-header[data-path="Linked.md"]').waitFor({ state: "attached" });
  await page.goBack();
  const tab = (name) => page.locator('.phone-dock button[aria-current="page"]', { hasText: name }).waitFor();
  await tab("Explorer");
  await page.locator(".phone-dock").getByRole("button", { name: /^Tasks/ }).tap();
  await tab("Tasks");
  await page.locator(".phone-dock").getByRole("button", { name: /^Daily/ }).tap();
  await tab("Daily");
  for (const name of ["Tasks", "Explorer", "Home"]) { await page.goBack(); await tab(name); }
  await page.goBack();
  assert.ok(!page.url().startsWith("http://127.0.0.1") || await page.evaluate(() => !document.querySelector(".phone-shell")), `one more Back leaves, not ${page.url()}`);
});

check("Back returns to the tab a note was opened from, in one step", async (page) => {
  await openNote(page, "Linked");
  await openScreen(page, "Tasks");
  const task = page.locator(".phone-tab .trow", { hasText: "Pack the bag" });
  await task.locator(".ttl").tap();
  await page.getByRole("button", { name: "Open in Plan" }).tap();
  await page.locator('.phone-doc .note-header[data-path="Plan.md"]').waitFor({ state: "attached" });
  await page.waitForTimeout(300);
  await page.goBack();
  await page.locator('.phone-dock button[aria-current="page"]', { hasText: "Tasks" }).waitFor();
});

check("Hearth keeps clear of the status bar", async (page) => {
  await choosePhoneHome(page, "Hearth");
  const BAR = 48;
  await page.evaluate((bar) => document.documentElement.style.setProperty("--safe-top", `${bar}px`), BAR);
  const tops = await page.locator(".hearth-header :is(img, svg, .hearth-mark, h1, button, summary)").evaluateAll((nodes) => nodes.filter((node) => node.getClientRects().length)
    .map((node) => ({ what: node.getAttribute("aria-label") ?? node.className?.baseVal ?? (node.className || node.tagName), top: node.getBoundingClientRect().top })));
  assert.ok(tops.length >= 2, "the header has its name and its settings");
  await shot(page, "hearth");
  assert.deepEqual(tops.filter(({ top }) => top < BAR), []);
});

check("the phone's settings have no line width", async (page) => {
  await openPhoneSettings(page);
  const settings = page.locator("dialog.phone-settings");
  await settings.getByRole("button", { name: /^Editor/ }).tap();
  await settings.getByText("Text size", { exact: true }).first().waitFor();
  await shot(page, "settings-editor");
  assert.equal(await settings.getByText("Line width", { exact: true }).count(), 0, "not on the Editor page");
  await settings.getByRole("button", { name: "Back to settings sections" }).tap();
  await settings.locator(".set-search input").fill("line width");
  await page.waitForTimeout(150);
  assert.equal(await settings.getByText("Line width", { exact: true }).count(), 0, "not in the search");
});

// Each check has its own browser context, so three can run side by side.
const queue = [...checks];
await Promise.all(Array.from({ length: 3 }, async () => { for (let next = queue.shift(); next; next = queue.shift()) await next(); }));
await browser.close();
server.close();
if (failures.length) { console.error(`${failures.length} of ${checks.length} failed`); process.exit(1); }
console.log(`web_phone_touch: ${checks.length} checks passed`);
