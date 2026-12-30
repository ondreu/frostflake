// Local safety-net snapshots for the web host. No WASM: the same private,
// content-addressed store the desktop keeps on disk lives in OPFS or
// IndexedDB here. The core still decides revisions; this module only keeps
// the exact bytes a host write replaced.

import type { SnapshotRetention } from "../../../packages/ui/src/safety-backup-model.ts";
import { RETENTIONS } from "../../../packages/ui/src/storage-use.ts";
import type { EditRequest, NoteStore, StoredNote } from "./storage.ts";
import { isBrowserSwapFile } from "./note-open.ts";
import { hunksOf } from "../../../packages/ui/src/text-hunks.ts";

export type SnapshotRow = {
  id: string;
  path: string;
  hash: string;
  at: number;
  time: string;
  /** `original`: bytes no write of this app made, the file as it came. Never pruned: the file itself was written over since. */
  kind: "edit" | "delete" | "sync" | "external" | "original";
  deleted: boolean;
  size: number;
  /** The hash of the bytes written in place of these, where `keep` stored them. It ties a file to its earlier versions whatever its name became. */
  next?: string;
  /** The hash of the original these bytes were made from, or their own: found by it also when the rows between were pruned. */
  origin?: string;
  /** What the saves since this version deleted that no version has: the hash of the bytes the last counted save replaced, how much the saves before it deleted, and how much it did. */
  lost?: { bytes: string; before: number; now: number };
};

export type DeletedRow = Omit<SnapshotRow, "path" | "kind"> & { path: string; source: string };

/** As in pkm-vault-fs. */
export type Retention = SnapshotRetention;

export const DEFAULT_RETENTION: Retention = RETENTIONS.balanced!;

const DAY_MS = 86_400_000;

/** What counts as a month for `monthly`. */
const MONTH_DAYS = 30;

/** While a file is written on, its versions are at least this far apart: the app saves every second, and the ones between are the same text with a few words fewer. As in pkm-vault-fs. */
const SESSION_MS = 120_000;

/** Less text than this, written and deleted again between two versions, is corrections and no loss. */
const SHORT_REMOVAL = 16;

const isSave = (kind: SnapshotRow["kind"]) => kind === "edit" || kind === "sync";

/** What the ends of a change share with the older text is chance below this many bytes: a letter typed last is often the one the older text ends in. */
const CHANCE = 16;

/** `start..end` of `now` with the rest of its line on either side, where that is short. */
function widened(now: Uint8Array, start: number, end: number) {
  const line = start === 0 ? 0 : now.lastIndexOf(10, start - 1) + 1;
  const next = now.indexOf(10, end);
  const rest = end > 0 && now[end - 1] === 10 ? 0 : (next < 0 ? now.length : next) - end;
  return { start: start - line < CHANCE ? line : start, end: rest < CHANCE ? end + rest : end };
}

/** How many bytes of `now` are in neither the text `kept` before it nor the one `next` after it. As in pkm_core::versions. */
export function lostBetween(kept: Uint8Array, now: Uint8Array, next: Uint8Array): number {
  const gone = hunksOf(now, next).filter(({ start, end }) => end > start);
  const fresh = gone.length ? hunksOf(now, kept).filter(({ start, end }) => end > start).map(({ start, end }) => widened(now, start, end)) : [];
  let lost = 0;
  // Two widened places of one line may overlap; that only counts more.
  for (const a of gone) for (const b of fresh) lost += Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
  return lost;
}

/** The durable primitives a host storage supplies. */
export interface SnapshotBackend {
  readonly kind: "memory" | "opfs" | "indexeddb";
  readIndex(path: string): Promise<string[]>;
  writeIndex(path: string, lines: string[]): Promise<void>;
  indexPaths(): Promise<string[]>;
  hasBlob(hash: string): Promise<boolean>;
  writeBlob(hash: string, bytes: Uint8Array): Promise<void>;
  readBlob(hash: string): Promise<Uint8Array>;
  removeBlob(hash: string): Promise<void>;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>),
  );
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

function encodePath(path: string): string {
  return Array.from(new TextEncoder().encode(path), (b) => b.toString(16).padStart(2, "0")).join("");
}

function decodePath(name: string): string {
  const bytes = new Uint8Array(name.match(/../g)!.map((pair) => Number.parseInt(pair, 16)));
  return new TextDecoder().decode(bytes);
}

function validPath(path: string): boolean {
  const parts = path.split("/");
  return path.length > 0 && !parts.some((p) => p === "" || p === "." || p === "..");
}

export class MemoryBackend implements SnapshotBackend {
  readonly kind = "memory" as const;
  readonly indexes = new Map<string, string[]>();
  readonly blobs = new Map<string, Uint8Array>();

  async readIndex(path: string) {
    return [...(this.indexes.get(path) ?? [])];
  }
  async writeIndex(path: string, lines: string[]) {
    if (lines.length) this.indexes.set(path, [...lines]);
    else this.indexes.delete(path);
  }
  async indexPaths() {
    return [...this.indexes.keys()];
  }
  async hasBlob(hash: string) {
    return this.blobs.has(hash);
  }
  async writeBlob(hash: string, bytes: Uint8Array) {
    if (!this.blobs.has(hash)) this.blobs.set(hash, bytes.slice());
  }
  async readBlob(hash: string) {
    const bytes = this.blobs.get(hash);
    if (!bytes) throw new Error("snapshot blob is missing");
    return bytes.slice();
  }
  async removeBlob(hash: string) {
    this.blobs.delete(hash);
  }
}

/** OPFS: one private directory per vault, never inside the vault. */
export class OpfsBackend implements SnapshotBackend {
  readonly kind = "opfs" as const;
  private root: FileSystemDirectoryHandle;

  private constructor(root: FileSystemDirectoryHandle) {
    this.root = root;
  }

  static async open(vaultName: string): Promise<OpfsBackend> {
    const origin = await navigator.storage.getDirectory();
    const root = await origin.getDirectoryHandle(`${vaultName}-snapshots`, { create: true });
    await root.getDirectoryHandle("blobs", { create: true });
    await root.getDirectoryHandle("index", { create: true });
    return new OpfsBackend(root);
  }

  private async text(path: string): Promise<FileSystemFileHandle> {
    const index = await this.root.getDirectoryHandle("index");
    return index.getFileHandle(encodePath(path), { create: true });
  }

  async readIndex(path: string) {
    const file = await (await this.text(path)).getFile();
    const text = await file.text();
    return text.split("\n").filter((line) => line.length > 0);
  }
  async writeIndex(path: string, lines: string[]) {
    const handle = await this.text(path);
    const writable = await handle.createWritable({ keepExistingData: false });
    try {
      await writable.write(lines.map((line) => `${line}\n`).join(""));
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => undefined);
      throw error;
    }
  }
  async indexPaths() {
    const index = await this.root.getDirectoryHandle("index");
    const paths: string[] = [];
    for await (const [name, handle] of index.entries()) {
      if (handle.kind === "file" && !isBrowserSwapFile(name)) paths.push(decodePath(name));
    }
    return paths;
  }
  async hasBlob(hash: string) {
    const blobs = await this.root.getDirectoryHandle("blobs");
    try {
      await blobs.getFileHandle(hash);
      return true;
    } catch {
      return false;
    }
  }
  async writeBlob(hash: string, bytes: Uint8Array) {
    const blobs = await this.root.getDirectoryHandle("blobs");
    const handle = await blobs.getFileHandle(hash, { create: true });
    const writable = await handle.createWritable({ keepExistingData: false });
    await writable.write(bytes as Uint8Array<ArrayBuffer>);
    await writable.close();
  }
  async readBlob(hash: string) {
    const blobs = await this.root.getDirectoryHandle("blobs");
    const file = await (await blobs.getFileHandle(hash)).getFile();
    return new Uint8Array((await file.arrayBuffer()) as ArrayBuffer);
  }
  async removeBlob(hash: string) {
    const blobs = await this.root.getDirectoryHandle("blobs");
    await blobs.removeEntry(hash);
  }
}

/** IndexedDB fallback: two stores, one per path index and one for blobs. */
export class IndexedDbBackend implements SnapshotBackend {
  readonly kind = "indexeddb" as const;
  private db: IDBDatabase;

  private constructor(db: IDBDatabase) {
    this.db = db;
  }

  static async open(name: string): Promise<IndexedDbBackend> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`${name}-snapshots`, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("index");
        request.result.createObjectStore("blobs");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return new IndexedDbBackend(db);
  }

  private tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>) {
    return new Promise<T>((resolve, reject) => {
      const request = run(this.db.transaction(store, mode).objectStore(store));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async readIndex(path: string) {
    return (await this.tx<string[] | undefined>("index", "readonly", (s) => s.get(path))) ?? [];
  }
  async writeIndex(path: string, lines: string[]) {
    await this.tx("index", "readwrite", (s) => s.put(lines, path));
  }
  async indexPaths() {
    return this.tx<string[]>("index", "readonly", (s) => s.getAllKeys() as IDBRequest<string[]>);
  }
  async hasBlob(hash: string) {
    return (await this.tx("blobs", "readonly", (s) => s.getKey(hash))) !== undefined;
  }
  async writeBlob(hash: string, bytes: Uint8Array) {
    await this.tx("blobs", "readwrite", (s) => s.put(bytes, hash));
  }
  async readBlob(hash: string) {
    const bytes = await this.tx<Uint8Array>("blobs", "readonly", (s) => s.get(hash));
    if (!bytes) throw new Error("snapshot blob is missing");
    return bytes;
  }
  async removeBlob(hash: string) {
    await this.tx("blobs", "readwrite", (s) => s.delete(hash));
  }
}

function parse(line: string): SnapshotRow | null {
  try {
    const row = JSON.parse(line) as SnapshotRow;
    return typeof row.hash === "string" && typeof row.at === "number" ? row : null;
  } catch {
    // A power cut can leave a partial line; earlier rows stay readable.
    return null;
  }
}

/** Opens the private history store for one browser vault, or null when the
 * store has no durable browser storage (the in-memory test store). */
export async function openWebSnapshots(
  name: string,
  kind: "opfs" | "indexeddb" | "memory",
): Promise<WebSnapshotStore | null> {
  if (kind === "memory") return null;
  const backend = kind === "opfs"
    ? await OpfsBackend.open(name)
    : await IndexedDbBackend.open(name);
  return new WebSnapshotStore(backend, `rust-pkm-snapshots:${name}`);
}

export class WebSnapshotStore {
  readonly backend: SnapshotBackend;
  private readonly lockName: string;

  constructor(backend: SnapshotBackend, lockName = `rust-pkm-snapshots:${backend.kind}`) {
    this.backend = backend;
    this.lockName = lockName;
  }

  // One per-vault Web Lock serializes every snapshot operation across tabs and
  // the sync worker. A writable stream swaps the index file on close, which
  // invalidates a File snapshot taken before the swap; the read-modify-write in
  // record() must therefore be indivisible. Web Locks are not reentrant, so a
  // locked method must only ever call private *Unlocked helpers. Where Web
  // Locks do not exist (Node tests, Memory) the call passes straight through.
  private locked<T>(run: () => Promise<T>): Promise<T> {
    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    return locks ? (locks.request(this.lockName, run) as unknown as Promise<T>) : run();
  }

  async record(
    path: string,
    bytes: Uint8Array,
    kind: SnapshotRow["kind"],
    at: number,
    time: string,
    deleted: boolean,
  ): Promise<SnapshotRow | null> {
    return this.locked(() => this.recordUnlocked(path, bytes, kind, at, time, deleted));
  }

  /**
   * Records the bytes a save is about to replace with `next`, unless the newest
   * record stands in for them: another save of the last SESSION_MS. It does while
   * the text written since and deleted again, which is in no version, comes to
   * less than SHORT_REMOVAL over all the saves since. So one hour of writing
   * leaves some thirty versions, and at most one more for every SHORT_REMOVAL
   * bytes deleted.
   */
  async recordSave(path: string, bytes: Uint8Array, next: Uint8Array, kind: SnapshotRow["kind"], at: number, time: string): Promise<SnapshotRow | null> {
    return this.locked(async () => {
      const [last] = await this.listUnlocked(path);
      // A file with a NUL is no text, and nobody types in it.
      if (last && !bytes.includes(0) && isSave(kind) && isSave(last.kind) && !last.deleted && at >= last.at && at - last.at < SESSION_MS) {
        const kept = await this.bytesUnlocked(last).catch(() => null);
        if (kept && await this.lose(path, last, bytes, lostBetween(kept, bytes, next))) return null;
      }
      return this.recordUnlocked(path, bytes, kind, at, time, false);
    });
  }

  /** Adds `now` to what the saves since the version `last` deleted for good, and says whether the sum is still short. It is stored with the version: the next save may come from another tab, the sync worker, or after a reload. */
  private async lose(path: string, last: SnapshotRow, replaced: Uint8Array, now: number): Promise<boolean> {
    const bytes = await sha256Hex(replaced);
    // The same save again is one that did not go through.
    const before = !last.lost ? 0 : last.lost.bytes === bytes ? last.lost.before : last.lost.before + last.lost.now;
    if (before + now >= SHORT_REMOVAL) return false;
    if (now === 0) return true;
    const lines = (await this.backend.readIndex(path)).filter((line) => parse(line));
    await this.backend.writeIndex(path, lines.map((line) => parse(line)!.id === last.id ? JSON.stringify({ ...last, lost: { bytes, before, now } }) : line));
    return true;
  }

  private async recordUnlocked(
    path: string,
    bytes: Uint8Array,
    kind: SnapshotRow["kind"],
    at: number,
    time: string,
    deleted: boolean,
  ): Promise<SnapshotRow | null> {
    if (!validPath(path)) throw new Error("snapshot path must be vault-relative");
    const hash = await sha256Hex(bytes);
    const rows = await this.listUnlocked(path);
    if (rows[0]?.hash === hash && rows[0]?.deleted === deleted) return null;
    if (!(await this.backend.hasBlob(hash))) await this.backend.writeBlob(hash, bytes);
    const row: SnapshotRow = {
      id: `${hash}-${at}-${kind}-${rows.length}`,
      path,
      hash,
      at,
      time,
      kind,
      deleted,
      size: bytes.length,
    };
    const lines = (await this.backend.readIndex(path)).filter((line) => parse(line));
    lines.push(JSON.stringify(row));
    await this.backend.writeIndex(path, lines);
    return row;
  }

  /**
   * Stores `bytes` of the file at `path` before `next` (a SHA-256) takes their
   * place, and reads them back. Rejects when they are not safe here: the file
   * must not be written over then.
   */
  async keep(path: string, bytes: Uint8Array, next: string, at: number, time: string): Promise<SnapshotRow> {
    return this.locked(async () => {
      if (!validPath(path)) throw new Error("snapshot path must be vault-relative");
      const hash = await sha256Hex(bytes);
      const rows = await this.listUnlocked(path);
      const madeHere = (row: SnapshotRow) => row.next === hash;
      const parent = rows.find(madeHere) ?? (await this.rowsUnlocked()).find(madeHere);
      // An interrupted write can leave a blob of the right name with other bytes.
      const kept = await this.backend.hasBlob(hash) ? await this.backend.readBlob(hash).then(sha256Hex, () => null) : null;
      if (kept !== hash) await this.backend.writeBlob(hash, bytes);
      const kind = parent ? "edit" : "original";
      const row: SnapshotRow = {
        id: `${hash}-${at}-${kind}-${rows.length}`, path, hash, at, time, kind, deleted: false, size: bytes.length,
        next, origin: parent?.origin ?? hash,
      };
      const lines = (await this.backend.readIndex(path)).filter((line) => parse(line));
      await this.backend.writeIndex(path, [...lines, JSON.stringify(row)]);
      // Read back in a step of its own: a full disk can fail a write only when it is closed.
      const listed = (await this.listUnlocked(path)).some(({ id }) => id === row.id);
      if (!listed || (await this.bytesUnlocked(row)).length !== bytes.length) throw new Error("the snapshot could not be read back");
      return row;
    });
  }

  private async rowsUnlocked(): Promise<SnapshotRow[]> {
    const rows: SnapshotRow[] = [];
    for (const path of await this.backend.indexPaths()) rows.push(...await this.listUnlocked(path));
    return rows;
  }

  /** The earlier versions of the file at `path`, whose bytes have the hash `current` now, newest first: under this name and the names it had before. */
  async lineage(path: string, current: string): Promise<SnapshotRow[]> {
    return this.locked(async () => {
      const found = new Map<string, SnapshotRow>();
      const take = (rows: SnapshotRow[]) => { for (const row of rows) found.set(`${row.path}\n${row.id}`, row); };
      take(await this.listUnlocked(path));
      let all: SnapshotRow[] | undefined;
      const find = async (wanted: (row: SnapshotRow) => boolean) =>
        [...found.values()].find(wanted) ?? (all ??= await this.rowsUnlocked()).find(wanted);
      const names = new Set([path]);
      const seen = new Set<string>();
      for (let hash = current; !seen.has(hash);) {
        seen.add(hash);
        const row = await find(({ next }) => next === hash);
        if (!row) break;
        if (!names.has(row.path)) { names.add(row.path); take(await this.listUnlocked(row.path)); }
        // The rows between may be pruned; the original is not.
        const first = await find((other) => other.kind === "original" && other.hash === row.origin);
        if (first) take([first]);
        if (row.kind === "original") break;
        hash = row.hash;
      }
      return [...found.values()].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
    });
  }

  async list(path: string): Promise<SnapshotRow[]> {
    return this.locked(() => this.listUnlocked(path));
  }

  private async listUnlocked(path: string): Promise<SnapshotRow[]> {
    return (await this.backend.readIndex(path))
      .map(parse)
      .filter((row): row is SnapshotRow => row !== null)
      .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
  }

  async bytes(row: SnapshotRow): Promise<Uint8Array> {
    return this.locked(() => this.bytesUnlocked(row));
  }

  private async bytesUnlocked(row: SnapshotRow): Promise<Uint8Array> {
    const bytes = await this.backend.readBlob(row.hash);
    if ((await sha256Hex(bytes)) !== row.hash) throw new Error("snapshot bytes changed");
    return bytes;
  }

  async recentlyDeleted(): Promise<DeletedRow[]> {
    return this.locked(() => this.recentlyDeletedUnlocked());
  }

  private async recentlyDeletedUnlocked(): Promise<DeletedRow[]> {
    const rows: DeletedRow[] = [];
    for (const path of await this.backend.indexPaths()) {
      for (const row of await this.listUnlocked(path)) {
        if (row.deleted) {
          const { path: rowPath, kind: _kind, ...rest } = row;
          rows.push({ ...rest, path: rowPath, source: "snapshot" });
        }
      }
    }
    return rows.sort((a, b) => b.at - a.at || a.path.localeCompare(b.path));
  }

  async storageUsed(): Promise<number> {
    return this.locked(() => this.storageUsedUnlocked());
  }

  private async storageUsedUnlocked(): Promise<number> {
    // The same bytes under two rows take their room once.
    const sizes = new Map<string, number>();
    for (const path of await this.backend.indexPaths()) {
      for (const row of await this.listUnlocked(path)) sizes.set(row.hash, row.size);
    }
    return [...sizes.values()].reduce((sum, size) => sum + size, 0);
  }

  /** Lets go of older versions as `prune` of pkm-vault-fs does; the last copy
   * of a recently deleted file and what the last days left survive even above
   * the cap. Nothing in the vault is touched. */
  async prune(retention: Retention, now: number) {
    return this.locked(() => this.pruneUnlocked(retention, now));
  }

  private async pruneUnlocked(retention: Retention, now: number) {
    type Entry = { path: string; row: SnapshotRow };
    const all: Entry[] = [];
    for (const path of await this.backend.indexPaths()) {
      for (const row of (await this.listUnlocked(path)).reverse()) all.push({ path, row });
    }
    all.sort((a, b) => a.row.at - b.row.at);
    const last = new Map(all.map((entry) => [entry.path, entry] as const));
    // The last one kept of each file names the original it was made from.
    const kept = new Set(new Map(all.filter(({ row }) => row.next).map((entry) => [entry.path, entry] as const)).values());
    // Rows of one file in one day or month: the first is what the file was when that began.
    const begun = new Set<string>();
    const first = (key: string) => !begun.has(key) && !!begun.add(key);
    const thinned: Entry[] = [];
    for (const entry of all) {
      const { path, row } = entry;
      const age = now - row.at;
      if (row.kind === "original" || age <= retention.recentDays * DAY_MS) { kept.add(entry); continue; }
      if (row.deleted && age <= retention.deletedDays * DAY_MS) { kept.add(entry).add(last.get(path)!); continue; }
      const day = Math.floor(row.at / DAY_MS);
      if (age <= retention.dailyDays * DAY_MS) {
        if (first(`day ${day} ${path}`)) thinned.push(entry);
        continue;
      }
      const end = last.get(path)!.row;
      const gone = end.deleted && now - end.at > retention.dailyDays * DAY_MS;
      if (retention.monthly && !gone && first(`month ${Math.floor(day / MONTH_DAYS)} ${path}`)) thinned.push(entry);
    }
    const uses = new Map<string, number>();
    let total = 0;
    for (const { row } of new Set([...kept, ...thinned])) {
      if (!uses.has(row.hash)) total += row.size;
      uses.set(row.hash, (uses.get(row.hash) ?? 0) + 1);
    }
    for (const entry of thinned) {
      if (kept.has(entry)) continue;
      if (total <= retention.maxBytes) { kept.add(entry); continue; }
      const left = uses.get(entry.row.hash)! - 1;
      uses.set(entry.row.hash, left);
      if (left === 0) total -= entry.row.size;
    }
    const removed = all.filter((entry) => !kept.has(entry));
    const lines = new Map(removed.map((entry) => [entry.path, [] as string[]] as const));
    for (const entry of all) if (kept.has(entry)) lines.get(entry.path)?.push(JSON.stringify(entry.row));
    for (const [path, rows] of lines) await this.backend.writeIndex(path, rows);
    // Only now their bytes: a stop in between leaves some no row names, and no row without its bytes.
    for (const hash of new Set(removed.map(({ row }) => row.hash))) {
      if (!uses.get(hash)) await this.backend.removeBlob(hash).catch(() => undefined);
    }
    return { recordsRemoved: removed.length };
  }
}

/** The bytes with sorted patches in them; only what they take out matters here, the core checks and writes them. */
function withPatches(bytes: Uint8Array, patches: EditRequest["patches"]): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  let at = 0;
  for (const { startByte, endByte, replacement } of [...patches].sort((a, b) => a.startByte - b.startByte)) {
    parts.push(bytes.subarray(at, startByte), encoder.encode(replacement));
    at = endByte;
  }
  parts.push(bytes.subarray(at));
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let to = 0;
  for (const part of parts) { out.set(part, to); to += part.length; }
  return out;
}

/** Wraps a web note store so every mutating host write first snapshots the
 * exact bytes it will replace. Identical writes dedupe in the store. Of the
 * saves of someone typing, here (`typing`) or on another device (a `writer`
 * that syncs), it keeps those `recordSave` says; of every other write, a
 * restore or an agent's edit above all, each one. */
export function withSnapshots(
  store: NoteStore,
  snapshots: WebSnapshotStore,
  clock: () => { at: number; time: string } = () => ({
    at: Date.now(),
    time: new Date().toISOString(),
  }),
  writer: "app" | "sync" = "app",
): NoteStore {
  const snapshot = (path: string, bytes: Uint8Array | null, kind: SnapshotRow["kind"], deleted: boolean) => {
    if (!bytes) return Promise.resolve();
    const { at, time } = clock();
    return snapshots.record(path, bytes, kind, at, time, deleted).then(() => undefined);
  };
  const before = async (path: string) => store.readBytes(path);
  const save = async (path: string, typing: boolean, next: (bytes: Uint8Array) => Uint8Array) => {
    const bytes = await before(path);
    if (!bytes) return;
    const { at, time } = clock();
    const kind = writer === "sync" ? "sync" : "edit";
    if (typing || writer === "sync") await snapshots.recordSave(path, bytes, next(bytes), kind, at, time);
    else await snapshots.record(path, bytes, kind, at, time, false);
  };
  // Capture every original method once: if a caller later patches one, the
  // hook must never call the patched function from inside its own override.
  const original: Pick<NoteStore, "put" | "writeIf" | "remove" | "removeIf" | "renameIf" | "edit"> = {
    put: store.put.bind(store),
    writeIf: store.writeIf.bind(store),
    remove: store.remove.bind(store),
    removeIf: store.removeIf.bind(store),
    renameIf: store.renameIf.bind(store),
    edit: store.edit.bind(store),
  };
  // A browser store is a class: spreading it would lose every prototype
  // method (`files`, `readBytes`, ...). A proxy keeps the real store's
  // methods bound to it and replaces only the mutating entry points.
  const overrides: Partial<NoteStore> = {
    put: async (path, bytes) => {
      await save(path, false, () => bytes);
      return original.put(path, bytes);
    },
    writeIf: async (path, bytes, expected, kept) => {
      if (!kept) await save(path, false, () => bytes);
      return original.writeIf(path, bytes, expected);
    },
    remove: async (path) => {
      await snapshot(path, await before(path), "delete", true);
      return original.remove(path);
    },
    removeIf: async (path, expected) => {
      await snapshot(path, await before(path), "delete", true);
      return original.removeIf(path, expected);
    },
    renameIf: async (from, to, expected) => {
      await snapshot(from, await before(from), "edit", false);
      return original.renameIf(from, to, expected);
    },
    edit: async (request) => {
      await save(request.path, request.typing === true, (bytes) => withPatches(bytes, request.patches));
      return original.edit(request);
    },
  };
  if (store.withFolders) {
    // A task turned into a note changes a note's text like any edit does.
    overrides.withFolders = (run) => store.withFolders!((session) => run({
      ...session,
      commit: async (transaction) => {
        if (transaction.receipt.id.startsWith("task-")) {
          for (const { path, before: bytes } of transaction.changes) {
            if (bytes instanceof Uint8Array) await snapshot(path, bytes, "edit", false);
          }
        }
        return session.commit(transaction);
      },
    }));
  }
  // Harnesses and callers may install their own method on the store after
  // wrapping it (for example to gate an edit). Once that happens the installed
  // method wins, and the hook's override delegates through it exactly once.
  const patched = new Set<string | symbol>();
  const bound = (target: NoteStore, property: string | symbol) => {
    const value = Reflect.get(target, property, target);
    return typeof value === "function" ? value.bind(target) : value;
  };
  return new Proxy(store, {
    get(target, property) {
      if (!patched.has(property) && property in overrides) {
        return overrides[property as keyof NoteStore];
      }
      return bound(target, property);
    },
    set(target, property, value) {
      patched.add(property);
      return Reflect.set(target, property, value);
    },
    defineProperty(target, property, attributes) {
      patched.add(property);
      return Reflect.defineProperty(target, property, attributes);
    },
  });

}

export type { StoredNote };
