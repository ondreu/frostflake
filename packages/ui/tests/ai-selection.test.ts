import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { attachmentName } from "../src/ai-attachments.ts";
import { writeAiConfig, type AiConfig } from "../src/ai-config.ts";
import { currentConversation, decideChange, resetChatStore, sendMessage, undoChange, type Entry } from "../src/ai-chat-store.ts";
import type { NoteHost, Snapshot } from "../src/host.ts";

// A skill on selected text may write only there, whatever the model asks for.

const local = "http://localhost:11434/v1";
const SOURCE = "# Plán\n\nAhoj světe, tohle je první.\n\nTen druhý odstavec zůstane.\n\nAhoj světe na konci.\n";
const PICKED = "Ahoj světe, tohle je první.";
const size = (text: string) => new TextEncoder().encode(text).length;
const bytesOf = (text: string) => { const start = size(SOURCE.slice(0, SOURCE.indexOf(text))); return { start, end: start + size(text), revision: rev(SOURCE) }; };
const rev = (text: string) => createHash("sha1").update(text).digest("hex");

const sse = (...events: unknown[]) => new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { status: 200 });
const say = (text: string) => sse({ choices: [{ delta: { content: text } }] });
const tool = (id: string, name: string, args: unknown) => sse({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] });

function vault(extra: Record<string, string> = {}) {
  const files = new Map(Object.entries({ "A.md": SOURCE, "B.md": "Another note.\n", ...extra }));
  const wrote: string[] = [];
  const host = {
    listPaths: async () => [...files.keys()],
    readNote: async (path: string) => { if (!files.has(path)) throw new Error("none"); return { path, source: files.get(path)!, revision: rev(files.get(path)!) } as Snapshot; },
    editNote: async ({ path, revision, patches }: { path: string; revision: string; patches: { startByte: number; endByte: number; replacement: string }[] }) => {
      let bytes = Buffer.from(files.get(path)!);
      assert.equal(revision, rev(files.get(path)!));
      for (const patch of [...patches].sort((a, b) => b.startByte - a.startByte)) bytes = Buffer.concat([bytes.subarray(0, patch.startByte), Buffer.from(patch.replacement), bytes.subarray(patch.endByte)]);
      files.set(path, bytes.toString()); wrote.push(path);
      return { path, source: files.get(path)!, revision: rev(files.get(path)!) } as Snapshot;
    },
    createNote: async ({ title }: { title: string }) => { wrote.push(title); files.set(`${title}.md`, ""); return { path: `${title}.md`, revision: "" }; },
    moveNote: async (path: string) => { wrote.push(path); return { path, revision: "" }; },
    deleteNote: async ({ path }: { path: string }) => { wrote.push(path); return {}; },
  } as unknown as NoteHost;
  return { host, files, wrote };
}

function answers(list: Response[], config: Partial<AiConfig> = {}) {
  const map = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value), removeItem: (key: string) => void map.delete(key) };
  resetChatStore();
  writeAiConfig({ provider: "openai", baseUrl: local, model: "m", writeMode: "auto", shareMode: "never", shareAddress: local, ...config });
  const bodies: string[] = [];
  return { bodies, run: (async (_url: string, init: RequestInit) => { bodies.push(String(init.body)); return list.shift() ?? say("done"); }) as unknown as typeof fetch };
}
const of = <K extends Entry["kind"]>(kind: K) => currentConversation()!.entries.filter((entry): entry is Extract<Entry, { kind: K }> => entry.kind === kind);
const translate = { name: "translate", instruction: "Translate into Czech." };
const start = (host: NoteHost, run: typeof fetch, at: unknown = bytesOf(PICKED), text = PICKED) =>
  sendMessage({ host, text: "", skill: translate, fetch: run, attachments: [{ kind: "selection", path: "A.md", text, at: at as never }] });

test("whatever the model asks for, only the selected bytes change", async () => {
  const { host, files, wrote } = vault();
  const { bodies, run } = answers([
    tool("1", "replace_in_note", { path: "A.md", find: SOURCE, replace: "All of it, translated." }),
    tool("2", "replace_in_note", { path: "A.md", find: "Ten druhý odstavec zůstane.", replace: "Changed." }),
    tool("3", "append_to_note", { path: "A.md", text: "More." }),
    tool("4", "create_note", { title: "New", body: "x" }),
    tool("5", "move_note", { path: "A.md", new_path: "C.md" }),
    tool("6", "replace_in_note", { path: "B.md", find: "Another", replace: "Changed" }),
    tool("7", "replace_in_note", { path: "A.md", find: PICKED, replace: "Hello world, this is the first." }),
    say("Done."),
  ]);
  await start(host, run);
  assert.equal(files.get("A.md"), SOURCE.replace(PICKED, "Hello world, this is the first."));
  assert.deepEqual(wrote, ["A.md"], "one write, and no other");
  assert.equal(files.get("B.md"), "Another note.\n");
  assert.equal(files.size, 2);
  assert.match(bodies[1], /may change only the text the user selected/);
  assert.doesNotMatch(bodies[0], /append_to_note|create_note|move_note/, "tools it cannot use are not offered");
});

test("the same words elsewhere in the note are never meant", async () => {
  const { host, files } = vault();
  const { run } = answers([tool("1", "replace_in_note", { path: "A.md", find: "Ahoj světe", replace: "Hello world" }), say("Done.")]);
  await start(host, run);
  assert.equal(files.get("A.md"), SOURCE.replace("Ahoj světe", "Hello world"), "the first, which is in the selection");
});

test("the limit stays for the next message and moves with each change and its undo", async () => {
  const { host, files } = vault();
  const { run } = answers([
    say("Which language?"),
    tool("1", "replace_in_note", { path: "A.md", find: PICKED, replace: "Hello. This is a much longer first paragraph." }), say("Done."),
    tool("2", "replace_in_note", { path: "A.md", find: "much ", replace: "" }),
    tool("3", "replace_in_note", { path: "A.md", find: "druhý", replace: "second" }), say("Done."),
    tool("4", "replace_in_note", { path: "A.md", find: "první", replace: "1." }), say("Done."),
  ]);
  await start(host, run);
  await sendMessage({ host, text: "English", fetch: run });
  let over = false;
  const removing = sendMessage({ host, text: "Shorter, and the rest", fetch: run }).finally(() => { over = true; });
  while (!over) {
    const waiting = of("change").find((entry) => entry.status === "pending");
    if (waiting) await decideChange(waiting.id, true);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  await removing;
  assert.equal(files.get("A.md"), SOURCE.replace(PICKED, "Hello. This is a longer first paragraph."));
  for (const entry of of("change").reverse()) await undoChange(entry.id);
  assert.equal(files.get("A.md"), SOURCE);
  await sendMessage({ host, text: "Again", fetch: run });
  assert.equal(files.get("A.md"), SOURCE.replace("první", "1."));
});

test("typing elsewhere moves the limit along; when the text cannot be told apart nothing is written", async () => {
  const { host, files } = vault();
  const change = () => tool("1", "replace_in_note", { path: "A.md", find: PICKED, replace: "Hello." });
  const { run } = answers([say("Which language?"), change(), say("Done.")]);
  await start(host, run);
  files.set("A.md", `Typed since.\n\n${SOURCE}`);
  await sendMessage({ host, text: "English", fetch: run });
  assert.equal(files.get("A.md"), `Typed since.\n\n${SOURCE.replace(PICKED, "Hello.")}`);

  const twice = vault({ "A.md": `${PICKED}\n\n${PICKED}\n` });
  const second = answers([change(), say("Done.")]);
  await start(twice.host, second.run, null);
  assert.deepEqual(twice.wrote, [], "the place was not known, so it does not fall back to the note");
  assert.match(second.bodies[1], /cannot be found/);
});

test("the model gets the note's own Markdown, and Source view's line ends do not matter", async () => {
  const source = "One\r\n\r\n**Bold** words\r\nTwo\r\n";
  const { host, files } = vault({ "A.md": source });
  const { bodies, run } = answers([tool("1", "replace_in_note", { path: "A.md", find: "**Bold** words\r\nTwo", replace: "Changed" }), say("Done.")]);
  await sendMessage({ host, text: "", skill: translate, fetch: run, attachments: [{ kind: "selection", path: "A.md", text: "**Bold** words\nTwo", before: "One\n\n" }] });
  assert.match(bodies[0], /\*\*Bold\*\* words/);
  assert.equal(files.get("A.md"), "One\r\n\r\nChanged\r\n");
});

test("a chat says it is about selected text, with its first words", () => {
  assert.equal(attachmentName({ kind: "selection", path: "A.md", text: "## Short one" }), "Selected text: “Short one”");
  assert.equal(attachmentName({ kind: "selection", path: "A.md", text: "A much longer passage that goes on and on for a while" }), "Selected text: “A much longer passage that goes on and…”");
});
