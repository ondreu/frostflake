#!/usr/bin/env node
// WEX-01/WEX-02 (docs/bugs/2026-12-12-web-explore.md): typed text must
// survive a reload, a crash, and a stale second tab.
//   (1) type, reload without Escape -> text present and saved;
//   (2) two tabs, non-overlapping edits -> both kept (core merge);
//   (3) two tabs, overlapping edits -> the conflict banner survives a
//       reload, and Keep mine / Keep theirs each give the expected bytes;
//   (4) byte preservation of BOM/CRLF outside the edit with autosave.
// Driven through the real UI like web_spike.mjs, against OPFS and IndexedDB.
//
// Example, from the repository root:
//   npm --prefix apps/web run build
//   node scripts/web_drafts.mjs [--browser chromium|firefox|webkit] [--store opfs|indexeddb]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { handleDialog } from "./web_drafts_dialogs.mjs";

const { values: options } = parseArgs({
  options: {
    browser: { type: "string", default: "chromium" },
    store: { type: "string", default: "opfs" },
    throttle: { type: "boolean", default: false },
    "burst-only": { type: "boolean", default: false },
    "twice-only": { type: "boolean", default: false },
    "two-tabs-only": { type: "boolean", default: false },
    "enter-lines-only": { type: "boolean", default: false },
  },
});
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const browserType = playwright[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);
assert.ok(options.store === "opfs" || options.store === "indexeddb", `Unknown store ${options.store}`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist");
const encode = (text) => Buffer.from(text, "utf8");
const report = { browser: options.browser, store: options.store, checks: [] };

async function serve() {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
  const server = createServer(async (request, response) => {
    const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
    if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
    createReadStream(path).pipe(response);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { server, url: `http://localhost:${server.address().port}/` };
}

async function openPage(context, url) {
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (error) => page.errors.push(error));
  page.on("dialog", (dialog) => { void handleDialog(dialog, page.errors); });
  await page.goto(`${url}?store=${options.store}`);
  await page.waitForFunction(() => window.pkmSpike);
  return page;
}

/**
 * Waits until no draft is held for `path` in the store, so a following
 * reload does not race a landing put / tombstone (the beforeunload guard
 * prompts while a write is in flight - correct, but a test setup reload
 * must not hang on it).
 */
async function settleDrafts(page, path) {
  const settled = await page.evaluate(async (p) => {
    const host = window.pkmSpike?.host;
    if (!host?.getDraft) return true;
    const draft = await host.getDraft(p);
    if (draft !== null) return false;
    if (host.draftTombstone) {
      const tomb = await host.draftTombstone(p).catch(() => null);
      return tomb !== null;
    }
    return true;
  }, path);
  if (!settled) await pollDraft(page, () => page.evaluate(async (p) => {
    const host = window.pkmSpike?.host;
    const draft = host?.getDraft ? await host.getDraft(p) : null;
    if (draft !== null) return false;
    const tomb = host?.draftTombstone ? await host.draftTombstone(p).catch(() => null) : null;
    return !!tomb;
  }, path));
  // Give the queue drain itself a beat after the tombstone lands.
  await page.waitForTimeout(250);
}

/**
 * Node-side polling for async page queries. An async waitForFunction
 * predicate produces a PlaywrightError in the page (observed as a
 * pageerror in WebKit); evaluating from Node and awaiting the promise
 * here keeps the page clean while waiting for IndexedDB writes.
 */
async function pollDraft(page, query, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    // `query` is a Node-side function so page arguments are bound at the
    // call site (an unbound path used to reach IDB.get(undefined)).
    if (await query()) return true;
    if (Date.now() >= deadline) return false;
    await page.waitForTimeout(100);
  }
}

async function putExternal(page, path, bytes) {
  await page.evaluate(async ([path, bytes]) => {
    await window.pkmSpike.store.put(path, new Uint8Array(bytes));
  }, [path, Array.from(bytes)]);
}

async function bytesOf(page, path) {
  return Buffer.from(await page.evaluate(async (path) => Array.from((await window.pkmSpike.store.read(path)).bytes), path));
}

async function waitForBytes(page, path, expected, what = "bytes") {
  const wanted = Buffer.from(expected);
  const deadline = Date.now() + 15_000;
  for (;;) {
    const actual = await bytesOf(page, path);
    if (actual.equals(wanted)) return actual;
    if (Date.now() >= deadline) {
      throw new Error(`${what}: ${path} is ${JSON.stringify(actual.toString("utf8"))}, expected ${JSON.stringify(wanted.toString("utf8"))}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function openNote(page, path) {
  const files = page.locator('nav[aria-label="Files"]');
  const parts = path.split("/");
  for (let depth = 1; depth < parts.length; depth += 1) {
    const folder = files.locator(`button[title="${parts.slice(0, depth).join("/")}"]`);
    if ((await folder.getAttribute("aria-expanded")) !== "true") await folder.click();
  }
  await files.locator(`button[title="${path}"]`).click();
  await page.locator(`.note-header[data-path="${path}"]`).waitFor({ state: "attached" });
  await page.waitForFunction(() => document.querySelector(".preview .ProseMirror") !== null);
  // V9: the view toggle lives in a "View options" popover; mirror
  // web_spike's openNote so both suite helpers use the same UI.
  const selected = page.locator('.editor-options .seg button[aria-pressed="true"]');
  if ((await selected.textContent()) !== "Preview") {
    await page.getByLabel("View options", { exact: true }).click();
    await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Preview" }).click();
  }
  await page.locator(".preview .unit, .preview .instruction").first().waitFor();
}

async function caretToEnd(unit) {
  await unit.evaluate((element) => {
    const text = element.querySelector("p, h1, h2, h3, h4, h5, h6, .u-text, blockquote, pre code") ?? element;
    const range = document.createRange();
    range.selectNodeContents(text);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await unit.page().waitForTimeout(50);
}

async function typeAtEndOf(page, unitText, typed) {
  const unit = page.locator(".preview .unit", { hasText: unitText }).first();
  await unit.click();
  await caretToEnd(unit);
  await page.keyboard.type(typed);
}

/** Types over one word of a block, so two writers can change the same word. */
async function typeOverWord(page, unitText, word, typed) {
  const unit = page.locator(".preview .unit", { hasText: unitText }).first();
  await unit.click();
  await unit.evaluate((element, word) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.data.indexOf(word);
      if (at >= 0) { window.getSelection().setBaseAndExtent(node, at, node, at + word.length); return; }
    }
    throw new Error(`${word} is not in the block`);
  }, word);
  await page.keyboard.type(typed);
}

// (1) WEX-02: type, then reload without Escape. The autosave (about 1 s
// idle) and the persistent draft store must both carry the text: after the
// reload the stored bytes hold it and the editor shows it.
async function reloadWithoutEscape(page) {
  const path = "Data/Drafts reload.md";
  await putExternal(page, path, encode("Alpha line.\n\nBeta line.\n"));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, path);
  await typeAtEndOf(page, "Beta line.", " UNSAVED_MARKER_XYZ");
  // No Escape, no blur: wait only for the draft write to land (the
  // persistent store is the point - a crash before it would lose the
  // keystrokes, exactly as any debounce does), then reload.
  assert.equal(await pollDraft(page, () => page.evaluate(async () => {
    // On a slow machine the save may be first: it puts the text in the file and clears the draft.
    const { host } = window.pkmSpike;
    const path = "Data/Drafts reload.md";
    const held = [(await host.getDraft(path))?.text, (await host.readNote(path)).source];
    return held.some((text) => text?.includes("UNSAVED_MARKER_XYZ"));
  })), true, "the draft with the typed marker landed");
  // The put for the final keystroke must land too: wait until the stored
  // draft holds the complete marker, stable across a beat (the queue
  // drains in order; a reload mid-drain would keep an earlier snapshot -
  // the draft-store contract is "landed writes survive", and this wait
  // is what "landed" means here).
  assert.equal(await pollDraft(page, () => page.evaluate(async () => {
    const { host } = window.pkmSpike;
    const path = "Data/Drafts reload.md";
    const held = [(await host.getDraft(path))?.text, (await host.readNote(path)).source];
    return held.includes("Alpha line.\n\nBeta line. UNSAVED_MARKER_XYZ\n");
  })), true, "the complete draft landed");
  await page.waitForTimeout(400);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  // The draft restores on open (that is the WEX-02 contract: the note is
  // restored-then-saved when the user opens it again).
  await openNote(page, path);
  await waitForBytes(page, path, encode("Alpha line.\n\nBeta line. UNSAVED_MARKER_XYZ\n"), "reload keeps the draft");
  // The editor saves the restored text first and shows it right after, so
  // the bytes can be there a moment before the text is.
  const shown = await page.locator(".preview", { hasText: "UNSAVED_MARKER_XYZ" }).waitFor({ timeout: 5000 }).then(() => true, () => false);
  assert.ok(shown, "the reloaded editor shows the restored draft");
  report.checks.push({ case: "reload-without-escape", stored: "Alpha line.\n\nBeta line. UNSAVED_MARKER_XYZ\n" });
}

// (2) WEX-01 clean: two tabs edit different lines of one note. The stale
// tab's refused save merges through the core three-way merge; both edits
// survive byte for byte.
/**
 * Investigation-only wrapper: a reload that times out reports the page and
 * worker state instead of only "waiting for navigation until load".
 */
async function reloadWithDiag(page, label) {
  try {
    await page.reload();
  } catch (error) {
    const state = await Promise.race([
      page.evaluate(() => ({
        url: location.href,
        ready: document.readyState,
        title: document.title,
        controlled: !!navigator.serviceWorker?.controller,
        notices: document.querySelectorAll("[data-update-notice]").length,
        scripts: [...document.scripts].map((s) => s.src.split("/").pop()),
      })).catch((problem) => String(problem)),
      new Promise((done) => setTimeout(() => done("evaluate timed out"), 2000)),
    ]).catch((problem) => String(problem));
    console.log(`RELOAD_DIAG ${label}: ${JSON.stringify(state)}; ${String(error).split("\n")[0]}`);
    throw error;
  }
}

async function twoTabsMerge(page, other) {
  const path = "Data/Drafts two tabs.md";
  const base = "First paragraph.\n\nSecond paragraph.\n";
  await settleDrafts(page, "Data/Drafts reload.md");
  await settleDrafts(page, path);
  await settleDrafts(other, path);
  await putExternal(page, path, encode(base));
  await reloadWithDiag(page, "two-tabs page");
  await reloadWithDiag(other, "two-tabs other");
  await page.waitForFunction(() => window.pkmSpike);
  await other.waitForFunction(() => window.pkmSpike);
  await openNote(page, path);
  await openNote(other, path);
  // Tab 1 edits the first paragraph and saves.
  await typeAtEndOf(page, "First paragraph.", " TABONE");
  await page.keyboard.press("Escape");
  await waitForBytes(page, path, encode("First paragraph. TABONE\n\nSecond paragraph.\n"), "tab one saved");
  // Tab 2 still shows the old text and edits the second paragraph.
  await typeAtEndOf(other, "Second paragraph.", " TABTWO");
  await other.keyboard.press("Escape");
  const merged = "First paragraph. TABONE\n\nSecond paragraph. TABTWO\n";
  await waitForBytes(page, path, encode(merged), "two-tab merge keeps both edits");
  // Either the merge path announced itself, or the ordinary relocate-and-
  // resave merged the disjoint edit quietly ("Saved."). Both keep both
  // edits byte for byte; the banner must not appear either way.
  await other.waitForFunction(
    () => ["Merged with changes made elsewhere.", "Saved."].includes(document.querySelector("p.status")?.textContent ?? ""),
    null, { timeout: 10_000 });
  assert.equal(await other.locator(".banner.draft-conflict").count(), 0,
    "a cleanly merged edit shows no conflict banner");
  report.checks.push({ case: "two-tabs-non-overlapping", stored: merged });
}

// (3) WEX-01 conflict: both tabs edit the same words. The stale tab keeps
// its draft in the persistent store, the banner (both versions) survives a
// reload, and Keep mine / Keep theirs each write the expected bytes.
async function twoTabsConflict(page, other) {
  const path = "Data/Drafts conflict.md";
  const base = "Shared sentence here.\n";
  const mine = "Shared sentence HERE-MINE.\n";
  await settleDrafts(page, path);
  await settleDrafts(other, path);
  await putExternal(page, path, encode(base));
  await page.reload();
  await other.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await other.waitForFunction(() => window.pkmSpike);
  await openNote(page, path);
  await openNote(other, path);
  // Tab 1 changes the shared words to its version and saves.
  await typeOverWord(page, "Shared sentence here.", "here", "TABONE");
  await page.keyboard.press("Escape");
  await waitForBytes(page, path, encode("Shared sentence TABONE.\n"), "tab one saved");
  // Tab 2 changes the same words differently; its save cannot merge.
  await typeOverWord(other, "Shared sentence here.", "here", "TABTWO");
  await other.keyboard.press("Escape");
  await other.getByRole("button", { name: "Keep mine" }).waitFor({ timeout: 10_000 });
  const banner = other.locator(".banner.draft-conflict").first();
  assert.ok((await banner.textContent())?.includes("TABTWO"), "the banner shows my version");
  assert.ok((await banner.textContent())?.includes("TABONE"), "the banner shows their version");
  // Wait for the conflict draft to land in the store: the reload below
  // relies on it (and on no beforeunload prompt while it is stored).
  assert.equal(await pollDraft(other, () => other.evaluate(async () => {
    const host = window.pkmSpike?.host;
    const draft = host?.getDraft ? await host.getDraft("Data/Drafts conflict.md") : null;
    return draft?.text?.includes("TABTWO") === true;
  })), true, "the conflict draft landed");
  // Reload: the banner and both versions are still there.
  await other.reload();
  await other.waitForFunction(() => window.pkmSpike);
  await openNote(other, path);
  await other.getByRole("button", { name: "Keep mine" }).waitFor({ timeout: 10_000 });
  assert.ok((await other.locator(".banner.draft-conflict").first().textContent())?.includes("TABTWO"),
    "the conflict banner survives a reload");
  await other.getByRole("button", { name: "Keep mine" }).click();
  await waitForBytes(page, path, encode("Shared sentence TABTWO.\n"), "Keep mine writes my version");
  await other.getByRole("button", { name: "Keep mine" }).waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
  assert.equal(await other.locator(".banner").count(), 0, "Keep mine clears the banner");

  // Same setup again, answered with Keep theirs: my draft is discarded and
  // the stored bytes stay tab one's.
  await settleDrafts(page, path);
  await settleDrafts(other, path);
  await putExternal(page, path, encode(base));
  await page.reload();
  await other.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await other.waitForFunction(() => window.pkmSpike);
  await openNote(page, path);
  await openNote(other, path);
  await typeOverWord(page, "Shared sentence here.", "here", "TABONE");
  await page.keyboard.press("Escape");
  await waitForBytes(page, path, encode("Shared sentence TABONE.\n"), "tab one saved again");
  await typeOverWord(other, "Shared sentence here.", "here", "TABTWO");
  await other.keyboard.press("Escape");
  await other.getByRole("button", { name: "Keep theirs" }).waitFor({ timeout: 10_000 });
  await other.getByRole("button", { name: "Keep theirs" }).click();
  await waitForBytes(page, path, encode("Shared sentence TABONE.\n"), "Keep theirs keeps their version");
  assert.equal(await other.locator(".banner").count(), 0, "Keep theirs clears the banner");
  report.checks.push({ case: "two-tabs-overlapping-keep-mine", stored: "Shared sentence TABTWO.\n" });
  report.checks.push({ case: "two-tabs-overlapping-keep-theirs", stored: "Shared sentence TABONE.\n" });
  void mine;
}

// (4) Byte preservation: a BOM+CRLF note edited through the autosave keeps
// every byte outside the edited range.
async function bytePreservation(page) {
  const path = "Data/Drafts bytes.md";
  const base = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    encode("Title line\r\n\r\nBody stays exact.\r\n"),
  ]);
  await putExternal(page, path, base);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, path);
  await typeAtEndOf(page, "Body stays exact.", " XF");
  await page.keyboard.press("Escape");
  const expected = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    encode("Title line\r\n\r\nBody stays exact. XF\r\n"),
  ]);
  await waitForBytes(page, path, expected, "BOM/CRLF preserved with autosave");
  report.checks.push({ case: "bom-crlf-autosave", stored: expected.toString("utf8") });
}

// (5) Fast typing: short bursts of characters separated by Enter. The
// autosave/draft/sync round trips must never roll the editor back to an
// older snapshot: every typed line must be in the editor and in the file,
// both after settling and after a reload (TYP-01).
async function typingBurst(page) {
  const path = "Data/Typing burst.md";
  const lines = Array.from({ length: 24 }, (_, i) => `line${String(i).padStart(2, "0")}`);
  await putExternal(page, path, encode(""));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, path);
  const cdp = options.throttle ? await page.context().newCDPSession(page) : null;
  if (cdp) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  try {
    for (const [i, line] of lines.entries()) {
      for (const [j, char] of [...line].entries()) {
        await page.keyboard.type(char, { delay: 5 + ((i + j) % 6) * 5 });
      }
      await page.keyboard.press("Enter");
    }
  } finally {
    if (cdp) await cdp.detach().catch(() => {});
  }
  // Settle past several 1 s autosaves, then check the document and the bytes.
  for (let sample = 0; sample <= 10; sample += 1) {
    if (sample > 0) await page.waitForTimeout(500);
    const editorNow = await page.locator(".preview").textContent();
    const diskNow = (await bytesOf(page, path)).toString("utf8");
    const statusNow = await page.locator("p.status").textContent();
    console.log(`TYP-01 t=${sample * 500}ms: editorLines=${lines.filter((line) => editorNow?.includes(line)).length}/24 diskLines=${lines.filter((line) => diskNow.includes(line)).length}/24 status=${statusNow} tail=${JSON.stringify(String(editorNow).slice(-160))}`);
  }
  await page.waitForTimeout(500);
  const shown = await page.locator(".preview").textContent();
  const storedAtSettle = (await bytesOf(page, path)).toString("utf8");
  const statusAtSettle = await page.locator("p.status").textContent();
  const missing = lines.filter((line) => !shown?.includes(line));
  if (missing.length > 0) {
    console.log(`TYP-01 settling: missing ${missing.join(",")}; status=${statusAtSettle}; editor tail=${JSON.stringify(String(shown).slice(-600))}; disk tail=${JSON.stringify(storedAtSettle.slice(-600))}`);
  }
  for (const line of lines) assert.ok(shown?.includes(line), `editor lost ${line} after settling`);
  await settleDrafts(page, path);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, path);
  const after = await page.locator(".preview").textContent();
  for (const line of lines) assert.ok(after?.includes(line), `editor lost ${line} after reload`);
  const stored = (await bytesOf(page, path)).toString("utf8");
  for (const line of lines) assert.ok(stored.includes(line), `file lost ${line}`);
  report.checks.push({ case: "typing-burst", lines: lines.length, throttle: options.throttle });
}

// (6) The exact user sequence: a few letters, Enter, a few letters, Enter.
// Every line must stay a separate block in the editor AND in the file after a
// reload. A one-newline join used to parse as one paragraph with soft breaks.
async function shortEnterLines(page) {
  const path = "Data/Enter lines.md";
  const lines = ["first", "second", "third"];
  await putExternal(page, path, encode(""));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, path);
  for (const line of lines) {
    await page.keyboard.type(line, { delay: 12 });
    await page.keyboard.press("Enter");
  }
  await page.waitForTimeout(1500);
  const shown = await page.locator(".preview").textContent();
  for (const line of lines) assert.ok(shown?.includes(line), `editor lost ${line} after settling`);
  const expected = `${lines.join("\n\n")}\n`;
  const storedAtSettle = (await bytesOf(page, path)).toString("utf8").replace(/\r\n/g, "\n");
  assert.equal(storedAtSettle, expected, "the file joined the typed lines into one block");
  await settleDrafts(page, path);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, path);
  const after = await page.locator(".preview").textContent();
  for (const line of lines) assert.ok(after?.includes(line), `editor lost ${line} after reload`);
  const stored = (await bytesOf(page, path)).toString("utf8").replace(/\r\n/g, "\n");
  assert.equal(stored, expected, "the saved bytes changed after reload");
  report.checks.push({ case: "short-enter-lines", stored: expected });
}

// (7) A note with a draft opened twice, as a restored tab and a click do at the start: the second open read
// the file before the draft was put back, and gets its answer after. The window shows what the file holds.
async function openedTwice(page) {
  const path = "Data/Opened twice.md";
  await putExternal(page, path, encode("Opened twice.\n"));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await page.evaluate(async (path) => {
    const { host } = window.pkmSpike;
    const note = await host.readNote(path);
    await host.putDraft({ path, baseRevision: note.revision, baseText: note.source, text: "Opened twice. DRAFT\n", time: Date.now() });
    const { readNote, editNote } = host;
    let reads = 0;
    const wait = (ms) => new Promise((done) => setTimeout(done, ms));
    host.readNote = async (asked) => {
      const read = await readNote.call(host, asked);
      if (asked === path && ++reads === 2) await wait(1500);
      return read;
    };
    host.editNote = async (request) => { if (request.path === path) await wait(700); return editNote.call(host, request); };
    window.readsOf = () => reads;
  }, path);
  await openNote(page, path);
  await openNote(page, path);
  await waitForBytes(page, path, encode("Opened twice. DRAFT\n"), "the draft");
  await page.waitForTimeout(1800);
  assert.ok(await page.evaluate(() => window.readsOf()) >= 2, "it was read twice");
  assert.match(await page.locator(".preview .ProseMirror").textContent(), /Opened twice\. DRAFT/, "the window shows the restored draft");
  assert.doesNotMatch(await page.locator("body").innerText(), /changed elsewhere/, "and no conflict with itself");
  report.checks.push({ case: "opened-twice" });
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
}

// (8) As (7), but the file changes elsewhere once the first open saved the draft, and the second open reads that.
async function openedTwiceAndChanged(page) {
  const path = "Data/Twice changed.md";
  await putExternal(page, path, encode("First.\n\nSecond.\n"));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await page.evaluate(async (path) => {
    const { host } = window.pkmSpike;
    const note = await host.readNote(path);
    await host.putDraft({ path, baseRevision: note.revision, baseText: note.source, text: "First. DRAFT\n\nSecond.\n", time: Date.now() });
    const { editNote, clearDraft } = host;
    const secondShown = new Promise((done) => { window.secondShown = done; });
    host.editNote = async (request) => {
      const saved = await editNote.call(host, request);
      if (request.path === path && !window.changed) {
        window.changed = true;
        await editNote.call(host, { path, revision: saved.revision, patches: [{ startByte: 21, endByte: 22, replacement: " elsewhere.\n" }] });
      }
      return saved;
    };
    host.clearDraft = async (asked) => { await secondShown; return clearDraft.call(host, asked); };
    window.shown = [];
    const look = setInterval(() => {
      const text = document.querySelector(".preview .ProseMirror")?.textContent ?? "";
      if (window.shown.at(-1) !== text) window.shown.push(text);
    }, 10);
    setTimeout(() => clearInterval(look), 6000);
  }, path);
  await openNote(page, path);
  await page.waitForFunction(() => window.changed);
  await openNote(page, path);
  await page.locator(".preview .ProseMirror", { hasText: "elsewhere" }).waitFor();
  await page.evaluate(() => window.secondShown());
  await page.waitForTimeout(1500);
  const held = (await bytesOf(page, path)).toString("utf8");
  assert.match(held, /DRAFT[^]*elsewhere/, `the file holds both changes: ${held}`);
  const shown = await page.locator(".preview .ProseMirror").textContent();
  assert.match(shown, /DRAFT[^]*elsewhere/, `the window shows what the file holds: ${shown}`);
  const seen = await page.evaluate(() => window.shown);
  const first = seen.findIndex((text) => text.includes("elsewhere"));
  assert.ok(first >= 0 && seen.slice(first).every((text) => text.includes("elsewhere")), `the older text never comes back: ${JSON.stringify(seen)}`);
  report.checks.push({ case: "opened-twice-changed" });
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
}

// (9) Typing goes on while a restored draft is taken over: until the file holds it, the draft store does.
async function typedWhileRestored(page, closed = false) {
  const path = `Data/Typed while restored${closed ? " after a close" : ""}.md`;
  await putExternal(page, path, encode("First.\n\nSecond.\n"));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await page.evaluate(async (path) => {
    const { host } = window.pkmSpike;
    const note = await host.readNote(path);
    await host.putDraft({ path, baseRevision: note.revision, baseText: note.source, text: "First. DRAFT\n\nSecond.\n", time: Date.now() });
    const { blocks, editNote } = host;
    // A save of what is typed never ends, as when the app is closed before it.
    host.editNote = (request) => request.path === path && request.patches.some((patch) => patch.replacement.includes("TYPED"))
      ? new Promise(() => undefined) : editNote.call(host, request);
    host.blocks = async (source) => { if (source.includes("DRAFT")) await new Promise((done) => setTimeout(done, 1200)); return blocks.call(host, source); };
  }, path);
  // The last session's draft may also be the copy the app writes as it closes.
  if (closed) await page.evaluate(async (path) => {
    const { host } = window.pkmSpike;
    const write = Storage.prototype.setItem;
    const draft = await host.getDraft(path);
    await host.clearDraft(path, draft.time - 1);
    const read = Storage.prototype.getItem;
    const drop = Storage.prototype.removeItem;
    const mine = (key) => key.endsWith(`\u0000${path}`);
    window.closeCopy = JSON.stringify(draft);
    Storage.prototype.getItem = function (key) { return mine(key) ? window.closeCopy : read.call(this, key); };
    Storage.prototype.removeItem = function (key) { if (mine(key)) window.closeCopy = null; else drop.call(this, key); };
    Storage.prototype.setItem = function (key, value) { if (mine(key)) window.closeCopy = value; else write.call(this, key, value); };
  }, path);
  await openNote(page, path);
  await typeAtEndOf(page, "Second.", " TYPED");
  await page.waitForTimeout(3000);
  if (closed) assert.equal(await page.evaluate(() => window.closeCopy), null, "the copy of the close does not hide the newer draft");
  // Asked before the page is left: a crash writes nothing more.
  const draft = await page.evaluate((path) => window.pkmSpike.host.getDraft(path), path);
  assert.match(draft?.text ?? "", /TYPED/, `the draft holds what was typed: ${JSON.stringify(draft)}`);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, path);
  await waitForBytes(page, path, encode("First. DRAFT\n\nSecond. TYPED\n"), "the draft and what was typed, after the app was closed");
  report.checks.push({ case: `typed-while-restored${closed ? "-after-close" : ""}` });
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
}

// (10) Typing starts before the stored draft is even read, in the same paragraph or in another one, and the
// file may move in the meantime: every text is in the file, in the draft store or in a banner.
async function typedBeforeDecided(page, { where, elsewhere }) {
  const path = `Data/Typed early ${where} ${elsewhere ? "moved" : "still"}.md`;
  await putExternal(page, path, encode("First.\n\nSecond.\n"));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await page.evaluate(async ([path, elsewhere]) => {
    const { host } = window.pkmSpike;
    const note = await host.readNote(path);
    await host.putDraft({ path, baseRevision: note.revision, baseText: note.source, text: elsewhere ? "DRAFT.\n\nSecond.\n" : "First. DRAFT\n\nSecond.\n", time: Date.now() });
    const { getDraft, editNote } = host;
    const typed = new Promise((done) => { window.typed = done; });
    host.getDraft = async (asked) => { if (asked === path) await typed; return getDraft.call(host, asked); };
    let edits = 0;
    host.editNote = async (request) => {
      if (elsewhere && request.path === path && ++edits === 1) {
        await editNote.call(host, { path, revision: request.revision, patches: [{ startByte: 0, endByte: 6, replacement: "ELSEWHERE." }] });
      }
      return editNote.call(host, request);
    };
  }, [path, elsewhere]);
  await openNote(page, path);
  await typeAtEndOf(page, where, " TYPED");
  await page.evaluate(() => window.typed());
  await page.waitForTimeout(2500);
  const everywhere = await page.evaluate(async (path) => {
    const { host } = window.pkmSpike;
    return { file: (await host.readNote(path)).source, draft: (await host.getDraft(path))?.text ?? "", shown: document.body.innerText };
  }, path);
  const all = Object.values(everywhere).join("\n");
  for (const text of ["DRAFT", "TYPED", ...(elsewhere ? ["ELSEWHERE"] : [])]) assert.ok(all.includes(text), `${text} is lost: ${JSON.stringify(everywhere)}`);
  assert.match(everywhere.file + everywhere.draft, /TYPED/, `a crash keeps what was typed: ${JSON.stringify(everywhere)}`);
  if (where === "Second." && !elsewhere) assert.equal(everywhere.file, "First. DRAFT\n\nSecond. TYPED\n");
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  if (elsewhere) {
    // Only the word changed two ways is asked about, also in a new session; what was typed beside it has merged.
    const banner = page.locator(".draft-conflict");
    await openNote(page, path);
    await banner.filter({ hasText: "DRAFT" }).waitFor();
    const latest = await banner.locator("pre").last().textContent();
    assert.equal(latest, (await bytesOf(page, path)).toString("utf8"), "the banner shows exactly what the file holds");
    assert.match(latest, /ELSEWHERE\.[^]* TYPED/, "typing merged with the change made elsewhere");
    await banner.getByRole("button", { name: "Keep mine" }).click();
    // The answer is about the line the word is in; every other line stays as it is now.
    await waitForBytes(page, path, encode(where === "First." ? "DRAFT.\n\nSecond.\n" : "DRAFT.\n\nSecond. TYPED\n"), "my line, and what was typed in others since");
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await openNote(page, path);
    await page.waitForTimeout(700);
    assert.equal(await banner.count(), 0, "an answered draft does not come back");
  }
  report.checks.push({ case: `typed-before-decided ${where} ${elsewhere}` });
}
// (11) The draft store is behind the keys, as on a slow or busy device: what it still holds was typed, saved
// and deleted again since, and is not put back into the note.
async function slowStore(page) {
  const path = "Data/Slow drafts.md";
  await putExternal(page, path, encode("Lunch.\n"));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await page.evaluate(() => {
    const { host } = window.pkmSpike;
    const { putDraft } = host;
    host.putDraft = async (draft) => { await new Promise((done) => setTimeout(done, 150)); return putDraft.call(host, draft); };
  });
  await openNote(page, path);
  await typeAtEndOf(page, "Lunch.", " qxxxxxxxx");
  for (let i = 0; i < 8; i += 1) await page.keyboard.press("Backspace");
  await waitForBytes(page, path, encode("Lunch. q\n"), "what is left of the typing");
  await page.waitForTimeout(3500);
  assert.equal((await bytesOf(page, path)).toString("utf8"), "Lunch. q\n", "deleted text came back from the draft store");
  assert.doesNotMatch(await page.locator("p.status").textContent(), /Merged/, "a merge with nobody");
  await settleDrafts(page, path);
  report.checks.push({ case: "slow-draft-store" });
}

// (12) Text behind the conflict banner that no store has taken yet: writing and saving go on, the page asks
// before it is left while the text is only in it, and a copy made at once survives a page that just ends.
async function unansweredNotStored(page, copies) {
  const path = `Data/Unanswered ${copies ? "copied" : "only here"}.md`;
  await putExternal(page, path, encode("First.\n\nSecond.\n"));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await page.evaluate((copies) => {
    const { host } = window.pkmSpike;
    const { putDraft, editNote } = host;
    host.putDraft = (draft) => draft.path.endsWith("\u0000unanswered") ? new Promise(() => undefined) : putDraft.call(host, draft);
    let edits = 0;
    host.editNote = async (request) => {
      if (++edits === 1) await editNote.call(host, { path: request.path, revision: request.revision, patches: [{ startByte: 0, endByte: 6, replacement: "ELSEWHERE." }] });
      return editNote.call(host, request);
    };
    const write = Storage.prototype.setItem;
    if (!copies) Storage.prototype.setItem = function (key, value) {
      if (key.endsWith("\u0000unanswered")) throw new Error("full");
      write.call(this, key, value);
    };
  }, copies);
  await openNote(page, path);
  await typeOverWord(page, "First.", "First.", "MINE.");
  await page.locator(".draft-conflict").filter({ hasText: "MINE." }).waitFor();
  await typeAtEndOf(page, "Second.", " More.");
  await waitForBytes(page, path, encode("ELSEWHERE.\n\nSecond. More.\n"), "writing goes on beside the banner");
  await settleDrafts(page, path);
  const asks = await page.evaluate(() => {
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    return leaving.defaultPrevented;
  });
  assert.equal(asks, !copies, copies ? "nothing would be lost" : "the page lets go of text that is nowhere else");
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  if (copies) {
    await openNote(page, path);
    const banner = page.locator(".draft-conflict").filter({ hasText: "MINE." });
    await banner.waitFor();
    await banner.getByRole("button", { name: "Keep theirs" }).click();
    await banner.waitFor({ state: "detached" });
    await settleDrafts(page, path);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await openNote(page, path);
    await page.waitForTimeout(700);
    assert.equal(await banner.count(), 0, "an answered draft does not come back");
  }
  report.checks.push({ case: `unanswered-${copies ? "copied" : "only-here"}` });
}
const waitingDrafts = [slowStore, (page) => unansweredNotStored(page, false), (page) => unansweredNotStored(page, true)];
const typedAfterClose = (page) => typedWhileRestored(page, true);
const early = [["Second.", false], ["First.", false], ["Second.", true], ["First.", true]]
  .map(([where, elsewhere]) => (page) => typedBeforeDecided(page, { where, elsewhere }));

const { server, url } = await serve();
let browser;
try {
  browser = await browserType.launch();
  const context = await browser.newContext();
  const page = await openPage(context, url);
  const other = await openPage(context, url);
  if (options["two-tabs-only"]) {
    await reloadWithoutEscape(page);
    await twoTabsMerge(page, other);
  } else if (options["enter-lines-only"]) {
    await shortEnterLines(page);
  } else if (options["twice-only"]) {
    const failed = [];
    for (const check of [openedTwice, openedTwiceAndChanged, typedWhileRestored, typedAfterClose, ...waitingDrafts, ...early]) await check(page).catch((error) => failed.push(error));
    if (failed.length) throw new AggregateError(failed, failed.map(String).join("\n"));
  } else if (options["burst-only"]) {
    await typingBurst(page);
  } else {
    await reloadWithoutEscape(page);
    await twoTabsMerge(page, other);
    await twoTabsConflict(page, other);
    await bytePreservation(page);
    await typingBurst(page);
    await shortEnterLines(page);
    await openedTwice(page);
    await openedTwiceAndChanged(page);
    await typedWhileRestored(page);
    await typedAfterClose(page);
    for (const check of [...waitingDrafts, ...early]) await check(page);
  }
  const describe = (errors) => errors.map(String).join("; ");
  assert.deepEqual(page.errors, [], `page one errors: ${describe(page.errors)}`);
  assert.deepEqual(other.errors, [], `page two errors: ${describe(other.errors)}`);
  await context.close();
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close().catch(() => {});
  server.close();
}
