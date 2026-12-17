// Pure, Node-testable helpers for the web import host. No DOM is touched at
// import time: picker creation and File reads live in import-host.ts. Paths
// are validated with the same rule as a ZIP name before a wasm call, so the
// planner never sees an unsafe destination path.

export type PickEntry = { path: string; size: number; bytes?: Uint8Array; skip?: string };

/** `webkitRelativePath` includes the picked root; strip exactly that one segment. */
export function stripRootPath(relative: string, name: string): string {
  const clean = relative.replace(/\\/g, "/");
  const slash = clean.indexOf("/");
  const path = slash < 0 ? name.replace(/\\/g, "/") : clean.slice(slash + 1);
  return path.replace(/^\.\//, "");
}

/** No absolute path, backslash, NUL, empty, `.` or `..` segment. */
export function safeRelative(path: string): boolean {
  return Boolean(path)
    && !path.startsWith("/")
    && !path.includes("\\")
    && !path.includes("\0")
    && path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

const NOTE = /\.(md|csv)$/i;

/**
 * Build the length-prefixed-safe manifest and the concatenated note blob.
 * Every path is checked first; an unsafe source is a refusal, never a skip.
 * Attachment bytes stay in the browser and are not copied into wasm.
 */
export function buildManifest(
  source: string,
  kind: "folder" | "zip",
  destination: string,
  entries: PickEntry[],
  rawBlob?: Uint8Array,
): { manifest: Uint8Array; blob: Uint8Array } {
  for (const entry of entries) {
    if (!safeRelative(entry.path)) throw new Error(`Unsafe source path: ${entry.path}. Choose the folder again.`);
  }
  const blobParts: Uint8Array[] = [];
  const manifestEntries = entries.map((entry) => {
    const isNote = NOTE.test(entry.path);
    let offset: number | null = null;
    let len: number | null = null;
    if (isNote && entry.bytes && !entry.skip) {
      offset = blobParts.reduce((sum, part) => sum + part.length, 0);
      len = entry.bytes.length;
      blobParts.push(entry.bytes);
    }
    return {
      path: entry.path,
      size: entry.bytes?.length ?? entry.size,
      offset,
      len,
      ...(entry.skip ? { skip: entry.skip } : {}),
    };
  });
  const length = blobParts.reduce((sum, part) => sum + part.length, 0);
  const blob = rawBlob ?? new Uint8Array(length);
  if (!rawBlob) {
    let at = 0;
    for (const part of blobParts) { blob.set(part, at); at += part.length; }
  }
  const manifest = new TextEncoder().encode(JSON.stringify({
    source, kind, destination, entries: manifestEntries,
  }));
  return { manifest, blob };
}

/** Normalise a destination name and refuse an existing vault name. */
export function normalizeDestination(raw: string, taken: readonly string[]): string | null {
  const value = raw.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!value || value === "." || value === ".." || value.split("/").includes("..")) return null;
  if (taken.includes(value)) return null;
  return value;
}

export function chooseStoreKind(opfsUnavailable: string | null): "opfs" | "indexeddb" {
  return opfsUnavailable ? "indexeddb" : "opfs";
}

/** The wasm result is `[u32 LE json_len][JSON][bytes]`. */
export function unpackResult(result: Uint8Array): { json: unknown; bytes: Uint8Array } {
  if (result.length < 4) throw new Error("The import module returned no result.");
  const len = new DataView(result.buffer, result.byteOffset, 4).getUint32(0, true);
  if (len > result.length - 4) throw new Error("The import module returned a damaged result.");
  return {
    json: JSON.parse(new TextDecoder().decode(result.subarray(4, 4 + len))),
    bytes: result.subarray(4 + len),
  };
}
