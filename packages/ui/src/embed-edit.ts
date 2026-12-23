// How an embed's own text changes when its size or form changes in the note.
// Pure and self-contained, so `node --test` runs it: everything the change does
// not name (target, label, title, other text) stays as written.

/** The three ways a note shows another file: its name in the text, its content, or a card with its name and first words. */
export type EmbedShape = "link" | "embed" | "card";
/** A new width (null: back to the original size), another file, another shape, or a checkbox's new status mark. */
export type EmbedChange = { width: number | null } | { target: string } | EmbedShape | { mark: string };

/** `card`, or `card: own words`: what stands after the `|` of an embed shown as a card. */
const CARD = /^\s*card\s*(?::\s?([\s\S]*))?$/;

/** Whether an embed's words ask for a card, and the words it had as a link (null: none). */
export function cardOf(label: string, target: string): { words: string | null } | null {
  const found = label === target ? null : CARD.exec(label);
  return found && { words: found[1] || null };
}

const SIZE = /^\s*\d+(?:x\d+)?\s*$/;

/**
 * The embed or wiki link `token` (`![[…]]`, `[[…]]` or `![…](…)`) with `change` made, or null when it is neither.
 * In a Markdown table's cell the table takes every `|` for itself, so there `\|` is the embed's own `|`.
 */
export function changedEmbed(token: string, change: EmbedChange, inCell = false): string | null {
  if (!inCell) return changed(token, change);
  return changed(token.replace(/\\\|/g, "|"), change)?.replace(/\|/g, "\\|") ?? null;
}

/** `text` cut at its last `|` that is not escaped, or null when it has none. */
function lastPart(text: string): [before: string, last: string] | null {
  for (let at = text.lastIndexOf("|"); at >= 0; at = at > 0 ? text.lastIndexOf("|", at - 1) : -1) {
    const escapes = /\\*$/.exec(text.slice(0, at))![0].length;
    if (escapes % 2 === 0) return [text.slice(0, at), text.slice(at + 1)];
  }
  return null;
}

/** `text` cut at its first `|` that is not escaped. */
function targetAndWords(text: string): [target: string, words: string | null] {
  const at = /^(?:\\[\s\S]|[^\\|])*/.exec(text)![0].length;
  return at < text.length ? [text.slice(0, at), text.slice(at + 1)] : [text, null];
}

function changed(token: string, change: EmbedChange): string | null {
  if (typeof change === "object" && "mark" in change) return /^\[[^\][]\]$/.test(token) ? `[${change.mark}]` : null;
  const wiki = /^(!?)\[\[([\s\S]*)\]\]$/.exec(token);
  if (typeof change === "object" && "target" in change) return retargeted(token, wiki, change.target);
  if (wiki) {
    const cut = wiki[1] ? lastPart(wiki[2]) : null;
    const rest = cut && SIZE.test(cut[1]) ? cut[0] : wiki[2];
    if (typeof change === "string") {
      const [target, own] = targetAndWords(rest);
      const card = wiki[1] && own !== null ? CARD.exec(own) : null;
      // `card: words` keeps the words a link had, so the way back finds them.
      const words = card ? card[1] || null : own;
      if (change === "card") return `![[${target}|card${words === null ? "" : `: ${words}`}]]`;
      return `${change === "embed" ? "!" : ""}[[${words === null ? target : `${target}|${words}`}]]`;
    }
    if (!wiki[1]) return null;
    if (change.width === null) return `![[${rest}]]`;
    // The parser reads one `|`: words and a size together would no longer be an embed.
    return lastPart(rest) ? null : `![[${rest}|${change.width}]]`;
  }
  const image = /^!\[((?:\\[\s\S]|[^\]\\])*)\](\([\s\S]*\))$/.exec(token);
  if (!image || change === "embed" || change === "card") return null;
  const cut = lastPart(image[1]);
  const alt = cut && SIZE.test(cut[1]) ? cut[0] : image[1];
  if (change === "link") return `[${alt || nameOf(image[2])}]${image[2]}`;
  return change.width === null ? `![${alt}]${image[2]}` : `![${alt}|${change.width}]${image[2]}`;
}

/** The embed naming another file; its words, size and title stay. `target` is written as the embed writes one. */
function retargeted(token: string, wiki: RegExpExecArray | null, target: string): string | null {
  if (wiki) {
    if (/[[\]|\n]/.test(target)) return null;
    const [, words] = targetAndWords(wiki[2]);
    return `${wiki[1]}[[${target}${words === null ? "" : `|${words}`}]]`;
  }
  const image = /^(!\[(?:\\[\s\S]|[^\]\\])*\]\(\s*)(<[^<>\n]*>|[^\s<>]+)([\s\S]*\))$/.exec(token);
  return image && !/[\s<>()]/.test(target) ? `${image[1]}${target}${image[3]}` : null;
}

/** The file name in `(folder/a%20b.png "title")`, safe as a link's text. */
function nameOf(target: string): string {
  const path = target.slice(1, -1).trim().replace(/^<([^>]*)>[\s\S]*$/, "$1").replace(/\s+["'(][\s\S]*$/, "");
  let name = path.split("/").pop() || path;
  try { name = decodeURIComponent(name); } catch { /* Not percent-encoded: as written. */ }
  return name.replace(/[[\]\\]/g, "\\$&");
}

/** The page an embed asks for (`file.pdf#page=3`), from 1. */
export function pageOf(target: string): number {
  const page = Number(/#(?:.*&)?page=(\d+)/i.exec(target)?.[1] ?? 1);
  return Number.isSafeInteger(page) && page > 0 ? page : 1;
}

/** `75` as `1:15`, for a player. */
export function clock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "–:––";
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const rest = String(whole % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}
