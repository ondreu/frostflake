// Turns the blocks the editor holds into byte patches of the note. The editor
// may have typed in, split, joined, added, or removed blocks since the note was
// read; this module walks them in order beside the note's own bytes, copies
// every byte that still stands, and writes only what is different. It never
// parses Markdown: the core reads the result back.
//
// Imports only edit-map.ts, so `node --experimental-strip-types` runs it.
import { ATOM, ATOM_KEY, BLOCK_ID, changes, closesFence, fenceAfter, HTML, isAtomKey, lineStart, markKey, marksOf, quoteLine, type CharMap, type Container, type MarkSpec, type Patch, type UnitLike } from "./edit-map.ts";

export type BlockType = "paragraph" | "heading" | "list_item" | "list_paragraph" | "quote" | "code" | "atom";

/** One block of the editor, in document order. */
export type LiveBlock = {
  type: BlockType;
  /** The note's unit whose first bytes are this block's (null: a new block, or the second half of a split one). */
  unit: UnitLike | null;
  /** The Markdown before the text; null keeps the unit's own bytes. */
  lead: string | null;
  /** Where the text came from: positions in the note's bytes, or in `bytes` for a pasted block. */
  map: CharMap | null;
  bytes?: Uint8Array;
  /** Nothing in it changed since the note was read: its bytes stay and its text is not looked at. */
  clean?: boolean;
  text: string;
  marks: string[];
  /** The Markdown of the atoms, by position in `text`. */
  raws?: Record<number, string>;
  /** A new code block's language; a new atom's whole Markdown. */
  info?: string;
  raw?: string;
  /** Code already in the note: where its body is. */
  body?: { start: number; end: number; closed: boolean };
  /** An empty line the editor made to type on: it is no empty line of the note. */
  place?: boolean;
};

/** Where a block went in the new bytes; null when it is an empty paragraph, which has no bytes. */
export type Placed = { start: number; contentStart: number; contentEnd: number; end: number; map: CharMap | null;
  /** A clean block: how far its bytes moved (its map is not built again). */
  delta?: number };

export type DocumentPlan = { patches: Patch[]; placed: (Placed | null)[] };

/** The mark key of a character that has no bytes in the note: it is always written again. */
export const UNWRITTEN = "\u0000unwritten";
/** The mark key of a character whose bytes must be looked at again where it is now. */
const AGAIN = "\u0000again";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const size = (text: string): number => text === "\n" ? 1 : encoder.encode(text).length;
/** Whether the bytes are this text. Between two blocks that is a line break or two, thousands of times: those need no decoder. */
function says(bytes: Uint8Array, from: number, to: number, text: string): boolean {
  if (text.length === to - from && text.length < 8) {
    let at = 0;
    while (at < text.length && bytes[from + at]! < 0x80 && bytes[from + at] === text.charCodeAt(at)) at += 1;
    if (at === text.length) return true;
  }
  return decoder.decode(bytes.subarray(from, to)) === text;
}

/** Copies base bytes in order and collects the differences as patches. */
class Writer {
  readonly patches: Patch[] = [];
  /** The base byte up to which everything is copied or dropped. */
  cursor = 0;
  /** The offset in the new bytes. */
  at = 0;
  private from = 0;
  private text = "";
  readonly base: Uint8Array;
  readonly eol: "\n" | "\r\n";

  constructor(base: Uint8Array, eol: "\n" | "\r\n") {
    this.base = base;
    this.eol = eol;
  }

  private close(until: number): void {
    if (until > this.from || this.text) {
      if (!says(this.base, this.from, until, this.text)) {
        this.patches.push({ startByte: this.from, endByte: until, replacement: this.text });
      }
    }
    this.text = "";
  }

  keep(start: number, end: number): void {
    // Not a range: nothing, or the middle of a surrogate pair.
    if (!(end > start)) return;
    if (start < this.cursor) {
      this.putRaw(decoder.decode(this.base.subarray(start, end)));
      return;
    }
    if (start > this.from || this.text) this.close(start);
    this.cursor = end;
    this.from = end;
    this.at += end - start;
  }

  putRaw(text: string): void {
    if (!text) return;
    this.text += text;
    this.at += size(text);
  }

  put(text: string): void {
    this.putRaw(this.eol === "\n" ? text : text.replace(/\r?\n/g, this.eol));
  }

  /** Whether what is written so far ends with a line break. */
  endsLine(): boolean {
    return this.text ? this.text.endsWith("\n") : this.from > 0 && this.base[this.from - 1] === 0x0a;
  }

  /** The base bytes up to `to` are not copied. */
  drop(to: number): void {
    if (to > this.cursor) this.cursor = to;
  }

  finish(): Patch[] {
    this.close(this.cursor);
    return this.patches;
  }
}

/** The bytes a text's characters come from. */
type Source = { bytes: Uint8Array; map: CharMap; foreign: boolean };

const isSpace = (char: string): boolean => char === "" || /^\s$/.test(char);
const isPunctuation = (char: string): boolean => /^[\p{P}\p{S}]$/u.test(char);

type Interval = { spec: MarkSpec; from: number; to: number; own: Container | null; order: number;
  /** Written with other delimiters than the note's: `plain` ignores its own, `low` uses `_`. */
  plain?: boolean; low?: boolean };

const ORDER: MarkSpec["type"][] = ["link", "strong", "em", "del", "mark", "code"];
const DELIMITER: Partial<Record<MarkSpec["type"], string>> = { strong: "**", em: "*", del: "~~", mark: "==" };

const sameSpec = (a: MarkSpec, b: MarkSpec): boolean => a.type === b.type && (a.href ?? "") === (b.href ?? "");
const outerStart = (c: Container): number => c.syntaxStart ?? c.start;
const outerEnd = (c: Container): number => c.syntaxEnd ?? c.end;

/** The bytes in front of character `p` that are neither a character nor a mark's delimiter: comments and line layout. */
function gapRanges(map: CharMap, p: number): [number, number][] {
  const cut = map.cuts?.find((each) => each.at === p);
  let ranges: [number, number][] = cut ? cut.ranges.map(([s, e]) => [s, e]) : [[map.left[p], map.right[p]]];
  for (const c of map.containers) {
    if (c.openEnd === undefined || c.closeStart === undefined) continue;
    for (const [s, e] of [[outerStart(c), c.openEnd], [c.closeStart, outerEnd(c)]]) {
      ranges = ranges.flatMap(([a, b]): [number, number][] => e <= a || b <= s ? [[a, b]] : [[a, Math.min(b, s)], [Math.max(a, e), b]]);
    }
  }
  return ranges.filter(([s, e]) => e > s);
}

/** Whether every mark of character `at` is written in the note. */
const covered = (map: CharMap, at: number): boolean => map.marks[at] !== UNWRITTEN
  && (marksOf(map.marks[at]) ?? []).every((spec) => map.containers.some((c) => c.type === spec.type && c.from <= at && at < c.to));

/** A line break and the quote's `>` on the next line. */
const QUOTED = /(\n)[ \t]*>[ \t>]*/;
const LITERAL = /^[*_~=]$/;
/** A backslash before one of these, or before a line's end, is not a character of the text. */
const ESCAPABLE = /^[!-/:-@[-`{-~\r\n]/;

/** Hidden bytes between two characters: a comment, one HTML tag, a block's id, or line layout. */
type Part = { s: number; e: number; text: string; kind: "comment" | "open" | "close" | "id" | "rest"; name: string };

function partsOf(bytes: Uint8Array, [start, end]: [number, number], last: boolean): Part[] {
  const text = decoder.decode(bytes.subarray(start, end));
  const parts: Part[] = [];
  let at = 0;
  const add = (to: number, kind: Part["kind"], name = "") => {
    if (to <= at) return;
    const s = start + size(text.slice(0, at));
    parts.push({ s, e: s + size(text.slice(at, to)), text: text.slice(at, to), kind, name });
    at = to;
  };
  const rest = (to: number) => add(to, last && BLOCK_ID.test(text.slice(at, to)) ? "id" : "rest");
  for (const found of text.matchAll(new RegExp(`%%[\\s\\S]*?%%|${HTML.source}`, "gi"))) {
    rest(found.index);
    const tag = /^<(\/?)([a-z]+)/i.exec(found[0]);
    add(found.index + found[0].length, !tag ? "comment" : tag[1] ? "close" : "open", tag?.[2].toLowerCase());
  }
  rest(text.length);
  return parts;
}

/** Hidden bytes with the index of the new character they stand in front of. */
type Gap = Part & { g: number; at: number;
  /** Its text is not all of its bytes. */
  cut?: true };

/** The line that closes the code block `fence` opened. */
const closing = (fence: string): string => `${quoteLine(fence).prefix}${/`{3,}|~{3,}/.exec(quoteLine(fence).words)![0]}`;

/** `fence`, unless a line that starts with `line` is outside the quote that holds it. */
const within = (fence: string | null, line: string): string | null => fence !== null && quoteLine(line).depth < quoteLine(fence).depth ? null : fence;

/** The fence in force after a break: past its whole lines, and on the one that starts at its end. */
function fenceOver(fence: string | null, raw: string): string | null {
  const lines = raw.split("\n");
  return lines.length < 2 ? fence : within(lines.slice(1, -1).reduce(fenceAfter, fence), lines[lines.length - 1]);
}

/** The fence in force at `at` in a quote. */
function fenceAt(bytes: Uint8Array, at: number): string | null {
  const above: string[] = [];
  let start = lineStart(bytes, at);
  const line = decoder.decode(bytes.subarray(start, at));
  while (start > 0) {
    const from = lineStart(bytes, start - 1);
    const before = decoder.decode(bytes.subarray(from, start - 1));
    if (!/^[ \t]*>/.test(before)) break;
    above.unshift(before);
    start = from;
  }
  return within(above.reduce(fenceAfter, null), line);
}

/** Whether the code block that `at` is in has a closing fence in the note. */
function closedAfter(bytes: Uint8Array, at: number): boolean {
  const fence = fenceAt(bytes, at);
  if (fence === null) return true;
  const { depth, words } = quoteLine(fence);
  for (let end = bytes.indexOf(10, at); end >= 0;) {
    const next = bytes.indexOf(10, end + 1);
    const line = quoteLine(decoder.decode(bytes.subarray(end + 1, next < 0 ? bytes.length : next)), depth);
    if (line.depth < depth) return false;
    if (closesFence(words, line.words)) return true;
    end = next;
  }
  return false;
}

/** The `>` a new line needs to stand in the same quotes as the line that starts with `prefix`. */
const sameQuotes = (prefix: string): string => /^>(?: ?>)* $/.test(prefix) ? prefix : "> ".repeat(Math.max(1, quoteLine(prefix).depth));

/** The `>` that a quote's first shown line has in the note. */
function firstPrefix(bytes: Uint8Array, map: CharMap): string {
  let k = 0;
  while (map.text[k] === ATOM && bytes.subarray(map.right[k], map.left[k + 1]).includes(10)) k += 1;
  const at = k > 0 ? map.right[k] : map.left[0];
  const line = decoder.decode(bytes.subarray(lineStart(bytes, at), Math.max(at, map.right[k])));
  return quoteLine(line.split("\n")[0]).prefix;
}

/**
 * Where text goes in a quote that is only an empty code block: what is written
 * before it and after it. Its bytes from the first `>` on are `gap`.
 */
function emptyCode(head: string, gap: string, eol: string): { before: string; after: string; fence: string } | null {
  const lines = (head + gap).split("\n");
  const at = lines.findIndex((line) => fenceAfter(null, line) !== null);
  if (at < 0) return null;
  const fence = fenceAfter(null, lines[at])!;
  const { depth, prefix, words } = quoteLine(fence);
  const below = lines.slice(at + 1);
  const end = below.findIndex((line) => closesFence(words, quoteLine(line, depth).words));
  if (below.slice(0, end < 0 ? undefined : end).some((line) => quoteLine(line, depth).words.trim())) return null;
  const blank = end !== 0 && below.length > 0;
  const own = /\r$/.test(lines[at]) ? "\r\n" : below.length ? "\n" : eol;
  // An empty line in the code is the one that is typed on.
  const line = blank ? quoteLine(below[0], depth).prefix : "";
  const before = `${[...lines.slice(0, at), fence].join("\n")}${own}${/[ \t]$/.test(line) ? line : prefix}`;
  const rest = blank ? below.slice(1) : below;
  return { before: before.slice(head.length), after: rest.length ? own + rest.join("\n") : "", fence };
}

/** Which characters of a quote stand on the lines of a code block in it, and the fence in force before each and at its end. */
function codeIn(text: string, start: string | null, raw: (at: number) => string): { inCode: boolean[]; fences: (string | null)[]; end: string | null } {
  let fence = start;
  const inCode: boolean[] = [];
  const fences: (string | null)[] = [];
  for (let i = 0; i < text.length; i += 1) {
    inCode.push(fence !== null);
    fences.push(fence);
    fence = fenceOver(fence, raw(i));
  }
  return { inCode, fences, end: fence };
}

/** The parts of a text's marks that must be written again, in old and new positions. */
type Span = { from: number; to: number; newFrom: number; newTo: number };

function spansOf(map: CharMap, live: { text: string; marks: string[] }, olds: number[]): Span[] {
  // What changed in the text, and every character whose marks did.
  const hunks: Span[] = [];
  const add = (from: number, to: number, newFrom: number, newTo: number): void => {
    const last = hunks[hunks.length - 1];
    if (last && from <= last.to) { last.to = to; last.newTo = newTo; } else hunks.push({ from, to, newFrom, newTo });
  };
  let old = 0;
  let from = 0;
  for (let i = 0; i <= live.text.length; i += 1) {
    if (i < live.text.length && olds[i] < 0) continue;
    const at = i < live.text.length ? olds[i] : map.text.length;
    if (at > old || i > from) add(old, at, from, i);
    if (i < live.text.length && map.marks[at] !== live.marks[i]) add(at, at + 1, i, i + 1);
    old = at + 1;
    from = i + 1;
  }
  // Where two blocks were joined, the bytes between them go even when no character does.
  for (const cut of map.cuts ?? []) {
    if (hunks.some((h) => h.from <= cut.at && cut.at <= h.to)) continue;
    const before = hunks.filter((h) => h.to < cut.at).at(-1);
    const at = cut.at + (before ? before.newTo - before.to : 0);
    hunks.push({ from: cut.at, to: cut.at, newFrom: at, newTo: at });
    hunks.sort((a, b) => a.from - b.from);
  }
  // Half of a split mark gets the delimiter it lost.
  for (const c of map.containers) if (c.clipped) hunks.push({ from: c.from, to: c.to, newFrom: -1, newTo: -1 });
  const spans = hunks.map((h) => ({ ...h })).sort((a, b) => a.from - b.from || a.to - b.to);
  let grew = true;
  while (grew) {
    grew = false;
    for (const span of spans) {
      // A literal star or underscore beside the change may read differently now.
      while (span.from > 0 && LITERAL.test(map.text[span.from - 1])) { span.from -= 1; grew = true; }
      while (span.to < map.text.length && LITERAL.test(map.text[span.to])) { span.to += 1; grew = true; }
      // A backslash before it may take what follows now for its own.
      while (span.from > 0 && map.text[span.from - 1] === "\\") { span.from -= 1; grew = true; }
      // So may a character whose mark could not be written yet (a bold space at the end).
      while (span.from > 0 && !covered(map, span.from - 1)) { span.from -= 1; grew = true; }
      while (span.to < map.text.length && !covered(map, span.to)) { span.to += 1; grew = true; }
      for (const c of map.containers) {
        if (c.to < span.from || c.from > span.to || (span.from <= c.from && c.to <= span.to)) continue;
        span.from = Math.min(span.from, c.from);
        span.to = Math.max(span.to, c.to);
        grew = true;
      }
    }
    for (let i = 1; i < spans.length; i += 1) {
      const a = spans[i - 1];
      const b = spans[i];
      if (b.from > a.to) continue;
      a.from = Math.min(a.from, b.from);
      a.to = Math.max(a.to, b.to);
      spans.splice(i, 1);
      i -= 1;
      grew = true;
    }
  }
  const moved = (h: Span): number => h.newFrom < 0 ? 0 : (h.newTo - h.newFrom) - (h.to - h.from);
  for (const span of spans) {
    span.newFrom = span.from + hunks.reduce((sum, h) => h.to < span.from ? sum + moved(h) : sum, 0);
    span.newTo = span.to + hunks.reduce((sum, h) => h.from <= span.to ? sum + moved(h) : sum, 0);
  }
  return spans;
}

/** One new character of a span: its old position, or -1. */
type Item = { old: number; spec: MarkSpec[]; char: string; atom: boolean };

/** The mark intervals of `items`, never crossing one another. */
function intervalsOf(items: Item[], map: CharMap): Interval[] {
  const out: Interval[] = [];
  const open: Interval[] = [];
  for (let i = 0; i <= items.length; i += 1) {
    const specs = i < items.length ? items[i].spec : [];
    for (let k = open.length - 1; k >= 0; k -= 1) {
      if (!specs.some((spec) => sameSpec(spec, open[k].spec))) {
        open[k].to = i;
        out.push(...open.splice(k, 1));
      }
    }
    for (const spec of specs) {
      if (!open.some((each) => sameSpec(each.spec, spec))) open.push({ spec, from: i, to: i, own: null, order: ORDER.indexOf(spec.type) });
    }
  }
  return uncross(out);
}

/** Two marks that overlap are nested by cutting the one that starts later. */
function uncross(out: Interval[]): Interval[] {
  let crossed = true;
  while (crossed) {
    crossed = false;
    for (const a of out) {
      const b = out.find((each) => a.from < each.from && each.from < a.to && a.to < each.to);
      if (!b) continue;
      // Code is one piece: the other mark is cut instead.
      const cut = b.spec.type === "code" || b.spec.type === "link" ? a : b;
      const at = cut === b ? a.to : b.from;
      out.push({ ...cut, from: at });
      cut.to = at;
      crossed = true;
      break;
    }
  }
  return out;
}

/** The note's own mark this interval still is, whole; its delimiters are kept as they are written. */
function ownContainer(each: Interval, items: Item[], map: CharMap): Container | null {
  const olds = items.slice(each.from, each.to).map((item) => item.old).filter((old) => old >= 0);
  if (olds.length === 0) return null;
  return map.containers.find((c) => c.type === each.spec.type && c.openEnd !== undefined && c.closeStart !== undefined
    && olds.every((old) => c.from <= old && old < c.to)
    && (c.type !== "link" || (c.href ?? "") === (each.spec.href ?? ""))) ?? null;
}

type Token = { open?: Interval; close?: Interval; index?: number; gap?: Gap };

/** The order of characters, hidden bytes and delimiters for a set of nested intervals. */
function layout(intervals: Interval[], length: number, gaps: Gap[]): Token[] {
  const sorted = [...intervals].sort((a, b) => a.from - b.from || b.to - a.to || a.order - b.order);
  // Inside code hidden bytes would be text: they go in front of it.
  const waiting = gaps.map((gap) => {
    const code = intervals.find((each) => each.spec.type === "code" && each.from < gap.at && gap.at < each.to);
    return code ? { ...gap, at: code.from } : gap;
  });
  const tokens: Token[] = [];
  const stack: Interval[] = [];
  let next = 0;
  for (let i = 0; i <= length; i += 1) {
    const flush = (inside: (gap: Gap) => boolean) => { while (waiting.length && waiting[0].at <= i && inside(waiting[0])) tokens.push({ gap: waiting.shift() }); };
    while (stack.length && stack[stack.length - 1].to <= i) {
      const each = stack.pop()!;
      const { own } = each;
      if (own && each.spec.type !== "code") flush((gap) => gap.s >= own.openEnd! && gap.e <= own.closeStart!);
      tokens.push({ close: each });
    }
    while (next < sorted.length && sorted[next].from === i) {
      const { own, spec } = sorted[next];
      flush((gap) => !own || spec.type === "code" || gap.s < outerStart(own));
      tokens.push({ open: sorted[next] });
      stack.push(sorted[next]);
      next += 1;
    }
    flush(() => true);
    if (i < length) tokens.push({ index: i });
  }
  return tokens;
}

/** Whether the literal `*` or `_` at `at` could be read as a delimiter: another one like it, or a mark written with them, is there, and it flanks. */
function delimits(text: string, at: number, marks: readonly string[]): boolean {
  const char = text[at];
  if (text.indexOf(char) === at && text.lastIndexOf(char) === at
    && !((char === "*" || char === "_") && marks.some((key) => marksOf(key)?.some(({ type }) => type === "em" || type === "strong")))) return false;
  const before = Array.from(text.slice(0, at)).at(-1) ?? "";
  const after = Array.from(text.slice(at + 1, at + 3))[0] ?? "";
  return flanks(before, after, "open", char === "_") || flanks(before, after, "close", char === "_");
}

/** Whether a mark that is written with delimiters holds or touches character `i`. */
function touches(intervals: Interval[], i: number): boolean {
  return intervals.some((each) => each.from <= i + 1 && i <= each.to);
}

/** The delimiters of one interval. */
function delimiters(each: Interval, items: Item[], source: Source | null): { open: string; close: string } {
  const { own, spec } = each;
  const raw = (start: number, end: number) => source ? decoder.decode(source.bytes.subarray(start, end)) : "";
  if (own && source) {
    const open = raw(outerStart(own), own.openEnd!);
    const close = raw(own.closeStart!, outerEnd(own));
    if (spec.type === "code") {
      const text = items.slice(each.from, each.to).map((item) => item.char).join("");
      if (!(text.match(/`+/g) ?? []).some((run) => run.length === open.length)) return { open, close };
    } else if (spec.type === "link") {
      if (open.startsWith("[")) return { open, close };
      const text = items.slice(each.from, each.to);
      if (text.length === own.to - own.from && text.every((item) => item.old >= 0)) return { open, close };
    } else if (!open.startsWith("_") || (!own.clipped && each.to - each.from === own.to - own.from)) return { open, close };
  }
  if (spec.type === "code") {
    const text = items.slice(each.from, each.to).map((item) => item.char).join("");
    let longest = 0;
    for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
    const fence = "`".repeat(longest + 1);
    const pad = /^`|`$/.test(text) ? " " : "";
    return { open: fence + pad, close: pad + fence };
  }
  if (spec.type === "link") {
    const href = spec.href ?? "";
    return { open: "[", close: `](${/[\s()<>]/.test(href) ? `<${href.replace(/>/g, "%3E")}>` : href})` };
  }
  const text = each.low ? "_" : DELIMITER[spec.type]!;
  return { open: text, close: text };
}

// The core looks past `~` and `=` for the character beside a delimiter.
const lastOf = (texts: string[], before: string): string => Array.from((before + texts.join("")).replace(/[~=]+$/, "")).at(-1) ?? "";
const firstOf = (texts: string[], after: string): string => Array.from((texts.join("") + after).replace(/^[~=]+/, ""))[0] ?? "";

/** Whether a run of delimiters between `before` and `after` can open (or close) a mark. */
function flanks(before: string, after: string, side: "open" | "close", underscore: boolean): boolean {
  const left = !isSpace(after) && (!isPunctuation(after) || isSpace(before) || isPunctuation(before));
  const right = !isSpace(before) && (!isPunctuation(before) || isSpace(after) || isPunctuation(after));
  if (!underscore) return side === "open" ? left : right;
  return side === "open" ? left && (!right || isPunctuation(before)) : right && (!left || isPunctuation(after));
}

/**
 * Shrinks or drops intervals until each one's delimiters read as delimiters:
 * never against a space inside, nor against punctuation inside a word. What
 * would be left as visible `**` in the note is not written.
 */
function settle(intervals: Interval[], items: Item[], map: CharMap, source: Source | null, before: string, after: string, rawOf: (index: number, code: boolean, marked: boolean) => string, gaps: Gap[]): Interval[] {
  let list = intervals;
  for (;;) {
    for (const each of list) {
      const own = each.spec.type === "code" ? ownContainer(each, items, map) : null;
      while (each.from < each.to && isSpace(items[each.from].char) && !(own && items[each.from].old === own.from)) each.from += 1;
      while (each.to > each.from && isSpace(items[each.to - 1].char) && !(own && items[each.to - 1].old === own.to - 1)) each.to -= 1;
    }
    list = uncross(list);
    list = list.filter((each) => each.to > each.from);
    // Code that would hold nothing is not code, and code is literal: no mark starts or ends inside it.
    list = list.filter((each) => {
      if (each.spec.type !== "code") return true;
      for (let i = each.from; i < each.to; i += 1) if (rawOf(i, true, false)) return true;
      return false;
    });
    list = list.filter((each) => !list.some((code) => code.spec.type === "code" && code !== each
      && code.from <= each.from && each.to <= code.to && each.to - each.from < code.to - code.from));
    // One mark twice over the same characters, after shrinking, is one mark.
    list = list.filter((each, i) => !list.some((other, k) => k < i && sameSpec(other.spec, each.spec) && other.from <= each.from && each.to <= other.to));
    // The same mark twice in a row is one mark, or one of them goes: `==a====b==` does not read back.
    for (const a of list) {
      const b = list.find((each) => each !== a && each.from === a.to && a.to > a.from && each.to > each.from && sameSpec(each.spec, a.spec));
      if (!b) continue;
      if (list.some((each) => each !== a && each !== b && each.from < b.to && each.to > a.from
        && !(each.from <= a.from && each.to >= b.to) && (each.from <= a.from && each.to <= b.from && each.to === a.to || each.to >= b.to && each.from === b.from)
        && !(each.to - each.from < (each.to === a.to ? a.to - a.from : b.to - b.from)))) {
        const short = a.to - a.from < b.to - b.from ? a : b;
        short.to = short.from;
      } else { a.to = b.to; b.to = b.from; }
    }
    list = list.filter((each) => each.to > each.from);
    for (const each of list) each.own = each.plain ? null : ownContainer(each, items, map);
    const tokens = layout(list, items.length, gaps);
    const inCode = new Set<number>();
    for (const each of list) if (each.spec.type === "code") for (let i = each.from; i < each.to; i += 1) inCode.add(i);
    const texts = tokens.map((token) => token.gap ? token.gap.text : token.index !== undefined ? rawOf(token.index, inCode.has(token.index), touches(list, token.index))
      : token.open ? delimiters(token.open, items, source).open : delimiters(token.close!, items, source).close);
    let bad: { each: Interval; side: "open" | "close" } | null = null;
    tokens.forEach((token, i) => {
      const each = token.open ?? token.close;
      if (bad || !each || each.spec.type === "code" || each.spec.type === "link") return;
      const char = texts[i][0];
      let a = i;
      while (a > 0 && tokens[a - 1].index === undefined && !tokens[a - 1].gap && texts[a - 1][0] === char && texts[a - 1].length < 3) a -= 1;
      let b = i;
      while (b + 1 < tokens.length && tokens[b + 1].index === undefined && !tokens[b + 1].gap && texts[b + 1][0] === char && texts[b + 1].length < 3) b += 1;
      const prev = lastOf(texts.slice(0, a), before);
      const next = firstOf(texts.slice(b + 1), after);
      const side = token.open ? "open" : "close";
      if (!flanks(prev, next, side, char === "_") || (char === "_" && next === "#")) bad = { each, side };
    });
    if (!bad) {
      const lost = misread(tokens, texts, before, after);
      if (!lost) return list;
      if (lost.spec.type === "em" && !lost.low) { lost.plain = true; lost.low = true; } else lost.from = lost.to;
      continue;
    }
    const { each, side } = bad as { each: Interval; side: "open" | "close" };
    if (each.own && delimiters(each, items, source).open.startsWith("_")) each.plain = true;
    else if (each.to - each.from > 1 && isPunctuation(items[side === "open" ? each.from : each.to - 1].char)) {
      const step = items[side === "open" ? each.from : each.to - 1].char.length;
      if (side === "open") each.from = Math.min(each.to, each.from + step);
      else each.to = Math.max(each.from, each.to - step);
    } else each.from = each.to;
  }
}

/**
 * Reads the `*` delimiters back by CommonMark's rules and returns a mark that
 * would not be read as it is meant (`***` can be cut in more than one way).
 */
function misread(tokens: Token[], texts: string[], before: string, after: string): Interval | null {
  type Run = { at: number; end: number; left: number; from: number; count: number; opens: boolean; closes: boolean };
  const runs: Run[] = [];
  const star = (i: number): boolean => i >= 0 && i < tokens.length && tokens[i].index === undefined && !tokens[i].gap && /^\*+$/.test(texts[i]);
  for (let i = 0; i < tokens.length; i += 1) {
    if (!star(i)) continue;
    let j = i;
    while (star(j + 1)) j += 1;
    const count = texts.slice(i, j + 1).join("").length;
    const prev = lastOf(texts.slice(0, i), before);
    const next = firstOf(texts.slice(j + 1), after);
    runs.push({ at: i, end: j, left: count, from: 0, count, opens: flanks(prev, next, "open", false), closes: flanks(prev, next, "close", false) });
    i = j;
  }
  const pairs = new Set<string>();
  for (let c = 0; c < runs.length; c += 1) {
    const closer = runs[c];
    while (closer.closes && closer.left > 0) {
      let o = c - 1;
      while (o >= 0 && !(runs[o].opens && runs[o].left > 0
        && !((runs[o].closes || closer.opens) && (runs[o].count + closer.count) % 3 === 0 && !(runs[o].count % 3 === 0 && closer.count % 3 === 0)))) o -= 1;
      if (o < 0) break;
      const size = runs[o].left >= 2 && closer.left >= 2 ? 2 : 1;
      runs[o].left -= size;
      closer.left -= size;
      pairs.add(`${size}:${runs[o].end}:${closer.at}`);
      for (let k = o + 1; k < c; k += 1) if (runs[k].left > 0) runs[k].left = -1;
    }
  }
  const runOf = (i: number) => runs.find((run) => run.at <= i && i <= run.end);
  let worst: Interval | null = null;
  /** The shortest emphasis whose stars stand against others: `_` can take their place. */
  let crowded: Interval | null = null;
  tokens.forEach((token, i) => {
    if (!token.open || !star(i)) return;
    const close = tokens.findIndex((other) => other.close === token.open);
    const from = runOf(i);
    const to = runOf(close);
    if (token.open.spec.type === "em" && !token.open.low && [from, to].some((run) => run && run.end > run.at)
      && (!crowded || token.open.to - token.open.from < crowded.to - crowded.from)) crowded = token.open;
    if (from && to && pairs.has(`${texts[i].length}:${from.end}:${to.at}`)) return;
    if (!worst || token.open.spec.type === "em" && (worst.spec.type !== "em" || token.open.to - token.open.from < worst.to - worst.from)) worst = token.open;
  });
  return worst && (crowded ?? worst);
}

const ESCAPED = /[\\*_~=`[\]<>]/;

/** The Markdown before `text` that keeps its first characters from starting another kind of block; keyed by position. */
function startEscapes(type: BlockType, text: string): Set<number> {
  const out = new Set<number>();
  if (type === "heading" || type === "code" || type === "atom") return out;
  const at = /^\s*/.exec(text)![0].length;
  const rest = text.slice(at);
  let found: RegExpExecArray | null;
  if (/^(?:#{1,6}(?:\s|$)|[-*+](?:\s|$)|(?:-[ \t]*){3,}$|(?:\*[ \t]*){3,}$|(?:_[ \t]*){3,}$|=+\s*$|--+\s*$)/.test(rest)) out.add(at);
  else if ((found = /^(\d{1,9})[.)](?:\s|$)/.exec(rest))) out.add(at + found[1].length);
  else if (/^(?:`{3,}[^`]*$|~{3,})/.test(rest)) for (let i = at; text[i] === rest[0]; i += 1) out.add(i);
  else if (type === "list_item" && /^\[[ !#-\/:-Za-z{-~]\](?:\s|$)/.test(rest)) out.add(at);
  return out;
}

/** For each character of `text`, where it was in `old`, or -1. Atoms are told apart by their Markdown. */
function oldPositions(old: string, text: string, oldRaw: (at: number) => string, newRaw: (at: number) => string): number[] {
  const keys = (of: string, raw: (at: number) => string) => Array.from({ length: of.length }, (_unused, i) => of[i] === ATOM ? raw(i) : "");
  const out = new Array<number>(text.length).fill(-1);
  let a = 0;
  let b = 0;
  for (const hunk of [...changes(old, keys(old, oldRaw), text, keys(text, newRaw)), { from: old.length, to: 0, newFrom: text.length, newTo: 0 }]) {
    while (a < hunk.from) { out[b] = a; a += 1; b += 1; }
    a = hunk.to;
    b = hunk.newTo;
  }
  return out;
}

/** Writes one block's text at the writer's place and returns the map of what it wrote. */
function writeText(w: Writer, block: LiveBlock, fresh: boolean, start = "> "): CharMap {
  const quote = block.type === "quote";
  const from = block.bytes ?? w.base;
  const rawAt = (m: CharMap, at: number): string => m.left[at + 1] > m.right[at] ? decoder.decode(from.subarray(m.right[at], m.left[at + 1])) : "";
  const eol = w.eol;
  let gap = "";
  let head = "";
  if (quote && block.map) {
    const [first, end] = [block.map.left[0], Math.max(block.map.left[0], block.map.right[0])];
    gap = decoder.decode(from.subarray(first, end));
    head = decoder.decode(from.subarray(lineStart(from, first), first));
    if (!/^[ \t]*>[ \t]?$/.test(head)) head = "";
  }
  const hollow = quote && block.map?.text === "" && block.text.trim() ? emptyCode(head, gap, eol) : null;
  const began = hollow ? hollow.fence : quote ? fenceOver(null, `\n${head}${gap}`) : null;
  const was = quote && block.map ? codeIn(block.map.text, fenceAt(from, Math.max(block.map.left[0], block.map.right[0])), (at) => rawAt(block.map!, at)) : null;
  const position = oldPositions(block.map?.text ?? "", block.text, (at) => rawAt(block.map!, at), (at) => block.raws?.[at] ?? "");
  if (quote && block.raws) {
    // A break typed in a quote's quote stays in it.
    const raws = { ...block.raws };
    let line = fresh ? start : `${head}${gap}`.split("\n").pop()!;
    for (let i = 0; i < block.text.length; i += 1) {
      if (block.text[i] !== ATOM) { if (position[i] >= 0 && rawAt(block.map!, position[i]).includes("\n")) line = rawAt(block.map!, position[i]).split("\n").pop()!; continue; }
      if (position[i] < 0 && raws[i] === "  \n> " && quoteLine(line).depth > 1) raws[i] = `  \n${sameQuotes(quoteLine(line).prefix)}`;
      const own = position[i] >= 0 ? rawAt(block.map!, position[i]) : raws[i] ?? "";
      if (own.includes("\n")) line = own.split("\n").pop()!;
    }
    block = { ...block, raws };
  }
  const shape = edgeText(block);
  const lead = /^\s*/.exec(shape)![0].length;
  const skipLead = fresh || (block.map?.marks ?? []).slice(0, lead).includes(UNWRITTEN) || block.text.slice(0, lead + 1) !== (block.map?.text ?? "").slice(0, lead + 1) ? lead : 0;
  /** The break at the text's start that opens code: its fence is the block's first line. */
  let opener = -1;
  // A break that opens or closes code where an edit left none to close, or did not close it, does so for what is there now.
  const fenced = new Map<number, string>();
  const ownRaw = (i: number): string => position[i] >= 0 ? rawAt(block.map!, position[i]) : block.text[i] === ATOM ? block.raws?.[i] ?? "" : "";
  /** The fence in force before character `i` in the note, by what still stands around it. */
  const oldFence = (i: number, now: string | null): string | null => {
    if (!was) return now;
    if (position[i] >= 0) return was.fences[position[i]];
    for (let k = i - 1; k >= 0; k -= 1) if (position[k] >= 0) return was.fences[position[k] + 1] ?? was.end;
    for (let k = i + 1; k < position.length; k += 1) if (position[k] >= 0) return was.fences[position[k]];
    return now;
  };
  if (quote) {
    let fence = began;
    for (let i = 0; i < block.text.length; i += 1) {
      const own = ownRaw(i);
      if (!own.includes("\n")) continue;
      const lines = own.split("\n");
      const old = oldFence(i, fence);
      if (i < skipLead) {
        let at = lines.length - 2;
        while (at > 0 && fenceAfter(null, lines[at]) === null) at -= 1;
        const then = at > 0 ? fenceOver(old, own) : null;
        if (then !== null) {
          opener = i;
          fence = then;
          fenced.set(i, [lines[at].slice(quoteLine(lines[at], quoteLine(start).depth).prefix.length), ...lines.slice(at + 1)].join("\n"));
        }
        continue;
      }
      if (old !== fence && (fence !== null || lines.length > 2)) {
        let then = old;
        const kept = [lines[0]];
        const cr = lines[0].endsWith("\r") ? "\r" : "";
        const end = () => { if (fence !== null) kept.push(`${closing(fence)}${cr}`); fence = null; };
        // Code that ran on into this line ends above it, unless its quote ends there.
        fence = within(fence, lines[1]);
        if (old === null) end();
        for (const line of lines.slice(1, -1)) {
          const next = fenceAfter(then, line);
          if (next === then) kept.push(line);
          else {
            end();
            if (next !== null) kept.push(line);
            fence = next;
          }
          then = next;
        }
        const text = [...kept, lines[lines.length - 1]].join("\n");
        fence = within(fence, lines[lines.length - 1]);
        if (text !== own || block.text[i] !== ATOM) fenced.set(i, text);
      } else fence = fenceOver(fence, own);
    }
  }
  // Two breaks with nothing left between them leave an empty line: without a `>` the quote would end there.
  if (quote) for (let i = 1; i < block.text.length; i += 1) {
    if (!fenced.has(i) && !fenced.has(i - 1) && /^\r?\n$/.test(ownRaw(i)) && block.text[i - 1] === ATOM && ownRaw(i - 1).endsWith("\n")) fenced.set(i, `> ${ownRaw(i)}> `);
  }
  const code = quote ? codeIn(block.text, began, (at) => at < skipLead ? at === opener ? `\n${start}${fenced.get(at)}` : "" : fenced.get(at) ?? ownRaw(at)) : null;
  // Marks end at a line of a quote's own list: over it they would be read as plain characters. So they would in its code.
  const marks = !code ? block.marks : block.marks.map((key, i) =>
    isAtomKey(key) ? /^(?:\r?\n|[ \t]*[-*+] (?:\[[ !#-\/:-Za-z{-~]\] )?$)/.test(block.raws?.[i] ?? "") ? ATOM_KEY : key : code.inCode[i] ? "" : key);
  const live = { text: block.text, marks };
  const source: Source | null = block.map ? { bytes: block.bytes ?? w.base, map: block.map, foreign: block.bytes !== undefined && block.bytes !== w.base } : null;
  const map: CharMap = block.map ? { ...block.map } : { text: "", marks: [], left: [w.cursor], right: [w.cursor], containers: [] };
  const n = map.text.length;
  const out: CharMap = { text: live.text, marks: [], left: [w.at], right: [], containers: [] };
  const copy = (start: number, end: number): void => {
    if (!source || !(end > start)) return;
    if (source.foreign) w.put(decoder.decode(source.bytes.subarray(start, end)));
    else w.keep(start, end);
  };
  if (fresh && head) {
    // A new quote has the `>` of its first line already.
    const own = quoteLine(`${head}${gap}`.split("\n")[0], quoteLine(start).depth).prefix.length - head.length;
    map.left = [map.left[0] + Math.max(0, own), ...map.left.slice(1)];
  }
  if (hollow) {
    map.left = [map.right[0]];
    w.put(fresh ? `${head}${hollow.before}`.slice(quoteLine(`${head}${hollow.before}`.split("\n")[0], quoteLine(start).depth).prefix.length) : hollow.before);
  }
  // A heading is one line, unless it is still the note's own with a line under it.
  const flat = block.type === "heading" && (fresh || !block.unit || block.unit.content_end >= endOf(w.base, block.unit));
  const guards = fresh || live.text.slice(0, 12) !== map.text.slice(0, 12) ? startEscapes(block.type === "heading" && !flat ? "paragraph" : block.type, live.text) : new Set<number>();
  // What the note has at a quote's start already reads as it does.
  if (quote && !fresh) {
    const before = startEscapes("quote", map.text);
    for (const at of guards) if (before.has(position[at])) guards.delete(at);
  }
  const again = (old: number): void => { if (old >= 0) map.marks = map.marks.map((key, i) => i === old ? AGAIN : key); };
  const raw = (start: number, end: number): string => end > start ? decoder.decode(source!.bytes.subarray(start, end)) : "";
  const wasIn = was?.inCode ?? [];
  for (const at of fenced.keys()) again(position[at]);
  if (code) position.forEach((old, i) => { if (old >= 0 && wasIn[old] !== code.inCode[i]) again(old); });
  const softBreak = (old: number): boolean => old >= 0 && !isAtomKey(map.marks[old]) && raw(map.right[old], map.left[old + 1]).includes("\n");
  // A line break inside a paragraph is not one once it is the text's last character.
  let skipTail = live.text.length;
  const trail = live.text.length - /\s*$/.exec(shape)![0].length;
  if (guards.size > 0 || skipLead > 0 || trail < live.text.length) {
    for (let i = trail; i < skipTail; i += 1) {
      const old = position[i];
      if (live.text[i] === ATOM) skipTail = i;
      else if (old >= 0 && (map.marks[old] === UNWRITTEN || raw(map.right[old], map.left[old + 1]).includes("\n"))) skipTail = i;
    }
    for (let i = skipTail; i < live.text.length; i += 1) again(position[i]);
    // The first characters are written again even when only what is before them changed.
    for (let i = 0; i < skipLead; i += 1) again(position[i]);
    for (const at of guards) again(position[at]);
  }
  // Turned into another kind of block, a later line may start with what only its old kind let stand.
  if (fresh && (block.type === "paragraph" || block.type === "list_paragraph" || block.type === "list_item")) {
    for (let i = 1; i < live.text.length; i += 1) {
      if (!softBreak(position[i])) continue;
      let end = i + 1;
      while (end < live.text.length && !softBreak(position[end])) end += 1;
      for (const at of startEscapes(block.type, live.text.slice(i + 1, end))) { guards.add(i + 1 + at); again(position[i + 1 + at]); }
    }
  }
  // A line of a quote's code that is in the code no more may read as a fence.
  if (code) for (let i = 0; i < live.text.length; i += 1) {
    if (i > 0 && live.text[i - 1] !== ATOM || code.inCode[i]
      || !(wasIn[position[i]] || (fresh && i > 0 && [...live.text.slice(0, i)].every((char) => char === ATOM)))) continue;
    const end = live.text.indexOf(ATOM, i);
    for (const at of startEscapes(block.type, live.text.slice(i, end < 0 ? undefined : end))) { guards.add(i + at); again(position[i + at]); }
  }
  if (source) {
    for (let p = 0; p < n; p += 1) {
      if (flat && raw(map.right[p], map.left[p + 1]).includes("\n")) again(p);
      // Only a quote has `>` at its line starts.
      if (block.type !== "quote" && QUOTED.test(raw(map.right[p], map.left[p + 1]))) again(p);
    }
  }
  const edges = new Set<number>();
  for (let i = 1; i < live.text.length; i += 1) {
    if (flat || !softBreak(position[i])) continue;
    let from = i;
    while (from > 0 && /[ \t]/.test(live.text[from - 1])) from -= 1;
    const same = (k: number) => position[k] === position[i] - (i - k) && map.marks[position[k]] !== UNWRITTEN;
    if (!Array.from({ length: i - from }, (_unused, k) => from + k).every(same)) for (let k = from; k < i; k += 1) { edges.add(k); again(position[k]); }
    // After a break it would be the next line's indent.
    for (let k = i + 1; k < live.text.length && /[ \t]/.test(live.text[k]) && !softBreak(position[k]); k += 1) {
      if (same(k)) continue;
      edges.add(k); again(position[k]);
    }
  }
  const inQuoted = code?.inCode;
  // One star typed on its own in a text with bold or italic would pair with theirs.
  const alone = new Set<number>();
  for (const char of "*_") {
    const typed = Array.from(live.text, (_unused, i) => i).filter((i) => live.text[i] === char && position[i] < 0 && !inQuoted?.[i]
      && !(position[i - 1] < 0 && live.text[i - 1] === "\\") && !marksOf(live.marks[i])?.some(({ type }) => type === "code") && delimits(live.text, i, live.marks));
    if (typed.length === 1 && live.marks.some((key) => marksOf(key)?.some(({ type }) => type === "em" || type === "strong"))) alone.add(typed[0]);
  }
  const spans = spansOf(map, live, position);
  /** Space at an edge of the text, or typed before a line break, is not in the note: it would mean something else there. */
  const unwritten = (at: number): boolean => (at < skipLead && at !== opener) || at >= skipTail
    || edges.has(at);

  /** The shown characters of the note's bytes, one position after another. */
  const verbatim = (from: number, to: number, gapFirst: boolean): void => {
    for (let p = from; p < to; p += 1) {
      if (p > from || gapFirst) copy(map.left[p], map.right[p]);
      const start = map.right[p];
      let end = p + 1;
      while (end <= to && Number.isNaN(map.left[end])) end += 1;
      out.marks.push(map.marks[p]);
      out.right.push(Number.isNaN(start) ? NaN : w.at);
      if (!Number.isNaN(start)) copy(start, map.left[end]);
      out.left.push(end > p + 1 ? NaN : w.at);
    }
  };

  const record = (each: Interval, base: number): Container => {
    const made: Container = { from: base + each.from, to: base + each.to, start: 0, end: 0, type: each.spec.type, href: each.spec.href };
    out.containers.push(made);
    return made;
  };

  /** The fence still open where a quote's text ends. */
  const left = !code ? null : skipTail < live.text.length ? code.fences[skipTail] : code.end;
  const fenceLine = (text: string): boolean => quote && text.split("\n").some((line) => fenceAfter(null, line) !== null);
  /** Whether hidden lines at a quote's end hold a fence that has nothing left to open or close there. */
  const stale = (rest: string): boolean => n > 0 && fenceLine(rest)
    && (left === null ? was!.end !== null : was!.end === null || left !== was!.end && rest.split("\n").slice(1).reduce(fenceAfter, left) !== null);
  /** A block's id that stood where two blocks were joined. */
  let moved = "";
  let p = 0;
  let q = 0;
  let begun = false;
  for (const span of [...spans, { from: n, to: n, newFrom: live.text.length, newTo: live.text.length, last: true } as Span & { last?: boolean }]) {
    if ((span as { last?: boolean }).last && spans.length && spans[spans.length - 1].to === n) break;
    if (span.from > p) {
      const start = p;
      // The gap before the first copied character belongs to the span before it.
      const at = w.at;
      const before = begun ? map.right[start] : map.left[start];
      {
        const by = q - p;
        for (const c of map.containers) {
          if (c.from < start || c.to > span.from || c.from >= span.from) continue;
          const move = (byte: number | undefined) => byte === undefined ? undefined : byte - before + at;
          out.containers.push({ ...c, from: c.from + by, to: c.to + by, start: move(c.start)!, end: move(c.end)!,
            syntaxStart: move(c.syntaxStart), syntaxEnd: move(c.syntaxEnd), openEnd: move(c.openEnd), closeStart: move(c.closeStart) });
        }
      }
      verbatim(start, span.from, !begun);
      begun = true;
      p = span.from;
      q = span.newFrom;
    }
    if ((span as { last?: boolean }).last) {
      if (!stale(raw(map.left[n], map.right[n]))) copy(map.left[n], map.right[n]);
      break;
    }
    writeSpan(span);
    begun = true;
    p = span.to;
    q = span.newTo;
  }
  // The id of the first of two joined blocks is the id of both, when the second has none.
  if (moved && live.text.trim() && !gapRanges(map, n).some((range) => partsOf(source!.bytes, range, true).some((part) => part.kind === "id"))) w.put(moved);
  // The rest of a quote's code went elsewhere, with the fence that closed it.
  if (left && !hollow && source && live.text.trim()) {
    const rest = gapRanges(map, n).map(([start, end]) => raw(start, end)).find((text) => fenceLine(text));
    const last = Math.max(-1, ...position);
    if (rest ? stale(rest) : was!.end === null || closedAfter(from, last < 0 ? map.right[0] : map.right[last])) w.put(`${eol}${closing(left)}`);
  }
  if (hollow) w.put(hollow.after);
  out.right.push(w.at);
  return out;

  function writeSpan(span: Span): void {
    const newText = live.text.slice(span.newFrom, span.newTo);
    const olds = position.slice(span.newFrom, span.newTo).map((old) => old >= 0 && map.marks[old] === UNWRITTEN ? -1 : old);
    const items: Item[] = Array.from({ length: newText.length }, (_unused, i) => {
      const key = live.marks[span.newFrom + i] ?? "";
      const atom = isAtomKey(key);
      const low = i > 0 && /^[\udc00-\udfff]/.test(newText[i]);
      const char = low ? newText[i - 1] + newText[i] : /^[\ud800-\udbff]/.test(newText[i]) && i + 1 < newText.length ? newText[i] + newText[i + 1] : newText[i];
      return { old: olds[i], spec: (marksOf(key) ?? []).filter((spec) => !atom || spec.type !== "code"), char: atom ? "\u2060" : char, atom };
    });
    const wasCode = (old: number): boolean => !!wasIn[old] || map.containers.some((c) => c.type === "code" && c.from <= old && old < c.to);
    /** A kept character's Markdown in this block. */
    const fits = (kept: string): string => flat && kept.includes("\n") ? " " : quote ? kept
      : /^\s*\n[ \t]*>[\s\S]*\n/.test(kept) ? "\n" : kept.replace(QUOTED, "$1");
    /** The Markdown of one new character. */
    const rawOf = (i: number, inSpan: boolean, marked = false): string => {
      const item = items[i];
      const at = span.newFrom + i;
      if (/^[\udc00-\udfff]/.test(newText[i]) && i > 0) return "";
      if (unwritten(at)) return "";
      if (fenced.has(at)) return fits(fenced.get(at)!);
      if (item.atom) {
        if (item.old >= 0) {
          const kept = raw(map.right[item.old], map.left[item.old + 1]);
          return fits(kept);
        }
        const given = block.raws?.[at];
        if (given === undefined) throw new Error("atom_inserted");
        return fits(given);
      }
      const visible = item.char;
      let written = visible;
      const code = inSpan || !!inQuoted?.[at];
      if (item.old >= 0) {
        const pair = visible.length === 2 ? 2 : 1;
        const kept = raw(map.right[item.old], map.left[item.old + pair]);
        const before = wasCode(item.old);
        if (code) written = before ? kept : visible;
        else if (before) written = ESCAPED.test(visible) ? `\\${visible}` : visible;
        else written = fits(kept);
      }
      // A star beside or inside a mark's own stars would be read as one of them.
      if (!code && marked && LITERAL.test(written)) return `\\${written}`;
      if (!code && item.old >= 0 && LITERAL.test(written) && delimits(live.text, at, live.marks) && !delimits(map.text, item.old, block.map?.marks ?? [])) return `\\${written}`;
      return !code && (guards.has(at) || alone.has(at)) && !written.startsWith("\\") ? `\\${written}` : written;
    };
    const before = live.text.slice(0, span.newFrom);
    const after = live.text.slice(span.newTo);
    const gaps = gapsOf(span, items.length, olds);
    const list = settle(intervalsOf(items, map), items, map, source, before, after, rawOf, gaps);
    const inCode = new Set<number>();
    for (const each of list) if (each.spec.type === "code") for (let i = each.from; i < each.to; i += 1) inCode.add(i);
    const tokens = layout(list, items.length, gaps);
    const texts = tokens.map((token) => token.gap ? token.gap.text
      : token.index !== undefined ? rawOf(token.index, inCode.has(token.index), touches(list, token.index))
        : token.open ? delimiters(token.open, items, source).open : delimiters(token.close!, items, source).close);
    const literal = (i: number): boolean => inCode.has(i) || !!inQuoted?.[span.newFrom + i];
    const textAt = new Map(tokens.flatMap((token, k): [number, number][] => token.index === undefined ? [] : [[token.index, k]]));
    for (const each of list) {
      if (each.spec.type !== "link") continue;
      // A bracket of the link's own text would end it, unless the note has it in a pair.
      const bare = Array.from({ length: each.to - each.from }, (_unused, k) => each.from + k)
        .filter((i) => !literal(i) && /^[[\]]$/.test(texts[textAt.get(i)!]));
      let depth = 0;
      const paired = bare.filter((i) => items[i].old >= 0).every((i) => { depth += newText[i] === "[" ? 1 : -1; return depth >= 0; }) && depth === 0
        // Beside the link's own bracket a pair would be a link to a note.
        && newText[each.from] !== "[";
      for (const i of bare) if (!paired || items[i].old < 0) texts[textAt.get(i)!] = `\\${newText[i]}`;
    }
    for (let k = tokens.length - 1; k >= 0; k -= 1) {
      const i = tokens[k].index;
      if (i === undefined || texts[k] !== "\\" || items[i].atom || literal(i)) continue;
      const follows = texts.slice(k + 1).find((text) => text) ?? (span.to < n ? raw(map.right[span.to], source!.bytes.length).slice(0, 1) : "");
      if (!ESCAPABLE.test(follows)) continue;
      texts[k] = "\\\\";
      // What was typed after it is no Markdown either: `\*x\*` shows its stars.
      const then = tokens[k + 1]?.index;
      if (then !== undefined && items[then].old < 0 && !items[then].atom && /^[*_~=`[\]<]$/.test(texts[k + 1])) texts[k + 1] = `\\${texts[k + 1]}`;
    }

    const base = span.newFrom;
    const made = new Map<Interval, Container>();
    const mark = (each: Interval, side: "open" | "close"): void => {
      const text = delimiters(each, items, source)[side];
      let range = each.own && (side === "open" ? [outerStart(each.own), each.own.openEnd!] : [each.own.closeStart!, outerEnd(each.own)]);
      // Half of a split text does not reach the other half's delimiter.
      if (range && (range[0] < map.left[0] || range[1] > map.right[n])) range = null;
      const container = made.get(each) ?? record(each, base);
      made.set(each, container);
      const start = w.at;
      if (range && source && !source.foreign && range[0] >= w.cursor && decoder.decode(source.bytes.subarray(range[0], range[1])) === text) w.keep(range[0], range[1]);
      else w.put(text);
      if (side === "open") {
        container.openEnd = w.at;
        if (each.spec.type === "code") { container.syntaxStart = start; container.start = w.at; } else container.start = start;
      } else {
        container.closeStart = start;
        if (each.spec.type === "code") { container.syntaxEnd = w.at; container.end = start; } else container.end = w.at;
      }
    };
    for (const [k, token] of tokens.entries()) {
      if (token.gap) { if (token.gap.cut) w.put(token.gap.text); else copy(token.gap.s, token.gap.e); continue; }
      if (token.close) { mark(token.close, "close"); continue; }
      if (token.open) { mark(token.open, "open"); continue; }
      const i = token.index!;
      const item = items[i];
      const text = texts[k];
      const low = /^[\udc00-\udfff]/.test(newText[i]) && i > 0;
      out.right.push(low ? NaN : w.at);
      if (low) {
        // Its first half wrote both.
      } else if (item.old >= 0 && source && !source.foreign) {
        const pair = item.char.length === 2 && !item.atom ? 2 : 1;
        const s = map.right[item.old];
        const e = map.left[item.old + pair];
        if (s >= w.cursor && decoder.decode(source.bytes.subarray(s, e)) === text) w.keep(s, e);
        else if (text.startsWith("\\") && s >= w.cursor && decoder.decode(source.bytes.subarray(s, e)) === text.slice(1)) { w.put("\\"); w.keep(s, e); }
        else w.put(text);
      } else w.put(text);
      out.left.push(/^[\ud800-\udbff]/.test(newText[i]) && item.char.length === 2 ? NaN : w.at);
      out.marks.push(unwritten(base + i) ? UNWRITTEN : live.marks[base + i]);
    }
  }

  /** The hidden bytes of a span, each with its place among the new characters. */
  function gapsOf(span: Span, length: number, olds: number[]): Gap[] {
    if (!source) return [];
    const empty = !live.text.trim();
    const out: Gap[] = [];
    let least = 0;
    for (let g = span.from; g <= span.to; g += 1) {
      const cut = map.cuts?.some((each) => each.at === g) ?? false;
      const next = olds.findIndex((old) => old >= g);
      let lo = next < 0 ? length : next;
      while (lo > 0 && olds[lo - 1] < 0) lo -= 1;
      const hi = next < 0 ? length : next;
      const [prevKept, nextKept] = [g > span.from ? olds.indexOf(g - 1) : -1, g < span.to ? olds.indexOf(g) : -1];
      const goneBefore = g > span.from && prevKept < 0;
      const goneAfter = g < span.to && nextKept < 0;
      const typed = length > 0 && olds[length - 1] < 0;
      const beside = g === span.to
        ? typed && g < n && map.marks[g] === (live.marks[span.newTo - 1] ?? "") && span.from === span.to ? 0 : length
        : nextKept >= 0 ? nextKept : lo;
      for (const part of gapRanges(map, g).flatMap((range) => partsOf(source.bytes, range, g === n || cut))) {
        let at: number;
        if (part.kind === "comment") at = beside;
        else if (empty) continue;
        // What is typed beside a tag stays out of it; what replaces its words stays in.
        else if (part.kind === "open") at = goneAfter && !goneBefore ? lo : hi;
        else if (part.kind === "close") at = goneBefore && !goneAfter ? hi : lo;
        else if (part.kind === "id") {
          if (g < n) { moved = part.text; continue; }
          at = length;
        } else if (cut) continue;
        else if (g === 0 || g === n) {
          // The fences of a code block at a quote's edges.
          if (!quote || !part.text.trim() || (g === n && g > 0 && stale(part.text))) continue;
          at = g === 0 ? 0 : length;
          if (g === 0 && opener >= 0) {
            // An opening fence brings the rest of its own `>`.
            const lines = part.text.split("\n");
            const last = lines.length - 1;
            lines[last] = last ? quoteLine(lines[last], quoteLine(start).depth).prefix : "";
            out.push({ ...part, text: lines.join("\n"), cut: true, g, at: 0 });
            continue;
          }
        } else {
          if (g !== span.from && g !== span.to && !(prevKept >= 0 && nextKept === prevKept + 1
            && /\n/.test(decoder.decode(source.bytes.subarray(map.right[g - 1], map.left[g]))))) continue;
          at = beside;
        }
        least = Math.max(least, at);
        out.push({ ...part, g, at: least });
      }
    }
    // Tags around words that are all gone go with them.
    const open: Gap[] = [];
    const gone = new Set<Gap>();
    for (const gap of out) {
      if (gap.kind === "open") open.push(gap);
      if (gap.kind !== "close") continue;
      const i = open.map((each) => each.name).lastIndexOf(gap.name);
      if (i < 0) continue;
      const [start] = open.splice(i);
      if (start.g !== gap.g && start.at === gap.at) { gone.add(start); gone.add(gap); }
    }
    return out.filter((gap) => !gone.has(gap));
  }
}

/** A table cell's Markdown with its bars escaped: a bare one would end the cell, inside code and links as well. */
export function barsEscaped(text: string): string {
  return text.replace(/(\\*)\|/g, (bar, slashes: string) => slashes.length % 2 ? bar : `${slashes}\\|`);
}

/** The end of a unit without its last line ending. */
function endOf(bytes: Uint8Array, unit: UnitLike): number {
  let end = unit.end;
  if (end > unit.start && bytes[end - 1] === 0x0a) end -= 1;
  if (end > unit.start && bytes[end - 1] === 0x0d) end -= 1;
  return Math.max(end, unit.content_end);
}

const HIDDEN = new Set(["bom", "blank", "frontmatter"]);

/** The note's line ending: that of its first line. */
export function noteEol(bytes: Uint8Array): "\n" | "\r\n" {
  const at = bytes.indexOf(0x0a);
  return at > 0 && bytes[at - 1] === 0x0d ? "\r\n" : "\n";
}

/** Whether what is left of a paragraph's bytes once its text is gone is nothing but space. */
function leavesNothing(bytes: Uint8Array, map: CharMap): boolean {
  for (let p = 0; p <= map.text.length; p += 1) {
    if (gapRanges(map, p).some(([s, e]) => decoder.decode(bytes.subarray(s, e)).includes("%%"))) return false;
  }
  return true;
}

/** The text with its line breaks as spaces: at an edge a break is no more than a space. */
function edgeText(block: { text: string; raws?: Record<number, string> }): string {
  return block.text.replace(/\uFFFC/g, (atom, at: number) => block.raws?.[at]?.includes("\n") ? " " : atom);
}

/** Whether the block has no bytes: an empty paragraph is only a place to type. */
export function isUnwritten(bytes: Uint8Array, block: LiveBlock): boolean {
  if (block.clean || (block.type !== "paragraph" && block.type !== "list_paragraph")) return false;
  if (edgeText(block).trim() !== "") return false;
  if (block.unit && block.lead === null && block.map && block.text === block.map.text
    && block.map.right[block.map.text.length] === block.unit.content_end) return false;
  return !block.map || leavesNothing(block.bytes ?? bytes, block.map);
}

/** Where each line of the blank lines `[start, end)` ends; null when something else stands there. */
function blankLines(bytes: Uint8Array, start: number, end: number): number[] | null {
  const ends: number[] = [];
  for (let at = start; at < end; at += 1) {
    const byte = bytes[at];
    if (byte === 0x0a) ends.push(at + 1);
    else if (byte !== 0x20 && byte !== 0x09 && byte !== 0x0d) return null;
  }
  return ends;
}

/**
 * The empty lines the editor shows between two blocks of the note that follow
 * each other. The one blank line that parts blocks is not among them.
 */
export function emptyLinesBetween(bytes: Uint8Array, above: UnitLike, below: UnitLike): number {
  return Math.max(0, (blankLines(bytes, endOf(bytes, above), below.start)?.length ?? 0) - 2);
}

/** Whether the empty lines among `blocks` are those of the note. The ones above the first block and under the last are only places to type. */
export function emptyLinesAgree(bytes: Uint8Array, blocks: readonly LiveBlock[]): boolean {
  let above: UnitLike | null = null;
  let empty = 0;
  for (const block of blocks) {
    if (isUnwritten(bytes, block)) { if (!block.place) empty += 1; continue; }
    if (above && block.unit && emptyLinesBetween(bytes, above, block.unit) !== empty
      && blankLines(bytes, endOf(bytes, above), block.unit.start)) return false;
    above = block.unit;
    empty = 0;
  }
  return true;
}

/** How many line breaks must stand between two blocks. */
function breaksBetween(prev: LiveBlock, next: LiveBlock): 1 | 2 {
  if (prev.type === "list_item" && next.type === "list_item") return 1;
  return 2;
}

/**
 * The patches that make the note hold `blocks`. Blank lines between two blocks
 * that still follow each other stay as they are; new neighbours get one blank
 * line, items of a list none. With `emptyLines` an empty paragraph between two
 * blocks is one more blank line in the note, and a blank line without one goes.
 */
export function planDocument(bytes: Uint8Array, units: readonly UnitLike[], blocks: readonly LiveBlock[], emptyLines = false): DocumentPlan {
  const w = new Writer(bytes, noteEol(bytes));
  const shown = units.filter((unit) => !HIDDEN.has(unit.kind));
  /** Where each block of the note stands; looking for each from the start took time that grew with the square of their number. */
  const order = new Map(shown.map((unit, at) => [unit, at]));
  const top = units.find((unit) => !HIDDEN.has(unit.kind) || unit.kind === "blank")?.start ?? bytes.length;
  const placed: (Placed | null)[] = [];
  w.keep(0, top);
  if (top > 0 && bytes[top - 1] !== 0x0a && blocks.some((block) => !isUnwritten(bytes, block)) && shown.length === 0
    && units.some((unit) => unit.kind === "frontmatter")) w.put("\n");
  let prev: LiveBlock | null = null;
  /** The base unit whose last bytes were copied last (null: the block before is new, or was cut). */
  let prevUnit: UnitLike | null = null;
  /** The empty paragraphs since the block before. */
  let empty = 0;
  /** Copies the blank lines of the note, as many of them as the blocks show. */
  const keepGap = (start: number, end: number): void => {
    const ends = emptyLines ? blankLines(bytes, start, end) : null;
    const wanted = empty > 0 ? empty + 2 : Math.min(ends?.length ?? 0, 2);
    if (!ends || ends.length === wanted || ends.length === 0) { w.keep(start, end); return; }
    const last = ends[Math.min(ends.length, wanted) - 1];
    w.keep(start, last);
    w.put("\n".repeat(Math.max(0, wanted - ends.length)));
    w.drop(ends[ends.length - 1]);
    w.keep(Math.max(last, ends[ends.length - 1]), end);
  };
  for (let at = 0; at < blocks.length; at += 1) {
    const block = blocks[at];
    if (isUnwritten(bytes, block)) {
      if (emptyLines && prev && !block.place) empty += 1;
      placed.push(null);
      continue;
    }
    const unit = block.unit;
    const index = unit ? order.get(unit) ?? -1 : -1;
    const kept = unit !== null && index >= 0;
    // Between the block before and this one.
    if (kept && !prev && index === 0) w.keep(w.cursor, unit.start);
    else if (kept && prev && prevUnit && shown[index - 1] === prevUnit && block.lead === null && prev.lead === null) {
      const start = endOf(bytes, prevUnit);
      const gap = decoder.decode(bytes.subarray(start, unit.start));
      keepGap(start, unit.start);
      // An empty item right under a paragraph would underline it into a heading.
      if ((prev.type === "paragraph" || prev.type === "quote") && block.type === "list_item" && !block.text.trim() && empty === 0 && breaks(gap) < 2 && unit.content_end > unit.content_start) w.put("\n");
    } else if (prev) {
      const need = empty > 0 ? empty + 2 : breaksBetween(prev, block);
      let done = false;
      if (kept && index > 0) {
        const start = endOf(bytes, shown[index - 1]);
        const gap = decoder.decode(bytes.subarray(start, unit.start));
        // Lines made into one list close up; the gap above a block nobody touched is its own.
        const relisted = need === 1 && !block.clean && breaks(gap) > 1 && (unit.kind !== "list_item" || shown[index - 1].kind !== "list_item");
        if (start >= w.cursor && (breaks(gap) >= need || empty > 0 && breaks(gap) > 0) && gap.trim() === "" && !relisted) {
          keepGap(start, unit.start);
          done = true;
        }
      }
      // A quote cut at its code already ends its line.
      if (!done) w.put("\n".repeat(need - (emptyLines && w.endsLine() ? 1 : 0)));
    } else if (kept) {
      w.drop(unit.start);
    }
    empty = 0;
    const start = w.at;
    if (block.clean) {
      const delta = w.at - unit!.start;
      w.keep(unit!.start, endOf(bytes, unit!));
      placed.push({ start, contentStart: unit!.content_start + delta, contentEnd: unit!.content_end + delta, end: w.at, map: null, delta });
    } else if (block.type === "atom") {
      if (block.raw !== undefined) w.put(block.raw.replace(/\r?\n$/, ""));
      else w.keep(unit!.start, endOf(bytes, unit!));
      placed.push({ start, contentStart: start, contentEnd: w.at, end: w.at, map: null });
    } else if (block.type === "code") {
      placed.push(writeCode(w, block, start, bytes));
    } else {
      let own = kept && block.lead === null;
      let lead = block.lead;
      if (own && endOf(bytes, unit!) > unit!.content_end
        && (!edgeText(block).trim() || block.map!.right[block.map!.text.length] !== unit!.content_end)) {
        // A heading underlined with === was split or joined: the line under it no longer fits.
        own = false;
        lead = unit!.kind === "heading" ? `${"#".repeat((unit as { level?: number }).level ?? 1)} ` : "";
      }
      if (!own && lead === "> " && block.type === "quote" && block.map) lead = sameQuotes(firstPrefix(block.bytes ?? bytes, block.map));
      if (own) w.keep(unit!.start, Math.max(unit!.content_start, block.map!.left[0]));
      else {
        if (kept) w.drop(unit!.content_start);
        w.put(lead ?? "");
      }
      const contentStart = w.at;
      const map = writeText(w, block, !own, lead ?? undefined);
      const contentEnd = w.at;
      // A heading keeps the closing marks after its text.
      const after = unit?.content_end ?? 0;
      const ends = own && (unit!.kind === "heading" || unit!.listHeading) ? block.map!.right[block.map!.text.length] : after;
      const closing = ends < after && /^\s*#+\s*$/.test(decoder.decode(bytes.subarray(ends, after)));
      if (own) w.keep(Math.max(w.cursor, closing ? ends : after), endOf(bytes, unit!));
      placed.push({ start, contentStart, contentEnd, end: w.at, map });
    }
    prev = block;
    prevUnit = kept && (block.type === "atom" || block.type === "code" || block.lead === null
      || endOf(bytes, unit) === unit.content_end) && !splitAfter(blocks[at + 1], block) ? unit : null;
  }
  // The end of the note.
  const last = shown[shown.length - 1];
  const rest = last ? endOf(bytes, last) : w.cursor;
  const tail = decoder.decode(bytes.subarray(Math.max(rest, w.cursor)));
  w.drop(Math.max(rest, w.cursor));
  if (prev && !prevUnit && !tail.startsWith("\n") && !tail.startsWith("\r\n")) w.put("\n");
  w.keep(Math.max(rest, w.cursor), bytes.length);
  return { patches: w.finish(), placed };
}

/** Whether the block after `block` still holds bytes of its unit (the unit was split). */
function splitAfter(next: LiveBlock | undefined, block: LiveBlock): boolean {
  return next !== undefined && next.unit === null && next.map !== null && next.bytes === undefined && block.unit !== null
    && next.map.left[0] <= block.unit.end && next.map.left[0] >= block.unit.start;
}

const breaks = (text: string): number => (text.match(/\n/g) ?? []).length;

/** A code block: the lines of its body, between the fences it has or gets. */
function writeCode(w: Writer, block: LiveBlock, start: number, base: Uint8Array): Placed {
  const { unit, body, map } = block;
  const fence = "`".repeat(Math.max(3, ...(block.text.match(/^ {0,3}`{3,}/gm) ?? []).map((run) => run.trim().length + 1)));
  const lines = (text: string, marks: CharMap | null, at: number): CharMap => {
    // The body's characters, each copied from the note while it still stands.
    const live = { text, marks: new Array<string>(text.length).fill("") };
    const old = marks ?? { text: "", marks: [], left: [at], right: [at], containers: [] };
    const out: CharMap = { text, marks: live.marks, left: [w.at], right: [], containers: [] };
    let p = 0;
    let q = 0;
    const both = (i: number, write: () => void): void => {
      const low = /^[\udc00-\udfff]/.test(text[i]) && i > 0;
      out.right.push(low ? NaN : w.at);
      if (!low) write();
      out.left.push(/^[\ud800-\udbff]/.test(text[i]) && i + 1 < text.length ? NaN : w.at);
    };
    for (const hunk of [...changes(old.text, old.marks, text, live.marks), { from: old.text.length, to: 0, newFrom: text.length, newTo: -1 }]) {
      for (; p < hunk.from; p += 1, q += 1) {
        both(q, () => w.keep(old.right[p], Number.isNaN(old.left[p + 1]) ? old.left[p + 2] : old.left[p + 1]));
      }
      if (hunk.newTo < 0) break;
      for (; q < hunk.newTo; q += 1) {
        both(q, () => w.put(/^[\ud800-\udbff]/.test(text[q]) ? text.slice(q, q + 2) : text[q]));
      }
      p = hunk.to;
    }
    out.right.push(w.at);
    return out;
  };
  // A line that would close the block early needs longer fences around it.
  const opening = unit && body ? decoder.decode(base.subarray(unit.content_start, body.start)).trim() : "";
  const wide = map !== null && block.text.split("\n").some((line) => /^ {0,3}\S/.test(line) && closesFence(opening, line));
  if (unit && body && map && !wide) {
    w.keep(unit.start, body.start);
    if (body.start > unit.start && base[body.start - 1] !== 0x0a) w.put("\n");
    const contentStart = w.at;
    const next = lines(block.text, map, body.start);
    const contentEnd = w.at;
    // A body of no lines has no line break of its own before the closing fence.
    if (body.closed && body.start === body.end && block.text && base[body.end] !== 0x0a && base[body.end] !== 0x0d) w.put("\n");
    w.keep(Math.max(body.end, w.cursor), endOf(base, unit));
    return { start, contentStart, contentEnd, end: w.at, map: next };
  }
  if (unit) w.drop(endOf(base, unit));
  w.put(`${fence}${block.info ?? ""}\n`);
  const contentStart = w.at;
  const next = lines(block.text, null, w.cursor);
  const contentEnd = w.at;
  w.put(`${block.text ? "\n" : ""}${fence}`);
  return { start, contentStart, contentEnd, end: w.at, map: next };
}

/** Where the bytes of a text are cut at position `p`: after what ends there, before what starts there. */
function cutByte(map: CharMap, p: number, side: "before" | "after"): number {
  // Between two joined blocks the cut is where they were joined.
  const cut = map.cuts?.find((each) => each.at === p);
  if (cut) return side === "before" ? cut.ranges[0]?.[1] ?? map.left[p] : cut.ranges[cut.ranges.length - 1]?.[0] ?? map.right[p];
  return map.containers.reduce((byte, c) => c.from === p && c.to > p ? Math.min(byte, outerStart(c)) : byte, map.right[p]);
}

/** The part `[from, to)` of a map. */
export function sliceMap(map: CharMap, from: number, to: number): CharMap {
  return {
    text: map.text.slice(from, to),
    marks: map.marks.slice(from, to),
    left: [from === 0 ? map.left[0] : cutByte(map, from, "after"), ...map.left.slice(from + 1, to + 1)],
    right: [...map.right.slice(from, to), to === map.text.length ? map.right[to] : cutByte(map, to, "before")],
    containers: map.containers
      .filter((c) => c.from < to && c.to > from)
      .map((c) => ({ ...c, from: Math.max(c.from, from) - from, to: Math.min(c.to, to) - from,
        ...(c.from < from || c.to > to ? { clipped: true } : {}) })),
    cuts: (map.cuts ?? []).filter((cut) => (cut.at > from || (cut.at === 0 && from === 0)) && cut.at <= to).map((cut) => ({ ...cut, at: cut.at - from })),
  };
}

/** Two maps in one text; the bytes between them belong to neither. */
export function joinMaps(a: CharMap | null, b: CharMap | null): CharMap | null {
  if (!a || !b) return a ?? b;
  const n = a.text.length;
  const move = (c: Container): Container => ({ ...c, from: c.from + n, to: c.to + n });
  return {
    text: a.text + b.text,
    marks: [...a.marks, ...b.marks],
    left: [...a.left, ...b.left.slice(1)],
    right: [...a.right.slice(0, -1), ...b.right],
    containers: [...a.containers, ...b.containers.map(move)],
    cuts: [...(a.cuts ?? []), { at: n, ranges: [[a.left[n], a.right[n]], [b.left[0], b.right[0]]] }, ...(b.cuts ?? []).map((cut) => ({ ...cut, at: cut.at + n }))],
  };
}

/** The position in `map`'s text of position `at` in the text the editor holds now. */
export function mapPosition(map: CharMap, text: string, at: number): number {
  const blank = (length: number) => new Array<string>(length).fill("");
  if (at >= text.length) return map.text.length;
  let shift = 0;
  for (const hunk of changes(map.text, blank(map.text.length), text, blank(text.length))) {
    if (hunk.newFrom >= at) break;
    if (hunk.newTo >= at) return Math.min(hunk.to, hunk.newTo === at ? hunk.to : Math.max(hunk.from, Math.min(hunk.to, hunk.from + at - hunk.newFrom)));
    shift = hunk.to - hunk.newTo;
  }
  return Math.max(0, Math.min(map.text.length, at + shift));
}

export { ATOM };
