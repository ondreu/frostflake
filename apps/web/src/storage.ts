// Browser note storage behind one interface. The host stores exact bytes; the
// shared core decides whether an edit applies to the current revision.

import type { Core, EditResult } from "./core.ts";
import type { Patch } from "../../../packages/ui/src/units.ts";
import { decodeFolderJournal, encodeFolderJournal, folderWrites, FOLDER_GENERATION_FILE, FOLDER_JOURNAL_DIR, FOLDER_PENDING_FILE, isNotebookOperation, journalFor, newVaultGeneration, sameValue } from "./folder-storage.ts";
import { retryBrowserCall } from "../../../packages/ui/src/explorer-model.ts";
import type { FolderNode, FolderSession, FolderTransaction, FolderValue, FolderWrite } from "./folder-storage.ts";
import { sharedNext } from "./shared-next.ts";
import { eachAtOnce, FILES_AT_ONCE, isBrowserSwapFile, isMissingFile, isStaleHandleError, readFileOrMissing, visibleFiles, visiblePaths } from "./note-open.ts";

export type StoredNote = { path: string; bytes: Uint8Array; revision: string; /** When these bytes were written, where the store says. */ modified?: number };

/** Every patch applies or none does, against `expectedRevision`. */
export type EditRequest = {
  path: string;
  expectedRevision: string;
  patches: Patch[];
  /** An editor's own save while someone types, for the version history alone. */
  typing?: boolean;
};

export interface NoteStore {
  readonly kind: "opfs" | "indexeddb" | "memory";
  readonly name: string;
  withFolders?<T>(run: (session: FolderSession) => Promise<T>): Promise<T>;
  list(): Promise<string[]>;
  read(path: string): Promise<StoredNote>;
  /** Several files at once, in the order asked; null for one that could not be read. */
  readMany?(paths: string[]): Promise<(StoredNote | null)[]>;
  /** The files are the browser's own, so a worker can open the same store by `name`. */
  readonly sharedByName?: boolean;
  /** Unconditional import of exact bytes, used for fixtures and external changes. */
  put(path: string, bytes: Uint8Array): Promise<void>;
  remove(path: string): Promise<void>;
  /**
   * Moves `from`, if it still has the `expected` revision, to `to`, which
   * must not exist; throws otherwise and changes nothing.
   */
  renameIf(from: string, to: string, expected: string): Promise<void>;
  /** Writes `bytes` if the file still has the `expected` revision (null: must not exist); throws otherwise. `kept`: the caller saw to the version it replaces. */
  writeIf(path: string, bytes: Uint8Array, expected: string | null, kept?: boolean): Promise<void>;
  /** Copies a file too long for memory to a path where there is none; throws when something is there. */
  createFile?(path: string, file: Blob): Promise<void>;
  /** Removes the file if it still has the `expected` revision; throws otherwise. */
  removeIf(path: string, expected: string): Promise<void>;
  /** Reads, checks the revision, and writes as one critical section. */
  edit(request: EditRequest): Promise<EditResult>;
  /** Every file with its size; `modified` is null when the store has no timestamp. */
  files(): Promise<{ path: string; size: number; modified: number | null }[]>;
  /** Exact bytes of any file, or null when it is gone; attachments may not be UTF-8. */
  readBytes(path: string): Promise<Uint8Array | null>;
  /** The file as the browser has it on the disk, read only as far as it is asked for; null when it is gone. */
  readFile?(path: string): Promise<File | null>;
  /** Whether a file the user picked is inside this vault's folder. */
  holds?(file: FileSystemFileHandle): Promise<boolean>;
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

function noteLock<T>(path: string, run: () => Promise<T>): Promise<T> {
  if (!("locks" in navigator)) return run();
  return navigator.locks.request(`rust-pkm-note:${path}`, run) as unknown as Promise<T>;
}

// A transient OPFS handle/lock conflict must not turn a listing or a read
// into a user-visible failure. Writes are deliberately absent: every write
// keeps its revision check and its single attempt.
const readRetry = {
  attempts: 3, baseMs: 120, maxMs: 400,
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

type OpfsFolderState = {
  directory: FileSystemDirectoryHandle;
  pending: FileSystemFileHandle;
  generation: string;
};

// One random generation per vault lifetime. It lives beside the journal, so
// deleting a vault removes it; a later vault with the same name gets a new one.
// So does one whose notes folder is gone while the journal is not: without
// that, sync would take the lost notes for deleted ones.
async function readGeneration(origin: FileSystemDirectoryHandle, directory: FileSystemDirectoryHandle, name: string): Promise<string> {
  const load = async (): Promise<string> => {
    const there = await origin.getDirectoryHandle(name).then(() => true, (error: unknown) => {
      if (error instanceof DOMException && error.name === "NotFoundError") return false;
      throw error;
    });
    const handle = await directory.getFileHandle(FOLDER_GENERATION_FILE, { create: true });
    const existing = new TextDecoder().decode(
      new Uint8Array(await (await handle.getFile()).arrayBuffer()),
    ).trim();
    if (existing && there) return existing;
    const value = newVaultGeneration();
    const writable = await handle.createWritable();
    try {
      await writable.write(value);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => undefined);
      throw error;
    }
    // Last, so that a cut before it does all of this again.
    await origin.getDirectoryHandle(name, { create: true });
    return value;
  };
  return "locks" in navigator
    ? await navigator.locks.request(`rust-pkm-generation:${name}`, load) as string
    : load();
}

export class OpfsStore implements NoteStore {
  readonly kind = "opfs";
  readonly withFolders?: NonNullable<NoteStore["withFolders"]>;
  readonly sharedByName: boolean;

  constructor(
    private root: FileSystemDirectoryHandle, private core: Core, readonly name: string,
    private folderState?: OpfsFolderState,
  ) {
    // Without the journal's state this is a folder the user picked.
    this.sharedByName = folderState !== undefined;
    if (folderState && "locks" in navigator) {
      this.withFolders = (run) => this.vaultLock("exclusive", async () => {
        await this.recoverFolder();
        return run({
          inventory: () => this.withFreshHandles(() => this.inventory()),
          readBytes: (path) => this.bytesUnlocked(path),
          receipt: (id) => this.readFolderRecord(id),
          commit: (transaction) => this.commitFolder(transaction),
        });
      });
    }
  }

  static async open(core: Core, name = "rust-pkm-spike"): Promise<OpfsStore> {
    const origin = await navigator.storage.getDirectory();
    // Keep recovery records beside the existing private history, outside
    // the vault's file tree and its sync/export listings.
    const side = await origin.getDirectoryHandle(`${name}-snapshots`, { create: true });
    const directory = await side.getDirectoryHandle(FOLDER_JOURNAL_DIR, { create: true });
    const generation = await readGeneration(origin, directory, name);
    const root = await origin.getDirectoryHandle(name, { create: true });
    const pending = await directory.getFileHandle(FOLDER_PENDING_FILE, { create: true });
    return new OpfsStore(root, core, name, { directory, pending, generation });
  }

  /** The vault's generation as it is stored now; null once the vault was deleted. */
  async currentGeneration(): Promise<string | null> {
    try {
      const origin = await navigator.storage.getDirectory();
      await origin.getDirectoryHandle(this.name);
      const side = await origin.getDirectoryHandle(`${this.name}-snapshots`);
      const directory = await side.getDirectoryHandle(FOLDER_JOURNAL_DIR);
      const file = await (await directory.getFileHandle(FOLDER_GENERATION_FILE)).getFile();
      return (await file.text()).trim() || null;
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotFoundError") return null;
      throw error;
    }
  }

  /** Re-acquire handles from the origin root when Chromium invalidates them. */
  private async refreshHandles(): Promise<void> {
    const origin = await navigator.storage.getDirectory();
    this.root = await origin.getDirectoryHandle(this.name);
    const state = this.folderState;
    if (state) {
      const side = await origin.getDirectoryHandle(`${this.name}-snapshots`);
      const directory = await side.getDirectoryHandle(FOLDER_JOURNAL_DIR);
      state.directory = directory;
      state.pending = await directory.getFileHandle(FOLDER_PENDING_FILE);
    }
  }

  /** One re-acquire and one retry for stale handles; writes keep one attempt. */
  private async withFreshHandles<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (!isStaleHandleError(error)) throw error;
      await this.refreshHandles();
      return run();
    }
  }

  private async parent(path: string, create: boolean, known?: Map<string, Promise<FileSystemDirectoryHandle>>) {
    const parts = segments(path);
    if (known) {
      let folder = "";
      let at = Promise.resolve(this.root);
      for (const part of parts.slice(0, -1)) {
        folder += `${part}/`;
        const from = at;
        at = known.get(folder) ?? from.then((directory) => directory.getDirectoryHandle(part));
        known.set(folder, at);
      }
      return { directory: await at, name: parts[parts.length - 1] };
    }
    let directory = this.root;
    for (const part of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(part, { create });
    return { directory, name: parts[parts.length - 1] };
  }

  private vaultLock<T>(mode: LockMode, run: () => Promise<T>): Promise<T> {
    return navigator.locks.request(`rust-pkm-vault:opfs:${this.name}`, { mode }, run) as unknown as Promise<T>;
  }

  private async lock<T>(run: () => Promise<T>): Promise<T> {
    const state = this.folderState;
    if (!state) return run();
    // Ordinary file operations can overlap on different paths. A pending
    // journal requires an exclusive lock before any of them may proceed.
    const result = await this.vaultLock("shared", async () =>
      (await state.pending.getFile()).size === 0 ? { value: await run() } : null,
    );
    if (result !== null) return result.value;
    return this.vaultLock("exclusive", async () => {
      await this.recoverFolder();
      return run();
    });
  }

  private async inventory(): Promise<FolderNode[]> {
    const paths: FolderNode[] = [];
    const walk = async (directory: FileSystemDirectoryHandle, prefix: string) => {
      for await (const [name, handle] of directory.entries()) {
        if (handle.kind === "file" && isBrowserSwapFile(name)) continue;
        const path = `${prefix}${name}`;
        paths.push({ path, directory: handle.kind === "directory" });
        if (handle.kind === "directory") await walk(handle as FileSystemDirectoryHandle, `${path}/`);
      }
    };
    await walk(this.root, "");
    return paths;
  }

  list(): Promise<string[]> {
    // Names only: a file being written (or its swap file) must not fail the listing.
    return this.listing();
  }

  /**
   * Opening a vault asks for the listing from many places at once, and each
   * walk makes an object per file, thousands of which halt the page when they
   * are cleared away. Who asks during a walk shares the next one, never the
   * running one: that may have passed what was just written.
   */
  private listing = sharedNext(() =>
    retryBrowserCall(() => this.withFreshHandles(() => this.lock(() => visiblePaths(this.root))), readRetry));

  private async folderRecord(id: string): Promise<FolderTransaction | null> {
    try {
      const state = this.folderState!;
      const file = id === FOLDER_PENDING_FILE ? state.pending : await state.directory.getFileHandle(id);
      return await decodeFolderJournal(await file.getFile());
    } catch (error) {
      if (isMissingFile(error)) return null;
      throw error;
    }
  }

  private async readFolderRecord(id: string): Promise<FolderTransaction | null> {
    return journalFor(await this.folderRecord(id), this.folderState!.generation);
  }

  private async saveFolderRecord(id: string, value: FolderTransaction | null): Promise<void> {
    const state = this.folderState!;
    const handle = id === FOLDER_PENDING_FILE ? state.pending : await state.directory.getFileHandle(id, { create: true });
    const output = await handle.createWritable();
    try {
      await output.write(value === null ? new Blob() : encodeFolderJournal(value));
      await output.close();
    } catch (error) {
      await output.abort().catch(() => undefined);
      throw error;
    }
  }

  private async folderValue(path: string): Promise<FolderValue> {
    try {
      const { directory, name } = await this.parent(path, false);
      try {
        await directory.getDirectoryHandle(name);
        return "directory";
      } catch (error) {
        if (error instanceof DOMException && error.name === "TypeMismatchError") return this.bytesUnlocked(path);
        throw error;
      }
    } catch (error) {
      if (isMissingFile(error)) return null;
      throw error;
    }
  }

  private async writeFolderValue(path: string, value: FolderValue): Promise<void> {
    if (value instanceof Uint8Array) {
      await this.writeUnlocked(path, value);
    } else {
      const { directory, name } = await this.parent(path, value !== null);
      if (value === "directory") await directory.getDirectoryHandle(name, { create: true });
      else await directory.removeEntry(name);
    }
  }

  private async recoverFolder(): Promise<void> {
    const pending = await this.folderRecord(FOLDER_PENDING_FILE);
    if (pending === null) return;
    if (journalFor(pending, this.folderState!.generation) === null) {
      // Another vault generation wrote it: ignore it and stop it blocking
      // this vault's ordinary operations.
      await this.saveFolderRecord(FOLDER_PENDING_FILE, null);
      return;
    }
    if (await this.readFolderRecord(pending.receipt.id) === null) {
      for (const change of folderWrites(pending.changes, true)) {
        const current = await this.folderValue(change.path);
        // A newly created handle is empty until its writable stream
        // closes. A crash can land between these two browser operations.
        const interruptedCreate = current instanceof Uint8Array && current.length === 0
          && ((change.before instanceof Uint8Array && change.after === null)
            || (change.before === null && change.after instanceof Uint8Array));
        if (!sameValue(current, change.after) && (sameValue(current, change.before) || interruptedCreate)) {
          await this.writeFolderValue(change.path, change.after);
        }
      }
    }
    await this.saveFolderRecord(FOLDER_PENDING_FILE, null);
  }

  private async commitFolder(transaction: FolderWrite): Promise<void> {
    const record: FolderTransaction = { ...transaction, generation: this.folderState!.generation };
    const writes = folderWrites(transaction.changes);
    for (const change of writes) {
      if (!sameValue(await this.folderValue(change.path), change.before)) {
        throw new Error("The folder changed while it was being reviewed.");
      }
    }
    await this.saveFolderRecord(FOLDER_PENDING_FILE, record);
    try {
      for (const change of writes) {
        if (!sameValue(await this.folderValue(change.path), change.before)) {
          throw new Error("The folder changed during the operation.");
        }
        if (!isNotebookOperation(transaction.receipt.id) || !sameValue(change.before, change.after)) {
          await this.writeFolderValue(change.path, change.after);
        }
      }
      if (isNotebookOperation(transaction.receipt.id)) {
        for (const change of writes) {
          if (!sameValue(await this.folderValue(change.path), change.after)) {
            throw new Error("A file changed during the notebook operation.");
          }
        }
      }
      await this.saveFolderRecord(transaction.receipt.id, record);
    } catch (error) {
      await this.recoverFolder();
      throw error;
    }
    await this.saveFolderRecord(FOLDER_PENDING_FILE, null);
  }

  private async readUnlocked(path: string, known?: Map<string, Promise<FileSystemDirectoryHandle>>): Promise<StoredNote> {
    const { directory, name } = await this.parent(path, false, known);
    const file = await readFileOrMissing(
      () => directory.getFileHandle(name).then((handle) => handle.getFile()), path,
    );
    const bytes = new Uint8Array(await file.arrayBuffer());
    return { path, bytes, revision: this.core.revision(bytes), modified: file.lastModified };
  }

  private async writeUnlocked(path: string, bytes: Uint8Array | Blob) {
    const { directory, name } = await this.parent(path, true);
    let made = false;
    const handle = await directory.getFileHandle(name).catch((error) => {
      if (!isMissingFile(error)) throw error;
      made = true;
      return directory.getFileHandle(name, { create: true });
    });
    let writable: FileSystemWritableFileStream | null = null;
    try {
      // The writable stream stages into a swap file and replaces the file on close.
      writable = await handle.createWritable({ keepExistingData: false });
      await writable.write(bytes as Uint8Array<ArrayBuffer> | Blob);
      await writable.close();
    } catch (error) {
      // Discard the swap file so the stored note keeps its previous bytes.
      await writable?.abort().catch(() => undefined);
      // A new file has none: left behind empty, it would pass for a note
      // somebody emptied.
      if (made) {
        await handle.getFile().then((file) => file.size === 0 ? directory.removeEntry(name) : undefined).catch(() => undefined);
      }
      throw error;
    }
  }

  read(path: string) {
    return retryBrowserCall(() => this.withFreshHandles(() => this.lock(() => noteLock(path, () => this.readUnlocked(path)))), readRetry);
  }

  /**
   * Like `read` for each path, under one shared vault lock and with each folder
   * opened once. A few hundred paths a call, so a folder operation waiting for
   * the vault gets its turn between two calls.
   */
  async readMany(paths: string[]): Promise<(StoredNote | null)[]> {
    const found = new Array<StoredNote | null>(paths.length).fill(null);
    const again: number[] = [];
    await this.lock(async () => {
      const known = new Map<string, Promise<FileSystemDirectoryHandle>>();
      await eachAtOnce(paths, FILES_AT_ONCE, async (path, index) => {
        try {
          found[index] = await noteLock(path, () => this.readUnlocked(path, known));
        } catch (error) {
          if (!isMissingFile(error)) again.push(index);
        }
      });
    });
    // A handle that went stale or a file that was busy: the careful way, one by one.
    for (const index of again) found[index] = await this.read(paths[index]).catch(() => null);
    return found;
  }

  put(path: string, bytes: Uint8Array) {
    return this.lock(() => noteLock(path, () => this.writeUnlocked(path, bytes)));
  }

  /** Every file with its size, without reading it. */
  files(): Promise<{ path: string; size: number; modified: number }[]> {
    return retryBrowserCall(() => this.withFreshHandles(() => this.lock(async () => (await visibleFiles(this.root))
      .map(({ path, file }) => ({ path, size: file.size, modified: file.lastModified })))), readRetry);
  }

  /** The exact bytes, also of files that are not UTF-8 (attachments). */
  readBytes(path: string) {
    return retryBrowserCall(() => this.withFreshHandles(() => this.lock(() => noteLock(path, () => this.bytesUnlocked(path)))), readRetry);
  }

  readFile(path: string) {
    return retryBrowserCall(() => this.withFreshHandles(() => this.lock(async () => {
      try {
        const { directory, name } = await this.parent(path, false);
        return await (await directory.getFileHandle(name)).getFile();
      } catch (error) {
        if (isMissingFile(error)) return null;
        throw error;
      }
    })), readRetry);
  }

  async holds(file: FileSystemFileHandle) {
    return (await this.root.resolve(file)) !== null;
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
    return this.lock(() => noteLock(path, async () => {
      await this.check(path, expected);
      await this.writeUnlocked(path, bytes);
    }));
  }

  createFile(path: string, file: Blob) {
    return this.lock(() => noteLock(path, async () => {
      const { directory, name } = await this.parent(path, true);
      const there = await directory.getFileHandle(name).catch((error) => {
        if (isMissingFile(error)) return null;
        throw error;
      });
      if (there) throw new Error("Something with this name is there already; nothing was written.");
      await this.writeUnlocked(path, file);
    }));
  }

  removeIf(path: string, expected: string) {
    return this.lock(() => noteLock(path, async () => {
      await this.check(path, expected);
      const { directory, name } = await this.parent(path, false);
      await directory.removeEntry(name);
    }));
  }

  /**
   * Moves `from` (at revision `expected`) to `to`, which must not exist, by
   * writing the copy first: an interruption can leave both, never neither.
   */
  renameIf(from: string, to: string, expected: string) {
    const [first, second] = [from, to].sort();
    return this.lock(() => noteLock(first, () => noteLock(second, async () => {
      await this.check(from, expected);
      await this.check(to, null);
      const bytes = (await this.bytesUnlocked(from))!;
      await this.writeUnlocked(to, bytes);
      const { directory, name } = await this.parent(from, false);
      await directory.removeEntry(name);
    })));
  }

  async remove(path: string) {
    await this.lock(() => noteLock(path, async () => {
      const { directory, name } = await this.parent(path, false);
      await directory.removeEntry(name);
    }));
  }

  edit(request: EditRequest): Promise<EditResult> {
    return this.lock(() => noteLock(request.path, async () => {
      const current = await this.readUnlocked(request.path);
      const result = this.core.applyPatches(
        current.bytes, request.expectedRevision, request.patches,
      );
      if (result.ok) await this.writeUnlocked(request.path, result.bytes);
      return result;
    }));
  }
}

export class IndexedDbStore implements NoteStore {
  readonly kind = "indexeddb";
  readonly withFolders?: NonNullable<NoteStore["withFolders"]>;

  constructor(
    private db: IDBDatabase, private core: Core, readonly name: string, private generation: string,
  ) {
    if ("locks" in navigator) {
      this.withFolders = (run) => this.locked(() => run({
        inventory: () => this.folderInventory(),
        readBytes: (path) => this.readBytes(path),
        receipt: (id) => this.folderReceipt(id),
        commit: (transaction) => this.commitFolder(transaction),
      }), "exclusive");
    }
  }

  static async open(core: Core, name = "rust-pkm-spike"): Promise<IndexedDbStore> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore("notes");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    // The database is the vault: deleting it removes the generation and every
    // receipt with it, so a later vault of the same name starts a new one.
    const generation = await new Promise<string>((resolve, reject) => {
      const transaction = db.transaction("notes", "readwrite", { durability: "strict" });
      const store = transaction.objectStore("notes");
      const get = store.get(["vault-generation"]);
      get.onsuccess = () => {
        const existing = get.result;
        if (typeof existing === "string" && existing) return resolve(existing);
        const value = newVaultGeneration();
        store.put(value, ["vault-generation"]);
        resolve(value);
      };
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    return new IndexedDbStore(db, core, name, generation);
  }

  /** The vault's generation as it is stored now; null once the vault was deleted. */
  async currentGeneration(): Promise<string | null> {
    const value = await this.transaction<unknown>("readonly", (store, done) => {
      const request = store.get(["vault-generation"]);
      request.onsuccess = () => done(request.result);
    });
    return typeof value === "string" && value ? value : null;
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

  private keys() {
    return this.transaction<IDBValidKey[]>("readonly", (store, done) => {
      const request = store.getAllKeys();
      request.onsuccess = () => done(request.result);
    });
  }

  async list() {
    return (await this.keys()).filter((key): key is string => typeof key === "string").sort();
  }

  private async folderInventory(): Promise<FolderNode[]> {
    const nodes = new Map<string, boolean>();
    for (const key of await this.keys()) {
      if (typeof key === "string") {
        nodes.set(key, false);
        let end = key.lastIndexOf("/");
        while (end >= 0) {
          const parent = key.slice(0, end);
          if (!nodes.has(parent)) nodes.set(parent, true);
          end = parent.lastIndexOf("/");
        }
      } else if (Array.isArray(key) && key[0] === "folder" && typeof key[1] === "string") {
        if (!nodes.has(key[1])) nodes.set(key[1], true);
      }
    }
    return [...nodes].map(([path, directory]) => ({ path, directory }));
  }

  private async folderReceipt(id: string) {
    const record = await this.transaction<FolderTransaction | null>("readonly", (store, done) => {
      const request = store.get(["folder-receipt", id]);
      request.onsuccess = () => done(request.result ?? null);
    });
    const matched = journalFor(record, this.generation);
    if (record !== null && matched === null) {
      await this.transaction<void>("readwrite", (store, done) => {
        store.delete(["folder-receipt", id]).onsuccess = () => done();
      });
    }
    return matched;
  }

  private commitFolder(transaction: FolderWrite) {
    // All folder changes and the receipt commit as one IndexedDB transaction.
    return this.transaction<void>("readwrite", (store, done, fail) => {
      const objectOperation = isNotebookOperation(transaction.receipt.id);
      const commit = () => {
        for (const { path, before, after } of transaction.changes) {
          if (objectOperation && sameValue(before, after)) continue;
          if (after === "directory") store.put(true, ["folder", path]);
          else if (after instanceof Uint8Array) store.put(after.slice().buffer, path);
          else store.delete(before === "directory" ? ["folder", path] : path);
        }
        store.put({ ...transaction, generation: this.generation }, ["folder-receipt", transaction.receipt.id]);
        done();
      };
      if (!objectOperation || !transaction.changes.length) {
        commit();
        return;
      }
      let remaining = transaction.changes.length;
      for (const change of transaction.changes) {
        const get = store.get(change.path);
        get.onsuccess = () => {
          const value = get.result instanceof ArrayBuffer ? new Uint8Array(get.result) : null;
          if (!sameValue(value, change.before)) {
            fail(new Error("A file changed during the notebook operation."));
          } else if (--remaining === 0) {
            commit();
          }
        };
      }
    });
  }

  files() {
    return this.transaction<{ path: string; size: number; modified: number | null }[]>("readonly", (store, done) => {
      // Note keys are strings. Folder records use array keys, ordered after
      // binary keys, and stay outside routine file scans.
      const range = IDBKeyRange.upperBound(new ArrayBuffer(0), true);
      const keys = store.getAllKeys(range);
      const values = store.getAll(range);
      values.onsuccess = () => done((keys.result as string[]).map((path, index) => ({
        path,
        size: (values.result[index] as ArrayBuffer).byteLength,
        modified: null,
      })));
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
    return this.locked(() => this.putUnlocked(path, bytes));
  }

  private putUnlocked(path: string, bytes: Uint8Array) {
    segments(path);
    return this.transaction<void>("readwrite", (store, done) => {
      store.put(bytes.slice().buffer, path).onsuccess = () => done();
    });
  }

  remove(path: string) {
    return this.locked(() => this.removeUnlocked(path));
  }

  private removeUnlocked(path: string) {
    return this.transaction<void>("readwrite", (store, done) => {
      store.delete(path).onsuccess = () => done();
    });
  }

  private async locked<T>(run: () => Promise<T>, mode: LockMode = "shared"): Promise<T> {
    if (!("locks" in navigator)) return run();
    return navigator.locks.request(`rust-pkm-vault:indexeddb:${this.name}`, { mode }, run) as Promise<T>;
  }

  async writeIf(path: string, bytes: Uint8Array, expected: string | null) {
    expected ??= null;
    return this.locked(() => noteLock(path, async () => {
      const current = await this.readBytes(path);
      const revision = current === null ? null : await sha256(current);
      if (revision !== expected) throw new Error("The note changed since it was read; nothing was written.");
      await this.putUnlocked(path, bytes);
    }));
  }

  async removeIf(path: string, expected: string) {
    return this.locked(() => noteLock(path, async () => {
      const current = await this.readBytes(path);
      if (current === null || (await sha256(current)) !== expected) throw new Error("The note changed since it was read; nothing was written.");
      await this.removeUnlocked(path);
    }));
  }

  async renameIf(from: string, to: string, expected: string) {
    const [first, second] = [from, to].sort();
    return this.locked(() => noteLock(first, () => noteLock(second, async () => {
      const current = await this.readBytes(from);
      if (current === null || (await sha256(current)) !== expected) throw new Error("The note changed since it was read; nothing was written.");
      if ((await this.readBytes(to)) !== null) throw new Error("A note with that name already exists.");
      await this.putUnlocked(to, current);
      await this.removeUnlocked(from);
    })));
  }

  edit(request: EditRequest) {
    // The revision check and the write share one readwrite transaction.
    return this.locked(() => this.transaction<EditResult>("readwrite", (store, done, fail) => {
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
    }));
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

/** Deletes a store's notes, its folder journal, or the IndexedDB database. */
export async function deleteStore(kind: "opfs" | "indexeddb", name: string): Promise<void> {
  if (kind === "opfs") {
    const origin = await navigator.storage.getDirectory();
    const missing = (error: unknown) => error instanceof DOMException && error.name === "NotFoundError";
    try {
      await origin.removeEntry(name, { recursive: true });
    } catch (error) {
      if (!missing(error)) throw error;
    }
    // The journal and its generation live beside the vault, not inside it.
    // Remove only folder operations: other private snapshot history stays.
    try {
      const side = await origin.getDirectoryHandle(`${name}-snapshots`);
      await side.removeEntry(FOLDER_JOURNAL_DIR, { recursive: true });
    } catch (error) {
      if (!missing(error)) throw error;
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
