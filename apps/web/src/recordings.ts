// What is being recorded, kept in this browser outside the vault until it is
// saved. Each piece is its own record and is on the disk before the next one
// is taken, so a crash costs the last one or two seconds. Nothing of it can
// sync or show up as a file.

import type { ImportAttachmentRequest, ImportedAttachment, LeftRecording, RecordingStore } from "../../../packages/ui/src/host.ts";

const NAME = "frostflake-recordings";
type Row = { id: string; vault: string; started: number; note: string | null; extension: "ogg" | "m4a" };
type Import = (request: ImportAttachmentRequest) => Promise<ImportedAttachment>;

const failed = (code: string, message: string) => ({ kind: "failed" as const, code, message });

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open(NAME, 1);
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore("recordings", { keyPath: "id" });
      // `[recording, number of the piece]`
      opening.result.createObjectStore("pieces");
    };
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

const piecesOf = (id: string) => IDBKeyRange.bound([id], [id, []]);

async function run<T>(mode: IDBTransactionMode, work: (rows: IDBObjectStore, pieces: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  let db: IDBDatabase | undefined;
  try {
    db = await open();
    return await new Promise<T>((resolve, reject) => {
      // Strict: done means on the disk, not in the system's memory.
      const tx = db!.transaction(["recordings", "pieces"], mode, { durability: "strict" });
      const asked = work(tx.objectStore("recordings"), tx.objectStore("pieces"));
      tx.oncomplete = () => resolve((asked ? asked.result : undefined) as T);
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
  } catch (error) {
    throw (error as { name?: string } | null)?.name === "QuotaExceededError"
      ? failed("recording_full", "This browser has no room for more of the recording. What was recorded so far is kept.") : error;
  } finally { db?.close(); }
}

/** Whether there ever was a recording here: looking must not make the database. */
async function none(): Promise<boolean> {
  if (!indexedDB.databases) return false;
  return !(await indexedDB.databases()).some(({ name }) => name === NAME);
}

/** The recordings this page makes, each held by a lock, so another tab does not take one for left. */
const held = new Map<string, () => void>();

function hold(id: string): Promise<void> {
  if (!navigator.locks) return Promise.resolve();
  return new Promise((ready) => {
    void navigator.locks.request(`${NAME}:${id}`, () => {
      ready();
      return new Promise<void>((done) => { held.set(id, done); });
    }).catch(() => ready());
  });
}

/** Refuses the piece with which the vault would refuse the whole file, so that what there is can be saved. */
function fits(size: number, piece: Uint8Array, largest: number): void {
  if (size + piece.length > largest) throw failed("recording_long", `This browser keeps files of up to ${Math.floor(largest / 2 ** 20)} MB, so the recording ended there.`);
}

const letGo = (id: string) => { held.get(id)?.(); held.delete(id); };

const free = async (id: string): Promise<boolean> =>
  !navigator.locks || navigator.locks.request(`${NAME}:${id}`, { ifAvailable: true }, (lock) => lock !== null);

async function bring(row: Pick<Row, "extension">, parts: Uint8Array[], request: { name: string; notePath?: string }, save: Import): Promise<ImportedAttachment> {
  const bytes = new Blob(parts as BlobPart[]);
  if (!bytes.size) throw failed("recording_empty", "Nothing was recorded.");
  return save({ name: `${request.name}.${row.extension}`, bytes, ...(request.notePath ? { notePath: request.notePath } : {}) });
}

/** The recordings of one vault, on the disk of this browser; `largest` is the largest file, in bytes, that the vault takes. */
export function diskRecordings(vault: string, save: Import, largest: number): RecordingStore {
  const written = new Map<string, { count: number; size: number }>();
  const drop = async (id: string) => {
    await run("readwrite", (rows, pieces) => { rows.delete(id); pieces.delete(piecesOf(id)); });
    letGo(id);
  };
  return {
    lasting: true,
    async begin({ started, note, extension }) {
      const id = crypto.randomUUID();
      await hold(id);
      try { await run("readwrite", (rows) => { rows.add({ id, vault, started, note, extension } satisfies Row); }); }
      catch (error) { letGo(id); throw error; }
      return id;
    },
    async add(id, piece) {
      const { count, size } = written.get(id) ?? { count: 0, size: 0 };
      fits(size, piece, largest);
      await run("readwrite", (_, pieces) => { pieces.add(piece, [id, count]); });
      written.set(id, { count: count + 1, size: size + piece.length });
    },
    async keep(id, request) {
      const row = await run<Row | undefined>("readonly", (rows) => rows.get(id));
      if (!row || row.vault !== vault) throw failed("not_found", "This recording is no longer on this device.");
      const parts = await run<Uint8Array[]>("readonly", (_, pieces) => pieces.getAll(piecesOf(id)));
      const kept = await bring(row, parts, request, save);
      // It is in the vault. At worst it is offered once more.
      await drop(id).catch(() => undefined);
      return kept;
    },
    drop,
    async left() {
      if (await none()) return [];
      const rows = (await run<Row[]>("readonly", (all) => all.getAll())).filter((row) => row.vault === vault);
      rows.forEach(({ id }) => letGo(id));
      const left: LeftRecording[] = [];
      for (const { id, started, note } of rows) if (await free(id)) left.push({ id, started, note });
      return left.sort((a, b) => a.started - b.started);
    },
  };
}

/** For a session that may leave nothing in the browser. */
export function memoryRecordings(save: Import, largest: number): RecordingStore {
  const all = new Map<string, { extension: "ogg" | "m4a"; parts: Uint8Array[] }>();
  return {
    lasting: false,
    async begin({ extension }) {
      const id = crypto.randomUUID();
      all.set(id, { extension, parts: [] });
      return id;
    },
    async add(id, piece) {
      const parts = all.get(id)?.parts ?? [];
      fits(parts.reduce((sum, part) => sum + part.length, 0), piece, largest);
      parts.push(piece);
    },
    async keep(id, request) {
      const one = all.get(id);
      if (!one) throw failed("not_found", "This recording is no longer on this device.");
      const kept = await bring(one, one.parts, request, save);
      all.delete(id);
      return kept;
    },
    async drop(id) { all.delete(id); },
    left: async () => [],
  };
}

/** The vault is deleted from this browser, and what was recorded for it with it. */
export async function forgetRecordings(vault: string): Promise<void> {
  if (await none()) return;
  const rows = (await run<Row[]>("readonly", (all) => all.getAll())).filter((row) => row.vault === vault);
  if (rows.length) await run("readwrite", (all, pieces) => { for (const { id } of rows) { all.delete(id); pieces.delete(piecesOf(id)); } });
}
