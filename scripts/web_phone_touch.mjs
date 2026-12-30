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
//   node scripts/web_phone_touch.mjs [--dist apps/web/dist] [--shots DIR] [--only WORDS] [--dark]
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { choosePhoneHome, openPhoneSettings, openScreen } from "./web_phone.mjs";

const option = (name, fallback) => { const at = process.argv.indexOf(name); return at < 0 ? fallback : process.argv[at + 1]; };
const dist = resolve(option("--dist", "apps/web/dist"));
const shots = option("--shots", "");
const only = option("--only", "");
const dark = process.argv.includes("--dark");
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
  "Lists.md": "# Lists\n\n- plain words\n- [[Blocks]] first\n- `code` first\n- **bold** first\n- a tag #tag here\n- see [[Blocks]] here\n- $\\frac{a}{b}$ tall\n- <mark>x</mark> $a^2$ sum\n- words that go on for so long that the item needs a second line on a phone\n  - deeper [[Blocks]]\n\n1. one\n2. [[Blocks]] two\n3. `three`\n\n- [ ] box plain\n- [ ] box [[Blocks]]\n",
};
const browser = await chromium.launch();
const failures = [];

async function phone(run, iphone) {
  const context = await browser.newContext({ viewport: { width: 412, height: 860 }, isMobile: true, hasTouch: true, userAgent: iphone ? IPHONE : UA, deviceScaleFactor: shots ? 2 : 1, colorScheme: dark ? "dark" : "light" });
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
  page.setDefaultTimeout(30_000);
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
const check = (name, run, iphone = false) => name.includes(only) && checks.push(async () => {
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

/** The place of the last `words` in the note being written, and what covers its foot. */
const written = (page, words) => page.evaluate(([words, keyboard]) => {
  const page = document.querySelector(".ProseMirror:focus") ?? document.querySelector(".ProseMirror");
  const walk = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
  let box = null;
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const at = node.data.lastIndexOf(words);
    if (at < 0) continue;
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + words.length);
    box = range.getBoundingClientRect();
  }
  const tools = document.querySelector(".phone-tools")?.getBoundingClientRect();
  return { top: box?.top, bottom: box?.bottom, tools: tools?.top ?? innerHeight - keyboard };
}, [words, KEYBOARD]);
async function inSight(page, words, what) {
  let state;
  for (let turn = 0; turn < 24; turn += 1) {
    // The page follows the caret as it is drawn, and a busy machine draws nothing for a while.
    const drawn = await page.evaluate(() => { const from = performance.now(); return new Promise((done) => requestAnimationFrame(() => done(performance.now() - from))); });
    if (drawn > 400) console.log(`     no frame for ${Math.round(drawn)} ms`);
    state = await written(page, words);
    if (state.top > 0 && state.bottom <= state.tools) { await page.waitForTimeout(60); state = await written(page, words); if (state.bottom <= state.tools) return; }
    await page.waitForTimeout(50);
  }
  const place = await page.evaluate(() => {
    const field = document.activeElement;
    const boxes = [];
    for (let box = field; box; box = box.parentElement) {
      const { top, bottom } = box.getBoundingClientRect();
      boxes.push(`${box.className || box.tagName} ${Math.round(top)}-${Math.round(bottom)} scrolled ${Math.round(box.scrollTop)} of ${box.scrollHeight - box.clientHeight}`);
    }
    return boxes.join("; ");
  });
  assert.fail(`${what}: "${words}" ends at ${state.bottom}, the toolbar starts at ${state.tools}. ${place}`);
}

check("low in a daily note the caret stays in sight", async (page, cdp) => {
  await openScreen(page, "Daily");
  const field = page.locator(".phone-tab .ProseMirror").first();
  await field.waitFor();
  await field.tap();
  await page.locator(".phone-tools").waitFor();
  await page.evaluate((height) => window.showKeyboard(height), KEYBOARD);
  for (let line = 1; line <= 24; line += 1) {
    await page.keyboard.type(`row ${line}.`);
    if (line % 6 === 0) await inSight(page, `row ${line}.`, "in the daily note");
    await enterKey(cdp);
  }
  await page.keyboard.type("last");
  await inSight(page, "last", "at the end");
  await shot(page, "caret-daily");
});

check("what grows above a daily note does not push the caret out of sight", async (page, cdp) => {
  await openScreen(page, "Daily");
  const field = page.locator(".phone-tab .ProseMirror").first();
  await field.waitFor();
  await field.tap();
  await page.locator(".phone-tools").waitFor();
  await page.evaluate((height) => window.showKeyboard(height), KEYBOARD);
  for (let line = 1; line <= 3; line += 1) { await page.keyboard.type(`row ${line}.`); if (line < 3) await enterKey(cdp); }
  await inSight(page, "row 3.", "before");
  await page.waitForTimeout(600);
  // The head of the day fills in late on a slow phone. The browser itself makes up for it only once the page is scrolled.
  await page.evaluate(() => {
    let part = document.querySelector(".ProseMirror:focus");
    while (!/auto|scroll/.test(getComputedStyle(part.parentElement).overflowY)) part = part.parentElement;
    const above = part.previousElementSibling ?? part.firstElementChild;
    above.style.paddingBottom = "140px";
  });
  await inSight(page, "row 3.", "after the head grew");
});

check("a paste low in a note keeps the caret in sight", async (page) => {
  await openNote(page, "Long");
  await text(page, "Paragraph 9.").waitFor();
  await tapEnd(page, "Paragraph 9.");
  await page.evaluate((height) => window.showKeyboard(height), KEYBOARD);
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("text/plain", `\n\n${Array.from({ length: 25 }, (_, index) => `Pasted ${index + 1}.`).join("\n\n")}`);
    document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await inSight(page, "Pasted 25.", "after the paste");
});

check("a picture that loads above the caret does not push it out of sight", async (page) => {
  await openNote(page, "Long");
  await text(page, "Paragraph 5.").waitFor();
  await tapEnd(page, "Paragraph 5.");
  await page.evaluate((height) => window.showKeyboard(height), KEYBOARD);
  await inSight(page, "Paragraph 5.", "before");
  await page.evaluate(() => { document.querySelector(".ProseMirror h1").style.paddingBottom = "300px"; });
  await inSight(page, "Paragraph 5.", "after the note grew above it");
});

check("a slide to the caret that something stops halfway still gets there, and a finger's scroll stays", async (page, cdp) => {
  await openNote(page, "Long");
  await text(page, "Paragraph 14.").waitFor();
  await tapEnd(page, "Paragraph 14.");
  await page.waitForTimeout(500);
  // Always from the same place: where the keyboard will cover the line.
  const { bottom: at } = await written(page, "Paragraph 14.");
  await page.locator(".phone-doc .doc-scroll").evaluate((node, by) => { node.scrollTop += by; }, at - 600);
  await page.evaluate((height) => {
    window.showKeyboard(height);
    const box = document.querySelector(".phone-doc .doc-scroll"), from = box.scrollTop;
    const stop = () => { if (box.scrollTop > from + 4) box.scrollTop = box.scrollTop; else requestAnimationFrame(stop); };
    stop();
  }, KEYBOARD);
  await inSight(page, "Paragraph 14.", "after the stop");
  await finger(cdp, "touchStart", 200, 300);
  for (let step = 1; step <= 10; step += 1) { await finger(cdp, "touchMove", 200, 300 + step * 15); await page.waitForTimeout(16); }
  await finger(cdp, "touchEnd");
  await page.waitForTimeout(700);
  const { bottom, tools } = await written(page, "Paragraph 14.");
  assert.ok(bottom > tools, "the note stays where the finger put it");
  await page.keyboard.type("x");
  await inSight(page, "Paragraph 14.x", "writing goes back to the caret");
});

check("a new line inside a long block is in sight", async (page) => {
  await openNote(page, "Long");
  await text(page, "Paragraph 9.").waitFor();
  await tapEnd(page, "Paragraph 9.");
  await page.evaluate((height) => window.showKeyboard(height), KEYBOARD);
  for (let line = 0; line < 30; line += 1) { await page.keyboard.type("more"); await page.keyboard.press("Shift+Enter"); }
  // Nothing is typed on the new line yet: the line above it must leave room for it.
  await page.waitForTimeout(300);
  const { bottom, tools } = await written(page, "more");
  assert.ok(bottom + 20 <= tools, `the line before the caret ends at ${bottom}, the toolbar starts at ${tools}`);
});

check("the keyboard opening and growing under the last line keeps it in sight", async (page) => {
  await openNote(page, "Long");
  await text(page, "Paragraph 30.").waitFor();
  await page.locator(".phone-doc .doc-scroll").evaluate((node) => { node.scrollTop = node.scrollHeight; });
  await page.waitForTimeout(100);
  await tapEnd(page, "Paragraph 30.");
  for (const height of [KEYBOARD - 60, KEYBOARD, KEYBOARD + 40]) {
    await page.evaluate((height) => window.showKeyboard(height), height);
    await inSight(page, "Paragraph 30.", `with a keyboard of ${height}`);
  }
});

check("writing low in Source stays in sight", async (page, cdp) => {
  await openNote(page, "Long");
  await page.locator(".phone-bar").getByRole("button", { name: "More" }).tap();
  await page.getByRole("menuitemradio", { name: "Source" }).tap();
  const field = page.locator("textarea[data-markdown-source]");
  await field.waitFor();
  await field.evaluate((node) => { node.focus(); node.setSelectionRange(node.value.length, node.value.length); });
  await page.evaluate((height) => window.showKeyboard(height), KEYBOARD);
  for (let line = 0; line < 8; line += 1) { await page.keyboard.type("low"); await enterKey(cdp); }
  await page.keyboard.type("lowest");
  await page.waitForTimeout(400);
  await shot(page, "caret-source");
  const place = await page.evaluate(() => {
    const layer = document.querySelector(".source-layer");
    const walk = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    let box;
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const at = node.data.lastIndexOf("lowest");
      if (at < 0) continue;
      const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + 6); box = range.getBoundingClientRect();
    }
    return { bottom: box?.bottom, top: box?.top, tools: document.querySelector(".phone-tools").getBoundingClientRect().top };
  });
  assert.ok(place.top > 0 && place.bottom <= place.tools, JSON.stringify(place));
});

check("bullets, numbers and boxes stand on the first line of their text", async (page) => {
  await openNote(page, "Lists");
  await text(page, "plain words").waitFor();
  await page.waitForTimeout(500);
  await shot(page, "lists");
  // The baseline of the mark and of the first letters: an empty inline box stands on it.
  const rows = await page.locator(".phone-doc .preview .u-item").evaluateAll((items) => items.map((item) => {
    const base = (into) => { const foot = document.createElement("span"); foot.style.cssText = "display:inline-block;width:0;height:0"; into.prepend(foot); const { bottom } = foot.getBoundingClientRect(); foot.remove(); return bottom; };
    const words = item.querySelector(".u-text"), mark = item.querySelector(".u-marker"), box = item.querySelector("input[type=checkbox]");
    const range = document.createRange(); range.selectNodeContents(words);
    const letters = base(words);
    const middle = box && box.getBoundingClientRect().top + box.offsetHeight / 2;
    return { words: words.textContent.slice(0, 20), off: mark ? base(mark) - letters : middle - (letters - 5.5) };
  }));
  assert.ok(rows.length >= 12, `${rows.length} items`);
  assert.deepEqual(rows.filter(({ off }) => Math.abs(off) > 1.5), []);
});

const pin = (page, path) => page.evaluate((path) => window.pkmSpike.host.pin(path), path);
check("a pinned note opens every time", async (page) => {
  await pin(page, "Plan.md");
  await page.reload();
  for (let turn = 1; turn <= 3; turn += 1) {
    await page.locator('.pin-row button[title="Plan.md"]').tap();
    await page.locator('.phone-doc .note-header[data-path="Plan.md"]').waitFor({ state: "attached" }).catch(() => assert.fail(`tap ${turn} opened nothing`));
    await page.waitForTimeout(250);
    await page.goBack();
    await page.locator('.phone-dock button[aria-current="page"]', { hasText: "Home" }).waitFor();
  }
});

const shownNote = (page, path) => page.locator(`.phone-doc .note-header[data-path="${path}"]`).waitFor({ state: "attached" });
check("several notes stay open, one tap apart", async (page) => {
  const sheet = page.locator(".tabs-sheet");
  const tabs = () => page.getByRole("button", { name: /^Open notes: / });
  await openNote(page, "Plan");
  await tabs().tap();
  await shot(page, "tabs-one");
  await sheet.getByRole("button", { name: "Open another note" }).tap();
  await page.locator(".phone-find-field input").fill("Blocks");
  await page.locator(".mobile-search-hit", { hasText: "Blocks" }).first().tap();
  await shownNote(page, "Blocks.md");
  await page.waitForTimeout(300);
  await shot(page, "tabs-bar");
  await page.getByRole("button", { name: "Open notes: 2" }).tap();
  assert.deepEqual(await sheet.locator(".tab-choose > span").allTextContents(), ["Plan", "Blocks"]);
  assert.equal(await sheet.locator('.tab-choose[aria-current="true"]').textContent(), "Blocks");
  await shot(page, "tabs-two");
  await sheet.locator(".tab-choose", { hasText: "Plan" }).tap();
  await shownNote(page, "Plan.md");
  await page.waitForTimeout(300);
  // Back retraces the switch.
  await page.goBack();
  await shownNote(page, "Blocks.md");
  await page.waitForTimeout(300);
  await tabs().tap();
  await sheet.locator(".tab-choose", { hasText: "Plan" }).tap();
  await shownNote(page, "Plan.md");
  await page.waitForTimeout(300);
  // Closing the open one shows the other, and Back does not get stuck on it.
  await tabs().tap();
  await sheet.getByRole("button", { name: "Close Plan" }).tap();
  await shownNote(page, "Blocks.md");
  await page.getByRole("button", { name: "Open notes: 1" }).waitFor({ state: "attached" });
  assert.equal(await sheet.count(), 1, "the sheet stays for the next one");
  await page.waitForTimeout(300);
  await sheet.getByRole("button", { name: "Close Blocks" }).tap();
  await page.locator('.phone-dock button[aria-current="page"]', { hasText: "Home" }).waitFor();
  assert.equal(await tabs().count(), 0, "nothing is open");
});

check("a bin closes all open notes at once, from four of them", async (page) => {
  const sheet = page.locator(".tabs-sheet"), bin = sheet.getByRole("button", { name: "Close all tabs" });
  await openNote(page, "Plan");
  for (const [at, name] of ["Blocks", "Linked", "Enter"].entries()) {
    await page.getByRole("button", { name: /^Open notes: / }).tap();
    assert.equal(await bin.count(), 0, `none with ${at + 1}`);
    await sheet.getByRole("button", { name: "Open another note" }).tap();
    await page.locator(".phone-find-field input").fill(name);
    await page.locator(".mobile-search-hit", { hasText: name }).first().tap();
    await shownNote(page, `${name}.md`);
    await page.waitForTimeout(300);
  }
  await page.getByRole("button", { name: "Open notes: 4" }).tap();
  await bin.waitFor();
  await page.waitForTimeout(300);
  await shot(page, "tabs-bin");
  await bin.tap();
  await page.waitForTimeout(260);
  await shot(page, "tabs-bin-falling");
  await sheet.waitFor({ state: "detached" });
  await page.locator('.phone-dock button[aria-current="page"]', { hasText: "Home" }).waitFor();
  assert.equal(await page.getByRole("button", { name: /^Open notes: / }).count(), 0, "nothing is open");
});

check("open notes are kept for the next start, and Home leads to them", async (page) => {
  await openNote(page, "Plan");
  await page.waitForTimeout(200);
  await page.reload();
  await page.getByRole("button", { name: "Open notes: 1" }).tap();
  await shot(page, "tabs-home");
  await page.locator(".tabs-sheet .tab-choose", { hasText: "Plan" }).tap();
  await shownNote(page, "Plan.md");
  await page.waitForTimeout(300);
  await page.goBack();
  await page.locator('.phone-dock button[aria-current="page"]', { hasText: "Home" }).waitFor();
});

check("the block handle has room for a finger and leaves the text alone", async (page) => {
  for (const name of ["Blocks", "Lists"]) {
    await openNote(page, name);
    await page.waitForTimeout(400);
    const room = () => page.locator(".phone-doc .preview .block-grip").evaluateAll((grips) => grips.slice(0, 8).map((grip) => {
      const unit = grip.closest(".unit"), box = grip.getBoundingClientRect(), y = box.top + box.height / 2;
      const words = unit.querySelector("p, h1, .u-marker, input")?.getBoundingClientRect().left;
      const hit = (x, y) => document.elementFromPoint(x, y)?.closest(".block-grip") === grip;
      let left = box.left + 4, right = left, top = y, bottom = y;
      while (left > 0 && hit(left - 1, y)) left -= 1;
      while (hit(right + 1, y)) right += 1;
      while (hit(box.left + 4, top - 1)) top -= 1;
      while (hit(box.left + 4, bottom + 1)) bottom += 1;
      return { what: unit.dataset.unit, box: !!unit.querySelector(":scope > .u-item > input"), left, wide: right - left, high: bottom - top, over: right - words, above: y - top, below: bottom - y, line: unit.getBoundingClientRect().height, icon: grip.querySelector("svg").getBoundingClientRect().width };
    }));
    const quiet = await room();
    for (const each of quiet) {
      assert.ok(each.wide >= (each.box ? 28 : 34) && each.left <= 1, `from the edge of the screen: ${JSON.stringify(each)}`);
      assert.equal(each.icon, 16, "it looks no larger");
      assert.ok(each.high >= Math.min(40, each.line - 2), `high: ${JSON.stringify(each)}`);
      assert.ok(Math.abs(each.above - each.below) <= 8 || each.high >= 40, `around the handle: ${JSON.stringify(each)}`);
      assert.ok(each.over <= (each.box ? 3 : 9), `only slightly into the line: ${JSON.stringify(each)}`);
    }
    await tapEnd(page, name === "Blocks" ? "alpha" : "plain words");
    for (const each of await room()) {
      assert.ok(each.over <= 0.5, `not over the text while writing: ${JSON.stringify(each)}`);
      assert.ok(each.wide >= 26, `the whole margin while writing: ${JSON.stringify(each)}`);
    }
    await done(page);
    await page.waitForTimeout(300);
  }
  // The first letter takes the caret.
  await openNote(page, "Blocks");
  await tapEnd(page, "charlie");
  const first = await text(page, "alpha").boundingBox();
  await page.touchscreen.tap(first.x + 2, first.y + first.height / 2);
  await page.keyboard.type("Z");
  await done(page);
  await becomes(page, "Blocks.md", FILES["Blocks.md"].replace("alpha", "Zalpha"), "the caret is at the start of the line");
});

check("only notes and Daily have the handles' wide margin", async (page) => {
  const margins = (view) => page.locator(view).evaluate((scroll) => { const { paddingLeft, paddingRight } = getComputedStyle(scroll); return [paddingLeft, paddingRight]; });
  await openNote(page, "Blocks");
  assert.deepEqual(await margins(".phone-doc .doc-scroll"), ["28px", "16px"], "a note");
  await openScreen(page, "Tasks");
  const [left, right] = await margins(".phone-tab, .phone-doc .doc-scroll");
  assert.equal(left, right, "the Tasks screen's margins");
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

/** A finger that goes up by `by` pixels in small steps, as a scroll does. */
async function swipe(cdp, page, x, y, by) {
  await finger(cdp, "touchStart", x, y);
  for (let step = 1; step <= 8; step += 1) { await finger(cdp, "touchMove", x, y - by * step / 8); await page.waitForTimeout(16); }
  await finger(cdp, "touchEnd");
  await page.waitForTimeout(250);
}

check("Turn into is scrolled by a finger, and chosen from by a tap", async (page, cdp) => {
  await openNote(page, "Blocks");
  const grip = await gripOf(page, "alpha");
  await page.touchscreen.tap(grip.x, grip.y);
  const menu = page.locator(".block-menu");
  await menu.getByRole("menuitem", { name: "Turn into" }).tap();
  const quote = menu.getByRole("menuitem", { name: "Code block" });
  await quote.waitFor();
  await page.waitForTimeout(150);
  const box = await menu.boundingBox();
  await swipe(cdp, page, box.x + box.width / 2, box.y + box.height * 0.7, 160);
  assert.equal(await menu.count(), 1, "the list stays open");
  assert.ok(await menu.evaluate((node) => node.scrollTop) > 20, "and has scrolled");
  assert.equal(await read(page, "Blocks.md"), FILES["Blocks.md"], "nothing is chosen");
  await menu.getByRole("menuitem", { name: "Quote" }).tap();
  await becomes(page, "Blocks.md", FILES["Blocks.md"].replace("alpha", "> alpha"), "the tap chooses");
});

check("the slash menu is scrolled by a finger, and chosen from by a tap", async (page, cdp) => {
  await openNote(page, "Blocks");
  await tapEnd(page, "charlie");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/");
  const menu = page.locator(".slash-menu");
  await menu.waitFor();
  await page.waitForTimeout(200);
  const box = await menu.boundingBox();
  const first = await menu.locator(".slash-item.selected").textContent();
  await swipe(cdp, page, box.x + box.width / 2, box.y + box.height * 0.7, 140);
  assert.equal(await menu.getAttribute("data-slash-kind"), "items", "nothing is chosen: the menu is the same");
  assert.ok(await menu.evaluate((node) => node.scrollTop) > 20, "and it has scrolled");
  assert.equal(await menu.locator(".slash-item.selected").textContent(), first, "a passing finger marks nothing");
  await menu.locator('[data-slash-id="bulleted"]').tap();
  await page.keyboard.type("item");
  await done(page);
  await becomes(page, "Blocks.md", `${FILES["Blocks.md"]}\n- item\n`, "the tap chooses");
  await tapEnd(page, "item");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/quote");
  await menu.locator('[data-slash-id="quote"]').tap();
  await page.keyboard.type("said");
  await done(page);
  await becomes(page, "Blocks.md", `${FILES["Blocks.md"]}\n- item\n\n> said\n`, "a quote");
});

for (const [name, words] of [["Blocks", "charlie"], ["Long", "Paragraph 14."]]) check(`the slash menu is whole above the keyboard (${name})`, async (page) => {
  await openNote(page, name);
  await text(page, words).waitFor();
  await tapEnd(page, words);
  await page.keyboard.press("Enter");
  await page.keyboard.type("/");
  await page.locator(".slash-menu").waitFor();
  // The keyboard comes, or grows by its row of suggestions, while the menu is open.
  for (const height of [KEYBOARD, KEYBOARD + 48]) {
    await page.evaluate((height) => window.showKeyboard(height), height);
    await page.waitForTimeout(900);
    const [box, free, caret] = await Promise.all([page.locator(".slash-menu").boundingBox(), page.evaluate(() => ({ top: 0, bottom: document.querySelector(".phone-tools").getBoundingClientRect().top })),
      page.evaluate(() => { const at = document.querySelector(".ProseMirror:focus").editor.view; const { top, bottom } = at.coordsAtPos(at.state.selection.head); return { top, bottom }; })]);
    await shot(page, `slash-${name}-${height}`);
    const place = JSON.stringify({ box, free, caret });
    assert.ok(box.y >= free.top && box.y + box.height <= free.bottom, `whole: ${place}`);
    assert.ok(box.height >= 140, `with room for a few rows: ${place}`);
    assert.ok(box.y >= caret.bottom - 1 || box.y + box.height <= caret.top + 1, `not over the line being written: ${place}`);
  }
});

check("All blocks looks and works like the insert sheet", async (page, cdp) => {
  await openNote(page, "Blocks");
  const add = async (label) => {
    await page.locator(".phone-tools").getByRole("button", { name: "Insert", exact: true }).tap();
    await page.locator('[data-sheet-item="blocks"]').tap();
    const sheet = page.getByRole("dialog", { name: "All blocks" });
    await sheet.waitFor();
    assert.equal(await page.locator(".slash-menu").count(), 0, "no slash menu");
    if (label) await sheet.getByRole("menuitem", { name: label, exact: true }).tap();
    return sheet;
  };
  await tapEnd(page, "bravo");
  const sheet = await add("");
  await page.waitForTimeout(300);
  await shot(page, "all-blocks");
  const body = sheet.locator(".note-sheet-body");
  const box = await body.boundingBox();
  await swipe(cdp, page, box.x + 120, box.y + box.height * 0.8, 200);
  assert.ok(await body.evaluate((node) => node.scrollTop) > 40, "it scrolls");
  assert.equal(await read(page, "Blocks.md"), FILES["Blocks.md"], "a scroll chooses nothing");
  await page.goBack();
  await sheet.waitFor({ state: "detached" });
  assert.equal(await page.locator('.phone-doc .note-header[data-path="Blocks.md"]').count(), 1, "Back closes the sheet only");
  // Beside text the block goes under it, as from the insert sheet.
  await tapEnd(page, "bravo");
  await add("Divider");
  const ruled = FILES["Blocks.md"].replace("bravo\n", "bravo\n\n---\n");
  await becomes(page, "Blocks.md", ruled, "a divider under bravo");
  // The second step is a sheet too.
  await tapEnd(page, "alpha");
  await add("Code block");
  const languages = page.getByRole("dialog", { name: "Code language" });
  await languages.waitFor();
  assert.equal(await page.locator(".slash-menu").count(), 0, "no slash menu for the language");
  await languages.getByRole("menuitem", { name: "rust", exact: true }).tap();
  await becomes(page, "Blocks.md", ruled.replace("alpha\n", "alpha\n\n```rust\n```\n"), "a code block under alpha");
});

check("scrolling a note opens no keyboard, wherever the finger starts", async (page, cdp) => {
  for (const name of ["Blocks", "Lists", "Long"]) {
    await openNote(page, name);
    await page.waitForTimeout(400);
    if (name === "Long") await page.locator(".phone-doc .doc-scroll").evaluate((node) => { node.scrollTop = node.scrollHeight; });
    const pane = await page.locator(".phone-doc .doc-scroll").boundingBox();
    const note = await page.locator(".phone-doc .preview").boundingBox();
    // From the empty space under the last block as well.
    const under = (Math.min(note.y + note.height, pane.y + pane.height) - 12 - pane.y) / pane.height;
    for (const [across, down, by] of [[.5, .9, 120], [.5, .6, 120], [.5, .3, -120], [.02, .5, 90], [.97, .85, 60], [.5, .8, 24], [.5, under, 120], [.5, under, 20]]) {
      await swipe(cdp, page, pane.x + pane.width * across, pane.y + pane.height * down, by);
      assert.equal(await page.evaluate(() => !!document.activeElement?.closest(".ProseMirror")), false,
        `${name}: from ${across}, ${down} by ${by} starts no writing`);
      assert.equal(await page.locator(".phone-tools").count(), 0);
    }
  }
  // A swipe that starts on a handle scrolls like any other.
  const pane = page.locator(".phone-doc .doc-scroll");
  await pane.evaluate((node) => { node.scrollTop = 0; });
  const grip = await gripOf(page, "Paragraph 6.");
  await swipe(cdp, page, grip.x, grip.y, 150);
  assert.ok(await pane.evaluate((node) => node.scrollTop) > 60, "the note scrolls from a handle");
  assert.equal(await page.locator(".block-ghost, .block-menu").count(), 0);
  assert.equal(await read(page, "Blocks.md"), FILES["Blocks.md"]);
  // A tap there still does.
  await openNote(page, "Blocks");
  const note = await page.locator(".phone-doc .preview").boundingBox();
  const last = await text(page, "charlie").boundingBox();
  assert.ok(note.y + note.height > last.y + last.height + 20, "there is room below the last block");
  await page.touchscreen.tap(note.x + note.width / 2, last.y + last.height + 16);
  await page.locator(".phone-tools").waitFor();
  await page.keyboard.type("delta");
  await done(page);
  await becomes(page, "Blocks.md", `${FILES["Blocks.md"]}\ndelta\n`, "a tap below the text writes there");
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
await Promise.all(Array.from({ length: 4 }, async () => { for (let next = queue.shift(); next; next = queue.shift()) await next(); }));
await browser.close();
server.close();
if (failures.length) { console.error(`${failures.length} of ${checks.length} failed`); process.exit(1); }
console.log(`web_phone_touch: ${checks.length} checks passed`);
