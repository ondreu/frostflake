// Folder listings for the file explorer. Self-contained so `node --test` runs it.

/** How the apps open a vault file (the same classification as `pkm_core::FileKind`). */
export type FileKind =
  | { kind: "note" } | { kind: "base" } | { kind: "sheet" } | { kind: "canvas" }
  | { kind: "image"; mime: string } | { kind: "text"; language: string }
  | { kind: "pdf" } | { kind: "media"; mime: string } | { kind: "other"; mime: string };

/** One entry of a folder listing, for the file explorer. */
export type FolderEntry =
  | { kind: "folder"; path: string; name: string }
  | { kind: "note"; path: string; name: string; title?: string }
  | { kind: "drawing"; path: string; name: string }
  | { kind: "base"; path: string; name: string }
  | { kind: "sheet"; path: string; name: string }
  | { kind: "canvas"; path: string; name: string }
  | { kind: "file"; path: string; name: string; file_kind: FileKind };

export type FolderPage = { folder: string; entries: FolderEntry[]; next_cursor: string | null };

const IMAGE_MIME = new Map<string, string>([
  ["png", "image/png"], ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"], ["gif", "image/gif"],
  ["webp", "image/webp"], ["avif", "image/avif"], ["bmp", "image/bmp"], ["ico", "image/x-icon"],
  ["svg", "image/svg+xml"], ["tif", "image/tiff"], ["tiff", "image/tiff"], ["heic", "image/heic"],
  ["heif", "image/heif"],
]);

const MEDIA_MIME = new Map<string, string>([
  ["mp3", "audio/mpeg"], ["m4a", "audio/mp4"], ["aac", "audio/aac"], ["wav", "audio/wav"],
  ["flac", "audio/flac"], ["ogg", "audio/ogg"], ["oga", "audio/ogg"], ["opus", "audio/ogg"],
  ["mp4", "video/mp4"], ["m4v", "video/mp4"], ["webm", "video/webm"], ["mov", "video/quicktime"],
  ["mkv", "video/x-matroska"],
]);

const TEXT_EXTENSIONS = new Set([
  "txt", "log", "json", "yaml", "yml", "toml", "ini", "cfg", "xml", "html", "htm", "css", "js", "ts",
  "tsx", "jsx", "py", "rs", "sh", "sql", "go", "java", "c", "h", "cpp", "rb", "php",
]);

/**
 * The coarse kind of a file from its name alone: for icons and labels only.
 * Opening a file classifies it again from its bytes (`FileKind` from the core).
 */
export function kindFromName(name: string): FileKind {
  const extension = /\.([^./]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";
  if (extension === "pdf") return { kind: "pdf" };
  const image = IMAGE_MIME.get(extension);
  if (image) return { kind: "image", mime: image };
  const media = MEDIA_MIME.get(extension);
  if (media) return { kind: "media", mime: media };
  if (TEXT_EXTENSIONS.has(extension)) return { kind: "text", language: extension };
  return { kind: "other", mime: "application/octet-stream" };
}

/** Folder pages from a flat list of vault paths (hosts that keep one). */
export function folderPage(paths: string[], folder: string): FolderPage {
  const prefix = folder ? `${folder}/` : "";
  const folders = new Set<string>();
  const notes: FolderEntry[] = [];
  for (const path of paths) {
    if (!path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    const [first, ...more] = rest.split("/");
    if (!first || first.startsWith(".")) continue;
    if (more.length) folders.add(first);
    else if (/\.excalidraw(\.md)?$/i.test(first)) notes.push({ kind: "drawing", path, name: first });
    else if (/\.md$/i.test(first)) notes.push({ kind: "note", path, name: first });
    else if (/\.base$/i.test(first)) notes.push({ kind: "base", path, name: first });
    else if (/\.(csv|tsv)$/i.test(first)) notes.push({ kind: "sheet", path, name: first });
    else if (/\.canvas$/i.test(first)) notes.push({ kind: "canvas", path, name: first });
    else notes.push({ kind: "file", path, name: first, file_kind: kindFromName(first) });
  }
  const byName = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base" });
  return {
    folder,
    entries: [
      ...[...folders].sort(byName).map((name): FolderEntry => ({ kind: "folder", path: prefix + name, name })),
      ...notes.sort((a, b) => byName(a.name, b.name)),
    ],
    next_cursor: null,
  };
}
