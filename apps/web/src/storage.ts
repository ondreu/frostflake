// Browser note storage behind one interface. The host stores exact bytes; the
// shared core decides whether an edit applies to the current revision.

import type { Core, EditResult } from "./core.ts";
import type { Patch } from "../../../packages/ui/src/units.ts";
import { isMissingFile, readFileOrMissing, visibleFiles } from "./note-open.ts";

export type StoredNote = { path: string; bytes: Uint8Array; revision: string };

/** Every patch applies or none does, against `expectedRevision`. */
export type EditRequest = {
  path: string;
  expectedRevision: string;
  patches: Patch[];
};

export interface NoteStore {
  readonly kind: "opfs" | "indexeddb" | "memory";
  readonly name: string;
  list(): Promise<string[]>;
  read(path: string): Promise<StoredNote>;
  /** Unconditional import of exact bytes, used for fixtures and external changes. */
  put(path: string, bytes: Uint8Array): Promise<void>;
  remove(path: string): Promise<void>;
  /**
   * Moves `from`, if it still has the `expected` revision, to `to`, which
   * must not exist; throws otherwise and changes nothing.
   */
  renameIf(from: string, to: string, expected: string): Promise<void>;
  /** Writes `bytes` if the file still has the `expected` revision (null: must not exist); throws otherwise. */
  writeIf(path: string, bytes: Uint8Array, expected: string | null): Promise<void>;
  /** Removes the file if it still has the `expected` revision; throws otherwise. */
  removeIf(path: string, expected: string): Promise<void>;
  /** Reads, checks the revision, and writes as one critical section. */
  edit(request: EditRequest): Promise<EditResult>;
  /** Every file with its size; `modified` is null when the store has no timestamp. */
  files(): Promise<{ path: string; size: number; modified: number | null }[]>;
  /** Exact bytes of any file, or null when it is gone; attachments may not be UTF-8. */
  readBytes(path: string): Promise<Uint8Array | null>;
}

/** SHA-256 in hex, the revision of exact bytes. */
export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function segments(path: string): string[] {
  const parts = path.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new Error("That path is not a vault-relative note path.");
  }
  return parts;
}

export class OpfsStore implements NoteStore {
  readonly kind = "opfs";
  constructor(private root: FileSystemDirectoryHandle, private core: Core, readonly name: string) {}

  static async open(core: Core, name = "rust-pkm-spike"): Promise<OpfsStore> {
    const origin = await navigator.storage.getDirectory();
    return new OpfsStore(await origin.getDirectoryHandle(name, { create: true }), core, name);
  }

  private async parent(path: string, create: boolean) {
    const parts = segments(path);
    let directory = this.root;
    for (const part of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(part, { create });
    return { directory, name: parts[parts.length - 1] };
  }

  private lock<T>(path: string, run: () => Promise<T>): Promise<T> {
    return navigator.locks.request(`rust-pkm-note:${path}`, run) as unknown as Promise<T>;
  }

  async list(): Promise<string[]> {
    const paths: string[] = [];
    const walk = async (directory: FileSystemDirectoryHandle, prefix: string) => {
      for await (const [name, handle] of directory.entries()) {
        if (handle.kind === "directory") await walk(handle as FileSystemDirectoryHandle, `${prefix}${name}/`);
        else paths.push(`${prefix}${name}`);
      }
    };
    await walk(this.root, "");
    return paths.sort();
  }

  private async readUnlocked(path: string): Promise<StoredNote> {
    const { directory, name } = await this.parent(path, false);
    const file = await readFileOrMissing(
      () => directory.getFileHandle(name).then((handle) => handle.getFile()), path,
    );
    const bytes = new Uint8Array(await file.arrayBuffer());
    return { path, bytes, revision: this.core.revision(bytes) };
  }

  private async writeUnlocked(path: string, bytes: Uint8Array) {
    const { directory, name } = await this.parent(path, true);
    const handle = await directory.getFileHandle(name, { create: true });
    // The writable stream stages into a swap file and replaces the file on close.
    const writable = await handle.createWritable({ keepExistingData: false });
    try {
      await writable.write(bytes as Uint8Array<ArrayBuffer>);
      await writable.close();
    } catch (error) {
      // Discard the swap file so the stored note keeps its previous bytes.
      await writable.abort().catch(() => undefined);
      throw error;
    }
  }

  read(path: string) {
    return this.lock(path, () => this.readUnlocked(path));
  }

  put(path: string, bytes: Uint8Array) {
    return this.lock(path, () => this.writeUnlocked(path, bytes));
  }

  /** Every file with its size, without reading it. */
  async files(): Promise<{ path: string; size: number; modified: number }[]> {
    const found = await visibleFiles(this.root);
    return found.map(({ path, file }) => ({ path, size: file.size, modified: file.lastModified }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  /** The exact bytes, also of files that are not UTF-8 (attachments). */
  readBytes(path: string) {
    return this.lock(path, () => this.bytesUnlocked(path));
  }

  private async bytesUnlocked(path: string): Promise<Uint8Array | null> {
    try {
      const { directory, name } = await this.parent(path, false);
      return new Uint8Array(await (await (await directory.getFileHandle(name)).getFile()).arrayBuffer());
    } catch (error) {
      if (isMissingFile(error)) return null;
      throw error;
    }
  }

  /** Throws unless `path` holds `expected` (a SHA-256), or is absent when `expected` is null. */
  private async check(path: string, expected: string | null | undefined) {
    expected ??= null;
    const current = await this.bytesUnlocked(path);
    const revision = current === null ? null : await sha256(current);
    if (revision !== expected) {
      throw new Error("The note changed since it was read; nothing was written.");
    }
  }

  /** Writes `bytes` if the file still has the `expected` revision (null: must not exist). */
  writeIf(path: string, bytes: Uint8Array, expected: string | null | undefined) {
    return this.lock(path, async () => {
      await this.check(path, expected);
      await this.writeUnlocked(path, bytes);
    });
  }

  removeIf(path: string, expected: string) {
    return this.lock(path, async () => {
      await this.check(path, expected);
      const { directory, name } = await this.parent(path, false);
      await directory.removeEntry(name);
    });
  }

  /**
   * Moves `from` (at revision `expected`) to `to`, which must not exist, by
   * writing the copy first: an interruption can leave both, never neither.
   */
  renameIf(from: string, to: string, expected: string) {
    const [first, second] = [from, to].sort();
    return this.lock(first, () => this.lock(second, async () => {
      await this.check(from, expected);
      await this.check(to, null);
      const bytes = (await this.bytesUnlocked(from))!;
      await this.writeUnlocked(to, bytes);
      const { directory, name } = await this.parent(from, false);
      await directory.removeEntry(name);
    }));
  }

  async remove(path: string) {
    await this.lock(path, async () => {
      const { directory, name } = await this.parent(path, false);
      await directory.removeEntry(name);
    });
  }

  edit(request: EditRequest): Promise<EditResult> {
    return this.lock(request.path, async () => {
      const current = await this.readUnlocked(request.path);
      const result = this.core.applyPatches(
        current.bytes, request.expectedRevision, request.patches,
      );
      if (result.ok) await this.writeUnlocked(request.path, result.bytes);
      return result;
    });
  }
}

export class IndexedDbStore implements NoteStore {
  readonly kind = "indexeddb";
  constructor(private db: IDBDatabase, private core: Core, readonly name: string) {}

  static open(core: Core, name = "rust-pkm-spike"): Promise<IndexedDbStore> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore("notes");
      request.onsuccess = () => resolve(new IndexedDbStore(request.result, core, name));
      request.onerror = () => reject(request.error);
    });
  }

  // A request handler reports a failure through `fail`, never by throwing:
  // an exception thrown in an IndexedDB event handler escapes the promise
  // and reaches the page as an uncaught error even when the caller catches.
  private transaction<T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore, done: (value: T) => void, fail: (error: Error) => void) => void,
  ) {
    return new Promise<T>((resolve, reject) => {
      const transaction = this.db.transaction("notes", mode, { durability: "strict" });
      let value: T;
      let failure: Error | null = null;
      run(transaction.objectStore("notes"), (result) => (value = result), (error) => {
        failure = error;
        transaction.abort();
      });
      transaction.oncomplete = () => resolve(value);
      transaction.onerror = () => reject(failure ?? transaction.error);
      transaction.onabort = () => reject(failure ?? transaction.error);
    });
  }

  list() {
    return this.transaction<string[]>("readonly", (store, done) => {
      const request = store.getAllKeys();
      request.onsuccess = () => done((request.result as string[]).sort());
    });
  }

  files() {
    return this.transaction<{ path: string; size: number; modified: number | null }[]>("readonly", (store, done) => {
      const keys = store.getAllKeys();
      keys.onsuccess = () => {
        const paths = (keys.result as string[]).sort();
        const values = store.getAll();
        values.onsuccess = () => done(paths.map((path, index) => ({
          path,
          size: values.result[index] instanceof ArrayBuffer ? (values.result[index] as ArrayBuffer).byteLength : 0,
          modified: null,
        })));
      };
    });
  }

  readBytes(path: string) {
    segments(path);
    return this.transaction<Uint8Array | null>("readonly", (store, done) => {
      const request = store.get(path);
      request.onsuccess = () => done(request.result instanceof ArrayBuffer ? new Uint8Array(request.result) : null);
    });
  }

  read(path: string) {
    segments(path);
    return this.transaction<StoredNote>("readonly", (store, done, fail) => {
      const request = store.get(path);
      request.onsuccess = () => {
        if (!(request.result instanceof ArrayBuffer)) return fail(new Error("The note was not found in this vault."));
        const bytes = new Uint8Array(request.result);
        // Attachments may not be UTF-8, so the revision can throw. Report it
        // through `fail`: a throw here would escape the IndexedDB handler and
        // reach the page as an uncaught error even for a caller that awaits.
        let revision: string;
        try {
          revision = this.core.revision(bytes);
        } catch (error) {
          return fail(error instanceof Error ? error : new Error(String(error)));
        }
        done({ path, bytes, revision });
      };
    });
  }

  put(path: string, bytes: Uint8Array) {
    segments(path);
    return this.transaction<void>("readwrite", (store, done) => {
      store.put(bytes.slice().buffer, path).onsuccess = () => done();
    });
  }

  remove(path: string) {
    return this.transaction<void>("readwrite", (store, done) => {
      store.delete(path).onsuccess = () => done();
    });
  }

  /** Runs one read-check-write under a path Web Lock, like the OPFS store. */
  private async locked<T>(path: string, run: () => Promise<T>): Promise<T> {
    if (!("locks" in navigator)) return run();
    return navigator.locks.request(`rust-pkm-note:${path}`, run) as Promise<T>;
  }

  async writeIf(path: string, bytes: Uint8Array, expected: string | null) {
    expected ??= null;
    return this.locked(path, async () => {
      const current = await this.readBytes(path);
      const revision = current === null ? null : await sha256(current);
      if (revision !== expected) throw new Error("The note changed since it was read; nothing was written.");
      await this.put(path, bytes);
    });
  }

  async removeIf(path: string, expected: string) {
    return this.locked(path, async () => {
      const current = await this.readBytes(path);
      if (current === null || (await sha256(current)) !== expected) throw new Error("The note changed since it was read; nothing was written.");
      await this.remove(path);
    });
  }

  async renameIf(from: string, to: string, expected: string) {
    const [first, second] = [from, to].sort();
    return this.locked(first, () => this.locked(second, async () => {
      const current = await this.readBytes(from);
      if (current === null || (await sha256(current)) !== expected) throw new Error("The note changed since it was read; nothing was written.");
      if ((await this.readBytes(to)) !== null) throw new Error("A note with that name already exists.");
      await this.put(to, current);
      await this.remove(from);
    }));
  }

  edit(request: EditRequest) {
    // The revision check and the write share one readwrite transaction.
    return this.transaction<EditResult>("readwrite", (store, done, fail) => {
      const get = store.get(request.path);
      get.onsuccess = () => {
        if (!(get.result instanceof ArrayBuffer)) return fail(new Error("The note was not found in this vault."));
        const result = this.core.applyPatches(
          new Uint8Array(get.result as ArrayBuffer),
          request.expectedRevision, request.patches,
        );
        if (result.ok) store.put(result.bytes.slice().buffer, request.path);
        done(result);
      };
    });
  }
}

/** OPFS with Web Locks and writable streams, or the reason it is unavailable. */
export function opfsUnavailableReason(): string | null {
  if (typeof navigator.storage?.getDirectory !== "function") return "OPFS is not available";
  if (!("locks" in navigator)) return "Web Locks are not available";
  if (typeof FileSystemFileHandle === "undefined" || !("createWritable" in FileSystemFileHandle.prototype)) {
    return "OPFS writable streams are not available";
  }
  return null;
}

export type OpenedStore = { store: NoteStore; fallbackReason: string | null };

/**
 * Opens OPFS unless IndexedDB is requested; falls back to IndexedDB when OPFS
 * fails. `name` is the store's own name: the vault's, or the spike's.
 */
export async function openStore(core: Core, requested: string | null, name?: string): Promise<OpenedStore> {
  if (requested === "indexeddb") return { store: await IndexedDbStore.open(core, name), fallbackReason: null };
  let reason = opfsUnavailableReason();
  if (!reason) {
    try {
      return { store: await OpfsStore.open(core, name), fallbackReason: null };
    } catch (error) {
      reason = "OPFS could not be opened; using browser storage instead";
    }
  }
  return { store: await IndexedDbStore.open(core, name), fallbackReason: reason };
}

/**
 * Counts files in an OPFS store by name without creating it. Used only to
 * tell a genuinely empty vault from one whose storage fell back; a probe
 * must never recreate a directory that is missing.
 */
export async function opfsFileCount(name: string): Promise<number> {
  if (opfsUnavailableReason()) return 0;
  try {
    const origin = await navigator.storage.getDirectory();
    const directory = await origin.getDirectoryHandle(name);
    let count = 0;
    for await (const entry of directory.entries()) count += 1;
    return count;
  } catch {
    return 0;
  }
}

/** Deletes a store's notes: the OPFS folder, or the IndexedDB database. */
export async function deleteStore(kind: "opfs" | "indexeddb", name: string): Promise<void> {
  if (kind === "opfs") {
    const origin = await navigator.storage.getDirectory();
    try {
      await origin.removeEntry(name, { recursive: true });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
    }
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("The vault is open in another tab. Close it there first."));
  });
}
