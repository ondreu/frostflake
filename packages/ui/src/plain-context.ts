// The words around a link, as a reader sees them. A backlink's context is a
// piece of a note's Markdown with the link marked by its place in it; the panel
// shows the text without the Markdown, and the link's words still marked.
// Pure, so `node --test` runs it.

import { shownLink } from "./note-names.ts";

export type PlainContext = { before: string; hit: string; after: string };

/** What a line starts with: quote marks, a callout's name, a heading's or list item's mark, a checkbox. */
const LINE_START = /^[ \t]*(?:>[ \t]?)*(?:\[![^\]\n]*\][+-]?[ \t]*|#{1,6}[ \t]+|(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[^\][]\][ \t]+)?)?/;
/** One piece of Markdown at the reading place, by its first character. */
const WIKI = /^(!?)\[\[([^\][|\\\n]+)(?:\\?\|([^\]\n]*))?\]\]/;
const LINK = /^!?\[((?:\\.|[^\]\\\n])*)\]\((?:\\.|[^()\\\n]|\([^()\n]*\))*\)/;
const CODE = /^(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/;
const HIDDEN = /^(?:%%[\s\S]*?%%|<\/?[a-z][^>\n]*>|<!--[\s\S]*?-->)/i;
const MARKS = /^(?:\*{1,3}|_{1,3}|~~|==)/;
const BLOCK_ID = /^[ \t]+\^[\w-]+[ \t]*(?=\n|$)/;
/** An embed's words that are about its look: a size, or the way it is shown. */
const LOOK = /^\s*(?:\d+(?:x\d+)?|card(?:\s*:\s*([\s\S]*))?)\s*$/;

/** What a link without words of its own says: the note, then the headings in it. */
function linkWords(target: string): string {
  const [note, ...places] = target.replace(/#\^.*$/, "").split("#");
  return [note && shownLink(note), ...places].filter(Boolean).join(" › ");
}

const isWord = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);

/** `text` without its Markdown, cut around the characters `start` to `end` of it. */
export function plainContext(text: string, start: number, end: number): PlainContext {
  const out: PlainContext = { before: "", hit: "", after: "" };
  const put = (words: string, from: number, to: number) => {
    out[to <= start ? "before" : from >= end ? "after" : "hit"] += words;
  };
  let at = 0;
  let row = false;
  while (at < text.length) {
    if (at === 0 || text[at - 1] === "\n") {
      const line = /^[^\n]*/.exec(text.slice(at))![0];
      // A table's line of dashes says nothing.
      if (/^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-*:?[ \t]*)+$/.test(line)) { at += line.length + 1; continue; }
      const lead = LINE_START.exec(line)![0].length;
      row = /^[ \t]*\|.*\|[ \t\r]*$/.test(line);
      if (lead) { at += lead; if (at >= text.length) break; }
      if (row && text[at] === "|") { at += 1; continue; }
    }
    const rest = text.slice(at, at + 2000);
    const char = text[at];
    let found: RegExpExecArray | null;
    if (char === "\\" && /[!-/:-@[-`{-~]/.test(text[at + 1] ?? "")) { put(text[at + 1], at, at + 2); at += 2; continue; }
    if ((char === "[" || char === "!") && (found = WIKI.exec(rest))) {
      const look = found[1] && found[3] !== undefined ? LOOK.exec(found[3]) : null;
      const words = look ? look[1] : found[3];
      put(words?.trim() || linkWords(found[2]), at, at + found[0].length);
      at += found[0].length;
      continue;
    }
    if ((char === "[" || char === "!") && (found = LINK.exec(rest))) {
      put(plainWords(found[1]), at, at + found[0].length);
      at += found[0].length;
      continue;
    }
    if (char === "`" && (found = CODE.exec(rest))) {
      const lead = found[1].length;
      for (let i = 0; i < found[2].length; i += 1) put(found[2][i], at + lead + i, at + lead + i + 1);
      at += found[0].length;
      continue;
    }
    if ((char === "%" || char === "<") && (found = HIDDEN.exec(rest))) { at += found[0].length; continue; }
    if ((char === " " || char === "\t") && (found = BLOCK_ID.exec(rest))) { at += found[0].length; continue; }
    if ((found = MARKS.exec(rest))) {
      const before = text[at - 1], after = text[at + found[0].length];
      const space = (each: string | undefined) => each === undefined || /\s/.test(each);
      // `a * b` and `snake_case` are not marks.
      if (!(space(before) && space(after)) && !(char === "_" && isWord(before) && isWord(after))) { at += found[0].length; continue; }
    }
    if (row && char === "|") {
      if (!/^\|[ \t\r]*(?:\n|$)/.test(rest)) put("·", at, at + 1);
      at += 1;
      continue;
    }
    put(char, at, at + 1);
    at += 1;
  }
  return out;
}

/** A piece of Markdown as words alone. */
export function plainWords(text: string): string {
  return plainContext(text, text.length, text.length).before;
}
