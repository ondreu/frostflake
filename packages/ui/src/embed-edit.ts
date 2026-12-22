// How an embed's own text changes when its size or form changes in the note.
// Pure and self-contained, so `node --test` runs it: everything the change does
// not name (target, label, title, other text) stays as written.

/** A new width (null: back to the original size), or the embed turned into a plain link. */
export type EmbedChange = { width: number | null } | "link";

const SIZE = /^\s*\d+(?:x\d+)?\s*$/;

/**
 * The embed `token` (`![[…]]` or `![…](…)`) with `change` made, or null when it is not an embed.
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

function changed(token: string, change: EmbedChange): string | null {
  const wiki = /^!\[\[([\s\S]*)\]\]$/.exec(token);
  if (wiki) {
    const cut = lastPart(wiki[1]);
    const rest = cut && SIZE.test(cut[1]) ? cut[0] : wiki[1];
    if (change === "link") return `[[${rest}]]`;
    if (change.width === null) return `![[${rest}]]`;
    // The parser reads one `|`: words and a size together would no longer be an embed.
    return lastPart(rest) ? null : `![[${rest}|${change.width}]]`;
  }
  const image = /^!\[((?:\\[\s\S]|[^\]\\])*)\](\([\s\S]*\))$/.exec(token);
  if (!image) return null;
  const cut = lastPart(image[1]);
  const alt = cut && SIZE.test(cut[1]) ? cut[0] : image[1];
  if (change === "link") return `[${alt || nameOf(image[2])}]${image[2]}`;
  return change.width === null ? `![${alt}]${image[2]}` : `![${alt}|${change.width}]${image[2]}`;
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
