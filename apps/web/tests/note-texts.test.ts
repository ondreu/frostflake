import assert from "node:assert/strict";
import { test } from "node:test";
import { noteTexts } from "../src/note-texts.ts";

const encode = (text: string) => new TextEncoder().encode(text);

function vault(start: Record<string, string | Uint8Array>) {
  const files = new Map<string, { bytes: Uint8Array; modified: number | null }>();
  const reads: string[] = [];
  let now = 100_000;
  const put = (path: string, text: string | Uint8Array, modified: number | null = now) =>
    files.set(path, { bytes: typeof text === "string" ? encode(text) : text, modified });
  for (const [path, text] of Object.entries(start)) put(path, text, 1_000);
  const store = {
    files: async () => [...files].map(([path, { bytes, modified }]) => ({ path, size: bytes.length, modified })),
    read: async (path: string) => {
      reads.push(path);
      await new Promise((resolve) => setTimeout(resolve, 1));
      const file = files.get(path);
      if (!file) throw new Error("gone");
      return { path, bytes: file.bytes, revision: new TextDecoder().decode(file.bytes) };
    },
  };
  return { files, reads, put, ask: noteTexts(store, () => now), later: (ms: number) => { now += ms; }, taken: () => reads.splice(0).sort() };
}
const texts = (notes: { path: string; source: string }[]) => notes.map(({ path, source }) => `${path}=${source}`);

test("only a changed note is read again, and a removed one is left out", async () => {
  const at = vault({ "b.md": "two", "a.md": "one", ".hidden/x.md": "no", "c.png": "no" });
  assert.deepEqual(texts(await at.ask()), ["a.md=one", "b.md=two"]);
  assert.deepEqual(at.taken(), ["a.md", "b.md"]);
  await at.ask();
  assert.deepEqual(at.taken(), []);
  at.put("b.md", "2!!");
  at.files.delete("a.md");
  at.later(10_000);
  assert.deepEqual(texts(await at.ask()), ["b.md=2!!"]);
  assert.deepEqual(at.taken(), ["b.md"]);
});

test("a note written a moment ago is read each time: the same time and size can hold other text", async () => {
  const at = vault({ "a.md": "one" });
  at.put("a.md", "two");
  assert.deepEqual(texts(await at.ask()), ["a.md=two"]);
  at.put("a.md", "six");
  assert.deepEqual(texts(await at.ask()), ["a.md=six"]);
});

test("a store without times is read every time", async () => {
  const at = vault({});
  at.put("a.md", "one", null);
  await at.ask();
  at.put("a.md", "two", null);
  assert.deepEqual(texts(await at.ask()), ["a.md=two"]);
});

test("a question asked during a look sees what was written meanwhile", async () => {
  const at = vault({ "a.md": "one" });
  const first = at.ask();
  await new Promise((resolve) => setTimeout(resolve, 0));
  at.put("b.md", "new");
  const [, second, third] = await Promise.all([first, at.ask(), at.ask()]);
  assert.deepEqual(texts(second), ["a.md=one", "b.md=new"]);
  assert.deepEqual(texts(third), texts(second));
});

test("a file that is not text is left out and not read again", async () => {
  const at = vault({ "a.md": new Uint8Array([0xff, 0xfe, 0x00]), "b.md": "\ufeffkept" });
  assert.deepEqual(texts(await at.ask()), ["b.md=\ufeffkept"]);
  at.taken();
  await at.ask();
  assert.deepEqual(at.taken(), []);
});

test("the files come with the notes of the same look, and only notes are read", async () => {
  const at = vault({ "b.md": "two", "a.png": "picture", ".hidden/x.md": "no" });
  const { notes, files } = await at.ask.withFiles();
  assert.deepEqual(texts(notes), ["b.md=two"]);
  assert.deepEqual(files.map(({ path, size }) => [path, size]), [["b.md", 3], ["a.png", 7]]);
  assert.deepEqual(at.taken(), ["b.md"]);
});
