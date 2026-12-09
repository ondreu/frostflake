import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryStore, MemorySyncState } from "../src/memory-store.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

test("the memory store keeps exact bytes and checks revisions", async () => {
  const store = new MemoryStore("test");
  const events: string[] = [];
  store.onChange((event) => events.push(`${event.kind}:${event.path}`));
  const original = new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x0d, 0x0a, 0xff]);
  await store.writeIf("a.md", original, null);
  const read = await store.read("a.md");
  assert.ok(Buffer.from(read.bytes).equals(Buffer.from(original)));
  // A caller that changes the buffer it passed or got back changes nothing.
  original[0] = 0;
  read.bytes[1] = 0;
  assert.ok(Buffer.from((await store.readBytes("a.md"))!).equals(Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0x0d, 0x0a, 0xff])));
  await assert.rejects(store.writeIf("a.md", bytes("x"), null));
  await assert.rejects(store.writeIf("a.md", bytes("x"), "0".repeat(64)));
  await store.writeIf("a.md", bytes("b"), read.revision);
  await store.renameIf("a.md", "b.md", (await store.read("a.md")).revision);
  assert.equal((await store.list()).join(","), "b.md");
  await assert.rejects(store.read("a.md"), { name: "NotFoundError" });
  await store.removeIf("b.md", (await store.read("b.md")).revision);
  assert.equal((await store.list()).length, 0);
  assert.equal(events.join(" "), "write:a.md write:a.md remove:a.md write:b.md remove:b.md");
});

test("concurrent conditional writes: exactly one wins", async () => {
  const store = new MemoryStore("test");
  await store.put("n.md", bytes("base"));
  const base = (await store.read("n.md")).revision;
  const results = await Promise.allSettled([
    store.writeIf("n.md", bytes("one"), base),
    store.writeIf("n.md", bytes("two"), base),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
});

test("invalid paths are refused", async () => {
  const store = new MemoryStore("test");
  for (const path of ["", "../x.md", "a//b.md", "./a.md", "/a.md"]) {
    await assert.rejects(store.put(path, bytes("x")), `path ${JSON.stringify(path)}`);
  }
});

test("wipe zero-fills held buffers and forgets everything", async () => {
  const store = new MemoryStore("test");
  await store.put("secret.md", bytes("secret text"));
  const held = (store as unknown as { entries: Map<string, { bytes: Uint8Array }> }).entries.get("secret.md")!.bytes;
  const state = new MemorySyncState();
  await state.write(null, "base", bytes("state"));
  assert.ok(store.bytesTotal() > 0 && state.bytesTotal() > 0);
  store.wipe();
  state.wipe();
  assert.ok(held.every((byte) => byte === 0));
  assert.equal(store.bytesTotal(), 0);
  assert.equal(state.bytesTotal(), 0);
  assert.equal((await store.list()).length, 0);
});
