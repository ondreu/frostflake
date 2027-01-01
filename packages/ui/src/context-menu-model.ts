// The rows' context-menu entries. The menu in context-menu.tsx renders these
// ids; the Explorer handles the commands. Pure so both sides pin one contract.

import { t } from "./i18n.ts";

export type ExplorerMenuKind = "note" | "folder" | "empty" | "page";
export type ExplorerMenuCaps = {
  canWrite: boolean;
  hasDrawing: boolean;
  hasBeside: boolean;
  /** Files in the folder, or null while not all of it has been read. */
  noteCount: number | null;
  /** Only true when the host can rename/delete a whole folder atomically. */
  hasFolderWrite: boolean;
  hasRename: boolean;
  hasTrash: boolean;
};
export type ExplorerMenuItem = {
  id: string;
  label: string;
  /** Only shown when the app really handles the shortcut (no browser conflicts). */
  shortcut?: string;
};

export type MenuPoint = { x: number; y: number };
export type MenuSize = { width: number; height: number };
export type MenuViewport = { width: number; height: number };
export type MenuPlacement = { left: number; top: number; maxHeight: number; scrollable: boolean };

/**
 * One placement rule for the shared context menu on desktop and phone. The
 * bottom inset is the phone dock's height (zero on desktop); the menu flips
 * above the pointer when it will not fit below, stays inside the viewport and
 * scrolls when even a flip is not enough.
 */
export function menuPlacement(
  at: MenuPoint, viewport: MenuViewport, size: MenuSize, bottomInset = 0,
): MenuPlacement {
  const margin = 8;
  const available = Math.max(margin * 3, viewport.height - bottomInset);
  const cap = Math.max(0, available - margin * 2);
  // Clamp against the height the menu will actually use, not the whole
  // viewport: otherwise every top clamps to the margin and a menu opened low
  // on the screen jumps to the window top instead of flipping above the pointer.
  const natural = Math.max(0, size.height);
  const height = Math.min(natural, cap);
  const left = Math.max(margin, Math.min(at.x, Math.max(margin, viewport.width - size.width - margin)));
  const below = at.y + 4;
  const above = at.y - height; // bottom edge at the pointer
  const fitsBelow = below + height <= available - margin;
  const wanted = fitsBelow || above < margin ? below : above;
  const top = Math.max(margin, Math.min(wanted, Math.max(margin, available - margin - height)));
  const maxHeight = Math.max(24, Math.min(natural, available - margin - top));
  return { left, top, maxHeight, scrollable: natural > maxHeight + 0.5 };
}

// Every entry of every menu works: what the app, the vault or this very place
// does not allow is not listed at all.

export type TabMenuKind = "document" | "view";
export type TabMenuCaps = {
  /** The note can move to the side panel. */
  hasBeside?: boolean;
  /** A link to the note can be made. */
  hasShare?: boolean;
  hasRename: boolean;
  hasTrash: boolean;
  /** The Explorer is there to show the file in. */
  hasReveal: boolean;
  othersCount: number;
  rightCount: number;
};

/** Tab menu entries. View tabs have no file path, so the file actions do not apply. */
export function tabMenuItems(kind: TabMenuKind, caps: TabMenuCaps): ExplorerMenuItem[] {
  const entries: ExplorerMenuItem[] = [
    // No Delete shortcut here: on a focused tab the app's Delete key closes
    // the tab, and the browser owns Ctrl+W. Neither belongs on this row.
    { id: "close", label: t("tab.close", "Close") },
  ];
  if (caps.othersCount > 0) entries.push({ id: "closeOthers", label: t("tab.closeOthers", "Close others") });
  if (caps.rightCount > 0) entries.push({ id: "closeToRight", label: t("tab.closeToRight", "Close to the right") });
  if (kind !== "document") return entries;
  if (caps.hasBeside) entries.push({ id: "openBeside", label: t("explorer.openBeside", "Open in side panel") });
  entries.push({ id: "copyPath", label: t("common.copyPath", "Copy path") });
  if (caps.hasReveal) entries.push({ id: "reveal", label: t("tab.reveal", "Reveal in Explorer") });
  if (caps.hasShare) entries.push({ id: "share", label: t("share.menu", "Share…") });
  if (caps.hasRename) entries.push({ id: "rename", label: t("common.rename", "Rename") });
  if (caps.hasTrash) entries.push({ id: "delete", label: t("explorer.moveToTrash", "Delete (to Trash)") });
  return entries;
}

export type LinkMenuKind = "internal" | "external";

/** A link's menu. Opening one reuses the renderer's own handler. */
export function linkMenuItems(kind: LinkMenuKind, hasBeside: boolean, canEdit = false): ExplorerMenuItem[] {
  if (kind === "external") return [
    { id: "openLink", label: t("embed.openBrowser", "Open in browser") },
    { id: "copyLink", label: t("link.copyAddress", "Copy address") },
    ...(canEdit ? [{ id: "editLink", label: t("link.edit", "Edit link…") }] : []),
  ];
  return [
    { id: "openLink", label: t("link.open", "Open link") },
    ...(hasBeside ? [{ id: "openLinkBeside", label: t("link.openBeside", "Open in side panel") }] : []),
    { id: "copyLink", label: t("link.copyLink", "Copy link") },
  ];
}

export type TextFacts = {
  editable: boolean;
  /** The app can read the clipboard here. */
  pastes: boolean;
  /** Some of its text is selected. */
  selected: boolean;
  /** What is selected may be put on the clipboard: not a password. */
  readable: boolean;
  canUndo: boolean;
  canRedo: boolean;
  hasText: boolean;
};

/** Text, in groups: a note's, a field's, or text that is only shown. */
export function textMenuGroups(facts: TextFacts): ExplorerMenuItem[][] {
  const copy = facts.selected && facts.readable;
  return [
    [
      ...(facts.canUndo ? [{ id: "undo", label: t("common.undo", "Undo") }] : []),
      ...(facts.canRedo ? [{ id: "redo", label: t("common.redo", "Redo") }] : []),
    ],
    [
      ...(copy && facts.editable ? [{ id: "cut", label: t("common.cut", "Cut") }] : []),
      ...(copy ? [{ id: "copy", label: t("common.copy", "Copy") }] : []),
      ...(facts.editable && facts.pastes ? [{ id: "paste", label: t("common.paste", "Paste") }] : []),
      ...(facts.hasText ? [{ id: "selectAll", label: t("common.selectAll", "Select all") }] : []),
    ],
  ].filter((group) => group.length > 0);
}

/** Files the hosts move as notes. Any other, such as a picture or a PDF, moves as a folder of one file. */
export const movesAsNote = (path: string): boolean => /\.(md|csv|base|canvas|excalidraw)$/i.test(path);
/** What a file's row can do. Without folder writes only a note moves, and only text goes to the Trash. */
export const canRename = (path: string, hasFolderWrite: boolean): boolean => hasFolderWrite || movesAsNote(path);
export const canTrash = (path: string, hasFolderWrite: boolean): boolean =>
  canRename(path, hasFolderWrite) || /\.(tsv|html|svg|txt|json)$/i.test(path);

export function explorerMenuItems(kind: ExplorerMenuKind, caps: ExplorerMenuCaps): ExplorerMenuItem[] {
  const write = caps.canWrite;
  const copyPath = { id: "copyPath", label: t("common.copyPath", "Copy path") };
  if (kind === "note") return [
    { id: "open", label: t("common.open", "Open") },
    ...(caps.hasBeside ? [{ id: "openBeside", label: t("explorer.openBeside", "Open in side panel") }] : []),
    ...(write && caps.hasRename ? [{ id: "rename", label: t("common.rename", "Rename"), shortcut: "F2" }] : []),
    copyPath,
    ...(write && caps.hasTrash ? [{ id: "delete", label: t("explorer.moveToTrash", "Delete (to Trash)"), shortcut: "Delete" }] : []),
  ];
  const drawing = write && caps.hasDrawing ? [{ id: "newDrawing", label: t("explorer.newDrawing", "New drawing") }] : [];
  if (kind === "folder") return [
    ...(write ? [
      { id: "newNoteHere", label: t("explorer.newNoteHere", "New note here") },
      { id: "newFolderHere", label: t("files.newFolder", "New folder") },
    ] : []),
    ...drawing,
    copyPath,
    ...(write && caps.hasFolderWrite ? [
      { id: "rename", label: t("common.rename", "Rename"), shortcut: "F2" },
      { id: "delete", label: caps.noteCount === null ? t("explorer.deleteFolder", "Delete folder")
        : t("explorer.deleteFolderCount", "Delete folder · {count} note(s)", { count: caps.noteCount }), shortcut: "Delete" },
    ] : []),
  ];
  if (kind === "empty" && write) return [
    { id: "newNote", label: t("explorer.newNote", "New note") },
    { id: "newFolder", label: t("files.newFolder", "New folder") },
    ...drawing,
  ];
  return [];
}

/** The menu of a row of the object list: one for types and for tables, drawings, canvases, artifacts, views and files. */
export function objectRowItems(row: { label: string; create?: string; hasPath: boolean; at: number; count: number; hasSettings: boolean }): ExplorerMenuItem[] {
  return [
    { id: "open", label: t("common.open", "Open") },
    ...(row.create ? [{ id: "create", label: row.create }] : []),
    ...(row.at > 0 ? [{ id: "moveUp", label: t("objects.moveUp", "Move up"), shortcut: "Alt+↑" }] : []),
    ...(row.at >= 0 && row.at < row.count - 1 ? [{ id: "moveDown", label: t("objects.moveDown", "Move down"), shortcut: "Alt+↓" }] : []),
    ...(row.hasPath ? [{ id: "copyPath", label: t("common.copyPath", "Copy path") }] : []),
    ...(row.hasSettings ? [{ id: "typeSettings", label: t("objects.typeSettings", "Settings of {type}", { type: row.label }) }] : []),
  ];
}

/** The menu of several picked rows. */
export function pickedMenuItems(count: number, caps: Pick<ExplorerMenuCaps, "canWrite" | "hasRename" | "hasTrash">): ExplorerMenuItem[] {
  return [
    ...(caps.canWrite && caps.hasRename ? [{ id: "groupMove", label: t("explorer.moveTo", "Move to…") }] : []),
    { id: "groupCopy", label: t("explorer.copyPaths", "Copy {count} paths", { count }) },
    { id: "groupClear", label: t("explorer.clearSelection", "Clear the selection") },
    ...(caps.canWrite && caps.hasTrash ? [{ id: "groupDelete", label: t("explorer.trashPicked", "Delete {count} items (to Trash)", { count }), shortcut: "Delete" }] : []),
  ];
}

/**
 * How long after a context menu opens a scroll is taken to be the browser
 * bringing the right-clicked row into view (focus on pointerdown), not the
 * person scrolling away. Such a scroll must not close the menu it belongs to.
 */
export const MENU_OPEN_SCROLL_GRACE_MS = 300;

/** Whether a scroll at `now` closes a menu that opened at `openedAt` (both in ms). */
export function scrollClosesMenu(openedAt: number, now: number): boolean {
  return now - openedAt >= MENU_OPEN_SCROLL_GRACE_MS;
}
