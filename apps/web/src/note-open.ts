// Pure helpers for browser note opening. Kept in their own module so they can
// be tested directly by `node --test` without loading the bundled host.

import { t } from "../../../packages/ui/src/i18n.ts";

/** The plain sentence for a path that is really gone from the store. */
export const MISSING_NOTE_MESSAGE = "This note was moved or deleted. Refresh the file list.";
/** The plain sentence for a browser storage failure on a file that is still there. */
export const HOST_UNAVAILABLE_MESSAGE = "A browser file is temporarily unavailable. Refresh the file list and try again.";

/**
 * One row for a base view, from exact stored bytes. A file that is not a note
 * contributes its facts only: it must never be read through the note revision
 * path (which requires UTF-8) or decoded, or a single binary attachment would
 * break every view of the vault.
 */
export function baseViewRow(path: string, bytes: Uint8Array): {
  path: string; size: number; mtime_ms: number | null; ctime_ms: number | null; text: string;
} | null {
  const row = { path, size: bytes.length, mtime_ms: null, ctime_ms: null, text: "" };
  if (!/\.md$/i.test(path)) return row;
  try {
    // A note with invalid UTF-8 is not a note, as on the desktop host.
    return { ...row, text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) };
  } catch {
    return null;
  }
}

/**
 * A failed read says "missing" only when the path is really gone. A stale OPFS
 * handle or a concurrent write can fail on a note that still exists; that is
 * a browser failure, not a deleted note.
 */
/** Names a browser failure without ever printing a note path or its bytes. */
const SAFE_ERROR_NAMES = new Set([
  "NotReadableError", "NoModificationAllowedError", "InvalidStateError", "AbortError",
  "QuotaExceededError", "TypeMismatchError", "NotFoundError", "DataCloneError",
  "UnknownError", "ConstraintError", "VersionError", "ReadOnlyError",
  "TransactionInactiveError", "InvalidAccessError",
]);

/** The real DOMException name plus the call site — nothing else. */
export function browserFailureDetail(error: unknown, site: string): { name: string; site: string } {
  const raw = (error && typeof error === "object" ? (error as { name?: unknown }).name : undefined);
  const name = typeof raw === "string" && SAFE_ERROR_NAMES.has(raw) ? raw : "Error";
  return { name, site };
}

/** Session time as a short, copyable label: seconds up to a minute, then minutes. */
export function elapsedLabel(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  const rest = `${minutes}m ${seconds}s`;
  return hours ? `${hours}h ${rest}` : rest;
}

export function formatBrowserDetail(error: unknown, site: string, elapsedMs?: number): string {
  const detail = browserFailureDetail(error, site);
  return `${detail.name} at ${detail.site}${elapsedMs === undefined ? "" : ` · ${elapsedLabel(elapsedMs)}`}`;
}

/** Names that mean the browser invalidated a cached handle, not a missing file. */
export function isStaleHandleError(error: unknown): boolean {
  const name = error && typeof error === "object" ? (error as { name?: unknown }).name : undefined;
  // NotFoundError is the normal answer for an absent path. Treating it as a
  // stale handle re-acquires the root mid-plan and changes the store under a
  // drag or a move. NotReadableError is a busy writable, not an invalid handle.
  return typeof name === "string" && name === "InvalidStateError";
}

export function noteReadFailure(
  path: string,
  exists: boolean,
  error: unknown,
  site?: string,
  verified = true,
  elapsedMs?: number,
): { code: string; message: string; detail?: string } {
  // When the store could not be checked, "missing" is a guess. Keep the
  // unavailable state instead of telling the user their note was deleted.
  const unavailable = exists || !verified;
  const plain = unavailable
    ? t("host.browserFileUnavailable", HOST_UNAVAILABLE_MESSAGE)
    : t("note.missingPlain", MISSING_NOTE_MESSAGE);
  if (!unavailable) return { code: "note_missing", message: plain };
  // The name and call site travel as a separate, safe detail field. The
  // visible sentence stays stable and never prints a browser error name.
  return site
    ? { code: "host_unavailable", message: plain, detail: formatBrowserDetail(error, site, elapsedMs) }
    : { code: "host_unavailable", message: plain };
}

/** A failure the core or host already put into words keeps its own code. */
export function isShapedHostError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const shaped = error as { kind?: unknown; code?: unknown; error?: unknown };
  return typeof shaped.kind === "string" || typeof shaped.code === "string" || typeof shaped.error === "string";
}

/** A stable, recoverable failure for a note file that is no longer stored. */
export function missingFile(path: string): Error & { kind: string; code: string } {
  const error = new Error(`The note ${path} is not in this vault.`) as Error & { kind: string; code: string };
  error.name = "NotFoundError";
  error.kind = "failed";
  error.code = "not_found";
  return error;
}

export function isMissingFile(error: unknown): boolean {
  return (typeof DOMException !== "undefined" && error instanceof DOMException && error.name === "NotFoundError")
    || (error instanceof Error && "code" in error && (error as { code?: string }).code === "not_found");
}

/** Reads a stored file, reporting a missing one in the app's own words. */
export async function readFileOrMissing(read: () => Promise<File>, path: string): Promise<File> {
  try {
    return await read();
  } catch (error) {
    if (isMissingFile(error)) throw missingFile(path);
    throw error;
  }
}

/**
 * Describes a host error without printing raw browser storage text. A bare
 * DOMException message names an internal resource and is not actionable; a
 * shaped failure keeps its own sentence.
 */
export function describeHostError(error: unknown, _site?: string): string {
  if (typeof DOMException !== "undefined" && error instanceof DOMException) {
    // The browser's own sentence names an internal resource; the user needs
    // a next step, not the browser's wording. A quota refusal keeps its own
    // name: the save path reports that name as the refusal to the user.
    const plain = t("host.browserFileUnavailable", HOST_UNAVAILABLE_MESSAGE);
    // Quota and abort refusals keep their own name in front of the plain
    // sentence; other names go only to the safe detail, never to status text.
    return error.name === "QuotaExceededError" || error.name === "AbortError"
      ? `${error.name}. ${plain}` : plain;
  }
  if (error instanceof Error) {
    const shaped = error as { code?: string; message?: string };
    if (typeof shaped.code === "string" && typeof shaped.message === "string") return shaped.message;
    return `${error.name}: ${error.message}`;
  }
  if (typeof error === "string") return error;
  // The shared core refuses with a plain `{ message }`: that sentence is ours and says what is wrong.
  const said = (error as { message?: unknown } | null)?.message;
  return typeof said === "string" && said ? said : "Something went wrong. Try again.";
}

export type RecoveryNotice = { key: string; defaultText: string };

/**
 * A vault opened through storage fallback looks empty when its own store
 * still holds notes. Only that case earns a notice: same-store emptiness is
 * an empty vault, and a store with no files has nothing to recover.
 */
export function emptyStoreRecoveryMessage(
  requested: "opfs" | "indexeddb",
  opened: "opfs" | "indexeddb" | "memory",
  storedFiles: number,
): RecoveryNotice | null {
  if (requested === opened || storedFiles <= 0) return null;
  return {
    key: "vault.storageRecovery",
    defaultText: "This notebook looks empty, but its notes were not deleted: they are still in {kind} storage. Reopen it where that storage is available.",
  };
}

/**
 * Counts entries in an existing OPFS store by name without creating it.
 * Used only to distinguish a fallback-opened empty store from a vault whose
 * own OPFS store still holds notes; a missing directory stays missing.
 */
/**
 * Chromium stages every `createWritable` into a `<name>.crswap` file beside
 * its target and renames it over the target on close. While the write is open
 * the swap file shows up in `entries()` and reading it throws
 * NotReadableError. It is never a vault file: no listing, count, walk or
 * folder operation may include it (it would fail the whole listing during any
 * autosave, or be moved or backed up as if it were a note).
 */
export function isBrowserSwapFile(name: string): boolean {
  return name.endsWith(".crswap");
}

export async function opfsFileCount(name: string): Promise<number> {
  try {
    const origin = await navigator.storage.getDirectory();
    const directory = await origin.getDirectoryHandle(name);
    let count = 0;
    for await (const [entry] of directory.entries()) if (!isBrowserSwapFile(entry)) count += 1;
    return count;
  } catch {
    return 0;
  }
}

/** Runs `one` for each item, at most `width` at a time. */
export async function eachAtOnce<T>(items: readonly T[], width: number, one: (item: T, index: number) => Promise<void>): Promise<void> {
  let at = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (at < items.length) {
      const index = at++;
      await one(items[index], index);
    }
  }));
}

/** For long work on the page's thread: await it at each step, and the page draws and takes keys every 30 ms. */
export function breather(clock: () => number = () => performance.now()): () => Promise<void> | undefined {
  let since = clock();
  return () => clock() - since < 30 ? undefined
    : new Promise((resolve) => setTimeout(() => { since = clock(); resolve(); }));
}

/** Asked one by one, 10,000 files take the browser some 4 s; this many at a time, under 1 s. */
export const FILES_AT_ONCE = 32;

/** Files still present in a store tree; entries that vanish are skipped. */
export async function visibleFiles(root: FileSystemDirectoryHandle): Promise<{ path: string; file: File }[]> {
  const listed: { path: string; handle: FileSystemFileHandle }[] = [];
  const walk = async (directory: FileSystemDirectoryHandle, prefix: string) => {
    for await (const [name, handle] of directory.entries()) {
      if (handle.kind === "directory") {
        await walk(handle as FileSystemDirectoryHandle, `${prefix}${name}/`);
      } else if (!isBrowserSwapFile(name)) {
        listed.push({ path: `${prefix}${name}`, handle: handle as FileSystemFileHandle });
      }
    }
  };
  await walk(root, "");
  const found: { path: string; file: File }[] = [];
  await eachAtOnce(listed, FILES_AT_ONCE, async ({ path, handle }) => {
    try {
      found.push({ path, file: await handle.getFile() });
    } catch (error) {
      // Gone between listing and reading: skip it, keep the rest of the vault.
      if (!isMissingFile(error)) throw error;
    }
  });
  return found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * The vault's file paths without reading any file: a listing must not fail
 * because one file is being written at that moment (its handle is still
 * there, the bytes are just busy).
 */
export async function visiblePaths(root: FileSystemDirectoryHandle): Promise<string[]> {
  const found: string[] = [];
  // Folders are listed side by side: one after another, thousands of notes wait
  // for each other whenever something else reads the vault.
  const walk = async (directory: FileSystemDirectoryHandle, prefix: string) => {
    const inside: Promise<void>[] = [];
    for await (const [name, handle] of directory.entries()) {
      if (handle.kind === "directory") inside.push(walk(handle as FileSystemDirectoryHandle, `${prefix}${name}/`));
      else if (!isBrowserSwapFile(name)) found.push(`${prefix}${name}`);
    }
    await Promise.all(inside);
  };
  await walk(root, "");
  return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
