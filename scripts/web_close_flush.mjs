#!/usr/bin/env node
// V9R-02: the last typed sentence must survive a tab/window closing inside
// the 1 s autosave debounce. The async draft put is stalled to model an
// unload that kills it; only the synchronous close copy can survive.
//
//   npm --prefix apps/web run build
//   node scripts/web_close_flush.mjs [--browser chromium|firefox|webkit] [--store opfs|indexeddb]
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
  },
});
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const browserType = playwright[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);
assert.ok(options.store === "opfs" || options.store === "indexeddb", `Unknown store ${options.store}`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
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

/** A registered vault of the same origin: vaultKey is its id. */
async function openVaultPage(context, url, id) {
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (error) => page.errors.push(error));
  page.on("dialog", (dialog) => { void handleDialog(dialog, page.errors); });
  await page.goto(`${url}?vault=${id}`);
  await page.waitForFunction(() => window.pkmSpike?.store);
  return page;
}

async function putExternal(page, path, bytes) {
  await page.evaluate(async ([p, b]) => {
    await window.pkmSpike.store.put(p, new Uint8Array(b));
  }, [path, Array.from(bytes)]);
}

async function bytesOf(page, path) {
  return Buffer.from(await page.evaluate(async (p) => Array.from((await window.pkmSpike.store.read(p)).bytes), path));
}

async function waitForBytes(page, path, expected, what = "bytes", timeout = 15_000) {
  const wanted = Buffer.from(expected);
  const deadline = Date.now() + timeout;
  for (;;) {
    const actual = await bytesOf(page, path);
    if (actual.equals(wanted)) return actual;
    if (Date.now() >= deadline) {
      throw new Error(`${what}: ${path} is ${JSON.stringify(actual.toString("utf8"))}, expected ${JSON.stringify(wanted.toString("utf8"))}`);
    }
    await page.waitForTimeout(50);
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
  const selected = page.locator('.editor-options .seg button[aria-pressed="true"]');
  if ((await selected.textContent()) !== "Preview") {
    await page.getByLabel("View options", { exact: true }).click();
    await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Preview" }).click();
  }
  await page.locator(".preview .unit").first().waitFor();
}

async function typeAtEndOf(page, unitText, typed) {
  const unit = page.locator(".preview .unit", { hasText: unitText }).first();
  await unit.click();
  await unit.evaluate((element) => {
    const text = element.querySelector("p, h1, h2, h3, h4, h5, h6, .u-text, blockquote, pre code") ?? element;
    const range = document.createRange();
    range.selectNodeContents(text);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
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

/** Makes the async draft put a promise that cannot settle before the unload. */
async function stallAsyncDraft(page) {
  await page.evaluate(() => {
    const host = window.pkmSpike.host;
    host.putDraft = () => new Promise(() => {});
  });
}

/** Close inside the debounce, then reopen the same synthetic vault. */
async function closeAndReopen(context, url, page) {
  await page.close(); // no wait: the 1 s autosave has not fired
  return openPage(context, url);
}

async function lastSentenceSurvives(context, url) {
  const path = "Data/Close flush.md";
  const base = "Opening line.\n\nClosing line.\n";
  let page = await openPage(context, url);
  await putExternal(page, path, encode(base));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, path);
  await stallAsyncDraft(page);
  await typeAtEndOf(page, "Closing line.", " The last typed sentence.");
  page = await closeAndReopen(context, url, page);
  await openNote(page, path);
  const expected = "Opening line.\n\nClosing line. The last typed sentence.\n";
  await waitForBytes(page, path, encode(expected), "last typed sentence restored after close");
  // The file has it a few milliseconds before the page draws it.
  await page.locator(".preview", { hasText: "The last typed sentence." }).waitFor({ timeout: 5000 })
    .catch(() => assert.fail("the reopened editor shows the last sentence"));
  // No double-apply: a second reload must not duplicate the restored text.
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, path);
  await waitForBytes(page, path, encode(expected), "no duplicate after a second open");
  assert.equal(await page.locator(".banner.draft-conflict").count(), 0, "a clean restore shows no conflict banner");
  report.checks.push({ case: "close-inside-debounce", stored: expected });
  return page;
}

async function externalEditSurvives(context, url, page) {
  const merged = "Data/Close flush external.md";
  const base = "First line.\n\nSecond line.\n";
  await putExternal(page, merged, encode(base));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, merged);
  await stallAsyncDraft(page);
  await typeAtEndOf(page, "First line.", " MINE");
  // Another device edits a different line while this tab is still open.
  const theirs = "First line.\n\nSecond line. THEIRS\n";
  await putExternal(page, merged, encode(theirs));
  page = await closeAndReopen(context, url, page);
  await openNote(page, merged);
  await waitForBytes(page, merged, encode("First line. MINE\n\nSecond line. THEIRS\n"),
    "external edit and typed edit both survive the close");
  assert.equal(await page.locator(".banner.draft-conflict").count(), 0, "disjoint edits merge without a conflict banner");
  report.checks.push({ case: "external-edit-no-clobber", stored: "First line. MINE\n\nSecond line. THEIRS\n" });

  // Overlapping edit keeps the unchanged conflict path.
  const conflict = "Data/Close flush conflict.md";
  await putExternal(page, conflict, encode("Shared words here.\n"));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, conflict);
  await stallAsyncDraft(page);
  await typeOverWord(page, "Shared words here.", "here", "MINE");
  await putExternal(page, conflict, encode("Shared words THEIRS.\n"));
  page = await closeAndReopen(context, url, page);
  await openNote(page, conflict);
  await page.getByRole("button", { name: "Keep mine" }).waitFor({ timeout: 15_000 });
  const banner = await page.locator(".banner.draft-conflict").first().textContent();
  assert.ok(banner?.includes("MINE") && banner?.includes("THEIRS"), "conflict banner still shows both versions");
  await page.getByRole("button", { name: "Keep mine" }).click();
  await waitForBytes(page, conflict, encode("Shared words MINE.\n"), "Keep mine unchanged");
  report.checks.push({ case: "external-edit-conflict-path", stored: "Shared words MINE.\n" });
  return page;
}

async function bytePreservation(context, url, page) {
  const path = "Data/Close flush bytes.md";
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  const base = Buffer.concat([bom, encode("Title line\r\n\r\nBody stays exact.\r\n")]);
  await putExternal(page, path, base);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, path);
  await stallAsyncDraft(page);
  await typeAtEndOf(page, "Body stays exact.", " XF");
  page = await closeAndReopen(context, url, page);
  await openNote(page, path);
  const expected = Buffer.concat([bom, encode("Title line\r\n\r\nBody stays exact. XF\r\n")]);
  const actual = await waitForBytes(page, path, expected, "BOM/CRLF preserved through close recovery");
  assert.deepEqual([...actual.subarray(0, 3)], [...bom], "BOM is untouched");
  assert.equal(actual.toString("utf8").split("\r\n").length - 1, 3, "all three CRLF line endings survive");
  report.checks.push({ case: "bom-crlf-close", stored: actual.toString("utf8") });
  return page;
}

async function twoVaultsShareAPath(context, url, page) {
  // Both notebooks have "Start here.md"; localStorage is shared by the
  // origin, so a path-only close key would restore vault A's last sentence
  // into vault B on the next open.
  const a = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const b = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const path = "Start here.md";
  await page.evaluate((ids) => {
    localStorage.setItem("rust-pkm.vaults", JSON.stringify(ids.map((id, i) => ({
      id, name: i === 0 ? "Close A" : "Close B", kind: "app", writable: true,
      last_opened: Date.now() - i, location: `notes-${id}`, store: "opfs", profile: "object",
    }))));
  }, [a, b]);
  await page.close();

  let vault = await openVaultPage(context, url, a);
  await putExternal(vault, path, encode("Vault A line.\n"));
  await vault.close();
  vault = await openVaultPage(context, url, a);
  await openNote(vault, path);
  await stallAsyncDraft(vault);
  await typeAtEndOf(vault, "Vault A line.", " MINE-A");
  await vault.close(); // inside the debounce; only A's scoped copy survives

  vault = await openVaultPage(context, url, b);
  await putExternal(vault, path, encode("Vault B line.\n"));
  await vault.close();
  vault = await openVaultPage(context, url, b);
  await openNote(vault, path);
  await waitForBytes(vault, path, encode("Vault B line.\n"), "vault B keeps its own note");
  assert.equal(await vault.locator(".banner.draft-conflict").count(), 0, "vault B sees no cross-vault conflict");
  const bShown = await vault.locator(".preview").textContent();
  assert.equal(bShown?.includes("MINE-A"), false, "vault A's last sentence never appears in vault B");
  await vault.close();

  vault = await openVaultPage(context, url, a);
  await openNote(vault, path);
  await waitForBytes(vault, path, encode("Vault A line. MINE-A\n"), "vault A still recovers its own copy");
  assert.equal(await vault.locator(".banner.draft-conflict").count(), 0);
  report.checks.push({ case: "two-vaults-same-path", vaultA: "Vault A line. MINE-A\n", vaultB: "Vault B line.\n" });
  return vault;
}

const { server, url } = await serve();
let browser;
try {
  browser = await browserType.launch();
  const context = await browser.newContext();
  let page = await openPage(context, url);
  page = await lastSentenceSurvives(context, url, page);
  page = await externalEditSurvives(context, url, page);
  page = await bytePreservation(context, url, page);
  page = await twoVaultsShareAPath(context, url, page);
  const describe = (errors) => errors.map(String).join("; ");
  assert.deepEqual(page.errors, [], `page errors: ${describe(page.errors)}`);
  await context.close();
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (browser) await browser.close();
  server.close();
}
