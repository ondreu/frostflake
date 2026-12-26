#!/usr/bin/env node
// The AI on two devices: two browser profiles share one vault through a real
// sync server. What one sets up reaches the other (an agent, its memory, a
// skill, an outside agent's chat; provider, address and model), the other asks
// once before it uses the address, and the key never leaves the first one. The
// "model" is a made-up server here that writes down who called it.
//   node scripts/web_ai_devices.mjs [target/debug] [--screenshots DIR]
// Needs a built apps/web/dist and the pkm-sync-server binary.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { openPhoneSettings, openScreen } from "./web_phone.mjs";

const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(new URL("../", import.meta.url).pathname);
const args = process.argv.slice(2);
const shotsAt = args.indexOf("--screenshots");
const shots = shotsAt < 0 ? null : args.splice(shotsAt, 2)[1];
const bin = join(resolve(args[0] ?? "target/debug"), "pkm-sync-server");
const dist = join(root, "apps/web/dist");
const KEYS = { laptop: "made-up-laptop-key-1", phone: "made-up-phone-key-2" };
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml" };

async function until(what, check, timeout = 60_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}
const listen = (handler) => new Promise((done) => { const server = createServer(handler); server.listen(0, "127.0.0.1", () => done(server)); });
const web = await listen(async (request, response) => {
  const path = join(dist, new URL(request.url, "http://x").pathname.replace(/\/$/, "/index.html"));
  const body = path.startsWith(`${dist}/`) ? await readFile(path).catch(() => null) : null;
  response.writeHead(body ? 200 : 404, { "content-type": types[extname(path)] ?? "application/octet-stream" }).end(body);
});
/** Every request a made-up provider got: its key, model and text. */
const provider = async () => {
  const calls = [];
  const server = await listen(async (request, response) => {
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
    if (request.method === "OPTIONS") return response.writeHead(204, cors).end();
    let body = "";
    for await (const chunk of request) body += chunk;
    calls.push({ path: request.url, key: request.headers.authorization ?? "", model: body ? JSON.parse(body).model : "", body });
    if (request.url.endsWith("/models")) return response.writeHead(200, { ...cors, "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "shared-model" }] }));
    response.writeHead(200, { ...cors, "content-type": "text/event-stream" })
      .end(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hello from the made-up model." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  return { calls, server, url: `http://127.0.0.1:${server.address().port}/v1` };
};

const work = await mkdtemp(join(tmpdir(), "pkm-ai-devices-"));
const state = join(work, "server");
await mkdir(state, { mode: 0o700 });
if (shots) await mkdir(shots, { recursive: true });
const [first, second] = [await provider(), await provider()];
const origin = `http://localhost:${web.address().port}`;
const setup = spawnSync(bin, [state, "setup-code"], { encoding: "utf8" });
assert.equal(setup.status, 0, "setup-code failed");
const syncServer = spawn(bin, [state, "serve", "127.0.0.1:0", "--allowed-origin", origin], { stdio: ["ignore", "ignore", "pipe"] });
const opened = [];
const errors = [];
try {
  let serverUrl;
  for await (const line of createInterface({ input: syncServer.stderr })) { const match = /listening on (\S+)$/.exec(line); if (match) { serverUrl = `http://${match[1]}`; break; } }
  syncServer.stderr.resume();

  const device = async (name, options) => {
    const context = await playwright.chromium.launchPersistentContext(join(work, name), { deviceScaleFactor: shots ? 2 : 1, ...options });
    opened.push(context);
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(`${name}: ${error.message}`));
    await page.goto(`${origin}/?store=opfs`);
    await page.waitForFunction(() => Boolean(window.pkmSpike));
    return page;
  };
  const shot = (page, name) => shots ? page.screenshot({ path: join(shots, `${name}.png`) }) : null;
  const settings = async (page, phone) => {
    if (phone) { await openPhoneSettings(page); }
    else await page.getByRole("button", { name: "Settings", exact: true }).first().click();
    return page.getByRole(phone ? "dialog" : "region", { name: "Settings", exact: true });
  };
  const section = async (root, name) => root.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name, exact: true }).click();
  const put = (page, path, text) => page.evaluate(async ([path, text]) => { await window.pkmSpike.host.aiFiles.write(path, text, null); }, [path, text]);
  const text = (page, path) => page.evaluate(async (path) => (await window.pkmSpike.host.aiFiles.read([path]))[0]?.text ?? null, path);
  const reaches = (page, path, want) => until(`${path} on the other device`, async () => { const now = await text(page, path); return typeof want === "string" ? now === want : now !== null && want(now); });
  const everything = (page) => page.evaluate(async () => {
    const { store } = window.pkmSpike;
    const files = {};
    for (const { path } of await store.files()) files[path] = new TextDecoder().decode(await store.readBytes(path));
    return JSON.stringify({ files, local: { ...localStorage } });
  });

  // The laptop starts the vault's sync, the phone joins with its link.
  const laptop = await device("laptop", { viewport: { width: 1280, height: 860 } });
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
  await box.getByRole("button", { name: "Add a device", exact: true }).click();
  const link = await box.locator(".server-join-link").textContent();
  const code = (await box.locator(".pairing-code").textContent()).replace(/\s/g, "");

  const phone = await device("phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: "dark" });
  box = await settings(phone, true);
  await section(box, "Sync");
  await box.getByRole("button", { name: "Self-hosted", exact: true }).click();
  await box.getByRole("button", { name: "Join a synced notebook" }).click();
  await box.getByLabel("Join link or server address").fill(link);
  await box.getByLabel("Pairing code").fill(code);
  await box.getByLabel("Name this device").fill("Phone");
  await box.getByRole("button", { name: "Join", exact: true }).click();
  await laptop.getByRole("button", { name: "Add Phone" }).click({ timeout: 60_000 });
  await phone.waitForFunction(() => window.pkmSpike.sync?.current()?.state === "idle", null, { timeout: 60_000 });
  console.log("two devices share one vault through the sync server");

  // Skills, agents, memory and an outside agent's chat, both ways.
  const files = {
    ".frostflake/skills/Shorter.md": "---\ndescription: \"Žluťoučký\"\n---\n\nMake it shorter.\n",
    ".frostflake/assistants/editor-1.md": "---\nname: \"Editor\"\n---\n\nBe strict.\n",
    ".frostflake/memory/editor-1.md": "- Never eats meat\n",
    ".frostflake/agents/claude.json": "{\"v\":1,\"label\":\"Claude Code\",\"place\":\"Laptop\",\"seen\":0}\n",
    ".frostflake/chats/abc-1/0001766400000-aa.json": JSON.stringify({ v: 1, at: 1766400000000, from: "user", agent: "claude", text: "Water the plants" }),
  };
  for (const [path, value] of Object.entries(files)) await put(laptop, path, value);
  await laptop.evaluate(() => window.pkmSpike.sync.notifyWrite());
  for (const [path, value] of Object.entries(files)) await reaches(phone, path, value);
  await put(phone, ".frostflake/memory/frosty.md", "- Lives in Brno\n");
  await phone.evaluate(() => window.pkmSpike.sync.notifyWrite());
  await reaches(laptop, ".frostflake/memory/frosty.md", "- Lives in Brno\n");
  console.log("a skill, an agent, its memory and an outside agent's chat arrive byte for byte, and memory comes back the other way");

  // The laptop sets up the AI with its key.
  const setUp = async (url) => {
    await section(laptop.getByRole("region", { name: "Settings", exact: true }), "AI");
    const page = laptop.getByRole("region", { name: "Settings", exact: true });
    if (await page.getByRole("button", { name: "Your own key" }).count()) await page.getByRole("button", { name: "Your own key" }).click();
    await page.getByRole("textbox", { name: "Address" }).fill(url);
    await page.getByLabel("Model", { exact: true }).fill("shared-model");
    await page.getByRole("button", { name: "Check connection" }).click();
    await page.getByText("Connected. 1 models available.").waitFor();
    return page;
  };
  const main = ".frostflake/connections/main.json";
  box = await setUp(first.url);
  await box.getByLabel("API key").fill(KEYS.laptop);
  await box.getByRole("button", { name: "Save key" }).click();
  await reaches(phone, main, (now) => now.includes(first.url) && now.includes("shared-model"));
  assert.deepEqual(JSON.parse(await text(phone, main)), { v: 1, provider: "openai", baseUrl: first.url, model: "shared-model" });
  first.calls.length = 0;

  // The phone asks in the chat, shows the whole address, and sends nothing yet.
  await phone.getByRole("button", { name: "Close settings" }).first().click();
  await openScreen(phone, "AI");
  const ask = phone.getByRole("form", { name: "Use this here?" });
  await ask.waitFor({ timeout: 40_000 });
  assert.ok((await ask.innerText()).includes(first.url), "the whole address is shown");
  await shot(phone, "phone-use-this-here");
  assert.equal(await phone.getByRole("textbox", { name: "Message" }).count(), 0, "there is nobody to write to before the answer");
  assert.equal(first.calls.length, 0, "nothing was sent before yes");
  await ask.getByLabel("API key for this address").fill(KEYS.phone);
  await ask.getByRole("button", { name: "Use it here" }).click();
  await ask.waitFor({ state: "detached" });
  const say = async (words) => {
    const answers = await phone.locator(".ai-msg.assistant").count() + 1;
    await phone.getByRole("textbox", { name: "Message" }).fill(words);
    await phone.getByRole("button", { name: "Send message" }).click();
    // The synced memory goes along, so the chat first asks to send it to this address.
    const memory = phone.locator(".ai-share.pending");
    await until("the answer", async () => {
      if (await memory.count()) await memory.getByRole("button", { name: "Send", exact: true }).click();
      return await phone.locator(".ai-msg.assistant").count() === answers && await phone.getByRole("button", { name: "Stop" }).count() === 0;
    }, 20_000);
  };
  await say("Hello");
  assert.deepEqual([...new Set(first.calls.map((call) => call.key))], [`Bearer ${KEYS.phone}`], "each device sends its own key");
  assert.equal(first.calls.at(-1).model, "shared-model");
  await shot(phone, "phone-answered");
  console.log("the phone asked once, sent nothing before yes, and then used its own key");

  // A changed address is asked about again; until then the old one goes on, and the new one hears nothing.
  await setUp(second.url);
  assert.ok(second.calls.length > 0 && second.calls.every((call) => !call.key), "the key saved for the first address is not sent to the second");
  await reaches(phone, main, (now) => now.includes(second.url));
  second.calls.length = 0;
  await ask.waitFor({ timeout: 40_000 });
  assert.ok((await ask.innerText()).includes(second.url) && (await ask.innerText()).includes(first.url), "the new address and the one in use");
  await shot(phone, "phone-address-changed");
  const before = first.calls.length;
  await say("Still there?");
  await until("the old address answers", () => first.calls.length > before);
  assert.equal(second.calls.length, 0, "nothing goes to the new address before yes");
  await ask.getByRole("button", { name: "Use it here" }).click();
  await ask.waitFor({ state: "detached" });
  await phone.reload();
  await openScreen(phone, "AI");
  await phone.getByRole("textbox", { name: "Message" }).waitFor();
  await phone.waitForTimeout(1500);
  assert.equal(await ask.count(), 0, "it does not ask twice");
  await say("Hello again");
  await until("the new address answers", () => second.calls.length > 0);
  assert.ok(second.calls.every((call) => !call.key.includes(KEYS.phone)), "the key typed for the old address does not go to the new one");
  console.log("a changed address was asked about again, and the old key did not go with it");

  // Neither key is in a file or in plain settings on either device, or on the sync server.
  for (const [name, page] of [["laptop", laptop], ["phone", phone]]) {
    const all = await everything(page);
    for (const key of Object.values(KEYS)) assert.ok(!all.includes(key), `${name}: a key is in the vault or the settings`);
  }
  for (const entry of await readdir(state, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const bytes = await readFile(join(entry.parentPath, entry.name));
    for (const key of Object.values(KEYS)) assert.ok(!bytes.includes(key), `the sync server holds a key in ${entry.name}`);
  }
  assert.deepEqual(errors, []);
  console.log("AI on two devices passed: no key in a file, in the settings or on the server");
} catch (error) {
  if (shots) for (const [index, context] of opened.entries()) for (const page of context.pages()) await page.screenshot({ path: join(shots, `FAIL-${index}.png`) }).catch(() => {});
  throw error;
} finally {
  for (const context of opened) await context.close();
  syncServer.kill("SIGTERM");
  for (const server of [web, first.server, second.server]) { server.closeAllConnections(); server.close(); }
  await rm(work, { recursive: true, force: true });
}
