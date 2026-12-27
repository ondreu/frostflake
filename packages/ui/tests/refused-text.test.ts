import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { NoteDraft } from "../src/draft-store.ts";
import { RefusedTexts, refusedTextKey, refusedTexts } from "../src/refused-text.ts";

const disk = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: (key: string) => disk.get(key) ?? null, setItem: (key: string, value: string) => { disk.set(key, value); }, removeItem: (key: string) => { disk.delete(key); },
} });
beforeEach(() => disk.clear());

function host() {
  const drafts = new Map<string, NoteDraft>();
  return { drafts, fail: false,
    async putDraft(draft: NoteDraft) { if (this.fail) throw new Error("full"); drafts.set(draft.path, draft); },
    async getDraft(path: string) { if (this.fail) throw new Error("closed"); return drafts.get(path) ?? null; },
    async clearDraft(path: string) { drafts.delete(path); } };
}
const words = (texts: RefusedTexts, path = "a.md") => texts.of(path).map(({ text }) => text);
/** The same vault after a reload. */
async function reopened(store: ReturnType<typeof host>, path = "a.md") {
  const texts = new RefusedTexts(store, "v");
  await texts.load(path);
  return words(texts, path);
}

test("the text is safe before anything is awaited, and in the store after it", async () => {
  const store = host();
  const texts = new RefusedTexts(store, "v");
  texts.keep("a.md", { id: "1", text: "mine" });
  assert.equal(disk.size, 1, "at once");
  assert.equal(texts.hasUnstored(), false);
  await texts.settled();
  assert.equal(disk.size, 0, "the store has it");
  assert.deepEqual([...store.drafts.keys()], [refusedTextKey("a.md")], "never under the note's own key, where a draft is written into the note");
  assert.deepEqual(await reopened(store), ["mine"]);
  assert.deepEqual(await reopened(store, "b.md"), []);
});

test("a second refusal joins the first, and the same one grows", async () => {
  const store = host();
  await (async () => { const texts = new RefusedTexts(store, "v"); texts.keep("a.md", { id: "1", text: "one" }); await texts.settled(); })();
  // After a reload, and before the store was read.
  const texts = new RefusedTexts(store, "v");
  texts.keep("a.md", { id: "2", text: "tw" });
  texts.keep("a.md", { id: "2", text: "two" });
  await texts.load("a.md");
  assert.deepEqual(words(texts), ["one", "two"]);
  assert.deepEqual(await reopened(store), ["one", "two"]);
});

test("copied: out of the store and still in sight; dismissed: gone, also from a write on its way", async () => {
  const store = host();
  const texts = new RefusedTexts(store, "v");
  texts.keep("a.md", { id: "1", text: "one" });
  texts.keep("a.md", { id: "2", text: "two" });
  texts.answer("a.md", ["1"], true);
  await texts.settled();
  assert.deepEqual(words(texts), ["one", "two"]);
  assert.deepEqual(await reopened(store), ["two"]);
  texts.answer("a.md", ["1", "2"]);
  texts.keep("a.md", { id: "2", text: "two again" });
  await texts.load("a.md");
  assert.deepEqual(words(texts), []);
  assert.equal(store.drafts.size + disk.size, 0);
  assert.ok(texts.isAnswered("2"), "what is typed after it needs another id");
});

test("a store that fails leaves the synchronous copy; without one the page asks", async () => {
  const store = host();
  store.fail = true;
  const texts = new RefusedTexts(store, "v");
  texts.keep("a.md", { id: "1", text: "one" });
  await texts.settled();
  assert.equal(texts.hasUnstored(), false);
  assert.deepEqual(await reopened(store), ["one"]);
  const bare = new RefusedTexts(store);
  bare.keep("a.md", { id: "1", text: "one" });
  await bare.settled();
  assert.equal(bare.hasUnstored(), true);
  assert.deepEqual(words(bare), ["one"]);
});

test("it goes with a note that is moved", async () => {
  const store = host();
  const texts = new RefusedTexts(store, "v");
  texts.keep("a.md", { id: "1", text: "one" });
  texts.move("a.md", "b.md");
  assert.deepEqual(words(texts, "b.md"), ["one"], "at once");
  await texts.settled();
  assert.deepEqual([await reopened(store), await reopened(store, "b.md")], [[], ["one"]]);
});

test("one keeper for a vault, whichever editor asks", () => {
  const store = host();
  assert.equal(refusedTexts(store, "v"), refusedTexts(store, "v"));
  assert.notEqual(refusedTexts(store, "v"), refusedTexts(store, "w"));
});
