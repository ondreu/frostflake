// Opening a folder in Chromium uses the File System Access API. The handle
// stays in the browser: nothing is copied and no path is invented. Some
// browsers have no picker; the UI says so instead of offering a dead choice.

import type { NoteStore } from "./storage";
import type { Core } from "./core";
import { isBrowserSwapFile } from "./note-open.ts";

type FolderAnswer = { handle: FileSystemDirectoryHandle; edit: boolean };
export type PickedDirectory = { id: string; name: string; handle: FileSystemDirectoryHandle };

const opened = new Map<string, PickedDirectory>();
let next = 1;

/** Chromium and other browsers implementing the File System Access API. */
export function directoryPickerSupported(): boolean {
  return typeof globalThis !== "undefined"
    && typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === "function";
}

/** The clear message for browsers without a folder picker. */
export function directoryUnavailableMessage(): string {
  return "This browser cannot open a folder of notes. Use Chrome or Edge to open a folder, or create a vault in this browser's storage.";
}

/** Asks the browser for a directory; cancellation returns null. */
export async function pickDirectory(): Promise<PickedDirectory | null> {
  const picker = (globalThis as {
    showDirectoryPicker?: (options?: { mode?: "read" | "readwrite" }) => Promise<FileSystemDirectoryHandle>;
  }).showDirectoryPicker;
  if (!picker) return null;
  const handle = await picker({ mode: "read" });
  const id = `dir-${next++}`;
  const entry: PickedDirectory = { id, name: handle.name, handle };
  opened.set(id, entry);
  await rememberDirectory(entry);
  return entry;
}

// Browser handles are structured-cloneable, so a chosen folder survives a
// reload without copying notes. Storage failures never block reading.
const DIRECTORY_DB = "frostflake-directories";
const DIRECTORY_STORE = "handles";

function directoryDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DIRECTORY_DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(DIRECTORY_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Keeps the picked handle for the next page load, never the notes themselves. */
export async function rememberDirectory(entry: PickedDirectory): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await directoryDb();
    await new Promise<void>((resolve, reject) => {
      const request = db.transaction(DIRECTORY_STORE, "readwrite").objectStore(DIRECTORY_STORE)
        .put(entry.handle, entry.id);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
    db.close();
  } catch {
    // A browser that refuses handle storage still works in this page.
  }
}

/** Reopens a handle saved earlier, or null when the user must pick again. */
export async function restoreDirectory(id: string): Promise<PickedDirectory | null> {
  const known = opened.get(id);
  if (known) return known;
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await directoryDb();
    const handle = await new Promise<FileSystemDirectoryHandle | undefined>((resolve, reject) => {
      const request = db.transaction(DIRECTORY_STORE, "readonly").objectStore(DIRECTORY_STORE).get(id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db.close();
    if (!handle) return null;
    // A handle whose permission was revoked cannot read the folder: ask for
    // a fresh pick instead of showing a vault full of failing notes.
    if (!(await directoryCanRead(handle))) return null;
    const entry: PickedDirectory = { id, name: handle.name, handle };
    opened.set(id, entry);
    return entry;
  } catch {
    return null;
  }
}

/** Drops the remembered handle; the folder's own files are never touched. */
export async function forgetDirectory(id: string): Promise<void> {
  opened.delete(id);
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await directoryDb();
    await new Promise<void>((resolve, reject) => {
      const request = db.transaction(DIRECTORY_STORE, "readwrite").objectStore(DIRECTORY_STORE).delete(id);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
    db.close();
  } catch {
    // Nothing was stored; the folder is still only a handle in this page.
  }
}

/** A directory picked earlier in this page, or null after a reload. */
export function directoryById(id: string): PickedDirectory | null {
  return opened.get(id) ?? null;
}

type PermissionHandle = FileSystemDirectoryHandle & {
  queryPermission?: (options: { mode: "read" | "readwrite" }) => Promise<PermissionState>;
  requestPermission?: (options: { mode: "read" | "readwrite" }) => Promise<PermissionState>;
};

async function permissionOf(handle: FileSystemDirectoryHandle, mode: "read" | "readwrite"): Promise<PermissionState | null> {
  const query = (handle as PermissionHandle).queryPermission;
  if (typeof query !== "function") return null;
  try { return await query.call(handle, { mode }); } catch { return "denied"; }
}

/** A revoked read handle needs a fresh pick; a prompt still permits reads. */
export async function directoryCanRead(handle: FileSystemDirectoryHandle): Promise<boolean> {
  return (await permissionOf(handle, "read")) !== "denied";
}

/** Writes need an actual browser grant, not a URL flag or an old read grant. */
export async function directoryCanWrite(handle: FileSystemDirectoryHandle): Promise<boolean> {
  return (await permissionOf(handle, "readwrite")) === "granted";
}

/**
 * The explicit confirmation step: ask the browser for readwrite before the
 * page reopens the folder in edit mode. The folder is never written before
 * this call returns granted.
 */
export async function confirmDirectoryEditing(handle: FileSystemDirectoryHandle): Promise<boolean> {
  const request = (handle as PermissionHandle).requestPermission;
  if (typeof request !== "function") return false;
  try { return await request.call(handle, { mode: "readwrite" }) === "granted"; }
  catch { return false; }
}

/**
 * Whether the person said this folder's notes may be changed; null when they
 * were never asked. Kept with the folder's own handle, as two folders can have
 * one name.
 */
export async function folderAnswer(handle: FileSystemDirectoryHandle): Promise<boolean | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await directoryDb();
    const kept = await new Promise<FolderAnswer[] | undefined>((resolve, reject) => {
      const request = db.transaction(DIRECTORY_STORE, "readonly").objectStore(DIRECTORY_STORE).get(`answers:${handle.name}`);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db.close();
    for (const answer of kept ?? []) if (await answer.handle.isSameEntry(handle)) return answer.edit;
  } catch { /* asked again */ }
  return null;
}

/** Keeps the answer, so the question comes once for each folder. */
export async function keepFolderAnswer(handle: FileSystemDirectoryHandle, edit: boolean): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const key = `answers:${handle.name}`;
  try {
    const db = await directoryDb();
    const read = await new Promise<FolderAnswer[] | undefined>((resolve, reject) => {
      const request = db.transaction(DIRECTORY_STORE, "readonly").objectStore(DIRECTORY_STORE).get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const others: FolderAnswer[] = [];
    for (const answer of read ?? []) if (!await answer.handle.isSameEntry(handle)) others.push(answer);
    await new Promise<void>((resolve, reject) => {
      const request = db.transaction(DIRECTORY_STORE, "readwrite").objectStore(DIRECTORY_STORE).put([...others, { handle, edit }], key);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
    db.close();
  } catch { /* asked again next time */ }
}

/** Names read from the picked handle, bounded so a large folder stays quick. */
export async function directoryFileNames(handle: FileSystemDirectoryHandle, limit = 100): Promise<string[]> {
  const names: string[] = [];
  for await (const [name, kind] of handle.entries()) {
    if (kind.kind === "file" && !isBrowserSwapFile(name)) names.push(name);
    if (names.length >= limit) break;
  }
  return names.sort();
}

/** A read-only view of a store: every write is refused before it reaches disk. */
export function readOnlyStore(store: NoteStore): NoteStore {
  const refuse = async (): Promise<never> => {
    const error = new Error("This folder is read-only. Confirm editing to write to it.") as Error & {
      kind: string; code: string;
    };
    error.kind = "failed";
    error.code = "read_only";
    throw error;
  };
  return {
    kind: store.kind,
    name: store.name,
    list: () => store.list(),
    read: (path) => store.read(path),
    files: () => store.files(),
    readBytes: (path) => store.readBytes(path),
    readFile: store.readFile && ((path) => store.readFile!(path)),
    holds: store.holds && ((file) => store.holds!(file)),
    put: refuse,
    remove: refuse,
    renameIf: refuse,
    writeIf: refuse,
    removeIf: refuse,
    edit: refuse,
  };
}

/** Opens a picked directory through the same byte-exact store as OPFS. */
export async function directoryStore(entry: PickedDirectory, core: Core): Promise<NoteStore> {
  // Loaded only when a folder is actually opened: the pure picker/read-only
  // rules stay importable by `node --test` without the browser bundle.
  const { OpfsStore } = await import("./storage");
  return new OpfsStore(entry.handle, core, entry.name);
}