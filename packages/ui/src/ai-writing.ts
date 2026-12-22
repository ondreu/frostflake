// Which change the AI is writing right now, for the open note's view of it.
// The file is saved once, by the change itself; the moving cursor only shows
// that save.
import type { NoteEdit } from "./ai-tools.ts";

export type Writing = { id: string; edit: NoteEdit };

let current: Writing | null = null;
/** A note that is not open never picks its writing up; it must not play much later. */
let since = 0;
const FRESH = 10_000;
/** Whether the cursor is moving in the open note now. */
let showing: { id: string; finish: () => void } | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

export function announceWriting(id: string, edit: NoteEdit) { current = { id, edit }; since = Date.now(); }
export function cancelWriting(id: string) { if (current?.id === id) current = null; }

/** The writing that turned the note at `path` into these bytes, once. */
export function takeWriting(path: string, bytes: Uint8Array): Writing | null {
  if (!current || current.edit.path !== path || Date.now() - since > FRESH) return null;
  const { startByte, added } = current.edit;
  const text = new TextEncoder().encode(added);
  for (let at = 0; at < text.length; at++) if (bytes[startByte + at] !== text[at]) return null;
  const taken = current;
  current = null;
  return taken;
}

export function showWriting(next: typeof showing) { showing = next; changed(); }
export const writingNow = () => showing;
export function subscribeWriting(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
