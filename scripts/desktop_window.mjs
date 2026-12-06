#!/usr/bin/env node
// Drives the native desktop window through tauri-driver and WebKitWebDriver on
// Linux, against a synthetic vault shared with pkm-mcp and test recovery.
//
// Example, from the repository root, inside a disposable graphical session:
//   npm --prefix apps/desktop run build
//   cargo build --locked --features custom-protocol --manifest-path apps/desktop/src-tauri/Cargo.toml
//   cargo build --locked -p pkm-mcp
//   tauri-driver &   # listens on 127.0.0.1:4444
//   node scripts/desktop_window.mjs apps/desktop/src-tauri/target/debug/pkm-desktop target/debug/pkm-mcp
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [desktopBinary, mcpBinary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary && mcpBinary, "usage: desktop_window.mjs PKM_DESKTOP PKM_MCP");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const fixture = JSON.parse(await readFile(join(root, "scripts/fixtures/web_fixture.json"), "utf8")).files;
const DAILY = "Daily/2026-12-05.md";
const ARCHIVED = "Archive/Old survey.md";
const SOURCES = "Research/Café sources.md";
const RENAMED = "Research/Survey sources.md";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const encode = (text) => Buffer.from(text, "utf8");
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const SHIFT = "";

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
  async find(using, value) {
    const found = await this.call("POST", "/element", { using, value });
    if (!found?.[ELEMENT]) throw new Error(`Unexpected element for ${value}: ${JSON.stringify(found)}`);
    return found[ELEMENT];
  }
  css(selector) {
    return this.find("css selector", selector);
  }
  button(text) {
    return this.find("xpath", `//button[normalize-space()='${text}']`);
  }
  run(script, ...args) {
    return this.call("POST", "/execute/sync", { script, args });
  }
  async click(element) {
    await this.call("POST", `/element/${element}/click`, {});
  }
  async type(element, text) {
    await this.call("POST", `/element/${element}/value`, { text });
  }
  async clear(element) {
    await this.call("POST", `/element/${element}/clear`, {});
  }
  async until(script, ...args) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const value = await this.run(script, ...args);
      if (value) return value;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`Timed out waiting for ${script}`);
  }
  status() {
    return this.run("return document.querySelector('p.status').textContent");
  }
}

class Mcp {
  constructor(vault, state) {
    this.process = spawn(mcpBinary, [vault, "--allow-write"], {
      stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, PKM_TEST_RECOVERY_STATE: state },
    });
    this.lines = createInterface({ input: this.process.stdout })[Symbol.asyncIterator]();
    this.nextId = 1;
  }
  send(message) {
    this.process.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }
  async call(method, params) {
    const id = this.nextId++;
    this.send({ id, method, params });
    const response = JSON.parse((await this.lines.next()).value);
    assert.ok(response.result, JSON.stringify(response));
    return response.result;
  }
  async init() {
    await this.call("initialize", {
      protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "desktop-window", version: "0.1.0" },
    });
    this.send({ method: "notifications/initialized" });
    return this;
  }
  async tool(name, args) {
    return (await this.call("tools/call", { name, arguments: args })).structuredContent;
  }
  async close() {
    this.process.stdin.end();
    await new Promise((done) => this.process.on("exit", done));
  }
}

async function files(directory) {
  const result = {};
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      result[relative(directory, path)] = sha256(await readFile(path));
    }
  }
  return result;
}

async function select(window, text) {
  const field = await window.css(".editor textarea[readonly]");
  await window.run(`
    const field = arguments[0];
    const start = field.value.indexOf(arguments[1]);
    if (start < 0) throw new Error("Missing " + arguments[1]);
    field.focus();
    field.setSelectionRange(start, start + arguments[1].length);
  `, { [ELEMENT]: field }, text);
  await window.type(field, SHIFT);
}

async function save(window) {
  const before = await window.status();
  await window.run("document.querySelector('.editor textarea[readonly]').dataset.beforeSave = 'true'");
  await window.click(await window.button("Save change"));
  return window.until(`
    const text = document.querySelector('p.status').textContent;
    const remounted = !document.querySelector('textarea[data-before-save]');
    return text !== '' && (text !== arguments[0] || remounted) && text;
  `, before);
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-window-"));
const vault = join(workspace, "vault");
const state = join(workspace, "recovery");
let session;
try {
  for (const [path, text] of Object.entries(fixture)) {
    await mkdir(dirname(join(vault, path)), { recursive: true });
    await writeFile(join(vault, path), encode(text));
  }
  await mkdir(state, { mode: 0o700 });
  await chmod(state, 0o700);
  const wrapper = join(workspace, "pkm-desktop-test");
  await writeFile(wrapper, `#!/bin/sh\nexport PKM_TEST_RECOVERY_STATE='${state}'\nexec '${desktopBinary}' '${vault}' --allow-write\n`);
  await chmod(wrapper, 0o755);
  const original = await files(vault);

  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  const window = new Window(session);
  await window.until("return document.querySelector('header p')?.textContent === 'Test writes enabled'");
  // Desktop keeps every panel: search, batch, and recovery.
  for (const text of ["Search the vault", "Batch changes", "Recovery records"]) {
    await window.until("return document.body.innerText.includes(arguments[0])", text);
  }

  // Open the BOM and CRLF note and replace a selected range with typed English text.
  await window.type(await window.css("form.open-note input"), DAILY);
  await window.click(await window.button("Open"));
  await window.until("return document.querySelector('p.status').textContent === 'Note loaded.'");
  assert.deepEqual(await files(vault), original);
  await select(window, "plan the review");
  await window.type(await window.css(".replacement textarea"), "outline the weekly review with Zoë");
  assert.equal(await save(window), "Change saved.");
  let daily = fixture[DAILY].replace("plan the review", "outline the weekly review with Zoë");
  assert.deepEqual(await readFile(join(vault, DAILY)), encode(daily));
  const afterSave = await files(vault);
  for (const path of Object.keys(original).filter((path) => path !== DAILY)) assert.equal(afterSave[path], original[path]);
  assert.ok(await window.run("return [...document.querySelectorAll('a')].some((a) => a.textContent === 'Review recovery record')"));

  // MCP reads the desktop revision, then its edit makes the desktop draft stale.
  const mcp = await new Mcp(vault, state).init();
  const read = await mcp.tool("read_note", { path: DAILY });
  assert.equal(read.revision, sha256(encode(daily)));
  await select(window, "Draft the outline");
  const draft = await window.css(".replacement textarea");
  await window.type(draft, "Draft the outline and the summary");
  const at = encode(daily).indexOf(encode("- [x]"));
  const agent = await mcp.tool("edit_note", {
    path: DAILY, expected_revision: read.revision, start_byte: at, end_byte: at,
    replacement: "- [ ] Agent task [due:: 2026-12-07]\r\n",
  });
  daily = daily.replace("- [x]", "- [ ] Agent task [due:: 2026-12-07]\r\n- [x]");
  assert.equal(agent.revision, sha256(encode(daily)));
  assert.equal(await save(window), "The note changed outside this editor. Reload the latest version and select the range again. Your draft replacement is still available.");
  assert.equal(await window.run("return arguments[0].value", { [ELEMENT]: draft }), "Draft the outline and the summary");
  assert.deepEqual(await readFile(join(vault, DAILY)), encode(daily));

  // Reload, reselect, and apply the kept draft on top of the agent edit.
  await window.click(await window.button("Reload latest version"));
  await window.until("return document.querySelector('p.status').textContent === 'Note loaded.'");
  await select(window, "Draft the outline");
  assert.equal(await save(window), "Change saved.");
  daily = daily.replace("Draft the outline", "Draft the outline and the summary");
  assert.deepEqual(await readFile(join(vault, DAILY)), encode(daily));
  assert.equal((await mcp.tool("read_note", { path: DAILY })).revision, sha256(encode(daily)));
  const recoveries = await mcp.tool("list_recoveries", {});
  await mcp.close();

  // Cleanup lists records first; nothing in a fresh run is old enough, so
  // nothing is offered for removal and the recovery state is unchanged.
  const beforeCleanup = await files(state);
  await window.click(await window.find("xpath", "//button[normalize-space()='Find old records']"));
  await window.until(`return [...document.querySelectorAll('#recovery p[role=status]')]
    .some((p) => p.textContent === 'No old records to remove.')`);
  assert.equal(await window.run("return document.querySelector('#recovery .cleanup')"), null);
  assert.deepEqual(await files(state), beforeCleanup, "listing old records changed the recovery state");

  // Search shows the ranking and each hit's title, headings, date, and archive flag.
  const beforeSearch = await files(vault);
  await window.type(await window.find("xpath", "//label[contains(., 'Search the vault')]/input"), "survey interviews");
  await window.click(await window.find("xpath", "//form[.//label[contains(., 'Search the vault')]]//button"));
  const results = await window.until(`
    const items = [...document.querySelectorAll('.search-results li')];
    return items.length > 0 && {
      ranking: document.querySelector('.search-ranking').textContent,
      hits: items.map((item) => ({
        path: item.querySelector('button').textContent,
        context: item.querySelector('.search-context').textContent,
      })),
    };
  `);
  assert.match(results.ranking, /^Ranking: (Keyword and meaning \(local model\)|Keyword only)$/);
  const archived = results.hits.find((hit) => hit.path === ARCHIVED);
  assert.ok(archived, JSON.stringify(results));
  assert.equal(archived.context, "Old survey › Method · Note updated 2025-03-14 · Archived");
  assert.deepEqual(await files(vault), beforeSearch, "searching changed the vault");

  // Record which browser storage APIs this WebView offers to a future shared web store.
  const webview = await window.run(`return {
    user_agent: navigator.userAgent,
    secure_context: isSecureContext,
    opfs: typeof navigator.storage?.getDirectory === "function",
    writable_streams: typeof FileSystemFileHandle !== "undefined" && "createWritable" in FileSystemFileHandle.prototype,
    web_locks: "locks" in navigator,
    indexeddb: typeof indexedDB !== "undefined",
  }`);

  const finalFiles = await files(vault);
  assert.deepEqual(Object.keys(finalFiles).sort(), Object.keys(original).sort());

  // Moves need batch state (test-recovery mode refuses them): a second
  // session on a fresh copy previews a rename, lists the link update, and
  // applies exactly that plan.
  await webdriver("DELETE", `/session/${session}`);
  session = undefined;
  const moveVault = join(workspace, "move-vault");
  const batchState = join(workspace, "batch");
  for (const [path, text] of Object.entries(fixture)) {
    await mkdir(dirname(join(moveVault, path)), { recursive: true });
    await writeFile(join(moveVault, path), encode(text));
  }
  await mkdir(batchState, { mode: 0o700 });
  const moveWrapper = join(workspace, "pkm-desktop-move");
  await writeFile(moveWrapper, `#!/bin/sh\nexport PKM_BATCH_STATE='${batchState}'\nexec '${desktopBinary}' '${moveVault}' --allow-write\n`);
  await chmod(moveWrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: moveWrapper } } },
  })).sessionId;
  const mover = new Window(session);
  await mover.until("return document.body.innerText.includes('Batch changes')");
  await mover.type(await mover.css("form.open-note input"), SOURCES);
  await mover.click(await mover.button("Open"));
  await mover.until("return document.querySelector('p.status').textContent === 'Note loaded.'");
  await mover.type(await mover.find("xpath", "//form[contains(@class, 'move-note')]//input"), RENAMED);
  await mover.click(await mover.button("Preview move"));
  const planned = await mover.until(`
    const items = [...document.querySelectorAll('[aria-label="Link updates"] li')];
    return items.length > 0 && items.map((item) => item.textContent);
  `);
  assert.deepEqual(planned, ["Daily/2026-12-05.md → Research/Survey sources"]);
  const beforeMove = await files(moveVault);
  await mover.click(await mover.button("Confirm move"));
  await mover.until("return document.body.innerText.includes('Moved to Research/Survey sources.md.')");
  const moved = await files(moveVault);
  const expectedMove = { ...beforeMove };
  delete expectedMove[SOURCES];
  expectedMove[RENAMED] = beforeMove[SOURCES];
  expectedMove[DAILY] = sha256(encode(fixture[DAILY].replace("[[Research/Café sources|", "[[Research/Survey sources|")));
  assert.deepEqual(moved, expectedMove);
  console.log(JSON.stringify({
    moved_link_updates: planned,
    daily_revision: sha256(encode(daily)),
    unchanged_files: Object.keys(original).filter((path) => finalFiles[path] === original[path]).length,
    recovery_records: recoveries.records?.length ?? recoveries,
    search: results,
    webview,
  }, null, 2));
  console.log("Desktop window checks passed.");
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => undefined);
  await rm(workspace, { recursive: true, force: true });
}
