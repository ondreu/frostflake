// The vectors a model gave for the passages of notes, kept in this browser so
// that a note is read by the model once. They are derived data: losing them
// only means reading again. A passage is known by the hash of its text; no
// text is stored here.

export type PassageVector = { key: string; start: number; end: number; values: Int8Array; scale: number };
export type NoteVectors = {
  get(path: string): Promise<PassageVector[]>;
  put(path: string, passages: PassageVector[]): Promise<void>;
  remove(path: string): Promise<void>;
};

const NAME = "frostflake-search-vectors";
/** One model, one database version: another model's vectors never mix with these. */
const VERSION = 2;
type Row = { vault: string; path: string; passages: PassageVector[] };

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open(NAME, VERSION);
    opening.onupgradeneeded = () => {
      if (opening.result.objectStoreNames.contains("notes")) opening.result.deleteObjectStore("notes");
      opening.result.createObjectStore("notes", { keyPath: ["vault", "path"] });
    };
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      // Removing the model in another tab must not wait for this one.
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

const ofVault = (vault: string) => IDBKeyRange.bound([vault], [vault, []]);

/** The vectors of one vault. Where the browser refuses to keep them, they are simply computed again. */
export async function openVectors(vault: string): Promise<NoteVectors> {
  const db = await open().catch(() => null);
  const kept = new Map<string, PassageVector[]>();
  if (db) {
    const rows = await new Promise<Row[]>((resolve) => {
      const asking = db.transaction("notes").objectStore("notes").getAll(ofVault(vault)) as IDBRequest<Row[]>;
      asking.onsuccess = () => resolve(asking.result);
      asking.onerror = () => resolve([]);
    });
    for (const { path, passages } of rows) kept.set(path, passages);
  }
  const write = (run: (store: IDBObjectStore) => void) => {
    try {
      if (db) run(db.transaction("notes", "readwrite").objectStore("notes"));
    } catch { /* closed by a removal, or full */ }
  };
  return {
    async get(path) {
      const passages = kept.get(path) ?? [];
      // Held by the caller from here on.
      kept.delete(path);
      return passages;
    },
    async put(path, passages) { write((store) => store.put({ vault, path, passages } satisfies Row)); },
    async remove(path) { kept.delete(path); write((store) => store.delete([vault, path])); },
  };
}

/** Forgets the vectors of a deleted vault. */
export async function forgetVectors(vault: string): Promise<void> {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const change = db.transaction("notes", "readwrite");
    change.objectStore("notes").delete(ofVault(vault));
    change.oncomplete = () => resolve();
    change.onerror = () => reject(change.error);
  });
  db.close();
}

/** Forgets every vector: the model was removed. */
export function removeVectors(): Promise<void> {
  return new Promise((resolve, reject) => {
    const removing = indexedDB.deleteDatabase(NAME);
    removing.onsuccess = () => resolve();
    removing.onerror = () => reject(removing.error);
  });
}
