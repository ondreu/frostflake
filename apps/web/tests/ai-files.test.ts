import assert from "node:assert/strict";
import { test } from "node:test";
import { aiFiles } from "../src/ai-files.ts";
import type { NoteStore } from "../src/storage.ts";

const good = ".frostflake/chats/one/0000000000001-a.json";
const LIMIT = 1024 * 1024;

function vault(files: Record<string, Uint8Array>, broken: string[] = []) {
  const stored = new Map(Object.entries(files));
  const store = {
    list: async () => [...stored.keys()],
    readBytes: async (path: string) => {
      if (broken.includes(path)) throw new Error("NotReadableError");
      return stored.get(path) ?? null;
    },
    renameIf: async (from: string, to: string, expected: string) => {
      assert.equal(expected, `r${stored.get(from)!.length}`);
      stored.set(to, stored.get(from)!); stored.delete(from); },
    put: async (path: string, bytes: Uint8Array) => { stored.set(path, bytes); },
    writeIf: async (path: string, bytes: Uint8Array) => { stored.set(path, bytes); },
  } as unknown as NoteStore;
  return { stored, files: aiFiles({ store, revision: (bytes) => { new TextDecoder("utf-8", { fatal: true }).decode(bytes); return `r${bytes.length}`; }, hash: async (bytes) => `r${bytes.length}`, writable: () => true, onWrite: () => {} }) };
}

test("one broken or oversized file does not hide the others", async () => {
  const at = (id: string) => `.frostflake/chats/one/${id}.json`;
  const { files } = vault({
    [good]: new TextEncoder().encode("{}"), [at("2-notext")]: new Uint8Array([0xff, 0xfe]),
    [at("3-large")]: new Uint8Array(LIMIT + 1).fill(32), [at("4-full")]: new Uint8Array(LIMIT).fill(32), [at("5-broken")]: new Uint8Array(1),
  }, [at("5-broken")]);
  const read = await files.read([good, at("2-notext"), at("3-large"), at("4-full"), at("5-broken"), at("6-gone")]);
  assert.deepEqual(read.map((file) => file?.revision ?? null), ["r2", null, null, `r${LIMIT}`, null, null]);
  await assert.rejects(files.read(["Note.md"]), { code: "invalid_path" });
});

test("the web writes no larger AI file than the other apps read", async () => {
  const { files, stored } = vault({});
  // Two bytes each: the limit is in bytes, not characters.
  await assert.rejects(files.write(good, "ž".repeat(LIMIT / 2 + 1), null), { kind: "failed", code: "too_large" });
  assert.equal(stored.size, 0);
  await files.write(good, "ž".repeat(LIMIT / 2), null);
  assert.equal(stored.get(good)?.length, LIMIT);
});

test("a file nobody can read goes to the Trash whole; one that can be read needs its revision", async () => {
  const path = ".frostflake/memory/frosty.md";
  for (const bytes of [new Uint8Array([0xff, 0xfe]), new Uint8Array(LIMIT + 1).fill(32)]) {
    const { files, stored } = vault({ [path]: bytes });
    const target = await files.trash(path, null);
    assert.equal(stored.has(path), false);
    assert.equal(stored.get(target), bytes);
  }
  const { files, stored } = vault({ [path]: new TextEncoder().encode("- Readable") });
  await assert.rejects(files.trash(path, null), { kind: "conflict" });
  assert.ok(stored.has(path));
  await assert.rejects(files.trash(".frostflake/memory/gone.md", null), { kind: "conflict" });
});
