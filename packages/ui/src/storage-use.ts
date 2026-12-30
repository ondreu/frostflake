// What a vault takes on this device, and how many old versions it keeps. No
// React here, so node --test covers it.
import { t } from "./i18n.ts";
import type { SnapshotRetention } from "./safety-backup-model.ts";

export type Share = { files: number; bytes: number };

/** Sizes as a host measures them. */
export type StorageUse = {
  /** The user's files by extension, lower case without the dot; "excalidraw" also for `.excalidraw.md`. */
  files: Record<string, Share>;
  trash: Share;
  hidden: Share;
  /** Older versions of files, kept on this device outside the vault. */
  versions: number;
  /** Null where the host cannot tell. */
  index: number | null;
  sync: number | null;
};

export type StorageRow = { id: string; label: string; bytes: number; files: number | null };

const KINDS: [id: string, extensions: string][] = [
  ["notes", "md markdown txt"],
  ["boards", "canvas excalidraw csv base html"],
  ["images", "png jpg jpeg gif webp avif svg bmp heic heif tif tiff ico"],
  ["media", "mp3 m4a wav ogg oga opus flac aac mp4 m4v mov webm mkv avi 3gp"],
  ["pdf", "pdf"],
];

const labels: Record<string, () => string> = {
  notes: () => t("storage.notes", "Notes"),
  boards: () => t("storage.boards", "Canvases, drawings, tables and artifacts"),
  images: () => t("storage.images", "Pictures"),
  media: () => t("storage.media", "Audio and video"),
  pdf: () => t("storage.pdf", "PDFs"),
  other: () => t("storage.other", "Other files"),
  versions: () => t("storage.versions", "Older versions"),
  trash: () => t("storage.trash", "Trash"),
  index: () => t("storage.index", "Search index"),
  sync: () => t("storage.sync", "Sync"),
  hidden: () => t("storage.hidden", "Settings and hidden files"),
};

/** The rows of the overview, in a fixed order; what takes nothing is left out. */
export function storageRows(use: StorageUse): StorageRow[] {
  const shares = new Map<string, Share>();
  const kinds = new Map(KINDS.flatMap(([id, extensions]) => extensions.split(" ").map((name) => [name, id] as const)));
  for (const [extension, { files, bytes }] of Object.entries(use.files)) {
    const id = kinds.get(extension) ?? "other";
    const share = shares.get(id) ?? { files: 0, bytes: 0 };
    shares.set(id, { files: share.files + files, bytes: share.bytes + bytes });
  }
  const row = (id: string, bytes: number, files: number | null): StorageRow => ({ id, label: labels[id](), bytes, files });
  return [
    ...[...KINDS.map(([id]) => id), "other"].map((id) => row(id, shares.get(id)?.bytes ?? 0, shares.get(id)?.files ?? 0)),
    row("versions", use.versions, null),
    row("trash", use.trash.bytes, use.trash.files),
    row("index", use.index ?? 0, null),
    row("sync", use.sync ?? 0, null),
    row("hidden", use.hidden.bytes, use.hidden.files),
  ].filter(({ bytes }) => bytes > 0);
}

/** The key of `StorageUse.files` for a path, and whether it is in the trash or hidden. */
export function storagePlace(path: string): { extension: string } | "trash" | "hidden" {
  const parts = path.split("/");
  if (parts.some((part) => part.startsWith("."))) return /^\.trash(-meta)?$/.test(parts[0]) ? "trash" : "hidden";
  const name = parts[parts.length - 1].toLowerCase();
  if (name.endsWith(".excalidraw.md")) return { extension: "excalidraw" };
  const dot = name.lastIndexOf(".");
  return { extension: dot < 0 ? "" : name.slice(dot + 1) };
}

export type KeepVersions = "all" | "balanced" | "less";

/** What each choice leaves; null keeps every version. */
export const RETENTIONS: Record<KeepVersions, SnapshotRetention | null> = {
  all: null,
  balanced: { recentDays: 7, dailyDays: 90, monthly: true, maxBytes: 2_000_000_000, deletedDays: 30 },
  less: { recentDays: 2, dailyDays: 30, monthly: true, maxBytes: 500_000_000, deletedDays: 30 },
};

const KEEP = "frostflake.keep-versions";

/** This device's choice; versions are kept on each device apart. */
export function keepVersions(): KeepVersions {
  try {
    const kept = localStorage.getItem(KEEP);
    return kept === "all" || kept === "less" ? kept : "balanced";
  } catch { return "balanced"; }
}

export function setKeepVersions(choice: KeepVersions): void {
  try { localStorage.setItem(KEEP, choice); } catch { /* Without storage the choice lasts until the app closes. */ }
}

export const DAY_MS = 86_400_000;

/** Whether old versions of a vault are to be thinned out again, once a day; a clock set back does not stop it for good. */
export function tidyDue(last: string | null, now: number): boolean {
  const at = Number(last ?? NaN);
  return !(at <= now && now - at < DAY_MS);
}
