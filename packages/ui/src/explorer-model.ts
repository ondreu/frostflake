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

/** The last Explorer action is what Undo reverses. The label is shown in the
 *  context menu and on the notice button, so the scope is never ambiguous. */
export type ExplorerUndoKind = "delete" | "move" | "rename" | "create";
export type ExplorerUndo = {
  kind: ExplorerUndoKind;
  path: string;
  from?: string;
  to?: string;
  revision?: string;
  trashPath?: string;
};

export function explorerUndoLabel(kind: ExplorerUndoKind | null): string {
  if (!kind) return "";
  if (kind === "delete") return t("explorer.undoDelete", "Undo delete");
  if (kind === "move") return t("explorer.undoMoveAction", "Undo move");
  if (kind === "rename") return t("explorer.undoRename", "Undo rename");
  return t("explorer.undoCreate", "Undo create");
}

/** Touch dragging shares the mouse move path, but the gesture is its own
 *  decision: hold before anything happens, a small move before the hold is a
 *  scroll, a move after it is a drag, and a release in place is the long-press
 *  context menu. The React hook mirrors these states in refs. */
export const TOUCH_HOLD_MS = 450;
export const TOUCH_DRAG_SLOP = 8;
export type TouchDragPhase = "idle" | "pending" | "armed" | "dragging" | "cancelled";
export type TouchDragState = {
  phase: TouchDragPhase;
  path: string;
  x: number;
  y: number;
  startX: number;
  startY: number;
};
export type TouchDragEnd = { action: "none" | "menu" | "drop"; path: string; x: number; y: number };

export function touchDragDown(path: string, x: number, y: number): TouchDragState {
  return { phase: "pending", path, x, y, startX: x, startY: y };
}

export function touchDragHold(state: TouchDragState): TouchDragState {
  return state.phase === "pending" ? { ...state, phase: "armed" } : state;
}

export function touchDragMove(state: TouchDragState, x: number, y: number): TouchDragState {
  if (state.phase === "idle" || state.phase === "cancelled") return state;
  const moved = Math.abs(x - state.startX) > TOUCH_DRAG_SLOP
    || Math.abs(y - state.startY) > TOUCH_DRAG_SLOP;
  if (state.phase === "pending") return moved ? { ...state, phase: "cancelled", x, y } : state;
  if (state.phase === "armed") return moved ? { ...state, phase: "dragging", x, y } : state;
  return { ...state, x, y };
}

export function touchDragEscape(state: TouchDragState): TouchDragState {
  return state.phase === "idle" || state.phase === "cancelled" ? state : { ...state, phase: "cancelled" };
}

export function touchDragEnd(state: TouchDragState): TouchDragEnd {
  const action = state.phase === "dragging" ? "drop" : state.phase === "armed" ? "menu" : "none";
  return { action, path: state.path, x: state.x, y: state.y };
}
