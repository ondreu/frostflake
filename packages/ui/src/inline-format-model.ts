// Rules for inline formatting around code spans (editor polish, finding 5).
// Self-contained so `node --experimental-strip-types` runs the tests directly.
//
// Obsidian behaviour: a code span is literal, so a mark can never start or end
// inside it. A selection that touches a code span grows to the whole span, and
// bold, italic and strikethrough leave it out: they go on the words around it
// (user, December 23). A note that has them around code (`**`code`**`) keeps
// them until they are taken off. With a bare caret inside a span, toggling code
// (or clearing formatting) removes the whole span.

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

/** The marks code is never given: it is literal text. */
export const NOT_IN_CODE: readonly string[] = ["strong", "em", "del"];

/**
 * What putting on or taking off `mark` changes in `[from, to)`: the ranges, in
 * block offsets, and which of the two it is. Code decides nothing while there
 * are other words, and is left out when the mark is put on.
 */
export function markRanges(keys: readonly string[], text: string, mark: string, from: number, to: number): { off: boolean; ranges: { from: number; to: number }[] } {
  const has = (at: number) => keys[at].split("+").includes(mark);
  const literal = NOT_IN_CODE.includes(mark);
  const counted: number[] = [];
  const words: number[] = [];
  for (let at = from; at < to; at += 1) {
    if (!text[at]?.trim()) continue;
    counted.push(at);
    if (!literal || !hasCode(keys[at])) words.push(at);
  }
  const deciding = words.length ? words : counted;
  if (deciding.length > 0 && deciding.every(has)) return { off: true, ranges: [{ from, to }] };
  if (!literal) return { off: false, ranges: from < to ? [{ from, to }] : [] };
  const ranges: { from: number; to: number }[] = [];
  for (let at = from; at < to; at += 1) {
    if (hasCode(keys[at])) continue;
    const last = ranges[ranges.length - 1];
    if (last?.to === at) last.to += 1; else ranges.push({ from: at, to: at + 1 });
  }
  return { off: false, ranges: ranges.filter((range) => text.slice(range.from, range.to).trim()) };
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
    // Strictly inside code: what is typed there is code.
    if (NOT_IN_CODE.includes(mark) && from > 0 && from < keys.length && hasCode(keys[from - 1]) && hasCode(keys[from])) return { kind: "none" };
    return { kind: "stored" };
  }
  const range = expandToCodeSpans(keys, from, to);
  if (range.from === range.to) return { kind: "none" };
  return { kind: "range", ...range };
}
