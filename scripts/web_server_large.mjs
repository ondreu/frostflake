#!/usr/bin/env node
// The large-vault memory check for web server mode: generate a synthetic
// vault, upload it from a native client, then check two things in the browser.
//
// 1. Refusal: a session with a 1 MB budget is refused from the vault's
//    estimate, before any note body is downloaded.
// 2. Measured bootstrap: a session with the default budget becomes ready and
//    searchable. The check reports start time, the browser's peak resident
//    memory (summed over the browser's process tree), and the page's JS heap.
//
// Example, from the repository root (after the debug binaries and the web build):
//   node scripts/web_server_large.mjs target/debug [--notes N]
//
// Everything is synthetic English filler text. The Node process stays small:
// byte comparisons use Buffer.equals, never a deep equality on byte arrays.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    notes: { type: "string", default: "5000" },
  },
});
const noteCount = Number(options.notes);
assert.ok(Number.isInteger(noteCount) && noteCount >= 2, `--notes must be an integer of at least 2, got ${options.notes}`);

const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bin = resolve(positionals[0] ?? "target/debug");
const dist = join(root, "apps/web/dist");
const serverBinary = join(bin, "pkm-sync-server");
const clientBinary = join(bin, "pkm-sync-client");
const refusalBudget = 1_000_000;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const MiB = (bytes) => (bytes / 1024 ** 2).toFixed(1);

// Serves the built app. Every response is `no-store`, so the browser cannot
// reuse a stale bundle between runs.
function serveDist() {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
  const server = createHttpServer(async (request, response) => {
    const path = join(dist, new URL(request.url, "http://localhost").pathname.replace(/\/$/, "/index.html"));
    if (!path.startsWith(dist) || !(await readFile(path).catch(() => null))) {
      response.writeHead(404, { "cache-control": "no-store" }).end();
      return;
    }
    response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" });
    createReadStream(path).pipe(response);
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

class SyncServer {
  constructor(state, origin) {
    this.process = spawn(serverBinary, [state, "serve", "127.0.0.1:0", "--allowed-origin", origin], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    this.lines = createInterface({ input: this.process.stderr });
  }
  async address() {
    for await (const line of this.lines) {
      const match = line.match(/listening on (\S+)$/);
      if (match) return match[1];
    }
    throw new Error("the sync server did not start");
  }
  stop() {
    this.process.kill("SIGTERM");
  }
}

async function until(what, check, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

async function writePrivate(path, text) {
  await writeFile(path, text, { mode: 0o600 });
  await chmod(path, 0o600);
}

// Deterministic English filler, about 2 KB per note.
const SENTENCES = [
  "The river survey moved slowly through the quiet valley while the team logged each bend.",
  "Measurements were recorded in plain text so that every reviewer could check the figures.",
  "A short meeting settled the schedule for the spring fieldwork and the equipment checks.",
  "Notes from the workshop describe the trade-offs between speed, cost, and the depth of review.",
  "The garden plan lists beds, paths, and the order in which the seedlings should go outside.",
  "Reading list entries are grouped by theme, with a single line on why each item matters.",
];

function noteBody(index) {
  const parts = [`# Note ${index}\n\n`];
  for (let line = 0; line < 14; line += 1) {
    parts.push(`${SENTENCES[(index + line) % SENTENCES.length]} See [[Note ${index + 1}]] for the follow-up. #tag${index % 20}\n`);
  }
  if (index === noteCount - 1) parts.push(`\nUnique marker: zebrafinch${noteCount - 1}.\n`);
  return parts.join("");
}

// The /proc process table, read directly: the browser's process tree is
// measured without any extra dependency.
async function processTable() {
  const table = new Map();
  for (const entry of await readdir("/proc", { withFileTypes: true })) {
    if (!/^\d+$/.test(entry.name)) continue;
    const pid = Number(entry.name);
    try {
      const stat = await readFile(`/proc/${pid}/stat`, "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      const cmd = (await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).replace(/\0/g, " ");
      const status = await readFile(`/proc/${pid}/status`, "utf8");
      const rss = Number(status.match(/^VmRSS:\s+(\d+) kB/m)?.[1] ?? 0) * 1024;
      table.set(pid, { ppid, cmd, rss });
    } catch {
      // The process exited while it was being read.
    }
  }
  return table;
}

function descendantsOf(table, roots) {
  const found = new Set(roots);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, info] of table) {
      if (!found.has(pid) && found.has(info.ppid)) {
        found.add(pid);
        grew = true;
      }
    }
  }
  return found;
}

// The resident memory of the browser and all its descendants, in bytes. The
// browser's own process is taken from Playwright when it reports one; otherwise
// the chromium processes under this Node process are used (the Playwright
// driver is their parent, so they are found by name).
async function browserTreeRss(browser) {
  const table = await processTable();
  let roots = [];
  const reported = typeof browser.process === "function" ? browser.process()?.pid : undefined;
  if (reported && table.has(reported)) {
    roots = [reported];
  } else {
    const underNode = descendantsOf(table, [process.pid]);
    for (const [pid, info] of table) {
      if (pid === process.pid || !underNode.has(pid) || !/chrom/i.test(info.cmd)) continue;
      if (!/chrom/i.test(table.get(info.ppid)?.cmd ?? "")) roots.push(pid);
    }
  }
  const tree = descendantsOf(table, roots);
  let bytes = 0;
  for (const pid of tree) bytes += table.get(pid)?.rss ?? 0;
  return bytes;
}

// Samples the browser tree's memory every 200 ms until stopped; `peak` is the
// largest sum seen.
function startSampler(browser) {
  const sampler = { peak: 0, stopped: false };
  sampler.done = (async () => {
    while (!sampler.stopped) {
      sampler.peak = Math.max(sampler.peak, await browserTreeRss(browser));
      await sleep(200);
    }
  })();
  return sampler;
}

const readState = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.frostflakeServer.state()))).catch(() => null);

// Waits for one of the wanted state kinds. A login with a problem, or a
// session that ends, fails the check at once.



/** Profiles dedicated workers (server and search) over CDP, behind PKM_PROFILE=1. */
async function startWorkerProfiles(browser) {
  if (!process.env.PKM_PROFILE) return null;
  const cdp = await browser.newBrowserCDPSession();
  const attached = new Map();
  const replies = new Map();
  let next = 0;
  cdp.on("Target.receivedMessageFromTarget", ({ sessionId, message }) => {
    let data;
    try { data = JSON.parse(message); } catch { return; }
    const key = `${sessionId}:${data.id}`;
    const pending = replies.get(key);
    if (!pending) return;
    replies.delete(key);
    if (data.error) pending.reject(new Error(data.error.message));
    else pending.resolve(data.result);
  });
  async function call(sessionId, method, params = {}) {
    const id = ++next;
    const key = `${sessionId}:${id}`;
    const answer = new Promise((resolve, reject) => replies.set(key, { resolve, reject }));
    await cdp.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id, method, params }) });
    return answer;
  }
  async function attach() {
    const { targetInfos } = await cdp.send("Target.getTargets");
    for (const target of targetInfos) {
      if (target.type !== "worker" || attached.has(target.targetId)) continue;
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: false });
      attached.set(target.targetId, { sessionId, url: target.url });
      await call(sessionId, "Profiler.enable");
      await call(sessionId, "Profiler.setSamplingInterval", { interval: 1000 });
      await call(sessionId, "Profiler.start");
    }
  }
  await attach();
  const timer = setInterval(() => void attach().catch(() => undefined), 100);
  return {
    async stop() {
      clearInterval(timer);
      await attach().catch(() => undefined);
      for (const { sessionId, url } of attached.values()) {
        try {
          const { profile } = await call(sessionId, "Profiler.stop");
          const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
          const self = new Map();
          let total = 0;
          for (let index = 0; index < profile.samples.length; index += 1) {
            const delta = profile.timeDeltas[index] ?? 0;
            total += delta;
            const frame = nodes.get(profile.samples[index])?.callFrame;
            if (!frame) continue;
            const key = `${frame.functionName || "(anonymous)"} @ ${frame.url || "(native)"}`;
            self.set(key, (self.get(key) ?? 0) + delta);
          }
          console.log(`worker-profile ${url}: ${(total / 1000).toFixed(0)} ms sampled`);
          for (const [key, micros] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 8)) {
            console.log(`worker-profile: ${((micros / total) * 100).toFixed(1)}% ${(micros / 1000).toFixed(0)} ms ${key}`);
          }
        } catch {
          // The worker ended before it could answer.
        }
      }
    },
  };
}

/** Trace all browser and worker threads, behind PKM_PROFILE=1. */
async function startTrace(browser) {
  if (!process.env.PKM_PROFILE) return null;
  const cdp = await browser.newBrowserCDPSession();
  const events = [];
  let complete;
  const completed = new Promise((resolve) => { complete = resolve; });
  cdp.on("Tracing.dataCollected", ({ value }) => events.push(...value));
  cdp.on("Tracing.tracingComplete", () => complete());
  await cdp.send("Tracing.start", {
    categories: "devtools.timeline,disabled-by-default-devtools.timeline",
    options: "record-as-much-as-possible",
  });
  return { cdp, events, completed };
}

async function stopTrace(trace) {
  if (!trace) return;
  await trace.cdp.send("Tracing.end");
  await Promise.race([trace.completed, sleep(10_000)]);
  const byName = new Map();
  const byThread = new Map();
  const byFunction = new Map();
  let total = 0;
  for (const event of trace.events) {
    const duration = event.dur ?? 0;
    if (duration <= 0) continue;
    total += duration;
    byName.set(event.name, (byName.get(event.name) ?? 0) + duration);
    const thread = `${event.pid ?? "?"}:${event.tid ?? "?"}`;
    byThread.set(thread, (byThread.get(thread) ?? 0) + duration);
    const data = event.args?.data;
    if (event.name === "FunctionCall" && data?.functionName) {
      const key = `${data.functionName} @ ${data.url ?? "(native)"}`;
      byFunction.set(key, (byFunction.get(key) ?? 0) + duration);
    }
  }
  console.log(`trace: ${(total / 1_000_000).toFixed(1)} s of timed events`);
  for (const [name, micros] of [...byName].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
    console.log(`trace: ${((micros / total) * 100).toFixed(1)}% ${(micros / 1_000_000).toFixed(2)} s ${name}`);
  }
  for (const [thread, micros] of [...byThread].sort((a, b) => b[1] - a[1]).slice(0, 8)) {
    console.log(`thread: ${((micros / total) * 100).toFixed(1)}% ${(micros / 1_000_000).toFixed(2)} s pid/tid ${thread}`);
  }
  for (const [fn, micros] of [...byFunction].sort((a, b) => b[1] - a[1]).slice(0, 15)) {
    console.log(`function: ${((micros / total) * 100).toFixed(1)}% ${(micros / 1_000_000).toFixed(2)} s ${fn}`);
  }
}

/** Starts Chromium's CPU profiler for the bootstrap, behind PKM_PROFILE=1. */
async function startProfile(page) {
  if (!process.env.PKM_PROFILE) return null;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 1000 });
  await cdp.send("Profiler.start");
  return cdp;
}

/** Stops the profile and prints the functions with the most self time. */
async function stopProfile(cdp) {
  if (!cdp) return;
  const { profile } = await cdp.send("Profiler.stop");
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const self = new Map();
  let total = 0;
  for (let index = 0; index < profile.samples.length; index += 1) {
    const delta = profile.timeDeltas[index] ?? 0;
    total += delta;
    const frame = nodes.get(profile.samples[index])?.callFrame;
    if (!frame) continue;
    const key = `${frame.functionName || "(anonymous)"} @ ${frame.url || "(native)"}`;
    self.set(key, (self.get(key) ?? 0) + delta);
  }
  console.log(`profile: ${(total / 1000).toFixed(0)} ms sampled`);
  for (const [key, micros] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 15)) {
    console.log(`profile: ${((micros / total) * 100).toFixed(1)}% ${(micros / 1000).toFixed(0)} ms ${key}`);
  }
}

async function waitForKind(page, kinds, what, timeoutMs) {
  return until(what, async () => {
    const state = await readState(page);
    if (!state) return null;
    if (kinds.includes(state.kind)) return state;
    if (state.kind === "login" && state.problem) throw new Error(`the page stopped at login: ${state.problem}`);
    if (["expired", "removed", "logged_out"].includes(state.kind)) throw new Error(`the session ended while waiting for ${what}: ${state.kind}`);
    return null;
  }, timeoutMs);
}

// Starts a native add-session process. It prints code= and join_url= first,
// then request and approved lines, and exits 0 once approved.
function startAddSession(laptopState, serverUrl, vault, tokenFile, keyFile, deviceId) {
  const child = spawn(clientBinary, ["add-session", "--state", laptopState, "--server", serverUrl,
    "--vault-id", vault, "--token-file", tokenFile, "--key-file", keyFile, "--device-id", deviceId],
    { stdio: ["ignore", "pipe", "pipe"] });
  const output = [];
  let resolveOffer;
  let rejectOffer;
  const offer = new Promise((resolve, reject) => { resolveOffer = resolve; rejectOffer = reject; });
  const fields = {};
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    output.push(line);
    const match = line.match(/^(code|join_url)=(.*)$/);
    if (match) {
      fields[match[1]] = match[2];
      if (fields.code && fields.join_url) resolveOffer({ code: fields.code, joinUrl: fields.join_url });
    }
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exited = new Promise((resolve) => {
    child.once("exit", (code) => {
      if (!(fields.code && fields.join_url)) rejectOffer(new Error(`add-session exited ${code} before the offer: ${stderr}`));
      resolve({ code, output: output.join("\n"), stderr });
    });
  });
  return { child, offer, exited, output };
}

// Opens a web session: starts a native add-session, loads the server-mode
// page with the given extra query, and starts the session in the page.
// `onLoaded` runs once the page is loaded and before the session starts.
async function openSession(page, pageOrigin, laptopSession, extraQuery = "", onLoaded = null) {
  const { code, joinUrl } = await laptopSession.offer;
  await page.goto(`${pageOrigin}/?mode=server${extraQuery}`);
  await until("the server-mode page", () => page.evaluate(() => Boolean(window.frostflakeServer)).catch(() => false), 60_000);
  if (onLoaded) await onLoaded();
  const startedAt = Date.now();
  await page.evaluate(({ joinUrl, code }) => { void window.frostflakeServer.start(joinUrl, code); }, { joinUrl, code });
  return startedAt;
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-web-server-large-"));
const state = join(workspace, "server");
const secrets = join(workspace, "secrets");
const laptop = join(workspace, "laptop");
const nativeState = join(workspace, "laptop-state");
const sessions = [];
let web;
let sync;
let browser;
let nativeMs = 0;
try {
  await mkdir(state, { mode: 0o700 });
  await mkdir(secrets, { mode: 0o700 });
  web = await serveDist();
  const pageOrigin = `http://localhost:${web.address().port}`;
  sync = new SyncServer(state, pageOrigin);
  const serverUrl = `http://${await sync.address()}`;
  const admin = (...args) => execFileSync(serverBinary, [state, ...args], { encoding: "utf8" });
  const parseLines = (text) => Object.fromEntries(text.trim().split("\n").filter((l) => l.includes("=")).map((l) => l.split(/=(.*)/s).slice(0, 2)));
  const claimed = parseLines(execFileSync(clientBinary,
    ["claim", "--state", nativeState, "--server", serverUrl, "--code", admin("setup-code").trim(), "--name", "laptop"],
    { encoding: "utf8" }));
  const vault = claimed.vault_id;
  const laptopToken = claimed.token;
  const tokenFile = join(nativeState, "token");
  const keyFile = join(nativeState, "key");

  // The synthetic vault on the laptop: N notes in 50 folders.
  let bytesOnDisk = 0;
  await mkdir(laptop, { recursive: true });
  for (let index = 0; index < noteCount; index += 1) {
    const folder = join(laptop, "Notes", String(index % 50));
    await mkdir(folder, { recursive: true });
    const body = Buffer.from(noteBody(index), "utf8");
    bytesOnDisk += body.length;
    await writeFile(join(folder, `Note ${index}.md`), body);
  }
  // A lazy attachment is present in the vault but must not be fetched during
  // the bootstrap; the timing run measures that path.
  const attachment = Buffer.from(Array.from({ length: 70_000 }, (_, index) => (index * 31) % 256));
  await mkdir(join(laptop, "Attachments"), { recursive: true });
  await writeFile(join(laptop, "Attachments", "large.bin"), attachment);
  bytesOnDisk += attachment.length;
  const lastNote = `Notes/${(noteCount - 1) % 50}/Note ${noteCount - 1}.md`;
  const firstNote = "Notes/0/Note 0.md";
  console.log(`generate: ${noteCount} notes plus one 70 KB attachment, ${MiB(bytesOnDisk)} MiB`);

  const upload = () => execFileSync(clientBinary, [laptop, "--state", nativeState, "--server", serverUrl,
    "--vault-id", vault, "--token-file", tokenFile, "--key-file", keyFile, "--device", "laptop",
    "--device-id", claimed.device_id],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const firstRound = upload();
  console.log(`upload: first round: ${firstRound.trim().split("\n").pop()}`);
  const secondRound = upload();
  console.log(`upload: second round: ${secondRound.trim().split("\n").pop()}`);

  // Baseline: a fresh native device (same server, same debug build) pulls the
  // whole vault, so the browser's start time can be compared with it.
  const freshSession = startAddSession(nativeState, serverUrl, vault, tokenFile, keyFile, claimed.device_id);
  sessions.push(freshSession);
  const freshOffer = await freshSession.offer;
  const freshState = join(workspace, "fresh.sync");
  const freshJoined = parseLines(execFileSync(clientBinary,
    ["join", freshOffer.joinUrl, freshOffer.code, "fresh", "--state", freshState],
    { encoding: "utf8" }));
  await freshSession.exited;
  await mkdir(join(workspace, "fresh"));
  const nativeStarted = Date.now();
  execFileSync(clientBinary, [join(workspace, "fresh"), "--state", freshState, "--server", serverUrl,
    "--vault-id", vault, "--token-file", join(freshState, "token"), "--key-file", join(freshState, "key"),
    "--device", "fresh", "--device-id", freshJoined.device_id],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  nativeMs = Date.now() - nativeStarted;
  console.log(`baseline: a fresh native device pulled the vault in ${nativeMs} ms`);

  // Refusal: a 1 MB budget is exceeded by the estimate, so no body is read.
  console.log("refusal: starting a session with a 1 MB budget");
  const refusalSession = startAddSession(nativeState, serverUrl, vault, tokenFile, keyFile, claimed.device_id);
  sessions.push(refusalSession);
  browser = await playwright.chromium.launch();
  const refusalContext = await browser.newContext();
  const requestPaths = [];
  refusalContext.on("request", (request) => {
    const url = new URL(request.url());
    if (`${url.protocol}//${url.host}` === serverUrl) requestPaths.push(url.pathname);
  });
  const refusalPage = await refusalContext.newPage();
  await openSession(refusalPage, pageOrigin, refusalSession, `&budget=${refusalBudget}`);
  const tooLarge = await waitForKind(refusalPage, ["too_large"], "the too-large refusal", 120_000);
  const bodyRequests = requestPaths.filter((path) => /\/changes$|\/blobs\//.test(path));
  assert.deepEqual(bodyRequests, [], `note bodies were requested before the refusal: ${bodyRequests.join(", ")}`);
  const stored = await refusalPage.evaluate(() => window.frostflakeServer.store.list()).catch(() => []);
  assert.equal(stored.length, 0, `the refused session stored ${stored.length} files`);
  console.log(`refusal: estimate ${JSON.stringify(tooLarge.estimate)}, peak ${tooLarge.peak} bytes, budget ${tooLarge.budget} bytes`);
  console.log(`refusal: ${requestPaths.length} requests to the sync server, none for note bodies`);
  await browser.close();
  browser = null;
  refusalSession.child.kill();

  // Measured bootstrap, with the default budget.
  console.log("bootstrap: starting a session with the default budget");
  const measuredSession = startAddSession(nativeState, serverUrl, vault, tokenFile, keyFile, claimed.device_id);
  sessions.push(measuredSession);
  browser = await playwright.chromium.launch();
  const context = await browser.newContext();
  const requestTimes = new Map();
  const requestStats = new Map();
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (request.url().startsWith(serverUrl)) requestTimes.set(request, { path: url.pathname, started: Date.now() });
  });
  context.on("requestfinished", async (request) => {
    const entry = requestTimes.get(request);
    if (!entry) return;
    requestTimes.delete(request);
    const elapsed = Date.now() - entry.started;
    const key = entry.path.replace(/\/[0-9a-f]{32,}$/i, "/:id").replace(/\?.*$/, "");
    const stat = requestStats.get(key) ?? { count: 0, ms: 0, max: 0 };
    stat.count += 1; stat.ms += elapsed; stat.max = Math.max(stat.max, elapsed);
    requestStats.set(key, stat);
  });
  const page = await context.newPage();
  let baseline = 0;
  let workerProfiles = null;
  const trace = await startTrace(browser);
  const profiler = await startProfile(page);
  const startedAt = await openSession(page, pageOrigin, measuredSession, "", async () => {
    baseline = await browserTreeRss(browser);
    workerProfiles = await startWorkerProfiles(browser);
  });
  const sampler = startSampler(browser);
  await waitForKind(page, ["ready"], "the ready state", 600_000);
  await stopTrace(trace);
  await stopProfile(profiler);
  await workerProfiles?.stop();
  const readyMs = Date.now() - startedAt;
  await until("the search index", () => page.evaluate(() => window.frostflakeServer.state().searchReady === true).catch(() => false), 600_000);
  const searchReadyMs = Date.now() - startedAt;
  sampler.stopped = true;
  await sampler.done;
  const peak = sampler.peak;
  const heap = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? null);

  // Search finds the marker in the last note, first.
  const hitPaths = await page.evaluate(async (query) => {
    const result = await window.frostflakeServer.search(query);
    return result.hits.map((hit) => hit.path);
  }, `zebrafinch${noteCount - 1}`);
  assert.ok(hitPaths.length > 0, "the search found no hits for the marker");
  assert.equal(hitPaths[0], lastNote, `the first hit is ${hitPaths[0]}, expected ${lastNote}`);

  // Exact bytes of two notes, compared as Buffers.
  for (const path of [firstNote, lastNote]) {
    const bytes = await page.evaluate(async (path) => {
      const stored = await window.frostflakeServer.store.readBytes(path);
      return stored === null ? null : Array.from(stored);
    }, path);
    assert.ok(bytes !== null, `the browser has no ${path}`);
    const expected = await readFile(join(laptop, path));
    assert.ok(Buffer.from(bytes).equals(expected), `${path}: the browser's bytes differ from the laptop's`);
  }

  // Logout navigates to the signed-out page, which can destroy the page's
  // context before an awaited evaluate returns; wait for the URL instead.
  await Promise.all([
    page.waitForURL(/signed-out\.html$/, { timeout: 15_000 }),
    page.evaluate(() => { void window.frostflakeServer.logout(true); })
      .catch((error) => { if (!/Execution context was destroyed/.test(error.message)) throw error; }),
  ]);
  if (process.env.PKM_PROFILE) {
    for (const [path, stat] of [...requestStats].sort((a, b) => b[1].ms - a[1].ms).slice(0, 12)) {
      console.log(`request: ${stat.count}x ${path} total ${stat.ms} ms avg ${(stat.ms / stat.count).toFixed(1)} ms max ${stat.max} ms`);
    }
  }
  console.log(`Web server large vault: ${noteCount} notes, ${MiB(bytesOnDisk)} MiB on disk, native baseline ${nativeMs} ms, ready in ${readyMs} ms, ` +
    `search ready in ${searchReadyMs} ms, peak browser RSS ${MiB(peak)} MiB (+${MiB(peak - baseline)} over baseline), ` +
    `JS heap ${heap === null ? "n/a" : `${MiB(heap)} MiB`}, refused at budget 1 MB before downloading bodies.`);
} finally {
  await browser?.close();
  for (const session of sessions) session.child.kill();
  sync?.stop();
  web?.close();
  await rm(workspace, { recursive: true, force: true });
}
