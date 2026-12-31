// The colours of the Source view: what the core says each piece of the text
// is. Only colours, never the text: every token's text joined back is exactly
// the source. While a change is read, the colours before it move with the text.
import { partsOf, type Part, type Reader } from "./note-parts.ts";
import { headingLevel, type Inline } from "./units.ts";

export type SourceToken = { text: string; kind: string };
type Span = { start: number; end: number; kind: string };

const INLINE: Partial<Record<Inline["t"], string>> = { code: "code", strong: "strong", em: "em", del: "del", mark: "mark", link: "link", wikilink: "link",
  embed: "link", image: "link", footnote: "link", tag: "tag", comment: "comment", math: "math" };
/** HTML inside a line: the core keeps it as text. */
const TAG = /<\/?[a-z][^<>\n]*>|<!--[\s\S]*?-->/gi;

/** The coloured pieces of a note's text, in order and side by side, in UTF-16 units. */
function spansOf(parts: Part[], source: string): Span[] {
  const bytes = new TextEncoder().encode(source);
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const out: Span[] = [];
  // Only ever forward, so a long text is gone through once.
  let byteAt = 0, index = 0, last = 0;
  const place = (byte: number) => {
    if (byte > byteAt) { index += decoder.decode(bytes.subarray(byteAt, byte)).length; byteAt = byte; }
    return index;
  };
  /** Colours up to `end`, line by line: a line ending has no colour. */
  const paint = (end: number, kind: string) => {
    const from = last, to = place(end);
    last = Math.max(last, to);
    if (to <= from) return;
    let at = from;
    for (const line of source.slice(from, to).split(/(\r?\n)/)) {
      if (line) out.push({ start: at, end: at += line.length, kind: /^\r?\n$/.test(line) ? "text" : kind });
    }
  };
  for (const { unit, at, depth } of parts) {
    // Between the last block and this one stand the marks of a quote.
    paint(at(unit.start), depth ? "quote-mark" : "text");
    const inline = (nodes: Inline[], own: string) => {
      for (const node of nodes) {
        paint(at(node.start), own);
        const kind = INLINE[node.t] ?? own;
        if ("children" in node) inline(node.children, kind);
        paint(at(node.end), kind);
      }
    };
    const { kind } = unit;
    if (kind === "frontmatter") {
      const lines = source.slice(last, place(at(unit.end))).split(/(?<=\n)/);
      const close = lines.filter((line) => line.trim()).length - 1;
      lines.forEach((line, row) => {
        const text = line.replace(/\r?\n$/, "");
        if (text) out.push({ start: last, end: last + text.length, kind: row === 0 || row === close ? "meta" : "property" });
        if (line.length > text.length) out.push({ start: last + text.length, end: last + line.length, kind: "text" });
        last += line.length;
      });
    } else if (kind === "fence") {
      const text = source.slice(last, place(at(unit.end)));
      const lines = text.split(/(?<=\n)/).filter(Boolean);
      const filled = lines.filter((line) => line.trim()).length;
      lines.forEach((line, row) => {
        const words = line.replace(/\r?\n$/, "");
        const mark = row === 0 || (row === filled - 1 && /^[\s>]*(?:`{3,}|~{3,})\s*$/.test(words));
        if (words) out.push({ start: last, end: last + words.length, kind: mark ? "fence" : "codeblock" });
        if (line.length > words.length) out.push({ start: last + words.length, end: last + line.length, kind: "text" });
        last += line.length;
      });
    } else if (kind === "indented_code" || kind === "math_block" || kind === "rule" || kind === "html") {
      paint(at(unit.end), kind === "indented_code" ? "codeblock" : kind === "math_block" ? "math" : kind);
    } else if (kind === "table") {
      for (const cell of unit.cells.flat()) { paint(at(cell.start), "text"); inline(cell.inline, "text"); }
      paint(at(unit.end), "text");
    } else {
      const heading = headingLevel(unit);
      paint(at(unit.content_start), unit.kind === "list_item" ? "list-mark" : heading ? "heading-mark" : "text");
      inline(unit.inline, heading ? "heading" : "text");
      paint(at(unit.content_end), heading ? "heading" : "text");
      paint(at(unit.end), heading ? "heading-mark" : "text");
    }
  }
  paint(bytes.length, "text");
  return out;
}

/** The whole source as tokens, line endings among them. */
export async function readTokens(host: Reader, source: string): Promise<SourceToken[]> {
  const out: SourceToken[] = [];
  const add = (text: string, kind: string) => {
    if (!text) return;
    // Pieces of one colour are one, such as bold words and the marks around them.
    if (out.at(-1)?.kind === kind) out[out.length - 1] = { text: out[out.length - 1].text + text, kind };
    else out.push({ text, kind });
  };
  for (const { start, end, kind } of spansOf(await partsOf(host, source), source)) {
    const text = source.slice(start, end);
    let from = 0;
    if (kind === "text") for (const tag of text.matchAll(TAG)) { add(text.slice(from, tag.index), kind); add(tag[0], "html"); from = tag.index + tag[0].length; }
    add(text.slice(from), kind);
  }
  return out;
}

/** The colours of a text moved to what it became: the piece that changed takes the colour it stands in. */
export function movedTokens(tokens: readonly SourceToken[], before: string, after: string): SourceToken[] {
  if (before === after) return [...tokens];
  let start = 0, end = 0;
  const most = Math.min(before.length, after.length);
  while (start < most && before[start] === after[start]) start += 1;
  while (end < most - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end += 1;
  const out: SourceToken[] = [];
  const until = before.length - end;
  let at = 0, put = false;
  for (const { text, kind } of tokens) {
    const from = at;
    at += text.length;
    if (at < start || from > until) { out.push({ text, kind }); continue; }
    let own = text.slice(0, Math.max(0, start - from));
    if (!put && at >= start) { own += after.slice(start, after.length - end); put = true; }
    own += from >= until ? text : text.slice(Math.max(0, until - from));
    if (own) out.push({ text: own, kind });
  }
  if (!put && after.length > end + start) out.push({ text: after.slice(start, after.length - end), kind: "text" });
  return out;
}
