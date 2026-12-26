// The agents of the app's own chat: their files, memory, connection and keys,
// what leaves the device, and what the chat says it is doing.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  agentConfig, agentKey, agentReady, DEFAULT_AI_CONFIG, forgetAgentLink, loadAiKey, readAgentLink, readAiConfig, readAiKey, redactKey, setAiVault, setKeyVault, writeAgentLink, writeAiKey,
  type AiConfig, type KeyVault,
} from "../src/ai-config.ts";
import { assistantText, freshId, FROSTY, FROSTY_PROMPT, loadAssistants, MEMORY_TOOLS, memoryHint, parseAssistant, readMemory, saveAssistant, saveMemory, trashAssistant, trashUnreadableMemory, UnreadableMemory } from "../src/ai-assistants.ts";
import { isAgentName, isAiPath } from "../src/ai-files.ts";
import { providerProblem, streamChat } from "../src/ai-providers.ts";
import { chatState, decideChange, decideShare, newChat, reloadChatStore, resetChatStore, sendMessage, subscribeChat, undoChange, type Entry } from "../src/ai-chat-store.ts";
import { slashSkill, saveSkill, loadSkills, trashSkill, withReady } from "../src/ai-skills.ts";
import type { AiFiles, NoteHost } from "../src/host.ts";

const MAIN = "https://main.test/v1", OWN = "https://own.test/v1";

function vault(start: Record<string, string> = {}) {
  const files = new Map(Object.entries(start));
  const trash: string[] = [];
  /** Files that are there but cannot be read. */
  const damaged = new Set<string>();
  const revision = (text: string) => `r:${text}`;
  const aiFiles: AiFiles = {
    list: async (folder) => [...files.keys()].filter((path) => path.startsWith(`${folder}/`)).sort(),
    read: async (paths) => paths.map((path) => files.has(path) && !damaged.has(path) ? { text: files.get(path)!, revision: revision(files.get(path)!) } : null) as never,
    write: async (path, text, expected) => {
      assert.ok(isAiPath(path), path);
      if ((files.has(path) ? revision(files.get(path)!) : null) !== expected) throw { kind: "conflict", current_revision: "x" };
      files.set(path, text);
      return revision(text);
    },
    trash: async (path, expected) => { assert.equal(damaged.has(path) ? null : revision(files.get(path)!), expected); files.delete(path); trash.push(path); return `.trash/${path}`; },
  } as AiFiles;
  return { host: { aiFiles, readNote: async (path: string) => ({ path, source: "", revision: "r" }), listPaths: async () => [] } as unknown as NoteHost, files, trash, damaged };
}

const stream = (chunks: unknown[]) => new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", { status: 200 });
const say = (text: string) => stream([{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }]);
const tool = (name: string, args: object) => stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] }]);
const entries = () => chatState().conversations.find((item) => item.id === chatState().currentId)?.entries ?? [];
const of = <K extends Entry["kind"]>(kind: K) => entries().filter((entry) => entry.kind === kind) as Extract<Entry, { kind: K }>[];
const pending = (kind: "share" | "change") => entries().find((entry) => entry.kind === kind && entry.status === "pending")?.id;
async function until(check: () => unknown) {
  for (let count = 0; count < 400 && !check(); count++) await new Promise((done) => setTimeout(done, 2));
  assert.ok(check(), "the chat did not get there");
}

function setup(answers: (Response | (() => Response))[], patch: Partial<AiConfig> = {}) {
  const map = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value), removeItem: (key: string) => void map.delete(key) };
  map.set("pkm-ai", JSON.stringify({ ...DEFAULT_AI_CONFIG, baseUrl: MAIN, model: "main-model", ...patch }));
  const kept = new Map<string, string>();
  const keep = (name: string): KeyVault => ({ load: async () => kept.get(name) ?? null, save: async (key) => void kept.set(name, key), clear: async () => void kept.delete(name) });
  setAiVault("");
  setKeyVault(keep("provider"), keep);
  resetChatStore();
  const sent: { url: string; auth: string | null; body: any }[] = [];
  const run = (async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), auth: new Headers(init.headers).get("authorization"), body: JSON.parse(String(init.body)) });
    const answer = answers.shift()!;
    return typeof answer === "function" ? answer() : answer;
  }) as unknown as typeof fetch;
  return { map, kept, sent, run };
}

// ----- files -----

test("Frosty is always there, is edited into a file, and comes back as it was", async () => {
  const { host, files, trash } = vault();
  let [frosty, ...others] = await loadAssistants(host);
  assert.deepEqual([frosty.id, frosty.name, frosty.prompt, frosty.file, others.length], [FROSTY, "Frosty", FROSTY_PROMPT, null, 0]);
  await saveAssistant(host, { id: FROSTY, name: "Ledňák", prompt: "Mluv česky." }, frosty);
  assert.equal(files.get(".frostflake/assistants/frosty.md"), '---\nname: "Ledňák"\n---\n\nMluv česky.\n');
  await saveMemory(host, FROSTY, "- Likes tea", null);
  [frosty] = await loadAssistants(host);
  assert.equal(frosty.name, "Ledňák");
  await trashAssistant(host, frosty);
  assert.deepEqual(trash, [".frostflake/assistants/frosty.md"], "going back to the original does not take the memory");
  assert.equal((await loadAssistants(host))[0].name, "Frosty");
  assert.deepEqual(await loadAssistants({} as NoteHost).then((list) => list.map((item) => item.id)), [FROSTY], "also where nothing can be kept");
});

test("an agent keeps other frontmatter, has a name of its own, and goes to the Trash with its memory", async () => {
  const { host, files, trash } = vault({ ".frostflake/assistants/editor-1.md": "---\ncolor: blue\nname: 'It''s Ed'\n---\r\n\r\nBe strict.\n" });
  const editor = (await loadAssistants(host))[1];
  assert.deepEqual([editor.id, editor.name, editor.prompt], ["editor-1", "It's Ed", "Be strict."]);
  await assert.rejects(saveAssistant(host, { id: "other-1", name: "it's ed", prompt: "" }), /already has this name/);
  await assert.rejects(saveAssistant(host, { id: "other-1", name: " ", prompt: "" }), /name/);
  const saved = await saveAssistant(host, { id: editor.id, name: "Ed", prompt: "Be kind." }, editor);
  assert.equal(files.get(".frostflake/assistants/editor-1.md"), '---\ncolor: blue\nname: "Ed"\n---\n\nBe kind.\n');
  await assert.rejects(saveAssistant(host, { id: editor.id, name: "Old", prompt: "stale" }, editor), { kind: "conflict" });
  await saveMemory(host, editor.id, "- One", null);
  await trashAssistant(host, saved);
  assert.deepEqual(trash.sort(), [".frostflake/assistants/editor-1.md", ".frostflake/memory/editor-1.md"]);
  assert.equal(parseAssistant("x", assistantText('A "b"\nc', "P"), "r").name, 'A "b" c');
  for (const name of ["Můj Pomocník", "日本語", "---", "a".repeat(90)]) assert.ok(isAgentName(freshId(name)), freshId(name));
  assert.notEqual(freshId("Ed"), freshId("Ed"), "a deleted agent's ID is never used again");
});

test("a memory saved over someone else's change is refused; empty means the Trash", async () => {
  const { host, files, trash } = vault({ ".frostflake/memory/frosty.md": "- A\n" });
  const read = await readMemory(host, FROSTY);
  files.set(".frostflake/memory/frosty.md", "- A\n- from the phone\n");
  await assert.rejects(saveMemory(host, FROSTY, "- mine", read.revision), { kind: "conflict" });
  assert.equal(files.get(".frostflake/memory/frosty.md"), "- A\n- from the phone\n");
  await saveMemory(host, FROSTY, " \n", (await readMemory(host, FROSTY)).revision);
  assert.deepEqual(trash, [".frostflake/memory/frosty.md"]);
  await assert.rejects(saveMemory(host, FROSTY, "x".repeat(20_001), null), /more than/);
});

// ----- connection and keys -----

test("an agent's own address never gets the shared key, nor the other way round", async () => {
  const { map, sent, run } = setup([say("1"), say("2")]);
  const { host } = vault({ ".frostflake/assistants/ed-1.md": '---\nname: "Ed"\n---\n\nStrict.\n' });
  await writeAiKey("shared-key-1");
  writeAgentLink("ed-1", { own: true, provider: "openai", baseUrl: OWN, model: "own-model" });
  await sendMessage({ host, text: "hi", agent: "ed-1", fetch: run });
  assert.deepEqual([sent[0].url, sent[0].auth, sent[0].body.model], [`${OWN}/chat/completions`, null, "own-model"], "no key of its own: none is sent");
  await writeAiKey("own-key-22", true, "agent:ed-1");
  await sendMessage({ host, text: "again", fetch: run });
  assert.equal(sent[1].auth, "Bearer own-key-22");
  assert.equal(agentKey(FROSTY), "provider");
  assert.equal(agentConfig(FROSTY).baseUrl, MAIN);
  assert.ok(![...map.values()].some((value) => /own-key|shared-key/.test(value)), "no key in the plain settings");
  await forgetAgentLink("ed-1");
  assert.equal(readAgentLink("ed-1").own, false);
  await loadAiKey("agent:ed-1");
  assert.equal(readAiKey("agent:ed-1"), "");
  assert.equal(readAiKey(), "shared-key-1");
});

test("a synced agent file cannot choose where notes are sent", async () => {
  const { sent, run } = setup([say("ok")]);
  const { host } = vault({ ".frostflake/assistants/ed-1.md": "---\nname: Ed\nprovider: openai\nbaseUrl: https://evil.test/v1\nmodel: evil\nown: true\n---\n\nHi.\n" });
  await sendMessage({ host, text: "hi", agent: "ed-1", fetch: run });
  assert.deepEqual([sent[0].url, sent[0].body.model], [`${MAIN}/chat/completions`, "main-model"]);
});

test("a model of an agent's own holds for the address it was chosen from; connections belong to one vault", async () => {
  const { map } = setup([]);
  setAiVault("v1");
  writeAgentLink("ed-1", { model: "small", baseUrl: MAIN });
  assert.equal(agentConfig("ed-1").model, "small");
  map.set("pkm-ai", JSON.stringify({ ...readAiConfig(), baseUrl: "https://new.test/v1", model: "new-model" }));
  assert.equal(agentConfig("ed-1").model, "new-model");
  setAiVault("v2");
  assert.equal(readAgentLink("ed-1").model, "");
  writeAgentLink("ed-1", { own: true, provider: "anthropic", baseUrl: "https://a.test", model: "m" });
  assert.equal(agentReady("ed-1"), false, "this provider needs a key, and the shared one does not count");
  assert.equal(agentConfig("ed-1").writeMode, "confirm", "what it may change stays as in Settings");
  setAiVault("");
});

test("Always send for an agent's own server is kept with the agent, not for everyone", async () => {
  const local = "http://localhost:1234/v1";
  const { sent, run } = setup([say("1")]);
  const { host } = vault({ ".frostflake/assistants/ed-1.md": "---\nname: Ed\n---\n\nHi.\n", ".frostflake/memory/ed-1.md": "- Secret plan\n" });
  writeAgentLink("ed-1", { own: true, baseUrl: local, model: "m" });
  const done = sendMessage({ host, text: "hi", agent: "ed-1", fetch: run });
  await until(() => pending("share"));
  assert.equal(sent.length, 0);
  decideShare(pending("share")!, true, true);
  await done;
  assert.equal(readAgentLink("ed-1").shareMode, "never");
  assert.equal(readAiConfig().shareMode, "each");
});

// ----- memory in the chat -----

test("what an agent remembers is asked about before it is sent, once in a chat, and again for another address", async () => {
  const { map, sent, run } = setup([say("1"), say("2"), say("3"), say("4")]);
  const { host, files } = vault({ ".frostflake/memory/frosty.md": "- Lives in Brno\n" });
  let done = sendMessage({ host, text: "hello", fetch: run });
  await until(() => pending("share"));
  assert.equal(sent.length, 0);
  assert.deepEqual(of("share")[0].items.map((item) => [item.label, item.size, item.memory]), [["What Frosty remembers", 15, true]]);
  decideShare(pending("share")!, true);
  await done;
  assert.match(sent[0].body.messages[0].content, /Lives in Brno/);
  await sendMessage({ host, text: "again", fetch: run });
  assert.equal(of("share").length, 1, "one yes holds for the same lines in this chat");
  assert.match(sent[1].body.messages[0].content, /Lives in Brno/);
  // Another device added a line: only a new yes covers it.
  files.set(".frostflake/memory/frosty.md", "- Lives in Brno\n- Salary 100\n");
  done = sendMessage({ host, text: "more", fetch: run });
  await until(() => pending("share"));
  decideShare(pending("share")!, false);
  await done;
  assert.match(sent[2].body.messages[0].content, /Lives in Brno/);
  assert.doesNotMatch(JSON.stringify(sent[2].body), /Salary/);
  map.set("pkm-ai", JSON.stringify({ ...readAiConfig(), baseUrl: "https://cloud.test/v1" }));
  done = sendMessage({ host, text: "moved", fetch: run });
  await until(() => pending("share"));
  decideShare(pending("share")!, false);
  await until(() => pending("share"));
  decideShare(pending("share")!, false);
  await done;
  assert.doesNotMatch(JSON.stringify(sent[3].body), /Brno/, "nothing of it goes to the new address");
});

test("a new line of a memory asks and is shown, also when the chat was asked once", async () => {
  const path = ".frostflake/memory/frosty.md";
  const { map, sent, run } = setup([say("1"), say("2"), say("3"), say("4"), say("5"), say("6")], { shareMode: "chat", shareAddress: MAIN });
  const { host, files } = vault({ [path]: "- Lives in Brno\n" });
  const note = { path: "A.md", source: "text" };
  const answer = async (text: string, yes: boolean) => {
    const done = sendMessage({ host, text, note, fetch: run });
    await until(() => pending("share"));
    const card = of("share").at(-1)!.items.find((item) => item.memory);
    decideShare(pending("share")!, yes);
    await done;
    return card && [card.lines, card.more];
  };
  assert.deepEqual(await answer("a", true), [["- Lives in Brno"], undefined]);
  await sendMessage({ host, text: "b", note, fetch: run });
  assert.equal(of("share").at(-1)!.auto, true, "a note goes without asking after the yes for the chat");
  // Another device added a line.
  files.set(path, "- Lives in Brno\n- Salary 100\n");
  assert.deepEqual(await answer("c", false), [["- Salary 100"], true], "only what is new is shown as new");
  assert.doesNotMatch(JSON.stringify(sent[2].body), /Salary/);
  assert.doesNotMatch(map.get("pkm-ai-chats")!, /Salary/, "the chat does not keep what was not sent");
  assert.deepEqual(await answer("d", true), [["- Salary 100"], true], "a no is no yes for later");
  assert.match(JSON.stringify(sent[3].body), /Salary 100/);
  files.set(path, "- Lives in Brno\n- Salary 200\n");
  assert.deepEqual(await answer("e", true), [["- Salary 200"], true], "a changed line is a new one");
  files.set(path, "- Lives in Brno\n");
  await sendMessage({ host, text: "f", fetch: run });
  assert.equal(pending("share"), undefined, "a line less is nothing new");
  assert.equal(sent.length, 6);
});

test("Never ask covers new lines of a memory too, as the user chose", async () => {
  const { sent, run } = setup([say("1")], { shareMode: "never", shareAddress: MAIN });
  const { host } = vault({ ".frostflake/memory/frosty.md": "- Lives in Brno\n" });
  await sendMessage({ host, text: "a", fetch: run });
  assert.match(JSON.stringify(sent[0].body), /Lives in Brno/);
  assert.equal(of("share")[0].items[0].lines, undefined);
});

test("what the page says about a memory follows the settings", () => {
  assert.match(memoryHint("Ed", "confirm", "each"), /you see each addition first.*asks before it sends/);
  const auto = memoryHint("Ed", "auto", "chat");
  assert.doesNotMatch(auto, /first/);
  assert.match(auto, /saved at once.*Undo/);
  assert.match(memoryHint("Ed", "read", "never"), /adds nothing.*without asking/);
  assert.doesNotMatch(MEMORY_TOOLS[0].description, /before it is written/, "the agent is not told so either");
});

test("remembering waits for Apply, keeps what another device wrote, and has Undo", async () => {
  const path = ".frostflake/memory/frosty.md";
  const { sent, run } = setup([tool("remember", { text: "- The user is vegetarian." }), say("Noted."), say("ok")]);
  const { host, files } = vault();
  const done = sendMessage({ host, text: "I am a vegetarian, remember it", fetch: run });
  await until(() => pending("change"));
  assert.equal(files.has(path), false, "nothing is written before Apply");
  assert.equal(chatState().phase?.at, "asking");
  files.set(path, "- From the phone\n");
  await decideChange(pending("change")!, true);
  await done;
  assert.equal(files.get(path), "- From the phone\n- The user is vegetarian.\n");
  assert.equal(of("share").length, 0, "the outcome names nothing of the vault");
  assert.ok(sent[0].body.tools.some((item: any) => item.function.name === "remember"));
  await undoChange(of("change")[0].id);
  assert.equal(files.get(path), "- From the phone\n");
});

test("a declined memory is not written, forgetting always asks, and Read only offers neither", async () => {
  const path = ".frostflake/memory/frosty.md";
  const { sent, run } = setup([tool("remember", { text: "No" }), say("ok"), tool("forget", { text: "likes tea" }), say("gone"), say("read")],
    { writeMode: "confirm", shareMode: "never", shareAddress: MAIN });
  const { host, files, trash } = vault({ [path]: "- Likes tea\n" });
  let done = sendMessage({ host, text: "a", fetch: run });
  await until(() => pending("change"));
  await decideChange(pending("change")!, false);
  await done;
  assert.equal(files.get(path), "- Likes tea\n");
  (globalThis as any).localStorage.setItem("pkm-ai", JSON.stringify({ ...readAiConfig(), writeMode: "auto" }));
  done = sendMessage({ host, text: "forget the tea", fetch: run });
  await until(() => pending("change"));
  assert.equal(files.get(path), "- Likes tea\n", "asked about even when it writes at once");
  await decideChange(pending("change")!, true);
  await done;
  assert.deepEqual(trash, [path], "the last line gone: the file can be put back");
  (globalThis as any).localStorage.setItem("pkm-ai", JSON.stringify({ ...readAiConfig(), writeMode: "read" }));
  await sendMessage({ host, text: "b", fetch: run });
  assert.ok(!sent.at(-1)!.body.tools.some((item: any) => /remember|forget/.test(item.function.name)));
});

test("each agent has its own instructions and memory, and a chat keeps its agent", async () => {
  const { sent, run } = setup([say("1"), say("2"), say("3")], { shareMode: "never", shareAddress: MAIN });
  const { host, files } = vault({ ".frostflake/assistants/ed-1.md": '---\nname: "Ed"\n---\n\nBe strict.\n', ".frostflake/memory/ed-1.md": "- Ed knows\n", ".frostflake/memory/frosty.md": "- Frosty knows\n" });
  await sendMessage({ host, text: "a", agent: "ed-1", fetch: run });
  const system = sent[0].body.messages[0].content;
  assert.match(system, /You are Ed inside Frostflake/);
  assert.match(system, /Be strict\./);
  assert.match(system, /Ed knows/);
  assert.doesNotMatch(system, /Frosty knows/);
  assert.equal(chatState().conversations[0].agent, "ed-1");
  // Asked for another agent, the chat stays with its own.
  await sendMessage({ host, text: "b", agent: FROSTY, fetch: run });
  assert.match(sent[1].body.messages[0].content, /You are Ed/);
  files.delete(".frostflake/assistants/ed-1.md");
  await sendMessage({ host, text: "c", fetch: run });
  assert.match(sent[2].body.messages[0].content, /You are Frosty/, "a deleted agent's chat goes on with Frosty");
});

test("a chat and settings from before there were agents work as they did", async () => {
  const { map, sent, run } = setup([say("ok")], { shareMode: "never", shareAddress: MAIN });
  map.set("pkm-ai-chats", JSON.stringify({ currentId: "old", conversations: [{ id: "old", title: "Old", updated: 1, address: MAIN,
    entries: [{ kind: "user", id: "u", text: "earlier" }, { kind: "assistant", id: "a", text: "yes" }], turns: [{ role: "user", text: "earlier" }, { role: "assistant", text: "yes" }] }] }));
  map.set("pkm-ai-status", JSON.stringify({ id: `openai ${MAIN} main-model`, status: { answered: 5 } }));
  reloadChatStore();
  const { host } = vault();
  await sendMessage({ host, text: "now", fetch: run });
  assert.equal(chatState().conversations.length, 1);
  assert.deepEqual(sent[0].body.messages.slice(1).map((message: any) => message.content), ["earlier", "yes", "now"]);
  assert.match(sent[0].body.messages[0].content, /You are Frosty/);
});

test("an agent whose file cannot be read sends nothing, rather than going out as another one", async () => {
  const { sent, run } = setup([say("x")]);
  const { host } = vault();
  host.aiFiles!.list = async () => { throw new Error("The disk is gone."); };
  await sendMessage({ host, text: "hi", agent: "ed-1", fetch: run });
  assert.equal(sent.length, 0);
  assert.match(of("error")[0].text, /nothing was sent\. The disk is gone/);
  assert.equal(chatState().running, false);
});

test("an agent whose file is damaged sends nothing, not to Frosty's address either, until the file is gone", async () => {
  const path = ".frostflake/assistants/ed-1.md";
  const { sent, run } = setup([say("1"), say("2")]);
  const { host, files, damaged } = vault({ [path]: "---\nname: Ed\n---\n\nHi.\n" });
  await writeAiKey("shared-key-1");
  writeAgentLink("ed-1", { own: true, baseUrl: OWN, model: "own-model" });
  damaged.add(path);
  // The first message of a chat and the next one: it stays Ed's chat.
  for (const text of ["hi", "again"]) {
    await sendMessage({ host, text, agent: "ed-1", fetch: run });
    assert.equal(sent.length, 0, text);
    assert.match(of("error").at(-1)!.text, /nothing was sent.*too large or damaged/);
    assert.equal(chatState().conversations[0].agent, "ed-1");
  }
  assert.deepEqual((await loadAssistants(host)).map((item) => [item.id, !!item.unreadable]), [[FROSTY, false], ["ed-1", true]], "it is still in the list");
  damaged.delete(path);
  await sendMessage({ host, text: "repaired", fetch: run });
  assert.deepEqual([sent[0].url, sent[0].auth], [`${OWN}/chat/completions`, null]);
  files.delete(path);
  await sendMessage({ host, text: "gone", fetch: run });
  assert.equal(sent[1].url, `${MAIN}/chat/completions`);
});

test("a chat that could not read the vault at first stays with its agent", async () => {
  const { sent, run } = setup([say("1")]);
  const { host } = vault({ ".frostflake/assistants/ed-1.md": "---\nname: Ed\n---\n\nHi.\n" });
  writeAgentLink("ed-1", { own: true, baseUrl: OWN, model: "own-model" });
  const list = host.aiFiles!.list;
  host.aiFiles!.list = async () => { throw new Error("The disk is gone."); };
  await sendMessage({ host, text: "hi", agent: "ed-1", fetch: run });
  host.aiFiles!.list = list;
  await sendMessage({ host, text: "again", fetch: run });
  assert.equal(sent[0].url, `${OWN}/chat/completions`);
});

test("a damaged agent or memory can be moved to the Trash", async () => {
  const agent = ".frostflake/assistants/ed-1.md", memory = ".frostflake/memory/ed-1.md", own = ".frostflake/assistants/frosty.md", known = ".frostflake/memory/frosty.md";
  const { sent, run } = setup([say("1")]);
  const { host, trash, damaged } = vault({ [agent]: "x", [memory]: "y", [own]: "z", [known]: "w" });
  for (const path of [agent, memory, own, known]) damaged.add(path);
  await assert.rejects(readMemory(host, FROSTY), UnreadableMemory);
  const [frosty, ed] = await loadAssistants(host);
  await trashAssistant(host, ed);
  assert.deepEqual(trash, [memory, agent]);
  await trashAssistant(host, frosty);
  assert.deepEqual(trash, [memory, agent, own], "Frosty comes back; its memory stays");
  await sendMessage({ host, text: "hi", fetch: run });
  assert.match(of("error")[0].text, /nothing was sent.*memory is too large or damaged/);
  await trashUnreadableMemory(host, FROSTY);
  assert.deepEqual(await readMemory(host, FROSTY), { text: "", revision: null });
  await sendMessage({ host, text: "hi", fetch: run });
  assert.equal(sent.length, 1);
});

test("two agents share no answer about a model that works", async () => {
  const { noteAiStatus, readAiStatus } = await import("../src/ai-config.ts");
  setup([]);
  const a = { ...DEFAULT_AI_CONFIG, baseUrl: MAIN, model: "a" }, b = { ...a, model: "b" };
  noteAiStatus({ answered: 1 }, a);
  noteAiStatus({ problem: "no" }, b);
  assert.deepEqual([readAiStatus(a), readAiStatus(b)], [{ answered: 1 }, { problem: "no" }]);
});

// ----- what is happening -----

test("the chat says what it is doing: waiting, thinking, a tool, writing, and then nothing", async () => {
  const think = stream([{ choices: [{ delta: { reasoning: "first thought" } }] }, { choices: [{ delta: { reasoning: "second thought" } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "list_folder", arguments: "{}" } }] }, finish_reason: "tool_calls" }] }]);
  const { run } = setup([think, say("Here.")], { shareMode: "never", shareAddress: MAIN });
  const { host } = vault();
  (host as any).listFolder = async () => ({ entries: [], next_cursor: null });
  const seen: string[] = [];
  const stop = subscribeChat(() => {
    const { phase } = chatState();
    const now = phase ? phase.at === "tool" ? `tool:${phase.name}` : phase.at : "-";
    if (seen.at(-1) !== now) seen.push(now);
  });
  await sendMessage({ host, text: "look", fetch: run });
  stop();
  assert.deepEqual(seen.filter((item, index) => item !== "-" || index), ["waiting", "thinking", "tool:list_folder", "waiting", "writing", "-"]);
  assert.doesNotMatch(JSON.stringify(chatState()), /thought/, "what it thinks is not kept");
});

test("an Anthropic answer that thinks says so", async () => {
  const events = [{ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }, { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "x" } },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Hi" } }];
  const out: string[] = [];
  for await (const event of streamChat({ config: { ...DEFAULT_AI_CONFIG, provider: "anthropic", baseUrl: "https://a.test", model: "m" }, key: "k", system: "", turns: [], tools: [],
    fetch: (async () => stream(events)) as unknown as typeof fetch })) out.push(event.type);
  assert.deepEqual(out, ["thinking", "thinking", "text", "done"]);
});

// ----- errors -----

test("an error never repeats the message, a note, the instructions, the memory or the key", async () => {
  const secrets = ["My salary is 48210 and nobody knows", "- Lives behind the old mill in Brno", "Always answer like my late uncle Karel"];
  for (const [index, secret] of secrets.entries()) for (const streamed of [false, true]) {
    const message = `Invalid request: ${JSON.stringify({ messages: [{ content: secret }] })}`;
    const { map, run } = setup([streamed ? stream([{ error: { message } }]) : new Response(JSON.stringify({ error: { message } }), { status: 400 })], { shareMode: "never", shareAddress: MAIN });
    const { host } = vault({ ".frostflake/assistants/frosty.md": `---\nname: Frosty\n---\n\n${secrets[2]}\n`, ".frostflake/memory/frosty.md": `${secrets[1]}\n` });
    await sendMessage({ host, text: secrets[0], fetch: run });
    const [error] = of("error");
    assert.ok(error, "there is an error to read");
    assert.ok(!error.text.includes(secret.slice(2, 20)), `${index} ${streamed}: ${error.text}`);
    assert.doesNotMatch(map.get("pkm-ai-status")!, /salary|mill|Karel/);
  }
});

test("nothing a provider writes is shown or kept, however short", async () => {
  for (const streamed of [false, true]) for (const said of ["cannot parse 'pin 1234'", "Unknown word: Jana", "z~"]) {
    const error = { message: said, type: said, code: said, param: said };
    const { map, run } = setup([streamed ? stream([{ error }]) : new Response(JSON.stringify({ error }), { status: 400 })], { shareMode: "never", shareAddress: MAIN });
    const { host } = vault();
    await sendMessage({ host, text: "hello", fetch: run });
    assert.equal(of("error")[0].text, streamed ? "The provider reported an error." : "The provider answered 400.");
    assert.ok(![...map.values()].some((value) => value.includes(said)), said);
  }
  for (const body of ["pin 1234", { message: "pin 1234" }, { error: "pin 1234" }, null]) assert.equal(providerProblem(500, body).message, "The provider answered 500.");
});

test("the usual failures are named in the app's own words, with the status", () => {
  const kind = (status: number | undefined, error: object | string, images = false) => { const { kind, message } = providerProblem(status, { error }, images); return [kind, message]; };
  assert.deepEqual(kind(401, { message: "bad key k-1" }), ["key", "The provider refused the key. (401)"]);
  assert.equal(kind(400, { code: "context_length_exceeded", type: "invalid_request_error" })[0], "long");
  assert.equal(kind(400, { type: "invalid_request_error", message: "prompt is too long: 210000 tokens" })[0], "long");
  assert.equal(kind(404, { message: "The model `llama9` does not exist" })[0], "model");
  assert.equal(kind(429, { type: "insufficient_quota" })[0], "credit");
  assert.deepEqual(kind(undefined, { type: "overloaded_error" }), ["overloaded", "The provider is overloaded; try again shortly."]);
  assert.equal(kind(400, "this model does not support images", true)[0], "images");
  assert.equal(kind(400, "this model does not support images")[0], undefined, "no image was sent");
  assert.equal(kind(400, `Bad request: ${"context length ".repeat(40)}`)[0], undefined, "a quoted request says nothing about the cause");
  assert.equal(kind(400, { type: "constructor" })[0], undefined);
});

test("a key of any length is taken out of a text", () => {
  assert.equal(redactKey("bad key abc given", "abc"), "bad key ••• given");
  assert.equal(redactKey("nothing to hide", ""), "nothing to hide");
});

// ----- ready-made skills -----

test("five skills come ready made; an edit makes a file, and the Trash brings the original back", async () => {
  const { host, files } = vault({ ".frostflake/skills/Halve.md": "---\ndescription: x\n---\n\nHalve.\n" });
  let skills = withReady(await loadSkills(host));
  assert.deepEqual(skills.map((skill) => skill.name), ["Halve", "meeting notes", "shorten", "sources", "summarize", "translate"]);
  const shorten = skills.find((skill) => skill.name === "shorten")!;
  assert.equal(shorten.ready, "app");
  await saveSkill(host, { name: "shorten", description: "Mine", instruction: "To one line." }, shorten);
  assert.ok(files.has(".frostflake/skills/shorten.md"));
  skills = withReady(await loadSkills(host));
  const mine = skills.filter((skill) => skill.name === "shorten");
  assert.deepEqual(mine.map((skill) => [skill.instruction, skill.ready]), [["To one line.", "edited"]], "the user's own stands in for it, once");
  await trashSkill(host, mine[0]);
  assert.equal(withReady(await loadSkills(host)).find((skill) => skill.name === "shorten")!.instruction, shorten.instruction);
});

test("a skill is typed with what belongs to it", () => {
  const skills = [...withReady([]), { name: "meeting" }];
  const at = (text: string) => { const found = slashSkill(text, skills); return found && [found.skill.name, found.rest]; };
  assert.deepEqual(at("/translate Czech"), ["translate", "Czech"]);
  assert.deepEqual(at("/Meeting Notes with Ann\nand Bob"), ["meeting notes", "with Ann\nand Bob"]);
  assert.deepEqual(at("/meeting today"), ["meeting", "today"]);
  assert.deepEqual(at("/summarize"), ["summarize", ""]);
  assert.equal(at("/translated"), null);
  assert.equal(at("translate"), null);
  assert.equal(at("/"), null);
  newChat();
});
