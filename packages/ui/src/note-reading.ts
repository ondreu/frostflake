import { useEffect, useState } from "react";
import type { Json, NoteHost, Snapshot } from "./host";
import { titleHeading, unitsOf } from "./note-parts";
import { tagProperty } from "./note-tags";

/** What the window around an open note says of it, as the core read its text. */
export type NoteReading = {
  path: string;
  /** The text this was read from. */
  source: string;
  /** The heading that opens the note; null when none does. */
  heading: string | null;
  /** The type the note says it is; "" when it says none. */
  type: string;
  /** The file a File object is about, as its link names it. */
  file: string | null;
  tags: string[];
};

const word = (value: Json | undefined): string => typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";

export async function readingOf(host: Pick<NoteHost, "blocks" | "properties">, path: string, source: string): Promise<NoteReading> {
  const [units, { properties }] = await Promise.all([unitsOf(host, source), host.properties(source)]);
  const pairs = properties ?? [];
  const value = (name: string) => word(pairs.find(([key]) => key === name)?.[1]);
  const type = value("type");
  const link = type === "File" ? /^!?\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]$/.exec(value("file")) : null;
  return { path, source, heading: titleHeading(units), type, file: link ? link[1].trim() : null, tags: tagProperty(pairs).tags.slice(0, 6) };
}

/**
 * The open note as it was last read: while its new text is read, what it said
 * before stands. Null until a note was read for the first time.
 */
export function useNoteReading(host: NoteHost, note: Snapshot | null): NoteReading | null {
  const [reading, setReading] = useState<NoteReading | null>(null);
  const path = note && /\.md$/i.test(note.path) ? note.path : null;
  const source = note?.source ?? "";
  useEffect(() => {
    if (path === null) return;
    let live = true;
    readingOf(host, path, source).then((next) => { if (live) setReading(next); },
      () => { if (live) setReading({ path, source, heading: null, type: "", file: null, tags: [] }); });
    return () => { live = false; };
  }, [host, path, source]);
  return reading && reading.path === note?.path ? reading : null;
}
