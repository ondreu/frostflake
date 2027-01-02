#!/usr/bin/env node
// Every screen of a session through the user's own server, as a person meets
// it: the start, a wrong code, the wait, files on their way, a notebook that is
// too large, the session with its warnings, a server out of reach, staying
// longer, the question at the end, and each end. Desktop and phone, light and
// dark. A picture never holds a link or a code.
//   node scripts/web_server_look_probe.mjs target/debug [--shots DIR] [--dist DIR] [--before] [--only start,wait]
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { shots: { type: "string" }, dist: { type: "string" },
  /** Some of the parts, with commas between them. */ only: { type: "string" },
  /** Only pictures, of a build from before these screens were drawn. */ before: { type: "boolean", default: false } } });
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const bin = resolve(positionals[0] ?? "target/debug");
const dist = resolve(values.dist ?? fileURLToPath(new URL("../apps/web/dist", import.meta.url)));
const serverBinary = join(bin, "pkm-sync-server");
const clientBinary = join(bin, "pkm-sync-client");
if (values.shots) await mkdir(values.shots, { recursive: true });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** The session origin: no-store everywhere, Clear-Site-Data on the signed-out page. */
function serveDist(log) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml" };
  const server = createHttpServer(async (request, response) => {
    const pathname = new URL(request.url, "http://localhost").pathname;
    const path = join(dist, pathname.replace(/\/$/, "/index.html"));
    if (!path.startsWith(dist) || !(await readFile(path).catch(() => null))) {
      response.writeHead(404, { "cache-control": "no-store" }).end();
      return;
    }
    const headers = { "content-type": types[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" };
    if (pathname === "/signed-out.html") headers["clear-site-data"] = "\"cache\", \"cookies\", \"storage\"";
    log.push({ pathname, headers });
    response.writeHead(200, headers);
    createReadStream(path).pipe(response);
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

/** The sync server; `restart()` brings it back on the same address. */
class SyncServer {
  constructor(state, origin) {
    this.state = state;
    this.origin = origin;
  }
  async start(address = "127.0.0.1:0") {
    this.process = spawn(serverBinary, [this.state, "serve", address, "--allowed-origin", this.origin], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    const lines = createInterface({ input: this.process.stderr });
    for await (const line of lines) {
      const match = line.match(/listening on (\S+)$/);
      if (match) {
        this.address = match[1];
        return this.address;
      }
    }
    throw new Error("the sync server did not start");
  }
  async stop() {
    if (!this.process || this.process.exitCode !== null) return;
    const exited = new Promise((done) => this.process.once("exit", done));
    this.process.kill("SIGTERM");
    await exited;
  }
}

async function until(what, check, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  let last;
  for (;;) {
    last = await check();
    if (last) return last;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

async function writePrivate(path, text) {
  await writeFile(path, text, { mode: 0o600 });
  await chmod(path, 0o600);
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-web-server-look-"));
const served = [];
const web = await serveDist(served);
const origin = `http://localhost:${web.address().port}`;
const state = join(workspace, "server");
await mkdir(state, { mode: 0o700 });
const admin = (...args) => execFileSync(serverBinary, [state, ...args], { encoding: "utf8" });
const sync = new SyncServer(state, origin);
await sync.start();
const serverUrl = `http://${sync.address}`;
const parseLines = (text) => Object.fromEntries(text.trim().split("\n").filter((l) => l.includes("=")).map((l) => l.split(/=(.*)/s).slice(0, 2)));
const laptopState = join(workspace, "laptop.sync");
const claimed = parseLines(execFileSync(clientBinary,
  ["claim", "--state", laptopState, "--server", serverUrl, "--code", admin("setup-code").trim(), "--name", "laptop"],
  { encoding: "utf8" }));
const vault = claimed.vault_id;
const tokenFile = join(laptopState, "token");
const keyFile = join(laptopState, "key");
const laptop = join(workspace, "laptop");
const common = ["--server", serverUrl, "--vault-id", vault, "--token-file", tokenFile, "--key-file", keyFile, "--device-id", claimed.device_id];
const laptopSync = () => execFileSync(clientBinary, [laptop, "--state", laptopState, ...common, "--device", "laptop"],
  { encoding: "utf8" });


await mkdir(join(laptop, "Trips"), { recursive: true });
const WEEKEND = "# Weekend at the lake\n\nTwo days by the water.\n";
await writeFile(join(laptop, "Weekend at the lake.md"), WEEKEND);
for (const name of ["Packing", "Food", "Trains", "Boats"]) await writeFile(join(laptop, "Trips", `${name}.md`), `# ${name}\n\nSee [[Weekend at the lake]].\n`);
laptopSync();

const browser = await playwright.chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: values.shots ? 2 : 1 });
await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
const hosts = [];
const problems = [];

/** Starts an approval on the laptop; resolves with the code and link it printed. */
async function approveSession({ lease = null } = {}) {
  const args = ["add-session", "--state", laptopState, ...common];
  if (lease !== null) args.push("--lease-seconds", String(lease));
  const host = spawn(clientBinary, args, { stdio: ["ignore", "pipe", "pipe"] });
  hosts.push(host);
  let out = "";
  let err = "";
  host.stdout.on("data", (chunk) => { out += chunk; });
  host.stderr.on("data", (chunk) => { err += chunk; });
  const fields = await until("the pairing code", () => {
    const code = out.match(/^code=(\S+)$/m)?.[1];
    const url = out.match(/^join_url=(\S+)$/m)?.[1];
    return code && url ? { code, url } : null;
  }, 20_000);
  return { code: fields.code, url: fields.url, host, out: () => out, err: () => err };
}


const SIZES = [["desktop", { width: 1440, height: 900 }], ["phone", { width: 412, height: 915 }]];
/** The screen on both sizes in both themes. Checks its room and its buttons, and takes its pictures. */
async function look(page, name) {
  for (const [size, viewport] of SIZES) for (const theme of ["light", "dark"]) {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await sleep(values.shots ? 500 : 150);
    if (values.shots) await page.screenshot({ path: join(values.shots, `server-${name}-${size}-${theme}.png`) });
    if (values.before) continue;
    const found = await page.evaluate((phone) => {
      const area = document.querySelector("dialog[open]") ?? document;
      const mine = area === document ? ".private-start, .private-bar, .private-words" : "*";
      const seen = [...area.querySelectorAll("button, input")].filter((one) => one.getClientRects().length && one.closest(mine));
      return {
        wide: document.documentElement.scrollWidth - innerWidth,
        small: seen.map((one) => [one.innerText || one.name, one.getBoundingClientRect()]).filter(([, box]) => box.height < (phone ? 44 : 32)).map(([text, box]) => `${text} ${box.height}`),
        cut: seen.map((one) => [one.innerText || one.name, one.getBoundingClientRect()]).filter(([, box]) => box.left < 0 || box.right > innerWidth + .5).map(([text]) => text),
        words: area === document ? [...document.querySelectorAll(document.querySelector(".private-start, .private-bar") ? mine : "main")].map((one) => one.innerText).join(" ") : area.innerText,
        kind: [...document.querySelectorAll("#root *")].some((one) => one.childElementCount === 0 && one.textContent === "Local vault"),
      };
    }, size === "phone");
    const where = `${name}, ${size}, ${theme}`;
    if (found.wide > 0) problems.push(`${where}: ${found.wide}px wider than the window`);
    for (const one of found.small) problems.push(`${where}: too small to tap: ${one}`);
    for (const one of found.cut) problems.push(`${where}: cut off: ${one}`);
    const techy = found.words.match(/wrong_code|transport:|HTTP \d+|no-trace|\bvault\b|undefined|\[object/i);
    if (found.kind) problems.push(`${where}: calls the notes of the server a local vault`);
    if (techy) problems.push(`${where}: says "${techy[0]}"`);
  }
  await page.setViewportSize(SIZES[0][1]);
  console.log(`ok   ${name}`);
}
const kind = (page) => page.evaluate(() => window.frostflakeServer.state().kind);
const reach = (page, wanted) => until(`the state ${wanted}`, async () => await kind(page) === wanted, 60_000);
/** Fills in the link and the code; no picture is taken while they show. */
async function enter(page, { url, code }, button) {
  const form = values.before ? page : page.locator("form:has(input[name=address])");
  await form.locator("input[name=address]").fill(url);
  await form.locator("input[name=code]").fill(code.replace(/\s/g, ""));
  await form.getByRole("button", { name: button }).click();
}
async function login(query = "") {
  const page = await context.newPage();
  page.on("pageerror", (error) => problems.push(`page error: ${error}`));
  await page.goto(`${origin}/?mode=server&fast=1${query}`);
  await until("the session page", () => page.evaluate(() => Boolean(window.frostflakeServer)));
  return page;
}
async function open({ lease = null, query = "" } = {}) {
  const page = await login(query);
  await enter(page, await approveSession({ lease }), "Start a session");
  await reach(page, "ready");
  await page.getByText("Weekend at the lake").first().waitFor();
  return page;
}
const SYNC_API = `${serverUrl}/v1/vaults/**`;
const failPushes = (route) => /^(POST|PUT)$/.test(route.request().method()) && /\/(versions|blobs)/.test(route.request().url()) ? route.abort() : route.continue();
const edit = (page, text) => page.evaluate(async (text) => {
  const { store } = window.frostflakeServer;
  const old = await store.readBytes("Weekend at the lake.md");
  const revision = [...new Uint8Array(await crypto.subtle.digest("SHA-256", old))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  await store.writeIf("Weekend at the lake.md", new Uint8Array([...old, ...new TextEncoder().encode(text)]), revision);
}, text);
const ring = (page) => page.evaluate(() => {
  const style = getComputedStyle(document.activeElement);
  return { on: document.activeElement.name || document.activeElement.innerText, ring: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0 || style.boxShadow !== "none"
    // A field shows the focus with its border.
    || style.borderTopStyle !== "none" && parseFloat(style.borderTopWidth) > 0 && !/, 0\)$|transparent/.test(style.borderTopColor) };
});
const removeDevice = (id) => execFileSync(clientBinary, ["remove-device", "--server", serverUrl, "--vault-id", vault, "--token-file", tokenFile, "--device", id]);

const parts = {
  async start() {
    const page = await login();
    await look(page, "start");
    if (!values.before) {
      const seen = [];
      for (let step = 0; step < 2; step += 1) { await page.keyboard.press("Tab"); seen.push(await ring(page)); }
      assert.deepEqual(seen.map(({ on }) => on), ["address", "code"]);
      assert.ok(seen.every((one) => one.ring), "a field shows where the keyboard is");
    }
    // An address nobody answers at, and then a wrong code.
    await enter(page, { url: "http://127.0.0.1:9/v1/pairing/none", code: "123456" }, "Start a session");
    await until("the problem", () => page.evaluate(() => window.frostflakeServer.state().problem), 60_000);
    if (!values.before) assert.match(await page.getByTestId("server-problem").innerText(), /This link is not complete|Your server cannot be reached/);
    const offer = await approveSession();
    const wrong = offer.code.replace(/\s/g, "").replace(/\d$/, (digit) => String((Number(digit) + 1) % 10));
    await enter(page, { url: offer.url, code: wrong }, "Start a session");
    await until("the refusal", async () => await kind(page) === "login" && page.evaluate(() => /code/i.test(window.frostflakeServer.state().problem ?? "")), 60_000);
    if (!values.before) assert.match(await page.getByTestId("server-problem").innerText(), /This code is wrong or has expired/);
    await page.locator("input[name=address]").fill("");
    await page.locator("input[name=code]").fill("");
    await look(page, "wrong-code");
    await page.close();
    // The app's own address: the same page, with the way back.
    const shared = await login("&shared=1");
    await look(shared, "start-shared");
    await shared.close();
  },
  async wait() {
    const page = await login();
    let hold = true;
    const held = [];
    const slow = (route) => { if (hold) held.push(route); else void route.continue(); };
    await context.route(`${serverUrl}/**`, slow);
    await enter(page, await approveSession(), "Start a session");
    await reach(page, "pairing");
    await look(page, "waiting");
    hold = false;
    await context.unroute(`${serverUrl}/**`, slow);
    // The files come only later: the wait for the size, then for the files.
    let blobs = true;
    const later = [];
    const noFiles = (route) => { if (blobs) later.push(route); else void route.continue(); };
    await context.route(SYNC_API, noFiles);
    for (const route of held) await route.continue().catch(() => {});
    await until("the opening", async () => ["estimating", "bootstrapping"].includes(await kind(page)), 60_000);
    await look(page, "opening");
    blobs = false;
    await context.unroute(SYNC_API, noFiles);
    for (const route of later) await route.continue().catch(() => {});
    await reach(page, "ready");
    await page.close();
    const small = await login("&budget=1");
    await enter(small, await approveSession(), "Start a session");
    await reach(small, "too_large");
    await look(small, "too-large");
    await small.close();
  },
  async session() {
    const page = await open();
    await page.getByText("Weekend at the lake").first().click();
    await look(page, "running");
    if (!values.before) {
      await page.getByTestId("server-logout").click();
      await page.getByTestId("server-logout-confirm").waitFor();
      await look(page, "end-question");
      await page.keyboard.press("Escape");
      await until("the question gone", async () => await page.locator("dialog[open]").count() === 0);
    }
    await sync.stop();
    await edit(page, "Swim before breakfast.\n");
    await until("the lost server", () => page.evaluate(() => window.frostflakeServer.state().connection === "disconnected"));
    await look(page, "not-connected");
    await page.getByTestId("server-logout").click();
    await page.getByTestId("server-logout-confirm").waitFor();
    await look(page, "end-question-unsaved");
    if (!values.before) await page.getByRole("button", { name: "Copy the changes" }).click();
    await page.getByRole("button", { name: "Keep working" }).click();
    assert.equal(await kind(page), "ready", "Keep working keeps the session");
    await sync.start(sync.address);
    // The app also tries by itself, about a second after the server is back: then the button is gone, and only then may the press miss.
    await page.getByRole("button", { name: values.before ? "Retry now" : "Try again" }).click({ timeout: 5_000 }).catch(async (error) => {
      if (await page.evaluate(() => window.frostflakeServer.state().connection) !== "online") throw error;
    });
    await until("everything sent", () => page.evaluate(() => window.frostflakeServer.pending().length === 0), 30_000);
    await page.evaluate(() => window.frostflakeServer.logout(false)).catch(() => {});
    await page.waitForURL(/signed-out\.html$/);
    await look(page, "signed-out");
    await page.close();
  },
  async longer() {
    const early = await open({ lease: 700 });
    await look(early, "last-15-minutes");
    await early.close();
    const page = await open({ lease: 200 });
    await look(page, "last-5-minutes");
    if (!values.before) {
      await page.getByTestId("server-warning").getByRole("button", { name: "Stay longer" }).click();
      await look(page, "stay-longer");
      const old = await page.evaluate(() => window.frostflakeServer.grant().device_id);
      await enter(page, await approveSession(), "Stay longer");
      await until("the longer session", () => page.evaluate((old) => window.frostflakeServer.state().kind === "ready" && window.frostflakeServer.grant().device_id !== old, old), 60_000);
      await until("the question gone", async () => await page.locator("dialog[open]").count() === 0);
      assert.equal(await page.getByTestId("server-warning").count(), 0, "a longer session warns no more");
      assert.match(await page.getByTestId("server-countdown").innerText(), /\d h/);
    }
    await page.close({ runBeforeUnload: false });
  },
  async over() {
    const page = await open({ lease: 12 });
    await reach(page, "expired");
    await look(page, "time-ran-out");
    await page.close();
    const removed = await open();
    removeDevice(await removed.evaluate(() => window.frostflakeServer.grant().device_id));
    await reach(removed, "removed");
    await look(removed, "ended-elsewhere");
    await removed.close();
    const shared = await open({ query: "&shared=1" });
    await shared.evaluate(() => window.frostflakeServer.logout(true));
    await reach(shared, "logged_out");
    await look(shared, "ended-shared");
    await shared.close();
  },
  async held() {
    await context.route(SYNC_API, failPushes);
    const page = await open({ lease: 15 });
    await edit(page, "Back on Sunday.\n");
    await reach(page, "expired");
    await look(page, "time-ran-out-unsaved");
    if (!values.before) {
      await page.getByRole("button", { name: "Start again" }).click();
      await look(page, "start-again");
      await context.unroute(SYNC_API, failPushes);
      await enter(page, await approveSession(), "Start again and send them");
      await reach(page, "ready");
      await until("the held change sent", () => page.evaluate(() => window.frostflakeServer.pending().length === 0), 30_000);
      laptopSync();
      assert.match(await readFile(join(laptop, "Weekend at the lake.md"), "utf8"), /Back on Sunday\.\n$/, "the held change reached the laptop");
    }
    await page.close();
  },
};

let failed = true;
try {
  // One after another: the server lets one device in at a time.
  for (const [name, part] of Object.entries(parts)) if (!values.only || values.only.split(",").includes(name)) { await part(); console.log(`     ${name} done`); }
  assert.deepEqual(problems, []);
  failed = false;
  console.log("Server session screens passed.");
} finally {
  if (failed) console.log(problems.join("\n"));
  await browser.close();
  for (const host of hosts) if (host.exitCode === null) host.kill();
  await sync.stop();
  web.close();
  await rm(workspace, { recursive: true, force: true });
}
