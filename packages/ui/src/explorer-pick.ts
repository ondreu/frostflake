// Several rows of the Explorer at once: which ones a click or a key picks, what
// moving them together means, and the one Undo for it. No React, no host.

import { t } from "./i18n.ts";
import { unlinkedCopy } from "./display-copy.ts";
import { folderDropTarget, parentFolder, type ExplorerRow, type ExplorerUndo } from "./explorer-model.ts";

export type Picked = {
  paths: string[];
  /** Where a Shift range starts. */
  anchor: string | null;
};
export const NONE: Picked = { paths: [], anchor: null };

const inside = (path: string, folder: string) => path.startsWith(`${folder}/`);

/**
 * The rows from `anchor` to `path`, both included. An open folder is part of it
 * only with all of its rows: else a range that ends inside it would take the
 * files below the range along.
 */
export function rowRange(rows: ExplorerRow[], anchor: string | null, path: string): string[] {
  const to = rows.findIndex((row) => row.path === path);
  if (to < 0) return [];
  const from = Math.max(0, rows.findIndex((row) => row.path === (anchor ?? path)));
  const chosen = anchor === null ? [rows[to]] : rows.slice(Math.min(from, to), Math.max(from, to) + 1);
  const paths = new Set(chosen.map((row) => row.path));
  return chosen.filter((row) => row.kind !== "folder"
    || rows.every((other) => !inside(other.path, row.path) || paths.has(other.path))).map((row) => row.path);
}

/** Ctrl and a click: the row joins or leaves. The first one joins the file that was selected before it. */
export function togglePick(picked: Picked, path: string, lead: { kind: "folder" | "note"; path: string } | null): Picked {
  const paths = picked.paths.length ? picked.paths : lead?.kind === "note" && lead.path !== path ? [lead.path] : [];
  return { paths: paths.includes(path) ? paths.filter((other) => other !== path) : [...paths, path], anchor: path };
}

export const pickRange = (rows: ExplorerRow[], picked: Picked, path: string, lead: string | null): Picked => {
  const anchor = picked.anchor ?? lead;
  return { paths: rowRange(rows, anchor, path), anchor: anchor ?? path };
};

/** What is in a picked folder goes with it, not a second time. */
export function topMost(paths: readonly string[]): string[] {
  return paths.filter((path) => !paths.some((other) => inside(path, other)));
}

/** What a drag or a command on one row is about: all picked rows when it is one of them. */
export const pickedWith = (picked: Picked, path: string): string[] => (picked.paths.includes(path) ? topMost(picked.paths) : [path]);

/**
 * Where each of them goes in `folder`; what is there already stays. One name
 * that is taken, or a folder into itself, stops all of it before anything moves.
 */
export function groupMoves(paths: readonly string[], folder: string, taken: readonly string[]): { moves: { from: string; to: string }[] } | { error: string } {
  const used = new Set(taken.map((path) => path.toLowerCase()));
  const folders = new Set(taken.flatMap((path) => { const parts = path.toLowerCase().split("/").slice(0, -1); return parts.map((_, at) => parts.slice(0, at + 1).join("/")); }));
  const moves: { from: string; to: string }[] = [];
  for (const from of topMost(paths)) {
    if (parentFolder(from) === folder) continue;
    const name = from.slice(from.lastIndexOf("/") + 1);
    if (folderDropTarget(from, folder) === null) return { error: t("explorer.intoItself", "{name} cannot go into itself.", { name }) };
    const to = folder ? `${folder}/${name}` : name;
    const key = to.toLowerCase();
    if (used.has(key) || folders.has(key)) return { error: t("explorer.nameTakenNone", "A file named {name} is already in that folder, so nothing was moved.", { name }) };
    if (moves.some((move) => move.to.toLowerCase() === key)) {
      return { error: t("explorer.nameTwice", "Two of the selected files are named {name}, so nothing was moved.", { name }) };
    }
    moves.push({ from, to });
  }
  return moves.length ? { moves } : { error: t("explorer.allThere", "They are already in that folder.") };
}

/** One Undo for everything a group action did; a single step is its own Undo. */
export function groupUndo(steps: ExplorerUndo[]): ExplorerUndo | null {
  if (steps.length < 2) return steps[0] ?? null;
  return { kind: "group", path: steps[0].path, steps };
}

export function groupUndoLabel(steps: readonly ExplorerUndo[]): string {
  return steps.every((step) => step.kind === "delete" || step.kind === "folder-delete")
    ? t("explorer.undoDeleteGroup", "Undo delete of {count} items", { count: steps.length })
    : t("explorer.undoMoveGroup", "Undo move of {count} items", { count: steps.length });
}

/** What a group action says when it is over. */
export function groupMessage(verb: "move" | "delete", done: number, failed: { path: string; message: string }[], folder = "", unlinked: string[] = []): string {
  const said = verb === "delete" ? t("explorer.groupTrashed", "Moved {count} items to the Trash.", { count: done })
    : unlinked.length ? `${t("explorer.groupMovedOnly", "Moved {count} items to {folder}.", { count: done, folder: folder || t("explorer.topFolder", "the top folder") })} ${unlinkedCopy(t, unlinked, true)}`
    : t("explorer.groupMoved", "Moved {count} items to {folder}. Links to them were updated.", { count: done, folder: folder || t("explorer.topFolder", "the top folder") });
  if (!failed.length) return said;
  return `${done ? `${said} ` : ""}${t("explorer.groupFailed", "{count} stayed where they were. {name}: {problem}", {
    count: failed.length, name: failed[0].path.slice(failed[0].path.lastIndexOf("/") + 1), problem: failed[0].message })}`;
}

/** Every folder there is, for choosing one. */
export function foldersOf(paths: readonly string[], known: readonly string[] = []): string[] {
  const all = new Set(known);
  for (const path of paths) for (let at = path.indexOf("/"); at > 0; at = path.indexOf("/", at + 1)) all.add(path.slice(0, at));
  return [...all].filter((folder) => folder && !folder.split("/").some((part) => part.startsWith("."))).sort((a, b) => a.localeCompare(b));
}
