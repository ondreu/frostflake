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
 * Line-by-line diff of two texts: each line as same/note/copy, like the
 * core's compare. `note` is the first text (current/shown), `copy` the
 * second (selected/other). Returns null when there are too many lines.
 */
export function diffLines(note: string, copy: string): ComparedLine[] | null {
  const ours = splitLines(note);
  const theirs = splitLines(copy);
  if (ours.length + theirs.length > MAX_DIFF_LINES) return null;
  const n = ours.length;
  const m = theirs.length;
  // LCS lengths over suffixes, then walk the table.
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = ours[i] === theirs[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const lines: ComparedLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (ours[i] === theirs[j]) {
      lines.push({ side: "same", text: ours[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ side: "note", text: ours[i] });
      i += 1;
    } else {
      lines.push({ side: "copy", text: theirs[j] });
      j += 1;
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

