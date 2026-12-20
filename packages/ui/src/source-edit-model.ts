import { hunks } from "./units.ts";

/**
 * Rebases a Source-view edit onto a note that changed elsewhere meanwhile.
 * `base` is the visible text the user started from, `mine` what they typed,
 * `latest` the visible text now stored. When the two sets of changes touch
 * separate parts of the text, the result holds both; when they overlap or
 * touch, null (the caller shows both versions and lets the user choose).
 */
export function rebaseSourceEdit(base: string, mine: string, latest: string): string | null {
  if (mine === base) return latest;
  if (latest === base) return mine;
  const ours = hunks(base, mine);
  const theirs = hunks(base, latest);
  // Two changes conflict when they touch the same line, as in a line-based
  // merge: a character diff can place an inserted line a few characters into
  // the next one, and merging there would splice the two edits together.
  const lines = (hunk: { start: number; end: number }) => {
    const from = base.lastIndexOf("\n", hunk.start - 1) + 1;
    const next = base.indexOf("\n", hunk.end);
    return { from, to: next < 0 ? base.length : next };
  };
  for (const a of ours.map(lines)) {
    for (const b of theirs.map(lines)) {
      if (a.from <= b.to && b.from <= a.to) return null;
    }
  }
  const all = [...ours, ...theirs].sort((x, y) => x.start - y.start);
  let out = "";
  let cursor = 0;
  for (const change of all) {
    out += base.slice(cursor, change.start) + change.text;
    cursor = change.end;
  }
  return out + base.slice(cursor);
}

/** True when the text holds half of a surrogate pair (it would save as U+FFFD). */
export function hasLoneSurrogate(text: string): boolean {
  return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);
}
