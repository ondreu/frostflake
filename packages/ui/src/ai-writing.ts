// Which change the AI is writing right now, for the open note's view of it.
// The file is saved once, by the change itself; the moving cursor only shows
// that save.
import type { NoteEdit } from "./ai-tools.ts";

/** A change the AI saved, and the bytes of its text in the note as it is now. */
export type Writing = { id: string; edit: NoteEdit; start: number; end: number };

/** Changes saved and not yet seen by an open note, in the order they were made. */
let waiting: { id: string; edit: NoteEdit; since: number }[] = [];
/** A note that is not open never picks its writing up; it must not play much later. */
const FRESH = 10_000;
/** Whether the cursor is moving in the open note now. */
let showing: { id: string; finish: () => void } | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

export function announceWriting(id: string, edit: NoteEdit) {
  const now = Date.now();
  waiting = [...waiting.filter((each) => now - each.since <= FRESH), { id, edit, since: now }];
}
export function cancelWriting(id: string) { waiting = waiting.filter((each) => each.id !== id); }

const size = (text: string) => new TextEncoder().encode(text).length;

/** Where a stretch of the note lies after a later change, or null when that change touched it. */
export function movedBy(span: { start: number; end: number }, edit: NoteEdit): { start: number; end: number } | null {
  if (edit.startByte >= span.end) return span;
  if (edit.endByte > span.start) return null;
  const by = size(edit.added) - (edit.endByte - edit.startByte);
  return { start: span.start + by, end: span.end + by };
}

/**
 * The writings that turned the note at `path` into these bytes, each once. The
 * AI may save again before the open note has read the change before.
 */
export function takeWriting(path: string, bytes: Uint8Array): Writing[] {
  const now = Date.now();
  const mine = waiting.filter((each) => each.edit.path === path && now - each.since <= FRESH);
  const have = (text: string, start: number) => new TextEncoder().encode(text).every((byte, at) => bytes[start + at] === byte);
  for (let to = mine.length; to > 0; to -= 1) {
    // One the note never showed (the user wrote over it) must not hold up those after it.
    for (let from = 0; from < to; from += 1) {
      const seen = mine.slice(from, to);
      const placed = seen.flatMap(({ id, edit }, at): Writing[] => {
        let span: { start: number; end: number } | null = { start: edit.startByte, end: edit.startByte + size(edit.added) };
        for (const later of seen.slice(at + 1)) span = span && movedBy(span, later.edit);
        return span ? [{ id, edit, ...span }] : [];
      });
      if (!placed.length || !placed.every(({ edit, start }) => have(edit.added, start))) continue;
      const over = mine.slice(0, to);
      waiting = waiting.filter((each) => !over.includes(each));
      return placed;
    }
  }
  return [];
}

export function showWriting(next: typeof showing) { showing = next; changed(); }
export const writingNow = () => showing;
export function subscribeWriting(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
