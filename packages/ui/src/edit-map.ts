// Maps editor positions inside one unit to note bytes, and turns the editor's
// changes into steps that the core plans into byte patches. It never parses
// Markdown: it aligns the core's inline text with the raw bytes of the note.
//
// Self-contained (no imports) so `node --experimental-strip-types --test` runs
// it directly. Only type syntax that type stripping supports is used here.

/** The inline tree of a unit, as the core sends it (see units.ts). */
type Inline =
  | { t: "text"; text: string; start: number; end: number }
  | { t: "code"; text: string; start: number; end: number }
  | { t: "strong" | "em" | "del" | "mark"; children: Inline[]; start: number; end: number }
  | { t: "link"; href: string; children: Inline[]; start: number; end: number }
  | { t: "wikilink"; target: string; label: string; start: number; end: number }
  | { t: "embed"; target: string; label: string; width?: number; height?: number; start: number; end: number }
  | { t: "image"; src: string; alt: string; start: number; end: number }
  | { t: "tag"; tag: string; start: number; end: number }
  | { t: "field"; key: string; value: string; start: number; end: number }
  | { t: "comment"; text: string; start: number; end: number }
  | { t: "footnote"; id: string; label: string; start: number; end: number }
  | { t: "math"; tex: string; display: boolean; start: number; end: number }
  | { t: "br"; start: number; end: number }
  /** Not from the core: a few characters shown for Markdown or HTML that stands for them. */
  | { t: "glyph"; text: string; start: number; end: number };

/** The parts of a unit this module reads. */
export type UnitLike = {
  kind: string;
  start: number;
  end: number;
  content_start: number;
  content_end: number;
  hash: string;
  inline: Inline[];
  listHeading?: number;
  ordered?: boolean;
  task?: { offset: number; checked: boolean } | null;
};

/** One editor step: replace `startUtf16..endUtf16` of the visible text inside the unit `unitHash`. */
export type Step = { unitHash: string; startUtf16: number; endUtf16: number; text: string };

/** One byte patch, as the core applies it. */
export type Patch = { startByte: number; endByte: number; replacement: string };

/** The editor's character for one inline atom (U+FFFC). */
export const ATOM = "￼";

/** The mark key of an atom: never equal to the key of any text. Marks around it follow after `+`. */
export const ATOM_KEY = "\u0000atom";

/** Whether a mark key is an atom's. */
export function isAtomKey(key: string | undefined): boolean {
  return key !== undefined && key.startsWith(ATOM_KEY);
}

/** The key of an atom inside `marks`. */
export function atomKey(marks: MarkSpec[]): string {
  const key = markKey(marks);
  return key ? `${ATOM_KEY}+${key}` : ATOM_KEY;
}

/** One mark on a run of text. */
export type MarkSpec = { type: "strong" | "em" | "del" | "mark" | "code" | "link"; href?: string };

/** A run of text with its marks, or one inline atom that the editor shows read-only. */
export type Piece =
  | { kind: "text"; text: string; marks: MarkSpec[] }
  | { kind: "atom"; node: Inline; marks?: MarkSpec[] };

/** The char span `[from, to)` and byte span `[start, end)` of one mark node. */
export type Container = {
  from: number;
  to: number;
  start: number;
  end: number;
  /** Syntax delimiters outside `start..end` (code spans): put back on a break. */
  syntaxStart?: number;
  syntaxEnd?: number;
  /** The mark, and where its opening delimiter ends and its closing one starts. */
  type?: MarkSpec["type"];
  href?: string;
  openEnd?: number;
  closeStart?: number;
  /** Part of a mark whose text was split: one of its delimiters is gone. */
  clipped?: boolean;
};

/**
 * The positions of one unit's text. `text` has one UTF-16 unit per character
 * (an atom is `ATOM`); `left[p]` and `right[p]` are the bytes around position
 * `p` (`NaN` inside a surrogate pair).
 */
export type CharMap = {
  text: string;
  marks: string[];
  left: number[];
  right: number[];
  containers: Container[];
  /** Where two blocks' texts were joined: only these bytes of the gap before position `at` are still text. */
  cuts?: { at: number; ranges: [number, number][] }[];
};

/** Error codes of this module. */
export class EditMapError extends Error {
  code: "invalid_offset" | "atom_inserted" | "overlap";

  constructor(code: "invalid_offset" | "atom_inserted" | "overlap") {
    super(code);
    this.code = code;
  }
}

const CR = 0x0d;
const LF = 0x0a;
const SPACE = 0x20;
const EDIT_LIMIT = 1500;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/** Decodes the UTF-8 bytes `start..end` (a BOM is kept). */
function decode(bytes: Uint8Array, start: number, end: number): string {
  return decoder.decode(bytes.subarray(start, end));
}

/** The byte length of the UTF-8 sequence that starts with `lead`. */
function seqLength(lead: number): number {
  if (lead < 0x80) return 1;
  if (lead < 0xe0) return 2;
  if (lead < 0xf0) return 3;
  return 4;
}

/** The code point of the UTF-8 sequence of `len` bytes at `i`. */
function codePointAt(bytes: Uint8Array, i: number, len: number): number {
  const b0 = bytes[i];
  if (len === 1) return b0;
  if (len === 2) return ((b0 & 0x1f) << 6) | (bytes[i + 1] & 0x3f);
  if (len === 3) return ((b0 & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f);
  return ((b0 & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f);
}

function isHigh(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLow(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** The canonical key of a set of marks: sorted by type, joined with `+`; `""` for none. */
export function markKey(marks: MarkSpec[]): string {
  return [...marks]
    .sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : 0))
    .map((mark) => (mark.type === "link" ? `link:${(mark.href ?? "").replace(/\+/g, "\u0001")}` : mark.type))
    .join("+");
}

/**
 * The editor position (UTF-16 units of the visible text, `\r\n` as one unit)
 * of a byte offset of the note. Throws `invalid_offset` past the end, inside
 * a UTF-8 sequence, or between `\r` and `\n`.
 */
export function utf16At(bytes: Uint8Array, byte: number): number {
  if (!Number.isInteger(byte) || byte < 0 || byte > bytes.length) throw new EditMapError("invalid_offset");
  let i = 0;
  let units = 0;
  while (i < byte) {
    if (bytes[i] === CR && bytes[i + 1] === LF) {
      i += 2;
      units += 1;
    } else {
      const len = seqLength(bytes[i]);
      units += len === 4 ? 2 : 1;
      i += len;
    }
  }
  if (i !== byte) throw new EditMapError("invalid_offset");
  return units;
}

/**
 * The byte offset of an editor position (the inverse of `utf16At`). Throws
 * `invalid_offset` past the end or inside a surrogate pair.
 */
export function byteAt(bytes: Uint8Array, utf16: number): number {
  if (!Number.isInteger(utf16) || utf16 < 0) throw new EditMapError("invalid_offset");
  let i = 0;
  let units = 0;
  while (units < utf16 && i < bytes.length) {
    if (bytes[i] === CR && bytes[i + 1] === LF) {
      i += 2;
      units += 1;
    } else {
      const len = seqLength(bytes[i]);
      units += len === 4 ? 2 : 1;
      i += len;
    }
  }
  if (units !== utf16) throw new EditMapError("invalid_offset");
  return i;
}

/** One raw character of a byte range: a UTF-16 unit with its bytes (`h`: 1 or 2 for a surrogate half). */
type Raw = { ch: string; s: number; e: number; h: 0 | 1 | 2 };

/** The raw characters of bytes `start..end`, one per UTF-16 unit; `\r\n` is one item. */
function rawItems(bytes: Uint8Array, start: number, end: number): Raw[] {
  const out: Raw[] = [];
  let i = start;
  while (i < end) {
    if (bytes[i] === CR && i + 1 < end && bytes[i + 1] === LF) {
      out.push({ ch: "\r\n", s: i, e: i + 2, h: 0 });
      i += 2;
      continue;
    }
    const len = seqLength(bytes[i]);
    const e = i + len;
    const cp = codePointAt(bytes, i, len);
    if (len === 4) {
      const v = cp - 0x10000;
      out.push({ ch: String.fromCharCode(0xd800 + (v >> 10)), s: i, e, h: 1 });
      out.push({ ch: String.fromCharCode(0xdc00 + (v & 0x3ff)), s: i, e, h: 2 });
    } else {
      out.push({ ch: String.fromCharCode(cp), s: i, e, h: 0 });
    }
    i = e;
  }
  return out;
}

/** The bytes one text unit covers. */
type Seg = { s: number; e: number; h: 0 | 1 | 2 };

/**
 * Aligns `text` with the raw bytes `start..end`, one segment per text unit, or
 * null when the text cannot be found in the raw bytes (in order).
 */
function align(bytes: Uint8Array, start: number, end: number, text: string): Seg[] | null {
  const raw = rawItems(bytes, start, end);
  const out: Seg[] = [];
  let i = 0;
  let j = 0;
  /** Two backslashes that stand for one: there are fewer of them in the text. In code there are as many. */
  const pair = (): boolean => {
    let [k, m] = [0, 0];
    while (raw[i + k]?.ch === "\\") k += 1;
    while (text[j + m] === "\\") m += 1;
    return k > 1 && m < k;
  };
  while (j < text.length) {
    if (i >= raw.length) return null;
    const want = text[j];
    const here = raw[i];
    if (want === "\\" && here.ch === want && pair()) {
      out.push({ s: here.s, e: raw[i + 1].e, h: raw[i + 1].h });
      i += 2;
    } else if (here.ch === want) {
      out.push({ s: here.s, e: here.e, h: here.h });
      i += 1;
    } else if (here.ch === "\\" && i + 1 < raw.length && raw[i + 1].ch === want) {
      out.push({ s: here.s, e: raw[i + 1].e, h: raw[i + 1].h });
      i += 2;
    } else if (want === " " && (here.ch === "\n" || here.ch === "\r\n")) {
      out.push({ s: here.s, e: here.e, h: 0 });
      i += 1;
    } else {
      // A raw character with no text: layout or syntax, skipped.
      i += 1;
      continue;
    }
    j += 1;
  }
  return out;
}

/** The accumulated char arrays of a map under construction. */
type Builder = {
  bytes: Uint8Array;
  pieces: Piece[];
  text: string[];
  marks: string[];
  right: number[];
  leftAfter: number[];
  containers: Container[];
  /** The unit is a quote: its lines start with `>`. */
  quote: boolean;
};

/** An empty builder over `bytes`. */
function newBuilder(bytes: Uint8Array, quote = false): Builder {
  return { bytes, pieces: [], text: [], marks: [], right: [], leftAfter: [], containers: [], quote };
}

/** Adds one atom character covering the node's bytes. */
function addAtom(b: Builder, node: Inline, marks: MarkSpec[] = []): void {
  b.pieces.push(marks.length > 0 ? { kind: "atom", node, marks: marks.slice() } : { kind: "atom", node });
  b.text.push(ATOM);
  b.marks.push(atomKey(marks));
  b.right.push(node.start);
  b.leftAfter.push(node.end);
}


/**
 * The bytes of a code span's content, without its backtick delimiters. A
 * Markdown node's range includes the delimiters, but neither the editor's text
 * nor a patch that edits that text may include them: replacing the whole node
 * range would eat the code span (and any marks around it).
 */
function codeContent(bytes: Uint8Array, node: { start: number; end: number }): { start: number; end: number } {
  let ticks = 0;
  while (node.start + ticks < node.end && bytes[node.start + ticks] === 0x60) ticks += 1;
  if (ticks === 0 || node.end - ticks < node.start + ticks) return { start: node.start, end: node.end };
  return { start: node.start + ticks, end: node.end - ticks };
}

/** Adds a text or code node: its aligned characters, or one atom when it cannot be aligned. */
/** The end of a line break at `start` with the next line's own layout: its indent, and a quote's `> `. */
function breakEnd(b: Builder, start: number): number {
  let at = start + (b.bytes[start] === CR ? 2 : 1);
  const spaces = (): void => { while (b.bytes[at] === 0x20 || b.bytes[at] === 0x09) at += 1; };
  spaces();
  while (b.quote && b.bytes[at] === 0x3e) { at += 1; spaces(); }
  return at;
}

/**
 * The line break between what was added last and `node`, in a quote: the core
 * gives it as the space after the next line's `>`, or not at all inside a mark.
 */
function quoteBreak(b: Builder, node: { start: number }): { start: number; end: number } | null {
  if (!b.quote || b.text.length === 0) return null;
  let at = Math.min(node.start, b.bytes.length);
  // Back over the opening delimiters' own line layout only.
  while (at > 0 && (b.bytes[at - 1] === 0x20 || b.bytes[at - 1] === 0x09 || b.bytes[at - 1] === 0x3e)) at -= 1;
  if (at === 0 || b.bytes[at - 1] !== LF) return null;
  at -= at > 1 && b.bytes[at - 2] === CR ? 2 : 1;
  const last = b.leftAfter[b.leftAfter.length - 1];
  if (last > at) return b.text[b.text.length - 1] === ATOM ? { start: last, end: breakEnd(b, at) } : null;
  return { start: at, end: breakEnd(b, at) };
}

/** Adds the line break before `node` when it is a quote's; returns the text left of the node. */
function addQuoteBreak(b: Builder, node: { start: number; text?: string }, marks: MarkSpec[]): string | undefined {
  const found = quoteBreak(b, node);
  if (!found) return node.text;
  const rest = node.text?.replace(/^ /, "");
  // Spaces the text goes on with are its own, not the break's.
  for (let own = /^ */.exec(rest ?? "")![0].length; own > 0 && b.bytes[found.end - 1] === SPACE; own -= 1) found.end -= 1;
  if (found.start === b.leftAfter[b.leftAfter.length - 1] && b.text[b.text.length - 1] === ATOM && b.bytes[found.start - 1] === LF) {
    // A hard break: the next line's `> ` belongs to it.
    b.leftAfter[b.leftAfter.length - 1] = found.end;
    return rest;
  }
  b.pieces.push({ kind: "text", text: " ", marks: marks.slice() });
  b.text.push(" ");
  b.marks.push(markKey(marks));
  b.right.push(found.start);
  b.leftAfter.push(found.end);
  return rest;
}

/** The end of the line break at `segs[j]`; spaces the text goes on with are the last ones before its next word, not the break's. */
function breakBefore(b: Builder, segs: Seg[], text: string, j: number): number {
  let end = breakEnd(b, segs[j].s);
  let own = /^ */.exec(text.slice(j + 1))![0].length;
  while (own > 0 && b.bytes[end - 1] === SPACE) {
    end -= 1;
    own -= 1;
    segs[j + 1 + own] = { s: end, e: end + 1, h: 0 };
  }
  return end;
}

function addText(b: Builder, node: Extract<Inline, { t: "text" | "code" }>, marks: MarkSpec[]): void {
  if (node.t === "text") {
    const text = addQuoteBreak(b, node, marks);
    if (text === "") return;
    if (text !== node.text) node = { ...node, text: text!, start: Math.max(node.start, b.leftAfter[b.leftAfter.length - 1]) };
  }
  const range = node.t === "code" ? codeContent(b.bytes, node) : node;
  const segs = align(b.bytes, range.start, range.end, node.text);
  if (!segs) {
    addAtom(b, node, marks.filter((mark) => mark.type !== "code"));
    return;
  }
  if (node.text.length > 0) b.pieces.push({ kind: "text", text: node.text, marks: marks.slice() });
  const key = markKey(marks);
  for (let j = 0; j < node.text.length; j += 1) {
    b.text.push(node.text[j]);
    b.marks.push(key);
    b.right.push(segs[j].h === 2 ? NaN : segs[j].s);
    const broken = node.text[j] === " " && node.t === "text" && (b.bytes[segs[j].s] === LF || b.bytes[segs[j].s] === CR);
    b.leftAfter.push(segs[j].h === 1 ? NaN : broken ? breakBefore(b, segs, node.text, j) : segs[j].e);
  }
}

/** Opens a container at the current char position; `close` sets its end. */
function open(b: Builder, node: Extract<Inline, { children: Inline[] }>): number {
  const first = node.children[0];
  const last = node.children[node.children.length - 1];
  b.containers.push({
    from: b.text.length, to: b.text.length, start: node.start, end: node.end,
    type: node.t, ...(node.t === "link" ? { href: node.href } : {}),
    openEnd: first ? first.start : node.start, closeStart: last ? last.end : node.end,
  });
  return b.containers.length - 1;
}

/** Closes the container opened at `index` at the current char position. */
function close(b: Builder, index: number): void {
  b.containers[index].to = b.text.length;
}

/** Walks inline nodes in order, adding pieces, characters and containers. */
function walk(b: Builder, nodes: Inline[], marks: MarkSpec[]): void {
  for (const node of nodes) {
    switch (node.t) {
      case "text":
        addText(b, node, marks);
        break;
      // A %%…%% comment (the %%>%% range marker included) is hidden in
      // reading mode: it contributes no character and no atom to the
      // editor, so its bytes cannot be typed over, deleted, or copied out.
      // The bytes stay in the note; edits elsewhere map past them by the
      // surrounding characters' byte ranges.
      case "comment":
        break;
      case "code": {
        addQuoteBreak(b, node, marks);
        // Track the content, not the delimiters: an edit inside the span
        // must leave the backticks (and any surrounding marks) in the bytes.
        const content = codeContent(b.bytes, node);
        const index = b.containers.push({
          from: b.text.length, to: b.text.length, start: content.start, end: content.end,
          syntaxStart: node.start, syntaxEnd: node.end, type: "code", openEnd: content.start, closeStart: content.end,
        }) - 1;
        addText(b, node, [...marks, { type: "code" }]);
        close(b, index);
        break;
      }
      case "strong":
      case "em":
      case "del":
      case "mark": {
        addQuoteBreak(b, node, marks);
        const index = open(b, node);
        walk(b, node.children, [...marks, { type: node.t }]);
        close(b, index);
        break;
      }
      case "link": {
        addQuoteBreak(b, node, marks);
        const index = open(b, node);
        walk(b, node.children, [...marks, { type: "link", href: node.href }]);
        close(b, index);
        break;
      }
      default:
        addQuoteBreak(b, node, marks);
        addAtom(b, node, marks);
    }
  }
}

/** Turns a builder into pieces and a map; `left[0]` and `right[n]` are the range ends. */
function finish(b: Builder, rangeStart: number, rangeEnd: number): { pieces: Piece[]; map: CharMap } {
  return {
    pieces: b.pieces,
    map: {
      text: b.text.join(""),
      marks: b.marks,
      left: [rangeStart, ...b.leftAfter],
      right: [...b.right, rangeEnd],
      containers: b.containers,
    },
  };
}

/** The unit a just-saved pending paragraph became: a shown text unit after `minByte` with the same visible or raw text. */
/**
 * True when a note has no shown content at all: no units, or only blank and
 * BOM units. The rich editor builds its empty caret (a pending paragraph)
 * into the document for exactly these notes, synchronously with the sync
 * that loads them, so a keystroke typed immediately after opening lands in
 * a node that already exists and already has the caret.
 */
export function isEmptyDocumentUnits(units: readonly { kind: string }[]): boolean {
  return units.every((unit) => unit.kind === "blank" || unit.kind === "bom");
}

/**
 * The editor pieces and the position map of one unit's inline tree. Text is
 * aligned with the raw bytes; a text node that cannot be aligned becomes one
 * read-only atom.
 */
export function buildUnit(bytes: Uint8Array, unit: UnitLike): { pieces: Piece[]; map: CharMap } {
  const b = newBuilder(bytes, unit.kind === "quote");
  walk(b, unit.inline, []);
  // An empty unit has nothing to anchor its caret: text typed into it belongs
  // after its markers. The core reports an empty quote's content from its
  // `>` ("> " is content 0..2), so inserting at content_start wrote the text
  // before the marker.
  if (b.text.length === 0) return finish(b, unit.content_end, unit.content_end);
  // A quote's own `> ` is no text either: what is typed first goes after it.
  const marker = unit.kind === "quote" ? /^[ \t]*>[ \t]?/.exec(decode(bytes, unit.content_start, unit.content_end))?.[0].length ?? 0 : 0;
  return readable(bytes, unit, finish(b, unit.content_start + marker, unit.content_end));
}

/** HTML tags that only dress the words between them. */
const HTML_TAGS = "u|ins|s|del|sub|sup|kbd|mark|small|b|strong|i|em|span|font|abbr|cite|q|br";
export const HTML = new RegExp(`<!--[\\s\\S]*?-->|</?(?:${HTML_TAGS})(?:\\s[^<>]*)?/?>`, "gi");
const ENTITY = /&(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|[A-Za-z][A-Za-z\d]{1,31});/g;
/** The end of a block that is not text: a block's own id, or a heading's closing marks. */
export const BLOCK_ID = /(?:^|\s+)\^[A-Za-z\d-]+\s*$/;
export const CLOSING_MARKS = /(?:^|\s+)#+\s*$/;
let entities: HTMLTextAreaElement | null = null;
function entityText(entity: string): string {
  if (typeof document === "undefined") return ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&nbsp;": "\u00a0" } as Record<string, string>)[entity] ?? entity;
  entities ??= document.createElement("textarea");
  entities.innerHTML = entity;
  return entities.value;
}

/** What a stretch of text stands for instead of itself: nothing (hidden), or a few characters or a break shown in its place. */
export type Reading = { from: number; to: number; tag?: string; node: Inline | null };

/** The HTML tags and entities in a text, as they read. */
export function readings(text: string): Reading[] {
  const found: Reading[] = [];
  if (text.includes("<")) for (const match of text.matchAll(HTML)) {
    const span = { from: match.index, to: match.index + match[0].length };
    found.push(/^<br/i.test(match[0]) ? { ...span, node: { t: "br", start: 0, end: 0 } } : { ...span, tag: match[0], node: null });
  }
  if (text.includes("&")) for (const match of text.matchAll(ENTITY)) {
    const shown = entityText(match[0]);
    if (shown !== match[0]) found.push({ from: match.index, to: match.index + match[0].length, node: { t: "glyph", text: shown, start: 0, end: 0 } });
  }
  return found.sort((a, b) => a.from - b.from);
}

const FENCE = /^[ \t]*(?:`{3,}[^`]*|~{3,}.*)$/;

/** A quote's line: its `>` markers, at most `limit` of them, and the words after them. */
export function quoteLine(line: string, limit = Infinity): { prefix: string; depth: number; words: string } {
  let words = line.replace(/\r$/, "");
  let depth = 0;
  let size = 0;
  for (let found; depth < limit && (found = (depth ? /^ {0,3}>[ \t]?/ : /^[ \t]*>[ \t]?/).exec(words)); depth += 1) {
    size += found[0].length;
    words = words.slice(found[0].length);
  }
  return { prefix: line.slice(0, size), depth, words };
}

/** The code block in force after `line` of a quote, as the line that opened it. It ends with the quote that holds it, too. */
export function fenceAfter(fence: string | null, line: string): string | null {
  if (fence !== null) {
    const open = quoteLine(fence);
    const own = quoteLine(line, open.depth);
    if (own.depth === open.depth) return closesFence(open.words, own.words) ? null : fence;
  }
  return FENCE.test(quoteLine(line).words) ? line.replace(/\r$/, "") : null;
}

/** Where the line `at` is in starts, after the mark some editors put at the start of a file. */
export function lineStart(bytes: Uint8Array, at: number): number {
  const start = at > 0 ? bytes.lastIndexOf(LF, at - 1) + 1 : 0;
  return start === 0 && at >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : start;
}

/** One line of a quote in the note's bytes. */
type QuotedLine = { start: number; end: number; next: number; depth: number; words: string;
  /** Where its `>` markers end, and where its text starts: after a list's or a heading's marker. */
  marker: number; text: number; sign: string; heading: boolean; code: boolean; fence: boolean };

function quotedLines(bytes: Uint8Array, unit: UnitLike): QuotedLine[] {
  const lines: QuotedLine[] = [];
  let fence: string | null = null;
  let start = lineStart(bytes, unit.content_start);
  while (start < unit.content_end || !lines.length) {
    const lf = bytes.indexOf(LF, start);
    const next = lf < 0 || lf >= unit.content_end ? unit.content_end : lf;
    const line = decode(bytes, start, next).replace(/\r$/, "");
    const after = fenceAfter(fence, line);
    const code = fence !== null && after === fence;
    const { prefix, depth, words } = quoteLine(line, code ? quoteLine(fence!).depth : Infinity);
    const own = { start, end: start + encoder.encode(line).length, next: next + 1, depth, words, marker: start + prefix.length, text: start + prefix.length,
      sign: "", heading: false, code, fence: !code && after !== fence };
    // A fence that ends with its quote leaves a line of text.
    if (own.fence && after === null && !closesFence(quoteLine(fence!).words, words)) own.fence = false;
    if (!code && !own.fence) {
      let rest = words;
      for (let list; (list = /^([ \t]*)[-*+] (?:\[([ !#-\/:-Za-z{-~])\] )?/.exec(rest));) {
        own.sign += "\u00a0".repeat(list[1].length) + (list[2] === undefined ? "• " : list[2] === " " ? "☐ " : "☑ ");
        const inner = quoteLine(` ${rest.slice(list[0].length)}`);
        own.text += list[0].length + Math.max(0, inner.prefix.length - 1);
        rest = inner.depth ? inner.words : "";
      }
      const heading = own.sign ? null : /^#{1,6} /.exec(words);
      if (heading) { own.heading = true; own.text += heading[0].length; }
    }
    lines.push(own);
    fence = after;
    start = next + 1;
  }
  return lines;
}

/**
 * A quote's text by its lines: the markers of quotes, lists, tasks, headings
 * and code at every depth are not text. The parser leaves them in what it
 * reports, or some of them, so each line starts where its bytes say. `code`
 * tells the characters of a code block.
 */
function quoteLayout(bytes: Uint8Array, unit: UnitLike, built: { pieces: Piece[]; map: CharMap }): { pieces: Piece[]; map: CharMap; code: boolean[] } {
  type Item = { char: string; piece: Piece; key: string; from: number; to: number; old: number; code: boolean };
  const { map } = built;
  const lines = quotedLines(bytes, unit);
  const chars = charsOf(built.pieces);
  const own: Item[][] = lines.map(() => []);
  const soft = new Map<number, number>();
  let at = 0;
  let kept = false;
  for (let i = 0; i < chars.length; i += 1) {
    const from = map.right[i];
    const item: Item = { ...chars[i], key: map.marks[i], from, to: map.left[i + 1], old: i, code: false };
    if (Number.isNaN(from)) { if (kept) own[at].push(item); continue; }
    kept = false;
    at = lines.findIndex((line) => from < line.next);
    if (at < 0) { at = lines.length - 1; continue; }
    const line = lines[at];
    if (line.code || line.fence || from < line.text) continue;
    if (item.char !== ATOM && item.to > line.end) { soft.set(at, i); continue; }
    if (from >= line.end) continue;
    kept = true;
    own[at].push(item);
  }
  const items: Item[] = [];
  const mark = (node: Inline, from: number, to: number) => items.push({ char: ATOM, piece: { kind: "atom", node, marks: [] }, key: ATOM_KEY, from, to, old: -1, code: false });
  let above = -1;
  lines.forEach((line, k) => {
    if (line.code) {
      let from = line.marker;
      for (const char of line.words) {
        const to = from + encoder.encode(char).length;
        for (let half = 0; half < char.length; half += 1) {
          own[k].push({ char: char[half], piece: { kind: "text", text: char[half], marks: [] }, key: "", from: half ? NaN : from, to: half + 1 < char.length ? NaN : to, old: -1, code: true });
        }
        from = to;
      }
    }
    if (!line.sign && (!own[k].length || !line.words.trim())) return;
    if (above >= 0) {
      // Blank lines and fences above it belong to the break before it.
      let first = k;
      while (first - 1 > above && (lines[first - 1].fence || !lines[first - 1].words.trim())) first -= 1;
      const from = lines[first - 1].end;
      const to = line.sign ? line.marker : line.text;
      const last = items[items.length - 1];
      const run = lines[above];
      const space = soft.get(above);
      if (last.char === ATOM && last.to > from) last.to = to;
      else if (space !== undefined && above === k - 1 && !line.sign && !line.heading && !run.heading && !line.code && !run.code && line.depth <= run.depth) {
        items.push({ ...chars[space], key: map.marks[space], from: Math.min(map.right[space], from), to, old: space, code: false });
      } else mark({ t: "br", start: 0, end: 0 }, from, to);
    }
    if (line.sign) mark({ t: "glyph", text: line.sign, start: 0, end: 0 }, line.marker, line.text);
    items.push(...own[k]);
    above = k;
  });
  const first = lines[0].start + quoteLine(decode(bytes, lines[0].start, lines[0].end), 1).prefix.length;
  const place = new Map(items.flatMap((item, i): [number, number][] => item.old < 0 ? [] : [[item.old, i]]));
  const next: CharMap = { ...map, text: items.map(({ char }) => char).join(""), marks: items.map(({ key }) => key),
    left: [first, ...items.map(({ to }) => to)], right: [...items.map(({ from }) => from), Math.max(map.right[chars.length], unit.content_end)],
    containers: map.containers.flatMap((each) => {
      let [from, to] = [each.from, each.to];
      while (from < to && !place.has(from)) from += 1;
      while (to > from && !place.has(to - 1)) to -= 1;
      return from < to ? [{ ...each, from: place.get(from)!, to: place.get(to - 1)! + 1 }] : [];
    }) };
  const pieces: Piece[] = [];
  for (const { char, piece } of items) addChar(pieces, char, piece);
  return { pieces, map: next, code: items.map(({ code }) => code) };
}

const charsOf = (pieces: Piece[]): { char: string; piece: Piece }[] => pieces.flatMap((piece): { char: string; piece: Piece }[] => piece.kind === "atom" ? [{ char: ATOM, piece }]
  : piece.text.split("").map((char) => ({ char, piece })));

function addChar(pieces: Piece[], char: string, piece: Piece): void {
  const last = pieces[pieces.length - 1];
  if (piece.kind === "text" && last?.kind === "text" && markKey(last.marks) === markKey(piece.marks)) last.text += char;
  else pieces.push(piece.kind === "text" ? { ...piece, text: char } : piece);
}

/** Takes the Markdown and HTML the parser leaves in a block's text out of what is shown; the bytes stay, as a comment's do. */
function readable(bytes: Uint8Array, unit: UnitLike, parsed: { pieces: Piece[]; map: CharMap }): { pieces: Piece[]; map: CharMap } {
  const laid = unit.kind === "quote" ? quoteLayout(bytes, unit, parsed) : null;
  const built = laid ? { pieces: laid.pieces, map: laid.map } : parsed;
  const { map } = built;
  const { text } = map;
  // Code shows its tags and entities as they are written.
  const plain = (from: number, to: number) => map.marks.slice(from, to).every((key, k) => !laid?.code[from + k] && !isAtomKey(key) && !marksOf(key)?.some((mark) => mark.type === "code"));
  const found = readings(text).filter(({ from, to }) => plain(from, to) && decode(bytes, map.right[from], map.left[to]) === text.slice(from, to));
  const atx = unit.listHeading || unit.kind === "heading" && /^\s*#/.test(decode(bytes, unit.start, unit.content_start));
  for (const end of [BLOCK_ID.exec(text), atx ? CLOSING_MARKS.exec(text) : null]) {
    if (end && end.index + end[0].length === text.length && plain(end.index, text.length)
      && decode(bytes, map.right[end.index], map.left[text.length]) === end[0]) found.push({ from: end.index, to: text.length, node: null });
  }
  if (!found.length) return built;
  found.sort((a, b) => a.from - b.from || a.to - b.to);
  const next: CharMap = { ...map, text: "", marks: [], left: [map.left[0]], right: [], containers: map.containers };
  const pieces: Piece[] = [];
  /** Every old position's place in the shown text. */
  const at: number[] = [];
  const chars = charsOf(built.pieces);
  const put = (char: string, piece: Piece, key: string, end: number) => {
    addChar(pieces, char, piece);
    next.text += char;
    next.marks.push(key);
    next.left.push(map.left[end]);
    next.right.push(map.right[end]);
  };
  next.right.push(map.right[0]);
  let i = 0;
  let hashes = -1;
  for (const reading of [...found, null]) {
    while (i < (reading ? reading.from : text.length)) {
      at[i] = next.text.length;
      put(chars[i].char, chars[i].piece, map.marks[i], i + 1);
      i += 1;
    }
    if (!reading || reading.from < i) continue;
    // A break in a quote is never bold: the mark would reach over its `>`.
    const marks = unit.kind === "quote" && reading.node?.t === "br" ? [] : chars[i].piece.marks ?? [];
    for (; i < reading.to; i += 1) at[i] = next.text.length;
    if (reading.node) put(ATOM, { kind: "atom", node: reading.node, marks }, atomKey(marks), i);
    else next.right[next.text.length] = map.right[i];
    if (atx && i === text.length && !reading.node && CLOSING_MARKS.test(text.slice(reading.from))) hashes = map.right[reading.from];
  }
  // Closing marks belong to the heading, not to its text: they never go where the text goes.
  if (hashes >= 0) next.right[next.text.length] = hashes;
  at[text.length] = next.text.length;
  next.containers = map.containers.map((each) => ({ ...each, from: at[each.from], to: at[each.to] }));
  return { pieces, map: next };
}

/** The tags hidden between a block's characters, as spans of its text to dress. */
export function dressed(bytes: Uint8Array, map: CharMap): { from: number; to: number; tag: string }[] {
  const open: { tag: string; from: number }[] = [];
  const spans: { from: number; to: number; tag: string }[] = [];
  map.left.forEach((left, at) => {
    const right = map.right[at];
    if (!(right - left > 2)) return;
    for (const [tag] of decode(bytes, left, right).matchAll(HTML)) {
      const name = /^<\/?([a-z]+)/i.exec(tag)?.[1].toLowerCase();
      if (!name) continue;
      if (tag[1] !== "/") { open.push({ tag: name, from: at }); continue; }
      const start = open.map((each) => each.tag).lastIndexOf(name);
      if (start < 0) continue;
      const [{ from }] = open.splice(start);
      if (from < at) spans.push({ from, to: at, tag: name });
    }
  });
  return spans;
}

/** Whether a code block's last line closes it: the opening line's own character, at least as often. */
export function closesFence(first: string, last: string): boolean {
  const open = /^\s*(`{3,}|~{3,})/.exec(first)?.[1];
  const close = /^\s*(`{3,}|~{3,})\s*$/.exec(last)?.[1];
  return !!open && !!close && close[0] === open[0] && close.length >= open.length;
}

/**
 * The opening fence, info string and body of a fence unit, as the preview
 * reads them: the body ends where a closing fence line starts, if the last line
 * is one. Byte offsets.
 */
export function fenceBody(
  bytes: Uint8Array,
  unit: UnitLike,
): { start: number; end: number; info: string; closed: boolean } {
  const cs = unit.content_start;
  const ce = unit.content_end;
  let firstLf = -1;
  for (let i = cs; i < ce; i += 1) {
    if (bytes[i] === LF) {
      firstLf = i;
      break;
    }
  }
  if (firstLf < 0) {
    const info = decode(bytes, cs, ce).replace(/^\s*(`{3,}|~{3,})/, "").trim();
    return { start: ce, end: ce, info, closed: false };
  }
  const info = decode(bytes, cs, firstLf).replace(/^\s*(`{3,}|~{3,})/, "").trim();
  let lastLf = -1;
  for (let i = ce - 1; i >= cs; i -= 1) {
    if (bytes[i] === LF) {
      lastLf = i;
      break;
    }
  }
  const bodyStart = firstLf + 1;
  const closed = closesFence(decode(bytes, cs, firstLf), decode(bytes, lastLf + 1, ce));
  if (closed) {
    // The body ends before the line break that precedes the closing fence:
    // that break belongs to the fence, as in the preview, so typing at the
    // end of the code goes before it and no empty last line shows.
    if (lastLf <= firstLf) return { start: bodyStart, end: bodyStart, info, closed: true };
    const end = bytes[lastLf - 1] === 0x0d ? lastLf - 1 : lastLf;
    return { start: bodyStart, end: Math.max(bodyStart, end), info, closed: true };
  }
  return { start: bodyStart, end: ce, info, closed: false };
}

/**
 * The plain-text map of raw bytes `start..end`: one character per character,
 * `\r\n` as one `\n`, no marks. Used for code block bodies.
 */
export function buildPlain(bytes: Uint8Array, start: number, end: number): { pieces: Piece[]; map: CharMap } {
  const b = newBuilder(bytes);
  for (const item of rawItems(bytes, start, end)) {
    b.text.push(item.ch === "\r\n" ? "\n" : item.ch);
    b.marks.push("");
    b.right.push(item.h === 2 ? NaN : item.s);
    b.leftAfter.push(item.h === 1 ? NaN : item.e);
  }
  const result = finish(b, start, end);
  if (b.text.length > 0) result.pieces.push({ kind: "text", text: result.map.text, marks: [] });
  return result;
}

/** A changed hunk: `[from, to)` of the old text becomes `[newFrom, newTo)` of the new. */
export type Change = { from: number; to: number; newFrom: number; newTo: number };

/**
 * Myers' edit script over two token arrays, as hunks `[x0, x1, y0, y1)`.
 * Above EDIT_LIMIT edits it gives one hunk over the changed middle.
 */
function edits(a: Int32Array, b: Int32Array): [number, number, number, number][] {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  const max = Math.min(n + m, EDIT_LIMIT);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return [[0, n, 0, m]];
  // Walk back through the trace to the matched runs [x, y, length].
  const common: [number, number, number][] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d -= 1) {
    const prev = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && prev[offset + k - 1] < prev[offset + k + 1]);
    const prevK = down ? k + 1 : k - 1;
    const prevX = prev[offset + prevK];
    const prevY = prevX - prevK;
    const startX = down ? prevX : prevX + 1;
    const startY = down ? prevY + 1 : prevY;
    if (x > startX) common.push([startX, startY, x - startX]);
    x = prevX;
    y = prevY;
  }
  if (x > 0) common.push([0, 0, x]);
  common.reverse();
  const out: [number, number, number, number][] = [];
  let ax = 0;
  let by = 0;
  for (const [cx, cy, length] of [...common, [n, m, 0] as [number, number, number]]) {
    if (cx > ax || cy > by) out.push([ax, cx, by, cy]);
    ax = cx + length;
    by = cy + length;
  }
  return out;
}

/**
 * The changed hunks from `oldText` (with marks) to `newText` (with marks), in
 * order and non-overlapping. Marks count: a mark-only difference is a change.
 * A hunk never splits a surrogate pair; hunks that touch are merged.
 */
export function changes(oldText: string, oldMarks: string[], newText: string, newMarks: string[]): Change[] {
  const ids = new Map<string, number>();
  const tokens = (text: string, marks: string[]): Int32Array => {
    const out = new Int32Array(text.length);
    for (let i = 0; i < text.length; i += 1) {
      const key = `${text.charCodeAt(i)}\u0000${marks[i]}`;
      let id = ids.get(key);
      if (id === undefined) {
        id = ids.size;
        ids.set(key, id);
      }
      out[i] = id;
    }
    return out;
  };
  const a = tokens(oldText, oldMarks);
  const b = tokens(newText, newMarks);
  const limit = Math.min(a.length, b.length);
  let pre = 0;
  while (pre < limit && a[pre] === b[pre]) pre += 1;
  let suf = 0;
  while (suf < limit - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf += 1;
  const middle = edits(a.subarray(pre, a.length - suf), b.subarray(pre, b.length - suf));

  const out: Change[] = [];
  for (const [x0, x1, y0, y1] of middle) {
    let from = x0 + pre;
    let to = x1 + pre;
    let newFrom = y0 + pre;
    let newTo = y1 + pre;
    // Keep surrogate pairs whole: widen over the common unit on each side.
    if (from > 0 && isLow(oldText.charCodeAt(from)) && isHigh(oldText.charCodeAt(from - 1))) {
      from -= 1;
      newFrom -= 1;
    }
    if (to > 0 && to < oldText.length && isHigh(oldText.charCodeAt(to - 1)) && isLow(oldText.charCodeAt(to))) {
      to += 1;
      newTo += 1;
    }
    const last = out[out.length - 1];
    if (last && from <= last.to) {
      last.to = Math.max(last.to, to);
      last.newTo = Math.max(last.newTo, newTo);
    } else {
      out.push({ from, to, newFrom, newTo });
    }
  }
  return out;
}

/** One change with its bytes in the old note, its editor text, its mark key and the bytes written. `text` is a contiguous part of `patchText`. */
export type Planned = { change: Change; startByte: number; endByte: number; text: string; key: string; patchText?: string };

/** The marks of a canonical key, or null for an atom key. */
export function marksOf(key: string): MarkSpec[] | null {
  if (key === ATOM_KEY) return null;
  if (isAtomKey(key)) return marksOf(key.slice(ATOM_KEY.length + 1));
  if (key === "") return [];
  return key.split("+").map((part): MarkSpec => part.startsWith("link:")
    ? { type: "link", href: part.slice(5).replace(/\u0001/g, "+") }
    : { type: part as MarkSpec["type"] });
}

/** The map with every byte moved by `delta`. */
export function shiftMap(map: CharMap, delta: number): CharMap {
  return {
    text: map.text,
    marks: map.marks,
    left: map.left.map((v) => v + delta),
    right: map.right.map((v) => v + delta),
    containers: map.containers.map((c) => {
      const moved: Container = { ...c, start: c.start + delta, end: c.end + delta };
      for (const key of ["syntaxStart", "syntaxEnd", "openEnd", "closeStart"] as const) if (c[key] !== undefined) moved[key] = c[key] + delta;
      return moved;
    }),
    ...(map.cuts ? { cuts: map.cuts.map(({ at, ranges }) => ({ at, ranges: ranges.map(([from, to]): [number, number] => [from + delta, to + delta]) })) } : {}),
  };
}

/**
 * The list prefix of a new item after an item whose prefix is `prefix`: the
 * indentation and bullet are kept, an ordered number goes up by one, and a task
 * box becomes unchecked (`[ ]`). Separators are kept as they were.
 */
export function continuation(prefix: string): string {
  const match = /^([ \t]*)([-*+]|\d+[.)])([ \t]+)(?:\[[ !#-\/:-Za-z{-~]\]([ \t]*))?/.exec(prefix);
  if (!match) return "- ";
  const [, indent, marker, separator, afterTask] = match;
  const digits = /^\d+/.exec(marker);
  const bullet = digits ? `${Number(digits[0]) + 1}${marker.slice(digits[0].length)}` : marker;
  const task = afterTask !== undefined ? `[ ]${afterTask}` : "";
  return `${indent}${bullet}${separator}${task}`;
}

/** A step over the bytes `start..end` of a unit. */
function stepAt(bytes: Uint8Array, unitHash: string, start: number, end: number, text: string): Step {
  return { unitHash, startUtf16: utf16At(bytes, start), endUtf16: utf16At(bytes, end), text };
}

/** A table operation. `row` is a cell row index (0 is the header); `column` a column index. */
export type TableOp =
  | { kind: "addRow" }
  | { kind: "addColumn" }
  | { kind: "removeRow"; row: number }
  | { kind: "removeColumn"; column: number };

/**
 * The step that writes a table cell. An empty cell's start is the byte after
 * its opening `|`; when a space sits there, the value goes after that space.
 */
export function cellStep(bytes: Uint8Array, unit: UnitLike, cell: { start: number; end: number }, value: string): Step {
  let start = cell.start;
  let end = cell.end;
  if (start === end && bytes[start] === SPACE) {
    start += 1;
    end += 1;
  }
  return stepAt(bytes, unit.hash, start, end, value);
}

/** The trimmed cell ranges of a delimiter row, relative to the line (ASCII only). */
function delimiterCells(line: string): { start: number; end: number }[] {
  const body = line.replace(/\r?\n$/, "");
  const bounds = [-1];
  for (let i = 0; i < body.length; i += 1) if (body[i] === "|") bounds.push(i);
  bounds.push(body.length);
  const segments: { from: number; to: number }[] = [];
  for (let s = 0; s + 1 < bounds.length; s += 1) segments.push({ from: bounds[s] + 1, to: bounds[s + 1] });
  if (body.trimStart().startsWith("|")) segments.shift();
  if (body.trimEnd().endsWith("|")) segments.pop();
  return segments.map(({ from, to }) => {
    let start = from;
    let end = to;
    while (start < end && body[start] === " ") start += 1;
    while (end > start && body[end - 1] === " ") end -= 1;
    return { start, end };
  });
}

/**
 * The step that replaces a whole table unit after a structural edit: add a body
 * row, remove a body row, add a column, or remove a column. Line endings are
 * kept. Null when nothing changes or the operation does not apply.
 */
export function tableStep(
  bytes: Uint8Array,
  unit: UnitLike & { cells: { start: number; end: number }[][] },
  op: TableOp,
): Step | null {
  const raw = decode(bytes, unit.start, unit.end);
  const lines: string[] = raw.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  if (lines.length < 2) return null;
  const eol = lines[0].endsWith("\r\n") ? "\r\n" : "\n";
  let text: string;
  switch (op.kind) {
    case "addRow": {
      const columns = unit.cells[0]?.length ?? 0;
      if (columns === 0) return null;
      const next = lines.slice();
      const row = `|${"   |".repeat(columns)}`;
      if (next[next.length - 1].endsWith("\n")) {
        next.push(`${row}${eol}`);
      } else {
        next[next.length - 1] += eol;
        next.push(row);
      }
      text = next.join("");
      break;
    }
    case "removeRow": {
      if (!Number.isInteger(op.row) || op.row < 1 || op.row >= unit.cells.length) return null;
      const line = op.row + 1;
      if (line >= lines.length) return null;
      text = lines.filter((_, i) => i !== line).join("");
      break;
    }
    case "addColumn": {
      text = lines
        .map((line, i) => {
          const ending = /\r?\n$/.exec(line)?.[0] ?? "";
          const body = line.slice(0, line.length - ending.length);
          const endsWithPipe = body.replace(/\s+$/, "").endsWith("|");
          let suffix: string;
          if (i === 1) suffix = endsWithPipe ? " --- |" : " | --- |";
          else suffix = endsWithPipe ? "   |" : " |   |";
          return `${body}${suffix}${ending}`;
        })
        .join("");
      break;
    }
    case "removeColumn": {
      const columns = unit.cells[0]?.length ?? 0;
      if (columns < 2 || !Number.isInteger(op.column) || op.column < 0 || op.column >= columns) return null;
      const column = op.column;
      const offset = (abs: number): number => decode(bytes, unit.start, abs).length;
      const cuts: [number, number][] = [];
      for (const row of unit.cells) {
        if (column > 0) {
          const prev = row[column - 1];
          const cur = row[column];
          if (prev && cur) cuts.push([offset(prev.end), offset(cur.end)]);
        } else if (row[0] && row[1]) {
          cuts.push([offset(row[0].start), offset(row[1].start)]);
        }
      }
      const base = lines[0].length;
      const delimiter = delimiterCells(lines[1]);
      if (column > 0) {
        if (delimiter[column - 1] && delimiter[column]) {
          cuts.push([base + delimiter[column - 1].end, base + delimiter[column].end]);
        }
      } else if (delimiter[0] && delimiter[1]) {
        cuts.push([base + delimiter[0].start, base + delimiter[1].start]);
      }
      cuts.sort((x, y) => y[0] - x[0]);
      let out = raw;
      for (const [s, e] of cuts) out = out.slice(0, s) + out.slice(e);
      text = out;
      break;
    }
    default:
      return null;
  }
  if (text === raw) return null;
  return stepAt(bytes, unit.hash, unit.start, unit.end, text);
}
