#!/usr/bin/env node
// Measures typing and scrolling in the web app while the syntax worker parses
// the 1 MB pathological note. The open note is small; the parsed source is the
// pathological input, so the measurement isolates background parsing from
// rendering a 1 MB note.
//
// Build first: npm --prefix apps/web run build
// Run: NODE_PATH=<dir with playwright> node scripts/web_syntax_bg.mjs
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = require("playwright");
} catch (error) {
  if (error.code !== "MODULE_NOT_FOUND") throw error;
  playwright = require("playwright-core");
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
const SMALL = "# Small note\n\nA paragraph to type in.\n\n- [ ] A task\n";
const PADDING = 1_000_000;
const chunks = [
  "*a **a ".repeat(2048) + "b" + " a** a*".repeat(2048),
  "[ a_".repeat(2048),
  "[a](<b".repeat(2048),
].join("\n\n") + "\n\n";
const pathological = chunks + " ".repeat(PADDING - chunks.length);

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
  return { server, url: `http://127.0.0.1:${server.address().port}/` };
}

function summary(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (fraction) => sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))] ?? 0;
  return { count: sorted.length, max: sorted.at(-1) ?? 0, p95: at(0.95), median: at(0.5) };
}

const { server, url } = await serve();
const browser = await playwright.chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`${url}?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike);
  await page.evaluate(async ([small, big]) => {
    const encoder = new TextEncoder();
    await window.pkmSpike.store.put("Notes/Small.md", encoder.encode(small));
    await window.pkmSpike.store.put("Notes/Big.md", encoder.encode(big));
  }, [SMALL, pathological]);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);

  await page.keyboard.press("Control+k");
  await page.locator("dialog.switcher input[aria-label='File name']").fill("Notes/Small.md");
  await page.keyboard.press("Enter");
  await page.locator('.note-header[data-path="Notes/Small.md"]').waitFor({ state: "attached" });
  await page.waitForFunction(() => document.querySelector(".preview .ProseMirror") !== null || document.querySelector(".note-header") !== null);
  await page.locator(".preview .unit.k-paragraph").first().click();
  // The Tiptap editor takes the keys: wait until it has focus.
  await page.waitForFunction(() => document.activeElement?.closest?.("[aria-label='Note text']") != null);

  // Coalescing: three requests posted in one tick make the worker parse the
  // first and the latest, and answer the middle one `superseded`.
  const coalesced = await page.evaluate((source) => Promise.all([
    window.pkmSpike.host.syntax(source, 0, 4096, 262144),
    window.pkmSpike.host.syntax(source, 0, 4096, 262144),
    window.pkmSpike.host.syntax(source, 0, 4096, 262144),
  ]), pathological);
  assert.ok(coalesced.some((result) => result.ok), JSON.stringify(coalesced.map((result) => result.ok)));
  assert.ok(coalesced.some((result) => !result.ok && result.error === "superseded"),
    JSON.stringify(coalesced.map((result) => result.ok ? "ok" : result.error)));
  const parsedTree = JSON.parse(coalesced.find((result) => result.ok).json);
  assert.equal(parsedTree.nodes[0].node.end, pathological.length, "the export must cover the whole 1 MB source");

  const instrument = async () => {
    await page.evaluate(() => {
      window.__lat = { keys: [], frames: [], raf: 0 };
      const edit = (target) => target?.closest?.("[aria-label='Note text']") != null;
      document.addEventListener("keydown", (event) => {
        if (edit(event.target)) window.__lat.keys.push({ kind: "keydown", at: performance.now() });
      }, true);
      document.addEventListener("input", (event) => {
        if (edit(event.target)) window.__lat.keys.push({ kind: "input", at: performance.now() });
      }, true);
      let last = performance.now();
      const frame = (now) => {
        window.__lat.frames.push(now - last);
        last = now;
        window.__lat.raf = requestAnimationFrame(frame);
      };
      window.__lat.raf = requestAnimationFrame(frame);
    });
  };
  const reset = () => page.evaluate(() => {
    window.__lat.keys = [];
    window.__lat.frames = [];
  });
  const reading = () => page.evaluate(() => ({ keys: window.__lat.keys, frames: window.__lat.frames }));
  const metrics = (sample) => {
    const latencies = [];
    let pending = null;
    for (const event of sample.keys) {
      if (event.kind === "keydown") pending = event.at;
      else if (pending !== null) {
        latencies.push(event.at - pending);
        pending = null;
      }
    }
    return {
      frames: summary(sample.frames),
      key_to_input_ms: summary(latencies),
    };
  };

  const scroll = () => page.evaluate(() => {
    let element = document.querySelector(".preview");
    while (element && element.scrollHeight <= element.clientHeight) element = element.parentElement;
    const target = element ?? document.scrollingElement;
    window.__scrollStop = false;
    const step = () => {
      if (window.__scrollStop) return;
      target.scrollTop += 40;
      window.__scrollRaf = requestAnimationFrame(step);
    };
    window.__scrollRaf = requestAnimationFrame(step);
    return true;
  });
  const stopScroll = () => page.evaluate(() => {
    window.__scrollStop = true;
    cancelAnimationFrame(window.__scrollRaf);
  });

  // Baseline: the same typing and scrolling with no parse running.
  await instrument();
  await page.keyboard.type("Baseline typing only. ", { delay: 0 });
  await scroll();
  await new Promise((done) => setTimeout(done, 1200));
  await stopScroll();
  const baseline = metrics(await reading());

  // The worker parses the pathological note continuously while the page types
  // and scrolls.
  await reset();
  await page.evaluate((source) => {
    window.__parseStop = false;
    window.__parseRun = (async () => {
      const start = performance.now();
      let count = 0;
      for (;;) {
        const result = await window.pkmSpike.host.syntax(source, 0, 4096, 262144);
        if (!result.ok) throw new Error(result.error);
        count++;
        if (window.__parseStop) break;
      }
      return { count, elapsed: performance.now() - start };
    })();
  }, pathological);
  await scroll();
  await page.keyboard.type("The quick brown fox jumps over the lazy dog. ", { delay: 0 });
  await new Promise((done) => setTimeout(done, 1200));
  await stopScroll();
  await page.evaluate(() => {
    window.__parseStop = true;
  });
  const parsed = await page.evaluate(() => window.__parseRun);
  const during = metrics(await reading());

  const report = {
    browser: await browser.version(),
    parsed,
    baseline,
    during,
    errors,
  };
  console.log(JSON.stringify(report, null, 2));

  assert.deepEqual(errors, []);
  assert.ok(parsed.count >= 3, `only ${parsed.count} parses ran during the interaction`);
  assert.ok(during.frames.max < 100, `a ${during.frames.max.toFixed(1)} ms frame gap while parsing`);
  assert.ok(during.key_to_input_ms.max < 100, `a ${during.key_to_input_ms.max.toFixed(1)} ms key latency while parsing`);
  console.log("PASS");
} finally {
  await browser.close();
  server.close();
}
