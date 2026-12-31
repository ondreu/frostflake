import { useEffect, useState } from "react";
import type { NoteHost } from "./host";

type Read<T> = (host: NoteHost, source: string) => Promise<T>;
/** What was read of short texts, by host and by what was asked: a row that comes back is not read again. */
const known = new WeakMap<NoteHost, Map<Read<unknown>, Map<string, unknown>>>();
const MOST = 500;

function keptBy<T>(host: NoteHost, read: Read<T>): Map<string, T> {
  let own = known.get(host);
  if (!own) known.set(host, own = new Map());
  let kept = own.get(read as Read<unknown>);
  if (!kept) own.set(read as Read<unknown>, kept = new Map());
  return kept as Map<string, T>;
}

/** What `read` found in a text, when somebody asked before. */
export const readBefore = <T>(host: NoteHost, source: string, read: Read<T>): T | undefined => keptBy(host, read).get(source);

export async function readOnce<T>(host: NoteHost, source: string, read: Read<T>): Promise<T> {
  const kept = keptBy(host, read);
  if (kept.has(source)) return kept.get(source)!;
  const found = await read(host, source);
  if (kept.size >= MOST) kept.clear();
  kept.set(source, found);
  return found;
}

/** What the core says of a short text, such as a card's label or the text under a task; undefined until it has read it. `read` stands outside the component. */
export function useRead<T>(host: NoteHost | undefined, source: string | null, read: Read<T>): T | undefined {
  const [found, setFound] = useState<{ source: string; value: T } | null>(null);
  const now = source === null || !host ? undefined : readBefore(host, source, read);
  useEffect(() => {
    if (source === null || !host || readBefore(host, source, read) !== undefined) return;
    let live = true;
    readOnce(host, source, read).then((value) => { if (live) setFound({ source, value }); }, () => {});
    return () => { live = false; };
  }, [host, source, read]);
  return now !== undefined ? now : (found && found.source === source ? found.value : undefined);
}
