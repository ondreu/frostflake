// A skill run on selected text may change only that text. The limit is kept
// here, at the write itself, and not only in what the model is told: a chat
// that began on a selection carries its span, every write goes through a host
// that refuses any other byte, and where the span is no longer known nothing
// is written at all.
import type { ProposedChange } from "./ai-change.ts";
import type { NoteHost } from "./host.ts";

/** Selected text as the editor knows it: bytes of the note at `revision`. */
export type SelectedBytes = { start: number; end: number; revision: string };

/** What the user picked in the note, as the menu saw it. */
export type PickedText = { text: string;
  /** Where it lies, from the editor. */
  at?: SelectedBytes | null;
  /** The Source view knows the text in front of it instead. */
  before?: string };

/** The one place a chat may write. `start` and `end` are bytes; null once it is not known where the text lies. */
export type SelectionScope = { path: string; text: string; at: SelectedBytes | null };

/** Fixed words that name nothing of the vault, so they need no consent of their own. */
export const ONLY_SELECTION = "This chat may change only the text the user selected. Nothing was written. Use replace_in_note with a passage inside the selected text, or answer here.";
export const SELECTION_LOST = "The selected text cannot be found in the note any more, so nothing was written. Answer here, and tell the user to select it again.";

/** The tools that write and stay open while a chat is kept to a selection. */
export const SELECTION_WRITES: ReadonlySet<string> = new Set(["replace_in_note", "undo_last_change"]);

const encoder = new TextEncoder(), decoder = new TextDecoder();
const size = (text: string) => encoder.encode(text).length;

/** The bytes `start..end` of a text, or null where they cut a character in two or lie outside it. */
export function sliceBytes(source: string, start: number, end: number): string | null {
  const bytes = encoder.encode(source);
  if (!(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end && end <= bytes.length)) return null;
  const splits = (at: number) => at < bytes.length && (bytes[at] & 0xc0) === 0x80;
  return splits(start) || splits(end) ? null : decoder.decode(bytes.subarray(start, end));
}

/** Where `text` lies when it is there exactly once. */
function onlyPlace(source: string, text: string): { start: number; end: number } | null {
  const first = text ? source.indexOf(text) : -1;
  if (first < 0 || source.indexOf(text, first + 1) >= 0) return null;
  const start = size(source.slice(0, first));
  return { start, end: start + size(text) };
}

/** The end in `source` of a text whose lines end as a text field ends them, or -1 when `source` does not start with it. */
function pastPrefix(source: string, text: string): number {
  let at = 0;
  for (const char of text) {
    if (char === "\n" && source[at] === "\r" && source[at + 1] === "\n") at += 1;
    if (!source.startsWith(char, at)) return -1;
    at += char.length;
  }
  return at;
}

/**
 * The scope for a run on a selection. `text` is what the menu saw, which can
 * differ from the note's Markdown; the bytes decide what the model gets.
 */
export function scopeOf(note: { path: string; source: string; revision: string }, picked: PickedText): SelectionScope {
  const { text, before } = picked;
  let at = picked.at;
  if (!at && before !== undefined) {
    const from = pastPrefix(note.source, before), to = pastPrefix(note.source, before + text);
    if (from >= 0 && to > from) at = { start: size(note.source.slice(0, from)), end: size(note.source.slice(0, to)), revision: note.revision };
  }
  const exact = at && at.revision === note.revision ? sliceBytes(note.source, at.start, at.end) : null;
  if (exact?.trim()) return { path: note.path, text: exact, at: { ...at! } };
  const place = onlyPlace(note.source, text);
  return { path: note.path, text, at: place && { ...place, revision: note.revision } };
}

/** Where the scope lies in the note now: as it was, or, after a change elsewhere, where its text is the only such text. */
export function locate(scope: SelectionScope, note: { path: string; source: string; revision: string }): SelectedBytes | null {
  if (!scope.at || note.path !== scope.path) return null;
  if (note.revision === scope.at.revision) return sliceBytes(note.source, scope.at.start, scope.at.end) === scope.text ? scope.at : null;
  const place = onlyPlace(note.source, scope.text);
  return place && { ...place, revision: note.revision };
}

export class OutsideSelection extends Error {}

/** What finding a note and changing a passage of it reads. */
const READS: ReadonlySet<string> = new Set(["readNote", "listPaths", "findPaths", "pathsThere", "readText", "readTexts", "properties"]);
/**
 * The host the write tools get while a chat is kept to a selection. Of all
 * writes only `editNote` is there, and only for bytes inside the span; every
 * method not named above is refused, so one added later cannot be a way around.
 */
export function selectionHost(host: NoteHost, scope: () => SelectionScope): NoteHost {
  const refuse = async () => { throw new OutsideSelection(ONLY_SELECTION); };
  const editNote: NoteHost["editNote"] = async (request) => {
    const now = scope(), at = now.at;
    if (!at || request.path !== now.path || request.revision !== at.revision) throw new OutsideSelection(SELECTION_LOST);
    if (!request.patches.length || !request.patches.every((patch) => patch.startByte >= at.start && patch.endByte <= at.end && patch.startByte <= patch.endByte)) throw new OutsideSelection(ONLY_SELECTION);
    return host.editNote(request);
  };
  return new Proxy(host, {
    get(target, name) {
      if (name === "editNote") return editNote;
      const value = Reflect.get(target, name, target) as unknown;
      if (typeof value === "function") return READS.has(String(name)) ? value.bind(target) : refuse;
      return value && typeof value === "object" ? undefined : value;
    },
  });
}

/** A chat's scope, kept by the chat store: it moves with each change made in it. */
export type ScopeBox = { get(): SelectionScope; set(next: SelectionScope): void };

/** A change inside the span that carries the scope along when it is applied and when it is taken back. */
export function insideSelection(change: ProposedChange, box: ScopeBox, host: NoteHost): ProposedChange {
  const edit = change.edit;
  const scope = box.get(), at = scope.at;
  if (!at || !edit || edit.path !== scope.path || edit.revision !== at.revision) throw new OutsideSelection(SELECTION_LOST);
  if (edit.startByte < at.start || edit.endByte > at.end) throw new OutsideSelection(ONLY_SELECTION);
  const old = encoder.encode(scope.text), added = encoder.encode(edit.added);
  const next = new Uint8Array(old.length - (edit.endByte - edit.startByte) + added.length);
  next.set(old.subarray(0, edit.startByte - at.start));
  next.set(added, edit.startByte - at.start);
  next.set(old.subarray(edit.endByte - at.start), edit.startByte - at.start + added.length);
  const after = decoder.decode(next);
  /** What the note says at the span decides; anything else ends the scope. */
  const settle = async (text: string) => {
    const note = await host.readNote(scope.path);
    const here = { start: at.start, end: at.start + size(text), revision: note.revision };
    const place = sliceBytes(note.source, here.start, here.end) === text ? here : null;
    box.set({ path: scope.path, text, at: place });
  };
  return {
    ...change,
    async apply() {
      const undo = await change.apply();
      await settle(after).catch(() => box.set({ ...box.get(), at: null }));
      return undo && (async () => {
        await undo();
        await settle(scope.text).catch(() => box.set({ ...box.get(), at: null }));
      });
    },
  };
}

/** What the model is told about the limit. */
export const selectionRule = (canWrite: boolean) => canWrite
  ? "The user selected a part of a note. For this whole chat you may change only that selected text, with replace_in_note; the app refuses every other change."
  : "The user selected a part of a note. Work on that text only.";
