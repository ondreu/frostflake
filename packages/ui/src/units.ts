// Pure helpers for the live-preview editor: byte ranges of units, the one
// patch an editing session sends, task toggles, and display-only inline
// Markdown. Nothing here re-serializes a note: every write is a patch
// against the original bytes, and bytes outside it stay as they were.
//
// Self-contained (no imports) so `node --test` runs it directly.

export type UnitKind =
  | "bom" | "frontmatter" | "blank" | "heading" | "paragraph" | "list_item" | "list_paragraph"
  | "quote" | "table" | "fence" | "indented_code" | "html" | "rule" | "reference";

export type Unit = {
  kind: UnitKind;
  start: number;
  end: number;
  content_start: number;
  content_end: number;
  level: number;
  ordered: boolean;
  task: { offset: number; checked: boolean } | null;
  hash: string;
  /** Inline spans from the tree, byte ranges into the note. */
  inline: Inline[];
  /** Table rows (header and body, no delimiter row), each cell with its range. */
  cells: Cell[][];
  /** Column alignment for a table; empty for other units. */
  aligns: ("left" | "center" | "right" | null)[];
};

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

export function utf8Length(text: string): number {
  return encoder.encode(text).length;
}

/** The text of a UTF-8 byte range of `source`. */
export function sliceBytes(source: string, start: number, end: number): string {
  return decoder.decode(encoder.encode(source).subarray(start, end));
}

/** What the user sees and types: every line ending as `\n`. */
export function visible(raw: string): string {
  return raw.replace(/\r\n?/g, "\n");
}

/** The line ending new lines in this text get: its first one, else `fallback`. */
export function lineEnding(raw: string, fallback = "\n"): "\n" | "\r\n" {
  const match = /\r\n|\n/.exec(raw);
  if (match) return match[0] as "\n" | "\r\n";
  return fallback === "\r\n" ? "\r\n" : "\n";
}

function isLowSurrogate(code: number) {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * The smallest change from `before` to `after`: a common prefix and suffix
 * stay, `[start, end)` of `before` becomes `text`. Never splits a surrogate
 * pair.
 */
export function diff(before: string, after: string): { start: number; end: number; text: string } {
  let start = 0;
  const limit = Math.min(before.length, after.length);
  while (start < limit && before.charCodeAt(start) === after.charCodeAt(start)) start += 1;
  if (start > 0 && isLowSurrogate(before.charCodeAt(start))) start -= 1;
  let suffix = 0;
  while (
    suffix < limit - start &&
    before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)
  ) suffix += 1;
  // Keep the suffix from starting inside a pair.
  if (suffix > 0 && isLowSurrogate(before.charCodeAt(before.length - suffix))) suffix -= 1;
  return { start, end: before.length - suffix, text: after.slice(start, after.length - suffix) };
}

/** The raw (source) index of a visible index, where `\r\n` is one visible character. */
function rawIndex(raw: string, visibleIndex: number): number {
  let seen = 0;
  let index = 0;
  while (seen < visibleIndex && index < raw.length) {
    index += raw.startsWith("\r\n", index) ? 2 : 1;
    seen += 1;
  }
  return index;
}

export type Patch = { startByte: number; endByte: number; replacement: string };

/**
 * The changed ranges between two strings, from an exact character diff
 * (Myers): `[start, end)` of `before` becomes `text`. What lies between
 * hunks is common to both. Never splits a surrogate pair. Above `limit`
 * edits it gives one hunk over the changed middle.
 */
export function hunks(before: string, after: string, limit = 4000): { start: number; end: number; text: string }[] {
  const outer = diff(before, after);
  if (outer.start === outer.end && outer.text === "") return [];
  const a = before.slice(outer.start, outer.end);
  const b = outer.text;
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, limit);
  const offset = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a.charCodeAt(x) === b.charCodeAt(y)) { x += 1; y += 1; }
      v[offset + k] = x;
      if (x >= n && y >= m) { found = d; break; }
    }
  }
  if (found < 0) return [outer];
  // Walk back to the edit script, as matched (common) runs.
  const common: [number, number, number][] = []; // [x, y, length] in a and b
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
  const out: { start: number; end: number; text: string }[] = [];
  let ax = 0;
  let by = 0;
  for (const [cx, cy, length] of [...common, [n, m, 0] as [number, number, number]]) {
    if (cx > ax || cy > by) out.push({ start: ax, end: cx, text: b.slice(by, cy) });
    ax = cx + length;
    by = cy + length;
  }
  // Keep surrogate pairs whole: widen a hunk over a pair it cuts, merging
  // hunks that then touch.
  const merged: { start: number; end: number; text: string }[] = [];
  for (const hunk of out) {
    let { start, end } = hunk;
    let lead = "";
    let trail = "";
    if (start > 0 && isLowSurrogate(a.charCodeAt(start))) { start -= 1; lead = a[start]; }
    if (end < n && isLowSurrogate(a.charCodeAt(end))) { trail = a[end]; end += 1; }
    const text = lead + hunk.text + trail;
    const last = merged[merged.length - 1];
    if (last && last.end >= start) {
      last.text += a.slice(last.end, start) + text;
      last.end = end;
    } else {
      merged.push({ start, end, text });
    }
  }
  return merged.map((hunk) => ({ start: hunk.start + outer.start, end: hunk.end + outer.start, text: hunk.text }));
}

/**
 * The one patch that turns the session's original text (`base`, raw, at
 * byte `at` of the note) into what the user typed (`edited`, visible).
 * The changed hunks come from an exact diff of the visible text; between
 * them the patch carries the original raw bytes unchanged, so it writes
 * the same bytes as one patch per hunk would: untouched text, including
 * its line endings, stays byte for byte. New lines get `eol`. Null when
 * nothing changed.
 */
export function sessionPatch(at: number, base: string, edited: string, eol: "\n" | "\r\n"): Patch | null {
  const changes = hunks(visible(base), edited);
  if (changes.length === 0) return null;
  const rawStart = rawIndex(base, changes[0].start);
  const rawEnd = rawIndex(base, changes[changes.length - 1].end);
  let replacement = "";
  let cursor = rawStart;
  for (const change of changes) {
    const from = rawIndex(base, change.start);
    replacement += base.slice(cursor, from) + change.text.replace(/\n/g, eol);
    cursor = rawIndex(base, change.end);
  }
  replacement += base.slice(cursor, rawEnd);
  if (base.slice(rawStart, rawEnd) === replacement) return null;
  return {
    startByte: at + utf8Length(base.slice(0, rawStart)),
    endByte: at + utf8Length(base.slice(0, rawEnd)),
    replacement,
  };
}

/** Applies a patch to a raw string that starts at byte `at`. */
export function applyPatch(raw: string, at: number, patch: Patch): string {
  const bytes = encoder.encode(raw);
  return decoder.decode(bytes.subarray(0, patch.startByte - at))
    + patch.replacement
    + decoder.decode(bytes.subarray(patch.endByte - at));
}

/** The one-byte patch that ticks or unticks a task box. */
export function taskToggle(task: NonNullable<Unit["task"]>): Patch {
  return { startByte: task.offset, endByte: task.offset + 1, replacement: task.checked ? " " : "x" };
}

/**
 * Finds the unit an edit was made in after the note changed elsewhere: the
 * unit with the same bytes (hash) nearest its old position. Null when it
 * changed or is gone.
 */
export function findUnit(units: Unit[], hash: string, oldStart: number): Unit | null {
  let best: Unit | null = null;
  for (const unit of units) {
    if (unit.hash !== hash) continue;
    if (!best || Math.abs(unit.start - oldStart) < Math.abs(best.start - oldStart)) best = unit;
  }
  return best;
}

// Display-only inline Markdown. It never feeds a write.

export type Inline =
  | { t: "text"; text: string }
  | { t: "code"; text: string }
  | { t: "strong" | "em" | "del" | "mark"; children: Inline[] }
  | { t: "link"; href: string; children: Inline[] }
  | { t: "wikilink"; target: string; label: string }
  | { t: "tag"; tag: string }
  | { t: "field"; key: string; value: string }
  | { t: "comment"; text: string }
  | { t: "br" };

export type Cell = { start: number; end: number; inline: Inline[] };

const PAIRS: [string, "strong" | "em" | "del" | "mark"][] = [
  ["**", "strong"], ["__", "strong"], ["~~", "del"], ["==", "mark"], ["*", "em"], ["_", "em"],
];

/** Links that may open: web and mail only. */
export function safeHref(href: string): string | null {
  return /^(https?:|mailto:)/i.test(href.trim()) ? href.trim() : null;
}

export function inline(text: string): Inline[] {
  const out: Inline[] = [];
  let plain = "";
  const flush = () => {
    if (plain) out.push({ t: "text", text: plain });
    plain = "";
  };
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length && /[\\`*_~=[\]#()!|<>-]/.test(text[i + 1])) {
      plain += text[i + 1];
      i += 2;
      continue;
    }
    if (ch === "\n") {
      // A hard break: two spaces or a backslash before the line ending.
      if (/ {2,}$/.test(plain)) {
        plain = plain.replace(/ +$/, "");
        flush();
        out.push({ t: "br" });
      } else {
        plain += " ";
      }
      i += 1;
      continue;
    }
    if (ch === "`") {
      const ticks = /^`+/.exec(rest)![0];
      const close = text.indexOf(ticks, i + ticks.length);
      if (close > 0) {
        flush();
        out.push({ t: "code", text: text.slice(i + ticks.length, close).replace(/\n/g, " ") });
        i = close + ticks.length;
        continue;
      }
    }
    if (rest.startsWith("%%")) {
      const close = text.indexOf("%%", i + 2);
      if (close > 0) {
        flush();
        out.push({ t: "comment", text: text.slice(i + 2, close).trim() });
        i = close + 2;
        continue;
      }
    }
    if (ch === "[" || ch === "(") {
      // An inline field, `[key:: value]` or `(key:: value)`.
      const match = (ch === "[" ? /^\[([\p{L}\p{N}_ -]+)::\s*([^\]\n]*)\]/u : /^\(([\p{L}\p{N}_ -]+)::\s*([^)\n]*)\)/u).exec(rest);
      if (match) {
        flush();
        out.push({ t: "field", key: match[1].trim(), value: match[2].trim() });
        i += match[0].length;
        continue;
      }
    }
    if (rest.startsWith("[[")) {
      const close = text.indexOf("]]", i + 2);
      if (close > 0) {
        const inner = text.slice(i + 2, close);
        const [target, label] = inner.split("|");
        flush();
        out.push({ t: "wikilink", target: target.trim(), label: (label ?? target).trim() });
        i = close + 2;
        continue;
      }
    }
    if (ch === "[") {
      const match = /^\[([^\]\n]*)\]\(([^)\s]*)(?:\s+"[^"]*")?\)/.exec(rest);
      if (match) {
        flush();
        out.push({ t: "link", href: match[2], children: inline(match[1]) });
        i += match[0].length;
        continue;
      }
    }
    if (ch === "<") {
      const match = /^<((?:https?:\/\/|mailto:)[^>\s]+)>/.exec(rest);
      if (match) {
        flush();
        out.push({ t: "link", href: match[1], children: [{ t: "text", text: match[1] }] });
        i += match[0].length;
        continue;
      }
    }
    if (ch === "#" && (i === 0 || /[\s(]/.test(text[i - 1]))) {
      const match = /^#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/u.exec(rest);
      if (match) {
        flush();
        out.push({ t: "tag", tag: match[1] });
        i += match[0].length;
        continue;
      }
    }
    const pair = PAIRS.find(([mark]) => rest.startsWith(mark));
    if (pair) {
      const [mark, kind] = pair;
      const after = text[i + mark.length];
      const close = after && !/\s/.test(after) ? text.indexOf(mark, i + mark.length + 1) : -1;
      const wordy = mark[0] === "_" && i > 0 && /\w/.test(text[i - 1]);
      if (close > 0 && !/\s/.test(text[close - 1]) && !wordy) {
        flush();
        out.push({ t: kind, children: inline(text.slice(i + mark.length, close)) });
        i = close + mark.length;
        continue;
      }
    }
    plain += ch;
    i += 1;
  }
  flush();
  return out;
}

/** The cells of a table row, without the outer pipes. */
export function tableCells(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  for (let i = 0; i < row.length; i += 1) {
    if (row[i] === "\\" && row[i + 1] === "|") {
      cell += "|";
      i += 1;
    } else if (row[i] === "|") {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += row[i];
    }
  }
  cells.push(cell.trim());
  return cells;
}

export type PropertyValue = string | string[];

function unquote(value: string): string {
  const trimmed = value.trim();
  if (/^".*"$/.test(trimmed)) return trimmed.slice(1, -1).replace(/\\"/g, '"');
  if (/^'.*'$/.test(trimmed)) return trimmed.slice(1, -1).replace(/''/g, "'");
  return trimmed;
}

/**
 * Frontmatter as properties for display: `key: value`, flow lists
 * (`[a, b]`), and block lists (`- a`). Display only; edits are byte
 * patches of the source.
 */
export function properties(yaml: string): [string, PropertyValue][] {
  const out: [string, PropertyValue][] = [];
  for (const line of visible(yaml).split("\n")) {
    const item = /^\s+-\s+(.*)$/.exec(line) ?? /^-\s+(.*)$/.exec(line);
    if (item && out.length) {
      const last = out[out.length - 1];
      last[1] = [...(Array.isArray(last[1]) ? last[1] : last[1] ? [last[1]] : []), unquote(item[1])];
      continue;
    }
    const match = /^([^\s:#][^:]*):\s*(.*)$/.exec(line);
    if (!match) continue;
    const value = match[2].trim();
    const flow = /^\[(.*)\]$/.exec(value);
    out.push([match[1].trim(), flow ? flow[1].split(",").map(unquote).filter(Boolean) : unquote(value)]);
  }
  return out;
}

/** The ISO date a link names (`2026-12-05`, or a path ending in one), else null. */
export function dateLink(target: string): string | null {
  const name = target.split("/").pop()!.replace(/\.md$/i, "");
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(name);
  if (!match) return null;
  const date = new Date(Date.UTC(+match[1], +match[2] - 1, +match[3]));
  return date.getUTCMonth() === +match[2] - 1 && date.getUTCDate() === +match[3] ? name : null;
}

/** An ISO date relative to `today` (local calendar days): Today, Yesterday, In 3 days, Dec 5, ... */
export function relativeDate(iso: string, today: Date): string {
  const [year, month, day] = iso.split("-").map(Number);
  const days = Math.round(
    (Date.UTC(year, month - 1, day) - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86_400_000);
  if (Math.abs(days) < 7) {
    const text = new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(days, "day");
    return text[0].toUpperCase() + text.slice(1);
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  const sameYear = year === today.getFullYear();
  return new Intl.DateTimeFormat("en", {
    month: "short", day: "numeric", year: sameYear ? undefined : "numeric", timeZone: "UTC",
  }).format(date);
}
