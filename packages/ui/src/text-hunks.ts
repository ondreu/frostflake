// Where two versions of a note differ, as byte ranges: several small ones, so
// a place between two changes keeps its own position. Pure, like history.ts.

/** `start..end` of the older bytes became `newStart..newEnd` of the newer ones. */
export type Hunk = { start: number; end: number; newStart: number; newEnd: number };

/** More lines than this on both sides (as a product) are one change. */
const MOST_CELLS = 400_000;

function linesOf(bytes: Uint8Array, start: number, end: number): number[] {
  const out = [start];
  for (let at = start; at < end; at += 1) if (bytes[at] === 10 && at + 1 < end) out.push(at + 1);
  out.push(end);
  return start === end ? [start] : out;
}

/** Whether a character goes on with this byte. */
const inside = (byte: number | undefined) => byte !== undefined && (byte & 0xc0) === 0x80;

/** The change inside `start..end` and `newStart..newEnd`, without what both ends share; whole characters only. */
function trimmed(a: Uint8Array, b: Uint8Array, hunk: Hunk): Hunk {
  let { start, end, newStart, newEnd } = hunk;
  while (start < end && newStart < newEnd && a[start] === b[newStart]) { start += 1; newStart += 1; }
  while (start > hunk.start && (inside(a[start]) || inside(b[newStart]))) { start -= 1; newStart -= 1; }
  while (end > start && newEnd > newStart && a[end - 1] === b[newEnd - 1]) { end -= 1; newEnd -= 1; }
  while (end < hunk.end && newEnd < hunk.newEnd && (inside(a[end]) || inside(b[newEnd]))) { end += 1; newEnd += 1; }
  return { start, end, newStart, newEnd };
}

/** What changed from `a` to `b`, in order, found line by line. */
export function hunksOf(a: Uint8Array, b: Uint8Array): Hunk[] {
  const whole = trimmed(a, b, { start: 0, end: a.length, newStart: 0, newEnd: b.length });
  if (whole.start === whole.end || whole.newStart === whole.newEnd) return whole.end - whole.start + whole.newEnd - whole.newStart ? [whole] : [];
  // Whole lines around the change, and the longest run of lines both have.
  let from = whole.start;
  while (from > 0 && a[from - 1] !== 10) from -= 1;
  let to = whole.end;
  while (to < a.length && !(a[to - 1] === 10 && b[whole.newEnd + to - whole.end - 1] === 10)) to += 1;
  const lines = linesOf(a, from, to);
  const newLines = linesOf(b, whole.newStart - (whole.start - from), whole.newEnd + to - whole.end);
  const n = lines.length - 1, m = newLines.length - 1;
  if (n * m > MOST_CELLS || n < 2 && m < 2) return [whole];
  // One character per byte, so equal text is equal bytes.
  const latin = new TextDecoder("latin1");
  const left = Array.from({ length: n }, (_unused, i) => latin.decode(a.subarray(lines[i], lines[i + 1])));
  const right = Array.from({ length: m }, (_unused, j) => latin.decode(b.subarray(newLines[j], newLines[j + 1])));
  const width = m + 1;
  const best = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) {
    best[i * width + j] = left[i] === right[j] ? best[(i + 1) * width + j + 1] + 1
      : Math.max(best[(i + 1) * width + j], best[i * width + j + 1]);
  }
  const out: Hunk[] = [];
  let i = 0, j = 0, i0 = 0, j0 = 0;
  const close = () => {
    const hunk = trimmed(a, b, { start: lines[i0], end: lines[i], newStart: newLines[j0], newEnd: newLines[j] });
    if (hunk.end > hunk.start || hunk.newEnd > hunk.newStart) out.push(hunk);
  };
  while (i < n && j < m) {
    if (left[i] === right[j]) { close(); i += 1; j += 1; i0 = i; j0 = j; }
    else if (best[(i + 1) * width + j] >= best[i * width + j + 1]) i += 1;
    else j += 1;
  }
  i = n; j = m;
  close();
  return out;
}

/** Where a byte of the older version is in the newer; inside what changed, the end of the change. */
export function movedBy(hunks: Hunk[], byte: number): number {
  let by = 0;
  for (const { start, end, newEnd } of hunks) {
    if (byte <= start) break;
    if (byte < end) return newEnd;
    by = newEnd - end;
  }
  return byte + by;
}

/** Both changes of `base`; where they touch, `mine` alone. */
export function preferMine(base: string, mine: string, theirs: string): string {
  const encoder = new TextEncoder();
  const [a, m, t] = [base, mine, theirs].map((text) => encoder.encode(text));
  const ours = hunksOf(a, m).map((hunk) => ({ ...hunk, own: true }));
  const all = [...ours, ...hunksOf(a, t).map((hunk) => ({ ...hunk, own: false }))].sort((x, y) => x.start - y.start || x.end - y.end);
  const parts: Uint8Array[] = [];
  let at = 0;
  for (let i = 0; i < all.length;) {
    let { end } = all[i];
    let next = i + 1;
    while (next < all.length && all[next].start <= end) { end = Math.max(end, all[next].end); next += 1; }
    const group = all.slice(i, next);
    const from = group.some(({ own }) => own) ? m : t;
    const side = group.filter(({ own }) => own === (from === m));
    const [first, last] = [side[0], side[side.length - 1]];
    parts.push(a.subarray(at, group[0].start), from.subarray(first.newStart - (first.start - group[0].start), last.newEnd + (end - last.end)));
    at = end;
    i = next;
  }
  parts.push(a.subarray(at));
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  parts.reduce((offset, part) => { out.set(part, offset); return offset + part.length; }, 0);
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(out);
}

/**
 * The note after "Keep mine": `mine` wins over `asked`, the version its banner
 * showed, and what `latest` holds since then is merged in. Null when that
 * touches the same words: nothing may go that the banner did not show, so it
 * is asked again with `latest`.
 */
export async function keptMine(base: string, mine: string, asked: string, latest: string,
  merge: ((base: string, ours: string, theirs: string) => Promise<{ clean: true; text: string } | { clean: false }>) | undefined): Promise<string | null> {
  const kept = preferMine(base, mine, asked);
  if (asked === latest) return kept;
  const merged = await merge?.(asked, kept, latest);
  return merged?.clean ? merged.text : null;
}
