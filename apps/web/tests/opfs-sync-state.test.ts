import { test } from "node:test";
import assert from "node:assert/strict";
import { OpfsSyncState } from "../src/sync-state.ts";
import { MemorySyncState } from "../src/memory-store.ts";
import { register } from "node:module";

register(new URL("./ts-transform-loader.mjs", import.meta.url).href, import.meta.url);
const { OpfsStore } = await import("../src/storage.ts");

// A minimal OPFS stand-in. A File is a snapshot: if the file is replaced
// (createWritable close) before its bytes are read, Chromium rejects it with
// InvalidStateError. That is the error the round hit when the worker wrote
// state.json while the panel read it.
class InvalidState extends DOMException {
  constructor() {
    super("The requested file could not be read, typically due to permission problems that have occurred after a reference to a file was acquired.", "InvalidStateError");
  }
}

class Cell {
  generation = 0;
  bytes = new Uint8Array();
}

class FakeFile {
  private readonly cell: Cell;
  private readonly generation: number;
  constructor(cell: Cell, generation: number) {
    this.cell = cell;
    this.generation = generation;
  }
  async arrayBuffer() {
    // A macrotask gives a concurrent swap time to land, as it does under a
    // throttled CPU where the worker and the panel both touch state.json.
    await new Promise((done) => setTimeout(done, 0));
    if (this.cell.generation !== this.generation) throw new InvalidState();
    return this.bytes();
  }
  async text() {
    return new TextDecoder().decode(await this.arrayBuffer());
  }
  private bytes() {
    const copy = new Uint8Array(this.cell.bytes.length);
    copy.set(this.cell.bytes);
    return copy.buffer;
  }
}

class FakeFileHandle {
  readonly name: string;
  private readonly cell: Cell;
  constructor(name: string, cell: Cell) {
    this.name = name;
    this.cell = cell;
  }
  async getFile() {
    return new FakeFile(this.cell, this.cell.generation);
  }
  async createWritable() {
    const cell = this.cell;
    return {
      async write(bytes: Uint8Array) {
        cell.bytes = bytes.slice();
      },
      async close() {
        cell.generation += 1;
      },
      async abort() {},
    };
  }
}

class FakeDirectory {
  readonly files = new Map<string, FakeFileHandle>();
  readonly dirs = new Map<string, FakeDirectory>();
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    let found = this.dirs.get(name);
    if (!found && options?.create) {
      found = new FakeDirectory(name);
      this.dirs.set(name, found);
    }
    if (!found) throw new DOMException("not found", "NotFoundError");
    return found;
  }
  async getFileHandle(name: string, options?: { create?: boolean }) {
    let found = this.files.get(name);
    if (!found && options?.create) {
      found = new FakeFileHandle(name, new Cell());
      this.files.set(name, found);
    }
    if (!found) throw new DOMException("not found", "NotFoundError");
    return found;
  }
  async removeEntry(name: string) {
    this.files.delete(name);
    this.dirs.delete(name);
  }
  async *entries() {
    for (const [name, handle] of this.files) yield [name, handle] as const;
    for (const [name, handle] of this.dirs) yield [name, handle] as const;
  }
  async *keys() {
    yield* this.files.keys();
    yield* this.dirs.keys();
  }
}

function installFakeBrowser() {
  const origin = new FakeDirectory("origin");
  // A single in-process lock queue, the same guarantee navigator.locks gives
  // across a worker and a tab.
  let tail = Promise.resolve();
  const locks = {
    request(_name: string, run: () => Promise<unknown>) {
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>((done) => { release = done; });
      return (async () => {
        await previous;
        try {
          return await run();
        } finally {
          release();
        }
      })();
    },
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { storage: { getDirectory: async () => origin }, locks },
  });
  return origin;
}

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | null) => bytes === null ? null : new TextDecoder().decode(bytes);

test("a state read cannot see state.json swapped underneath it", async () => {
  installFakeBrowser();
  const state = await OpfsSyncState.open("browser-device");
  await state.write(null, "state.json", encode("first"));

  const results = await Promise.allSettled([
    state.read(null, "state.json"),
    state.write(null, "state.json", encode("second")),
  ]);

  assert.equal(results[0].status, "fulfilled", `read failed: ${JSON.stringify(results[0])}`);
  assert.ok(["first", "second"].includes(decode(results[0].status === "fulfilled" ? results[0].value : null)));
  assert.equal(results[1].status, "fulfilled");
});

test("the names in a folder are listed, and one can be removed", async () => {
  installFakeBrowser();
  for (const state of [await OpfsSyncState.open("bases-device"), new MemorySyncState()]) {
    assert.deepEqual(await state.list("bases"), []);
    await state.write(null, "state.json", encode("state"));
    await state.write("seen", "a1", encode("seen"));
    await state.write("bases", "one", encode("One."));
    await state.write("bases", "two", encode("Two."));
    assert.deepEqual((await state.list("bases")).sort(), ["one", "two"]);
    await state.remove("bases", "one");
    await state.remove("bases", "one");
    assert.deepEqual(await state.list("bases"), ["two"]);
    assert.equal(decode(await state.read("bases", "two")), "Two.");
    assert.equal(decode(await state.read("seen", "a1")), "seen");
    assert.equal(decode(await state.read(null, "state.json")), "state");
  }
});

test("a notebook whose notes folder is gone counts as another one, an emptied one does not", async () => {
  const origin = installFakeBrowser();
  const open = async () => (await OpfsStore.open({} as never, "notes")).currentGeneration();
  const first = await open();
  assert.ok(first);
  assert.equal(await open(), first, "empty, but there: its user deleted every note");
  await origin.removeEntry("notes");
  const store = await OpfsStore.open({} as never, "notes");
  assert.notEqual(await store.currentGeneration(), first, "sync takes nothing for deleted");
  await origin.removeEntry("notes");
  assert.equal(await store.currentGeneration(), null);
});
