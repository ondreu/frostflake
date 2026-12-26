import type { NoteHost } from "./host";
import { t } from "./i18n.ts";

// Pictures and other files from the clipboard, for a canvas.

/** The files a paste brings. A system webview can name a picture it could not read: a file of no bytes, which the app then asks the system for. */
export const filesOfClipboard = (clipboard: Pick<DataTransfer, "files">, native: boolean): File[] =>
  Array.from(clipboard.files).filter((file) => file.size > 0 || !native);

/** Whether what was copied is words, although a picture of them comes along: Excel and Word add one. A picture copied from a page brings only its own tag. */
export const wordsWereCopied = (words: string, html: string): boolean =>
  !!words.trim() && !!html.replace(/<!--[\s\S]*?-->|<(style|script|title)\b[\s\S]*?<\/\1>|<[^>]*>|&nbsp;/gi, "").trim();

/** What the system's clipboard holds: files already copied into the vault, by path, or a picture. */
export async function systemFiles(host: NoteHost, notePath: string): Promise<(File | string)[]> {
  // The file itself keeps its name and its bytes; a screenshot's may be gone already, then its picture stands in.
  const paths = await host.clipboardFiles?.() ?? [];
  let failed: unknown;
  if (paths.length && host.importPaths) {
    const imported = await host.importPaths({ paths, notePath }).catch((error: unknown) => { failed = error; return null; });
    if (imported) return imported.map(({ path }) => path);
  }
  const bytes = await host.clipboardPicture?.();
  if (!bytes && failed) throw failed;
  return bytes ? [new File([bytes as BlobPart], `${t("menu.pastedImage", "Pasted image")}.png`, { type: "image/png" })] : [];
}

/** The longest side of a pasted picture's card, and the shortest a side can be. */
const [LONGEST, SHORTEST] = [480, 60];

/** A card in the shape of a picture: as large as the picture is, and never too large to look at. */
export function cardFor(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, LONGEST / Math.max(width, height));
  return { width: Math.max(SHORTEST, Math.round(width * scale)), height: Math.max(SHORTEST, Math.round(height * scale)) };
}

/** The card for a picture's file; null for a file that is none, or one the browser cannot read. */
export async function pictureSize(file: File): Promise<{ width: number; height: number } | null> {
  if (!file.type.startsWith("image/")) return null;
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image.naturalWidth && image.naturalHeight ? cardFor(image.naturalWidth, image.naturalHeight) : null;
  } catch { return null; } finally { URL.revokeObjectURL(url); }
}
