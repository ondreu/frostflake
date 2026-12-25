// Web server mode keeps the vault and its sync state only in this tab's
// memory: no OPFS, IndexedDB, localStorage, Cache API, or service worker.
// `MemoryStore` is the vault (the sync engine's replica) and
// `MemorySyncState` the engine's state folder, both behind the same
// interfaces the OPFS versions implement. `wipe()` zero-fills every buffer
// before dropping it; JavaScript cannot promise that no other copy exists
// (the engine, the garbage collector, or the OS may hold one), so this is
// best effort, as docs/web-server-mode.md says.

import type { Core, EditResult } from "./core.ts";
import type { EditRequest, NoteStore, StoredNote } from "./storage.ts";
import type { SyncState } from "./sync.ts";

/** SHA-256 in hex, as storage.ts computes it (that module needs a browser to load). */
async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

type Entry = { bytes: Uint8Array; revision: string; modified: number };

export type ChangeEvent = { path: string; kind: "write" | "remove" };

function notFound(path: string): Error {
  const error = new Error(`${path} does not exist`);
  error.name = "NotFoundError";
  return error;
}

/** Rejects the paths OPFS would reject, so both stores accept the same vaults. */
export function checkPath(path: string): string {
  const parts = path.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new Error("That path is not a vault-relative note path.");
  }
  return path;
}

export class MemoryStore implements NoteStore {
  readonly kind = "memory";
  private entries = new Map<string, Entry>();
  private listeners = new Set<(event: ChangeEvent) => void>();
  /**
   * A logical clock for `modified`. Every write takes the next value, so
   * `syncHost`'s revision cache (keyed by size and modified time) never
   * reuses a stale revision, and the values stay far below `Date.now()`,
   * which the cache requires before it trusts an entry.
   */
  private clock = 0;

  readonly name: string;
  private core: Core | null;

  constructor(name: string, core: Core | null = null) {
    this.name = name;
    this.core = core;
  }

  private async entry(bytes: Uint8Array): Promise<Entry> {
    const copy = bytes.slice();
    return { bytes: copy, revision: await sha256(copy), modified: ++this.clock };
  }

  private emit(event: ChangeEvent) {
    for (const listener of this.listeners) listener(event);
  }

  /** Called after every successful change, in order. */
  onChange(listener: (event: ChangeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private current(path: string): string | null {
    return this.entries.get(checkPath(path))?.revision ?? null;
  }

  private check(path: string, expected: string | null | undefined) {
    if (this.current(path) !== (expected ?? null)) {
      throw new Error("The note changed since it was read; nothing was written.");
    }
  }

  async list(): Promise<string[]> {
    return [...this.entries.keys()].sort();
  }

  async read(path: string): Promise<StoredNote> {
    const entry = this.entries.get(checkPath(path));
    if (!entry) throw notFound(path);
    return { path, bytes: entry.bytes.slice(), revision: entry.revision };
  }

  async readBytes(path: string): Promise<Uint8Array | null> {
    return this.entries.get(checkPath(path))?.bytes.slice() ?? null;
  }

  async files(): Promise<{ path: string; size: number; modified: number }[]> {
    return [...this.entries.entries()]
      .map(([path, entry]) => ({ path, size: entry.bytes.length, modified: entry.modified }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  async put(path: string, bytes: Uint8Array) {
    checkPath(path);
    const entry = await this.entry(bytes);
    this.replace(path, entry);
  }

  private replace(path: string, entry: Entry) {
    this.entries.get(path)?.bytes.fill(0);
    this.entries.set(path, entry);
    this.emit({ path, kind: "write" });
  }

  private drop(path: string) {
    const entry = this.entries.get(path);
    if (!entry) throw notFound(path);
    entry.bytes.fill(0);
    this.entries.delete(path);
    this.emit({ path, kind: "remove" });
  }

  async remove(path: string) {
    this.drop(checkPath(path));
  }

  async writeIf(path: string, bytes: Uint8Array, expected: string | null | undefined) {
    checkPath(path);
    // Hash first, then check and swap with no await in between, so the
    // check and the write are one step for every other caller.
    const entry = await this.entry(bytes);
    this.check(path, expected);
    this.replace(path, entry);
  }

  async removeIf(path: string, expected: string) {
    this.check(path, expected);
    this.drop(path);
  }

  async renameIf(from: string, to: string, expected: string) {
    this.check(from, expected);
    this.check(to, null);
    const entry = this.entries.get(from)!;
    this.entries.delete(from);
    this.emit({ path: from, kind: "remove" });
    this.entries.set(to, { ...entry, modified: ++this.clock });
    this.emit({ path: to, kind: "write" });
  }

  async edit(request: EditRequest): Promise<EditResult> {
    if (!this.core) throw new Error("This store has no core to apply edits.");
    const current = this.entries.get(checkPath(request.path));
    if (!current) throw notFound(request.path);
    const result = this.core.applyPatches(
      current.bytes, request.expectedRevision, request.patches,
    );
    if (result.ok) await this.writeIf(request.path, result.bytes, current.revision);
    return result;
  }

  /** The bytes held, for the memory budget. */
  bytesTotal(): number {
    let total = 0;
    for (const entry of this.entries.values()) total += entry.bytes.length;
    return total;
  }

  /** Zero-fills every stored buffer and forgets the vault. */
  wipe() {
    for (const entry of this.entries.values()) entry.bytes.fill(0);
    this.entries.clear();
    this.listeners.clear();
  }
}

/** The sync engine's state (`state.json`, `bases/`, `seen/`, `outgoing/`) in memory. */
export class MemorySyncState implements SyncState {
  private entries = new Map<string, Uint8Array>();

  private key(folder: string | null, name: string) {
    return folder === null ? name : `${folder}/${name}`;
  }

  async read(folder: string | null, name: string): Promise<Uint8Array | null> {
    return this.entries.get(this.key(folder, name))?.slice() ?? null;
  }

  async write(folder: string | null, name: string, bytes: Uint8Array) {
    const key = this.key(folder, name);
    this.entries.get(key)?.fill(0);
    this.entries.set(key, bytes.slice());
  }

  async list(folder: string) {
    const start = `${folder}/`;
    return [...this.entries.keys()].filter((key) => key.startsWith(start)).map((key) => key.slice(start.length));
  }

  async remove(folder: string, name: string) {
    const key = this.key(folder, name);
    this.entries.get(key)?.fill(0);
    this.entries.delete(key);
  }

  async clear(folder: string) {
    for (const [key, bytes] of this.entries) {
      if (key.startsWith(`${folder}/`)) {
        bytes.fill(0);
        this.entries.delete(key);
      }
    }
  }

  async reset() {
    this.wipe();
  }

  bytesTotal(): number {
    let total = 0;
    for (const bytes of this.entries.values()) total += bytes.length;
    return total;
  }

  wipe() {
    for (const bytes of this.entries.values()) bytes.fill(0);
    this.entries.clear();
  }
}
