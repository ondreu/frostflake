// The note host connects the shared editor to its platform: Tauri commands on
// desktop and mobile, browser storage on the web.

import type { FolderPage } from "./tree";
import type { Patch, Unit } from "./units";

export type { FolderEntry, FolderPage } from "./tree";
export { folderPage } from "./tree";

export type { Patch, Unit, UnitKind } from "./units";

/** A property value as the core reads it from YAML. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** The note's properties, typed and in source order; null properties: not a valid mapping. */
export type Properties = { present: boolean; properties: [string, Json][] | null; error: string | null };

/** Keys to set (to JSON values) and keys to remove. */
export type PropertyEdit = { set?: Record<string, Json>; remove?: string[] };

export type Snapshot = { path: string; source: string; revision: string; recovery_id?: string };

export type EditRequest = {
  path: string;
  revision: string;
  startByte: number;
  endByte: number;
  replacement: string;
};

export type Capabilities = { write: boolean; batch: boolean; recover: boolean; search: boolean };

/** Errors are thrown with the same shape on every host. */
export type CommandError =
  | { kind: "conflict"; current_revision: string }
  | { kind: "recovery_required"; recovery_id: string }
  | { kind: "failed"; code: string; message: string };

export interface NoteHost {
  capabilities(): Promise<Capabilities>;
  readNote(path: string): Promise<Snapshot>;
  editNote(request: EditRequest): Promise<Snapshot>;
  /** The note's edit units, computed by the shared core. */
  blocks(source: string): Promise<Unit[]>;
  /** The note's properties, read by the shared core. */
  properties(source: string): Promise<Properties>;
  /**
   * The byte patch for a property edit, planned by the shared core with the
   * same rules as MCP's `set_frontmatter`; null when nothing changes.
   * Throws `{code}`.
   */
  planPropertyEdit(source: string, edit: PropertyEdit): Promise<Patch | null>;
  /** A folder's direct children (`""` is the vault root): folders first, then notes, by name. */
  listFolder(folder: string, cursor?: string | null): Promise<FolderPage>;
}

export function errorMessage(error: unknown): string {
  const result = error as CommandError | null;
  if (result?.kind === "failed") {
    if (result.code === "cursor_expired") return "The results have changed. Search again.";
    if (result.code === "storage_full") {
      return "The disk is full. Nothing was changed. Free some space and try again.";
    }
    if (result.code === "sync_failed") {
      return "The change was saved but could not be confirmed on disk, so it may not survive a crash. "
        + "Reopen the note to check it.";
    }
    if (result.code === "damaged_state") {
      return "A saved recovery or batch file is damaged, so it was not used. Nothing was changed. "
        + `Run pkm-mcp with --check for details. (${result.message})`;
    }
    return result.message;
  }
  if (error instanceof Error) return error.message;
  return String(error);
}
