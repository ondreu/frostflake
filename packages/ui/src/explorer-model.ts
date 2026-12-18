// Pure decisions behind the conventional Explorer: selection, naming and
// where a drag lands. No React, no host calls — the tests pin these rules.

import { t } from "./i18n.ts";

export type ExplorerSelection = { kind: "folder" | "note"; path: string } | null;
export type ExplorerRow = { path: string; kind: "folder" | "note" };
export type PlannedPath = { path: string } | { error: string };
export type PlannedTitle = { title: string } | { error: string };

export function parentFolder(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

/** New things go in the selected folder, the selected note's folder, the
 *  open note's folder, or the root — in that order. */
export function targetFolder(selection: ExplorerSelection, current?: string): string {
  if (selection) return selection.kind === "folder" ? selection.path : parentFolder(selection.path);
  return current ? parentFolder(current) : "";
}

/** The tree pattern: Up/Down walk visible rows, Right opens or expands a
 *  folder, Left collapses it or returns to its parent. The caller applies
 *  `toggle` (it owns the expanded set). */
export function nextSelection(rows: ExplorerRow[], selection: ExplorerSelection, key: string):
  { selection: ExplorerSelection; toggle?: string } {
  if (key === "ArrowDown" || key === "ArrowUp") {
    if (!rows.length) return { selection };
    const at = selection ? rows.findIndex((row) => row.path === selection.path) : -1;
    const index = key === "ArrowDown"
      ? Math.min(rows.length - 1, at + 1)
      : at < 0 ? rows.length - 1 : Math.max(0, at - 1);
    const row = rows[index];
    return { selection: { kind: row.kind, path: row.path } };
  }
  if (!selection) return { selection };
  if (key === "ArrowRight") {
    if (selection.kind !== "folder") return { selection };
    const prefix = `${selection.path}/`;
    const child = rows.find((row) => row.path.startsWith(prefix)
      && !row.path.slice(prefix.length).includes("/"));
    return child ? { selection: { kind: child.kind, path: child.path } } : { selection, toggle: selection.path };
  }
  if (key === "ArrowLeft") {
    if (selection.kind === "folder") return { selection, toggle: selection.path };
    const parent = parentFolder(selection.path);
    return { selection: rows.some((row) => row.path === parent) ? { kind: "folder", path: parent } : null };
  }
  return { selection };
}

/** A drag keeps the file's own name and extension; the shared core does the
 *  revision-checked write and link updates. Occupied and no-op drops refuse
 *  before any host call. */
export function movePath(from: string, folder: string, taken: readonly string[]): PlannedPath {
  const name = from.slice(from.lastIndexOf("/") + 1);
  const clean = folder.replace(/\/+$/, "");
  const path = clean ? `${clean}/${name}` : name;
  if (path === from) return { error: t("explorer.alreadyThere", "It is already in that folder.") };
  if (taken.includes(path)) {
    return { error: t("explorer.nameTaken", "A file named {name} is already in that folder.", { name }) };
  }
  return { path };
}

/** Inline rename follows the host's own title rules: one plain name, the
 *  note's trailing extension is redundant, inner dots are part of it. */
export function renameTitle(value: string, path: string): PlannedTitle {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".")) : ".md";
  let title = value.trim();
  if (title.length > extension.length && title.toLowerCase().endsWith(extension.toLowerCase())) {
    title = title.slice(0, -extension.length).trim();
  }
  title = title.replace(/\.+$/, "").trim();
  if (!title || title.startsWith(".") || /[\\/\u0000-\u001f]/.test(title) || title.length > 120) {
    return { error: t("explorer.invalidName", "Use one plain name (no slashes or dots at the start).") };
  }
  return { title };
}
