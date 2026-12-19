import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import type { Core } from "../src/core.ts";

// The web host uses TypeScript parameter properties, which node's strip-only
// mode cannot parse. This test-only loader transforms them with node's own
// built-in API so the suite imports the real source, not a copy of it.
register(new URL("./ts-transform-loader.mjs", import.meta.url).href, import.meta.url);
const { IndexedDbStore } = await import("../src/storage.ts");

// The same rule as the real core: UTF-8 text gets a revision, other bytes
// throw the ordinary Error the WASM revision call throws.
const core = {
  revision(bytes: Uint8Array): string {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new Error("The note is not valid UTF-8.");
    }
  },
} as unknown as Core;

/**
 * Minimal IDB database with one object store backed by a Map. IndexedDB
 * dispatches a request's success callback as a task, so this fake does the
 * same in a microtask and records anything the handler throws: that recorded
 * throw is the uncaught pageerror a real browser would report.
 */
function fakeDb(entries: [string, Uint8Array][]) {
  const data = new Map<string, ArrayBuffer>();
  for (const [path, bytes] of entries) data.set(path, bytes.slice().buffer as ArrayBuffer);
  const escaped: unknown[] = [];

  const db = {
    transaction(_name: string, _mode: string, _options: unknown) {
      let aborted = false;
      let oncomplete: (() => void) | null = null;
      let onerror: (() => void) | null = null;
      let onabort: (() => void) | null = null;
      void onerror;

      const dispatch = (request: { onsuccess: (() => void) | null }) => {
        queueMicrotask(() => {
          try {
            request.onsuccess?.();
          } catch (error) {
            escaped.push(error);
          }
          if (!aborted) queueMicrotask(() => oncomplete?.());
        });
      };

      const store = {
        get(key: string) {
          const request = { result: data.get(key), onsuccess: null as (() => void) | null };
          dispatch(request);
          return request;
        },
      };

      return {
        objectStore: () => store,
        abort() {
          aborted = true;
          onabort?.();
        },
        set oncomplete(fn: () => void) { oncomplete = fn; },
        set onerror(fn: () => void) { onerror = fn; },
        set onabort(fn: () => void) { onabort = fn; },
      };
    },
  };

  return { db: db as unknown as IDBDatabase, escaped };
}

type Outcome<T> =
  | { settled: true; value: T }
  | { settled: true; rejected: unknown }
  | { settled: false };

/** A read that fails to settle is itself a failure: the promise must reject. */
function withDeadline<T>(promise: Promise<T>, ms = 250): Promise<Outcome<T>> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ settled: false }), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve({ settled: true, value }); },
      (rejected) => { clearTimeout(timer); resolve({ settled: true, rejected }); },
    );
  });
}

test("IndexedDbStore.read rejects with the core's UTF-8 Error for binary attachment bytes", async () => {
  const bytes = new Uint8Array([0xff, 0xfe, 0x00]);
  const { db } = fakeDb([["attachments/blob.bin", bytes]]);
  const store = new IndexedDbStore(db, core, "vault", "test-generation");

  const outcome = await withDeadline(store.read("attachments/blob.bin"));

  assert.equal(outcome.settled, true, "read() must settle even when the stored note is not UTF-8");
  assert.ok(outcome.rejected instanceof Error, "the rejection must be a normal Error");
  assert.equal((outcome.rejected as Error).message, "The note is not valid UTF-8.");
});

test("IndexedDbStore.read keeps the UTF-8 Error inside the promise, not escaping the success handler", async () => {
  const { db, escaped } = fakeDb([["attachments/blob.bin", new Uint8Array([0xff, 0xfe, 0x00])]]);
  const store = new IndexedDbStore(db, core, "vault", "test-generation");

  await withDeadline(store.read("attachments/blob.bin"));

  assert.deepEqual(escaped, [], "no exception may escape the IndexedDB success handler");
});

test("IndexedDbStore.read returns path, exact bytes and revision for a UTF-8 note", async () => {
  const bytes = new TextEncoder().encode("hello note");
  const { db } = fakeDb([["Hello.md", bytes]]);
  const store = new IndexedDbStore(db, core, "vault", "test-generation");

  const note = await store.read("Hello.md");

  assert.equal(note.path, "Hello.md");
  assert.deepEqual(Array.from(note.bytes), Array.from(bytes));
  assert.equal(note.revision, "hello note");
});

test("IndexedDbStore.read rejects a missing note with the vault's own message", async () => {
  const { db } = fakeDb([]);
  const store = new IndexedDbStore(db, core, "vault", "test-generation");

  await assert.rejects(() => store.read("Gone.md"), /The note was not found in this vault\./);
});

test("IndexedDbStore.readBytes still returns the exact non-UTF-8 attachment bytes", async () => {
  const bytes = new Uint8Array([0xff, 0xfe, 0x00]);
  const { db } = fakeDb([["attachments/blob.bin", bytes]]);
  const store = new IndexedDbStore(db, core, "vault", "test-generation");

  const read = await store.readBytes("attachments/blob.bin");

  assert.ok(read !== null);
  assert.deepEqual(Array.from(read), Array.from(bytes));
});
