import assert from "node:assert/strict";
import { test } from "node:test";
import { follow, noteSearch, noticing } from "../src/note-search.ts";
import { noteTexts } from "../src/note-texts.ts";
import { SearchWorker } from "../src/search-index.ts";
import { searchRequest } from "../../../packages/ui/src/search-request.ts";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const ask = (query: string) => searchRequest(query);

function vault(readTime = 1) {
  const files = new Map<string, { text: string; modified: number }>();
  const looks = { count: 0, read: [] as string[] };
  const store = {
    name: "v",
    files: async () => { looks.count += 1; return [...files].map(([path, { text, modified }]) => ({ path, size: text.length, modified })); },
    read: async () => { throw new Error("one by one"); },
    readMany: async (paths: string[]) => {
      await wait(readTime);
      looks.read.push(...paths);
      return paths.map((path) => { const file = files.get(path); return file ? { path, bytes: new TextEncoder().encode(file.text), revision: file.text } : null; });
    },
    put: async (path: string, text: string) => { files.set(path, { text, modified: 5 }); },
  };
  /** The index: null is a file known by its name only. */
  const index = new Map<string, string | null>();
  const sink = (changed: { path: string; source: string | null }[], gone: string[]) => {
    for (const path of gone) index.delete(path);
    for (const { path, source } of changed) index.set(path, source);
  };
  return { files, looks, store, index, sink };
}

test("the index follows what was written, changed and removed, and reads only that", async () => {
  const { files, looks, store, index, sink } = vault();
  files.set("a.md", { text: "red hut", modified: 1 }).set("b.md", { text: "blue hut", modified: 1 }).set("c.csv", { text: "x", modified: 1 })
    .set(".x/c.md", { text: "hut", modified: 1 }).set("d.png", { text: "x", modified: 1 });
  const following = follow(store, sink, () => 100_000);
  assert.equal(await following.ready(1_000), null);
  assert.deepEqual([...index], [["a.md", "red hut"], ["b.md", "blue hut"], ["c.csv", null]]);
  looks.read.length = 0;
  files.set("a.md", { text: "a train", modified: 2 }).set("e.md", { text: "new hut", modified: 2 });
  files.delete("b.md");
  files.delete("c.csv");
  following.stale();
  assert.equal(await following.ready(1_000), null);
  assert.deepEqual([...index], [["a.md", "a train"], ["e.md", "new hut"]]);
  assert.deepEqual(looks.read.sort(), ["a.md", "e.md"]);
});

test("a question does not wait for a large vault: it says how far reading is, with every name known", async () => {
  const { files, store, index, sink } = vault(60);
  for (let at = 0; at < 1_000; at += 1) files.set(`n${at}.md`, { text: `text ${at}`, modified: at });
  const following = follow(store, sink, () => 100_000);
  const started = performance.now();
  const reading = await following.ready(20);
  assert.ok(performance.now() - started < 55, "the question waited for the notes");
  assert.deepEqual(reading, { done: 0, total: 1_000 });
  assert.equal(index.size, 1_000);
  await wait(90);
  assert.equal(index.get("n999.md"), "text 999", "what was written last is read first");
  assert.equal(index.get("n0.md"), null);
  while (await following.ready(200)) { /* asked again, as the page does */ }
  assert.equal(index.get("n0.md"), "text 0");
});

test("a write during a look is in the answer after it", async () => {
  const { files, store, index, sink } = vault(20);
  files.set("a.md", { text: "hut", modified: 1 });
  const following = follow(store, sink, () => 100_000);
  const first = following.ready(1_000);
  await wait(5);
  files.set("b.md", { text: "hut", modified: 2 });
  following.stale();
  assert.equal(await first, null);
  assert.deepEqual([...index.keys()], ["a.md", "b.md"]);
});

test("a note that is read again but says the same is not given to the index, or the model, again", async () => {
  const { files, looks, store, sink } = vault();
  // No time that proves the text is the same: read on every look.
  files.set("a.md", { text: "hut", modified: 100_000 });
  let given = 0;
  const following = follow(store, (changed, gone) => { given += changed.filter(({ source }) => source !== null).length; sink(changed, gone); }, () => 100_000);
  for (let turn = 0; turn < 3; turn += 1) { following.stale(); assert.equal(await following.ready(1_000), null); }
  assert.equal(looks.read.length, 3);
  assert.equal(given, 1);
});

test("a store tells of its writes, and only of those", async () => {
  const { store } = vault();
  let wrote = 0;
  const watched = noticing(store, () => { wrote += 1; });
  await watched.files();
  assert.equal(wrote, 0);
  await watched.put("a.md", "x");
  assert.equal(wrote, 1);
  assert.equal(watched.name, "v");
});

test("many notes come in the order of their paths, each with its own text", async () => {
  const { files, store } = vault();
  for (let at = 999; at >= 0; at -= 1) files.set(`n${String(at).padStart(3, "0")}.md`, { text: `text ${at}`, modified: 1 });
  const notes = await noteTexts(store, () => 100_000)();
  assert.equal(notes.length, 1000);
  notes.forEach(({ path, source }, at) => assert.deepEqual([path, source], [`n${String(at).padStart(3, "0")}.md`, `text ${at}`]));
});

type Posted = { id: number; op: string; [key: string]: unknown };
function thread() {
  const made = { posted: [] as Posted[], ended: 0, onmessage: null as null | ((event: never) => void), onerror: null as null | ((event: never) => void),
    postMessage(message: Posted) { made.posted.push(message); }, terminate() { made.ended += 1; },
    reply(op: string, reply: object) { made.onmessage!({ data: { id: made.posted.findLast((message) => message.op === op)!.id, ...reply } } as never); } };
  return made;
}

test("a worker that fails is replaced once, and a refused question says why", async () => {
  const { store } = vault();
  const made: ReturnType<typeof thread>[] = [];
  const desk = noteSearch({ ...store, sharedByName: true }, "v", () => { made.push(thread()); return new SearchWorker(made.at(-1)! as never); }, 20);
  const lost = desk.search(ask("a"));
  assert.deepEqual(made[0].posted.map(({ op }) => op), ["open", "find"], "the worker opens the store by itself");
  made[0].reply("find", { failed: "NotFoundError" });
  await wait(1);
  assert.equal(made[0].ended, 1);
  await wait(10);
  assert.ok(made[1].posted.some(({ op }) => op === "update" || op === "find"), "the page reads a store the worker cannot open");
  while (!made[1].posted.some(({ op }) => op === "find")) { for (const { id, op } of made[1].posted) if (op === "update") made[1].onmessage!({ data: { id, value: null } } as never); await wait(1); }
  made[1].reply("find", { value: { hits: [], reading: null } });
  assert.deepEqual(await lost, { hits: [], reading: null });
  const refused = desk.search(ask("bad"));
  await wait(140);
  made[1].reply("find", { refused: { code: "invalid_request" } });
  await assert.rejects(refused, { code: "invalid_request" });
  await wait(40);
  assert.equal(made[1].ended, 1, "an idle worker gives its memory back");
});
