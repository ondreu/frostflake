#!/usr/bin/env node
// Browser probe for the AI chat (docs/design/ai-workspace.md) against a fake
// OpenAI-compatible provider served through page.route: no real model is
// called. It sets the provider up in Settings → AI, then checks that the dock
// appears, that the agent's tools read the vault, that a proposed change
// waits for Apply and then writes exactly the proposed bytes, that Undo
// restores them, that Discard writes nothing, that the key never reaches the
// page, that a refused key reads as a sentence, and the phone workspace.
//
//   node scripts/web_ai_chat_probe.mjs [--browser chromium|firefox]
//     [--screenshots] [--dark] [--store opfs|indexeddb]
//
// Set FROSTFLAKE_TEST_DIST to probe a bundle outside apps/web/dist.
import { openScreen } from "./web_phone.mjs";
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  browser: { type: "string", default: "chromium" },
  store: { type: "string", default: "opfs" },
  screenshots: { type: "boolean", default: false },
  dark: { type: "boolean", default: false },
} });
assert.ok(["chromium", "firefox"].includes(values.browser), "bad browser");
assert.ok(["opfs", "indexeddb"].includes(values.store), "bad store");
const playwright = createRequire(new URL("../apps/web/package.json", import.meta.url))("playwright");
const root = resolve(new URL("../", import.meta.url).pathname);
const dist = resolve(process.env.FROSTFLAKE_TEST_DIST ?? join(root, "apps/web/dist"));
const shotDir = join(root, "test-results", `ai-chat-${values.browser}`);
if (values.screenshots) await mkdir(shotDir, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
  const info = await stat(file).catch(() => null);
  if (!file.startsWith(`${dist}/`) || !info?.isFile()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/?store=${values.store}`;
const executablePath = values.browser === "chromium" ? process.env.FF_CHROMIUM_PATH : process.env.FF_FIREFOX_PATH;
const browser = await playwright[values.browser].launch(executablePath ? { executablePath } : {});
const results = [];
const problems = [];
const near = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance,
  `${message}: ${a.toFixed(1)} vs ${b.toFixed(1)} (tolerance ${tolerance})`);
const shot = async (page, name) => {
  if (values.screenshots) await page.screenshot({ path: join(shotDir, `${name}${values.dark ? "-dark" : ""}.png`) });
};
const settle = (page) => page.waitForTimeout(250);
async function attempt(label, fn) {
  try {
    const detail = await fn();
    results.push(`PASS ${label}${detail ? `: ${detail}` : ""}`);
  } catch (error) {
    problems.push(`FAIL ${label}: ${error.message}`);
  }
}

const PROVIDER = "https://ai.probe.test/v1";
/** A second server the user can switch to. */
const PROVIDER2 = "https://other.probe.test/v1";
const KEY = "probe-key-7f3a91";
const HUB = "# Hub\n\nSee [[Leaf]] for more.\n";
const FILES = { "Hub.md": HUB, "Leaf.md": "# Leaf\n\nBack to [[Hub]].\n" };
const TASK = "- [ ] Water the plants";

/** One streamed OpenAI-style answer: optional text, then optional tool calls. */
function sse({ text = "", calls = [] } = {}) {
  const chunks = [];
  for (const part of text ? text.match(/.{1,12}/gs) : []) chunks.push({ choices: [{ delta: { content: part } }] });
  calls.forEach((call, index) => {
    const args = JSON.stringify(call.args);
    chunks.push({ choices: [{ delta: { tool_calls: [{ index, id: `call_${index}_${call.name}`, function: { name: call.name, arguments: args.slice(0, 5) } }] } }] });
    chunks.push({ choices: [{ delta: { tool_calls: [{ index, function: { arguments: args.slice(5) } }] } }] });
  });
  chunks.push({ choices: [{ delta: {}, finish_reason: calls.length ? "tool_calls" : "stop" }] });
  return chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
}

/** The fake model: picks its next move from the conversation it is sent. */
function script(body) {
  const messages = body.messages;
  const last = messages[messages.length - 1];
  const firstUser = messages.find((message) => message.role === "user")?.content ?? "";
  const toolsSoFar = messages.filter((message) => message.role === "tool");
  if (/add a task/i.test(firstUser)) {
    if (!toolsSoFar.length) return sse({ text: "Let me read it.", calls: [{ name: "read_note", args: { path: "Hub" } }] });
    if (toolsSoFar.length === 1) return sse({ calls: [{ name: "append_to_note", args: { path: "Hub.md", text: TASK } }] });
    return sse({ text: `Done: ${/did not apply/.test(last.content) ? "you kept it as it was" : "added the task to [[Hub]]"}.` });
  }
  if (/rename the heading/i.test(firstUser)) {
    if (!toolsSoFar.length) return sse({ calls: [{ name: "replace_in_note", args: { path: "Hub", find: "# Hub", replace: "# Main hub" } }] });
    return sse({ text: /did not apply/.test(last.content) ? "Understood, I left it." : "Renamed." });
  }
  if (/what links/i.test(firstUser)) {
    if (!toolsSoFar.length) return sse({ calls: [{ name: "search_notes", args: { query: "Hub" } }] });
    return sse({ text: "**Leaf** links to [[Hub]]." });
  }
  return sse({ text: "Hello from the probe model." });
}

async function fakeProvider(page, log, { refuse = false } = {}) {
  await page.route(/^https:\/\/(ai|other)\.probe\.test\/v1\//, async (route) => {
    const request = route.request();
    const headers = request.headers();
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, POST, OPTIONS" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    log.push({ url: request.url(), auth: headers.authorization ?? null, body: request.postData() });
    if (refuse) return route.fulfill({ status: 401, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}` } }) });
    if (request.url().endsWith("/models")) return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify({ data: [{ id: "probe-model" }, { id: "probe-model-large" }] }) });
    return route.fulfill({ status: 200, headers: { ...cors, "content-type": "text/event-stream" }, body: script(JSON.parse(request.postData() ?? "{}")) });
  });
}

async function seed(page, phone = false) {
  if (values.dark) await page.addInitScript(() => {
    try { localStorage.setItem("pkm-settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("pkm-settings") ?? "{}"), mode: "dark" })); }
    catch { /* Private mode: the default theme stays. */ }
  });
  await page.goto(url);
  await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
  await page.evaluate(async (entries) => {
    for (const [path, text] of Object.entries(entries)) await window.pkmSpike.store.put(path, new TextEncoder().encode(text));
  }, FILES);
  await page.reload();
  await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
  if (!phone) await page.locator('[data-open-path="Hub.md"]').first().waitFor({ timeout: 20000 });
}

const bytesOf = (page, path) => page.evaluate(async (path) => new TextDecoder().decode((await window.pkmSpike.store.read(path)).bytes), path);
const waitBytes = async (page, path, expected, message) => {
  const deadline = Date.now() + 10000;
  let actual = "";
  while (Date.now() < deadline) {
    actual = await bytesOf(page, path);
    if (actual === expected) return;
    await page.waitForTimeout(100);
  }
  assert.equal(actual, expected, message);
};
const pageText = (page) => page.evaluate(() => document.body.innerText + [...document.querySelectorAll("input, textarea")].map((input) => input.value).join(" "));

async function openWorkspace(page) {
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("Search names, text, #tags, key:value").fill("/AI");
  await page.getByRole("option", { name: /^AI/ }).first().click();
  await page.locator(".ai-workspace").waitFor({ timeout: 20000 });
}

/** The consent card waiting now: what it lists, then the user's answer. */
async function consent(scope, answer, label) {
  const card = scope.locator(".ai-share.pending").last();
  await card.waitFor({ timeout: 10000 });
  const items = await card.locator("li").evaluateAll((nodes) => nodes.map((node) => node.textContent));
  await card.getByRole("button", { name: answer, exact: true }).click();
  await scope.locator(".ai-share.pending").waitFor({ state: "detached", timeout: 10000 }).catch(() => {
    throw new Error(`${label}: the consent card stayed after ${answer}`);
  });
  return items;
}
/** WCAG contrast of an element's text against the nearest opaque background. */
const contrastOf = (locator) => locator.evaluate((node) => {
  const rgb = (value) => (value.match(/[\d.]+/g) ?? []).map(Number);
  const lum = ([r, g, b]) => {
    const c = [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  let back = node;
  let bg = [255, 255, 255];
  while (back) {
    const parts = rgb(getComputedStyle(back).backgroundColor);
    if (parts.length >= 3 && (parts.length < 4 || parts[3] > 0.9)) { bg = parts.slice(0, 3); break; }
    back = back.parentElement;
  }
  const [a, b] = [lum(rgb(getComputedStyle(node).color)), lum(bg)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
});

/** Every IndexedDB record of the AI secrets store, as bytes and text the page can see. */
const secretRecords = (page) => page.evaluate(() => new Promise((resolve) => {
  const open = indexedDB.open("pkm-ai-secrets");
  open.onerror = () => resolve(null);
  open.onsuccess = () => {
    const request = open.result.transaction("secrets").objectStore("secrets").getAll();
    request.onsuccess = () => resolve(request.result.map((record) => ({
      extractable: record.wrap?.extractable ?? null,
      data: [...new Uint8Array(record.data ?? new ArrayBuffer(0))],
    })));
    request.onerror = () => resolve(null);
  };
}));

/** Opens the line the steps of the last finished turn are under. */
const unfold = (scope) => scope.locator('.ai-fold > button[aria-expanded="false"]').last().click();
async function send(scope, text) {
  const box = scope.getByRole("textbox", { name: "Message" });
  await box.fill(text);
  await box.press("Enter");
}

try {
  // Desktop: set up, chat, apply, undo, discard, persistence, refused key.
  {
    const label = `${values.browser}/desktop`;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const log = [];
    await fakeProvider(page, log);
    try {
      await seed(page);
      await page.locator('[data-open-path="Hub.md"]').first().click();
      await attempt(`${label} set up in Settings`, async () => {
        assert.equal(await page.locator(".agent-dock").count(), 0, `${label}: no dock before a model is set up`);
        await openWorkspace(page);
        await page.locator(".ai-home").getByRole("button", { name: "Set up AI" }).click();
        const settings = page.getByRole("region", { name: "Settings" });
        await settings.getByRole("heading", { name: "AI", exact: true }).waitFor();
        assert.deepEqual(await settings.locator(".set-ways button").evaluateAll((all) => all.map((one) => [one.textContent, one.disabled])),
          [["Frostflake AI", true], ["Your own key", false], ["Your own agent", false]], `${label}: three choices`);
        assert.equal(await settings.locator(".set-page input").count(), 0, `${label}: nothing to fill in before a choice`);
        await shot(page, "desktop-settings-ways");
        await settings.getByRole("button", { name: "Your own key" }).click();
        await settings.getByRole("textbox", { name: "Address" }).fill(PROVIDER);
        await settings.getByLabel("API key").fill(KEY);
        assert.equal(await settings.getByRole("checkbox", { name: "Remember on this device (encrypted)" }).isChecked(), true,
          `${label}: remembering is offered where it can be encrypted`);
        await settings.getByRole("button", { name: "Save key" }).click();
        await settings.getByText("Saved on this device, encrypted.").waitFor();
        assert.equal(await settings.getByLabel("API key").count(), 0, `${label}: the saved key is never shown again`);
        await settings.getByRole("navigation").getByRole("button", { name: "Workspace", exact: true }).click();
        for (const [group, picked] of [["How much it asks", "Ask first"], ["Sending notes to the model", "Every time"], ["Changing notes", "Ask first"], ["Searching the web", "Ask first"]]) {
          assert.equal(await settings.getByRole("group", { name: group }).locator('[aria-pressed="true"]').innerText(), picked, `${label}: ${group} asks unless the user chooses otherwise`);
        }
        await shot(page, "desktop-settings-workspace");
        // Search leads behind the choice.
        await settings.getByRole("searchbox", { name: "Search settings" }).fill("api key");
        await settings.getByRole("group", { name: "Found settings" }).getByRole("button", { name: /^API key/ }).click();
        await page.waitForFunction(() => document.querySelector('[data-setting="API key"][data-found]')?.contains(document.activeElement));
        const storage = await page.evaluate(() => Object.keys(localStorage).map((key) => `${key}=${localStorage.getItem(key)}`).join("\n"));
        assert.ok(!storage.includes(KEY), `${label}: the key is nowhere in localStorage`);
        const records = await secretRecords(page);
        assert.equal(records?.length, 1, `${label}: one encrypted record`);
        assert.equal(records[0].extractable, false, `${label}: the wrapping key cannot be exported`);
        const plain = [...new TextEncoder().encode(KEY)];
        assert.ok(!records[0].data.some((_, at) => plain.every((byte, index) => records[0].data[at + index] === byte)),
          `${label}: the record holds ciphertext, not the key`);
        await settings.getByRole("button", { name: "Check connection" }).click();
        await settings.getByText("Connected. 2 models available.").waitFor();
        await settings.getByRole("combobox", { name: "Model" }).fill("probe-model");
        await settings.getByRole("status").filter({ hasText: "Ready" }).waitFor();
        await shot(page, "desktop-settings");
        const stored = await page.evaluate(() => localStorage.getItem("pkm-ai"));
        assert.ok(!stored.includes(KEY), `${label}: the key is not stored with the settings`);
        assert.equal(log[0]?.auth, `Bearer ${KEY}`, `${label}: the key goes in the request header`);
        await page.getByRole("button", { name: "Close settings" }).click();
        return "address, key, model list, ready";
      });
      await attempt(`${label} dock appears`, async () => {
        await page.getByRole("tab", { name: "Hub", exact: true }).click();
        await page.locator(".agent-dock").waitFor({ timeout: 10000 });
        await page.locator(".agent-dock .agent-toggle").click();
        await page.locator(".agent-dock").getByRole("textbox", { name: "Message" }).waitFor();
        await shot(page, "desktop-dock");
        return "shown once a model is set up";
      });
      await attempt(`${label} reads, proposes, applies exactly, undoes`, async () => {
        await openWorkspace(page);
        const ws = page.locator(".ai-workspace");
        await ws.locator(".ai-attach-chip").getByText("Hub").waitFor();
        const before = log.length;
        await send(ws, "Add a task to water the plants");
        await ws.locator(".ai-share.pending").waitFor({ timeout: 10000 });
        assert.equal(log.length, before, `${label}: nothing goes to the provider while the open note waits for consent`);
        const stop = ws.getByRole("button", { name: "Stop", exact: true });
        assert.equal((await stop.innerText()).trim(), "Stop", `${label}: Stop is a labelled button, not a bare ×`);
        const noteLink = ws.locator(".ai-share.pending button.link").first();
        const linkContrast = await contrastOf(noteLink);
        assert.ok(linkContrast >= 4.5, `${label}: note links are readable (contrast ${linkContrast.toFixed(2)}, needs 4.5)`);
        await shot(page, "desktop-consent");
        assert.deepEqual(await consent(ws, "Send", label), [`The open noteHub${HUB.length} characters`],
          `${label}: the card names the note and its size`);
        assert.deepEqual(await consent(ws, "Send", label), [`ReadHub${HUB.length + "Hub.md\n\n".length} characters`],
          `${label}: what the model read is shown before it is sent`);
        await ws.locator(".ai-activity").filter({ hasText: "Read" }).getByRole("button", { name: "Hub", exact: true }).waitFor({ timeout: 10000 });
        const card = ws.locator(".ai-change").filter({ hasText: "Add to Hub.md" });
        await card.getByText("Waiting for you").waitFor({ timeout: 10000 });
        assert.equal(await card.locator(".ai-diff-after").innerText(), TASK, `${label}: the card shows exactly what is added`);
        assert.equal(await card.locator(".ai-diff-before").count(), 0, `${label}: nothing shown as removed`);
        assert.equal(await bytesOf(page, "Hub.md"), HUB, `${label}: nothing is written before Apply`);
        await shot(page, "desktop-proposed");
        await card.getByRole("button", { name: "Apply" }).click();
        await waitBytes(page, "Hub.md", `${HUB}\n${TASK}\n`, `${label}: exactly the proposed bytes`);
        await ws.locator(".ai-msg.assistant").filter({ hasText: "added the task to" }).waitFor({ timeout: 10000 });
        const link = ws.locator(".ai-msg.assistant").last().getByText("Hub", { exact: true });
        await link.waitFor();
        const sent = JSON.parse(log[log.length - 1].body);
        assert.ok(sent.tools.some((tool) => tool.function.name === "append_to_note"), `${label}: write tools offered in Ask first`);
        assert.match(sent.messages[1].content, /<note path="Hub.md">/, `${label}: the open note is attached`);
        // The finished turn is its question, one line and the answer.
        assert.equal(await card.count(), 0, `${label}: the change is under the line`);
        assert.equal(await ws.locator(".ai-activity").count(), 0, `${label}: so is what it read`);
        assert.match(await ws.locator(".ai-fold").last().innerText(), /^\d+ steps, 1 change$/);
        await shot(page, "desktop-folded");
        await unfold(ws);
        await card.getByText("Applied", { exact: true }).waitFor();
        await shot(page, "desktop-applied");
        await card.getByRole("button", { name: "Undo" }).click();
        await card.getByText("Undone").waitFor();
        await waitBytes(page, "Hub.md", HUB, `${label}: Undo restores every byte`);
        return "read, card, Apply wrote the exact bytes, Undo restored them";
      });
      await attempt(`${label} discard writes nothing`, async () => {
        const ws = page.locator(".ai-workspace");
        await ws.locator(".ai-thread-head").getByRole("button", { name: "New chat" }).click();
        await send(ws, "Rename the heading");
        await consent(ws, "Don't send", label);
        await ws.locator(".ai-share").waitFor({ state: "detached" });
        const card = ws.locator(".ai-change").filter({ hasText: "Edit Hub.md" });
        await card.waitFor({ timeout: 10000 });
        assert.doesNotMatch(log[log.length - 1].body, /<note path=/, `${label}: Don't send keeps the open note on this device`);
        await card.getByRole("button", { name: "Discard" }).click();
        await ws.locator(".ai-msg.assistant").filter({ hasText: "Understood, I left it." }).waitFor({ timeout: 10000 });
        // A change that was refused stays in sight: only what is in the vault goes under the line.
        await card.getByText("Not applied").waitFor();
        assert.equal(await bytesOf(page, "Hub.md"), HUB, `${label}: Discard writes nothing`);
        return "declined, model told, note unchanged";
      });
      await attempt(`${label} conversations persist on this device`, async () => {
        await page.reload();
        await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
        // window.pkmSpike appears before React mounts; the shortcut needs the app.
        await page.locator('[data-open-path="Hub.md"]').first().waitFor({ timeout: 20000 });
        await openWorkspace(page);
        const history = page.locator(".ai-history-list");
        await history.getByRole("button", { name: "Add a task to water the plants", exact: true }).click();
        await page.locator(".ai-change").filter({ hasText: "Add to Hub.md" }).first().waitFor();
        const cards = await page.locator(".ai-workspace .ai-change").evaluateAll((nodes) => nodes.map((node) => node.querySelector("header")?.textContent));
        assert.deepEqual(cards, ["Add to Hub.mdUndone"], `${label}: the reopened conversation shows its one change, undone`);
        const vault = await page.evaluate(async () => (await window.pkmSpike.store.list?.()) ?? null);
        if (Array.isArray(vault)) assert.ok(vault.every((path) => String(path) === ".frostflake/connections/main.json" || !/ai|chat/i.test(String(path))), `${label}: no chat file in the vault`);
        // The encrypted key outlives the reload.
        await page.locator(".ai-workspace .ai-thread-head").getByRole("button", { name: "New chat" }).click();
        const attached = await page.locator(".ai-workspace .ai-attach-chip").count();
        await send(page.locator(".ai-workspace"), "Hello");
        if (attached) await consent(page.locator(".ai-workspace"), "Send", label);
        await page.locator(".ai-workspace .ai-msg.assistant").filter({ hasText: "Hello from the probe model." }).waitFor({ timeout: 10000 });
        assert.equal(log[log.length - 1].auth, `Bearer ${KEY}`, `${label}: the remembered key is used after a reload`);
        return "two conversations listed, reopened; key remembered";
      });
      await attempt(`${label} a new address asks again, after a reload`, async () => {
        await page.evaluate((next) => localStorage.setItem("pkm-ai", JSON.stringify({
          ...JSON.parse(localStorage.getItem("pkm-ai") ?? "{}"), baseUrl: next, attachOpenNote: false })), PROVIDER2);
        await page.reload();
        await page.waitForFunction(() => !!window.pkmSpike, null, { timeout: 30000 });
        await page.locator('[data-open-path="Hub.md"]').first().waitFor({ timeout: 20000 });
        await openWorkspace(page);
        const ws = page.locator(".ai-workspace");
        await page.locator(".ai-history-list").getByRole("button", { name: "Add a task to water the plants", exact: true }).click();
        const before = log.length;
        await send(ws, "What did we change?");
        const card = ws.locator(".ai-share.pending");
        await card.waitFor({ timeout: 10000 });
        assert.match(await card.locator("header b").innerText(), /^Send to other\.probe\.test\?$/);
        assert.match(await card.locator(".ai-share-note").innerText(), /ai\.probe\.test/, `${label}: the card names the earlier address`);
        const items = await card.locator("li").evaluateAll((nodes) => nodes.map((node) => node.textContent));
        assert.deepEqual(items.map((item) => item.replace(/\d+ characters$/, "")), ["Earlier: The open noteHub", "Earlier: ReadHub"]);
        assert.equal(log.length, before, `${label}: nothing goes to the new address while the card waits`);
        await shot(page, "desktop-address-changed");
        await consent(ws, "Don't send", label);
        await ws.locator(".ai-msg.assistant").last().waitFor({ timeout: 10000 });
        const sent = log[log.length - 1];
        assert.match(sent.url, /other\.probe\.test/);
        assert.ok(!sent.body.includes("See [[Leaf]]"), `${label}: the earlier note stays away from the new address`);
        return "asked with the earlier items; Don't send kept them away";
      });
      await attempt(`${label} the key never reaches the page`, async () => {
        assert.ok(!(await pageText(page)).includes(KEY), `${label}: key text in the page`);
        return "not in text or inputs";
      });
      assert.deepEqual(errors, [], `${label}: page errors`);
    } finally {
      await context.close();
    }
  }
  // A refused key: a sentence, without the key.
  {
    const label = `${values.browser}/desktop`;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
    const page = await context.newPage();
    const log = [];
    await fakeProvider(page, log, { refuse: true });
    await page.addInitScript(({ provider }) => {
      localStorage.setItem("pkm-ai", JSON.stringify({ provider: "openai", baseUrl: provider, model: "probe-model", writeMode: "confirm", attachOpenNote: false }));
    }, { provider: PROVIDER });
    try {
      await seed(page);
      await attempt(`${label} refused key`, async () => {
        await openWorkspace(page);
        const ws = page.locator(".ai-workspace");
        // A key for this tab only: nothing is stored.
        await ws.getByRole("button", { name: "AI settings" }).first().click();
        const settings = page.getByRole("region", { name: "Settings" });
        await settings.getByRole("button", { name: "Your own key" }).click();
        await settings.getByLabel("API key").fill(KEY);
        await settings.getByRole("checkbox", { name: "Remember on this device (encrypted)" }).uncheck();
        await settings.getByRole("button", { name: "Save key" }).click();
        await settings.getByText("Kept until this tab closes.").waitFor();
        assert.deepEqual(await secretRecords(page), [], `${label}: a key not remembered is not stored`);
        await page.getByRole("button", { name: "Close settings" }).click();
        await send(ws, "Hello");
        const alert = ws.locator(".ai-error");
        await alert.waitFor({ timeout: 10000 });
        const text = await alert.innerText();
        assert.match(text, /refused the key/);
        assert.ok(!text.includes(KEY), `${label}: the provider echoed the key; it must not be shown`);
        return text;
      });
    } finally {
      await context.close();
    }
  }
  // Phone: the AI tab chats full screen.
  {
    const label = `${values.browser}/phone`;
    const context = await browser.newContext({ viewport: { width: 412, height: 915 }, reducedMotion: "reduce", serviceWorkers: "block", hasTouch: true, isMobile: values.browser === "chromium" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const log = [];
    await fakeProvider(page, log);
    await page.addInitScript(({ provider }) => {
      localStorage.setItem("pkm-ai", JSON.stringify({ provider: "openai", baseUrl: provider, model: "probe-model", writeMode: "read", attachOpenNote: true }));
    }, { provider: PROVIDER });
    try {
      await seed(page, true);
      await attempt(`${label} chat`, async () => {
        await openScreen(page, "AI");
        const ws = page.locator(".ai-workspace");
        await ws.waitFor();
        await send(ws, "What links to Hub?");
        await ws.locator(".ai-activity").getByText("Searched “Hub”").waitFor({ timeout: 10000 });
        await ws.locator(".ai-share.pending").waitFor({ timeout: 10000 });
        assert.equal(log.length, 1, `${label}: the search results wait for consent`);
        await shot(page, "phone-consent");
        await consent(ws, "Send", label);
        await ws.locator(".ai-msg.assistant").filter({ hasText: "links to" }).waitFor({ timeout: 10000 });
        const sent = JSON.parse(log[0].body);
        assert.ok(sent.tools.every((tool) => !/append|replace|create|move/.test(tool.function.name)), `${label}: read-only offers no write tools`);
        assert.equal(log[0].auth, null, `${label}: no key, no Authorization header`);
        await shot(page, "phone-chat");
        return "search activity, answer, read-only tools";
      });
      await attempt(`${label} AI over the open note`, async () => {
        await openScreen(page, "Explorer");
        await page.locator('[data-open-path="Hub.md"]').first().click();
        const bar = page.locator(".phone-bar");
        await bar.getByRole("button", { name: "AI", exact: true }).click();
        const sheet = page.getByRole("dialog", { name: "AI", exact: true });
        await sheet.waitFor();
        assert.match(await sheet.locator(".ai-attach-chip").innerText(), /Hub/, `${label}: the note is attached`);
        const before = log.length;
        await send(sheet, "What links to Hub?");
        await sheet.locator(".ai-share.pending").waitFor({ timeout: 10000 });
        assert.equal(log.length, before, `${label}: the attached note waits for consent in the sheet too`);
        await shot(page, "phone-sheet-consent");
        await consent(sheet, "Don't send", label);
        await page.goBack();
        await sheet.waitFor({ state: "detached" });
        await page.locator(".phone-doc").waitFor();
        await bar.getByRole("button", { name: "AI", exact: true }).click();
        await sheet.getByRole("button", { name: "Full screen", exact: true }).click();
        await page.locator(".ai-workspace").waitFor();
        await page.goBack();
        await page.locator(".phone-doc").waitFor();
        return "note attached, asks first, back returns to the note";
      });
      assert.deepEqual(errors, [], `${label}: page errors`);
    } finally {
      await context.close();
    }
  }
  for (const line of [...results, ...problems]) console.log(line);
  if (problems.length) {
    console.error(`FAIL ${values.browser}: ${problems.length} of ${results.length + problems.length} assertions failed`);
    process.exitCode = 1;
  } else console.log(`PASS ${values.browser}: ${results.length} AI chat assertions`);
} catch (error) {
  for (const line of [...results, ...problems]) console.log(line);
  console.error(`FAIL ${values.browser}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
