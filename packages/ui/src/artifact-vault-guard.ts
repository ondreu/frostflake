// What a page may not write into a note just because it may change the vault:
// the code of a page in a note, and a new web address. An address can carry
// what the page read ("https://host/?d=…"), and many places load one as soon as
// the note is shown. So a new address needs the permission for the internet for
// its host, wherever it stands: in a link, picture, property, canvas, diagram,
// template. No markup is parsed for it, because a pattern would miss some. The
// whole file before and after is compared, so it cannot be put together from
// pieces. Every loader of the app wants `http(s):` or `//` as written. A mail
// link (`mailto:`) is an address too: its subject and body can carry as much.
import { TEMPLATE_CODE } from "./artifact-vault-names.ts";
import { artifactFence } from "./fence-info.ts";

const NAMED: Record<string, string> = { sol: "/", colon: ":", bsol: "\\", period: ".", tab: "", newline: "", num: "#", amp: "&", lowbar: "_", quest: "?" };
const letter = (digits: string, base: number) => { const code = Number.parseInt(digits, base); return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ""; };
/** A text with the ways to write a letter by its number taken out: HTML, YAML, JSON, Mermaid, addresses. */
const plain = (text: string) => text
  .replace(/\\\r?\n[ \t]*/g, "")
  .replace(/\\(?:x([\da-f]{2})|u([\da-f]{4})|u\{([\da-f]{1,6})\}|U([\da-f]{8}))/gi, (_, a, b, c, d) => letter(a ?? b ?? c ?? d, 16))
  .replace(/[&#]#?x([\da-f]{1,6});?/gi, (_, hex) => letter(hex, 16))
  .replace(/&?#(\d{1,7});/g, (_, digits) => letter(digits, 10))
  .replace(/[&#]([a-z]+);/gi, (whole, name: string) => NAMED[name.toLowerCase()] ?? whole)
  .replace(/%(3a|2f|5c)/gi, (_, hex) => letter(hex, 16));

/** Where an address may start: `//` counts only where a value starts, not in "and//or", "1//2" or "ftp://". */
const START = /https?:|mailto:|(?<![\p{L}\p{N}_/\\.-]|[\w+.-]:)[/\\]{2,}(?=[^\s/\\])/giu;
const FILLED = /\{\{([^}]*)\}\}|<%[\s\S]*?%>/g;

/** The longest reading of the address that starts here. Only the bracket it stands in ends it early. */
function readAddress(text: string, at: number, from: number): string {
  let end = from, depth = 0;
  const inside = text[at - 1] === "(", quoted = text[at - 1] === '"';
  for (; end < text.length && !/[\s<>]/.test(text[end]!) && !(quoted && text[end] === '"'); end++) {
    if (!inside || text[end - 1] === "\\") continue;
    if (text[end] === "(") depth++;
    else if (text[end] === ")" && --depth < 0) break;
  }
  return text.slice(at, end).replace(/[.,;:!?*_~)\]}"'`|]+$/, "");
}

/** Every web address in a text, however it is written. */
export function addressesIn(text: string): Set<string> {
  const found = new Set<string>();
  const once = plain(text), twice = plain(once);
  const forms = new Set([text, once, twice, twice.replace(/\\/g, "")]);
  // What a template fills in may be a slash, or what its date format says.
  if (/\{\{|<%/.test(twice)) for (const form of [...forms]) {
    forms.add(form.replace(FILLED, "/"));
    forms.add(form.replace(FILLED, (_, inner?: string) => (inner ?? "").replace(/^[^:]*:?\s*/, "").replace(/[[\]'"\\]/g, "").trim()));
  }
  for (const form of forms) for (const match of form.matchAll(START)) {
    const address = readAddress(form, match.index, match.index + match[0].length);
    // "http:" in a sentence leads nowhere.
    if (/^(?:https?|mailto|[/\\]*)$/i.test(address)) continue;
    if (/^http:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xhtml|1999\/xlink)$/.test(address)) continue;
    found.add(address);
  }
  return found;
}

/** The host an address leads to; null when that cannot be told for sure. */
export function hostOf(address: string): string | null {
  const mail = /^mailto:([^?#]*)(.*)$/i.exec(address);
  // One reader, named where everybody looks; a second one hides in `cc`, `bcc` or a comma.
  if (mail) return /[?&](?:to|b?cc)=|[?&][^=&]*%/i.test(mail[2]!) ? null : /^[^\s@,;%]+@((?:[a-z\d-]+\.)+[a-z\d-]+)$/i.exec(mail[1]!)?.[1]?.toLowerCase() ?? null;
  const name = /^(?:https?:)?[/\\]*([^/?#]*)/i.exec(address)?.[1] ?? "";
  // Readers differ about these: one takes `\` for a slash, another leaves it out.
  if (/[\\@&{}|"'`]/.test(name)) return null;
  try { return new URL(address, "https://nowhere.invalid/").host.replace(/^nowhere\.invalid$/, "") || null; } catch { return null; }
}

/** The strings of a canvas or drawing as they are read; null when it is none. */
function strings(text: string): string[] | null {
  const found: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === "string") found.push(value);
    else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) { found.push(key); walk(item); }
  };
  try { walk(JSON.parse(text.replace(/^\uFEFF/, "") || "{}")); } catch { return null; }
  return found;
}

/** The text of a file, and its values as they are read. */
export function wordsOf(path: string, text: string, values: unknown): string[] {
  const pairs = strings(JSON.stringify(values ?? null)) ?? [];
  const inner = /\.(?:canvas|excalidraw)$/i.test(path) ? strings(text) : null;
  return [...(inner ?? [text]), ...pairs, ...pairs.map((one) => one.replace(/[\t\r\n]/g, ""))];
}

/** The fenced blocks of a note whose opening line fits, each with that line. An open one goes to the end. */
function fences(text: string, fits: (info: string) => boolean): string[] {
  const lines = text.split(/\r?\n/), found: string[] = [];
  let open: { mark: string; page: string[] | null } | null = null;
  for (const line of lines) {
    const bare = line.replace(/^(?:[ \t]|>|[-*+][ \t]|\d+[.)][ \t])*/, "");
    if (open) {
      open.page?.push(line);
      const close = /^(`{3,}|~{3,})[ \t]*$/.exec(bare)?.[1];
      if (close && close[0] === open.mark[0] && close.length >= open.mark.length) { if (open.page) found.push(open.page.join("\n")); open = null; }
      continue;
    }
    const start = /^(`{3,}|~{3,})[ \t]*(.*)$/.exec(bare);
    if (start && !(start[1]![0] === "`" && start[2]!.includes("`"))) open = { mark: start[1]!, page: fits(start[2]!) ? [line] : null };
  }
  if (open?.page) found.push(open.page.join("\n"));
  return found;
}

/** The pages written in a note. */
export const pagesIn = (text: string) => fences(text, (info) => !!artifactFence(info));
export const withoutPages = (text: string) => pagesIn(text).reduce((left, page) => left.replaceAll(page.replace(/\r$/, ""), ""), text.replace(/\r\n/g, "\n"));

/** Bases whose formulas may make a picture: these could put an address together from the notes. */
const pictured = (path: string, text: string) => (/\.base$/i.test(path) ? [text] : fences(text, (info) => /^base\b/i.test(info.trim())))
  .filter((base) => { const said = plain(plain(base)); return /formula/i.test(said) && /image|html|icon/i.test(said); });
/**
 * Template code a page may not write, each with what touches it. Any note can be
 * filled in as a template, now or later, so what comes of it cannot be looked at
 * here. A plain name or date format is fine where it stands alone: what is filled
 * in there cannot join its neighbours to an address, whatever it is. An opener
 * counts even when nothing closes it: the app may put another text behind it.
 */
export function codedIn(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/\{\{(?:[\s\S]{0,500}?\}\})?|\{%(?:[\s\S]{0,500}?%\})?|\{#(?:[\s\S]{0,500}?#\})?|<%(?:[\s\S]{0,500}?%>)?/g)) {
    const [code] = match, end = match.index + code.length;
    const left = text.slice(Math.max(0, match.index - 2), match.index), right = text.slice(end, end + 3);
    const alone = /(?:^|[\s"']|\[\[)$/.test(left) && /^(?:$|\s|[.,](?:$|\s)|["'](?:$|[\s,\]}])|\]\])/.test(right) || left.endsWith("(") && right.startsWith(")");
    // A dash at the edge takes away the space beside it.
    const trims = /^..-|-..$/s.test(code);
    if (alone && !trims && /^\{\{\s*[\p{L}\p{N}_. -]+(?::[^{}"'`|%#]*)?\}\}$/u.test(code)) continue;
    let from = match.index, to = end;
    if (trims) {
      // Up to the next words on both sides, over any empty lines.
      from = text.lastIndexOf("\n", text.slice(0, from).trimEnd().length - 1) + 1;
      to = end + /^\s*[^\n]*/.exec(text.slice(end))![0].length;
    }
    else { while (from > 0 && /\S/.test(text[from - 1]!)) from--; while (to < text.length && /\S/.test(text[to]!)) to++; }
    found.push(text.slice(from, to).trim());
  }
  return found;
}
const CODE = /\{\{(?:[\s\S]{0,500}?\}\})?|\{%(?:[\s\S]{0,500}?%\})?|\{#(?:[\s\S]{0,500}?#\})?|<%(?:[\s\S]{0,500}?%>)?/g;
/** A name, a date format, and the filters that change no more than letters' case, blanks and dates. */
const NAME = /^\{\{\s*([\p{L}\p{N}_][\p{L}\p{N}_. -]*?)\s*(?:\|\s*(?:upper|lower|capitalize|title|trim|date(?:\s*:\s*(?:"[^"{}\\]*"|'[^'{}\\]*'))?)\s*)*(?::[^{}"'`|%#]*)?\}\}$/u;
/** The names a template fills by itself, never with a page's words. */
const CLOCK = /^(?:date|time|datetime|year|month|day)$/;
/** What a piece may stand behind and still not finish an address: marks, a folder, or a host written out to its end. */
const SAFE_BEFORE = /^(?:[*_#>~`!=-]*|[\p{L}\p{N}_.+-]+\/.*|https?:\/\/[^\0/\\?#@]+[/?#].*)$/iu;
/** Whether two spellings may name one property; which of them a template reads is not decided here. */
const folded = (name: string) => name.toLowerCase().replace(/[\s_-]+/g, "");
/**
 * The addresses a template makes of what a page gives it, its title and its
 * properties (`null`: words the page may have chosen, but not known here); null
 * when that cannot be told. Code that decides, sets, hides or cuts is not to be
 * read from the text, and neither is a piece of an address that touches other
 * text: only a value that stands alone was looked at whole. The template's other
 * addresses are the user's own words.
 */
export function filledAddresses(words: readonly string[], given: readonly (readonly [name: string, value: string])[] | null): string[] | null {
  const found = new Set<string>(), values = new Map<string, Set<string>>();
  for (const [name, value] of given ?? []) values.set(folded(name), (values.get(folded(name)) ?? new Set()).add(value.trim()));
  for (const text of words) {
    const codes = [...text.matchAll(CODE)].map(([code]) => code);
    if (codes.some((code) => !NAME.test(code) || code.endsWith("-}}"))) return null;
    // "{{a}}:/host" is an address when `a` is "https", which is not always known here.
    if (/\}\}\s*:[/\\]/.test(text)) return null;
    for (const part of codedIn(text)) for (const address of addressesIn(part)) found.add(address);
    if (!codes.length) continue;
    const names = codes.map((code) => NAME.exec(code)![1]!);
    if (names.some((name) => (values.get(folded(name))?.size ?? 0) > 1)) return null;
    const valueOf = (name: string) => CLOCK.test(name) ? undefined : [...values.get(folded(name)) ?? []][0];
    let at = 0;
    for (const token of text.replace(CODE, "\0").split(/[\s"'()[\]<>|]/)) {
      const pieces = token.split("\0");
      for (let index = 1; index < pieces.length; index += 1, at += 1) {
        if (CLOCK.test(names[at]!)) continue;
        // A name nobody gave a value here may hold any piece.
        if (given && pieces.length > 2 && !values.has(folded(names[at]!))) return null;
        const before = pieces.slice(0, index).join("\0"), after = pieces.slice(index).join("\0");
        const whole = before.startsWith("http") && SAFE_BEFORE.test(before);
        if (!whole && after.includes("//")) return null;
        if (given && !/[:/\\&%@]/.test(valueOf(names[at]!) ?? "")) continue;
        if (!SAFE_BEFORE.test(before) || !/^https?:|\//i.test(before) && /[\0:/\\&%@]/.test(after)) return null;
      }
    }
    const own = addressesIn(text);
    for (const rest of ["", "/"]) {
      let next = 0;
      for (const address of addressesIn(text.replace(CODE, () => valueOf(names[next++]!) ?? rest))) if (!own.has(address)) found.add(address);
    }
  }
  return [...found];
}
/**
 * Whether a note holds a page and code that would run if the note were filled in
 * as a template. The page, or what it saved, could then get out of its block:
 * code inside it can end it, and a comment opened before it can swallow its first line.
 */
export const pageWithCode = (text: string) => {
  const pages = pagesIn(text);
  return pages.length > 0 && (pages.some((page) => TEMPLATE_CODE.test(page)) || codedIn(text).length > 0);
};
export const NO_PLACE = "This page stands in a note that holds template code ({{, {%, {# or <%), so it cannot use the vault there. Take that code out of the note and the page, or keep the page in a file of its own (.html).";
export const NO_CLEVER_TEMPLATE = "This template holds code that decides, sets, hides or cuts text, so what it makes of a page's words cannot be checked, and a page cannot fill it in. The user can, or the app's AI.";
export const NO_PAGE_TEMPLATE = "There is a page in this template, so another page cannot fill it in or put it there. The user can, or the app's AI.";
const packed = (text: string) => [...text.matchAll(/compressed-json[^`]*/gi)].map(([whole]) => whole);

const minus = (now: readonly string[], was: readonly string[]) => {
  const left = [...was];
  return now.filter((item) => { const at = left.indexOf(item); if (at < 0) return true; left.splice(at, 1); return false; });
};

export const NO_CODE = "This would change the code of a page in the note. A page cannot do that; the user can, or the app's AI.";
const NO_FORMULA = "A page cannot write a base with formulas that make pictures. The user can, or the app's AI.";
const NO_TEMPLATE = "A page cannot write template code other than a name or date that stands alone, such as {{title}} or {{date:YYYY-MM-DD}} between spaces. The user can, or the app's AI.";
const NO_PACKED = "A page cannot write a packed drawing.";

/** Why a page may never turn `before` into `after`; null when it may. */
export function refusedWrite(path: string, before: string, after: string, /** Template code the user wrote in another note. */ own: ReadonlySet<string> = new Set()): string | null {
  // The cards of a canvas are notes of their own.
  if (/\.(?:canvas|excalidraw)$/i.test(path)) {
    const now = strings(after), was = strings(before) ?? [];
    if (!now) return "This is no canvas or drawing the app can read.";
    const all = (texts: string[], find: (text: string) => string[]) => texts.flatMap(find);
    if (minus(all(now, pagesIn), all(was, pagesIn)).length || minus(all(was, pagesIn), all(now, pagesIn)).length) return NO_CODE;
    return minus(all(now, (text) => pictured("", text)), all(was, (text) => pictured("", text))).length ? NO_FORMULA : null;
  }
  const old = pagesIn(before), next = pagesIn(after);
  if (minus(next, old).length || minus(old, next).length) return NO_CODE;
  if (minus(pictured(path, after), pictured(path, before)).length) return NO_FORMULA;
  if (minus(codedIn(after), codedIn(before)).some((code) => !own.has(code))) return NO_TEMPLATE;
  return minus(packed(after), packed(before)).length ? NO_PACKED : null;
}
