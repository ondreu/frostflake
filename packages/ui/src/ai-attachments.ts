// What the user attaches to a message: notes, folders and images. Each is
// read when the message is sent, and the consent card lists what fits.
import type { TurnImage } from "./ai-providers.ts";
import type { NoteHost } from "./host.ts";
import type { PickedText } from "./ai-selection.ts";
import { t } from "./i18n.ts";
import { shownName } from "./note-names.ts";
import { pathsOf } from "./vault-paths.ts";

export type Attachment =
  | { kind: "note"; path: string }
  | { kind: "folder"; path: string }
  | ({ kind: "selection"; path: string } & PickedText)
  /** `path` for one from the vault; an image from the device is never saved into it. */
  | { kind: "image"; name: string; image: TurnImage; size: number; path?: string;
    /** A device's picture as it came, for saving into the vault; never sent. */
    original?: Blob };

/** One piece of vault content waiting to be sent: what it is, which notes, and how many characters. */
export type ShareItem = {
  label: string; paths: string[]; size: number;
  /** Bytes, for an image. */
  image?: number;
  /** The agent's own memory, not a note. */
  memory?: boolean;
  /** The lines of it the user has not agreed to send yet, while the card asks; `more` when others were agreed to before. */
  lines?: string[]; more?: boolean;
  /** Notes of a folder that do not fit. */
  missing?: string[];
};

/** The most of one note sent with a message, in characters. */
export const NOTE_LIMIT = 12_000;
/** The most of all attached notes together. */
export const TOTAL_LIMIT = 60_000;

export type Prepared = { items: ShareItem[]; documents: string[]; images: TurnImage[] };

const short = (path: string) => /\.md$/i.test(path) ? shownName(path) : path.split("/").pop() ?? path;
/** The first words of a passage, on one line and without its Markdown signs in front. */
function firstWords(text: string): string {
  const line = text.replace(/^[\s#>*_~=`-]+/, "").replace(/\s+/g, " ").trim() || text.trim();
  if ([...line].length <= 40) return line;
  const cut = [...line].slice(0, 40).join("");
  return `${cut.includes(" ") ? cut.slice(0, cut.lastIndexOf(" ")) : cut}…`;
}
export const attachmentName = (item: Attachment) => item.kind === "image" ? item.name
  : item.kind === "selection" ? t("ai.selectedText", "Selected text: “{words}”", { words: firstWords(item.text) }) : item.path === "" ? "All notes" : short(item.path);
export const attachmentKey = (item: Attachment) => item.kind === "image" ? `image:${item.path ?? item.name}` : `${item.kind}:${item.path}`;

export function folderNotes(paths: readonly string[], folder: string): string[] {
  return paths.filter((path) => /\.md$/i.test(path) && (folder === "" || path.startsWith(`${folder}/`)));
}

function wrap(path: string, source: string, limit: number, tag = "note"): { text: string; size: number } {
  const body = source.length > limit ? `${source.slice(0, limit)}\n[…cut]` : source;
  return { text: `<${tag} path="${path}">\n${body}\n</${tag}>`, size: Math.min(source.length, limit) };
}

/** Reads the attachments. Nothing is sent here: the caller shows `items` and asks first. */
export async function prepareAttachments(host: NoteHost, attachments: readonly Attachment[], open?: { path: string; source: string } | null): Promise<Prepared> {
  const out: Prepared = { items: [], documents: [], images: [] };
  const taken = new Set<string>();
  let left = TOTAL_LIMIT;
  if (open) {
    const part = wrap(open.path, open.source, NOTE_LIMIT);
    out.items.push({ label: "The open note", paths: [open.path], size: part.size });
    out.documents.push(`The note open in the editor is ${open.path}:\n${part.text}`);
    taken.add(open.path);
    left -= part.size;
  }
  for (const item of attachments) {
    if (item.kind === "image") {
      out.images.push(item.image);
      out.items.push({ label: item.path ? "Image" : item.name, paths: item.path ? [item.path] : [], size: 0, image: item.size });
    } else if (item.kind === "selection") {
      const part = wrap(item.path, item.text, NOTE_LIMIT, "selected-text");
      out.items.push({ label: "Selected text", paths: [item.path], size: part.size });
      out.documents.push(`The text the user selected in ${item.path}:\n${part.text}`);
      left -= part.size;
    } else {
      const all = item.kind === "note" ? [item.path] : folderNotes(await pathsOf(host, { folder: item.path, endings: [".md"] }), item.path);
      const sent: string[] = [], missing: string[] = [], texts: string[] = [];
      let size = 0;
      for (const path of all) {
        if (taken.has(path)) continue;
        const note = left > 0 ? await host.readNote(path).catch(() => null) : null;
        const fits = note && Math.min(note.source.length, NOTE_LIMIT) <= left;
        if (!fits) { missing.push(path); continue; }
        const part = wrap(path, note.source, NOTE_LIMIT);
        taken.add(path);
        sent.push(path);
        texts.push(part.text);
        size += part.size;
        left -= part.size;
      }
      if (!sent.length && !missing.length) continue;
      out.items.push({
        label: item.kind === "note" ? "Attached note" : `Folder ${item.path || "of the whole vault"}, ${sent.length} of ${all.length} notes`,
        paths: sent, size, ...(missing.length ? { missing } : {}),
      });
      if (texts.length) out.documents.push(`${item.kind === "note" ? "Attached note" : `Notes from the attached folder ${item.path || "(vault root)"}`}:\n${texts.join("\n")}`);
      if (missing.length) out.documents.push(`Not included, because they did not fit or could not be read: ${missing.length} notes. Read them with read_note if you need them.`);
    }
  }
  return out;
}

const IMAGE = /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i;
export const isImagePath = (path: string) => IMAGE.test(path);
/** The longest side sent, in pixels: models scale larger images down themselves. */
const SIDE = 1568;

function base64(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

/** An image ready to send: scaled down when large, always PNG or JPEG, and without the photo's place and camera data. */
export async function imageAttachment(file: Blob, name: string, path?: string): Promise<Attachment> {
  let picture: ImageBitmap | HTMLImageElement;
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    picture = image;
  } catch { throw new Error(`${name} is not an image this app can read.`); } finally { URL.revokeObjectURL(url); }
  const width = picture.naturalWidth || 800, height = picture.naturalHeight || 600;
  const scale = Math.min(1, SIDE / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const paint = canvas.getContext("2d")!;
  const mime = /png|gif|svg|webp/.test(file.type) ? "image/png" : "image/jpeg";
  if (mime === "image/jpeg") { paint.fillStyle = "#fff"; paint.fillRect(0, 0, canvas.width, canvas.height); }
  paint.drawImage(picture, 0, 0, canvas.width, canvas.height);
  const encoded = (type: string) => new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error(`${name} could not be prepared.`)), type, 0.85));
  let blob = await encoded(mime);
  if (blob.size > 3_000_000) blob = await encoded("image/jpeg");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { kind: "image", name, size: bytes.length, image: { name, mime: blob.type, data: base64(bytes) }, ...(path ? { path } : { original: file }) };
}

/** An image already in the vault. */
export async function vaultImage(host: NoteHost, path: string): Promise<Attachment> {
  const ext = path.split(".").pop()!.toLowerCase();
  const loaded = await host.attachmentUrl(path, ext === "svg" ? "image/svg+xml" : `image/${ext === "jpg" ? "jpeg" : ext}`);
  const blob = await (await fetch(loaded.url)).blob();
  return imageAttachment(blob, path.split("/").pop() ?? path, path);
}
