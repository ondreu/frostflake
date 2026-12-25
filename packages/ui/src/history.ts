// Undo/redo for the live-preview editor (slice 5). Pure and self-contained so
// `node --experimental-strip-types --test` runs it directly. No Markdown is
// parsed here: an undo step is the byte patches of one saved edit plus their
// inverse, both computed from the note bytes the editor already holds.
//
// The rule for an outside change: a step follows its own bytes through it and
// takes back only what it wrote. Undo and redo REFUSE when the change touched
// those bytes: refused with a message, never silently overwritten.

import { hunksOf, type Hunk } from "./text-hunks.ts";

/** One byte patch, as `editNote` applies it: replace `startByte..endByte` with `replacement`. */
export type BytePatch = { startByte: number; endByte: number; replacement: string };

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/** Applies sorted, non-overlapping patches to `source`, byte-exactly. Throws on overlap or a bad range. */
export function applyPatches(source: string, patches: BytePatch[]): string {
  const bytes = encoder.encode(source);
  const parts: Uint8Array[] = [];
  let at = 0;
  for (const patch of patches) {
    if (patch.startByte < at || patch.endByte < patch.startByte || patch.endByte > bytes.length) {
      throw new Error("invalid patches");
    }
    parts.push(bytes.subarray(at, patch.startByte), encoder.encode(patch.replacement));
    at = patch.endByte;
  }
  parts.push(bytes.subarray(at));
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return decoder.decode(out);
}

function decodeRange(bytes: Uint8Array, start: number, end: number): string {
  return decoder.decode(bytes.subarray(start, end));
}

/**
 * The patches that undo `patches` on `before`: each forward patch
 * `[start, end) -> replacement` becomes, in the after-source,
 * `[start + shift, start + shift + len(replacement bytes)) -> old bytes`.
 * Shifts accumulate, so the inverse list stays sorted.
 */
export function invertPatches(before: Uint8Array, patches: BytePatch[]): BytePatch[] {
  const inverse: BytePatch[] = [];
  let shift = 0;
  for (const patch of patches) {
    const start = patch.startByte + shift;
    const end = start + encoder.encode(patch.replacement).length;
    inverse.push({ startByte: start, endByte: end, replacement: decodeRange(before, patch.startByte, patch.endByte) });
    shift += encoder.encode(patch.replacement).length - (patch.endByte - patch.startByte);
  }
  return inverse;
}

/**
 * Where the host added to a save of its own: the first save of an editing
 * session also writes the object's `updated`. `patches` are what was asked
 * for on `before`; the range is in the text they give, and `by` is how far it
 * moved what follows. Null when the save is exactly what was asked for.
 */
export function addedBySave(before: string, patches: BytePatch[], saved: string): { start: number; end: number; by: number } | null {
  const planned = applyPatches(before, patches);
  if (planned === saved) return null;
  const [added] = diffPatches(planned, saved);
  return { start: added.startByte, end: added.endByte, by: encoder.encode(added.replacement).length - (added.endByte - added.startByte) };
}

/** The patches that take `patches` back from the saved text, and leave what the host added: a date is no step to undo. */
export function undoPatches(before: string, patches: BytePatch[], saved: string): BytePatch[] {
  const sorted = [...patches].sort((a, b) => a.startByte - b.startByte || a.endByte - b.endByte);
  const inverse = invertPatches(encoder.encode(before), sorted);
  const added = addedBySave(before, sorted, saved);
  if (!added) return inverse;
  if (inverse.some((patch) => patch.startByte < added.end && patch.endByte > added.start)) return diffPatches(saved, before);
  return inverse.map((patch) => patch.startByte < added.end || (patch.startByte === added.end && patch.endByte < added.end) ? patch
    : { ...patch, startByte: patch.startByte + added.by, endByte: patch.endByte + added.by });
}

/** An earlier version's text with the note's present `updated`: putting a version back is an edit, not a journey in time. */
export function keepUpdated(version: string, current: string): string {
  const line = /^(["']?)updated\1[ \t]*:[^\r\n]*/m;
  const head = (source: string) => /^\uFEFF?---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)(?=\r?\n|$)/.exec(source)?.[0] ?? "";
  const now = line.exec(head(current));
  const old = head(version);
  return now && line.test(old) ? old.replace(line, () => now[0]) + version.slice(old.length) : version;
}

/** The smallest patch list turning `before` into `after` (the unit diff of units.ts, local to avoid a cycle). */
function diffPatches(before: string, after: string): BytePatch[] {
  const a = encoder.encode(before);
  const b = encoder.encode(after);
  let start = 0;
  const limit = Math.min(a.length, b.length);
  while (start < limit && a[start] === b[start]) start += 1;
  // Never split a UTF-8 sequence: back off over continuation bytes.
  while (start > 0 && (a[start]! & 0xc0) === 0x80) start -= 1;
  let aEnd = a.length;
  let bEnd = b.length;
  while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd -= 1;
    bEnd -= 1;
  }
  while (aEnd > start && (a[aEnd]! & 0xc0) === 0x80) aEnd += 1;
  while (bEnd > start && (b[bEnd]! & 0xc0) === 0x80) bEnd += 1;
  return [{ startByte: start, endByte: aEnd, replacement: decodeRange(b, start, bEnd) }];
}

/** One undo step: a save and its inverse, with both note texts for the byte checks. */
export type HistoryEntry = {
  beforeSource: string;
  afterSource: string;
  forward: BytePatch[];
  inverse: BytePatch[];
  /** True when the step may merge with the previous typing step. */
  groupable: boolean;
  /** Byte position of the single change, for insertion-only grouping; -1 otherwise. */
  insertAt: number;
  at: number;
};

/** Typing saves merge while they keep inserting at (nearly) one place within this window. */
export const GROUP_MS = 1500;

function insertPoint(forward: BytePatch[]): number {
  if (forward.length !== 1) return -1;
  const [patch] = forward;
  return patch.startByte === patch.endByte ? patch.startByte : -1;
}

/** `patches`, planned on the older version, on the newer one; null when a change between them touches what they replace. */
function carried(patches: BytePatch[], hunks: Hunk[]): BytePatch[] | null {
  const out: BytePatch[] = [];
  for (const patch of patches) {
    const { startByte: start, endByte: end } = patch;
    if (hunks.some((hunk) => start < hunk.end && end > hunk.start)) return null;
    const before = hunks.filter((hunk) => hunk.end <= start).pop();
    const by = before ? before.newEnd - before.end : 0;
    out.push({ ...patch, startByte: start + by, endByte: end + by });
  }
  return out;
}

/** The step as it stands in `current`, a later version of the text it left (or, to redo it, of the text it was made in). */
function follows(entry: HistoryEntry, current: string, redo: boolean): HistoryEntry | null {
  const known = redo ? entry.beforeSource : entry.afterSource;
  if (known === current) return entry;
  const now = encoder.encode(current);
  const moved = carried(redo ? entry.forward : entry.inverse, hunksOf(encoder.encode(known), now));
  if (!moved) return null;
  const back = invertPatches(now, moved);
  const other = applyPatches(current, moved);
  const [forward, inverse] = redo ? [moved, back] : [back, moved];
  return { ...entry, beforeSource: redo ? current : other, afterSource: redo ? other : current, forward, inverse,
    insertAt: entry.insertAt < 0 ? -1 : insertPoint(forward) };
}

/** The undo/redo stacks of one open note. */
export class UndoStack {
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];

  get undoDepth(): number {
    return this.undoStack.length;
  }

  get redoDepth(): number {
    return this.redoStack.length;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** Forgets both stacks (a different note opened). */
  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }

  /**
   * Records one saved edit (`beforeSource` -> `afterSource`). A groupable
   * (typing) save merges into the previous step when both are insert-only at
   * the same edge within GROUP_MS. Any new edit clears the redo stack.
   */
  record(edited: string, afterSource: string, at: number, groupable: boolean, patches?: BytePatch[]): void {
    // With the patches known, a date the save added stays when the step is undone.
    const beforeSource = patches ? applyPatches(afterSource, undoPatches(edited, patches, afterSource)) : edited;
    if (beforeSource === afterSource) return;
    const forward = diffPatches(beforeSource, afterSource);
    const inverse = invertPatches(encoder.encode(beforeSource), forward);
    const entry: HistoryEntry = {
      beforeSource,
      afterSource,
      forward,
      inverse,
      groupable,
      insertAt: groupable ? insertPoint(forward) : -1,
      at,
    };
    // The last step on the text this one was typed in: a change made elsewhere in between belongs to neither.
    if (groupable && at - (this.undoStack[this.undoStack.length - 1]?.at ?? 0) <= GROUP_MS) this.checkUndo(beforeSource);
    const last = this.undoStack[this.undoStack.length - 1];
    if (
      groupable && last?.groupable && last.afterSource === beforeSource && last.insertAt >= 0 && entry.insertAt >= 0
      && Math.abs(entry.insertAt - last.insertAt) <= insertedLength(last) + 1
      && at - last.at <= GROUP_MS
    ) {
      last.afterSource = afterSource;
      last.forward = diffPatches(last.beforeSource, afterSource);
      last.inverse = invertPatches(encoder.encode(last.beforeSource), last.forward);
      last.at = at;
    } else {
      this.undoStack.push(entry);
    }
    this.redoStack = [];
  }

  /** The top undo step, without removing it. */
  peekUndo(): HistoryEntry | null {
    return this.undoStack[this.undoStack.length - 1] ?? null;
  }

  /** Takes the top undo step. */
  popUndo(): HistoryEntry | null {
    return this.undoStack.pop() ?? null;
  }

  /** Puts a step back on the undo stack (after a refused undo). */
  pushUndo(entry: HistoryEntry): void {
    this.undoStack.push(entry);
  }

  /** The top redo step, without removing it. */
  peekRedo(): HistoryEntry | null {
    return this.redoStack[this.redoStack.length - 1] ?? null;
  }

  /** Takes the top redo step. */
  popRedo(): HistoryEntry | null {
    return this.redoStack.pop() ?? null;
  }

  /** Puts a step on the redo stack (after an undo). */
  pushRedo(entry: HistoryEntry): void {
    this.redoStack.push(entry);
  }

  /** Whether the top undo step still applies to `current`; it is moved there when a change made elsewhere moved its text. */
  checkUndo(current: string): { ok: boolean } {
    return { ok: this.carry(this.undoStack, current, false) };
  }

  /** The same for the top redo step. */
  checkRedo(current: string): { ok: boolean } {
    return { ok: this.carry(this.redoStack, current, true) };
  }

  private carry(stack: HistoryEntry[], current: string, redo: boolean): boolean {
    const entry = stack[stack.length - 1];
    const now = entry && follows(entry, current, redo);
    if (now) stack[stack.length - 1] = now;
    return !!now;
  }
}

function insertedLength(entry: HistoryEntry): number {
  return entry.forward.reduce((sum, patch) => sum + encoder.encode(patch.replacement).length, 0);
}
