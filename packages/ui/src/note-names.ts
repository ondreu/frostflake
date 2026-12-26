// What people see a note called. A capture's file is named by its time
// (`202612240905.md`) until it is finished, so wherever a note is meant, and
// not its file, its title stands in for the number. The titles are kept here:
// a list has only paths, and must not read files to draw a row. No React:
// node --test covers it.

import type { Json, NoteHost } from "./host";
import { linkName } from "./link-name.ts";

/** The name a capture was saved under; only such a note gets its title as its name when it is finished.
 * Sync adds ` (2)` when two devices made the same name. */
export const hasCaptureName = (path: string): boolean => /(?:^|\/)\d{12}(?: \d+)?(?: \(\d+\))?\.md$/i.test(path);

const titles = new Map<string, string>();
const listeners = new Set<() => void>();
let version = 0;

/** Counts the changes; for `useSyncExternalStore`. */
export const namesVersion = (): number => version;
export function watchNames(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Learns what notes are called from their properties; other notes are called what their files are. */
export function learnTitles(notes: Iterable<{ path: string; properties: readonly [string, Json][] }>): void {
  let changed = false;
  for (const { path, properties } of notes) {
    if (!hasCaptureName(path)) continue;
    const value = properties.find(([key]) => key === "title")?.[1];
    const title = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
    if (titles.get(path) === title) continue;
    titles.set(path, title);
    changed = true;
  }
  if (!changed) return;
  version += 1;
  for (const listener of listeners) listener();
}

/** Another vault: nothing is known of it yet. */
export function forgetTitles(): void {
  titles.clear();
  version += 1;
  for (const listener of listeners) listener();
}

/** The title of a note named by its time; null for any other, and for one without a title. */
export const titleOf = (path: string): string | null => titles.get(path) || null;

/** Every note that is called by its title. */
export const knownTitles = (): [string, string][] => [...titles].filter(([, title]) => title);

/** A file's name without its folder and its ending: for rows that mean the file. */
export const fileStem = (path: string): string => path.slice(path.lastIndexOf("/") + 1)
  .replace(/\.excalidraw\.md$|\.artifact\.html$|\.(md|csv|tsv|base|canvas|excalidraw)$/i, "");

/** What a person knows the note by. */
export const shownName = (path: string): string => titleOf(path) ?? fileStem(path);

/** The path as a person knows it, for a tooltip: a title in place of the number. */
export function shownPath(path: string): string {
  const title = titleOf(path);
  return title === null ? path : path.slice(0, path.lastIndexOf("/") + 1) + title;
}

/** What a link without words of its own shows: the name of the note, not the folders it is in. */
export function shownLink(target: string): string {
  const name = target.split(/[#|]/, 1)[0];
  const file = `${name.replace(/\.md$/i, "")}.md`;
  if (titles.size && hasCaptureName(file)) {
    const path = titles.has(file) ? file : [...titles.keys()].find((one) => one.endsWith(`/${file}`));
    const title = path && titleOf(path);
    if (title) return title + target.slice(name.length);
  }
  return linkName(target);
}

/** Reads the titles of the notes named by their time that are not known yet, a few at a time. */
export async function readTitles(host: Pick<NoteHost, "readNote" | "properties">, paths: readonly string[], live: () => boolean): Promise<void> {
  const wanted = paths.filter((path) => hasCaptureName(path) && !titles.has(path));
  const read = async () => {
    for (let path = wanted.pop(); path !== undefined && live(); path = wanted.pop()) {
      try {
        const { source } = await host.readNote(path);
        const properties = (await host.properties(source)).properties ?? [];
        if (live()) learnTitles([{ path, properties }]);
      } catch { /* gone since it was listed */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, wanted.length) }, read));
}
