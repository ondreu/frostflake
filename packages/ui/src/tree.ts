// Folder listings for the file explorer. Self-contained so `node --test` runs it.

/** One entry of a folder listing, for the file explorer. */
export type FolderEntry =
  | { kind: "folder"; path: string; name: string }
  | { kind: "note"; path: string; name: string; title?: string }
  | { kind: "base"; path: string; name: string }
  | { kind: "sheet"; path: string; name: string }
  | { kind: "canvas"; path: string; name: string };

export type FolderPage = { folder: string; entries: FolderEntry[]; next_cursor: string | null };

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
    else if (/\.md$/i.test(first)) notes.push({ kind: "note", path, name: first });
    else if (/\.base$/i.test(first)) notes.push({ kind: "base", path, name: first });
    else if (/\.csv$/i.test(first)) notes.push({ kind: "sheet", path, name: first });
    else if (/\.canvas$/i.test(first)) notes.push({ kind: "canvas", path, name: first });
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
