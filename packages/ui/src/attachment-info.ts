import type { BacklinkContext, FileBacklink } from "./host.ts";
import type { FileKind } from "./tree.ts";
import { t } from "./i18n.ts";

/** A plain name for an attachment's kind: "PNG image", "PDF", "Audio (MP3)", … */
export function attachmentKind(path: string, kind: FileKind): string {
  if (/\.artifact\.html$/i.test(path)) return t("objects.artifact", "Artifact");
  const extension = /\.([^./]+)$/.exec(path)?.[1]?.toUpperCase();
  switch (kind.kind) {
    case "image": return t("panel.kindImage", "{type} image", { type: extension ?? "" }).trim();
    case "pdf": return "PDF";
    case "media": return kind.mime.startsWith("video/")
      ? t("panel.kindVideo", "Video ({type})", { type: extension ?? kind.mime })
      : t("panel.kindAudio", "Audio ({type})", { type: extension ?? kind.mime });
    case "text": return t("panel.kindText", "Text ({type})", { type: kind.language || extension || "" });
    default: return extension ? t("panel.kindFile", "{type} file", { type: extension }) : t("panel.kindOther", "File");
  }
}

/**
 * A file size as people read it: "512 bytes", "1.5 KB", "2.3 MB", "1.1 GB"
 * (1 KB = 1,024 bytes, one decimal at most, in the reader's number format).
 */
export function fileSize(bytes: number, locale?: string): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) {
    return bytes === 1 ? t("panel.sizeByte", "1 byte")
      : t("panel.sizeBytes", "{count} bytes", { count: new Intl.NumberFormat(locale).format(bytes) });
  }
  const units: [string, string][] = [["panel.sizeKb", "{size} KB"], ["panel.sizeMb", "{size} MB"], ["panel.sizeGb", "{size} GB"], ["panel.sizeTb", "{size} TB"]];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  const size = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);
  return t(units[unit][0], units[unit][1], { size });
}

/** A modification time (ms since the epoch) as a short local date and time. */
export function modifiedTime(ms: number, locale?: string): string {
  if (!Number.isFinite(ms)) return "";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(ms));
}

/** One note's links to a file, as the panel's backlink rows show them. */
export type FileBacklinkRow = { path: string; name: string; folder: string; contexts: BacklinkContext[] };

/**
 * Groups a file's backlinks by linking note (one row per note, every link's
 * context under it in source order), sorted by note name like note backlinks.
 */
export function fileBacklinkRows(links: readonly FileBacklink[]): FileBacklinkRow[] {
  const rows = new Map<string, FileBacklinkRow>();
  for (const link of links) {
    let row = rows.get(link.path);
    if (!row) {
      const parts = link.path.split("/");
      const file = parts.pop() ?? link.path;
      row = { path: link.path, name: file.replace(/\.md$/i, ""), folder: parts.join(" / "), contexts: [] };
      rows.set(link.path, row);
    }
    row.contexts.push(link.context);
  }
  return [...rows.values()].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.path.localeCompare(b.path));
}
