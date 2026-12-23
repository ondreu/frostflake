// Syntax colouring for the Source view (editor polish, finding 3). A light,
// line-based tokenizer: it only decides colours, never the text, so every
// token's text joined back is exactly the source. Self-contained for the Node
// unit tests.

export type SourceToken = { text: string; kind: string };

const INLINE = new RegExp([
  "(`+)[^`\\n]*?\\1", // inline code
  "!?\\[\\[[^\\]\\n]*\\]\\]", // wikilink or embed
  "!?\\[[^\\]\\n]*\\]\\([^)\\n]*\\)", // Markdown link or image
  "%%[^%\\n]*%%", // comment
  "\\*\\*[^*\\n]+\\*\\*|__[^_\\n]+__", // strong
  "\\*[^*\\s][^*\\n]*\\*|_[^_\\s][^_\\n]*_", // emphasis
  "~~[^~\\n]+~~", // strikethrough
  "==[^=\\n]+==", // highlight
  "(?:^|(?<=\\s))#[\\p{L}\\p{N}_/-]+", // tag
  "<\\/?[A-Za-z][^>\\n]*>", // HTML tag
  "\\$[^$\\n]+\\$", // inline math
].join("|"), "gu");

function inlineKind(match: string): string {
  if (match.startsWith("`")) return "code";
  if (match.startsWith("![[") || match.startsWith("[[")) return "link";
  if (match.startsWith("[") || match.startsWith("![")) return "link";
  if (match.startsWith("%%")) return "comment";
  if (match.startsWith("**") || match.startsWith("__")) return "strong";
  if (match.startsWith("~~")) return "del";
  if (match.startsWith("==")) return "mark";
  if (match.startsWith("*") || match.startsWith("_")) return "em";
  if (match.startsWith("#")) return "tag";
  if (match.startsWith("<")) return "html";
  if (match.startsWith("$")) return "math";
  return "text";
}

/** The inline tokens of one line's text. */
function inline(text: string, out: SourceToken[]): void {
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const at = match.index ?? 0;
    if (at > last) out.push({ text: text.slice(last, at), kind: "text" });
    out.push({ text: match[0], kind: inlineKind(match[0]) });
    last = at + match[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), kind: "text" });
}

/**
 * Tokens for the whole source, line endings included in the tokens (`\n`
 * travels with the line). Fences and front matter colour their lines whole.
 */
export function highlightMarkdownSource(source: string): SourceToken[] {
  const out: SourceToken[] = [];
  const lines = source.split(/(?<=\n)/);
  let fence: string | null = null;
  let front = lines.length > 0 && /^\uFEFF?---\r?\n$/.test(lines[0]);
  let math = false;
  lines.forEach((line, index) => {
    const body = line.replace(/\r?\n$/, "");
    const eol = line.slice(body.length);
    const push = (text: string, kind: string) => { if (text) out.push({ text, kind }); };
    if (front) {
      push(body, index === 0 ? "meta" : /^---$|^\.\.\.$/.test(body) ? "meta" : "property");
      push(eol, "text");
      if (index > 0 && /^(---|\.\.\.)$/.test(body)) front = false;
      return;
    }
    const opener = /^\s*(`{3,}|~{3,})/.exec(body);
    if (fence !== null) {
      if (opener && opener[1][0] === fence[0] && opener[1].length >= fence.length && body.trim() === opener[1]) {
        fence = null;
        push(body, "fence");
      } else push(body, "codeblock");
      push(eol, "text");
      return;
    }
    if (opener) {
      fence = opener[1];
      push(body, "fence");
      push(eol, "text");
      return;
    }
    if (/^\s*\$\$\s*$/.test(body)) {
      math = !math;
      push(body, "math");
      push(eol, "text");
      return;
    }
    if (math) {
      push(body, "math");
      push(eol, "text");
      return;
    }
    const heading = /^(#{1,6})(\s.*|$)/.exec(body);
    if (heading) {
      push(heading[1], "heading-mark");
      push(heading[2], "heading");
      push(eol, "text");
      return;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(body)) {
      push(body, "rule");
      push(eol, "text");
      return;
    }
    const prefix = /^(\s*(?:>\s?)+)?(\s*(?:[-*+]|\d+[.)])\s+(?:\[[ !#-\/:-Za-z{-~]\]\s+)?)?/.exec(body);
    const quote = prefix?.[1] ?? "";
    const list = prefix?.[2] ?? "";
    push(quote, "quote-mark");
    push(list, "list-mark");
    inline(body.slice(quote.length + list.length), out);
    push(eol, "text");
  });
  return out;
}
