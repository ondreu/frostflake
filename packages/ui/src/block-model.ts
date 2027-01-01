// What the block editor does to blocks, without the editor: the Markdown that
// starts a block, the shortcuts typed at its start or around a word, what a
// pasted text is cut into, and how the blocks it holds are matched with the
// note the core read back. Pure, so `node --experimental-strip-types` runs it.
import { continuation, type MarkSpec } from "./edit-map.ts";

/** The editor's own facts about a text block. */
export type BlockAttrs = { kind: string; level: number; checked: boolean | null; marker: string; ordered: boolean;
  listHeading?: number;
  /** A checkbox's own status mark, when it is neither empty nor `x`. */
  mark?: string };

export const PARAGRAPH: BlockAttrs = { kind: "paragraph", level: 0, checked: null, marker: "", ordered: false };

/** A block a menu can turn text into. */
export type TextTarget = "paragraph" | "bulletList" | "numberedList" | "task" | "quote" | { heading: number };

export function attrsFor(target: TextTarget): BlockAttrs {
  if (typeof target === "object") return { ...PARAGRAPH, kind: "heading", level: target.heading };
  if (target === "paragraph") return PARAGRAPH;
  if (target === "quote") return { ...PARAGRAPH, kind: "quote" };
  if (target === "numberedList") return { ...PARAGRAPH, kind: "list_item", marker: "1.", ordered: true };
  return { ...PARAGRAPH, kind: "list_item", marker: "-", checked: target === "task" ? false : null };
}

/** The Markdown in front of a block's text. */
export function leadFor(attrs: BlockAttrs): string {
  if (attrs.kind === "heading") return `${"#".repeat(Math.min(6, Math.max(1, attrs.level)))} `;
  if (attrs.kind === "quote") return "> ";
  if (attrs.kind !== "list_item") return "";
  const task = attrs.checked === null ? "" : `[${attrs.checked ? "x" : attrs.mark || " "}] `;
  return `${" ".repeat(Math.max(0, attrs.level))}${attrs.marker || "-"} ${task}${attrs.listHeading ? "#".repeat(attrs.listHeading) + " " : ""}`;
}

/** The item after one that starts with `lead`: the next number, an open task. */
export function nextItem(attrs: BlockAttrs, lead: string): { attrs: BlockAttrs; lead: string } {
  const next = continuation(lead);
  const { listHeading, ...item } = attrs;
  const marker = /^[ \t]*(\d+[.)]|[-*+])/.exec(next)?.[1] ?? "-";
  return { attrs: { ...item, marker, checked: attrs.checked === null ? null : false, ...(attrs.mark && { mark: "" }) }, lead: next };
}

export type BlockRule = { attrs: BlockAttrs; lead: string | null; cut: number };

/**
 * A shortcut typed at the start of a block: `before` is the text in front of
 * the caret, the space just typed included. `lead` null keeps what the block
 * starts with (a marker typed again in its own list).
 */
export function blockRule(attrs: BlockAttrs, before: string): BlockRule | null {
  const of = (next: BlockAttrs, cut = before.length): BlockRule => ({ attrs: next, lead: leadFor(next), cut });
  const plain = attrs.kind === "paragraph" || attrs.kind === "list_paragraph";
  const heading = /^(#{1,6}) $/.exec(before);
  if (heading && attrs.kind === "list_item" && !attrs.listHeading) return of({ ...attrs, listHeading: heading[1].length });
  if (heading && (plain || attrs.kind === "heading")) return of({ ...PARAGRAPH, kind: "heading", level: heading[1].length });
  const box = /^(?:[-*+] )?\[([ xX]?)\] $/.exec(before);
  if (box && (plain || attrs.kind === "list_item")) {
    const checked = /x/i.test(box[1]);
    return attrs.kind === "list_item" ? of({ ...attrs, checked }) : of({ ...PARAGRAPH, kind: "list_item", marker: "-", checked });
  }
  const bullet = /^([-*+]) $/.exec(before);
  if (bullet) {
    if (attrs.kind === "list_item") return { attrs, lead: null, cut: 2 };
    return plain ? of({ ...PARAGRAPH, kind: "list_item", marker: bullet[1] }) : null;
  }
  const number = /^(\d{1,3}[.)]) $/.exec(before);
  if (number && plain) return of({ ...PARAGRAPH, kind: "list_item", marker: number[1], ordered: true });
  if (before === "> " && plain) return of({ ...PARAGRAPH, kind: "quote" });
  return null;
}

/** What a line typed and closed with Enter becomes. */
export type EnterRule = { type: "code"; info: string } | { type: "rule"; raw: string };

export function enterRule(attrs: BlockAttrs, text: string): EnterRule | null {
  if (attrs.kind !== "paragraph") return null;
  const fence = /^(?:`{3,}|~{3,})[ \t]*([^\s`]*)[ \t]*$/.exec(text);
  if (fence) return { type: "code", info: fence[1] };
  return /^(?:-{3,}|\*{3,}|_{3,})$/.test(text) ? { type: "rule", raw: text } : null;
}

/** A formula or a table that the last typed line completes: `from` is its first line. */
export function linesRule(lines: string[]): { from: number; raw: string } | null {
  const last = lines.length - 1;
  if (lines[last] === "$$") {
    for (let i = last - 1; i >= 0; i -= 1) {
      if (lines[i] === "$$") return last - i > 1 ? { from: i, raw: lines.slice(i).join("\n") } : null;
    }
    return null;
  }
  const cells = (line: string): number => line.replace(/\\\|/g, "").split("|").length;
  if (last > 0 && /^\|(?:[ \t]*:?-+:?[ \t]*\|)+$/.test(lines[last].trim()) && /^\|.*\|$/.test(lines[last - 1].trim())
    && cells(lines[last].trim()) === cells(lines[last - 1].trim())) {
    return { from: last - 1, raw: lines.slice(last - 1).join("\n") };
  }
  return null;
}

export type InlineRule = {
  /** Where the typed Markdown starts in the text before the caret. */
  from: number;
  /** How many characters open and close it. */
  open: number;
  close: number;
  spec?: MarkSpec;
  /** A link to a note or an embed, as the core reads it. */
  atom?: { node: Record<string, unknown>; raw: string };
};

const WRAPS: [RegExp, number, MarkSpec["type"]][] = [
  [/(?:^|[^*\\])(\*\*(?![\s*])(?:[^*]|\*(?!\*))*?[^\s*\\]\*\*)$/, 2, "strong"],
  [/(?:^|[^\w\\])(__(?![\s_])[^_]*[^\s_\\]__)$/, 2, "strong"],
  [/(?:^|[^*\\])(\*(?![\s*])[^*]*[^\s*\\]\*)$/, 1, "em"],
  [/(?:^|[^*\\])(\*[^\s*]\*)$/, 1, "em"],
  [/(?:^|[^\w\\])(_(?![\s_])[^_]*[^\s_\\]_)$/, 1, "em"],
  [/(?:^|[^~\\])(~~(?![\s~])[^~]*[^\s~\\]~~)$/, 2, "del"],
  [/(?:^|[^=\\])(==(?![\s=])[^=]*[^\s=\\]==)$/, 2, "mark"],
  [/(?:^|[^`\\])(`[^`]+`)$/, 1, "code"],
];

/** A word closed with its second mark (`**x**`), or a link closed with its last bracket. */
export function inlineRule(before: string): InlineRule | null {
  const note = /(!?)\[\[([^[\]\n]+)\]\]$/.exec(before);
  if (note) {
    const bar = note[2].indexOf("|");
    const target = (bar < 0 ? note[2] : note[2].slice(0, bar)).trim();
    const label = (bar < 0 ? note[2] : note[2].slice(bar + 1)).trim();
    if (!target) return null;
    // An embed has a size to read as well; the core reads it a moment later.
    if (note[1]) return null;
    return { from: note.index, open: 0, close: 0, atom: { raw: note[0], node: { t: "wikilink", target, label } } };
  }
  const link = /(?:^|[^!\\\]])\[([^[\]\n]+)\]\(([^\s()<>]+)\)$/.exec(before);
  if (link) {
    const from = before.length - (link[1].length + link[2].length + 4);
    return { from, open: 1, close: link[2].length + 3, spec: { type: "link", href: link[2] } };
  }
  for (const [pattern, size, type] of WRAPS) {
    const found = pattern.exec(before);
    if (found) return { from: before.length - found[1].length, open: size, close: size, spec: { type } };
  }
  return null;
}

export type PastedBlock = { type: "text"; attrs: BlockAttrs; lead: string; text: string }
  | { type: "code"; info: string; text: string }
  | { type: "atom"; raw: string };

/** The blocks of a pasted text: every line its own block, a fence, a table or a formula one. */
export function pastedBlocks(text: string): PastedBlock[] {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\uFFFC/g, "").split("\n");
  const out: PastedBlock[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    const fence = /^ {0,3}(`{3,}|~{3,})[ \t]*([^`]*)$/.exec(line);
    if (fence) {
      let end = i + 1;
      while (end < lines.length && !new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}[ \\t]*$`).test(lines[end])) end += 1;
      out.push({ type: "code", info: fence[2].trim(), text: lines.slice(i + 1, end).join("\n") });
      i = end;
      continue;
    }
    if (line.trim() === "$$") {
      const end = lines.indexOf("$$", i + 1);
      if (end > 0) { out.push({ type: "atom", raw: lines.slice(i, end + 1).join("\n") }); i = end; continue; }
    }
    if (line.includes("|") && i + 1 < lines.length && linesRule([line.trim(), lines[i + 1].trim()])?.from === 0) {
      let end = i + 2;
      while (end < lines.length && lines[end].trim() && lines[end].includes("|")) end += 1;
      out.push({ type: "atom", raw: lines.slice(i, end).join("\n") });
      i = end - 1;
      continue;
    }
    if (/^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line)) {
      out.push({ type: "atom", raw: line.trim() });
      continue;
    }
    if (/^ {0,3}>/.test(line)) {
      // A quote with a title is a callout: it stays one block as it is written.
      let end = i + 1;
      while (end < lines.length && /^ {0,3}>/.test(lines[end])) end += 1;
      if (/^ {0,3}>[ \t]*\[![^\]]+\]/.test(line)) out.push({ type: "atom", raw: lines.slice(i, end).join("\n") });
      else {
        const said = lines.slice(i, end).map((quoted) => quoted.replace(/^[ \t>]+/, "").trim()).filter(Boolean);
        // One without words is a quote to write in, as the slash menu inserts it.
        for (const text of said.length ? said : [""]) out.push({ type: "text", attrs: { ...PARAGRAPH, kind: "quote" }, lead: "> ", text });
      }
      i = end - 1;
      continue;
    }
    const heading = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (heading) {
      const attrs = { ...PARAGRAPH, kind: "heading", level: heading[1].length };
      out.push({ type: "text", attrs, lead: leadFor(attrs), text: heading[2] });
      continue;
    }
    const item = /^([ \t]*)([-*+•]|\d{1,9}[.)])[ \t]+(?:\[([ !#-\/:-Za-z{-~])\][ \t]+)?(.*)$/.exec(line);
    if (item) {
      const marker = item[2] === "•" ? "-" : item[2];
      const level = item[1].replace(/\t/g, "    ").length;
      const prefix = /^(#{1,6})[ \t]+/.exec(item[4]);
      const attrs = { kind: "list_item", level, marker, ...(prefix && { listHeading: prefix[1].length }), ordered: /\d/.test(marker), checked: item[3] === undefined ? null : /x/i.test(item[3]),
        ...(item[3] && !/[ x]/i.test(item[3]) && { mark: item[3] }) };
      out.push({ type: "text", attrs, lead: line.slice(0, line.length - item[4].length).replace("•", "-") + (prefix?.[0] ?? ""), text: item[4].slice(prefix?.[0].length ?? 0).trim() });
      continue;
    }
    out.push({ type: "text", attrs: PARAGRAPH, lead: "", text: line.trim() });
  }
  return out;
}

export type Ranged = { start: number; end: number };

/**
 * Matches the blocks the editor wrote with those the core read back, both in
 * order: runs that start and end together. A run of one and one is a block that
 * came back as it was written; in any other run the core read it differently.
 */
export function pairRuns<A extends Ranged, B extends Ranged>(wrote: A[], read: B[]): { wrote: A[]; read: B[] }[] {
  const runs: { wrote: A[]; read: B[] }[] = [];
  let i = 0;
  let j = 0;
  while (i < wrote.length || j < read.length) {
    const run: { wrote: A[]; read: B[] } = { wrote: [], read: [] };
    let end = -1;
    const next = (): boolean => (i < wrote.length && (end < 0 || wrote[i].start < end)) || (j < read.length && (end < 0 || read[j].start < end));
    const first = Math.min(wrote[i]?.start ?? Infinity, read[j]?.start ?? Infinity);
    end = first + 1;
    while (next()) {
      if (i < wrote.length && wrote[i].start < end) { end = Math.max(end, wrote[i].end); run.wrote.push(wrote[i]); i += 1; }
      if (j < read.length && read[j].start < end) { end = Math.max(end, read[j].end); run.read.push(read[j]); j += 1; }
    }
    runs.push(run);
  }
  return runs;
}

/**
 * Which unit of the newer note each old one is: the same bytes, in order from
 * both ends first, then wherever they went. Each new unit is taken once.
 */
export function matchUnits<T extends Ranged & { hash: string }>(before: readonly T[], after: readonly T[]): Map<T, T> {
  const out = new Map<T, T>();
  let head = 0;
  while (head < before.length && head < after.length && before[head].hash && before[head].hash === after[head].hash) {
    out.set(before[head], after[head]);
    head += 1;
  }
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head) {
    const a = before[before.length - 1 - tail];
    const b = after[after.length - 1 - tail];
    if (!a.hash || a.hash !== b.hash) break;
    out.set(a, b);
    tail += 1;
  }
  const free = new Map<string, T[]>();
  for (const unit of after.slice(head, after.length - tail)) free.set(unit.hash, [...(free.get(unit.hash) ?? []), unit]);
  for (const unit of before.slice(head, before.length - tail)) {
    const same = unit.hash ? free.get(unit.hash) : undefined;
    if (!same?.length) continue;
    let best = 0;
    same.forEach((each, k) => { if (Math.abs(each.start - unit.start) < Math.abs(same[best].start - unit.start)) best = k; });
    out.set(unit, same.splice(best, 1)[0]);
  }
  return out;
}

/**
 * For each old unit that `matched` has no new one for, the unit that stands in
 * its place now, if any: text that was written below the old one goes on there.
 */
export function placeTakers<T>(before: readonly T[], after: readonly T[], matched: ReadonlyMap<T, T>): Map<T, T> {
  const out = new Map<T, T>();
  const taken = new Set(matched.values());
  for (let i = 0; i < before.length; i += 1) {
    if (matched.has(before[i])) continue;
    const from = i;
    while (i + 1 < before.length && !matched.has(before[i + 1])) i += 1;
    const above = from ? matched.get(before[from - 1])! : null;
    const fresh: T[] = [];
    for (let j = above ? after.indexOf(above) + 1 : 0; j < after.length && !taken.has(after[j]); j += 1) fresh.push(after[j]);
    // In their order; the last one has all that is left.
    if (fresh.length) for (let k = from; k <= i; k += 1) out.set(before[k], fresh[k === i ? fresh.length - 1 : Math.min(k - from, fresh.length - 1)]);
  }
  return out;
}
