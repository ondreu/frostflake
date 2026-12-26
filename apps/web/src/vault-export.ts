// "Export my vault" in the browser: the same ordinary ZIP the Rust side
// writes (crates/pkm-vault-fs/src/export.rs), file by file, so a large vault
// never has to fit in memory. Where the browser can ask for a place, it is
// written there; else into the browser's own disk space, checked, and then
// downloaded. Loaded when an export starts.

import type { ExportProgress, ExportReport, ExportRequest } from "../../../packages/ui/src/vault-export-model.ts";
import type { NoteStore } from "./storage.ts";

const PART = 1024 * 1024;
const TRIES = 3;
const LARGE = 0xffffffff;
const encoder = new TextEncoder();

const TABLE = Uint32Array.from({ length: 256 }, (_, at) => {
  let value = at;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value;
});
const crcOf = (crc: number, bytes: Uint8Array) => {
  for (let at = 0; at < bytes.length; at++) crc = (crc >>> 8) ^ TABLE[(crc ^ bytes[at]) & 255];
  return crc;
};

type Entry = { name: Uint8Array; folder: boolean; size: number; crc: number; offset: number; /** Milliseconds; 0 when unknown. */ modified: number };
/** The archive as it was written, to compare the file with. */
export type ExportRecord = { entries: Entry[]; directory: number; report: ExportReport; large: number };
type Sink = (bytes: Uint8Array) => Promise<void>;
export type ExportStore = Pick<NoteStore, "list" | "readBytes" | "readFile" | "withFolders">;

/** Little-endian numbers and bytes, one after the other: [value, width] or bytes. */
function pack(...parts: ([number, 2 | 4 | 8] | Uint8Array)[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + (part instanceof Uint8Array ? part.length : part[1]), 0));
  const view = new DataView(out.buffer);
  let at = 0;
  for (const part of parts) {
    if (part instanceof Uint8Array) { out.set(part, at); at += part.length; continue; }
    const [value, width] = part;
    if (width === 2) view.setUint16(at, value, true);
    else if (width === 4) view.setUint32(at, value, true);
    else view.setBigUint64(at, BigInt(value), true);
    at += width;
  }
  return out;
}

function common(entry: Entry, zip64: boolean, large: number): Uint8Array {
  const at = new Date(Math.min(Math.max(entry.modified, Date.UTC(1980, 0, 1)), Date.UTC(2107, 11, 31)));
  const size = entry.size >= large ? LARGE : entry.size;
  return pack([zip64 ? 45 : 20, 2], [0x0800, 2], [0, 2],
    [(at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | (at.getUTCSeconds() >> 1), 2],
    [((at.getUTCFullYear() - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(), 2],
    [entry.crc, 4], [size, 4], [size, 4]);
}

/** The exact time in UTC, when the store knows it. */
const timeField = ({ modified }: Entry) => {
  const seconds = Math.floor(modified / 1000);
  return seconds > 0 && seconds < 2 ** 31 ? pack([0x5455, 2], [5, 2], Uint8Array.of(1), [seconds, 4]) : new Uint8Array();
};

function localHeader(entry: Entry, large: number): Uint8Array {
  const zip64 = entry.size >= large;
  const extra = pack(...(zip64 ? [[1, 2], [16, 2], [entry.size, 8], [entry.size, 8]] as [number, 2 | 8][] : []), timeField(entry));
  return pack([0x04034b50, 4], common(entry, zip64, large), [entry.name.length, 2], [extra.length, 2], entry.name, extra);
}

function centralHeader(entry: Entry, large: number): Uint8Array {
  const numbers = [...(entry.size >= large ? [entry.size, entry.size] : []), ...(entry.offset >= large ? [entry.offset] : [])];
  const extra = pack(...(numbers.length ? [[1, 2], [numbers.length * 8, 2], ...numbers.map((value) => [value, 8])] as [number, 2 | 8][] : []), timeField(entry));
  return pack([0x02014b50, 4], [(3 << 8) | 45, 2], common(entry, numbers.length > 0, large), [entry.name.length, 2], [extra.length, 2],
    [0, 2], [0, 2], [0, 2], [((entry.folder ? 0o040755 : 0o100644) * 65536) + (entry.folder ? 0x10 : 0), 4],
    [entry.offset >= large ? LARGE : entry.offset, 4], entry.name, extra);
}

function endOfArchive(count: number, size: number, offset: number, large: number): Uint8Array {
  const many = count >= Math.min(large, 0xffff);
  const wide = many || size >= large || offset >= large;
  const shown = many ? 0xffff : count;
  return pack(...(wide ? [[0x06064b50, 4], [44, 8], [(3 << 8) | 45, 2], [45, 2], [0, 4], [0, 4], [count, 8], [count, 8], [size, 8], [offset, 8],
    [0x07064b50, 4], [0, 4], [offset + size, 8], [1, 4]] as [number, 2 | 4 | 8][] : []),
  [0x06054b50, 4], [0, 2], [0, 2], [shown, 2], [shown, 2], [size >= large ? LARGE : size, 4], [offset >= large ? LARGE : offset, 4], [0, 2]);
}

/** Only a step of somebody's save, as the Rust side has it. */
const isTemporary = (name: string) => name.startsWith(".tmp-") || /\.(tmp|crswap)$/.test(name);
const isTrash = (path: string) => /^\.trash(-meta)?(\/|$)/.test(path);

async function listing(store: ExportStore, includeTrash: boolean) {
  const every = (await store.list()).filter((path) => includeTrash || !isTrash(path));
  const files = every.filter((path) => !isTemporary(path.slice(path.lastIndexOf("/") + 1)));
  const nodes = await store.withFolders?.((session) => session.inventory()) ?? [];
  // A folder with something in it is there because of that.
  const full = new Set(nodes.map(({ path }) => path.slice(0, Math.max(path.lastIndexOf("/"), 0))));
  const empty = nodes.filter(({ path, directory }) => directory && (includeTrash || !isTrash(path)) && !full.has(path)).map(({ path }) => `${path}/`);
  return { paths: [...files, ...empty].sort(), temporary: every.length - files.length };
}

/** Writes the archive front to back; `large` is where the 64-bit fields begin (tests lower it). */
export async function writeExport(store: ExportStore, { includeTrash, onProgress, signal }: Omit<ExportRequest, "name">, sink: Sink, large = LARGE): Promise<ExportRecord> {
  const entries: Entry[] = [];
  const written = new Set<string>();
  const progress: ExportProgress = { files: 0, totalFiles: 0, bytes: 0, totalBytes: 0, checking: false };
  let at = 0;
  let temporary = 0;
  const put = async (bytes: Uint8Array) => { signal.throwIfAborted(); await sink(bytes); at += bytes.length; };
  const read = async (path: string): Promise<Blob | null> => {
    if (store.readFile) return store.readFile(path);
    const bytes = await store.readBytes(path);
    return bytes && new Blob([bytes as BlobPart]);
  };
  /** False when the file is gone. */
  const add = async (path: string): Promise<boolean> => {
    const name = encoder.encode(path);
    if (path.endsWith("/")) {
      const entry: Entry = { name, folder: true, size: 0, crc: 0, offset: at, modified: 0 };
      await put(localHeader(entry, large));
      entries.push(entry);
      return true;
    }
    for (let attempt = 1; ; attempt += 1) {
      const file = await read(path);
      if (!file) return false;
      try {
        // A file is one state of the bytes: reading it after a change fails, and it is taken again.
        let crc = 0xffffffff;
        for (let from = 0; from < file.size; from += PART) {
          signal.throwIfAborted();
          crc = crcOf(crc, new Uint8Array(await file.slice(from, from + PART).arrayBuffer()));
        }
        const entry: Entry = { name, folder: false, size: file.size, crc: (crc ^ 0xffffffff) >>> 0, offset: at, modified: file instanceof File ? file.lastModified : 0 };
        let again = 0xffffffff;
        const before = progress.bytes;
        await put(localHeader(entry, large));
        for (let from = 0; from < file.size; from += PART) {
          const part = new Uint8Array(await file.slice(from, from + PART).arrayBuffer());
          again = crcOf(again, part);
          await put(part);
          onProgress({ ...progress, bytes: before + from + part.length });
        }
        if (again !== crc) throw new DOMException("changed", "NotReadableError");
        progress.bytes = before + file.size;
        entries.push(entry);
        return true;
      } catch (error) {
        const { name: kind } = error as DOMException;
        if (attempt >= TRIES || (kind !== "NotReadableError" && kind !== "NotFoundError")) throw error;
      }
    }
  };
  // Again until nothing is new: a file renamed meanwhile must not be missing.
  for (let round = 0; ; round += 1) {
    const found = await listing(store, includeTrash);
    temporary = found.temporary;
    const fresh = found.paths.filter((path) => !written.has(path));
    if (!fresh.length) break;
    if (round > 20) throw new Error("The vault keeps changing. Try again when nothing is being written.");
    progress.totalFiles += fresh.filter((path) => !path.endsWith("/")).length;
    // Sizes are not known before a file is read, so the files are counted instead.
    for (const path of fresh) {
      signal.throwIfAborted();
      if (await add(path)) {
        written.add(path);
        if (!path.endsWith("/")) progress.files += 1;
      } else {
        // Deleted, renamed, or about to be replaced: the next round takes what is there then.
        progress.totalFiles -= 1;
      }
      onProgress({ ...progress });
    }
  }
  const directory = at;
  for (const entry of entries) await put(centralHeader(entry, large));
  await put(endOfArchive(entries.length, at - directory, directory, large));
  return { entries, directory, large, report: { files: entries.filter((entry) => !entry.folder).length, size: at, temporary, links: 0 } };
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, at) => byte === b[at]);
const wrong = () => new Error("The file did not read back as it was written. Nothing is lost in the vault; try again, or choose another place.");

/** Reads the whole archive back and compares it with what was written. */
export async function checkExport(record: ExportRecord, file: Blob, { onProgress, signal }: Pick<ExportRequest, "onProgress" | "signal">): Promise<ExportReport> {
  const { entries, directory, large, report } = record;
  if (file.size !== report.size) throw wrong();
  const bytes = async (from: number, to: number) => new Uint8Array(await file.slice(from, to).arrayBuffer());
  const progress: ExportProgress = { files: 0, totalFiles: report.files, bytes: 0, totalBytes: entries.reduce((sum, entry) => sum + entry.size, 0), checking: true };
  let at = directory;
  let page = { from: 0, bytes: new Uint8Array() };
  for (const entry of entries) {
    const expected = centralHeader(entry, large);
    if (at + expected.length > page.from + page.bytes.length || at < page.from) page = { from: at, bytes: await bytes(at, at + PART) };
    if (!same(page.bytes.subarray(at - page.from, at - page.from + expected.length), expected)) throw wrong();
    at += expected.length;
  }
  if (!same(await bytes(at, report.size), endOfArchive(entries.length, at - directory, directory, large))) throw wrong();
  for (const entry of entries) {
    const header = localHeader(entry, large);
    const start = entry.offset + header.length;
    if (!same(await bytes(entry.offset, start), header)) throw wrong();
    let crc = 0xffffffff;
    for (let from = start; from < start + entry.size; from += PART) {
      signal.throwIfAborted();
      const part = await bytes(from, Math.min(from + PART, start + entry.size));
      crc = crcOf(crc, part);
      progress.bytes += part.length;
      onProgress({ ...progress });
    }
    if ((crc ^ 0xffffffff) >>> 0 !== entry.crc) throw wrong();
    progress.files += entry.folder ? 0 : 1;
  }
  return report;
}

type Picker = (options: object) => Promise<FileSystemFileHandle>;
/** Where a download waits; not a vault, whose folders are named `notes-…`. */
const STAGED = "frostflake-export.zip";
const LOCK = "frostflake-export";
let release: (() => void) | undefined;

/** Removes the last download's copy, unless a tab may still be handing it over. */
export async function tidyExport(): Promise<void> {
  if (!navigator.storage?.getDirectory || !navigator.locks) return;
  release?.();
  release = undefined;
  await navigator.locks.request(LOCK, { ifAvailable: true }, async (lock) => {
    if (lock) await (await navigator.storage.getDirectory()).removeEntry(STAGED).catch(() => undefined);
  }).catch(() => undefined);
}

async function toFile(handle: FileSystemFileHandle, store: ExportStore, request: ExportRequest): Promise<{ report: ExportReport; file: File }> {
  const out = await handle.createWritable();
  let record: ExportRecord;
  try {
    record = await writeExport(store, request, (bytes) => out.write(bytes as BufferSource & Uint8Array<ArrayBuffer>));
    await out.close();
  } catch (error) {
    await out.abort().catch(() => undefined);
    throw error;
  }
  const file = await handle.getFile();
  return { report: await checkExport(record, file, request), file };
}

function download(file: Blob, name: string) {
  const link = document.createElement("a");
  // Kept as long as the page: nothing says when a large download has been read.
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
}

/** Null when the user chose no place. */
export async function exportVault(store: NoteStore, request: ExportRequest): Promise<ExportReport | null> {
  const pick = (globalThis as { showSaveFilePicker?: Picker }).showSaveFilePicker;
  if (pick) {
    const asked = Date.now();
    let handle: FileSystemFileHandle;
    try {
      handle = await pick({ suggestedName: request.name, types: [{ description: "ZIP", accept: { "application/zip": [".zip"] } }] });
    } catch (error) {
      if ((error as DOMException).name === "AbortError") return null;
      throw error;
    }
    // Only the empty ZIP file the picker has just made: an empty file that was there before may be somebody's note.
    const drop = async () => {
      const { size, name, lastModified } = await handle.getFile();
      if (size === 0 && lastModified >= asked && /\.zip$/i.test(name)) await (handle as { remove?: () => Promise<void> }).remove?.();
    };
    if (await store.holds?.(handle)) {
      await drop().catch(() => undefined);
      throw new Error("Choose a place outside the vault: the export would become part of it.");
    }
    try {
      return (await toFile(handle, store, request)).report;
    } catch (error) {
      await drop().catch(() => undefined);
      throw error;
    }
  }
  await tidyExport();
  if (navigator.storage?.getDirectory && navigator.locks) {
    const free = await new Promise<boolean>((resolve) => {
      void navigator.locks.request(LOCK, { ifAvailable: true }, (lock) => {
        resolve(lock !== null);
        return lock ? new Promise<void>((done) => { release = done; }) : undefined;
      });
    });
    if (free) {
      try {
        const handle = await (await navigator.storage.getDirectory()).getFileHandle(STAGED, { create: true });
        const { report, file } = await toFile(handle, store, request);
        download(file, request.name);
        return report;
      } catch (error) {
        await tidyExport();
        // No room for a second copy, or a browser that cannot write there: below, the browser decides where it keeps the parts.
        if (!["QuotaExceededError", "TypeError"].includes((error as DOMException).name)) throw error;
      }
    }
  }
  const parts: Blob[] = [];
  const record = await writeExport(store, request, async (bytes) => { parts.push(new Blob([bytes as BlobPart])); });
  const file = new Blob(parts, { type: "application/zip" });
  const report = await checkExport(record, file, request);
  download(file, request.name);
  return report;
}
