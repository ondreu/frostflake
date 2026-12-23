import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { aiShared, hasAiKey, loadAiKey, providerPatch, readAiConfig, readAiKey, setAiVault, setKeyVault, shareAi, writeAiConfig, writeAiKey, DEFAULT_AI_CONFIG } from "../src/ai-config.ts";
import { chatState, currentConversation, newChat, olderChats, reloadChatStore, resetChatStore, sendMessage, setChatVault, takeOlderChats } from "../src/ai-chat-store.ts";
import { mcpSnippets } from "../src/ai-mcp-snippets.ts";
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

test("more than fifty chats are kept, and full storage gives up only the oldest", async () => {
  open("work");
  map.set("pkm-ai-chats:work", JSON.stringify({ currentId: null, conversations: Array.from({ length: 60 }, (_, index) => chat(`c${index}`, 1000 - index)) }));
  reloadChatStore();
  newChat();
  await sendMessage({ host, text: "One more" });
  assert.equal(stored("pkm-ai-chats:work").length, 61);
  room = map.get("pkm-ai-chats:work")!.length - 10;
  newChat();
  await sendMessage({ host, text: "And another" });
  const left = stored("pkm-ai-chats:work");
  assert.ok(left.length >= 56, `a few of the oldest went: ${left.length}`);
  assert.ok(left.includes("c0") && !left.includes("c59"));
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

test("the setup for a client is read-only unless allowed, and survives odd folder names", () => {
  const plain = mcpSnippets({ folder: "/home/me/My 'notes'", write: false });
  assert.equal(plain.claude, `claude mcp add frostflake -- pkm-mcp '/home/me/My '\\''notes'\\'''`);
  assert.doesNotMatch(Object.values(plain).join(), /allow-write/);
  assert.deepEqual(JSON.parse(plain.json).mcpServers.frostflake.args, ["/home/me/My 'notes'"]);
  const write = mcpSnippets({ folder: "/v", write: true });
  for (const text of Object.values(write)) { assert.match(text, /--allow-write/); assert.match(text, /PKM_BATCH_STATE/); }
});
