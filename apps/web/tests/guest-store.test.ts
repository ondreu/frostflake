import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Core } from "../src/core.ts";
import { guestMayWrite, GuestStore, type GuestChange, type GuestLink, type GuestNotice, type GuestReply } from "../src/guest-store.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (value: Uint8Array | null | undefined) => (value ? new TextDecoder().decode(value) : null);
const hash = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
/** Long enough for a few hashes and answers on a busy machine too. */
const settle = () => new Promise((next) => setTimeout(next, 50));

/** One of the user's devices: its folder, and the rules of `apply` in guest.rs. */
class Device implements GuestLink {
  files = new Map<string, Uint8Array>();
  way: "open" | "unreachable" | "over" = "open";
  /** The next answers get lost after the work was done. */
  loseAnswers = 0;
  refuse = false;
  hold: Promise<void> | null = null;
  asked: string[] = [];
  readonly host: string;
  constructor(host: string, files: Record<string, string> = {}) {
    this.host = host;
    for (const [path, value] of Object.entries(files)) this.files.set(path, bytes(value));
  }
  list() { return [...this.files].map(([path, value]) => ({ path, revision: hash(value), size: value.length })); }
  news() { return { host: this.host, whole: true, files: this.list(), gone: [] }; }
  private reach() { if (this.way !== "open") throw new Error(this.way); }
  async read(path: string) {
    this.reach();
    this.asked.push(path);
    const value = this.files.get(path);
    return value ? { revision: hash(value), bytes: value.slice() } : null;
  }
  async load(paths: string[]) {
    this.reach();
    const some = paths.slice(0, 2);
    return { asked: some.length, files: some.flatMap((path) => {
      const value = this.files.get(path);
      return value ? [{ path, revision: hash(value), bytes: value.slice() }] : [];
    }) };
  }
  async change(change: GuestChange, given: Uint8Array): Promise<GuestReply> {
    await this.hold;
    this.reach();
    if (this.refuse) return { reply: "refused", why: "failed" };
    const now = (path: string) => { const value = this.files.get(path); return value ? hash(value) : null; };
    const reply = ((): GuestReply => {
      if (change.change === "write") {
        const next = hash(given);
        if (now(change.path) === next) return { reply: "done", revision: next };
        if (now(change.path) !== change.expected) return { reply: "conflict", current: now(change.path) };
        this.files.set(change.path, given.slice());
        return { reply: "done", revision: next };
      }
      if (change.change === "remove") {
        if (now(change.path) === null) return { reply: "done", revision: null };
        if (now(change.path) !== change.expected) return { reply: "conflict", current: now(change.path) };
        this.files.delete(change.path);
        return { reply: "done", revision: null };
      }
      if (now(change.from) === null && now(change.to) === change.expected) return { reply: "done", revision: change.expected };
      if (now(change.from) !== change.expected || now(change.to) !== null) return { reply: "conflict", current: now(change.from) };
      this.files.set(change.to, this.files.get(change.from)!);
      this.files.delete(change.from);
      return { reply: "done", revision: change.expected };
    })();
    if (this.loseAnswers > 0) { this.loseAnswers--; throw new Error("unreachable"); }
    return reply;
  }
}

/** Merges by lines; not clean when both changed the same line. */
const core = {
  mergeNotes(base: string, ours: string, theirs: string) {
    const [b, o, t] = [base, ours, theirs].map((value) => value.split("\n"));
    if (b.length !== o.length || b.length !== t.length) return { clean: false, text: "" };
    const clean = b.every((line, at) => o[at] === line || t[at] === line || o[at] === t[at]);
    return { clean, text: b.map((line, at) => (o[at] === line ? t[at] : o[at])).join("\n") };
  },
} as unknown as Core;

function open(device: Device, options: { readOnly?: boolean; notesBytes?: number; now?: () => number; slowMs?: number; textOnly?: boolean } = {}) {
  const notices: GuestNotice[] = [];
  const link: { to: Device } = { to: device };
  const store = new GuestStore({
    read: (path) => link.to.read(path), load: (paths) => link.to.load(paths), change: (change, given) => link.to.change(change, given),
  }, { core, name: "Firefox on Windows", readOnly: () => !!options.readOnly, onNotice: (one) => notices.push(one), notesBytes: options.notesBytes, now: options.now, slowMs: options.slowMs, textOnly: () => !!options.textOnly, link: options.textOnly });
  store.hear(device.news());
  return { store, notices, link };
}
const edit = async (store: GuestStore, path: string, next: string) => store.writeIf(path, bytes(next), (await store.read(path)).revision);

test("the list comes first, and a file's bytes when it is opened", async () => {
  const device = new Device("a", { "A.md": "one", "B.md": "two" });
  const { store } = open(device);
  assert.deepEqual(await store.list(), ["A.md", "B.md"]);
  assert.deepEqual(device.asked, []);
  assert.equal(text((await store.read("B.md")).bytes), "two");
  await store.read("B.md");
  assert.deepEqual(device.asked, ["B.md"], "asked once");
  await assert.rejects(store.read("C.md"), { name: "NotFoundError" });
});

test("an edit is on the device at once, and unsent until its answer", async () => {
  const device = new Device("a", { "A.md": "one" });
  const { store } = open(device);
  let go = () => {};
  device.hold = new Promise((next) => { go = next; });
  await edit(store, "A.md", "one!");
  assert.equal(text((await store.read("A.md")).bytes), "one!");
  assert.deepEqual([store.saveState(), store.pending()], ["saving", ["A.md"]]);
  go();
  await settle();
  assert.equal(text(device.files.get("A.md")), "one!");
  assert.deepEqual([store.saveState(), store.pending()], ["saved", []]);
});

test("without an answer it soon says that the edit is not saved", async () => {
  const device = new Device("a", { "A.md": "one" });
  let go = () => {};
  device.hold = new Promise((next) => { go = next; });
  const { store } = open(device, { slowMs: 20 });
  await edit(store, "A.md", "two");
  assert.equal(store.saveState(), "saving");
  await new Promise((next) => setTimeout(next, 40));
  assert.equal(store.saveState(), "not_saved");
  go();
  await settle();
  assert.equal(store.saveState(), "saved");
});

test("edits made while one is under way are sent as one, on top of it", async () => {
  const device = new Device("a", { "A.md": "1" });
  const { store } = open(device);
  let go = () => {};
  device.hold = new Promise((next) => { go = next; });
  for (const next of ["2", "3", "4"]) await edit(store, "A.md", next);
  go();
  await settle();
  assert.equal(text(device.files.get("A.md")), "4");
  assert.equal(store.saveState(), "saved");
});

test("with no device in reach an edit stays, says so, and goes later", async () => {
  const device = new Device("a", { "A.md": "one" });
  const { store } = open(device);
  await store.read("A.md");
  device.way = "unreachable";
  await edit(store, "A.md", "two");
  await settle();
  assert.deepEqual([store.saveState(), store.pending()], ["not_saved", ["A.md"]]);
  assert.match(store.changesText(), /A\.md[^]*two/);
  await assert.rejects(store.readMany(["A.md", "x.md"]).then(() => store.read("A.md")).then(() => { throw new Error("read from memory"); }), /read from memory/);
  device.way = "open";
  store.retry();
  await settle();
  assert.equal(text(device.files.get("A.md")), "two");
  assert.equal(store.saveState(), "saved");
});

test("an answer that got lost makes no second change", async () => {
  const device = new Device("a", { "A.md": "one", "B.md": "b" });
  const { store, notices } = open(device);
  device.loseAnswers = 1;
  await edit(store, "A.md", "two");
  await settle();
  store.retry();
  await settle();
  device.loseAnswers = 1;
  const { revision } = await store.read("B.md");
  await store.renameIf("B.md", "C.md", revision);
  await settle();
  store.retry();
  await settle();
  assert.deepEqual([...device.files.keys()].sort(), ["A.md", "C.md"]);
  assert.deepEqual([store.saveState(), notices], ["saved", []]);
});

test("a change on another device is merged; where both changed the same line both versions stay", async () => {
  const device = new Device("a", { "A.md": "1\n2\n3", "B.md": "x" });
  const { store, notices } = open(device);
  await store.read("A.md");
  await store.read("B.md");
  device.files.set("A.md", bytes("1\n2\ntheirs"));
  device.files.set("B.md", bytes("theirs"));
  await edit(store, "A.md", "mine\n2\n3");
  await edit(store, "B.md", "mine");
  await settle();
  assert.equal(text(device.files.get("A.md")), "mine\n2\ntheirs");
  assert.equal(text((await store.read("A.md")).bytes), "mine\n2\ntheirs");
  assert.equal(text(device.files.get("B.md")), "theirs");
  assert.equal(text((await store.read("B.md")).bytes), "theirs");
  const copy = [...device.files.keys()].find((path) => path.startsWith("B (conflict, Firefox on Windows "))!;
  assert.equal(text(device.files.get(copy)), "mine");
  assert.deepEqual(notices, [{ path: "B.md", what: "copy", copy }]);
  assert.equal(store.saveState(), "saved");
});

test("news does not take the place of what waits to be sent", async () => {
  const device = new Device("a", { "A.md": "1\n2" });
  const { store } = open(device);
  await store.read("A.md");
  let go = () => {};
  device.hold = new Promise((next) => { go = next; });
  await edit(store, "A.md", "mine\n2");
  device.files.set("A.md", bytes("1\ntheirs"));
  store.hear(device.news());
  assert.equal(text((await store.read("A.md")).bytes), "mine\n2");
  go();
  await settle();
  assert.equal(text(device.files.get("A.md")), "mine\ntheirs");
});

test("a note that was deleted elsewhere comes back with an edit, and one changed elsewhere is not deleted", async () => {
  const device = new Device("a", { "A.md": "a", "B.md": "b" });
  const { store, notices } = open(device);
  await store.read("A.md");
  await store.read("B.md");
  device.files.delete("A.md");
  await edit(store, "A.md", "kept");
  await settle();
  assert.equal(text(device.files.get("A.md")), "kept");
  device.files.set("B.md", bytes("new words"));
  await store.remove("B.md");
  await settle();
  assert.equal(text(device.files.get("B.md")), "new words");
  assert.equal(text((await store.read("B.md")).bytes), "new words");
  assert.deepEqual(notices, [{ path: "B.md", what: "kept" }]);
});

test("a note moved here and changed there is moved with the words it has there", async () => {
  const device = new Device("a", { "A.md": "a" });
  const { store } = open(device);
  const { revision } = await store.read("A.md");
  device.files.set("A.md", bytes("theirs"));
  await store.renameIf("A.md", "B.md", revision);
  await settle();
  assert.deepEqual([...device.files].map(([path, value]) => [path, text(value)]), [["B.md", "theirs"]]);
  assert.equal(text((await store.read("B.md")).bytes), "theirs");
  assert.deepEqual(await store.list(), ["B.md"]);
});

test("a file made and moved before it was sent arrives once, under its new name", async () => {
  const device = new Device("a");
  const { store } = open(device);
  device.way = "unreachable";
  await store.writeIf("New.md", bytes("hello"), null);
  await store.renameIf("New.md", "Named.md", (await store.read("New.md")).revision);
  await edit(store, "Named.md", "hello again");
  await settle();
  device.way = "open";
  store.retry();
  await settle();
  assert.deepEqual([...device.files].map(([path, value]) => [path, text(value)]), [["Named.md", "hello again"]]);
  assert.equal(store.saveState(), "saved");
});

test("what one device took is made again on another that has not heard of it", async () => {
  const phone = new Device("phone", { "A.md": "old", "B.md": "b" });
  const laptop = new Device("laptop", { "A.md": "old", "B.md": "b" });
  const { store, link } = open(phone);
  await edit(store, "A.md", "new");
  await settle();
  assert.equal(text(phone.files.get("A.md")), "new");
  link.to = laptop;
  store.hear(laptop.news());
  await settle();
  assert.equal(text(laptop.files.get("A.md")), "new");
  assert.equal(text((await store.read("A.md")).bytes), "new");
});

test("a row of changes one device took is made again on another, whole and in order", async () => {
  const phone = new Device("phone", { "A.md": "0" });
  const laptop = new Device("laptop", { "A.md": "0" });
  const { store, link } = open(phone);
  for (const next of ["1", "2"]) { await edit(store, "A.md", next); await settle(); }
  await store.renameIf("A.md", "B.md", (await store.read("A.md")).revision);
  await settle();
  await store.writeIf("C.md", bytes("c"), null);
  await settle();
  link.to = laptop;
  store.hear(laptop.news());
  await settle();
  const all = (device: Device) => [...device.files].map(([path, value]) => [path, text(value)]).sort();
  assert.deepEqual(all(laptop), [["B.md", "2"], ["C.md", "c"]]);
  assert.deepEqual(all(laptop), all(phone));
  assert.deepEqual(await store.list(), ["B.md", "C.md"]);
});

test("a device that went on since is not taken back to an older edit", async () => {
  const phone = new Device("phone", { "A.md": "old" });
  const { store, link } = open(phone);
  await edit(store, "A.md", "new");
  await settle();
  const laptop = new Device("laptop", { "A.md": "newer still" });
  link.to = laptop;
  store.hear(laptop.news());
  await settle();
  assert.equal(text(laptop.files.get("A.md")), "newer still");
  assert.equal(text((await store.read("A.md")).bytes), "newer still");
});

test("when the session is over nothing is sent, and what is unsent stays until it is given up", async () => {
  const device = new Device("a", { "A.md": "one" });
  const { store } = open(device);
  await store.read("A.md");
  device.way = "over";
  await edit(store, "A.md", "two");
  await settle();
  device.way = "open";
  store.retry();
  await settle();
  assert.equal(text(device.files.get("A.md")), "one");
  assert.deepEqual([store.saveState(), store.pending()], ["not_saved", ["A.md"]]);
  await edit(store, "A.md", "three, typed as it ended");
  await settle();
  assert.equal(text(device.files.get("A.md")), "one", "nothing is sent any more");
  assert.match(store.changesText(), /typed as it ended/);
  store.stop();
  await assert.rejects(edit(store, "A.md", "four"), { code: "session_over" });
  store.wipe();
  assert.deepEqual([store.pending(), await store.list(), store.changesText()], [[], [], ""]);
});

test("a session that only reads writes nothing, and no session changes the devices' own settings", async () => {
  const device = new Device("a", { "A.md": "one", ".frostflake/sync.json": "{}" });
  await assert.rejects(edit(open(device, { readOnly: true }).store, "A.md", "two"), { code: "read_only" });
  const { store } = open(device);
  await assert.rejects(edit(store, ".frostflake/sync.json", "[]"), { code: "read_only" });
  await settle();
  assert.equal(text(device.files.get(".frostflake/sync.json")), "{}");
  for (const [path, may] of [["A.md", true], [".hidden.md", true], [".frostflake/tasks.json", true], [".trash/A.md", true],
    [".frostflake/connections/x.json", false], [".Frostflake/Agents/a.md", false], [".frostflake/switches/claude.json", false], [".frostflake/devices/0123456789abcdef.json", false], [".obsidian/app.json", false], [".git/config", false]] as const) {
    assert.equal(guestMayWrite(path), may, path);
  }
});

test("notes past the limit are found by name only, opened one by one, and not moved", async () => {
  const device = new Device("a", { "A.md": "12345", "B.md": "12345", "C.md": "12345", "P.png": "x" });
  const { store } = open(device, { notesBytes: 10 });
  const read = await store.readMany(["A.md", "B.md", "C.md"]);
  assert.deepEqual(read.map((note) => text(note?.bytes)), ["12345", "12345", null]);
  assert.equal(store.leftOut, 1);
  const { revision } = await store.read("C.md");
  await assert.rejects(store.renameIf("C.md", "D.md", revision), { code: "too_large" });
  await store.renameIf("P.png", "Q.png", (await store.read("P.png")).revision);
});

test("reading many notes says when no device answers, so the search does not claim to be whole", async () => {
  const device = new Device("a", { "A.md": "one" });
  const { store } = open(device);
  device.way = "unreachable";
  await assert.rejects(store.readMany(["A.md"]), { code: "unreachable" });
  device.way = "open";
  assert.equal(text((await store.readMany(["A.md"]))[0]?.bytes), "one");
});

test("the guest's own modules import nothing that opens storage", () => {
  const source = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  for (const file of ["guest-worker.ts", "guest-store.ts", "guest-session.ts", "guest-main.tsx", "mesh-socket.ts"]) {
    const imports = [...source(file).matchAll(/^import (?!type)[^"]*?from "([^"]+)"/gm)].map((found) => found[1]);
    for (const name of imports) assert.doesNotMatch(name, /storage|state|snapshots|vaults|drafts|server-config/, `${file} imports ${name}`);
    assert.doesNotMatch(source(file), /indexedDB|getDirectory|localStorage|sessionStorage|document\.cookie|caches\./, file);
  }
});

test("the guest of a note changes its text and nothing else", async () => {
  const device = new Device("laptop", { "Lake.md": "one\n" });
  const { store } = open(device, { textOnly: true });
  await edit(store, "Lake.md", "two\n");
  await settle();
  assert.equal(text(device.files.get("Lake.md")), "two\n");
  const { revision } = await store.read("Lake.md");
  const refused = { code: "not_for_guests" };
  await assert.rejects(store.writeIf("New.md", bytes("x"), null), refused);
  await assert.rejects(store.put(".trash/x.md", bytes("x")), refused);
  await assert.rejects(store.removeIf("Lake.md", revision), refused);
  await assert.rejects(store.renameIf("Lake.md", "Other.md", revision), refused);
  assert.deepEqual([...device.files.keys()], ["Lake.md"]);
  assert.deepEqual(store.pending(), []);
});

test("what the guest of a note wrote is kept to be copied when two wrote in one place", async () => {
  const device = new Device("laptop", { "Lake.md": "one\n" });
  const { store, notices } = open(device, { textOnly: true });
  await store.read("Lake.md");
  device.files.set("Lake.md", bytes("theirs\n"));
  await edit(store, "Lake.md", "mine\n");
  await settle();
  assert.equal(text(device.files.get("Lake.md")), "theirs\n");
  assert.equal(text((await store.read("Lake.md")).bytes), "theirs\n");
  assert.deepEqual(notices, [{ path: "Lake.md", what: "differs" }]);
  // A second time does not cost the words of the first.
  device.files.set("Lake.md", bytes("theirs again\n"));
  await edit(store, "Lake.md", "mine again\n");
  await settle();
  assert.match(store.changesText(), /mine\n[^]*mine again\n/);
  assert.equal(store.saveState(), "not_saved");
  store.copied();
  assert.equal(store.saveState(), "saved");
  assert.equal(store.changesText(), "");
});

test("a shared note that was deleted does not come back through its guest, and the words stay", async () => {
  const device = new Device("laptop", { "Lake.md": "one\n" });
  const { store, notices } = open(device, { textOnly: true });
  await store.read("Lake.md");
  device.files.delete("Lake.md");
  await edit(store, "Lake.md", "mine\n");
  await settle();
  assert.equal(device.files.size, 0);
  assert.deepEqual(await store.list(), []);
  assert.deepEqual(notices, [{ path: "Lake.md", what: "gone" }]);
  assert.match(store.changesText(), /mine/);
});
