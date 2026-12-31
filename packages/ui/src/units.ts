// Pure helpers for the live-preview editor: byte ranges of units, the one
// patch an editing session sends, task toggles, and display-only inline
// Markdown. Nothing here re-serializes a note: every write is a patch
// against the original bytes, and bytes outside it stay as they were.
//
// Self-contained (only types are imported) so `node --test` runs it directly.
import { shortDate } from "./date-format.ts";
import type { VaultTask } from "./host";

export type UnitKind =
  | "bom" | "frontmatter" | "blank" | "heading" | "paragraph" | "list_item" | "list_paragraph"
  | "quote" | "table" | "fence" | "indented_code" | "html" | "rule" | "reference"
  | "footnote_definition" | "math_block";

export type Unit = {
  kind: UnitKind;
  start: number;
  end: number;
  content_start: number;
  content_end: number;
  level: number;
  listHeading?: number;
  ordered: boolean;
  task: { offset: number; checked: boolean; mark: string } | null;
  hash: string;
  /** Inline spans from the tree, byte ranges into the note. */
  inline: Inline[];
  /** Table rows (header and body, no delimiter row), each cell with its range. */
  cells: Cell[][];
  /** Column alignment for a table; empty for other units. */
  aligns: ("left" | "center" | "right" | null)[];
  /** The task a list item is, when it carries the vault's task tag. */
  vaultTask?: VaultTask;
  /** The task's name with its links and emphasis, when it has any. */
  titleInline?: Inline[];
};

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

export function utf8Length(text: string): number {
  return encoder.encode(text).length;
}

/** The text of a UTF-8 byte range of `source`. */
// A note is cut into its blocks one after another: the bytes of the last text are kept.
let last = { source: "", bytes: new Uint8Array() };
export function sliceBytes(source: string, start: number, end: number): string {
  if (last.source !== source) last = { source, bytes: encoder.encode(source) };
  return decoder.decode(last.bytes.subarray(start, end));
}

/** What the user sees and types: every line ending as `\n`. */
export function visible(raw: string): string {
  return raw.replace(/\r\n?/g, "\n");
}

/** The task marker a line already carries, or null when it is not a task. */
export function taskMarkerOf(rawPrefix: string): string | null {
  return /^([ \t]*[-*+][ \t]+\[[ !#-\/:-Za-z{-~]\][ \t]*)/.exec(rawPrefix)?.[1] ?? null;
}

/**
 * Text typed into a task line that already shows its checkbox may start with
 * another "- [ ] " (Enter made the next task, so the user retyped the marker).
 * The second marker is not prose: drop it so the bytes never become
 * "- [ ] - [ ] Bread".
 */
export function stripDuplicateTaskMarker(rawPrefix: string, text: string): string {
  if (!taskMarkerOf(rawPrefix)) return text;
  const typed = /^([ \t]*[-*+][ \t]+\[[ !#-\/:-Za-z{-~]\][ \t]+)/.exec(text)?.[1];
  return typed ? text.slice(typed.length) : text;
}

/**
 * Whether a dirty node must be rebuilt from the saved bytes after a save.
 * TYP-01: several Enter-separated paragraphs are captured as one append, so
 * the head node can hold only its first line while the note holds them all.
 * R1: the live node can still show a task marker the save stripped, so the
 * raw text disagrees with the clean bytes while the file itself is correct.
 * A real edit typed during the save stays dirty either way.
 */
export function rebuildFromBytes(o: {
  rebased: boolean; liveText: string; baseText: string; taskPrefix: string | null;
}): boolean {
  if (!o.rebased || !o.liveText || o.liveText === o.baseText) return false;
  if (o.baseText.startsWith(o.liveText)) return true;
  return o.taskPrefix !== null && stripDuplicateTaskMarker(o.taskPrefix, o.liveText) === o.baseText;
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
 * The patches that turn `before` into `after`, keeping every byte outside
 * the changed middle: the common prefix and suffix stay, so a whole-note
 * replacement the editor saves after a merge or a draft restore preserves
 * the note's bytes everywhere the two texts agree (WEX-01/WEX-02).
 * Byte offsets count UTF-8 bytes of `before` as stored (with its BOM and
 * CRLF); `after` is the wanted source text.
 */
export function wholeNotePatches(before: string, after: string): Patch[] {
  if (before === after) return [];
  const encoder = new TextEncoder();
  let start = 0;
  const min = Math.min(before.length, after.length);
  while (start < min && before[start] === after[start]) start += 1;
  let end = before.length;
  let afterEnd = after.length;
  while (end > start && afterEnd > start && before[end - 1] === after[afterEnd - 1]) {
    end -= 1;
    afterEnd -= 1;
  }
  // Two characters beyond the basic plane can share half of their UTF-16 pair:
  // a range cutting one in two would count the wrong bytes and break the file.
  const high = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
  const low = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;
  if (start > 0 && high(before.charCodeAt(start - 1))) start -= 1;
  if (end < before.length && low(before.charCodeAt(end))) { end += 1; afterEnd += 1; }
  const byteAt = (text: string, units: number) => encoder.encode(text.slice(0, units)).length;
  return [{
    startByte: byteAt(before, start),
    endByte: byteAt(before, end),
    replacement: after.slice(start, afterEnd),
  }];
}

/** One editor step: replace `startUtf16..endUtf16` of the visible text inside the unit `unitHash`. */
export type Step = { unitHash: string; startUtf16: number; endUtf16: number; text: string };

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

/** The plan for ticking a task in a rendered query result: one byte, at the queried revision. */
export type TogglePlan =
  | { kind: "ready"; revision: string; patch: Patch }
  | { kind: "conflict" }
  | { kind: "missing" };

/**
 * Plans a query result's checkbox edit against the note the query read. The
 * core parses that note again for the task mark; a stale result plans nothing,
 * so no other byte of the note can be overwritten.
 */
export async function planTaskToggle(
  host: Pick<import("./host").NoteHost, "readNote" | "blocks">,
  task: Pick<import("./host").VaultTask, "path" | "revision" | "start_byte">,
): Promise<TogglePlan> {
  const latest = await host.readNote(task.path);
  if (latest.revision !== task.revision) return { kind: "conflict" };
  const unit = (await host.blocks(latest.source)).find((entry) => entry.start === task.start_byte && entry.task);
  if (!unit?.task) return { kind: "missing" };
  return { kind: "ready", revision: latest.revision, patch: taskToggle(unit.task) };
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

export type Cell = { start: number; end: number; inline: Inline[] };

/** Links that may be shown: web and mail only. */
export function safeHref(href: string): string | null {
  return /^(https?:|mailto:)/i.test(href.trim()) ? href.trim() : null;
}

/** http(s) addresses safe to hand to the host's `openUrl`; everything else refused. */
export function webHref(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  return url.href;
}

/**
 * Display numbers for list items. `raw[i]` is the marker exactly as typed in
 * the note (`1.`, `5)`, `-`). Markdown allows `1.` on every line, so numbering
 * follows the order and indent level here only: nothing writes the note back.
 * A list paragraph continues its item; any other unit ends the list.
 */
export function displayMarkers(units: Unit[], raw: string[]): string[] {
  const out: string[] = new Array(units.length).fill("");
  type Counter = { next: number; suffix: string };
  const counters = new Map<number, Counter>();
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i];
    if (unit.kind !== "list_item") {
      if (unit.kind !== "list_paragraph") counters.clear();
      continue;
    }
    const marker = raw[i] ?? "";
    if (!unit.ordered) {
      counters.delete(unit.level);
      out[i] = "•";
      continue;
    }
    // An item at a shallower level closes the deeper lists.
    for (const level of [...counters.keys()]) if (level > unit.level) counters.delete(level);
    let counter = counters.get(unit.level);
    if (!counter) {
      const match = /^(\d+)([.)])/.exec(marker);
      counter = { next: match ? Number(match[1]) : 1, suffix: match?.[2] ?? "." };
      counters.set(unit.level, counter);
    }
    out[i] = `${counter.next}${counter.suffix}`;
    counter.next += 1;
  }
  return out;
}

/** A `[^id]: body` footnote definition at the start of a unit. Display-only. */
export function footnoteDefinition(text: string): { id: string; body: string } | null {
  const match = /^\s*\[\^([^\]\s]+)\]:\s?/.exec(text);
  return match ? { id: match[1], body: text.slice(match[0].length) } : null;
}

/** All of them, in order: footnotes on lines right under one another are one unit. */
export function footnoteDefinitions(text: string): { id: string; body: string }[] {
  if (!footnoteDefinition(text)) return [];
  return text.split(/\r?\n(?=[^\S\n]{0,3}\[\^[^\]\s]+\]:)/).map((line) => footnoteDefinition(line)!);
}

/**
 * Whether an inline node is the `%%>%%` range-start marker (the core's
 * `CommentKind::Range` marker): an empty comment whose text is `>` with
 * optional surrounding spaces. Like every `%%…%%` comment it is hidden in
 * reading mode; the text it marks stays visible.
 */
export function isRangeMarkerComment(node: Inline): boolean {
  return node.t === "comment" && (node.text === ">" || node.text === "> " || node.text === " >");
}

/**
 * The text a reader sees for an inline tree: text and code characters,
 * the children of styled spans, and nothing for a `%%…%%` comment (the
 * `%%>%%` marker included). Other atoms contribute their label where the
 * core carries one. Display-only: no note bytes are derived from this.
 */
export function visibleInlineText(nodes: Inline[]): string {
  let out = "";
  for (const node of nodes) {
    if (node.t === "comment") continue;
    if (node.t === "text" || node.t === "code") out += node.text;
    else if ("children" in node) out += visibleInlineText(node.children);
    else if ("label" in node) out += node.label;
    else if ("tag" in node) out += `#${node.tag}`;
    else if ("alt" in node) out += node.alt;
  }
  return out;
}

/** The tex of a `$$...$$` block, or null for inline math and ordinary text. */
export function mathBlockOf(text: string): string | null {
  const trimmed = text.trim();
  return trimmed.length >= 5 && trimmed.startsWith("$$") && trimmed.endsWith("$$")
    ? trimmed.slice(2, -2).trim()
    : null;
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
  return shortDate(iso, year !== today.getFullYear());
}

/** Hide optional ATX closing marks in read-only views. The editable unit
 * retains their exact bytes in its character map. */
export function headingInline(unit: Unit): Inline[] {
  const last = unit.inline.at(-1);
  // Under an underlined heading (`===`) the marks are words: it has no `#` before its text.
  const marked = unit.listHeading || (unit.kind === "heading" && unit.content_start - unit.start > unit.level && unit.end - unit.content_end <= 2);
  if (!marked || last?.t !== "text") return unit.inline;
  const text = last.text.replace(/[ \t]+#+[ \t]*$/, "");
  return text === last.text ? unit.inline : [...unit.inline.slice(0, -1), { ...last, text }];
}

export function headingLevel(unit: Unit): number | undefined {
  return unit.kind === "heading" ? unit.level : unit.listHeading;
}

/** A section ends at the next heading of equal or higher rank, independent of list depth. */
export function headingSection(units: Unit[], name: string): Unit[] | null {
  const key = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");
  const wanted = key(name);
  const start = units.findIndex((unit) => headingLevel(unit) && key(visibleInlineText(headingInline(unit))) === wanted);
  if (start < 0) return null;
  const level = headingLevel(units[start])!;
  let end = start + 1;
  while (end < units.length && (headingLevel(units[end]) ?? Infinity) > level) end++;
  return units.slice(start, end);
}
