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

export function explorerMenuItems(_kind: ExplorerMenuKind, _caps: ExplorerMenuCaps): ExplorerMenuItem[] {
  void t;
  return [];
}
