// Reading a batch of changed files for the search index. The files live in the
// server worker, so each read is one message round trip; a pull can produce
// thousands, and reading them one by one makes the index wait on every note.

import type { IndexFile } from "./core.ts";
import type { NoteStore } from "./storage.ts";

export type IndexBatchEntry = [path: string, kind: "write" | "remove"];

/** Reads the written notes in one batch, concurrently. A file that is no note, or not UTF-8, is found by its name. */
export async function readIndexFiles(store: Pick<NoteStore, "read">, batch: IndexBatchEntry[]): Promise<IndexFile[]> {
  const files = await Promise.all(batch.map(async ([path, kind]): Promise<IndexFile | null> => {
    if (kind !== "write") return null;
    if (!/\.md$/i.test(path)) return { path, source: null, modified: null };
    const note = await store.read(path).catch(() => null);
    if (!note) return null;
    try {
      return { path, source: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(note.bytes), modified: null };
    } catch {
      return { path, source: null, modified: null };
    }
  }));
  return files.filter((file): file is IndexFile => file !== null);
}
