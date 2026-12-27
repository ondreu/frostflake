import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { canonical, chatText, CHAT_LIMIT, mergeChats, readChatRecord, sharedChat, SHORTENED, type SharedChat } from "../src/ai-chat-merge.ts";

const values = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), removeItem: (key: string) => void values.delete(key),
} });
const store = await import("../src/ai-chat-store.ts");

const T = 1_800_000_000_000;
const id = (kind: string, at: number) => `${kind}-${(T + at).toString(36)}-0-x`;
/** A chat with one question and answer at each of these times. */
const chat = (times: number[], more: Partial<SharedChat> = {}): SharedChat => ({
  id: "chat-1", title: "Trip", updated: T + Math.max(...times),
  entries: times.flatMap((at) => [{ kind: "user" as const, id: id("u", at), text: `question ${at}` }, { kind: "assistant" as const, id: id("a", at + 1), text: `answer ${at}` }]),
  turns: times.flatMap((at) => [{ role: "user" as const, at: T + at, text: `question ${at}` }, { role: "assistant" as const, text: `answer ${at}` }]),
  address: "https://one.example/v1", addressAt: T, ...more,
});
const texts = (one: SharedChat) => one.entries.map((entry) => "text" in entry ? entry.text : entry.kind);
const said = (one: SharedChat) => one.turns.map((turn) => turn.role === "tool" ? turn.result : turn.text);

test("two devices that wrote in one chat keep every message, in the order they were written", () => {
  const both = mergeChats(chat([0, 20]), chat([0, 10]));
  assert.deepEqual(texts(both), ["question 0", "answer 0", "question 10", "answer 10", "question 20", "answer 20"]);
  assert.deepEqual(said(both), texts(both), "the model is sent all of it");
  assert.equal(both.updated, T + 20);
});

test("any number of devices that merge in any order end with the same chat", () => {
  let seed = 7;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  for (let round = 0; round < 300; round++) {
    const devices = Array.from({ length: 3 }, () => {
      const times = [...new Set([0, ...Array.from({ length: random(5) }, () => random(6) * 10)])].sort((a, b) => a - b);
      const one = chat(times, { title: `Name ${random(3)}`, address: `https://${random(3)}.example/v1`, addressAt: T + random(4), ...(random(3) ? {} : { since: T + random(40) }) });
      one.updated += random(3);
      const some = one.entries[random(one.entries.length)];
      if (random(2)) Object.assign(some, { rev: random(3), text: `edited ${random(9)}` });
      return one;
    });
    const [a, b, c] = devices;
    assert.equal(canonical(mergeChats(a, b)), canonical(mergeChats(b, a)), "whichever device does it");
    const ab = mergeChats(a, b);
    assert.equal(canonical(mergeChats(ab, a)), canonical(ab), "again changes nothing");
    assert.equal(canonical(mergeChats(ab, b)), canonical(ab), "again changes nothing");
    // They keep telling each other until nothing is new.
    let state = [a, b, c];
    let rounds = 0;
    for (let again = true; again; rounds++) {
      assert.ok(rounds < 10, "it comes to an end");
      again = false;
      for (let from = 0; from < 3; from++) for (let to = 0; to < 3; to++) {
        const next = mergeChats(state[to], state[from]);
        if (canonical(next) !== canonical(state[to])) { state = state.with(to, next); again = true; }
      }
    }
    assert.equal(canonical(state[0]), canonical(state[1]));
    assert.equal(canonical(state[1]), canonical(state[2]));
    const kept = new Set(state[0].entries.map((entry) => entry.id));
    for (const one of devices) for (const entry of one.entries) assert.ok(kept.has(entry.id), "no message is lost");
  }
});

test("content one device agreed to send to its address is asked about before it goes to another one", () => {
  const phone = chat([0, 10], { address: "https://two.example/v1", addressAt: T + 9 });
  // The desk never saw the phone's last message.
  assert.equal(mergeChats(chat([0, 20], { addressAt: T + 15 }), phone).address, "", "no address: the next message asks");
  // A device that had seen everything and then chose another address keeps its choice.
  assert.equal(mergeChats(chat([0, 10, 20], { addressAt: T + 15 }), phone).address, "https://one.example/v1");
});

test("messages the user did not want sent to a new address do not come back from another device", () => {
  const refused = chat([30], { since: T + 25, address: "https://two.example/v1", addressAt: T + 26 });
  refused.entries = [...chat([0]).entries, ...refused.entries];
  const both = mergeChats(refused, chat([0]));
  assert.deepEqual(said(both), ["question 30", "answer 30"]);
  assert.deepEqual(texts(both), ["question 0", "answer 0", "question 30", "answer 30"], "they stay to be read");
  assert.equal(both.address, "https://two.example/v1");
});

test("what became of a change counts, not which device tells it", () => {
  const change = (status: "applied" | "undone", rev: number) => ({ kind: "change" as const, id: id("c", 5), title: "Edit", preview: { path: "A.md", before: "a", after: "b" }, status, rev });
  const one = { ...chat([0]), entries: [change("undone", 2)] }, two = { ...chat([0]), entries: [change("applied", 3)] };
  assert.equal((mergeChats(one, two).entries[0] as { status: string }).status, "applied", "it was written again");
});

test("a chat on its way is limited, keeps every message, and never replaces the whole text", () => {
  const long = chat([0, 10, 20]);
  for (const entry of long.entries) if (entry.kind === "assistant") entry.text = "x".repeat(900_000);
  const sent = chatText(long)!;
  assert.ok(sent.length <= CHAT_LIMIT + 100);
  const record = readChatRecord(sent)!;
  assert.ok("chat" in record);
  assert.equal(record.chat.entries.length, 6);
  assert.ok(texts(record.chat)[1].endsWith(SHORTENED));
  assert.deepEqual(texts(mergeChats(long, record.chat)), texts(long));
  // What arrived shortened is passed on just as it came.
  assert.equal(chatText(record.chat), sent);
});

test("a picture's bytes, a yes and the open Undo stay on the device", () => {
  const text = chatText(sharedChat({ ...chat([0]), consent: "https://one.example/v1", memory: ["I like tea."],
    turns: [{ role: "user", at: T, text: "look", images: [{ name: "a.png", mime: "image/png", data: "UElDVFVSRQ==" }] }],
    entries: [{ kind: "change", id: id("c", 1), title: "Edit", preview: { path: "A.md", before: "", after: "b" }, status: "applied", canUndo: true }] }))!;
  for (const gone of ["UElDVFVSRQ", "consent", "tea", "canUndo"]) assert.ok(!text.includes(gone), gone);
  assert.ok(text.includes("a.png"));
});

test("a damaged record is refused", () => {
  for (const raw of ["", "null", "{}", '{"v":1}', '{"v":1,"chat":{"id":"x"}}', JSON.stringify({ v: 1, chat: { ...chat([0]), entries: [{ kind: "change", id: "c", title: "x", preview: null, status: "applied" }] } }),
    JSON.stringify({ v: 1, chat: { ...chat([0]), entries: [{ kind: "script", id: "c" }] } }), JSON.stringify({ v: 1, id: "a", gone: -1 })]) assert.equal(readChatRecord(raw), null, raw);
});

// ----- the store -----

const record = (one: SharedChat) => chatText(one)!;
beforeEach(() => { values.clear(); store.resetChatStore(); store.setChatVault("v"); });
const here = () => store.chatState("v").conversations;

test("a chat from another device is kept here, and one deleted there goes here too", () => {
  assert.equal(store.takeChatRecord("v", record(chat([0]))), true);
  assert.deepEqual(here().map((item) => item.title), ["Trip"]);
  store.reloadChatStore();
  assert.equal(here().length, 1, "after a restart as well");
  assert.equal(store.chatRecords("v").records.get("chat-1"), record(chat([0])), "it is passed on just as it came");
  store.takeChatRecord("v", JSON.stringify({ v: 1, id: "chat-1", gone: T }));
  assert.equal(here().length, 0);
  // A third device that has not heard of it does not bring it back.
  store.takeChatRecord("v", record(chat([0])));
  assert.equal(here().length, 0);
});

test("a chat deleted here is told to the others, also after a restart", () => {
  store.takeChatRecord("v", record(chat([0])));
  store.deleteChat("chat-1");
  store.reloadChatStore();
  assert.equal(store.chatRecords("v").records.get("chat-1"), `{"gone":${T},"id":"chat-1","v":1}`);
});

test("a deleted chat stays deleted after thousands of others", () => {
  store.takeChatRecord("v", JSON.stringify({ v: 1, id: "chat-1", gone: T }));
  values.set("pkm-ai-chats-gone:v", JSON.stringify({ ...JSON.parse(values.get("pkm-ai-chats-gone:v")!), ...Object.fromEntries(Array.from({ length: 2500 }, (_, index) => [`later-${index}`, T + 1 + index])) }));
  store.takeChatRecord("v", JSON.stringify({ v: 1, id: "last", gone: T + 5000 }));
  store.reloadChatStore();
  store.takeChatRecord("v", record(chat([0])));
  assert.equal(here().length, 0);
  assert.equal(store.chatRecords("v").records.size, 2502, "and the others hear of every one");
});

test("a message written elsewhere before the deletion was known brings the chat back", () => {
  store.takeChatRecord("v", record(chat([0])));
  store.deleteChat("chat-1");
  store.takeChatRecord("v", record(chat([0, 10])));
  assert.equal(here()[0].entries.length, 4);
  // The other way round: written here, deleted there.
  store.takeChatRecord("v", JSON.stringify({ v: 1, id: "chat-1", gone: T }));
  assert.equal(here()[0].entries.length, 4);
});

test("a yes given here does not cover what another device sent elsewhere", () => {
  values.set("pkm-ai-chats:v", JSON.stringify({ currentId: null, conversations: [{ ...chat([0, 20], { addressAt: T + 15 }), consent: "https://one.example/v1" }] }));
  store.takeChatRecord("v", record(chat([0, 20, 30], { addressAt: T + 15 })));
  assert.equal(here()[0].consent, "https://one.example/v1");
  store.takeChatRecord("v", record(chat([0, 40], { address: "https://two.example/v1", addressAt: T + 9 })));
  assert.equal(here()[0].address, "");
  assert.equal(here()[0].consent, undefined);
});
