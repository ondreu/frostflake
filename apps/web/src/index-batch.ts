// Reading a batch of changed notes for the search index. The notes live in the
// server worker, so each read is one message round trip; a pull can produce
// thousands, and reading them one by one makes the index wait on every note.

import type { NoteStore } from "./storage.ts";
import type { IndexNote } from "./search-worker.ts";

export type IndexBatchEntry = [path: string, kind: "write" | "remove"];

/** Reads the written notes in one batch, concurrently, and skips non-UTF-8. */
export async function readIndexNotes(
  store: Pick<NoteStore, "read">,
  batch: IndexBatchEntry[],
): Promise<IndexNote[]> {
  const notes = await Promise.all(batch.map(async ([path, kind]) => {
    if (kind !== "write") return null;
    const note = await store.read(path).catch(() => null);
    if (!note) return null;
    try {
      const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(note.bytes);
      return { path, source, revision: note.revision };
    } catch {
      // Not UTF-8: native search skips it too.
      return null;
    }
  }));
  return notes.filter((note): note is IndexNote => note !== null);
}
