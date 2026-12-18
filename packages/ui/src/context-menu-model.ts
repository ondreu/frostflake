// The rows' context-menu entries. The menu in context-menu.tsx renders these
// ids; the Explorer handles the commands. Pure so both sides pin one contract.

import { t } from "./i18n.ts";

export type ExplorerMenuKind = "note" | "folder" | "empty" | "page";
export type ExplorerMenuCaps = {
  canWrite: boolean;
  hasDrawing: boolean;
  hasBeside: boolean;
  noteCount: number;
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
  const maxHeight = Math.max(102, Math.min(size.height, available - margin * 2));
  const left = Math.max(margin, Math.min(at.x, viewport.width - size.width - margin));
  const below = at.y + 4;
  const above = at.y - size.height - 4;
  const fitsBelow = below + maxHeight + margin <= available;
  const wanted = fitsBelow || above < margin ? below : above;
  const top = Math.max(margin, Math.min(wanted, available - maxHeight - margin));
  return { left, top, maxHeight, scrollable: size.height > maxHeight };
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
    { id: "delete", label: t("explorer.moveToTrash", "Delete (to Trash)"), disabled: !editable },
  ];
  if (kind === "folder") return [
    { id: "newNoteHere", label: t("explorer.newNoteHere", "New note here"), disabled: !editable },
    { id: "newFolderHere", label: t("files.newFolder", "New folder"), disabled: !editable },
    { id: "newDrawing", label: t("explorer.newDrawing", "New drawing"), disabled: !editable || !caps.hasDrawing },
    { id: "rename", label: t("common.rename", "Rename"), disabled: !editable || !caps.hasFolderWrite,
      hint: t("explorer.folderWriteNotYet", "Folder changes are not available yet.") },
    { id: "delete", label: t("explorer.deleteFolderCount", "Delete folder · {count} note(s)", { count: caps.noteCount }),
      disabled: !editable || !caps.hasFolderWrite,
      hint: t("explorer.folderWriteNotYet", "Folder changes are not available yet.") },
  ];
  if (kind === "empty") return [
    { id: "newNote", label: t("explorer.newNote", "New note"), disabled: !editable },
    { id: "newFolder", label: t("files.newFolder", "New folder"), disabled: !editable },
    { id: "newDrawing", label: t("explorer.newDrawing", "New drawing"), disabled: !editable || !caps.hasDrawing },
  ];
  return [];
}
