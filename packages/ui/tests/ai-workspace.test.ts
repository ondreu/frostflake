import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_AI_CONFIG, isLocalServer, presetOf, presetPatch, readAiConfig, setKeyVault, shareModeNow, type AiConfig } from "../src/ai-config.ts";
import { prepareAttachments, TOTAL_LIMIT } from "../src/ai-attachments.ts";
import { askAgent, agentsView, chatsFrom, jobFor, refreshAgents, stopAgent } from "../src/ai-agents.ts";
import { agentLine, eventPath, isAiPath, parseEvent, stateOf, type AgentEvent } from "../src/ai-files.ts";
import { loadSkills, parseSkill, saveSkill, skillText, trashSkill } from "../src/ai-skills.ts";
import { chartArtifact, chartFrom, chartScale, chartTable } from "../src/ai-chart-model.ts";
import { cardAsks, cardSource, CARD_RULES, makeCard, previewData } from "../src/ai-card.ts";
import { readPage, searchReady, searchWeb, urlsIn, webUrl } from "../src/ai-research.ts";
import { announceWriting, movedBy, takeWriting } from "../src/ai-writing.ts";
import { artifactMarkdown } from "../src/artifact-markdown.ts";
import { chatState, decideSearch, decideShare, newChat, resetChatStore, sendMessage, undoChange, type Entry } from "../src/ai-chat-store.ts";
import type { AiFiles, NoteHost } from "../src/host.ts";

const config = (patch: Partial<AiConfig> = {}): AiConfig => ({ ...DEFAULT_AI_CONFIG, baseUrl: "http://localhost:11434/v1", model: "m", ...patch });

// ----- settings -----

test("only this very device counts as a local server", () => {
  for (const url of ["http://localhost:11434/v1", "http://127.0.0.1:1234", "http://[::1]:8080/v1"]) assert.equal(isLocalServer(url), true, url);
  for (const url of ["http://192.168.1.5:11434", "http://nas.local/v1", "https://localhost.evil.test", "http://127.0.0.1.evil.test", "file:///localhost", ""]) assert.equal(isLocalServer(url), false, url);
});

test("never asking is for one address; another address asks again", () => {
  const free = { ...config(), ...presetPatch("free", config()) };
  assert.equal(presetOf(free), "free");
  assert.equal(shareModeNow(free), "never");
  assert.equal(shareModeNow({ ...free, baseUrl: "https://api.other.test/v1" }), "each");
  assert.equal(presetOf(config()), "ask", "the careful choice is the default");
  assert.equal(presetOf({ ...free, writeMode: "read" }), null);
});

// ----- files, agents, skills -----

/** The AI files of a vault, in memory, revision-checked like the real ones. */
function aiVault(start: Record<string, string> = {}) {
  const files = new Map(Object.entries(start));
  const trash: string[] = [];
  const revision = (text: string) => `r:${text}`;
  const aiFiles: AiFiles = {
    list: async (folder) => [...files.keys()].filter((path) => path.startsWith(`${folder}/`)).sort(),
    read: async (paths) => paths.map((path) => files.has(path) ? { text: files.get(path)!, revision: revision(files.get(path)!) } : null) as never,
    write: async (path, text, expected) => {
      assert.ok(isAiPath(path), path);
      assert.equal(files.has(path) ? revision(files.get(path)!) : null, expected);
      files.set(path, text);
      return revision(text);
    },
    trash: async (path, expected) => { assert.equal(revision(files.get(path)!), expected); files.delete(path); trash.push(path); return `.trash/${path}`; },
  } as AiFiles;
  return { host: { aiFiles } as NoteHost, files, trash };
}

test("the page reaches only its own folders, like the core", () => {
  for (const good of [".frostflake/skills/Make it shorter.md", ".frostflake/skills/Zkrátit.md", ".frostflake/agents/claude.json", ".frostflake/assistants/frosty.md", ".frostflake/memory/frosty.md", ".frostflake/connections/main.json", ".frostflake/connections/agent-frosty.json", ".frostflake/chats/abc-1/0001766400000-aa.json"]) assert.equal(isAiPath(good), true, good);
  for (const bad of [".frostflake/sync.json", ".frostflake/types.json", ".frostflake/skills/../sync.md", ".frostflake/skills/a/b.md", ".frostflake/skills/.hidden.md", ".frostflake/skills/CON.md",
    ".frostflake/skills/com1.md", ".frostflake/skills/a.txt", ".frostflake/skills/.md", ".frostflake/skills/a .md", ".frostflake/agents/Claude.json", ".frostflake/agents/-x.json", ".frostflake/assistants/Frosty.md", ".frostflake/assistants/frosty.json", ".frostflake/memory/a/b.md", ".frostflake/memory/../sync.md", ".frostflake/connections/other.json", ".frostflake/connections/agent-.json", ".frostflake/connections/agent-../main.json", ".frostflake/connections/main.md", ".frostflake/chats/a.json",
    ".frostflake/chats/a/b/c.json", ".frostflake/chats/../agents/a.json", "Notes/a.md"]) assert.equal(isAiPath(bad), false, bad);
});

const event = (id: string, from: "user" | "agent", more: Partial<AgentEvent> = {}): AgentEvent => ({ id, v: 1, at: 0, from, agent: "claude", text: "", ...more });

test("a reply counts by the message it answers, not by the clock", () => {
  const events = [event("0-a", "agent", { re: "5-m", state: "working" }), event("1-a", "agent", { re: "5-m", state: "done" }), event("5-m", "user")];
  assert.equal(stateOf(events)!.state, "done");
  events.push(event("6-m", "user"));
  assert.equal(stateOf(events)!.state, "waiting");
  events.push(event("7-s", "user", { re: "6-m", stop: true }));
  assert.equal(stateOf(events)!.state, "stopped");
  events.push(event("8-a", "agent", { re: "6-m", state: "working" }));
  assert.equal(stateOf(events)!.state, "working");
  const [chat] = chatsFrom(events.map((item) => ({ chat: "c", event: item })));
  assert.deepEqual(chat.events.map((item) => item.id), ["5-m", "0-a", "1-a", "6-m", "7-s", "8-a"], "answers follow their message");
});

test("damaged and unknown events are skipped", () => {
  assert.equal(parseEvent("1-a", "{"), null);
  assert.equal(parseEvent("1-a", '{"v":2,"at":1,"from":"user","agent":"claude"}'), null);
  assert.equal(parseEvent("1-a", '{"v":1,"at":1,"from":"user","agent":"../x"}'), null);
  assert.equal(parseEvent("1-a", '{"v":1,"at":1,"from":"user","agent":"claude","text":"hi"}')?.text, "hi");
});

test("only a known agent at the start of a line makes a job, and reading it starts nothing", () => {
  assert.deepEqual(agentLine("/claude build this", ["claude"]), { name: "claude", job: "build this" });
  assert.equal(agentLine("see /claude build this", ["claude"]), null);
  assert.equal(agentLine("/other build this", ["claude"]), null);
  assert.equal(agentLine("/claudex build", ["claude"]), null);
  assert.equal(agentLine("/home/me", ["claude"]), null);
});

test("a message is a new file with the note as it was; the answer and a stop join its chat", async () => {
  const { host, files } = aiVault({ ".frostflake/agents/claude.json": '{"v":1,"label":"Claude Code","place":"Laptop","seen":5,"write":true}' });
  const chat = await askAgent(host, "claude", " build this ", { note: { path: "Design.md", source: "# Design\n" } });
  assert.equal(files.size, 2);
  let [seen] = agentsView(host).chats;
  assert.equal(seen.id, chat);
  assert.equal(seen.state, "waiting");
  assert.deepEqual(seen.message.note, { path: "Design.md", source: "# Design\n" });
  assert.equal(jobFor(agentsView(host).chats, "Design.md", "claude", "build this")?.id, chat);
  assert.equal(jobFor(agentsView(host).chats, "Design.md", "claude", "something else"), null);
  // The answer arrives by sync.
  files.set(eventPath(chat, "0000000000001-zz"), '{"v":1,"at":2,"from":"agent","agent":"claude","re":"' + seen.message.id + '","state":"needs_you","text":"Which color?"}');
  await refreshAgents(host);
  [seen] = agentsView(host).chats;
  assert.equal(seen.state, "needs_you");
  await stopAgent(host, seen);
  assert.equal(files.size, 4, "events are only added");
  assert.equal(agentsView(host).cards[0].label, "Claude Code");
});

test("a skill keeps other frontmatter, moves on rename, and goes to the Trash", async () => {
  const path = ".frostflake/skills/Shorter.md";
  const { host, files, trash } = aiVault({ [path]: "---\nauthor: me\ndescription: 'It''s old'\n---\n\nCut it.\n" });
  const [skill] = await loadSkills(host);
  assert.deepEqual([skill.name, skill.description, skill.instruction], ["Shorter", "It's old", "Cut it."]);
  const saved = await saveSkill(host, { name: "Make it shorter", description: 'Half: "as" long', instruction: "Halve it.\n" }, skill);
  assert.equal(files.get(saved.path), '---\nauthor: me\ndescription: "Half: \\"as\\" long"\n---\n\nHalve it.\n');
  assert.deepEqual(trash, [path], "the old file is recoverable");
  assert.equal(parseSkill(saved.path, files.get(saved.path)!, "x").description, 'Half: "as" long');
  await assert.rejects(saveSkill(host, { name: "make it SHORTER", description: "", instruction: "x" }), /already has this name/);
  await assert.rejects(saveSkill(host, { name: "../x", description: "", instruction: "x" }), /name/);
  await trashSkill(host, saved);
  assert.equal(files.size, 0);
  assert.equal(skillText("", "A"), '---\ndescription: ""\n---\n\nA\n');
});

// ----- attachments -----

test("a folder that does not fit names the notes left out, and only what is listed is prepared", async () => {
  const notes: Record<string, string> = {};
  for (let index = 0; index < 8; index++) notes[`Trip/${index}.md`] = String(index).repeat(11_000);
  notes["Other.md"] = "other";
  const read: string[] = [];
  const host = { listPaths: async () => Object.keys(notes), readNote: async (path: string) => { read.push(path); return { path, source: notes[path], revision: "" }; } } as unknown as NoteHost;
  const out = await prepareAttachments(host, [{ kind: "folder", path: "Trip" }]);
  const [item] = out.items;
  assert.ok(item.size <= TOTAL_LIMIT);
  assert.equal(item.paths.length + item.missing!.length, 8);
  assert.ok(item.missing!.length > 0);
  const text = out.documents.join("");
  for (const path of item.missing!) assert.equal(text.includes(`path="${path}"`), false);
  for (const path of item.paths) assert.ok(text.includes(`path="${path}"`));
  assert.equal(read.includes("Other.md"), false);
});

// ----- research -----

test("addresses come only from a search or the user's own words", async () => {
  assert.deepEqual(urlsIn("See https://a.test/x?q=1). And (https://b.test/y_(z))."), ["https://a.test/x?q=1", "https://b.test/y_(z)"]);
  assert.equal(webUrl("javascript:alert(1)"), null);
  assert.equal(webUrl("https://user:pw@a.test/"), null);
  let fetched = 0;
  const host = { fetchPage: async () => { fetched++; return { url: "", html: "" }; } } as unknown as NoteHost;
  await assert.rejects(readPage(host, "https://evil.test/?note=secret", new Set(["https://a.test/"])), /Only pages from a search result/);
  assert.equal(fetched, 0);
});

test("a search sends only the question, and its results are cleaned", async () => {
  setKeyVault(null);
  const sent: { url: string; body: string }[] = [];
  const run = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: String(init.body ?? "") });
    return Response.json({ results: [{ title: "Larch", url: "https://a.test/larch#x", content: "Wood" }, { title: "Bad", url: "javascript:1" }, { title: "Again", url: "https://a.test/larch" }] });
  }) as unknown as typeof fetch;
  const out = await searchWeb("  larch   beams ", config({ searcher: "searxng", searchUrl: "https://search.test" }), { fetch: run });
  assert.equal(sent[0].url, "https://search.test/search?q=larch+beams&format=json");
  assert.deepEqual(out.results, [{ title: "Larch", url: "https://a.test/larch", excerpt: "Wood" }]);
  assert.equal(searchReady(config({ searchMode: "off" })), false);
  assert.equal(searchReady(config({ searcher: "tavily" }), false), false);
});

// ----- charts and cards -----

test("a chart holds only real numbers, starts at zero, and its artifact carries no markup from the data", () => {
  const chart = chartFrom({ title: "Notes </script><b>", kind: "bar", views: [{ name: "By day", points: [{ label: "Mon", value: 3 }, { label: "Tue", value: "5" }, { label: "Bad", value: "x" }] }] })!;
  assert.deepEqual(chart.views[0].points.map((point) => point.value), [3, 5]);
  const scale = chartScale(chart.views[0].points);
  assert.equal(scale.low, 0);
  assert.ok(scale.high >= 5 && scale.ticks.every(Number.isInteger));
  assert.equal(chartScale([{ label: "a", value: -4 }, { label: "b", value: 9 }]).low < 0, true);
  assert.equal(chartArtifact(chart).match(/<\/script/g)!.length, 1);
  assert.match(chartTable(chart), /\| Mon \| 3 \|/);
  assert.equal(chartFrom({ title: "x", views: [] }), null);
});

test("an artifact with backticks stays one block of the note", () => {
  const text = artifactMarkdown('A "b"', "<main>```x```</main>");
  assert.match(text, /^\n\n````artifact html title="A  b "\n<main>```x```<\/main>\n````\n$/);
});

test("a made card needs code, names what it asks for, and its preview never touches the vault", async () => {
  const source = '<!doctype html><title>T</title><main id="card"></main><script>frostflake.query.tasks({}); frostflake . action.toggleTask({});</script>';
  assert.equal(cardSource(`Here:\n\`\`\`html\n${source}\n\`\`\`\nDone`), `${source}\n`);
  assert.equal(cardSource("I cannot do that."), null);
  assert.deepEqual(cardAsks(source).map((ask) => ask.text), ["Read your tasks", "Complete a task when you press it, with Undo"]);
  assert.ok(cardAsks(`${source}<script>frostflake.network.get("https://x.test/a")</script>`).some((ask) => /internet: x\.test/.test(ask.text)));
  assert.ok(cardAsks('<script>frostflake["query"]</script>').some((ask) => /cannot name/.test(ask.text)));
  const answer = previewData();
  assert.ok((await answer({ method: "query.tasks", args: [{ query: "not done" }] }) as unknown[]).length > 2);
  await assert.rejects(answer({ method: "network.get", args: ["https://x.test"] }), /no internet/);
  await assert.rejects(answer({ method: "secrets", args: [] }));
});

test("the request for a card holds the description and the rules, and nothing of the vault", async () => {
  setup([]);
  let body: any;
  const run = (async (_url: string, init: RequestInit) => { body = JSON.parse(String(init.body)); return sse([{ choices: [{ delta: { content: "```html\n<main></main><script>1</script>\n```" }, finish_reason: "stop" }] }]); }) as unknown as typeof fetch;
  await makeCard([{ role: "user", text: "tasks due this week" }], new AbortController().signal, undefined, run);
  assert.deepEqual(body.messages.map((message: any) => message.content), [CARD_RULES, "tasks due this week"]);
  assert.equal(body.tools?.length ?? 0, 0);
});

// ----- the chat's modes, with a fake provider -----

function sse(chunks: unknown[]) {
  return new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
}
const tool = (id: string, name: string, args: unknown) => sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] }]);
const say = (text: string) => sse([{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }]);
const entries = () => chatState().conversations[0]?.entries ?? [];
const of = <K extends Entry["kind"]>(kind: K) => entries().filter((entry): entry is Extract<Entry, { kind: K }> => entry.kind === kind);
async function until(check: () => boolean) {
  for (let i = 0; i < 300 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 2));
  assert.ok(check(), "the store did not get there");
}
function setup(answers: Response[], patch: Partial<AiConfig> = {}) {
  const map = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value), removeItem: (key: string) => void map.delete(key) };
  map.set("pkm-ai", JSON.stringify(config(patch)));
  setKeyVault(null);
  resetChatStore();
  const bodies: string[] = [], urls: string[] = [];
  const run = (async (url: string, init: RequestInit) => {
    urls.push(String(url));
    if (String(url).startsWith("https://search.test")) return Response.json({ results: [{ title: "Larch", url: "https://a.test/larch", content: "Wood" }] });
    bodies.push(String(init.body));
    return answers.shift()!;
  }) as unknown as typeof fetch;
  return { map, bodies, urls, run };
}
function noteVault(source: string) {
  const state = { source, revision: 0, writes: 0 };
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  const host = {
    listPaths: async () => ["A.md"],
    readNote: async (path: string) => { if (path === "AGENTS.md") throw { code: "note_not_found" }; return ({ path, source: state.source, revision: `r${state.revision}` }); },
    editNote: async ({ path, revision, patches }: any) => {
      if (revision !== `r${state.revision}`) throw new Error("conflict");
      let bytes = encoder.encode(state.source);
      for (const patch of patches) bytes = new Uint8Array([...bytes.slice(0, patch.startByte), ...encoder.encode(patch.replacement), ...bytes.slice(patch.endByte)]);
      state.source = decoder.decode(bytes); state.revision++; state.writes++;
      return { path, source: state.source, revision: `r${state.revision}` };
    },
  } as unknown as NoteHost;
  return { host, state };
}
const note = { path: "A.md", source: "secret one" };
const local = "http://localhost:11434/v1";

test("Don't ask: sends, writes once and lists both, with Undo that restores the bytes", async () => {
  const before = "Žluť one two\n";
  const { bodies, run } = setup([tool("c1", "replace_in_note", { path: "A", find: "one", replace: "three" }), say("Done.")],
    { shareMode: "never", shareAddress: local, writeMode: "auto", searchMode: "never" });
  const { host, state } = noteVault(before);
  await sendMessage({ host, text: "Fix", note: { path: "A.md", source: before }, fetch: run });
  assert.equal(bodies.length, 2);
  assert.deepEqual(of("share").map((entry) => [entry.status, entry.auto]), [["sent", true]]);
  const [change] = of("change");
  assert.deepEqual([change.status, change.auto, change.canUndo], ["applied", true, true]);
  assert.equal(state.source, "Žluť three two\n");
  assert.equal(state.writes, 1);
  await undoChange(change.id);
  assert.equal(state.source, before);
});

test("Once a chat: one yes covers the chat, a new chat asks again", async () => {
  const { bodies, run } = setup([say("1"), say("2"), say("3")], { shareMode: "chat", shareAddress: local });
  const { host } = noteVault(note.source);
  const pending = () => of("share").find((entry) => entry.status === "pending");
  let done = sendMessage({ host, text: "a", note, fetch: run });
  await until(() => !!pending());
  assert.equal(bodies.length, 0);
  decideShare(pending()!.id, true);
  await done;
  await sendMessage({ host, text: "b", note, fetch: run });
  assert.equal(bodies.length, 2);
  assert.deepEqual(of("share").map((entry) => entry.auto ?? false), [false, true]);
  newChat();
  done = sendMessage({ host, text: "c", note, fetch: run });
  await until(() => !!pending());
  assert.equal(bodies.length, 2, "nothing goes before the new chat's yes");
  decideShare(pending()!.id, false);
  await done;
  assert.doesNotMatch(bodies[2], /secret one/);
});

test("Always send to this local server holds for that address alone", async () => {
  const { map, bodies, run } = setup([say("1"), say("2"), say("3")]);
  const { host } = noteVault(note.source);
  const done = sendMessage({ host, text: "a", note, fetch: run });
  await until(() => of("share").some((entry) => entry.status === "pending"));
  decideShare(of("share")[0].id, true, true);
  await done;
  assert.equal(shareModeNow(readAiConfig()), "never");
  newChat();
  await sendMessage({ host, text: "b", note, fetch: run });
  assert.equal(bodies.length, 2, "no question for this address");
  map.set("pkm-ai", JSON.stringify({ ...readAiConfig(), baseUrl: "https://cloud.test/v1" }));
  newChat();
  const cloud = sendMessage({ host, text: "c", note, fetch: run });
  await until(() => of("share").some((entry) => entry.status === "pending"));
  assert.equal(bodies.length, 2, "the new address waits");
  decideShare(of("share")[0].id, false);
  await cloud;
});

test("a search waits for a yes; a no sends nothing to the search service", async () => {
  for (const allow of [false, true]) {
    const { bodies, urls, run } = setup([tool("c1", "web_search", { query: "larch" }), say("ok")], { searcher: "searxng", searchUrl: "https://search.test" });
    const { host } = noteVault("x");
    const done = sendMessage({ host, text: "Find out", fetch: run });
    await until(() => of("search").length > 0);
    assert.equal(urls.some((url) => url.includes("search.test")), false);
    decideSearch(of("search")[0].id, allow);
    await done;
    assert.equal(urls.some((url) => url.includes("search.test")), allow);
    assert.equal(bodies[1].includes("https://a.test/larch"), allow);
    assert.deepEqual(chatState().conversations[0].links, allow ? ["https://a.test/larch"] : []);
  }
});

test("a model cannot open an address of its own making, whatever the mode", async () => {
  const { bodies, urls, run } = setup([tool("c1", "read_page", { url: "https://evil.test/?q=secret" }), say("ok")],
    { shareMode: "never", shareAddress: local, writeMode: "auto", searchMode: "never", searcher: "searxng", searchUrl: "https://search.test" });
  const { host } = noteVault("x");
  await sendMessage({ host, text: "Go", fetch: run });
  assert.equal(urls.some((url) => url.includes("evil.test")), false);
  assert.match(bodies[1], /Only pages from a search result/);
});

test("an image goes to the model but is not kept on the device; a model without eyes is named", async () => {
  const image = { kind: "image" as const, name: "photo.jpg", size: 3, image: { name: "photo.jpg", mime: "image/jpeg", data: "QUJD" } };
  const { map, bodies, run } = setup([say("A cat.")], { shareMode: "never", shareAddress: local });
  await sendMessage({ host: {} as NoteHost, text: "What is it?", attachments: [image], fetch: run });
  assert.match(bodies[0], /data:image\/jpeg;base64,QUJD/);
  assert.doesNotMatch(map.get("pkm-ai-chats")!, /QUJD/);
  const blind = setup([new Response(JSON.stringify({ error: { message: "this model does not support image input" } }), { status: 400 }), say("Hi")], { shareMode: "never", shareAddress: local });
  await sendMessage({ host: {} as NoteHost, text: "What is it?", attachments: [image], fetch: blind.run });
  assert.ok(of("error").some((entry) => /m cannot read images/.test(entry.text)));
  await sendMessage({ host: {} as NoteHost, text: "Hello", fetch: blind.run });
  assert.doesNotMatch(blind.bodies[1], /QUJD/, "the image does not break the next message");
});

test("a skill is sent as its instruction, with the selected text only", async () => {
  const { bodies, run } = setup([say("ok")], { shareMode: "never", shareAddress: local });
  await sendMessage({ host: {} as NoteHost, text: "", skill: { name: "Shorter", instruction: "Halve it." }, attachments: [{ kind: "selection", path: "A.md", text: "long text" }], fetch: run });
  assert.match(bodies[0], /Halve it\./);
  assert.match(bodies[0], /selected-text path=\\"A.md\\"/);
  assert.equal(of("user")[0].skill, "Shorter");
});

// ----- the cursor -----

test("the cursor plays only for the saved bytes of its own note, once", () => {
  const edit = { path: "A.md", revision: "r", startByte: 5, endByte: 5, removed: "", added: "hé" };
  const bytes = new TextEncoder().encode("12345hé rest");
  announceWriting("1", edit);
  assert.deepEqual(takeWriting("B.md", bytes), []);
  assert.equal(takeWriting("A.md", new TextEncoder().encode("12345other")).length, 0);
  assert.equal(takeWriting("A.md", bytes)[0]?.id, "1");
  assert.equal(takeWriting("A.md", bytes).length, 0);
});

test("two changes saved before the note is read again are both shown, each where it lies now", () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const edit = (startByte: number, endByte: number, added: string, removed = "") => ({ path: "A.md", revision: "r", startByte, endByte, added, removed });
  // "One\nTwo\n" -> "One\nčaj\nTwo\n" -> "Zero\nOne\nčaj\nTwo\n"
  announceWriting("1", edit(4, 4, "čaj\n") as never);
  announceWriting("2", edit(0, 0, "Zero\n") as never);
  assert.deepEqual(takeWriting("A.md", encode("One\nčaj\nTwo\n")).map(({ id, start, end }) => [id, start, end]), [["1", 4, 9]], "only the first is there yet");
  assert.deepEqual(takeWriting("A.md", encode("Zero\nOne\nčaj\nTwo\n")).map(({ id, start }) => [id, start]), [["2", 0]]);
  announceWriting("1", edit(4, 4, "čaj\n") as never);
  announceWriting("2", edit(0, 0, "Zero\n") as never);
  assert.deepEqual(takeWriting("A.md", encode("Zero\nOne\nčaj\nTwo\n")).map(({ id, start, end }) => [id, start, end]), [["1", 9, 14], ["2", 0, 5]]);
  announceWriting("lost", edit(2, 2, "never seen") as never);
  announceWriting("3", edit(0, 0, "Zero\n") as never);
  assert.deepEqual(takeWriting("A.md", encode("Zero\nOne\n")).map(({ id }) => id), ["3"], "one the note never showed holds nothing up");
  assert.deepEqual(movedBy({ start: 4, end: 9 }, edit(9, 12, "x") as never), { start: 4, end: 9 });
  assert.equal(movedBy({ start: 4, end: 9 }, edit(6, 7, "x") as never), null, "a change inside it takes its place");
});
