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
  // Two hunks conflict when their ranges overlap or meet (an insertion at
  // the edge of the other change counts: the order would be a guess).
  for (const a of ours) {
    for (const b of theirs) {
      if (a.start <= b.end && b.start <= a.end) return null;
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
