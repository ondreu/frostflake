#!/usr/bin/env node
// Deterministic repro for the fresh-note first-keystroke loss (web_spike
// pendingStructureLoss "Second fresh note.md", CI run 48959015937): typing
// that begins after "Note loaded." but before the editor follow/sync has
// built the pending paragraph and focused it must never be dropped.
//
// The window is held open deterministically by delaying host.blocks() (the
// parse sync() awaits) and by CPU-throttling the page, then the exact spike
// sequence runs: createNote, reload, open, type at once, Escape. Before the
// fix the typed line is lost or truncated; after it, the bytes are whole.
//
//   node scripts/web_fresh_typing.mjs [--browser chromium] [--iterations N]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    browser: { type: "string", default: "chromium" },
    iterations: { type: "string", default: "1" },
    throttle: { type: "string", default: "4" },
    delay: { type: "string", default: "800" },
  },
});
const ITERATIONS = Math.max(1, Number.parseInt(options.iterations, 10) || 1);
const THROTTLE = Math.max(1, Number.parseInt(options.throttle, 10) || 1);
const DELAY_MS = Math.max(0, Number.parseInt(options.delay, 10) || 0);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const browserType = playwright[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);
const encode = (text) => Buffer.from(text, "utf8");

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

async function openNote(page, path) {
  const files = page.locator('nav[aria-label="Files"]');
  const parts = path.split("/");
  for (let depth = 1; depth < parts.length; depth += 1) {
    const folder = files.locator(`button[title="${parts.slice(0, depth).join("/")}"]`);
    if ((await folder.getAttribute("aria-expanded")) !== "true") await folder.click();
  }
  await files.locator(`button[title="${path}"]`).click();
  await page.locator(`.note-header[data-path="${path}"]`).waitFor({ state: "attached" });
  await page.waitForFunction(() => document.querySelector("p.status")?.textContent === "Note loaded.");
  const toggle = page.getByRole("group", { name: "View" }).getByRole("button", { name: "Preview" });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await page.locator(".preview .unit, .preview .instruction").first().waitFor();
}

async function waitForBytes(page, path, expected, timeoutMs = 15000) {
  const wanted = Buffer.from(expected);
  const deadline = Date.now() + timeoutMs;
  let last = "";
  for (;;) {
    const actual = Buffer.from(await page.evaluate(async (p) => Array.from((await window.pkmSpike.store.read(p)).bytes), path));
    last = actual.toString("utf8");
    if (actual.equals(wanted)) return last;
    if (Date.now() >= deadline) {
      throw new Error(`${path} is ${JSON.stringify(last)}, expected ${JSON.stringify(wanted.toString("utf8"))}`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}

// Hold host.blocks() open so sync() cannot have run yet when typing starts.
async function holdBlocks(page, ms) {
  await page.evaluate(async (ms) => {
    const host = window.pkmSpike.host;
    const orig = host.blocks.bind(host);
    let release;
    const gate = new Promise((r) => { release = r; });
    host.blocks = async (source) => { await gate; return orig(source); };
    window.__releaseBlocks = release;
    window.setTimeout(() => release(), ms);
  }, ms);
}

async function oneAttempt(page, attempt) {
  const title = attempt === 1 ? "Second fresh note" : `Fresh typing ${attempt}`;
  const created = await page.evaluate(async (t) =>
    window.pkmSpike.host.createNote({ title: t }).then((note) => note.path), title);
  assert.equal(created, `${title}.md`, "created note path");
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  // Hold blocks() AFTER reload: sync() for this open now waits, so the
  // pending paragraph does not exist yet when the keystrokes arrive.
  await holdBlocks(page, DELAY_MS);
  await openNote(page, created);
  const probe0 = await page.evaluate(() => ({
    active: document.activeElement ? (document.activeElement.className || document.activeElement.tagName) : null,
    pmFocused: !!document.querySelector(".preview .ProseMirror-focused"),
    pmExists: !!document.querySelector(".preview .ProseMirror"),
    units: document.querySelectorAll(".preview .unit").length,
  }));
  console.log("PROBE-BEFORE-TYPE", JSON.stringify(probe0));
  // Type at once: no click, no focus wait, exactly the spike sequence.
  await page.keyboard.type("fresh first line");
  const probe1 = await page.evaluate(() => ({
    active: document.activeElement ? (document.activeElement.className || document.activeElement.tagName) : null,
    pmText: document.querySelector(".preview .ProseMirror")?.textContent ?? null,
  }));
  console.log("PROBE-AFTER-TYPE", JSON.stringify(probe1));
  await page.keyboard.press("Escape");
  const expected = `# ${title}\n\nfresh first line\n`;
  const got = await waitForBytes(page, created, encode(expected));
  assert.equal(await page.getByText("Your text was not saved:").count(), 0,
    `attempt ${attempt}: nothing typed may be reported lost`);
  return { attempt, title, bytes: got };
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-fresh-typing-"));
const { server, url } = await serve();
const report = { browser: options.browser, throttle: THROTTLE, delayMs: DELAY_MS, iterations: ITERATIONS, attempts: [] };
let browser;
try {
  browser = await browserType.launch();
  const context = await browser.newContext();
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e));
  // CPU throttle widens every async gap the way a loaded CI runner does.
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });
  await page.goto(`${url}?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike);
  for (let attempt = 1; attempt <= ITERATIONS; attempt += 1) {
    report.attempts.push(await oneAttempt(page, attempt));
  }
  assert.deepEqual(page.errors.map(String), [], "no page errors");
  console.log(JSON.stringify(report, null, 2));
  console.log(`web_fresh_typing: ${ITERATIONS}/${ITERATIONS} attempts kept every keystroke`);
} finally {
  if (browser) await browser.close().catch(() => {});
  server.close();
  await rm(workspace, { recursive: true, force: true }).catch(() => {});
}
