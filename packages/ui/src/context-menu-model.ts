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
  /** Only true when the host has a safe, link-aware duplicate. */
  hasDuplicate: boolean;
};
export type ExplorerMenuItem = {
  id: string;
  label: string;
  disabled: boolean;
  /** Visible reason for a disabled row, instead of a hover-only tooltip. */
  hint?: string;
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

export type TabMenuKind = "document" | "view";
export type TabMenuCaps = {
  canWrite: boolean;
  hasRename: boolean;
  hasTrash: boolean;
  hasPin: boolean;
  othersCount: number;
  rightCount: number;
};

/** Tab menu entries. View tabs have no file path, so the file actions do not
 *  apply and are absent; a pin action is only possible when tabs support it. */
export function tabMenuItems(kind: TabMenuKind, caps: TabMenuCaps): ExplorerMenuItem[] {
  const entries: ExplorerMenuItem[] = [
    // No Delete shortcut here: on a focused tab the app's Delete key closes
    // the tab, and the browser owns Ctrl+W. Neither belongs on this row.
    { id: "close", label: t("tab.close", "Close"), disabled: false },
  ];
  if (caps.othersCount > 0) entries.push({ id: "closeOthers", label: t("tab.closeOthers", "Close others"), disabled: false });
  if (caps.rightCount > 0) entries.push({ id: "closeToRight", label: t("tab.closeToRight", "Close to the right"), disabled: false });
  if (kind !== "document") return entries;
  entries.push({ id: "copyPath", label: t("common.copyPath", "Copy path"), disabled: false });
  entries.push({ id: "reveal", label: t("tab.reveal", "Reveal in Explorer"), disabled: false });
  const readOnly = t("common.readOnly", "The vault is read-only.");
  entries.push({ id: "rename", label: t("common.rename", "Rename"),
    disabled: !caps.canWrite || !caps.hasRename,
    hint: !caps.canWrite ? readOnly : !caps.hasRename ? t("explorer.notAvailableYet", "Not available yet") : undefined,
    shortcut: "F2" });
  entries.push({ id: "delete", label: t("explorer.moveToTrash", "Delete (to Trash)"),
    disabled: !caps.canWrite || !caps.hasTrash,
    hint: !caps.canWrite ? readOnly : !caps.hasTrash ? t("explorer.notAvailableYet", "Not available yet") : undefined,
  });
  if (caps.hasPin) entries.push({ id: "pin", label: t("tab.pin", "Pin tab"), disabled: false });
  return entries;
}

/** The generic editing group. Each command is one row, and Undo is either the
 *  Explorer's named action or the editor's own text Undo — never a dead entry
 *  shown in an Explorer with nothing to undo. */
export type MenuRow = { id: string; label: string };
export function editingMenuGroups(input: { undoLabel: string; editorFocus: boolean }): MenuRow[][] {
  const undo: MenuRow[] = input.undoLabel
    ? [{ id: "explorerUndo", label: input.undoLabel }]
    : input.editorFocus ? [{ id: "undo", label: t("common.undo", "Undo") }] : [];
  return [
    [...undo, { id: "redo", label: t("common.redo", "Redo") }],
    [
      { id: "cut", label: t("common.cut", "Cut") },
      { id: "copy", label: t("common.copy", "Copy") },
      { id: "paste", label: t("common.paste", "Paste") },
      { id: "selectAll", label: t("common.selectAll", "Select all") },
    ],
  ];
}

/** The editor's link menu. Opening a link reuses the renderer's own handler;
 *  no new data operation is introduced. */
export function linkMenuItems(): ExplorerMenuItem[] {
  return [
    { id: "openLink", label: t("link.open", "Open link"), disabled: false },
    { id: "openLinkBeside", label: t("link.openBeside", "Open link beside"), disabled: false },
    { id: "copyLink", label: t("link.copyLink", "Copy link"), disabled: false },
  ];
}

/** Disabled entries are shown, not hidden: a read-only vault still explains
 *  what it could do with editing rights. */
export function explorerMenuItems(kind: ExplorerMenuKind, caps: ExplorerMenuCaps): ExplorerMenuItem[] {
  const editable = caps.canWrite;
  if (kind === "note") return [
    { id: "open", label: t("common.open", "Open"), disabled: false },
    { id: "openBeside", label: t("explorer.openBeside", "Open beside"), disabled: !caps.hasBeside,
      hint: caps.hasBeside ? undefined : t("explorer.notAvailableYet", "Not available yet") },
    { id: "rename", label: t("common.rename", "Rename"), disabled: !editable },
    { id: "duplicate", label: t("explorer.duplicate", "Duplicate"), disabled: !editable || !caps.hasDuplicate,
      hint: editable && !caps.hasDuplicate ? t("explorer.notAvailableYet", "Not available yet") : undefined },
    { id: "copyPath", label: t("common.copyPath", "Copy path"), disabled: false },
    { id: "delete", label: t("explorer.moveToTrash", "Delete (to Trash)"), disabled: !editable,
      shortcut: "Delete" },
  ];
  const readOnly = t("common.readOnly", "The vault is read-only.");
  const unavailable = t("explorer.notAvailableYet", "Not available yet");
  if (kind === "folder") return [
    { id: "newNoteHere", label: t("explorer.newNoteHere", "New note here"), disabled: !editable },
    { id: "newFolderHere", label: t("files.newFolder", "New folder"), disabled: !editable },
    { id: "newDrawing", label: t("explorer.newDrawing", "New drawing"), disabled: !editable || !caps.hasDrawing },
    { id: "rename", label: t("common.rename", "Rename"), disabled: !editable || !caps.hasFolderWrite,
      hint: !editable ? readOnly : !caps.hasFolderWrite ? unavailable : undefined, shortcut: "F2" },
    { id: "delete", label: caps.noteCount === null ? t("explorer.deleteFolder", "Delete folder")
      : t("explorer.deleteFolderCount", "Delete folder · {count} note(s)", { count: caps.noteCount }),
      disabled: !editable || !caps.hasFolderWrite, shortcut: "Delete",
      hint: !editable ? readOnly : !caps.hasFolderWrite ? unavailable : undefined },
  ];
  if (kind === "empty") return [
    { id: "newNote", label: t("explorer.newNote", "New note"), disabled: !editable },
    { id: "newFolder", label: t("files.newFolder", "New folder"), disabled: !editable },
    { id: "newDrawing", label: t("explorer.newDrawing", "New drawing"), disabled: !editable || !caps.hasDrawing },
  ];
  return [];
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
