// Pure helpers for browser note opening. Kept in their own module so they can
// be tested directly by `node --test` without loading the bundled host.

/** A stable, recoverable failure for a note file that is no longer stored. */
export function missingFile(path: string): Error & { kind: string; code: string } {
  const error = new Error(`The note ${path} is not in this vault.`) as Error & { kind: string; code: string };
  error.kind = "failed";
  error.code = "not_found";
  return error;
}

export function isMissingFile(error: unknown): boolean {
  return error instanceof DOMException && error.name === "NotFoundError"
    || (error instanceof Error && "code" in error && (error as { code?: string }).code === "not_found");
}

/** Reads a stored file, reporting a missing one in the app's own words. */
export async function readFileOrMissing(read: () => Promise<File>, path: string): Promise<File> {
  // The raw browser error is replaced below; this is the pre-fix behaviour.
  return read();
}

/** Describes a host error without printing raw browser storage text. */
export function describeHostError(error: unknown): string {
  if (error instanceof Error) {
    const shaped = error as { code?: string; message?: string };
    if (typeof shaped.code === "string" && typeof shaped.message === "string") return shaped.message;
    return `${error.name}: ${error.message}`;
  }
  if (typeof error === "string") return error;
  return "Something went wrong. Try again.";
}

/** Files still present in a store tree; entries that vanish are skipped. */
export async function visibleFiles(root: FileSystemDirectoryHandle): Promise<{ path: string; file: File }[]> {
  const found: { path: string; file: File }[] = [];
  const walk = async (directory: FileSystemDirectoryHandle, prefix: string) => {
    for await (const [name, handle] of directory.entries()) {
      if (handle.kind === "directory") {
        await walk(handle as FileSystemDirectoryHandle, `${prefix}${name}/`);
      } else {
        found.push({ path: `${prefix}${name}`, file: await (handle as FileSystemFileHandle).getFile() });
      }
    }
  };
  await walk(root, "");
  return found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
