import { drawnAs } from "./annotate-shapes.ts";

// Marks for a PDF, as the standard annotations other programs read: what the
// PDF library is given to write, and the checks on what it wrote. All places
// are in the PDF's own space (points, up is up). Pure, so `node --test` runs it.

/** Four corners as a PDF names them: top left, top right, bottom left, bottom right of the text. */
export type Quad = [number, number, number, number, number, number, number, number];
export type PdfMark =
  | { kind: "highlight"; page: number; color: string; quads: Quad[]; text: string }
  /** `right` and `up` are one point long, as the reader sees the page: it may be turned. */
  | { kind: "note"; page: number; color: string; at: [number, number]; right: [number, number]; up: [number, number]; text: string }
  /** Strokes of one `group` were drawn in one go and are one annotation. */
  | { kind: "ink"; page: number; color: string; width: number; points: number[]; group: number };
/** An annotation already in the file, to be taken out. */
export type Removed = { id: string; popup?: string; page: number };
export type PdfMarks = { marks: PdfMark[]; removed: Removed[] };

export const NO_MARKS: PdfMarks = { marks: [], removed: [] };

const INK = 15;
const HIGHLIGHT = 9;
export const HIGHLIGHT_OPACITY = 0.45;

const rgb = (color: string): [number, number, number] => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)) as [number, number, number];

function boundsOf(points: ArrayLike<number>, room = 0): [number, number, number, number] {
  let [left, bottom, right, top] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let at = 0; at + 1 < points.length; at += 2) {
    left = Math.min(left, points[at]); right = Math.max(right, points[at]);
    bottom = Math.min(bottom, points[at + 1]); top = Math.max(top, points[at + 1]);
  }
  return [left - room, bottom - room, right + room, top + room];
}

/** A line rounded between its points, as the library takes one: a start, then curves of three places each. */
export function curves(points: number[]): number[] {
  const count = points.length / 2;
  const line = [NaN, NaN, NaN, NaN, points[0], points[1]];
  let [x, y] = [points[0], points[1]];
  const to = (cx: number, cy: number, ex: number, ey: number) => {
    line.push(x + (cx - x) * 2 / 3, y + (cy - y) * 2 / 3, ex + (cx - ex) * 2 / 3, ey + (cy - ey) * 2 / 3, ex, ey);
    [x, y] = [ex, ey];
  };
  for (let index = 1; index < count - 1; index += 1) {
    const [cx, cy] = [points[index * 2], points[index * 2 + 1]];
    to(cx, cy, (cx + points[index * 2 + 2]) / 2, (cy + points[index * 2 + 3]) / 2);
  }
  // A dot is a line of (almost) no length with round ends.
  const [ex, ey] = count === 1 ? [x + 0.01, y] : [points[count * 2 - 2], points[count * 2 - 1]];
  to((x + ex) / 2, (y + ey) / 2, ex, ey);
  return line;
}

/** The speech bubble of a note, its tip at `at`, as a start and curves. */
export function bubble(mark: { at: [number, number]; right: [number, number]; up: [number, number] }): number[] {
  return drawnAs(([x, y]) => [mark.at[0] + mark.right[0] * x + mark.up[0] * y, mark.at[1] + mark.right[1] * x + mark.up[1] * y]);
}

/** What the library's annotation storage is given to write these marks. */
export function storageOf({ marks, removed }: PdfMarks): Record<string, unknown>[] {
  const made: Record<string, unknown>[] = removed.map(({ id, popup, page }) => ({ id, deleted: true, pageIndex: page - 1, popupRef: popup ?? "" }));
  const groups = new Map<string, number[][]>();
  for (const mark of marks) {
    const shared = { color: rgb(mark.color), pageIndex: mark.page - 1, rotation: 0 };
    if (mark.kind === "highlight") {
      const all = mark.quads.flat();
      made.push({ ...shared, annotationType: HIGHLIGHT, opacity: HIGHLIGHT_OPACITY, quadPoints: all, rect: boundsOf(all),
        // The corners around, not across.
        outlines: mark.quads.map(([ax, ay, bx, by, cx, cy, dx, dy]) => [ax, ay, bx, by, dx, dy, cx, cy]) });
    } else if (mark.kind === "note") {
      const outline = bubble(mark);
      const rect = boundsOf(outline.slice(4));
      made.push({ ...shared, annotationType: HIGHLIGHT, opacity: 1, rect, outlines: { outline, points: [mark.at] }, popup: { contents: mark.text, rect } });
    } else {
      const key = `${mark.page} ${mark.color} ${mark.width} ${mark.group}`;
      const lines = groups.get(key);
      if (lines) { lines.push(mark.points); continue; }
      const strokes = [mark.points];
      groups.set(key, strokes);
      made.push({ ...shared, annotationType: INK, opacity: 1, thickness: mark.width,
        get paths() { return { lines: strokes.map(curves), points: strokes }; },
        get rect() { return boundsOf(strokes.flat(), mark.width / 2 + 1); } });
    }
  }
  // Getters above saw every stroke of the group only now.
  return made.map((entry) => ({ ...entry }));
}

/** How many annotations these marks become. */
export const countOf = (marks: PdfMarks) => storageOf(marks).filter((entry) => !entry.deleted).length;

const latin = (bytes: Uint8Array) => {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return text;
};

/**
 * The library writes no sticky notes, only drawn shapes with words. In what it
 * added after byte `from` each of those becomes a `Text` annotation, the
 * standard's own note. Nothing moves: every change is as long as what it
 * replaces, and the bytes before `from` are never touched. Returns how many.
 */
export function notesFromShapes(bytes: Uint8Array, from: number): number {
  const added = latin(bytes.subarray(from));
  const objects = new Map<string, { start: number; text: string }>();
  for (const found of added.matchAll(/(?:^|[\r\n])(\d+) (\d+) obj\s*<<[\s\S]*?(?=\r?\nendobj|\r?\nstream)/g)) {
    objects.set(`${found[1]} ${found[2]}`, { start: found.index, text: found[0] });
  }
  const write = (start: number, text: string) => { for (let at = 0; at < text.length; at += 1) bytes[from + start + at] = text.charCodeAt(at); };
  let made = 0;
  for (const { start, text } of objects.values()) {
    if (!/\/Type \/Annot\b/.test(text) || !text.includes("/IT /InkHighlight") || !text.includes("/Subtype /Ink")) continue;
    const next = text.replace("/Subtype /Ink", "/Subtype /Text").replace("/IT /InkHighlight", "/Name /Comment  ");
    if (next.length !== text.length) continue;
    write(start, next);
    made += 1;
    const look = objects.get(/\/AP\s*<<\s*\/N (\d+ \d+) R/.exec(text)?.[1] ?? "");
    // A note covers what is under it; as a highlighter it would mix with it.
    if (look) write(look.start, look.text.replace("/BM /Multiply", "/BM /Normal  "));
  }
  return made;
}

/** Whether `saved` is `original` with something added after it, and nothing else. */
export function onlyAdded(original: Uint8Array, saved: Uint8Array): boolean {
  if (saved.length <= original.length) return false;
  for (let at = 0; at < original.length; at += 1) if (saved[at] !== original[at]) return false;
  return true;
}

/** Whether the file carries a signature, which marks added after it do not carry. */
export function isSigned(bytes: Uint8Array): boolean {
  const wanted = [..."/ByteRange"].map((sign) => sign.charCodeAt(0));
  for (let at = bytes.indexOf(wanted[0]); at >= 0; at = bytes.indexOf(wanted[0], at + 1)) {
    if (wanted.every((code, index) => bytes[at + index] === code)) return true;
  }
  return false;
}

export type Box = { left: number; top: number; right: number; bottom: number };
export type Piece = Box & { page: number; text: string };

const sameLine = (a: Box, b: Box) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.bottom - a.top, b.bottom - b.top) * 0.5;

/** One box for each line of the marked words: small gaps between words are marked too, the one between two columns is not. */
export function linesOf(pieces: Box[]): Box[] {
  const lines: Box[] = [];
  for (const piece of pieces) {
    if (piece.right - piece.left < 0.01 || piece.bottom <= piece.top) continue;
    const last = lines.at(-1);
    const height = piece.bottom - piece.top;
    if (last && sameLine(last, piece) && piece.left - last.right < height * 1.5 && last.left - piece.right < height * 1.5) {
      last.left = Math.min(last.left, piece.left); last.right = Math.max(last.right, piece.right);
      last.top = Math.min(last.top, piece.top); last.bottom = Math.max(last.bottom, piece.bottom);
    } else lines.push({ left: piece.left, top: piece.top, right: piece.right, bottom: piece.bottom });
  }
  return lines;
}

/** The marked words as running text: a new line is a space, but a word cut by a hyphen stays together. */
export function textOf(pieces: Piece[]): string {
  let text = "";
  let last: Piece | undefined;
  for (const piece of pieces) {
    const apart = last && (last.page !== piece.page || !sameLine(last, piece) || piece.left - last.right > (piece.bottom - piece.top) * 0.2);
    if (apart && text && !/\s$/.test(text) && !/\p{L}[-\u00AD\u2010]$/u.test(text)) text += " ";
    text = text.replace(/\u00AD$/, "") + piece.text;
    if (piece.text.trim()) last = piece;
  }
  return text.replace(/\s+/g, " ").trim();
}
