// The text of every note, for what looks at the whole vault: search, the
// graph, tasks, tags, links and the Inbox. A note is read again only when its
// size or time changed, and several are read at once, so a vault with
// thousands of notes does not start over on each question.

import type { NoteStore } from "./storage.ts";

export type NoteText = { path: string; source: string; revision: string };

/** More at once is not faster: the browser's storage answers in its own order. */
const AT_ONCE = 8;
/** A note changed this lately could change again within the same tick of its clock. */
const SETTLED_MS = 2_000;

const isNote = (path: string) => /\.md$/i.test(path) && !path.split("/").some((part) => part.startsWith("."));

export type NoteTexts = (wanted?: (path: string) => boolean) => Promise<NoteText[]>;

/** The notes outside hidden folders by path. One that is gone or not UTF-8 is left out. */
export function noteTexts(store: Pick<NoteStore, "files" | "read">, clock: () => number = Date.now): NoteTexts {
  // `note` is null for a file that is not text: it is not read again either.
  let kept = new Map<string, { size: number; modified: number; note: NoteText | null }>();
  let reading: Promise<NoteText[]> | null = null;
  let again: Promise<NoteText[]> | null = null;

  const look = async (): Promise<NoteText[]> => {
    const files = (await store.files()).filter(({ path }) => isNote(path)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const next: typeof kept = new Map();
    const found = new Array<NoteText | null>(files.length).fill(null);
    let at = 0;
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      while (at < files.length) {
        const index = at++;
        const { path, size, modified } = files[index];
        const known = kept.get(path);
        if (known && known.size === size && known.modified === modified) {
          next.set(path, known);
          found[index] = known.note;
          continue;
        }
        const started = clock();
        const stored = await store.read(path).catch(() => null);
        if (!stored) continue;
        let note: NoteText | null = null;
        try {
          note = { path, source: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stored.bytes), revision: stored.revision };
        } catch { /* not a note */ }
        found[index] = note;
        // Kept only when the time says for sure that these are the bytes of that listing.
        if (modified !== null && started - modified > SETTLED_MS && stored.bytes.length === size) next.set(path, { size, modified, note });
      }
    }));
    kept = next;
    return found.filter((note) => note !== null);
  };

  // A question asked while a look is under way gets the one after it: what was
  // written in between must be in the answer.
  const ask = (): Promise<NoteText[]> => {
    if (!reading) {
      reading = look().finally(() => { reading = null; });
      return reading;
    }
    again ??= reading.catch(() => []).then(() => { again = null; return ask(); });
    return again;
  };
  return async (wanted) => {
    const notes = await ask();
    return wanted ? notes.filter(({ path }) => wanted(path)) : notes;
  };
}
