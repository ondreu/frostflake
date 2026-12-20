// Tab and Shift+Tab in the rich editor (editor polish, finding 4): indent and
// outdent a list item or task with its children, as the outliner does, and
// indentation inside code blocks. Pure byte planning over the note's source:
// the caller writes the patches at the note's revision, so bytes outside the
// edited line starts never change. Self-contained for the Node unit tests.

export type IndentPatch = { startByte: number; endByte: number; replacement: string };

type Line = { start: number; end: number; next: number; ws: string; marker: string; list: boolean; blank: boolean };

const encoder = new TextEncoder();
const LIST = /^([ \t]*)([-*+]|\d+[.)])([ \t]+|$)/;

function bytes(text: string): number {
  return encoder.encode(text).length;
}

/** Every line with byte offsets (after a BOM), its leading whitespace and list marker. */
function lines(source: string): Line[] {
  const out: Line[] = [];
  let i = source.startsWith("\uFEFF") ? 1 : 0;
  let offset = i ? bytes("\uFEFF") : 0;
  while (i <= source.length) {
    let j = i;
    while (j < source.length && source[j] !== "\n" && source[j] !== "\r") j += 1;
    const content = source.slice(i, j);
    let k = j;
    if (source[k] === "\r" && source[k + 1] === "\n") k += 2;
    else if (k < source.length) k += 1;
    const match = LIST.exec(content);
    const start = offset;
    const end = start + bytes(content);
    const next = end + bytes(source.slice(j, k));
    out.push({
      start, end, next,
      ws: /^[ \t]*/.exec(content)?.[0] ?? "",
      marker: match ? match[2] + (match[3] || " ") : "",
      list: Boolean(match),
      blank: content.trim() === "",
    });
    if (k === i || k >= source.length) break;
    offset = next;
    i = k;
  }
  return out;
}

/** The visual column of leading whitespace (a tab counts as 4). */
function column(ws: string): number {
  let width = 0;
  for (const char of ws) width = char === "\t" ? width + 4 - (width % 4) : width + 1;
  return width;
}

/** The index of the line holding `byte`. */
function lineAt(all: Line[], byte: number): number {
  for (let index = 0; index < all.length; index += 1) {
    if (byte >= all[index].start && byte <= all[index].end) return index;
  }
  return -1;
}

/** The item and the deeper (or blank-then-deeper) lines under it. */
function subtree(all: Line[], index: number): number[] {
  const depth = column(all[index].ws);
  const members = [index];
  for (let i = index + 1; i < all.length; i += 1) {
    const line = all[i];
    if (line.blank) {
      const after = all.slice(i + 1).find((candidate) => !candidate.blank);
      if (after && column(after.ws) > depth) continue;
      break;
    }
    if (column(line.ws) <= depth) break;
    members.push(i);
  }
  return members;
}

/** The previous list line in the same list (blank lines allowed between), or -1. */
function previousItem(all: Line[], index: number): number {
  for (let i = index - 1; i >= 0; i -= 1) {
    if (all[i].blank) continue;
    if (all[i].list) return i;
    // A continuation line indented under an item still belongs to the list.
    if (column(all[i].ws) > 0) continue;
    return -1;
  }
  return -1;
}

export type IndentResult = { patches: IndentPatch[]; /** Bytes added (or removed) before the caret's line text. */ shift: number };

/**
 * Indent (`dir` 1) or outdent (`dir` -1) the list item holding `byte`, with its
 * children. A child aligns under its parent's text (`- ` → 2, `1. ` → 3); a
 * list indented with tabs keeps tabs. Indent needs an earlier item to nest
 * under; outdent stops at the left margin. Returns null when nothing applies.
 */
export function listIndent(source: string, byte: number, dir: 1 | -1): IndentResult | null {
  const all = lines(source);
  const index = lineAt(all, byte);
  if (index < 0 || !all[index].list) return null;
  const line = all[index];
  const depth = column(line.ws);
  const members = subtree(all, index);
  const tabs = line.ws.includes("\t") || (dir === 1 && previousItem(all, index) >= 0 && all[previousItem(all, index)].ws.includes("\t"));
  if (dir === 1) {
    const prev = previousItem(all, index);
    if (prev < 0) return null;
    // The nearest earlier item at this item's depth or shallower is its new parent.
    let parent = prev;
    while (parent >= 0 && column(all[parent].ws) > depth) parent = previousItem(all, parent);
    if (parent < 0 || column(all[parent].ws) < depth) return null;
    const target = tabs ? depth + 4 : column(all[parent].ws) + all[parent].marker.length;
    const add = tabs ? "\t" : " ".repeat(Math.max(1, target - depth));
    const patches = members.filter((i) => !all[i].blank)
      .map((i) => ({ startByte: all[i].start, endByte: all[i].start, replacement: add }));
    return { patches, shift: bytes(add) };
  }
  if (depth === 0) return null;
  let parent = previousItem(all, index);
  while (parent >= 0 && column(all[parent].ws) >= depth) parent = previousItem(all, parent);
  const target = parent >= 0 ? column(all[parent].ws) : 0;
  const remove = depth - target;
  const patches: IndentPatch[] = [];
  let shift = 0;
  for (const i of members) {
    const ws = all[i].ws;
    if (all[i].blank || !ws) continue;
    // Remove whole characters from the front until `remove` columns are gone.
    let cut = 0;
    let width = 0;
    while (cut < ws.length && width < remove) {
      width = ws[cut] === "\t" ? width + 4 - (width % 4) : width + 1;
      cut += 1;
    }
    if (!cut) continue;
    patches.push({ startByte: all[i].start, endByte: all[i].start + bytes(ws.slice(0, cut)), replacement: "" });
    if (i === index) shift = -bytes(ws.slice(0, cut));
  }
  return patches.length ? { patches, shift } : null;
}

/** The indentation a code block uses: a tab, or its smallest space run (2 or 4), tab by default. */
export function codeIndentUnit(code: string): string {
  let smallest = Infinity;
  for (const row of code.split("\n")) {
    if (row.startsWith("\t")) return "\t";
    const spaces = /^ +/.exec(row)?.[0].length ?? 0;
    if (spaces > 0 && row.trim()) smallest = Math.min(smallest, spaces);
  }
  if (smallest === Infinity) return "\t";
  return " ".repeat(smallest >= 4 ? 4 : 2);
}

/**
 * Shift+Tab in code: how many characters to remove from the start of the line
 * that begins at `lineStart` in `code` (one indent unit at most).
 */
export function codeOutdent(code: string, lineStart: number, unit: string): number {
  const rest = code.slice(lineStart);
  if (rest.startsWith("\t")) return 1;
  const spaces = /^ */.exec(rest)?.[0].length ?? 0;
  return Math.min(spaces, unit === "\t" ? 4 : unit.length);
}
