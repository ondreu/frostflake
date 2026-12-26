import { sha256, type NoteStore } from "./storage.ts";

export const DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024;

/** Lists a vault's files with the SHA-256 of their bytes, reading only those that changed. */
export function revisions(vault: Pick<NoteStore, "files" | "readBytes" | "readFile">, maxFileBytes: number | null) {
  let reads = 0;
  let oversized: string[] = [];
  const times = new Map<string, number | null>();
  // Revisions by path, reused while a file's size and modification time
  // stay the same, so a round reads only files that changed. Every write
  // replaces the file, which updates its modification time (milliseconds);
  // a file modified in the last few milliseconds before the listing is not
  // cached, since a second write in the same millisecond could keep both.
  const known = new Map<string, { size: number; modified: number; revision: string }>();
  /** One listing; null when a file went away while its time was checked. */
  const once = async (): Promise<[string, string][] | null> => {
    const listed = Date.now();
    const files = await vault.files();
    const allowed = files.filter((file) => maxFileBytes === null || file.size <= maxFileBytes);
    oversized = files.filter((file) => !allowed.includes(file)).map((file) => file.path);
    const pairs: [string, string][] = [];
    const seen = new Set<string>();
    times.clear();
    for (const file of allowed) times.set(file.path, file.modified);
    for (const file of allowed) {
      seen.add(file.path);
      const cached = known.get(file.path);
      if (file.modified !== null && cached && cached.size === file.size && cached.modified === file.modified) {
        pairs.push([file.path, cached.revision]);
        continue;
      }
      let bytes = await vault.readBytes(file.path);
      reads += 1;
      // Written since the listing: new bytes under the old time would pass
      // for a write that was lost, and the mesh would turn the edit into a
      // conflict. Read again until the time belongs to the bytes; one that
      // never rests keeps the newest time, which makes it an edit.
      let time = file.modified;
      for (let tries = 0; bytes !== null && time !== null && vault.readFile && tries < 3; tries += 1) {
        const now: number | undefined = (await vault.readFile(file.path))?.lastModified;
        if (now === time) break;
        // Deleted, or gone for a moment. Left out it would pass for
        // deleted, and any time given to it could be wrong.
        if (now === undefined) return null;
        time = now;
        const again = await vault.readBytes(file.path);
        reads += 1;
        if (again === null) return null;
        bytes = again;
      }
      times.set(file.path, time);
      // Deleted between the listing and the read: the next round sees it.
      if (bytes === null) continue;
      // Still being written at the listing, and larger than it said.
      if (maxFileBytes !== null && bytes.length > maxFileBytes) {
        oversized.push(file.path);
        continue;
      }
      const revision = await sha256(bytes);
      // Cache only bytes that match the listing, not a write in between.
      if (bytes.length === file.size && file.modified !== null && time === file.modified && file.modified < listed - 5) {
        known.set(file.path, { size: file.size, modified: file.modified, revision });
      }
      pairs.push([file.path, revision]);
    }
    for (const path of known.keys()) if (!seen.has(path)) known.delete(path);
    return pairs;
  };
  return {
    async list(): Promise<[string, string][]> {
      for (let tries = 0; tries < 3; tries += 1) {
        const pairs = await once();
        if (pairs) return pairs;
      }
      // The next round looks again; until then nothing is decided.
      throw new Error("The files of this vault are changing right now. Sync tries again in a moment.");
    },
    /** When a file of the last list was written; null where the store does not say. */
    modified: (path: string) => times.get(path) ?? null,
    oversized() {
      return oversized;
    },
    /** Files read for their revision since the last call. */
    takeReads() {
      const count = reads;
      reads = 0;
      return count;
    },
  };
}
