// The engine's state folder for one browser vault: OPFS or IndexedDB.
// Split out of sync.ts so the OPFS read/write race can be tested without
// instantiating the WASM sync module.

/** The sync state of one vault: `state.json`, `bases/`, `seen/`, `outgoing/`. */
export interface SyncState {
  read(folder: string | null, name: string): Promise<Uint8Array | null>;
  write(folder: string | null, name: string, bytes: Uint8Array): Promise<void>;
  list(folder: string): Promise<string[]>;
  remove(folder: string, name: string): Promise<void>;
  clear(folder: string): Promise<void>;
  reset(): Promise<void>;
}

/** The sync state of one vault in OPFS. */
export class OpfsSyncState implements SyncState {
  private readonly root: FileSystemDirectoryHandle;
  private readonly lockName: string;
  private constructor(root: FileSystemDirectoryHandle, lockName: string) {
    this.root = root;
    this.lockName = lockName;
  }

  static async open(name: string): Promise<OpfsSyncState> {
    const origin = await navigator.storage.getDirectory();
    const all = await origin.getDirectoryHandle("rust-pkm-sync", { create: true });
    return new OpfsSyncState(await all.getDirectoryHandle(name, { create: true }),
      `rust-pkm-sync-state:${name}`);
  }

  // A writable stream swaps the file on close. A File snapshot taken before
  // that swap is invalidated by Chromium (InvalidStateError) when its bytes
  // are read afterwards. The worker's rounds and the panel's pending query
  // share this folder, so serialize every state operation with a Web Lock,
  // exactly as note writes are serialized by the note store.
  private locked<T>(run: () => Promise<T>): Promise<T> {
    return navigator.locks.request(this.lockName, run) as unknown as Promise<T>;
  }

  private async folder(name: string | null) {
    return name === null ? this.root : this.root.getDirectoryHandle(name, { create: true });
  }

  private async readUnlocked(folder: string | null, name: string): Promise<Uint8Array | null> {
    try {
      const file = await (await (await this.folder(folder)).getFileHandle(name)).getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotFoundError") return null;
      throw error;
    }
  }

  /** Replaces the file as a whole: the writable stream swaps it in on close. */
  private async writeUnlocked(folder: string | null, name: string, bytes: Uint8Array) {
    const handle = await (await this.folder(folder)).getFileHandle(name, { create: true });
    const writable = await handle.createWritable({ keepExistingData: false });
    try {
      await writable.write(bytes as Uint8Array<ArrayBuffer>);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => undefined);
      throw error;
    }
  }

  private async listUnlocked(folder: string): Promise<string[]> {
    const names: string[] = [];
    for await (const name of (await this.folder(folder)).keys()) names.push(name);
    return names;
  }

  private async removeUnlocked(folder: string, name: string) {
    await (await this.folder(folder)).removeEntry(name).catch((error) => {
      if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
    });
  }

  private async clearUnlocked(folder: string) {
    await this.root.removeEntry(folder, { recursive: true }).catch((error) => {
      if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
    });
  }

  /** Removes everything, for a device that leaves the vault. */
  private async resetUnlocked() {
    for await (const name of this.root.keys()) await this.root.removeEntry(name, { recursive: true });
  }

  read(folder: string | null, name: string) {
    return this.locked(() => this.readUnlocked(folder, name));
  }

  write(folder: string | null, name: string, bytes: Uint8Array) {
    return this.locked(() => this.writeUnlocked(folder, name, bytes));
  }

  list(folder: string) {
    return this.locked(() => this.listUnlocked(folder));
  }

  remove(folder: string, name: string) {
    return this.locked(() => this.removeUnlocked(folder, name));
  }

  clear(folder: string) {
    return this.locked(() => this.clearUnlocked(folder));
  }

  reset() {
    return this.locked(() => this.resetUnlocked());
  }
}

/** The same sync state in IndexedDB, for browsers without OPFS. */
export class IndexedDbSyncState implements SyncState {
  private readonly db: IDBDatabase;
  readonly name: string;
  private constructor(db: IDBDatabase, name: string) {
    this.db = db;
    this.name = name;
  }

  static open(name: string): Promise<IndexedDbSyncState> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(`rust-pkm-sync:${name}`, 1);
      request.onupgradeneeded = () => request.result.createObjectStore("state");
      request.onsuccess = () => resolve(new IndexedDbSyncState(request.result, name));
      request.onerror = () => reject(request.error);
    });
  }

  private key(folder: string | null, name: string) {
    return folder === null ? name : `${folder}/${name}`;
  }

  private transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore, done: (value: T) => void) => void) {
    return new Promise<T>((resolve, reject) => {
      const transaction = this.db.transaction("state", mode, { durability: "strict" });
      let value: T;
      run(transaction.objectStore("state"), (result) => (value = result));
      transaction.oncomplete = () => resolve(value);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  read(folder: string | null, name: string) {
    return this.transaction<Uint8Array | null>("readonly", (store, done) => {
      const request = store.get(this.key(folder, name));
      request.onsuccess = () => done(request.result instanceof ArrayBuffer ? new Uint8Array(request.result) : null);
    });
  }

  write(folder: string | null, name: string, bytes: Uint8Array) {
    return this.transaction<void>("readwrite", (store, done) => {
      store.put(bytes.slice().buffer, this.key(folder, name)).onsuccess = () => done();
    });
  }

  list(folder: string) {
    const start = `${folder}/`;
    return this.transaction<string[]>("readonly", (store, done) => {
      const keys = store.getAllKeys();
      keys.onsuccess = () => done((keys.result as string[]).filter((key) => key.startsWith(start)).map((key) => key.slice(start.length)));
    });
  }

  remove(folder: string, name: string) {
    return this.transaction<void>("readwrite", (store, done) => {
      store.delete(this.key(folder, name)).onsuccess = () => done();
    });
  }

  clear(folder: string) {
    return this.transaction<void>("readwrite", (store, done) => {
      const keys = store.getAllKeys();
      keys.onsuccess = () => {
        for (const key of keys.result as string[]) if (key.startsWith(`${folder}/`)) store.delete(key);
        done();
      };
    });
  }

  reset() {
    return this.transaction<void>("readwrite", (store, done) => {
      store.clear().onsuccess = () => done();
    });
  }
}