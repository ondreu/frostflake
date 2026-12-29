// Where a Markdown image or embed points. Self-contained so `node --test` runs it.

/** The image extensions the apps show (the same list as `kindFromName` in tree.ts). */
const IMAGE_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "svg", "tif", "tiff", "heic", "heif",
]);

/** Whether a source names a web resource (http, https, or protocol-relative). */
export function isRemoteSource(src: string): boolean {
  return /^(https?:|\/\/)/i.test(src.trim());
}

/** Whether a source starts with a URI scheme (data:, blob:, file:, ...). */
export function hasScheme(src: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(src.trim());
}

/** Whether a vault path names an image the browser or the desktop can show. */
export function isImageName(path: string): boolean {
  const extension = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
  return IMAGE_EXTENSIONS.has(extension);
}

/**
 * The vault path a Markdown image source names, relative to the note's folder
 * (a leading `/` is vault-relative). Percent-encoding is decoded, `.` is
 * dropped, and `..` is resolved. Null when the source is remote or has a
 * scheme, when it leaves the vault, or when it passes through a hidden folder.
 */
export function imageSrcToVaultPath(notePath: string, src: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(src.trim());
  } catch {
    return null;
  }
  if (!decoded || decoded.includes("\0") || isRemoteSource(decoded) || hasScheme(decoded)) return null;
  const parts = decoded.startsWith("/") ? [] : notePath.split("/").slice(0, -1);
  for (const part of decoded.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  if (parts.length === 0 || parts.some((part) => part.startsWith("."))) return null;
  return parts.join("/");
}

/**
 * Where a Markdown link that is no web address leads, as a wikilink says it:
 * the exact path from the vault's own folder, and the heading after `#`. Null
 * for a web address and for anything outside the vault.
 */
export function noteLinkTarget(notePath: string, href: string): string | null {
  const at = href.indexOf("#");
  const place = at < 0 ? "" : href.slice(at + 1);
  const file = (at < 0 ? href : href.slice(0, at)).trim();
  let heading: string;
  try { heading = decodeURIComponent(place); } catch { heading = place; }
  if (!file) return heading ? `#${heading}` : null;
  const path = imageSrcToVaultPath(notePath, file);
  return path && `/${path}${heading ? `#${heading}` : ""}`;
}

/** Web addresses written out in a text, without the punctuation that ends a sentence. */
export function addressesIn(text: string): { from: number; to: number; href: string }[] {
  if (!text.includes("://")) return [];
  const found: { from: number; to: number; href: string }[] = [];
  for (const match of text.matchAll(/(?<![\w/])https?:\/\/[^\s<>"`]+/gi)) {
    let href = match[0];
    for (;;) {
      const last = href[href.length - 1];
      const open = last === ")" ? "(" : last === "]" ? "[" : "";
      if (/[.,;:!?'*_~]/.test(last) || open && href.split(open).length < href.split(last).length) href = href.slice(0, -1);
      else break;
    }
    if (/^https?:\/\/[^/?#]/i.test(href)) found.push({ from: match.index, to: match.index + href.length, href });
  }
  return found;
}
