#!/usr/bin/env node
// A note created a moment ago and typed into at once must keep every
// keystroke (CI web job, pendingStructureLoss "created-empty": the first
// characters of "fresh first line" were dropped about every second run,
// because the pending paragraph took focus a frame later). The page runs
// under CPU throttling so the ordering is reproducible, on both stores.
//
//   node scripts/web_fresh_note.mjs [--browser chromium] [--runs 20] [--throttle 6]
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    browser: { type: "string", default: "chromium" },
    runs: { type: "string", default: "20" },
    throttle: { type: "string", default: "6" },
  },
});
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const browserType = playwright[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);
const dist = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "apps/web/dist");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
const server = createServer(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !(await stat(path).catch(() => null))?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://localhost:${server.address().port}/`;
const TYPED = "fresh first line";

async function storedText(page, path) {
  return page.evaluate(async (path) => new TextDecoder().decode((await window.pkmSpike.store.read(path)).bytes), path);
}

async function run(kind, browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  // Frames arrive late on a loaded CI machine: delay every animation frame by
  // 150 ms so a focus or caret placement that waits for a frame is always
  // later than the first keystrokes (the ordering that lost them).
  await context.addInitScript(() => {
    const native = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => native(() => { setTimeout(() => callback(performance.now()), 150); });
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.goto(`${url}?store=${kind}`);
  await page.waitForFunction(() => window.pkmSpike);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(options.throttle) });
  const failures = [];
  for (let attempt = 1; attempt <= Number(options.runs); attempt += 1) {
    const title = `Fresh note ${attempt}`;
    const path = await page.evaluate(async (title) =>
      window.pkmSpike.host.createNote({ title }).then((note) => note.path), title);
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    // A different note is open first (the app reopens the last one after a
    // reload), so the new note is a switch, as in a real session.
    if (attempt > 1) {
      const previous = `Fresh note ${attempt - 1}.md`;
      await page.locator('nav[aria-label="Files"]').locator(`button[title="${previous}"]`).click();
      await page.locator(`.note-header[data-path="${previous}"]`).waitFor({ state: "attached" });
      await page.locator(".preview .unit").first().waitFor();
    }
    await page.locator('nav[aria-label="Files"]').locator(`button[title="${path}"]`).click();
    await page.locator(`.note-header[data-path="${path}"]`).waitFor({ state: "attached" });
    // The preview is the default view: type the moment its first block shows.
    await page.locator(".preview .unit").first().waitFor();
    await page.keyboard.type(TYPED);
    await page.keyboard.press("Escape");
    const expected = `# ${title}\n\n${TYPED}\n`;
    const deadline = Date.now() + 20_000;
    let actual = "";
    while (Date.now() < deadline) {
      actual = await storedText(page, path);
      if (actual === expected) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (actual !== expected) failures.push({ attempt, actual, expected });
  }
  assert.deepEqual(errors, [], `${kind}: page errors`);
  await context.close();
  return failures;
}

const browser = await browserType.launch();
let failed = [];
try {
  for (const kind of ["opfs", "indexeddb"]) {
    const failures = await run(kind, browser);
    console.log(`${kind}: ${Number(options.runs) - failures.length}/${options.runs} runs kept every keystroke`);
    failed = failed.concat(failures.map((f) => ({ kind, ...f })));
  }
} finally {
  await browser.close();
  server.close();
}
if (failed.length) {
  console.error(JSON.stringify(failed, null, 1));
  process.exit(1);
}
console.log("web_fresh_note: ok");
