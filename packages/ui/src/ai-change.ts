// A proposed change: what the card shows, how it is written once the user
// applies it, and how it is taken back. Every write goes through the
// revision-checked host calls the app itself uses.
import type { NoteHost } from "./host.ts";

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
};

const encoder = new TextEncoder();
export const bytes = (text: string) => encoder.encode(text).length;

let changeSeq = 0;
export const changeId = () => `change-${Date.now().toString(36)}-${(changeSeq++).toString(36)}`;

export function str(value: unknown): string { return typeof value === "string" ? value : value == null ? "" : String(value); }


/** A vault path for what the model named: the path itself, with `.md` added, or a unique note name. */
export async function resolvePath(host: NoteHost, named: string): Promise<string | null> {
  const wanted = named.trim().replace(/^\/+/, "").replace(/^\[\[|\]\]$/g, "").split("|")[0].split("#")[0];
  if (!wanted) return null;
  const paths = await host.listPaths();
  const set = new Set(paths);
  if (set.has(wanted)) return wanted;
  if (set.has(`${wanted}.md`)) return `${wanted}.md`;
  const lower = wanted.toLowerCase().replace(/\.md$/, "");
  const byName = paths.filter((path) => (path.split("/").pop() ?? "").toLowerCase().replace(/\.md$/, "") === lower);
  if (byName.length === 1) return byName[0];
  const byPath = paths.filter((path) => path.toLowerCase().replace(/\.md$/, "") === lower);
  return byPath.length === 1 ? byPath[0] : null;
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
      const removed = new TextDecoder().decode(encoder.encode(source).slice(startByte, endByte));
      const saved = await host.editNote({ path, revision, patches: [{ startByte, endByte, replacement }] });
      return async () => {
        const now = await host.readNote(path);
        needs(now.revision === saved.revision, `${path} changed after the AI edit; undo it in the note's history instead.`);
        await host.editNote({ path, revision: saved.revision, patches: [{ startByte, endByte: startByte + bytes(replacement), replacement: removed }] });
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
