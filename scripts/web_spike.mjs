#!/usr/bin/env node
// Drives the web spike in headless Chromium against OPFS and IndexedDB and
// cross-checks bytes and revisions with the native pkm-mcp server.
//
// Example, from the repository root:
//   cargo build --locked -p pkm-mcp
//   npm --prefix apps/web ci && npm --prefix apps/web run build
//   node scripts/web_spike.mjs target/debug/pkm-mcp
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

// Playwright is preinstalled globally in some environments, so resolve it like require().
const { chromium } = createRequire(import.meta.url)("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mcpBinary = resolve(process.argv[2] ?? "target/debug/pkm-mcp");
const dist = join(root, "apps/web/dist");
const fixture = JSON.parse(await readFile(join(root, "scripts/fixtures/web_fixture.json"), "utf8")).files;
const DAILY = "Daily/2026-12-05.md";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const encode = (text) => Buffer.from(text, "utf8");
const report = [];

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

async function serve() {
  const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm" };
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
    for (const path of await store.list()) result[path] = Array.from((await store.read(path)).bytes);
    return result;
  });
  return Object.fromEntries(Object.entries(entries).map(([path, bytes]) => [path, Buffer.from(bytes)]));
}

async function openPage(context, url, kind) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.goto(`${url}?store=${kind}`);
  await page.waitForFunction(() => document.getElementById("status").textContent === "Ready.");
  assert.match(await page.textContent("#store"), new RegExp(`Storage: ${kind};`));
  page.errors = errors;
  return page;
}

async function openNote(page, path) {
  await page.getByRole("button", { name: path, exact: true }).click();
  await page.waitForFunction((path) => document.getElementById("path").textContent === path, path);
}

// Selects visible text in the source field and turns it into a draft.
async function draftReplacement(page, text, replacement) {
  await page.evaluate((text) => {
    const field = document.getElementById("source");
    const start = field.value.indexOf(text);
    if (start < 0) throw new Error(`Missing ${text}`);
    field.focus();
    field.setSelectionRange(start, start + text.length);
  }, text);
  await page.getByRole("button", { name: "Use selection" }).click();
  await page.fill("#replacement", "");
  await page.locator("#replacement").pressSequentially(replacement);
}

async function save(page) {
  const before = await page.textContent("#status");
  await page.getByRole("button", { name: "Save draft" }).click();
  await page.waitForFunction((before) => document.getElementById("status").textContent !== before, before);
  return page.textContent("#status");
}

async function graphemeSelection(page, text) {
  return page.evaluate(async (text) => {
    const field = document.getElementById("source");
    const start = field.value.indexOf(text);
    field.focus();
    field.setSelectionRange(start, start);
    return start;
  }, text).then(async (start) => {
    await page.keyboard.press("Shift+ArrowRight");
    const end = await page.evaluate(() => document.getElementById("source").selectionEnd);
    await page.getByRole("button", { name: "Use selection" }).click();
    return { units: end - start, draft: await page.textContent("#draft") };
  });
}

async function scenario(kind, url, workspace) {
  const profile = join(workspace, `profile-${kind}`);
  const vault = join(workspace, `vault-${kind}`);
  let context = await chromium.launchPersistentContext(profile);
  const page = await openPage(context, url, kind);
  const persistGranted = await page.evaluate(() => navigator.storage.persist());

  // Import, then open and read every note without changing the file set.
  await page.getByRole("button", { name: "Import synthetic fixture" }).click();
  await page.waitForFunction(() => document.getElementById("status").textContent.startsWith("Imported"));
  for (const path of Object.keys(fixture).filter((path) => path.endsWith(".md"))) await openNote(page, path);
  let stored = await exportStore(page);
  assert.deepEqual(Object.keys(stored), Object.keys(fixture).sort());
  for (const [path, text] of Object.entries(fixture)) assert.equal(sha256(stored[path]), sha256(encode(text)), path);

  // The same bytes give the same revision natively, in WASM and through MCP.
  for (const [path, text] of Object.entries(fixture)) {
    await mkdir(dirname(join(vault, path)), { recursive: true });
    await writeFile(join(vault, path), encode(text));
  }
  let mcp = await new Mcp(vault).init();
  for (const path of Object.keys(fixture).filter((path) => path.endsWith(".md"))) {
    const wasm = await page.evaluate(async (path) => (await window.pkmSpike.store.read(path)).revision, path);
    const viaMcp = (await mcp.tool("read_note", { path })).structuredContent.revision;
    assert.equal(wasm, sha256(encode(fixture[path])), path);
    assert.equal(viaMcp, wasm, path);
  }

  // Grapheme selection with the keyboard, and refusal inside a surrogate pair.
  await openNote(page, "Inbox/Decomposed accents.md");
  const combining = await graphemeSelection(page, "é with");
  assert.equal(combining.units, 2);
  const family = await graphemeSelection(page, "👨‍👩‍👧");
  assert.equal(family.units, 8);
  const familyStart = fixture["Inbox/Decomposed accents.md"].indexOf("👨");
  assert.match(family.draft, new RegExp(`bytes ${encode(fixture["Inbox/Decomposed accents.md"].slice(0, familyStart)).length}–`));
  assert.match(family.draft, new RegExp(`–${encode(fixture["Inbox/Decomposed accents.md"].slice(0, familyStart)).length + 18} `));
  await page.evaluate(() => {
    const field = document.getElementById("source");
    const inside = field.value.indexOf("👨") + 1;
    field.setSelectionRange(inside, inside + 1);
  });
  await page.getByRole("button", { name: "Use selection" }).click();
  assert.equal(await page.textContent("#status"), "The selection must start and end at character boundaries.");
  await openNote(page, DAILY);
  const skinTone = await graphemeSelection(page, "👋🏽");
  assert.equal(skinTone.units, 4);

  // English input into a selected range of a BOM and CRLF note.
  const original = fixture[DAILY];
  await draftReplacement(page, "plan the review", "outline the weekly review with Zoë");
  assert.match(await save(page), /^Saved revision [0-9a-f]{64}$/);
  const webEdited = (await exportStore(page))[DAILY];
  const expectedText = original.replace("plan the review", "outline the weekly review with Zoë");
  assert.deepEqual(webEdited, encode(expectedText));

  // MCP applies the same byte range to the same bytes with an identical result.
  const start = encode(original.slice(0, original.indexOf("plan the review"))).length;
  const mcpEdit = await mcp.tool("edit_note", {
    path: DAILY, expected_revision: sha256(encode(original)),
    start_byte: start, end_byte: start + encode("plan the review").length,
    replacement: "outline the weekly review with Zoë",
  });
  assert.deepEqual(await readFile(join(vault, DAILY)), webEdited);
  assert.equal(mcpEdit.structuredContent.revision, sha256(webEdited));
  assert.equal(await page.textContent("#revision"), sha256(webEdited));

  // A second tab changes the note; the stale save is rejected and the draft kept.
  const otherTab = await openPage(context, url, kind);
  await draftReplacement(page, "Draft the outline", "Draft the outline and the summary");
  const external = Buffer.concat([webEdited, encode("Added in another tab.\r\n")]);
  await otherTab.evaluate(async ([path, bytes]) => {
    await window.pkmSpike.store.put(path, new Uint8Array(bytes));
  }, [DAILY, Array.from(external)]);
  assert.equal(await save(page), `Conflict: the note changed. Current revision ${sha256(external)}. Reload and select the range again; the draft is kept.`);
  assert.equal(await page.inputValue("#replacement"), "Draft the outline and the summary");
  assert.deepEqual((await exportStore(page))[DAILY], external);
  await page.getByRole("button", { name: "Reload note" }).click();
  await page.waitForFunction((revision) => document.getElementById("revision").textContent === revision, sha256(external));
  await page.evaluate(() => {
    const field = document.getElementById("source");
    const start = field.value.indexOf("Draft the outline");
    field.setSelectionRange(start, start + "Draft the outline".length);
  });
  await page.getByRole("button", { name: "Use selection" }).click();
  assert.match(await save(page), /^Saved revision/);
  const afterTabs = (await exportStore(page))[DAILY];
  assert.deepEqual(afterTabs, encode(expectedText.replace("Draft the outline", "Draft the outline and the summary") + "Added in another tab.\r\n"));

  // Web edit -> MCP read, then MCP edit -> browser import rejects the old draft.
  await writeFile(join(vault, DAILY), afterTabs);
  assert.equal((await mcp.tool("read_note", { path: DAILY })).structuredContent.revision, sha256(afterTabs));
  await draftReplacement(page, "Thursday", "Thursday review");
  const agentStart = afterTabs.indexOf(encode("- [x]"));
  const agentEdit = await mcp.tool("edit_note", {
    path: DAILY, expected_revision: sha256(afterTabs), start_byte: agentStart, end_byte: agentStart,
    replacement: "- [ ] Agent task [due:: 2026-12-07]\r\n",
  });
  const agentBytes = await readFile(join(vault, DAILY));
  assert.equal(agentEdit.structuredContent.revision, sha256(agentBytes));
  await page.evaluate(async ([path, bytes]) => {
    await window.pkmSpike.store.put(path, new Uint8Array(bytes));
  }, [DAILY, Array.from(agentBytes)]);
  assert.match(await save(page), new RegExp(`Current revision ${sha256(agentBytes)}\\.`));
  assert.deepEqual((await exportStore(page))[DAILY], agentBytes);

  // Two tabs save against the same revision at once; exactly one wins.
  const racing = await Promise.all([page, otherTab].map((tab, index) => tab.evaluate(
    async ([path, revision, index]) => window.pkmSpike.store.edit({
      path, expectedRevision: revision, startByte: 0, endByte: 0, replacement: `Race ${index}. `,
    }).then((result) => (result.ok ? "applied" : result.error)),
    [DAILY, sha256(agentBytes), index],
  )));
  assert.deepEqual(racing.sort(), ["applied", "conflict"]);
  const afterRace = (await exportStore(page))[DAILY];
  assert.equal(afterRace.length, agentBytes.length + "Race 0. ".length);

  // Malformed requests return structured errors without touching the note.
  const rejected = await page.evaluate(async ([path, revision]) => {
    const { store } = window.pkmSpike;
    const inside = (await store.read(path)).bytes.indexOf(0xf0) + 1;
    return [
      (await store.edit({ path, expectedRevision: revision, startByte: inside, endByte: inside, replacement: "" })).error,
      (await store.edit({ path, expectedRevision: revision.toUpperCase(), startByte: 0, endByte: 0, replacement: "" })).error,
      (await store.edit({ path, expectedRevision: revision, startByte: 0, endByte: 1e9, replacement: "" })).error,
    ];
  }, [DAILY, sha256(afterRace)]);
  assert.deepEqual(rejected, ["invalid_range", "invalid_revision", "invalid_range"]);
  assert.deepEqual((await exportStore(page))[DAILY], afterRace);
  await mcp.close();

  assert.deepEqual([...page.errors, ...otherTab.errors], []);
  const final = await exportStore(page);
  await context.close();

  // The stored bytes survive a browser restart with the same profile.
  context = await chromium.launchPersistentContext(profile);
  const restarted = await openPage(context, url, kind);
  assert.deepEqual(await exportStore(restarted), final);
  const storage = await restarted.evaluate(async () => ({
    persisted: await navigator.storage.persisted(), ...(await navigator.storage.estimate()),
  }));
  await context.close();

  report.push({
    store: kind,
    persist_granted: persistGranted,
    persisted_after_restart: storage.persisted,
    usage_bytes: storage.usage,
    quota_bytes: storage.quota,
    files: Object.keys(final).length,
    final_daily_revision: sha256(final[DAILY]),
  });
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-web-spike-"));
const { server, url } = await serve();
try {
  for (const kind of ["opfs", "indexeddb"]) await scenario(kind, url, workspace);
  console.log(JSON.stringify({ chromium: chromium.name(), results: report }, null, 2));
  console.log("Web spike checks passed.");
} finally {
  server.close();
  await rm(workspace, { recursive: true, force: true });
}
