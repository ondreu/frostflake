// The note-organising dialogs' pure model: where a rename or move lands,
// which names a person cannot use as a file name, and how the open tabs
// follow a note to its new path. Self-contained so `node --test` runs it;
// the dialogs themselves are in `note-actions.tsx`.

/** The note's extension, dot included, as the browser and desktop hosts keep it. */
function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const kind = /\.(?:artifact\.html|excalidraw\.md)$/i.exec(name);
  if (kind) return kind[0];
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot) : ".md";
}

/**
 * Where a rename or move lands: `folder` ("" is the vault root) plus the
 * typed title plus the note's own extension. A title that already ends
 * with that extension keeps one copy; a dot inside the title ("Version
 * 2.0") is part of the name. Null when the name cannot be a file name:
 * empty, hidden (leading dot), a path separator, or a folder that would
 * leave the vault.
 */
export function moveTargetPath(path: string, folder: string, title: string): string | null {
  let name = title.trim();
  const cleanFolder = folder.trim().replace(/^\/+|\/+$/g, "");
  if (!name || name.startsWith(".") || name.includes("/") || name.includes("\\")) return null;
  if (cleanFolder.split("/").some((part) => part === "." || part === "..")) return null;
  const extension = extensionOf(path);
  if (name.length > extension.length && name.toLowerCase().endsWith(extension.toLowerCase())) {
    name = name.slice(0, -extension.length).trim();
  }
  // Typed with half of a double ending ("Plan.excalidraw"): one copy stays too.
  const inner = extension.slice(0, extension.lastIndexOf("."));
  if (inner && name.length > inner.length && name.toLowerCase().endsWith(inner.toLowerCase())) name = name.slice(0, -inner.length).trim();
  name = name.replace(/\.+$/, "").trim();
  if (!name || name.startsWith(".")) return null;
  return `${cleanFolder ? `${cleanFolder}/` : ""}${name}${extension}`;
}

/** The folder a note already lives in ("" at the vault root): where the dialog starts. */
export function initialNoteFolder(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash >= 0 ? path.slice(0, slash) : "";
}

/** One open tab, as the workspace keeps it. */
export type NoteTab = { id: string; label: string; path?: string; baseView?: number; workbook?: { start: number; hash: string } };

/**
 * The tab list after `from` moved to `to` under `label`: the note's tab
 * follows it, and a tab already open on the destination is not doubled.
 * Returns a new list; the input is not changed.
 */
export function retargetTabs<Tab extends NoteTab>(tabs: readonly Tab[], from: string, to: string, label: string, workbookLabel = label): Tab[] {
  const retargeted = tabs.map((tab) => tab.path === from
    ? { ...tab, id: `${tab.workbook ? "grid" : "file"}:${to}`, label: tab.workbook ? workbookLabel : label, path: to }
    : tab);
  const seen = new Set<string>();
  return retargeted.filter((tab) => {
    if (seen.has(tab.id)) return false;
    seen.add(tab.id);
    return true;
  });
}
