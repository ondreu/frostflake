// Finding text in the open note. Pure, so `node --test` runs it.

/** `text` for comparing: no capitals, one kind of space, and every character where it was. */
export function folded(text: string): string {
  return Array.from({ length: text.length }, (_unused, at) => {
    const char = text[at];
    if (char === "\u00a0") return " ";
    const small = char.toLowerCase();
    return small.length === 1 ? small : char;
  }).join("");
}

/** Where `query` stands in `text`, one after another and none inside another. */
export function findText(text: string, query: string): { from: number; to: number }[] {
  const wanted = folded(query);
  if (!wanted.trim()) return [];
  const all = folded(text);
  const found: { from: number; to: number }[] = [];
  for (let at = all.indexOf(wanted); at >= 0; at = all.indexOf(wanted, at + wanted.length)) found.push({ from: at, to: at + wanted.length });
  return found;
}

/** The piece that holds character `at` of pieces that start at `starts`, and how far in it is. `end` prefers the piece that ends there. */
export function pieceAt(starts: readonly number[], at: number, end = false): { piece: number; offset: number } {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (end ? starts[middle] < at : starts[middle] <= at) low = middle; else high = middle - 1;
  }
  return { piece: low, offset: at - starts[low] };
}
