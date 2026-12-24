import type { HighlightToken } from "./highlight.ts";

/** The colours of the text before a change, moved to where they belong after it, until the new ones are ready. */
export function movedTokens(tokens: HighlightToken[], before: string, after: string): HighlightToken[] {
  if (before === after) return tokens;
  const most = Math.min(before.length, after.length);
  let head = 0;
  while (head < most && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < most - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  const [cut, by] = [before.length - tail, after.length - before.length];
  return tokens.flatMap((token) => {
    if (token.to <= head) return [token];
    if (token.from >= cut) return [{ ...token, from: token.from + by, to: token.to + by }];
    // The change is inside this one: it keeps its colour, longer or shorter.
    return token.from <= head && token.to >= cut && token.to + by > token.from ? [{ ...token, to: token.to + by }] : [];
  });
}
