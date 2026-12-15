// Conflict copies under review: the list the pill counts, and long runs of
// unchanged lines folded for the comparison. Self-contained so `node --test`
// runs it; the view is in `conflict-review.tsx`.

import type { ComparedLine, ConflictCopy } from "./host";

/** The list of copies for the pill and Settings, refreshed when asked. */
export function conflictStore(load: () => Promise<ConflictCopy[]>) {
  let copies: ConflictCopy[] = [];
  let pending: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => copies,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** Reads the list again; a failure keeps the last list. */
    refresh(): Promise<void> {
      pending ??= load().then((next) => {
        copies = next;
        for (const listener of listeners) listener();
      }, () => {}).finally(() => { pending = null; });
      return pending;
    },
  };
}

export type ConflictStore = ReturnType<typeof conflictStore>;

/** "1 change to review", "3 changes to review". */
export function reviewLabel(count: number): string {
  return `${count === 1 ? "1 change" : `${count} changes`} to review`;
}

export type Row = { kind: "line"; line: ComparedLine } | { kind: "gap"; count: number };

export type { ComparedLine };

/** More lines than this on both sides together are not diffed (mirrors the core compare cap). */
export const MAX_DIFF_LINES = 20_000;

function splitLines(text: string): string[] {
  const stripped = text.startsWith("﻿") ? text.slice(1) : text;
  if (stripped === "") return [];
  const body = stripped.endsWith("\n") ? stripped.slice(0, -1) : stripped;
  return body.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

/**
 * LCS rows with one row of memory per checkpoint. `suffix[i][j]` is the
 * longest common subsequence of `ours[i..]` and `theirs[j..]`. Keeping a
 * row every `block` indices lets the walk below rebuild the rows it needs
 * one block at a time: O(m·√n) integers instead of the old (n+1)*(m+1)
 * table, with the exact same backtrack decisions.
 */
function suffixRows(ours: string[], theirs: string[]): { checkpoints: Int32Array[]; bounds: number[] } {
  const n = ours.length;
  const m = theirs.length;
  const block = Math.max(1, Math.ceil(Math.sqrt(n)));
  const bounds: number[] = [];
  for (let at = 0; at < n; at += block) bounds.push(at);
  bounds.push(n);
  const checkpoints: Int32Array[] = new Array(bounds.length);
  let row = new Int32Array(m + 1);
  checkpoints[bounds.length - 1] = row;
  let checkpointAt = bounds.length - 2;
  for (let i = n - 1; i >= 0; i -= 1) {
    const next = row;
    const current = new Int32Array(m + 1);
    for (let j = m - 1; j >= 0; j -= 1) {
      current[j] = ours[i] === theirs[j]
        ? next[j + 1] + 1
        : Math.max(next[j], current[j + 1]);
    }
    row = current;
    if (i === bounds[checkpointAt]) {
      checkpoints[checkpointAt] = current;
      checkpointAt -= 1;
    }
  }
  return { checkpoints, bounds };
}

/**
 * Line-by-line diff of two texts: each line as same/note/copy, like the
 * core's compare. `note` is the first text (current/shown), `copy` the
 * second (selected/other). Returns null when there are too many lines.
 *
 * The LCS rows are rebuilt one block at a time, so a 10,000-by-10,000
 * compare holds a few megabytes instead of a 100-million-cell table. The
 * forward walk uses the same decisions as the old full-table backtrack:
 * a matching line is common, and on a mismatch the note side wins ties.
 */
export function diffLines(note: string, copy: string): ComparedLine[] | null {
  const ours = splitLines(note);
  const theirs = splitLines(copy);
  if (ours.length + theirs.length > MAX_DIFF_LINES) return null;
  const n = ours.length;
  const m = theirs.length;
  const lines: ComparedLine[] = [];
  if (n === 0) {
    for (const text of theirs) lines.push({ side: "copy", text });
    return lines;
  }
  if (m === 0) {
    for (const text of ours) lines.push({ side: "note", text });
    return lines;
  }
  const { checkpoints, bounds } = suffixRows(ours, theirs);
  let i = 0;
  let j = 0;
  for (let block = 0; block < bounds.length - 1 && i < n && j < m; block += 1) {
    const start = bounds[block];
    const end = bounds[block + 1];
    const rows: Int32Array[] = new Array(end - start + 1);
    rows[end - start] = checkpoints[block + 1];
    for (let at = end - 1; at >= start; at -= 1) {
      const next = rows[at + 1 - start];
      const current = new Int32Array(m + 1);
      for (let atJ = m - 1; atJ >= 0; atJ -= 1) {
        current[atJ] = ours[at] === theirs[atJ]
          ? next[atJ + 1] + 1
          : Math.max(next[atJ], current[atJ + 1]);
      }
      rows[at - start] = current;
    }
    while (i < end && i < n && j < m) {
      if (ours[i] === theirs[j]) {
        lines.push({ side: "same", text: ours[i] });
        i += 1;
        j += 1;
      } else if (rows[i + 1 - start][j] >= rows[i - start][j + 1]) {
        lines.push({ side: "note", text: ours[i] });
        i += 1;
      } else {
        lines.push({ side: "copy", text: theirs[j] });
        j += 1;
      }
    }
  }
  while (i < n) {
    lines.push({ side: "note", text: ours[i] });
    i += 1;
  }
  while (j < m) {
    lines.push({ side: "copy", text: theirs[j] });
    j += 1;
  }
  return lines;
}

/** Long runs of unchanged lines folded to a count, keeping `context` lines around changes. */
export function foldUnchanged(lines: ComparedLine[], context = 2): Row[] {
  const rows: Row[] = [];
  let index = 0;
  while (index < lines.length) {
    if (lines[index].side !== "same") {
      rows.push({ kind: "line", line: lines[index] });
      index += 1;
      continue;
    }
    let end = index;
    while (end < lines.length && lines[end].side === "same") end += 1;
    const keepBefore = index === 0 ? 0 : context;
    const keepAfter = end === lines.length ? 0 : context;
    if (end - index > keepBefore + keepAfter + 1) {
      for (let at = index; at < index + keepBefore; at += 1) rows.push({ kind: "line", line: lines[at] });
      rows.push({ kind: "gap", count: end - index - keepBefore - keepAfter });
      for (let at = end - keepAfter; at < end; at += 1) rows.push({ kind: "line", line: lines[at] });
    } else {
      for (let at = index; at < end; at += 1) rows.push({ kind: "line", line: lines[at] });
    }
    index = end;
  }
  return rows;
}

