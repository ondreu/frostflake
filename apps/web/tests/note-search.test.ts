import assert from "node:assert/strict";
import { test } from "node:test";
import { answerSearches, noteSearch } from "../src/note-search.ts";
import { noteChanges, noteTexts } from "../src/note-texts.ts";

const page = (paths: string[]) => ({ hits: paths.map((path) => ({ path, title: path, excerpt: "" })), next_cursor: null });
const ask = (id: number, query: string) => ({ id, vault: "v", query, criteria: null, cursor: null, limit: 20 });

function vault() {
  const files = new Map<string, { text: string; modified: number }>();
  const looks = { count: 0, read: [] as string[] };
  const store = {
    files: async () => { looks.count += 1; return [...files].map(([path, { text, modified }]) => ({ path, size: text.length, modified })); },
    read: async () => { throw new Error("one by one"); },
    readMany: async (paths: string[]) => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      looks.read.push(...paths);
      return paths.map((path) => { const file = files.get(path); return file ? { path, bytes: new TextEncoder().encode(file.text), revision: file.text } : null; });
    },
  };
  const index = new Map<string, string>();
  const core = {
    indexUpsert: (notes: { path: string; source: string }[]) => { for (const { path, source } of notes) index.set(path, source); },
    indexRemove: (paths: string[]) => { for (const path of paths) index.delete(path); },
    indexSearch: (query: string) => {
      if (query === "bad") throw { code: "invalid_request" };
      return page([...index].filter(([, text]) => text.includes(query)).map(([path]) => path));
    },
  };
  return { files, looks, store, search: answerSearches(core, noteChanges(store, () => 100_000)) };
}

test("a search sees what was written, changed and removed since the last one, and reads only that", async () => {
  const { files, looks, search } = vault();
  files.set("a.md", { text: "red hut", modified: 1 }).set("b.md", { text: "blue hut", modified: 1 }).set(".x/c.md", { text: "hut", modified: 1 });
  assert.deepEqual(await search(ask(1, "hut")), { id: 1, page: page(["a.md", "b.md"]) });
  looks.read.length = 0;
  files.set("a.md", { text: "a train", modified: 2 }).set("d.md", { text: "new hut", modified: 2 });
  files.delete("b.md");
  assert.deepEqual(await search(ask(2, "hut")), { id: 2, page: page(["d.md"]) });
  assert.deepEqual(looks.read, ["a.md", "d.md"]);
});

test("searches typed one after another share a look, but never one that began before a write", async () => {
  const { files, looks, search } = vault();
  files.set("a.md", { text: "hut", modified: 1 });
  const first = search(ask(1, "hut"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  files.set("b.md", { text: "hut", modified: 2 });
  const rest = await Promise.all([2, 3, 4, 5].map((id) => search(ask(id, "hut"))));
  await first;
  for (const [at, reply] of rest.entries()) assert.deepEqual(reply, { id: at + 2, page: page(["a.md", "b.md"]) });
  assert.equal(looks.count, 2);
});

test("a refused question says why and the next is answered", async () => {
  const { files, search } = vault();
  files.set("a.md", { text: "hut", modified: 1 });
  assert.deepEqual(await search(ask(1, "bad")), { id: 1, refused: { code: "invalid_request" } });
  assert.deepEqual(await search(ask(2, "hut")), { id: 2, page: page(["a.md"]) });
});

test("many notes come in the order of their paths, each with its own text", async () => {
  const { files, store } = vault();
  for (let at = 999; at >= 0; at -= 1) files.set(`n${String(at).padStart(3, "0")}.md`, { text: `text ${at}`, modified: 1 });
  const notes = await noteTexts(store, () => 100_000)();
  assert.equal(notes.length, 1000);
  notes.forEach(({ path, source }, at) => assert.deepEqual([path, source], [`n${String(at).padStart(3, "0")}.md`, `text ${at}`]));
});

function worker() {
  const made = { posted: [] as { id: number }[], ended: 0, onmessage: null as null | ((event: never) => void), onerror: null as null | ((event: never) => void),
    postMessage(message: { id: number }) { made.posted.push(message); }, terminate() { made.ended += 1; } };
  return made;
}

test("a worker that fails or dies leaves no question open, and the next question starts another", async () => {
  const made: ReturnType<typeof worker>[] = [];
  const search = noteSearch("v", () => { made.push(worker()); return made.at(-1)! as never; }, 1);
  const lost = [search("a", null, null, 20), search("b", null, null, 20)];
  made[0].onmessage!({ data: { id: 1, failed: "NotFoundError" } } as never);
  assert.deepEqual(await Promise.all(lost), [null, null]);
  assert.equal(made[0].ended, 1);
  const next = search("c", null, null, 20);
  made[1].onmessage!({ data: { id: 3, page: page(["c.md"]) } } as never);
  assert.deepEqual(await next, page(["c.md"]));
  const refused = search("bad", null, null, 20);
  made[1].onmessage!({ data: { id: 4, refused: { code: "invalid_request" } } } as never);
  await assert.rejects(refused, { code: "invalid_request" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(made[1].ended, 1, "an idle worker gives its memory back");
  const broken = noteSearch("v", () => { throw new Error("no workers here"); });
  assert.equal(await broken("a", null, null, 20), null);
});
