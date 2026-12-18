// Pure helpers for browser note opening. Kept in their own module so they can
// be tested directly by `node --test` without loading the bundled host.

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
export function describeHostError(error: unknown): string {
  if (typeof DOMException !== "undefined" && error instanceof DOMException) {
    return `${error.name}: the requested browser resource is unavailable.`;
  }
  if (error instanceof Error) {
    const shaped = error as { code?: string; message?: string };
    if (typeof shaped.code === "string" && typeof shaped.message === "string") return shaped.message;
    return `${error.name}: ${error.message}`;
  }
  if (typeof error === "string") return error;
  return "Something went wrong. Try again.";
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
export async function opfsFileCount(name: string): Promise<number> {
  try {
    const origin = await navigator.storage.getDirectory();
    const directory = await origin.getDirectoryHandle(name);
    let count = 0;
    for await (const entry of directory.entries()) count += 1;
    return count;
  } catch {
    return 0;
  }
}

/** Files still present in a store tree; entries that vanish are skipped. */
export async function visibleFiles(root: FileSystemDirectoryHandle): Promise<{ path: string; file: File }[]> {
  const found: { path: string; file: File }[] = [];
  const walk = async (directory: FileSystemDirectoryHandle, prefix: string) => {
    for await (const [name, handle] of directory.entries()) {
      if (handle.kind === "directory") {
        await walk(handle as FileSystemDirectoryHandle, `${prefix}${name}/`);
      } else {
        try {
          found.push({ path: `${prefix}${name}`, file: await (handle as FileSystemFileHandle).getFile() });
        } catch (error) {
          // Gone between listing and reading: skip it, keep the rest of the vault.
          if (!isMissingFile(error)) throw error;
        }
      }
    }
  };
  await walk(root, "");
  return found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
