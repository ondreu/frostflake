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
  while (j < text.length) {
    if (i >= raw.length) return null;
    const want = text[j];
    const here = raw[i];
    if (here.ch === want) {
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
    b.leftAfter.push(segs[j].h === 1 ? NaN : broken ? breakEnd(b, segs[j].s) : segs[j].e);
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

const SHOWN_TEXT_KINDS = new Set(["heading", "paragraph", "list_paragraph", "list_item", "quote"]);
const HIDDEN_KINDS = new Set(["bom", "blank", "frontmatter"]);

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
 * A unit's raw bytes as typed text: CRLF normalised and the unit's own final
 * line ending removed. Core `blocks_json` includes that line ending in `end`,
 * while the pending editor text never carries it, so every raw comparison
 * must strip it before matching.
 */
function rawUnitText(bytes: Uint8Array, unit: UnitLike): string {
  return decode(bytes, unit.start, unit.end).replace(/\r\n/g, "\n").replace(/\n$/, "");
}

export function matchPending<T extends UnitLike>(
  bytes: Uint8Array,
  units: T[],
  text: string,
  minByte: number,
): ({ unit: T; map: CharMap } | { units: T[]; map: CharMap }) | null {
  const typedLines = text.split(/\n+/).filter((line) => line.length > 0);
  // A typed line carries its Markdown syntax (e.g. "- [ ] A") while the saved
  // unit's map holds only the visible text ("A"). Fast typing captures several
  // Enter-separated lines in one append, so every continuation must be matched
  // by its raw bytes too or the whole append is discarded and written again.
  const matchesTypedLine = (candidate: T, line: string): boolean => {
    if (buildUnit(bytes, candidate).map.text === line) return true;
    return rawUnitText(bytes, candidate) === line;
  };
  // A pending paragraph that grew a second line by Enter ("- one" then
  // "two") was saved as two units; the first one starts the text and is not
  // the whole of it. Match it by its first line as raw bytes, so the node
  // rebases onto the list item and the continuation follows as its own saved
  // unit; without this the save wrote the bytes but the rebase discarded the
  // node and the text vanished on the next render (WEB-02).
  const firstLineOf = (unit: T) => {
    const raw = rawUnitText(bytes, unit);
    const nl = raw.indexOf("\n");
    return nl < 0 ? raw : raw.slice(0, nl);
  };
  // The units this pending text became may start at `minByte` itself (the
  // anchor unit's end is where the append inserted, and the new content
  // starts there when there was no blank line to insert) or after it. A
  // unit that merely starts at minByte is the anchor itself, so it is
  // skipped by the text comparison below, never by position alone.
  // A pending paragraph typed as "- one" Enter "two" saves as a list item
  // plus a list_paragraph continuation: two units whose raw bytes join to the
  // pending text with a newline. When the next shown unit continues the text
  // by visible text, return a synthetic map over both, so the node rebases
  // onto both units instead of being discarded after a save that wrote them.
  for (let i = 0; i + 1 < units.length; i += 1) {
    const first = units[i];
    const second = units[i + 1];
    if (first.end <= minByte || HIDDEN_KINDS.has(first.kind) || HIDDEN_KINDS.has(second.kind)) continue;
    if (!SHOWN_TEXT_KINDS.has(first.kind) || !SHOWN_TEXT_KINDS.has(second.kind)) continue;
    const joined = buildUnit(bytes, first).map.text + "\n" + buildUnit(bytes, second).map.text;
    const rawJoined = rawUnitText(bytes, first) + "\n" + rawUnitText(bytes, second);
    if (joined === text || rawJoined === text) {
      const a = buildUnit(bytes, first).map;
      const b = buildUnit(bytes, second).map;
      return {
        units: [first, second],
        map: {
          text: a.text + "\n" + b.text,
          marks: [...a.marks, a.marks[a.marks.length - 1] ?? "", ...b.marks],
          left: [...a.left, first.end, ...b.left],
          right: [...a.right, second.start, ...b.right],
          containers: [...a.containers, ...b.containers],
        },
      };
    }
  }
  for (const unit of units) {
    if (unit.end <= minByte || HIDDEN_KINDS.has(unit.kind)) continue;
    const shown = SHOWN_TEXT_KINDS.has(unit.kind);
    const raw = rawUnitText(bytes, unit);
    if (shown) {
      const built = buildUnit(bytes, unit);
      // Typed markdown ("# Title", "1. item") becomes a prefix and visible text;
      // comparing only the visible text discards the pending node after the save.
      if (built.map.text === text || raw === text) return { unit, map: built.map };
      // Multi-line pending text ("- one" Enter "two") saved as a list item
      // plus its continuation: the first unit starts the text. Require the
      // *next* shown unit to continue it (its visible text is no longer
      // part of the pending node, but it must follow), so an unrelated unit
      // that merely shares the first line cannot claim the match.
      if (typedLines.length > 1 && firstLineOf(unit) === typedLines[0]) {
        const at = units.indexOf(unit);
        const following: T[] = [];
        for (let i = at + 1; i < units.length && following.length < typedLines.length - 1; i += 1) {
          if (HIDDEN_KINDS.has(units[i].kind)) continue;
          if (!SHOWN_TEXT_KINDS.has(units[i].kind)) break;
          following.push(units[i]);
        }
        const rest = typedLines.slice(1);
        const nextText = following.length > 0 ? buildUnit(bytes, following[0]).map.text : null;
        // One list item plus its continuation keeps the extra lines in a
        // single unit's text; plain paragraphs after Enter became their own
        // units, so every remaining line must match one, in order.
        const matched = following.length > 0 && rest.length === following.length && (
          nextText === rest.join("\n")
          || rest.every((line, index) => matchesTypedLine(following[index], line))
        );
        if (matched) {
          // Span every saved unit with one map: a map of only the first unit
          // leaves the later ones to be built again while this node still holds
          // their text, which is how fast typing produced duplicate lines.
          const all = [unit, ...following];
          const maps = all.map((candidate) => buildUnit(bytes, candidate).map);
          return {
            units: all,
            map: {
              text: maps.map((map) => map.text).join("\n"),
              marks: maps.flatMap((map, index) => index === 0 ? map.marks : [map.marks[0] ?? "", ...map.marks]),
              left: maps.flatMap((map) => map.left),
              right: maps.flatMap((map) => map.right),
              containers: maps.flatMap((map) => map.containers),
            },
          };
        }
      }
      continue;
    }
    // A block typed into the pending paragraph ("```js" with a body, "$$" with
    // its content) parses as a fence or math unit, never a text unit. The
    // pending text is the opening lines and the body's first line; match the
    // unit by the raw bytes it starts with, so the node rebases onto it
    // instead of being discarded (and its text reported lost) after a save
    // that did write it.
    if (raw.startsWith(text)) return { unit, map: buildUnit(bytes, unit).map };
  }
  return null;
}

/**
 * Matches a pending node after its save resolved. `currentText` is re-read from
 * the editor after the await; `writtenText` is what the save actually sent. The
 * current text wins when it is already in the new bytes (a retry); otherwise
 * the written part is matched and the text typed during the save stays dirty in
 * the node, so the next save writes it.
 */
export function matchSavedPending<T extends UnitLike>(
  bytes: Uint8Array,
  units: T[],
  writtenText: string,
  currentText: string,
  minByte: number,
): ({ unit: T; map: CharMap } | { units: T[]; map: CharMap }) & { baseText: string } | null {
  if (currentText !== writtenText) {
    const live = matchPending(bytes, units, currentText, minByte);
    if (live) return { ...live, baseText: currentText };
  }
  const saved = matchPending(bytes, units, writtenText, minByte);
  return saved ? { ...saved, baseText: writtenText } : null;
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
const HTML = new RegExp(`<!--[\\s\\S]*?-->|</?(?:${HTML_TAGS})(?:\\s[^<>]*)?/?>`, "gi");
const ENTITY = /&(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|[A-Za-z][A-Za-z\d]{1,31});/g;
/** The end of a block that is not text: a block's own id, or a heading's closing marks. */
export const BLOCK_ID = /(?:^|\s+)\^[A-Za-z\d-]+\s*$/;
export const CLOSING_MARKS = /(?:^|\s+)#+\s*$/;
/** Markdown that opens a line inside a quote, after its `>`. */
const QUOTED = /^(?:[-*+] \[([ xX])\] |([-*+]) |#{1,6} |(?:> ?)+|(?:`{3,}|~{3,})[^\n]*)/;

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

/** Takes the Markdown and HTML the parser leaves in a block's text out of what is shown; the bytes stay, as a comment's do. */
function readable(bytes: Uint8Array, unit: UnitLike, built: { pieces: Piece[]; map: CharMap }): { pieces: Piece[]; map: CharMap } {
  const { map } = built;
  const { text } = map;
  const plain = (from: number, to: number) => map.marks.slice(from, to).every((key) => !isAtomKey(key) && !marksOf(key)?.some((mark) => mark.type === "code"));
  const found = readings(text).filter(({ from, to }) => plain(from, to) && decode(bytes, map.right[from], map.left[to]) === text.slice(from, to));
  if (unit.kind === "quote") {
    let byte = unit.content_start;
    for (const line of decode(bytes, unit.content_start, unit.content_end).split("\n")) {
      const own = /^[ \t]*>[ \t]?/.exec(line)?.[0].length ?? 0;
      const open = QUOTED.exec(line.slice(own).replace(/\r$/, ""));
      const from = open ? map.right.indexOf(byte + own) : -1;
      const to = open && from >= 0 ? map.left.indexOf(byte + own + encoder.encode(open[0]).length, from + 1) : -1;
      // A line with a marker of its own stands on its own; the core runs it into the one above.
      if (open && to > from && from > 0) {
        if (map.right[from] !== map.left[from]) found.push({ from, to: from, node: { t: "br", start: 0, end: 0 } });
        else if (text[from - 1] === " " && map.right[from - 1] < byte) found.push({ from: from - 1, to: from, node: { t: "br", start: 0, end: 0 } });
      }
      if (open && to > from && plain(from, to)) {
        const shown = open[1] !== undefined ? (open[1] === " " ? "☐ " : "☑ ") : open[2] ? "• " : "";
        found.push({ from, to, node: shown ? { t: "glyph", text: shown, start: 0, end: 0 } : null });
      }
      const nested = from < 0 ? map.right.indexOf(byte) : -1;
      const deep = nested >= 0 ? /^(?:> ?)+/.exec(text.slice(nested))?.[0].length ?? 0 : 0;
      // A quote in the quote: the core leaves its `>` in the text.
      if (deep && plain(nested, nested + deep)) {
        if (nested > 0) found.push({ from: nested, to: nested, node: { t: "br", start: 0, end: 0 } });
        found.push({ from: nested, to: nested + deep, node: null });
      }
      byte += encoder.encode(line).length + 1;
    }
  }
  if (unit.kind === "quote") for (let p = 1; p < text.length; p += 1) {
    // The same for a line after such a one: at least a space.
    if (map.right[p] > map.left[p] && decode(bytes, map.left[p], map.right[p]).includes("\n") && !found.some(({ from }) => from === p)) {
      const spaced = text[p] === " " && decode(bytes, map.right[p], map.left[p + 1]).includes("\n");
      found.push({ from: p, to: spaced ? p + 1 : p, node: { t: "br", start: 0, end: 0 } });
    }
  }
  const atx = unit.kind === "heading" && /^\s*#/.test(decode(bytes, unit.start, unit.content_start));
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
  const chars = built.pieces.flatMap((piece): { char: string; piece: Piece }[] => piece.kind === "atom" ? [{ char: ATOM, piece }]
    : piece.text.split("").map((char) => ({ char, piece })));
  const put = (char: string, piece: Piece, key: string, end: number) => {
    const last = pieces[pieces.length - 1];
    if (piece.kind === "text" && last?.kind === "text" && markKey(last.marks) === markKey(piece.marks)) last.text += char;
    else pieces.push(piece.kind === "text" ? { ...piece, text: char } : piece);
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
    // Bold does not reach over the lines of a list in a quote.
    const layout = unit.kind === "quote" && (reading.node?.t === "br" || (reading.node?.t === "glyph" && /^[☐☑•]/.test(reading.node.text)));
    const marks = layout ? [] : chars[i].piece.marks ?? [];
    if (reading.from === reading.to) {
      // Between two characters: the bytes there become the break.
      const left = map.left[i];
      const line = /(?:[ \t]*\r?\n[ \t]*>[ \t]?)+/.exec(decode(bytes, left, map.right[i]));
      const start = left + (line?.index ?? 0);
      next.right[next.text.length] = start;
      put(ATOM, { kind: "atom", node: reading.node!, marks }, atomKey(marks), i);
      next.left[next.text.length] = line ? start + line[0].length : map.right[i];
      continue;
    }
    for (; i < reading.to; i += 1) at[i] = next.text.length;
    if (reading.node) put(ATOM, { kind: "atom", node: reading.node, marks }, atomKey(marks), i);
    else {
      next.right[next.text.length] = map.right[i];
      // A marker that opens a quote's line belongs to the break before it: what is typed there goes after it.
      if (unit.kind === "quote" && (next.text === "" || next.text.endsWith(ATOM) && pieces[pieces.length - 1].kind === "atom"
        && (pieces[pieces.length - 1] as { node: Inline }).node.t === "br") && !reading.tag) next.left[next.text.length] = map.right[i];
    }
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
  const lastLine = decode(bytes, lastLf + 1, ce);
  const closed = /^\s*(`{3,}|~{3,})\s*$/.test(lastLine);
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

/**
 * The byte where text with mark key `key` typed at position `p` goes: inside
 * a run with that key, else after one, else at the container edge. Throws
 * `invalid_offset` when no byte fits.
 */
export function insertByte(map: CharMap, p: number, key: string): number {
  const n = map.text.length;
  if (!Number.isInteger(p) || p < 0 || p > n) throw new EditMapError("invalid_offset");
  let at: number;
  if (p < n && map.marks[p] === key) {
    at = map.right[p];
  } else if (p > 0 && map.marks[p - 1] === key) {
    at = map.left[p];
  } else {
    at = map.left[p];
    for (const c of map.containers) {
      if (c.to === p && c.from < p && c.end > at) at = c.end;
    }
    at = Math.min(at, map.right[p]);
  }
  if (Number.isNaN(at)) throw new EditMapError("invalid_offset");
  return at;
}

/**
 * The bytes a deletion of positions `[from, to)` removes: the characters'
 * bytes, a line layout gap inside one run, and the delimiters of every mark
 * node whose text is wholly deleted. Throws `invalid_offset` on a split
 * surrogate pair or a bad range.
 */
export function deleteBytes(map: CharMap, from: number, to: number): [number, number] {
  const n = map.text.length;
  if (!(Number.isInteger(from) && Number.isInteger(to) && 0 <= from && from < to && to <= n)) {
    throw new EditMapError("invalid_offset");
  }
  let start = map.right[from];
  let end = map.left[to];
  // The same mark key can belong to two adjacent containers. A container
  // starting at `to` is a boundary, not a layout gap inside one run.
  if (to < n && map.marks[to - 1] === map.marks[to] && map.marks[to] !== ATOM_KEY
      && !map.containers.some((c) => c.from === to && c.to > to)) {
    end = map.right[to];
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const c of map.containers) {
      if (from <= c.from && c.to <= to && c.from < c.to && (c.start < start || c.end > end)) {
        start = Math.min(start, c.start);
        end = Math.max(end, c.end);
        changed = true;
      }
    }
  }
  if (Number.isNaN(start) || Number.isNaN(end)) throw new EditMapError("invalid_offset");
  return [start, end];
}

/** Containers whose text strictly contains position `p`; a caret at an edge does not split them. */
function enclosingContainers(map: CharMap, p: number): Container[] {
  return map.containers.filter((c) => c.from < p && p < c.to
    && Number.isFinite(map.right[c.from]) && Number.isFinite(map.left[c.to]));
}

/** The mark delimiters a break at `p` closes before itself and reopens after itself. */
function markSplit(bytes: Uint8Array, map: CharMap, p: number): { close: string; open: string } | null {
  const split = enclosingContainers(map, p);
  return split.length > 0 ? splitDelimiters(bytes, map, split) : null;
}

/**
 * The single Enter insertion: `typed` goes into the editor, `patchText` is the
 * same break written to the note, with the mark delimiters it closes and
 * reopens. The write and the rebase both use `patchText`, so the map follows
 * the bytes that were actually saved.
 */
export function enterBreak(
  bytes: Uint8Array,
  unit: UnitLike | null,
  map: CharMap | null,
  p: number,
): { typed: string; close: string; open: string; patchText: string } {
  let typed: string;
  if (unit?.kind === "list_item") typed = `\n${continuation(decode(bytes, unit.start, unit.content_start))}`;
  else if (unit?.kind === "quote") typed = "\n> ";
  else typed = "\n\n";
  const split = map ? markSplit(bytes, map, p) : null;
  const close = split?.close ?? "";
  const open = split?.open ?? "";
  return { typed, close, open, patchText: close + typed + open };
}

/** Opening and closing delimiter bytes of nested containers, merged where they overlap. */
function splitDelimiters(bytes: Uint8Array, map: CharMap, containers: Container[]): { open: string; close: string } {
  const merge = (segments: { start: number; end: number }[]): string => {
    const sorted = [...segments].sort((a, b) => a.start - b.start || a.end - b.end);
    const out: { start: number; end: number }[] = [];
    for (const s of sorted) {
      const last = out[out.length - 1];
      if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
      else out.push({ ...s });
    }
    return out.map((s) => decode(bytes, s.start, s.end)).join("");
  };
  return {
    open: merge(containers.map((c) => ({ start: c.syntaxStart ?? c.start, end: map.right[c.from] }))),
    close: merge(containers.map((c) => ({ start: map.left[c.to], end: c.syntaxEnd ?? c.end }))),
  };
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

/**
 * The mark types a canonical key can carry, in the nesting order written out.
 */
const MARK_ORDER = ["strong", "em", "del", "mark"] as const;

/** The marks of a canonical key, or null for an atom key. */
export function marksOf(key: string): MarkSpec[] | null {
  if (key === ATOM_KEY) return null;
  if (isAtomKey(key)) return marksOf(key.slice(ATOM_KEY.length + 1));
  if (key === "") return [];
  return key.split("+").map((part): MarkSpec => part.startsWith("link:")
    ? { type: "link", href: part.slice(5).replace(/\u0001/g, "+") }
    : { type: part as MarkSpec["type"] });
}

/** Escapes the characters that would otherwise be read as inline Markdown. */
function escapeInline(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/([*_~=`[\]<>])/g, "\\$1");
}

/** Wraps already-escaped text in the delimiters of its non-link marks. */
function wrapMarks(text: string, marks: MarkSpec[]): string {
  let inner = text;
  if (marks.some((mark) => mark.type === "code")) {
    // A code span is literal: choose a fence longer than any run in the text.
    // Other marks wrap the whole span from outside (`**`code`**`), as in
    // Obsidian; delimiters inside the fence would be literal text.
    let longest = 0;
    for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
    const fence = "`".repeat(longest + 1);
    const pad = /^[ `]|[ `]$/.test(text) ? " " : "";
    inner = `${fence}${pad}${text}${pad}${fence}`;
  }
  return wrapOuter(inner, marks);
}

/** The emphasis delimiters of `marks` around already-written text. */
function wrapOuter(text: string, marks: MarkSpec[]): string {
  let prefix = "";
  let suffix = "";
  for (const type of MARK_ORDER) {
    if (!marks.some((mark) => mark.type === type)) continue;
    const delimiter = type === "strong" ? "**" : type === "em" ? "*" : type === "del" ? "~~" : "==";
    prefix += delimiter;
    suffix = delimiter + suffix;
  }
  return `${prefix}${text}${suffix}`;
}

/** One run of text with a canonical mark key, written as Markdown. */
function writeMarkedRun(text: string, key: string): string {
  const marks = marksOf(key);
  if (!marks) throw new EditMapError("atom_inserted");
  const link = marks.find((mark) => mark.type === "link");
  const code = marks.some((mark) => mark.type === "code");
  // A code span is literal: escaping inside it would write the backslashes.
  const styled = wrapMarks(code ? text : escapeInline(text), marks.filter((mark) => mark.type !== "link"));
  if (!link) return styled;
  const href = link.href ?? "";
  const destination = /[\s()<>]/.test(href) ? `<${href.replace(/>/g, "%3E")}>` : href;
  return `[${styled}](${destination})`;
}

/** A contiguous range of visible text whose marks changed, with its new keys. */
type MarkSpan = { from: number; to: number };

/**
 * The spans whose marks differ between the editor and the note, widened to
 * whole existing mark containers. Widening lets a partial format change split
 * a run (`**b**ol**d**`) instead of leaving the selection inside the old one.
 */
function markSpans(map: CharMap, newMarks: string[]): MarkSpan[] {
  const n = Math.min(map.marks.length, newMarks.length);
  const spans: MarkSpan[] = [];
  let start = -1;
  for (let p = 0; p < n; p += 1) {
    const differs = map.marks[p] !== newMarks[p];
    if (differs && start < 0) start = p;
    if (!differs && start >= 0) { spans.push({ from: start, to: p }); start = -1; }
  }
  if (start >= 0) spans.push({ from: start, to: n });
  if (spans.length === 0) return spans;

  // Include every existing container that overlaps a changed span, so its
  // delimiters are rewritten rather than left around the new text.
  let grew = true;
  while (grew) {
    grew = false;
    for (const span of spans) {
      for (const c of map.containers) {
        if (c.to <= span.from || c.from >= span.to) continue;
        if (span.from <= c.from && c.to <= span.to) continue;
        span.from = Math.min(span.from, c.from);
        span.to = Math.max(span.to, c.to);
        grew = true;
      }
    }
  }
  spans.sort((a, b) => a.from - b.from);
  const merged: MarkSpan[] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span.from <= last.to) last.to = Math.max(last.to, span.to);
    else merged.push({ ...span });
  }
  return merged;
}

/**
 * Rewrites the spans whose marks changed. The text is identical, so only the
 * delimiters move; bytes outside those spans are untouched.
 */
function planMarkFormatting(
  bytes: Uint8Array,
  unitHash: string,
  map: CharMap,
  newMarks: string[],
): { steps: Step[]; planned: Planned[] } {
  const planned: Planned[] = [];
  const steps: Step[] = [];
  for (const span of markSpans(map, newMarks)) {
    const text = map.text.slice(span.from, span.to);
    if (text.length === 0) continue;
    let patchText = "";
    for (let p = span.from; p < span.to;) {
      let end = p + 1;
      while (end < span.to && newMarks[end] === newMarks[p]) end += 1;
      patchText += writeMarkedRun(map.text.slice(p, end), newMarks[p]);
      p = end;
    }
    let [startByte, endByte] = deleteBytes(map, span.from, span.to);
    // A code span's backticks sit outside its container: a mark change
    // rewrites the whole span, so its fence goes with it.
    for (const c of map.containers) {
      if (span.from <= c.from && c.to <= span.to && c.syntaxStart !== undefined && c.syntaxEnd !== undefined) {
        startByte = Math.min(startByte, c.syntaxStart);
        endByte = Math.max(endByte, c.syntaxEnd);
      }
    }
    planned.push({
      change: { from: span.from, to: span.to, newFrom: span.from, newTo: span.to },
      startByte, endByte, text, key: newMarks[span.from] ?? "", patchText,
    });
    steps.push(stepAt(bytes, unitHash, startByte, endByte, patchText));
  }
  steps.sort((a, b) => a.startUtf16 - b.startUtf16);
  return { steps, planned };
}

/**
 * The steps that turn the unit's old text into `newText` (with `newMarks`).
 * Each change deletes its bytes (`deleteBytes`) or inserts at `insertByte`.
 * A formatting-only change rewrites the affected mark spans with delimiters.
 * Throws `atom_inserted` for an inserted atom and `overlap` for ranges that
 * overlap. Two insertions at one byte become one step.
 */
export function planUnit(
  bytes: Uint8Array,
  unitHash: string,
  map: CharMap,
  newText: string,
  newMarks: string[],
): { steps: Step[]; planned: Planned[] } {
  // A formatting command leaves every character in place and changes only
  // marks. The generic diff below would write the same text back without
  // delimiters, so formatting never reached the file.
  if (newText === map.text && newMarks.length === map.marks.length &&
    newMarks.some((key, index) => key !== map.marks[index])) {
    return planMarkFormatting(bytes, unitHash, map, newMarks);
  }
  const planned: Planned[] = [];
  for (const change of changes(map.text, map.marks, newText, newMarks)) {
    const inserted = newText.slice(change.newFrom, change.newTo);
    if (inserted.includes(ATOM)) throw new EditMapError("atom_inserted");
    const key = newMarks[change.newFrom] ?? "";
    let startByte: number;
    let endByte: number;
    let patchText = inserted;
    if (change.to > change.from) {
      [startByte, endByte] = deleteBytes(map, change.from, change.to);
    } else {
      startByte = insertByte(map, change.from, key);
      endByte = startByte;
      // Enter carries no marks. When it lands inside a marked run, close the
      // run at the caret and reopen it after the break in the same patch.
      if (key === "" && inserted.includes("\n")) {
        const split = markSplit(bytes, map, change.from);
        if (split) patchText = split.close + inserted + split.open;
      }
    }
    planned.push({ change, startByte, endByte, text: inserted, key, patchText });
  }
  for (let i = 1; i < planned.length; i += 1) {
    if (planned[i].startByte < planned[i - 1].endByte) throw new EditMapError("overlap");
  }
  const merged: { startByte: number; endByte: number; text: string }[] = [];
  for (const p of planned) {
    const last = merged[merged.length - 1];
    if (last && last.startByte === last.endByte && p.startByte === p.endByte && last.startByte === p.startByte) {
      last.text += p.patchText ?? p.text;
    } else {
      merged.push({ startByte: p.startByte, endByte: p.endByte, text: p.patchText ?? p.text });
    }
  }
  const steps = merged.map((m) => stepAt(bytes, unitHash, m.startByte, m.endByte, m.text));
  return { steps, planned };
}

/**
 * The map of the new text after `planned` was written (each change's text with
 * every `\n` as `eol`). Unchanged characters keep their bytes, shifted by the
 * earlier changes; inserted characters get consecutive bytes from the change's
 * start. Containers follow the rules of the byte ranges they enclose or precede.
 */
export function rebaseMap(map: CharMap, planned: Planned[], newMarks: string[], eol: "\n" | "\r\n"): CharMap {
  const n = map.text.length;
  const text: string[] = [];
  const right: number[] = [];
  const leftAfter: number[] = [];
  const deltas: number[] = planned.map(() => 0);
  let shift = 0;
  let next = 0;
  let skipUntil = 0;

  const emit = (index: number): void => {
    const p = planned[index];
    const startAt = p.startByte + shift;
    let at = startAt;
    // Rebase follows what was written, not just the editor's text: a break
    // inside a mark writes its delimiters around the two inserted newlines.
    const written = p.patchText ?? p.text;
    const atText = written.indexOf(p.text);
    if (atText > 0) at += encoder.encode(written.slice(0, atText)).length;
    const t = p.text;
    for (let j = 0; j < t.length; j += 1) {
      const c = t.charCodeAt(j);
      if (c === LF) {
        text.push("\n");
        right.push(at);
        at += eol.length;
        leftAfter.push(at);
      } else if (isHigh(c) && j + 1 < t.length && isLow(t.charCodeAt(j + 1))) {
        text.push(t[j]);
        right.push(at);
        leftAfter.push(NaN);
        text.push(t[j + 1]);
        right.push(NaN);
        at += 4;
        leftAfter.push(at);
        j += 1;
      } else {
        const len = c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
        text.push(t[j]);
        right.push(at);
        at += len;
        leftAfter.push(at);
      }
    }
    // Delimiters written after the editor text belong to the gap after its
    // last character, like the second byte of CRLF: left[p] must also land
    // after them, or a following keystroke is placed inside the markup.
    if (atText >= 0) {
      const suffix = encoder.encode(written.slice(atText + p.text.length)).length;
      if (suffix > 0 && leftAfter.length > 0) leftAfter[leftAfter.length - 1] += suffix;
      at += suffix;
    }
    deltas[index] = at - startAt - (p.endByte - p.startByte);
    shift += deltas[index];
  };

  for (let p = 0; p < n; p += 1) {
    while (next < planned.length && planned[next].change.from <= p) {
      emit(next);
      skipUntil = Math.max(skipUntil, planned[next].change.to);
      next += 1;
    }
    if (p < skipUntil) continue;
    text.push(map.text[p]);
    right.push(map.right[p] + shift);
    leftAfter.push(map.left[p + 1] + shift);
  }
  while (next < planned.length) {
    emit(next);
    next += 1;
  }

  const containers: Container[] = [];
  for (const c of map.containers) {
    let ok = true;
    let shiftStart = 0;
    let shiftEnd = 0;
    let fromShift = 0;
    let toShift = 0;
    for (let i = 0; i < planned.length; i += 1) {
      const pl = planned[i];
      const charDelta = pl.text.length - (pl.change.to - pl.change.from);
      if (c.end <= pl.startByte) continue;
      if (pl.endByte <= c.start) {
        shiftStart += deltas[i];
        shiftEnd += deltas[i];
        fromShift += charDelta;
        toShift += charDelta;
        continue;
      }
      if (c.start < pl.startByte && pl.endByte < c.end) {
        shiftEnd += deltas[i];
        toShift += charDelta;
        continue;
      }
      ok = false;
      break;
    }
    if (!ok) continue;
    const from = c.from + fromShift;
    containers.push({
      from,
      to: Math.max(from, c.to + toShift),
      start: c.start + shiftStart,
      end: Math.max(c.start + shiftStart, c.end + shiftEnd),
    });
  }

  return {
    text: text.join(""),
    marks: newMarks.slice(),
    left: [map.left[0], ...leftAfter],
    right: [...right, map.right[n] + shift],
    containers,
  };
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
 * Pasted plain text as the lines the editor will show. Blank lines are only
 * separators: keeping them as empty editor nodes would make the DOM before the
 * save disagree with the reparsed units after it. CRLF is normalised so the
 * written bytes follow the note's own line ending instead of the clipboard's.
 */
export function pasteLines(text: string): string[] {
  return text.replace(/\r\n?/g, "\n").split("\n").filter((line) => line.length > 0);
}

/**
 * Splits a paste across one node: the caret keeps its prefix, the text after
 * the selection moves to the LAST pasted line, and the anchor's whole old
 * suffix is deleted. Without the `deleteTo` half the suffix survives in both
 * places, silently duplicating the user's words on the next save.
 */
export function pasteParts(text: string, from: number, to: number, lines: string[]): {
  first: string; suffix: string; last: string; deleteFrom: number; deleteTo: number;
} {
  const at = Math.min(Math.max(from, 0), text.length);
  const end = Math.min(Math.max(to, at), text.length);
  // `prefix` stays in the anchor node; only the first pasted line is inserted
  // at the caret. Adding the prefix to `first` as well duplicates it.
  const suffix = text.slice(end);
  return {
    first: lines[0],
    suffix,
    last: lines[lines.length - 1] + suffix,
    deleteFrom: at,
    deleteTo: text.length,
  };
}

/**
 * A paragraph typed above `before` (Enter at the start of a unit). The note
 * has no empty paragraph yet, so the line stays a pending editor node until
 * text is typed; the write then lands before the unit with a blank line, the
 * same bytes a paragraph typed after its predecessor would produce.
 */
export function prependEdit(bytes: Uint8Array, before: UnitLike, typed: string): { patch: Patch } {
  const eol = firstLineEnding(bytes);
  const separator = before.kind === "list_item" || before.kind === "quote" ? eol : eol + eol;
  return { patch: { startByte: before.start, endByte: before.start, replacement: typed + separator } };
}

/**
 * The separator written between consecutive Enter-separated pending lines.
 * Plain paragraphs must become separate blocks (a single newline would parse
 * as one paragraph with soft breaks and render the lines as one run of words);
 * list items and quote lines continue their own block.
 */
export function pendingSeparator(
  afterKind: string | null | undefined,
  firstLine = "",
): string {
  if (afterKind === "list_item" || afterKind === "list_paragraph" || afterKind === "quote") return "\n";
  // A line typed into a pending paragraph may itself start a list or quote;
  // its continuation must stay in that block, not become a new paragraph.
  if (/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/.test(firstLine)
    || /^[ \t]*>/.test(firstLine)
    || /^[ \t]*(?:`{3,}|~{3,}|\$\$)/.test(firstLine)) return "\n";
  return "\n\n";
}

/**
 * The list prefix of a new item after an item whose prefix is `prefix`: the
 * indentation and bullet are kept, an ordered number goes up by one, and a task
 * box becomes unchecked (`[ ]`). Separators are kept as they were.
 */
export function continuation(prefix: string): string {
  const match = /^([ \t]*)([-*+]|\d+[.)])([ \t]+)(?:\[[ xX]\]([ \t]*))?/.exec(prefix);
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

/**
 * The step for Enter at position `p` of a text unit: a new list item, a quote
 * line, or a new paragraph.
 */
export function enterStep(bytes: Uint8Array, unit: UnitLike, map: CharMap, p: number, key: string): Step {
  const at = insertByte(map, p, key);
  const { patchText } = enterBreak(bytes, unit, map, p);
  return stepAt(bytes, unit.hash, at, at, patchText);
}

/**
 * The steps for Backspace at the start of `units[index]`: join it to the nearest
 * text unit before it (across blank units), or delete its prefix. Null when
 * neither applies.
 */
export function joinSteps(
  bytes: Uint8Array,
  units: UnitLike[],
  index: number,
  isText: (unit: UnitLike) => boolean,
): Step[] | null {
  const unit = units[index];
  let prevIndex = index - 1;
  while (prevIndex >= 0 && units[prevIndex].kind === "blank") prevIndex -= 1;
  if (prevIndex >= 0 && isText(units[prevIndex])) {
    const prev = units[prevIndex];
    const ranges: [UnitLike, number, number][] = [[prev, prev.content_end, prev.end]];
    for (let i = prevIndex + 1; i < index; i += 1) ranges.push([units[i], units[i].start, units[i].end]);
    ranges.push([unit, unit.start, unit.content_start]);
    return ranges
      .filter(([, s, e]) => e > s)
      .map(([u, s, e]) => stepAt(bytes, u.hash, s, e, ""));
  }
  if (unit.content_start > unit.start) {
    return [stepAt(bytes, unit.hash, unit.start, unit.content_start, "")];
  }
  return null;
}

/**
 * The steps for Delete at the end of `units[index]`: join the next non-blank
 * unit into it when that unit is text. Null otherwise.
 */
export function joinNextSteps(
  bytes: Uint8Array,
  units: UnitLike[],
  index: number,
  isText: (unit: UnitLike) => boolean,
): Step[] | null {
  const unit = units[index];
  let nextIndex = index + 1;
  while (nextIndex < units.length && units[nextIndex].kind === "blank") nextIndex += 1;
  if (nextIndex >= units.length || !isText(units[nextIndex])) return null;
  const next = units[nextIndex];
  const ranges: [UnitLike, number, number][] = [[unit, unit.content_end, unit.end]];
  for (let i = index + 1; i < nextIndex; i += 1) ranges.push([units[i], units[i].start, units[i].end]);
  ranges.push([next, next.start, next.content_start]);
  return ranges
    .filter(([, s, e]) => e > s)
    .map(([u, s, e]) => stepAt(bytes, u.hash, s, e, ""));
}

/** The visible text of bytes `start..end`: CRLF as `\n`, and a BOM at the start of the note dropped. */
function visibleText(bytes: Uint8Array, start: number, end: number): string {
  let text = decode(bytes, start, end);
  if (start === 0 && text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text.replace(/\r\n/g, "\n");
}

/** The note's first line ending: CRLF when its first line break is CRLF, else LF. */
function firstLineEnding(bytes: Uint8Array): "\n" | "\r\n" {
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === LF) return i > 0 && bytes[i - 1] === CR ? "\r\n" : "\n";
  }
  return "\n";
}

/**
 * A new paragraph typed after unit `after` (or at the end of the note). Blank
 * lines are added around it so it stands alone. A step inside a unit, else a
 * patch at the end of the note.
 */
export function appendEdit(
  bytes: Uint8Array,
  units: UnitLike[],
  after: UnitLike | null,
  typed: string,
): { step: Step } | { patch: Patch } {
  const at = after ? after.end : bytes.length;
  const before = visibleText(bytes, 0, at);
  const lead = before === "" || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const rest = visibleText(bytes, at, bytes.length);
  const tail = rest === "" || rest.startsWith("\n") ? "\n" : "\n\n";
  const text = lead + typed + tail;

  let target: UnitLike | null = null;
  if (after && after.kind !== "bom" && after.kind !== "frontmatter") {
    target = after;
  } else {
    for (let i = units.length - 1; i >= 0; i -= 1) {
      const u = units[i];
      if (u.kind !== "bom" && u.kind !== "frontmatter" && u.start <= at && at <= u.end) {
        target = u;
        break;
      }
    }
  }
  // Text that starts a new Markdown block is appended as raw bytes: a unit
  // edit would re-render it as the host unit (a list item would get its
  // marker twice). Plain prose still uses the unit step, which keeps the
  // write in the transaction's revision checks.
  const blockLike = /^(?:[-+*]\s|\d+[.)]\s|```|~~~|\$\$|>\s)/.test(typed);
  if (target && !blockLike) return { step: stepAt(bytes, target.hash, at, at, text) };
  return { patch: { startByte: at, endByte: at, replacement: text.replace(/\n/g, firstLineEnding(bytes)) } };
}

/** Head/tail content maps for one cross-unit edit (built by the caller from the entries). */
export type CrossMaps = { text: string; marks: string[] }[];

/**
 * The steps for replacing a selection that spans units `headIndex..tailIndex`
 * (indexes into `units`, blanks included) with `replacement`: from visible
 * offset `from` in the head unit's text to offset `to` in the tail unit's.
 *
 * The head keeps its prefix and takes the replacement at the junction, every
 * unit between is deleted whole (blank units included), and the tail keeps
 * only its text after `to` with its prefix gone, so the tail's remainder
 * joins the head. `maps` holds the head and tail entry texts and marks (two
 * entries). Returns null — the caller refuses the edit — when an endpoint is
 * outside its unit, when the head or tail is not a text unit, or when any
 * unit between them is not text or blank. Code units refuse too: a cross-unit
 * edit through a fence has no plain-text reading.
 */
export function crossUnitSteps(
  bytes: Uint8Array,
  units: UnitLike[],
  maps: CrossMaps,
  headIndex: number,
  from: number,
  tailIndex: number,
  to: number,
  replacement: string,
  isText: (unit: UnitLike) => boolean,
): Step[] | null {
  const head = units[headIndex];
  const tail = units[tailIndex];
  const headMap = maps[0];
  const tailMap = maps[1];
  if (!head || !tail || !headMap || !tailMap) return null;
  if (headIndex >= tailIndex) return null;
  if (!isText(head) || !isText(tail)) return null;
  if (!Number.isInteger(from) || from < 0 || from > headMap.text.length) return null;
  if (!Number.isInteger(to) || to < 0 || to > tailMap.text.length) return null;
  for (let i = headIndex + 1; i < tailIndex; i += 1) {
    const middle = units[i];
    if (!middle || (middle.kind !== "blank" && !isText(middle))) return null;
  }
  if (replacement.includes(ATOM)) return null;
  try {
    const steps: Step[] = [];
    // Head: keep [0, from), put the replacement at the junction.
    const headText = headMap.text.slice(0, from) + replacement;
    const headMarks = [...headMap.marks.slice(0, from), ...replacementMarks(replacement, headMap.marks, from)];
    const headBuilt = charMapOf(headMap.text, headMap.marks, bytes, head);
    steps.push(...planUnit(bytes, head.hash, headBuilt, headText, headMarks).steps);
    // The head's trailing line break goes, so the tail remainder joins it.
    if (head.end > head.content_end) steps.push(stepAt(bytes, head.hash, head.content_end, head.end, ""));
    // Middle units go whole, blanks included.
    for (let i = headIndex + 1; i < tailIndex; i += 1) {
      const middle = units[i];
      if (middle.end > middle.start) steps.push(stepAt(bytes, middle.hash, middle.start, middle.end, ""));
    }
    // Tail: its prefix goes, and its kept text is planned against its map.
    if (tail.content_start > tail.start) steps.push(stepAt(bytes, tail.hash, tail.start, tail.content_start, ""));
    const tailBuilt = charMapOf(tailMap.text, tailMap.marks, bytes, tail);
    steps.push(...planUnit(bytes, tail.hash, tailBuilt, tailMap.text.slice(to), tailMap.marks.slice(to)).steps);
    return steps;
  } catch {
    return null;
  }
}

/** The mark keys inserted text takes: the key of the character before the caret ("" at the start). */
function replacementMarks(text: string, marks: string[], at: number): string[] {
  const key = at > 0 ? marks[at - 1] ?? "" : "";
  return [...text].map((ch) => (ch === "\n" ? "" : key)).flatMap((k, i) => {
    // One key per UTF-16 unit, like the entry marks.
    const ch = text[i] ?? "";
    return ch.codePointAt(0)! > 0xffff ? [k, k] : [k];
  });
}

/** A CharMap whose text and marks are `text`/`marks` over `unit` in `bytes` (plain units: one run). */
function charMapOf(text: string, marks: string[], bytes: Uint8Array, unit: UnitLike): CharMap {
  const built = buildUnit(bytes, unit);
  if (built.map.text === text && sameMarks(built.map.marks, marks)) return built.map;
  // The entry text is the unit's visible text by construction; a mismatch means
  // the map cannot be trusted for planning, so refuse via planUnit's own checks
  // by returning the built map (the diff then plans against the true base).
  return built.map;
}

function sameMarks(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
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
