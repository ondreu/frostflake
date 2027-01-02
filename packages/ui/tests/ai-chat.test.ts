import assert from "node:assert/strict";
import { test } from "node:test";
import {
  aiKeyRemembered, aiKeyStorage, aiReady, DEFAULT_AI_CONFIG, encryptedVault, loadAiKey, readAiConfig, readAiKey, redactKey,
  setKeyVault, writeAiConfig, writeAiKey, type AiConfig, type KeyVault,
} from "../src/ai-config.ts";
import { runAgent, systemPrompt, WITHHELD } from "../src/ai-agent.ts";
import { chatState, decideChange, decideShare, reloadChatStore, resetChatStore, selectChat, sendMessage, type Entry } from "../src/ai-chat-store.ts";
import { ProviderError, sseData, streamChat, UNFINISHED, wholeTurns, type ChatTurn, type StreamEvent } from "../src/ai-providers.ts";
import { readPart } from "../src/ai-change.ts";
import { planReplace, resolvePath, resultCarriesVaultContent, runTool, toolSpecs, type ProposedChange } from "../src/ai-tools.ts";
import { prepareAttachments } from "../src/ai-attachments.ts";
import type { NoteHost, Snapshot } from "../src/host.ts";

function memoryStore() {
  const map = new Map<string, string>();
  return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value), removeItem: (key: string) => void map.delete(key), map };
}

function stream(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  // Split mid-line to prove the parser buffers.
  return new ReadableStream({ start(controller) { controller.enqueue(bytes.slice(0, 7)); controller.enqueue(bytes.slice(7)); controller.close(); } });
}

async function collect(events: AsyncIterable<StreamEvent>) { const out: StreamEvent[] = []; for await (const event of events) out.push(event); return out; }

test("the config never holds the key, and an old auto-apply mode reads as Ask first", () => {
  const store = memoryStore();
  writeAiConfig({ provider: "anthropic", baseUrl: " https://api.example ", model: "m" }, store);
  assert.equal(readAiConfig(store).baseUrl, "https://api.example");
  assert.doesNotMatch(store.map.get("pkm-ai") ?? "", /key/i);
  store.setItem("pkm-ai", JSON.stringify({ writeMode: "undo" }));
  assert.equal(readAiConfig(store).writeMode, "confirm");
});

function recordMap() {
  const map = new Map<string, unknown>();
  return { map, get: async (id: string) => map.get(id), put: async (id: string, value: unknown) => void map.set(id, value), delete: async (id: string) => void map.delete(id) };
}

test("a remembered key is stored encrypted under a key that cannot be exported", async () => {
  const records = recordMap();
  const vault = encryptedVault(records);
  await vault.save("sk-secret-123");
  const saved = records.map.get("provider-key") as { wrap: CryptoKey; iv: Uint8Array; data: ArrayBuffer };
  const plain = new TextEncoder().encode("sk-secret-123");
  const bytes = new Uint8Array(saved.data);
  const contains = bytes.some((_, at) => plain.every((byte, index) => bytes[at + index] === byte));
  assert.equal(contains, false, "the record holds ciphertext, not the key");
  assert.doesNotMatch(JSON.stringify(saved, (_, value) => value instanceof ArrayBuffer ? [...new Uint8Array(value)] : value), /sk-secret/);
  assert.equal(saved.wrap.extractable, false);
  await assert.rejects(globalThis.crypto.subtle.exportKey("raw", saved.wrap));
  assert.equal(await vault.load(), "sk-secret-123");
  await vault.clear();
  assert.equal(await vault.load(), null);
});

test("the key stays in memory only where nothing can be encrypted, or when not remembered", async () => {
  setKeyVault(null);
  await writeAiKey("sk-memory-1");
  assert.equal(aiKeyStorage(), "memory");
  assert.equal(readAiKey(), "sk-memory-1");
  assert.equal(aiKeyRemembered(), false);
  const saved: string[] = [];
  const fake: KeyVault = { load: async () => saved[0] ?? null, save: async (key) => { saved[0] = key; }, clear: async () => { saved.length = 0; } };
  setKeyVault(fake);
  await writeAiKey("sk-tab-only", false);
  assert.deepEqual(saved, [], "not remembered: nothing stored");
  assert.equal(readAiKey(), "sk-tab-only");
  await writeAiKey("sk-kept", true);
  assert.deepEqual(saved, ["sk-kept"]);
  assert.equal(aiKeyRemembered(), true);
  setKeyVault(fake); // a new session
  assert.equal(readAiKey(), "", "nothing before the load");
  await loadAiKey();
  assert.equal(readAiKey(), "sk-kept");
  await writeAiKey("");
  assert.deepEqual(saved, []);
  setKeyVault(null);
});

test("ready needs an address and a model, and a key for Anthropic", () => {
  const base: AiConfig = { ...DEFAULT_AI_CONFIG, baseUrl: "http://localhost:11434/v1", model: "local" };
  assert.equal(aiReady(base, false), true);
  assert.equal(aiReady({ ...base, model: "" }, false), false);
  assert.equal(aiReady({ ...base, provider: "anthropic" }, false), false);
  assert.equal(aiReady({ ...base, provider: "anthropic" }, true), true);
});

test("redactKey removes the key from provider text", () => {
  assert.equal(redactKey("bad key sk-abc123 given", "sk-abc123"), "bad key ••• given");
});

test("sseData joins split chunks and multi-line data", async () => {
  const out: string[] = [];
  for await (const data of sseData(stream("event: x\ndata: {\"a\":\ndata: 1}\n\ndata: [DONE]\n\n"))) out.push(data);
  assert.deepEqual(out, ["{\"a\":\n1}", "[DONE]"]);
});

test("OpenAI-compatible stream: text and a tool call split over deltas", async () => {
  const body = [
    { choices: [{ delta: { content: "Hel" } }] },
    { choices: [{ delta: { content: "lo" } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "read_", arguments: "{\"pa" } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "note", arguments: "th\":\"Hub\"}" } }] }, finish_reason: "tool_calls" }] },
  ].map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
  let sent: any = null;
  const fetch = (async (url: string, init: RequestInit) => {
    sent = { url, init };
    return new Response(stream(body), { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  const events = await collect(streamChat({ config: { ...DEFAULT_AI_CONFIG, baseUrl: "http://h/v1/", model: "m" }, key: "", system: "S",
    turns: [{ role: "user", text: "hi" }], tools: [{ name: "read_note", description: "", parameters: {} }], fetch }));
  assert.equal(sent.url, "http://h/v1/chat/completions");
  assert.equal((sent.init.headers as Record<string, string>).authorization, undefined, "no key, no header");
  assert.deepEqual(events, [
    { type: "text", delta: "Hel" }, { type: "text", delta: "lo" }, { type: "calling", name: "read_" },
    { type: "tool", call: { id: "c1", name: "read_note", args: { path: "Hub" } } },
    { type: "done", reason: "tool_calls" },
  ]);
});

test("Anthropic stream: tool input JSON arrives in parts", async () => {
  const events = [
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Let me look." } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "search_notes" } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"query\":" } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "\"ice\"}" } },
    { type: "content_block_stop", index: 1 },
    { type: "message_delta", delta: { stop_reason: "tool_use" } },
  ];
  let headers: Record<string, string> = {};
  let payload: any = null;
  const fetch = (async (_url: string, init: RequestInit) => {
    headers = init.headers as Record<string, string>;
    payload = JSON.parse(String(init.body));
    return new Response(stream(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("")), { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  const out = await collect(streamChat({ config: { ...DEFAULT_AI_CONFIG, provider: "anthropic", baseUrl: "https://a", model: "m" }, key: "k-1",
    system: "S", turns: [
      { role: "user", text: "q" },
      { role: "assistant", text: "", toolCalls: [{ id: "x", name: "read_note", args: { path: "A" } }] },
      { role: "tool", callId: "x", name: "read_note", result: "body" },
    ], tools: [], fetch }));
  assert.equal(headers["x-api-key"], "k-1");
  assert.deepEqual(payload.messages.map((message: any) => message.role), ["user", "assistant", "user"], "tool results ride in a user turn");
  assert.equal(payload.messages[2].content[0].type, "tool_result");
  assert.deepEqual(out.filter((event) => event.type !== "text"), [
    { type: "calling", name: "search_notes" },
    { type: "tool", call: { id: "t1", name: "search_notes", args: { query: "ice" } } }, { type: "done", reason: "tool_use" },
  ]);
});

test("a refused key gives a sentence without the key", async () => {
  const fetch = (async () => new Response(JSON.stringify({ error: { message: "invalid x-api-key sk-zzz999" } }), { status: 401 })) as unknown as typeof globalThis.fetch;
  await assert.rejects(collect(streamChat({ config: { ...DEFAULT_AI_CONFIG, baseUrl: "http://h", model: "m" }, key: "sk-zzz999", system: "", turns: [], tools: [], fetch })),
    (error: unknown) => error instanceof ProviderError && /refused the key/.test(error.message) && !error.message.includes("sk-zzz999"));
});

test("the agent runs tools and feeds results back until the model answers", async () => {
  const seen: number[] = [];
  const step = async function* (turns: any[]): AsyncGenerator<StreamEvent> {
    seen.push(turns.length);
    if (turns.length === 1) { yield { type: "tool", call: { id: "1", name: "search_notes", args: { query: "x" } } }; yield { type: "done", reason: "tool_calls" }; }
    else { yield { type: "text", delta: "Found it." }; yield { type: "done", reason: "stop" }; }
  };
  const added = await runAgent({ step, turns: [{ role: "user", text: "q" }], runTool: async () => "[]" });
  assert.deepEqual(seen, [1, 3]);
  assert.deepEqual(added.map((turn) => turn.role), ["assistant", "tool", "assistant"]);
  assert.equal((added[2] as { text: string }).text, "Found it.");
});

test("results that carry vault content wait for consent; declined ones never reach the model", async () => {
  const requests: string[] = [];
  const step = async function* (turns: any[]): AsyncGenerator<StreamEvent> {
    requests.push(JSON.stringify(turns));
    if (turns.length === 1) {
      yield { type: "tool", call: { id: "1", name: "read_note", args: { path: "Diary" } } };
      yield { type: "tool", call: { id: "2", name: "append_to_note", args: { path: "A", text: "x" } } };
      yield { type: "done", reason: "tool_calls" };
    } else { yield { type: "text", delta: "ok" }; yield { type: "done", reason: "stop" }; }
  };
  const asked: string[][] = [];
  const added = await runAgent({
    step, turns: [{ role: "user", text: "q" }],
    runTool: async (call) => call.name === "read_note" ? "Diary.md\n\nmy secret diary" : "Done: Append to A.md.",
    private: (call) => call.name === "read_note",
    share: async (results) => { asked.push(results.map(({ call }) => call.name)); assert.equal(requests.length, 1, "asked before the next request"); return false; },
  });
  assert.deepEqual(asked, [["read_note"]], "only the read is held");
  assert.doesNotMatch(requests[1], /secret diary/);
  const tools = added.filter((turn) => turn.role === "tool") as { result: string }[];
  assert.deepEqual(tools.map((turn) => turn.result), [WITHHELD, "Done: Append to A.md."]);
});

test("prompt and attached note", async () => {
  assert.match(systemPrompt("read", "2026-12-21", []), /Writing is turned off/);
  const { documents, items } = await prepareAttachments({} as NoteHost, [], { path: "A.md", source: "body" });
  assert.match(documents.join(), /<note path="A.md">\nbody\n<\/note>$/);
  assert.deepEqual(items, [{ label: "The open note", paths: ["A.md"], size: 4 }]);
});

// A tiny vault host for the tools.
function vault(files: Record<string, string>) {
  const notes = new Map(Object.entries(files));
  const revs = new Map<string, number>();
  const rev = (path: string) => `r${revs.get(path) ?? 0}`;
  const enc = new TextEncoder(); const dec = new TextDecoder();
  const host = {
    async listPaths() { return [...notes.keys()]; },
    async readNote(path: string): Promise<Snapshot> {
      if (!notes.has(path)) throw new Error("missing");
      return { path, source: notes.get(path)!, revision: rev(path) };
    },
    async editNote({ path, revision, patches }: { path: string; revision: string; patches: { startByte: number; endByte: number; replacement: string }[] }) {
      assert.equal(revision, rev(path), "revision-checked write");
      let bytes = enc.encode(notes.get(path)!);
      for (const patch of [...patches].sort((a, b) => b.startByte - a.startByte)) {
        bytes = new Uint8Array([...bytes.slice(0, patch.startByte), ...enc.encode(patch.replacement), ...bytes.slice(patch.endByte)]);
      }
      notes.set(path, dec.decode(bytes)); revs.set(path, (revs.get(path) ?? 0) + 1);
      return { path, source: notes.get(path)!, revision: rev(path) };
    },
    async createNote({ title, folder, body }: { title: string; folder?: string; body?: string }) {
      const path = `${folder ? `${folder}/` : ""}${title}.md`;
      notes.set(path, body ?? ""); return { path, revision: rev(path) };
    },
    async deleteNote({ path, expectedRevision }: { path: string; expectedRevision: string }) {
      assert.equal(expectedRevision, rev(path)); notes.delete(path); return {} as never;
    },
    async search(query: string) { return { hits: [...notes.entries()].filter(([, text]) => text.includes(query)).map(([path]) => ({ path, title: path, excerpt: "" })) }; },
  } as unknown as NoteHost;
  const bump = (path: string) => revs.set(path, (revs.get(path) ?? 0) + 1);
  return { host, notes, bump };
}

test("planReplace needs exactly one match and counts bytes", () => {
  assert.deepEqual(planReplace("é a b", "a", "x"), { ok: true, startByte: 3, endByte: 4, index: 2, text: "x", length: 1 });
  assert.equal(planReplace("a a", "a", "x").ok, false);
  assert.equal(planReplace("abc", "z", "x").ok, false);
});

test("resolvePath finds notes by path, name or name without .md", async () => {
  const { host } = vault({ "Folder/Hub.md": "", "Leaf.md": "" });
  assert.equal(await resolvePath(host, "Folder/Hub.md"), "Folder/Hub.md");
  assert.equal(await resolvePath(host, "hub"), "Folder/Hub.md");
  assert.equal(await resolvePath(host, "[[Leaf]]"), "Leaf.md");
  assert.equal(await resolvePath(host, "Nope"), null);
});

test("resolvePath finds a waiting capture by its title, when only one has it", async () => {
  const titled = (title: string) => `---\ntitle: ${title}\n---\n`;
  const { host } = vault({ "Inbox/202612240905.md": titled("Fix 3/4 inch, issue #5"), "Inbox/202612240905 2.md": titled("Twice"), "Inbox/202612240906.md": titled("Twice"),
    "Inbox/202612240907.md": titled("Hub"), "Folder/Hub.md": "" });
  host.properties = async (source: string) => ({ revision: "r", properties: [["title", /title: (.*)/.exec(source)?.[1] ?? ""]], error: null }) as never;
  assert.equal(await resolvePath(host, "fix 3/4 inch, issue #5"), "Inbox/202612240905.md");
  assert.equal(await resolvePath(host, "[[Fix 3/4 inch, issue #5]]"), "Inbox/202612240905.md");
  assert.equal(await resolvePath(host, "Twice"), null, "two of them: not for us to choose");
  assert.equal(await resolvePath(host, "Hub"), "Folder/Hub.md", "a file of that name comes first");
});

test("resolvePath takes no capture by its title when it was given only some of them", async () => {
  const { host } = vault({ "Inbox/202612250905.md": "---\ntitle: Pay the rent\n---\n", "Folder/Hub.md": "" });
  host.properties = async () => ({ revision: "r", properties: [["title", "Pay the rent"]], error: null }) as never;
  let more = 0;
  host.findPaths = async (_list, asks) => asks.map((ask) => ask.captured ? { paths: ["Inbox/202612250905.md"], total: 1 + more } : { paths: ask.names?.includes("Hub") ? ["Folder/Hub.md"] : [], total: 1 });
  assert.equal(await resolvePath(host, "Pay the rent"), "Inbox/202612250905.md");
  more = 50_000;
  assert.equal(await resolvePath(host, "Pay the rent"), null, "another one may have the same title");
  assert.equal(await resolvePath(host, "Hub"), "Folder/Hub.md");
});

test("read-only mode offers no write tools and refuses writes", async () => {
  const { host, notes } = vault({ "A.md": "one\n" });
  assert.ok(toolSpecs(host, "read").every((tool) => !/create|replace|append|move/.test(tool.name)));
  const result = await runTool({ id: "1", name: "append_to_note", args: { path: "A", text: "two" } }, { host, mode: "read", approve: async () => ({ applied: true, path: "A.md" }) });
  assert.match(result, /turned off/);
  assert.equal(notes.get("A.md"), "one\n");
});

test("a declined change writes nothing", async () => {
  const { host, notes } = vault({ "A.md": "Hello world\n" });
  const result = await runTool({ id: "1", name: "replace_in_note", args: { path: "A", find: "world", replace: "there" } },
    { host, mode: "confirm", approve: async () => ({ applied: false, reason: "declined" }) });
  assert.match(result, /did not apply/);
  assert.equal(notes.get("A.md"), "Hello world\n");
});

test("an applied replace changes only the passage, and Undo restores the bytes", async () => {
  const { host, notes } = vault({ "A.md": "---\ntitle: é\n---\nHello world, and more.\n" });
  let change: ProposedChange | null = null;
  let undo: (() => Promise<void>) | null = null;
  const result = await runTool({ id: "1", name: "replace_in_note", args: { path: "A.md", find: "world", replace: "wide world" } },
    { host, mode: "confirm", approve: async (proposed) => { change = proposed; undo = await proposed.apply(); return { applied: true, path: proposed.preview.path }; } });
  assert.match(result, /Done/);
  assert.equal(change!.title, "Edit A.md");
  assert.equal(notes.get("A.md"), "---\ntitle: é\n---\nHello wide world, and more.\n");
  await undo!();
  assert.equal(notes.get("A.md"), "---\ntitle: é\n---\nHello world, and more.\n");
});

test("a note changed after the proposal is not overwritten", async () => {
  const { host, notes, bump } = vault({ "A.md": "Hello world\n" });
  const result = await runTool({ id: "1", name: "replace_in_note", args: { path: "A", find: "world", replace: "there" } },
    { host, mode: "confirm", approve: async (proposed) => {
      bump("A.md");
      try { await proposed.apply(); return { applied: true, path: "A.md" }; } catch (error) { return { applied: false, reason: (error as Error).message }; }
    } });
  assert.match(result, /changed since this was proposed/);
  assert.equal(notes.get("A.md"), "Hello world\n");
});

test("append adds a separated paragraph; create can be undone", async () => {
  const { host, notes } = vault({ "A.md": "Line" });
  const approve = async (proposed: ProposedChange) => { const undo = await proposed.apply(); (approve as any).undo = undo; return { applied: true as const, path: proposed.preview.path }; };
  await runTool({ id: "1", name: "append_to_note", args: { path: "A", text: "- [ ] task" } }, { host, mode: "confirm", approve });
  assert.equal(notes.get("A.md"), "Line\n\n- [ ] task\n");
  await runTool({ id: "2", name: "create_note", args: { title: "New", folder: "Ideas", body: "# New\n" } }, { host, mode: "confirm", approve });
  assert.equal(notes.get("Ideas/New.md"), "# New\n");
  await (approve as any).undo();
  assert.equal(notes.has("Ideas/New.md"), false);
});

// The store end to end: a fake OpenAI-compatible server and a tiny vault.
function sse(chunks: unknown[]) {
  return new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
}
function toolChunk(id: string, name: string, args: unknown) {
  return { choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] };
}
async function until(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 2));
  assert.ok(check(), "the store did not get there");
}
const entries = () => chatState().conversations[0]?.entries ?? [];
function storeSetup(answers: Response[], writeMode = "confirm") {
  const local = memoryStore();
  (globalThis as any).localStorage = local;
  // Raw, as a device may have kept it (including the old auto-apply mode).
  local.setItem("pkm-ai", JSON.stringify({ provider: "openai", baseUrl: "https://ai.test/v1", model: "m", writeMode }));
  setKeyVault(null);
  resetChatStore();
  const bodies: string[] = [];
  const fetch = (async (_url: string, init: RequestInit) => { bodies.push(String(init.body)); return answers.shift()!; }) as unknown as typeof globalThis.fetch;
  return { bodies, fetch };
}

test("the open note is sent only after the user says yes, and not at all after no", async () => {
  for (const send of [true, false]) {
    const { bodies, fetch } = storeSetup([sse([{ choices: [{ delta: { content: "Hi" }, finish_reason: "stop" }] }])]);
    const { host } = vault({ "Diary.md": "my secret diary" });
    const done = sendMessage({ host, text: "Summarise", note: { path: "Diary.md", source: "my secret diary" }, fetch });
    await until(() => entries().some((entry) => entry.kind === "share"));
    const card = entries().find((entry) => entry.kind === "share") as Extract<Entry, { kind: "share" }>;
    assert.equal(card.destination, "ai.test");
    assert.deepEqual(card.items, [{ label: "The open note", paths: ["Diary.md"], size: 15 }]);
    assert.equal(bodies.length, 0, "nothing sent while the card waits");
    decideShare(card.id, send);
    await done;
    assert.equal(bodies.length, 1);
    assert.equal(bodies[0].includes("my secret diary"), send);
  }
});

test("a proposed change is never written without Apply, even with the old auto-apply setting", async () => {
  const { fetch } = storeSetup([
    sse([toolChunk("c1", "append_to_note", { path: "A", text: "new line" })]),
    sse([{ choices: [{ delta: { content: "Added." }, finish_reason: "stop" }] }]),
  ], "undo");
  const { host, notes } = vault({ "A.md": "Line" });
  const done = sendMessage({ host, text: "Add a line", fetch });
  await until(() => entries().some((entry) => entry.kind === "change"));
  await new Promise((resolve) => setTimeout(resolve, 30));
  const change = entries().find((entry) => entry.kind === "change") as Extract<Entry, { kind: "change" }>;
  assert.equal(change.status, "pending");
  assert.equal(notes.get("A.md"), "Line", "nothing written while the card waits");
  await decideChange(change.id, true);
  await done;
  assert.equal(notes.get("A.md"), "Line\n\nnew line\n");
});

const shareCards = () => entries().filter((entry) => entry.kind === "share") as Extract<Entry, { kind: "share" }>[];
const pendingShare = () => shareCards().find((entry) => entry.status === "pending");
const answer = (text: string) => sse([{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }]);

test("a new provider address asks again before earlier note content goes to it, also after a reload", async () => {
  for (const send of [false, true]) {
    const { bodies, fetch } = storeSetup([answer("Summary."), answer("Again."), answer("Third.")]);
    const { host } = vault({ "Diary.md": "my secret diary" });
    const first = sendMessage({ host, text: "Summarise", note: { path: "Diary.md", source: "my secret diary" }, fetch });
    await until(() => !!pendingShare());
    decideShare(pendingShare()!.id, true);
    await first;
    assert.equal(bodies.length, 1);
    // The user points the app at another server, and the app reloads.
    (globalThis as any).localStorage.setItem("pkm-ai", JSON.stringify({ provider: "openai", baseUrl: "https://other.test/v1/", model: "m", writeMode: "confirm" }));
    reloadChatStore();
    selectChat(chatState().conversations[0].id);
    const second = sendMessage({ host, text: "And the rest?", fetch });
    await until(() => !!pendingShare());
    const card = pendingShare()!;
    assert.equal(card.destination, "other.test");
    assert.equal(card.previous, "ai.test");
    assert.deepEqual(card.items.map((item) => [item.label, item.paths]), [["Earlier: The open note", ["Diary.md"]]]);
    assert.equal(bodies.length, 1, "nothing goes to the new address while the card waits");
    decideShare(card.id, send);
    await second;
    assert.equal(bodies[1].includes("my secret diary"), send, send ? "a yes sends the history" : "a no keeps the note away from the new address");
    assert.equal(bodies[1].includes("Summary."), send, "a no also keeps replies based on it away");
    // Same address again: no new question.
    reloadChatStore();
    selectChat(chatState().conversations[0].id);
    await sendMessage({ host, text: "Thanks", fetch });
    assert.equal(shareCards().filter((entry) => entry.status === "pending").length, 0);
    assert.equal(bodies.length, 3);
  }
});

test("a failed write asks before its note path goes to the model", async () => {
  assert.equal(resultCarriesVaultContent("replace_in_note", "The user did not apply this change (declined)."), false);
  assert.equal(resultCarriesVaultContent("replace_in_note", "Done: Edit Private/Hub.md."), true);
  assert.equal(resultCarriesVaultContent("replace_in_note", "Failed: No note matches “x”."), true);
  for (const send of [false, true]) {
    const { bodies, fetch } = storeSetup([
      sse([toolChunk("c1", "replace_in_note", { path: "Hub", find: "old", replace: "new" })]),
      answer("I could not."),
    ]);
    const { host, bump } = vault({ "Private/Hub.md": "old text" });
    const done = sendMessage({ host, text: "Fix the hub", fetch });
    await until(() => entries().some((entry) => entry.kind === "change"));
    const change = entries().find((entry) => entry.kind === "change")!;
    bump("Private/Hub.md"); // changed elsewhere before Apply: the write fails
    await decideChange(change.id, true);
    await until(() => !!pendingShare());
    const card = pendingShare()!;
    assert.deepEqual(card.items.map((item) => [item.label, item.paths]), [["Outcome of “Edit Private/Hub.md”", ["Private/Hub.md"]]]);
    assert.equal(bodies.length, 1, "the failure waits for consent");
    decideShare(card.id, send);
    await done;
    assert.equal(bodies[1].includes("Private/Hub.md"), send);
  }
});

test("an applied write tells the model nothing about where the note is, also at a new address", async () => {
  const { bodies, fetch } = storeSetup([
    sse([toolChunk("c1", "replace_in_note", { path: "Hub", find: "old", replace: "new" })]),
    answer("Done."), answer("Sure."),
  ]);
  const { host, notes } = vault({ "Private/Hub.md": "old text" });
  const done = sendMessage({ host, text: "Fix the hub", fetch });
  await until(() => entries().some((entry) => entry.kind === "change"));
  await decideChange(entries().find((entry) => entry.kind === "change")!.id, true);
  await done;
  assert.equal(notes.get("Private/Hub.md"), "new text");
  assert.match(bodies[1], /the user applied this change/);
  (globalThis as any).localStorage.setItem("pkm-ai", JSON.stringify({ provider: "openai", baseUrl: "https://other.test/v1", model: "m", writeMode: "confirm" }));
  await sendMessage({ host, text: "Thanks", fetch });
  assert.equal(bodies.length, 3);
  assert.equal(bodies.some((body) => body.includes("Private")), false);
  delete (globalThis as any).localStorage;
});

test("Don't ask writes at once but still asks before text is taken out, undoes its own change, and brings tools by group", async () => {
  const stop = () => sse([{ choices: [{ delta: { content: "Done." }, finish_reason: "stop" }] }]);
  const { bodies, fetch } = storeSetup([
    sse([toolChunk("c1", "append_to_note", { path: "A", text: "new line" })]), stop(),
    sse([toolChunk("c2", "undo_last_change", {})]), stop(),
    sse([toolChunk("c3", "replace_in_note", { path: "A", find: "Line", replace: "" })]), stop(),
    sse([toolChunk("c4", "load_tools", { groups: ["tables"] })]), stop(),
  ], "auto");
  const { host, notes } = vault({ "A.md": "Line" });
  await sendMessage({ host, text: "Add a line", fetch });
  assert.equal(notes.get("A.md"), "Line\n\nnew line\n", "written without a card to press");
  await sendMessage({ host, text: "Undo that", fetch });
  assert.equal(notes.get("A.md"), "Line");

  const removal = sendMessage({ host, text: "Remove the word", fetch });
  const waiting = () => entries().find((entry) => entry.kind === "change" && entry.status === "pending") as Extract<Entry, { kind: "change" }> | undefined;
  await until(() => !!waiting());
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(notes.get("A.md"), "Line", "deleting text waits even so");
  decideChange(waiting()!.id, false);
  await removal;
  assert.equal(notes.get("A.md"), "Line");

  await sendMessage({ host, text: "Now the budget", fetch });
  const offered = (body: string) => (JSON.parse(body) as { tools: { function: { name: string } }[] }).tools.map((tool) => tool.function.name);
  assert.ok(!offered(bodies.at(-2)!).includes("edit_table"), "not before it was asked for");
  assert.ok(offered(bodies.at(-1)!).includes("edit_table"), "with the very next request");
});

test("a passage that occurs more often is changed where the model says, or everywhere", () => {
  const source = "é one\ntwo\none\nthree one\n";
  const many = planReplace(source, "one", "1");
  assert.ok(!many.ok && /3 times, on lines 1, 3, 4\./.test(many.reason), JSON.stringify(many));
  const third = planReplace(source, "one", "1", { line: 3 });
  assert.ok(third.ok && third.text === "1" && third.index === 10 && third.startByte === 11);
  const all = planReplace(source, "one", "1", { all: true });
  assert.ok(all.ok && source.slice(0, all.index) + all.text + source.slice(all.index + all.length) === "é 1\ntwo\n1\nthree 1\n");
  assert.equal(planReplace(source, "one", "1", { line: 2 }).ok, false);
  assert.equal(planReplace("one one\n", "one", "1", { line: 1 }).ok, false);
  assert.equal(planReplace("x\none\n", "one", "1", { line: 12, before: 10 }).ok, true, "lines are those of the whole note");
});

test("a long note is read in parts that join without a gap, and words are looked up in it", () => {
  const source = Array.from({ length: 3_000 }, (_, index) => `Line ${index + 1} of it (#${index})`).join("\n");
  const read: string[] = [];
  for (let from: number | undefined = 1; from;) {
    const part = readPart(source, { from_line: from });
    assert.ok(part.length < 20_200);
    read.push(part.slice(part.indexOf("\n") + 1));
    from = Number(/from_line (\d+)/.exec(part.split("\n")[0])?.[1]) || undefined;
  }
  assert.equal(read.join("\n"), source);
  assert.match(readPart(source, { find: "line 2000 " }), /^1 of 3000 lines have it: 2000\.\n\n\[lines 1998–2002\]\nLine 1998/);
  assert.match(readPart(source, { find: "of it" }), /^3000 of 3000 lines have it: 1, 2, .* and 2980 more\. The first \d+ are shown\./);
  assert.match(readPart(source, { find: "nowhere" }), /none of the 3000 lines/);
  assert.equal(readPart("short\n"), "short\n");
  assert.ok(readPart(`${"x".repeat(50_000)}\nend`).includes("read on with from_line 2"), "one line longer than a part does not stop the reading");
});

test("a call that was stopped or cut off by a crash is answered, so the chat goes on", async () => {
  const call = (id: string) => ({ id, name: "read_note", args: { path: "A" } });
  const turns: ChatTurn[] = [
    { role: "tool", callId: "lost", name: "read_note", result: "of nothing" },
    { role: "user", text: "Look" },
    { role: "assistant", text: "", toolCalls: [call("one"), call("two")] },
    { role: "tool", callId: "one", name: "read_note", result: "first" },
    { role: "user", text: "Go on" },
    { role: "assistant", text: "" },
    { role: "assistant", text: "", toolCalls: [call("three")] },
  ];
  const whole = wholeTurns(turns);
  assert.deepEqual(whole.map((turn) => turn.role === "tool" ? `${turn.callId}: ${turn.result}` : turn.role),
    ["user", "assistant", "one: first", `two: ${UNFINISHED}`, "user", "assistant", `three: ${UNFINISHED}`]);
  assert.deepEqual(wholeTurns(whole), whole, "a whole chat stays as it is");
  for (const provider of ["openai", "anthropic"] as const) {
    let body = "";
    const fetch = (async (_url: string, init: RequestInit) => { body = String(init.body); return sse([]); }) as unknown as typeof globalThis.fetch;
    for await (const _ of streamChat({ config: { ...readAiConfig(), provider, baseUrl: "https://ai.test", model: "m" }, key: "", system: "", turns, tools: [], fetch })) { /* only what is sent counts */ }
    assert.equal(body.split("This did not finish").length - 1, 2, provider);
    assert.ok(!body.includes("of nothing"));
  }
});

test("a long chat refused with a plain 400 says that it is too long", async () => {
  const refuse = (async () => new Response("{}", { status: 400 })) as unknown as typeof globalThis.fetch;
  const ask = async (text: string) => { for await (const _ of streamChat({ config: { ...readAiConfig(), provider: "openai", baseUrl: "https://ai.test", model: "m" }, key: "", system: "", turns: [{ role: "user", text }], tools: [], fetch: refuse })) { /* refused */ } };
  await assert.rejects(ask("short"), /answered 400/);
  await assert.rejects(ask("long ".repeat(70_000)), /too long for this model/);
});
