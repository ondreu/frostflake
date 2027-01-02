// What a note holds, for everything that shows a piece of one: its blocks as
// the core cuts them, and the words in them. Nothing here reads Markdown on
// its own; the core says what a heading, a link or a piece of code is.

import type { NoteHost } from "./host.ts";
import { shownLink } from "./note-names.ts";
import { headingInline, headingLevel, mathBlockOf, sliceBytes, visible, type Inline, type Unit } from "./units.ts";

export type Reader = Pick<NoteHost, "blocks">;

/** The last few notes read: what is open is asked about by the page, its outline and its title at once. */
const KEPT = 4;
const kept = new WeakMap<object, Map<string, Promise<Unit[]>>>();

/** The blocks of a note. The same text is read once; what comes back is not to be changed. */
export function unitsOf(host: Reader, source: string): Promise<Unit[]> {
  let own = kept.get(host);
  if (!own) kept.set(host, own = new Map());
  const found = own.get(source) ?? Promise.resolve(host.blocks(source));
  own.delete(source);
  own.set(source, found);
  if (own.size > KEPT) own.delete(own.keys().next().value!);
  found.catch(() => { if (own.get(source) === found) own.delete(source); });
  return found;
}

/** A block, with the ones inside quotes and callouts taken out of them. */
export type Part = {
  unit: Unit;
  /** The text its bytes count in. */
  source: string;
  /** Where one of those bytes stands in the note. */
  at: (byte: number) => number;
  /** How many quotes it is in. */
  depth: number;
};

const QUOTE = /^ {0,3}>[ \t]?/;
/** Quotes in quotes deeper than this are read as one. */
const DEEPEST = 6;
const size = (text: string) => new TextEncoder().encode(text).length;

/** The text in a quote, a callout's title on a line of its own, and where its lines stand in the quote. */
function unquoted(raw: string): { body: string; at: (byte: number) => number } {
  const starts: { body: number; raw: number }[] = [];
  let body = "", length = 0, own = 0;
  raw.split("\n").forEach((line, index) => {
    let mark = QUOTE.exec(line)?.[0].length ?? 0;
    const callout = index ? null : /^\[![a-z][a-z\d_-]*\][+-]?[ \t]*/i.exec(line.slice(mark));
    if (callout) mark += callout[0].length;
    starts.push({ body: length, raw: own + size(line.slice(0, mark)) });
    // The title is not the start of what stands below it.
    const text = line.slice(mark) + (callout ? "\n\n" : "\n");
    body += text;
    length += size(text);
    own += size(line) + 1;
  });
  return { body, at: (byte) => { const line = starts.filter((one) => one.body <= byte).at(-1)!; return line.raw + byte - line.body; } };
}

/** The core gives a formula of its own lines as a paragraph with its text; here it is one piece, as the note shows it. */
function withMath(unit: Unit, source: string): Unit {
  const [only, more] = unit.inline;
  if (unit.kind !== "paragraph" || more || only?.t !== "text" || !only.text.startsWith("$$")) return unit;
  const tex = mathBlockOf(visible(sliceBytes(source, unit.content_start, unit.content_end)).trim());
  return tex === null ? unit : { ...unit, inline: [{ t: "math", tex, display: true, start: only.start, end: only.end }] };
}

/** All blocks of a note in reading order; for a quote, the ones in it. */
export async function partsOf(host: Reader, source: string, at = (byte: number) => byte, depth = 0): Promise<Part[]> {
  const units = depth ? await host.blocks(source) : await unitsOf(host, source);
  const inside = await Promise.all(units.map(async (unit): Promise<Part[]> => {
    if (unit.kind !== "quote" || depth >= DEEPEST) return [{ unit: withMath(unit, source), source, at, depth }];
    const quote = unquoted(sliceBytes(source, unit.start, unit.end));
    return partsOf(host, quote.body, (byte) => at(unit.start + quote.at(byte)), depth + 1);
  }));
  return inside.flat();
}

/** In a table's cell a `|` of the text is written `\|`; the parser leaves that `\` in links and code. */
export function cellInline(nodes: Inline[]): Inline[] {
  const clean = (text: string) => text.replace(/\\(?=\||$)/g, "");
  return nodes.map((node) => "children" in node ? { ...node, children: cellInline(node.children) }
    : node.t === "embed" || node.t === "wikilink" ? { ...node, target: clean(node.target), label: clean(node.label) }
    : node.t === "code" ? { ...node, text: node.text.replace(/\\\|/g, "|") } : node);
}

/** The inline pieces of a block; a table's, cell by cell. */
export const inlineOf = (unit: Unit): Inline[] => unit.kind === "table" ? unit.cells.flat().flatMap((cell) => cellInline(cell.inline)) : unit.inline;

/** Every inline piece of these, the ones in others after them. */
export const allInline = (nodes: Inline[]): Inline[] => nodes.flatMap((node) => "children" in node ? [node, ...allInline(node.children)] : [node]);

/** What a link without words of its own says: the note, then the headings in it. */
export function linkWords(target: string): string {
  const [note, ...places] = target.replace(/#\^.*$/, "").split("#");
  return [note && shownLink(note), ...places].filter(Boolean).join(" › ");
}

const TAG = /<!--[\s\S]*?-->|<\/?[a-z][^<>]*>/gi;

/** What a reader sees of one inline piece: a link its words, a comment or a field nothing. */
export function said(node: Inline, pictures: boolean): string {
  switch (node.t) {
    case "text": return node.text.replace(TAG, "");
    case "code": case "glyph": return node.text;
    case "wikilink": return node.label && node.label !== node.target ? node.label : linkWords(node.target);
    case "embed": return !pictures ? "" : node.label && node.label !== node.target ? node.label : linkWords(node.target);
    case "image": return pictures ? node.alt : "";
    case "tag": return `#${node.tag}`;
    case "math": return node.tex;
    case "br": return "\n";
    case "comment": case "field": case "footnote": return "";
    default: return node.children.map((child) => said(child, pictures)).join("");
  }
}

/** The words of inline pieces on one line, without the Markdown around them. The core's `query::words` is the same rule. */
export const wordsOf = (nodes: Inline[], pictures = true): string =>
  nodes.map((node) => said(node, pictures)).join("").replace(/\s+/g, " ").trim();

/** The words of a heading's block. */
export const headingWords = (unit: Unit): string => wordsOf(headingInline(unit));

/** The words of a text of one line, such as a name or a card's label. */
export async function lineWords(host: Reader, line: string): Promise<string> {
  return (await partsOf(host, line)).map(({ unit }) => wordsOf(inlineOf(unit))).filter(Boolean).join(" ");
}

/** The heading that opens a note, right after its properties: its title. */
export function titleHeading(units: Unit[]): string | null {
  const first = units.find(({ kind }) => kind !== "bom" && kind !== "frontmatter" && kind !== "blank");
  return first?.kind === "heading" && first.level === 1 ? headingWords(first) : null;
}

/** Where a note's text starts: after its properties. */
export const textStart = (units: Unit[]): number => {
  const last = units.filter(({ kind }) => kind === "frontmatter" || kind === "bom").at(-1);
  return last?.end ?? 0;
};

/** The block of properties a note begins with, as written; "" when it has none. */
export const propertiesOf = async (host: Reader, source: string): Promise<string> => sliceBytes(source, 0, textStart(await unitsOf(host, source)));

function fenceOf(unit: Unit, source: string) {
  const lines = visible(sliceBytes(source, unit.start, unit.end)).replace(/\n$/, "").split("\n");
  const mark = /^\s*(`{3,}|~{3,})(.*)$/.exec(lines[0]);
  const last = lines.length > 1 ? lines[lines.length - 1].trim() : "";
  return { lines, mark, closed: !!mark && last.length >= mark[1].length && [...last].every((char) => char === mark[1][0]) };
}

/** The language and the text of a block of code. */
export function codeOf(unit: Unit, source: string): { info: string; code: string } {
  const { lines, mark, closed } = fenceOf(unit, source);
  return mark ? { info: mark[2].trim(), code: lines.slice(1, closed ? -1 : undefined).join("\n") } : { info: "", code: lines.join("\n") };
}

/** The fence that closes a block of code nobody closed; "" for any other block. */
export function unclosedFence(unit: Unit, source: string): string {
  const { mark, closed } = fenceOf(unit, source);
  return unit.kind === "fence" && mark && !closed ? mark[1] : "";
}

export type Line = { kind: "heading" | "text" | "item" | "row" | "code"; text: string; level?: number };

/** The lines a reader sees, without Markdown; code only when it is asked for. */
export function linesOf(parts: Part[], { pictures = false, code = false }: { pictures?: boolean; code?: boolean } = {}): Line[] {
  const out: Line[] = [];
  const add = (kind: Line["kind"], text: string, level?: number) => { if (text) out.push({ kind, text, ...(level ? { level } : {}) }); };
  for (const { unit, source } of parts) {
    const level = headingLevel(unit);
    const sign = unit.task ? (/[xX]/.test(unit.task.mark) ? "☑ " : "☐ ") : unit.kind === "list_item" && !unit.ordered ? "• " : "";
    if (unit.kind === "table") for (const row of unit.cells) add("row", row.map((cell) => wordsOf(cellInline(cell.inline), pictures)).filter(Boolean).join(" · "));
    else if (unit.kind === "fence" || unit.kind === "indented_code") { if (code) for (const line of codeOf(unit, source).code.split("\n")) add("code", line.trimEnd()); }
    else if (unit.kind === "html") add("text", sliceBytes(source, unit.start, unit.end).replace(TAG, "").replace(/\s+/g, " ").trim());
    else if (level) add("heading", headingWords(unit), level);
    else if (unit.kind === "paragraph" || unit.kind === "list_item" || unit.kind === "list_paragraph") {
      // A line of its own in the text is one here.
      unit.inline.map((node) => said(node, pictures)).join("").split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean)
        .forEach((line, index) => add(unit.kind === "list_item" ? "item" : "text", (index ? "" : sign) + line));
    }
  }
  return out;
}

/** The start of a long note, for what shows only its first words: whole lines, and never half of its properties. */
export function startOf(source: string, most = 32_000): string {
  if (source.length <= most) return source;
  const cut = source.slice(0, source.lastIndexOf("\n", most) + 1);
  return !cut || (/^\uFEFF?---/.test(cut) && !/\n(?:---|\.\.\.)[ \t]*\r?\n/.test(cut)) ? source : cut;
}

/** `text` cut at a word, with a mark where it goes on. */
export function shortened(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const cut = text.slice(0, Math.max(1, limit - 1));
  const space = cut.lastIndexOf(" ");
  return `${(space > 0 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** A note's first words on one line, without its properties, its title when that is `title`, code and pictures. */
export async function snippetOf(host: Reader, source: string, { limit = 140, title = null as string | null } = {}): Promise<string> {
  const lines = linesOf(await partsOf(host, startOf(source)), { pictures: true });
  if (title !== null && lines[0]?.text.toLowerCase() === title.trim().toLowerCase()) lines.shift();
  return shortened(lines.map(({ text }) => text.replace(/^[•☑☐] /u, "")).join(" "), limit);
}

/** The first lines of a note as plain text, for a card. */
export async function previewOf(host: Reader, source: string, title = "", limit = 480, most = 6): Promise<string> {
  const lines = linesOf(await partsOf(host, startOf(source)));
  if (lines[0]?.text.toLocaleLowerCase() === title.toLocaleLowerCase()) lines.shift();
  const text = lines.slice(0, most).map((line) => line.text).join("\n");
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), limit - 40)).trimEnd()}…`;
}

const PICTURE = /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg|tiff?|heic|heif|pdf)$/i;
/** Blocks that would show as code or cost too much to draw on a card: a query, a board, a diagram. */
const LIVE = /^(tasks|base|dataview|dataviewjs|query|mermaid|artifact|csv|tsv|excalidraw|hearth|frostflake[\w-]*)\b/i;

/** The first picture the text shows, as it is written. */
export function firstPicture(parts: Part[], note: string): string | null {
  for (const { unit, at } of parts) for (const node of allInline(inlineOf(unit))) {
    const address = node.t === "embed" ? node.target : node.t === "image" ? node.src : null;
    if (address === null || !(PICTURE.test(address.split(/[|#?]/)[0]) || (node.t === "image" && /^https?:/i.test(address)))) continue;
    return node.t === "embed" ? `[[${node.target}]]` : sliceBytes(note, at(node.start), at(node.end));
  }
  return null;
}

/** How a note begins, as Markdown to be drawn small: without its properties, its title, its pictures and what is live in it. */
export function beginningOf(parts: Part[], note: string, limit = 700): string {
  let out = "", titled = false, last = "";
  for (const { unit, source, depth } of parts) {
    if (["bom", "frontmatter", "blank", "reference"].includes(unit.kind)) continue;
    if (!titled && !depth && headingLevel(unit) === 1) { titled = true; continue; }
    let text = sliceBytes(source, unit.start, unit.end).replace(/\r\n/g, "\n").trimEnd();
    if (unit.kind === "fence") { if (LIVE.test(codeOf(unit, source).info)) continue; }
    else {
      const hidden = allInline(unit.kind === "table" ? unit.cells.flat().flatMap((cell) => cell.inline) : unit.inline)
        .filter((node) => node.t === "embed" || node.t === "image" || node.t === "comment");
      text = "";
      let from = unit.start;
      for (const node of hidden) { text += sliceBytes(source, from, node.start); from = node.end; }
      text = (text + sliceBytes(source, from, unit.end)).replace(/\r\n/g, "\n").trimEnd();
      if (hidden.length && !text.trim()) continue;
    }
    if (depth) text = text.split("\n").map((line) => `${"> ".repeat(depth)}${line}`).join("\n");
    const list = unit.kind.startsWith("list_");
    const gap = !out ? "" : list && last.startsWith("list_") ? "\n" : "\n\n";
    const room = limit - out.length;
    if (text.length > room) {
      // Code and tables are cut between lines, or what is left of them would read as something else.
      const cut = text.slice(0, Math.max(0, room));
      if (unit.kind === "fence") { if (!out) out = `${cut.slice(0, cut.lastIndexOf("\n"))}\n${/^\s*(`+|~+)/.exec(text)?.[1] ?? ""}`; }
      else if (unit.kind === "table") { if (!out) out = cut.slice(0, cut.lastIndexOf("\n")); }
      else if (!out || cut.length > 60) out += `${gap}${shortened(text, Math.max(1, room))}`;
      break;
    }
    out += gap + text;
    last = unit.kind;
  }
  return out.trim();
}

/** A captured text: what stands under its properties, what its first line says, and all below that line. */
export type Captured = { body: string; lead: string; rest: string };

/** Reads a capture. A heading's words are its line without the marks that make it one; anything else stays as written. */
export async function capturedOf(host: Reader, source: string): Promise<Captured> {
  const units = await unitsOf(host, source);
  const start = textStart(units);
  // Without properties the text is the whole file, its BOM too.
  const bare = !units.some(({ kind }) => kind === "frontmatter");
  const text = (from: number, to: number) => visible(sliceBytes(source, from, to));
  const body = bare ? source : text(start, Infinity).replace(/^(?:[ \t]*\n)+/, "");
  const first = units.find((unit) => unit.start >= start && unit.kind !== "bom" && unit.kind !== "blank");
  if (!first) return { body, lead: "", rest: "" };
  if (first.kind === "heading") return { body, lead: text(first.content_start, first.content_end).trim(), rest: text(first.end, Infinity) };
  const [lead, ...rest] = text(first.start, Infinity).split("\n");
  return { body, lead, rest: rest.join("\n") };
}

export type WordsAround = { before: string; hit: string; after: string };

/** The words of a piece of a note, cut around its bytes `start` to `end`: a backlink's context and the link in it. */
export async function wordsAround(host: Reader, text: string, start: number, end: number): Promise<WordsAround> {
  const out: WordsAround = { before: "", hit: "", after: "" };
  const put = (words: string, from: number, to: number) => { out[to <= start ? "before" : from >= end ? "after" : "hit"] += words; };
  for (const { unit, source, at } of await partsOf(host, text)) {
    const walk = (nodes: Inline[]) => {
      for (const node of nodes) {
        if ("children" in node && at(node.start) < end && at(node.end) > start && !(at(node.start) >= start && at(node.end) <= end)) walk(node.children);
        // The piece's own beginning and end can stand inside plain words.
        else if (node.t === "text" && at(node.start) < end && at(node.end) > start) {
          for (const [from, to] of [[node.start, start], [start, end], [end, node.end]]) if (to > from) put(sliceBytes(source, Math.max(from, node.start), Math.min(to, node.end)), from, to);
        } else put(said(node, true), at(node.start), at(node.end));
      }
    };
    if (out.before || out.hit || out.after) put(" ", at(unit.start), at(unit.start));
    walk(inlineOf(unit));
  }
  return { before: out.before.replace(/\s+/g, " ").trimStart(), hit: out.hit.replace(/\s+/g, " "), after: out.after.replace(/\s+/g, " ").trimEnd() };
}
