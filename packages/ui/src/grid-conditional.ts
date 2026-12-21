/* Adapted from markdown-spreadsheets/src/feature/conditional.ts and the
   inline-format helpers of src/feature/ops.ts.

MIT License

Copyright (c) 2026 ondreu

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
// Conditional formatting stored as a Markdown comment in the first cell of the
// range it governs:
//
//   | **Total** | 1 200 %%cf F2:F9 > 1000 bold%% |
//
// The note stays plain Markdown: the rule is an ordinary comment and the
// format is written into the matching cells as inline Markdown, so a reader
// without Frostflake still sees the bold value. The pass is idempotent:
// matching adds the mark, a cell that no longer matches loses it, and a
// comparison that cannot judge a cell leaves it alone.
import { columnName } from "./grid.ts";

export type ConditionalFormat = "bold" | "italic" | "strike" | "code" | "highlight";
export type ConditionalOp = ">" | ">=" | "<" | "<=" | "=" | "<>" | "contains";
export type ConditionalRange = { r1: number; c1: number; r2: number; c2: number };
export type ConditionalRule = ConditionalRange & {
  op: ConditionalOp;
  value: string;
  format: ConditionalFormat;
  /** Cells whose mark this rule wrote, so it only ever unwraps its own marks. */
  applied?: string[];
  /** The cell holding the comment, which is where the rule is written back to. */
  row: number;
  col: number;
};

const OPS: readonly ConditionalOp[] = [">", ">=", "<", "<=", "=", "<>", "contains"];
const FORMAT_ALIASES: Record<string, ConditionalFormat> = {
  bold: "bold",
  italic: "italic",
  strike: "strike",
  strikethrough: "strike",
  code: "code",
  mono: "code",
  highlight: "highlight",
  mark: "highlight",
};
const MARKERS: Record<ConditionalFormat, string> = {
  bold: "**",
  italic: "*",
  strike: "~~",
  code: "`",
  highlight: "==",
};
const RANGE_RE = /^([A-Za-z]+)(\d+)(?::([A-Za-z]+)(\d+))?$/;

/** A1 column letters to a zero-based index; -1 when the text is not letters. */
function colIndex(letters: string): number {
  let value = 0;
  for (const char of letters.toUpperCase()) {
    const code = char.charCodeAt(0);
    if (code < 65 || code > 90) return -1;
    value = value * 26 + (code - 64);
  }
  return value - 1;
}

/** Numbers accept space thousands and comma decimals, as the grid does. */
function parseNumber(value: string): number | null {
  const trimmed = value.trim().replace(/[\u00a0\u202f\u2009]/g, "");
  if (!trimmed) return null;
  const plain = trimmed.replace(/ (?=\d)/g, "").replace(",", ".");
  if (!/^[-+]?\d+(?:\.\d+)?$/.test(plain)) return null;
  const parsed = Number(plain);
  return Number.isFinite(parsed) ? parsed : null;
}

/* ------------------------------------------------------------------ comments */

/** Splits a cell into its display text and trailing `%%…%%` comments. */
export function splitCellComments(raw: string): { display: string; comments: string[] } {
  const comments: string[] = [];
  let value = raw;
  for (;;) {
    const trimmed = value.replace(/\s+$/, "");
    if (!trimmed.endsWith("%%")) break;
    const open = trimmed.lastIndexOf("%%", trimmed.length - 3);
    if (open === -1) break;
    const body = trimmed.slice(open + 2, trimmed.length - 2);
    if (body.includes("%%")) break;
    comments.unshift(body);
    value = trimmed.slice(0, open);
  }
  // A cell with no comment keeps its trailing spaces byte-for-byte; before a
  // comment they are the separator between the display and the comment.
  return { display: comments.length === 0 ? raw : value.trimEnd(), comments };
}

export function joinCellComments(display: string, comments: readonly string[]): string {
  if (comments.length === 0) return display;
  const tail = comments.map((body) => `%%${body}%%`).join(" ");
  return display === "" ? tail : `${display} ${tail}`;
}

/* ------------------------------------------------------------------- parsing */

function encodeValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/\|/g, "\\|").replace(/"/g, '\\"');
}

function decodeValue(value: string): string {
  return value.replace(/\\(.)/g, "$1");
}

function tokenize(text: string): string[] {
  const out: string[] = [];
  let index = 0;
  while (index < text.length) {
    if (/\s/.test(text[index]!)) { index += 1; continue; }
    if (text[index] === '"') {
      let token = "";
      let end = index + 1;
      while (end < text.length) {
        if (text[end] === "\\" && end + 1 < text.length) { token += text[end]! + text[end + 1]!; end += 2; continue; }
        if (text[end] === '"') break;
        token += text[end];
        end += 1;
      }
      out.push(token);
      index = text[end] === '"' ? end + 1 : end;
      continue;
    }
    let end = index;
    while (end < text.length && !/\s/.test(text[end]!)) end += 1;
    out.push(text.slice(index, end));
    index = end;
  }
  return out;
}

/**
 * `cf [range] <op> <value> <format>` -> its parts, or null for anything that
 * is not a rule. A malformed rule stays in the note untouched and is ignored.
 */
export function parseConditionalRule(body: string): { range: ConditionalRange | null; op: ConditionalOp; value: string; format: ConditionalFormat; applied?: string[] } | null {
  let rest = body.replace(/^cf\s+/i, "").trim();
  if (rest === "") return null;
  let range: ConditionalRange | null = null;
  const first = /^(\S+)\s+/.exec(rest);
  const head = first?.[1] ?? rest;
  if (!OPS.includes(head as ConditionalOp)) {
    const match = RANGE_RE.exec(head);
    if (match === null) return null;
    const c1 = colIndex(match[1]!);
    const r1 = Number.parseInt(match[2]!, 10) - 1;
    const c2 = match[3] === undefined ? c1 : colIndex(match[3]);
    const r2 = match[4] === undefined ? r1 : Number.parseInt(match[4], 10) - 1;
    if (c1 < 0 || c2 < 0 || r1 < 0 || r2 < 0) return null;
    range = { r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) };
    rest = rest.slice(first?.[0].length ?? head.length).trim();
  }
  const tokens = tokenize(rest);
  const op = tokens.shift() as ConditionalOp | undefined;
  if (op === undefined || !OPS.includes(op)) return null;
  let applied: string[] | undefined;
  if (tokens.length > 1 && tokens[tokens.length - 1]!.startsWith("@")) {
    const list = tokens.pop()!.slice(1).split(",").filter(Boolean);
    if (list.length > 0) applied = list;
  }
  const formatToken = tokens.pop();
  if (formatToken === undefined) return null;
  const format = FORMAT_ALIASES[formatToken.toLowerCase()];
  if (format === undefined) return null;
  const value = decodeValue(tokens.join(" "));
  if (value === "" && op !== "=" && op !== "<>") return null;
  return applied ? { range, op, value, format, applied } : { range, op, value, format };
}

/** The full `%%cf …%%` comment for a rule, with the range always named. */
export function formatConditionalRule(rule: ConditionalRange & { op: ConditionalOp; value: string; format: ConditionalFormat; applied?: string[] }): string {
  const range = rule.r1 === rule.r2 && rule.c1 === rule.c2
    ? `${columnName(rule.c1)}${rule.r1 + 1}`
    : `${columnName(rule.c1)}${rule.r1 + 1}:${columnName(rule.c2)}${rule.r2 + 1}`;
  const encoded = encodeValue(rule.value);
  const value = encoded === "" ? "" : /\s/.test(rule.value) ? `"${encoded}" ` : `${encoded} `;
  const applied = rule.applied && rule.applied.length > 0 ? ` @${rule.applied.join(",")}` : "";
  return `%%cf ${range} ${rule.op} ${value}${rule.format}${applied}%%`;
}

/** Every conditional rule in a table, in cell order, anchored at its comment. */
export function conditionalRules(rows: string[][]): ConditionalRule[] {
  const out: ConditionalRule[] = [];
  rows.forEach((row, rowIndex) => {
    (row ?? []).forEach((raw, colIndexValue) => {
      if (!raw || !raw.includes("%%cf")) return;
      for (const body of splitCellComments(raw).comments) {
        if (!/^cf\s/i.test(body)) continue;
        const parsed = parseConditionalRule(body);
        if (parsed === null) continue;
        const range = parsed.range ?? { r1: rowIndex, c1: colIndexValue, r2: rowIndex, c2: colIndexValue };
        out.push({
          ...range, op: parsed.op, value: parsed.value, format: parsed.format,
          ...(parsed.applied ? { applied: parsed.applied } : {}),
          row: rowIndex, col: colIndexValue,
        });
      }
    });
  });
  return out;
}

/* ------------------------------------------------------------------ formats */

function wrapMarker(value: string, format: ConditionalFormat): string {
  const marker = MARKERS[format];
  return `${marker}${value}${marker}`;
}

/** Whether the exact outer layer is the given format's marker. */
function outerIs(value: string, format: ConditionalFormat): boolean {
  const marker = MARKERS[format];
  if (value.length <= marker.length * 2) return false;
  if (!value.startsWith(marker) || !value.endsWith(marker)) return false;
  // `**x**` must not be read as italic `*…*` with an empty inner half.
  if (format === "italic" && value.startsWith("**") && value.endsWith("**")) return false;
  return true;
}

function stripOuter(value: string, format: ConditionalFormat): string {
  const marker = MARKERS[format];
  return value.slice(marker.length, value.length - marker.length);
}

export function hasInlineFormat(value: string, format: ConditionalFormat): boolean {
  let current = value;
  for (;;) {
    const layer = (Object.keys(MARKERS) as ConditionalFormat[]).find((candidate) => outerIs(current, candidate));
    if (!layer) return false;
    if (layer === format) return true;
    current = stripOuter(current, layer);
  }
}

export function addInlineFormat(value: string, format: ConditionalFormat): string {
  return hasInlineFormat(value, format) ? value : wrapMarker(value, format);
}

export function removeInlineFormat(value: string, format: ConditionalFormat): string {
  if (outerIs(value, format)) return stripOuter(value, format);
  const layer = (Object.keys(MARKERS) as ConditionalFormat[]).find((candidate) => outerIs(value, candidate));
  if (!layer) return value;
  return wrapMarker(removeInlineFormat(stripOuter(value, layer), format), layer);
}

/** The cell text without its inline Markdown marks, for comparisons. */
export function plainCellText(value: string): string {
  let current = value.trim();
  for (;;) {
    const layer = (Object.keys(MARKERS) as ConditionalFormat[]).find((candidate) => outerIs(current, candidate));
    if (!layer) return current;
    current = stripOuter(current, layer).trim();
  }
}

/* ----------------------------------------------------------------- matching */

function ruleVerdict(rule: ConditionalRule, display: string): boolean | null {
  const text = plainCellText(display);
  switch (rule.op) {
    case "=":
      return text.toLowerCase() === rule.value.trim().toLowerCase();
    case "<>":
      return text.toLowerCase() !== rule.value.trim().toLowerCase();
    case "contains":
      return text.toLowerCase().includes(rule.value.trim().toLowerCase());
    default: {
      const left = parseNumber(text);
      const right = parseNumber(rule.value);
      // A numeric rule cannot judge text; leaving the cell alone keeps a
      // manually bolded "Done" out of the rule's reach.
      if (left === null || right === null) return null;
      if (rule.op === ">") return left > right;
      if (rule.op === ">=") return left >= right;
      if (rule.op === "<") return left < right;
      return left <= right;
    }
  }
}

/** A short, stable fingerprint of a cell's text (FNV-1a, base 36). */
export function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36).padStart(7, "0").slice(-6);
}

/**
 * Applies every rule in the table to the cells it governs and returns the
 * cells that changed. The rule comment stays in its anchor cell; matching
 * cells gain the rule's inline Markdown and cells that no longer match lose
 * only that mark.
 */
export function applyConditionalFormatting(rows: string[][]): { rows: string[][]; changed: { row: number; column: number }[] } {
  const rules = conditionalRules(rows);
  if (rules.length === 0) return { rows, changed: [] };
  const next = rows.map((row) => [...row]);
  const changedKeys = new Set<string>();
  const markChanged = (row: number, column: number) => {
    while (next.length <= row) next.push([]);
    if (!next[row]) next[row] = [];
    changedKeys.add(`${row}:${column}`);
  };
  const sortAddresses = (list: string[]) => [...list].sort((a, b) => {
    const one = /^([A-Za-z]+)(\d+)$/.exec(a);
    const two = /^([A-Za-z]+)(\d+)$/.exec(b);
    if (!one || !two) return a.localeCompare(b);
    const rowOrder = Number(one[2]) - Number(two[2]);
    return rowOrder !== 0 ? rowOrder : colIndex(one[1]!) - colIndex(two[1]!);
  });
  for (const rule of rules) {
    // Provenance entries are "A2~fingerprint": the cell and a fingerprint of
    // the exact text this rule wrote there. A mark is removed only while the
    // cell still holds that text; after any other edit (in the grid, in the
    // source, or a hand-written entry without a fingerprint) the entry is
    // dropped and the cell is left as the user wrote it.
    const previous = new Map<string, string | null>();
    for (const entry of rule.applied ?? []) {
      const [address, print] = entry.split("~");
      if (address) previous.set(address, print ?? null);
    }
    const nextApplied = new Map<string, string>();
    for (const entry of rule.applied ?? []) {
      const [address] = entry.split("~");
      if (address) nextApplied.set(address, entry);
    }
    for (let row = rule.r1; row <= rule.r2; row += 1) {
      for (let col = rule.c1; col <= rule.c2; col += 1) {
        const raw = next[row]?.[col] ?? "";
        const { display, comments } = splitCellComments(raw);
        const core = display.trim();
        if (core === "") continue;
        const verdict = ruleVerdict(rule, core);
        if (verdict === null) continue;
        const address = `${columnName(col)}${row + 1}`;
        let nextCore = core;
        if (verdict) {
          if (hasInlineFormat(core, rule.format)) {
            // Already marked (by this rule earlier or by the user): keep the
            // provenance as it was, never claim a user's mark.
            continue;
          }
          nextCore = addInlineFormat(core, rule.format);
          nextApplied.set(address, `${address}~${fingerprint(nextCore)}`);
        } else {
          if (!previous.has(address)) continue;
          nextApplied.delete(address);
          const print = previous.get(address);
          if (print === null || print !== fingerprint(core)) continue;
          nextCore = removeInlineFormat(core, rule.format);
        }
        const leading = /^\s*/.exec(display)![0];
        const trailing = /\s*$/.exec(display)![0];
        const formatted = leading + nextCore + trailing;
        if (formatted === display) continue;
        markChanged(row, col);
        next[row]![col] = joinCellComments(formatted, comments);
      }
    }
    // Rewrite the rule comment with the cells it owns now; this is what lets
    // a later pass remove its own mark without touching a user-typed one.
    const anchorRaw = next[rule.row]?.[rule.col] ?? "";
    const anchor = splitCellComments(anchorRaw);
    const rewritten = formatConditionalRule({
      ...rule, applied: nextApplied.size > 0
        ? sortAddresses([...nextApplied.keys()]).map((address) => nextApplied.get(address)!) : undefined,
    }).slice(2, -2);
    let replaced = false;
    const comments = anchor.comments.map((body) => {
      if (replaced) return body;
      const parsed = parseConditionalRule(body);
      if (!parsed) return body;
      const range = parsed.range ?? { r1: rule.row, c1: rule.col, r2: rule.row, c2: rule.col };
      const same = parsed.op === rule.op && parsed.value === rule.value && parsed.format === rule.format
        && range.r1 === rule.r1 && range.c1 === rule.c1 && range.r2 === rule.r2 && range.c2 === rule.c2;
      if (!same) return body;
      replaced = true;
      return rewritten;
    });
    if (!replaced) comments.push(rewritten);
    const nextAnchor = joinCellComments(anchor.display, comments);
    if (nextAnchor !== anchorRaw) {
      markChanged(rule.row, rule.col);
      next[rule.row]![rule.col] = nextAnchor;
    }
  }
  const changed = [...changedKeys].map((key) => {
    const [row, column] = key.split(":").map(Number);
    return { row: row!, column: column! };
  }).sort((a, b) => a.row - b.row || a.column - b.column);
  return { rows: changed.length ? next : rows, changed };
}
