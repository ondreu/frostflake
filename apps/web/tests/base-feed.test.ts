import assert from "node:assert/strict";
import { test } from "node:test";
import { baseFeed, type BaseFile } from "../src/base-feed.ts";
import type { Source } from "../src/note-texts.ts";

const encode = (text: string) => new TextEncoder().encode(text);

/** A store, and a core that keeps what it is handed. */
function setup(start: Record<string, string>, slow = 0, lookedAt = 0) {
  const files = new Map(Object.entries(start).map(([path, text]) => [path, { bytes: encode(text), modified: 1_000 }]));
  const reads: string[] = [];
  const rows = new Map<string, BaseFile>();
  let now = 100_000, clears = 0;
  const store = {
    files: async () => { now += slow; return [...files].map(([path, { bytes, modified }]) => ({ path, size: bytes.length, modified })); },
    read: async (path: string) => {
      reads.push(path);
      const file = files.get(path);
      if (!file) throw new Error("gone");
      return { path, bytes: file.bytes, revision: new TextDecoder().decode(file.bytes) };
    },
  } as unknown as Source;
  const feed = baseFeed(store, ({ files: changed, gone, clear }) => {
    if (clear) { rows.clear(); clears += 1; }
    for (const path of gone) rows.delete(path);
    for (const file of changed) rows.set(file.path, file);
  }, () => now, lookedAt);
  return {
    rows, reads, feed, clears: () => clears, later: (ms: number) => { now += ms; },
    put: (path: string, text: string) => files.set(path, { bytes: encode(text), modified: now }), putBytes: (path: string, bytes: Uint8Array<ArrayBuffer>) => files.set(path, { bytes, modified: now }), remove: (path: string) => files.delete(path),
    has: () => [...rows.values()].map(({ path, text, size }) => `${path} ${text || size}`).sort(),
    look: (changed: string[] | null = null, templates: string | null = "Templates") => feed({ templates, changed, large: false }),
  };
}

test("after one changed note only that note is read again", async () => {
  const at = setup({ "a.md": "one", "b.md": "two", "pic.png": "1234", ".hidden/x.md": "no", "Templates/t.md": "no" });
  assert.equal(await at.look(), false);
  assert.deepEqual(at.has(), ["a.md one", "b.md two", "pic.png 4"]);
  at.reads.length = 0;
  at.later(10_000);
  at.put("b.md", "2!!");
  at.remove("pic.png");
  at.later(10_000);
  await at.look();
  assert.deepEqual(at.has(), ["a.md one", "b.md 2!!"]);
  assert.deepEqual(at.reads, ["b.md"]);
  assert.equal(at.clears(), 1);
});

test("in a vault that is slow to look through a named change is all that is looked at", async () => {
  const at = setup({ "a.md": "one", "b.md": "two" }, 1_000);
  await at.look();
  at.reads.length = 0;
  at.put("b.md", "2");
  at.put("new.md", "3");
  assert.equal(await at.look(["b.md", "new.md", "gone.md"]), false);
  assert.deepEqual(at.has(), ["a.md one", "b.md 2", "new.md 3"]);
  // Something else was changed too: after a while the answer says that it may be old.
  at.put("a.md", "1");
  at.later(20_000);
  assert.equal(await at.look(["b.md"]), true);
  at.later(10_000);
  assert.equal(await at.look(), false);
  assert.deepEqual(at.has(), ["a.md 1", "b.md 2", "new.md 3"]);
});

test("in a small vault on a slow machine a change from elsewhere shows at once, whatever was said", async () => {
  const at = setup({ "a.md": "one", "b.md": "two" }, 1_000, 5_000);
  await at.look();
  at.put("a.md", "1");
  assert.equal(await at.look([]), false);
  assert.deepEqual(at.has(), ["a.md 1", "b.md two"]);
});

test("another templates folder begins again", async () => {
  const at = setup({ "Templates/t.md": "one", "Shapes/s.md": "two" });
  await at.look();
  assert.deepEqual(at.has(), ["Shapes/s.md two"]);
  await at.look(null, "Shapes");
  assert.deepEqual(at.has(), ["Templates/t.md one"]);
  assert.equal(at.clears(), 2);
});

test("a note that is no text has no row, as on the desktop", async () => {
  const at = setup({ "a.md": "one", "b.md": "two" });
  at.putBytes("b.md", new Uint8Array([0xff, 0xfe, 0x00]));
  await at.look();
  assert.deepEqual(at.has(), ["a.md one"]);
});
