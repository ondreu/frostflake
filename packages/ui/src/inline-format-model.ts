// Rules for inline formatting around code spans (editor polish, finding 5).
// Self-contained so `node --experimental-strip-types` runs the tests directly.
//
// Obsidian behaviour: a code span is literal, so a mark can never start or end
// inside it. A selection that touches a code span grows to the whole span, and
// the mark wraps the span from outside (`**`code`**`). With a bare caret inside
// a span, toggling code (or clearing formatting) removes the whole span.

/** Whether the mark key of one character carries the code mark. */
export function hasCode(key: string): boolean {
  return key.split("+").includes("code");
}

/**
 * `[from, to)` over a block's characters (one mark key per character), grown
 * so no code span is split. Positions are offsets in the block's text.
 */
export function expandToCodeSpans(keys: readonly string[], from: number, to: number): { from: number; to: number } {
  let start = Math.max(0, Math.min(from, to));
  let end = Math.min(keys.length, Math.max(from, to));
  if (start === end) {
    // A caret strictly inside a span (or touching it from inside) selects it.
    if (start > 0 && start < keys.length && hasCode(keys[start - 1]) && hasCode(keys[start])) {
      while (start > 0 && hasCode(keys[start - 1])) start -= 1;
      while (end < keys.length && hasCode(keys[end])) end += 1;
    }
    return { from: start, to: end };
  }
  if (hasCode(keys[start])) while (start > 0 && hasCode(keys[start - 1])) start -= 1;
  if (hasCode(keys[end - 1])) while (end < keys.length && hasCode(keys[end])) end += 1;
  return { from: start, to: end };
}

/** The code span holding a caret at `at` (inside it or at either edge), or null. */
export function codeSpanAt(keys: readonly string[], at: number): { from: number; to: number } | null {
  let probe = -1;
  if (at < keys.length && hasCode(keys[at])) probe = at;
  else if (at > 0 && hasCode(keys[at - 1])) probe = at - 1;
  if (probe < 0) return null;
  let from = probe;
  let to = probe + 1;
  while (from > 0 && hasCode(keys[from - 1])) from -= 1;
  while (to < keys.length && hasCode(keys[to])) to += 1;
  return { from, to };
}

export type MarkAction =
  | { kind: "none" }
  | { kind: "stored" }
  | { kind: "range"; from: number; to: number };

/**
 * What a format command does. `mark` is the requested mark; `from`/`to` the
 * selection in block offsets. A caret toggles a stored mark, except code at a
 * caret inside a span, which removes the span. A selection touching code grows
 * to whole spans.
 */
export function planMark(keys: readonly string[], mark: string, from: number, to: number): MarkAction {
  if (from === to) {
    if (mark === "code") {
      const span = codeSpanAt(keys, from);
      if (span) return { kind: "range", ...span };
    }
    return { kind: "stored" };
  }
  const range = expandToCodeSpans(keys, from, to);
  if (range.from === range.to) return { kind: "none" };
  return { kind: "range", ...range };
}
