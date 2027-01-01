import { test } from "node:test";
import assert from "node:assert/strict";
import { diskRecordings, forgetRecordings, memoryRecordings } from "../src/recordings.ts";

/** As much of a browser's database as `recordings.ts` uses. */
function database() {
  const stores: Record<string, Map<string, unknown>> = { recordings: new Map(), pieces: new Map() };
  const answer = (result: unknown) => ({ result });
  const objectStore = (name: string) => {
    const rows = stores[name];
    return {
      add(value: { id?: string }, key?: unknown) { rows.set(JSON.stringify(key ?? value.id), value); return answer(undefined); },
      get: (key: string) => answer(rows.get(JSON.stringify(key))),
      getAll: (range?: { id: string }) => answer([...rows].filter(([key]) => !range || JSON.parse(key)[0] === range.id).map(([, value]) => value)),
      delete(key: string | { id: string }) {
        for (const at of [...rows.keys()]) if (typeof key === "string" ? JSON.parse(at) === key : JSON.parse(at)[0] === key.id) rows.delete(at);
        return answer(undefined);
      },
    };
  };
  const db = { close() {}, transaction() {
    const tx: { objectStore: typeof objectStore; oncomplete?: () => void } = { objectStore };
    setTimeout(() => tx.oncomplete?.());
    return tx;
  } };
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: {
    databases: async () => [{ name: "frostflake-recordings" }],
    open() { const opening: { result: typeof db; onsuccess?: () => void } = { result: db }; setTimeout(() => opening.onsuccess?.()); return opening; },
  } });
  Object.defineProperty(globalThis, "IDBKeyRange", { configurable: true, value: { bound: ([id]: string[]) => ({ id }) } });
  return stores;
}

const LARGEST = 10;
/** A vault that refuses what is larger, as one in the browser's database does. */
function vault() {
  const saved: number[] = [];
  return { saved, save: async ({ name, bytes }: { name: string; bytes: Uint8Array | Blob }) => {
    const size = bytes instanceof Blob ? bytes.size : bytes.length;
    if (size > LARGEST) throw { kind: "failed", code: "too_large", message: "" };
    saved.push(size);
    return { path: `Attachments/${name}`, embed: `![[Attachments/${name}]]` } as never;
  } };
}

for (const kind of ["disk", "memory"] as const) test(`a recording ends before it is a file the vault does not take (${kind})`, async () => {
  database();
  const { saved, save } = vault();
  const store = kind === "disk" ? diskRecordings("v", save, LARGEST) : memoryRecordings(save, LARGEST);
  const id = await store.begin({ started: 1, note: null, extension: "ogg" });
  await store.add(id, new Uint8Array(4));
  await store.add(id, new Uint8Array(4));
  await assert.rejects(store.add(id, new Uint8Array(4)), { code: "recording_long" });
  const kept = await store.keep(id, { name: "Recording" });
  assert.equal(kept.path, "Attachments/Recording.ogg");
  assert.deepEqual(saved, [8]);
});

test("a deleted vault takes its recordings with it, and only its own", async () => {
  const stores = database();
  const { save } = vault();
  for (const name of ["mine", "other"]) {
    const store = diskRecordings(name, save, LARGEST);
    await store.add(await store.begin({ started: 1, note: null, extension: "ogg" }), new Uint8Array(1));
  }
  await forgetRecordings("mine");
  assert.deepEqual([...stores.recordings.values()].map((row) => (row as { vault: string }).vault), ["other"]);
  assert.equal(stores.pieces.size, 1);
});
