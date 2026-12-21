// How an embed's own text changes when its size or form changes in the note.
// Pure and self-contained, so `node --test` runs it: everything the change does
// not name (target, label, title, other text) stays as written.

/** A new width (null: back to the original size), or the embed turned into a plain link. */
export type EmbedChange = { width: number | null } | "link";

const SIZE = /^\s*\d+(?:x\d+)?\s*$/;

/** The embed `token` (`![[…]]` or `![…](…)`) with `change` made, or null when it is not an embed. */
export function changedEmbed(token: string, change: EmbedChange): string | null {
  const wiki = /^!\[\[([\s\S]*)\]\]$/.exec(token);
  if (wiki) {
    const parts = wiki[1].split("|");
    if (parts.length > 1 && SIZE.test(parts[parts.length - 1])) parts.pop();
    if (change === "link") return `[[${parts.join("|")}]]`;
    if (change.width !== null) {
      // The parser reads one `|`: words and a size together would no longer be an embed.
      if (parts.length > 1) return null;
      parts.push(String(change.width));
    }
    return `![[${parts.join("|")}]]`;
  }
  const image = /^!\[((?:\\[\s\S]|[^\]\\])*)\](\([\s\S]*\))$/.exec(token);
  if (!image) return null;
  const cut = image[1].lastIndexOf("|");
  const alt = cut >= 0 && SIZE.test(image[1].slice(cut + 1)) ? image[1].slice(0, cut) : image[1];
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
