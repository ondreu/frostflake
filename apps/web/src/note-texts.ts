// The text of every note, for what looks at the whole vault: search, the
// graph, tasks, tags, links and the Inbox. A note is read again only when its
// size or time changed, and several are read at once, so a vault with
// thousands of notes does not start over on each question.

import { companionOwner } from "../../../packages/ui/src/companion.ts";
import { eachAtOnce } from "./note-open.ts";
import type { NoteStore } from "./storage.ts";

export type NoteText = { path: string; source: string; revision: string };

/** Read under one lock at a time; what waits for the vault gets its turn after each. */
const BATCH = 256;
/** At a time from a store that reads one by one. */
const AT_ONCE = 8;
/** A note changed this lately could change again within the same tick of its clock. */
const SETTLED_MS = 2_000;

const isVisible = (path: string) => !path.split("/").some((part) => part.startsWith("."));
const isCompanion = (path: string) => { const owner = companionOwner(path); return owner !== null && isVisible(owner); };
const isNote = (path: string) => /\.md$/i.test(path);
const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

export type Source = Pick<NoteStore, "files" | "read" | "readMany"> & Partial<Pick<NoteStore, "list">>;
/** `size` and `modified` are null where only the name was looked up. */
type Listed = { path: string; size: number | null; modified: number | null };
/** What changed since the look before: `changed` may name a note whose text is the same. */
export type NoteChanges = { changed: NoteText[]; gone: string[]; /** Every file outside hidden folders. */ files: Listed[] };
/** One step of a look: first what the listing says, then the notes a batch at a time. */
export type NoteStep = {
  /** Every file outside hidden folders; only in the first step. */
  files?: Listed[];
  changed: (NoteText & { size: number; modified: number | null })[];
  gone: string[];
  /** Notes still to be read. */
  left: number;
};

async function readBatch(store: Source, paths: string[]) {
  if (store.readMany) return store.readMany(paths);
  const found = new Array<Awaited<ReturnType<Source["read"]>> | null>(paths.length).fill(null);
  await eachAtOnce(paths, AT_ONCE, async (path, index) => { found[index] = await store.read(path).catch(() => null); });
  return found;
}

/**
 * Looks at the files outside hidden folders and reads the notes that changed,
 * written last first: whoever does not wait for the end has those people look
 * for most. A note that is gone or not UTF-8 is `gone`.
 *
 * With `first`, the first look asks only for the names, as asking for each
 * file's time takes seconds in a vault of thousands, and reads the notes that
 * `first` names before the others.
 *
 * With `companions`, the notes that hold the properties of canvases, drawings
 * and tables are among those read; `files` never names them.
 */
export function noteSteps(store: Source, clock: () => number = Date.now, first?: () => readonly string[], companions = false): () => AsyncGenerator<NoteStep, void> {
  /** The size and time a note was read at; it is not read again while both stay. */
  const kept = new Map<string, { size: number; modified: number }>();
  /** The notes the caller was told about. */
  const told = new Set<string>();
  let names = first !== undefined && store.list !== undefined && store.readMany !== undefined;
  return async function* () {
    const quick = names;
    names = false;
    const listed: Listed[] = quick ? (await store.list!()).map((path) => ({ path, size: null, modified: null })) : await store.files();
    const files = listed.filter(({ path }) => isVisible(path));
    const notes = files.filter(({ path }) => isNote(path));
    if (companions) notes.push(...listed.filter(({ path }) => isCompanion(path)));
    const present = new Set(notes.map(({ path }) => path));
    const wanted = notes.filter(({ path, size, modified }) => {
      const known = kept.get(path);
      return !(known && known.size === size && known.modified === modified);
    });
    const early = new Map((first?.() ?? []).map((path, index) => [path, index]));
    const turn = ({ path }: Listed) => early.get(path) ?? early.size;
    wanted.sort((a, b) => turn(a) - turn(b) || (b.modified ?? 0) - (a.modified ?? 0) || byPath(a, b));
    const lost = [...told].filter((path) => !present.has(path));
    for (const path of lost) { told.delete(path); kept.delete(path); }
    yield { files, changed: [], gone: lost, left: wanted.length };
    for (let from = 0; from < wanted.length; from += BATCH) {
      const batch = wanted.slice(from, from + BATCH);
      const started = clock();
      const read = await readBatch(store, batch.map(({ path }) => path));
      const step: NoteStep = { changed: [], gone: [], left: Math.max(0, wanted.length - from - BATCH) };
      batch.forEach(({ path, ...listing }, index) => {
        const stored = read[index];
        const size = listing.size ?? stored?.bytes.length ?? null;
        const modified = listing.modified ?? stored?.modified ?? null;
        kept.delete(path);
        if (stored) {
          // Kept only when the time says for sure that these are the bytes of that listing.
          if (modified !== null && started - modified > SETTLED_MS && size !== null && stored.bytes.length === size) kept.set(path, { size, modified });
          try {
            step.changed.push({ path, source: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stored.bytes), revision: stored.revision, size: size ?? stored.bytes.length, modified });
            told.add(path);
            return;
          } catch { /* not a note */ }
        }
        if (told.delete(path)) step.gone.push(path);
      });
      yield step;
    }
  };
}

/** One whole look: the notes that changed and those that are gone. */
export function noteChanges(store: Source, clock: () => number = Date.now): () => Promise<NoteChanges> {
  const steps = noteSteps(store, clock, () => []);
  return async () => {
    const all: NoteChanges = { changed: [], gone: [], files: [] };
    for await (const { changed, gone, files } of steps()) {
      if (files) all.files = files;
      all.changed.push(...changed.map(({ path, source, revision }) => ({ path, source, revision })));
      all.gone.push(...gone);
    }
    all.changed.sort(byPath);
    return all;
  };
}

export type NoteTexts = {
  (wanted?: (path: string) => boolean): Promise<NoteText[]>;
  /** The same notes, and every file there was at that look. */
  withFiles(): Promise<Looked>;
};
type Looked = { notes: NoteText[]; files: Listed[] };

/** The notes outside hidden folders by path. One that is gone or not UTF-8 is left out. */
export function noteTexts(store: Source, clock: () => number = Date.now): NoteTexts {
  const changes = noteChanges(store, clock);
  const held = new Map<string, NoteText>();
  let reading: Promise<Looked> | null = null;
  let again: Promise<Looked> | null = null;

  const look = async (): Promise<Looked> => {
    const { changed, gone, files } = await changes();
    for (const path of gone) held.delete(path);
    for (const note of changed) held.set(note.path, note);
    return { notes: [...held.values()].sort(byPath), files };
  };

  // A question asked while a look is under way gets the one after it: what was
  // written in between must be in the answer.
  const ask = (): Promise<Looked> => {
    if (!reading) {
      reading = look().finally(() => { reading = null; });
      return reading;
    }
    again ??= reading.catch(() => undefined).then(() => { again = null; return ask(); });
    return again;
  };
  return Object.assign(async (wanted?: (path: string) => boolean) => {
    const { notes } = await ask();
    return wanted ? notes.filter(({ path }) => wanted(path)) : notes;
  }, { withFiles: ask });
}
