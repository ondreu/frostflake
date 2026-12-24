#!/usr/bin/env node
// Web embeds in the web app, in Chromium: a raw iframe block and a YouTube
// link in a note, a remote image, and a link card on a canvas. Each frame is
// sandboxed (its own origin, so it cannot reach the app's storage or DOM), a
// javascript: address is refused, and with remote content off nothing loads
// until the user clicks Load. A second synthetic server on another loopback
// port counts every request; YouTube hosts are aborted and counted, so
// nothing leaves the machine. Everything is synthetic and generated here.
// Needs `npm --prefix apps/web run build`.
//
//   node scripts/web_embeds.mjs [--browser chromium]
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({ options: { browser: { type: "string", default: "chromium" } } });
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const browserType = playwright[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/web/dist");
const EMBED_SANDBOX = "allow-scripts allow-same-origin allow-popups allow-forms";
const SETTINGS_KEY = "pkm-settings";

// A synthetic PNG: the generator is the one in web_attachments.mjs.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}
/** A 2x2 RGB PNG: red, green, blue, and yellow pixels. */
function png() {
  const rows = [];
  const colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]];
  for (let y = 0; y < 2; y += 1) {
    rows.push(0);
    for (let x = 0; x < 2; x += 1) rows.push(...colors[y * 2 + x]);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0);
  header.writeUInt32BE(2, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.from(rows))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
const PNG = png();

/** The app's own build, served from dist on 127.0.0.1. */
async function serveApp() {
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

/** Another origin (another port): counts every request by path and serves three small resources. */
async function serveRemote() {
  const counts = {};
  const pages = {
    "/frame.html": "<!doctype html><meta charset=\"utf-8\"><title>Synthetic frame</title><p>Synthetic frame.</p>",
    "/page.html": "<!doctype html><meta charset=\"utf-8\"><title>Synthetic page</title><p>Synthetic page.</p>",
  };
  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://localhost").pathname;
    counts[path] = (counts[path] ?? 0) + 1;
    const headers = { "cache-control": "no-store" };
    if (path === "/img.png") {
      response.writeHead(200, { ...headers, "content-type": "image/png" }).end(PNG);
    } else if (Object.hasOwn(pages, path)) {
      response.writeHead(200, { ...headers, "content-type": "text/html" }).end(pages[path]);
    } else {
      response.writeHead(404, headers).end();
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { server, origin: `http://127.0.0.1:${server.address().port}`, counts };
}

/** The synthetic vault's notes. Embeds.md has a raw iframe, a YouTube link, an image, and a javascript: frame. */
const embedsNote = (origin) => [
  `<iframe src="${origin}/frame.html" width="400" height="200" title="Synthetic frame" onload="window.top.hacked=1" srcdoc="<b>x</b>"></iframe>`,
  "",
  "![](https://youtu.be/dQw4w9WgXcQ?t=42)",
  "",
  `![pic](${origin}/img.png)`,
  "",
  '<iframe src="javascript:alert(1)"></iframe>',
  "",
].join("\n");
const boardCanvas = (origin) => `${JSON.stringify({
  nodes: [
    { id: "l1", type: "link", url: `${origin}/page.html`, x: 0, y: 0, width: 400, height: 300 },
    { id: "t1", type: "text", text: "Synthetic note", x: 450, y: 0, width: 200, height: 100 },
  ],
  edges: [],
}, null, 2)}\n`;

// Aborts YouTube requests and counts them; nothing reaches YouTube. A host
// matcher, not a glob: a glob with a trailing wildcard does not match a URL
// that has a path after the host.
async function blockYouTube(context, stats) {
  await context.route((url) => /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)$/.test(url.hostname), (route) => {
    stats.youtube += 1;
    return route.abort();
  });
}

/** Opens the app in a new page; uncaught errors, unexpected dialogs, and CSP violations are kept. */
async function openPage(context, url, pages) {
  const page = await context.newPage();
  page.errors = [];
  page.violations = [];
  page.on("pageerror", (error) => page.errors.push(error));
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) page.violations.push(message.text());
  });
  page.on("dialog", (dialog) => {
    page.errors.push(new Error(`Unexpected dialog: ${dialog.message()}`));
    void dialog.dismiss();
  });
  pages.push(page);
  await page.goto(`${url}?store=opfs`);
  await page.waitForFunction(() => window.pkmSpike);
  return page;
}

async function put(page, path, bytes) {
  await page.evaluate(async ([path, bytes]) => {
    await window.pkmSpike.store.put(path, new Uint8Array(bytes));
  }, [path, Array.from(bytes)]);
}

/** Writes the synthetic vault. OPFS is per browser context, so each context gets its own copy. */
async function populate(page, origin) {
  await put(page, "Embeds.md", Buffer.from(embedsNote(origin)));
  await put(page, "Board.canvas", Buffer.from(boardCanvas(origin)));
  await put(page, "Artifact runtime.md", Buffer.from([
    "# Runtime fixture", "",
    '```artifact html title="Counter fixture"',
    '<p id="probe">Pending</p><button id="append">Write one record</button>',
    `<img src="${origin}/artifact-network.png" onerror="globalThis.browserTouched = true">`,
    '<meta http-equiv="refresh" content="0;url=https://ipc.localhost/">',
    '<script>',
    '// Some names exist only to say why they do not work; none may reach the app.',
    'const absent = [typeof parent, typeof top, typeof indexedDB, typeof XMLHttpRequest, typeof WebSocket, typeof Worker, typeof importScripts,',
    '  typeof __TAURI_INTERNALS__, typeof __TAURI__, typeof ipc].every(value => value === "undefined");',
    'const throws = call => { try { call(); return false; } catch { return true; } };',
    'const refused = [() => fetch("/"), () => open("/"), () => localStorage.getItem("a"), () => localStorage.setItem("a", "b"), () => sessionStorage.getItem("a")].every(throws);',
    'document.getElementById("probe").textContent = absent && refused && location.href === "about:artifact"',
    '  ? "Guest globals isolated" : "Guest globals exposed";',
    'document.getElementById("append").addEventListener("click", async () => {',
    '  await frostflake.state.append({counter: 1});',
    '  document.getElementById("probe").textContent = "State saved";',
    '});',
    '</script>',
    '<script type="application/json" data-frostflake-state="ndjson">', '</script>',
    '```', "",
    '```artifact html title="Profile fixture" profile=preact-htm',
    '<div id="mount"></div><script>',
    'preact.render(html`<p>Offline profile rendered</p>`, document.getElementById("mount"));',
    '</script>',
    '```', "",
    '```artifact html title="Watchdog fixture"',
    '<script>while (true) {}</script>',
    '```', "",
  ].join("\n")));
  await page.reload();
  await page.locator('nav[aria-label="Files"]').waitFor();
}

/** Opens a file from the explorer; the explorer shows the folder first. */
async function openFromExplorer(page, path) {
  await page.locator(`nav[aria-label="Files"] button[title="${path}"]`).click();
}

async function waitUntil(check, what, timeout = 15_000) {
  const end = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

/** The frame whose address ends with `path`; frames appear a little after their request. */
async function frameFor(page, path) {
  await waitUntil(() => page.frames().some((frame) => frame.url().endsWith(path)), `frame ${path}`);
  return page.frames().find((frame) => frame.url().endsWith(path));
}

async function waitForRequest(counts, path) {
  await waitUntil(() => (counts[path] ?? 0) > 0, `the server to see ${path}`);
}

const app = await serveApp();
const remote = await serveRemote();
const browser = await browserType.launch();
const pages = [];
try {
  const stats = { youtube: 0 };
  const viewport = { width: 1280, height: 900 };

  // Default: remote content is on.
  const context = await browser.newContext({ viewport });
  await blockYouTube(context, stats);
  const page = await openPage(context, app.url, pages);
  await populate(page, remote.origin);
  await openFromExplorer(page, "Embeds.md");
  await page.locator(".note-header[data-path='Embeds.md']").waitFor({ state: "attached" });
  // Two frames: the raw iframe and the YouTube embed. The javascript: one is refused.
  await waitUntil(async () => (await page.locator("iframe.web-embed-frame").count()) === 2, "two embed frames");

  const rawSrc = `${remote.origin}/frame.html`;
  const raw = page.locator(`iframe.web-embed-frame[src="${rawSrc}"]`);
  assert.equal(await raw.count(), 1, "the raw iframe is a frame with its exact src");
  const rawAttributes = await raw.evaluate((frame) => ({
    sandbox: frame.getAttribute("sandbox"),
    referrerPolicy: frame.getAttribute("referrerpolicy"),
    srcdoc: frame.hasAttribute("srcdoc"),
    onload: frame.hasAttribute("onload"),
  }));
  assert.equal(rawAttributes.sandbox, EMBED_SANDBOX, "sandbox is exactly the embed sandbox");
  assert.equal(rawAttributes.referrerPolicy, "no-referrer");
  assert.equal(rawAttributes.srcdoc, false, "srcdoc is dropped");
  assert.equal(rawAttributes.onload, false, "onload is dropped");

  const youtube = page.locator('iframe.web-embed-frame[src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=42"]');
  assert.equal(await youtube.count(), 1, "the YouTube link is a privacy-enhanced embed starting at 42 s");
  assert.equal(await youtube.getAttribute("sandbox"), EMBED_SANDBOX);

  // No javascript: address reaches a frame; the note says it is refused.
  const frameSources = await page.evaluate(() => [...document.querySelectorAll("iframe")].map((frame) => frame.getAttribute("src")));
  assert.deepEqual(frameSources.filter((src) => src?.startsWith("javascript:")), [], "no javascript: frame");
  assert.equal(await page.locator(".diagram-note", { hasText: "This embed's address is not allowed" }).count(), 1);

  // The Markdown image loads from the synthetic server.
  await page.waitForFunction((src) => {
    const image = document.querySelector("img[data-remote-image]");
    return image !== null && image.getAttribute("src") === src && image.complete && image.naturalWidth > 0;
  }, `${remote.origin}/img.png`, { timeout: 15_000 });
  await waitForRequest(remote.counts, "/img.png");
  await waitForRequest(remote.counts, "/frame.html");

  // Isolation: the frame, on its own origin, can read neither the app's storage nor its DOM.
  const isolated = await frameFor(page, "/frame.html");
  await isolated.waitForLoadState();
  const probe = await isolated.evaluate(async () => {
    const outcome = (read) => {
      try {
        return String(read());
      } catch {
        return "threw";
      }
    };
    return {
      parentStorage: outcome(() => window.parent.localStorage),
      parentDocument: outcome(() => window.parent.document),
      topSpike: outcome(() => window.top.pkmSpike),
      topHacked: outcome(() => window.top.hacked),
      ownSettings: localStorage.getItem("pkm-settings"),
      databases: (await indexedDB.databases()).length,
    };
  });
  assert.equal(probe.parentStorage, "threw", "the frame cannot read the app's localStorage");
  assert.equal(probe.parentDocument, "threw", "the frame cannot read the app's document");
  assert.ok(["threw", "undefined"].includes(probe.topSpike), "the frame cannot see the app's globals");
  assert.equal(probe.topHacked, "threw", "the frame cannot read the top window");
  assert.equal(probe.ownSettings, null, "the frame has its own storage, without the app's settings");
  assert.equal(probe.databases, 0, "the frame has no IndexedDB databases");
  // The same probe means something only if the app's own storage holds data.
  const appStorage = await page.evaluate(async () => ({
    settings: localStorage.getItem("pkm-settings") !== null,
    databases: (await indexedDB.databases()).length,
  }));
  assert.ok(appStorage.settings, "the app's own localStorage holds its settings");
  assert.equal(await page.evaluate(() => window.hacked), undefined, "the app page was not touched");

  // Canvas: a link card asks its site for nothing until "Show the page here"; then the page is in
  // an inert frame, with an "Open in browser" button.
  await openFromExplorer(page, "Board.canvas");
  const pageCard = page.locator(".canvas-page");
  await pageCard.waitFor();
  assert.equal(remote.counts["/page.html"] ?? 0, 0, "the card asked its site for nothing");
  await pageCard.getByRole("button", { name: "Show the page here" }).click();
  await page.locator(".canvas-web").waitFor();
  const cardFrame = page.locator(`.canvas-web iframe.web-embed-frame.inert[src="${remote.origin}/page.html"]`);
  await waitUntil(async () => (await cardFrame.count()) === 1, "the link card's inert frame");
  await waitForRequest(remote.counts, "/page.html");
  assert.equal(await page.locator(".canvas-web").getByRole("button", { name: "Open in browser" }).count(), 1);

  await openFromExplorer(page, "Artifact runtime.md");
  const runtime = page.getByRole("region", { name: "Counter fixture" });
  await runtime.getByRole("button", { name: "Run artifact" }).waitFor();
  assert.equal(await runtime.getByText("Guest globals isolated", { exact: true }).count(), 0, "source waits for Run");
  await runtime.getByRole("button", { name: "Run artifact" }).click();
  await runtime.getByText("Guest globals isolated", { exact: true }).waitFor();
  await runtime.getByRole("button", { name: "Write one record" }).click();
  await runtime.getByText("State saved", { exact: true }).waitFor();
  const savedArtifact = await page.evaluate(async () => new TextDecoder().decode(
    (await window.pkmSpike.store.read("Artifact runtime.md")).bytes,
  ));
  assert.match(savedArtifact, /"v":\{"counter":1\}/);
  assert.equal(remote.counts["/artifact-network.png"] ?? 0, 0, "artifact HTML never loads remote resources");
  const profile = page.getByRole("region", { name: "Profile fixture" });
  await profile.getByRole("button", { name: "Run artifact" }).click();
  await profile.getByText("Offline profile rendered", { exact: true }).waitFor();
  const watchdog = page.getByRole("region", { name: "Watchdog fixture" });
  await watchdog.getByRole("button", { name: "Run artifact" }).click();
  await watchdog.getByText("The artifact stopped.", { exact: false }).waitFor({ timeout: 8_000 });
  await runtime.getByText("State saved", { exact: true }).waitFor();

  // Off: a new context with remote content off. Nothing loads until Load is clicked.
  const offContext = await browser.newContext({ viewport });
  await offContext.addInitScript(([key, value]) => {
    // Frames run this script too; only the app's own page sets its settings.
    if (window.top === window.self) localStorage.setItem(key, value);
  }, [SETTINGS_KEY, JSON.stringify({ loadRemote: false })]);
  await blockYouTube(offContext, stats);
  const offPage = await openPage(offContext, app.url, pages);
  await populate(offPage, remote.origin);
  for (const path of Object.keys(remote.counts)) delete remote.counts[path];
  stats.youtube = 0;

  await openFromExplorer(offPage, "Embeds.md");
  await offPage.locator(".note-header[data-path='Embeds.md']").waitFor({ state: "attached" });
  await waitUntil(async () => (await offPage.locator(".web-embed-off").count()) === 2, "two placeholders");
  assert.equal(await offPage.locator("iframe.web-embed-frame").count(), 0, "no frame in the note");
  assert.equal(await offPage.locator("img[data-remote-image]").count(), 0, "no remote image element");
  assert.equal(await offPage.locator(`span.att-remote a[href="${remote.origin}/img.png"]`).count(), 1, "the image is a link");
  assert.deepEqual(remote.counts, {}, "the note requested nothing from the synthetic server");

  await openFromExplorer(offPage, "Board.canvas");
  await offPage.locator(".canvas-page").waitFor();
  assert.equal(await offPage.locator(".canvas-node iframe").count(), 0, "no frame on the canvas");
  await offPage.waitForTimeout(1000);
  assert.deepEqual(remote.counts, {}, "nothing was requested from the synthetic server while off");
  assert.equal(stats.youtube, 0, "nothing was requested from YouTube while off");

  // Load on the card: only its page is requested.
  await offPage.locator(".canvas-page").getByRole("button", { name: "Load", exact: true }).click();
  await waitForRequest(remote.counts, "/page.html");
  await offPage.locator(`.canvas-web iframe.web-embed-frame[src="${remote.origin}/page.html"]`).waitFor();
  assert.deepEqual(Object.keys(remote.counts), ["/page.html"], "click-to-load requested only the clicked page");

  // Settings: the remote content switch is off.
  await offPage.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = offPage.getByRole("region", { name: "Settings" });
  await settings.waitFor();
  await settings.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Privacy", exact: true }).click();
  const toggle = settings.getByRole("switch", { name: "Load remote content (images and web embeds)" });
  assert.equal(await toggle.getAttribute("aria-checked"), "false", "the remote content switch is off");
  await settings.getByRole("button", { name: "Close settings" }).click();
  await settings.waitFor({ state: "detached" });

  for (const entry of pages) {
    assert.deepEqual(entry.errors.map(String), [], "no page errors");
    assert.deepEqual(entry.violations, [], "no Content Security Policy violation");
  }
  await offContext.close();
  await context.close();
  console.log(
    `web embeds: raw iframe sandbox and isolation, YouTube and image embeds, javascript: refused, `
    + `canvas link card, remote-off placeholders, artifact state writes, offline profile and watchdog passed`,
  );
} finally {
  await browser.close();
  app.server.close();
  remote.server.close();
}
