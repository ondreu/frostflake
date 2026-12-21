import assert from "node:assert/strict";
import { test } from "node:test";
import { aiReady, DEFAULT_AI_CONFIG, readAiConfig, readAiKey, redactKey, writeAiConfig, writeAiKey, type AiConfig } from "../src/ai-config.ts";
import { runAgent, systemPrompt, withNote } from "../src/ai-agent.ts";
import { ProviderError, sseData, streamChat, type StreamEvent } from "../src/ai-providers.ts";
import { planReplace, resolvePath, runTool, toolSpecs, type ProposedChange } from "../src/ai-tools.ts";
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

test("the key is kept apart from the config and never in it", () => {
  const store = memoryStore();
  writeAiConfig({ provider: "anthropic", baseUrl: " https://api.example ", model: "m" }, store);
  writeAiKey("sk-secret-123", store);
  const saved = store.map.get("pkm-ai") ?? "";
  assert.doesNotMatch(saved, /sk-secret/);
  assert.equal(readAiConfig(store).baseUrl, "https://api.example");
  assert.equal(readAiKey(store), "sk-secret-123");
  writeAiKey("", store);
  assert.equal(readAiKey(store), "");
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
    { type: "text", delta: "Hel" }, { type: "text", delta: "lo" },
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

test("prompt and attached note", () => {
  assert.match(systemPrompt("read", "2026-12-21", []), /Writing is turned off/);
  assert.match(withNote("hi", { path: "A.md", source: "body" }), /<note path="A.md">\nbody\n<\/note>\n\nhi$/);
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
  return { host, notes, bump: (path: string) => revs.set(path, (revs.get(path) ?? 0) + 1) };
}

test("planReplace needs exactly one match and counts bytes", () => {
  assert.deepEqual(planReplace("é a b", "a", "x"), { ok: true, startByte: 3, endByte: 4, index: 2 });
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
