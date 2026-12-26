// A proposed change: what the card shows, how it is written once the user
// applies it, and how it is taken back. Every write goes through the
// revision-checked host calls the app itself uses.
import { undoPatches, type BytePatch } from "./history.ts";
import { findPaths, MOST } from "./vault-paths.ts";
import type { NoteHost } from "./host.ts";
import { readTitles, titleOf } from "./note-names.ts";
import { wholeNotePatches } from "./units.ts";

export type ChangePreview = { path: string; before: string; after: string };

/** Where a change sits in its note, for showing it there: byte offsets in the note as it was read. */
export type NoteEdit = { path: string; revision: string; startByte: number; endByte: number; removed: string; added: string };

export type ProposedChange = {
  id: string;
  /** Set when the change replaces or adds one passage of an existing note. */
  edit?: NoteEdit;
  /** One line for the card, e.g. "Edit Projects/Plan.md". */
  title: string;
  preview: ChangePreview;
  /** Applies the change; the returned function reverses it, or null when it cannot be reversed safely. */
  apply(): Promise<(() => Promise<void>) | null>;
  /** An artifact's page after the change, for trying it on the card. */
  page?: string;
  /** What that page's test run still found. */
  problem?: string;
  /** Whether apply() returns an Undo; changes without one always ask first. */
  reversible: boolean;
  /** Deleting, purging and changes over many notes: asked about in every write mode. */
  ask?: boolean;
  /** Further files it writes, so their views reload too. */
  also?: string[];
  /** Taking it back removes a file, so that asks first. */
  creates?: boolean;
  /** A rename or move of one file, shown as one line. */
  move?: boolean;
  /** There is no file to open afterwards: it is gone, or was never one. */
  noOpen?: boolean;
  /** It takes an earlier change back: the next undo passes over it. */
  undoes?: boolean;
  /** What the model is told once it is applied, such as the path that was made. */
  said?: () => string;
};

const encoder = new TextEncoder();
export const bytes = (text: string) => encoder.encode(text).length;

let changeSeq = 0;
export const changeId = () => `change-${Date.now().toString(36)}-${(changeSeq++).toString(36)}`;

export function str(value: unknown): string { return typeof value === "string" ? value : value == null ? "" : String(value); }
export const list = <T,>(value: unknown): T[] => Array.isArray(value) ? value as T[] : [];
export const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** What a refused host call says: hosts throw `{kind, code, message}`, not always an Error. */
export function problem(error: unknown): string {
  const shaped = error as { message?: unknown; code?: unknown; kind?: unknown } | null;
  return String(shaped?.message || shaped?.code || shaped?.kind || error);
}

/** A vault path for what the model named: the path itself, with `.md` added, a unique note name, or the title of one waiting capture. */
export async function resolvePath(host: NoteHost, named: string): Promise<string | null> {
  const wanted = named.trim().replace(/^\/+/, "").replace(/^\[\[|\]\]$/g, "").split("|")[0].split("#")[0];
  if (!wanted) return null;
  const [{ paths }, { paths: captured, total }] = await findPaths(host, [{ names: [wanted], limit: MOST }, { captured: true, limit: MOST }]);
  const set = new Set(paths);
  if (set.has(wanted)) return wanted;
  if (set.has(`${wanted}.md`)) return `${wanted}.md`;
  const lower = wanted.toLowerCase().replace(/\.md$/, "");
  const byName = paths.filter((path) => (path.split("/").pop() ?? "").toLowerCase().replace(/\.md$/, "") === lower);
  if (byName.length === 1) return byName[0];
  const byPath = paths.filter((path) => path.toLowerCase().replace(/\.md$/, "") === lower);
  if (byPath.length === 1) return byPath[0];
  if (byName.length || byPath.length) return null;
  // A capture's file is a number; people, and so the model, say its title.
  // Among some of them the only one of that title may not be the only one.
  if (total > captured.length) return null;
  await readTitles(host, captured, () => true);
  const title = named.trim().replace(/^\[\[|\]\]$/g, "").toLowerCase();
  const titled = captured.filter((path) => titleOf(path)?.toLowerCase() === title);
  return titled.length === 1 ? titled[0] : null;
}

/** The byte patch that replaces `find` (which must occur exactly once) in `source`. */
export function planReplace(source: string, find: string, replace: string):
  { ok: true; startByte: number; endByte: number; index: number } | { ok: false; reason: string } {
  if (!find) return { ok: false, reason: "`find` is empty." };
  const first = source.indexOf(find);
  if (first < 0) return { ok: false, reason: "The passage was not found in the note. Read the note again and quote it exactly." };
  if (source.indexOf(find, first + 1) >= 0) return { ok: false, reason: "The passage occurs more than once. Quote a longer, unique passage." };
  const startByte = bytes(source.slice(0, first));
  return { ok: true, startByte, endByte: startByte + bytes(find), index: first };
}

/** A few lines around a range, for the change card. */
export function around(source: string, start: number, end: number, lines = 2): string {
  let from = start;
  for (let n = 0; n <= lines && from > 0; n++) from = source.lastIndexOf("\n", from - 1) < 0 ? 0 : source.lastIndexOf("\n", from - 1);
  let to = end;
  for (let n = 0; n <= lines && to >= 0 && to < source.length; n++) { const next = source.indexOf("\n", to + 1); to = next < 0 ? source.length : next; }
  return source.slice(from === 0 ? 0 : from + 1, to < 0 ? source.length : to);
}

export function needs(condition: unknown, what: string): asserts condition {
  if (!condition) throw new Error(what);
}

/** A change that edits a note with one patch and can be reversed while nobody else changed it. */
export function patchChange(host: NoteHost, path: string, revision: string, source: string,
  startByte: number, endByte: number, replacement: string, title: string, preview: ChangePreview): ProposedChange {
  return {
    id: changeId(), title, preview, reversible: true,
    // Typing is shown in notes only: other files have no text on the screen.
    edit: !/\.md$/i.test(path) || /\.excalidraw\.md$/i.test(path) ? undefined : { path, revision, startByte, endByte, added: replacement, removed: new TextDecoder().decode(encoder.encode(source).slice(startByte, endByte)) },
    async apply() {
      const current = await host.readNote(path);
      needs(current.revision === revision, `${path} changed since this was proposed; nothing was written.`);
      const saved = await host.editNote({ path, revision, patches: [{ startByte, endByte, replacement }] });
      return async () => {
        const now = await host.readNote(path);
        needs(now.revision === saved.revision, `${path} changed after the AI edit; undo it in the note's history instead.`);
        await host.editNote({ path, revision: saved.revision, patches: undoPatches(source, [{ startByte, endByte, replacement }], saved.source) });
      };
    },
  };
}

/** Undo of a file this change created: to the vault's Trash, and only while it still says what was written. */
export function removeCreated(host: NoteHost, path: string, revision: string): (() => Promise<void>) | null {
  if (!host.deleteNote) return null;
  return async () => {
    const now = await host.readNote(path);
    needs(now.revision === revision, `${path} changed after it was created; delete it yourself if you no longer want it.`);
    await host.deleteNote!({ path, expectedRevision: revision });
  };
}

/**
 * A change that writes new text over whole notes (several at once, or one
 * written more than once on the way). Every note must still be as it was read,
 * and Undo puts each back only while it still says what was written. With
 * `gathers`, the first note receives what the others lose: it is written first
 * and taken back only when every other one was, so nothing can go missing.
 */
export function rewriteChange(host: NoteHost, notes: { path: string; revision: string; before: string; after: string }[],
  title: string, preview: ChangePreview, gathers = false): ProposedChange {
  const changed = notes.filter((note) => note.before !== note.after);
  needs(changed.length, "Nothing would change.");
  const [first] = changed;
  const patch = wholeNotePatches(first.before, first.after)[0];
  const single = changed.length === 1;
  return {
    id: changeId(), title, preview, reversible: true,
    ...(single ? {} : { also: changed.map((note) => note.path) }),
    edit: single && /\.md$/i.test(first.path) && !/\.excalidraw\.md$/i.test(first.path)
      ? { path: first.path, revision: first.revision, startByte: patch.startByte, endByte: patch.endByte, added: patch.replacement,
        removed: new TextDecoder().decode(encoder.encode(first.before).slice(patch.startByte, patch.endByte)) } : undefined,
    async apply() {
      // All are checked before any is written.
      for (const note of changed) needs((await host.readNote(note.path)).revision === note.revision, `${note.path} changed since this was proposed; nothing was written.`);
      const written: { path: string; revision: string; patches: BytePatch[] }[] = [];
      const since = async (note: { path: string; revision: string }) => (await host.readNote(note.path)).revision !== note.revision;
      /** Puts back what was written; returns the notes it had to leave. */
      const revert = async () => {
        const kept: string[] = [];
        for (const note of [...written].reverse()) {
          if (gathers && note === written[0] && kept.length) { kept.push(note.path); continue; }
          if (await since(note)) { kept.push(note.path); continue; }
          await host.editNote({ path: note.path, revision: note.revision, patches: note.patches });
        }
        return kept;
      };
      // Undo is all or nothing: a note typed in since leaves every note as it is.
      const takeBack = async () => {
        const typed: string[] = [];
        for (const note of written) if (await since(note)) typed.push(note.path);
        needs(!typed.length, `${typed.join(", ")} changed after the AI edit, so nothing was undone; use the note's history instead.`);
        const kept = await revert();
        needs(!kept.length, `${kept.join(", ")} changed while undoing; check the note's history.`);
      };
      try {
        for (const note of changed) {
          const patches = wholeNotePatches(note.before, note.after);
          const saved = await host.editNote({ path: note.path, revision: note.revision, patches });
          written.push({ path: note.path, revision: saved.revision, patches: undoPatches(note.before, patches, saved.source) });
        }
      } catch (error) {
        const done = written.map((note) => note.path).join(", ");
        const restored = await revert().then((kept) => !kept.length, () => false);
        const after = !done ? "Nothing was written." : restored ? `What was already written (${done}) was put back.` : `Not everything written (${done}) could be put back; check those notes.`;
        throw Object.assign(new Error(`${problem(error)} ${after}`), { restored });
      }
      return takeBack;
    },
  };
}
