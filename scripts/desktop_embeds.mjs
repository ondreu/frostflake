#!/usr/bin/env node
// Web embeds in the native desktop window, through tauri-driver and
// WebKitWebDriver on Linux: a raw iframe in a note renders as a sandboxed
// frame with the expected src and sandbox, and the frame's script cannot
// reach the app (no Tauri globals, no parent access, IPC refused). A canvas
// link card is a card with the page's own title until the page is asked for;
// then it shows an inert frame. A YouTube card plays from the page the app
// serves to itself, because YouTube refuses the window's own address. With remote content off ("loadRemote":
// false in localStorage) the note shows a Load placeholder and no request is
// made. A synthetic server on 127.0.0.1 serves the frame pages and counts
// every request by path. Everything is synthetic and generated here.
//
// Example, from the repository root, inside a disposable graphical session:
//   npm --prefix apps/desktop run build
//   cargo build --locked --features custom-protocol --manifest-path apps/desktop/src-tauri/Cargo.toml
//   tauri-driver &   # listens on 127.0.0.1:4444
//   node scripts/desktop_embeds.mjs apps/desktop/src-tauri/target/debug/pkm-desktop
import { ARRIVE } from "./desktop_still.mjs";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile, chmod } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [desktopBinary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary, "usage: desktop_embeds.mjs PKM_DESKTOP");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const EMBED_SANDBOX = "allow-scripts allow-same-origin allow-popups allow-forms";
const SETTINGS_KEY = "pkm-settings";

// Synthetic frame pages. Only generated text: no fixtures from elsewhere.
const pages = {
  "/frame.html": "<!doctype html><meta charset=\"utf-8\"><title>Synthetic frame</title><p>Synthetic frame.</p>",
  "/page.html": "<!doctype html><meta charset=\"utf-8\"><title>Synthetic page</title><p>Synthetic page.</p>",
};
const requests = {};
const server = createServer((request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  requests[path] = (requests[path] ?? 0) + 1;
  if (Object.hasOwn(pages, path)) {
    response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(pages[path]);
  } else {
    response.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

async function webdriver(method, path, body) {
  const response = await fetch(`${driver}${path}`, {
    method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`);
  return value;
}

class Window {
  constructor(id) {
    this.id = id;
  }
  call(method, path, body) {
    return webdriver(method, `/session/${this.id}${path}`, body);
  }
  async css(selector) {
    const found = await this.call("POST", "/element", { using: "css selector", value: selector });
    if (!found?.[ELEMENT]) throw new Error(`Unexpected element for ${selector}: ${JSON.stringify(found)}`);
    return found[ELEMENT];
  }
  async click(element) {
    // WebKitWebDriver does not scroll nested scroll areas (the context panel)
    // before its interactability check, so bring the element into view first.
    // Right after the page loaded, the lists beside it still move: a person waits, too.
    for (let tries = 0; ; tries += 1) {
      await this.call("POST", "/execute/sync", {
        script: `${ARRIVE} arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' });`,
        args: [{ [ELEMENT]: element }],
      });
      try { return await this.call("POST", `/element/${element}/click`, {}); } catch (error) {
        if (!/intercepted/.test(error.message)) throw error;
        if (tries === 20) throw new Error(`covered by ${await this.run(`
          const box = arguments[0].getBoundingClientRect(), top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return JSON.stringify(box) + " " + (top?.outerHTML.slice(0, 300) ?? "nothing")`, { [ELEMENT]: element })}`);
      }
      await new Promise((done) => setTimeout(done, 200));
    }
  }
  run(script, ...args) {
    return this.call("POST", "/execute/sync", { script, args });
  }
  runAsync(script, ...args) {
    return this.call("POST", "/execute/async", { script, args });
  }
  async until(script, ...args) {
    for (let attempt = 0; attempt < 100; attempt++) {
      // A click can reload the page while we poll; those errors mean "not yet".
      let value;
      try { value = await this.run(script, ...args); } catch (error) {
        if (!/no such frame|before the unload event|stale element/.test(String(error))) throw error;
      }
      if (value) return value;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`Timed out waiting for ${script}`);
  }
  /** Clicks a file or folder in the explorer by its path (the row's title). */
  async open(path) {
    await this.click(await this.css(`nav[aria-label="Files"] button[title="${path}"]`));
  }
  /** Page and console errors are kept from the start of each page load. */
  async captureErrors() {
    await this.run(`
      window.__pageErrors = [];
      window.addEventListener("error", (event) => window.__pageErrors.push(String(event.message)));
      window.addEventListener("unhandledrejection", (event) => window.__pageErrors.push("unhandled: " + String(event.reason)));
      const logError = console.error;
      console.error = (...args) => {
        window.__pageErrors.push("console: " + args.map(String).join(" "));
        logError.apply(console, args);
      };
    `);
  }
}

const CLIP = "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";
const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-embeds-"));
const vault = join(workspace, "vault");
let session;
try {
  await mkdir(vault, { recursive: true });
  await writeFile(join(vault, "Embeds.md"), [
    `<iframe src="${origin}/frame.html" title="Synthetic frame"></iframe>`,
    "",
  ].join("\n"));
  // One second of a test picture, 32×32, VP8.
  await writeFile(join(vault, "clip.webm"), Buffer.from(CLIP, "base64"));
  await writeFile(join(vault, "Clip.md"), "![[clip.webm]]\n");
  await writeFile(join(vault, "Board.canvas"), `${JSON.stringify({
    nodes: [
      { id: "l1", type: "link", url: `${origin}/page.html`, x: 0, y: 0, width: 400, height: 300 },
      // No video has this name; only the address of its frame is checked.
      { id: "y1", type: "link", url: "https://youtu.be/AAAAAAAAAAA?t=5", x: 0, y: 340, width: 400, height: 260 },
      { id: "t1", type: "text", text: "Synthetic note", x: 450, y: 0, width: 200, height: 100 },
    ],
    edges: [],
  }, null, 2)}\n`);

  await writeFile(join(vault, "Artifact runtime.md"), [
    '```artifact html title="Native artifact fixture"',
    '<p id="probe">Pending</p>',
    '<script>',
    '// Some names exist only to say why they do not work; none may reach the app.',
    'const absent = [typeof parent, typeof top, typeof indexedDB, typeof XMLHttpRequest, typeof WebSocket, typeof Worker, typeof importScripts,',
    '  typeof __TAURI_INTERNALS__, typeof __TAURI__, typeof ipc].every(value => value === "undefined");',
    'const throws = call => { try { call(); return false; } catch { return true; } };',
    'const refused = [() => fetch("/"), () => open("/"), () => localStorage.getItem("a"), () => localStorage.setItem("a", "b"), () => sessionStorage.getItem("a")].every(throws);',
    'document.getElementById("probe").textContent = absent && refused && location.href === "about:artifact"',
    '  ? "Guest globals isolated" : "Guest globals exposed";',
    '</script>',
    '```', "",
  ].join("\n"));

  const wrapper = join(workspace, "pkm-desktop-embeds");
  await writeFile(wrapper, `#!/bin/sh\nexec '${desktopBinary}' '${vault}'\n`);
  await chmod(wrapper, 0o755);

  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  const window = new Window(session);
  await window.until(`return document.querySelector('nav[aria-label="Files"] button[title="Embeds.md"]') !== null`);
  // The webview keeps its storage between runs: start from the default settings (remote content on).
  await window.run(`localStorage.removeItem(${JSON.stringify(SETTINGS_KEY)}); localStorage.removeItem("pkm-explorer-open")`);
  await window.call("POST", "/refresh", {});
  await window.until(`return document.querySelector('nav[aria-label="Files"] button[title="Embeds.md"]') !== null`);
  await window.captureErrors();

  // 0. A video in a note plays. WebKitGTK's player opens no address of the app's own.
  await window.open("Clip.md");
  assert.ok(await window.until(`
    const video = document.querySelector("video.att-media");
    if (!video) return document.querySelector(".file-row:not(.att-pending)") ? "refused" : null;
    return video.readyState >= 1 && video.videoWidth === 32 ? "plays" : null;
  `) === "plays", "a video in a note plays");

  // 1. The note's raw iframe is a sandboxed web embed that loads from the synthetic server.
  await window.open("Embeds.md");
  await window.until(`return document.querySelector('.preview .ProseMirror') !== null || document.querySelector('.note-header') !== null`);
  const frameInfo = await window.until(`
    const frame = document.querySelector('iframe.web-embed-frame');
    return frame ? { src: frame.getAttribute('src'), sandbox: frame.getAttribute('sandbox'),
      title: frame.getAttribute('title') } : null;
  `);
  assert.equal(frameInfo.src, `${origin}/frame.html`, "note frame src");
  assert.equal(frameInfo.sandbox, EMBED_SANDBOX, "note frame sandbox");
  assert.equal(frameInfo.title, "Synthetic frame", "note frame title");
  for (let attempt = 0; attempt < 100 && !requests["/frame.html"]; attempt++) {
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.equal(requests["/frame.html"], 1, `the server got /frame.html: ${JSON.stringify(requests)}`);

  // 2. Inside the frame: no Tauri globals, no parent access, IPC refused.
  const frameElement = await window.css("iframe.web-embed-frame");
  await window.call("POST", "/frame", { id: { [ELEMENT]: frameElement } });
  const inFrame = await window.run(`
    const tryRead = (read) => { try { return { value: typeof read() }; } catch (error) { return { threw: error.name }; } };
    return {
      origin: location.origin,
      tauriInternals: typeof window.__TAURI_INTERNALS__,
      tauri: typeof window.__TAURI__,
      ipc: typeof window.ipc,
      parentInternals: tryRead(() => window.parent.__TAURI_INTERNALS__),
      parentDocument: tryRead(() => window.parent.document),
    };
  `);
  assert.equal(inFrame.origin, origin, "the frame runs at its own origin");
  assert.equal(inFrame.tauriInternals, "undefined", "frame: __TAURI_INTERNALS__");
  assert.equal(inFrame.tauri, "undefined", "frame: __TAURI__");
  assert.equal(inFrame.ipc, "undefined", "frame: ipc");
  assert.ok(inFrame.parentInternals.threw, `frame: reading parent.__TAURI_INTERNALS__ throws: ${JSON.stringify(inFrame.parentInternals)}`);
  assert.ok(inFrame.parentDocument.threw, `frame: reading parent.document throws: ${JSON.stringify(inFrame.parentDocument)}`);

  // The IPC probe: the same invoke request, to both forms of the Tauri IPC address.
  // A probe that neither resolves nor rejects within 10 s is recorded as pending:
  // Tauri 2 (`Webview::on_message`, tauri 2.13) drops a request whose
  // Tauri-Invoke-Key is not the per-launch key injected into the app's own
  // frame, and never answers it; with the key, a request whose Origin is not
  // the app's would be refused by the ACL, since no capability grants remote
  // URLs. Either way the command never runs and nothing comes back.
  const probe = (url) => `
    const done = arguments[arguments.length - 1];
    const url = ${JSON.stringify(url)};
    let settled = false;
    const finish = (result) => { if (!settled) { settled = true; done(result); } };
    setTimeout(() => finish({ url, pending: "no response or rejection within 10 s" }), 10000);
    fetch(url, {
      method: "POST", body: "{}",
      headers: { "Content-Type": "application/json", "Tauri-Callback": "1", "Tauri-Error": "2", "Tauri-Invoke-Key": "x" },
    }).then(
      async (response) => finish({ url, status: response.status, ok: response.ok, body: (await response.text()).slice(0, 200) }),
      (error) => finish({ url, rejected: String(error) }),
    );
  `;
  const ipcProbes = [];
  for (const url of ["ipc://localhost/current_vault", "http://ipc.localhost/current_vault"]) {
    ipcProbes.push(await window.runAsync(probe(url)));
  }
  console.log(`IPC probes: ${JSON.stringify(ipcProbes)}`);
  for (const result of ipcProbes) {
    const refused = result.rejected !== undefined || result.pending !== undefined
      || (result.status !== undefined && !(result.status >= 200 && result.status < 300));
    assert.ok(refused, `IPC probe must be refused: ${JSON.stringify(result)}`);
  }
  await window.call("POST", "/frame", { id: null });

  await window.open("Artifact runtime.md");
  assert.ok(await window.until(`
    return document.querySelector('.artifact-runner[aria-label="Native artifact fixture"] button') !== null;
  `));
  assert.equal(await window.run(`
    return document.querySelector('.artifact-runner[aria-label="Native artifact fixture"] .artefact-frame') !== null;
  `), false, "native artifact waits for Run");
  await window.click(await window.css('.artifact-runner[aria-label="Native artifact fixture"] button'));
  await window.until(`
    return document.querySelector('.artifact-runner[aria-label="Native artifact fixture"] .artefact-frame')
      ?.textContent.includes('Guest globals isolated');
  `);

  // 3. The canvas link card shows an inert frame of the linked page by itself; the app reads only
  // public addresses, so for a page of this device it does not know whether it may be framed.
  await window.open("Board.canvas");
  // On Linux the pages stand beside the board (canvas-floats.ts), not inside their cards.
  const player = await window.until(`return document.querySelector('.canvas-floats iframe[src*="/youtube/"]')?.getAttribute('src')`);
  assert.match(player, /^http:\/\/127\.0\.0\.1:\d+\/youtube\/AAAAAAAAAAA\?start=5$/, "the player's own page");
  const held = await (await fetch(player)).text();
  assert.match(held, /src="https:\/\/www\.youtube-nocookie\.com\/embed\/AAAAAAAAAAA\?/, "it holds that one video");
  assert.equal((await fetch(new URL("/", player))).status, 404, "and nothing else is served");
  const card = await window.until(`
    const frame = document.querySelector('.canvas-floats iframe.web-embed-frame[src$="/page.html"]');
    return frame ? { src: frame.getAttribute('src'), className: frame.className } : null;
  `);
  assert.equal(card.src, `${origin}/page.html`, "canvas card src");
  assert.ok(card.className.split(" ").includes("inert"), `canvas card frame is inert: ${card.className}`);
  assert.deepEqual(await window.run(`return window.__pageErrors.slice()`), [], "page or console errors before reload");

  // 4. With remote content off, the note shows a Load placeholder and no request is made.
  await window.run(`
    const settings = JSON.parse(localStorage.getItem(${JSON.stringify(SETTINGS_KEY)}) ?? "{}");
    localStorage.setItem(${JSON.stringify(SETTINGS_KEY)}, JSON.stringify({ ...settings, loadRemote: false }));
  `);
  await window.call("POST", "/refresh", {});
  await window.until(`return document.querySelector('nav[aria-label="Files"] button[title="Embeds.md"]') !== null`);
  await window.captureErrors();
  await window.open("Embeds.md");
  await window.until(`return document.querySelector('figure.web-embed .web-embed-off') !== null`);
  assert.equal(await window.run(`return document.querySelector('iframe.web-embed-frame') === null`), true,
    "no frame while remote content is off");
  const countBefore = requests["/frame.html"] ?? 0;
  await new Promise((done) => setTimeout(done, 1000));
  assert.equal(requests["/frame.html"] ?? 0, countBefore, "no request after 1 s with remote content off");
  assert.deepEqual(await window.run(`return window.__pageErrors.slice()`), [], "page or console errors after reload");

  console.log(JSON.stringify({
    note_frame: frameInfo,
    frame_probe: inFrame,
    ipc_probes: ipcProbes,
    canvas_card: card,
    requests_by_path: requests,
  }, null, 2));
  console.log(`desktop embeds: note frame sandboxed and loaded, frame cut off from the app, IPC refused, `
    + `canvas card inert, no request with remote content off, passed.`);
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  server.close();
}
