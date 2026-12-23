// The text of every note, for what looks at the whole vault: search, the
// graph, tasks, tags, links and the Inbox. A note is read again only when its
// size or time changed, and several are read at once, so a vault with
// thousands of notes does not start over on each question.

import { eachAtOnce } from "./note-open.ts";
import type { NoteStore } from "./storage.ts";

export type NoteText = { path: string; source: string; revision: string };

/** Read under one lock at a time; what waits for the vault gets its turn after each. */
const BATCH = 256;
/** At a time from a store that reads one by one. */
const AT_ONCE = 8;
/** A note changed this lately could change again within the same tick of its clock. */
const SETTLED_MS = 2_000;

const isNote = (path: string) => /\.md$/i.test(path) && !path.split("/").some((part) => part.startsWith("."));
const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

type Source = Pick<NoteStore, "files" | "read" | "readMany">;
/** What changed since the look before: `changed` may name a note whose text is the same. */
export type NoteChanges = { changed: NoteText[]; gone: string[] };

async function readBatch(store: Source, paths: string[]) {
  if (store.readMany) return store.readMany(paths);
  const found = new Array<Awaited<ReturnType<Source["read"]>> | null>(paths.length).fill(null);
  await eachAtOnce(paths, AT_ONCE, async (path, index) => { found[index] = await store.read(path).catch(() => null); });
  return found;
}

/** Looks at the notes outside hidden folders and reads those that changed. One that is gone or not UTF-8 is `gone`. */
export function noteChanges(store: Source, clock: () => number = Date.now): () => Promise<NoteChanges> {
  /** The size and time a note was read at; it is not read again while both stay. */
  let kept = new Map<string, { size: number; modified: number }>();
  /** The notes the caller was told about. */
  let told = new Set<string>();
  return async () => {
    const files = (await store.files()).filter(({ path }) => isNote(path)).sort(byPath);
    const next: typeof kept = new Map();
    const present = new Set<string>();
    const wanted: typeof files = [];
    for (const file of files) {
      const known = kept.get(file.path);
      if (known && known.size === file.size && known.modified === file.modified) {
        next.set(file.path, known);
        if (told.has(file.path)) present.add(file.path);
      } else wanted.push(file);
    }
    const changed: NoteText[] = [];
    for (let from = 0; from < wanted.length; from += BATCH) {
      const batch = wanted.slice(from, from + BATCH);
      const started = clock();
      const read = await readBatch(store, batch.map(({ path }) => path));
      batch.forEach(({ path, size, modified }, index) => {
        const stored = read[index];
        if (!stored) return;
        // Kept only when the time says for sure that these are the bytes of that listing.
        if (modified !== null && started - modified > SETTLED_MS && stored.bytes.length === size) next.set(path, { size, modified });
        try {
          changed.push({ path, source: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stored.bytes), revision: stored.revision });
          present.add(path);
        } catch { /* not a note */ }
      });
    }
    const gone = [...told].filter((path) => !present.has(path));
    kept = next;
    told = present;
    return { changed, gone };
  };
}

export type NoteTexts = (wanted?: (path: string) => boolean) => Promise<NoteText[]>;

/** The notes outside hidden folders by path. One that is gone or not UTF-8 is left out. */
export function noteTexts(store: Source, clock: () => number = Date.now): NoteTexts {
  const changes = noteChanges(store, clock);
  const held = new Map<string, NoteText>();
  let reading: Promise<NoteText[]> | null = null;
  let again: Promise<NoteText[]> | null = null;

  const look = async (): Promise<NoteText[]> => {
    const { changed, gone } = await changes();
    for (const path of gone) held.delete(path);
    for (const note of changed) held.set(note.path, note);
    return [...held.values()].sort(byPath);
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
