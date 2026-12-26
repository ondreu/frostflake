// Web daily backup: the same stored-method ZIP and manifest as the Rust
// host, built in TypeScript on top of the browser's own NoteStore. No WASM
// changes: this module is loaded by the web host only.

import { sha256, type NoteStore } from "./storage.ts";
import { downloadName, type BackupReportRow } from "../../../packages/ui/src/safety-backup-model.ts";

export const MANIFEST_NAME = "frostflake-manifest.json";
export const BACKUP_PREFIX = "frostflake-backup-";
const UTF8 = new TextEncoder();

type Entry = { path: string; size: number; sha256: string };
export type WebManifest = {
  schema: number;
  created_at: string;
  entries: Entry[];
  total_bytes: number;
};
export type WebBackup = {
  name: string;
  bytes: Uint8Array;
  manifest: WebManifest;
  report: BackupReportRow;
};

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function u16(out: number[], value: number): void {
  out.push(value & 255, (value >>> 8) & 255);
}

function u32(out: number[], value: number): void {
  out.push(value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255);
}

function excluded(path: string, includeTrash: boolean): boolean {
  if (path === MANIFEST_NAME || path.startsWith(".git/") || path.startsWith(".trash/") && !includeTrash) return true;
  return ["target/", "node_modules/", "dist/", "build/", ".cache/"].some((part) => path.startsWith(part))
    || path.split("/").some((part) => part.startsWith(".tmp-") || part.endsWith(".tmp"));
}

/** Builds and fully verifies one backup from the browser's own vault store. */
export async function buildBackup(
  store: NoteStore,
  options: { includeTrash: boolean },
  now: Date = new Date(),
): Promise<WebBackup> {
  const files = (await store.files()).filter((file) => !excluded(file.path, options.includeTrash));
  const sources: { path: string; bytes: Uint8Array; hash: string; crc: number }[] = [];
  for (const file of files) {
    const bytes = await store.readBytes(file.path);
    if (!bytes) continue;
    sources.push({ path: file.path, bytes, hash: await sha256(bytes), crc: crc32(bytes) });
  }
  sources.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const manifest: WebManifest = {
    schema: 1,
    created_at: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    entries: sources.map((source) => ({ path: source.path, size: source.bytes.length, sha256: source.hash })),
    total_bytes: sources.reduce((sum, source) => sum + source.bytes.length, 0),
  };
  const manifestBytes = UTF8.encode(JSON.stringify(manifest));
  const dosTime = ((now.getUTCHours() & 31) << 11) | ((now.getUTCMinutes() & 63) << 5) | (now.getUTCSeconds() >> 1);
  const dosDate = ((Math.max(now.getUTCFullYear(), 1980) - 1980) << 9) | ((now.getUTCMonth() + 1) << 5) | now.getUTCDate();
  // Each file's bytes are taken as they are: one by one as numbers, a picture was too much for the call.
  const parts: Uint8Array[] = [];
  let length = 0;
  const put = (bytes: Uint8Array) => { parts.push(bytes); length += bytes.length; };
  const central: { name: Uint8Array; crc: number; size: number; offset: number }[] = [];
  const add = (name: string, bytes: Uint8Array, crc: number) => {
    const nameBytes = UTF8.encode(name);
    const offset = length;
    const out: number[] = [];
    u32(out, 0x04034b50); u16(out, 20); u16(out, 0x0800); u16(out, 0);
    u16(out, dosTime); u16(out, dosDate);
    u32(out, crc); u32(out, bytes.length); u32(out, bytes.length);
    u16(out, nameBytes.length); u16(out, 0);
    out.push(...nameBytes);
    put(Uint8Array.from(out));
    put(bytes);
    central.push({ name: nameBytes, crc, size: bytes.length, offset });
  };
  add(MANIFEST_NAME, manifestBytes, crc32(manifestBytes));
  for (const source of sources) add(source.path, source.bytes, source.crc);
  const directoryOffset = length;
  for (const entry of central) {
    const out: number[] = [];
    u32(out, 0x02014b50); u16(out, 20); u16(out, 20); u16(out, 0x0800); u16(out, 0);
    u16(out, dosTime); u16(out, dosDate);
    u32(out, entry.crc); u32(out, entry.size); u32(out, entry.size);
    u16(out, entry.name.length); u16(out, 0); u16(out, 0); u16(out, 0); u16(out, 0);
    u32(out, 0); u32(out, entry.offset);
    out.push(...entry.name);
    put(Uint8Array.from(out));
  }
  const directorySize = length - directoryOffset;
  const out: number[] = [];
  u32(out, 0x06054b50); u16(out, 0); u16(out, 0);
  u16(out, central.length); u16(out, central.length);
  u32(out, directorySize); u32(out, directoryOffset); u16(out, 0);
  put(Uint8Array.from(out));
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const part of parts) { bytes.set(part, at); at += part.length; }
  if (!await verifyBackupZip(bytes, manifest)) throw new Error("backup verification failed");
  const name = downloadName(now);
  return {
    name, bytes, manifest,
    report: { name, size: bytes.length, entries: sources.length, verified: true, pruned: [] },
  };
}

type ReadEntry = { name: string; data: Uint8Array; size: number };

/** Reads the central directory and refuses damaged data. */
export function readBackupZip(bytes: Uint8Array): ReadEntry[] {
  let eocd = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65_557); at--) {
    if (bytes[at] === 0x50 && bytes[at + 1] === 0x4b && bytes[at + 2] === 0x05 && bytes[at + 3] === 0x06) { eocd = at; break; }
  }
  if (eocd < 0) throw new Error("not a ZIP archive");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(eocd + 10, true);
  const directory = view.getUint32(eocd + 16, true);
  const entries: ReadEntry[] = [];
  let at = directory;
  for (let index = 0; index < count; index++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error("damaged ZIP directory");
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extra = view.getUint16(at + 30, true);
    const comment = view.getUint16(at + 32, true);
    const crc = view.getUint32(at + 16, true);
    const local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if (view.getUint32(local, true) !== 0x04034b50) throw new Error("damaged ZIP entry");
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    if (data.length !== size || crc32(data) !== crc) throw new Error("damaged ZIP entry");
    entries.push({ name, data, size });
    at += 46 + nameLength + extra + comment;
  }
  return entries;
}

/** The same check the Rust host applies before a backup is accepted. */
export async function verifyBackupZip(bytes: Uint8Array, manifest: WebManifest): Promise<boolean> {
  try {
    const entries = readBackupZip(bytes);
    if (entries.length !== manifest.entries.length + 1) return false;
    const row = entries.find((entry) => entry.name === MANIFEST_NAME);
    if (!row || JSON.parse(new TextDecoder().decode(row.data)).schema !== manifest.schema) return false;
    for (const entry of manifest.entries) {
      const found = entries.find((candidate) => candidate.name === entry.path);
      if (!found || found.size !== entry.size || await sha256(found.data) !== entry.sha256) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** A browser can only offer a download; it cannot choose an outside folder. */
export function downloadBackup(bytes: Uint8Array, name: string): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/zip" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
