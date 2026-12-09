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
