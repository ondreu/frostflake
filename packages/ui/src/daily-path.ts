import type { DailySettings, NoteHost } from "./host";

/** The daily note of `day`, when there is one. */
export async function pathOfDay(host: NoteHost, day: string, settings?: DailySettings): Promise<string | null> {
  let cursor: string | undefined;
  do {
    const page = await host.listDailyNotes?.(cursor, 200, settings);
    const found = page?.notes.find((note) => note.date === day);
    if (found) return found.path;
    // Newest first: past the day, it is not there.
    cursor = page?.notes.length && page.notes[page.notes.length - 1].date >= day ? page.next : undefined;
  } while (cursor);
  return null;
}
