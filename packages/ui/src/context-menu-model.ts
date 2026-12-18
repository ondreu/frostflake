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
export type ExplorerMenuItem = { id: string; label: string; disabled: boolean };

/** Disabled entries are shown, not hidden: a read-only vault still explains
 *  what it could do with editing rights. */
export function explorerMenuItems(kind: ExplorerMenuKind, caps: ExplorerMenuCaps): ExplorerMenuItem[] {
  const editable = caps.canWrite;
  if (kind === "note") return [
    { id: "open", label: t("common.open", "Open"), disabled: false },
    { id: "openBeside", label: t("explorer.openBeside", "Open beside"), disabled: !caps.hasBeside },
    { id: "rename", label: t("common.rename", "Rename"), disabled: !editable },
    { id: "duplicate", label: t("explorer.duplicate", "Duplicate"), disabled: !editable || !caps.hasDuplicate },
    { id: "copyPath", label: t("common.copyPath", "Copy path"), disabled: false },
    { id: "delete", label: t("explorer.moveToTrash", "Delete (to Trash)"), disabled: !editable },
  ];
  if (kind === "folder") return [
    { id: "newNoteHere", label: t("explorer.newNoteHere", "New note here"), disabled: !editable },
    { id: "newFolderHere", label: t("files.newFolder", "New folder"), disabled: !editable },
    { id: "newDrawing", label: t("explorer.newDrawing", "New drawing"), disabled: !editable || !caps.hasDrawing },
    { id: "rename", label: t("common.rename", "Rename"), disabled: !editable || !caps.hasFolderWrite },
    { id: "delete", label: t("explorer.deleteFolderCount", "Delete folder · {count} note(s)", { count: caps.noteCount }), disabled: !editable || !caps.hasFolderWrite },
  ];
  if (kind === "empty") return [
    { id: "newNote", label: t("explorer.newNote", "New note"), disabled: !editable },
    { id: "newFolder", label: t("files.newFolder", "New folder"), disabled: !editable },
    { id: "newDrawing", label: t("explorer.newDrawing", "New drawing"), disabled: !editable || !caps.hasDrawing },
  ];
  return [];
}
