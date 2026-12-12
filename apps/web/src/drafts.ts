// The editor's persistent draft side store for the browser (WEX-01/WEX-02).
//
// Every unsaved editor change also lands here, outside the vault: a small
// dedicated IndexedDB database (`<vault>-drafts`) keyed by note path, one
// draft per note. A reload, a crash, or a refused save (stale second tab)
// finds the draft here and restores or merges it on the next open; a
// draft is deleted once it is saved or answered. The vault store
// (OPFS/IndexedDB) never sees these records, so they cannot sync or show
// up as notes.

import type { NoteDraft } from "../../../packages/ui/src/host.ts";

export type DraftStore = {
  put(draft: NoteDraft): Promise<void>;
  get(path: string): Promise<NoteDraft | null>;
  clear(path: string, clearedAt?: number): Promise<void>;
  /**
   * The tombstone marker for `path`: `{ clearedAt }` of the last clear, or
   * null. A draft whose `time` predates the marker is stale history (its
   * save already cleared it) and must never restore on reopen - the
   * gate-c8 resurrection, persisted across reloads.
   */
  tombstone?(path: string): Promise<{ clearedAt: number } | null>;
};

function request<T>(call: () => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = call();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function transaction(db: IDBDatabase, mode: IDBTransactionMode, run: (store: IDBObjectStore) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("drafts", mode);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
    run(tx.objectStore("drafts"));
  });
}

/**
 * Opens (or creates) the draft side store for one vault. The database
 * name is the vault store's name plus a suffix, so two vaults in one
 * browser never share drafts and a vault reset can drop both together.
 */
export function openDraftStore(vaultName: string): Promise<DraftStore> {
  const name = `${vaultName}-drafts`;
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open(name, 1);
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore("drafts", { keyPath: "path" });
      opening.result.createObjectStore("tombstones", { keyPath: "path" });
    };
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      resolve({
        async put(draft) {
          await transaction(db, "readwrite", (objectStore) => objectStore.put({ ...draft }));
        },
        async get(path) {
          const tx = db.transaction("drafts", "readonly");
          const found = await request(() => tx.objectStore("drafts").get(path));
          return found ?? null;
        },
        async clear(path, clearedAt) {
          // Tombstone first, then delete: a reload between the two still
          // reads the marker and discards any pre-clear draft (gate c8).
          // The stamp comes from the queue's logical clock, so a draft
          // written after this clear always carries a newer time.
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(["drafts", "tombstones"], "readwrite");
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
            tx.objectStore("tombstones").put({ path, clearedAt: clearedAt ?? Date.now() });
            tx.objectStore("drafts").delete(path);
          });
        },
        async tombstone(path) {
          const tx = db.transaction("tombstones", "readonly");
          const found = await request(() => tx.objectStore("tombstones").get(path));
          return found ?? null;
        },
      });
    };
  });
}
