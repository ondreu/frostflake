#!/usr/bin/env node
// The user's own agent, talked to from two devices: a computer and a phone (two
// browser profiles) and a NAS without a window (`pkm-mcp agents`) share one
// vault through a real sync server. The agent is a small script called
// `claude`; no model is called. Connects it with the copied instruction, then:
// an answer that appears while it is written, a device that has to be allowed
// first, an agent that fails, is slow, is cut off, and is on a NAS that is off;
// a NAS that dies in the middle of an answer. Never two runs for one message.
//   node scripts/web_ai_outside_probe.mjs [target/debug] [--screenshots DIR]
// Needs a built apps/web/dist, pkm-mcp, pkm-sync-server and pkm-sync-client.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { delimiter, extname, join, resolve } from "node:path";
import { openPhoneSettings, openScreen } from "./web_phone.mjs";

const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(new URL("../", import.meta.url).pathname);
const args = process.argv.slice(2);
const shotsAt = args.indexOf("--screenshots");
const shots = shotsAt < 0 ? null : args.splice(shotsAt, 2)[1];
const bins = resolve(args[0] ?? "target/debug");
const dist = join(root, "apps/web/dist");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml" };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(what, check, timeout = 40_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}
const web = await new Promise((done) => {
  const server = createServer(async (request, response) => {
    const path = join(dist, new URL(request.url, "http://x").pathname.replace(/\/$/, "/index.html"));
    const body = path.startsWith(`${dist}/`) ? await readFile(path).catch(() => null) : null;
    response.writeHead(body ? 200 : 404, { "content-type": types[extname(path)] ?? "application/octet-stream" }).end(body);
  });
  server.listen(0, "127.0.0.1", () => done(server));
});

const work = await mkdtemp(join(tmpdir(), "pkm-ai-outside-"));
const at = (...parts) => join(work, ...parts);
if (shots) await mkdir(shots, { recursive: true });
for (const folder of ["server", "nas", "home", "bin", "data"]) await mkdir(at(folder), { mode: 0o700, recursive: true });

// The agent. What it is told decides how it behaves; every start is written down.
await writeFile(at("bin", "claude"), `#!${process.execPath}
const { appendFileSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(at("starts.log"))}, JSON.stringify({ args, cwd: process.cwd() }) + "\\n");
if (args[0] === "mcp") process.exit(args[1] === "remove" ? 1 : 0);
// The earlier messages of the chat come along after the job.
const job = /The job:\\n(.*)/.exec(readFileSync(0, "utf8"))[1];
appendFileSync(${JSON.stringify(at("jobs.log"))}, JSON.stringify({ pid: process.pid, job }) + "\\n");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const say = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
const word = (text) => say({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
(async () => {
  if (/Please fail/.test(job)) { process.stderr.write("made-up-secret-in-an-error\\n"); process.exit(1); }
  say({ type: "stream_event", event: { type: "message_start" } });
  const answer = /Take your time/.test(job) ? "I am still looking at your notes" : "The pump needs a **new filter** before Friday";
  for (const part of answer.split(/(?= )/)) { word(part); await sleep(250); }
  await sleep(/Take your time/.test(job) ? 60000 : 3500);
  say({ type: "result", subtype: "success", is_error: false, result: answer + "." });
})();
`);
await chmod(at("bin", "claude"), 0o755);
const env = { PATH: [at("bin"), bins, "/usr/bin", "/bin"].join(delimiter), HOME: at("home"), XDG_DATA_HOME: at("data"), PKM_SEARCH: "bm25" };
const lines = async (file) => (await readFile(at(file), "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
const runs = async (word) => (await lines("jobs.log")).filter((item) => item.job === word).length;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const origin = `http://localhost:${web.address().port}`;
const setup = spawnSync(join(bins, "pkm-sync-server"), [at("server"), "setup-code"], { encoding: "utf8" });
assert.equal(setup.status, 0, "setup-code failed");
const syncServer = spawn(join(bins, "pkm-sync-server"), [at("server"), "serve", "127.0.0.1:0", "--allowed-origin", origin], { stdio: ["ignore", "ignore", "pipe"] });
const opened = [], errors = [];
let nas = null, nasSaid = "";
try {
  let serverUrl;
  for await (const line of createInterface({ input: syncServer.stderr })) { const match = /listening on (\S+)$/.exec(line); if (match) { serverUrl = `http://${match[1]}`; break; } }
  syncServer.stderr.resume();
  const device = async (name, options) => {
    const context = await playwright.chromium.launchPersistentContext(at(name), { deviceScaleFactor: shots ? 2 : 1, ...options });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    opened.push(context);
    context.setDefaultTimeout(15_000);
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(`${name}: ${error.message}`));
    await page.goto(`${origin}/?store=opfs`);
    await page.waitForFunction(() => Boolean(window.pkmSpike));
    return page;
  };
  const shot = (page, name) => shots ? page.screenshot({ path: join(shots, `${name}.png`) }) : null;
  /** The same screen in the other theme, too. */
  const both = async (page, name) => {
    if (!shots) return;
    for (const colorScheme of ["light", "dark"]) { await page.emulateMedia({ colorScheme }); await page.waitForTimeout(150); await shot(page, `${name}-${colorScheme}`); }
  };
  const settings = async (page, phone) => {
    if (phone) await openPhoneSettings(page);
    else await page.getByRole("button", { name: "Settings", exact: true }).first().click();
    return page.getByRole(phone ? "dialog" : "region", { name: "Settings", exact: true });
  };
  const section = (box, name) => box.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name, exact: true }).click();

  // ----- the vault on three devices -----
  const laptop = await device("laptop", { viewport: { width: 1280, height: 900 } });
  let box = await settings(laptop);
  await section(box, "Sync");
  await box.getByRole("button", { name: "Self-hosted", exact: true }).click();
  await box.getByRole("button", { name: "Set up sync on this device" }).click();
  await box.getByRole("textbox", { name: "Server address", exact: true }).fill(serverUrl);
  await box.getByLabel("Setup code").fill(setup.stdout.trim());
  await box.getByLabel("Name this device").fill("Laptop");
  await box.getByRole("button", { name: "Set up", exact: true }).click();
  const download = laptop.waitForEvent("download");
  await box.getByRole("button", { name: /Save to a file and finish/ }).click();
  await download;
  const offer = async () => {
    const add = box.getByRole("button", { name: "Add a device", exact: true });
    await add.or(box.locator(".server-join-link")).first().waitFor();
    if (await add.count()) await add.click();
    return { link: await box.locator(".server-join-link").textContent(), code: (await box.locator(".pairing-code").textContent()).replace(/\s/g, "") };
  };
  const forPhone = await offer();
  const phone = await device("phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const phoneBox = await settings(phone, true);
  await section(phoneBox, "Sync");
  await phoneBox.getByRole("button", { name: "Self-hosted", exact: true }).click();
  await phoneBox.getByRole("button", { name: "Join a synced notebook" }).click();
  await phoneBox.getByLabel("Join link or server address").fill(forPhone.link);
  await phoneBox.getByLabel("Pairing code").fill(forPhone.code);
  await phoneBox.getByLabel("Name this device").fill("Phone");
  await phoneBox.getByRole("button", { name: "Join", exact: true }).click();
  await laptop.getByRole("button", { name: "Add Phone" }).click({ timeout: 60_000 });
  await phone.waitForFunction(() => window.pkmSpike.sync?.current()?.state === "idle", null, { timeout: 60_000 });
  await section(box, "About");
  await section(box, "Sync");
  await box.getByRole("button", { name: "Self-hosted", exact: true }).or(box.getByRole("button", { name: "Add a device", exact: true })).first().click();
  const forNas = await offer();
  const joining = spawn(join(bins, "pkm-sync-client"), ["join", forNas.link, forNas.code, "NAS", "--state", at("nas.sync")], { stdio: ["ignore", "pipe", "inherit"] });
  let joined = "";
  joining.stdout.setEncoding("utf8").on("data", (chunk) => { joined += chunk; });
  await laptop.getByRole("button", { name: "Add NAS" }).click({ timeout: 60_000 });
  await until("the NAS to join", () => joining.exitCode !== null);
  const field = (name) => new RegExp(`^${name}=(.*)$`, "m").exec(joined)?.[1];
  await writeFile(at("nas-sync.json"), JSON.stringify({ server: serverUrl, vault_id: field("vault_id"), device: "NAS", device_id: field("device_id"),
    token_file: "nas.sync/token", key_file: "nas.sync/key", state: "nas.sync" }), { mode: 0o600 });
  const start = async () => {
    nas = spawn(join(bins, "pkm-mcp"), ["agents", at("nas"), "--sync", at("nas-sync.json")], { env, stdio: ["ignore", "ignore", "pipe"] });
    nas.stderr.setEncoding("utf8").on("data", (chunk) => { nasSaid += chunk; });
    await sleep(300);
    assert.equal(nas.exitCode, null, `the NAS did not start: ${nasSaid}`);
  };
  const stop = async (signal) => { nas.kill(signal); await until("the NAS to stop", () => nas.exitCode !== null || nas.signalCode !== null); };
  await start();
  console.log("a computer, a phone and a NAS share one vault");

  // ----- connecting: pick it, copy one instruction, and it is there -----
  await section(box, "AI");
  await box.getByText("No agent is connected yet").waitFor();
  await both(laptop, "desktop-1-settings-none");
  await box.locator(".ai-connected").getByRole("button", { name: "Connect your agent" }).click();
  const form = box.locator(".ai-connect");
  await form.getByRole("button", { name: "Claude Code" }).waitFor();
  await form.getByText("Show the instruction").click();
  await both(laptop, "desktop-2-connect");
  await form.getByRole("button", { name: "Copy the instruction" }).click();
  await form.getByText(/It shows up here as soon as it is connected/).waitFor();
  const copied = await laptop.evaluate(() => navigator.clipboard.readText());
  const command = copied.split("\n").find((line) => line.startsWith("pkm-mcp connect"));
  assert.ok(command && !/sudo/.test(copied), copied);
  // As the agent does it: the command from the text, with the folder in its place.
  const said = execFileSync("sh", ["-c", `${command.replace("VAULT_FOLDER", at("nas"))} --place NAS`], { env, encoding: "utf8", cwd: at("home") });
  await form.getByText("Claude Code, NAS is connected.").waitFor({ timeout: 40_000 });
  await both(laptop, "desktop-3-connected");
  assert.ok((await lines("starts.log")).some((item) => item.args.join(" ").startsWith("mcp add")), said);
  console.log("the copied instruction connected the agent, and it appeared by itself");

  // ----- an answer appears as it is written -----
  await form.getByRole("button", { name: "Write to it" }).click();
  const say = async (page, words) => {
    await page.getByRole("textbox", { name: "Message" }).fill(words);
    await page.getByRole("button", { name: "Send message" }).click();
  };
  const log = (page) => page.getByRole("log", { name: "Messages" });
  await laptop.getByRole("heading", { name: "What should Claude Code do?" }).waitFor();
  await both(laptop, "desktop-4-new-chat");
  await say(laptop, "Look at the pump");
  await log(laptop).getByText(/Waiting for Claude Code, NAS/).waitFor();
  await log(laptop).locator(".ai-live").getByText(/new filter/).waitFor();
  assert.equal(await runs("Look at the pump"), 1);
  await both(laptop, "desktop-5-writing");
  await log(laptop).getByText("before Friday.").waitFor();
  assert.equal(await log(laptop).locator(".ai-live").count(), 0, "the finished answer takes the place of what was being written");
  await both(laptop, "desktop-6-answered");
  console.log("the answer appeared while it was written, and once at the end");

  // ----- the phone has to be allowed once -----
  await phoneBox.getByRole("button", { name: "Close settings" }).first().click().catch(() => {});
  await openScreen(phone, "AI");
  await phone.getByRole("button", { name: /^Who answers/ }).click();
  await both(phone, "phone-1-who");
  await phone.getByRole("menuitemradio", { name: /Claude Code, NAS/ }).or(phone.locator("[data-sheet-item=claude]")).first().click();
  await phone.getByText(/NAS does not know this device yet/).first().waitFor();
  await say(phone, "From my phone");
  const code = await log(phone).locator(".ai-hold strong").textContent();
  await both(phone, "phone-2-asks");
  const ask = laptop.getByRole("group", { name: "A device asks" });
  await ask.waitFor();
  assert.ok((await ask.innerText()).includes(code), "both devices show the same code");
  await both(laptop, "desktop-7-device-asks");
  await sleep(1500);
  assert.equal(await runs("From my phone"), 0, "nothing starts for a device nobody allowed");
  await ask.getByRole("button", { name: "Allow" }).click();
  await log(phone).getByText("before Friday.").waitFor();
  assert.equal(await runs("From my phone"), 1);
  await both(phone, "phone-3-answered");
  console.log("the phone's message waited until the computer allowed that phone, and was then answered");

  // ----- an agent that fails says why -----
  await say(phone, "Please fail");
  await log(phone).getByText(/did not finish this/).waitFor();
  await log(phone).getByText(/ended with an error/).waitFor();
  await both(phone, "phone-4-failed");

  // ----- slow, and cut off in the middle from another device -----
  await say(phone, "Take your time now");
  await log(phone).locator(".ai-live").getByText(/still looking/).waitFor();
  const slow = (await lines("jobs.log")).at(-1).pid;
  assert.ok(alive(slow));
  box = await settings(laptop);
  await section(box, "AI");
  if (await box.getByRole("button", { name: "Back to AI" }).count()) await box.getByRole("button", { name: "Back to AI" }).click();
  const row = box.locator('[data-agent="claude"]');
  await row.waitFor();
  assert.match(await row.innerText(), /Claude Code, NAS[\s\S]*Here (just now|\d+ min ago)[\s\S]*May read and change/);
  await box.locator(".ai-connected details summary").click();
  await both(laptop, "desktop-8-settings-list");
  await row.getByRole("switch", { name: /may use this vault/ }).click();
  await until("the running agent to end", () => !alive(slow));
  await phone.getByText(/Claude Code is cut off/).first().waitFor();
  assert.ok(await phone.getByRole("button", { name: "Send message" }).isDisabled(), "a cut off agent gets no message");
  await both(phone, "phone-5-cut-off");
  await both(laptop, "desktop-9-cut-off");
  // An MCP client that is cut off is refused plainly, on its next call.
  const client = async () => {
    const child = spawn(join(bins, "pkm-mcp"), [at("nas"), "--as", "claude"], { env, stdio: ["pipe", "pipe", "ignore"] });
    const answers = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "1" } } });
    await answers.next();
    send({ method: "notifications/initialized" });
    send({ id: 2, method: "tools/call", params: { name: "list_notes", arguments: {} } });
    const answer = (await answers.next()).value;
    child.kill();
    return answer;
  };
  assert.match(await client(), /agent_cut_off/);
  await row.getByRole("switch", { name: /may use this vault/ }).click();
  await until("the agent to be let in again", async () => !/agent_cut_off/.test(await client()));
  console.log("cutting it off ended its work at once and refused its MCP calls, until it was let in again");

  // ----- it does not start by itself -----
  await row.getByRole("switch", { name: /^Start Claude Code/ }).click();
  await phone.getByText(/Claude Code does not start by itself/).first().waitFor();
  await row.getByRole("switch", { name: /^Start Claude Code/ }).click();
  await phone.getByText(/Claude Code does not start by itself/).first().waitFor({ state: "detached" });

  // ----- the NAS is off -----
  await stop("SIGTERM");
  await phone.getByText(/Frostflake is closed on NAS/).first().waitFor();
  await say(phone, "While you sleep");
  await sleep(3000);
  assert.equal(await runs("While you sleep"), 0);
  await both(phone, "phone-6-waiting");
  await start();
  await log(phone).getByText("before Friday.").nth(1).waitFor();
  assert.equal(await runs("While you sleep"), 1, "a message that waited is answered once");
  console.log("a message to a NAS that was off waited and was answered once");

  // ----- the NAS dies in the middle of an answer -----
  await say(phone, "Take your time again");
  await log(phone).locator(".ai-live").getByText(/still looking/).waitFor();
  await stop("SIGKILL");
  await start();
  await log(phone).getByText(/did not finish this/).waitFor();
  await sleep(2500);
  assert.equal(await runs("Take your time again"), 1, "a restart does not start the same message again");
  await both(phone, "phone-7-restarted");
  console.log("a restart in the middle ended the message with a reason and did not run it twice");

  // ----- removed -----
  await row.getByRole("button", { name: "Remove", exact: true }).click();
  await row.getByRole("button", { name: "Remove", exact: true }).click();
  await box.getByText("No agent is connected yet").waitFor();
  await until("the removed agent to be refused", async () => /agent_removed/.test(await client()));
  await phone.getByText(/Claude Code|claude/).first().waitFor();
  await phone.getByText(/not connected to this vault any more/).first().waitFor();
  console.log("a removed agent is gone from the list and refused");

  // No program, folder or key of the NAS came into the vault or the log.
  const secrets = [(await readFile(at("nas.sync", "token"), "utf8")).trim(), (await readFile(at("nas.sync", "key"), "utf8")).trim(), at("bin"), at("home"), "made-up-secret-in-an-error"];
  for (const entry of await readdir(at("nas"), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const text = await readFile(join(entry.parentPath, entry.name), "utf8");
    for (const secret of secrets) assert.ok(!text.includes(secret), `${entry.name} holds what belongs only on the NAS`);
  }
  for (const secret of secrets.slice(0, 2)) assert.ok(!nasSaid.includes(secret), "a key is in the log");
  // A script in the page may use the device's key, and never take it out.
  const held = await phone.evaluate(async () => {
    const db = await new Promise((done, fail) => { const open = indexedDB.open("pkm-agent-device"); open.onsuccess = () => done(open.result); open.onerror = fail; });
    const stored = await new Promise((done) => { db.transaction("keys").objectStore("keys").get("device").onsuccess = (event) => done(event.target.result); });
    db.close();
    return Object.values(stored).filter((value) => value instanceof CryptoKey).map((key) => [key.type, key.extractable]);
  });
  assert.deepEqual(held, [["private", false]], "stored keys cannot be taken out");
  assert.deepEqual(errors, []);
  console.log("the user's own agent on another device passed");
} catch (error) {
  if (shots) for (const [index, context] of opened.entries()) for (const page of context.pages()) await page.screenshot({ path: join(shots, `FAIL-${index}.png`) }).catch(() => {});
  console.error("starts:", await lines("starts.log"), "jobs:", (await lines("jobs.log")).length, "files on the NAS:", await readdir(at("nas"), { recursive: true }));
  for (const name of await readdir(at("nas", ".frostflake", "agents")).catch(() => [])) console.error(name, await readFile(at("nas", ".frostflake", "agents", name), "utf8"));
  if (nasSaid) console.error(`the NAS said: ${nasSaid.slice(-1500)}`);
  throw error;
} finally {
  for (const context of opened) await context.close().catch(() => {});
  nas?.kill("SIGKILL");
  syncServer.kill("SIGTERM");
  web.closeAllConnections(); web.close();
  await rm(work, { recursive: true, force: true });
}
