// Conflict copies under review: the list the pill counts, and long runs of
// unchanged lines folded for the comparison. Self-contained so `node --test`
// runs it; the view is in `conflict-review.tsx`.

import type { ComparedLine, ConflictCopy } from "./host";
import { t } from "./i18n.js";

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
  return count === 1 ? t("conflict.review.one") : t("conflict.review.many", { count });
}

export type Row = { kind: "line"; line: ComparedLine } | { kind: "gap"; count: number };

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

