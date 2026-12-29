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
  // Two endings make the kind (.artifact.html, .excalidraw.md), and both stay.
  const kind = /\.(artifact)\.html$|\.(excalidraw)\.md$/i.exec(name);
  const inner = kind && `.${(kind[1] ?? kind[2])}`;
  return { title: inner && !title.toLowerCase().endsWith(inner.toLowerCase()) ? `${title}${inner}` : title };
}

/** The last Explorer action is what Undo reverses. The label is shown in the
 *  context menu and on the notice button, so the scope is never ambiguous. */
export type ExplorerUndoKind = "delete" | "move" | "rename" | "create"
  | "folder-delete" | "folder-move" | "folder-rename"
  /** Several of these, done as one. */
  | "group";
export type ExplorerUndo = {
  /** Of a group: what was done, in that order. */
  steps?: ExplorerUndo[];
  kind: ExplorerUndoKind;
  path: string;
  from?: string;
  to?: string;
  revision?: string;
  trashPath?: string;
  /** Files in which a link to what moved could not be updated. */
  unlinked?: string[];
  /** Folder writes are reversed by receipt, never by guessing a path. */
  receiptId?: string;
  /** The receipt is for one file, such as a picture, not for a folder. */
  file?: boolean;
  /** Notes that moved with the folder, for tab retargeting on undo. */
  entries?: { from: string; to: string }[];
};

export function folderUndoLabel(kind: ExplorerUndoKind): string {
  if (kind === "folder-rename") return t("explorer.undoRenameFolder", "Undo rename folder");
  if (kind === "folder-move") return t("explorer.undoMoveFolder", "Undo move folder");
  if (kind === "folder-delete") return t("explorer.undoDeleteFolder", "Undo delete folder");
  return "";
}

export function explorerUndoLabel(kind: ExplorerUndoKind | null, file = false): string {
  if (!kind) return "";
  if (file) kind = kind.replace("folder-", "") as ExplorerUndoKind;
  const folder = folderUndoLabel(kind);
  if (folder) return folder;
  if (kind === "delete") return t("explorer.undoDelete", "Undo delete");
  if (kind === "move") return t("explorer.undoMoveAction", "Undo move");
  if (kind === "rename") return t("explorer.undoRename", "Undo rename");
  return t("explorer.undoCreate", "Undo create");
}

/** A write finishes after an await; a newer action recorded meanwhile is
 *  the one Undo must still reverse. Identity, not timing, decides. */
export function undoAfterWrite<T>(current: T | null, applied: T | null): T | null {
  return current === applied ? null : current;
}

export function folderUndoCall(kind: ExplorerUndoKind, id: string | undefined):
  { method: "undoFolder"; id: string } | null {
  if (kind !== "folder-rename" && kind !== "folder-move" && kind !== "folder-delete") return null;
  return id ? { method: "undoFolder", id } : null;
}

// --- Whole-folder operations -------------------------------------------------

/** A folder write exists only when every step is real. A partial host gets
 *  the same disabled rows as a read-only vault, never an action that fails
 *  half way through. */
export type FolderHostCaps = {
  planFolder?: unknown;
  moveFolder?: unknown;
  deleteFolder?: unknown;
  undoFolder?: unknown;
} | null | undefined;
export function folderWriteAvailable(canWrite: boolean, host: FolderHostCaps): boolean {
  return !!canWrite && typeof host?.planFolder === "function"
    && typeof host?.moveFolder === "function" && typeof host?.deleteFolder === "function"
    && typeof host?.undoFolder === "function";
}

export type FolderActionShape =
  | { kind: "move"; path: string; new_path: string }
  | { kind: "delete"; path: string };
export type FolderOp = "rename" | "move" | "delete";

/** Delete always has a Trash destination chosen by the host; the UI never
 *  supplies a new path or a byte-delete flag. */
export function folderAction(op: FolderOp, path: string, newPath?: string): FolderActionShape {
  return op === "delete" ? { kind: "delete", path }
    : { kind: "move", path, new_path: newPath ?? "" };
}

export type FolderPlanView = {
  action: FolderActionShape;
  from: string;
  to: string;
  entries: readonly { path: string; revision: string | null }[];
  links: readonly unknown[];
  problems: readonly unknown[];
  collisions: readonly string[];
};

export function folderNoteCount(plan: FolderPlanView): number {
  return plan.entries.filter((entry) => entry.revision !== null
    && /\.(md|base|csv|tsv|canvas|excalidraw)$/i.test(entry.path)).length;
}

/** A dropped folder is planned only for a real target: itself and its own
 *  descendants can never be destinations. */
export function folderDropTarget(from: string, target: string | null): string | null {
  if (target === null) return null;
  if (target === from || target.startsWith(`${from}/`)) return null;
  return target;
}

export function folderMovePath(from: string, target: string): { path: string } {
  const name = from.slice(from.lastIndexOf("/") + 1);
  const clean = target.replace(/\/+$/, "");
  return { path: clean ? `${clean}/${name}` : name };
}

/** One plain name, no separators: the host plans the actual path and decides
 *  about name collisions. */
export function folderRenamePath(path: string, value: string): { path: string } | { error: string } {
  const name = value.trim();
  if (!name || name.startsWith(".") || /[\\/\u0000-\u001f]/.test(name) || name.length > 120) {
    return { error: t("explorer.folderInvalidName", "Use one plain name (no slashes).") };
  }
  const folder = parentFolder(path);
  const to = folder ? `${folder}/${name}` : name;
  if (to === path) return { error: t("explorer.alreadyThere", "It is already in that folder.") };
  return { path: to };
}

export function folderApplyDecision(plan: FolderPlanView, confirmed: boolean): "apply" | "confirm" | "block" {
  // The core refuses to apply a plan with link problems (folders.rs
  // apply_folder), so the UI blocks it up front instead of offering a
  // Continue that can only fail.
  if (plan.collisions.length > 0 || plan.problems.length > 0) return "block";
  if (plan.action.kind === "delete" && folderNoteCount(plan) > 0 && !confirmed) return "confirm";
  return "apply";
}

function leaf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Why a folder action cannot be applied: a collision, or links the move would break. */
export function folderBlockMessage(plan: FolderPlanView): string {
  if (plan.collisions.length) return folderCollisionMessage(plan);
  if (!plan.problems.length) return "";
  return t("explorer.folderLinksBlock", "{count} links could not be updated safely, so nothing was moved. Fix those links first.",
    { count: plan.problems.length });
}

export function folderCollisionMessage(plan: FolderPlanView): string {
  if (!plan.collisions.length) return "";
  return t("explorer.folderCollision", 'A file or folder named "{name}" already exists there.',
    { name: leaf(plan.collisions[0]) });
}

/** The confirmation says what actually happens: the Trash destination and
 *  note count for a delete, the links that break or change for a move. A
 *  plain move or rename has no dialog at all. */
export function folderConfirmText(plan: FolderPlanView, op: FolderOp): string {
  const lines: string[] = [];
  if (op === "delete") {
    lines.push(t("explorer.folderDeleteConfirm", 'Move folder "{folder}" and its {count} notes to Trash?',
      { folder: leaf(plan.from), count: folderNoteCount(plan) }));
  } else if (!plan.problems.length) return "";
  if (plan.problems.length) {
    lines.push(t("explorer.folderLinksBroken", "{count} links will stop working.", { count: plan.problems.length }));
  }
  if (plan.links.length) {
    lines.push(t("explorer.folderLinksUpdated", "{count} links will be updated.", { count: plan.links.length }));
  }
  return lines.join(" ");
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

export type ListingPage<T> = { entries: T[]; next: string | null };
export type ListingState<T> = ListingPage<T> & { error?: string; detail?: string };

/** Browser names that mean "try again": a transient handle or lock conflict. */
export const RETRYABLE_BROWSER_ERRORS = new Set([
  "NotReadableError",
  "InvalidStateError",
  "NoModificationAllowedError",
]);

/** A name-only read: never trust a browser message (it can carry a vault path). */
export function browserErrorName(error: unknown): string {
  if (!error || typeof error !== "object") return "Error";
  const name = (error as { name?: unknown }).name;
  return typeof name === "string" && /^[A-Za-z][A-Za-z0-9]*$/.test(name) ? name : "Error";
}

export function isRetryableBrowserError(error: unknown): boolean {
  return RETRYABLE_BROWSER_ERRORS.has(browserErrorName(error));
}

export type RetryOptions = {
  attempts: number;
  baseMs: number;
  maxMs: number;
  sleep: (ms: number) => Promise<void>;
};

/** Retries only a transient browser conflict. A quota refusal, a missing file
 *  and every shaped core/host failure go straight to the caller. */
export async function retryBrowserCall<T>(run: () => Promise<T>, options: RetryOptions): Promise<T> {
  const attempts = Math.max(1, Math.floor(options.attempts));
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= attempts || !isRetryableBrowserError(error)) throw error;
      const backoff = Math.min(options.maxMs, options.baseMs * 2 ** (attempt - 1));
      await options.sleep(backoff);
    }
  }
}

/** A successful page replaces the listing; a paged load appends to the page's
 *  own prior entries, never to a stale listing from a different folder. */
export function nextListing<T>(previous: ListingState<T> | undefined, page: ListingPage<T>, cursor?: string | null): ListingState<T> {
  const entries = cursor ? [...(previous?.entries ?? []), ...page.entries] : [...page.entries];
  return { entries, next: page.next };
}

/**
 * A failed refresh keeps the last good tree and says what to do next. An
 * empty or absent previous listing stays empty — nothing is invented — but a
 * good listing is never traded for an empty one because a browser call threw.
 */
export function failedListing<T>(previous: ListingState<T> | undefined, error: unknown, site: string): ListingState<T> {
  const detail = `${browserErrorName(error)} at ${site}`;
  // The visible state names a next step; the raw browser name is safe but
  // lives in the detail field, revealed only on demand.
  const message = t("explorer.refreshFailed", "Could not refresh the file list. Try again.");
  if (previous && previous.entries.length > 0) {
    return { entries: previous.entries, next: previous.next, error: message, detail };
  }
  return { entries: [], next: null, error: message, detail };
}
/**
 * How many files a folder holds, subfolders included, when every listing in it
 * has been read to the end; otherwise null. A folder that was never opened is
 * unknown, not empty: its Delete must not say "0 notes".
 */
export function knownNoteCount(listings: ReadonlyMap<string, ListingState<{ kind: string; path: string }>>, folder: string): number | null {
  const listing = listings.get(folder);
  if (!listing || listing.next || listing.error) return null;
  let count = 0;
  for (const entry of listing.entries) {
    const inside = entry.kind === "folder" ? knownNoteCount(listings, entry.path) : 1;
    if (inside === null) return null;
    count += inside;
  }
  return count;
}
