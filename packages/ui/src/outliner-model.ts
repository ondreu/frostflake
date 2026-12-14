import { sliceBytes, utf8Length, type Patch } from "./units.ts";

// A block outliner over a Markdown list. Every operation plans byte patches:
// the caller writes them with editNote at the note's revision, so bytes outside
// the edited lines (BOM, CRLF, headings, blank lines, tail) never change.

export type OutlineLine = {
  index: number; start: number; end: number; indent: number; depth: number;
  marker: string; text: string; eol: string;
};
export type Outline = { lines: OutlineLine[]; byteLength: number };
export type OutlineOp = "indent" | "outdent" | "move-up" | "move-down" | "edit";

const LIST = /^([ \t]*)([-*+]|\d+[.)])([ \t]+)(.*)$/;

/** Parses only list lines; their byte offsets refer to the original source. */
export function parseOutline(source: string): Outline {
  const bom = source.startsWith("\uFEFF");
  const bytes = new TextEncoder().encode(source);
  const lines: OutlineLine[] = [];
  let offset = bom ? utf8Length("\uFEFF") : 0;
  let i = bom ? 1 : 0;
  while (i < source.length) {
    let j = i;
    while (j < source.length && source[j] !== "\n" && source[j] !== "\r") j++;
    const content = source.slice(i, j);
    let eol = "";
    if (source[j] === "\r" && source[j + 1] === "\n") { eol = "\r\n"; j += 2; }
    else if (j < source.length) { eol = source[j]; j += 1; }
    const matched = LIST.exec(content);
    if (matched && matched[4].trim()) {
      lines.push({
        index: lines.length, start: offset, end: offset + utf8Length(content),
        indent: matched[1].length, depth: Math.floor(matched[1].length / 2),
        marker: content.slice(matched[1].length, matched[4].length === 0 ? content.length : content.length - matched[4].length),
        text: matched[4], eol,
      });
    }
    offset += utf8Length(content) + utf8Length(eol);
    i = j;
  }
  return { lines, byteLength: bytes.length };
}

/** The item and every deeper line under it, up to the next item at the same depth. */
export function subtreeRange(lines: OutlineLine[], index: number): { first: number; last: number } {
  const depth = lines[index]?.depth ?? 0;
  let last = index;
  while (last + 1 < lines.length && lines[last + 1].depth > depth) last++;
  return { first: index, last };
}

function endOfBlock(source: string, lines: OutlineLine[], last: number): number {
  const line = lines[last];
  return line.eol ? line.end + utf8Length(line.eol) : line.end;
}

function leadingSpaces(source: string, line: OutlineLine): number {
  return /^ */.exec(sliceBytes(source, line.start, line.end))?.[0].length ?? 0;
}

/** Patches for one outline operation. Empty for a no-op such as outdent at depth zero. */
export function outlinePatches(source: string, op: OutlineOp, id: number, value?: string): Patch[] {
  const lines = parseOutline(source).lines;
  const line = lines[id];
  if (!line) return [];
  const range = subtreeRange(lines, id);
  const members = lines.slice(range.first, range.last + 1);
  if (op === "indent") {
    return members.map((entry) => ({ startByte: entry.start, endByte: entry.start, replacement: "  " }));
  }
  if (op === "outdent") {
    return members.flatMap((entry) => {
      const count = Math.min(2, leadingSpaces(source, entry));
      return count ? [{ startByte: entry.start, endByte: entry.start + count, replacement: "" }] : [];
    });
  }
  if (op === "edit") {
    const raw = sliceBytes(source, line.start, line.end);
    const prefix = /^[ \t]*[-*+]\d*[.)]*[ \t]*|^[ \t]*\d+[.)][ \t]*/.exec(raw)?.[0].length ?? 0;
    return [{ startByte: line.start + utf8Length(raw.slice(0, prefix)), endByte: line.end, replacement: value ?? "" }];
  }
  let other: number;
  if (op === "move-up") {
    other = -1;
    for (let i = id - 1; i >= 0; i--) if (lines[i].depth === line.depth) { other = i; break; }
    if (other < 0) return [];
  } else {
    other = -1;
    for (let i = id + 1; i < lines.length; i++) if (lines[i].depth === line.depth) { other = i; break; }
    if (other < 0) return [];
  }
  const otherRange = subtreeRange(lines, other);
  const first = Math.min(id, other);
  const start = lines[subtreeRange(lines, first).first].start;
  const end = endOfBlock(source, lines, Math.max(range.last, otherRange.last));
  const boundary = lines[Math.min(range.first, otherRange.first)].start;
  const secondStart = lines[Math.max(range.first, otherRange.first)].start;
  const one = sliceBytes(source, start, secondStart);
  const two = sliceBytes(source, secondStart, end);
  return [{ startByte: start, endByte: end, replacement: op === "move-up" ? two + one : two + one }];
}

/** Visible line indexes after folding and zooming (both view-only, no bytes change). */
export function visibleLines(lines: OutlineLine[], folded: number[], zoom: number | null): number[] {
  const range = zoom === null ? null : subtreeRange(lines, zoom);
  const hidden = new Set(folded);
  const stack: { id: number; depth: number }[] = [];
  const shown: number[] = [];
  for (const line of lines) {
    if (range && (line.index < range.first || line.index > range.last)) continue;
    while (stack.length && stack[stack.length - 1].depth >= line.depth) stack.pop();
    if (!stack.some((entry) => hidden.has(entry.id))) shown.push(line.index);
    stack.push({ id: line.index, depth: line.depth });
  }
  return shown;
}

/** Applies byte patches back to front so earlier offsets stay valid. */
export function applyOutlinePatches(source: string, patches: Patch[]): string {
  let result = source;
  for (const patch of [...patches].sort((a, b) => b.startByte - a.startByte)) {
    result = sliceBytes(result, 0, patch.startByte) + patch.replacement
      + sliceBytes(result, patch.endByte, utf8Length(result));
  }
  return result;
}
