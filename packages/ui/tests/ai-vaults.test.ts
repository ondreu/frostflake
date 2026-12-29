import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { aiShared, hasAiKey, loadAiKey, providerPatch, readAiConfig, readAiKey, setAiVault, setKeyVault, shareAi, writeAiConfig, writeAiKey, DEFAULT_AI_CONFIG } from "../src/ai-config.ts";
import { chatsNotKept, chatState, currentConversation, deleteChat, newChat, olderChats, reloadChatStore, resetChatStore, sendMessage, setChatVault, takeOlderChats } from "../src/ai-chat-store.ts";
import { mcpBrief, mcpSnippets } from "../src/ai-mcp-snippets.ts";
import type { NoteHost } from "../src/host.ts";

const map = new Map<string, string>();
let room = Infinity;
let fails = (_key: string) => false;
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (key: string) => map.get(key) ?? null,
  setItem: (key: string, value: string) => { if (fails(key) || value.length > room) throw new DOMException("full", "QuotaExceededError"); map.set(key, value); },
  removeItem: (key: string) => void map.delete(key),
};
const host = {} as NoteHost;
const chat = (id: string, updated = 1) => ({ id, title: id, updated, turns: [], entries: [{ kind: "user", id: `${id}-u`, text: `text of ${id}` }] });
const titles = () => chatState().conversations.map((item) => item.title);
const stored = (key: string) => (JSON.parse(map.get(key) ?? '{"conversations":[]}').conversations as { id: string }[]).map((item) => item.id);
function open(vault: string) { setChatVault(vault); setAiVault(vault); }

beforeEach(() => { map.clear(); room = Infinity; fails = () => false; resetChatStore(); setKeyVault(null); setAiVault(""); });

test("a chat stays in the vault it was written in, also after a reload", async () => {
  open("work");
  await sendMessage({ host, text: "Plans for work" });
  assert.deepEqual(titles(), ["Plans for work"]);
  open("home");
  assert.deepEqual(titles(), []);
  await sendMessage({ host, text: "Dinner" });
  reloadChatStore();
  assert.deepEqual(titles(), ["Dinner"]);
  open("work");
  assert.deepEqual(titles(), ["Plans for work"]);
});

test("chats from before stay whole, belong to no vault, and move only when the user opens one", () => {
  const before = JSON.stringify({ conversations: [chat("old1", 2), chat("old2")], currentId: "old1" });
  map.set("pkm-ai-chats", before);
  open("work");
  assert.deepEqual(titles(), []);
  assert.deepEqual(olderChats().map((item) => item.id), ["old1", "old2"]);
  assert.equal(map.get("pkm-ai-chats"), before, "looking changes nothing");
  assert.equal(takeOlderChats(["old1"]), true);
  assert.deepEqual(stored("pkm-ai-chats:work"), ["old1"]);
  assert.deepEqual(stored("pkm-ai-chats"), ["old2"]);
  open("home");
  assert.deepEqual(titles(), []);
  assert.deepEqual(olderChats().map((item) => item.id), ["old2"]);
});

test("a move that cannot be saved leaves the old chats where they are", () => {
  const before = JSON.stringify({ conversations: [chat("old1")], currentId: null });
  map.set("pkm-ai-chats", before);
  open("work");
  fails = (key) => key === "pkm-ai-chats:work";
  assert.equal(takeOlderChats(["old1"]), false);
  assert.equal(map.get("pkm-ai-chats"), before);
  assert.deepEqual(titles(), []);
});

test("more than fifty chats are kept; full storage gives up none of them, says so, and keeps the new one once there is room", async () => {
  open("work");
  map.set("pkm-ai-chats:work", JSON.stringify({ currentId: null, conversations: Array.from({ length: 60 }, (_, index) => chat(`c${index}`, 1000 - index)) }));
  reloadChatStore();
  newChat();
  await sendMessage({ host, text: "One more" });
  assert.equal(stored("pkm-ai-chats:work").length, 61);
  assert.equal(chatsNotKept(), false);
  const before = map.get("pkm-ai-chats:work")!;
  room = before.length + 10;
  newChat();
  await sendMessage({ host, text: "And another" });
  assert.deepEqual(JSON.parse(map.get("pkm-ai-chats:work")!).conversations, JSON.parse(before).conversations, "nothing kept is lost");
  assert.equal(chatsNotKept(), true);
  assert.ok(titles().includes("And another"), "it goes on in this window");
  for (const id of ["c57", "c58", "c59"]) deleteChat(id);
  room = Infinity;
  deleteChat("c56");
  assert.equal(chatsNotKept(), false);
  reloadChatStore();
  assert.ok(titles().includes("And another") && titles().includes("c0") && !titles().includes("c59"));
});

/** A second window: the same storage, its own memory. */
let windows = 0;
const another = () => import(`../src/ai-chat-store.ts?window=${++windows}`) as Promise<typeof import("../src/ai-chat-store.ts")>;
const said = (id: string) => (JSON.parse(map.get("pkm-ai-chats:work")!).conversations as { id: string; entries: { kind: string; text?: string }[] }[])
  .find((item) => item.id === id)!.entries.filter((entry) => entry.kind === "user").map((entry) => entry.text);

test("two windows in one chat keep the messages of both", async () => {
  open("work");
  await sendMessage({ host, text: "First" });
  const id = currentConversation()!.id;
  const other = await another();
  other.setChatVault("work");
  assert.deepEqual(other.chatState().conversations.map((item) => item.id), [id]);
  await sendMessage({ host, text: "From one" });
  await other.sendMessage({ host, text: "From two" });
  await sendMessage({ host, text: "One again" });
  await other.sendMessage({ host, text: "Two again" });
  assert.deepEqual([...said(id)].sort(), ["First", "From one", "From two", "One again", "Two again"].sort());
  const ids = JSON.parse(map.get("pkm-ai-chats:work")!).conversations[0].entries.map((entry: { id: string }) => entry.id);
  assert.equal(new Set(ids).size, ids.length, "nothing twice");
});

test("moving older chats keeps what another window wrote meanwhile", async () => {
  map.set("pkm-ai-chats", JSON.stringify({ conversations: [chat("old1")], currentId: null }));
  open("work");
  await sendMessage({ host, text: "Mine" });
  const mine = currentConversation()!.id;
  const other = await another();
  other.setChatVault("work");
  await other.sendMessage({ host, text: "Theirs, same chat" });
  other.newChat();
  await other.sendMessage({ host, text: "Theirs, new chat" });
  assert.equal(takeOlderChats(["old1"]), true);
  assert.equal(stored("pkm-ai-chats:work").length, 3);
  assert.ok(stored("pkm-ai-chats:work").includes("old1"));
  assert.deepEqual(said(mine), ["Mine", "Theirs, same chat"]);
});

test("chats another window added to the same vault are not overwritten", async () => {
  open("work");
  await sendMessage({ host, text: "Mine" });
  const saved = JSON.parse(map.get("pkm-ai-chats:work")!);
  saved.conversations.push(chat("theirs"));
  map.set("pkm-ai-chats:work", JSON.stringify(saved));
  newChat();
  await sendMessage({ host, text: "Mine too" });
  assert.ok(stored("pkm-ai-chats:work").includes("theirs"));
});

test("leaving a vault stops its reply, and the reply is saved in its own vault", async () => {
  open("work");
  writeAiConfig({ provider: "openai", baseUrl: "http://localhost:1/v1", model: "m" });
  const fetched = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError"))))) as typeof fetch;
  try {
    const running = sendMessage({ host, text: "Long work" });
    for (let turn = 0; turn < 20 && !chatState().running; turn++) await new Promise((done) => setTimeout(done, 1));
    assert.equal(chatState().running, true);
    open("home");
    await running;
  } finally { globalThis.fetch = fetched; }
  assert.deepEqual(titles(), []);
  assert.equal(currentConversation(), null);
  assert.equal(map.has("pkm-ai-chats:home"), false);
  open("work");
  assert.equal(chatState().running, false);
  assert.deepEqual(titles(), ["Long work"]);
});

test("all vaults share one provider and key until a vault gets its own, and back", async () => {
  setKeyVault(null);
  open("work");
  writeAiConfig({ provider: "openai", baseUrl: "https://one.example/v1", model: "a", shareMode: "never", shareAddress: "https://one.example/v1", writeMode: "auto" });
  await writeAiKey("shared-key");
  open("home");
  assert.equal(aiShared(), true);
  assert.equal(readAiConfig().model, "a");
  assert.equal(readAiKey(), "shared-key");
  await shareAi(false);
  assert.equal(aiShared(), false);
  await loadAiKey();
  assert.equal(hasAiKey(), false, "a vault of its own starts without the key");
  assert.equal(readAiConfig().writeMode, "confirm");
  assert.equal(readAiConfig().shareMode, "each");
  writeAiConfig({ model: "b" });
  await writeAiKey("home-key");
  open("work");
  assert.equal(readAiConfig().model, "a");
  assert.equal(readAiKey(), "shared-key");
  open("home");
  assert.equal(readAiKey(), "home-key");
  await shareAi(true);
  assert.equal(readAiConfig().model, "a");
  assert.equal(readAiKey(), "shared-key");
  assert.doesNotMatch([...map.values()].join(), /shared-key|home-key/);
});

test("choosing one's own client keeps the address and model, and going back restores them", () => {
  const config = { ...DEFAULT_AI_CONFIG, provider: "anthropic" as const, baseUrl: "https://api.anthropic.com", model: "m" };
  const own = { ...config, ...providerPatch("mcp", config) };
  assert.deepEqual([own.provider, own.baseUrl, own.model], ["mcp", "https://api.anthropic.com", "m"]);
  assert.equal({ ...own, ...providerPatch("anthropic", own) }.model, "m");
  assert.equal({ ...own, ...providerPatch("openai", own) }.baseUrl, "http://localhost:11434/v1");
});

test("the setup for a client may change notes unless it is read-only, and survives odd folder names", () => {
  const plain = mcpSnippets({ folder: "/home/me/My 'notes'", write: false });
  assert.equal(plain.claude, `claude mcp add --scope user frostflake -- pkm-mcp '/home/me/My '\\''notes'\\''' --read-only`);
  assert.deepEqual(JSON.parse(plain.json).mcpServers.frostflake.args, ["/home/me/My 'notes'", "--read-only"]);
  const write = mcpSnippets({ folder: "/v", write: true });
  for (const text of Object.values(write)) { assert.doesNotMatch(text, /read-only/); assert.match(text, /PKM_BATCH_STATE/); }
});

test("with the app on this computer an agent gets everything it needs to connect itself", () => {
  const setup = { folder: "/home/me/My notes", write: true, app: "/home/me/Apps/Frostflake.AppImage" };
  assert.equal(mcpSnippets(setup).claude, "claude mcp add --scope user frostflake -- /home/me/Apps/Frostflake.AppImage mcp '/home/me/My notes'");
  assert.deepEqual(JSON.parse(mcpSnippets(setup).json).mcpServers.frostflake, { command: setup.app, args: ["mcp", setup.folder] });
  // A Flatpak is started by its name: the path in its sandbox means nothing outside.
  assert.equal(mcpSnippets({ ...setup, app: "flatpak" }).claude, "claude mcp add --scope user frostflake -- flatpak run cz.frostflake.desktop mcp '/home/me/My notes'");
  for (const client of ["claude", "codex", "json"] as const) {
    const brief = mcpBrief(client, setup);
    assert.ok(brief.includes(mcpSnippets(setup)[client]));
    assert.match(brief, /nothing to install or build, and no sudo/);
    assert.doesNotMatch(brief, /PKM_BATCH_STATE|cargo|\/path\/to/);
    assert.match(mcpBrief(client, { ...setup, write: false }), /can read the vault and not change it/);
  }
  assert.match(mcpBrief("claude", { folder: "/v", write: true }), /private folder of my own/);
  const server = readFileSync(new URL("../../../crates/pkm-mcp/src/lib.rs", import.meta.url), "utf8");
  for (const [, tool] of mcpBrief("claude", setup).matchAll(/(vault_\w+|list_\w+)/g)) assert.ok(server.includes(`async fn ${tool}(`), `the server has ${tool}`);
});
