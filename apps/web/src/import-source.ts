// Pure, Node-testable helpers for the web import host. No DOM is touched at
// import time: picker creation and File reads live in import-host.ts. Paths
// are validated with the same rule as a ZIP name before a wasm call, so the
// planner never sees an unsafe destination path.

import { companionOwner } from "../../../packages/ui/src/companion.ts";
import type { Choices } from "../../../packages/ui/src/import-model.ts";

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

/** Larger notes are copied as they are, like the core's MAX_NOTE_BYTES. */
export const MAX_NOTE_BYTES = 10 * 1024 * 1024;
/** Text held in memory for planning, like the core's MAX_READ_BYTES. */
export const MAX_READ_BYTES = 512 * 1024 * 1024;

const READ = /\.(md|csv|canvas|base)$/i;
const SETTINGS = /^\.obsidian\/(daily-notes|templates|types|plugins\/(periodic-notes|templater-obsidian)\/data)\.json$/;

/** Whether the planner reads this file's text; every other file is only copied. */
export function isRead(path: string, size: number): boolean {
  if (size > MAX_NOTE_BYTES) return false;
  // The properties of a canvas, drawing or table are read as it is, though their note is hidden.
  if ((companionOwner(path) ?? path).split("/").some((part) => part.startsWith("."))) return SETTINGS.test(path);
  return READ.test(path);
}

/**
 * Build the length-prefixed-safe manifest and the concatenated note blob.
 * Every path is checked first; an unsafe source is a refusal, never a skip.
 * Files without bytes stay in the browser; the core plans them by name.
 */
export function buildManifest(
  source: string,
  kind: "folder" | "zip",
  destination: string,
  entries: PickEntry[],
  rawBlob?: Uint8Array,
  choices?: Choices,
): { manifest: Uint8Array; blob: Uint8Array } {
  for (const entry of entries) {
    if (!safeRelative(entry.path)) throw new Error(`Unsafe source path: ${entry.path}. Choose the folder again.`);
  }
  const blobParts: Uint8Array[] = [];
  let length = 0;
  const manifestEntries = entries.map((entry) => {
    let offset: number | null = null;
    let len: number | null = null;
    if (entry.bytes && !entry.skip) {
      offset = length;
      len = entry.bytes.length;
      length += len;
      blobParts.push(entry.bytes);
    }
    return {
      path: entry.path,
      size: entry.size,
      offset,
      len,
      ...(entry.skip ? { skip: entry.skip } : {}),
    };
  });
  const blob = rawBlob ?? new Uint8Array(length);
  if (!rawBlob) {
    let at = 0;
    for (const part of blobParts) { blob.set(part, at); at += part.length; }
  }
  const manifest = new TextEncoder().encode(JSON.stringify({
    source, kind, destination, entries: manifestEntries, ...(choices ? { choices } : {}),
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
