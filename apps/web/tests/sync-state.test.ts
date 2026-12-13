import { test } from "node:test";
import assert from "node:assert/strict";
import { OpfsSyncState } from "../src/sync-state.ts";

// The worker's sync rounds and the panel's pending query open separate
// handles on the same state folder. In Chromium a File is a snapshot: if the
// file is swapped by createWritable before its bytes are read, the read
// throws InvalidStateError. The delegate below reproduces that, and the
// single in-process queue reproduces navigator.locks across both handles.
class InvalidState extends DOMException {
  constructor() {
    super("The file was replaced before its bytes were read.", "InvalidStateError");
  }
}

class Cell {
  generation = 0;
  bytes = new Uint8Array();
}

class FakeFile {
  private readonly generation: number;
  private readonly cell: Cell;
  constructor(cell: Cell) {
    this.cell = cell;
    this.generation = cell.generation;
  }
  async arrayBuffer() {
    await new Promise((done) => setTimeout(done, 0));
    if (this.cell.generation !== this.generation) throw new InvalidState();
    return this.cell.bytes.slice().buffer;
  }
}

class FakeFileHandle {
  private readonly cell: Cell;
  constructor(cell: Cell) {
    this.cell = cell;
  }
  async getFile() {
    return new FakeFile(this.cell);
  }
  async createWritable() {
    const cell = this.cell;
    return {
      async write(bytes: Uint8Array) { cell.bytes = bytes.slice(); },
      async close() { cell.generation += 1; },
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
      found = new FakeFileHandle(new Cell());
      this.files.set(name, found);
    }
    if (!found) throw new DOMException("not found", "NotFoundError");
    return found;
  }
  async removeEntry(name: string) {
    this.files.delete(name);
    this.dirs.delete(name);
  }
  async *keys() {
    yield* this.files.keys();
    yield* this.dirs.keys();
  }
}

function installFakeBrowser(): FakeDirectory {
  const origin = new FakeDirectory("origin");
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

  assert.equal(results[0].status, "fulfilled", `the read lost the race: ${JSON.stringify(results[0])}`);
  assert.ok(["first", "second"].includes(decode(results[0].status === "fulfilled" ? results[0].value : null)));
  assert.equal(results[1].status, "fulfilled");
});

test("two handles on one vault state folder serialize a read against a write", async () => {
  installFakeBrowser();
  const worker = await OpfsSyncState.open("browser-device");
  const panel = await OpfsSyncState.open("browser-device");
  await worker.write(null, "state.json", encode("round-1"));

  const results = await Promise.allSettled([
    panel.read(null, "state.json"),
    worker.write(null, "state.json", encode("round-2")),
    panel.read(null, "state.json"),
  ]);

  for (const [index, result] of results.entries()) {
    assert.equal(result.status, "fulfilled", `operation ${index} lost the race: ${JSON.stringify(result)}`);
  }
  assert.equal(decode(await panel.read(null, "state.json")), "round-2");
});
