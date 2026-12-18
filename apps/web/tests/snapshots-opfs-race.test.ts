// Two tabs saving the same note race on the snapshot index. The index file is
// read and rewritten without a Web Lock, so one tab's createWritable swap can
// invalidate the File snapshot the other tab is reading (NotReadableError,
// observed in web-spike two-tab concurrent edit) or drop one snapshot row.
// The fake OPFS models Chromium's File snapshot: a read after the file was
// replaced rejects with that exact error.

import assert from "node:assert/strict";
import test from "node:test";
import { openWebSnapshots } from "../src/snapshots.ts";

class NotReadable extends DOMException {
  constructor() {
    super("The requested file could not be read, typically due to permission problems that have occurred after a reference to a file was acquired.", "NotReadableError");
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
    // A macrotask gives a concurrent swap time to land, as Chromium does.
    await new Promise((done) => setTimeout(done, 0));
    if (this.cell.generation !== this.generation) throw new NotReadable();
    const copy = new Uint8Array(this.cell.bytes.length);
    copy.set(this.cell.bytes);
    return copy.buffer;
  }
  async text() {
    return new TextDecoder().decode(new Uint8Array(await this.arrayBuffer()));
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
    let staged = new Uint8Array();
    return {
      async write(data: Uint8Array | string) {
        const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
        const next = new Uint8Array(staged.length + bytes.length);
        next.set(staged);
        next.set(bytes, staged.length);
        staged = next;
      },
      async close() {
        cell.bytes = staged.slice();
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
}

function installFakeBrowser() {
  const origin = new FakeDirectory("origin");
  // One queue per lock name, this same guarantee navigator.locks gives two
  // tabs of one origin.
  const queues = new Map<string, Promise<void>>();
  const locks = {
    request<T>(name: string, run: () => Promise<T>): Promise<T> {
      const previous = queues.get(name) ?? Promise.resolve();
      let release!: () => void;
      const gate = new Promise<void>((done) => { release = done; });
      queues.set(name, previous.then(() => gate));
      return previous.then(async () => {
        try {
          return await run();
        } finally {
          release();
        }
      });
    },
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { storage: { getDirectory: async () => origin }, locks },
  });
}

test("two tabs recording snapshots for one note keep both rows and do not throw", async () => {
  installFakeBrowser();
  const path = "Daily/2026-12-05.md";
  const first = (await openWebSnapshots("vault", "opfs"))!;
  const second = (await openWebSnapshots("vault", "opfs"))!;
  const v1 = new TextEncoder().encode("# Plan\nold one\n");
  const v2 = new TextEncoder().encode("# Plan\nold two\n");

  const results = await Promise.allSettled([
    first.record(path, v1, "edit", 1_000, "2026-12-18T01:05:47Z", false),
    second.record(path, v2, "edit", 1_001, "2026-12-18T01:05:47Z", false),
  ]);
  const failures = results
    .filter((result): result is PromiseRejectedResult => result.status === "rejected")
    .map((result) => String(result.reason));
  assert.deepEqual(failures, [], `a snapshot write rejected: ${failures}`);
  const rows = await first.list(path);
  assert.equal(rows.length, 2, `expected both snapshot rows, got ${JSON.stringify(rows)}`);
  const restored = await Promise.all(rows.map((row) => first.bytes(row)));
  assert.equal(restored.some((bytes) => new TextDecoder().decode(bytes) === "# Plan\nold one\n"), true);
  assert.equal(restored.some((bytes) => new TextDecoder().decode(bytes) === "# Plan\nold two\n"), true);
});
