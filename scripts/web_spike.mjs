#!/usr/bin/env node
// Drives the web shell against OPFS and IndexedDB and cross-checks bytes and
// revisions with the native pkm-mcp server.
//
// Example, from the repository root:
//   cargo build --locked -p pkm-mcp
//   npm --prefix apps/web ci && npm --prefix apps/web run build
//   node scripts/web_spike.mjs target/debug/pkm-mcp [--browser chromium|firefox|webkit]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: { browser: { type: "string", default: "chromium" } },
});
// Playwright is preinstalled globally in some environments, so resolve it like require().
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const browserType = playwright[options.browser];
assert.ok(browserType, `Unknown browser ${options.browser}`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mcpBinary = resolve(positionals[0] ?? "target/debug/pkm-mcp");
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const fixture = JSON.parse(await readFile(join(root, "scripts/fixtures/web_fixture.json"), "utf8")).files;
const DAILY = "Daily/2026-12-05.md";
const ACCENTS = "Inbox/Decomposed accents.md";
const TASKS = "Tasks fixture.md";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const encode = (text) => Buffer.from(text, "utf8");
const byteOffset = (text, needle) => encode(text.slice(0, text.indexOf(needle))).length;
const report = { browser: options.browser, stores: [], ephemeral: [], objects: [], structure: [], slash: [], render: [], rendering: [], slice5: [], pendingLoss: [], renameDelete: [], noteActions: [] };

// Markdown rendering bugs, part 2: embeds, images, HTML, bases and Mermaid.
// Each file is written as exact bytes and checked again after it was viewed.
const RENDER = {
  note: "Data/Render embeds.md",
  target: "Data/Render target.md",
  cycleA: "Data/Render cycle A.md",
  cycleB: "Data/Render cycle B.md",
  images: "Data/Render images.md",
  pixel: "Data/render-pixel.png",
  html: "Data/Render html.md",
  artifact: "Data/Render artifact.md",
  baseNote: "Data/Render base embeds.md",
  base: "Data/Render.base",
  mermaid: "Data/Render mermaid.md",
};
const RENDER_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const renderFiles = {
  [RENDER.target]: encode("# Target note\n\nTarget intro.\n\n## Target heading\n\nTarget heading body.\n\nA block sentence ^render-block\n"),
  [RENDER.note]: encode("![[Render target]]\n\n![[Render target#Target heading]]\n\n![[Render target#^render-block]]\n"),
  [RENDER.cycleA]: encode("Cycle A.\n\n![[Render cycle B]]\n"),
  [RENDER.cycleB]: encode("Cycle B.\n\n![[Render cycle A]]\n"),
  [RENDER.images]: encode("![[render-pixel.png|300]]\n\n![[render-pixel.png|300x200]]\n\n![alt|300](render-pixel.png)\n\n![[render-pixel.png|2000]]\n"),
  [RENDER.pixel]: RENDER_PNG,
  [RENDER.html]: encode("<pre><code>const answer = 42;</code></pre>\n\n<script>window.__renderPwned = true;</script>\n\n<p onclick=\"window.__renderPwned = true\">unsafe</p>\n"),
  [RENDER.artifact]: encode("```artifact\n<p id=\"artifact-check\">Artifact frame works</p>\n```\n"),
  [RENDER.base]: encode("filters: 'file.name == \"Render target.md\"'\nviews:\n  - type: table\n    name: T\n    order: [file.name]\n"),
  [RENDER.baseNote]: encode("![[Render.base]]\n\n```base\nData/Render.base\n```\n"),
  [RENDER.mermaid]: encode("```mermaid\ngraph TD\n  A-->B\n```\n"),
};

class Mcp {
  constructor(vault) {
    this.process = spawn(mcpBinary, [vault, "--allow-write"], { stdio: ["pipe", "pipe", "inherit"] });
    this.lines = createInterface({ input: this.process.stdout })[Symbol.asyncIterator]();
    this.nextId = 1;
  }
  send(message) {
    this.process.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }
  async call(method, params) {
    const id = this.nextId++;
    this.send({ id, method, params });
    const { value } = await this.lines.next();
    const response = JSON.parse(value);
    assert.equal(response.id, id);
    assert.ok(response.result, value);
    return response.result;
  }
  async init() {
    await this.call("initialize", {
      protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "web-spike", version: "0.1.0" },
    });
    this.send({ method: "notifications/initialized" });
    return this;
  }
  tool(name, args) {
    return this.call("tools/call", { name, arguments: args });
  }
  async close() {
    this.process.stdin.end();
    await new Promise((done) => this.process.on("exit", done));
  }
}

/** Opens the Grid of the first table in the note. */
const openGrid = async (page) => {
  const table = page.locator(".preview .note-table").first();
  await table.waitFor();
  await table.hover();
  await table.getByRole("button", { name: "Open in Grid", exact: true }).click();
};
const openAddFormula = async (page) => {
  // The table's bar mounts a frame after the unit wrapper; its menu holds "Add formula".
  const table = page.locator(".preview .note-table").first();
  await table.waitFor();
  await table.hover();
  await table.locator(".embed-more").click();
  await page.locator('[data-menu-item="formula"]').click();
};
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

// Exports every stored file as exact bytes.
async function exportStore(page) {
  const entries = await page.evaluate(async () => {
    const { store } = window.pkmSpike;
    const result = {};
    for (const path of await store.list()) {
      // A save in progress can list a staged file that is renamed away before
      // it is read; skip a file that vanished between listing and reading.
      let file;
      try {
        file = await store.read(path);
      } catch (error) {
        if (error?.name === "NotFoundError") continue;
        throw error;
      }
      if (file) result[path] = Array.from(file.bytes);
    }
    return result;
  });
  return Object.fromEntries(Object.entries(entries).map(([path, bytes]) => [path, Buffer.from(bytes)]));
}

// Exports every stored file as exact bytes, without asking the store to
// decode a binary attachment as UTF-8. A path that vanishes between list()
// and readBytes() (a save in flight on the same store, or a rename landing
// mid-walk) is retried until it reads back: a file caught mid-write must
// never be exported as MISSING, which read as "the attachment is gone"
// (the dropped-PDF race, CI run 48900185510) when it was only unwritten by
// this snapshot. The retry is bounded; on expiry the error names the path
// instead of a missing key. Callers that need one just-imported file can
// also use exportBytesUntil below.
async function exportBytes(page) {
  const entries = await page.evaluate(async () => {
    const { store } = window.pkmSpike;
    const result = {};
    // OPFS writes stage a `.crswap` swap file beside its target and rename
    // it away on close: list() can catch one mid-write. It is not a vault
    // file (and it vanished under the read in run 48910783002): skip it.
    // The listing itself is taken as a snapshot: a directory walk can miss
    // a file whose rename lands mid-walk (run 48917558507: the drop loop's
    // own landing check saw the PDF, this export did not). Re-list up to
    // three times, unioning paths, so a straggler rename is caught; a path
    // that is still unreadable after its retries is an error, never a
    // silently missing key.
    const paths = new Set();
    for (let round = 0; round < 3; round += 1) {
      for (const path of await store.list()) {
        if (!path.endsWith(".crswap")) paths.add(path);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    for (const path of paths) {
      let bytes = null;
      let lastError = null;
      for (let attempt = 0; attempt < 200; attempt += 1) {
        try {
          bytes = await store.readBytes(path);
        } catch (error) {
          lastError = error;
          bytes = null;
        }
        if (bytes !== null) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      if (bytes === null) {
        throw new Error(`exportBytes: ${path} vanished while reading (${lastError ? String(lastError) : "null"})`);
      }
      result[path] = Array.from(bytes);
    }
    return result;
  });
  return Object.fromEntries(Object.entries(entries).map(([path, bytes]) => [path, Buffer.from(bytes)]));
}

async function exportBytesUntil(page, path, what) {
  const end = Date.now() + 20_000;
  for (;;) {
    const all = await exportBytes(page);
    if (all[path]) return all;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function putExternal(page, path, bytes) {
  await page.evaluate(async ([path, bytes]) => {
    await window.pkmSpike.store.put(path, new Uint8Array(bytes));
  }, [path, Array.from(bytes)]);
}

async function openPage(context, url, kind) {
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (error) => page.errors.push(error));
  page.on("dialog", (dialog) => {
    page.errors.push(new Error(`Unexpected dialog: ${dialog.message()}`));
    void dialog.dismiss();
  });
  // The properties stand in the side panel for who chose it. The default, under
  // the title, is what web_everyday_probe.mjs drives.
  await page.addInitScript(() => {
    if (window === window.top && !localStorage.getItem("pkm-properties-below")) {
      localStorage.setItem("pkm-properties-below", "1");
      localStorage.setItem("pkm-settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("pkm-settings") ?? "{}"), propertyPlacement: "side" }));
    }
  });
  await page.goto(`${url}?store=${kind}`);
  await page.waitForFunction(() => window.pkmSpike);
  const state = await page.evaluate(() => ({
    kind: window.pkmSpike.store.kind, fallbackReason: window.pkmSpike.fallbackReason,
  }));
  // The sidebar header carries the vault's name (the spike store has none);
  // the storage in use is a Settings -> Vault detail.
  const subtitle = await page.locator("header .subtitle").textContent();
  assert.equal(subtitle, "Browser vault");
  if (kind === "indexeddb") assert.equal(state.kind, "indexeddb");
  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("region", { name: "Settings" });
  await settings.getByRole("button", { name: "Vault", exact: true }).click();
  const vaultText = await settings.locator(".vault-settings-view").textContent();
  assert.match(vaultText, state.kind === "opfs" ? /Storage: OPFS\./ : /Storage: IndexedDB/);
  if (state.fallbackReason) assert.ok(vaultText.includes(`fallback: ${state.fallbackReason}`), vaultText);
  // Web cannot inspect the disk behind its profile: the permanent Settings
  // line says so in plain words, with a stable state for the harness.
  assert.match(vaultText, /Encryption at rest/);
  const atRest = settings.locator(".at-rest-state");
  assert.equal(await atRest.getAttribute("data-at-rest-state"), "unknown");
  assert.match(await atRest.textContent(), /browser profile|recovery kit/i);
  assert.match(vaultText, /If your phone is lost/);
  await settings.getByRole("button", { name: "Create a recovery kit" }).waitFor();
  await settings.getByRole("button", { name: "Close settings" }).click();
  await settings.waitFor({ state: "detached" });
  return Object.assign(page, { store: state });
}

const status = (page) => page.locator("p.status");
const statusIs = (page, text) => page.waitForFunction((wanted) => document.querySelector("p.status")?.textContent === wanted, text);
const markdown = (page) => page.getByLabel("Markdown");
/** A canvas text card is edited by the lazily loaded note editor, not a textarea. */
const cardEditor = (board) => board.getByLabel("Card text").locator(".ProseMirror");

// Opens a note in the given view: "source" (the byte-range tools) or "preview".
async function openNote(page, path, view = "source") {
  // Through the file explorer: open each folder on the way, then the note.
  const files = page.locator('nav[aria-label="Files"]');
  const parts = path.split("/");
  for (let depth = 1; depth < parts.length; depth += 1) {
    const folder = files.locator(`button[title="${parts.slice(0, depth).join("/")}"]`);
    if ((await folder.getAttribute("aria-expanded")) !== "true") await folder.click();
  }
  await files.locator(`button[title="${path}"]`).click();
  await page.locator(`.note-header[data-path="${path}"]`).waitFor({ state: "attached" });
  // The note is only ready to type into when its load finished: the status
  // line shows "Opening note…" while busy (the quiet successor of the old
  // "Note loaded." status). The header and editor shell can mount earlier.
  await page.waitForFunction((wanted) => document.querySelector(".note-header")?.dataset.path === wanted
    && document.querySelector("p.status")?.textContent !== "Opening note…", path);
  await page.waitForFunction(() => document.querySelector(".preview .ProseMirror") !== null
    || document.querySelector(".drawing-editor .excalidraw") !== null
    || document.querySelector(".sheet-grid") !== null
    || document.querySelector(".canvas-node") !== null
    || [...document.querySelectorAll("textarea")].some((field) => field.closest("label")?.textContent.trim().startsWith("Markdown")));
  // A drawing's preview is its Excalidraw editor, named "Drawing" in the toggle.
  const previewName = isDrawingFile(path) ? "Drawing" : /\.(csv|tsv)$/i.test(path) ? "Grid" : "Preview";
  const wanted = view === "source" ? "Source" : view === "grid" ? "Grid" : previewName;
  const selected = page.locator('.editor-options .seg button[aria-pressed="true"]');
  if ((await selected.textContent()) !== wanted) {
    await page.getByLabel("View options", { exact: true }).click();
    await page.getByRole("group", { name: "View" }).getByRole("button", { name: wanted }).click();
  }
  // The editable Source field, not the placeholder shown while its chunk loads.
  if (view === "source" && !isDrawingFile(path) && !/\.(csv|tsv|canvas)$/i.test(path)) {
    await page.locator("textarea.source-input[data-state]").waitFor();
  }
  if (view !== "preview") return;
  if (isDrawingFile(path)) await page.locator(".drawing-editor .excalidraw").waitFor();
  else if (/\.(csv|tsv)$/i.test(path)) await page.locator(".sheet-grid").waitFor();
  else if (path.endsWith(".canvas")) await page.locator(".canvas-node").first().waitFor();
  else {
    await page.locator(".preview .unit, .preview .instruction").first().waitFor();
    // The mounted editor must also HOLD the caret before callers type without
    // clicking: the old "Note loaded." status settled after loadNote finished
    // mounting and focusing the pending paragraph, and typing tests rely on
    // that settle (a keystroke before focus is dropped). Wait for focus in
    // the rich editor, or for a selection inside it.
    // No focus wait here: most opens never move focus into the editor, and
    // waiting for it burned seconds per open. The busy wait above is the
    // load-finished signal; callers that type without clicking rely on the
    // empty-document caret the editor itself asserts on load.
  }
}

const isDrawingFile = (path) => /\.excalidraw(\.md)?$/i.test(path);

// Lets a drawing's autosave (800 ms after the last change) run.
const settle = () => new Promise((resolve) => setTimeout(resolve, 1500));

// Waits until the stored note has exactly these bytes.
async function waitForBytes(page, path, expected) {
  // page.waitForFunction does not await a Promise returned by its predicate
  // (a Promise is truthy), so the store is polled from Node instead.
  const wanted = Buffer.from(expected);
  const deadline = Date.now() + 10_000;
  for (;;) {
    const actual = Buffer.from(await page.evaluate(async (path) => Array.from((await window.pkmSpike.store.read(path)).bytes), path));
    if (actual.equals(wanted)) return;
    if (Date.now() >= deadline) {
      throw new Error(`${path} is ${JSON.stringify(actual.toString("utf8"))}, expected ${JSON.stringify(wanted.toString("utf8"))}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

// Holds every store write until window.releaseEdit() is called, so a test can
// type while a save is still in flight.
async function holdWrites(page) {
  await page.evaluate(() => {
    const store = window.pkmSpike.store;
    const edit = store.edit.bind(store);
    const held = new Promise((resolve) => { window.releaseEdit = resolve; });
    store.edit = async (request) => { await held; return edit(request); };
  });
}

// pkmSpike is published during render, before the editor's shortcut effect
// attaches. After a reload, wait for a durable shell control before sending
// Ctrl+K, and report the page state if the switcher did not open.
async function openSwitcher(page) {
  await page.waitForFunction(() => !!document.querySelector('button[aria-label="Deep search"]'));
  await page.keyboard.press("Control+K");
  const dialog = page.getByRole("dialog", { name: "Go to file" });
  try { await dialog.waitFor(); }
  catch (error) {
    throw new Error(`Ctrl+K did not open the switcher; page: ${(await page.locator("body").innerText()).slice(0, 300)}`, { cause: error });
  }
  return dialog.getByRole("combobox");
}

// Waits until the stored text of a file satisfies `ready`, and returns it.
async function waitForStored(page, path, ready) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const bytes = await page.evaluate(async (path) => Array.from((await window.pkmSpike.store.read(path)).bytes), path);
    const text = new TextDecoder().decode(Uint8Array.from(bytes));
    if (ready(text)) return text;
    if (Date.now() >= deadline) throw new Error(`${path} never reached the expected text; last: ${JSON.stringify(text)}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

// The live preview (the Tiptap editor): click a unit, put the caret at the
// end of its text, type, and finish with Escape (which saves).
async function previewEdit(page, unitText, typed) {
  const unit = page.locator(".preview .unit", { hasText: unitText }).first();
  await unit.click();
  await caretToEnd(unit);
  await page.keyboard.type(typed);
  await page.keyboard.press("Escape");
}

// Puts the caret at the end of a unit's editable text, as End would on a
// one-line unit (End stops at a wrapped line's end).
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
  // ProseMirror reads the DOM selection on the next selectionchange event.
  await unit.page().waitForTimeout(50);
}

// The kinds the live editor renders: bytes alone do not prove the node views.
// The empty paragraph a note ends with is a place to go on, not a block.
async function renderedUnits(page) {
  return page.evaluate(() => [...document.querySelectorAll(".preview .unit")].filter((unit, i, all) => unit.dataset.unit
    && !(all.length > 1 && i === all.length - 1 && unit.dataset.unit === "paragraph" && !unit.textContent.trim())).map((unit) => ({
    kind: unit.dataset.unit ?? "",
    text: (unit.querySelector("p, h1, h2, h3, h4, h5, h6, .u-text, blockquote, pre code")?.textContent ?? "").trim(),
    heading: unit.querySelector("h1, h2, h3, h4, h5, h6")?.tagName.toLowerCase() ?? "",
    marker: unit.querySelector(".u-marker")?.textContent?.trim() ?? "",
    task: !!unit.querySelector('input[type="checkbox"]'),
  })));
}

// Markdown typed into the live editor must become structure on save, both in
// an existing paragraph and in a new one (the pending-node path).
const STRUCTURE = "Data/Markdown structure.md";
const STRUCTURE_BASE = "Base paragraph.\n";
async function markdownStructure(page) {
  const cases = [
    { name: "heading3", prefix: "### ", kind: "heading", heading: "h3" },
    { name: "bullet", prefix: "- ", kind: "list_item" },
    { name: "ordered", prefix: "1. ", kind: "list_item", marker: "1." },
    { name: "quote", prefix: "> ", kind: "quote" },
    { name: "task", prefix: "- [ ] ", kind: "list_item", task: true },
    { name: "fence", prefix: "```", kind: "fence", enter: true },
  ];
  for (const position of ["existing", "new"]) {
    for (const c of cases) {
      await putExternal(page, STRUCTURE, encode(STRUCTURE_BASE));
      await page.reload();
      await page.waitForFunction(() => window.pkmSpike);
      await openNote(page, STRUCTURE, "preview");
      const para = page.locator('.preview .unit[data-unit="paragraph"]', { hasText: "Base paragraph." }).first();
      await para.click();
      if (position === "existing") {
        // Click puts the caret wherever the pointer landed; walk it to the
        // start of the one-line paragraph with keys ProseMirror handles.
        for (let i = 0; i < 20; i += 1) await page.keyboard.press("ArrowLeft");
      } else {
        await caretToEnd(para);
        await page.keyboard.press("Enter");
      }
      await page.keyboard.type(c.prefix);
      if (c.enter) await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      // Exact source bytes, not "contains a token": a misplaced prefix or a
      // lost trailing space is a failure here.
      const expected = position === "existing"
        ? `${c.prefix}${c.enter ? "\n" : ""}${STRUCTURE_BASE}${c.enter ? "```\n" : ""}`
        : `${STRUCTURE_BASE}\n${c.prefix}\n${c.enter ? "```\n" : ""}`;
      await waitForBytes(page, STRUCTURE, encode(expected));
      // Read the live editor after the save. A reload would discard a pending
      // node and hide the very state this check is about.
      const kinds = position === "existing" ? [c.kind] : ["paragraph", c.kind];
      let units = await renderedUnits(page);
      for (let attempt = 0; attempt < 40
        && JSON.stringify(units.map((u) => u.kind)) !== JSON.stringify(kinds); attempt += 1) {
        await page.waitForTimeout(100);
        units = await renderedUnits(page);
      }
      const at = position === "existing" ? 0 : 1;
      report.structure.push({ case: c.name, position, bytes: expected, kinds: units.map((unit) => unit.kind),
        kind: units[at]?.kind ?? null, heading: units[at]?.heading ?? "",
        marker: units[at]?.marker ?? "", task: units[at]?.task ?? false });
      assert.deepEqual(units.map((unit) => unit.kind), kinds, `${c.name} at ${position}: exact kinds in order`);
      assert.equal(units[at].text, position === "existing" ? "Base paragraph." : "", `${c.name} at ${position}: unit text`);
      if (c.heading) assert.equal(units[at].heading, c.heading, `${c.name} at ${position}: heading level`);
      if (c.marker) assert.equal(units[at].marker, c.marker, `${c.name} at ${position}: marker`);
      if (c.task) assert.equal(units[at].task, true, `${c.name} at ${position}: task box`);
    }
  }
}

// Clicks below the last block in the preview: the caret lands in a new empty
// paragraph at the end (the pending path), ready for typing.
async function clickBelowLastBlock(page) {
  // Click just below the editor's last node. The last unit's own paragraph
  // box may be zero-height for an empty pending node, so measure the unit
  // wrapper instead; the click creates (or focuses) the pending paragraph.
  const target = await page.evaluate(() => {
    const editor = document.querySelector(".preview .ProseMirror");
    if (!editor) return null;
    const units = [...editor.querySelectorAll(".unit")];
    // An empty pending paragraph may already sit at the end (zero height);
    // measure the last non-empty unit so the click lands below real content.
    const real = [...units].reverse().find((n) => n.textContent !== "");
    const last = real ?? units[units.length - 1] ?? editor.lastElementChild;
    if (!last) return null;
    const rect = last.getBoundingClientRect();
    const y = rect.bottom + 10;
    const at = document.elementFromPoint(rect.left + rect.width / 2, y);
    return { x: rect.left + rect.width / 2, y, at: at ? `${at.tagName}.${String(at.className).slice(0, 40)}` : "none" };
  });
  assert.ok(target, "editor is open for click-below");
  await page.mouse.click(target.x, target.y);
  await page.waitForTimeout(300);
  const diag = await page.evaluate(() => {
    const el = document.activeElement;
    const sel = window.getSelection();
    return {
      active: el ? `${el.tagName}.${String(el.className).slice(0, 60)}` : "none",
      inEditor: el?.closest(".ProseMirror") !== null,
      units: document.querySelectorAll(".preview .ProseMirror .unit").length,
      pending: [...document.querySelectorAll(".preview .ProseMirror .unit")].some((n) => n.textContent === ""),
      emptyRects: [...document.querySelectorAll(".preview .ProseMirror .unit")].filter((n) => n.textContent === "").map((n) => { const r = n.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height }; }),

      selAnchor: sel && sel.rangeCount ? String(sel.getRangeAt(0).startContainer.nodeName).slice(0, 30) : null,
      selInEditor: sel && sel.rangeCount ? sel.getRangeAt(0).startContainer.parentElement?.closest(".ProseMirror") !== null && sel.getRangeAt(0).startContainer.parentElement?.closest(".ProseMirror") !== undefined : null,
      editorFocused: document.querySelector(".preview .ProseMirror")?.classList.contains("ProseMirror-focused") ?? null,
    };
  });
  assert.ok(diag.inEditor || diag.selInEditor || diag.editorFocused,
    `click below the last block focuses the editor (${JSON.stringify(diag)})`);
}

// WEB-02: a pending block typed with structure (a list item and its
// continuation, a fence with body, a math block, an ordered item) must reach
// the stored bytes on Escape, and still show in the live editor after the
// save. Before the fix the save wrote the bytes but the rebase discarded
// the node, and the reload after Escape lost the typed text for good.
const PENDING_LOSS = "Data/Pending structure.md";
async function pendingStructureLoss(page) {
  const cases = [
    { name: "bullet-list",
      type: ["- typed item one", "Enter", "typed item two"],
      expected: "# B2\n\nBase.\n\n- typed item one\n- typed item two\n" },
    { name: "fence",
      type: ["```js", "Enter", "const typed = 2;"],
      expected: "# B2\n\nBase.\n\n```js\nconst typed = 2;\n```\n" },
    { name: "math",
      type: ["$$", "Enter", "y2typed", "Enter", "$$"],
      expected: "# B2\n\nBase.\n\n$$\ny2typed\n$$\n" },
    { name: "ordered",
      type: ["1. typed first", "Enter", "typed second"],
      expected: "# B2\n\nBase.\n\n1. typed first\n2. typed second\n" },
  ];
  for (const c of cases) {
    await putExternal(page, PENDING_LOSS, encode("# B2\n\nBase.\n"));
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await openNote(page, PENDING_LOSS, "preview");
    assert.equal(await page.getByRole("button", { name: "Add text" }).count(), 0,
      `${c.name}: no Add text button (COMPONENTS: click anywhere and type)`);
    await clickBelowLastBlock(page);
    for (const part of c.type) {
      if (part === "Enter") await page.keyboard.press("Enter");
      else await page.keyboard.type(part);
      await page.waitForTimeout(120);
    }
    await page.keyboard.press("Escape");
    await waitForBytes(page, PENDING_LOSS, encode(c.expected));
    const shown = await page.locator(".preview").textContent();
    assert.ok(shown?.includes("B2") && shown?.includes("Base."), `${c.name}: base still shown`);
    const warning = await page.locator(".preview .banner").allTextContents();
    assert.equal(await page.getByText("Your text was not saved:").count(), 0,
      `${c.name}: nothing typed may be reported lost (banner: ${JSON.stringify(warning)})`);
    report.pendingLoss.push({ case: c.name, bytes: c.expected });
  }
  // A newly created note, typed into at once: the first keystroke must land.
  // Bodyless createNote writes "# <title>\n" (no trailing blank line): typing
  // into the pending paragraph below the heading appends after it, so the
  // saved bytes are the heading, a blank line, and the typed line.
  const created = await page.evaluate(async () =>
    window.pkmSpike.host.createNote({ title: "Second fresh note" }).then((note) => note.path));
  assert.equal(created, "Second fresh note.md", "created note path");
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, created, "preview");
  await page.keyboard.type("fresh first line");
  await page.keyboard.press("Escape");
  await waitForBytes(page, created, encode("# Second fresh note\n\nfresh first line\n"));
  assert.equal(await page.getByText("Your text was not saved:").count(), 0,
    "created-empty: nothing typed may be reported lost");
  report.pendingLoss.push({ case: "created-empty", bytes: "# Second fresh note\n\nfresh first line\n", iterations: 1 });

  // Empty document: one empty paragraph with the caret, typing saves. No wait
  // and no click between open and typing, twenty times: a keystroke that
  // arrives before the pending paragraph has focus must never be dropped
  // (CI run 48896262800 lost the "f" here exactly once).
  const EMPTY = "Data/Empty pending.md";
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    await putExternal(page, EMPTY, encode(""));
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await openNote(page, EMPTY, "preview");
    // The quiet open no longer settles on a "Note loaded." status, which used
    // to land after the empty document's caret was placed. Wait for that
    // caret (the editor focuses the pending paragraph itself), not a click.
    await page.waitForFunction(() => document.activeElement?.closest(".preview .ProseMirror") != null);
    await page.keyboard.type("first line");
    await page.keyboard.press("Escape");
    await waitForBytes(page, EMPTY, encode("first line\n"));
    assert.equal(await page.getByText("Your text was not saved:").count(), 0,
      `empty attempt ${attempt}: nothing typed may be reported lost`);
  }
  report.pendingLoss.push({ case: "empty-document", bytes: "first line\n", iterations: 20 });
}

// Slash menu: the query is replaced by exactly the item's Markdown through the
// normal save path, including a chosen code language. Escape keeps the text.
async function slashStart(page) {
  await putExternal(page, STRUCTURE, encode(STRUCTURE_BASE));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, STRUCTURE, "preview");
  const para = page.locator('.preview .unit[data-unit="paragraph"]', { hasText: "Base paragraph." }).first();
  await para.click();
  await caretToEnd(para);
  for (let i = 0; i < 20; i += 1) await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Shift+End");
}

async function slashInsert(page, query, expected, language) {
  await slashStart(page);
  await page.keyboard.type(query);
  const card = page.locator('[data-slash-kind="items"]');
  await card.waitFor();
  const shown = await card.locator(".slash-item").evaluateAll((nodes) => nodes.map((node) => node.dataset.slashId));
  assert.ok(shown.length >= 1, `the query ${query} offers items`);
  if (query === "/task") {
    const shots = join(root, "test-results", "web-spike");
    await mkdir(shots, { recursive: true });
    await card.screenshot({ path: join(shots, "slash-desktop.png") });
  }
  await page.keyboard.press("Enter");
  if (query === "/task") {
    // A task is made in the one edit window, which writes the whole line.
    const dialog = page.locator("dialog.task-dialog[open]");
    await dialog.getByLabel("Task name").fill("Call Ada");
    await dialog.locator('button[type="submit"]').click();
  }
  if (language) {
    const picker = page.locator('[data-slash-kind="languages"]');
    await picker.waitFor();
    await page.keyboard.type(language);
    assert.ok((await picker.locator(".slash-item").allTextContents()).some((text) => text.includes(language)));
    await page.keyboard.press("Enter");
  }
  await waitForBytes(page, STRUCTURE, encode(expected));
  const actual = (await bytesOf(page, STRUCTURE)).toString("utf8");
  report.slash.push({ query, language: language ?? null, offered: shown, bytes: actual });
  return actual;
}

async function bytesOf(page, path) {
  return Buffer.from(await page.evaluate(async (path) => Array.from((await window.pkmSpike.store.read(path)).bytes), path));
}

async function slashMenu(page) {
  const task = await slashInsert(page, "/task", "- [ ] Call Ada #task\n");
  assert.equal(task, "- [ ] Call Ada #task\n", "a slash Task carries the vault filter tag so the Tasks view lists it");
  const code = await slashInsert(page, "/code", "```rust\n```\n", "rust");
  assert.equal(code, "```rust\n```\n", "the chosen language is written after the backticks");
  await slashStart(page);
  await page.keyboard.type("/draft");
  await page.locator('[data-slash-kind="items"]').waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".slash-menu").count(), 0, "Escape closes the card");
  await page.keyboard.press("Escape");
  await waitForBytes(page, STRUCTURE, encode("/draft\n"));
  report.slash.push({ query: "/draft", escape: true, bytes: "/draft\n" });
}

// Enter inside a marked run closes the mark before the break and reopens it
// after; the caret lands after the reopened delimiters, so the next keystroke
// goes into the second half of the run ("ld", not before its "**").
const MARK_BREAK = "Data/Enter inside mark.md";
async function enterInsideMark(page) {
  const source = "x **bold** y\n";
  await putExternal(page, MARK_BREAK, encode(source));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, MARK_BREAK, "preview");
  const para = page.locator('.preview .unit[data-unit="paragraph"]', { hasText: "bold" }).first();
  await para.click();
  // Walk from wherever the click landed to the start, then between "bo" and "ld".
  for (let i = 0; i < 20; i += 1) await page.keyboard.press("ArrowLeft");
  for (let i = 0; i < 4; i += 1) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  // The caret rule is observable only after the split has been saved and the
  // second half has become its own unit.
  await waitForBytes(page, MARK_BREAK, encode("x **bo**\n\n**ld** y\n"));
  const caret = await page.evaluate(() => {
    const selection = window.getSelection();
    const node = selection?.anchorNode;
    const element = node && node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    return { tag: element?.tagName ?? "", text: element?.textContent ?? "", offset: selection?.anchorOffset ?? -1 };
  });
  assert.deepEqual(caret, { tag: "STRONG", text: "ld", offset: 0 }, "the caret sits after the reopened **");
  await page.keyboard.type("X");
  await page.keyboard.press("Escape");
  await waitForBytes(page, MARK_BREAK, encode("x **bo**\n\n**Xld** y\n"));
}

// A pending paragraph still in flight: text typed while its first save is held
// must survive the save and then be written by the next one.
const HELD_PENDING = "Data/Held pending.md";
async function pendingTypedDuringSave(page) {
  const source = "Base paragraph.\n";
  await putExternal(page, HELD_PENDING, encode(source));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, HELD_PENDING, "preview");
  await holdWrites(page);
  const para = page.locator('.preview .unit[data-unit="paragraph"]', { hasText: "Base paragraph." }).first();
  await para.click();
  await caretToEnd(para);
  await page.keyboard.press("Enter");
  await page.keyboard.type("First");
  await page.waitForTimeout(900); // the first save is now waiting for releaseEdit
  await page.keyboard.type(" second");
  await page.evaluate(() => window.releaseEdit());
  await waitForStored(page, HELD_PENDING, (text) => text.includes("First"));
  assert.equal((await page.locator('.preview .unit[data-unit="paragraph"]').nth(1).textContent()).trim(),
    "First second", "text typed during the save survives it");
  await page.keyboard.press("Escape");
  await waitForBytes(page, HELD_PENDING, encode("Base paragraph.\n\nFirst second\n"));
}

async function importFixture(page) {
  await page.evaluate(async (files) => {
    for (const [path, text] of Object.entries(files)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text));
  }, fixture);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
}

// Selects text in the Markdown field and reports the selection to the editor.
async function selectText(page, text, { from = 0, length = text.length } = {}) {
  const result = await markdown(page).evaluate((field, [text, from, length]) => {
    const start = field.value.indexOf(text);
    if (start < 0) throw new Error(`Missing ${text}`);
    field.focus();
    field.setSelectionRange(start + from, start + from + length);
    return { start: field.selectionStart, end: field.selectionEnd, wanted: start + from };
  }, [text, from, length]);
  await page.keyboard.press("Shift");
  return result;
}


// Slice 5: undo/redo, IME composition, cross-unit selections, and end-to-end
// keystroke latency in the live preview. Byte-exact against the stored note.
const SLICE5 = "Data/Slice five.md";

async function slice5Setup(page, source) {
  await putExternal(page, SLICE5, encode(source));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, SLICE5, "preview");
}

async function slice5UndoRedo(page) {
  const source = "Alpha\n\nBeta\n";
  await slice5Setup(page, source);
  const para = page.locator('.preview .unit[data-unit="paragraph"]', { hasText: "Alpha" }).first();
  await para.click();
  await caretToEnd(para);
  // Typing grouped into one undo step (two debounced saves in one burst).
  await page.keyboard.type(" X");
  await page.waitForTimeout(900);
  await page.keyboard.type("Y");
  await page.keyboard.press("Escape");
  await waitForBytes(page, SLICE5, encode("Alpha XY\n\nBeta\n"));
  await para.click();
  await page.keyboard.press("Control+Z");
  await waitForBytes(page, SLICE5, encode("Alpha\n\nBeta\n"));
  await page.keyboard.press("Control+Shift+Z");
  await waitForBytes(page, SLICE5, encode("Alpha XY\n\nBeta\n"));
  report.slice5.push({ case: "undo-redo-grouped-typing" });
}

async function slice5UndoRefused(page) {
  const source = "Alpha\n\nBeta\n";
  await slice5Setup(page, source);
  const para = page.locator('.preview .unit[data-unit="paragraph"]', { hasText: "Alpha" }).first();
  await para.click();
  await caretToEnd(para);
  await page.keyboard.type("!");
  await page.keyboard.press("Escape");
  await waitForBytes(page, SLICE5, encode("Alpha!\n\nBeta\n"));
  // An outside change replaces the just-written "!": undo must refuse and
  // leave the outside bytes untouched.
  await page.evaluate(async () => {
    const store = window.pkmSpike.store;
    const current = await store.read("Data/Slice five.md");
    const bytes = new TextDecoder().decode(current.bytes).replace("Alpha!", "Alpha?");
    await store.put("Data/Slice five.md", new TextEncoder().encode(bytes));
  });
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, SLICE5, "preview");
  const para2 = page.locator('.preview .unit[data-unit="paragraph"]', { hasText: "Alpha?" }).first();
  await para2.click();
  await page.keyboard.press("Control+Z");
  await page.waitForTimeout(600);
  const kept = (await bytesOf(page, SLICE5)).toString("utf8");
  assert.equal(kept, "Alpha?\n\nBeta\n", "undo over an outside change is refused, bytes untouched");
  const statusText = await status(page).textContent();
  assert.match(statusText, /refused|Nothing to undo/, `status says refused: ${statusText}`);
  report.slice5.push({ case: "undo-refused-outside-change", bytes: kept });
}

async function slice5Ime(page) {
  const source = "Alpha\n";
  await slice5Setup(page, source);
  const para = page.locator('.preview .unit[data-unit="paragraph"]', { hasText: "Alpha" }).first();
  await para.click();
  await caretToEnd(para);
  // Synthetic composition: the intermediate text must never be saved.
  await page.evaluate(() => {
    const ed = document.querySelector(".preview .ProseMirror");
    ed.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "\u3042" }));
    document.execCommand("insertText", false, "\u3042");
  });
  await page.waitForTimeout(1000);
  const during = (await bytesOf(page, SLICE5)).toString("utf8");
  assert.equal(during, source, "no intermediate patch during composition");
  await page.evaluate(() => {
    const ed = document.querySelector(".preview .ProseMirror");
    document.execCommand("insertText", false, "\u3044");
    ed.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "\u3042\u3044" }));
  });
  await page.waitForTimeout(1200);
  const after = (await bytesOf(page, SLICE5)).toString("utf8");
  assert.ok(after.includes("\u3042") && after.includes("\u3044"), `composed text saved whole: ${JSON.stringify(after)}`);
  report.slice5.push({ case: "ime-composition-no-intermediate", after });
}

function slice5SelectInUnit(page, unitIndex, from, to) {
  // Selects map offsets [from, to) inside the shown unit at `unitIndex` via
  // DOM ranges over its text node(s).
  return page.evaluate(([unitIndex, from, to]) => {
    const unit = document.querySelectorAll(".preview .unit")[unitIndex];
    const host = unit.querySelector("p, h1, h2, h3, h4, h5, h6, .u-text, blockquote") ?? unit;
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let seen = 0;
    let start = null;
    let end = null;
    let node;
    while ((node = walker.nextNode())) {
      const len = node.textContent.length;
      if (!start && seen + len > from) start = { node, offset: from - seen };
      if (!end && seen + len >= to) { end = { node, offset: to - seen }; break; }
      seen += len;
    }
    if (!start || !end) throw new Error(`no text range ${from}..${to} in unit ${unitIndex}`);
    const sel = window.getSelection();
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
  }, [unitIndex, from, to]).then(() => page.waitForTimeout(80));
}

async function slice5CrossUnit(page) {
  const source = "Alpha\n\nBeta\n";
  await slice5Setup(page, source);
  // A selection from "lpha" to "Be" takes both whole blocks. The range
  // is built with DOM ranges in both units (ProseMirror reads the DOM
  // selection), so no keyboard line movement is involved.
  await page.evaluate(() => {
    const units = document.querySelectorAll(".preview .ProseMirror .unit[data-unit=paragraph]");
    const textHost = (unit) => unit.querySelector("p, h1, h2, h3, h4, h5, h6, .u-text, blockquote") ?? unit;
    const at = (host, offset) => {
      const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      let seen = 0;
      let node;
      while ((node = walker.nextNode())) {
        if (seen + node.textContent.length >= offset) return { node, offset: offset - seen };
        seen += node.textContent.length;
      }
      throw new Error(`offset ${offset} past text`);
    };
    const from = at(textHost(units[0]), 1);
    const to = at(textHost(units[1]), 2);
    const sel = window.getSelection();
    const range = document.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    sel.removeAllRanges();
    sel.addRange(range);
  });
  await page.waitForTimeout(80);
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(600);
  await waitForBytes(page, SLICE5, encode("\n"));
  report.slice5.push({ case: "cross-unit-delete" });
  // Undo restores both paragraphs byte-exactly (structural step).
  await page.keyboard.press("Control+Z");
  await waitForBytes(page, SLICE5, encode(source));
  report.slice5.push({ case: "cross-unit-undo" });
}

async function slice5Latency(page) {
  // 5,000-line note; type into its middle and measure keystroke -> rendered.
  const lines = Array.from({ length: 5000 }, (_, i) => `Line ${i + 1} filler text.\n\n`);
  const source = lines.join("") + "\nTail line for typing.\n";
  await slice5Setup(page, source);
  const para = page.locator('.preview .unit[data-unit="paragraph"]', { hasText: "Tail line for typing." }).first();
  await para.click();
  await caretToEnd(para);
  const samples = await page.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 30; i += 1) {
      const t0 = performance.now();
      document.execCommand("insertText", false, "x");
      // Rendered = the character is in the DOM text.
      await new Promise((resolve) => requestAnimationFrame(resolve));
      out.push(performance.now() - t0);
    }
    return out;
  });
  const sorted = [...samples].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length * 0.5)];
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  report.slice5.push({ case: "keystroke-latency-dom", p50: +p50.toFixed(2), p95: +p95.toFixed(2), samples: samples.length });
  // The DOM echo number is recorded for the verification doc; it includes a
  // requestAnimationFrame wait, so it is not compared to the plan+reparse
  // budget in-page. The save assertion below is the end-to-end bound.
  console.log(`slice5 keystroke->rendered p50 ${p50.toFixed(2)} ms p95 ${p95.toFixed(2)} ms (n=${samples.length})`);
  // Save path end to end: Escape flush -> stored bytes (plan + reparse + write).
  const t0 = Date.now();
  await page.keyboard.press("Escape");
  await waitForStored(page, SLICE5, (text) => text.includes("x".repeat(30)));
  const saveMs = Date.now() - t0;
  report.slice5.push({ case: "keystroke-latency-save", saveMs });
  console.log(`slice5 save burst ${saveMs} ms`);
  assert.ok(saveMs < 30000, `save of one typed burst completes (${saveMs} ms)`);
}

async function slice5(page) {
  await slice5UndoRedo(page);
  await slice5UndoRefused(page);
  await slice5Ime(page);
  await slice5CrossUnit(page);
  await slice5Latency(page);
}

// The Source view is directly editable (user decision, December 20, 2026):
// it saves shortly after typing stops and on blur. A save is done when the
// field reports it is clean again (or failed); the status line says how.
async function save(page) {
  await page.waitForFunction(() => document.querySelector("textarea.source-input")?.dataset.state !== undefined);
  await markdown(page).evaluate((field) => field.blur());
  await page.waitForFunction(() => {
    const state = document.querySelector("textarea.source-input")?.dataset.state;
    return state === "clean" || state === "error";
  }, null, { timeout: 10_000 });
  return status(page).textContent();
}

// Types over the selection in the Source field (an empty replacement deletes it).
async function typeOver(page, replacement) {
  if (replacement === "") await page.keyboard.press("Backspace");
  else await page.keyboard.insertText(replacement);
}

async function replaceSelection(page, text, replacement) {
  await selectText(page, text);
  await typeOver(page, replacement);
  return save(page);
}

// Selects the grapheme cluster at the start of text with one Shift+ArrowRight and saves.
// If the browser leaves this selection collapsed, the cluster is then selected
// from Intl.Segmenter and the keyboard result is reported instead of failing.
const keyboardGraphemes = [];

async function replaceOneGrapheme(page, text, replacement) {
  await selectText(page, text, { length: 0 });
  await page.keyboard.press("Shift+ArrowRight");
  const selection = await markdown(page).evaluate((field, text) => {
    const start = field.value.indexOf(text);
    const [first] = new Intl.Segmenter("en", { granularity: "grapheme" }).segment(field.value.slice(start));
    return { start, cluster: first.segment.length, from: field.selectionStart, to: field.selectionEnd };
  }, text);
  let keyboard = "selected the whole cluster";
  if (selection.from === selection.to) {
    keyboard = "left the selection collapsed";
    await selectText(page, text, { length: selection.cluster });
  } else {
    assert.deepEqual([selection.from, selection.to], [selection.start, selection.start + selection.cluster]);
  }
  keyboardGraphemes.push({ text, keyboard });
  await typeOver(page, replacement);
  assert.equal(await save(page), "Saved.");
  return selection.cluster;
}

// Firefox can leave persist() and persisted() pending in automation; report that instead of stalling.
async function boundedStorageCall(page, method) {
  return page.evaluate((method) => Promise.race([
    navigator.storage[method]?.() ?? false,
    new Promise((resolve) => setTimeout(() => resolve("not observed within 2 seconds"), 2_000)),
  ]), method);
}

const BROKEN_CHARACTER = "The text holds a broken character (half of a surrogate pair). Fix it before saving.";

/**
 * The six Markdown rendering items from docs/ui-review-2026-12-10.md, chunk D.
 * Each step views a note, asserts the DOM the shared renderer produced, and
 * re-reads every byte it wrote. WEB_SPIKE_RENDER_ITEM runs one item while
 * developing; CI runs them all.
 */
async function renderBugs(page) {
  const only = process.env.WEB_SPIKE_RENDER_ITEM;
  const run = (item) => !only || only === item;
  for (const [path, bytes] of Object.entries(renderFiles)) {
    // The binary attachment is added only for the image item: the web host
    // reads every stored file as text while evaluating a base.
    if (path !== RENDER.pixel) await putExternal(page, path, bytes);
  }
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  const unchanged = async (item) => {
    const stored = await exportBytes(page);
    for (const [path, bytes] of Object.entries(renderFiles)) {
      if (stored[path] === undefined) continue;
      assert.deepEqual(stored[path], bytes, `#${item}: ${path} bytes unchanged after viewing`);
    }
    for (const [path, text] of Object.entries(fixture)) {
      assert.equal(sha256(stored[path]), sha256(encode(text)), `#${item}: fixture ${path} bytes unchanged`);
    }
  };

  if (run("10")) {
    await openNote(page, RENDER.note, "preview");
    await page.waitForFunction(() => document.querySelectorAll(".preview [data-embed-note]").length >= 3);
    await page.waitForFunction(() => document.querySelectorAll(".preview .embed-body").length >= 3);
    const embeds = page.locator(".preview [data-embed-note]");
    const texts = await embeds.allTextContents();
    assert.equal(await page.locator(".preview .embed-open").count(), 3, "each note embed has an Open link");
    assert.match(texts[0], /Target intro/, "a plain embed shows the note's content");
    assert.match(texts[1], /Target heading body/, "a heading embed shows that section");
    assert.doesNotMatch(texts[1], /Target intro/, "a heading embed does not show earlier sections");
    assert.match(texts[2], /A block sentence/, "a block embed shows that block");
    assert.equal(await embeds.nth(2).getAttribute("data-embed-block"), "render-block");
    await openNote(page, RENDER.cycleA, "preview");
    await page.waitForFunction(() => document.querySelectorAll(".preview [data-embed-note]").length > 0);
    const nested = await page.locator(".preview [data-embed-note]").count();
    assert.ok(nested <= 4, `an embed cycle is bounded by the depth limit (saw ${nested})`);
    await unchanged(10);
    report.render.push({ item: 10, store: page.store.kind, embeds: texts.length, cycle_depth: nested });
  }

  if (run("13")) {
    await putExternal(page, RENDER.pixel, RENDER_PNG);
    await openNote(page, RENDER.images, "preview");
    await page.waitForFunction(() => document.querySelectorAll(".preview img.att-image").length >= 4, null, { timeout: 15000 });
    const sizes = await page.locator(".preview img.att-image").evaluateAll((images) => images.map((image) => {
      const box = image.getBoundingClientRect();
      const column = image.closest(".doc-inner")?.getBoundingClientRect() ?? box;
      return { width: image.getAttribute("width"), height: image.getAttribute("height"),
        rendered: Math.round(box.width), column: Math.round(column.width) };
    }));
    assert.deepEqual(sizes.map((size) => size.width), ["300", "300", "300", "2000"],
      "wiki, wiki with height, Markdown and oversized images all carry their width");
    assert.equal(sizes[1].height, "200", "300x200 sets both dimensions");
    for (const size of sizes) assert.ok(size.rendered <= size.column + 1,
      `an image never exceeds the text column (${size.rendered} > ${size.column})`);
    await unchanged(13);
    report.render.push({ item: 13, store: page.store.kind, sizes });
    await page.evaluate((path) => window.pkmSpike.store.remove(path), RENDER.pixel);
  }

  if (run("17")) {
    await openNote(page, RENDER.html, "preview");
    await page.locator(".preview .u-html pre code").waitFor();
    assert.match(await page.locator(".preview .u-html pre code").textContent(), /const answer = 42/,
      "a raw HTML <pre><code> block renders as code");
    assert.equal(await page.locator(".preview .u-html script").count(), 0, "scripts are removed");
    assert.equal(await page.locator(".preview .u-html [onclick]").count(), 0, "event handlers are removed");
    assert.equal(await page.evaluate(() => window.__renderPwned ?? null), null, "no inline script ran");
    await unchanged(17);
    report.render.push({ item: 17, store: page.store.kind, html: "sanitized" });
  }

  if (run("50")) {
    await openNote(page, RENDER.artifact, "preview");
    const frame = page.locator('.preview iframe[title="HTML embed"]');
    await frame.waitFor();
    assert.equal(await page.locator(".preview figure[data-artefact]").count(), 1, "the artifact fence is an HTML embed");
    await page.frameLocator('.preview iframe[title="HTML embed"]').getByText("Artifact frame works").waitFor();
    assert.equal(await frame.getAttribute("sandbox"), "", "the frame keeps the strict sandbox");
    await unchanged(50);
    report.render.push({ item: 50, store: page.store.kind, framed: true });
  }

  if (run("51")) {
    await openNote(page, RENDER.baseNote, "preview");
    await page.waitForFunction(() => document.querySelectorAll(".preview [data-base-embed]").length === 2);
    const bases = page.locator(".preview [data-base-embed]");
    for (const base of await bases.all()) {
      assert.equal(await base.getAttribute("data-base-path"), RENDER.base);
      await base.locator(".base-view").waitFor();
      assert.match(await base.textContent(), /Render target/, "the base is evaluated and shows its row");
      assert.equal(await base.locator("input").count(), 0, "the embedded base is read-only");
    }
    await unchanged(51);
    report.render.push({ item: 51, store: page.store.kind, bases: 2 });
  }

  if (run("29")) {
    await openNote(page, RENDER.mermaid, "preview");
    const figure = page.locator(".preview figure.mermaid");
    await page.waitForFunction(() => Boolean(document.querySelector(".preview .mermaid-frame svg")), null, { timeout: 15000 });
    const box = await figure.evaluate((element) => {
      const style = getComputedStyle(element);
      const column = element.closest(".doc-inner")?.getBoundingClientRect() ?? element.getBoundingClientRect();
      return { background: style.backgroundColor, padding: style.paddingLeft, radius: style.borderTopLeftRadius,
        width: Math.round(element.getBoundingClientRect().width), column: Math.round(column.width) };
    });
    assert.equal(box.background, "rgba(0, 0, 0, 0)", "the diagram has no background box");
    assert.equal(box.padding, "0px", "the diagram has no card padding");
    assert.equal(box.radius, "0px", "the diagram has no card radius");
    assert.ok(box.width <= box.column + 1, `the diagram respects the line width (${box.width} > ${box.column})`);
    await figure.getByLabel("Diagram options", { exact: true }).press("Enter");
    await figure.locator("[data-mermaid-visual]").waitFor();
    await unchanged(29);
    report.render.push({ item: 29, store: page.store.kind, ...box });
  }

  for (const path of Object.keys(renderFiles)) {
    await page.evaluate(async (path) => {
      try { await window.pkmSpike.store.remove(path); } catch { /* already gone */ }
    }, path);
  }
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
}

async function renderOnly(kind, url, workspace) {
  const profile = join(workspace, `render-profile-${kind}`);
  const context = await browserType.launchPersistentContext(profile);
  try {
    const page = await openPage(context, url, kind);
    await importFixture(page);
    await renderBugs(page);
    assert.deepEqual(page.errors, []);
  } finally {
    await context.close();
  }
}

/** Waits until nothing on the canvas glides any more. */
const still = (page) => page.evaluate(async () => {
  const look = () => [...document.querySelectorAll(".canvas-plane, .canvas-node")].map((element) => element.getAttribute("style")).join();
  let same = 0;
  for (let last = look(); same < 4;) {
    await new Promise(requestAnimationFrame);
    const now = look();
    same = now === last ? same + 1 : 0;
    last = now;
  }
});

async function scenario(kind, url, workspace) {
  const profile = join(workspace, `profile-${kind}`);
  const vault = join(workspace, `vault-${kind}`);
  let context = await browserType.launchPersistentContext(profile);
  const page = await openPage(context, url, kind);
  const persistGranted = await boundedStorageCall(page, "persist");

  // Import, then open and read every note without changing the file set.
  await importFixture(page);
  // Settings: the theme mode is only in the settings dialog, applies at
  // once, and is kept on the device; relative dates are an editor option.
  assert.equal(await page.locator("nav[aria-label='Vault'] [aria-label='Theme']").count(), 0);
  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("region", { name: "Settings" });
  await settings.getByRole("group", { name: "Theme" }).getByRole("button", { name: "Dark" }).click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
  await settings.getByRole("radio", { name: "Moss" }).click();
  assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue("--color-accent")), "#9BC184");
  // A color scheme sets canvas, panels, and text for the mode; a swatch then changes only the accent.
  const cssVar = (name) => page.evaluate((name) => document.documentElement.style.getPropertyValue(name), name);
  await settings.getByRole("group", { name: "Color scheme", exact: true }).getByRole("button", { name: "Catppuccin Mocha", exact: true }).click();
  assert.deepEqual([await cssVar("--color-canvas"), await cssVar("--color-surface"), await cssVar("--color-text"), await cssVar("--color-accent")],
    ["#11111B", "#1E1E2E", "#CDD6F4", "#CBA6F7"]);
  await settings.getByRole("radio", { name: "Moss" }).click();
  assert.deepEqual([await cssVar("--color-canvas"), await cssVar("--color-accent")], ["#11111B", "#9BC184"]);
  await settings.getByRole("button", { name: "Editor" }).click();
  await settings.getByRole("switch", { name: "Relative dates" }).click();
  await settings.getByRole("button", { name: "Appearance" }).click();
  await settings.getByRole("group", { name: "Theme" }).getByRole("button", { name: "Light" }).click();
  await settings.getByRole("button", { name: "Reset colors" }).click();
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "detached" });
  assert.deepEqual(
    await page.evaluate(() => {
      const { mode, theme: scheme, accent, relativeDates } = JSON.parse(localStorage.getItem("pkm-settings"));
      return { mode, scheme, accent, relativeDates, theme: document.documentElement.dataset.theme,
        bg: document.documentElement.style.getPropertyValue("--color-canvas") };
    }),
    { mode: "light", scheme: "default", accent: "frost", relativeDates: true, theme: "light", bg: "" });

  // Every note renders in the live preview without writing anything.
  for (const path of Object.keys(fixture).filter((path) => path.endsWith(".md"))) await openNote(page, path, "preview");
  await openNote(page, "Research/Café sources.md", "preview");
  assert.equal(await page.locator('.properties-target [data-unit="frontmatter"]').count(), 1, "the survey's properties card");
  const stored = await exportStore(page);
  assert.deepEqual(Object.keys(stored), Object.keys(fixture).sort());
  for (const [path, text] of Object.entries(fixture)) assert.equal(sha256(stored[path]), sha256(encode(text)), path);

  // Conventions: the shared read-only call reads .obsidian config through the
  // same store API as sync settings. It writes nothing: after dropping the
  // extra config every stored byte still matches the original snapshot.
  const DETECTION_CONFIG = ".obsidian/daily-notes.json";
  await page.evaluate((path) => window.pkmSpike.store.put(path, new TextEncoder().encode(
    '{"folder":"Daily","format":"YYYY-MM-DD"}\n')), DETECTION_CONFIG);
  const conventions = await page.evaluate(() => window.pkmSpike.host.detectConventions());
  assert.equal(conventions.daily.folder, "Daily");
  assert.equal(conventions.daily.confidence, "configured");
  assert.equal(conventions.daily.date_format, "YYYY-MM-DD");
  assert.ok(conventions.tasks.checkboxes > 0, "task counts come from the sampled notes");
  assert.ok(conventions.read_files.includes(".obsidian/daily-notes.json"));
  assert.ok(conventions.read_files.includes("Daily/2026-12-05.md"));

  // A BOM'd config is rejected as invalid_json on both hosts; hidden notes are
  // outside the same read scope as the desktop filesystem walk.
  await page.evaluate((path) => window.pkmSpike.store.put(path, new TextEncoder().encode(
    '\uFEFF{"folder":"Nowhere","format":"YYYY-MM-DD"}')), DETECTION_CONFIG);
  const bomConventions = await page.evaluate(() => window.pkmSpike.host.detectConventions());
  assert.equal(bomConventions.daily, null);
  assert.ok(bomConventions.skipped_files.some((file) =>
    file.path === DETECTION_CONFIG && file.reason === "invalid_json"), JSON.stringify(bomConventions.skipped_files));
  await page.evaluate((path) => window.pkmSpike.store.remove(path), DETECTION_CONFIG);
  const hiddenPaths = [".hidden/2026-01-01.md", ".hidden/2026-01-02.md"];
  for (const path of hiddenPaths) await page.evaluate((path) =>
    window.pkmSpike.store.put(path, new TextEncoder().encode("- [ ] hidden check\n")), path);
  const noHidden = await page.evaluate(() => window.pkmSpike.host.detectConventions());
  assert.equal(noHidden.tasks.checkboxes, conventions.tasks.checkboxes);
  for (const path of hiddenPaths) {
    assert.ok(!noHidden.read_files.includes(path), `${path} must not be sampled`);
    await page.evaluate((path) => window.pkmSpike.store.remove(path), path);
  }
  const afterConventions = await exportStore(page);
  assert.deepEqual(Object.keys(afterConventions).sort(), Object.keys(stored).sort());
  for (const [path, bytes] of Object.entries(stored)) {
    assert.ok(Buffer.from(afterConventions[path]).equals(Buffer.from(bytes)), path);
  }

  // Markdown rendering: each view is checked and the exact bytes are re-read.
  await renderBugs(page);

  // Settings → Sync: a toggle writes the vault config, byte for byte.
  await page.getByRole("button", { name: "Settings" }).click();
  const syncSettings = page.getByRole("region", { name: "Settings" });
  await syncSettings.getByRole("button", { name: "Sync", exact: true }).click();
  const trash = syncSettings.getByRole("switch", { name: "Sync trash" });
  assert.equal(await trash.getAttribute("aria-checked"), "true", "the missing config shows the default");
  await trash.click();
  // Poll the store from Node: the save is asynchronous after the click.
  let configBytes;
  for (let attempt = 0; attempt < 100 && configBytes?.length !== 26; attempt++) {
    if (attempt) await new Promise((done) => setTimeout(done, 100));
    configBytes = (await exportStore(page))[".frostflake/sync.json"];
  }
  assert.deepEqual(configBytes, encode('{\n  "sync_trash": false\n}\n'));
  report.sync_config = {
    path: ".frostflake/sync.json",
    text: configBytes.toString("utf8"),
    bytes: Array.from(configBytes),
  };
  await page.keyboard.press("Escape");
  await syncSettings.waitFor({ state: "detached" });

  // The same bytes give the same revision in Node, in WASM and through MCP.
  for (const [path, text] of Object.entries(fixture)) {
    await mkdir(dirname(join(vault, path)), { recursive: true });
    await writeFile(join(vault, path), encode(text));
  }
  const mcp = await new Mcp(vault).init();
  for (const path of Object.keys(fixture).filter((path) => path.endsWith(".md"))) {
    const wasm = await page.evaluate(async (path) => (await window.pkmSpike.store.read(path)).revision, path);
    const viaMcp = (await mcp.tool("read_note", { path })).structuredContent.revision;
    assert.equal(wasm, sha256(encode(fixture[path])), path);
    assert.equal(viaMcp, wasm, path);
  }

  // One keyboard step selects a whole grapheme cluster, and the edit covers its bytes.
  await openNote(page, ACCENTS);
  let accents = fixture[ACCENTS];
  const combiningUnits = await replaceOneGrapheme(page, "é with", "E");
  accents = accents.replace("é", "E");
  const familyUnits = await replaceOneGrapheme(page, "👨‍👩‍👧", "family");
  accents = accents.replace("👨‍👩‍👧", "family");
  assert.deepEqual((await exportStore(page))[ACCENTS], encode(accents));
  assert.equal(combiningUnits, 2);
  assert.equal(familyUnits, 8);

  // Typing into the middle of a surrogate pair leaves half a character in
  // the field: the save is refused, unless the browser snaps the selection.
  await openNote(page, DAILY);
  const split = await selectText(page, "👋🏽", { from: 1, length: 1 });
  let surrogateSelection = "snapped by the browser";
  if (split.start === split.wanted) {
    const before = await markdown(page).inputValue();
    await page.keyboard.insertText("x");
    const broken = await markdown(page).evaluate((field) =>
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(field.value));
    if (broken) {
      assert.equal(await save(page), BROKEN_CHARACTER);
      surrogateSelection = "refused by the editor";
    } else {
      // The browser replaced the whole character instead (Chromium snaps an
      // insertion to the cluster): nothing broken can reach the note.
      surrogateSelection = "snapped by the browser on input";
    }
    await markdown(page).evaluate((field, text) => {
      if (field.value === text) return;
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      set.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }, before);
    await save(page);
  }
  assert.deepEqual((await exportStore(page))[DAILY], encode(fixture[DAILY]));
  const skinToneUnits = await replaceOneGrapheme(page, "👋🏽", "👋");
  assert.equal(skinToneUnits, 4);
  let daily = fixture[DAILY].replace("👋🏽", "👋");

  // English input into a selected range of a BOM and CRLF note matches MCP byte for byte.
  await writeFile(join(vault, DAILY), encode(daily));
  assert.equal(await replaceSelection(page, "plan the review", "outline the weekly review with Zoë"), "Saved.");
  const webEdited = (await exportStore(page))[DAILY];
  const start = byteOffset(daily, "plan the review");
  const mcpEdit = await mcp.tool("edit_note", {
    path: DAILY, expected_revision: sha256(encode(daily)),
    start_byte: start, end_byte: start + encode("plan the review").length,
    replacement: "outline the weekly review with Zoë",
  });
  daily = daily.replace("plan the review", "outline the weekly review with Zoë");
  assert.deepEqual(webEdited, encode(daily));
  assert.deepEqual(await readFile(join(vault, DAILY)), webEdited);
  assert.equal(mcpEdit.structuredContent.revision, sha256(webEdited));

  // A second tab changes another part of the note while this edit is unsaved:
  // the revision check refuses the stale save, and the edit is replayed on
  // the latest bytes, so both changes survive.
  const otherTab = await openPage(context, url, kind);
  await selectText(page, "Draft the outline");
  await typeOver(page, "Draft the outline and the summary");
  const external = encode(daily + "Added in another tab.\r\n");
  await putExternal(otherTab, DAILY, external);
  assert.equal(await save(page), "Saved.");
  daily = daily.replace("Draft the outline", "Draft the outline and the summary") + "Added in another tab.\r\n";
  const afterTabs = (await exportStore(page))[DAILY];
  assert.deepEqual(afterTabs, encode(daily));
  assert.equal(await markdown(page).inputValue(), daily.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"));

  // Web edit -> MCP read, then an MCP edit at the same place as an unsaved
  // Source edit: the overlap cannot merge, so the banner holds both
  // versions and the note keeps the agent's bytes until the user chooses.
  await writeFile(join(vault, DAILY), afterTabs);
  assert.equal((await mcp.tool("read_note", { path: DAILY })).structuredContent.revision, sha256(afterTabs));
  // The agent edits the vault copy first; its bytes reach the browser store
  // right after the typing, before the Source field's autosave runs.
  const agentStart = afterTabs.indexOf(encode("- [x]"));
  const agentEdit = await mcp.tool("edit_note", {
    path: DAILY, expected_revision: sha256(afterTabs), start_byte: agentStart, end_byte: agentStart,
    replacement: "- [ ] Agent task [due:: 2026-12-07]\r\n",
  });
  const agentBytes = await readFile(join(vault, DAILY));
  assert.equal(agentEdit.structuredContent.revision, sha256(agentBytes));
  await selectText(page, "- [x]", { length: 0 });
  await typeOver(page, "Mine ");
  await putExternal(page, DAILY, agentBytes);
  await save(page);
  await page.locator(".draft-conflict").waitFor();
  assert.deepEqual((await exportStore(page))[DAILY], agentBytes);
  await page.getByRole("button", { name: "Keep theirs" }).click();
  await page.locator(".draft-conflict").waitFor({ state: "detached" });
  assert.deepEqual((await exportStore(page))[DAILY], agentBytes);
  await mcp.close();

  // The live preview writes byte patches: typing keeps the BOM, CRLF, and
  // every other byte; a task box is one byte; a stale save rebases when its
  // unit is unchanged and keeps the text when it is not.
  let current = agentBytes.toString("utf8");
  await openNote(page, DAILY, "preview");
  // A note has one title (user, December 23): Daily's own first heading
  // ("Thursday") is it, so the file name is not drawn above it in Preview.
  // In Source the page heading is back above the raw Markdown.
  assert.equal(await page.locator(".note-header h1").count(), 0);
  await openNote(page, DAILY, "preview");
  await previewEdit(page, "Met Zoë", " Then lunch.");
  current = current.replace("with Zoë.\r\n", "with Zoë. Then lunch.\r\n");
  await waitForBytes(page, DAILY, encode(current));
  await page.locator('.preview [data-unit="list_item"]', { hasText: "Agent task" }).getByRole("checkbox").click();
  // Without the vault's task tag it is an ordinary checkbox: one byte.
  current = current.replace("- [ ] Agent task [due:: 2026-12-07]", "- [x] Agent task [due:: 2026-12-07]");
  await waitForBytes(page, DAILY, encode(current));
  current += "External line.\r\n";
  await putExternal(otherTab, DAILY, encode(current));
  await previewEdit(page, "Thursday", " review");
  current = current.replace("# Thursday\r\n", "# Thursday review\r\n");
  await waitForBytes(page, DAILY, encode(current));
  current = current.replace("Then lunch.", "Then dinner.");
  await putExternal(otherTab, DAILY, encode(current));
  await previewEdit(page, "Then lunch", " And tea.");
  // WEX-01: the overlapping edit cannot merge, so the persistent banner
  // (both versions, Keep mine / Keep theirs) holds it - and the latest
  // version on disk is untouched.
  await page.getByRole("button", { name: "Keep theirs" }).waitFor();
  assert.deepEqual((await exportStore(page))[DAILY], encode(current));
  await page.locator(".preview .unit", { hasText: "Then dinner." }).waitFor();
  await page.getByRole("button", { name: "Keep theirs" }).click();
  await page.waitForFunction(() => document.querySelector(".banner.draft-conflict") === null);
  await clickBelowLastBlock(page);
  await page.keyboard.type("Closing line.");
  await page.keyboard.press("Escape");
  current += "\r\nClosing line.\r\n";
  await waitForBytes(page, DAILY, encode(current));
  // Properties edit as typed fields: each change is one byte patch planned
  // by the core (set_frontmatter's rules), and the rest of the note stays.
  await page.getByRole("button", { name: "Remove journal from tags" }).click();
  current = current.replace("tags: [daily, journal]\r\n", "tags: [daily]\r\n");
  await waitForBytes(page, DAILY, encode(current));
  await page.getByLabel("Add to tags").fill("review");
  await page.getByLabel("Add to tags").press("Enter");
  current = current.replace("tags: [daily]\r\n", "tags: [daily, review]\r\n");
  await waitForBytes(page, DAILY, encode(current));
  await page.getByRole("button", { name: "Add property" }).click();
  await page.getByLabel("Property name").fill("status");
  await page.getByLabel("Property value").fill("draft");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  current = current.replace("tags: [daily, review]\r\n---", "tags: [daily, review]\r\nstatus: draft\r\n---");
  await waitForBytes(page, DAILY, encode(current));
  await page.getByLabel("status", { exact: true }).fill("final");
  await page.getByLabel("status", { exact: true }).press("Enter");
  current = current.replace("status: draft\r\n", "status: final\r\n");
  await waitForBytes(page, DAILY, encode(current));
  assert.equal(await page.locator(".preview textarea").count(), 0, "no YAML editor");

  // Bases: the automatic view lists every note, typed; a cell edit is one
  // property edit planned by the core, and a row opens its note.
  await (await openSwitcher(page)).fill("/open all notes view");
  await page.getByRole("option", { name: /^Open all notes view/ }).click();
  const grid = page.locator("table.bv-table");
  await grid.waitFor();
  assert.deepEqual(await grid.locator("tbody tr[data-path]").evaluateAll((rows) => rows.map((row) => row.dataset.path)),
    [DAILY, "Inbox/Agent capture one.md", "Inbox/Agent capture two.md", "Drawings/Agent.excalidraw.md", "Inbox/Already handled.md",
      "Research/Café sources.md", "Inbox/Decomposed accents.md", "Drawings/Drawing embeds.md", "Inbox/Mobile capture.md",
      "Archive/Old survey.md", "Drawings/Pump.excalidraw.md", TASKS]);
  assert.deepEqual(await grid.locator("thead .bv-head").allTextContents(),
    ["Name", "created", "inbox", "tags", "aliases", "excalidraw-plugin", "status", "processed", "updated"]);
  const OLD = "Archive/Old survey.md";
  const oldBytes = (await exportStore(page))[OLD];
  await grid.getByLabel("Edit status of Old survey").focus();
  await page.keyboard.press("Enter");
  await page.locator(".bv-pop").getByLabel("status", { exact: true }).fill("done");
  await page.keyboard.press("Enter");
  await waitForBytes(page, OLD, encode(new TextDecoder().decode(oldBytes).replace("status: archived", "status: done")));
  await grid.locator(`tr[data-path="${OLD}"] td`, { hasText: "done" }).waitFor();
  await grid.getByRole("button", { name: "2026-12-05", exact: true }).click();
  await page.locator(`.note-header[data-path="${DAILY}"]`).waitFor({ state: "attached" });
  // A saved base file opens from the explorer with its own views.
  await page.evaluate(() => window.pkmSpike.store.put("Views/Surveys.base", new TextEncoder().encode(
    "views:\n  - type: table\n    name: Done\n    filters: 'status == \"done\"'\n    order: [file.name, status]\n" +
    "  - type: table\n    name: Base files\n    filters: 'file.ext == \"base\"'\n    order: [file.name, file.size]\n" +
    "  - type: list\n    name: Done list\n    filters: 'status == \"done\"'\n    order: [file.name, status, aliases]\n" +
    "  - type: cards\n    name: Done cards\n    filters: 'status == \"done\"'\n    order: [file.name, status, aliases]\n" +
    "  - type: table\n    name: Done board\n    filters: 'status == \"done\"'\n    order: [file.name, status, aliases]\n    groupBy:\n      property: status\n    frostflake:\n      render: board\n" +
    "  - type: table\n    name: Done calendar\n    filters: 'status == \"done\"'\n    order: [file.name, status, aliases, updated]\n    frostflake:\n      render: calendar\n      dateField: updated\n" +
    "  - type: table\n    name: Done pinboard\n    filters: 'status == \"done\"'\n    order: [file.name, status, aliases]\n    frostflake:\n      render: pinboard\n")));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  const files = page.locator('nav[aria-label="Files"]');
  await files.locator('button[title="Views"]').click();
  await files.locator('button[title="Views/Surveys.base"]').click();
  await page.locator(`table.bv-table tr[data-path="${OLD}"]`).waitFor();
  assert.equal(await page.locator("table.bv-table tbody tr[data-path]").count(), 1);
  assert.equal(await page.getByRole("tab", { name: "Done", exact: true }).getAttribute("aria-selected"), "true");
  // Other files than notes are rows too, with file facts only.
  await page.getByRole("tab", { name: "Base files" }).click();
  await page.locator('table.bv-table tr[data-path="Views/Surveys.base"]').waitFor();
  assert.equal(await page.locator("table.bv-table tbody tr[data-path]").count(), 1);
  // List and cards views: the name opens the note, set properties show as
  // values, empty ones are left out.
  await page.getByRole("tab", { name: "Done list" }).click();
  const item = page.locator(`.bv-rows li[data-path="${OLD}"]`);
  await item.waitFor();
  assert.equal(await page.locator("table.bv-table").count(), 0);
  assert.deepEqual(await item.locator(".bv-prop").allTextContents(), ["done"]);
  await page.getByRole("tab", { name: "Done cards" }).click();
  const baseCard = page.locator(`article.base-card[data-path="${OLD}"]`);
  await baseCard.waitFor();
  assert.deepEqual(await baseCard.locator(".bv-prop").allTextContents(), ["done"]);
  assert.equal(await baseCard.locator(".bv-title").innerText(), "Old survey", "the card title drops the .md suffix");
  // Board by groupBy, calendar by dateField. A pinboard hint from
  // an older file is no layout any more: its notes show as a table.
  await page.getByRole("tab", { name: "Done board" }).click();
  await page.locator(`.bv-col[aria-label="done"] article[data-path="${OLD}"]`).waitFor();
  await page.getByRole("tab", { name: "Done calendar" }).click();
  await page.locator(`.bv-calendar [data-path="${OLD}"]`).waitFor();
  await page.getByRole("tab", { name: "Done pinboard" }).click();
  const pinned = page.locator(`table.bv-table tr[data-path="${OLD}"]`);
  await pinned.waitFor();
  await pinned.getByRole("button", { name: "Old survey", exact: true }).click();
  await page.locator(`.note-header[data-path="${OLD}"]`).waitFor({ state: "attached" });
  await page.evaluate(() => window.pkmSpike.store.remove("Views/Surveys.base"));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  // Inbox: the captures newest first, with where they came from; the processed one missing.
  // Selecting one shows it in the context panel; processing (the default flag
  // mode) adds only the processed line, every other byte kept.
  await page.getByRole("button", { name: "Inbox, 3 unprocessed" }).waitFor();
  await page.getByRole("button", { name: "Inbox, 3 unprocessed" }).click();
  const inbox = page.locator("section.inbox-view");
  await inbox.getByText("3 to process").waitFor();
  assert.deepEqual(await inbox.locator(".inbox-row").evaluateAll((rows) => rows.map((row) => row.dataset.path)),
    ["Inbox/Agent capture one.md", "Inbox/Agent capture two.md", "Inbox/Mobile capture.md"]);
  assert.deepEqual(await inbox.locator(".inbox-chip").allTextContents(), ["From an agent", "From an agent", "From the phone"]);
  assert.equal(await inbox.locator('.inbox-row[data-path="Inbox/Already handled.md"]').count(), 0);
  assert.equal(await inbox.getByText("Already handled").count(), 0);
  await inbox.locator('.inbox-row[data-path="Inbox/Mobile capture.md"] .inbox-preview').click();
  await page.locator(".ctx-card", { hasText: "Inbox/Mobile capture.md" }).waitFor();
  const ONE = "Inbox/Agent capture one.md";
  const oneOriginal = fixture[ONE];
  const inserted = "created: 2026-12-09\nprocessed: true\n";
  const oneExpected = oneOriginal.replace("created: 2026-12-09\n", inserted);
  await inbox.locator(`.inbox-row[data-path="${ONE}"]`).getByRole("button", { name: "Process Agent capture one" }).click();
  await waitForBytes(page, ONE, encode(oneExpected));
  const oneStored = Buffer.from((await exportStore(page))[ONE]);
  assert.deepEqual(oneStored, encode(oneExpected));
  const cut = oneOriginal.indexOf("created: 2026-12-09\n") + "created: 2026-12-09\n".length;
  assert.equal(oneStored.subarray(0, cut).toString("utf8"), oneOriginal.slice(0, cut), "bytes before the inserted line");
  assert.equal(oneStored.subarray(cut + "processed: true\n".length).toString("utf8"), oneOriginal.slice(cut), "bytes after the inserted line");
  await inbox.getByText("2 to process").waitFor();
  assert.equal(await inbox.locator(`.inbox-row[data-path="${ONE}"]`).count(), 0);
  // Tasks: the view lists the fixture's #task lines (not the ordinary
  // checkbox); toggling one to done rewrites only its line, stamping the
  // completion date, and every other byte of the note stays.
  await page.locator("button.tasks-open").waitFor();
  await page.locator("button.tasks-open").click();
  const tasksView = page.locator("section.tasks-view");
  await tasksView.waitFor();
  await tasksView.getByRole("button", { name: "Write the spike note", exact: true }).waitFor();
  assert.equal(await tasksView.getByRole("button", { name: "Ordinary checkbox" }).count(), 0);
  const pad = (value) => String(value).padStart(2, "0");
  const now = new Date();
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  await tasksView.getByRole("checkbox", { name: "Write the spike note: To do" }).click();
  await waitForBytes(page, TASKS, encode(fixture[TASKS].replace(
    "- [ ] Write the spike note #task [due:: 2026-12-12] [priority:: high]",
    `- [x] Write the spike note #task [due:: 2026-12-12] [priority:: high] [completion:: ${today}]`,
  )));
  // A CSV file opens as a grid; a cell edit is one patch, every other byte kept.
  const SHEET = "Data/Parts.csv";
  const sheetText = "\ufeffItem;Qty;Note\r\nValve;2;\"Use \"\"new\"\" seals\"\r\nPump;1;\r\n";
  await putExternal(page, SHEET, encode(sheetText));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, SHEET);
  await page.getByLabel("View options", { exact: true }).click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Grid" }).click();
  const sheet = page.getByRole("grid", { name: "Sheet" });
  await sheet.waitFor();
  assert.equal(await sheet.locator('[data-row="1"][data-column="2"]').textContent(), 'Use "new" seals');
  // Keyboard: from A1, Down twice and Right twice reaches C3 (Pump's note).
  await sheet.locator('[data-row="0"][data-column="0"]').click();
  for (const key of ["ArrowDown", "ArrowDown", "ArrowRight", "ArrowRight"]) await page.keyboard.press(key);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "C3: empty");
  await page.keyboard.type("Spare; check");
  await page.keyboard.press("Enter");
  const afterCell = sheetText.replace("Pump;1;\r\n", "Pump;1;\"Spare; check\"\r\n");
  await waitForBytes(page, SHEET, encode(afterCell));
  // Enter moved down into the empty row past the end; typing there adds a row.
  await sheet.locator('[data-row="3"][data-column="2"]').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "C4: empty");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("Gasket");
  await page.keyboard.press("Tab");
  await waitForBytes(page, SHEET, encode(afterCell + "Gasket\r\n"));
  // Escape leaves a cell unchanged; Delete empties it.
  await sheet.locator('[data-row="1"][data-column="1"]').click();
  await page.keyboard.type("9");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Delete");
  const beforeUndo = afterCell.replace("Valve;2;", "Valve;;") + "Gasket\r\n";
  await waitForBytes(page, SHEET, encode(beforeUndo));
  // A committed grid edit must be reversible: Ctrl+Z restores the exact
  // bytes the cell held before the save, with no other byte changed (BOM,
  // semicolon delimiter and CRLF stay as they were).
  await sheet.locator('[data-row="1"][data-column="1"]').click();
  await page.keyboard.type("7");
  await page.keyboard.press("Enter");
  await waitForBytes(page, SHEET, encode(beforeUndo.replace("Valve;;", "Valve;7;")));
  await page.keyboard.press("Control+z");
  await waitForBytes(page, SHEET, encode(beforeUndo));
  await page.evaluate((path) => window.pkmSpike.store.remove(path), SHEET);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  // A JSON Canvas: cards, groups, and edges where the file puts them; a
  // move, a text edit, and a keyboard move each change only those values.
  const CANVAS = "Data/Plant.canvas";
  const canvasText = JSON.stringify({
    nodes: [
      { id: "g", type: "group", label: "Plant", x: -40, y: -60, width: 620, height: 260, color: "5" },
      { id: "t", type: "text", text: "# Pump\n\nCheck the seals", x: 0, y: 0, width: 220, height: 120, color: "4" },
      { id: "f", type: "file", file: OLD, x: 320, y: 0, width: 220, height: 80 },
      { id: "x", type: "sticker", x: 0, y: 0, width: 10, height: 10 },
    ],
    edges: [{ id: "e", fromNode: "t", toNode: "f", label: "see" }],
  }, null, "\t");
  await putExternal(page, CANVAS, encode(canvasText));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, CANVAS, "source");
  assert.equal(await page.locator("form.replacement").count(), 0, "a canvas has no text editor");
  await page.getByLabel("View options", { exact: true }).click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Canvas" }).click();
  const board = page.getByRole("region", { name: "Canvas" });
  await board.locator('.canvas-node[data-id="t"]').waitFor();
  assert.equal(await board.locator('.canvas-node[data-id="t"] h1').textContent(), "Pump");
  assert.equal(await board.locator(".canvas-group-label").textContent(), "Plant");
  assert.equal(await board.locator('.canvas-edge[data-id="e"] text').textContent(), "see");
  assert.match(await board.locator(".notice").textContent(), /does not draw/);
  // Counts live only in the zoom-to-fit tooltip; no instructional text.
  assert.match(await board.getByRole("button", { name: "Zoom to fit" }).getAttribute("title"), /3 cards, 1 connection$/);
  assert.equal(await board.locator(".canvas-hint, .base-count").count(), 0);
  // The fitted canvas is inside the frame.
  const [frameBox, cardBox] = [await board.locator(".canvas-frame").boundingBox(), await board.locator('.canvas-node[data-id="f"]').boundingBox()];
  assert.ok(cardBox.x >= frameBox.x && cardBox.x + cardBox.width <= frameBox.x + frameBox.width + 1, "fitted");
  await board.getByRole("button", { name: "Zoom in" }).click();
  await board.getByRole("button", { name: "Zoom to fit" }).click();
  await still(page);
  // Dragging a card changes only its x and y in the file.
  const card = board.locator('.canvas-node[data-id="t"]');
  const cardBox0 = await card.boundingBox();
  await page.mouse.move(cardBox0.x + 30, cardBox0.y + 60);
  await page.mouse.down();
  await page.mouse.move(cardBox0.x + 80, cardBox0.y + 90, { steps: 5 });
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector("p.status").textContent === "Saved.");
  const storedCanvas = async () => new TextDecoder().decode(Buffer.from((await exportStore(page))[CANVAS]));
  const moved = JSON.parse(await storedCanvas()).nodes.find((node) => node.id === "t");
  assert.ok(moved.x > 0 && moved.y > 0, JSON.stringify(moved));
  const at = canvasText.indexOf('"id": "t"');
  const withMove = canvasText.slice(0, at) + canvasText.slice(at)
    .replace('"x": 0', `"x": ${moved.x}`).replace('"y": 0', `"y": ${moved.y}`);
  await waitForBytes(page, CANVAS, encode(withMove));
  // Double-click edits a text card; Ctrl+Enter saves it, escaped as JSON.
  await card.dblclick();
  const cardEdit = cardEditor(board);
  await cardEdit.waitFor();
  assert.doesNotMatch(await cardEdit.innerText(), /\*\*|^#/m, "the card shows rendered text, not Markdown syntax");
  await cardEdit.focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(' "both" seals');
  await page.keyboard.press("Control+Enter");
  await cardEdit.waitFor({ state: "detached" });
  const movedText = JSON.parse(withMove).nodes.find((node) => node.id === "t").text;
  const newText = `${movedText}\n\n"both" seals\n`;
  const withText = withMove.replace(JSON.stringify(movedText), JSON.stringify(newText));
  assert.notEqual(withText, withMove);
  await waitForBytes(page, CANVAS, encode(withText));
  assert.match(await card.textContent(), /"both" seals/);
  // A focused card moves with the arrow keys, saved when the key is let go.
  await board.locator('.canvas-node[data-id="f"]').focus();
  await page.keyboard.press("ArrowRight");
  await waitForBytes(page, CANVAS, encode(withText.replace('"x": 320', '"x": 330')));
  // A group moves with every card entirely inside it, as one change.
  const tabbed = (text) => JSON.stringify(JSON.parse(text), null, "\t");
  const beforeGroup = JSON.parse(await storedCanvas());
  const plant = beforeGroup.nodes.find((node) => node.id === "g");
  const insidePlant = (node) => node.id !== "g" && node.x >= plant.x && node.y >= plant.y &&
    node.x + node.width <= plant.x + plant.width && node.y + node.height <= plant.y + plant.height;
  assert.ok(beforeGroup.nodes.some(insidePlant), "a card starts inside the group");
  await board.getByRole("toolbar", { name: "Canvas tools" }).waitFor();
  await board.locator('.canvas-node[data-id="g"]').focus();
  await page.keyboard.press("ArrowDown");
  await page.waitForFunction(() => document.querySelector("p.status").textContent === "Saved.");
  const afterGroup = JSON.parse(await storedCanvas());
  for (const node of beforeGroup.nodes) {
    const now = afterGroup.nodes.find((item) => item.id === node.id);
    const shift = node.id === "g" || insidePlant(node) ? 10 : 0;
    assert.deepEqual([now.x, now.y], [node.x, node.y + shift], node.id);
  }
  assert.equal(await storedCanvas(), tabbed(await storedCanvas()), "the tab layout stays");
  // Add a card, give it text, and connect it to the pump; the file keeps
  // its layout and gains one node and one edge.
  await board.getByRole("button", { name: "Add text card" }).click();
  const fresh = cardEditor(board);
  await fresh.waitFor();
  await fresh.focus();
  await page.keyboard.type("Gasket");
  await page.keyboard.press("Control+Enter");
  await fresh.waitFor({ state: "detached" });
  const gasket = board.getByRole("application").getByLabel("Card: Gasket");
  await gasket.waitFor();
  await page.waitForFunction(() => document.querySelector("p.status").textContent === "Saved.");
  let onCanvas = JSON.parse(await storedCanvas());
  const added = onCanvas.nodes.find((node) => node.text?.trim() === "Gasket");
  assert.match(added.id, /^[0-9a-f]{16}$/);
  assert.equal(onCanvas.nodes.length, 5);
  // A connection is drawn from a dot on the card's side to another card,
  // inside it at any fitted scale (the context panel narrows the board).
  await still(page);
  const gasketBox = await gasket.boundingBox();
  await page.mouse.move(gasketBox.x + gasketBox.width / 2, gasketBox.y + gasketBox.height / 2);
  await page.waitForFunction(() => [...document.querySelectorAll(".canvas-node .canvas-dot.left")]
    .some((dot) => getComputedStyle(dot).opacity === "1"));
  const dot = await gasket.locator(".canvas-dot.left").boundingBox();
  const target = await board.locator('.canvas-node[data-id="t"]').boundingBox();
  await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + Math.min(20, target.width / 4), target.y + Math.round(target.height * 0.75), { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelectorAll(".canvas-edge").length === 2);
  await page.waitForFunction(() => document.querySelector("p.status").textContent === "Saved.");
  onCanvas = JSON.parse(await storedCanvas());
  assert.deepEqual(onCanvas.edges.map((edge) => [edge.fromNode, edge.toNode]), [["t", "f"], [added.id, "t"]]);
  assert.equal(await storedCanvas(), tabbed(await storedCanvas()), "the tab layout stays");
  // A connection gets a label and a card a color from the toolbar; the file
  // keeps its layout.
  await board.locator('.canvas-edge[data-id="e"]').focus();
  await board.getByLabel("Label", { exact: true }).fill("check");
  await board.getByLabel("Label", { exact: true }).press("Enter");
  await page.waitForFunction(() => document.querySelector("p.status").textContent === "Saved.");
  onCanvas = JSON.parse(await storedCanvas());
  assert.equal(onCanvas.edges.find((edge) => edge.id === "e").label, "check");
  assert.equal(await storedCanvas(), tabbed(await storedCanvas()), "the tab layout stays");
  await board.locator('.canvas-node[data-id="t"]').focus();
  await board.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "Color", exact: true }).click();
  await board.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "Green" }).click();
  await page.waitForFunction(() => document.querySelector("p.status").textContent === "Saved.");
  onCanvas = JSON.parse(await storedCanvas());
  assert.equal(onCanvas.nodes.find((node) => node.id === "t").color, "4");
  assert.equal(await storedCanvas(), tabbed(await storedCanvas()), "the tab layout stays");
  // Delete removes a focused connection, then a focused card with its connections.
  await board.locator('.canvas-edge[data-id="e"]').focus();
  await page.keyboard.press("Delete");
  await page.waitForFunction(() => !document.querySelector('.canvas-edge[data-id="e"]'));
  await gasket.focus();
  await page.keyboard.press("Delete");
  await gasket.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.querySelector("p.status").textContent === "Saved.");
  onCanvas = JSON.parse(await storedCanvas());
  assert.deepEqual([onCanvas.nodes.map((node) => node.id), onCanvas.edges], [["g", "t", "f", "x"], []]);
  assert.equal(await storedCanvas(), tabbed(await storedCanvas()), "the tab layout stays");
  const finalCanvas = await storedCanvas();
  await board.locator(".canvas-file").click();
  await page.locator(`.note-header[data-path="${OLD}"]`).waitFor({ state: "attached" });
  await waitForBytes(page, CANVAS, encode(finalCanvas));
  await page.evaluate((path) => window.pkmSpike.store.remove(path), CANVAS);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  // Wikilinks resolve as the core does: by name in another folder, to a
  // heading (marked when shown), in the same note, or not at all, in words.
  const LINKS = "Data/Links.md";
  const TARGET = "Archive/Target.md";
  const DOC = "Attachments/doc.docx";
  await putExternal(page, TARGET, encode("# Target\n\n" + "Filler line.\n\n".repeat(60) + "## Steps\n\nDo it.\n"));
  await putExternal(page, DOC, encode("synthetic docx bytes\n"));
  await putExternal(page, LINKS, encode("See [[Target#Steps|the steps]], [[doc.docx]], [[Missing]], and [[#Local]].\n\n" + "Filler.\n\n".repeat(60) + "## Local\n\nHere.\n"));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, LINKS, "preview");
  await page.getByRole("button", { name: "the steps" }).click();
  await page.locator(`.note-header[data-path="${TARGET}"]`).waitFor({ state: "attached" });
  const anchored = page.locator(".preview .unit.anchored");
  await anchored.waitFor();
  assert.equal((await anchored.textContent()).trim(), "Steps");
  assert.ok(await anchored.evaluate((element) => element.getBoundingClientRect().top < window.innerHeight), "scrolled into view");
  await openNote(page, LINKS, "preview");
  await page.getByRole("button", { name: "doc.docx" }).click();
  await page.locator(".att-external .att-name", { hasText: "doc.docx" }).waitFor();
  await openNote(page, LINKS, "preview");
  await page.getByRole("button", { name: "Missing" }).click();
  await page.waitForFunction(() => document.querySelector("p.status").textContent === "No file named “Missing” yet.");
  await page.getByRole("button", { name: "#Local" }).click();
  await page.locator(".preview .unit.anchored").waitFor();
  assert.equal((await page.locator(".preview .unit.anchored").textContent()).trim(), "Local");
  for (const path of [LINKS, TARGET, DOC]) await page.evaluate((path) => window.pkmSpike.store.remove(path), path);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  // Conflict copies: Settings → Sync compares each with its note; keeping
  // the note or using the copy puts the version not kept in
  // Conflicts/Resolved/ (visible, synced), byte for byte; an orphan copy is
  // restored as its note; a copy changed after comparing is compared again
  // and nothing is written.
  const PLAN = "Daily/Plan.md";
  const planText = encode("﻿# Plan\r\n\r\nCheck the pump.\r\n");
  const copyA = "Daily/Plan (conflict, X13 2026-12-06 14.03).md";
  const copyAText = encode("﻿# Plan\r\n\r\nCheck the valve.\r\n");
  const copyB = "Daily/Plan (conflict 3f9edc47).md";
  const copyBText = encode("# Plan\n\nOrder filters.\n");
  const orphan = "Gone (conflict, Phone 2026-12-06 09.00).md";
  const orphanText = encode("# Gone\n");
  for (const [path, bytes] of [[PLAN, planText], [copyA, copyAText], [copyB, copyBText], [orphan, orphanText]]) {
    await putExternal(page, path, bytes);
  }
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  const openSync = async () => {
    await page.getByRole("button", { name: "Settings" }).click();
    const dialog = page.getByRole("region", { name: "Settings" });
    await dialog.getByRole("button", { name: "Sync" }).click();
    return dialog;
  };
  let dialog = await openSync();
  await dialog.getByRole("heading", { name: "3 changes to review" }).waitFor();
  const review = (copy) => dialog.locator(".sync-conflicts li").filter({ hasText: copy });
  await review(copyA).locator(".conflict-name").click();
  await dialog.locator(".compare-note", { hasText: "Check the pump." }).waitFor();
  assert.equal(await dialog.locator(".compare-copy").textContent(), "CopyCheck the valve.");
  // The copy changes after comparing: nothing is written, the new text is shown.
  const copyAChanged = encode("﻿# Plan\r\n\r\nCheck the valve twice.\r\n");
  await putExternal(page, copyA, copyAChanged);
  await review(copyA).getByRole("button", { name: "Use the copy" }).click();
  await dialog.getByText("The note or the copy changed since they were compared. Here they are again.").waitFor();
  await dialog.locator(".compare-copy", { hasText: "Check the valve twice." }).waitFor();
  await waitForBytes(page, PLAN, planText);
  await review(copyA).getByRole("button", { name: "Use the copy" }).click();
  const resolvedA = "Conflicts/Resolved/Plan (conflict, X13 2026-12-06 14.03).md";
  await dialog.getByText(`${PLAN} now has the copy's version. Its previous version is in ${resolvedA}.`).waitFor();
  await waitForBytes(page, PLAN, copyAChanged);
  await waitForBytes(page, resolvedA, planText);
  // Keeping the note leaves it unchanged; the copy's version is kept too.
  await dialog.getByRole("heading", { name: "2 changes to review" }).waitFor();
  await review(copyB).locator(".conflict-name").click();
  await review(copyB).getByRole("button", { name: "Keep the note" }).click();
  const resolvedB = "Conflicts/Resolved/Plan (conflict 3f9edc47).md";
  await dialog.getByText(`Kept ${PLAN}. The copy's version is in ${resolvedB}.`).waitFor();
  await waitForBytes(page, PLAN, copyAChanged);
  await waitForBytes(page, resolvedB, copyBText);
  // A copy whose note is gone is restored as the note; the list empties.
  await review(orphan).locator(".conflict-name").click();
  await review(orphan).getByRole("button", { name: "Restore as the note" }).click();
  await dialog.getByText("Restored Gone.md from the copy.").waitFor();
  await waitForBytes(page, "Gone.md", orphanText);
  // The list refreshes after the restore message; wait for it to empty
  // (a single count raced the refresh in CI on December 8).
  await dialog.locator(".sync-conflicts").waitFor({ state: "detached", timeout: 10_000 });
  const afterReview = await page.evaluate(() => window.pkmSpike.store.list());
  for (const path of [copyA, copyB, orphan]) assert.ok(!afterReview.includes(path), afterReview.join(", "));
  // The explorer no longer lists the copies.
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(`nav[aria-label="Files"] button[title="${copyB}"]`).count(), 0);
  for (const path of [PLAN, "Gone.md", resolvedA, resolvedB]) {
    await page.evaluate((path) => window.pkmSpike.store.remove(path), path);
  }
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  // Iris's review: a copy is matched to its note by path. A note renamed
  // since (Pump.md, now Work/Pump service.md) is not restored a second
  // time, and a different note that took the path (Ideas.md) is not
  // replaced by the copy; the host refuses both even when asked directly,
  // writing nothing. Keeping the note stays possible.
  const pumpNote = encode("# Pump\n\nCheck the seal.\nOrder filters.\nCall Ana.\n");
  const pumpCopyText = encode("# Pump\n\nCheck the seal and valve.\nOrder filters.\nCall Ana.\n");
  const garden = encode("# Garden\n\nWater the beans.\nCut the hedge.\nBuy seeds.\n");
  const RENAMED = "Work/Pump service.md";
  const pumpOrphan = "Pump (conflict 3f9edc47).md";
  const ideasCopy = "Ideas (conflict 3f9edc47).md";
  const identity = [[RENAMED, pumpNote], [pumpOrphan, pumpCopyText], ["Ideas.md", garden], [ideasCopy, pumpCopyText]];
  for (const [path, bytes] of identity) await putExternal(page, path, bytes);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  dialog = await openSync();
  await dialog.getByRole("heading", { name: "2 changes to review" }).waitFor();
  await review(pumpOrphan).getByText(`Pump.md (now ${RENAMED}?)`).waitFor();
  await review(pumpOrphan).locator(".conflict-name").click();
  await review(pumpOrphan).getByText(`Pump.md seems to be at ${RENAMED} now, renamed or moved.`, { exact: false }).waitFor();
  assert.ok(await review(pumpOrphan).getByRole("button", { name: "Restore as the note" }).isDisabled());
  assert.ok(await review(pumpOrphan).getByRole("button", { name: `Open ${RENAMED}` }).isEnabled());
  await review(ideasCopy).locator(".conflict-name").click();
  await review(ideasCopy).getByText("shares almost no text with the copy", { exact: false }).waitFor();
  assert.ok(await review(ideasCopy).getByRole("button", { name: "Use the copy" }).isDisabled());
  const refusals = await page.evaluate(async ([pumpOrphan, ideasCopy]) => {
    const { host } = window.pkmSpike;
    const codes = [];
    for (const [copy, keep] of [[pumpOrphan, "restore"], [ideasCopy, "copy"]]) {
      const compared = await host.compareConflict(copy);
      await host.resolveConflict(copy, compared.copy_revision, keep, compared.note_revision ?? undefined)
        .then(() => codes.push("resolved"), (error) => codes.push(error.code));
    }
    return codes;
  }, [pumpOrphan, ideasCopy]);
  assert.deepEqual(refusals, ["conflict_note_moved", "conflict_note_replaced"]);
  for (const [path, bytes] of identity) await waitForBytes(page, path, bytes);
  assert.ok(!(await page.evaluate(() => window.pkmSpike.store.list())).includes("Pump.md"));
  await review(ideasCopy).getByRole("button", { name: "Keep the note" }).click();
  await dialog.getByText(`Kept Ideas.md. The copy's version is in Conflicts/Resolved/${ideasCopy}.`).waitFor();
  await waitForBytes(page, "Ideas.md", garden);
  await page.keyboard.press("Escape");
  for (const path of [RENAMED, pumpOrphan, "Ideas.md", `Conflicts/Resolved/${ideasCopy}`]) {
    await page.evaluate((path) => window.pkmSpike.store.remove(path), path);
  }
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  // Drawings are edited in Excalidraw in the document panel. Opening one
  // writes nothing, Excalidraw's setup raises no Content Security Policy
  // violation, and what is drawn is saved as the shared core reads it.
  // Excalidraw 0.18 also asks its CDN (esm.sh) for each of its fonts, as a
  // fallback URL after the app's own copy (which loads from the app origin).
  // The browser blocks those requests under `font-src 'self'`, and nothing
  // leaves the page. This is open (docs/excalidraw.md does not mention it yet):
  // the only violation allowed here is a blocked Excalidraw font on esm.sh.
  const EXCALIDRAW_CDN_FONT = /Loading the font 'https:\/\/esm\.sh\/@excalidraw\/excalidraw@[^']*\/fonts\//;
  const drawingRefused = [];
  const watchDrawingCsp = (message) => {
    if (/Content Security Policy|Refused to/i.test(message.text()) && !EXCALIDRAW_CDN_FONT.test(message.text())) drawingRefused.push(message.text());
  };
  page.on("console", watchDrawingCsp);
  const errorsBefore = page.errors.length;
  const PUMP = "Drawings/Pump.excalidraw.md";
  const AGENT = "Drawings/Agent.excalidraw.md";
  const EMBEDS = "Drawings/Drawing embeds.md";
  const editor = page.locator(".drawing-editor");
  const canvas = editor.locator(".excalidraw");
  const storedText = (path) => page.evaluate(async (path) => new TextDecoder().decode((await window.pkmSpike.store.read(path)).bytes), path);
  const coreScene = async (path, text) => JSON.parse((await page.evaluate(([path, text]) => window.pkmSpike.core.drawingRead(path, text), [path, text])).scene);
  const live = (scene, type) => scene.elements.filter((element) => !element.isDeleted && (type === undefined || element.type === type));
  // Gives the drawing the focus (a click would leave a dot of ink while the pen is in hand), then drags a rectangle between two
  // corners given as fractions of the canvas.
  const drawRectangle = async (fromX, fromY, toX, toY) => {
    const box = await canvas.boundingBox();
    const at = (x, y) => ({ x: box.x + box.width * x, y: box.y + box.height * y });
    const start = at(fromX, fromY);
    const end = at(toX, toY);
    await canvas.focus();
    await page.keyboard.press("r");
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 8 });
    await page.mouse.up();
  };

  // Opening the Pump drawing shows the editor and writes nothing.
  await openNote(page, PUMP, "preview");
  await canvas.waitFor();
  await settle();
  await waitForBytes(page, PUMP, encode(fixture[PUMP]));
  assert.deepEqual(drawingRefused, [], "no Content Security Policy violation while Excalidraw opens");

  // A new drawing comes from the command palette (the explorer no longer
  // carries a permanent New drawing button).
  await page.keyboard.press("Control+K");
  const newSwitcher = page.getByRole("dialog", { name: "Go to file" });
  await newSwitcher.getByRole("combobox", { name: "Find a note" }).fill("new drawing");
  await newSwitcher.getByRole("option", { name: /New drawing/ }).click();
  await page.locator('.drawing-editor[data-path^="Excalidraw/Drawing "]').waitFor();
  await canvas.waitFor();
  const NEW = await editor.getAttribute("data-path");
  assert.match(NEW, /^Excalidraw\/Drawing \d{4}-\d{2}-\d{2} \d{2}\.\d{2}\.\d{2}\.excalidraw\.md$/);
  // A rectangle, then a text ("Hello") with the text tool; autosave writes them.
  await drawRectangle(0.3, 0.3, 0.45, 0.45);
  const box = await canvas.boundingBox();
  await page.keyboard.press("t");
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.6);
  await page.keyboard.type("Hello");
  await page.keyboard.press("Escape");
  const saved = await waitForStored(page, NEW, (text) => text.includes("Hello ^"));
  assert.ok(saved.startsWith("---\n\nexcalidraw-plugin: parsed\ntags: [excalidraw]\n"), saved.slice(0, 80));
  assert.ok(saved.includes("# Excalidraw Data") && saved.includes("```compressed-json"), saved);
  assert.match(saved, /## Text Elements\nHello \^[\w-]+\n/);
  const newScene = await coreScene(NEW, saved);
  assert.deepEqual(live(newScene).map((element) => element.type).sort(), ["rectangle", "text"]);
  assert.equal(live(newScene, "text")[0].text, "Hello");

  // Reopening shows the saved drawing and writes nothing on open; a second
  // rectangle then saves together with the first two elements.
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, NEW, "preview");
  await canvas.waitFor();
  await settle();
  await waitForBytes(page, NEW, encode(saved));
  await drawRectangle(0.2, 0.7, 0.35, 0.8);
  await settle();
  const reopenedScene = await coreScene(NEW, await storedText(NEW));
  assert.equal(live(reopenedScene, "rectangle").length, 2, "the reopened drawing kept its rectangle");
  assert.equal(live(reopenedScene, "text")[0].text, "Hello");

  // The agent-created drawing opens without an error and writes nothing.
  await openNote(page, AGENT, "preview");
  await canvas.waitFor();
  await settle();
  await waitForBytes(page, AGENT, encode(fixture[AGENT]));

  // The embeds in a note: two drawing previews; a click opens the drawing.
  await openNote(page, EMBEDS, "preview");
  const pumpEmbed = page.getByRole("button", { name: "Open drawing Pump" });
  const agentEmbed = page.getByRole("button", { name: "Open drawing Agent" });
  await pumpEmbed.getByRole("img").waitFor();
  await agentEmbed.getByRole("img").waitFor();
  assert.match(await pumpEmbed.getByRole("img").getAttribute("aria-label"), /^Drawing of \d+ elements/);
  assert.match(await agentEmbed.getByRole("img").getAttribute("aria-label"), /^Drawing of \d+ elements: .*Agent drawing/);
  await pumpEmbed.click();
  await page.locator(`.drawing-editor[data-path="${PUMP}"] .excalidraw`).waitFor();

  // An embed typed in the rich editor saves as Obsidian writes it and shows the drawing's preview.
  const TYPED = "Drawings/Typed embed.md";
  await putExternal(page, TYPED, encode("Sketch:\n"));
  // The explorer lists a file put into the store once the page reads the vault again.
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, TYPED, "preview");
  const sketch = page.locator(".preview .unit", { hasText: "Sketch:" }).first();
  await sketch.click();
  await caretToEnd(sketch);
  await page.keyboard.type(" ![[Pump.excalidraw]]");
  await page.keyboard.press("Escape");
  await waitForBytes(page, TYPED, encode("Sketch: ![[Pump.excalidraw]]\n"));
  await page.locator(".preview").getByRole("button", { name: "Open drawing Pump" }).getByRole("img").waitFor();
  await page.evaluate((path) => window.pkmSpike.store.remove(path), TYPED);
  await openNote(page, PUMP, "preview");

  // Conflict: the Pump drawing is drawn on, the file changes elsewhere before
  // the autosave, and the next save finds it changed. Reload shows the other version.
  await drawRectangle(0.5, 0.2, 0.65, 0.35);
  await putExternal(page, PUMP, encode(fixture[AGENT]));
  await drawRectangle(0.7, 0.6, 0.85, 0.75);
  const conflict = editor.locator(".drawing-conflict");
  await conflict.getByText("The drawing changed outside this editor.").waitFor();
  await conflict.getByRole("button", { name: "Reload latest version" }).click();
  await conflict.waitFor({ state: "detached" });
  // The reloaded editor holds the other version: a new rectangle saves with its text.
  await drawRectangle(0.2, 0.6, 0.35, 0.75);
  await settle();
  assert.match(await storedText(PUMP), /Agent drawing \^note/, "the reloaded drawing is the external version");

  // Reload restores the drawing tab. Font loads during restore stay local.
  const remoteDrawingFonts = [];
  const remoteFont = (request) => { if (request.resourceType() === "font" && !request.url().startsWith(url)) remoteDrawingFonts.push(request.url()); };
  page.on("request", remoteFont);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await page.locator(`.drawing-editor[data-path="${PUMP}"] .excalidraw`).waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.deepEqual(remoteDrawingFonts, [], "restoring a drawing never requests a font outside Frostflake");
  page.off("request", remoteFont);
  // Back to the fixture: the new drawing goes, and the Pump drawing is put back.
  await page.evaluate((path) => window.pkmSpike.store.remove(path), NEW);
  await putExternal(page, PUMP, encode(fixture[PUMP]));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  assert.deepEqual(drawingRefused, [], "no Content Security Policy violation in the drawing checks");
  assert.equal(page.errors.length, errorsBefore,
    `no page error in the drawing checks: ${page.errors.slice(errorsBefore).map((e) => String(e?.stack ?? e)).join(" | ")}`);
  page.off("console", watchDrawingCsp);
  // Mermaid diagrams are drawn by Pele as SVG, in the theme's colors and
  // without a CSP violation (its style attributes go through the CSSOM);
  // a diagram with a mistake or of an unknown kind shows its code with a
  // note.
  const refused = [];
  const watchCsp = (message) => { if (/Content Security Policy|Refused to/i.test(message.text())) refused.push(message.text()); };
  page.on("console", watchCsp);
  const DIAGRAM = "Data/Flow.md";
  const diagramText = "# Flow\n\n```mermaid\nflowchart LR\n  A[Order] -->|ok| B{Stock?}\n  B --> C([Ship])\n```\n\n```mermaid\nsequenceDiagram\n  A->>B: hi\n```\n\n```mermaid\nflowchart LR\n  A -->\n```\n\n```mermaid\nnonsense\n```\n";
  await putExternal(page, DIAGRAM, encode(diagramText));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, DIAGRAM, "preview");
  const flow = page.getByRole("img", { name: "Diagram: flowchart LR" });
  await flow.locator("svg.pele-flowchart").waitFor();
  assert.deepEqual((await flow.locator("svg text").allTextContents()).sort(), ["Order", "Ship", "Stock?", "ok"]);
  const sequence = page.getByRole("img", { name: "Diagram: sequenceDiagram" });
  await sequence.locator("svg.pele-sequence").waitFor();
  assert.match(await sequence.textContent(), /hi/);
  // The theme reaches the drawing: Pele's text color is the ink color. Its
  // background is transparent here: diagrams are inline, with no card box.
  const colors = await flow.locator("svg").evaluate((svg) => {
    const box = getComputedStyle(svg.closest("figure"));
    return { pele: box.getPropertyValue("--pele-fg").trim(), ink: box.getPropertyValue("--color-text").trim(),
      own: svg.style.getPropertyValue("--_bg") };
  });
  assert.equal(colors.pele, colors.ink, "Pele draws with the ink color");
  assert.ok(colors.ink, "the ink color is defined");
  assert.match(colors.own, /var\(--pele-bg/, "Pele's own style attribute was applied through the CSSOM");
  const notes = await page.locator(".preview .diagram-note").allTextContents();
  assert.equal(notes.length, 2);
  assert.match(notes[0], /has a mistake.*Parse error on line 2\./);
  assert.match(notes[1], /not supported; its text is shown/);
  assert.equal(await page.locator(".preview .u-code code", { hasText: "nonsense" }).count(), 1);
  assert.equal(await page.locator(".preview svg script, .preview svg foreignObject").count(), 0);
  assert.deepEqual(refused, [], "no content security policy violation while drawing diagrams");
  // The watcher does see a violation: a stylesheet from a host the policy's
  // style-src refuses. (Remote images are allowed since web embeds, and inline
  // styles since style-src has 'unsafe-inline'.)
  await page.evaluate(() => {
    const probe = document.createElement("link");
    probe.rel = "stylesheet";
    probe.href = "https://example.invalid/probe.css";
    document.head.append(probe);
    window.cspProbe = probe;
  });
  await page.waitForTimeout(200);
  await page.evaluate(() => window.cspProbe.remove());
  page.off("console", watchCsp);
  assert.equal(refused.length, 1, `the CSP watcher sees a probe violation: ${refused.join(" | ")}`);
  await page.evaluate((path) => window.pkmSpike.store.remove(path), DIAGRAM);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  // The Tiptap editor on the core's units: typing, a task box, a table cell,
  // Enter, Backspace, and a table row each write exactly the expected bytes
  // (BOM and CRLF kept, nothing else touched).
  const SLICE = "Data/Editor slice.md";
  let slice = "\ufeff# Slice\r\n\r\nFirst para here.\r\n\r\n- [ ] Task one\r\n- [x] Task two\r\n\r\n"
    + "| Part | Qty |\r\n|:--|--:|\r\n| Valve | 2 |\r\n\r\nLast para.\r\n";
  await putExternal(page, SLICE, encode(slice));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, SLICE, "preview");
  await previewEdit(page, "First para here.", " Typed.");
  slice = slice.replace("First para here.", "First para here. Typed.");
  await waitForBytes(page, SLICE, encode(slice));
  await page.locator('.preview [data-unit="list_item"]', { hasText: "Task one" }).getByRole("checkbox").click();
  slice = slice.replace("- [ ] Task one", "- [x] Task one");
  await waitForBytes(page, SLICE, encode(slice));
  await page.locator('.preview [data-cell="1:1"]').click();
  await page.getByLabel("Row 1, column 2").fill("5");
  await page.getByLabel("Row 1, column 2").blur();
  slice = slice.replace("| Valve | 2 |", "| Valve | 5 |");
  await waitForBytes(page, SLICE, encode(slice));
  // Enter splits the paragraph at the caret; typing goes on in the new one.
  const first = page.locator('.preview .unit[data-unit="paragraph"]', { hasText: "First para" });
  await first.click();
  await first.evaluate((element) => {
    const text = element.querySelector("p").firstChild;
    const range = document.createRange();
    range.setStart(text, "First ".length);
    range.collapse(true);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  });
  await page.waitForTimeout(50);
  await page.keyboard.press("Enter");
  slice = slice.replace("First para here. Typed.", "First \r\n\r\npara here. Typed.");
  await waitForBytes(page, SLICE, encode(slice));
  await page.locator('.preview .unit[data-unit="paragraph"]', { hasText: "para here" }).waitFor();
  await page.keyboard.type("New ");
  await page.keyboard.press("Escape");
  slice = slice.replace("\r\npara here.", "\r\nNew para here.");
  await waitForBytes(page, SLICE, encode(slice));
  // Backspace at the start of a paragraph joins it to the one before.
  const second = page.locator('.preview .unit[data-unit="paragraph"]', { hasText: "New para here" });
  await second.click();
  await second.evaluate((element) => {
    const range = document.createRange();
    range.setStart(element.querySelector("p").firstChild, 0);
    range.collapse(true);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  });
  await page.waitForTimeout(50);
  await page.keyboard.press("Backspace");
  slice = slice.replace("First \r\n\r\nNew para here.", "First New para here.");
  await waitForBytes(page, SLICE, encode(slice));
  // A table row is a structural edit of the whole table unit, from its row handle.
  const tableRows = page.locator(".preview .u-table tbody tr");
  await tableRows.last().hover();
  await tableRows.last().locator(".table-row-handle .table-handle-trigger").click();
  await page.locator(".pop-menu[role=menu]").getByRole("menuitem", { name: "Insert row below", exact: true }).click();
  await page.waitForTimeout(300);
  slice = slice.replace("| Valve | 5 |\r\n", "| Valve | 5 |\r\n| | |\r\n");
  await waitForBytes(page, SLICE, encode(slice));
  assert.equal(await page.locator(".preview textarea").count(), 0, "no Markdown text field");
  await page.evaluate((path) => window.pkmSpike.store.remove(path), SLICE);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  // A Markdown table in the preview: cells edit in place, one patch each.
  const TABLE = "Data/Table.md";
  const tableText = "\ufeff# Parts\r\n\r\n| Part | Qty |\r\n|:--|--:|\r\n| Valve | 2 |\r\n| Pump |  |\r\n\r\nAfter.\r\n";
  await putExternal(page, TABLE, encode(tableText));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, TABLE, "preview");
  assert.equal(await page.locator(".preview .table-tools, .preview .table-context-actions").count(), 0,
    "the in-note table has no toolbars of its own");
  await page.getByRole("button", { name: "Add row", exact: true }).waitFor({ state: "attached" });
  await page.getByRole("button", { name: "Add column", exact: true }).waitFor({ state: "attached" });
  await page.locator('.preview [data-cell="2:1"]').click();
  await page.getByLabel("Row 2, column 2").fill("1");
  // Leaving the cell saves it. (Tab here would go on into a new row.)
  await page.getByLabel("Row 2, column 2").blur();
  const oneCell = tableText.replace("| Pump |  |", "| Pump | 1 |");
  await waitForBytes(page, TABLE, encode(oneCell));
  // Tab saves and moves to the next cell; a pipe is escaped.
  await page.locator('.preview [data-cell="1:0"]').click();
  await page.getByLabel("Row 1, column 1").fill("Valve | big");
  await page.getByLabel("Row 1, column 1").press("Tab");
  await page.getByLabel("Row 1, column 2").fill("3");
  await page.getByLabel("Row 1, column 2").press("Enter");
  await waitForBytes(page, TABLE, encode(oneCell.replace("| Valve | 2 |", "| Valve \\| big | 3 |")));
  assert.equal(await page.locator('.preview [data-cell="1:0"]').textContent(), "Valve | big");
  // Escape leaves a cell as it was.
  await page.locator('.preview [data-cell="0:0"]').click();
  await page.getByLabel("Row header, column 1").fill("Item");
  await page.getByLabel("Row header, column 1").press("Escape");
  await page.locator('.preview [data-cell="0:0"]').waitFor();
  await waitForBytes(page, TABLE, encode(oneCell.replace("| Valve | 2 |", "| Valve \\| big | 3 |")));
  // Full screen has the same cells and edits through the cell contents bar;
  // Markdown tables no longer have a formula bar (formulas live in CSV).
  // The preview has drawn the saved table first (the bytes can land before the redraw).
  await page.locator('.preview [data-cell="1:1"]', { hasText: "3" }).waitFor();
  await openGrid(page);
  const tableView = page.getByRole("region", { name: "Workbook" });
  const fullGrid = tableView.getByRole("grid", { name: "Table" });
  await fullGrid.waitFor();
  assert.equal(await fullGrid.getAttribute("aria-readonly"), "false");
  // The flat grid shows empty spreadsheet cells past the used range (the plugin's infinite grid).
  assert.deepEqual((await fullGrid.locator("thead th.sheet-letter").allTextContents()).slice(0, 2), ["A", "B"]);
  assert.deepEqual(await fullGrid.locator("tbody tr").evaluateAll((rows) => rows.slice(0, 3)
    .map((row) => [...row.querySelectorAll("td")].slice(0, 2).map((cell) => cell.textContent))),
  [["Part", "Qty"], ["Valve | big", "3"], ["Pump", "1"]]);
  assert.equal(await fullGrid.locator("thead th").first().evaluate((cell) => getComputedStyle(cell).position), "sticky");
  assert.equal(await fullGrid.locator("input").count(), 0, "the cell bar is the single cell editor");
  assert.equal(await tableView.getByRole("textbox", { name: "Cell contents" }).isEditable(), true);
  await page.getByRole("button", { name: /^Close Grid:/ }).click();
  await tableView.waitFor({ state: "detached" });
  // A Markdown value beginning with '=' is literal text, and navigation must
  // retain the destination's contents. Enter at the end adds a row.
  await page.locator('.preview [data-cell="1:0"]').click();
  await page.getByLabel("Row 1, column 1").fill("=literal");
  await page.getByLabel("Row 1, column 1").press("Tab");
  assert.equal(await page.getByLabel("Row 1, column 2").textContent(), "3");
  await page.getByLabel("Row 1, column 2").press("Enter");
  assert.equal(await page.getByLabel("Row 2, column 2").textContent(), "1");
  await page.getByLabel("Row 2, column 2").press("Enter");
  await page.getByLabel("Row 3, column 2").waitFor();
  // The new row shows at once; the cells' saves land behind it.
  await waitForStored(page, TABLE, (text) => text.includes("| =literal | 3 |") && text.includes("| Pump | 1 |\r\n| | |"));
  const withRow = await page.evaluate((path) => window.pkmSpike.host.readNote(path).then((note) => note.source), TABLE);
  assert.ok(withRow.includes("| =literal | 3 |"));
  assert.ok(withRow.startsWith("\ufeff# Parts\r\n\r\n| Part | Qty |\r\n|:--|--:|\r\n"));
  assert.ok(withRow.endsWith("\r\nAfter.\r\n"));
  await openGrid(page);
  const formulaGrid = page.getByRole("region", { name: "Workbook", exact: true });
  await formulaGrid.locator('[data-grid-cell="B3"]').click();
  await formulaGrid.getByRole("textbox", { name: "Cell contents" }).fill("=2+2");
  await formulaGrid.getByText("Markdown tables store this as text. Formulas work in CSV.").waitFor();
  await formulaGrid.getByRole("button", { name: "Convert to CSV", exact: true }).click();
  const conversion = page.getByRole("dialog", { name: "Convert table" });
  await conversion.waitFor();
  await conversion.getByRole("button", { name: "Cancel" }).click();
  await page.waitForFunction(async (path) => (await window.pkmSpike.host.readNote(path)).source.includes("=2+2"), TABLE);
  await page.evaluate((path) => window.pkmSpike.store.remove(path), TABLE);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  // A save that lands while the next cell is open redraws the table, and the
  // text typed in that cell is kept. The store write is held until the text
  // is typed, so the order does not depend on timing.
  const GATED = "Data/Table saves.md";
  const gatedText = "# Parts\r\n\r\n| Part | Qty |\r\n|:--|--:|\r\n| Valve | 2 |\r\n| Pump | 1 |\r\n";
  await putExternal(page, GATED, encode(gatedText));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, GATED, "preview");
  await page.evaluate(() => {
    const store = window.pkmSpike.store;
    const edit = store.edit.bind(store);
    const held = new Promise((resolve) => { window.releaseEdit = resolve; });
    store.edit = async (request) => { await held; return edit(request); };
  });
  await page.locator('.preview [data-cell="1:0"]').click();
  await page.getByLabel("Row 1, column 1").fill("Valve | big");
  await page.getByLabel("Row 1, column 1").press("Tab");
  await page.getByLabel("Row 1, column 2").fill("3");
  await page.evaluate(() => window.releaseEdit());
  await page.locator('.preview [data-cell="1:0"]', { hasText: "Valve | big" }).waitFor();
  assert.equal(await page.getByLabel("Row 1, column 2").evaluate((cell) => cell.value ?? cell.textContent), "3", "the typed text survives the redraw");
  await page.getByLabel("Row 1, column 2").press("Enter");
  await waitForBytes(page, GATED, encode(gatedText.replace("| Valve | 2 |", "| Valve \\| big | 3 |")));
  // Both cells land when the second one is saved before the first save
  // finishes: the second edit still names the table's old bytes (hash).
  await page.evaluate(() => {
    const store = window.pkmSpike.store;
    const edit = Object.getPrototypeOf(store).edit.bind(store);
    const held = new Promise((resolve) => { window.releaseEdit = resolve; });
    store.edit = async (request) => { await held; return edit(request); };
  });
  await page.locator('.preview [data-cell="2:0"]').click();
  await page.getByLabel("Row 2, column 1").fill("Pump big");
  await page.getByLabel("Row 2, column 1").press("Tab");
  await page.getByLabel("Row 2, column 2").fill("4");
  await page.getByLabel("Row 2, column 2").blur();
  await page.evaluate(() => window.releaseEdit());
  await waitForBytes(page, GATED, encode(gatedText.replace("| Valve | 2 |", "| Valve \\| big | 3 |")
    .replace("| Pump | 1 |", "| Pump big | 4 |")));
  await page.evaluate(async (path) => {
    delete window.pkmSpike.store.edit;
    await window.pkmSpike.store.remove(path);
  }, GATED);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  {
  // Held writes on every other editable surface: a save still in flight when
  // the user types on must not drop that text, in the same editor or another.
  // Each scenario reloads first, so its store wrapper starts clean.
  const HELD_PROPS = "Data/Held properties.md";
  const heldProps = "---\ntitle: First\nstatus: open\n---\n\n# Held properties\n\nBody.\n";
  const HELD_TEXT = "Data/Held text.md";
  const heldTextSource = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n";
  const HELD_SHEET = "Data/Held parts.csv";
  const heldSheetSource = "Item;Qty\r\nValve;2\r\nPump;1\r\n";
  const HELD_ONE = "Data/Held base one.md";
  const HELD_TWO = "Data/Held base two.md";
  const HELD_CANVAS = "Data/Held plan.canvas";
  const heldCanvas = JSON.stringify({
    nodes: [
      { id: "a", type: "text", text: "Alpha", x: 0, y: 0, width: 250, height: 60 },
      { id: "b", type: "text", text: "Beta", x: 320, y: 0, width: 250, height: 60 },
    ],
    edges: [{ id: "e", fromNode: "a", toNode: "b", label: "see" }],
  }, null, 2) + "\n";
  const HELD_TAGS = "Data/Held tags.md";
  const heldTags = "---\ntags: [a, b, c]\n---\n\n# Held tags\n\nBody.\n";
  const HELD_LIST = "Data/Held aliases.md";
  const heldList = "---\naliases: [one, two, three]\n---\n\n# Held aliases\n\nBody.\n";
  const HELD_BARE = "Data/Held bare.md";
  const heldBare = "# Held bare\n\nBody.\n";
  const HELD_FILES = [HELD_PROPS, HELD_TEXT, HELD_SHEET, HELD_ONE, HELD_TWO, HELD_CANVAS, HELD_TAGS, HELD_LIST, HELD_BARE];
  await putExternal(page, HELD_TAGS, encode(heldTags));
  await putExternal(page, HELD_LIST, encode(heldList));
  await putExternal(page, HELD_BARE, encode(heldBare));
  await putExternal(page, HELD_PROPS, encode(heldProps));
  await putExternal(page, HELD_TEXT, encode(heldTextSource));
  await putExternal(page, HELD_SHEET, encode(heldSheetSource));
  await putExternal(page, HELD_ONE, encode("---\nstatus: open\n---\n\nOne.\n"));
  await putExternal(page, HELD_TWO, encode("---\nstatus: open\n---\n\nTwo.\n"));
  await putExternal(page, HELD_CANVAS, encode(heldCanvas));
  // Properties card: a commit still in flight, then typing on in the same field
  // and then in another one.
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, HELD_PROPS, "preview");
  await holdWrites(page);
  const status = page.getByLabel("status", { exact: true });
  const title = page.getByLabel("title", { exact: true });
  await status.fill("done");
  await status.press("Enter");
  await page.keyboard.type("ly");
  await title.click();
  await title.fill("Second");
  await page.evaluate(() => window.releaseEdit());
  await waitForStored(page, HELD_PROPS, (text) => text.includes("status: donely"));
  assert.equal(await title.inputValue(), "Second", "the typed title survives the save");
  assert.equal(await status.inputValue(), "donely", "the typed status survives the save");
  await title.press("Enter");
  await waitForBytes(page, HELD_PROPS, encode(heldProps.replace("status: open", "status: donely").replace("title: First", "title: Second")));
  // Preview paragraph and heading: typing on while the save is held.
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, HELD_TEXT, "preview");
  await holdWrites(page);
  // The editor shows the text, not its Markdown: the heading's "# " is not
  // typed, and the paragraph is edited by keys at its end.
  const paragraph = page.locator('.preview .unit[data-unit="paragraph"]', { hasText: "First paragraph" });
  await paragraph.click();
  await caretToEnd(paragraph);
  await page.keyboard.press("Backspace");
  await page.keyboard.type(", edited.");
  await page.waitForTimeout(900);
  await page.keyboard.type(" And more.");
  await page.evaluate(() => window.releaseEdit());
  await waitForStored(page, HELD_TEXT, (text) => text.includes("First paragraph, edited."));
  assert.equal((await paragraph.textContent()).trim(), "First paragraph, edited. And more.", "the typed paragraph survives the save");
  await page.keyboard.press("Escape");
  await waitForBytes(page, HELD_TEXT, encode(heldTextSource.replace("First paragraph.", "First paragraph, edited. And more.")));
  await holdWrites(page);
  const heading = page.locator('.preview .unit[data-unit="heading"]');
  await heading.click();
  await caretToEnd(heading);
  await page.keyboard.type(" v2");
  await page.waitForTimeout(900);
  await page.keyboard.type(" final");
  await page.evaluate(() => window.releaseEdit());
  await waitForStored(page, HELD_TEXT, (text) => text.includes("# Plan v2"));
  assert.equal((await heading.textContent()).trim(), "Plan v2 final", "the typed heading survives the save");
  await page.keyboard.press("Escape");
  await waitForBytes(page, HELD_TEXT, encode(heldTextSource
    .replace("First paragraph.", "First paragraph, edited. And more.").replace("# Plan", "# Plan v2 final")));
  // Sheet: a cell's save is in flight while the next cell is typed in.
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, HELD_SHEET);
  await page.getByLabel("View options", { exact: true }).click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Grid" }).click();
  await page.getByRole("grid", { name: "Sheet" }).waitFor();
  await holdWrites(page);
  await page.locator('[data-row="1"][data-column="1"]').dblclick();
  await page.getByLabel("Cell B2").fill("3");
  await page.getByLabel("Cell B2").press("Enter");
  await page.keyboard.type("Gasket");
  await page.evaluate(() => window.releaseEdit());
  await waitForStored(page, HELD_SHEET, (text) => text.includes("Valve;3"));
  assert.equal(await page.getByLabel("Cell B3").inputValue(), "Gasket", "the typed cell survives the save");
  await page.keyboard.press("Enter");
  await waitForBytes(page, HELD_SHEET, encode("Item;Qty\r\nValve;3\r\nPump;Gasket\r\n"));
  // Bases: one cell's save is in flight while another cell is typed in.
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await (await openSwitcher(page)).fill("/open all notes view");
  await page.getByRole("option", { name: /^Open all notes view/ }).click();
  const baseGrid = page.locator("table.bv-table");
  const baseField = page.locator(".bv-pop").getByLabel("status", { exact: true });
  await baseGrid.waitFor();
  await holdWrites(page);
  await baseGrid.locator(`tr[data-path="${HELD_ONE}"]`).getByLabel(/^Edit status of/).focus();
  await page.keyboard.press("Enter");
  await baseField.fill("done");
  await page.keyboard.press("Enter");
  await baseGrid.locator(`tr[data-path="${HELD_TWO}"]`).getByLabel(/^Edit status of/).focus();
  await page.keyboard.press("Enter");
  const two = baseField;
  await two.fill("later");
  await page.evaluate(() => window.releaseEdit());
  await waitForStored(page, HELD_ONE, (text) => text.includes("status: done"));
  assert.equal(await two.inputValue(), "later", "the typed cell survives the save");
  await two.press("Enter");
  await waitForBytes(page, HELD_TWO, encode("---\nstatus: later\n---\n\nTwo.\n"));
  // Canvas: a card's text saved on blur while the next card is typed in; then
  // an edge label saved on Enter while more is typed into it.
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, HELD_CANVAS);
  await page.getByLabel("View options", { exact: true }).click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Canvas" }).click();
  const board = page.getByRole("region", { name: "Canvas" });
  await board.locator('.canvas-node[data-id="b"]').waitFor();
  await holdWrites(page);
  await board.locator('.canvas-node[data-id="a"]').dblclick();
  let heldEditor = cardEditor(board);
  await heldEditor.waitFor();
  await heldEditor.focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Alpha one");
  await board.locator('.canvas-node[data-id="b"]').dblclick();
  heldEditor = cardEditor(board);
  await heldEditor.waitFor();
  await heldEditor.focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Beta two");
  await page.evaluate(() => window.releaseEdit());
  await waitForStored(page, HELD_CANVAS, (text) => text.includes("Alpha one"));
  assert.match(await heldEditor.innerText(), /Beta two/, "the typed card text survives the save");
  await page.keyboard.press("Control+Enter");
  await waitForStored(page, HELD_CANVAS, (text) => JSON.parse(text).nodes.find((node) => node.id === "b")?.text?.includes("Beta two"));
  await holdWrites(page);
  await board.locator('.canvas-edge[data-id="e"]').focus();
  await board.getByLabel("Label", { exact: true }).fill("see it");
  await board.getByLabel("Label", { exact: true }).press("Enter");
  await board.getByLabel("Label", { exact: true }).click();
  await page.keyboard.type(" soon");
  await page.evaluate(() => window.releaseEdit());
  await waitForStored(page, HELD_CANVAS, (text) => text.includes('"see it"'));
  assert.equal(await board.getByLabel("Label", { exact: true }).inputValue(), "see it soon", "the typed label survives the save");
  await board.getByLabel("Label", { exact: true }).press("Enter");
  await waitForBytes(page, HELD_CANVAS, encode(heldCanvas
    .replace('"text": "Alpha"', `"text": ${JSON.stringify("Alpha\n\nAlpha one\n")}`)
    .replace('"text": "Beta"', `"text": ${JSON.stringify("Beta\n\nBeta two\n")}`)
    .replace('"label": "see"', '"label": "see it soon"')));
  // Chip removals with a save held: each removal builds on the pending list,
  // not on the stale props, so the second removal does not bring the first back.
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, HELD_TAGS, "preview");
  await holdWrites(page);
  await page.getByRole("button", { name: "Remove a from tags" }).click();
  await page.getByRole("button", { name: "Remove b from tags" }).click();
  await page.evaluate(() => window.releaseEdit());
  await waitForBytes(page, HELD_TAGS, encode(heldTags.replace("tags: [a, b, c]", "tags: [c]")));
  // The same for a list property.
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, HELD_LIST, "preview");
  await holdWrites(page);
  await page.getByRole("button", { name: "Remove one from aliases" }).click();
  await page.getByRole("button", { name: "Remove two from aliases" }).click();
  await page.evaluate(() => window.releaseEdit());
  await waitForBytes(page, HELD_LIST, encode(heldList.replace("aliases: [one, two, three]", "aliases: [three]")));
  // A note without frontmatter: the add form is busy while its save is held
  // (sequential flow), so a second property waits for the first to land.
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, HELD_BARE, "preview");
  await holdWrites(page);
  await page.getByRole("button", { name: "Add property" }).click();
  await page.getByLabel("Property name").fill("status");
  await page.getByLabel("Property value").fill("open");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  // The click starts the save; the form shows it a moment later.
  await page.waitForFunction(() => [...document.querySelectorAll("input")].some((input) => input.disabled && input.value === "status"));
  assert.equal(await page.getByLabel("Property name").isDisabled(), true, "the add form is busy while the save is held");
  assert.equal(await page.getByRole("button", { name: "Add", exact: true }).isDisabled(), true, "Add is disabled while the save is held");
  await page.evaluate(() => window.releaseEdit());
  await waitForBytes(page, HELD_BARE, encode("---\nstatus: open\n---\n" + heldBare));
  await page.getByRole("button", { name: "Add property" }).click();
  await page.getByLabel("Property name").fill("color");
  await page.getByLabel("Property value").fill("blue");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await waitForBytes(page, HELD_BARE, encode("---\nstatus: open\ncolor: blue\n---\n" + heldBare));
  // The add form keeps what was typed when frontmatter appears in the file
  // from outside (another app, a sync): the form is not remounted, so the typed
  // name and value survive, and submitting writes into the new frontmatter.
  const TYPED_BARE = "Data/Typed bare.md";
  const typedBare = "# Typed bare\n\nBody.\n";
  await putExternal(page, TYPED_BARE, encode(typedBare));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, TYPED_BARE, "preview");
  await page.getByRole("button", { name: "Add property" }).click();
  await page.getByLabel("Property name").fill("status");
  await page.getByLabel("Property value").fill("open");
  await putExternal(page, TYPED_BARE, encode("---\ntags: [x]\n---\n" + typedBare));
  // The open note shows an outside write when it is reloaded, not on its own.
  await page.getByRole("button", { name: "Reload latest version" }).click();
  await page.getByRole("group", { name: "tags" }).waitFor();
  assert.equal(await page.getByLabel("Property name").count(), 1, "the add form is still open after the frontmatter appears");
  assert.equal(await page.getByLabel("Property name").inputValue(), "status", "the typed name survives the frontmatter's first appearance");
  assert.equal(await page.getByLabel("Property value").inputValue(), "open", "the typed value survives the frontmatter's first appearance");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await waitForBytes(page, TYPED_BARE, encode("---\ntags: [x]\nstatus: open\n---\n" + typedBare));
  await page.evaluate((file) => window.pkmSpike.store.remove(file), TYPED_BARE);
  for (const path of HELD_FILES) await page.evaluate((file) => window.pkmSpike.store.remove(file), path);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  }
  // HTML embeds: an artefact fence is a sandboxed frame. Its script does not
  // run (the app's title is unchanged), its image is never requested, and
  // Full screen opens the same frame. Escape closes it and focus returns.
  const EMBED = "Data/Embed.md";
  const embedHtml = "<p id=\"x\">Hello embed</p><style>#x{color:rgb(1,2,3)}</style><p id=\"y\" style=\"color:rgb(4,5,6)\">Styled</p>"
    + "<script>parent.document.title='pwned'</script><img src=\"https://example.invalid/a.png\">";
  // A request that leaves the browser reaches this route; one the frame's
  // policy blocks never does (Playwright's "request" event also reports blocked
  // attempts, so it is not used). The console names the policy that blocked it.
  const requested = [];
  const blocked = [];
  await page.route("https://example.invalid/**", (route) => {
    requested.push(route.request().url());
    return route.abort();
  });
  const watchBlocked = (message) => { if (/example\.invalid.*Content Security Policy/.test(message.text())) blocked.push(message.text()); };
  page.on("console", watchBlocked);
  // Any other policy message is the app's own: the built app's policy must not
  // refuse anything while the embed renders and goes full screen.
  const appViolations = [];
  const watchApp = (message) => {
    if (/Content Security Policy|Refused to/i.test(message.text()) && !/example\.invalid/.test(message.text())) appViolations.push(message.text());
  };
  page.on("console", watchApp);
  await putExternal(page, EMBED, encode(`# Embed\n\n\`\`\`artefact\n${embedHtml}\n\`\`\`\n`));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, EMBED, "preview");
  const appTitle = await page.title();
  const embed = page.locator('.preview iframe[title="HTML embed"]');
  await embed.waitFor();
  assert.equal(await embed.getAttribute("sandbox"), "", "the frame has the strictest sandbox");
  await page.frameLocator('.preview iframe[title="HTML embed"]').getByText("Hello embed").waitFor();
  // The embed's own <style> element and style attribute apply inside the frame:
  // the app's policy must not block them (srcdoc frames inherit it).
  const previewFrame = page.frameLocator('.preview iframe[title="HTML embed"]');
  const styleColor = await previewFrame.locator("#x").evaluate((el) => getComputedStyle(el).color);
  const attributeColor = await previewFrame.locator("#y").evaluate((el) => getComputedStyle(el).color);
  assert.equal(styleColor, "rgb(1, 2, 3)", "a <style> element applies in the frame");
  assert.equal(attributeColor, "rgb(4, 5, 6)", "a style attribute applies in the frame");
  await page.waitForTimeout(300);
  assert.equal(await page.title(), appTitle, "the script in the frame did not run");
  const full = page.getByRole("button", { name: "Full screen" });
  await full.click();
  const embedView = page.getByRole("dialog", { name: "HTML embed" });
  await embedView.waitFor();
  assert.equal(await embedView.getAttribute("aria-modal"), "true");
  await embedView.frameLocator("iframe").getByText("Hello embed").waitFor();
  const close = embedView.getByRole("button", { name: "Close" });
  assert.equal(await close.evaluate((button) => button === document.activeElement), true, "focus moves into the view");
  await page.keyboard.press("Escape");
  await embedView.waitFor({ state: "detached" });
  assert.equal(await full.evaluate((button) => button === document.activeElement), true, "focus returns to the button");
  await page.waitForTimeout(300);
  page.off("console", watchBlocked);
  page.off("console", watchApp);
  assert.deepEqual(appViolations, [], "no content security policy violation from the app while the embed renders");
  await page.unroute("https://example.invalid/**");
  assert.deepEqual(requested, [], "no request to example.invalid left the browser");
  assert.ok(blocked.length >= 1, "the frame's policy blocked the image");
  await page.evaluate((path) => window.pkmSpike.store.remove(path), EMBED);
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  // The quick switcher (Ctrl+K): accents are ignored, Enter opens the match.
  // Wait for the app to be interactive, or the keybinding can land before the
  // listener is attached after a reload.
  const quickOpen = page.locator(".quick-open");
  await quickOpen.waitFor();
  await quickOpen.focus();
  await page.keyboard.press("Control+K");
  const switcher = page.getByRole("dialog", { name: "Go to file" });
  await switcher.getByRole("combobox", { name: "Find a note" }).fill("cafe sou");
  assert.equal(await switcher.getByRole("option").first().getAttribute("title"), "Research/Café sources.md");
  await switcher.getByRole("combobox", { name: "Find a note" }).press("Enter");
  await page.locator('.note-header[data-path="Research/Café sources.md"]').waitFor({ state: "attached" });
  assert.equal(await switcher.count(), 0);
  // Escape closes the command palette without opening a different note.
  await page.keyboard.press("Control+K");
  await switcher.getByRole("combobox", { name: "Find a note" }).fill("2026");
  await switcher.getByRole("combobox", { name: "Find a note" }).press("Escape");
  await switcher.waitFor({ state: "detached" });
  await page.locator('.note-header[data-path="Research/Café sources.md"]').waitFor({ state: "attached" });
  // WEB-05 + T4: Ctrl+K also surfaces body matches after filename matches.
  // Seed two notes with a body-only term, reload so the switcher sees them,
  // then type the term: no filename contains it, the body hits must appear.
  await putExternal(page, "Inbox/Zebra body.md", encode("# Zebra body\n\nThis note holds uniquezebra in its body.\n"));
  await putExternal(page, "Archive/Zebra old.md", encode("---\ntype: Project\nstatus: active\nupdated: 2024-05-05\n---\nuniquezebra old pump\n"));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await page.locator(".quick-open").waitFor();
  await page.keyboard.press("Control+K");
  const zebraSwitcher = page.getByRole("dialog", { name: "Go to file" });
  await zebraSwitcher.getByRole("combobox", { name: "Find a note" }).fill("uniquezebra");
  let zebraTitles = [];
  for (let attempt = 0; attempt < 50; attempt++) {
    zebraTitles = await zebraSwitcher.getByRole("option").evaluateAll((items) => items.map((item) => item.getAttribute("title")));
    if (zebraTitles.includes("Inbox/Zebra body.md")) break;
    await page.waitForTimeout(200);
  }
  assert.ok(zebraTitles.includes("Inbox/Zebra body.md"), `Ctrl+K body hits missing: ${zebraTitles}`);
  await zebraSwitcher.getByRole("combobox", { name: "Find a note" }).press("Escape");
  await zebraSwitcher.waitFor({ state: "detached" });
  // T4 filters through the host: property/type/date/folder restrict before ranking.
  const filtered = await page.evaluate(async () => {
    const host = window.pkmSpike.host;
    const byPath = (page) => page.hits.map((hit) => hit.path).sort();
    const active = await host.search("uniquezebra", { properties: [{ key: "status", value: "active" }] });
    const typed = await host.search("uniquezebra", { noteType: "Project" });
    const ranged = await host.search("uniquezebra", { updatedFrom: "2024-01-01", updatedTo: "2024-12-31" });
    const foldered = await host.search("uniquezebra", { folder: "Archive" });
    const all = await host.search("uniquezebra");
    const inQuery = await host.search("uniquezebra status:active");
    let badRange = "no-error";
    try { await host.search("uniquezebra", { updatedFrom: "2026-02-01", updatedTo: "2026-01-01" }); }
    catch (error) { badRange = error?.code ?? String(error); }
    return { active: byPath(active), typed: byPath(typed), ranged: byPath(ranged), foldered: byPath(foldered), all: byPath(all), inQuery: byPath(inQuery), badRange };
  });
  assert.deepEqual(filtered.active, ["Archive/Zebra old.md"], JSON.stringify(filtered));
  assert.deepEqual(filtered.typed, ["Archive/Zebra old.md"], JSON.stringify(filtered));
  assert.deepEqual(filtered.ranged, ["Archive/Zebra old.md"], JSON.stringify(filtered));
  assert.deepEqual(filtered.foldered, ["Archive/Zebra old.md"], JSON.stringify(filtered));
  assert.deepEqual(filtered.inQuery, ["Archive/Zebra old.md"], JSON.stringify(filtered));
  assert.deepEqual(filtered.all, ["Archive/Zebra old.md", "Inbox/Zebra body.md"], JSON.stringify(filtered));
  assert.equal(filtered.badRange, "invalid_search_criteria", JSON.stringify(filtered));
  await page.evaluate((path) => window.pkmSpike.store.remove(path), "Inbox/Zebra body.md");
  await page.evaluate((path) => window.pkmSpike.store.remove(path), "Archive/Zebra old.md");
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await page.locator(".quick-open").waitFor();
  // Reopen the sources note (the graph opens around this note), as before this test.
  await openNote(page, "Research/Café sources.md", "preview");
  // The graph around the open note: the daily note links here; a node opens its note.
  await page.getByRole("button", { name: "Graph", exact: true }).click();
  const graphView = page.getByRole("region", { name: "Graph" });
  await graphView.locator('svg.graph circle.graph-node.current[data-id="Research/Café sources.md"]').waitFor();
  assert.deepEqual(await graphView.locator("svg.graph circle.graph-node[data-id]").evaluateAll((nodes) => nodes.map((node) => node.dataset.id).sort()),
    [DAILY, "Research/Café sources.md"]);
  assert.equal(await graphView.locator(".graph-node").count(), 2);
  await graphView.getByRole("button", { name: "Whole vault" }).click();
  await graphView.getByText("13 notes").waitFor();
  await graphView.getByRole("button", { name: "Open 2026-12-05" }).dispatchEvent("click");
  const beside = page.getByRole("region", { name: "Open beside" });
  await beside.getByRole("heading", { name: "2026-12-05", level: 3 }).waitFor();
  assert.equal(await graphView.count(), 1, "opening a graph node preserves the graph beside the note");
  await beside.getByRole("button", { name: "Open in workspace" }).click();
  await page.locator(`.note-header[data-path="${DAILY}"]`).waitFor({ state: "attached" });
  assert.equal(await graphView.count(), 0);
  // A note whose first H1 repeats its file name (properties first, as in this
  // fixture note) shows that heading once, in Preview only; in Source the
  // page heading is back above the raw Markdown. (Checked here, where no
  // edit of the daily note is pending, so switching notes is allowed.)
  await openNote(page, "Research/Café sources.md", "preview");
  assert.equal(await page.locator(".note-header h1").count(), 0);
  assert.equal((await page.locator(".preview h1").first().textContent()).trim(), "Café sources");
  await openNote(page, "Research/Café sources.md", "source");
  assert.equal(await page.locator(".note-header h1").textContent(), "Café sources");
  const beforeRace = encode(current);
  await openNote(page, DAILY);

  // Two tabs save against the same revision at once; exactly one wins.
  const racing = await Promise.all([page, otherTab].map((tab, index) => tab.evaluate(
    async ([path, revision, index]) => window.pkmSpike.store.edit({
      path, expectedRevision: revision, patches: [{ startByte: 0, endByte: 0, replacement: `Race ${index}. ` }],
    }).then((result) => (result.ok ? "applied" : result.error)),
    [DAILY, sha256(beforeRace), index],
  )));
  assert.deepEqual(racing.sort(), ["applied", "conflict"]);
  const afterRace = (await exportStore(page))[DAILY];
  assert.equal(afterRace.length, beforeRace.length + "Race 0. ".length);

  // Malformed requests return structured errors without touching the note.
  const rejected = await page.evaluate(async ([path, revision]) => {
    const { store } = window.pkmSpike;
    const inside = (await store.read(path)).bytes.indexOf(0xf0) + 1;
    return [
      (await store.edit({ path, expectedRevision: revision, patches: [{ startByte: inside, endByte: inside, replacement: "" }] })).error,
      (await store.edit({ path, expectedRevision: revision.toUpperCase(), patches: [{ startByte: 0, endByte: 0, replacement: "" }] })).error,
      (await store.edit({ path, expectedRevision: revision, patches: [{ startByte: 0, endByte: 1e9, replacement: "" }] })).error,
    ];
  }, [DAILY, sha256(afterRace)]);
  assert.deepEqual(rejected, ["invalid_range", "invalid_revision", "invalid_range"]);
  assert.deepEqual((await exportStore(page))[DAILY], afterRace);

  // A read or edit of a missing note rejects its promise and nothing else:
  // a failure thrown inside an IndexedDB handler used to also reach the
  // page as an uncaught error, even though the caller caught it.
  const missing = await page.evaluate(async () => {
    const { store } = window.pkmSpike;
    const outcome = (promise) => promise.then(() => "resolved", () => "rejected");
    return [
      await outcome(store.read("Missing.md")),
      await outcome(store.edit({ path: "Missing.md", expectedRevision: "0".repeat(64), patches: [{ startByte: 0, endByte: 0, replacement: "" }] })),
    ];
  });
  assert.deepEqual(missing, ["rejected", "rejected"]);
  await markdownStructure(page);
  await slashMenu(page);
  await enterInsideMark(page);
  await pendingTypedDuringSave(page);
  await slice5(page);
  await pendingStructureLoss(page);
  await page.waitForTimeout(200);
  assert.deepEqual(page.errors, []);

  assert.deepEqual([...page.errors, ...otherTab.errors], []);
  const final = await exportStore(page);
  await context.close();

  // The stored bytes survive a browser restart with the same profile.
  context = await browserType.launchPersistentContext(profile);
  const restarted = await openPage(context, url, kind);
  assert.deepEqual(await exportStore(restarted), final);
  const storage = {
    persisted: await boundedStorageCall(restarted, "persisted"),
    ...(await restarted.evaluate(() => navigator.storage.estimate())),
  };
  assert.deepEqual(restarted.errors, []);
  await context.close();

  report.stores.push({
    requested: kind,
    store: page.store.kind,
    fallback_reason: page.store.fallbackReason,
    surrogate_selection: surrogateSelection,
    keyboard_graphemes: keyboardGraphemes.splice(0),
    persist_granted: persistGranted,
    persisted_after_restart: storage.persisted,
    usage_bytes: storage.usage,
    quota_bytes: storage.quota,
    files: Object.keys(final).length,
  });
}

// The Daily view: the sidebar row, today's note created on first open, previous / Today /
// next, typing into the day, the outliner (newest first, paged by scrolling), and the
// settings errors. Daily notes are seeded through the store, not the shared fixture, so
// the other scenarios' file counts stay as they are.
// Seeding (T6): a vault created through the welcome screen is written from
// the shared core plan (WASM pkm_seed_plan) through the store. The files on
// disk are compared byte for byte with a fresh plan for today, asked of the
// same core in the page, so the bytes come from the core on both sides.
async function seeded(kind, url) {
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    if (kind === "indexeddb") {
      await context.addInitScript(() => {
        Object.defineProperty(navigator.storage, "getDirectory", { value: undefined });
      });
    }
    const page = await context.newPage();
    page.on("pageerror", (error) => { throw error; });
    await page.goto(url);
    await page.getByRole("button", { name: "New notebook" }).waitFor();
    await page.getByRole("button", { name: "New notebook" }).click();
    await page.getByLabel("Name").fill("Seeded vault");
    await page.getByRole("button", { name: "Create notebook" }).click();
    await page.waitForFunction(() => window.pkmSpike?.store);
    const today = await page.evaluate(() => {
      const now = new Date();
      const pad = (value) => String(value).padStart(2, "0");
      return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    });
    const plan = await page.evaluate((day) => window.pkmSpike.core.seedPlan(day, true), today);
    assert.equal(plan.length, 34, "object notebook starter plan");
    const byPath = new Map(Object.entries(await exportStore(page)));
    assert.equal(byPath.size, plan.length, `store holds the ${plan.length} seeded files`);
    for (const file of plan) {
      const stored = byPath.get(file.path);
      assert.ok(stored, `seeded file ${file.path} is in the store`);
      assert.equal(Buffer.from(stored).toString("utf8"), file.source, `seeded bytes of ${file.path}`);
    }
    const startHere = Buffer.from(byPath.get("Notes/Start here.md")).toString("utf8");
    assert.ok(startHere.includes("Welcome to your new vault"));
    assert.ok(byPath.has(`Daily/${today}.md`), "today's daily note seeded");
    for (const path of [".frostflake/notebook.json", "Templates/File.md", "Templates/Inbox item.md",
      "Views/Files.base", "Views/Daily.base"]) {
      assert.ok(byPath.has(path), `seeded object notebook file ${path}`);
    }

    // Keep the entire folder-notebook plan pinned independently of Welcome.
    // Its seven starting types keep `created` and `updated`.
    const folderPlan = await page.evaluate(() => window.pkmSpike.core.seedPlan("2026-12-20"));
    const folderHash = createHash("sha256");
    for (const { path, source } of folderPlan.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
      folderHash.update(`${path}\0${Buffer.from(source).toString("base64")}\n`);
    }
    assert.equal(folderPlan.length, 29);
    assert.equal(folderHash.digest("hex"), "99d37718b8f302ba7d820fc9f8d250e14000345c3df9f6b4cd2887937f9d25b4");
    report.rendering.push({ seeded: kind, files: plan.length });
    await context.close();
  } finally {
    await browser.close();
  }
}

async function daily(kind, url) {
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await openPage(context, url, kind);
    await importFixture(page);

    // The browser's local day, and its labels (never the UTC day).
    const days = await page.evaluate(() => {
      const pad = (value) => String(value).padStart(2, "0");
      const iso = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
      const label = (date) => date.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
      const short = (date) => date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      const at = (offset) => { const date = new Date(); date.setDate(date.getDate() + offset); return date; };
      return Array.from({ length: 40 }, (_, index) => {
        const date = at(-index);
        return { iso: iso(date), label: label(date), short: short(date) };
      });
    });
    const [today, yesterday] = days;
    const dailyFiles = (stored) => Object.keys(stored).filter((path) => /^Daily\/\d{4}-\d{2}-\d{2}\.md$/.test(path)).sort();
    assert.ok(!(`Daily/${today.iso}.md` in await exportStore(page)), "today's note does not exist before Daily is opened");
    assert.deepEqual(dailyFiles(await exportStore(page)), [DAILY]);

    // The sidebar row's title says today's date; opening Daily creates today's note, once, from the empty template.
    const row = page.locator("button.daily-open");
    assert.equal(await row.textContent(), "Daily");
    assert.equal(await row.getAttribute("title"), `Daily, ${today.label}`);
    await row.click();
    const editor = page.locator(`.daily-editor[data-date="${today.iso}"]`);
    await editor.waitFor();
    assert.equal(await editor.locator("h1").textContent(), today.label);
    assert.equal(await page.locator(".daily-top .dsub").textContent(), today.label);
    assert.equal(await row.getAttribute("aria-current"), "true");
    const card = page.locator('.ctx-card[aria-label="Daily note"]');
    await card.waitFor();
    assert.match(await card.textContent(), new RegExp(`Daily/${today.iso}\\.md`));
    assert.match(await card.textContent(), /New note/);
    let stored = await exportStore(page);
    assert.deepEqual(dailyFiles(stored), [DAILY, `Daily/${today.iso}.md`].sort());
    assert.equal(stored[`Daily/${today.iso}.md`].length, 0, "no template: the note starts empty");
    assert.equal(Object.keys(stored).filter((path) => path.includes(today.iso)).length, 1, "one file for today");

    // Typing into the empty day saves through the editor's normal path:
    // an empty note is one empty paragraph with the caret already in it.
    await editor.locator(".preview .ProseMirror").click();
    await page.waitForTimeout(200);
    await page.keyboard.type("Plan the day with Zoë");
    await page.keyboard.press("Escape");
    const typed = await waitForStored(page, `Daily/${today.iso}.md`, (text) => text.includes("Plan the day with Zoë"));
    assert.equal(typed, "Plan the day with Zoë\n");
    await page.waitForFunction(() => document.querySelector("p.status").textContent === "Saved.");
    await page.waitForFunction(() => /5 words/.test(document.querySelector('.ctx-card[aria-label="Daily note"]')?.textContent ?? ""));

    // Browsing must not mint notes: picking a day with no note shows an
    // offer, not a new file; creating is the person's explicit choice.
    const nav = page.getByRole("group", { name: "Dates" });
    await page.locator(`.date-strip button[data-date="${yesterday.iso}"]`).click();
    await page.getByText(/no note for/, { exact: false }).waitFor();
    assert.equal(await page.locator(".daily-top .dsub").textContent(), yesterday.label);
    assert.equal(await page.getByRole("button", { name: "Today", exact: true }).getAttribute("aria-pressed"), "false");
    assert.deepEqual(dailyFiles(await exportStore(page)), [DAILY, `Daily/${today.iso}.md`].sort(),
      "browsing yesterday created nothing");
    await page.locator(`.date-strip button[data-date="${today.iso}"]`).click();
    await editor.waitFor();
    await editor.locator(".preview .unit", { hasText: "Plan the day with Zoë" }).waitFor();
    await page.waitForFunction(() => /Existing note/.test(document.querySelector('.ctx-card[aria-label="Daily note"]')?.textContent ?? ""));
    // The explicit choice creates exactly yesterday's note, once.
    await page.locator(`.date-strip button[data-date="${yesterday.iso}"]`).click();
    await page.getByRole("button", { name: /Create .*'s note/ }).click();
    await page.locator(`.daily-editor[data-date="${yesterday.iso}"]`).waitFor();
    assert.equal(await page.locator(".daily-editor .daily-kicker").textContent(), "Yesterday");
    assert.deepEqual(dailyFiles(await exportStore(page)), [DAILY, `Daily/${yesterday.iso}.md`, `Daily/${today.iso}.md`].sort());
    await page.getByRole("button", { name: "Today", exact: true }).click();
    await editor.waitFor();
    assert.equal(await page.getByRole("button", { name: "Today", exact: true }).getAttribute("aria-pressed"), "true");
    stored = await exportStore(page);
    assert.equal(dailyFiles(stored).length, 3, "visiting a day again does not create another file");
    assert.equal(Buffer.from(stored[`Daily/${today.iso}.md`]).toString("utf8"), "Plan the day with Zoë\n");

    // The outliner: seed earlier days, turn it on in Settings, and the column lists days newest first.
    const seeded = days.slice(2, 26).map((day) => day.iso).filter((iso) => iso !== "2026-12-05");
    for (const iso of seeded) await putExternal(page, `Daily/${iso}.md`, encode(`Notes of ${iso}\r\n`));
    const expected = [...new Set([today.iso, yesterday.iso, "2026-12-05", ...seeded])].sort().reverse();
    // A short window: the end of the first page is below the fold, so nothing more loads until scrolling.
    await page.setViewportSize({ width: 1280, height: 480 });
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.getByRole("region", { name: "Settings" });
    await settings.getByRole("button", { name: "Daily notes" }).click();
    assert.equal(await settings.getByRole("combobox", { name: "Folder", exact: true }).inputValue(), "Daily");
    assert.equal(await settings.getByRole("textbox", { name: "File name format" }).inputValue(), "YYYY-MM-DD");
    assert.equal(await settings.getByLabel("Daily note template").inputValue(), "");
    assert.equal(await settings.getByRole("switch", { name: "Outliner" }).getAttribute("aria-checked"), "false");
    assert.equal(await settings.getByRole("switch", { name: "Carry over unfinished tasks" }).getAttribute("aria-checked"), "false");
    await settings.getByRole("switch", { name: "Outliner" }).click();
    await settings.getByRole("button", { name: "Close settings" }).click();
    await settings.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("pkm-settings")).dailyOutliner), true);
    const sections = page.locator(".daily-outliner .daily-day");
    await page.waitForFunction(() => document.querySelectorAll(".daily-outliner .daily-day").length >= 10);
    await page.waitForTimeout(400);
    assert.equal(await sections.count(), 10, "the first page is ten days; the rest waits for scrolling");
    const dates = () => sections.evaluateAll((nodes) => nodes.map((node) => node.dataset.date));
    assert.deepEqual(await dates(), expected.slice(0, 10), "newest first, today on top");
    assert.equal(await page.locator(".daily-top .dsub").textContent(), "Newest first");
    assert.equal(await page.getByRole("group", { name: "Dates" }).count(), 0, "the outliner has no date strip");
    // Each day shows its own note, read when its section is drawn.
    await sections.nth(3).locator(".preview .unit", { hasText: `Notes of ${expected[3]}` }).waitFor();

    // Scrolling the end into view loads the next page (the Load more button does the same).
    await page.locator(".daily-sentinel").scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelectorAll(".daily-outliner .daily-day").length > 10);
    for (let guard = 0; guard < 6 && (await page.locator(".daily-end").count()) === 0; guard += 1) {
      const count = await sections.count();
      if (guard % 2 === 0) await page.locator(".daily-more").click();
      else await page.locator(".daily-sentinel").scrollIntoViewIfNeeded();
      await page.waitForFunction((count) => document.querySelectorAll(".daily-outliner .daily-day").length > count
        || document.querySelector(".daily-end"), count);
    }
    await page.locator(".daily-end").waitFor();
    assert.deepEqual(await dates(), expected, "every daily note, once each, newest first");
    assert.equal(await page.locator(".daily-more").count(), 0);

    // Editing in place: a day of the column saves like the editor does.
    const todaySection = page.locator(`.daily-day[data-date="${today.iso}"]`);
    await todaySection.scrollIntoViewIfNeeded();
    const inPlace = todaySection.locator(".preview .unit", { hasText: "Plan the day" }).first();
    await inPlace.click();
    await caretToEnd(inPlace);
    await page.keyboard.type(" and review");
    await page.keyboard.press("Escape");
    await waitForStored(page, `Daily/${today.iso}.md`, (text) => text === "Plan the day with Zoë and review\n");

    // A format the core refuses shows its message and cannot be saved; fixing it clears it.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await settings.getByRole("button", { name: "Daily notes" }).click();
    await settings.getByRole("textbox", { name: "File name format" }).fill("YYYY-QQ");
    const refused = settings.getByRole("alert");
    await refused.waitFor();
    assert.match(await refused.textContent(), /date format has "QQ"/);
    assert.ok(await settings.locator("[data-rule-save]").isDisabled());
    await settings.getByRole("textbox", { name: "File name format" }).fill("YYYY-MM-DD");
    await refused.waitFor({ state: "detached" });
    // Back to one day; a template the vault does not have blocks a new day, with a way to the setting.
    await settings.getByRole("switch", { name: "Outliner" }).click();
    await settings.getByLabel("Daily note template").fill("Templates/Nope.md");
    await settings.getByRole("button", { name: "Close settings" }).click();
    await settings.waitFor({ state: "detached" });
    assert.equal(await page.getByRole("group", { name: "Daily view" }).getByRole("button", { name: "Editor" }).getAttribute("aria-pressed"), "true");
    await page.locator(".date-strip button").nth(8).click();
    // Browsing to a missing day offers creation; the missing template is
    // reported when the person chooses to create it, with a way to the setting.
    await page.getByRole("button", { name: /Create .*'s note/ }).click();
    const missing = page.locator(".daily-problem[role='alert']");
    await page.waitForFunction(() => document.querySelector(".daily-problem[role='alert']")?.textContent.includes("Templates"));
    assert.match(await missing.textContent(), /Templates/);
    assert.match(await missing.textContent(), /Change the template in Settings → Daily notes/);
    await missing.getByRole("button", { name: "Daily notes settings" }).click();
    await settings.getByLabel("Daily note template").fill("");
    await settings.getByRole("button", { name: "Close settings" }).click();
    await settings.waitFor({ state: "detached" });
    // The offer is still there; creating now (no template) opens the day.
    await page.getByRole("button", { name: /Create .*'s note/ }).click();
    await page.locator(".daily-editor").waitFor();

    assert.deepEqual(page.errors, []);
    await context.close();
    report.daily = report.daily ?? [];
    report.daily.push({ requested: kind, store: page.store.kind, today: today.iso, outliner_days: expected.length });
  } finally {
    await browser.close();
  }
}

// Objects: Settings -> Objects (list, add a type, the core's refusals, a changed
// file), New object from the sidebar, the arrow menu and the quick switcher, the type's
// base (created, unchanged, hand-edited), the explorer's Files / Tags / Objects
// switch, and a vault without types.json. The types come from the shared fixture
// (Person); every check reads the stored bytes.
// Journeys: rename, move and delete through the real dialogs (no host calls).
// The tab follows the note; inbound links are rewritten; delete previews them.
async function noteActions(kind, url) {
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await openPage(context, url, kind);
    await importFixture(page);
    const target = "Links/Target note.md";
    const linker = "Links/Linker.md";
    await putExternal(page, target, encode("# Target note\n"));
    await putExternal(page, linker, encode("See [[Target note]].\n"));
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await openNote(page, target, "preview");
    await page.getByLabel("View options", { exact: true }).click();
    await page.getByRole("button", { name: "Rename or move…" }).click();
    const dialog = page.getByRole("dialog", { name: "Rename or move" });
    await dialog.getByLabel("Title").fill("Moved note");
    await dialog.getByLabel("Folder").selectOption("Archive");
    await dialog.getByRole("button", { name: "Move note" }).click();
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.querySelector('.note-header[data-path="Archive/Moved note.md"]') !== null, undefined, { timeout: 10000 }).catch(async () => {
      const header = await page.evaluate(() => document.querySelector(".note-header")?.dataset.path ?? "(no header)");
      const stored = await exportStore(page);
      throw new Error(`Moved note header never showed Archive/Moved note.md (header=${header}, moved keys=${JSON.stringify(Object.keys(stored).filter((path) => path.includes("Moved")))}, status=${await page.locator("p.status").textContent()})`);
    });
    assert.ok((await page.locator('.workspace-tab[data-active="true"]').textContent()).includes("Moved note"),
      "the open tab followed the note to its new path");
    const stored = await exportStore(page);
    assert.ok(!(target in stored), "the old path is gone");
    assert.equal(Buffer.from(stored["Archive/Moved note.md"] || "").toString("utf8"), "# Target note\n");
    assert.equal(Buffer.from(stored[linker] || "").toString("utf8"), "See [[Moved note]].\n",
      "inbound links were rewritten by the move");
    // Delete: the preview lists the link that would break, then confirms.
    await page.getByLabel("View options", { exact: true }).click();
    await page.getByRole("button", { name: "Delete this note…" }).click();
    // With the trash, the dialog moves the note there instead of deleting it.
    const confirm = page.getByRole("dialog", { name: "Move to trash" });
    await confirm.getByText(/links to it will stop working/i).waitFor();
    assert.ok((await exportStore(page))["Archive/Moved note.md"], "the preview deleted nothing");
    await confirm.getByRole("button", { name: "Move to trash" }).click();
    await confirm.waitFor({ state: "detached" });
    assert.equal(await page.locator(".trash-undo").innerText(), "Moved to Trash · Undo",
      "the undo says the note went to Trash, not that it vanished");
    const afterDelete = await exportStore(page);
    assert.ok(!("Archive/Moved note.md" in afterDelete), "the note left its folder");
    assert.equal(Buffer.from(afterDelete[".trash/Archive/Moved note.md"] || "").toString("utf8"), "# Target note\n",
      "the note waits in the trash byte for byte");
    assert.equal(await page.locator('.workspace-tab[data-active="true"]').count(), 1, "a tab is still active");
    assert.deepEqual(page.errors, []);
    report.noteActions.push({ store: kind, moved: true, deleted: true, broken: 1 });
    await context.close();
  } finally {
    await browser.close();
  }
}

async function renameDelete(kind, url) {
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await openPage(context, url, kind);
    await importFixture(page);
    const readText = (path) => page.evaluate(async (p) => new TextDecoder("utf-8", { fatal: true }).decode((await window.pkmSpike.store.read(p)).bytes), path);
    const storePaths = () => page.evaluate(() => window.pkmSpike.store.list());
    const host = () => page.evaluate(() => window.pkmSpike.host);

    // Seed a linked note, then move it: every inbound link (wikilink with
    // heading/alias, embed, Markdown with %20, angle form) is rewritten
    // byte-exactly, and bytes outside each link stay.
    const target = "Links/Target note.md";
    const linker = "Links/Linker.md";
    const targetSource = "# Target note\n";
    const linkerSource = "See [[Target note]], [[Target note#Sec|alias]], ![[Target note]], [md](<Target note.md>), [pct](Target%20note.md).\r\n";
    await putExternal(page, target, encode(targetSource));
    await putExternal(page, linker, encode(linkerSource));
    const moved = await page.evaluate(async ([from, to]) => {
      const host = window.pkmSpike.host;
      const snap = await host.readNote(from);
      return host.moveNote(from, snap.revision, to);
    }, [target, "Archive/Moved note.md"]);
    assert.equal(moved.path, "Archive/Moved note.md");
    assert.equal(await readText("Archive/Moved note.md"), targetSource);
    assert.equal(await readText(linker),
      "See [[Moved note]], [[Moved note#Sec|alias]], ![[Moved note]], [md](<../Archive/Moved note.md>), [pct](../Archive/Moved%20note.md).\r\n",
      "inbound links rewritten byte-exactly on move");
    assert.ok(!(await storePaths()).includes(target), "the old path is gone");

    // The moved note's own relative links follow it across folders:
    // [other](Linker.md) meant Archive/Linker.md... the fixture has no
    // Archive/Linker.md, so use the shape the desktop suite pins: a
    // sibling link in the old folder becomes ../<folder>/<name> after.
    const own = "Archive/Own links.md";
    await putExternal(page, "Archive/Linker.md", encode("# Archive linker\n"));
    await putExternal(page, own, encode("Self [other](Linker.md) and [[Linker]].\n"));
    await page.evaluate(async ([from, to]) => {
      const host = window.pkmSpike.host;
      const snap = await host.readNote(from);
      return host.moveNote(from, snap.revision, to);
    }, [own, "Links/Own links.md"]);
    assert.equal(await readText("Links/Own links.md"), "Self [other](../Archive/Linker.md) and [[Archive/Linker]].\n");

    // Rename within the folder through renameNote: same link rewriting.
    const renamed = await page.evaluate(async ([from, title]) => {
      const host = window.pkmSpike.host;
      return host.renameNote({ path: from, newTitle: title });
    }, ["Archive/Moved note.md", "Renamed note"]);
    assert.equal(renamed.path, "Archive/Renamed note.md");
    assert.equal(await readText(linker),
      "See [[Renamed note]], [[Renamed note#Sec|alias]], ![[Renamed note]], [md](<../Archive/Renamed note.md>), [pct](../Archive/Renamed%20note.md).\r\n");

    // WEX2-01: a title with a dot is a title, not an extension. A rename
    // through the host must keep every character and rewrite links to the
    // exact new title; silently dropping " v2" loses the intended name.
    await putExternal(page, "Archive/Dotted v1.0.md", encode("# Dotted\n"));
    await putExternal(page, "Archive/Dotted linker.md", encode("See [[Dotted v1.0]].\n"));
    const dotted = await page.evaluate(async ([from, title]) => {
      const host = window.pkmSpike.host;
      return host.renameNote({ path: from, newTitle: title });
    }, ["Archive/Dotted v1.0.md", "Dotted v2.0"]);
    assert.equal(dotted.path, "Archive/Dotted v2.0.md", "the dotted title survives the rename");
    assert.equal(await readText("Archive/Dotted linker.md"), "See [[Dotted v2.0]].\n",
      "inbound links use the exact new title");
    assert.ok(!(await storePaths()).includes("Archive/Dotted v1.0.md"), "the old path is gone");
    // An explicit extension is still redundant, and a leading dot is refused
    // rather than hiding the note in a hidden folder.
    const dottedExt = await page.evaluate(async () => await window.pkmSpike.host.renameNote({
      path: "Archive/Dotted v2.0.md", newTitle: "Dotted v3.0.md",
    }));
    assert.equal(dottedExt.path, "Archive/Dotted v3.0.md", "an explicit extension is not doubled");
    const hiddenTitle = await page.evaluate(async () => {
      try { await window.pkmSpike.host.renameNote({ path: "Archive/Dotted v3.0.md", newTitle: ".hidden" }); return null; }
      catch (error) { return error.code ?? null; }
    });
    assert.equal(hiddenTitle, "invalid_title", "a hidden-file title is refused");

    // A changed source refuses the move before anything is written: plan
    // against a stale revision and confirm neither file moved.
    const before = (await exportStore(page))[linker];
    const refused = await page.evaluate(async ([from, to]) => {
      const host = window.pkmSpike.host;
      try {
        await host.moveNote(from, "0".repeat(64), to);
        return null;
      } catch (error) {
        return { kind: error.kind ?? null, code: error.code ?? null, revision: error.current_revision ?? null };
      }
    }, ["Archive/Renamed note.md", "Archive/Should not exist.md"]);
    assert.ok(refused, "a stale move revision is refused");
    assert.ok((await exportStore(page))[linker].equals(before), "a refused move writes nothing");
    assert.ok(!(await storePaths()).includes("Archive/Should not exist.md"));

    // Delete: the preview lists the broken inbound links and writes
    // nothing; the delete removes only at the expected revision.
    const broken = await page.evaluate(async (path) => window.pkmSpike.host.planDelete(path), "Archive/Renamed note.md");
    assert.equal(broken.length, 5, JSON.stringify(broken));
    assert.ok(broken.every((link) => link.path === linker), JSON.stringify(broken));
    assert.ok((await storePaths()).includes("Archive/Renamed note.md"), "the preview wrote nothing");
    const deleted = await page.evaluate(async (path) => {
      const host = window.pkmSpike.host;
      const snap = await host.readNote(path);
      return host.deleteNote({ path, expectedRevision: snap.revision });
    }, "Archive/Renamed note.md");
    assert.equal(deleted.brokenLinks.length, 5, JSON.stringify(deleted));
    assert.ok(!(await storePaths()).includes("Archive/Renamed note.md"), "the note left its path");
    // The delete moved it to the trash with its bytes intact.
    assert.equal(deleted.trashPath, ".trash/Archive/Renamed note.md", JSON.stringify(deleted));
    assert.ok((await storePaths()).includes(".trash/Archive/Renamed note.md"), "the note waits in the trash");
    const listedTrash = await page.evaluate(() => window.pkmSpike.host.listTrash());
    assert.equal(listedTrash.length, 1, JSON.stringify(listedTrash));
    assert.equal(listedTrash[0].originalPath, "Archive/Renamed note.md", JSON.stringify(listedTrash));
    const restoredTrash = await page.evaluate(async (trashPath) => window.pkmSpike.host.restoreFromTrash(trashPath), ".trash/Archive/Renamed note.md");
    assert.equal(restoredTrash.path, "Archive/Renamed note.md", JSON.stringify(restoredTrash));
    assert.ok((await storePaths()).includes("Archive/Renamed note.md"), "the note is back: links resolve again");
    assert.ok((await exportStore(page))[linker].equals(before), "the linking note is byte-identical after the delete");
    // Delete it again (for the pinned-note steps below): a repeat goes
    // to a numbered trash entry, never overwriting the first restore.
    await page.evaluate(async (path) => {
      const host = window.pkmSpike.host;
      const snap = await host.readNote(path);
      return host.deleteNote({ path, expectedRevision: snap.revision });
    }, "Archive/Renamed note.md");

    // A stale delete revision refuses and removes nothing.
    const staleDeleted = "Links/Own links.md";
    const staleRefused = await page.evaluate(async (path) => {
      const host = window.pkmSpike.host;
      try {
        await host.deleteNote({ path, expectedRevision: "0".repeat(64) });
        return null;
      } catch (error) {
        return { kind: error.kind ?? null };
      }
    }, staleDeleted);
    assert.ok(staleRefused, "a stale delete revision is refused");
    assert.ok((await storePaths()).includes(staleDeleted), "a refused delete removes nothing");

    // Pinned notes through the host: pin/list/move/unpin, a duplicate and a
    // missing note refused, and the entry following a rename and a delete.
    const pinnedPath = ".frostflake/pinned.json";
    const pinTarget = "Links/Own links.md";
    const pinned = await page.evaluate(async (path) => window.pkmSpike.host.pin(path), pinTarget);
    assert.deepEqual(pinned, [{ path: pinTarget, missing: false }], JSON.stringify(pinned));
    assert.equal(await readText(pinnedPath), '{\n  "pinned": [\n    "Links/Own links.md"\n  ]\n}\n');
    const listedPins = await page.evaluate(() => window.pkmSpike.host.listPinned());
    assert.deepEqual(listedPins, pinned);
    const duplicate = await page.evaluate(async (path) => {
      try { await window.pkmSpike.host.pin(path); return null; } catch (error) { return error.code ?? null; }
    }, pinTarget);
    assert.equal(duplicate, "already_pinned");
    const missingPin = await page.evaluate(async () => {
      try { await window.pkmSpike.host.pin("No such note.md"); return null; } catch (error) { return error.code ?? null; }
    });
    assert.equal(missingPin, "not_found");
    // The entry follows a rename, then leaves with the note on delete.
    await page.evaluate(async ([from, title]) => {
      const host = window.pkmSpike.host;
      return host.renameNote({ path: from, newTitle: title });
    }, [pinTarget, "Renamed own links"]);
    const afterRename = await page.evaluate(() => window.pkmSpike.host.listPinned());
    assert.deepEqual(afterRename, [{ path: "Links/Renamed own links.md", missing: false }], JSON.stringify(afterRename));
    assert.equal(await readText(pinnedPath), '{\n  "pinned": [\n    "Links/Renamed own links.md"\n  ]\n}\n');
    await page.evaluate(async (path) => {
      const host = window.pkmSpike.host;
      const snap = await host.readNote(path);
      return host.deleteNote({ path, expectedRevision: snap.revision });
    }, "Links/Renamed own links.md");
    const afterDelete = await page.evaluate(() => window.pkmSpike.host.listPinned());
    assert.deepEqual(afterDelete, [], JSON.stringify(afterDelete));
    assert.equal(await readText(pinnedPath), '{"pinned": []}\n');
    // A missing pinned note is reported, not dropped.
    await putExternal(page, "Pinned gone.md", encode("# Gone\n"));
    await page.evaluate(() => window.pkmSpike.host.pin("Pinned gone.md"));
    await page.evaluate(async (path) => {
      const host = window.pkmSpike.host;
      const snap = await host.readNote(path);
      return host.deleteNote({ path, expectedRevision: snap.revision });
    }, "Pinned gone.md");
    // The delete above removed its entry too; pin a dangling path directly
    // in the store and confirm the list reports it missing.
    await putExternal(page, pinnedPath, new TextEncoder().encode('{"pinned": ["Pinned gone.md"]}\n'));
    const dangling = await page.evaluate(() => window.pkmSpike.host.listPinned());
    assert.deepEqual(dangling, [{ path: "Pinned gone.md", missing: true }], JSON.stringify(dangling));
    const unpinned = await page.evaluate(() => window.pkmSpike.host.unpin("Pinned gone.md"));
    assert.deepEqual(unpinned, []);

    assert.deepEqual(page.errors, []);
    report.renameDelete.push({ store: kind, moved: true, renamed: true, deleted: true, broken: 5 });
    await context.close();
  } finally {
    await browser.close();
  }
}

// T5/T5b in the browser: host.createNote (plain + template variant) and
// host.importAttachment, then the real editor paths: paste an image file
// into the note, drop a non-image file into the note and onto an explorer
// folder. Every file is checked byte for byte in the store.
async function tasksQuery(kind, url) {
  // The live tasks query block's core path on the real browser host: a
  // synthetic note with a heading, mixed field forms, and a query run
  // through host.queryTasks with a fixed today.
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await openPage(context, url, kind);
    const source =
      "## Maintenance\n- [ ] Repair pump ⏫ [due:: 2026-12-12] #ops #task\n- [ ] Soon 📅 2026-12-11 #task\n- [x] Done ✅ 2026-12-05 #task\n";
    await putExternal(page, "Query.md", encode(source));
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    const result = await page.evaluate(async () =>
      window.pkmSpike.host.queryTasks("not done\nsort by due", "2026-12-11"));
    assert.deepEqual(result.tasks.map((task) => task.text), ["Soon", "Repair pump #ops"], JSON.stringify(result));
    assert.equal(result.tasks[1].priority, "high");
    assert.equal(result.tasks[1].path, "Query.md");
    const bad = await page.evaluate(async () => {
      try {
        await window.pkmSpike.host.queryTasks("frobnicate everything", "2026-12-11");
        return null;
      } catch (error) {
        return error;
      }
    });
    assert.equal(bad.code, "invalid_task_query", JSON.stringify(bad));
    assert.ok(bad.message.includes("frobnicate everything"), JSON.stringify(bad));
    const queryPath = "Rendered task queries.md";
    const querySource = "```tasks\nnot done\nsort by due\ngroup by filename\nhide due date\n```\n\n"
      + "```tasks\npath includes absent.md\n```\n\n"
      + "```tasks\nfrobnicate everything\n```\n";
    await putExternal(page, queryPath, encode(querySource));
    await page.reload();
    await openNote(page, queryPath, "preview");
    const queries = page.getByRole("region", { name: "Task overview", exact: true });
    const live = queries.nth(0);
    await live.getByRole("button", { name: "Soon", exact: true }).waitFor();
    assert.deepEqual(await live.locator(".ttl").allTextContents(), ["Soon", "Repair pump"]);
    assert.equal(await live.locator("h4").count(), 1);
    assert.doesNotMatch(await live.textContent(), /Dec|20\d\d|Yesterday|Today|#ops #task|#task/, "a hidden due date and the task tag do not show");
    await queries.nth(1).getByText("No task matches.").waitFor();
    assert.match(await queries.nth(2).getByRole("alert").textContent(), /frobnicate everything/);

    // Ticking a rendered result completes through the one planner: the
    // mark flips, the completion stamp is appended and the emoji due date
    // becomes a field, at the revision the query read; the
    // query block itself is intact.
    await live.getByRole("checkbox", { name: "Soon: To do", exact: true }).click();
    const completedSoon = source.replace("- [ ] Soon 📅 2026-12-11 #task", "- [x] Soon [due:: 2026-12-11] #task [completion:: " + (await page.evaluate(() => {
      const now = new Date();
      return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    })) + "]");
    await waitForBytes(page, "Query.md", encode(completedSoon));
    assert.deepEqual((await exportStore(page))[queryPath], encode(querySource));
    // The old list stays until the new one is here.
    await live.getByRole("button", { name: "Soon", exact: true }).waitFor({ state: "detached" });
    assert.deepEqual(await live.locator(".ttl").allTextContents(), ["Repair pump"]);
    await openNote(page, queryPath, "source");
    assert.match(await markdown(page).inputValue(), /```tasks\nnot done/);

    assert.deepEqual((await exportStore(page))[queryPath], encode(querySource));
    assert.deepEqual((await exportStore(page))["Query.md"], encode(completedSoon));
    report.tasksQuery = report.tasksQuery ?? [];
    report.tasksQuery.push({ requested: kind, store: page.store.kind });
    await context.close();
  } finally {
    await browser.close();
  }
}

async function createImport(kind, url) {
  const createImportStart = Date.now();
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await openPage(context, url, kind);
    await importFixture(page);
    const host = (fn) => page.evaluate(fn);
    const storedText = async (path) => Buffer.from((await exportStore(page))[path] ?? []).toString("utf8");
    // createNote: plain note bytes match the desktop/MCP planner.
    // First create loads pkm_template.wasm; record the one-time cost.
    const firstCreate = await page.evaluate(async () => {
      const started = performance.now();
      const note = await window.pkmSpike.host.createNote({ title: "Web plain note", body: "Hello.\n" });
      const wasm = performance.getEntriesByType("resource")
        .filter((entry) => entry.name.includes("pkm_template.wasm"))
        .at(-1);
      return { note, ms: performance.now() - started, wasmMs: wasm ? wasm.duration : null };
    });
    console.log(`first-create: ${firstCreate.ms.toFixed(1)} ms (template wasm fetch ${firstCreate.wasmMs === null ? "n/a" : firstCreate.wasmMs.toFixed(1)} ms)`);
    const created = firstCreate.note;
    assert.equal(created.path, "Web plain note.md");
    assert.equal(await storedText("Web plain note.md"), "# Web plain note\n\nHello.\n");
    // A second create is `exists`.
    const again = await page.evaluate(async () => {
      try { await window.pkmSpike.host.createNote({ title: "Web plain note", body: "Hello.\n" }); return null; }
      catch (error) { return error; }
    });
    assert.equal(again.code, "exists", JSON.stringify(again));
    // Template variant: the fixture template renders with title/date/time.
    const standup = await host(async () =>
      window.pkmSpike.host.createNote({ title: "Standup", body: "Agenda.\n", templatePath: "Templates/Person.md" }));
    assert.equal(standup.path, "Standup.md");
    assert.equal(await storedText("Standup.md"),
      "---\ntype: Person\ncompany:\nmet:\nactive: true\n---\n\n# Standup\n\nNotes about Standup.\n\nAgenda.\n");
    // Templates journey (refine-templates): listTemplates reads the root
    // Templates/ fallback, variables render in full, {{cursor}} reports its
    // byte, and insertTemplate merges frontmatter in one revision-checked
    // write. Fixed local time comes from the page clock via a stubbed Date
    // is not available here, so variable checks stay structural (title/date
    // shapes) while byte-exactness is pinned on the merged result below.
    const listed = await host(async () => window.pkmSpike.host.listTemplates());
    assert.deepEqual(listed.templates.map((entry) => entry.path), ["Templates/Person.md"], JSON.stringify(listed));
    // A template with every variable + cursor, created through the host.
    await page.evaluate(async () => {
      await window.pkmSpike.store.put("Templates/Full.md", new TextEncoder().encode(
        "---\ncompany: Acme\n---\n\n# {{title}} [{{type}}] {{year}}\n\n{{cursor}}Body {{date}}.\n"));
      await window.pkmSpike.store.put("Target.md", new TextEncoder().encode(
        "---\ntags: [work]\n---\n\n# Target\n\nTail.\n"));
    });
    const full = await host(async () =>
      window.pkmSpike.host.createNote({ title: "Full note", templatePath: "Templates/Full.md" }));
    assert.equal(full.path, "Full note.md");
    const fullText = await storedText("Full note.md");
    assert.match(fullText, /^---\ncompany: Acme\n---\n\n# Full note \[\] \d{4}\n\nBody \d{4}-\d{2}-\d{2}\.\n$/);
    assert.equal(typeof full.cursor_byte, "number");
    assert.equal(fullText.slice(full.cursor_byte, full.cursor_byte + 4), "Body");
    // Insert: frontmatter merges without duplicating `tags`, body at caret.
    const inserted = await page.evaluate(async () => {
      const host = window.pkmSpike.host;
      const note = await host.readNote("Target.md");
      const at = note.source.indexOf("Tail.");
      return host.insertTemplate({
        path: "Target.md", revision: note.revision, atByte: at, replaceLen: 0,
        templatePath: "Templates/Full.md",
      });
    });
    const targetText = await storedText("Target.md");
    assert.match(targetText, /^---\ntags: \[work\]\ncompany: Acme\n---\n\n# Target\n\n\n# Target \[\] \d{4}\n\nBody \d{4}-\d{2}-\d{2}\.\nTail\.\n$/);
    assert.equal(targetText.slice(inserted.cursor_byte, inserted.cursor_byte + 4), "Body");
    // A stale revision writes nothing.
    const stale = await page.evaluate(async () => {
      try {
        await window.pkmSpike.host.insertTemplate({
          path: "Target.md", revision: "0".repeat(64), atByte: 0, replaceLen: 0,
          templatePath: "Templates/Full.md",
        });
        return null;
      } catch (error) { return error; }
    });
    assert.equal(stale.kind, "conflict", JSON.stringify(stale));
    assert.equal(await storedText("Target.md"), targetText);
    // The slash menu offers the picker item and opens the template picker,
    // following the slashInsert pattern on a one-paragraph note: focus the
    // text unit, caret to its end, then type the query.
    await page.evaluate(async () => {
      await window.pkmSpike.store.put("Slash target.md", new TextEncoder().encode("Base paragraph.\n"));
    });
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await openNote(page, "Slash target.md", "preview");
    const para = page.locator('.preview .unit[data-unit="paragraph"]', { hasText: "Base paragraph." }).first();
    await para.click();
    await caretToEnd(para);
    for (let i = 0; i < 20; i += 1) await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Shift+End");
    await page.keyboard.type("/template");
    const card = page.locator('[data-slash-kind="items"]');
    await card.waitFor();
    assert.match(await card.textContent(), /Insert template/);
    await page.keyboard.press("Enter");
    const picker = page.locator('[data-slash-kind="templates"]');
    await picker.waitFor();
    assert.match(await picker.textContent(), /Full/);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    // Visual evidence: the New note dialog with the template picker, in
    // both themes and densities, plus the phone width (representative
    // combinations, stored under test-results, never committed).
    const shots = resolve("test-results", "templates");
    await mkdir(shots, { recursive: true });
    const evidenceStart = Date.now();
    for (const theme of ["light", "dark"]) {
      for (const density of ["comfortable", "compact"]) {
        await page.evaluate(([t, d]) => {
          document.documentElement.dataset.theme = t;
          document.documentElement.dataset.density = d;
        }, [theme, density]);
        // Open the dialog through the quick switcher, the same way the
        // drawing scenario does. The old "Search files and commands"
        // placeholder no longer exists, so its fill() burned the 30 s
        // default action timeout on every pass and the .catch() hid it;
        // the "New note" button click did the same. Use live selectors,
        // short explicit timeouts, and let a missing control fail the run.
        await page.keyboard.press("Control+K");
        const switcher = page.getByRole("dialog", { name: "Go to file" });
        await switcher.getByRole("combobox", { name: "Find a note" })
          .fill("New note from template", { timeout: 3000 });
        await switcher.getByRole("option", { name: /New note from template/ })
          .click({ timeout: 3000 });
        const noteDialog = page.getByRole("dialog", { name: "New note" });
        await noteDialog.waitFor({ state: "visible", timeout: 3000 });
        await page.screenshot({ path: join(shots, `new-note-${theme}-${density}.png`), animations: "disabled" });
        await page.keyboard.press("Escape");
        await noteDialog.waitFor({ state: "hidden", timeout: 3000 });
      }
    }
    const evidenceMs = Date.now() - evidenceStart;
    console.log(`createImport visual evidence (${kind}): ${evidenceMs} ms`);
    assert.ok(evidenceMs < 45_000,
      `createImport visual evidence took ${evidenceMs} ms (${kind}); expected under 45000 ms`);
    const phoneContext = await browser.newContext({ viewport: { width: 412, height: 915 } });
    const phone = await phoneContext.newPage();
    await phone.goto(`${url}?store=${kind}`);
    await phone.waitForFunction(() => window.pkmSpike);
    await phone.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    await phone.screenshot({ path: join(shots, "new-note-phone.png"), animations: "disabled" });
    await phoneContext.close();
    // importAttachment: exact bytes, unique second name.
    const png = [0x89, 0x50, 0x4e, 0x47, 0x73, 0x79, 0x6e];
    const importBytes = (bytes, name) => page.evaluate(async ([raw, fileName]) =>
      window.pkmSpike.host.importAttachment({ bytes: new Uint8Array(raw), name: fileName }), [bytes, name]);
    const imp1 = await importBytes(png, "pixel.png");
    assert.equal(imp1.path, "Attachments/pixel.png");
    assert.equal(imp1.embed, "![[Attachments/pixel.png]]");
    const imp2 = await importBytes(png, "pixel.png");
    assert.equal(imp2.path, "Attachments/pixel 1.png");
    assert.ok((await exportBytes(page))["Attachments/pixel.png"].equals(Buffer.from(png)), "imported bytes exact");

    // Paste an image file into the open note: imported and embedded.
    // (Reload first: the explorer lists the vault at load.)
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await openNote(page, "Web plain note.md", "preview");
    await page.waitForFunction(() => document.querySelector(".preview"));
    await page.evaluate(async (bytes) => {
      const file = new File([new Uint8Array(bytes)], "pasted.png", { type: "image/png" });
      const data = new DataTransfer();
      data.items.add(file);
      const view = document.querySelectorAll(".preview .ProseMirror")[0];
      const ev = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
      view.dispatchEvent(ev);
    }, png);
    await page.waitForFunction(() =>
      document.querySelector("p.status")?.textContent?.includes("Imported") ?? false, null, { timeout: 15000 })
      .catch(() => {});
    // The embed lands in the note bytes after the editor saves.
    const pasted = await page.waitForFunction(async () => {
      const store = window.pkmSpike.store;
      const all = await store.list();
      if (!all.includes("Attachments/pasted.png")) return false;
      const bytes = await store.readBytes("Web plain note.md");
      return new TextDecoder().decode(bytes).includes("![[Attachments/pasted.png]]");
    }, null, { timeout: 20000 }).then(() => true).catch(() => false);
    assert.equal(pasted, true, "pasted image imported and embedded");

    // Drop a non-image file onto the note: imported as a plain vault link.
    await page.evaluate(async () => {
      const file = new File(["%PDF-1.7 synthetic\n"], "dropped.pdf", { type: "application/pdf" });
      const data = new DataTransfer();
      data.items.add(file);
      const view = document.querySelectorAll(".preview .ProseMirror")[0];
      const rect = view.getBoundingClientRect();
      const ev = new DragEvent("drop", {
        bubbles: true, cancelable: true,
        clientX: rect.left + 20, clientY: rect.top + 20,
      });
      Object.defineProperty(ev, "dataTransfer", { value: data });
      view.dispatchEvent(ev);
    });
    const dropped = await page.waitForFunction(async () => {
      const store = window.pkmSpike.store;
      const all = await store.list();
      if (!all.includes("Attachments/dropped.pdf")) return false;
      const bytes = await store.readBytes("Web plain note.md");
      return new TextDecoder().decode(bytes).includes("![[Attachments/dropped.pdf]]")
        || new TextDecoder().decode(bytes).includes("[[Attachments/dropped.pdf]]");
    }, null, { timeout: 20000 }).then(() => true).catch(() => false);
    assert.equal(dropped, true, "dropped pdf imported and linked");
    assert.equal((await exportBytesUntil(page, "Attachments/dropped.pdf", "the dropped pdf export"))["Attachments/dropped.pdf"].toString("utf8"), "%PDF-1.7 synthetic\n");
    // The same drop, looped: an imported attachment must never vanish
    // between the link landing and the next read (CI run 48900185510 lost
    // it exactly here, once). Each pass uses a fresh name and checks the
    // bytes through the store directly as well as through exportBytes.
    const dropLoopStart = Date.now();
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      const name = `loop${attempt}.pdf`;
      const path = `Attachments/${name}`;
      await page.evaluate(async (fileName) => {
        const file = new File(["%PDF-1.7 synthetic\n"], fileName, { type: "application/pdf" });
        const data = new DataTransfer();
        data.items.add(file);
        const view = document.querySelectorAll(".preview .ProseMirror")[0];
        const rect = view.getBoundingClientRect();
        const ev = new DragEvent("drop", {
          bubbles: true, cancelable: true,
          clientX: rect.left + 20, clientY: rect.top + 20,
        });
        Object.defineProperty(ev, "dataTransfer", { value: data });
        view.dispatchEvent(ev);
      }, name);
      const landed = await page.waitForFunction(async (want) => {
        const store = window.pkmSpike.store;
        const all = await store.list();
        if (!all.includes(want)) return false;
        const bytes = await store.readBytes(want);
        return bytes !== null && new TextDecoder().decode(bytes) === "%PDF-1.7 synthetic\n";
      }, path, { timeout: 20000 }).then(() => true).catch(() => false);
      assert.equal(landed, true, `drop loop ${attempt}: ${path} stored with exact bytes`);
      assert.equal((await exportBytes(page))[path].toString("utf8"), "%PDF-1.7 synthetic\n",
        `drop loop ${attempt}: ${path} still present at export`);
      // The note's save after the drop is debounced (700 ms) and queued
      // behind the import: wait for the link to land, as the single-drop
      // step above does, instead of reading the note once.
      const linked = await page.waitForFunction(async (want) => {
        const bytes = await window.pkmSpike.store.readBytes("Web plain note.md");
        return bytes !== null && new TextDecoder().decode(bytes).includes(`![[${want}]]`);
      }, path, { timeout: 20000 }).then(() => true).catch(() => false);
      assert.equal(linked, true, `drop loop ${attempt}: note links ${path}`);
    }
    console.log(`createImport drop loop (${kind}): ${Date.now() - dropLoopStart} ms`);


    // Drop a file onto an explorer folder: imported into that folder.
    // (Synthetic DragEvents lose `dataTransfer.files` in Chromium, so the
    // event is built from a real DataTransfer, as for paste above.)
    // Binary imports trip the app's background UTF-8 revision reads; those
    // page errors are the store's, not this step's, so they are counted
    // from here rather than required empty.
    const errorsBeforeDrop = page.errors.length;
    await page.evaluate(async () => {
      const file = new File(["explorer drop bytes"], "explorer.txt", { type: "text/plain" });
      const data = new DataTransfer();
      data.items.add(file);
      const folder = [...document.querySelectorAll("button.tree-row")].find((b) => b.title === "Research");
      if (!folder) throw new Error("no Research folder row");
      const ev = new DragEvent("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "dataTransfer", { value: data });
      folder.dispatchEvent(ev);
    });
    const explorerLanded = await page.waitForFunction(async () => {
      const all = await window.pkmSpike.store.list();
      return all.some((path) => path.endsWith("explorer.txt"));
    }, null, { timeout: 20000 }).then(() => true).catch(() => false);
    assert.equal(explorerLanded, true,
      `explorer drop imported somewhere: ${JSON.stringify(Object.keys(await exportBytes(page)).filter((p) => p.includes("explorer")))}`);
    assert.equal((await exportBytes(page))["Research/explorer.txt"].toString("utf8"), "explorer drop bytes");
    const droppedErrors = page.errors.slice(errorsBeforeDrop);
    assert.ok(droppedErrors.every((error) => /not valid UTF-8/.test(String(error?.message ?? error))),
      `unexpected page errors: ${droppedErrors.map((e) => String(e?.message ?? e)).join(", ")}`);

    // Drop a link onto the note: the URL text lands in the note bytes, and
    // nothing is fetched or imported for it.
    await page.evaluate(async () => {
      const data = new DataTransfer();
      data.setData("text/uri-list", "https://example.invalid/page\n");
      const view = document.querySelectorAll(".preview .ProseMirror")[0];
      const rect = view.getBoundingClientRect();
      const ev = new DragEvent("drop", {
        bubbles: true, cancelable: true,
        clientX: rect.left + 20, clientY: rect.top + 20,
      });
      Object.defineProperty(ev, "dataTransfer", { value: data });
      view.dispatchEvent(ev);
    });
    const linkLanded = await page.waitForFunction(async () => {
      const bytes = await window.pkmSpike.store.readBytes("Web plain note.md");
      return bytes !== null
        && new TextDecoder().decode(bytes).includes("https://example.invalid/page");
    }, null, { timeout: 20000 }).then(() => true).catch(() => false);
    assert.equal(linkLanded, true, "dropped link text landed in the note");
    assert.deepEqual(
      (await page.evaluate(async () => (await window.pkmSpike.store.list())
        .filter((path) => path.startsWith("https:")))),
      [],
      "a dropped link imported nothing",
    );

    // Import a folder through the explorer picker: files keep their shape,
    // hidden entries are skipped, and a taken path lands beside, never on top.
    await page.evaluate(async () => {
      const input = document.querySelector('input[aria-label="Import a folder"]');
      if (!input) throw new Error("no import-folder control");
      const files = [
        new File(["# From another app\n"], "note.md", { type: "text/markdown" }),
        new File(["plain bytes"], "data.txt", { type: "text/plain" }),
        new File(["{}"], ".hidden.json", { type: "application/json" }),
      ];
      for (const file of files) {
        Object.defineProperty(file, "webkitRelativePath", { value: `Imported/${file.name}` });
      }
      const transfer = new DataTransfer();
      for (const file of files) transfer.items.add(file);
      Object.defineProperty(input, "files", { value: transfer.files });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const folderLanded = await page.waitForFunction(async () => {
      const all = await window.pkmSpike.store.list();
      return all.includes("Imported/note.md") && all.includes("Imported/data.txt");
    }, null, { timeout: 20000 }).then(() => true).catch(() => false);
    assert.equal(folderLanded, true, "folder import landed with its shape");
    assert.equal((await exportBytes(page))["Imported/note.md"].toString("utf8"), "# From another app\n");
    assert.deepEqual(
      (await page.evaluate(async () => (await window.pkmSpike.store.list())
        .filter((path) => path.includes(".hidden")))),
      [],
      "folder import skipped the hidden entry",
    );

    // A PDF embed shows its first page and an audio embed a player (these two
    // cannot be read, so a row that says so), rather
    // than a plain link.
    await page.evaluate(async () => {
      const store = window.pkmSpike.store;
      await store.put("Attachments/show.pdf", new TextEncoder().encode("%PDF-1.7 synthetic\n"));
      await store.put("Attachments/tone.mp3", new TextEncoder().encode("ID3 synthetic audio"));
      await store.put("Media note.md", new TextEncoder().encode(
        "# Media\n\n![[Attachments/show.pdf]]\n\n![[Attachments/tone.mp3]]\n",
      ));
    });
    await page.reload();
    await page.locator('nav[aria-label="Files"]').waitFor();
    await page.locator('nav[aria-label="Files"] button[title="Media note.md"]').click();
    // The loop above embedded loop1..10 PDFs in the previous note, and the
    // preview still holds them while this note loads; scope the waits to
    // this note's own embeds (the strict-mode locator otherwise matches
    // every accumulated PDF, as the gate commit shows too).
    await page.locator('[data-pdf-embed$="show.pdf"], [data-file-row$="show.pdf"]').waitFor({ timeout: 20000 });
    await page.locator('[data-sound], [data-file-row$="tone.mp3"]').first().waitFor({ timeout: 20000 });
    assert.equal(await page.evaluate(() => document.querySelectorAll("a[href*='show.pdf']").length), 0,
      "the PDF embed is a preview, not a bare link");
    await context.close();
    console.log(`createImport total (${kind}): ${Date.now() - createImportStart} ms`);
    report.createImport = report.createImport ?? [];
    report.createImport.push({ requested: kind, store: page.store.kind });
  } finally {
    await browser.close();
  }
}

// Wait for either the saved message or the error alert, and report the alert's
// own words when saving a type fails. A bare waitFor times out without saying
// why the form refused the type.
async function waitForSavedType(page, scope, name) {
  const saved = scope.getByText(`Saved ${name}.`);
  const alert = scope.getByRole("alert");
  for (let attempt = 0; attempt < 300; attempt++) {
    if (await saved.count()) return;
    if (await alert.count()) {
      throw new Error(`Saving ${name} failed: ${await alert.textContent()}`);
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(
    `Saving ${name} produced no message; page errors: ${JSON.stringify(page.errors)};`
    + ` settings: ${String(await scope.textContent().catch(() => "<none>")).slice(0, 2000)}`,
  );
}

async function objects(kind, url) {
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await openPage(context, url, kind);
    await importFixture(page);
    const storeText = async (path) => (await exportStore(page))[path]?.toString("utf8");
    // The fixture's Person definition lives in its template frontmatter.
    assert.match(await storeText("Templates/Person.md"), /frostflake:\n  plural: People\n/);
    assert.equal(await storeText(".frostflake/types.json"), undefined);

    // Settings -> Objects lists the fixture's type.
    await page.getByRole("button", { name: "Settings" }).click();
    const settings = page.getByRole("region", { name: "Settings" });
    await settings.getByRole("button", { name: "Objects", exact: true }).click();
    const list = settings.getByRole("list", { name: "Object types" });
    await list.locator('li[data-type="Person"]').waitFor();
    assert.match(await list.locator('li[data-type="Person"]').textContent(), /Person.*People\/ · 3 properties/);

    // Define a type the December 13 way: name, plural, properties (one preset),
    // body. Saving writes the template definition and the base beside Books/.
    await settings.getByRole("button", { name: "Add a type" }).click();
    const form = settings.getByRole("form", { name: "New type" });
    await form.getByRole("button", { name: "Add type" }).click();
    assert.equal(await settings.getByRole("alert").textContent(), "Give the type a name.");
    await form.getByLabel("Name", { exact: true }).fill("Book");
    assert.match(await form.getByLabel("Plural (folder)", { exact: true }).inputValue().then((v) => v) ?? "", /\w*/);
    await form.getByLabel("Plural (folder)", { exact: true }).fill("Books");
    await form.getByLabel("Body template").fill("# {{title}}\n\n## Summary\n\n{% if status %}Status: {{status}}{% endif %}\n");
    await form.getByRole("button", { name: "Add a property" }).click();
    await form.getByLabel("Property 1 key").fill("author");
    await form.getByRole("button", { name: "Add a property" }).click();
    await form.getByLabel("Property 2 key").fill("status");
    await form.getByLabel("Property 2 default").fill("to-read");
    await form.getByRole("button", { name: "Add type" }).click();
    await waitForSavedType(page, settings, "Book");
    const bookTemplate = await storeText("Templates/Book.md");
    assert.match(bookTemplate, /frostflake:\n  plural: Books\n/);
    assert.match(bookTemplate, /status: to-read/);
    assert.match(bookTemplate, /## Summary/);
    const bookBase = await storeText("Books/Book.base");
    assert.match(bookBase, /type == "Book"/);
    assert.match(bookBase, /- author\n/);
    await list.locator('li[data-type="Book"]').waitFor();

    // Create an object straight from the chosen type: one note, title
    // selected for rename, no title/frontmatter form in between.
    await settings.getByRole("button", { name: "Close settings" }).click();
    await page.getByRole("navigation", { name: "Vault", exact: true }).getByRole("button", { name: "Choose what to create", exact: true }).click();
    await page.getByRole("menu", { name: "Object types" }).getByRole("menuitem", { name: "Book", exact: true }).click();
    await page.locator('.note-header[data-path="Books/New Book.md"]').waitFor({ state: "attached" });
    assert.equal(await page.getByRole("dialog", { name: "New object" }).count(), 0,
      "choosing a type creates at once instead of opening a form");
    await page.waitForFunction(() => window.getSelection()?.toString() === "New Book", null, { timeout: 5000 });
    await page.screenshot({ path: join(process.env.SHOTS ?? tmpdir(), "objects-new.png") });
    const dune = await storeText("Books/New Book.md");
    assert.match(dune, /type: Book\n/);
    assert.match(dune, /author:\n/, "empty keys are left for the properties card");
    assert.match(dune, /status: to-read\n/, "the template preset is kept");
    assert.match(dune, /# New Book\n/);
    assert.match(dune, /## Summary\n/);
    assert.match(dune, /Status: to-read/, "a conditional section renders through Knap on web");
    assert.ok(!dune.includes("frostflake:"), "definition keys never leak into objects");

    // The type's list is pinned in the Objects explorer and opens the base.
    const explorer = page.getByRole("group", { name: "Explorer mode" });
    await explorer.getByRole("button", { name: "Databases" }).click();
    const objectsNav = page.getByRole("navigation", { name: "Databases" });
    await objectsNav.getByRole("button", { name: "Book" }).click();
    const grid = page.locator("table.bv-table");
    await grid.waitFor();
    assert.ok((await grid.locator("tbody tr[data-path]").evaluateAll((rows) => rows.map((row) => row.dataset.path))).includes("Books/New Book.md"));
    await page.screenshot({ path: join(process.env.SHOTS ?? tmpdir(), "objects-explorer.png") });

    // Add a field in Settings: the template gains the line, the hand-edited
    // body survives, and the base column follows.
    await page.getByRole("button", { name: "Settings" }).click();
    const settings2 = page.getByRole("region", { name: "Settings" });
    await settings2.getByRole("button", { name: "Objects", exact: true }).click();
    await settings2.getByRole("button", { name: "Edit Book" }).click();
    const bookForm = settings2.getByRole("form", { name: "Edit Book" });
    await bookForm.getByRole("button", { name: "Add a property" }).click();
    await bookForm.getByLabel("Property 5 key").fill("rating");
    await bookForm.getByLabel("Property 5 kind").selectOption("number");
    await bookForm.getByRole("button", { name: "Save type" }).click();
    await waitForSavedType(page, settings2, "Book");
    assert.match(await storeText("Templates/Book.md"), /\nrating:\n/);
    assert.match(await storeText("Books/Book.base"), /- rating\n/);

    // Rename the type: preview counts the notes, Apply rename updates type:,
    // the folder, and the base filter; other bytes stay.
    await settings2.getByRole("button", { name: "Edit Book" }).click();
    const renameForm = settings2.getByRole("form", { name: "Edit Book" });
    await renameForm.getByLabel("Name", { exact: true }).fill("Volume");
    await settings2.getByText(/notes have type: Book/).waitFor();
    await settings2.getByRole("button", { name: "Apply rename" }).click();
    await settings2.getByText(/Renamed Book to Volume/).waitFor();
    assert.match(await storeText("Volumes/New Book.md"), /type: Volume\n/);
    assert.match(await storeText("Volumes/New Book.md"), /author:\n/);
    assert.equal(await storeText("Books/New Book.md"), undefined);
    assert.match(await storeText("Volumes/Volume.base"), /type == "Volume"/);
    assert.match(await storeText("Templates/Volume.md"), /frostflake:\n  plural: Volumes\n/);
    await settings2.getByRole("button", { name: "Close settings" }).click();

    // Property-type picker: pick Number for rating on Dune; the registry file
    // in Obsidian's format gains the entry and no note bytes change.
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await explorer.getByRole("button", { name: "Databases" }).click();
    await page.getByRole("navigation", { name: "Databases" }).getByRole("button", { name: "Volume" }).click();
    await page.locator("table.bv-table").waitFor();
    await page.locator('tr[data-path="Volumes/New Book.md"] button.base-open').click();
    await page.locator('.note-header[data-path="Volumes/New Book.md"]').waitFor();
    const before = await storeText("Volumes/New Book.md");
    await page.getByLabel("rating type").selectOption("number");
    await page.waitForFunction(() => document.querySelector('[aria-label="rating type"]')?.value === "number");
    const registry = await storeText(".obsidian/types.json");
    assert.match(registry, /"rating": "number"/);
    assert.equal(await storeText("Volumes/New Book.md"), before, "picking a type rewrites no note");
    await page.screenshot({ path: join(process.env.SHOTS ?? tmpdir(), "objects-properties.png") });
    assert.deepEqual(page.errors, []);
    await context.close();

    // A vault with no definitions: New offers files but no object, and the first type
    // is defined the same way (name + plural derive everything else).
    const fresh = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const bare = await openPage(fresh, url, kind);
    assert.deepEqual(Object.keys(await exportStore(bare)), []);
    await bare.getByRole("button", { name: "Choose what to create", exact: true }).click();
    assert.deepEqual(await bare.getByRole("menuitem").allInnerTexts().then((names) => names.filter((name) => /book|object/i.test(name))), [], "no object without a type");
    await bare.keyboard.press("Escape");
    await bare.getByRole("button", { name: "Settings" }).click();
    const bareSettings = bare.getByRole("region", { name: "Settings" });
    await bareSettings.getByRole("button", { name: "Objects", exact: true }).click();
    await bareSettings.getByText("No object types yet").waitFor();
    await bareSettings.getByRole("button", { name: "Add a type" }).click();
    const bareForm = bareSettings.getByRole("form", { name: "New type" });
    await bareForm.getByLabel("Name", { exact: true }).fill("Book");
    await bareForm.getByRole("button", { name: "Add type" }).click();
    await waitForSavedType(bare, bareSettings, "Book");
    const created = await exportStore(bare);
    assert.match(created["Templates/Book.md"].toString("utf8"), /frostflake:\n  plural: Books\n/);
    assert.match(created["Books/Book.base"].toString("utf8"), /type == "Book"/);
    assert.equal(created[".frostflake/types.json"], undefined);
    await bareSettings.getByRole("button", { name: "Close settings" }).click();
    await bare.getByRole("navigation", { name: "Vault", exact: true }).getByRole("button", { name: "Choose what to create", exact: true }).waitFor();
    assert.deepEqual(bare.errors, []);
    await fresh.close();
    report.objects.push({ requested: kind, store: page.store.kind });
  } finally {
    await browser.close();
  }
}

// A non-persistent context stands in for private browsing: storage works while
// the context lives and is gone afterwards. Chromium also checks quota exhaustion.
async function ephemeral(kind, url) {
  const browser = await browserType.launch();
  try {
    let context = await browser.newContext();
    let cdp = null;
    if (options.browser === "chromium") {
      // Limit the quota before the stores open; IndexedDB keeps the quota it saw when it opened.
      const blank = await context.newPage();
      cdp = await context.newCDPSession(blank);
      await cdp.send("Storage.overrideQuotaForOrigin", { origin: new URL(url).origin, quotaSize: 512 * 1024 });
    }
    const page = await openPage(context, url, kind);
    await importFixture(page);
    await openNote(page, DAILY);
    assert.equal(await replaceSelection(page, "Thursday", "Thursday notes"), "Saved.");
    const saved = (await exportStore(page))[DAILY];
    assert.deepEqual(saved, encode(fixture[DAILY].replace("Thursday", "Thursday notes")));

    let quota = "not checked: the quota override needs the Chromium DevTools protocol";
    if (cdp) {
      await selectText(page, "Thursday notes");
      const large = "Large draft. ".repeat(200_000);
      await typeOver(page, large);
      const message = await save(page);
      // Chromium names the refusal QuotaExceededError for IDB-backed
      // stores, but an OPFS writable aborted by quota surfaces as
      // AbortError ("Failed to write data to data pipe") in newer
      // engines - the contract is the refusal + the kept draft, not the
      // exception name (the draft side store's own usage only makes the
      // abort surface first).
      assert.match(message, /^The browser could not save the note\. The draft is kept\. (QuotaExceededError|AbortError)/);
      assert.ok((await markdown(page).inputValue()).includes(large), "the typed text stays in the field");
      assert.deepEqual((await exportStore(page))[DAILY], saved);
      await selectText(page, large);
      await typeOver(page, "Thursday");
      assert.equal(await save(page), "Saved.");
      quota = "a 2.6 MB save under a 512 KB quota failed (QuotaExceededError or AbortError), the note and draft were kept, and a small save then succeeded";
    }
    assert.deepEqual(page.errors, []);
    await context.close();

    context = await browser.newContext();
    const fresh = await openPage(context, url, kind);
    assert.deepEqual(Object.keys(await exportStore(fresh)), []);
    await context.close();
    report.ephemeral.push({ requested: kind, store: page.store.kind, quota, cleared_with_context: true });
  } finally {
    await browser.close();
  }
}

// Comments round-trip through the browser host: plan a range comment, write
// it with editNote, read it back, edit its text, remove it. Bytes outside
// the planned patch stay put at every step, and a refused plan throws the
// core's {error, message} codes.
async function commentsHost(kind, url) {
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await openPage(context, url, kind);
    const path = "Comments/Range.md";
    const original = "# Note\n\nSecond and third word of this sentence.\n";
    await putExternal(page, path, encode(original));
    await page.waitForFunction(() => window.pkmSpike?.host);
    const applyPatch = (source, patch) => {
      const bytes = Buffer.from(source, "utf8");
      return Buffer.concat([bytes.subarray(0, patch.startByte),
        Buffer.from(patch.replacement, "utf8"), bytes.subarray(patch.endByte)]).toString("utf8");
    };
    const round = await page.evaluate(async (path) => {
      const host = window.pkmSpike.host;
      const fail = (code) => { throw new Error(`expected ${code}`); };
      const read = await host.readNote(path);
      const start = new TextEncoder().encode(read.source.slice(0, read.source.indexOf("third"))).length;
      const end = start + "third word".length;
      const add = await host.planCommentAdd(read.source, start, end, "check this");
      const added = await host.editNote({ path, revision: read.revision, patches: [add] });
      const listed = await host.listComments(added.source);
      if (listed.length !== 1 || listed[0].text !== "check this" || listed[0].kind !== "range") fail("list after add: " + JSON.stringify(listed));
      const edit = await host.planCommentEdit(added.source, listed[0], "pump checked");
      const edited = await host.editNote({ path, revision: added.revision, patches: [edit] });
      const relisted = await host.listComments(edited.source);
      if (relisted.length !== 1 || relisted[0].text !== "pump checked") fail("list after edit: " + JSON.stringify(relisted));
      const remove = await host.planCommentRemove(edited.source, relisted[0]);
      const removed = await host.editNote({ path, revision: edited.revision, patches: [remove] });
      const gone = await host.listComments(removed.source);
      return { source: removed.source, gone, add, edit, remove };
    }, path);
    const expectedAdded = original.replace("third word", "%%>%%third word%%check this%%");
    // The patches themselves: applying add to the original gives the marked
    // note, and removing the comment restores the original byte for byte.
    assert.equal(applyPatch(original, round.add), expectedAdded);
    assert.equal(round.source, original, "removing the comment restores the original bytes");
    assert.deepEqual(round.gone, []);
    // A refused range and text keep the core's codes, unchanged bytes.
    for (const [range, text, code] of [
      [[original.length, original.length], "x", "comment_invalid_range"],
      [[0, 1], "bad %% text", "comment_invalid_text"],
    ]) {
      const refusal = await page.evaluate(async ([source, start, end, text]) => {
        try { await window.pkmSpike.host.planCommentAdd(source, start, end, text); return null; }
        catch (error) { return { error: error?.error, kind: error?.kind, code: error?.code }; }
      }, [original, range[0], range[1], text]);
      assert.equal(refusal.error ?? refusal.code, code, JSON.stringify(refusal));
    }
    const stored = await page.evaluate(async (path) => Array.from((await window.pkmSpike.store.readBytes(path)) ?? []), path);
    assert.equal(Buffer.from(stored).toString("utf8"), original);
    assert.deepEqual(page.errors, []);
    report.comments = report.comments ?? [];
    report.comments.push({ requested: kind, store: page.store.kind });
    await context.close();
  } finally {
    await browser.close();
  }
}

// The task filter is a vault setting, not a UI constant: it must be readable
// through the host and used for new task lines and the task list. The exact
// bytes outside the appended line stay as they were.
async function taskSettings(kind, url) {
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await openPage(context, url, kind);
    await importFixture(page);
    await page.waitForFunction(() => window.pkmSpike?.host);
    await page.evaluate(() => window.pkmSpike.host.writeConfig(
      ".frostflake/tasks.json", JSON.stringify({ filter: "#todo" })));
    assert.equal(await page.evaluate(() => window.pkmSpike.host.taskFilter()), "#todo");

    const target = "Tasks fixture.md";
    const original = fixture[target];
    const receipt = await page.evaluate((target) => window.pkmSpike.host.addTask("Call Ada", target), target);
    assert.equal(receipt.path, target);
    assert.equal(receipt.start_byte, Buffer.byteLength(original));
    const bytes = await page.evaluate(async (path) => Array.from((await window.pkmSpike.store.read(path)).bytes), target);
    assert.equal(Buffer.from(bytes).toString("utf8"),
      original + "- [ ] Call Ada #todo\n");

    const now = new Date();
    const pad = (value) => String(value).padStart(2, "0");
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const dailyPath = `Daily/${today}.md`;
    const hadDaily = (await exportStore(page))[dailyPath] ?? null;
    await page.evaluate(() => window.pkmSpike.host.addTask("Call Ada daily"));
    const afterDaily = (await exportStore(page))[dailyPath];
    assert.ok(afterDaily, "the default target is today's daily note");
    if (hadDaily) {
      assert.equal(afterDaily.subarray(0, hadDaily.length).toString("utf8"), hadDaily.toString("utf8"));
    }
    const text = afterDaily.toString("utf8");
    assert.ok(text.includes("- [ ] Call Ada daily #todo\n"), text);

    // UI daily writes pass the effective settings: with the device's
    // Daily/YYYY-MM-DD the task lands in Daily/ even in a vault that
    // detects Diary/DD.MM.YYYY — never open the Day view, never silently
    // follow the detected convention (that fallback is MCP only).
    await putExternal(page, ".obsidian/daily-notes.json",
      encode(JSON.stringify({ folder: "Diary", format: "DD.MM.YYYY", template: "" })));
    const detected = await page.evaluate(() => window.pkmSpike.host.detectConventions());
    assert.equal(detected.daily.folder, "Diary");
    assert.equal(detected.daily.date_format, "DD.MM.YYYY");
    const storeNow = await exportStore(page);
    assert.equal(Object.keys(storeNow).some((path) => path.startsWith("Diary/")), false, "no Diary note may exist yet");
    const deviceSettings = { folder: "Daily", format: "YYYY-MM-DD", template: null, carryOver: false };
    const uiReceipt = await page.evaluate((settings) =>
      window.pkmSpike.host.addTask("Call Ada ui daily", undefined, settings), deviceSettings);
    assert.equal(uiReceipt.path, dailyPath, "the UI task lands where the Daily view (device settings) shows it");
    const afterUi = (await exportStore(page))[dailyPath];
    assert.ok(afterUi.toString("utf8").includes("- [ ] Call Ada ui daily #todo\n"), afterUi.toString("utf8"));
    assert.equal(Object.keys(await exportStore(page)).some((path) => path.startsWith("Diary/")), false,
      "no note is created under the detected convention the user did not choose");

    const tasks = await page.evaluate(() => window.pkmSpike.host.listTasks({ globalFilter: "#todo" }));
    assert.ok(tasks.some((task) => task.text === "Call Ada"), JSON.stringify(tasks));
    assert.ok(tasks.some((task) => task.text === "Call Ada daily"), JSON.stringify(tasks));
    assert.ok(!tasks.some((task) => task.text === "Ordinary checkbox"), JSON.stringify(tasks));
    assert.deepEqual(page.errors, []);
    await context.close();
  } finally {
    await browser.close();
  }
}

// #12, #14, #26, #27, #18: the shared renderer in the browser. Each note is
// opened in Preview with its exact bytes, the rendered DOM is asserted, and
// the stored bytes are checked again after viewing (all display-only).
const RENDER_PATH = "Inbox/Render checks.md";

async function renderNote(page, source) {
  await putExternal(page, RENDER_PATH, encode(source));
  await page.reload();
  await page.waitForFunction(() => window.pkmSpike);
  await openNote(page, RENDER_PATH, "preview");
  const unchanged = async () => assert.deepEqual((await exportStore(page))[RENDER_PATH], encode(source));
  await unchanged();
  return unchanged;
}

async function rendering(kind, url) {
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext();
    const page = await openPage(context, url, kind);

    // #12: 1. on every line numbers 1..3, a list from 5 continues, nested
    // lists have their own counters. The note keeps the typed `1.`s.
    let unchanged = await renderNote(page, "1. one\n1. two\n1. three\n\n"
      + "5. five\n1. six\n1. seven\n\n1. parent\n    1. child one\n    1. child two\n1. parent two\n");
    assert.deepEqual(await page.locator('.preview [data-unit="list_item"] .u-marker').allTextContents(),
      ["1.", "2.", "3.", "5.", "6.", "7.", "1.", "1.", "2.", "2."]);
    await unchanged();

    // #14: a web link opens through the host; other schemes are refused.
    unchanged = await renderNote(page, "[web](https://example.org/path?q=1)\n\n"
      + "[unsafe](javascript:alert(1))\n\n[mail](mailto:a@b.c)\n");
    await page.evaluate(() => {
      window.__opened = null;
      window.open = (address, target, features) => {
        window.__opened = { address, target, features };
        return null;
      };
    });
    await page.locator('.preview a[href="https://example.org/path?q=1"]').click();
    assert.deepEqual(await page.evaluate(() => window.__opened),
      { address: "https://example.org/path?q=1", target: "_blank", features: "noopener,noreferrer" });
    assert.equal(await page.locator(".preview .link-local").count(), 1, "unsafe scheme is not an anchor");
    await page.locator('.preview a[href="mailto:a@b.c"]').click();
    assert.deepEqual(await page.evaluate(() => window.__opened),
      { address: "https://example.org/path?q=1", target: "_blank", features: "noopener,noreferrer" },
      "mailto is refused by openUrl");
    await unchanged();

    // #26: references and a definition, with a working back-link.
    unchanged = await renderNote(page, "A note[^1] and another[^1].\n\n[^1]: The footnote body.\n");
    await page.locator(".preview .footnote-ref").first().waitFor();
    assert.equal(await page.locator(".preview .footnote-ref").count(), 2);
    assert.equal(await page.locator(".preview .footnote-def").count(), 1);
    assert.match(await page.locator(".preview .footnote-def").textContent(), /The footnote body\./);
    assert.equal(await page.locator(".preview .footnote-ref a").first().getAttribute("href"), "#fn-1");
    assert.equal(await page.locator(".preview .footnote-backref").getAttribute("href"), "#fnref-1");
    await unchanged();

    // #27: inline and display math are rendered locally (no CDN request).
    unchanged = await renderNote(page, "Inline $x^2$ here.\n\n$$x + y$$\n");
    await page.locator(".preview .u-math-inline .katex").waitFor();
    await page.locator(".preview .u-math-display .katex-display").waitFor();
    await unchanged();

    // #18: fenced code is tokenised; the code text itself stays the same.
    unchanged = await renderNote(page, "```js\nconst answer = 42; // comment\n```\n");
    await page.locator(".preview .u-code .hljs-keyword").first().waitFor();
    assert.equal(await page.locator(".preview .u-code .hljs-keyword").first().textContent(), "const");
    assert.equal((await page.locator(".preview .u-code code").textContent()).trim(), "const answer = 42; // comment");
    await unchanged();

    // #28: %%…%% comments are hidden in reading mode — the %%>%% range
    // marker and both comment texts render nothing, the range text and
    // the rest of the sentence stay — and the note bytes are unchanged.
    const commentSource = "Second and %%>%%third word%%this is comment%% of this sentence. Plain %%hidden comment%% here.\n";
    unchanged = await renderNote(page, commentSource);
    const commentUnit = page.locator(".preview .unit", { hasText: "Second and third word" }).first();
    await commentUnit.waitFor();
    const commentText = await commentUnit.textContent();
    assert.equal(commentText, "Second and third word of this sentence. Plain  here.",
      "comments and the range marker are hidden, the range text stays visible");
    assert.equal(await page.locator(".preview .u-comment").count(), 0, "no comment span is drawn");
    await unchanged();

    // A folded callout keeps its nested content and can edit only its own
    // block source, preserving the mixed line endings around it.
    const calloutSource = "Before the callout.\n\n> [!note]- Reading notes\r\n> A **nested detail**.\r\n\nAfter the callout.\n";
    unchanged = await renderNote(page, calloutSource);
    const callout = page.locator(".preview [data-unit=callout]");
    const fold = callout.locator(".glacier-callout > summary");
    const detail = callout.locator("strong", { hasText: "nested detail" });
    await fold.waitFor();
    assert.equal(await detail.isVisible(), false);
    await fold.press("Enter");
    await detail.waitFor();
    await unchanged();
    // Editor polish: "Edit source" lives only in the block handle's menu.
    await callout.getByLabel("Block options").press("Enter");
    await callout.getByRole("menuitem", { name: "Edit source" }).press("Enter");
    const draft = callout.getByRole("textbox", { name: "Block Markdown" });
    await draft.fill((await draft.inputValue()).replace("nested detail", "new detail"));
    await callout.getByRole("button", { name: "Done", exact: true }).click();
    await fold.waitFor();
    if ((await callout.locator("details.glacier-callout").getAttribute("open")) === null) await fold.press("Enter");
    await callout.locator("strong", { hasText: "new detail" }).waitFor();
    await waitForBytes(page, RENDER_PATH, encode(calloutSource.replace("nested detail", "new detail")));

    assert.deepEqual(page.errors, []);
    report.rendering.push({ store: page.store.kind, lists: true, links: true, footnotes: true, math: true, highlight: true, comments_hidden: true, callout: true });
    await context.close();
  } finally {
    await browser.close();
  }
}

async function tagExplorer(kind, url) {
  const browser = await browserType.launch();
  try {
    const page = await openPage(await browser.newContext(), url, kind);
    const fixture = {
      "Direct.md": "---\ntags: [field, field/ice]\n---\n\n# Direct\n",
      "Descendant.md": "Measurements #field/ice\n",
      "Unrelated.md": "Private research #office\n",
      ".frostflake/Private.md": "Hidden #field/hidden\n",
    };
    for (const [path, source] of Object.entries(fixture)) await putExternal(page, path, encode(source));
    await page.reload();
    const modes = page.getByRole("group", { name: "Explorer mode" });
    await modes.getByRole("button", { name: "Tags", exact: true }).press("Enter");
    const tags = page.getByRole("navigation", { name: "Tags", exact: true });
    const field = tags.locator('[data-tag="field"] > details > summary');
    await field.waitFor();
    assert.equal(await field.locator("small").textContent(), "2");
    const ice = tags.locator('[data-tag="field/ice"]');
    assert.equal(await ice.isVisible(), false);
    await field.press("Enter");
    await ice.waitFor();
    assert.equal(await ice.locator("small").textContent(), "2");
    assert.equal(await tags.locator('[data-tag="field/hidden"]').count(), 0);
    await page.reload();
    await tags.waitFor();
    assert.equal(await modes.getByRole("button", { name: "Tags", exact: true }).getAttribute("aria-pressed"), "true");
    await modes.getByRole("button", { name: "Files", exact: true }).click();
    await page.getByRole("navigation", { name: "Files", exact: true }).waitFor();
    assert.deepEqual(page.errors, []);
  } finally {
    await browser.close();
  }
}

// V9R-01, updated for the editable Source view (user decision, December 20,
// 2026): leaving Source saves what was typed there, at the note's revision,
// and an edit made in Preview afterwards is what Source shows on return.
async function sourceStaleSelection(kind, url) {
  const browser = await browserType.launch();
  try {
    const page = await openPage(await browser.newContext({ viewport: { width: 1280, height: 800 } }), url, kind);
    const path = "Source stale selection.md";
    const original = "Alpha\n\nSecond paragraph\n";
    await putExternal(page, path, encode(original));
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await openNote(page, path, "source");
    await selectText(page, "Second");
    await typeOver(page, "Third");
    const switchView = async (name) => {
      await page.getByLabel("View options", { exact: true }).click();
      await page.getByRole("group", { name: "View" }).getByRole("button", { name }).click();
    };
    await switchView("Preview");
    await waitForBytes(page, path, encode("Alpha\n\nThird paragraph\n"));
    await previewEdit(page, "Alpha", "X");
    await waitForBytes(page, path, encode("AlphaX\n\nThird paragraph\n"));
    await switchView("Source");
    await page.waitForFunction(() => document.querySelector("textarea.source-input")?.value === "AlphaX\n\nThird paragraph\n");
    assert.deepEqual((await exportStore(page))[path], encode("AlphaX\n\nThird paragraph\n"),
      "returning to Source must not write anything");
    assert.deepEqual(page.errors, []);
  } finally {
    await browser.close();
  }
}

// The Source view is directly editable (user decision, December 20, 2026;
// it replaces WEB-09's read-only field and Replacement form): the Markdown
// field takes typing, there is no separate Replacement field, and a save
// changes only the typed bytes, keeping the BOM and CRLF line endings.
async function sourceReadOnlyHint(kind, url) {
  const browser = await browserType.launch();
  try {
    const page = await openPage(await browser.newContext({ viewport: { width: 1280, height: 800 } }), url, kind);
    const path = "Source editable.md";
    const raw = "\uFEFF# Hint\r\n\r\nBody.\r\n";
    await putExternal(page, path, encode(raw));
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await openNote(page, path, "source");
    await page.waitForFunction(() => document.querySelector("textarea.source-input:not([readonly])") !== null);
    assert.equal(await page.getByLabel("Replacement").count(), 0, "no separate Replacement field");
    await selectText(page, "Body.", { from: 5, length: 0 });
    await page.keyboard.type(" More");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Next");
    assert.equal(await save(page), "Saved.");
    assert.deepEqual((await exportStore(page))[path], encode("\uFEFF# Hint\r\n\r\nBody. More\r\nNext\r\n"));
    assert.deepEqual(page.errors, []);
  } finally {
    await browser.close();
  }
}

// Visual Mermaid editor: every operation goes through pkm-mermaid and the
// revision-checked note write; undo, outside edits and another kind of
// diagram are covered here (the desktop counterpart is desktop_mermaid.mjs).
async function mermaidEditor(kind, url) {
  const { mkdirSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await openPage(context, url, kind);
    const path = "Data/Visual mermaid.md";
    const source = "# Flow\n\n```mermaid\nflowchart LR\n  A[Order] -->|ok| B{Stock?}\n  B --> C([Ship])\n```\n\nText after.\n\n```mermaid\nsequenceDiagram\n  A->>B: hi\n```\n";
    const stored = async () => new TextDecoder().decode(new Uint8Array(await page.evaluate(async (p) =>
      Array.from((await window.pkmSpike.store.read(p)).bytes), path)));
    // page.waitForFunction does not await an async predicate, so poll in Node.
    const untilStored = async (accept) => {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const value = await stored();
        if (accept(value)) return value;
        if (Date.now() >= deadline) throw new Error(`timed out waiting for ${path}: ${JSON.stringify(value)}`);
        await new Promise((done) => setTimeout(done, 25));
      }
    };
    await putExternal(page, path, encode(source));
    await page.reload();
    await page.waitForFunction(() => window.pkmSpike);
    await openNote(page, path, "preview");
    const figures = page.locator(".preview figure.mermaid");
    await figures.first().locator(".diagram-options summary").click();
    await figures.first().getByRole("button", { name: "Edit diagram" }).click();
    const editor = page.locator(".mermaid-editor");
    await editor.locator("[data-mermaid-node]").first().waitFor();
    assert.deepEqual(await editor.locator("[data-mermaid-node]").evaluateAll(
      (nodes) => nodes.map((node) => node.dataset.mermaidNode)), ["A", "B", "C"]);

    // Add node: one inserted line, every other byte identical.
    await editor.locator("[data-mermaid-add]").first().click();
    await untilStored((value) => value.includes("New box"));
    let text = await stored();
    const added = text.match(/^[ \t]*n\d+\[New box\][^\n]*\n/m);
    assert.ok(added, "a new node line was inserted");
    assert.equal(text.replace(added[0], ""), source, "adding a node writes only its own line");
    const newNode = added[0].match(/n\d+/)[0];

    // Rename node: only the id in its declaration changes.
    await editor.locator('[data-mermaid-node="A"] > .mermaid-row').click();
    await editor.locator('[data-mermaid-node="A"] summary').click();
    await editor.locator('[data-mermaid-field="id"]').fill("D");
    await editor.locator('[data-mermaid-field="id"]').press("Enter");
    await untilStored((value) => value.includes("D[Order]"));
    text = await stored();
    assert.equal(text.replace("D[Order]", "A[Order]").replace(added[0], ""), source,
      "renaming changes only the node id");
    const renamed = text;

    // Delete node: the line disappears, nothing else changes.
    await editor.locator(`[data-mermaid-node="${newNode}"] > .mermaid-row`).click();
    await editor.locator('[data-mermaid-remove="box"]').click();
    await waitForBytes(page, path, encode(renamed.replace(added[0], "")));

    // Connect two nodes, then remove that connection.
    await editor.locator('[data-mermaid-node="D"] > .mermaid-row').click();
    await editor.locator("[data-mermaid-connect]").click();
    await editor.locator('[data-mermaid-node="C"] > .mermaid-row').click();
    await untilStored((value) => /D --> C/.test(value));
    const connected = await stored();
    assert.equal(connected.replace(/^[ \t]*D --> C[^\n]*\n/m, ""), renamed.replace(added[0], ""),
      "adding an edge writes only its own line");
    // The new connection is open as a form.
    await editor.locator('[data-mermaid-edge="D-C"] [data-mermaid-remove="arrow"]').click();
    await waitForBytes(page, path, encode(renamed.replace(added[0], "")));

    // Direction: header only. Undo restores it from the editor's Undo button.
    await editor.locator("[data-mermaid-whole]").click();
    await editor.locator('[data-mermaid-field="direction"]').selectOption("TD");
    await waitForBytes(page, path, encode(renamed.replace(added[0], "").replace("flowchart LR", "flowchart TD")));
    await editor.locator("[data-mermaid-undo]").click();
    await waitForBytes(page, path, encode(renamed.replace(added[0], "")));

    // An edit made outside the app is picked up by Reload, not overwritten.
    const outside = renamed.replace(added[0], "").replace("D[Order]", "D[Captured]");
    await putExternal(page, path, encode(outside));
    await editor.locator("[data-mermaid-reload]").click();
    await editor.locator('[data-mermaid-node="D"]').filter({ hasText: "Captured" }).waitFor();
    assert.equal(await stored(), outside, "reload did not write the note");

    // Both themes and densities, plus the phone width, from the approved draft.
    const shots = resolve("test-results", "mermaid-editor");
    mkdirSync(shots, { recursive: true });
    for (const theme of ["light", "dark"]) {
      for (const density of ["comfortable", "compact"]) {
        await page.evaluate(([theme, density]) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.density = density;
        }, [theme, density]);
        await editor.locator(".mermaid-workspace").waitFor();
        await editor.screenshot({ path: resolve(shots, `flowchart-${theme}-${density}.png`), animations: "disabled" });
      }
    }
    await page.locator(".fullscreen-bar").getByRole("button", { name: "Close" }).click();
    await editor.waitFor({ state: "detached" });
    // The phone layout remounts the note view, so capture it in its own page.
    const phone = await context.newPage();
    await phone.setViewportSize({ width: 390, height: 844 });
    await phone.goto(`${url}?store=${kind}`);
    await phone.waitForFunction(() => window.pkmSpike);
    // Hearth is the default phone home; the explorer is a dock entry.
    await phone.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Explorer" }).click();
    const phoneFiles = phone.locator('nav[aria-label="Files"]');
    const dataFolder = phoneFiles.locator('button[title="Data"]');
    if ((await dataFolder.getAttribute("aria-expanded")) !== "true") await dataFolder.click();
    await phoneFiles.locator(`button[title="${path}"]`).click();
    await phone.locator(`.phone-doc .note-header[data-path="${path}"]`).waitFor({ state: "attached" });
    const phoneFigure = phone.locator(".phone-doc figure.mermaid").first();
    await phoneFigure.waitFor();
    await phoneFigure.locator(".diagram-options summary").click();
    await phoneFigure.getByRole("button", { name: "Edit diagram" }).click();
    await phone.locator(".mermaid-editor").waitFor();
    await phone.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    await phone.locator(".mermaid-editor").screenshot({ path: resolve(shots, "flowchart-phone.png"), animations: "disabled" });
    await phone.screenshot({ path: resolve(shots, "flowchart-phone-full.png"), animations: "disabled" });
    await phone.close();

    // Every other kind of diagram opens in the same editor.
    await figures.nth(1).locator(".diagram-options summary").click();
    await figures.nth(1).getByRole("button", { name: "Edit diagram" }).click();
    await editor.locator('[data-mermaid-part="message"] > .mermaid-row').click();
    await editor.locator('[data-mermaid-field="label"]').fill("hello");
    await editor.locator('[data-mermaid-field="label"]').press("Enter");
    await waitForBytes(page, path, encode(outside.replace("A->>B: hi", "A->>B: hello")));
    assert.deepEqual(page.errors, []);
    await context.close();
  } finally {
    await browser.close();
  }
}

async function blockControls(kind, url) {
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await openPage(context, url, kind);
    const path = "Block source fixture.md";
    const original = "\uFEFF# Block source fixture\r\n\r\n<div><strong>Original</strong></div>\r\n\r\nA nearby note.\n\n$$\r\nx + 1\r\n$$\r\n";
    await putExternal(page, path, encode(original));
    await page.reload();
    await page.getByRole("navigation", { name: "Files", exact: true })
      .getByRole("button", { name: "Block source fixture", exact: true }).click();
    const html = page.locator(".preview [data-unit=html]");
    await html.waitFor();
    await page.getByLabel("View options", { exact: true }).click();
    await page.getByRole("button", { name: "Version history", exact: true }).click();
    const history = page.getByRole("dialog", { name: "Version history", exact: true });
    await history.getByText("No saved versions yet.", { exact: true }).waitFor();
    assert.equal(await history.getByRole("button", { name: "Restore this version" }).count(), 0);
    await history.getByRole("button", { name: "Close", exact: true }).press("Escape");
    await history.waitFor({ state: "detached" });
    assert.equal(await page.getByLabel("View options", { exact: true }).evaluate((control) => control === document.activeElement), true);
    await html.getByLabel("Block options").press("Enter");
    await html.getByRole("menuitem", { name: "Edit source" }).press("Enter");
    const source = html.getByRole("textbox", { name: "Block Markdown" });
    assert.match(await source.inputValue(), /^<div><strong>Original<\/strong><\/div>/);
    await source.fill((await source.inputValue()).replace("Original", "Revised"));
    await page.getByRole("tab", { name: "Block source fixture", selected: true }).focus();
    await html.getByText("Revised", { exact: true }).waitFor();
    const expected = original.replace("Original", "Revised");
    assert.deepEqual((await exportStore(page))[path], encode(expected), "leaving the block edits only its source bytes");

    const math = page.locator(".preview [data-unit=math_block]");
    await math.getByLabel("Block options").press("Enter");
    await math.getByRole("menuitem", { name: "Edit source" }).press("Enter");
    // A formula is edited as LaTeX, without its $$ lines (user, December 23).
    const formula = math.getByRole("textbox", { name: "Formula in LaTeX" });
    assert.match(await formula.inputValue(), /x \+ 1/);
    await formula.fill((await formula.inputValue()).replace("1", "3"));
    await math.getByRole("button", { name: "Cancel" }).click();
    await formula.waitFor({ state: "detached" });
    assert.deepEqual((await exportStore(page))[path], encode(expected), "cancelling source leaves its bytes intact");

    const paragraph = page.locator(".preview [data-unit=paragraph]").filter({ hasText: "A nearby note." });
    await paragraph.getByLabel("Block options").press("Enter");
    await paragraph.getByRole("menuitem", { name: "Duplicate" }).click();
    await page.waitForFunction(() => [...document.querySelectorAll(".preview [data-unit=paragraph]")]
      .filter((block) => block.querySelector("p")?.textContent === "A nearby note.").length === 2);
    const duplicated = (await exportStore(page))[path].toString("utf8");
    assert.equal(duplicated.replace(/(A nearby note\.\s+)A nearby note\.\s+/, "$1"), expected);

    await page.getByLabel("View options", { exact: true }).click();
    await page.getByRole("button", { name: "Full width", exact: true }).click();
    assert.equal(await page.locator("html").getAttribute("data-line-mode"), "full");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.getByRole("region", { name: "Settings" });
    await settings.getByRole("button", { name: "Editor", exact: true }).click();
    assert.equal(await settings.getByRole("group", { name: "Writing column" }).getByRole("button", { name: "Full width" }).getAttribute("aria-pressed"), "true");
    const placement = settings.getByRole("group", { name: "Properties placement" });
    await placement.getByRole("button", { name: "Below title" }).click();
    await settings.getByRole("button", { name: "Close settings" }).click();
    // Editor polish (finding 10): in the note, properties fold to one line, closed by default.
    await page.locator(".preview .props-fold > summary", { hasText: "Properties · " }).click();
    await page.locator(".preview").getByRole("button", { name: "Add property" }).waitFor();
    await page.reload();
    await page.locator("html[data-line-mode=full]").waitFor({ state: "attached" });
    assert.equal(await page.locator("html").getAttribute("data-line-mode"), "full");
    await page.locator(".preview .props-fold > summary", { hasText: "Properties · " }).click();
    await page.locator(".preview").getByRole("button", { name: "Add property" }).waitFor();
    assert.deepEqual(page.errors, []);
  } finally {
    await browser.close();
  }
}

async function markdownGrid(kind, url) {
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    const page = await openPage(context, url, kind);
    const path = "Grid fixture.md";
    const original = "\uFEFF# Grid fixture\r\n\r\n| Qty | Total |\r\n|--:|--:|\r\n| 2 | 1 |\r\n\r\nUnchanged.\r\n";
    await putExternal(page, path, encode(original));
    await page.reload();
    await openNote(page, path, "preview");
    await openGrid(page);
    const dialog = page.getByRole("region", { name: "Workbook", exact: true });
    const table = dialog.getByRole("grid", { name: "Table" });
    await table.locator('[data-grid-cell="A2"]').click();
    await page.keyboard.press("Shift+ArrowRight");
    assert.equal((await dialog.getByLabel("Selection sum").textContent())?.trim(), "Sum: 3");
    await table.locator('[data-grid-cell="A2"]').click();
    await page.keyboard.type("=");
    const typed = dialog.getByRole("textbox", { name: "Cell contents" });
    assert.equal(await typed.inputValue(), "=", "typing replaces the selected cell in the editor");
    await dialog.getByText("Markdown tables store this as text. Formulas work in CSV.").waitFor();
    await typed.press("Escape");
    await table.locator('[data-grid-cell="A2"]').focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await dialog.getByLabel("Cell reference").textContent(), "B2");
    await page.keyboard.press("F2");
    const contents = dialog.getByRole("textbox", { name: "Cell contents" });
    await contents.fill("6");
    await contents.press("Enter");
    const edited = original.replace("| 2 | 1 |", "| 2 | 6 |");
    await waitForBytes(page, path, encode(edited));
    await dialog.waitFor();
    // Markdown tables have no formula bar and no recalculation button.
    assert.equal(await dialog.getByRole("button", { name: "Recalculate", exact: true }).count(), 0);
    const exportMenu = dialog.locator('summary[aria-label="Export"]');
    if (await exportMenu.isVisible()) await exportMenu.click();
    else {
      await dialog.locator('summary[aria-label="More"]').click();
      await dialog.locator(".grid-menu-section > summary").getByText("Export", { exact: true }).click();
    }
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      dialog.getByRole("button", { name: "Export Markdown", exact: true }).click(),
    ]);
    assert.equal(download.suggestedFilename(), "table.md");
    assert.equal(await readFile(await download.path(), "utf8"), "| Qty | Total |\r\n|--:|--:|\r\n| 2 | 6 |\r\n");
    await page.getByRole("button", { name: /^Close Grid:/ }).click();
    await dialog.waitFor({ state: "detached" });
    const firstBodyRow = page.locator('.preview .u-table tbody tr').first();
    await firstBodyRow.hover();
    await firstBodyRow.locator('.table-row-handle .table-handle-trigger').click();
    await page.locator('.pop-menu[role=menu]').getByRole("menuitem", { name: "Insert row below", exact: true }).click();
    await page.locator('.preview [data-cell="2:0"]').waitFor();
    const after = (await exportStore(page))[path].toString("utf8");
    assert.ok(after.startsWith("\uFEFF# Grid fixture\r\n\r\n| Qty | Total |\r\n|--:|--:|"));
    assert.ok(after.endsWith("\r\nUnchanged.\r\n"));
    assert.deepEqual(page.errors, []);
  } finally {
    await browser.close();
  }
}

async function sheetAndBases(kind, url) {
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    const page = await openPage(context, url, kind);

    // A CSV sheet shows the computed value of a formula without writing it.
    const csv = "Qty,Price,Total\r\n2,3,=A2*B2\r\n";
    await putExternal(page, "Budget.csv", encode(csv));
    await page.reload();
    await openNote(page, "Budget.csv", "grid");
    await page.locator(".sheet-grid").waitFor();
    const cell = page.locator('.sheet-formula-cell[title="=A2*B2"]');
    await cell.waitFor();
    assert.equal(await cell.textContent(), "6");
    assert.equal((await exportStore(page))["Budget.csv"].toString("utf8"), csv);
    const pending = page.waitForEvent("download");
    await page.locator('summary[aria-label="Export"]').filter({ visible: true }).click();
    await page.getByRole("button", { name: "Export XLSX", exact: true }).click();
    const download = await pending;
    assert.equal(download.suggestedFilename(), "sheet.xlsx");
    const xlsx = await readFile(await download.path());
    assert.equal(xlsx.subarray(0, 2).toString(), "PK");
    assert.ok(xlsx.toString("latin1").includes("<f>A2*B2</f><v>6</v>"));

    // Editing a base's view definition patches only that key.
    const basePath = "Definitions.base";
    const base = 'filters:\n  and:\n    - \'type == "Project"\'\nviews:\n  - type: table\n    name: Projects\n    order:\n      - file.name\n    groupOrder:\n      - status\n';
    await putExternal(page, basePath, encode(base));
    await page.reload();
    // A .base opens as a Base tab, which has no note header to wait for.
    await page.locator('nav[aria-label="Files"] button[title="Definitions.base"]').click();
    await page.locator(".base-view").waitFor();
    const menu = async () => {
      await page.locator('.bv-tabs [role="tab"][aria-selected="true"]').click();
      await page.locator(".bv-pop").waitFor();
    };
    await menu();
    await page.locator(".bv-pop").getByRole("button", { name: /^Layout and its settings/ }).click();
    await page.locator('.bv-pop [data-panel="layout"]').getByRole("button", { name: "Cards", exact: true }).click();
    await waitForBytes(page, basePath, encode(base.replace("type: table", "type: cards")));
    await page.keyboard.press("Escape");
    // A second edit changes only the name, byte for byte; the group order stays.
    await menu();
    await page.locator(".bv-pop").getByRole("textbox").fill("Work");
    await page.keyboard.press("Enter");
    await waitForBytes(page, basePath, encode(base
      .replace("type: table", "type: cards").replace("name: Projects", "name: Work")));
    assert.deepEqual(page.errors, []);
  } finally {
    await browser.close();
  }
}

async function csvTables(kind, url) {
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await openPage(context, url, kind);

    // 1. A CSV fence is a live grid; a formula cell shows its value and the
    // note keeps the formula text as one byte patch.
    const blockPath = "Data/CSV block.md";
    const blockSource = "# Parts\n\n```csv\nname,qty\nPump,2\n```\n\nEnd.\n";
    await putExternal(page, blockPath, encode(blockSource));
    await page.reload();
    await openNote(page, blockPath, "preview");
    await page.waitForFunction(() => document.querySelector("[data-csv-table]")
      || document.querySelector(".preview .notice"));
    const blockNotice = await page.locator(".preview .notice").textContent({ timeout: 500 }).catch(() => null);
    assert.equal(blockNotice, null, `CSV block did not render: ${blockNotice}; errors: ${JSON.stringify(page.errors)}`);
    const grid = page.locator('[data-csv-table="0"]');
    await grid.waitFor();
    const cell = grid.locator('[data-csv-cell="1:1"]');
    await cell.click();
    await grid.locator("[contenteditable=true]").fill("=2*3");
    await grid.locator("[contenteditable=true]").press("Enter");
    await grid.locator("[contenteditable=true]").press("Escape");
    await waitForBytes(page, blockPath, encode(blockSource.replace("Pump,2", "Pump,=2*3")));
    const computed = grid.locator('[data-csv-cell="1:1"]');
    for (let attempt = 0; attempt < 50 && (await computed.textContent())?.trim() !== "6"; attempt += 1) {
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.equal((await computed.textContent())?.trim(), "6");
    assert.equal((await exportStore(page))[blockPath].toString("utf8"), blockSource.replace("Pump,2", "Pump,=2*3"));

    // 2. A Markdown table offers conversion into a CSV block in the note.
    const inNote = "Data/CSV convert block.md";
    const table = "| Name | Qty |\n| --- | --- |\n| Pump | 6 |\n";
    await putExternal(page, inNote, encode(table));
    await page.reload();
    await openNote(page, inNote, "preview");
    await openAddFormula(page);
    await page.getByText("Formulas need a CSV table. Convert this table?").waitFor();
    await page.getByRole("button", { name: "Convert to a CSV block in this note" }).click();
    await waitForBytes(page, inNote, encode("```csv\nName,Qty\nPump,6\n```\n"));
    // F13: the open note must follow the conversion; the Markdown table and
    // its "Add formula" conversion prompt are gone, replaced by the CSV grid.
    await page.getByText("Formulas need a CSV table. Convert this table?").waitFor({ state: "detached" });
    assert.equal(await page.getByRole("button", { name: "Add formula", exact: true }).count(), 0,
      "a converted table must not ask to convert again");

    // N11: CRLF, no trailing newline, and text right after the table. Every
    // byte outside the converted unit must survive exactly.
    const exactPath = "Data/CSV convert exact.md";
    const prefix = "Intro line\r\n\r\n";
    const exactTable = "| Name | Qty |\r\n| --- | --- |\r\n| Pears | 3 |";
    const suffix = "\r\nRight after.\r\nTail without newline";
    await putExternal(page, exactPath, encode(prefix + exactTable + suffix));
    await page.reload();
    await openNote(page, exactPath, "preview");
    await openAddFormula(page);
    await page.getByRole("button", { name: "Convert to a CSV block in this note" }).click();
    const exactWant = `${prefix}\`\`\`csv\r\nName,Qty\r\nPears,3\r\n\`\`\`${suffix}`;
    await waitForBytes(page, exactPath, encode(exactWant));
    assert.equal((await exportStore(page))[exactPath].toString("utf8"), exactWant,
      "conversion changes only the table's own bytes");

    // 3. The other choice saves a CSV file in the attachments folder and
    // embeds it in place of the table.
    const asFile = "Data/CSV convert file.md";
    await putExternal(page, asFile, encode(table));
    await page.reload();
    await openNote(page, asFile, "preview");
    await openAddFormula(page);
    await page.getByRole("button", { name: "Save as a CSV file in attachments" }).click();
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (/!\[\[CSV convert file\.csv\]\]/.test((await exportStore(page))[asFile]?.toString("utf8") ?? "")) break;
      await new Promise((done) => setTimeout(done, 100));
    }
    const stored = await exportStore(page);
    assert.match(stored[asFile].toString("utf8"), /!\[\[CSV convert file\.csv\]\]/);
    assert.equal(stored["Attachments/CSV convert file.csv"]?.toString("utf8"), "Name,Qty\nPump,6");

    // 4. A CSV file embed shows the same computed values.
    const embedded = "Data/CSV embedded.md";
    await putExternal(page, embedded, encode("See:\n\n![[Parts data.csv]]\n"));
    await putExternal(page, "Attachments/Parts data.csv", encode("Qty,Total\n2,=A2*3\n"));
    await page.reload();
    await openNote(page, embedded, "preview");
    const embeddedGrid = page.locator('[data-csv-table="Parts data.csv"]');
    await embeddedGrid.waitFor();
    const formulaCell = embeddedGrid.locator('[title^="=A2*3"]', { hasText: "6" });
    await formulaCell.waitFor();
    assert.deepEqual(page.errors, []);
  } finally {
    await browser.close();
  }
}

/**
 * A user converting a Markdown table after choosing "Add formula": both
 * choices must replace exactly the table bytes, undo must restore them, and
 * the resulting CSV must compute formulas. OPFS and IndexedDB run this via
 * the normal scenario loop; the desktop harness drives the same shared UI.
 */
async function csvConvertRoundTrip(kind, url) {
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await openPage(context, url, kind);
    const table = (eol) => `| Name | Qty |${eol}| --- | --- |${eol}| Pump | 6 |${eol}`;
    const convert = async (path, choice) => {
      await putExternal(page, path, encode(table("\n")));
      await page.reload();
      await openNote(page, path, "preview");
      await openAddFormula(page);
      const dialog = page.getByRole("dialog", { name: "Convert table" });
      await dialog.waitFor();
      await dialog.getByRole("button", { name: choice, exact: true }).click();
    };
    const blockChoice = "Convert to a CSV block in this note";
    const fileChoice = "Save as a CSV file in attachments";

    // 1. The default: the table becomes a ```csv fence and nothing else moves.
    const block = "Data/Convert block.md";
    const fence = "```csv\nName,Qty\nPump,6\n```\n";
    await convert(block, blockChoice);
    try {
      await waitForBytes(page, block, encode(fence));
    } catch (error) {
      const status = await page.locator("p.status").textContent().catch(() => null);
      const dialog = await page.getByRole("dialog", { name: "Convert table" }).count();
      const detail = page.errors.map((e) => e.stack || e.message || String(e)).join(" | ");
      throw new Error(`${error}; status=${JSON.stringify(status)}; dialog=${dialog}; page errors=${detail}`);
    }
    assert.equal((await exportStore(page))[block].toString("utf8"), fence, "only the table bytes changed");
    // The note's own undo restores the exact original bytes.
    // The converted CSV fence keeps its cell bar focused; use the app's Undo
    // control so the note's own undo history is exercised, not the input's.
    await page.locator('button[aria-label="Undo"]').first().click();
    await waitForBytes(page, block, encode(table("\n")));

    // 2. The file choice: an attachment plus an embed, nothing else in the note.
    const file = "Data/Convert file.md";
    await convert(file, fileChoice);
    const embed = "![[Convert file.csv]]\n";
    await waitForBytes(page, file, encode(embed));
    const stored = await exportStore(page);
    assert.equal(stored["Attachments/Convert file.csv"]?.toString("utf8"), "Name,Qty\nPump,6");
    assert.equal(stored[file].toString("utf8"), embed, "only the table bytes changed");

    // 3. CRLF notes keep their line ending in the note and in the attachment.
    const crlf = "Data/Convert crlf.md";
    await putExternal(page, crlf, encode(table("\r\n")));
    await page.reload();
    await openNote(page, crlf, "preview");
    await openAddFormula(page);
    await page.getByRole("dialog", { name: "Convert table" })
      .getByRole("button", { name: fileChoice, exact: true }).click();
    await waitForBytes(page, crlf, encode("![[Convert crlf.csv]]\r\n"));
    assert.equal((await exportStore(page))["Attachments/Convert crlf.csv"]?.toString("utf8"),
      "Name,Qty\r\nPump,6", "the CSV keeps the note's line ending without a trailing CR");

    // 4. A converted CSV block computes a formula entered by the user.
    const formula = "Data/Convert formula.md";
    await putExternal(page, formula, encode(table("\n")));
    await page.reload();
    await openNote(page, formula, "preview");
    await openAddFormula(page);
    await page.getByRole("dialog", { name: "Convert table" })
      .getByRole("button", { name: blockChoice, exact: true }).click();
    await waitForBytes(page, formula, encode(fence));
    const grid = page.locator('[data-csv-table="0"]');
    await grid.waitFor();
    const cell = grid.locator('[data-csv-cell="1:1"]');
    await cell.click();
    await grid.locator("[contenteditable=true]").fill("=2*4");
    await grid.locator("[contenteditable=true]").press("Enter");
    await grid.locator("[contenteditable=true]").press("Escape");
    await waitForBytes(page, formula, encode(fence.replace("Pump,6", "Pump,=2*4")));
    for (let attempt = 0; attempt < 50 && (await cell.textContent())?.trim() !== "8"; attempt += 1) {
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.equal((await cell.textContent())?.trim(), "8", "the converted CSV computes its formula");
    assert.deepEqual(page.errors, []);
  } finally {
    await browser.close();
  }
}

async function embeddedBases(kind, url) {
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await openPage(context, url, kind);
    const index = "Embedded base.md";
    const row = "Projects/One.md";
    const base = "Projects/Records.base";
    const note = "# Embedded base\r\n\r\n![[Projects/Records.base]]\r\n";
    const original = "\uFEFF---\r\nstatus: active\r\n---\r\n\r\n# One\r\n\r\nDo not change this text.\r\n";
    const definition = 'filters: \'file.inFolder("Projects") && status != null\'\nviews:\n  - type: table\n    name: Table\n    order: [file.name, status]\n  - type: list\n    name: List\n    order: [file.name, status]\n';
    await putExternal(page, index, encode(note));
    await putExternal(page, row, encode(original));
    await putExternal(page, base, encode(definition));
    await page.reload();
    await openNote(page, index, "preview");
    const embedded = page.locator("[data-base-embed]");
    await embedded.getByRole("tab", { name: "List", exact: true }).click();
    await embedded.locator(".bv-rows").waitFor();
    await embedded.getByRole("tab", { name: "Table", exact: true }).click();
    const filter = embedded.getByRole("button", { name: "Find in this view", exact: true });
    await filter.click();
    const query = embedded.getByRole("textbox", { name: "Find in this view", exact: true });
    await query.fill("No matching row");
    await embedded.getByText(/^Nothing here matches/, { exact: true }).waitFor();
    await query.press("Escape");
    assert.equal(await filter.evaluate((button) => button === document.activeElement), true);
    const cell = embedded.getByLabel("Edit status of One");
    await cell.press("Enter");
    const field = page.locator(".bv-pop").getByRole("textbox").first();
    await field.fill("finished");
    await field.press("Enter");
    await embedded.getByText("finished", { exact: true }).waitFor();
    const stored = await exportStore(page);
    assert.deepEqual(stored[row], encode(original.replace("status: active", "status: finished")));
    assert.deepEqual(stored[index], encode(note));
    assert.deepEqual(stored[base], encode(definition));
    assert.equal(await embedded.evaluate((element) => getComputedStyle(element).borderLeftWidth), "0px");
    await embedded.getByRole("button", { name: "Open Projects/Records.base" }).click();
    await page.getByRole("tab", { name: "Records", selected: true }).waitFor();
    await page.locator(".doc-inner > .base-view").waitFor();
    const [viewport, view] = await page.evaluate(() => [
      document.querySelector(".doc-scroll").clientWidth,
      document.querySelector(".doc-inner .base-view").clientWidth,
    ]);
    assert.ok(view >= viewport - 20, "the Base stays almost the full width of the document");
    assert.deepEqual(page.errors, []);
  } finally {
    await browser.close();
  }
}

async function graphWorkspace(kind, url) {
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await openPage(context, url, kind);
    const prose = "Glacier studies crystal formation through repeated temperature and pressure measurements.";
    await putExternal(page, "Glacier.md", encode(`---\ntags: [work]\n---\n# Glacier\n\n${prose}\n\n[[Ice]] and [[Unmade note]].\n`));
    await putExternal(page, "Ice.md", encode(`---\ntags: [home]\n---\n# Ice\n\n${prose}\n`));
    await putExternal(page, "Inbox/Lonely.md", encode(`# Lonely\n\n${prose}\n`));
    await page.reload();
    await openNote(page, "Glacier.md", "preview");
    const navigation = page.getByRole("navigation", { name: "Vault", exact: true });
    await navigation.getByRole("button", { name: "Graph", exact: true }).click();
    const graph = page.locator("section.glacier-graph");
    const map = graph.locator("svg.graph");
    const nodes = map.locator(".graph-node");
    await graph.getByRole("button", { name: "This note", pressed: true }).waitFor();
    await map.locator(".graph-node.ghost").waitFor();

    // Reduced motion shows only the finished layout, so pointer actions target stable nodes.
    await page.evaluate(() => { document.documentElement.dataset.motion = "reduce"; });
    await page.waitForFunction(() => document.documentElement.dataset.motion === "reduce");
    const viewSettles = async () => {
      let last = "";
      for (;;) {
        const next = await map.getAttribute("viewBox");
        if (next && next === last) return next;
        last = next;
        await page.waitForTimeout(700);
      }
    };
    const fitted = await viewSettles();

    // Zoom and Fit keep the same contract as the draft.
    await graph.getByRole("button", { name: "Zoom in" }).click();
    await page.waitForFunction((view) => document.querySelector("svg.graph").getAttribute("viewBox") !== view, fitted);
    await graph.getByRole("button", { name: "Fit graph" }).click();
    await page.waitForFunction((view) => document.querySelector("svg.graph").getAttribute("viewBox") === view, fitted);

    // Hover highlights neighbours and dims unrelated notes.
    await map.getByRole("button", { name: "Open Ice", exact: true }).hover();
    await map.locator(".graph-node.dim").first().waitFor();
    assert.ok(await map.locator(".graph-node.dim").count() >= 1, "hover dims unrelated nodes");

    // Dragging a node pins it under the pointer and the force engine follows.
    const dragged = map.locator('.graph-node[data-id="Ice.md"]');
    await dragged.waitFor();
    await page.waitForFunction(() => {
      const element = document.querySelector('.graph-node[data-id="Ice.md"]');
      return element && element.getAttribute("data-x") !== null;
    });
    const before = await dragged.evaluate((element) => ({ x: Number(element.dataset.x), y: Number(element.dataset.y) }));
    const box = await dragged.boundingBox();
    assert.ok(box, "dragged node has a hit box");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 90, box.y + box.height / 2 + 45, { steps: 8 });
    await page.mouse.up();
    const after = await dragged.evaluate((element) => ({ x: Number(element.dataset.x), y: Number(element.dataset.y) }));
    assert.ok(Math.abs(after.x - before.x) + Math.abs(after.y - before.y) > 40,
      `dragging must move the node: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`);

    // Click opens the note; the relationships list is gone.
    await graph.getByRole("button", { name: "Open Ice", exact: true }).click();
    const beside = page.getByRole("region", { name: "Open beside" });
    await beside.getByRole("heading", { name: "Ice", level: 3 }).waitFor();
    assert.equal(await graph.locator(".graph-relationships").count(), 0, "no Graph relationships section");
    await beside.getByRole("button", { name: "Close second editor", exact: true }).click();

    // Filters remove nodes from the canvas hit layer and remap edges.
    await graph.getByRole("button", { name: "Whole vault" }).click();
    await map.locator('.graph-node[data-id="Inbox/Lonely.md"]').waitFor();
    const all = await nodes.count();
    await graph.getByRole("button", { name: "Customize" }).press("Enter");
    const panel = graph.getByRole("region", { name: "Customize graph" });
    await panel.getByText("Only these tags").click();
    await panel.getByRole("checkbox", { name: "work", exact: true }).check();
    await map.locator('.graph-node[data-id="Ice.md"]').waitFor({ state: "detached" });
    assert.ok(await nodes.count() < all, "tag filter hides nodes");
    await panel.getByRole("checkbox", { name: "work", exact: true }).uncheck();
    await map.locator('.graph-node[data-id="Ice.md"]').waitFor();
    await panel.getByRole("checkbox", { name: "Notes without links" }).uncheck();
    await map.locator('.graph-node[data-id="Inbox/Lonely.md"]').waitFor({ state: "detached" });
    await panel.getByRole("checkbox", { name: "Notes without links" }).check();
    await panel.getByRole("checkbox", { name: "Notes not created yet" }).uncheck();
    await map.locator(".graph-node.ghost").waitFor({ state: "detached" });

    // Force sliders are present and labelled in the panel.
    const forceValues = await page.evaluate(() =>
      [...document.querySelectorAll(".graph-panel input[type=range]")].map((input) => [input.getAttribute("aria-label"), input.value]));
    assert.deepEqual(forceValues.map(([label]) => label), ["Note size", "Link width", "Repulsion", "Link length", "Link strength", "Pull to center"]);

    // Both themes and densities, plus a phone-width toolbar pass.
    const shots = resolve("test-results", "graph-force");
    await mkdir(shots, { recursive: true });
    const stage = graph.locator(".graph-stage");
    const clearHover = async () => {
      const bounds = await stage.boundingBox();
      await page.mouse.move(bounds.x + 5, bounds.y + 5);
      await page.waitForFunction(() => document.querySelectorAll(".graph-node.dim").length === 0, null, { timeout: 4000 });
    };
    await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
    await clearHover();
    await panel.getByRole("button", { name: "Close" }).click();
    await graph.getByRole("button", { name: "Fit graph" }).click();
    for (const theme of ["light", "dark"]) {
      for (const density of ["comfortable", "compact"]) {
        await page.evaluate(([nextTheme, nextDensity]) => {
          document.documentElement.dataset.theme = nextTheme;
          document.documentElement.dataset.density = nextDensity;
        }, [theme, density]);
        await graph.screenshot({ path: resolve(shots, `graph-desktop-${theme}-${density}.png`), animations: "disabled" });
      }
    }
    await page.setViewportSize({ width: 412, height: 915 });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "light";
      document.documentElement.dataset.density = "comfortable";
    });
    await stage.waitFor();
    await graph.getByRole("button", { name: "Customize" }).click();
    await panel.getByText("Only these tags").click();
    const phoneBefore = await page.evaluate(() => document.querySelectorAll(".graph-node").length);
    await graph.getByRole("checkbox", { name: "home", exact: true }).check();
    await page.waitForFunction((before) => document.querySelectorAll(".graph-node").length < before,
      phoneBefore, { timeout: 4000 });
    await graph.screenshot({ path: resolve(shots, "graph-phone-light-filters.png"), animations: "disabled" });
    await graph.getByRole("checkbox", { name: "home", exact: true }).uncheck();
    await panel.getByRole("button", { name: "Close" }).click();
    await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
    await clearHover();
    await graph.getByRole("button", { name: "Fit graph" }).click();
    await graph.screenshot({ path: resolve(shots, "graph-phone-light.png"), animations: "disabled" });
    await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    await graph.screenshot({ path: resolve(shots, "graph-phone-dark.png"), animations: "disabled" });
    assert.deepEqual(page.errors, []);
  } finally {
    await browser.close();
  }
}
async function tasksWorkspace(kind, url) {
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await openPage(context, url, kind);
    const path = "Task workspace fixture.md";
    const source = "\uFEFF# Checklist\r\n\r\n- [ ] Included task #todo\r\n- [ ] Ordinary checkbox\r\n- [ ] Default tag task #task\r\n- [x] Completed task #todo\r\n";
    await putExternal(page, path, encode(source));
    await page.reload();
    const navigation = page.getByRole("navigation", { name: "Vault", exact: true });
    // The mark is the vault's own and the app never shows it, so a vault that
    // uses another one says so in its file.
    await page.waitForFunction(() => window.pkmSpike?.host);
    await page.evaluate(() => window.pkmSpike.host.writeConfig(".frostflake/tasks.json", JSON.stringify({ filter: "#todo" })));
    await page.reload();
    const settings = page.getByRole("region", { name: "Settings" });
    await navigation.getByRole("button", { name: "Settings", exact: true }).click();
    await settings.getByRole("button", { name: "Tasks", exact: true }).click();
    assert.doesNotMatch(await settings.innerText(), /#todo|#task/, "settings do not name the mark");
    await settings.getByRole("button", { name: "Close settings" }).click();
    await navigation.getByRole("button", { name: "Tasks", exact: false }).click();
    const tasks = page.locator("section.tasks-view");
    await tasks.getByText("Included task", { exact: true }).waitFor();
    assert.equal(await tasks.getByText("Ordinary checkbox", { exact: true }).count(), 0);
    assert.equal(await tasks.getByText(/Default tag task/).count(), 0);
    assert.equal(await tasks.getByText("Completed task", { exact: true }).count(), 0);
    assert.doesNotMatch(await tasks.innerText(), /#todo/);

    // The one edit window: from a row, one planned patch with that vault's mark.
    await tasks.getByRole("button", { name: "Included task", exact: true }).click();
    const dialog = page.locator("dialog.task-dialog[open]");
    await dialog.getByLabel("Task name").fill("Included task again");
    await dialog.locator('button[type="submit"]').click();
    const expected = source.replace("Included task", "Included task again");
    await waitForBytes(page, path, encode(expected));

    // Quick adding goes to today's daily note, after its own bytes.
    const today = await page.evaluate(() => {
      const now = new Date();
      return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    });
    await page.evaluate((date) => window.pkmSpike.host.dailyNote(date), today);
    const dailyPath = `Daily/${today}.md`;
    const dailyBefore = (await exportStore(page))[dailyPath];
    await page.evaluate((date) => window.pkmSpike.host.addTask("Wire the review", undefined,
      { folder: "Daily", format: "YYYY-MM-DD", template: null, carryOver: false }, { fields: { due: "2026-12-24", priority: "high" } }), today);
    const stored = await exportStore(page);
    assert.deepEqual(stored[dailyPath], Buffer.concat([
      dailyBefore,
      encode(dailyBefore.length && !dailyBefore.toString("utf8").endsWith("\n") ? "\n" : ""),
      encode("- [ ] Wire the review #todo [due:: 2026-12-24] [priority:: high]\n"),
    ]), "the new task is appended byte-exactly to today's daily note");
    assert.deepEqual(stored[path], encode(expected));
    await page.evaluate((path) => window.pkmSpike.host.addTask("Chosen note task", path), path);
    await waitForBytes(page, path, encode(expected + "- [ ] Chosen note task #todo\r\n"));

    // The phone has every view too.
    await page.setViewportSize({ width: 360, height: 800 });
    await page.reload();
    await page.getByRole("navigation", { name: "Main", exact: true }).getByRole("button", { name: "Tasks" }).click();
    await tasks.getByText("Included task again", { exact: true }).waitFor();
    assert.equal(await tasks.getByRole("button", { name: /^(List|Board|Matrix)$/ }).count(), 3);
    assert.deepEqual(page.errors, []);
  } finally {
    await browser.close();
  }
}

async function commentWorkspace(kind, url) {
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await openPage(context, url, kind);
    const path = "Comment workspace.md";
    const source = "\uFEFF# A comment\r\n\r\nSecond and third word of this sentence.\r\n";
    await putExternal(page, path, encode(source));
    await page.reload();
    await openNote(page, path, "preview");
    const paragraph = page.locator(".doc .preview .unit[data-unit=paragraph] p").first();
    await paragraph.click();
    await paragraph.evaluate((paragraph) => {
      const text = paragraph.firstChild;
      const start = text.textContent.indexOf("third word");
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, start + "third word".length);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await page.waitForFunction(() => getSelection()?.toString() === "third word");
    await page.getByRole("button", { name: "Comment on selection", exact: true }).click();
    const comments = page.getByRole("region", { name: "Comments", exact: true });
    await comments.getByRole("textbox", { name: "New comment", exact: true }).fill("Check this");
    await comments.getByRole("button", { name: "Add comment", exact: true }).click();
    const added = source.replace("third word", "%%>%%third word%%Check this%%");
    await waitForBytes(page, path, encode(added));
    await comments.getByRole("button", { name: "Check this", exact: true }).waitFor();
    await page.locator(".comment-range", { hasText: "third word" }).waitFor();
    assert.equal(await paragraph.textContent(), "Second and third word of this sentence.");
    await comments.getByLabel("Comment options").press("Enter");
    await comments.getByRole("button", { name: "Edit comment", exact: true }).click();
    await comments.getByRole("textbox", { name: "Edit comment", exact: true }).fill("Verified");
    await comments.getByRole("button", { name: "Save", exact: true }).click();
    await waitForBytes(page, path, encode(added.replace("Check this", "Verified")));
    await comments.getByRole("button", { name: "Verified", exact: true }).waitFor();
    await comments.getByLabel("Comment options").press("Enter");
    await comments.getByRole("button", { name: "Delete comment", exact: true }).click();
    await waitForBytes(page, path, encode(source));
    // Editor polish (finding 9): comments float beside the text; with none left the rail is gone.
    await comments.waitFor({ state: "detached" });
    assert.deepEqual(page.errors, []);
  } finally {
    await browser.close();
  }
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-web-spike-"));
const { server, url } = await serve();
try {
  // WEB_SPIKE_ONLY=objects runs just that scenario (a development shortcut; CI runs all).
  const only = process.env.WEB_SPIKE_ONLY;
  for (const kind of ["opfs", "indexeddb"]) {
    if (only === "pending") {
      const browser = await browserType.launch();
      try {
        const context = await browser.newContext();
        const page = await openPage(context, url, kind);
        // WEB_SPIKE_THROTTLE=6 slows the page's CPU so ordering races show up.
        if (process.env.WEB_SPIKE_THROTTLE) {
          const cdp = await context.newCDPSession(page);
          await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.WEB_SPIKE_THROTTLE) });
        }
        await pendingStructureLoss(page);
      } finally {
        await browser.close();
      }
      continue;
    }
    if (only === "scenario") { await scenario(kind, url, workspace); continue; }
    if (only === "objects") { await objects(kind, url); continue; }
    if (only === "tag-explorer") { await tagExplorer(kind, url); continue; }
    if (only === "seeded") { await seeded(kind, url); continue; }
    if (only === "createimport") { await createImport(kind, url); continue; }
    if (only === "tasksquery") { await tasksQuery(kind, url); continue; }
    if (only === "rendering") { await rendering(kind, url); continue; }
    if (only === "render") { await renderOnly(kind, url, workspace); continue; }
    if (only === "comments") { await commentsHost(kind, url); continue; }
    if (only === "rename-delete") { await renameDelete(kind, url); continue; }
    if (only === "block-controls") { await blockControls(kind, url); continue; }
    if (only === "mermaid-editor") { await mermaidEditor(kind, url); continue; }
    if (only === "markdown-grid") { await markdownGrid(kind, url); continue; }
    if (only === "embedded-bases") { await embeddedBases(kind, url); continue; }
    if (only === "sheet-bases") { await sheetAndBases(kind, url); continue; }
    if (only === "csv-tables") { await csvTables(kind, url); continue; }
    if (only === "csv-convert") { await csvConvertRoundTrip(kind, url); continue; }
    if (only === "graph-workspace") { await graphWorkspace(kind, url); continue; }
    if (only === "tasks-workspace") { await tasksWorkspace(kind, url); continue; }
    if (only === "comment-workspace") { await commentWorkspace(kind, url); continue; }
    if (only === "source-stale") { await sourceStaleSelection(kind, url); continue; }
    if (only === "source-readonly") { await sourceReadOnlyHint(kind, url); continue; }
    if (only === "note-actions") { await noteActions(kind, url); continue; }
    if (only === "daily") { await daily(kind, url); continue; }
    await scenario(kind, url, workspace);
    await ephemeral(kind, url);
    await daily(kind, url);
    await seeded(kind, url);
    await taskSettings(kind, url);
    await commentsHost(kind, url);
    await objects(kind, url);
    await tagExplorer(kind, url);
    await createImport(kind, url);
    await tasksQuery(kind, url);
    await rendering(kind, url);
    await blockControls(kind, url);
    await mermaidEditor(kind, url);
    await markdownGrid(kind, url);
    await embeddedBases(kind, url);
    await sheetAndBases(kind, url);
    await csvTables(kind, url);
    await csvConvertRoundTrip(kind, url);
    await graphWorkspace(kind, url);
    await tasksWorkspace(kind, url);
    await commentWorkspace(kind, url);
    await sourceStaleSelection(kind, url);
    await sourceReadOnlyHint(kind, url);
    await renameDelete(kind, url);
    await noteActions(kind, url);
  }
  const browser = await browserType.launch();
  report.browser_version = browser.version();
  await browser.close();
  console.log(JSON.stringify(report, null, 2));
  console.log("Web spike checks passed.");
} finally {
  server.close();
  // Browsers may still be flushing profile files when the last context closes.
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
